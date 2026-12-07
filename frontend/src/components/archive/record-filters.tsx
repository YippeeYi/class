import { Search, X } from 'lucide-react'
import { useMemo } from 'react'

import { FilterToggle } from '@/components/archive/filter-toggle'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { normalizeText, unique } from '@/lib/archive'
import { stripMarkup } from '@/lib/markup'
import { filterProfanity } from '@/lib/profanity'
import type { RecordItem } from '@/types/domain'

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
  year: '',
  month: '',
  day: '',
  important: false,
  excludeDaily: false,
  query: '',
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
    const [year, month, day] = record.date.split('-')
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
      .filter((record) => !record.recordType)
      .map((record) => record.date.split('-'))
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
  }, [records, value.day, value.month, value.year])
  const active = Object.values(value).some(Boolean)
  const update = (patch: Partial<RecordCriteria>) => onChange({ ...value, ...patch })

  return (
    <Card className="mb-6 gap-0 bg-card/90 py-0">
      <CardContent className="flex flex-col gap-3 p-4">
        <div className="relative min-w-0 flex-1">
          <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            className="pl-9"
            value={value.query}
            onChange={(event) => update({ query: event.target.value })}
            placeholder="仅搜索记录正文"
            aria-label="搜索记录正文"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select
            value={value.chapter || 'all'}
            onValueChange={(next) => update({ chapter: next === 'all' ? '' : next || '' })}
          >
            <SelectTrigger aria-label="篇章" className="w-32">
              <SelectValue>
                {value.chapter === 'main'
                  ? '正篇'
                  : value.chapter === 'continuation'
                    ? '续篇'
                    : '全部篇章'}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部篇章</SelectItem>
              <SelectItem value="main">正篇</SelectItem>
              <SelectItem value="continuation">续篇</SelectItem>
            </SelectContent>
          </Select>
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
              <SelectTrigger aria-label={String(allLabel)} className="w-36 bg-background/85">
                <SelectValue>{value[field] ? `${value[field]} ${suffix}` : allLabel}</SelectValue>
              </SelectTrigger>
              <SelectContent align="start">
                <SelectItem value="__all__">{String(allLabel)}</SelectItem>
                {options.map((option) => (
                  <SelectItem value={option} key={option}>
                    {option} {String(suffix)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ))}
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
      </CardContent>
    </Card>
  )
}
