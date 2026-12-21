import { Eye, FileImage, List } from 'lucide-react'
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router'

import { EmptyState, ErrorState, PageSkeleton } from '@/components/archive/async-state'
import { PageHeading } from '@/components/archive/page-heading'
import { RecordCard } from '@/components/archive/record-card'
import {
  EMPTY_RECORD_CRITERIA,
  filterRecords,
  type RecordCriteria,
  RecordFilters,
} from '@/components/archive/record-filters'
import { type RecordOrder, RecordOrderToggle } from '@/components/archive/record-order-toggle'
import { SegmentedTabsList } from '@/components/archive/segmented-tabs'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardDescription, CardTitle } from '@/components/ui/card'
import { Tabs } from '@/components/ui/tabs'
import { useArchiveSnapshot, useReadingPosition } from '@/features/archive/archive-context'
import { useContentPreferences } from '@/features/preferences/content-preferences'
import { ContinuationDirectory, RecordSectionHeading } from '@/features/records/record-directory'
import { useRecordJumpHighlight } from '@/features/records/use-record-jump-highlight'
import { loadWrittenRecordData } from '@/features/records/written-record-data'
import { WrittenRecordPages } from '@/features/records/written-record-pages'
import { useAsyncData } from '@/hooks/use-async-data'
import { useDismissOnVerticalScroll } from '@/hooks/use-dismiss-on-vertical-scroll'
import { normalizeRecordKey } from '@/lib/archive'
import { recordAnchor } from '@/lib/markup'
import { recordStableKey } from '@/lib/record-identity'
import {
  beginRecordJump,
  completeRecordJump,
  consumeRecordJump,
  consumeRecordPeriod,
  decodeRecordHash,
  type PendingRecordJump,
  replaceRecordJumpHash,
} from '@/lib/record-navigation'
import {
  buildRecordStream,
  eventRecords,
  recordChapter,
  recordPageKey,
  writtenStreamPages,
} from '@/lib/record-stream'
import {
  clampWindowScrollTop,
  scrollTargetIntoView,
  waitForWindowScrollEnd,
} from '@/lib/viewport-scroll'
import { hasAdminAccess, loadRecordStreamData, resolveHistoricalRecordFile } from '@/services/data'
import type { RecordItem } from '@/types/domain'

const recordViewItems = [
  { value: 'list', label: '按条记录', icon: List },
  { value: 'written', label: '书面记录', icon: FileImage },
] as const

function RecordJumpActions({
  sequence,
  hasOrigin,
  closing,
  onStay,
  onReturn,
  onExited,
}: {
  sequence: number
  hasOrigin: boolean
  closing: boolean
  onStay: () => void
  onReturn: () => void
  onExited: () => void
}) {
  return (
    <Card
      data-record-jump-actions="true"
      data-jump-sequence={sequence}
      data-closing={closing || undefined}
      role="group"
      aria-label="记录跳转操作"
      aria-hidden={closing || undefined}
      inert={closing || undefined}
      className="record-jump-actions mx-auto min-w-0 max-w-md gap-2 border border-border/70 bg-popover p-3 shadow-md"
      onKeyDown={(event) => {
        if (event.key === 'Escape') onStay()
      }}
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget && closing) onExited()
      }}
    >
      <CardTitle className="text-sm">已定位到来源记录</CardTitle>
      <CardDescription>
        {hasOrigin
          ? '你可以留在目标记录，或恢复跳转前的视图、筛选、书面页和滚动位置。'
          : '你可以在此继续阅读，或返回刚才的页面。'}
      </CardDescription>
      <div className="flex flex-wrap justify-end gap-2">
        <Button size="sm" variant="outline" onClick={onStay}>
          留在此处
        </Button>
        <Button size="sm" onClick={onReturn}>
          返回
        </Button>
      </div>
    </Card>
  )
}

