import { type LucideIcon, RefreshCw } from 'lucide-react'
import {
  type ComponentProps,
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
} from 'react'
import { ContentFrame } from '@/components/archive/content-frame'
import { PageHeading, SectionHeading } from '@/components/archive/page-heading'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { CardContent, CardFooter, CardHeader } from '@/components/ui/card'
import { ScrollArea } from '@/components/ui/scroll-area'
import { cn } from '@/lib/utils'
import './quiz.css'

type Result = 'correct' | 'partial' | 'wrong' | null
export function useQuestionPosition(scroll?: { top: number }) {
  const questionAnchorRef = useRef<HTMLDivElement>(null)
  const restored = useRef(false)
  const anchorRef = useCallback(
    (node: HTMLDivElement | null) => {
      questionAnchorRef.current = node
      const viewport = node?.closest<HTMLElement>('[data-slot=scroll-area-viewport]')
      if (!scroll || !viewport) return
      if (!restored.current && scroll.top) viewport.scrollTop = scroll.top
      restored.current = true
      return () => {
        scroll.top = viewport.scrollTop
        questionAnchorRef.current = null
      }
    },
    [scroll],
  )
  const pendingQuestionTop = useRef<number | null>(null)
  const captureQuestionPosition = useCallback(() => {
    if (questionAnchorRef.current) {
      pendingQuestionTop.current = questionAnchorRef.current.getBoundingClientRect().top
    }
  }, [])

  useLayoutEffect(() => {
    const previousTop = pendingQuestionTop.current
    const anchor = questionAnchorRef.current
    if (previousTop === null || !anchor) return
    pendingQuestionTop.current = null
    const offset = anchor.getBoundingClientRect().top - previousTop
    if (Math.abs(offset) > 0.5) window.scrollBy({ top: offset, left: 0, behavior: 'auto' })
  })

  return { questionAnchorRef: anchorRef, captureQuestionPosition }
}

export function useQuestionEnter(enabled: boolean, next: () => void, step = 0) {
  const readyStep = useRef<number | null>(null)
  useEffect(() => {
    readyStep.current = enabled ? step : null
  }, [enabled, step])
  useEffect(() => {
    if (!enabled) return
    const listener = (event: KeyboardEvent) => {
      if (
        event.key !== 'Enter' ||
        event.repeat ||
        event.isComposing ||
        event.defaultPrevented ||
        event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        readyStep.current !== step ||
        (event.target instanceof Element &&
          event.target.closest(
            'input, textarea, select, button, a, [contenteditable], [role="button"], [role="textbox"], [role="combobox"], [role="dialog"]',
          ))
      )
        return
      event.preventDefault()
      readyStep.current = null
      next()
    }
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [enabled, next, step])
}
export function ChangeQuestion({ next, disabled }: { next: () => void; disabled?: boolean }) {
  return (
    <Button
      data-stable-press=""
      className="min-h-10 only:max-sm:ml-auto sm:min-h-9"
      variant="outline"
      onClick={next}
      disabled={disabled}
    >
      <RefreshCw data-icon="inline-start" />
      换一题
    </Button>
  )
}

export function QuestionPage({
  title,
  actions,
  children,
}: {
  title: string
  actions?: ReactNode
  children: ReactNode
}) {
  return (
    <div
      data-stable-press=""
      className="quiz-page flex h-full min-h-0 flex-col overflow-x-hidden overflow-y-auto"
    >
      <PageHeading title={title} className="quiz-actions shrink-0" compact actions={actions} />
      {children}
    </div>
  )
}
export function QuestionWorkspace({ children }: { children: ReactNode }) {
  return <div className="quiz-workspace flex min-h-0 flex-1 flex-col">{children}</div>
}
export function QuestionCard({
  id,
  anchor,
  type = 'choice',
  result,
  busy,
  icon: Icon,
  label,
  detail,
  source,
  score,
  prompt,
  children,
  empty,
  footer,
}: {
  id?: string | number
  anchor: Ref<HTMLDivElement>
  type?: string
  result?: Result
  busy?: boolean
  icon: LucideIcon
  label?: string | null
  detail?: ReactNode
  source: string
  score: ReactNode
  prompt?: ReactNode
  children: ReactNode
  empty?: ReactNode
  footer: ReactNode
}) {
  return (
    <ContentFrame
      className="quiz-question-card overflow-hidden"
      data-question-type={type}
      data-answer-result={result || 'pending'}
      data-preparing={busy || undefined}
      aria-busy={busy || undefined}
    >
      <CardHeader className="quiz-question-header shrink-0 rounded-none border-b">
        <div className="quiz-kind flex min-w-0 items-center gap-2">
          {label && (
            <>
              <Icon className="size-4 shrink-0" aria-hidden="true" />
              <Badge className="quiz-question-type-badge" variant="outline">
                {label}
              </Badge>
              {detail && <span className="text-meta font-medium">{detail}</span>}
            </>
          )}
        </div>
        <span
          className="quiz-source-reference truncate text-meta text-muted-foreground"
          title={source}
        >
          {source}
        </span>
        <div className="quiz-score grid gap-1.5 text-right text-meta tabular-nums text-muted-foreground">
          {score}
        </div>
      </CardHeader>
      <CardContent className="quiz-question-content min-h-0 flex-1 p-0">
        {id !== undefined ? (
          <ScrollArea key={id} className="h-full">
            <div ref={anchor} className="quiz-body">
              {prompt && (
                <SectionHeading className="quiz-question-prompt text-foreground">
                  {prompt}
                </SectionHeading>
              )}
              {children}
            </div>
          </ScrollArea>
        ) : (
          empty
        )}
      </CardContent>
      {footer}
    </ContentFrame>
  )
}

export function QuestionOption({ className, ...props }: ComponentProps<typeof Button>) {
  return (
    <Button
      size="lg"
      data-question-option=""
      variant="outline"
      className={cn(
        'quiz-option h-auto min-h-13 min-w-0 justify-start px-3 py-2 text-left whitespace-normal disabled:opacity-100',
        className,
      )}
      {...props}
    />
  )
}

export function QuestionFooter({
  children,
  feedback,
  result,
  hint,
}: {
  children: ReactNode
  feedback?: ReactNode
  result?: Result
  hint?: boolean
}) {
  return (
    <CardFooter className="quiz-footer shrink-0 items-center justify-end gap-3 border-t bg-transparent">
      {feedback !== undefined && (
        <div
          id="quiz-answer-feedback"
          className={cn(
            'quiz-feedback-slot min-w-0 flex-1 text-sm leading-6',
            !result && hint && 'quiz-result-progress',
            result === 'correct' && 'quiz-result-correct',
            result === 'wrong' && 'quiz-result-wrong',
          )}
          tabIndex={result || hint ? 0 : -1}
        >
          {feedback}
        </div>
      )}
      {children}
    </CardFooter>
  )
}
