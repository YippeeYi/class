import type { PageMessage, PageSupplement, RecordItem } from '@/types/domain'

import { normalizeRecordKey } from './archive.ts'

export function recordStableKey(record: Partial<RecordItem>) {
  if (record.archiveId) return `record:${record.archiveId}`
  const type = record.recordType || 'record'
  if (type === 'message') return `message:${String(record.page ?? '').trim()}`
  if (type === 'supplement') {
    return `supplement:${String(record.page ?? '').trim()}:${String(record.supplementIndex ?? record.recordIndex ?? '').trim()}`
  }
  return `record:${normalizeRecordKey(record.fileName || record.id)}`
}

export function recordDisplayTitle(record: Partial<RecordItem>) {
  return record.title || record.date || (record.recordType ? recordTypeLabel(record) : '日期待考')
}

export function recordTypeLabel(record: Partial<RecordItem>) {
  if (record.recordType === 'message') return '箴言'
  if (record.recordType === 'supplement') return '补充'
  return '记录'
}

export function recordAnchorId(record: Partial<RecordItem>) {
  const identity =
    record.archiveId ||
    (record.recordType === 'message' || record.recordType === 'supplement'
      ? recordStableKey(record)
      : String(record.fileName || record.id || '').replace(/\.json$/i, ''))
  return `record-${identity.replace(/[^a-zA-Z0-9_-]/g, '-')}`
}

export function recordHref(record: Partial<RecordItem>) {
  return `/records#${recordAnchorId(record)}`
}

export function recordAuthorHref(author: string, chapter = '') {
  if (!author || author === '???') return ''
  const scope = chapter === 'main' || chapter === 'continuation' ? `&chapter=${chapter}` : ''
  return `/person?id=${encodeURIComponent(author)}&mode=authored${scope}`
}

export function recordReadingHref(record: Partial<RecordItem>) {
  return record.chapter === 'continuation'
    ? `/records?chapter=continuation#${recordAnchorId(record)}`
    : recordHref(record)
}

export function buildSupplementalRecords(messages: PageMessage[], supplements: PageSupplement[]) {
  const messageRecords: RecordItem[] = messages.map((item, index) => ({
    id: `message-${item.page || index + 1}`,
    archiveId: item.archiveId,
    fileName: '',
    recordIndex: index + 1,
    date: '',
    time: '',
    author: item.author,
    content: item.content,
    importance: 'normal',
    attachments: [],
    hidden: item.hidden === true,
    recordType: 'message',
    annotation: item.annotation,
    page: item.page,
  }))
  const supplementRecords: RecordItem[] = supplements.map((item) => ({
    id: `supplement-${item.page}-${item.supplementIndex}`,
    archiveId: item.archiveId,
    fileName: '',
    recordIndex: item.supplementIndex,
    date: item.date,
    time: item.time,
    author: item.author,
    content: item.content,
    importance: item.importance || 'normal',
    attachments: [],
    hidden: item.hidden === true,
    recordType: 'supplement',
    annotation: item.annotation,
    page: item.page,
    supplementIndex: item.supplementIndex,
  }))
  return [...messageRecords, ...supplementRecords]
}
