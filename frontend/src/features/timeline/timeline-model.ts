import { countTextCharacters, extractMarkupReferences, extractParticipantIds } from '@/lib/markup'
import { fixedTimelineChartScale } from '@/lib/timeline'
import type { RecordItem } from '@/types/domain'

export type TimelineMetric = 'count' | 'characters'

const recordDateCache = new WeakMap<RecordItem, ReturnType<typeof parseRecordDate>>()
const recordCharacterCache = new WeakMap<RecordItem, number>()
const recordMentionCache = new WeakMap<RecordItem, { peopleIds: string[]; quoteIds: string[] }>()

function parseRecordDate(record: RecordItem) {
  const match = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(record.date)
  if (!match) return null
  const [, year, month, day] = match
  if (!year || year === '0000') return null
  if (!month) return { year, month: '', day: '' }
  const full = `${year}-${month}-${day || '01'}`
  const probe = new Date(`${full}T00:00:00Z`)
  if (!Number.isFinite(probe.getTime()) || probe.toISOString().slice(0, 10) !== full) return null
  return { year, month, day: day || '' }
}

export function timelineDateParts(record: RecordItem) {
  if (recordDateCache.has(record)) return recordDateCache.get(record) || null
  const value = parseRecordDate(record)
  recordDateCache.set(record, value)
  return value
}

export function recordCharacterCount(record: RecordItem) {
  const cached = recordCharacterCache.get(record)
  if (cached !== undefined) return cached
  const value = countTextCharacters(record.content)
  recordCharacterCache.set(record, value)
  return value
}

export function recordMentions(record: RecordItem) {
  const cached = recordMentionCache.get(record)
  if (cached) return cached
  const value = {
    peopleIds: extractParticipantIds(record.content),
    quoteIds: extractMarkupReferences(record.content).quoteIds,
  }
  recordMentionCache.set(record, value)
  return value
}

export function timelineMetricValue(records: RecordItem[], metric: TimelineMetric) {
  return metric === 'count'
    ? records.length
    : records.reduce((sum, record) => sum + recordCharacterCount(record), 0)
}

export function topTimelineEntries(map: Map<string, number>, limit: number) {
  return [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit)
}

export function timelineScale(values: number[], metric: TimelineMetric, period: 'month' | 'day') {
  if (period === 'month')
    return fixedTimelineChartScale(
      values,
      metric === 'characters' ? 3000 : 100,
      metric === 'characters' ? 750 : 25,
    )
  return fixedTimelineChartScale(
    values,
    metric === 'characters' ? 1000 : 12,
    metric === 'characters' ? 250 : 3,
  )
}

export function countTimelineBy(
  records: RecordItem[],
  keys: (record: RecordItem) => string[],
  metric: TimelineMetric,
) {
  const map = new Map<string, number>()
  for (const record of records) {
    const amount = metric === 'count' ? 1 : recordCharacterCount(record)
    for (const key of new Set(keys(record).filter(Boolean)))
      map.set(key, (map.get(key) || 0) + amount)
  }
  return map
}

export function groupTimelinePeriods(records: RecordItem[]) {
  const byYear = new Map<string, RecordItem[]>()
  const byMonth = new Map<string, RecordItem[]>()
  for (const record of records) {
    const date = timelineDateParts(record)
    if (!date) continue
    const yearItems = byYear.get(date.year)
    if (yearItems) yearItems.push(record)
    else byYear.set(date.year, [record])
    if (!date.month) continue
    const monthKey = `${date.year}-${date.month}`
    const monthItems = byMonth.get(monthKey)
    if (monthItems) monthItems.push(record)
    else byMonth.set(monthKey, [record])
  }
  return { byYear, byMonth }
}

export function timelineMonthStats(
  selectedRecords: RecordItem[],
  metric: TimelineMetric,
  knownQuotes: ReadonlyMap<string, string>,
  daysInMonth: number,
) {
  const people = countTimelineBy(
    selectedRecords,
    (record) => recordMentions(record).peopleIds,
    metric,
  )
  const authors = countTimelineBy(selectedRecords, (record) => [record.author], metric)
  const quotes = countTimelineBy(
    selectedRecords,
    (record) =>
      record.hidden ? [] : recordMentions(record).quoteIds.filter((id) => knownQuotes.has(id)),
    metric,
  )
  const activeDays = new Set(
    selectedRecords.map((record) => timelineDateParts(record)?.day).filter(Boolean),
  ).size
  const recordsByDay = new Map<string, RecordItem[]>()
  for (const record of selectedRecords) {
    const day = timelineDateParts(record)?.day
    if (!day) continue
    const dayItems = recordsByDay.get(day)
    if (dayItems) dayItems.push(record)
    else recordsByDay.set(day, [record])
  }
  const daily = Array.from({ length: daysInMonth }, (_, index) => {
    const day = String(index + 1).padStart(2, '0')
    const items = recordsByDay.get(day) || []
    return {
      day,
      records: items,
      value: timelineMetricValue(items, metric),
      important: timelineMetricValue(
        items.filter((record) => record.importance === 'important'),
        metric,
      ),
      authors: [
        ...countTimelineBy(items, (record) => [record.author || 'unknown'], metric).entries(),
      ],
    }
  })
  return { people, authors, quotes, activeDays, daily }
}
