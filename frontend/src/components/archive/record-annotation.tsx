import { ChevronDown } from 'lucide-react'
import { useEffect, useState } from 'react'
import { MarkupContent } from '@/components/archive/markup-content'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Spinner } from '@/components/ui/spinner'
import { useArchiveSnapshot } from '@/features/archive/archive-context'
import type { PublishedAnnotation } from '@/features/archive/use-annotations'
import { useContentPreferences } from '@/features/preferences/content-preferences'
import { filterProfanity } from '@/lib/profanity'

const beijing = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

type AnnotationProps = {
  id?: string
  annotation?: string
  onRecordReference?: (recordId: string, source: HTMLElement) => void
}

export function RecordAnnotation(props: AnnotationProps) {
  const { annotations } = useArchiveSnapshot()
  const count = (props.id && annotations?.counts?.[props.id]) || 0
  if (!props.annotation && !count) return null
  return <AnnotationReader {...props} count={count} />
}

function AnnotationReader({
  id,
  annotation,
  onRecordReference,
  count,
}: AnnotationProps & { count: number }) {
  const { annotations } = useArchiveSnapshot()
  const { hideProfanity } = useContentPreferences()
  const counts = annotations?.counts
  const session = count > 0 ? annotations?.session : undefined
  const [open, setOpen] = useState(false)
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<{
    rows: PublishedAnnotation[] | null
    counts: typeof counts
  }>()
  const notes = result?.counts === counts ? result?.rows : undefined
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
  const total = session ? (notes?.length ?? count) : 0
  if (!annotation && !total) return null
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
          {total ? `集注 · ${total}` : '原注'}
          <ChevronDown className={open ? 'rotate-180' : ''} />
        </CollapsibleTrigger>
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
            ) : (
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
            ))}
        </section>
      </CollapsibleContent>
    </Collapsible>
  )
}
