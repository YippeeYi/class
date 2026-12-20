import { type ReactNode, useEffect } from 'react'
import { Navigate, useLocation } from 'react-router'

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
  const target = `${location.pathname}${location.search}${location.hash}`

  useEffect(() => {
    if (auth.state === 'anonymous' || auth.state === 'error') auth.rememberTarget(target)
  }, [auth, target])

  if (auth.state === 'loading') return <AccessChecking />
  if (auth.state !== 'authenticated') return <Navigate to="/auth" replace />
  return children
}
