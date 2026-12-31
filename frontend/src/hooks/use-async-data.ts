import {
  createContext,
  type DependencyList,
  use,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react'
import { useDataVersion } from '@/hooks/use-data-version'

type AsyncState<T> = { data: T | null; error: Error | null; loading: boolean; refreshing: boolean }

// Each projection has its own session-local snapshot. No credentials, media handles or persisted copies.
type ReadingKey =
  | 'archive'
  | 'stream'
  | 'written'
  | 'supplements'
  | 'materials'
  | 'credits'
  | 'attempt'
  | 'links'
  | 'guess'
  | 'quizData'
  | 'linksData'
  | 'guessData'
export type ReadingSnapshot = Map<ReadingKey, { version: string; data: unknown }>
export const ReadingSnapshotContext = createContext<ReadingSnapshot | null>(null)

export function useReadingSeed<T>(
  key: ReadingKey | undefined,
  version: string,
  scope?: ReadingSnapshot,
) {
  const snapshot = scope ?? use(ReadingSnapshotContext)
  const entry = key ? snapshot?.get(key) : undefined
  const [initial] = useState(() => (entry?.version === version ? (entry.data as T) : null))
  const remember = useCallback(
    (data: T) => {
      if (!key) return
      if (data == null) snapshot?.delete(key)
      else snapshot?.set(key, { version, data })
    },
    [key, snapshot, version],
  )
  return { initial, remember }
}

export function useAsyncData<T>(
  loader: () => Promise<T>,
  dependencies: DependencyList = [],
  { business = true, readingKey }: { business?: boolean; readingKey?: ReadingKey } = {},
) {
  const version = useDataVersion(business)
  const { initial, remember } = useReadingSeed<T>(readingKey, version)
  const [revision, setRevision] = useState(0)
  const identity = useRef<DependencyList>(dependencies)
  const [state, setState] = useState<AsyncState<T>>({
    data: initial,
    error: null,
    loading: initial === null,
    refreshing: false,
  })

  // biome-ignore lint/correctness/useExhaustiveDependencies: callers explicitly define resource identity; an inline loader must not trigger requests on every render.
  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const changed =
      identity.current.length !== dependencies.length ||
      dependencies.some((value, index) => !Object.is(value, identity.current[index]))
    identity.current = dependencies
    setState((current) => ({
      data: changed ? null : current.data,
      error: null,
      loading: changed || current.data === null,
      refreshing: true,
    }))
    const refresh = () => {
      Promise.resolve()
        .then(() => (active ? loader() : null))
        .then((data) => {
          if (!active) return
          if (data !== null) remember(data)
          setState({ data, error: null, loading: false, refreshing: false })
        })
        .catch((error: unknown) => {
          if (!active) return
          setState((current) => ({
            ...current,
            error: error instanceof Error ? error : new Error(String(error)),
            loading: false,
            refreshing: false,
          }))
          // A failed refresh must not leave an open client permanently on old data.
          if (business) timer = setTimeout(refresh, 30_000)
        })
    }
    refresh()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [...dependencies, revision, version, remember])

  const retry = useCallback(() => setRevision((value) => value + 1), [])
  return { ...state, retry }
}
