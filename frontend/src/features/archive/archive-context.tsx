import {
  createContext,
  type ReactNode,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useLocation, useNavigate } from 'react-router'
import { getStoredAccessToken } from '@/features/auth/auth-storage'
import { useDataVersion } from '@/hooks/use-data-version'
import { setRecordNavigationScope } from '@/lib/record-navigation'
import { clearDataCache, loadPeople, loadQuotes, loadRecords } from '@/services/data'
import { getSupabase } from '@/services/supabase'
import type { Person, Quote, RecordItem } from '@/types/domain'

type ArchiveData = { records: RecordItem[]; people: Person[]; quotes: Quote[] }
type ArchiveContextValue = {
  recordOrder: 'ascending' | 'descending'
  setRecordOrder: (order: 'ascending' | 'descending') => void
  full: boolean
  changeScope: (full: boolean) => void
  data: ArchiveData | null
  loading: boolean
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
  const currentRoute = useRef(location)
  currentRoute.current = location
  const navigate = useNavigate()
  const [recordOrder, setRecordOrder] = useState<'ascending' | 'descending'>('descending')
  const [full, setFull] = useState(false)
  useEffect(
    () => () => {
      window.dispatchEvent(new Event('classrecordcacheclearing'))
      setRecordNavigationScope(false)
      clearDataCache()
    },
    [],
  )
  const [fullVersion, setFullVersion] = useState('')
  const changeScope = useCallback(
    (value: boolean) => {
      window.dispatchEvent(new Event('classrecordcacheclearing'))
      clearDataCache()
      setRecordNavigationScope(value)
      const { pathname, search, hash } = currentRoute.current
      if (!value && hash.startsWith('#record-')) {
        navigate({ pathname, search, hash: '' }, { replace: true })
      }
      setFull(value)
    },
    [navigate],
  )
  useEffect(() => {
    if (!full) return
    let active = true
    let last = ''
    const verify = async () => {
      const token = getStoredAccessToken()
      const response = token
        ? await Promise.resolve(getSupabase(token).rpc('get_class_full_version')).catch(() => null)
        : null
      if (!active) return
      if (typeof response?.data !== 'string') changeScope(false)
      else {
        if (last && last !== response.data) {
          clearDataCache()
          setFullVersion(response.data)
        }
        last = response.data
      }
    }
    void verify()
    const timer = window.setInterval(verify, 60_000)
    window.addEventListener('focus', verify)
    return () => {
      active = false
      window.clearInterval(timer)
      window.removeEventListener('focus', verify)
    }
  }, [full, changeScope])
  return (
    <ScopedArchive
      key={full ? fullVersion : 'ordinary'}
      recordOrder={recordOrder}
      setRecordOrder={setRecordOrder}
      full={full}
      changeScope={changeScope}
    >
      {children}
    </ScopedArchive>
  )
}

function ScopedArchive({
  children,
  full,
  recordOrder,
  setRecordOrder,
  changeScope,
}: {
  children: ReactNode
  recordOrder: 'ascending' | 'descending'
  setRecordOrder: (order: 'ascending' | 'descending') => void
  full: boolean
  changeScope: (value: boolean) => void
}) {
  const version = useDataVersion()
  const [requested, setRequested] = useState(false)
  const [revision, setRevision] = useState(0)
  const [data, setData] = useState<ArchiveData | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<Error | null>(null)
  const ensure = useCallback(async () => {
    setRequested(true)
  }, [])
  const retry = useCallback(() => setRevision((value) => value + 1), [])

  // biome-ignore lint/correctness/useExhaustiveDependencies: version invalidates business data; data itself must not restart its loader.
  useEffect(() => {
    if (!requested) return
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    setLoading(!data)
    setError(null)
    const refresh = async () => {
      const failures: string[] = []
      const [recordsResult, peopleResult] = await Promise.allSettled([
        Promise.all([
          loadRecords({ force: revision > 0 }),
          full ? loadRecords({ hidden: true, force: revision > 0 }) : [],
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
          quotes = await loadQuotes(records)
        } catch {
          failures.push('名言')
        }
      }
      if (!active) return
      setData((current) => (failures.length && current ? current : { records, people, quotes }))
      setError(failures.length ? new Error(`以下档案数据加载失败：${failures.join('、')}`) : null)
      setLoading(false)
      if (failures.length) timer = setTimeout(() => void refresh(), 30_000)
    }
    void refresh()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [requested, revision, version, full])

  const value = useMemo(
    () => ({ data, loading, error, ensure, retry, full, recordOrder, setRecordOrder, changeScope }),
    [data, ensure, error, loading, retry, full, recordOrder, setRecordOrder, changeScope],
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