function RecordViewControls({
  view,
  recordOrder,
  onViewChange,
  onRecordOrderChange,
}: {
  view: 'list' | 'written'
  recordOrder: RecordOrder
  onViewChange: (value: 'list' | 'written') => void
  onRecordOrderChange: (value: RecordOrder) => void
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const modeRef = useRef<HTMLDivElement>(null)
  const orderRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const root = rootRef.current
    const mode = modeRef.current
    const order = orderRef.current
    if (!root || !mode || !order) return
    const update = () => {
      const modeRight = mode.offsetLeft + mode.offsetWidth
      const orderRight = order.offsetLeft + order.offsetWidth
      root.style.setProperty('--record-view-shift-x', `${orderRight - modeRight}px`)
      root.style.setProperty('--record-view-shift-y', `${order.offsetTop - mode.offsetTop}px`)
      root.style.setProperty(
        '--record-view-controls-height',
        `${Math.max(mode.offsetTop + mode.offsetHeight, order.offsetTop + order.offsetHeight)}px`,
      )
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(root)
    observer.observe(mode)
    observer.observe(order)
    return () => observer.disconnect()
  }, [])

  return (
    <div ref={rootRef} className="record-view-controls" data-view={view}>
      <div ref={modeRef} className="record-view-mode-control">
        <Tabs value={view} onValueChange={(value) => onViewChange(value as 'list' | 'written')}>
          <SegmentedTabsList
            value={view}
            items={recordViewItems}
            ariaLabel="记录显示模式"
            triggerClassName="px-2 sm:px-3"
          />
        </Tabs>
      </div>
      <div
        ref={orderRef}
        className="record-view-order-control"
        aria-hidden={view === 'written' || undefined}
        inert={view === 'written' || undefined}
      >
        <RecordOrderToggle value={recordOrder} onValueChange={onRecordOrderChange} />
      </div>
    </div>
  )
}

function criteriaFromSearch(params: URLSearchParams): RecordCriteria {
  return {
    chapter: recordChapter(params.get('chapter')),
    year: params.get('year') || '',
    month: params.get('month') || '',
    day: params.get('day') || '',
    important: ['1', 'true'].includes(params.get('important') || ''),
    excludeDaily: ['1', 'true'].includes(params.get('excludeDaily') || ''),
    query: params.get('q') || '',
  }
}

function sameCriteria(left: RecordCriteria, right: RecordCriteria) {
  return (
    left.chapter === right.chapter &&
    left.year === right.year &&
    left.month === right.month &&
    left.day === right.day &&
    left.important === right.important &&
    left.excludeDaily === right.excludeDaily &&
    left.query === right.query
  )
}

function recordsSearch(view: 'list' | 'written', criteria: RecordCriteria) {
  const next = new URLSearchParams()
  if (view === 'written') next.set('view', 'written')
  if (criteria.query) next.set('q', criteria.query)
  if (criteria.chapter) next.set('chapter', criteria.chapter)
  if (criteria.year) next.set('year', criteria.year)
  if (criteria.month) next.set('month', criteria.month)
  if (criteria.day) next.set('day', criteria.day)
  if (criteria.important) next.set('important', '1')
  if (criteria.excludeDaily) next.set('excludeDaily', '1')
  return next.toString() ? `?${next}` : ''
}

