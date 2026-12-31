import {
  createContext,
  type ReactNode,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useLocation, useNavigate } from 'react-router'
import { useAnnotationIndex } from '@/features/archive/use-annotations'
import { AccessChecking } from '@/features/auth/access-gate'
import {
  getStoredAccessToken,
  rememberFullMode,
  requestedFullMode,
} from '@/features/auth/auth-storage'
import {
  type ReadingSnapshot,
  ReadingSnapshotContext,
  useReadingSeed,
} from '@/hooks/use-async-data'
import { useDataVersion } from '@/hooks/use-data-version'
import { setRecordNavigationScope } from '@/lib/record-navigation'
import { clampWindowScrollTop } from '@/lib/viewport-scroll'
import { clearDataCache, loadPeople, loadQuotes, loadRecords } from '@/services/data'
import { getSupabase } from '@/services/supabase'
import type { Person, Quote, RecordItem } from '@/types/domain'

type ArchiveData = { records: RecordItem[]; people: Person[]; quotes: Quote[] }
type GuideSeed = { data: ArchiveData; version: string }
type ReadingPositions = Map<string, { key: string; state: unknown; scrollY: number }[]>
type ArchiveContextValue = {
  games: ReadingSnapshot
  annotations: ReturnType<typeof useAnnotationIndex>
  positions: ReadingPositions
  recordOrder: 'ascending' | 'descending'
  setRecordOrder: (order: 'ascending' | 'descending') => void
  full: boolean
  fullRequested: boolean
  changeScope: (full: boolean) => void
  data: ArchiveData | null
  loading: boolean
  retrying: boolean
  error: Error | null
  ensure: () => Promise<void>
  retry: () => void
}
const ArchiveContext = createContext<ArchiveContextValue | null>(null)

export function ArchiveProvider({ children }: { children: ReactNode }) {
  return <SessionArchive>{children}</SessionArchive>
}

