import { useEffect, useId, useRef, useState } from 'react'
import {
  AnnotationTargetPicker,
  TargetPreview,
  useAnnotationTargets,
} from '@/components/archive/annotation-target'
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
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
} from '@/components/ui/combobox'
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
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { useAnnotationDraft } from '@/features/archive/use-annotation-draft'
import type { AnnotationSession } from '@/features/archive/use-annotations'
import { useAsyncData } from '@/hooks/use-async-data'
import { loadPeople } from '@/services/data'
import type { Person, RecordItem } from '@/types/domain'

function PersonChoice({
  resource,
  value,
  onChange,
  disabled,
}: {
  resource: ReturnType<typeof useAsyncData<Person[]>>
  value: string
  onChange: (value: string) => void
  disabled: boolean
}) {
  const { data, error, loading, retry } = resource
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
  const selected = people.find((item) => item.value === value)
  return (
    <Combobox
      items={people}
      value={selected ?? null}
      disabled={disabled}
      isItemEqualToValue={(a, b) => a.value === b.value}
      itemToStringLabel={(item) => item.label}
      itemToStringValue={(item) => item.value}
      filter={(item, query) => item.label.includes(query.trim())}
      onValueChange={(next) => {
        if (next) onChange(next.value)
      }}
    >
      <ComboboxTrigger
        aria-label="选择本人"
        render={
          <Button
            type="button"
            variant="outline"
            className="w-full min-h-10 h-auto justify-between whitespace-normal wrap-anywhere"
          />
        }
      >
        {selected?.label || '选择本人'}
      </ComboboxTrigger>
      <ComboboxContent className="app-overlay min-w-0">
        <ComboboxInput
          aria-label="搜索班级成员"
          placeholder="搜索姓名"
          showTrigger={false}
          className="min-h-10"
        />
        <ComboboxEmpty>没有匹配的班级成员</ComboboxEmpty>
        <ComboboxList>
          {(item: (typeof people)[number]) => (
            <ComboboxItem
              key={item.value}
              value={item}
              className="min-h-10 wrap-anywhere"
              onPointerDownCapture={(event) => {
                // WebKit suppresses the tap's click if the touch pointerdown is canceled.
                if (event.pointerType === 'touch') event.preventBaseUIHandler()
              }}
            >
              {item.label}
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  )
}

export function AnnotationEditor({
  records,
  preferred,
  session,
  trigger,
  onClose,
}: {
  records: RecordItem[]
  preferred: RecordItem[]
  session: AnnotationSession
  trigger: HTMLElement
  onClose: (submitted: boolean) => void
}) {
  const field = useId()
  const people = useAsyncData(() => loadPeople(), [])
  const targets = useAnnotationTargets(records, preferred, people.data)
  const [query, setQuery] = useState('')
  const {
    draft,
    dirty,
    loaded,
    resume,
    restore,
    checking,
    problem,
    update,
    saved,
    discard,
    clearStorage,
  } = useAnnotationDraft(session)
  const { body, signature, nickname, person } = draft
  const [choosing, setChoosing] = useState(false)
  const target = choosing ? undefined : targets.find((item) => item.id === draft.id)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const id = target?.id
  useEffect(() => {
    if (id) textarea.current?.focus({ preventScroll: true })
  }, [id])
  const [confirm, setConfirm] = useState<'close' | 'discard' | null>(null)
  const [moveTo, setMoveTo] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [open, setOpen] = useState(true)
  const submitted = useRef(false)
  const pending = useRef<AbortController | null>(null)
  const selectTarget = (next: string) => {
    if (next !== draft.id) update({ id: next })
    setChoosing(false)
    setMoveTo('')
    setError('')
  }
  const length = Array.from(body).length
  const invalid =
    length > 2000 || (signature === 'nickname' && Array.from(nickname.trim()).length > 24)
  const ready =
    body.trim() &&
    !invalid &&
    (signature === 'anonymous' ||
      (signature === 'nickname'
        ? nickname.trim()
        : people.data?.some((item) => item.archiveId === person && item.name)))
  const close = () => {
    if (pending.current || checking) return
    if (dirty) setConfirm('close')
    else setOpen(false)
  }
  useEffect(() => () => pending.current?.abort(), [])
  useEffect(() => {
    if (!dirty || !open || (saved && !session.full)) return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty, open, saved, session.full])
  const submit = async () => {
    if (!id || !ready || pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setError('')
    try {
      const submission = {
        body,
        signature,
        person_id: signature === 'person' ? person : null,
        nickname: signature === 'nickname' ? nickname.trim() : null,
      }
      const requestId = draft.requestId || crypto.randomUUID()
      if (!draft.requestId) update({ requestId })
      await session.submit(id, controller.signal, { ...submission, request_id: requestId })
      if (controller.signal.aborted || session.signal.aborted) return
      submitted.current = true
      clearStorage()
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
          <DialogTitle>撰写集注</DialogTitle>
          <DialogDescription>
            {resume ? '有一份未完成的草稿' : target ? '第二步 · 撰写集注' : '第一步 · 选择记录'}
          </DialogDescription>
        </DialogHeader>
        {problem && (
          <p role="alert" className="text-destructive">
            {problem}
          </p>
        )}
        {!loaded ? (
          <Spinner aria-label="正在读取草稿" />
        ) : resume ? (
          <>
            <p className="text-meta text-muted-foreground">
              上次编辑于 {new Date(resume.savedAt).toLocaleString('zh-CN')}
            </p>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={checking}
                onClick={() => setConfirm('discard')}
              >
                放弃草稿
              </Button>
              <Button
                type="button"
                disabled={checking}
                onClick={() => void restore(targets.some((t) => t.id === resume.id))}
              >
                {checking && <Spinner />}恢复草稿
              </Button>
            </DialogFooter>
          </>
        ) : !target ? (
          <>
            <AnnotationTargetPicker
              targets={targets}
              query={query}
              onQuery={setQuery}
              onSelect={(next) => {
                if (dirty && draft.id !== next) setMoveTo(next)
                else selectTarget(next)
              }}
            />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={close}>
                取消
              </Button>
            </DialogFooter>
          </>
        ) : (
          <form
            autoComplete="off"
            className="grid min-w-0 gap-4"
            onSubmit={(event) => {
              event.preventDefault()
              void submit()
            }}
          >
            <div className="min-w-0 border-b border-border/60 pb-2 wrap-anywhere">
              <TargetPreview target={target} />
              <Button
                type="button"
                variant="link"
                className="min-h-9 px-0"
                disabled={busy}
                onClick={() => setChoosing(true)}
              >
                更换记录
              </Button>
            </div>
            <Field>
              <div className="flex items-center justify-between">
                <FieldLabel htmlFor={field}>集注正文</FieldLabel>
                <span role="status" className="text-xs text-muted-foreground">
                  {dirty &&
                    (saved ? (session.full ? '仅在内存中暂存' : '草稿已保存') : '草稿未保存')}
                </span>
                <span className="text-meta tabular-nums">{length} / 2000</span>
              </div>
              <Textarea
                ref={textarea}
                id={field}
                value={body}
                onChange={(event) => update({ body: event.target.value })}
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
                onValueChange={(value) => update({ signature: String(value) })}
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
                  <PersonChoice
                    resource={people}
                    value={person}
                    onChange={(value) => update({ person: value })}
                    disabled={busy}
                  />
                  <p className="text-meta text-muted-foreground">
                    姓名由投稿者自述，未经身份认证。
                  </p>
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
                  onChange={(event) => update({ nickname: event.target.value })}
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
        )}
        <AlertDialog
          open={Boolean(confirm || moveTo)}
          onOpenChange={(value) => {
            if (!value) {
              setConfirm(null)
              setMoveTo('')
            }
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {moveTo ? '更换草稿的目标记录？' : '放弃这则集注？'}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {moveTo
                  ? '保留正文和署名，并将这份草稿移到所选记录。'
                  : '放弃后，尚未提交的内容将被清除。'}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>
                {moveTo || confirm === 'discard' ? '取消' : '继续撰写'}
              </AlertDialogCancel>
              {moveTo ? (
                <AlertDialogAction onClick={() => selectTarget(moveTo)}>确认更换</AlertDialogAction>
              ) : (
                <>
                  {saved && confirm === 'close' && (
                    <AlertDialogAction
                      variant="outline"
                      onClick={() => {
                        setConfirm(null)
                        setOpen(false)
                      }}
                    >
                      保留草稿并关闭
                    </AlertDialogAction>
                  )}
                  <AlertDialogAction
                    variant="destructive"
                    onClick={() => {
                      setConfirm(null)
                      if (confirm === 'close') {
                        clearStorage()
                        setOpen(false)
                      } else discard()
                    }}
                  >
                    放弃
                  </AlertDialogAction>
                </>
              )}
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  )
}
