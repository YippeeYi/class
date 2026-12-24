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
import {
  ACCESS_KEY,
  getStoredAccessToken,
  LAST_VISIT_KEY,
  REDIRECT_KEY,
  rememberFullMode,
} from '@/features/auth/auth-storage'
import { pendingPageReturn } from '@/lib/history-traversal'
import { clearAllSiteState } from '@/services/site-cache'
import { clearSupabaseClients, getSupabase } from '@/services/supabase'

const IDLE_TTL = 90 * 24 * 60 * 60 * 1000
const ABSOLUTE_TTL = 365 * 24 * 60 * 60 * 1000

type AccessRecord = {
  type: 'invite'
  token: string
  authorizedAt: string
  lastServerValidatedAt: string
}

type AuthState = 'loading' | 'authenticated' | 'anonymous' | 'error'

type AuthContextValue = {
  state: AuthState
  token: string
  verifyInvite: (code: string) => Promise<{ ok: boolean; message?: string }>
  clearAccess: () => Promise<void>
  rememberTarget: (target: string) => void
  consumeTarget: () => string
}

const AuthContext = createContext<AuthContextValue | null>(null)

function readCandidate(): { candidate: AccessRecord | null; shouldClear: boolean } {
  try {
    const raw = localStorage.getItem(ACCESS_KEY)
    const lastVisitRaw = localStorage.getItem(LAST_VISIT_KEY)
    if (!raw && !lastVisitRaw) return { candidate: null, shouldClear: false }
    const lastVisitAt = Date.parse(lastVisitRaw || '')
    if (!raw || !Number.isFinite(lastVisitAt) || Date.now() - lastVisitAt > IDLE_TTL)
      return { candidate: null, shouldClear: true }
    const item = JSON.parse(raw) as AccessRecord
    const authorizedAt = Date.parse(item.authorizedAt || '')
    if (item.type !== 'invite' || !item.token || !Number.isFinite(authorizedAt))
      return { candidate: null, shouldClear: true }
    if (Date.now() - authorizedAt > ABSOLUTE_TTL) return { candidate: null, shouldClear: true }
    return { candidate: item, shouldClear: false }
  } catch {
    return { candidate: null, shouldClear: true }
  }
}

function rememberTarget(target: string) {
  try {
    sessionStorage.setItem(REDIRECT_KEY, safeRedirectTarget(target))
  } catch {
    // Direct navigation to the guide remains available when session storage is unavailable.
  }
}

function safeRedirectTarget(target: string) {
  try {
    const url = new URL(target, window.location.origin)
    if (url.origin !== window.location.origin || !target.startsWith('/') || target.startsWith('//'))
      return '/'
    return `${url.pathname}${url.search}${url.hash}`
  } catch {
    return '/'
  }
}

function consumeTarget() {
  try {
    const target = sessionStorage.getItem(REDIRECT_KEY) || '/'
    sessionStorage.removeItem(REDIRECT_KEY)
    return safeRedirectTarget(target)
  } catch {
    return '/'
  }
}

