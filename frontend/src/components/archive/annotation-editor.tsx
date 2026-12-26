import { useEffect, useId, useRef, useState } from 'react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import type { AnnotationSession } from '@/features/archive/use-annotations'
import { useContentPreferences } from '@/features/preferences/content-preferences'
import { useAsyncData } from '@/hooks/use-async-data'
import { stripMarkup } from '@/lib/markup'
import { filterProfanity } from '@/lib/profanity'
import { recordDisplayTitle } from '@/lib/record-identity'
import { loadPeople } from '@/services/data'
import type { RecordItem } from '@/types/domain'

function PersonChoice({
  value,
  onChange,
  disabled,
}: {
  value: string
  onChange: (value: string) => void
  disabled: boolean
}) {
  const { data, error, loading, retry } = useAsyncData(() => loadPeople(), [])
  const people = (data || []).flatMap((person) =>
    person.archiveId && person.name ? [{ value: person.archiveId, label: person.name }] : [],
  )
  if (loading)
    return (
      <span role="status">
        <Spinner />
        正在读取人物…
      </span>
    )
  if (error || !people.length)
    return (
      <div role="alert">
        人物暂不可用。
        <Button type="button" variant="link" onClick={retry}>
          重试
        </Button>
      </div>
    )
  return (
    <Select
      items={people}
      value={value || null}
      onValueChange={(next) => onChange(next || '')}
      disabled={disabled}
    >
      <SelectTrigger aria-label="选择本人" className="w-full min-h-10">
        <SelectValue placeholder="选择本人" />
      </SelectTrigger>
      <SelectContent>
        {people.map((person) => (
          <SelectItem key={person.value} value={person.value}>
            {person.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

export function AnnotationEditor({
  record,
  id,
  session,
  trigger,
  onClose,
}: {
  record: RecordItem
  id: string
  session: AnnotationSession
  trigger: HTMLElement
  onClose: (submitted: boolean) => void
}) {
  const field = useId()
  const { hideProfanity } = useContentPreferences()
  const [body, setBody] = useState('')
  const [signature, setSignature] = useState('anonymous')
  const [nickname, setNickname] = useState('')
  const [person, setPerson] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [open, setOpen] = useState(true)
  const submitted = useRef(false)
  const pending = useRef<AbortController | null>(null)
  const last = useRef<{ payload: string; key: string } | null>(null)
  const dirty = Boolean(body || nickname || person)
  const length = Array.from(body).length
  const invalid =
    length > 2000 || (signature === 'nickname' && Array.from(nickname.trim()).length > 24)
  const ready =
    body.trim() &&
    !invalid &&
    (signature === 'anonymous' || (signature === 'nickname' ? nickname.trim() : person))
  const close = () => {
    if (pending.current) return
    if (dirty) setConfirm(true)
    else setOpen(false)
  }
  useEffect(() => () => pending.current?.abort(), [])
  useEffect(() => {
    if (!dirty || !open) return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty, open])
  const submit = async () => {
    if (!ready || pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setError('')
    try {
      const draft = {
        body,
        signature,
        person_id: signature === 'person' ? person : null,
        nickname: signature === 'nickname' ? nickname.trim() : null,
      }
      const payload = JSON.stringify(draft)
      if (last.current?.payload !== payload) last.current = { payload, key: crypto.randomUUID() }
      await session.submit(id, controller.signal, { ...draft, request_id: last.current.key })
      if (controller.signal.aborted || session.signal.aborted) return
      submitted.current = true
      setOpen(false)
    } catch (reason) {
      if (!controller.signal.aborted && !session.signal.aborted)
        setError(reason instanceof Error ? reason.message : '提交失败，请重试。')
    } finally {
      if (!submitted.current) {
        pending.current = null
        setBusy(false)
      }
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!value) close()
      }}
      onOpenChangeComplete={(value) => {
        if (!value) onClose(submitted.current)
      }}
    >
      <DialogContent
        finalFocus={() => trigger}
        showCloseButton={false}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg"
      >
        <DialogHeader className="min-w-0 text-left">
          <DialogTitle>添加集注</DialogTitle>
          <DialogDescription className="line-clamp-3 wrap-anywhere">
            {filterProfanity(
              `${recordDisplayTitle(record)} · ${stripMarkup(record.content).slice(0, 100)}`,
              hideProfanity,
            )}
          </DialogDescription>
        </DialogHeader>
        <form
          autoComplete="off"
          className="grid min-w-0 gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <Field>
            <div className="flex items-center justify-between">
              <FieldLabel htmlFor={field}>集注正文</FieldLabel>
              <span className="text-meta tabular-nums">{length} / 2000</span>
            </div>
            <Textarea
              id={field}
              value={body}
              onChange={(event) => setBody(event.target.value)}
              disabled={busy}
              aria-invalid={length > 2000}
              aria-describedby={invalid || error ? `${field}-error` : undefined}
              required
              className="max-h-[35dvh] min-h-32 resize-none overflow-auto wrap-anywhere"
            />
          </Field>
          <Field>
            <span className="font-medium">署名方式</span>
            <RadioGroup
              aria-label="署名方式"
              className="flex flex-wrap gap-x-5"
              value={signature}
              disabled={busy}
              onValueChange={(value) => setSignature(String(value))}
            >
              {Object.entries({
                anonymous: '匿名（佚名）',
                person: '班级人物',
                nickname: '昵称',
              }).map(([key, label]) => (
                <FieldLabel key={key} className="min-h-9">
                  <RadioGroupItem value={key} />
                  {label}
                </FieldLabel>
              ))}
            </RadioGroup>
            {signature === 'person' && (
              <>
                <PersonChoice value={person} onChange={setPerson} disabled={busy} />
                <p className="text-meta text-muted-foreground">姓名由投稿者自述，未经身份认证。</p>
              </>
            )}
            {signature === 'nickname' && (
              <Input
                aria-label="昵称"
                placeholder="昵称（最多 24 字）"
                aria-invalid={Array.from(nickname.trim()).length > 24}
                aria-describedby={invalid || error ? `${field}-error` : undefined}
                value={nickname}
                disabled={busy}
                onChange={(event) => setNickname(event.target.value)}
                className="min-h-10"
              />
            )}
          </Field>
          <p className="text-meta text-muted-foreground">
            仅支持纯文本和换行。审核通过后，集注和署名将随原记录展示。
          </p>
          {(invalid || error) && (
            <p role="alert" id={`${field}-error`} className="text-destructive">
              {invalid ? '正文限 2000 字，昵称限 24 字。' : error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={close}>
              取消
            </Button>
            <Button type="submit" disabled={!ready || busy} aria-busy={busy}>
              {busy && <Spinner />}
              {busy ? '正在提交…' : '提交集注'}
            </Button>
          </DialogFooter>
        </form>
        <AlertDialog open={confirm} onOpenChange={setConfirm}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>放弃这则集注？</AlertDialogTitle>
              <AlertDialogDescription>尚未提交的内容将被清除。</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>继续撰写</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                onClick={() => {
                  setConfirm(false)
                  setOpen(false)
                }}
              >
                放弃
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  )
}
