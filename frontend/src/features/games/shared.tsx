import { ArrowUpRight, Check, ChevronDown, X } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import { textLinkClassName } from '@/components/archive/interaction'
import { QuizMarkupContent } from '@/components/archive/markup-content'
import { SectionHeading } from '@/components/archive/page-heading'
import { AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { connectionPreview } from '@/lib/markup'
import { recordAnchorId, recordDisplayTitle, recordReadingHref } from '@/lib/record-identity'
import { isModifiedRecordClick, prepareRecordJump, recordClientHref } from '@/lib/record-navigation'
import type { Person, RecordItem } from '@/types/domain'

export function Feedback({ correct, children }: { correct: boolean; children: ReactNode }) {
  const Icon = correct ? Check : X
  return (
    <div role="status" className="quiz-result-feedback" data-state={correct ? 'correct' : 'wrong'}>
      <Icon className="quiz-result-icon size-5 shrink-0" aria-hidden="true" />
      <AlertTitle>{children}</AlertTitle>
    </div>
  )
}

export function PersonLink({ person }: { person: Person }) {
  return (
    <Link
      to={`/person?id=${encodeURIComponent(person.id)}`}
      className={`${textLinkClassName} font-semibold`}
    >
      {person.name}
    </Link>
  )
}

export const comparisonLayout =
  'grid min-w-0 gap-5 @min-[39rem]/question:grid-flow-col @min-[39rem]/question:auto-cols-fr'

export function Trail({
  title,
  start,
  steps,
}: {
  title: string
  start: string
  steps: { name: string; evidence: ReactNode }[]
}) {
  return (
    <section className="min-w-0">
      <SectionHeading className="mb-3">
        {title} · {steps.length} 步
      </SectionHeading>
      <strong>{start}</strong>
      {steps.map(({ name, evidence }, i) => (
        <div key={JSON.stringify([i, name])}>
          <div className="my-1 ml-2 border-l-2 border-primary/40 pl-4">{evidence}</div>
          <strong>{name}</strong>
        </div>
      ))}
    </section>
  )
}

export function Excerpt({ record }: { record: RecordItem }) {
  return (
    <div className="w-full min-w-0 max-w-full font-book text-data whitespace-normal">
      <QuizMarkupContent content={connectionPreview(record.content)} />
    </div>
  )
}

export function OriginalLink({ record }: { record: RecordItem }) {
  const navigate = useNavigate()
  const href = recordReadingHref(record)
  return (
    <Link
      className={`${textLinkClassName} inline-flex min-h-10 items-center gap-1 text-sm`}
      to={href}
      onClick={(event) => {
        if (isModifiedRecordClick(event)) return
        prepareRecordJump(recordAnchorId(record))
        event.preventDefault()
        navigate(recordClientHref(href))
      }}
    >
      读原文
      <ArrowUpRight className="size-4" aria-hidden="true" />
    </Link>
  )
}

export function Evidence({
  record,
  expanded,
  onExpand,
}: {
  record: RecordItem
  expanded: boolean
  onExpand: (open: boolean) => void
}) {
  return (
    <Collapsible open={expanded} onOpenChange={onExpand} className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <CollapsibleTrigger
          render={
            <Button
              variant="ghost"
              className="group h-auto min-h-10 min-w-0 flex-1 justify-start px-1 text-left whitespace-normal"
            />
          }
        >
          <ChevronDown className="group-aria-expanded:rotate-180" />
          {record.date || recordDisplayTitle(record)}
        </CollapsibleTrigger>
        <OriginalLink record={record} />
      </div>
      <CollapsibleContent className="min-w-0 py-2">
        <QuizMarkupContent content={record.content} />
      </CollapsibleContent>
    </Collapsible>
  )
}

export function CompactFeedback({ children }: { children: ReactNode }) {
  return (
    <div className="min-w-0 flex-1 text-sm leading-[1.25] [&_[data-slot=alert-title]]:mb-0">
      {children}
    </div>
  )
}
export const steadyAction =
  'min-h-10 [--app-press-scale-x:1] [--app-press-scale-y:1] [--app-press-shift:0px]'
