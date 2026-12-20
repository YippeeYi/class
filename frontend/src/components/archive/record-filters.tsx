import { BookOpen, Search, Send, X } from 'lucide-react'
import { useMemo } from 'react'

import { FilterToggle } from '@/components/archive/filter-toggle'
import { SegmentedTabsList } from '@/components/archive/segmented-tabs'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Tabs } from '@/components/ui/tabs'
import { normalizeText, unique } from '@/lib/archive'
import { stripMarkup } from '@/lib/markup'
import { filterProfanity } from '@/lib/profanity'
import { recordChapter, yearLabel } from '@/lib/record-stream'
import type { RecordItem } from '@/types/domain'
import '@/features/records/reading.css'

export type RecordCriteria = {
  chapter?: string
  year: string
  month: string
  day: string
  important: boolean
  excludeDaily: boolean
  query: string
}

export const EMPTY_RECORD_CRITERIA: RecordCriteria = {
  chapter: '',
  year: '',
  month: '',
  day: '',
  important: false,
  excludeDaily: false,
  query: '',
}

const chapters = [
  { value: 'all', label: '全部篇章' },
  { value: 'main', label: '正篇', icon: BookOpen },
  { value: 'continuation', label: '续篇', icon: Send },
] as const

function dateFields(record: RecordItem) {
  const [year, month, day] = record.date.split('-')
  if (!year && record.recordType) return ['', '', '']
  return [year || 'unknown', year ? month || 'unknown' : '', month ? day || 'unknown' : '']
}

function dateLabel(value: string, suffix: string) {
  if (suffix === '年') return yearLabel(value)
  if (value === 'unknown') return suffix === '月' ? '月日待考' : '日期待考'
  return `${value} ${suffix}`
}

const recordBodySearchTextCache = new WeakMap<RecordItem, Map<boolean, string>>()

export function recordBodySearchText(record: RecordItem, hideProfanity = false) {
  const cached = recordBodySearchTextCache.get(record)?.get(hideProfanity)
  if (cached !== undefined) return cached
  const value = normalizeText(
    filterProfanity(
      [record.title, stripMarkup(record.content)].filter(Boolean).join(' '),
      hideProfanity,
    ),
  )
  const variants = recordBodySearchTextCache.get(record) || new Map<boolean, string>()
  variants.set(hideProfanity, value)
  recordBodySearchTextCache.set(record, variants)
  return value
}

export function filterRecords(
  records: RecordItem[],
  criteria: RecordCriteria,
  hideProfanity = false,
) {
  const needle = normalizeText(criteria.query)
  return records.filter((record) => {
    if (criteria.chapter && (record.chapter || 'main') !== criteria.chapter) return false
    if (criteria.important && record.importance !== 'important') return false
    if (
      criteria.excludeDaily &&
      (record.recordKind
        ? record.recordKind === 'date_entry'
        : /-00(?:\.json)?$/.test(record.fileName))
    )
      return false
    const [year, month, day] = dateFields(record)
    if (criteria.year && year !== criteria.year) return false
    if (criteria.month && month !== criteria.month) return false
    if (criteria.day && day !== criteria.day) return false
    return !needle || recordBodySearchText(record, hideProfanity).includes(needle)
  })
}

export function RecordFilters({
  records,
  value,
  onChange,
}: {
  records: RecordItem[]
  value: RecordCriteria
  onChange: (value: RecordCriteria) => void
}) {
  const { years, months, days } = useMemo(() => {
    const dates = records
      .filter(
        (record) =>
          !record.recordType && (!value.chapter || (record.chapter || 'main') === value.chapter),
      )
      .map(dateFields)
    return {
      years: unique(
        dates
          .filter(
            ([, month, day]) =>
              (!value.month || month === value.month) && (!value.day || day === value.day),
          )
          .map(([year]) => year)
          .filter((item): item is string => Boolean(item)),
      ).sort(),
      months: unique(
        dates
          .filter(
            ([year, , day]) =>
              (!value.year || year === value.year) && (!value.day || day === value.day),
          )
          .map(([, month]) => month)
          .filter((item): item is string => Boolean(item)),
      ).sort(),
      days: unique(
        dates
          .filter(
            ([year, month]) =>
              (!value.year || year === value.year) && (!value.month || month === value.month),
          )
          .map(([, , day]) => day)
          .filter((item): item is string => Boolean(item)),
      ).sort(),
    }
  }, [records, value.chapter, value.day, value.month, value.year])
  const active = Object.values(value).some(Boolean)
  const update = (patch: Partial<RecordCriteria>) => onChange({ ...value, ...patch })

  return (
    <section aria-label="筛选记录" className="record-filters">
      <div className="record-filter-bar">
        <Tabs
          value={value.chapter || 'all'}
          onValueChange={(next) => {
            const chapter = recordChapter(next)
            const compatible =
              !chapter ||
              records.some((record) => {
                if ((record.chapter || 'main') !== chapter) return false
                const [year, month, day] = dateFields(record)
                return (
                  (!value.year || value.year === year) &&
                  (!value.month || value.month === month) &&
                  (!value.day || value.day === day)
                )
              })
            update(compatible ? { chapter } : { chapter, year: '', month: '', day: '' })
          }}
        >
          <SegmentedTabsList
            value={value.chapter || 'all'}
            items={chapters}
            ariaLabel="篇章"
            className="w-full"
            triggerClassName="min-h-8.5 px-2"
          />
        </Tabs>
        <div className="relative min-w-0 flex-1">
          <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            className="h-10 bg-card pl-9 text-base"
            value={value.query}
            onChange={(event) => update({ query: event.target.value })}
            placeholder="搜索记录正文或标题"
            aria-label="搜索记录正文或标题"
          />
        </div>
        <div className="record-date-selects">
          {(
            [
              ['year', '全部年份', years, '年'],
              ['month', '全部月份', months, '月'],
              ['day', '全部日期', days, '日'],
            ] satisfies Array<['year' | 'month' | 'day', string, string[], string]>
          ).map(([field, allLabel, options, suffix]) => (
            <Select
              key={String(field)}
              value={value[field] || '__all__'}
              onValueChange={(next) => update({ [field]: next === '__all__' ? '' : next || '' })}
            >
              <SelectTrigger
                aria-label={String(allLabel)}
                className="min-h-10 w-full min-w-0 bg-card"
              >
                <SelectValue>
                  {value[field] ? dateLabel(value[field], suffix) : allLabel}
                </SelectValue>
              </SelectTrigger>
              <SelectContent align="start">
                <SelectItem value="__all__" className="min-h-10">
                  {String(allLabel)}
                </SelectItem>
                {options.map((option) => (
                  <SelectItem value={option} key={option} className="min-h-10">
                    {dateLabel(option, suffix)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ))}
        </div>
        <div className="record-filter-actions">
          <FilterToggle
            pressed={value.important}
            onPressedChange={(pressed) => update({ important: pressed })}
          >
            仅重要
          </FilterToggle>
          <FilterToggle
            pressed={value.excludeDaily}
            onPressedChange={(pressed) => update({ excludeDaily: pressed })}
          >
            排除每日例行
          </FilterToggle>
          {active && (
            <Button variant="ghost" onClick={() => onChange(EMPTY_RECORD_CRITERIA)}>
              <X data-icon="inline-start" />
              清除
            </Button>
          )}
        </div>
      </div>
    </section>
  )
}