function SessionArchive({ children }: { children: ReactNode }) {
  const location = useLocation()
  const navigate = useNavigate()
  // BrowserRouter's navigate function changes with the route. Navigation must
  // not restart the permission check or clear the current reader.
  const currentRoute = useRef({ location, navigate })
  useLayoutEffect(() => {
    currentRoute.current = { location, navigate }
  }, [location, navigate])
  const [recordOrder, setRecordOrder] = useState<'ascending' | 'descending'>('descending')
  const [token] = useState(getStoredAccessToken)
  const [fullRequested, setFullRequested] = useState(requestedFullMode)
  const requestedScope = useRef(fullRequested)
  useEffect(() => {
    const rememberOffset = () => {
      // Some browsers recreate the document on Back. Keep only the ordinary
      // scroll offset on that history entry, never filters or protected data.
      try {
        const state = window.history.state
        const readingTop = requestedScope.current ? 0 : window.scrollY
        window.history.replaceState({ ...state, readingTop }, '')
      } catch {
        // A frozen document may no longer be allowed to update history.
      }
    }
    window.addEventListener('pagehide', rememberOffset)
    return () => window.removeEventListener('pagehide', rememberOffset)
  }, [])
  const [fullVersion, setFullVersion] = useState('')
  const full = fullRequested && Boolean(fullVersion)
  useEffect(
    () => () => {
      window.dispatchEvent(new Event('classrecordcacheclearing'))
      setRecordNavigationScope(false)
      clearDataCache()
    },
    [],
  )
  // Only the ordinary guide can seed a mode change. Never copy a full
  // projection back into the ordinary reader, even on a rejected check.
  const [ordinaryGuide, setOrdinaryGuide] = useState<GuideSeed>()
  const guide = ['/', '/guide', '/guide/'].includes(location.pathname)
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new grant version invalidates all full reading seeds.
  const snapshot = useMemo<ReadingSnapshot>(() => new Map(), [fullVersion])
  const [positions] = useState<ReadingPositions>(() => new Map())
  const changeScope = useCallback(
    (value: boolean, seed?: GuideSeed) => {
      if (value) setOrdinaryGuide(seed)
      positions.clear()
      setFullVersion('')
      window.dispatchEvent(new Event('classrecordcacheclearing'))
      clearDataCache()
      setRecordNavigationScope(value)
      const { location, navigate } = currentRoute.current
      const { pathname, search, hash } = location
      if (!value && hash.startsWith('#record-')) {
        navigate({ pathname, search, hash: '' }, { replace: true })
      }
      requestedScope.current = value
      rememberFullMode(value)
      setFullRequested(value)
    },
    [positions],
  )
  useEffect(() => {
    if (!fullRequested) return
    let active = true
    let request: AbortController | undefined
    let verifiedVersion = ''
    let deadline = 0
    let expiry: number | undefined
    let lastResume = -Infinity
    setRecordNavigationScope(true)
    const suspend = () => {
      window.clearTimeout(expiry)
      request?.abort()
      request = undefined
      if (!deadline) return
      deadline = 0
      setOrdinaryGuide(undefined)
      setFullVersion('')
      window.dispatchEvent(new Event('classrecordcacheclearing'))
      clearDataCache()
    }
    const verify = async (resume = false) => {
      if (!active || !requestedScope.current) return
      if (!token || token !== getStoredAccessToken()) return changeScope(false)
      // Timers can be frozen while the page is in the background.
      if (deadline && Date.now() >= deadline) suspend()
      if (document.visibilityState === 'hidden' || request) return
      if (resume && deadline && performance.now() - lastResume < 250) return
      if (resume) lastResume = performance.now()
      const controller = new AbortController()
      request = controller
      const started = Date.now()
      const timeout = window.setTimeout(() => {
        if (request !== controller) return
        controller.abort()
        if (active && requestedScope.current) changeScope(false)
      }, 5_000)
      try {
        const { data, error, status } = await getSupabase(token)
          .rpc('get_class_full_version')
          .abortSignal(controller.signal)
        if (!active || !requestedScope.current || controller.signal.aborted) return
        if (token !== getStoredAccessToken() || Date.now() - started >= 5_000)
          return changeScope(false)
        // A transport failure never extends the last confirmed grant.
        if (error && status === 0 && Date.now() < deadline) return
        if (error || typeof data !== 'string' || !data) return changeScope(false)
        if (verifiedVersion && verifiedVersion !== data) {
          positions.clear()
          window.dispatchEvent(new Event('classrecordcacheclearing'))
          clearDataCache()
        }
        verifiedVersion = data
        setFullVersion(data)
        window.clearTimeout(expiry)
        deadline = started + 60_000
        expiry = window.setTimeout(() => {
          suspend()
          void verify()
        }, deadline - Date.now())
      } catch {
        if (active && requestedScope.current && !controller.signal.aborted) changeScope(false)
      } finally {
        window.clearTimeout(timeout)
        if (request === controller) request = undefined
      }
    }
    const resume = () => void verify(true)
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) resume()
    }
    const online = () => void verify()
    void verify()
    const timer = window.setInterval(() => verify(), 55_000)
    window.addEventListener('focus', resume)
    window.addEventListener('pageshow', restore)
    window.addEventListener('pagehide', suspend)
    window.addEventListener('online', online)
    document.addEventListener('visibilitychange', resume)
    return () => {
      active = false
      request?.abort()
      window.clearTimeout(expiry)
      window.clearInterval(timer)
      window.removeEventListener('focus', resume)
      window.removeEventListener('pageshow', restore)
      window.removeEventListener('pagehide', suspend)
      window.removeEventListener('online', online)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [fullRequested, changeScope, token, positions])
  if (fullRequested && !full && !(guide && ordinaryGuide)) return <AccessChecking />
  return (
    <ReadingSnapshotContext value={full ? snapshot : null}>
      <ScopedArchive
        key={full ? `full:${fullVersion}` : 'ordinary'}
        guideSeed={guide ? ordinaryGuide : undefined}
        positions={positions}
        recordOrder={recordOrder}
        setRecordOrder={setRecordOrder}
        full={full}
        fullRequested={fullRequested}
        changeScope={changeScope}
      >
        {children}
      </ScopedArchive>
    </ReadingSnapshotContext>
  )
}

