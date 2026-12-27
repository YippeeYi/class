import { RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { MarkupContent } from '@/components/archive/markup-content'
import { PersonPicker } from '@/components/archive/person-picker'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { api, personOptions, Rows, Select, type Work } from './shared'

const states: Record<string, string> = {
  pending: '待审核',
  published: '已发布',
  rejected: '已拒绝',
  withdrawn: '已下架',
}
const actions = { approve: '审核通过', reject: '拒绝', withdraw: '下架' }
const signatures: Record<string, string> = {
  keep: '沿用当前署名',
  anonymous: '匿名',
  person: '班级人物',
  nickname: '昵称',
}
type Text = { body: string; byline: string; signature: string }
type Note = Text & {
  id: string
  status: string
  archive_id: string
  submitted_at: string
  original: Text
  history: (Text & { at: string; action: keyof typeof actions })[]
  record: { heading: string; author: string; hidden: boolean; content: string | null }
}
type Detail = { note: Note; ticket: string }
function display(text: Text) {
  return `${text.byline} · ${signatures[text.signature]}`
}

export function Reviews({ catalog, confirm, run }: Work) {
  const [status, setStatus] = useState('pending')
  const [list, setList] = useState<Note[]>([])
  const [term, setTerm] = useState('')
  const [detail, setDetail] = useState<Detail>()
  const [signature, setSignature] = useState('keep')
  const [person, setPerson] = useState('')
  const [nickname, setNickname] = useState('')
  const [body, setBody] = useState('')
  const note = detail?.note
  const load = useCallback(async (next: string) => {
    setDetail(undefined)
    setList([])
    setStatus(next)
    setList(await api<Note[]>('list', { status: next }))
  }, [])
  const change = (task: () => Promise<void>) => {
    if (note && (signature !== 'keep' || body !== note.body))
      confirm('放弃审核修改', '未确认的正文和署名修改将丢失。', () => run(task))
    else run(task)
  }
  useEffect(() => {
    run(() => load('pending'))
  }, [run, load])
  const show = (id: string) =>
    change(async () => {
      const result = await api<Detail>('show', { id })
      setDetail(result)
      setSignature('keep')
      setBody(result.note.body)
      setPerson('')
      setNickname('')
    })
  const review = (action: keyof typeof actions) => {
    if (!detail) return
    const payload =
      action === 'approve'
        ? {
            body,
            signature,
            ...(signature === 'nickname'
              ? { nickname }
              : signature === 'person'
                ? { person_id: person }
                : {}),
          }
        : {}
    const byline =
      signature === 'keep'
        ? note?.byline
        : signature === 'person'
          ? catalog.people.find((p) => p.id === person)?.name
          : signature === 'nickname'
            ? nickname
            : '佚名'
    confirm(
      actions[action],
      `${catalog.project}\n${detail.note.record.heading || detail.note.archive_id} · ${detail.note.record.hidden ? '隐藏' : '普通'}\n${action === 'approve' ? `${byline} · ${body.slice(0, 120)}` : detail.note.body.slice(0, 120)}\n将立即更新线上审核状态并保留历史。`,
      () =>
        run(async () => {
          await api(action, { ...payload, ticket: detail.ticket, confirm: action })
          await load(status)
        }, '审核状态已更新。'),
    )
  }
  const local = new Map(catalog.records.map((r) => [r.id, r]))
  const rows = list.filter((n) =>
    [
      n.body,
      n.byline,
      n.original.body,
      n.original.byline,
      n.archive_id,
      n.record.heading,
      n.record.author,
      n.record.content,
      local.get(n.archive_id)?.content,
      local.get(n.archive_id)?.title,
      local.get(n.archive_id)?.date,
    ].some((x) => x?.toLowerCase().includes(term.toLowerCase())),
  )
  return (
    <div className="grid items-start gap-5 lg:grid-cols-[21rem_minmax(0,1fr)]">
      <aside className="grid min-w-0 gap-3">
        <p className="text-meta text-muted-foreground">审核目标 · {catalog.project || '未配置'}</p>
        <Select
          label="审核分类"
          value={status}
          options={states}
          onChange={(s) => change(() => load(s))}
        />
        <div className="flex items-center justify-between">
          <strong>
            {states[status]} · {list.length}
          </strong>
          <Button variant="outline" onClick={() => change(() => load(status))}>
            <RefreshCw />
            刷新
          </Button>
        </div>
        <Input
          aria-label="搜索集注"
          placeholder="投稿、署名、原文或记录 UUID"
          value={term}
          onChange={(e) => setTerm(e.target.value)}
        />
        <Rows
          rows={rows}
          render={(n) => (
            <Button
              key={n.id}
              variant={note?.id === n.id ? 'secondary' : 'ghost'}
              className="grid h-auto w-full min-w-0 justify-stretch border-b py-3 text-left"
              onClick={() => show(n.id)}
            >
              <span className="truncate text-meta text-primary">
                {n.byline} ·{' '}
                {n.record.heading || (n.record.content == null ? '原记录待核实' : n.archive_id)}
              </span>
              <span className="truncate">{n.body}</span>
            </Button>
          )}
        />
      </aside>
      {!note ? (
        <Card className="p-6">
          <h2 className="text-section-title">核对投稿与原文</h2>
          <p>选择一则集注。发布前核对自述署名和原记录范围，注意保护私藏内容及个人信息。</p>
        </Card>
      ) : (
        <Card className="min-w-0 gap-4 p-4 sm:p-6">
          <div>
            <h2 className="text-section-title font-semibold">
              {note.record.heading || (note.record.content == null ? '原记录待核实' : '关联记录')} ·{' '}
              {states[note.status]}
            </h2>
            <p className="text-meta">{note.archive_id}</p>
          </div>
          {note.record.content != null ? (
            <section>
              <p className="mb-2 font-medium text-primary">
                关联原文 · {note.record.hidden ? '隐藏' : '普通'} ·{' '}
                {note.record.author || '记录人待考'}
              </p>
              <MarkupContent content={note.record.content} />
            </section>
          ) : (
            <p className="text-destructive">原记录缺失或身份有歧义，不能通过。</p>
          )}
          <section className="border-t pt-3">
            <h3 className="font-semibold">原稿 · {display(note.original)}</h3>
            <p className="text-meta text-muted-foreground">
              {new Date(note.submitted_at).toLocaleString()}
            </p>
            <p className="mt-2 whitespace-pre-wrap">{note.original.body}</p>
          </section>
          <h3 className="border-t pt-3 font-semibold">当前署名 · {display(note)}</h3>
          {note.status === 'pending' ? (
            <>
              <Label className="grid gap-1">
                发表正文 · {[...body].length} / 2000
                <Textarea
                  aria-label="发表正文"
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                />
              </Label>
              <Select
                label="发表署名"
                options={signatures}
                value={signature}
                onChange={setSignature}
              />
              {signature === 'person' && (
                <PersonPicker
                  label="选择人物"
                  value={person}
                  people={personOptions({ catalog })}
                  onChange={setPerson}
                />
              )}
              {signature === 'nickname' && (
                <Input
                  aria-label="昵称"
                  placeholder="昵称，最多 24 字"
                  value={nickname}
                  onChange={(e) => setNickname(e.target.value)}
                />
              )}
              <div className="flex flex-wrap gap-2">
                <Button
                  disabled={
                    !note.record.content ||
                    !body.trim() ||
                    [...body].length > 2000 ||
                    (signature === 'person' && !person) ||
                    (signature === 'nickname' && (!nickname.trim() || [...nickname].length > 24))
                  }
                  onClick={() => review('approve')}
                >
                  审核通过
                </Button>
                <Button variant="destructive" onClick={() => review('reject')}>
                  拒绝
                </Button>
              </div>
            </>
          ) : (
            <p className="whitespace-pre-wrap">{note.body}</p>
          )}
          {note.status === 'published' && (
            <Button variant="destructive" onClick={() => review('withdraw')}>
              下架
            </Button>
          )}
          <h3 className="border-t pt-3 font-semibold">审核历史 · {note.history.length}</h3>
          {note.history.map((h) => (
            <div key={h.at}>
              <p className="text-meta text-primary">
                {new Date(h.at).toLocaleString()} · {actions[h.action]} · {display(h)}
              </p>
              <p className="whitespace-pre-wrap">{h.body}</p>
            </div>
          ))}
        </Card>
      )}
    </div>
  )
}
