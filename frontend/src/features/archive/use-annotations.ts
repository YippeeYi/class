import { useEffect, useState } from 'react'
import { useLocation } from 'react-router'
import { annotationDraftStore } from '@/features/archive/annotation-draft'
import { getStoredAccessToken } from '@/features/auth/auth-storage'
import { getSupabase } from '@/services/supabase'

export type PublishedAnnotation = {
  id: string
  body: string
  byline: string
  published_at: string
}

type Counts = Record<string, number>
type Submission = {
  request_id: string
  body: string
  signature: string
  person_id: string | null
  nickname: string | null
}

function annotationSession(full: boolean, invalidate: () => void) {
  const token = getStoredAccessToken()
  const drafts = annotationDraftStore(token, full)
  const controller = new AbortController()
  const { signal } = controller
  const request = async (wanted: string | null, cancel?: AbortSignal, submission?: Submission) => {
    const current = () => !signal.aborted && token && token === getStoredAccessToken()
    if (!current()) throw Error('访问权限已变更。')
    const timeout = AbortSignal.timeout(15000)
    const { data, error } = await getSupabase(token)
      .rpc(submission ? 'submit_class_annotation' : 'get_class_annotations', {
        wanted,
        include_hidden: full,
        ...submission,
      })
      .abortSignal(AbortSignal.any([signal, timeout, ...(cancel ? [cancel] : [])]))
    if (!current() || cancel?.aborted) throw Error('请求已取消。')
    if (error?.code === '42501' || (!submission && !error && data === null)) {
      if (error?.code === '42501') void drafts.revoke()
      controller.abort()
      invalidate()
      throw Error('访问权限已变更。')
    }
    if (error?.code === 'PT429') throw Error('每 10 分钟最多提交 5 则，请稍后重试。')
    if (error?.code === '22023') throw Error('请检查正文和署名后重试。')
    if (error || !data || (submission && typeof data !== 'string')) {
      throw Error('请求失败，请重试。')
    }
    return data
  }
  return {
    signal,
    full,
    drafts,
    close: () => controller.abort(),
    counts: () => request(null) as Promise<Counts>,
    read: (id: string, cancel: AbortSignal) =>
      request(id, cancel) as Promise<PublishedAnnotation[]>,
    submit: (id: string, cancel: AbortSignal, draft: Submission) => request(id, cancel, draft),
  }
}

export type AnnotationSession = ReturnType<typeof annotationSession>

// One index for the reading page. No business version bump, persisted cache or per-card polling.
export function useAnnotationIndex(full: boolean, version: string) {
  const { pathname } = useLocation()
  const enabled = /^\/(records|person)\/?$/.test(pathname)
  const [index, setIndex] = useState<{
    session: AnnotationSession
    counts?: Counts
    version: string
  }>()
  useEffect(() => {
    if (!enabled) return
    let session: AnnotationSession | undefined
    let pending = false
    const clear = () => {
      session?.close()
      session = undefined
      pending = false
      setIndex(undefined)
    }
    const refresh = async () => {
      if (pending || document.hidden) return
      if (!session) {
        session = annotationSession(full, clear)
        setIndex({ session, version })
      }
      const active = session
      pending = true
      try {
        const counts = await active.counts()
        if (!active.signal.aborted) setIndex({ session: active, counts, version })
      } catch {
        if (!active.signal.aborted) setIndex({ session: active, version })
      } finally {
        if (!active.signal.aborted) pending = false
      }
    }
    void refresh()
    const timer = window.setInterval(refresh, 55000)
    window.addEventListener('classrecordcacheclearing', clear)
    window.addEventListener('pagehide', clear)
    window.addEventListener('pageshow', refresh)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      clear()
      window.clearInterval(timer)
      window.removeEventListener('classrecordcacheclearing', clear)
      window.removeEventListener('pagehide', clear)
      window.removeEventListener('pageshow', refresh)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [enabled, full, version])
  return enabled && index?.version === version ? index : undefined
}
