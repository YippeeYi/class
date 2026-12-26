import { useEffect, useRef, useState } from 'react'
import type { AnnotationDraft } from '@/features/archive/annotation-draft'
import type { AnnotationSession } from '@/features/archive/use-annotations'

type StorageEntry = Awaited<ReturnType<AnnotationSession['drafts']['open']>>
const blank: AnnotationDraft = {
  id: '',
  body: '',
  nickname: '',
  person: '',
  signature: 'anonymous',
}

function hasContent(draft: AnnotationDraft) {
  return Boolean(draft.body || draft.signature !== 'anonymous')
}

export function useAnnotationDraft(session: AnnotationSession) {
  const [draft, setDraft] = useState(blank)
  const [storage, setStorage] = useState<StorageEntry>()
  const [resume, setResume] = useState<StorageEntry['initial']>()
  const [saved, setSaved] = useState(false)
  const [checking, setChecking] = useState(false)
  const [problem, setProblem] = useState('')
  const restoring = useRef(false)
  const dirty = hasContent(draft)
  useEffect(() => {
    let active = true
    session.drafts.open().then((entry) => {
      if (!active || session.signal.aborted) return
      setStorage(entry)
      setResume(entry.initial)
    })
    return () => {
      active = false
    }
  }, [session])

  const update = (patch: Partial<AnnotationDraft>) => {
    if (
      Object.entries(patch).every(([key, value]) => draft[key as keyof AnnotationDraft] === value)
    )
      return
    const next = { ...draft, requestId: undefined, ...patch }
    setProblem('')
    setDraft(next)
    if (!storage || session.signal.aborted) return
    const content = hasContent(next)
    setSaved(storage.save(content ? next : null) && content)
  }
  const clearStorage = () => storage?.save(null)
  const discard = () => {
    clearStorage()
    setResume(undefined)
    setProblem('')
    setSaved(false)
    setDraft(blank)
  }
  const restore = async (available: boolean) => {
    if (!resume || restoring.current) return
    restoring.current = true
    setChecking(true)
    setProblem('')
    try {
      const counts = await session.counts()
      if (session.signal.aborted) return
      if (!Object.hasOwn(counts, resume.id)) {
        discard()
        setProblem('原记录已不可访问，草稿已清除。')
        return
      }
      if (!available) {
        setProblem('当前未加载原记录，请重新加载后再试。')
        return
      }
      setDraft(resume)
      setSaved(true)
      setResume(undefined)
    } catch {
      if (!session.signal.aborted) setProblem('暂时无法确认原记录的访问权限，请重试。')
    } finally {
      restoring.current = false
      setChecking(false)
    }
  }
  return {
    draft,
    dirty,
    loaded: Boolean(storage),
    resume,
    restore,
    checking,
    problem,
    update,
    saved,
    discard,
    clearStorage,
  }
}
