import { BookMarked } from 'lucide-react'
import { type ReactNode, useRef } from 'react'
import { ContinuationChapterIcon, MainChapterIcon } from '@/components/archive/record-chapter-tabs'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
} from '@/components/ui/select'
import { useContentPreferences } from '@/features/preferences/content-preferences'
import { stripMarkup } from '@/lib/markup'
import { filterProfanity } from '@/lib/profanity'
import { recordYear, yearLabel } from '@/lib/record-stream'
import type { RecordItem } from '@/types/domain'

export function RecordSectionHeading({
  records,
  index,
  hasContinuation,
  children,
}: {
  records: RecordItem[]
  index: number
  hasContinuation: boolean
  children?: ReactNode
}) {
  const record = records[index]
  if (!record) return null
  const continuation = record.chapter === 'continuation'
  const previous = records[index - 1]
  const start = !previous || (previous.chapter === 'continuation') !== continuation
  const newYear =
    continuation && (start || (previous && recordYear(previous) !== recordYear(record)))
  // Use the accessible collection, not the current filter, to keep headings in place.
  const volume = start && hasContinuation
  if (!newYear && !volume) return start ? <h2 className="sr-only">正篇</h2> : null
  const year = newYear && (
    <h3 className="record-year font-heading">{yearLabel(recordYear(record))}</h3>
  )
  const Icon = continuation ? ContinuationChapterIcon : MainChapterIcon
  return (
    <header className="record-section-heading">
      {volume ? (
        <div className="record-volume">
          <h2 className="font-heading">
            <Icon className="size-5" aria-hidden="true" />
            {continuation ? '续篇' : '正篇'}
          </h2>
          {year}
          {continuation && (
            <p className="text-sm text-muted-foreground">纸页止于毕业，故事仍在继续。</p>
          )}
          {children}
        </div>
      ) : (
        year
      )}
    </header>
  )
}

export function digitalPageLabel(record: RecordItem, hideProfanity: boolean) {
  const date = record.date || '日期待考'
  const text = record.title || stripMarkup(record.content).trim().replace(/\s+/g, ' ')
  const label = Array.from(filterProfanity(text, hideProfanity))
  const title = label.length > 28 ? `${label.slice(0, 28).join('')}…` : label.join('')
  return [date, record.time, title || record.author].filter(Boolean).join(' · ')
}

export function ContinuationOptions({
  records,
  written = false,
}: {
  records: RecordItem[]
  written?: boolean
}) {
  const { hideProfanity } = useContentPreferences()
  const groups = new Map<string, RecordItem[]>()
  for (const record of records) {
    const year = recordYear(record)
    const group = groups.get(year) || []
    group.push(record)
    groups.set(year, group)
  }
  return [...groups].map(([year, entries]) => (
    <SelectGroup key={year}>
      <SelectLabel>{yearLabel(year)}</SelectLabel>
      {entries.map((record) => (
        <SelectItem
          key={record.id}
          value={written ? `continuation/${record.archiveId}` : record.id}
          className="min-h-10 leading-6 [&>span]:min-w-0 [&>span]:shrink"
        >
          <span className="min-w-0 whitespace-normal wrap-anywhere">
            {digitalPageLabel(record, hideProfanity)}
          </span>
        </SelectItem>
      ))}
    </SelectGroup>
  ))
}

export function ContinuationDirectory({
  records,
  onJump,
}: {
  records: RecordItem[]
  onJump: (recordId: string, source: HTMLElement) => void
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const entries = records.filter((record) => record.chapter === 'continuation')
  if (!entries.length) return null
  return (
    <Select
      value={null}
      onValueChange={(value) => {
        if (value && trigger.current) onJump(value, trigger.current)
      }}
    >
      <SelectTrigger
        ref={trigger}
        id="continuation-directory"
        aria-label="续篇目录"
        className="ml-auto min-h-10 shrink-0 bg-card"
      >
        <BookMarked className="size-4" />
        续篇目录{' '}
        <span className="text-meta tabular-nums text-muted-foreground">{entries.length} 条</span>
      </SelectTrigger>
      <SelectContent
        role="region"
        aria-label="续篇目录"
        align="end"
        alignItemWithTrigger={false}
        className="w-80 max-w-[calc(100vw-2rem)]"
      >
        <ContinuationOptions records={entries} />
      </SelectContent>
    </Select>
  )
}
