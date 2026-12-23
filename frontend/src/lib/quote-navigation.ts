import { normalizeRecordKey } from '@/lib/archive'
import { extractQuoteMarkers, recordAnchor } from '@/lib/markup'
import { recordReadingHref } from '@/lib/record-identity'
import type { Quote, RecordItem } from '@/types/domain'

// A snapshot is shared by quotes, statistics and search. Index it once, keeping
// the first occurrence just as the direct lookup did.
const sourceIndexes = new WeakMap<RecordItem[], Map<string, RecordItem>>()

export function resolveQuoteSources(quote: Quote, records: RecordItem[]) {
  const directKey = normalizeRecordKey(quote.recordFile)
  if (directKey) {
    let index = sourceIndexes.get(records)
    if (!index) {
      index = new Map()
      for (const record of records) {
        const key = normalizeRecordKey(record.archiveId || record.fileName || record.id)
        if (!index.has(key)) index.set(key, record)
      }
      sourceIndexes.set(records, index)
    }
    const direct = index.get(directKey)
    if (direct) return [direct]
  }
  return records.filter((record) =>
    extractQuoteMarkers(record.content).some((marker) => marker.id === quote.id),
  )
}

export function quoteRecordTarget(quote: Quote, records: RecordItem[]) {
  const sources = resolveQuoteSources(quote, records)
  const source = sources.length === 1 ? sources[0] : undefined
  const anchor = source ? recordAnchor(source) : ''
  return {
    anchor,
    href: source ? recordReadingHref(source) : '',
    source,
    sources,
  }
}
