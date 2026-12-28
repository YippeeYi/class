import { ArrowUpRight, Check, ChevronDown, X } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import { textLinkClassName } from '@/components/archive/interaction'
import { MarkupContent } from '@/components/archive/markup-content'
import { AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { useFilteredText } from '@/features/preferences/content-preferences'
import { stripMarkup } from '@/lib/markup'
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
      </div>
      <CollapsibleContent className="min-w-0 py-2">
        <MarkupContent content={record.content} interactionMode="references" />
      </CollapsibleContent>
    </Collapsible>
  )
}