function ScopedArchive({
  guideSeed,
  children,
  positions,
  full,
  fullRequested,
  recordOrder,
  setRecordOrder,
  changeScope,
}: {
  children: ReactNode
  guideSeed?: GuideSeed
  positions: ReadingPositions
  recordOrder: 'ascending' | 'descending'
  setRecordOrder: (order: 'ascending' | 'descending') => void
  full: boolean
  fullRequested: boolean
  changeScope: (value: boolean, seed?: GuideSeed) => void
}) {
  const version = useDataVersion()
  // The archive tree already remounts on grant changes. Drop even off-route
  // games when the business version changes or a scope check starts.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each scope/version owns one in-memory projection.
  const games = useMemo<ReadingSnapshot>(() => new Map(), [version, fullRequested])
  const annotations = useAnnotationIndex(full, version)
  const [requested, setRequested] = useState(false)
  const [revision, setRevision] = useState(0)
  const { initial, remember } = useReadingSeed<ArchiveData>('archive', version)
  const [data, setData] = useState<ArchiveData | null>(initial)
  const displayed = data ?? (guideSeed?.version === version ? guideSeed.data : null)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<Error | null>(null)
  const ensure = useCallback(async () => {
    setRequested(true)
  }, [])
  const retry = useCallback(() => setRevision((value) => value + 1), [])

  // biome-ignore lint/correctness/useExhaustiveDependencies: version invalidates business data.
  useEffect(() => {
    if (!requested) return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = async () => {
      // Keep the error until refresh settles. Partial data can contain empty fallback lists.
      setRefreshing(true)
      const failures: string[] = []
      const [recordsResult, peopleResult] = await Promise.allSettled([
        Promise.all([
          loadRecords({ complete: full, force: revision > 0 }),
          full ? loadRecords({ hidden: true, complete: true, force: revision > 0 }) : [],
        ]).then(([visible, hidden]) => [...visible, ...hidden]),
        loadPeople(revision > 0),
      ])
      const records = recordsResult.status === 'fulfilled' ? recordsResult.value : []
      const people = peopleResult.status === 'fulfilled' ? peopleResult.value : []
      if (recordsResult.status === 'rejected') failures.push('记录')
      if (peopleResult.status === 'rejected') failures.push('人物')
      if (!active) return
      let quotes: Quote[] = []
      if (recordsResult.status === 'fulfilled') {
        try {
          quotes = await loadQuotes(records, full)
        } catch {
          failures.push('名言')
        }
      }
      if (!active) return
      const next = { records, people, quotes }
      if (!failures.length) remember(next)
      setData((current) => (failures.length && current ? current : next))
      setError(failures.length ? new Error(`以下档案数据加载失败：${failures.join('、')}`) : null)
      setRefreshing(false)
      if (failures.length) timer = setTimeout(() => void refresh(), 30_000)
    }
    void refresh()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [requested, revision, version, full, remember])

  const retrying = refreshing && Boolean(error)
  const value = useMemo(
    () => ({
      positions,
      games,
      annotations,
      data: displayed,
      loading: !displayed,
      retrying,
      error,
      ensure,
      retry,
      full,
      fullRequested,
      recordOrder,
      setRecordOrder,
      changeScope: (value: boolean) =>
        changeScope(value, !full && data && !error ? { data, version } : undefined),
    }),
    [
      positions,
      games,
      annotations,
      displayed,
      version,
      data,
      ensure,
      error,
      retrying,
      retry,
      full,
      fullRequested,
      recordOrder,
      setRecordOrder,
      changeScope,
    ],
  )
  return <ArchiveContext value={value}>{children}</ArchiveContext>
}

export function useArchive() {
  const archive = useArchiveSnapshot()
  useEffect(() => {
    void archive.ensure()
  }, [archive.ensure])
  return archive
}
export function useArchiveSnapshot() {
  const archive = use(ArchiveContext)
  if (!archive) throw new Error('useArchiveSnapshot must be used inside ArchiveProvider')
  return archive
}

// Keep visits in this tab only. A pending permission check cannot read or
// overwrite the verified reader's positions, and changing scope clears them.
function useReadingEntry() {
  const { positions, full, fullRequested } = useArchiveSnapshot()
  const { key, pathname } = useLocation()
  const checking = fullRequested && !full
  const [visit] = useState(() => {
    const saved = checking ? undefined : positions.get(pathname)?.find((entry) => entry.key === key)
    const previous = window.history.state?.readingTop
    const restoredTop =
      !fullRequested &&
      Number.isFinite(previous) &&
      previous > 0 &&
      (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)
        ?.type === 'back_forward'
        ? previous
        : 0
    return { key, saved, top: checking ? window.scrollY : (saved?.scrollY ?? restoredTop) }
  })
  const top = visit.key === key ? visit.top : 0
  return { checking, saved: visit.saved, positions, key, pathname, top }
}

// A short loading state must not clamp the document back to the top during a
// recheck. Only the current viewport offset is available to the ordinary reader.
export function useReadingPlaceholderTop() {
  const { top } = useReadingEntry()
  useLayoutEffect(() => {
    // WebKit can reset the offset when removing a focused field or an image
    // before its replacement has mounted. Align the placeholder before paint.
    if (top > 0) window.scrollTo({ top, behavior: 'instant' })
  }, [top])
  return top
}

export function useReadingPosition<T>(
  state: T,
  ready: boolean,
  restore: (saved: T) => void,
  historyDepth = 1,
) {
  const { checking, saved, positions, key, pathname, top } = useReadingEntry()
  const pending = useRef(saved?.scrollY ?? (top > 0 ? top : undefined))
  // The ordinary results can be shorter than the verified page, even after
  // the skeleton is gone. Reserve the current viewport until the check settles.
  useLayoutEffect(() => {
    if (!checking || top <= 0) return
    const content = document.getElementById('page-content')
    if (!content) return
    const previous = content.style.minHeight
    content.style.minHeight = `calc(100dvh - 4rem + ${top}px)`
    content.dataset.readingCheck = ''
    // Removing a focused field can reset WebKit's viewport even on a warm return.
    if (window.scrollY !== top) window.scrollTo({ top, behavior: 'instant' })
    return () => {
      content.style.minHeight = previous
      delete content.dataset.readingCheck
    }
  }, [checking, top])
  // Measure the filtered DOM, after the restored controls have committed.
  const [restored, setRestored] = useState(!saved)
  // biome-ignore lint/correctness/useExhaustiveDependencies: only restore on entry, never on filter edits.
  useLayoutEffect(() => {
    if (!saved) return
    restore(saved.state as T)
    setRestored(true)
  }, [saved])
  useLayoutEffect(() => {
    if (checking || !ready || !restored) return
    if (pending.current !== undefined) {
      window.scrollTo({ top: clampWindowScrollTop(pending.current), behavior: 'instant' })
      pending.current = undefined
    }
    const entry = { key, state, scrollY: 0 }
    const previous = positions.get(pathname) || []
    positions.set(
      pathname,
      [entry, ...previous.filter((item) => item.key !== key)].slice(0, historyDepth),
    )
    return () => {
      entry.scrollY = window.scrollY
    }
  }, [checking, historyDepth, key, pathname, positions, ready, restored, state])
  // Rechecking is not a fresh entry. Do not replay autofocus or anchor scrolling.
  return checking || Boolean(saved) || top > 0
}
