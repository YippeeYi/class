import type { RecordItem, RecordPage } from '@/types/domain'
import { normalizeRecordKey } from './archive.ts'
import { recordStableKey } from './record-identity.ts'

export type RecordPagePosition = {
  fileName: string
  page: string
  entityId?: string
  role?: string
  position?: number
}

export function recordAnnotation(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

export function visibleRecords(records: readonly RecordItem[], includeHidden = false) {
  return records.filter((record) => includeHidden || !record.hidden)
}

export function gameRecords(records: readonly RecordItem[], full = false) {
  return visibleRecords(records, full).filter((row) => row.content?.trim())
}

export function recordPageKey(page: string) {
  return /^\d+$/.test(page) ? String(Number(page)) : page
}

export type RecordStreamPage = { page: string; records: RecordItem[] }

export function recordChapter(value: string | null) {
  return value === 'main' || value === 'continuation' ? value : ''
}

export function recordYear(record: RecordItem) {
  return record.date.slice(0, 4) || 'unknown'
}

export function yearLabel(year: string) {
  return year === 'unknown' ? '日期待考' : `${year} 年`
}

/** Use the reviewed member order; legacy rows still have a single physical page. */
export function buildRecordStream(
  records: readonly RecordItem[],
  positions: readonly RecordPagePosition[],
  includeHidden = false,
): RecordStreamPage[] {
  if (records.some((record) => record.archiveId)) {
    const visible = visibleRecords(records, includeHidden)
    const byId = new Map(visible.map((record) => [record.archiveId, record]))
    const groups = new Map<string, RecordItem[]>()
    const onPaper = new Set<RecordItem>()
    for (const member of positions) {
      const record = byId.get(member.entityId)
      if (!record) continue
      const key = recordPageKey(member.page)
      const items = groups.get(key) || []
      items.push(record)
      groups.set(key, items)
      onPaper.add(record)
    }
    const digital = visible.filter((record) => !onPaper.has(record)).sort(compareEventDates)
    for (const record of digital) {
      const prefix = record.chapter === 'continuation' ? 'continuation' : 'digital'
      groups.set(`${prefix}/${record.archiveId || recordStableKey(record)}`, [record])
    }
    return [...groups].map(([page, records]) => ({ page, records }))
  }
  const pagesByFile = new Map(
    positions.map((item) => [normalizeRecordKey(item.fileName), recordPageKey(item.page)]),
  )
  const groups = new Map<string, RecordItem[]>()
  const seen = new Set<string>()
  for (const record of visibleRecords(records, includeHidden)) {
    const key = recordStableKey(record)
    if (seen.has(key)) continue
    seen.add(key)
    const page =
      record.recordType === 'message' || record.recordType === 'supplement'
        ? recordPageKey(record.page || '')
        : pagesByFile.get(normalizeRecordKey(record.fileName)) || ''
    const group = groups.get(page) || []
    group.push(record)
    groups.set(page, group)
  }
  const kindOrder = { message: 0, supplement: 1, record: 2 }
  return [...groups]
    .sort(([left], [right]) =>
      !left ? 1 : !right ? -1 : left.localeCompare(right, 'en', { numeric: true }),
    )
    .map(([page, items]) => ({
      page,
      records: items.sort(
        (left, right) =>
          kindOrder[left.recordType || 'record'] - kindOrder[right.recordType || 'record'] ||
          (left.supplementIndex || 0) - (right.supplementIndex || 0) ||
          left.fileName.localeCompare(right.fileName, 'en', { numeric: true }) ||
          left.date.localeCompare(right.date) ||
          left.time.localeCompare(right.time) ||
          left.recordIndex - right.recordIndex ||
          recordStableKey(left).localeCompare(recordStableKey(right)),
      ),
    }))
}

function eventTime(record: RecordItem) {
  if (record.chapter !== 'continuation' || record.date.length !== 10) return ''
  const time = /^(\d|[01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(record.time)
  return time ? `${time[1]?.padStart(2, '0')}:${time[2]}:${time[3] || '00'}` : ''
}

function compareEventPosition(
  left: RecordItem,
  right: RecordItem,
  leftDate: string,
  rightDate: string,
) {
  return (
    Number(left.chapter === 'continuation') - Number(right.chapter === 'continuation') ||
    (left.chapter === 'continuation' ? Number(!leftDate) - Number(!rightDate) : 0) ||
    leftDate.localeCompare(rightDate) ||
    left.date.localeCompare(right.date) ||
    eventTime(left).localeCompare(eventTime(right)) ||
    (left.withinDayOrder ?? left.recordIndex) - (right.withinDayOrder ?? right.recordIndex) ||
    Number(left.hidden) - Number(right.hidden) ||
    (left.recordType || 'record').localeCompare(right.recordType || 'record') ||
    Number(left.page || 0) - Number(right.page || 0)
  )
}

export function compareEventDates(left: RecordItem, right: RecordItem) {
  return compareEventPosition(left, right, left.date, right.date)
}

export function eventRecords(pages: readonly RecordStreamPage[]) {
  const records = [...new Set(orderedRecordStream(pages))]
  if (!records.some((record) => record.archiveId)) return records
  const pageDates = new Map<RecordItem, string>()
  for (const page of pages) {
    const date = page.records.find((record) => record.date)?.date || ''
    for (const record of page.records)
      if (record.recordType && !record.date) pageDates.set(record, date)
  }
  return records.sort((a, b) =>
    compareEventPosition(a, b, a.date || pageDates.get(a) || '', b.date || pageDates.get(b) || ''),
  )
}

export function pageCaption(page: string) {
  if (page.startsWith('digital/')) return '正篇 · 数字补录'
  return page ? `第 ${page} 页` : '未编页记录'
}

export function orderedRecordStream(pages: readonly RecordStreamPage[], descending = false) {
  const records = pages.flatMap((page) => page.records)
  return descending ? records.reverse() : records
}

export function writtenStreamPages(
  pages: readonly RecordPage[],
  stream: readonly RecordStreamPage[],
  includeHidden = false,
) {
  const byPage = new Map(
    pages
      .filter((page) => !page.page.startsWith('continuation/') && (includeHidden || !page.hidden))
      .map((page) => [recordPageKey(page.page), page]),
  )
  for (const group of stream) {
    if (
      group.page.startsWith('continuation/') ||
      group.records.every((record) => record.chapter === 'continuation')
    )
      continue
    if (!byPage.has(group.page))
      byPage.set(group.page, {
        page: group.page,
        startFile: '',
        endFile: '',
        imagePath: '',
        hidden: false,
      })
  }
  const digitalOrder = new Map(stream.map((item, index) => [item.page, index]))
  const section = (p: string) => Number(p.startsWith('digital/'))
  return [...byPage.values()].sort(
    (a, b) =>
      section(a.page) - section(b.page) ||
      (section(a.page)
        ? (digitalOrder.get(a.page) || 0) - (digitalOrder.get(b.page) || 0)
        : !a.page
          ? 1
          : !b.page
            ? -1
            : a.page.localeCompare(b.page, 'en', { numeric: true })),
  )
}
