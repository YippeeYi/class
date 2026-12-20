import { BookMarked, ChevronLeft, ChevronRight, Maximize2, Send } from 'lucide-react'
import {
  Fragment,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

import './written-record-pages.css'

import { EmptyState } from '@/components/archive/async-state'
import { ImageViewer } from '@/components/archive/image-viewer'
import { mediaAffordanceClassName } from '@/components/archive/interaction'
import { RecordCard } from '@/components/archive/record-card'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { useContentPreferences } from '@/features/preferences/content-preferences'
import { ContinuationOptions, digitalPageLabel } from '@/features/records/record-directory'
import { useBoundedImageRetry } from '@/hooks/use-bounded-image-retry'
import { useSignedAsset } from '@/hooks/use-signed-asset'
import { recordAnchor } from '@/lib/markup'
import { recordStableKey } from '@/lib/record-identity'
import {
  pageCaption,
  type RecordStreamPage,
  recordPageKey,
  recordYear,
  yearLabel,
} from '@/lib/record-stream'
import { clampScrollTop, clampWindowScrollTop } from '@/lib/viewport-scroll'
import { rememberImageDimensions, useImageDimensions } from '@/services/image-metadata'
import type { RecordItem, RecordPage } from '@/types/domain'

export function WrittenRecordPages({
  pages: visiblePages,
  stream,
  matched,
  pageIndex,
  onPageChange,
  onRecordReference,
  jumpActionTarget,
  jumpActions,
}: {
  pages: RecordPage[]
  stream: RecordStreamPage[]
  matched: RecordItem[]
  pageIndex: number
  onPageChange: (next: number) => void
  onRecordReference: (recordId: string, source: HTMLElement) => void
  jumpActionTarget?: string
  jumpActions?: ReactNode
}) {
  const { hideProfanity } = useContentPreferences()
  const members = useMemo(
    () => new Map(stream.map((group) => [group.page, group.records])),
    [stream],
  )
  const matches = useMemo(() => new Set(matched), [matched])
  const relatedPages = useMemo(() => {
    const pages = new Map<RecordItem, number[]>()
    visiblePages.forEach((item, index) => {
      for (const record of members.get(recordPageKey(item.page)) || []) {
        const positions = pages.get(record) || []
        if (positions.at(-1) !== index) positions.push(index)
        pages.set(record, positions)
      }
    })
    return pages
  }, [members, visiblePages])
  const safeIndex = Math.max(0, Math.min(pageIndex, Math.max(0, visiblePages.length - 1)))
  const page = visiblePages[safeIndex]
  const pageIdentity = page?.page
  const hasPage = Boolean(page)
  const contentRef = useRef<HTMLDivElement>(null)
  const controlsRef = useRef<HTMLDivElement>(null)
  const stickyRef = useRef<HTMLDivElement>(null)
  const pendingPageReset = useRef<string | null>(null)
  const cancelPageReset = useRef<(() => void) | null>(null)
  const schedulePageReset = useRef<(() => void) | null>(null)
  useLayoutEffect(() => {
    const content = contentRef.current
    const controls = controlsRef.current
    if (!hasPage || !content || !controls) return
    // Share the responsive controls height with the text row and the image's viewport budget.
    const measure = () => {
      content.style.setProperty(
        '--written-controls-height',
        `${controls.getBoundingClientRect().height}px`,
      )
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(controls)
    return () => observer.disconnect()
  }, [hasPage])
  useLayoutEffect(() => {
    if (pageIdentity === undefined || pendingPageReset.current !== pageIdentity) return
    pendingPageReset.current = null
    const content = contentRef.current
    const sticky = stickyRef.current
    if (!content || !sticky) return
    const previousAnchor = content.style.overflowAnchor
    content.style.overflowAnchor = 'none'
    let active = true
    let frame = 0
    const reset = () => {
      frame = 0
      if (!active) return
      const top = Number.parseFloat(getComputedStyle(sticky).top)
      const body = document.body
      // Select can temporarily move document scrolling into a height-constrained body.
      const bodyScroll =
        getComputedStyle(body).overflowY === 'hidden' && body.scrollHeight > body.clientHeight
      const scrollTop = bodyScroll ? body.scrollTop : window.scrollY
      const target = scrollTop + content.getBoundingClientRect().top - top
      const destination = bodyScroll
        ? clampScrollTop(target, {
            documentHeight: body.scrollHeight,
            viewportHeight: body.clientHeight,
          })
        : clampWindowScrollTop(target)
      if (Math.abs(scrollTop - destination) > 0.5)
        (bodyScroll ? body : window).scrollTo({ top: destination, left: 0, behavior: 'instant' })
    }
    const schedule = () => {
      if (active && !frame) frame = requestAnimationFrame(reset)
    }
    const observer = new ResizeObserver(schedule)
    const userScroll = (event: Event) => {
      if (event instanceof WheelEvent && event.deltaY === 0) return
      if (
        event instanceof KeyboardEvent &&
        !['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ', 'Tab'].includes(
          event.key,
        )
      )
        return
      cancel()
    }
    const cancel = () => {
      if (!active) return
      active = false
      cancelAnimationFrame(frame)
      observer.disconnect()
      window.removeEventListener('scroll', schedule, true)
      for (const type of ['wheel', 'touchmove', 'keydown', 'pointerdown'])
        window.removeEventListener(type, userScroll, true)
      content.style.overflowAnchor = previousAnchor
      cancelPageReset.current = null
      schedulePageReset.current = null
    }
    cancelPageReset.current = cancel
    schedulePageReset.current = schedule
    observer.observe(content)
    observer.observe(sticky)
    const main = content.closest('main')
    if (main) observer.observe(main)
    window.addEventListener('scroll', schedule, { capture: true, passive: true })
    for (const type of ['wheel', 'touchmove', 'keydown', 'pointerdown'])
      window.addEventListener(type, userScroll, { capture: true, passive: true })
    // Keep the page start aligned through late image/layout updates and scroll-lock restoration,
    // but hand scrolling back immediately when the reader interacts.
    reset()
    schedule()
    return cancel
  }, [pageIdentity])
  const handleRecordReference = useCallback(
    (recordId: string, source: HTMLElement) => {
      cancelPageReset.current?.()
      pendingPageReset.current = null
      onRecordReference(recordId, source)
    },
    [onRecordReference],
  )
  if (!page) return <EmptyState title="当前条件下没有书面记录" />

  const changePage = (next: number) => {
    if (next === safeIndex || !visiblePages[next]) return
    cancelPageReset.current?.()
    const content = contentRef.current
    const sticky = stickyRef.current
    if (content && sticky) {
      const top = Number.parseFloat(getComputedStyle(sticky).top)
      const contentTop = content.getBoundingClientRect().top
      const stuck = contentTop <= top && Math.abs(sticky.getBoundingClientRect().top - top) < 1
      pendingPageReset.current = stuck ? visiblePages[next].page : null
      // Blurring the disabled turn button can force layout between removing the old
      // text and mounting the new page. Keep the visible portion from collapsing.
      content.dataset.stickyPage = ''
      content.style.setProperty('--written-sticky-top', `${Math.max(contentTop, top)}px`)
    }
    onPageChange(next)
  }

  const pageRecords = (members.get(recordPageKey(page.page)) || []).filter((record) =>
    matches.has(record),
  )
  const pageOption = (key: string) => {
    if (!key.includes('/')) return pageCaption(key)
    const record = members.get(key)?.[0]
    return record ? digitalPageLabel(record, hideProfanity) : pageCaption(key)
  }
  const continuation = visiblePages.flatMap((item) =>
    item.page.startsWith('continuation/') ? members.get(item.page) || [] : [],
  )
  const currentEntry = page.page.startsWith('continuation/') ? pageRecords[0] : undefined
  const previousPath = visiblePages[safeIndex - 1]?.imagePath || ''
  const nextPath = visiblePages[safeIndex + 1]?.imagePath || ''

  return (
    <Card className="written-record-frame overflow-visible rounded-none pt-0 ring-0">
      <CardContent
        ref={contentRef}
        role="region"
        aria-label="书面阅读"
        onKeyDown={(event) => {
          if (
            event.defaultPrevented ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey ||
            event.altKey ||
            !(event.target instanceof HTMLElement) ||
            !event.currentTarget.contains(event.target) ||
            event.target.closest(
              'input, textarea, select, video, [role="combobox"], [contenteditable="true"]',
            )
          )
            return
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
          event.preventDefault()
          changePage(safeIndex + (event.key === 'ArrowRight' ? 1 : -1))
        }}
        data-digital={!page.imagePath || undefined}
        className="written-record-content"
      >
        {page.imagePath && <PageImagePreloader previousPath={previousPath} nextPath={nextPath} />}
        <div ref={stickyRef} className="written-record-sticky">
          <div ref={controlsRef} className="written-record-controls">
            <Button
              variant="outline"
              className="written-page-turn"
              disabled={safeIndex <= 0}
              onClick={() => changePage(safeIndex - 1)}
            >
              <ChevronLeft aria-hidden="true" />
              <span className="max-sm:sr-only">上一页</span>
            </Button>
            <Select
              value={page.page}
              onOpenChangeComplete={(open) => {
                if (!open) {
                  schedulePageReset.current?.()
                }
              }}
              onValueChange={(value) => {
                const nextIndex = visiblePages.findIndex((item) => item.page === value)
                if (nextIndex >= 0) changePage(nextIndex)
              }}
            >
              <SelectTrigger
                aria-label="跳转书面页"
                aria-describedby="written-page-caption"
                title={pageOption(page.page)}
                className="written-page-choice"
              >
                <BookMarked className="max-sm:hidden" aria-hidden="true" />
                <span
                  className="written-page-caption"
                  id="written-page-caption"
                  aria-live="polite"
                  aria-atomic="true"
                >
                  <strong>{pageCaption(page.page)}</strong>{' '}
                  <span className="whitespace-nowrap text-meta tabular-nums text-muted-foreground">
                    {safeIndex + 1} / {visiblePages.length}
                  </span>
                </span>
              </SelectTrigger>
              <SelectContent
                role="region"
                aria-label="书面页目录"
                align="center"
                alignItemWithTrigger={false}
                className="w-80 max-w-[calc(100vw-2rem)]"
              >
                {visiblePages
                  .filter((item) => !item.page.startsWith('continuation/'))
                  .map((item) => (
                    <SelectItem
                      key={item.page}
                      value={item.page}
                      className="min-h-10 [&>span]:min-w-0 [&>span]:shrink"
                    >
                      <span className="whitespace-normal wrap-anywhere">
                        {pageOption(item.page)}
                      </span>
                    </SelectItem>
                  ))}
                <ContinuationOptions records={continuation} written />
              </SelectContent>
            </Select>
            <Button
              variant="outline"
              className="written-page-turn"
              disabled={safeIndex >= visiblePages.length - 1}
              onClick={() => changePage(safeIndex + 1)}
            >
              <span className="max-sm:sr-only">下一页</span>
              <ChevronRight aria-hidden="true" />
            </Button>
          </div>
          {page.imagePath && (
            <div className="written-record-image min-h-0 self-start">
              <SignedPageImage key={page.imagePath} path={page.imagePath} page={page.page} />
            </div>
          )}
        </div>
        <div
          key={page.page}
          className="written-record-text grid content-start motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-(--interaction-duration-slow)"
        >
          {currentEntry ? (
            <header className="written-imprint">
              <h2 className="flex items-center gap-3 font-heading text-xl font-semibold tracking-wide text-primary">
                <Send className="size-5" aria-hidden="true" />
                续篇 · {yearLabel(recordYear(currentEntry))}
              </h2>
              {safeIndex > 0 && !visiblePages[safeIndex - 1]?.page.startsWith('continuation/') && (
                <p className="mt-2 text-sm text-muted-foreground">纸页止于毕业，故事仍在继续。</p>
              )}
            </header>
          ) : (
            <h2 className="sr-only">书面记录 · {pageOption(page.page)}</h2>
          )}
          {pageRecords.map((record, index) => {
            const positions = relatedPages.get(record) || []
            const first = positions[0]
            if (first !== undefined && (first !== safeIndex || pageRecords.indexOf(record) < index))
              return (
                <Button
                  variant="link"
                  // biome-ignore lint/suspicious/noArrayIndexKey: distinct positions of a single entity on the same reviewed page.
                  key={index + recordStableKey(record)}
                  onClick={(event) =>
                    first === safeIndex
                      ? handleRecordReference(record.archiveId || record.id, event.currentTarget)
                      : changePage(first)
                  }
                >
                  接续 · 返回正文起页
                </Button>
              )
            return (
              <Fragment key={recordStableKey(record)}>
                <RecordCard
                  record={record}
                  onRecordReference={handleRecordReference}
                  showSourceAction={false}
                  jumpActions={jumpActionTarget === recordAnchor(record) ? jumpActions : undefined}
                />
                {positions.length > 1 && (
                  <nav
                    className="written-crossing flex flex-wrap items-center gap-1 text-sm text-muted-foreground"
                    aria-label="跨页原件"
                  >
                    接续于
                    {positions.slice(1).map((position) => (
                      <Button
                        key={position}
                        size="sm"
                        className="min-h-10"
                        variant="link"
                        onClick={() => changePage(position)}
                      >
                        {pageCaption(visiblePages[position]?.page || '')}
                      </Button>
                    ))}
                  </nav>
                )}
              </Fragment>
            )
          })}
          {!pageRecords.length && <EmptyState title="这张书面页没有对应的文字记录" />}
        </div>
      </CardContent>
    </Card>
  )
}

function SignedPageImage({ path, page }: { path: string; page: string }) {
  const image = useSignedAsset(path, { variant: 'preview', width: 1200 })
  const imageFailure = useBoundedImageRetry(path, image.retry)
  const dimensions = useImageDimensions(path, true, 1200) || { width: 2856, height: 4282 }
  const [ready, setReady] = useState(false)
  const ratio = dimensions.width / dimensions.height
  const preview = (
    <div
      className="relative mx-auto grid max-w-full place-items-center overflow-hidden rounded-md bg-transparent"
      style={{
        aspectRatio: `${dimensions.width} / ${dimensions.height}`,
        width: `min(100%, calc(var(--written-image-space) * ${ratio}))`,
      }}
      aria-busy={!ready && !image.error && !imageFailure.failed}
    >
      {!ready && !image.error && !imageFailure.failed && <Spinner className="size-7" />}
      {(imageFailure.failed || (image.error && !image.src)) && (
        <div className="grid gap-1 px-4 text-center text-sm text-muted-foreground">
          <p>手写页图片加载失败。</p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={imageFailure.retrying}
            aria-busy={imageFailure.retrying || undefined}
            onClick={() => void imageFailure.retryManually()}
          >
            {imageFailure.retrying ? (
              <>
                <Spinner />
                正在重试…
              </>
            ) : (
              '重试图片'
            )}
          </Button>
        </div>
      )}
      {image.src && (
        <img
          key={image.src}
          src={image.src}
          width={dimensions.width}
          height={dimensions.height}
          alt={`手写记录第 ${page} 页`}
          decoding="async"
          fetchPriority="high"
          onLoad={(event) => {
            rememberImageDimensions(path, {
              width: event.currentTarget.naturalWidth,
              height: event.currentTarget.naturalHeight,
            })
            imageFailure.markLoaded()
            setReady(true)
          }}
          onError={() => {
            setReady(false)
            imageFailure.markFailed()
          }}
          className={`absolute inset-0 size-full object-contain transition-opacity duration-(--interaction-duration-slow) ${ready && !imageFailure.failed ? 'opacity-100' : 'opacity-0'}`}
        />
      )}
    </div>
  )
  if (!ready || imageFailure.failed || !image.src) return preview
  return (
    <ImageViewer
      path={path}
      initialUrl={image.src}
      initialDimensions={dimensions}
      alt={`手写记录第 ${page} 页`}
      downloadName={`手写记录第 ${page} 页.${path.split('.').pop() || 'jpeg'}`}
      trigger={
        <Button
          type="button"
          variant="ghost"
          className="relative h-auto w-full overflow-hidden rounded-sm border border-border/70 bg-transparent p-0 shadow-none group app-interactive-surface app-interactive-media"
          aria-label={`查看手写记录第 ${page} 页大图`}
        >
          {preview}
          <span
            aria-hidden="true"
            className={`${mediaAffordanceClassName} absolute right-2 bottom-2 grid size-8 place-items-center rounded-md border bg-card/95 text-card-foreground`}
          >
            <Maximize2 />
          </span>
        </Button>
      }
    />
  )
}

function PageImagePreloader({
  previousPath,
  nextPath,
}: {
  previousPath: string
  nextPath: string
}) {
  const previous = useSignedAsset(previousPath, { variant: 'preview', width: 1200 })
  const next = useSignedAsset(nextPath, { variant: 'preview', width: 1200 })
  useEffect(() => {
    for (const src of [previous.src, next.src].filter(Boolean)) {
      const image = new Image()
      image.decoding = 'async'
      image.fetchPriority = 'low'
      image.src = src
    }
  }, [next.src, previous.src])
  return null
}
