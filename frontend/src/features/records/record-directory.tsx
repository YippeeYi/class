import { ContinuationChapterIcon, MainChapterIcon } from '@/components/archive/record-chapter-tabs'
import { stripMarkup } from '@/lib/markup'
import { filterProfanity } from '@/lib/profanity'
import { recordYear, yearLabel } from '@/lib/record-stream'
import type { RecordItem } from '@/types/domain'

export function RecordSectionHeading({
  records,
  index,
  hasContinuation,
}: {
  records: RecordItem[]
  index: number
  hasContinuation: boolean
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
