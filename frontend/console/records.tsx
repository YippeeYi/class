import { Bookmark, Plus, RefreshCw, Save } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { MarkupContent } from '@/components/archive/markup-content'
import { PersonPicker } from '@/components/archive/person-picker'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { api, personOptions, Rows, Select, type Work } from './shared'

type Row = {
  importance?: string
  title?: string | null
  content: string
  annotation?: string | null
  chapter: string
  source_kind: string
  record_kind: string
  record_date: string | null
  written_date: string | null
  time?: string | null
  source_note?: string | null
  author: string | null
  within_day_order: number
  hidden: boolean
}
type Edit = { key: string; id: string; row: Row; auto: boolean }
const chapters = { main: '正篇', continuation: '续篇' }
const scopes = { normal: '普通', hidden: '隐藏' }

export function Records({ catalog, run, confirm, refresh }: Work) {
  const [query, setQuery] = useState('')
  const [date, setDate] = useState('')
  const [chapter, setChapter] = useState('')
  const [scope, setScope] = useState('')
  const [member, setMember] = useState('')
  const [edit, setEdit] = useState<Edit>()
  const [dirty, setDirty] = useState(false)
  const [person, setPerson] = useState('')
  const body = useRef<HTMLTextAreaElement>(null)
  const panel = useRef<HTMLHeadingElement>(null)
  const people = personOptions({ catalog })
  const term = query.trim().toLowerCase()
  const ids = people.filter((p) => p.label.toLowerCase().includes(term)).map((p) => p.value)
  const rows = catalog.records.filter(
    (r) =>
      (!chapter || r.chapter === chapter) &&
      (!scope || r.hidden === (scope === 'hidden')) &&
      (!date || r.date?.startsWith(date)) &&
      (!member || r.participants.includes(member)) &&
      (!term ||
        [r.id, r.date, r.title, r.source, r.content, r.written].some((v) =>
          v?.toLowerCase().includes(term),
        ) ||
        r.participants.some((p) => ids.includes(p))),
  )
  const open = (input: object) => {
    const load = () =>
      run(async () => {
        setEdit(await api<Edit>('open', input))
        setDirty(false)
        setPerson('')
        requestAnimationFrame(() => panel.current?.scrollIntoView({ block: 'start' }))
      })
    if (dirty) confirm('切换记录', '未暂存的改动将丢失。', load)
    else load()
  }
  useEffect(() => {
    if (!dirty) return
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])
  const row = edit?.row
  const change = (patch: Partial<Row>, auto = edit?.auto ?? false) => {
    if (!edit) return
    setEdit({ ...edit, auto, row: { ...edit.row, ...patch } })
    setDirty(true)
  }
  const write = (action: 'draft' | 'save') => {
    if (!edit) return
    const { key, row, auto } = edit
    run(
      async () => {
        setEdit(await api<Edit>(action, { key, row, auto }))
        setDirty(false)
        await refresh()
      },
      action === 'save' ? '已保存至本地源，尚未发布。' : '草稿已保存至本机。',
    )
  }
  const insert = (type: string) => {
    if (!body.current || !row) return
    const { selectionStart: start, selectionEnd: end } = body.current
    const selected = row.content.slice(start, end)
    const label = catalog.people.find((p) => p.id === person)?.name.replace(/[|[\]\\]/g, '\\$&')
    const text =
      type === 'person' || type === 'author'
        ? `${type}:${person}|${selected || label}`
        : type === 'anno'
          ? `anno:注解内容|${selected || '文字'}`
          : `${type}:${selected || '文字'}`
    const marker = `[[${text}]]`
    change({ content: row.content.slice(0, start) + marker + row.content.slice(end) })
    body.current.focus()
    requestAnimationFrame(() =>
      body.current?.setSelectionRange(start + marker.length, start + marker.length),
    )
  }
  const field = (
    key: 'title' | 'record_date' | 'written_date' | 'time' | 'source_note',
    label: string,
    placeholder = '',
  ) => (
    <Label className="grid min-w-0 gap-1 text-meta">
      {label}
      <Input
        className="h-10"
        value={row?.[key] ?? ''}
        placeholder={placeholder}
        onChange={(e) => change({ [key]: e.target.value || null })}
      />
    </Label>
  )
  return (
    <div className="grid items-start gap-5 lg:grid-cols-[21rem_minmax(0,1fr)]">
      <aside className="grid min-w-0 gap-3">
        <div className="flex items-center justify-between">
          <strong>本地档案 · {rows.length}</strong>
          <Button variant="ghost" aria-label="刷新档案" onClick={() => run(refresh)}>
            <RefreshCw />
          </Button>
          <Button onClick={() => open({})}>
            <Plus />
            新增记录
          </Button>
        </div>
        <Input
          aria-label="搜索档案"
          placeholder="正文、姓名、出处、日期或 UUID"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="grid grid-cols-2 gap-2">
          <Select
            label="筛选篇章"
            options={{ '': '全部篇章', ...chapters }}
            value={chapter}
            onChange={setChapter}
          />
          <Select
            label="筛选范围"
            options={{ '': '全部范围', ...scopes }}
            value={scope}
            onChange={setScope}
          />
        </div>
        <Input
          aria-label="筛选事件日期"
          placeholder="事件日期，例如 2024-05"
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
        <div className="flex min-w-0 gap-1">
          <div className="min-w-0 flex-1">
            <PersonPicker people={people} value={member} onChange={setMember} label="筛选人物" />
          </div>
          {member && (
            <Button variant="ghost" onClick={() => setMember('')}>
              清除
            </Button>
          )}
        </div>
        {catalog.drafts.length > 0 && (
          <details>
            <summary className="cursor-pointer py-2 font-medium">
              恢复草稿 · {catalog.drafts.length}
            </summary>
            {catalog.drafts.map((d) => (
              <Button
                key={d.name}
                variant="outline"
                className="w-full"
                onClick={() => open({ draft: d.name })}
              >
                {d.name} · {new Date(d.time).toLocaleString()}
              </Button>
            ))}
          </details>
        )}
        <Rows
          rows={rows}
          render={(r) => (
            <Button
              key={r.id}
              variant={edit?.id === r.id ? 'secondary' : 'ghost'}
              className="grid h-auto w-full min-w-0 justify-stretch gap-1 border-b py-3 text-left"
              onClick={() => open({ id: r.id })}
            >
              <span className="text-meta text-primary">
                {r.date || '日期待考'} · {r.chapter === 'main' ? '正篇' : '续篇'} ·{' '}
                {r.hidden ? '隐藏' : '普通'} · {r.order}
              </span>
              <span className="truncate">{r.title || r.content}</span>
            </Button>
          )}
        />
      </aside>
      {!edit || !row ? (
        <Card className="p-6">
          <h2 className="text-section-title">查看与录入</h2>
          <p>选择一则本地记录，或新建条目。草稿不进入正式源。保存后请到「审计发布」核对差异。</p>
        </Card>
      ) : (
        <Card key={edit.key} className="min-w-0 gap-4 p-4 sm:p-6">
          <h2 ref={panel} className="scroll-mt-16 text-section-title font-semibold">
            记录编辑 {dirty ? '· 未保存' : ''}
          </h2>
          <p className="text-meta text-muted-foreground">{edit.id}</p>
          <div className="grid min-w-0 gap-3 sm:grid-cols-[1fr_9rem]">
            {field('title', '标题')}
            <Select
              label="重要程度"
              value={row.importance || 'normal'}
              options={{
                normal: '普通',
                important: '重要',
                ...(row.importance && !['important', 'normal'].includes(row.importance)
                  ? { [row.importance]: row.importance }
                  : {}),
              }}
              onChange={(importance) => change({ importance })}
            />
          </div>
          <div className="grid min-w-0 grid-cols-2 gap-3 sm:grid-cols-4">
            <Select
              label="篇章"
              options={chapters}
              value={row.chapter}
              onChange={(chapter) => change({ chapter })}
            />
            <Select
              label="可见范围"
              options={scopes}
              value={row.hidden ? 'hidden' : 'normal'}
              onChange={(s) => change({ hidden: s === 'hidden' })}
            />
            <Select
              label="来源"
              options={{ digital: '数字', paper: '纸本' }}
              value={row.source_kind}
              onChange={(source_kind) => change({ source_kind })}
            />
            <Select
              label="条目类型"
              options={{ entry: '普通条目', date_entry: '日期条目' }}
              value={row.record_kind}
              onChange={(record_kind) => change({ record_kind })}
            />
            {field('record_date', '事件日期', '年 / 年-月 / 年-月-日')}
            {field('time', '时刻', 'HH:mm')}
            {field('written_date', '编写日期')}
            <Label className="grid gap-1 text-meta">
              同日顺序
              <Input
                type="number"
                min={0}
                disabled={edit.auto}
                value={edit.auto ? '' : row.within_day_order}
                onChange={(e) => change({ within_day_order: Number(e.target.value) })}
              />
            </Label>
          </div>
          <Label className="flex items-center gap-2">
            <Checkbox checked={edit.auto} onCheckedChange={(checked) => change({}, checked)} />
            按最终事件日期及范围自动续排
          </Label>
          {row.source_kind === 'paper' && <p>纸本记录需在档案源另行核对纸页关系。</p>}
          {row.hidden && <p>隐藏记录保存时将拆除独立名言标记，保留原话。</p>}
          {field('source_note', '出处')}
          <div className="flex min-w-0 items-center gap-2">
            <span className="shrink-0">记录人</span>
            <div className="min-w-0 flex-1">
              <PersonPicker
                people={people}
                value={
                  catalog.people.find((p) => p.id === row.author || p.legacy === row.author)?.id ||
                  ''
                }
                onChange={(author) => change({ author })}
                label={row.author || '选择记录人'}
              />
            </div>{' '}
            {row.author && (
              <Button variant="outline" onClick={() => change({ author: null })}>
                清除
              </Button>
            )}
          </div>
          <div className="grid min-w-0 gap-2 border-t pt-4">
            <PersonPicker
              people={people}
              value={person}
              onChange={setPerson}
              label="搜索标记人物"
            />
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" disabled={!person} onClick={() => insert('person')}>
                插入人物
              </Button>
              <Button variant="outline" disabled={!person} onClick={() => insert('author')}>
                额外记录人
              </Button>
              <Button variant="outline" onClick={() => insert('anno')}>
                词句注释
              </Button>
              <Button variant="outline" onClick={() => insert('red')}>
                标红
              </Button>
            </div>
          </div>
          <Label className="grid gap-1">
            正文
            <Textarea
              ref={body}
              className="mt-1 min-h-40 font-book text-data"
              value={row.content}
              onChange={(e) => change({ content: e.target.value })}
            />
          </Label>
          <Label className="grid gap-1">
            原注
            <Textarea
              className="mt-1"
              value={row.annotation ?? ''}
              onChange={(e) => change({ annotation: e.target.value || null })}
            />
          </Label>
          <section className="grid min-w-0 gap-3 border-y py-3">
            <h3 className="font-medium text-primary">阅读预览</h3>
            <MarkupContent content={row.content} />
            {row.annotation && <MarkupContent content={row.annotation} />}
          </section>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => write('draft')}>
              <Bookmark />
              暂存草稿
            </Button>
            <Button
              onClick={() =>
                confirm(
                  '保存到本地',
                  `将写入本地档案源，不会发布。\n${row.title || edit.id} · ${row.hidden ? '隐藏' : '普通'}`,
                  () => write('save'),
                )
              }
            >
              <Save />
              保存到本地
            </Button>
          </div>
        </Card>
      )}
    </div>
  )
}
