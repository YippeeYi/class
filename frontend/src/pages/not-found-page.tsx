import { ArrowLeft, Home } from 'lucide-react'
import { Link } from 'react-router'
import { EntryPage } from '@/components/archive/entry-page'
import { buttonVariants } from '@/components/ui/button'
import { CardContent } from '@/components/ui/card'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from '@/components/ui/empty'
import { useAuth } from '@/features/auth/auth-context'

export function NotFoundPage() {
  const auth = useAuth()
  const authenticated = auth.state === 'authenticated'
  return (
    <EntryPage>
      <CardContent className="px-0">
        <Empty className="items-start gap-8 p-0 text-left">
          <EmptyHeader className="items-start gap-4">
            <span className="font-medium tracking-widest text-(--seal)">404 · 档案未收录</span>
            <EmptyTitle className="text-2xl font-semibold tracking-wider sm:text-3xl">
              <h1>这一页不存在</h1>
            </EmptyTitle>
            <EmptyDescription className="leading-7">
              你访问的地址可能已失效，或从未被收录进编日史。
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent className="w-full max-w-none">
            <Link
              to={authenticated ? '/' : '/auth'}
              className={buttonVariants({ className: 'min-h-12 w-full text-base tracking-widest' })}
            >
              {authenticated ? (
                <Home data-icon="inline-start" />
              ) : (
                <ArrowLeft data-icon="inline-start" />
              )}
              {authenticated ? '返回主页' : '返回邀请码验证'}
            </Link>
          </EmptyContent>
        </Empty>
      </CardContent>
    </EntryPage>
  )
}