export function RecordsPage() {
  const { hideProfanity } = useContentPreferences()
  const {
    full: hidden,
    fullRequested,
    changeScope,
    recordOrder,
    setRecordOrder,
  } = useArchiveSnapshot()
  const recordsResource = useAsyncData(() => loadRecordStreamData(hidden), [hidden])
  const location = useLocation()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const [view, setView] = useState<'list' | 'written'>('list')
  const [criteria, setCriteria] = useState<RecordCriteria>(() => criteriaFromSearch(params))
  const readingRoot = useRef<HTMLDivElement>(null)
  const chapterFrom = useRef<string | null>(null)
  useLayoutEffect(() => {
    // Only a chapter tab press moves the text. History, links and permission rechecks stay still.
    const from = chapterFrom.current
    chapterFrom.current = null
    if (from === null || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    // The track clips the shaft as it moves, keeping the tip at its full size.
    const arrows = Array.from(document.querySelectorAll<HTMLElement>('.poster-track .ink-arrow'))
      .filter((arrow) => arrow.getClientRects().length)
      .map((arrow) =>
        arrow.animate([{ translate: 'calc(-100% + 0.94em)' }, { translate: '0' }], {
          id: 'record-chapter-rule',
          duration: 420,
          easing: 'cubic-bezier(.65,0,.22,1)',
        }),
      )
    const target = readingRoot.current?.querySelector<HTMLElement>(
      view === 'list' ? '.record-register' : '.written-record-text, [data-slot="empty"]',
    )
    const order = ['', 'main', 'continuation']
    const forward = order.indexOf(criteria.chapter || '') > order.indexOf(from)
    const style = getComputedStyle(target ?? document.documentElement)
    const slide = target?.animate(
      [{ translate: forward ? 'min(4vw, 2rem)' : 'max(-4vw, -2rem)' }, { translate: '0' }],
      {
        id: 'record-chapter-move',
        duration: Number.parseFloat(style.getPropertyValue('--interaction-duration-slow')) || 200,
        easing: style.getPropertyValue('--interaction-ease-standard').trim() || 'ease-out',
      },
    )
    return () => {
      slide?.cancel()
      for (const arrow of arrows) arrow.cancel()
    }
  }, [criteria.chapter, view])
  const [pageKey, setPageKey] = useState('')
  const suppressNextLocationJump = useRef(false)
  const replaceRouteState = useCallback(
    (nextView: 'list' | 'written', nextCriteria: RecordCriteria) => {
      const permittedView = hidden ? nextView : 'list'
      setView(permittedView)
      setCriteria(nextCriteria)
      const search = recordsSearch(
        permittedView,
        fullRequested ? EMPTY_RECORD_CRITERIA : nextCriteria,
      )
      // Keep the router key stable when a private filter or page changes during a scope recheck.
      if (search === window.location.search && !location.hash) {
        suppressNextLocationJump.current = false
        if (window.location.hash) replaceRecordJumpHash('')
        return
      }
      navigate({ pathname: '/records', search, hash: '' }, { replace: true })
    },
    [fullRequested, hidden, navigate, location.hash],
  )
  const pendingJump = useRef<PendingRecordJump | null>(null)
  const jumpScroll = useRef<AbortController | null>(null)
  useEffect(
    () => () => {
      if (jumpScroll.current) {
        jumpScroll.current.abort()
        completeRecordJump()
      }
    },
    [],
  )
  const initialJumpCaptured = useRef(false)
  const observedLocationKey = useRef(location.key)
  const observedHash = useRef(location.hash)
  const [jumpRevision, setJumpRevision] = useState(0)
  const [jumpPanel, setJumpPanel] = useState<{
    targetAnchorId: string
    sequence: number
    closing: boolean
  } | null>(null)
  const [jumpOriginHref, setJumpOriginHref] = useState('')
  const [jumpOrigin, setJumpOrigin] = useState<PendingRecordJump['origin']>()
  const [jumpError, setJumpError] = useState('')
  const jumpAlert = useRef<HTMLDivElement>(null)
  const pendingReturn = useRef<{ scrollY: number; anchorId: string } | null>(null)
  const {
    focusTarget: jumpFocusTarget,
    clearHighlight: clearJumpHighlight,
    beginHighlight: beginJumpHighlight,
    fadeHighlight: fadeJumpHighlight,
  } = useRecordJumpHighlight()
  const dismissJumpPanel = useCallback(
    (targetAnchorId: string, focusTarget = false) => {
      const target = jumpFocusTarget.current
      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      if (target?.id === targetAnchorId) {
        fadeJumpHighlight(target)
        if (focusTarget) target.focus({ preventScroll: true })
      }
      setJumpPanel((current) => {
        if (current?.targetAnchorId !== targetAnchorId) return current
        return reducedMotion ? null : { ...current, closing: true }
      })
    },
    [fadeJumpHighlight, jumpFocusTarget],
  )
  useDismissOnVerticalScroll(
    Boolean(jumpPanel && !jumpPanel.closing),
    jumpFocusTarget,
    () => {
      if (jumpPanel) dismissJumpPanel(jumpPanel.targetAnchorId)
    },
    { userOnly: true },
  )
  const written = useAsyncData(async () => {
    if (!hidden || view !== 'written') return null
    return loadWrittenRecordData()
  }, [hidden, view])

  useLayoutEffect(() => {
    if (jumpError) jumpAlert.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' })
  }, [jumpError])

  const queueLocationJump = useCallback(
    (captured: PendingRecordJump | null, hash = '') => {
      const targetAnchorId = decodeRecordHash(hash)
      const next =
        captured ||
        (targetAnchorId ? { targetAnchorId, originHref: '', createdAt: Date.now() } : null)
      if (!next) return
      jumpScroll.current?.abort()
      clearJumpHighlight()
      setJumpError('')
      setJumpPanel(null)
      pendingJump.current = next
      setJumpRevision((value) => value + 1)
    },
    [clearJumpHighlight],
  )

  useEffect(() => {
    const nextView = hidden && params.get('view') === 'written' ? 'written' : 'list'
    setView((current) => (current === nextView ? current : nextView))
    if (fullRequested) return
    const nextCriteria = criteriaFromSearch(params)
    setCriteria((current) => (sameCriteria(current, nextCriteria) ? current : nextCriteria))
    if (!hidden && params.has('view')) {
      const nextParams = new URLSearchParams(params)
      nextParams.delete('view')
      navigate(
        { pathname: '/records', search: nextParams.toString() ? `?${nextParams}` : '', hash: '' },
        { replace: true },
      )
    }
  }, [fullRequested, hidden, navigate, params])
  useEffect(() => {
    if (observedLocationKey.current === location.key) return
    observedLocationKey.current = location.key
    if (!initialJumpCaptured.current) return
    if (suppressNextLocationJump.current) {
      suppressNextLocationJump.current = false
      observedHash.current = location.hash
      return
    }
    const hashChanged = observedHash.current !== location.hash
    observedHash.current = location.hash
    queueLocationJump(consumeRecordJump(), hashChanged ? location.hash : '')
  }, [location.hash, location.key, queueLocationJump])
  useEffect(() => {
    // Native fragment entries can share the same router key. The popstate guard
    // captures the target first, so only consume a jump the router did not take.
    const onHashChange = () => {
      if (initialJumpCaptured.current) queueLocationJump(consumeRecordJump())
    }
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [queueLocationJump])
  // biome-ignore lint/correctness/useExhaustiveDependencies: route changes reset a partially typed sequence.
  useEffect(() => {
    let buffer = ''
    let active = true
    let unlocking = false
    let wantsFull = false
    const reset = () => {
      buffer = ''
    }
    const listener = async (event: KeyboardEvent) => {
      if (event.key === 'Shift') return
      if (
        event.isComposing ||
        event.repeat ||
        event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        !/^[a-z]$/i.test(event.key) ||
        event
          .composedPath()
          .some(
            (node) =>
              node instanceof HTMLElement &&
              (node.isContentEditable || node.matches('input,textarea,select,[role="textbox"]')),
          )
      ) {
        reset()
        return
      }
      const sequence = 'qibaishihuaxia'
      buffer = (buffer + event.key.toLowerCase()).slice(-sequence.length)
      if (buffer !== sequence) return
      reset()
      if (fullRequested) {
        changeScope(false)
        return
      }
      wantsFull = !wantsFull
      if (unlocking) return
      unlocking = true
      try {
        if ((await hasAdminAccess().catch(() => false)) && active && wantsFull) changeScope(true)
      } finally {
        unlocking = false
        wantsFull = false
      }
    }
    window.addEventListener('keydown', listener)
    window.addEventListener('blur', reset)
    window.addEventListener('compositionstart', reset)
    return () => {
      active = false
      window.removeEventListener('keydown', listener)
      window.removeEventListener('blur', reset)
      window.removeEventListener('compositionstart', reset)
    }
  }, [fullRequested, changeScope, location.pathname])

  const streamData = recordsResource.data
  const stream = useMemo(
    () => buildRecordStream(streamData?.records || [], streamData?.positions || [], hidden),
    [hidden, streamData],
  )
  const paperRecords = useMemo(
    () =>
      new Set(
        stream
          .filter((group) => group.page && !group.page.includes('/'))
          .flatMap((group) => group.records),
      ),
    [stream],
  )
  const writtenPages = useMemo(
    () => writtenStreamPages(written.data?.pages || [], stream, hidden),
    [hidden, written.data, stream],
  )
  const records = useMemo(() => eventRecords(stream), [stream])
  const sources = records
  const matched = useMemo(
    () => filterRecords(sources, criteria, hideProfanity),
    [criteria, hideProfanity, sources],
  )
  const filtered = useMemo(
    () => (recordOrder === 'descending' ? [...matched].reverse() : matched),
    [matched, recordOrder],
  )
  const activeFilter = Object.values(criteria).some(Boolean)
  const visiblePages = useMemo(() => {
    if (!activeFilter) return writtenPages
    const matches = new Set(matched)
    const pages = new Set(
      stream
        .filter((item) => item.records.some((record) => matches.has(record)))
        .map((item) => item.page),
    )
    return writtenPages.filter((page) => pages.has(recordPageKey(page.page)))
  }, [activeFilter, matched, stream, writtenPages])
  const pageIndex = Math.max(
    0,
    visiblePages.findIndex((item) => recordPageKey(item.page) === recordPageKey(pageKey)),
  )
  const setPageIndex = useCallback(
    (index: number) => {
      setPageKey(visiblePages[index]?.page || '')
    },
    [visiblePages],
  )
  const returning = useReadingPosition(
    { criteria, pageKey, view },
    Boolean(streamData) && (view !== 'written' || Boolean(written.data)),
    (saved) => {
      setCriteria(saved.criteria)
      setPageKey(saved.pageKey)
      setView(hidden ? saved.view : 'list')
    },
  )
  useLayoutEffect(() => {
    // A scope recheck can remount this route before the verified records arrive.
    if (initialJumpCaptured.current || (fullRequested && !hidden) || !recordsResource.data) return
    initialJumpCaptured.current = true
    const period = consumeRecordPeriod()
    if (period && hidden) setCriteria(criteriaFromSearch(period))
    const captured = consumeRecordJump()
    // The popstate guard temporarily removed the old fragment. A reader may
    // have scrolled away from that target before leaving this history entry.
    if (
      returning &&
      captured &&
      !captured.originHref &&
      records.some((record) => recordAnchor(record) === captured.targetAnchorId)
    ) {
      replaceRecordJumpHash(captured.targetAnchorId)
      completeRecordJump()
      return
    }
    queueLocationJump(captured, location.hash)
  }, [
    fullRequested,
    hidden,
    location.hash,
    recordsResource.data,
    queueLocationJump,
    returning,
    records,
  ])
  const recordNavigation = useRef({
    view,
    pageKey,
    criteria,
    records,
    matched,
    stream,
  })
  recordNavigation.current = {
    view,
    pageKey: visiblePages[pageIndex]?.page || '',
    criteria,
    records,
    matched,
    stream,
  }

  const navigateToRecord = useCallback(
    (recordId: string, source: HTMLElement, openWritten = false) => {
      const state = recordNavigation.current
      const normalized = normalizeRecordKey(recordId)
      const target = state.records.find((record) =>
        [record.fileName, record.id, record.archiveId].some(
          (value) => value && normalizeRecordKey(value) === normalized,
        ),
      )
      if (!target) {
        setJumpError('未找到要跳转的记录，请检查正文中的记录标记。')
        return
      }
      const targetView = openWritten && hidden ? 'written' : state.view
      const targetCriteria = state.matched.includes(target)
        ? state.criteria
        : {
            ...EMPTY_RECORD_CRITERIA,
            chapter: state.criteria.chapter ? target.chapter || 'main' : '',
          }
      const anchor = recordAnchor(target)
      beginRecordJump()
      setJumpError('')
      setJumpPanel(null)
      const sourceRecord = source.closest<HTMLElement>('[id^="record-"]')
      pendingJump.current = {
        targetAnchorId: anchor,
        originHref: '',
        createdAt: Date.now(),
        origin: {
          view: state.view,
          pageKey: state.pageKey,
          criteria: { ...state.criteria },
          anchorId: sourceRecord?.id || source.id,
          scrollY: window.scrollY,
        },
      }
      if (targetView === 'written') {
        setPageKey(state.stream.find((group) => group.records.includes(target))?.page || '')
      }
      setJumpRevision((value) => value + 1)
      suppressNextLocationJump.current = true
      replaceRouteState(targetView, targetCriteria)
    },
    [hidden, replaceRouteState],
  )

  const navigateToWrittenSource = useCallback(
    (target: RecordItem, source: HTMLElement) => {
      navigateToRecord(target.archiveId || target.id, source, true)
    },
    [navigateToRecord],
  )

  const loading = recordsResource.loading

  // biome-ignore lint/correctness/useExhaustiveDependencies: jumpRevision re-runs the locator after a same-page route stores a new pending jump in the ref.
  useLayoutEffect(() => {
    const pending = pendingJump.current
    // A same-route list → written navigation renders once before useAsyncData's
    // dependency effect can mark the new written resource as loading. Waiting
    // for actual data (instead of the loading flag alone) keeps the pending
    // anchor alive until its page has mounted.
    if (loading || (view === 'written' && (written.loading || !written.data)) || !pending) return
    if (!pending.targetAnchorId) return
    if (
      /^record-\d{4}-\d{2}-\d{2}-\d+(?:\.json)?$/.test(pending.targetAnchorId) &&
      !document.getElementById(pending.targetAnchorId)
    ) {
      const file = pending.targetAnchorId.slice('record-'.length)
      pending.targetAnchorId = ''
      void resolveHistoricalRecordFile(file, hidden)
        .catch(() => '')
        .then((id) => {
          if (pendingJump.current !== pending) return
          pending.targetAnchorId = id ? `record-${id}` : 'record-unavailable'
          setJumpRevision((value) => value + 1)
        })
      return
    }
    const target = document.getElementById(pending.targetAnchorId)
    const targetRecord = records.find((record) => recordAnchor(record) === pending.targetAnchorId)
    if (!target) {
      if (targetRecord && !matched.includes(targetRecord)) {
        replaceRouteState(view, EMPTY_RECORD_CRITERIA)
        return
      }
      if (targetRecord && view === 'written') {
        const targetPage = stream.find((group) => group.records.includes(targetRecord))?.page
        const targetPageIndex = visiblePages.findIndex(
          (page) => recordPageKey(page.page) === targetPage,
        )
        if (targetPageIndex >= 0 && targetPageIndex !== pageIndex) {
          setPageIndex(targetPageIndex)
          return
        }
      }
      pendingJump.current = null
      completeRecordJump()
      setJumpError('未找到要跳转的记录，请检查来源是否仍然存在。')
      return
    }
    pendingJump.current = null
    jumpFocusTarget.current = target
    jumpScroll.current?.abort()
    const scrollCompletion = new AbortController()
    jumpScroll.current = scrollCompletion
    // The semantic target state starts before movement, so the border is
    // already present as the record enters the viewport. It must not depend on
    // a browser-specific scrollend event that may be skipped after user input.
    beginJumpHighlight(target)
    const destination = scrollTargetIntoView(target, 'smooth')
    replaceRecordJumpHash(pending.targetAnchorId)
    if (pending.originHref) {
      setJumpOriginHref(pending.originHref)
    }
    setJumpOrigin(pending.origin)
    void waitForWindowScrollEnd(destination, scrollCompletion.signal).then((reachedDestination) => {
      if (!scrollCompletion.signal.aborted) {
        jumpScroll.current = null
        completeRecordJump()
        if (!reachedDestination) fadeJumpHighlight(target)
        if (reachedDestination && target.isConnected && (pending.originHref || pending.origin)) {
          target.focus({ preventScroll: true })
          setJumpPanel({
            targetAnchorId: pending.targetAnchorId,
            sequence: jumpRevision,
            closing: false,
          })
        }
      }
    })
  }, [
    beginJumpHighlight,
    fadeJumpHighlight,
    filtered,
    hidden,
    jumpRevision,
    loading,
    pageIndex,
    records,
    stream,
    view,
    written.data,
    visiblePages,
    matched,
    replaceRouteState,
    setPageIndex,
    written.loading,
  ])

  // biome-ignore lint/correctness/useExhaustiveDependencies: filtered/pageIndex are render-completion signals for restoring an exact pre-jump scroll position.
  useLayoutEffect(() => {
    const pending = pendingReturn.current
    if (!pending || loading || (view === 'written' && written.loading)) return
    pendingReturn.current = null
    window.scrollTo({
      top: clampWindowScrollTop(pending.scrollY),
      left: 0,
      behavior: 'auto',
    })
    const originTarget = pending.anchorId ? document.getElementById(pending.anchorId) : null
    if (originTarget) originTarget.focus({ preventScroll: true })
  }, [filtered, loading, pageIndex, view, written.loading])

  const returnToOrigin = () => {
    clearJumpHighlight(jumpFocusTarget.current)
    setJumpPanel(null)
    if (jumpOrigin) {
      jumpFocusTarget.current = null
      pendingReturn.current = {
        scrollY: jumpOrigin.scrollY,
        anchorId: jumpOrigin.anchorId,
      }
      setPageKey(jumpOrigin.pageKey)
      setJumpOrigin(undefined)
      setJumpOriginHref('')
      suppressNextLocationJump.current = true
      replaceRouteState(jumpOrigin.view, jumpOrigin.criteria)
      return
    }
    if (!jumpOriginHref) return
    try {
      const url = new URL(jumpOriginHref)
      if (url.origin !== window.location.origin) return
      if (window.history.state?.idx > 0) navigate(-1)
      else if (url.pathname.startsWith(import.meta.env.BASE_URL)) {
        navigate(
          `/${url.pathname.slice(import.meta.env.BASE_URL.length)}${url.search}${url.hash}`,
          { replace: true },
        )
      }
    } catch {
      // Ignore malformed session data.
    }
  }
  const jumpActions = jumpPanel ? (
    <RecordJumpActions
      key={jumpPanel.sequence}
      sequence={jumpPanel.sequence}
      hasOrigin={Boolean(jumpOrigin)}
      closing={jumpPanel.closing}
      onStay={() => dismissJumpPanel(jumpPanel.targetAnchorId, true)}
      onReturn={returnToOrigin}
      onExited={() =>
        setJumpPanel((current) =>
          current?.sequence === jumpPanel.sequence && current.closing ? null : current,
        )
      }
    />
  ) : undefined
  return (
    <div ref={readingRoot} className={view === 'list' ? 'record-index' : 'record-book'}>
      <PageHeading
        title="记录"
        compact
        className="record-index-actions"
        actions={
          hidden ? (
            <RecordViewControls
              view={view}
              recordOrder={recordOrder}
              onViewChange={(value) => {
                setJumpPanel(null)
                replaceRouteState(value, criteria)
              }}
              onRecordOrderChange={setRecordOrder}
            />
          ) : (
            <>
              <span
                className="text-sm text-muted-foreground tabular-nums sm:min-w-22 sm:text-right"
                role="status"
              >
                {!loading && !recordsResource.error && `${filtered.length} 条记录`}
              </span>
              <RecordOrderToggle value={recordOrder} onValueChange={setRecordOrder} />
            </>
          )
        }
      />
      {hidden && (
        <Alert className="record-scope mb-4">
          <Eye />
          <AlertTitle>隐藏记录模式</AlertTitle>
          <AlertDescription>
            显示全部记录（含隐藏内容）；退出或刷新后恢复未隐藏记录。
          </AlertDescription>
          <AlertAction className="top-1/2 -translate-y-1/2">
            <Button
              size="sm"
              className="min-h-9 shrink-0"
              variant="outline"
              onClick={() => {
                changeScope(false)
                replaceRouteState('list', criteria)
                setPageKey('')
              }}
            >
              退出
            </Button>
          </AlertAction>
        </Alert>
      )}
      {jumpError && (
        <Alert ref={jumpAlert} variant="destructive" className="mb-5 scroll-mt-24" role="alert">
          <AlertDescription className="flex items-center justify-between gap-3">
            {jumpError}
            <Button size="xs" variant="outline" onClick={() => setJumpError('')}>
              关闭
            </Button>
          </AlertDescription>
        </Alert>
      )}
      <RecordFilters
        records={sources}
        value={criteria}
        onChange={(value) => {
          if (value !== EMPTY_RECORD_CRITERIA && value.chapter !== criteria.chapter) {
            chapterFrom.current = criteria.chapter || ''
          }
          setJumpError('')
          setJumpPanel(null)
          replaceRouteState(view, value)
          setPageKey('')
        }}
      />
      {loading && <PageSkeleton rows={5} />}
      {recordsResource.error && <ErrorState title="记录加载失败" onRetry={recordsResource.retry} />}
      {!loading && !recordsResource.error && view === 'list' && (
        <div className="record-register">
          {filtered.length ? (
            filtered.map((record, index) => (
              <Fragment key={recordStableKey(record)}>
                <RecordSectionHeading records={filtered} index={index}>
                  {index === 0 && (
                    <ContinuationDirectory records={filtered} onJump={navigateToRecord} />
                  )}
                </RecordSectionHeading>
                <RecordCard
                  record={record}
                  onRecordReference={navigateToRecord}
                  onSourceAction={hidden ? navigateToWrittenSource : undefined}
                  showSourceAction={
                    hidden && (paperRecords.has(record) || record.sourceKind === 'digital')
                  }
                  jumpActions={
                    jumpPanel?.targetAnchorId === recordAnchor(record) ? jumpActions : undefined
                  }
                />
              </Fragment>
            ))
          ) : criteria.chapter === 'continuation' &&
            !records.some((record) => record.chapter === 'continuation') ? (
            <EmptyState title="续篇尚未落笔" description="毕业后的故事将在这里按自然年收录。" />
          ) : (
            <EmptyState title="没有匹配的记录" description="请调整日期、关键词或其他筛选条件。" />
          )}
        </div>
      )}
      {!loading &&
        !recordsResource.error &&
        view === 'written' &&
        (written.loading || (!written.data && !written.error) ? (
          <PageSkeleton rows={2} />
        ) : written.error ? (
          <ErrorState title="书面记录加载失败" onRetry={written.retry} />
        ) : (
          <WrittenRecordPages
            pages={visiblePages}
            stream={stream}
            matched={matched}
            pageIndex={pageIndex}
            onPageChange={(index) => {
              setJumpPanel(null)
              setPageIndex(index)
              replaceRecordJumpHash('')
            }}
            onRecordReference={navigateToRecord}
            jumpActionTarget={jumpPanel?.targetAnchorId}
            jumpActions={jumpActions}
          />
        ))}
    </div>
  )
}
