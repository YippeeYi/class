import { ArrowUpRight } from 'lucide-react'
import {
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { Link, useLocation, useNavigate } from 'react-router'

import { EmptyState, ErrorState, PageSkeleton } from '@/components/archive/async-state'
import { interactiveSurfaceVariants } from '@/components/archive/interaction'
import { MarkupContent } from '@/components/archive/markup-content'
import { PageHeading } from '@/components/archive/page-heading'
import { type RecordOrder, RecordOrderToggle } from '@/components/archive/record-order-toggle'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Card, CardContent } from '@/components/ui/card'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useArchive, useReadingPosition } from '@/features/archive/archive-context'
import { stripMarkup } from '@/lib/markup'
import { quoteRecordTarget } from '@/lib/quote-navigation'
import { isModifiedRecordClick, prepareRecordJump, recordClientHref } from '@/lib/record-navigation'

// Redactions sit above the card link for hover and focus. Forward their
// activation to that link, leaving embedded references and controls alone.
function activateRedaction(event: ReactMouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>) {
  const hit = event.target
  if (
    event.defaultPrevented ||
    !(hit instanceof Element) ||
    !event.currentTarget.contains(hit) ||
    !hit.closest('.record-redacted') ||
    hit.closest('a, button, video, [role="button"]')
  )
    return
  const source = event.currentTarget.querySelector<HTMLAnchorElement>('[data-quote-source]')
  if ('key' in event) {
    if (event.key !== 'Enter' || !hit.matches('.record-redacted')) return
    event.preventDefault()
    source?.click()
  } else {
    source?.dispatchEvent(new MouseEvent('click', event.nativeEvent))
  }
}

