import { type ReactNode, useEffect } from 'react'
import { Navigate, useLocation, useNavigate } from 'react-router'

import { ChronicleLogo } from '@/components/archive/chronicle-logo'
import { Spinner } from '@/components/ui/spinner'
import { useAuth } from '@/features/auth/auth-context'

export function AccessChecking() {
  return (
    <div className="grid min-h-svh place-items-center bg-background">
      <div role="status" className="grid justify-items-center gap-5 text-sm text-muted-foreground">
        <ChronicleLogo className="size-12" />
        <span className="flex items-center gap-2">
          <Spinner className="size-4" />
          正在验证访问权限…
        </span>
      </div>
    </div>
  )
}

export function AccessGate({ children }: { children: ReactNode }) {
  const auth = useAuth()
  const location = useLocation()
  const navigate = useNavigate()
  const target = `${location.pathname}${location.search}${location.hash}`

  useEffect(() => {
    if (auth.state === 'anonymous') auth.rememberTarget(target)
    if (auth.state !== 'error') return
    // WebKit can cancel a pending access check before pagehide. Only redirect
    // a document that is still being displayed after that navigation.
    const frame = requestAnimationFrame(() => {
      auth.rememberTarget(target)
      void navigate('/auth', { replace: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [auth, navigate, target])

  if (auth.state === 'loading' || auth.state === 'error') return <AccessChecking />
  if (auth.state !== 'authenticated') return <Navigate to="/auth" replace />
  return children
}
