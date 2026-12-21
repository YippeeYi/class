import { BookDashed, CircleAlert, RotateCcw } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { useReadingPlaceholderTop } from '@/features/archive/archive-context'

export function PageSkeleton({ rows = 4 }: { rows?: number }) {
  const placeholders = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel']
  const top = useReadingPlaceholderTop()
  const skeleton = (
    <div
      className="page-loading grid divide-y bg-(--paper) px-5"
      role="status"
      aria-label="正在加载"
      aria-busy="true"
    >
      {placeholders.slice(0, rows).map((key) => (
        <div key={key} className="grid gap-3 py-6" aria-hidden="true">
          <Skeleton className="mb-1 h-4 w-1/4 rounded-sm" />
          <Skeleton className="h-3 w-full rounded-sm" />
          <Skeleton className="h-3 w-4/5 rounded-sm" />
        </div>
      ))}
    </div>
  )
  if (top <= 0) return skeleton
  return (
    <div style={{ minHeight: `calc(100dvh - 4rem + ${top}px)` }}>
      <div className="sticky top-16">{skeleton}</div>
    </div>
  )
}

export function ErrorState({
  title = '内容加载失败',
  onRetry,
  retrying = false,
}: {
  title?: string
  onRetry?: () => void
  retrying?: boolean
}) {
  return (
    <Empty className="gap-5 rounded-lg border-y border-solid bg-(--paper) py-10" role="alert">
      <EmptyHeader>
        <EmptyMedia className="text-destructive">
          <CircleAlert className="size-7" />
        </EmptyMedia>
        <EmptyTitle className="text-lg font-semibold tracking-wide">{title}</EmptyTitle>
        <EmptyDescription>请检查网络连接后重试。</EmptyDescription>
      </EmptyHeader>
      {onRetry && (
        <EmptyContent>
          <Button
            className="min-h-10 px-5"
            variant="outline"
            onClick={onRetry}
            disabled={retrying}
            aria-busy={retrying || undefined}
          >
            {retrying ? (
              <Spinner aria-hidden="true" data-icon="inline-start" />
            ) : (
              <RotateCcw data-icon="inline-start" />
            )}
            {retrying ? '重试中' : '重试'}
          </Button>
        </EmptyContent>
      )}
    </Empty>
  )
}

export function EmptyState({
  title,
  description = '暂时没有可显示的内容。',
}: {
  title: string
  description?: string
}) {
  return (
    <Empty className="rounded-lg bg-(--paper) py-12" role="status">
      <EmptyHeader>
        <EmptyMedia className="text-primary">
          <BookDashed className="size-8" />
        </EmptyMedia>
        <EmptyTitle className="text-lg font-semibold tracking-wide">{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  )
}
