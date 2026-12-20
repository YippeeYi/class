import { ArrowRight, KeyRound } from 'lucide-react'
import { type FormEvent, useEffect, useRef, useState } from 'react'
import { Navigate } from 'react-router'

import { ChronicleLogo } from '@/components/archive/chronicle-logo'
import { EntryPage } from '@/components/archive/entry-page'
import { Button } from '@/components/ui/button'
import { CardContent, CardDescription, CardHeader } from '@/components/ui/card'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { useAuth } from '@/features/auth/auth-context'

export function AuthPage() {
  const auth = useAuth()
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [redirectTarget, setRedirectTarget] = useState<string | null>(null)
  const redirectCaptured = useRef(false)
  const displayedError =
    error ||
    (auth.state === 'error'
      ? '无法确认本机已有的访问凭证。你可以检查网络，或输入新的邀请码重试。'
      : '')
  const pending = submitting || auth.state === 'loading'

  useEffect(() => {
    if (auth.state !== 'authenticated' || redirectCaptured.current) return
    redirectCaptured.current = true
    setRedirectTarget(auth.consumeTarget())
  }, [auth])

  if (auth.state === 'authenticated') {
    if (redirectTarget) return <Navigate to={redirectTarget} replace />
    return (
      <div
        className="grid min-h-svh place-items-center text-sm text-muted-foreground"
        role="status"
      >
        <span className="flex items-center gap-3">
          <Spinner className="size-5" />
          正在返回原页面…
        </span>
      </div>
    )
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setSubmitting(true)
    setError('')
    const result = await auth.verifyInvite(code)
    setSubmitting(false)
    if (!result.ok) setError(result.message || '验证失败。')
  }

  return (
    <EntryPage>
      <CardHeader className="gap-3 px-0">
        <ChronicleLogo className="mb-2 size-11" />
        <h1 className="font-heading text-3xl font-bold tracking-wider">进入编日史</h1>
        <CardDescription className="leading-relaxed">
          验证成功后，本浏览器获得 90 天滑动访问权限。
        </CardDescription>
      </CardHeader>
      <CardContent className="px-0">
        <form onSubmit={submit}>
          <FieldGroup>
            <Field data-invalid={Boolean(displayedError)}>
              <FieldLabel htmlFor="invite-code" className="gap-2 font-semibold">
                <KeyRound className="size-4 text-primary" aria-hidden="true" />
                邀请码
              </FieldLabel>
              <Input
                id="invite-code"
                className="h-12 bg-background/40 px-3 tracking-wider"
                value={code}
                onChange={(event) => setCode(event.target.value)}
                placeholder="CR-ABCD-EFGH-2345"
                autoComplete="one-time-code"
                required
                autoFocus
                disabled={pending}
                aria-invalid={Boolean(displayedError)}
                aria-describedby={
                  displayedError ? 'invite-code-help invite-code-error' : 'invite-code-help'
                }
              />
              <FieldDescription id="invite-code-help">请找管理员获取邀请码。</FieldDescription>
              <FieldError id="invite-code-error">{displayedError}</FieldError>
            </Field>
            <Button
              type="submit"
              size="lg"
              className="h-12 w-full gap-2 text-base tracking-widest"
              disabled={pending}
              aria-busy={pending || undefined}
            >
              {pending ? (
                <>
                  <Spinner />
                  正在验证…
                </>
              ) : (
                <>
                  进入档案
                  <ArrowRight aria-hidden="true" />
                </>
              )}
            </Button>
          </FieldGroup>
        </form>
      </CardContent>
    </EntryPage>
  )
}
