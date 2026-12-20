import { BookMarked } from 'lucide-react'
import { useRef } from 'react'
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

export function RecordSectionHeading({ records, index }: { records: RecordItem[]; index: number }) {
  const record = records[index]
  if (!record) return null
  const continuation = record.chapter === 'continuation'
  const previous = records[index - 1]
  const start = !previous || (previous.chapter === 'continuation') !== continuation
  const mixed =
    (records[0]?.chapter === 'continuation') !== (records.at(-1)?.chapter === 'continuation')
  const newYear =
    continuation && (start || (previous && recordYear(previous) !== recordYear(record)))
  if (!newYear && !(mixed && start)) return null
  return (
    <header className="record-section-heading grid gap-2">
      {mixed && start && (
        <div className="border-y py-4">
          <h2 className="font-serif text-xl">{continuation ? '续篇' : '正篇'}</h2>
          {continuation && (
            <p className="text-sm text-muted-foreground">纸页止于毕业，故事仍在继续。</p>
          )}
        </div>
      )}
      {newYear && (
        <h3 className="text-sm text-muted-foreground">{yearLabel(recordYear(record))}</h3>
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
        >
          <span className="whitespace-normal wrap-anywhere">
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
    <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
      <span className="text-sm text-muted-foreground">续篇 · {entries.length} 条</span>
      <Select
        value={null}
        onValueChange={(value) => {
          if (value && trigger.current) onJump(value, trigger.current)
        }}
      >
        <SelectTrigger ref={trigger} id="continuation-directory" aria-label="续篇目录">
          <BookMarked className="size-4" />
          续篇目录
        </SelectTrigger>
        <SelectContent
          align="end"
          alignItemWithTrigger={false}
          className="w-80 max-w-[calc(100vw-2rem)]"
        >
          <ContinuationOptions records={entries} />
        </SelectContent>
      </Select>
    </div>
  )
}
