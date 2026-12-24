import type { ComponentProps } from 'react'
import { Card } from '@/components/ui/card'
import { cn } from '@/lib/utils'

/** Bounded work areas share an inset edge. Only their content region grows. */
export function ContentFrame({
  region = 'body',
  className,
  ...props
}: ComponentProps<typeof Card> & { region?: 'body' | 'tools' }) {
  return (
    <Card
      {...props}
      className={cn(
        'content-frame gap-0 py-0',
        region === 'body' ? 'min-h-0 flex-1' : 'shrink-0',
        className,
      )}
    />
  )
}
