import { ArrowUpRight, CheckCircle2, ChevronDown, RotateCcw, XCircle } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import { MarkupContent } from '@/components/archive/markup-content'
import { SectionHeading } from '@/components/archive/page-heading'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { useFilteredText } from '@/features/preferences/content-preferences'
import { stripMarkup } from '@/lib/markup'
import { recordAnchorId, recordDisplayTitle, recordReadingHref } from '@/lib/record-identity'
import { isModifiedRecordClick, prepareRecordJump, recordClientHref } from '@/lib/record-navigation'
import type { Person, RecordItem } from '@/types/domain'

export function Board({
  label,
  score,
  children,
}: {
  label: string
  score: string
  children: ReactNode
}) {
  return (
    <Card className="min-w-0 gap-4 px-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/65 pb-3 font-semibold">
        <SectionHeading>{label}</SectionHeading>
        <span className="text-primary tabular-nums">{score}</span>
      </div>
      {children}
    </Card>
  )
}

export function Feedback({ correct, children }: { correct: boolean; children: ReactNode }) {
  const Icon = correct ? CheckCircle2 : XCircle
  return (
    <div
      role="status"
      className={`quiz-result-feedback rounded-md p-3 font-medium ${correct ? 'bg-(--quiz-success-surface)' : 'bg-(--quiz-error-surface)'}`}
      data-state={correct ? 'correct' : 'wrong'}
    >
      <Icon className="size-5" aria-hidden="true" />
      <span>{children}</span>
    </div>
  )
}

export function NextRound({ onClick }: { onClick: () => void }) {
  return (
    <Button
      className="h-11"
      onClick={() => {
        onClick()
        window.scrollTo({ top: 0, behavior: 'instant' })
      }}
    >
      <RotateCcw />
      再来一轮
    </Button>
  )
}

export function PersonLink({ person }: { person: Person }) {
  return (
    <Link
      to={`/person?id=${encodeURIComponent(person.id)}`}
      className="app-text-link font-semibold"
    >
      {person.name}
    </Link>
  )
}

export function Excerpt({ record }: { record: RecordItem }) {
  const text = useFilteredText(stripMarkup(record.content))
  return (
    <span className="line-clamp-2 font-book text-data whitespace-normal">{text || '查看原文'}</span>
  )
}

export function Evidence({ record, expanded = false }: { record: RecordItem; expanded?: boolean }) {
  const navigate = useNavigate()
  const href = recordReadingHref(record)
  return (
    <Collapsible defaultOpen={expanded} className="min-w-0">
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
        <Link
          className="app-text-link inline-flex min-h-10 items-center gap-1 text-sm"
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
      </div>
      <CollapsibleContent className="min-w-0 py-2">
        <MarkupContent content={record.content} interactionMode="references" />
      </CollapsibleContent>
    </Collapsible>
  )
}
