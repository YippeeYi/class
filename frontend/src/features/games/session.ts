import { useCallback, useLayoutEffect, useState } from 'react'
import { useArchiveSnapshot } from '@/features/archive/archive-context'
import { useAsyncData, useReadingSeed } from '@/hooks/use-async-data'
import { useDataVersion } from '@/hooks/use-data-version'

// Keep the exact projection alongside the round. In particular, the fact
// evidence maps and the people they index must always have the same lifetime.
export function useGameResource<T>(
  key: 'quizData' | 'linksData' | 'guessData',
  load: () => Promise<T>,
) {
  const { games } = useArchiveSnapshot()
  const { initial, remember } = useReadingSeed<T>(key, useDataVersion(), games)
  const resource = useAsyncData(async () => initial ?? load(), [key])
  useLayoutEffect(() => {
    if (resource.data) remember(resource.data)
  }, [remember, resource.data])
  return { ...resource, data: initial ?? resource.data }
}

export function useGameSeed<T>(key: 'attempt' | 'links' | 'guess') {
  const { games } = useArchiveSnapshot()
  const { initial, remember } = useReadingSeed<{ state: T; scroll: { top: number } } | null>(
    key,
    useDataVersion(),
    games,
  )
  const [scroll] = useState(() => initial?.scroll ?? { top: 0 })
  const save = useCallback(
    (state: T | null) => remember(state ? { state, scroll } : null),
    [remember, scroll],
  )
  return { initial: initial?.state, remember: save, scroll }
}
