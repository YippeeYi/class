import { useMemo, useState } from 'react'
import { ArchiveSearchInput } from '@/components/archive/archive-search-input'
import { interactiveSurfaceVariants } from '@/components/archive/interaction'
import { Snippet } from '@/components/archive/search-snippet'
import { Button } from '@/components/ui/button'
import { useArchiveSnapshot } from '@/features/archive/archive-context'
import { useContentPreferences } from '@/features/preferences/content-preferences'
import { recordAnchorId, recordStableKey, recordTypeLabel } from '@/lib/record-identity'
import { decodeRecordHash } from '@/lib/record-navigation'
import { pageCaption, visibleRecords } from '@/lib/record-stream'
import { buildSearchIndex, scoreSearchResult, searchResultMeta } from '@/lib/search-index'
import type { Person, RecordItem } from '@/types/domain'

export function useAnnotationTargets(
  records: RecordItem[],
  preferred: RecordItem[],
  people: Person[] | null,
) {
  const { full, annotations } = useArchiveSnapshot()
  const { hideProfanity } = useContentPreferences()
  const counts = annotations?.counts
  return useMemo(() => {
    const source = visibleRecords(records, full).filter(
      (record) => record.archiveId && (!counts || Object.hasOwn(counts, record.archiveId)),
    )
    const byKey = new Map(source.map((record) => [recordStableKey(record), record]))
    const priority = new Map(preferred.map((record, i) => [record.archiveId, i]))
    const anchor = decodeRecordHash(window.location.hash)
    const index = buildSearchIndex({
      records: source,
      people: people || [],
      materials: [],
      quotes: [],
      hideProfanity,
    })
    const dayTotals = new Map<string, number>()
    const dayPosition = new Map<string, number>()
    for (const record of source)
      if (record.date) dayTotals.set(record.date, (dayTotals.get(record.date) || 0) + 1)
    return index
      .flatMap((result) => {
        if (result.type !== 'record') return []
        const record = byKey.get(result.id)
        const id = record?.archiveId
        if (!id) return []
        const date = record.date
        const position = (dayPosition.get(date) || 0) + 1
        dayPosition.set(date, position)
        const label = [
          record.recordType === 'supplement' ? date : result.title,
          record.page && pageCaption(record.page),
          record.recordType === 'supplement' && `页补充 ${record.supplementIndex}`,
          date && (dayTotals.get(date) || 0) > 1 && `同日第 ${position} 则`,
          record.hidden && '隐藏',
        ]
          .filter(Boolean)
          .join(' · ')
        const key = recordAnchorId(record)
        return [
          {
            id,
            key,
            label,
            result: record.recordType
              ? result
              : { ...result, meta: `${recordTypeLabel(record)} · ${result.meta}` },
            rank: key === anchor ? -1 : (priority.get(id) ?? preferred.length),
          },
        ]
      })
      .sort((a, b) => a.rank - b.rank)
  }, [records, preferred, people, hideProfanity, full, counts])
}

type Target = ReturnType<typeof useAnnotationTargets>[number]

export function TargetPreview({ target, query = '' }: { target: Target; query?: string }) {
  const { result, label } = target
  return (
    <>
      <span className="block font-medium text-foreground">{label}</span>
      <span className="block text-meta tabular-nums text-muted-foreground">
        {searchResultMeta(result, query)}
      </span>
      {result.text && (
        <span className="mt-1 line-clamp-2 text-data">
          <Snippet preview={result.preview} text={result.text} query={query} excerpt />
        </span>
      )}
    </>
  )
}

const batch = 16
export function AnnotationTargetPicker({
  targets,
  query,
  onQuery,
  onSelect,
}: {
  targets: Target[]
  query: string
  onQuery: (value: string) => void
  onSelect: (id: string) => void
}) {
  const [limit, setLimit] = useState(batch)
  const search = query.trim()
  const anchor = search.includes('#') ? decodeRecordHash(search.slice(search.indexOf('#'))) : ''
  const results = search
    ? targets.filter(({ key, result }) =>
        anchor ? key === anchor : scoreSearchResult(result, search) > 0,
      )
    : targets
  return (
    <>
      <ArchiveSearchInput
        autoFocus
        label="搜索原记录"
        placeholder="正文、日期、人名或链接"
        clearLabel="清空搜索"
        value={query}
        onValueChange={(value) => {
          onQuery(value)
          setLimit(batch)
        }}
      />
      <div
        key={search}
        className="min-h-28 max-h-[46dvh] min-w-0 overflow-y-auto overscroll-contain p-1"
      >
        {results.length ? (
          <ul className="divide-y divide-border/60">
            {results.slice(0, limit).map((target) => (
              <li key={target.id}>
                <Button
                  type="button"
                  variant="ghost"
                  className={`${interactiveSurfaceVariants({ kind: 'item' })} block h-auto w-full px-2 py-3 text-left font-normal whitespace-normal wrap-anywhere`}
                  onClick={() => onSelect(target.id)}
                >
                  <TargetPreview target={target} query={search} />
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p role="status" className="py-6 text-center text-muted-foreground">
            没有匹配的记录
          </p>
        )}
        {results.length > limit && (
          <Button
            type="button"
            className="h-10 w-full"
            variant="link"
            onClick={() => setLimit(limit + batch)}
          >
            显示更多记录
          </Button>
        )}
      </div>
    </>
  )
}
