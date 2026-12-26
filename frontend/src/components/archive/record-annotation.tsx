import { ChevronDown, PenLine } from 'lucide-react'
import { useEffect, useState } from 'react'
import { AnnotationEditor } from '@/components/archive/annotation-editor'
import { MarkupContent } from '@/components/archive/markup-content'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Spinner } from '@/components/ui/spinner'
import { useArchiveSnapshot } from '@/features/archive/archive-context'
import type { PublishedAnnotation } from '@/features/archive/use-annotations'
import { useContentPreferences } from '@/features/preferences/content-preferences'
import { filterProfanity } from '@/lib/profanity'
import type { RecordItem } from '@/types/domain'

const beijing = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

export function RecordAnnotation({
  record,
  annotation,
  onRecordReference,
}: {
  record: RecordItem
  annotation?: string
  onRecordReference?: (recordId: string, source: HTMLElement) => void
}) {
  const { annotations } = useArchiveSnapshot()
  const { hideProfanity } = useContentPreferences()
  const id = record.archiveId
  const session =
    id && annotations && (!annotations.counts || Object.hasOwn(annotations.counts, id))
      ? annotations.session
      : undefined
  const counts = annotations?.counts
  const count = id ? counts?.[id] : undefined
  const [open, setOpen] = useState(false)
  const [editor, setEditor] = useState<HTMLElement>()
  const [sent, setSent] = useState(false)
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<{
    rows: PublishedAnnotation[] | null
    counts: typeof counts
  }>()
  const notes = result?.rows
  useEffect(() => {
    if (!session) {
      setEditor(undefined)
      setSent(false)
      setResult(undefined)
    }
  }, [session])
  // biome-ignore lint/correctness/useExhaustiveDependencies: revision retries the same request.
  useEffect(() => {
    if (!open || !session || !id) return
    const controller = new AbortController()
    session.read(id, controller.signal).then(
      (rows) => {
        if (!controller.signal.aborted && !session.signal.aborted) setResult({ rows, counts })
      },
      () => {
        if (!controller.signal.aborted && !session.signal.aborted) setResult({ rows: null, counts })
      },
    )
    return () => controller.abort()
  }, [open, session, id, revision, counts])
  const total = result?.counts === counts ? (notes?.length ?? count) : count
  return (
    <Collapsible
      open={open}
      onOpenChange={(value) => {
        setOpen(value)
        if (value) setResult(undefined)
      }}
      className="mt-2 border-t border-border/60 pt-1"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-2 text-muted-foreground">
        <CollapsibleTrigger
          render={<Button variant="ghost" size="sm" className="min-h-9 tabular-nums" />}
        >
          {total ? `集注 · ${total}` : annotation ? '原注' : '集注'}
          <ChevronDown className={open ? 'rotate-180' : ''} />
        </CollapsibleTrigger>
        {sent && (
          <span
            role="status"
            className="order-last basis-full px-2 text-meta text-primary sm:order-none sm:basis-auto"
          >
            已提交，等待审核
          </span>
        )}
        {id && (
          <Button
            variant="ghost"
            size="sm"
            disabled={!session}
            className="min-h-9 text-primary"
            onClick={(event) => {
              setEditor(event.currentTarget)
              setSent(false)
            }}
          >
            <PenLine data-icon="inline-start" />
            添加集注
          </Button>
        )}
      </div>
      <CollapsibleContent className="h-(--collapsible-panel-height) overflow-hidden opacity-100 transition-[height,opacity] duration-(--interaction-duration-slow) ease-(--interaction-ease-standard) data-ending-style:h-0 data-ending-style:opacity-0 data-starting-style:h-0 data-starting-style:opacity-0">
        <section aria-label="集注" className="min-w-0 divide-y divide-border/60 px-2 wrap-anywhere">
          {annotation && (
            <div className="py-3">
              <h4 className="mb-1 text-meta font-medium text-primary">原注</h4>
              <MarkupContent content={annotation} onRecordReference={onRecordReference} />
            </div>
          )}
          {session &&
            (notes === null ? (
              <div role="alert" className="py-2 text-sm text-destructive">
                集注加载失败。
                <Button
                  variant="link"
                  onClick={() => {
                    setResult(undefined)
                    setRevision((v) => v + 1)
                  }}
                >
                  重试
                </Button>
              </div>
            ) : notes === undefined ? (
              <div role="status" className="flex items-center gap-2 py-3 text-meta">
                <Spinner />
                正在读取集注…
              </div>
            ) : notes.length ? (
              notes.map((note, i) => (
                <article key={note.id} className="py-4">
                  <h4 className="mb-1 flex flex-wrap items-baseline gap-x-3 text-meta text-muted-foreground">
                    <span className="font-medium text-primary">第 {i + 1} 则</span>
                    <span>{filterProfanity(note.byline, hideProfanity)}</span>
                    <time dateTime={note.published_at} className="tabular-nums">
                      {beijing.format(new Date(note.published_at)).replaceAll('/', '.')}
                    </time>
                  </h4>
                  <p className="text-reading whitespace-pre-wrap font-(family-name:--font-book)">
                    {filterProfanity(note.body, hideProfanity)}
                  </p>
                </article>
              ))
            ) : (
              <p className="py-3 text-meta text-muted-foreground">尚无已发表的集注。</p>
            ))}
        </section>
      </CollapsibleContent>
      {editor && session && id && (
        <AnnotationEditor
          record={record}
          id={id}
          session={session}
          trigger={editor}
          onClose={(submitted) => {
            setEditor(undefined)
            setSent(submitted)
          }}
        />
      )}
    </Collapsible>
  )
}