function persistAccess(token: string, existing?: AccessRecord | null) {
  const now = new Date().toISOString()
  const item: AccessRecord = {
    type: 'invite',
    token,
    authorizedAt: existing?.token === token ? existing.authorizedAt : now,
    lastServerValidatedAt: now,
  }
  localStorage.setItem(ACCESS_KEY, JSON.stringify(item))
  localStorage.setItem(LAST_VISIT_KEY, now)
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>('loading')
  const [token, setToken] = useState('')

  const validating = useRef(false)
  const [validationRevision, setValidationRevision] = useState(0)

  const clearAccess = useCallback(async () => {
    setToken('')
    setState('anonymous')
    await clearAllSiteState()
  }, [])

  useEffect(() => {
    const revalidate = () => setValidationRevision((value) => value + 1)
    let lastCheck = -Infinity
    const visible = () => {
      if (document.visibilityState !== 'visible') return
      const candidate = readCandidate().candidate
      if (token && candidate?.token !== token) {
        rememberFullMode(false)
        setState('loading')
      } else if (validating.current || performance.now() - lastCheck < 250) return
      lastCheck = performance.now()
      revalidate()
    }
    const storage = (event: StorageEvent) => {
      if (event.key === ACCESS_KEY || event.key === null) {
        // Validation timestamps are bookkeeping, not a new access grant.
        // Do not echo identical grants back and forth between browser tabs.
        if (event.key === ACCESS_KEY && event.oldValue && event.newValue) {
          try {
            const previous = JSON.parse(event.oldValue) as AccessRecord
            const next = JSON.parse(event.newValue) as AccessRecord
            if (
              previous.type === 'invite' &&
              next.type === 'invite' &&
              previous.token &&
              previous.token === next.token &&
              previous.authorizedAt === next.authorizedAt
            )
              return
          } catch {
            /* Invalid storage still requires the existing validation path. */
          }
        }
        rememberFullMode(false)
        setState('loading')
        revalidate()
      }
    }
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) visible()
    }
    const timer = window.setInterval(visible, 60_000)
    window.addEventListener('pageshow', restore)
    window.addEventListener('storage', storage)
    window.addEventListener('online', revalidate)
    document.addEventListener('visibilitychange', visible)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('pageshow', restore)
      window.removeEventListener('storage', storage)
      window.removeEventListener('online', revalidate)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [token])

  // biome-ignore lint/correctness/useExhaustiveDependencies: validationRevision intentionally requests a full server revalidation after bfcache restoration.
  useEffect(() => {
    let active = true
    const accessState = readCandidate()
    const candidate = accessState.candidate
    if (!candidate) {
      if (accessState.shouldClear) void clearAccess()
      else {
        setToken('')
        setState('anonymous')
      }
      return
    }
    const validate = async () => {
      validating.current = true
      try {
        if (pendingPageReturn) {
          await pendingPageReturn
          if (!active || getStoredAccessToken() !== candidate.token) return
        }
        const { data, error, status } = await getSupabase(candidate.token).rpc(
          'refresh_invite_access',
          {
            input_token: candidate.token,
          },
        )
        if (!active || getStoredAccessToken() !== candidate.token) return
        if (error) {
          // A brief transport outage cannot authenticate a cold start.
          if (status === 0 && Date.now() - Date.parse(candidate.lastServerValidatedAt) < 60_000) {
            setState((current) => (current === 'authenticated' ? current : 'error'))
            return
          }
          setState('error')
          return
        }
        if (data !== true) {
          void clearAccess()
          return
        }
        persistAccess(candidate.token, candidate)
        setToken(candidate.token)
        setState('authenticated')
      } catch {
        if (active && getStoredAccessToken() === candidate.token) setState('error')
      } finally {
        if (active) validating.current = false
      }
    }
    void validate()
    return () => {
      active = false
      validating.current = false
    }
  }, [clearAccess, validationRevision])

  const verifyInvite = useCallback(async (code: string) => {
    const value = code.trim()
    if (!value) return { ok: false, message: '请输入邀请码。' }
    try {
      const { data, error } = await getSupabase().rpc('verify_invite_code', { input_code: value })
      if (error) throw error
      const result = data as { ok?: boolean; accessToken?: string } | boolean | null
      if (result === true) return { ok: false, message: '服务器未返回访问凭证，请联系管理员。' }
      if (!result || typeof result !== 'object' || !result.ok || !result.accessToken) {
        return { ok: false, message: '邀请码无效或已不可使用，请检查后重试。' }
      }
      rememberFullMode(false)
      persistAccess(result.accessToken)
      clearSupabaseClients()
      setToken(result.accessToken)
      setState('authenticated')
      return { ok: true }
    } catch {
      return { ok: false, message: '邀请码验证请求失败，请稍后重试。' }
    }
  }, [])

  const value = useMemo<AuthContextValue>(
    () => ({
      state,
      token,
      verifyInvite,
      clearAccess,
      rememberTarget,
      consumeTarget,
    }),
    [clearAccess, state, token, verifyInvite],
  )

  return <AuthContext value={value}>{children}</AuthContext>
}

export function useAuth() {
  const value = use(AuthContext)
  if (!value) throw new Error('useAuth must be used inside AuthProvider')
  return value
}