export function QuotesPage() {
  const [sort, setSort] = useState<'id' | 'quote'>('id')
  const [recordOrder, setRecordOrder] = useState<RecordOrder>('ascending')
  const [sourceError, setSourceError] = useState('')
  const resource = useArchive()
  const returning = useReadingPosition({ sort, recordOrder }, Boolean(resource.data), (saved) => {
    setSort(saved.sort)
    setRecordOrder(saved.recordOrder)
  })
  const navigate = useNavigate()
  const { hash } = useLocation()
  const quotes = useMemo(
    () =>
      [...(resource.data?.quotes || [])].sort((a, b) => {
        const left = sort === 'quote' ? stripMarkup(a.quote) : a.id
        const right = sort === 'quote' ? stripMarkup(b.quote) : b.id
        return left.localeCompare(right, 'zh-CN') * (recordOrder === 'descending' ? -1 : 1)
      }),
    [recordOrder, resource.data, sort],
  )
  const anchor = hash.startsWith('#quote-') ? hash.slice(1) : ''
  const restoredAnchor = useRef(returning ? anchor : '')
  const quoteAvailable = Boolean(anchor && quotes.some((quote) => `quote-${quote.id}` === anchor))
  useLayoutEffect(() => {
    if (anchor === restoredAnchor.current) return
    restoredAnchor.current = ''
    if (!quoteAvailable) return
    const target = document.getElementById(anchor)
    target?.scrollIntoView()
    target?.querySelector<HTMLElement>('[data-quote-source]')?.focus({ preventScroll: true })
  }, [anchor, quoteAvailable])
  return (
    <div className="mx-auto max-w-[60rem]">
      <PageHeading
        title="名言"
        actions={
          <>
            <Select value={sort} onValueChange={(value) => setSort(value as 'id' | 'quote')}>
              <SelectTrigger aria-label="排序方式" className="min-h-9 min-w-32 bg-card">
                <SelectValue>{sort === 'id' ? '按 ID' : '按内容'}</SelectValue>
              </SelectTrigger>
              <SelectContent align="start">
                <SelectItem value="id">按 ID</SelectItem>
                <SelectItem value="quote">按内容</SelectItem>
              </SelectContent>
            </Select>
            <RecordOrderToggle
              value={recordOrder}
              onValueChange={setRecordOrder}
              ariaLabel="名言显示顺序"
            />
          </>
        }
      />
      {resource.loading && <PageSkeleton rows={5} />}
      {resource.error && (
        <ErrorState title="名言加载失败" onRetry={resource.retry} retrying={resource.retrying} />
      )}
      {anchor && resource.data && !resource.error && !quoteAvailable && (
        <Alert role="status" className="mb-5">
          <AlertTitle>该内容不可用或无法定位。</AlertTitle>
        </Alert>
      )}
      {sourceError && (
        <Alert variant="destructive" className="mb-5" role="alert">
          <AlertTitle>无法打开名言来源</AlertTitle>
          <AlertDescription>{sourceError}</AlertDescription>
        </Alert>
      )}
      {resource.data && !resource.error && quotes.length === 0 && (
        <EmptyState title="暂无名言" description="记录中还没有可展示的名言标记。" />
      )}
      {resource.data && (
        <div className="grid items-start gap-4 quote-sheets">
          {quotes.map((quote) => {
            const {
              anchor: destination,
              href,
              source,
              sources,
            } = quoteRecordTarget(quote, resource.data?.records || [])
            const id = `quote-${quote.id}`
            const target = href || `/quotes#${id}`
            return (
              <article
                id={id}
                key={quote.id}
                className={`${interactiveSurfaceVariants({ kind: 'card', selected: anchor === id })} quote-record-link relative min-w-0 scroll-mt-24`}
                onClick={activateRedaction}
                onKeyDown={activateRedaction}
              >
                <Link
                  data-quote-source
                  aria-labelledby={`text-${id} action-${id}`}
                  aria-describedby={`source-${id}`}
                  className="absolute inset-0 z-1 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  to={target}
                  onClick={(event) => {
                    if (!source || !destination) {
                      event.preventDefault()
                      setSourceError(
                        sources.length === 0
                          ? '没有找到这条名言对应的记录。'
                          : '这条名言匹配到多条记录，请检查记录标记。',
                      )
                      return
                    }
                    setSourceError('')
                    if (isModifiedRecordClick(event)) return
                    prepareRecordJump(destination)
                    event.preventDefault()
                    navigate(recordClientHref(target))
                  }}
                />
                <Card className="h-fit gap-0 py-0 rounded-none border-t-2 border-foreground bg-(--paper) ring-0">
                  <CardContent className="p-4 sm:p-5">
                    <div className="flex items-start justify-between gap-4">
                      <svg
                        className="h-7 w-10 shrink-0 fill-(--seal)"
                        viewBox="0 0 40 28"
                        aria-hidden="true"
                      >
                        <path d="M0 13 19 0l-8 13h6l-3 15H0ZM21 13 40 0l-8 13h6l-3 15H21Z" />
                      </svg>
                      <span className="quote-index -skew-x-12 text-right text-data font-extrabold tabular-nums text-foreground">
                        {quote.id}
                      </span>
                    </div>
                    <blockquote id={`text-${id}`} className="my-4">
                      <MarkupContent content={quote.quote} className="font-book font-medium" />
                    </blockquote>
                    <div className="quote-card-footer flex flex-wrap items-center justify-between gap-2 border-t pt-3 text-meta">
                      <div id={`source-${id}`} className="grid min-w-0 gap-1">
                        <span className="font-bold tabular-nums text-primary">
                          {source && (source.chapter === 'continuation' ? '续篇 · ' : '正篇 · ')}
                          {quote.sourceDate || '日期待考'}
                        </span>
                        {source?.title && (
                          <span className="text-muted-foreground">{source.title}</span>
                        )}
                      </div>
                      <span className="ml-auto inline-flex items-center gap-1.5 text-primary">
                        <span
                          id={`action-${id}`}
                          className="record-source-action quote-source-action app-inline-action"
                        >
                          跳转到原记录
                        </span>
                        <ArrowUpRight className="size-4" aria-hidden="true" />
                      </span>
                    </div>
                  </CardContent>
                </Card>
              </article>
            )
          })}
        </div>
      )}
    </div>
  )
}
