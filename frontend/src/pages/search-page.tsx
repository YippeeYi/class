import { ArrowUpRight, BookOpenText, FileText, MessageSquareQuote, Users } from 'lucide-react'
import { memo, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'

import { ArchiveSearchInput } from '@/components/archive/archive-search-input'
import { EmptyState, ErrorState, PageSkeleton } from '@/components/archive/async-state'
import { FilterToggle } from '@/components/archive/filter-toggle'
import { interactiveSurfaceVariants } from '@/components/archive/interaction'
import { PageHeading } from '@/components/archive/page-heading'
import { RecordChapterTabs } from '@/components/archive/record-chapter-tabs'
import { type RecordOrder, RecordOrderToggle } from '@/components/archive/record-order-toggle'
import { Button } from '@/components/ui/button'
import { useArchive, useReadingPosition } from '@/features/archive/archive-context'
import { useContentPreferences } from '@/features/preferences/content-preferences'
import { useAsyncData } from '@/hooks/use-async-data'
import { normalizeText } from '@/lib/archive'
import { isModifiedRecordClick, prepareRecordJump, recordClientHref } from '@/lib/record-navigation'
import { recordChapter } from '@/lib/record-stream'
import {
  buildSearchIndex,
  type SearchResult,
  type SearchType,
  scoreSearchResult as score,
  searchResultMeta,
} from '@/lib/search-index'
import { loadMaterials, loadSupplementalRecords } from '@/services/data'
import '@/styles/search.css'

const labels: Record<SearchType, string> = {
  record: '记录',
  person: '人物',
  quote: '名言',
  material: '资料',
}
const icons = { record: BookOpenText, person: Users, quote: MessageSquareQuote, material: FileText }

function Snippet({
  text,
  query,
  excerpt = false,
}: {
  text: string
  query: string
  excerpt?: boolean
}) {
  const plain = text.replace(/\s+/g, ' ').trim()
  const needle = normalizeText(query)
  const index = needle ? plain.toLocaleLowerCase('zh-CN').indexOf(needle) : -1
  const start = excerpt ? Math.max(0, index - 34) : 0
  const end = excerpt
    ? Math.min(plain.length, index >= 0 ? index + needle.length + 56 : 96)
    : plain.length
  const before = plain.slice(start, index >= 0 ? index : end)
  const match = index >= 0 ? plain.slice(index, index + needle.length) : ''
  const after = index >= 0 ? plain.slice(index + needle.length, end) : ''
  return (
    <>
      {start > 0 && '…'}
      {before}
      {match && <mark>{match}</mark>}
      {after}
      {end < plain.length && '…'}
    </>
  )
}

const actions = {
  record: '跳转到原记录',
  quote: '跳转到原记录',
  person: '查看人物',
  material: '打开资料',
}

const SearchRow = memo(function SearchRow({
  result,
  query,
}: {
  result: SearchResult
  query: string
}) {
  const navigate = useNavigate()
  const content = (
    <>
      <div className="flex min-w-0 items-start justify-between gap-3">
        <h3 className="text-base font-semibold leading-6">
          <Snippet text={result.title} query={query} />
        </h3>
        {result.href && (
          <span className="flex shrink-0 items-center gap-1 text-meta font-medium leading-6 text-primary">
            <span className="search-row-action record-source-action">{actions[result.type]}</span>
            <ArrowUpRight className="size-4" aria-hidden="true" />
          </span>
        )}
      </div>
      <p className="text-meta tabular-nums text-muted-foreground">
        <Snippet text={searchResultMeta(result, query)} query={query} />
      </p>
      {result.text && result.text !== result.title && (
        <p className="mt-1.5 text-data">
          <Snippet text={result.text} query={query} excerpt />
        </p>
      )}
    </>
  )
  if (!result.href)
    return (
      <div className="search-row" aria-disabled="true">
        {content}
      </div>
    )
  const anchor = result.href.split('#')[1]
  return (
    <Link
      to={result.href}
      className={`${interactiveSurfaceVariants({ kind: 'item' })} search-row`}
      onClick={(event) => {
        if (!anchor || isModifiedRecordClick(event)) return
        prepareRecordJump(anchor)
        event.preventDefault()
        navigate(recordClientHref(result.href))
      }}
    >
      {content}
    </Link>
  )
})

function jumpToGroup(type: SearchType) {
  const target = document.getElementById(`search-${type}`)
  target?.focus({ preventScroll: true })
  target?.scrollIntoView({ block: 'start' })
}

export function SearchPage() {
  const [params, setParams] = useSearchParams()
  const next = params.get('q') || ''
  const [query, setQuery] = useState(next)
  const [privateQuery, setPrivateQuery] = useState(next)
  const lastSyncedQuery = useRef(next)
  const currentQuery = query.trim() ? query : ''
  const [types, setTypes] = useState<Set<SearchType>>(
    new Set(['record', 'person', 'quote', 'material']),
  )
  const [recordOrder, setRecordOrder] = useState<RecordOrder>('descending')
  const [privateChapter, setPrivateChapter] = useState<string>(() =>
    recordChapter(params.get('chapter')),
  )
  const resource = useArchive()
  const debouncedQuery = resource.fullRequested ? privateQuery : next
  const chapter = resource.fullRequested ? privateChapter : recordChapter(params.get('chapter'))
  const supplementalResource = useAsyncData(
    async () => [
      ...(await loadSupplementalRecords()),
      ...(resource.full ? await loadSupplementalRecords({ hidden: true }) : []),
    ],
    [resource.full],
    { readingKey: 'supplements' },
  )
  const materialsResource = useAsyncData(() => loadMaterials(), [], { readingKey: 'materials' })
  const { hideProfanity } = useContentPreferences()

  const returning = useReadingPosition(
    { query, chapter, recordOrder, types },
    Boolean(resource.data) && !supplementalResource.loading && !materialsResource.loading,
    (saved) => {
      setQuery(saved.query)
      setPrivateQuery(saved.query)
      setPrivateChapter(saved.chapter)
      setRecordOrder(saved.recordOrder)
      setTypes(saved.types)
    },
  )
  useEffect(() => {
    // A chapter change or our own delayed URL update can commit after the next keystroke.
    if (resource.fullRequested || lastSyncedQuery.current === next) return
    lastSyncedQuery.current = next
    setQuery(next)
  }, [next, resource.fullRequested])
  const updateSearch = useCallback(
    (nextChapter: string) => {
      if (resource.fullRequested) {
        setPrivateChapter(nextChapter)
        return
      }
      lastSyncedQuery.current = currentQuery
      setParams(
        (current) => {
          const next = new URLSearchParams(current)
          if (currentQuery) next.set('q', currentQuery)
          else next.delete('q')
          if (nextChapter) next.set('chapter', nextChapter)
          else next.delete('chapter')
          return next
        },
        { replace: true },
      )
    },
    [currentQuery, resource.fullRequested, setParams],
  )
  useEffect(() => {
    if (currentQuery === debouncedQuery) return
    const timer = window.setTimeout(() => {
      if (resource.fullRequested) setPrivateQuery(currentQuery)
      else updateSearch(chapter)
    }, 120)
    return () => window.clearTimeout(timer)
  }, [chapter, currentQuery, debouncedQuery, resource.fullRequested, updateSearch])

  const index = useMemo<SearchResult[]>(() => {
    if (!resource.data) return []
    const records = [...resource.data.records, ...(supplementalResource.data || [])].filter(
      (record) => !chapter || (record.chapter || 'main') === chapter,
    )
    const sources = new Set(records.map((record) => record.archiveId || record.id))
    return buildSearchIndex({
      records,
      people: resource.data.people,
      quotes: resource.data.quotes.filter((quote) => !chapter || sources.has(quote.recordFile)),
      materials: materialsResource.data || [],
      hideProfanity,
    })
  }, [chapter, hideProfanity, materialsResource.data, resource.data, supplementalResource.data])

  const grouped = useMemo(() => {
    const matches = index
      .filter((item) => types.has(item.type))
      .map((item) => ({ ...item, score: score(item, debouncedQuery) }))
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score || b.sortKey.localeCompare(a.sortKey))
    return (['record', 'person', 'quote', 'material'] as const)
      .map((type) => {
        const items = matches.filter((item) => item.type === type)
        if (type === 'record') {
          const direction = recordOrder === 'descending' ? -1 : 1
          items.sort(
            (left, right) =>
              right.score - left.score || left.sortKey.localeCompare(right.sortKey) * direction,
          )
        }
        return { type, items }
      })
      .filter((group) => group.items.length)
  }, [debouncedQuery, index, recordOrder, types])
  const total = grouped.reduce((sum, group) => sum + group.items.length, 0)

  const toggle = (type: SearchType) =>
    setTypes((current) => {
      const next = new Set(current)
      if (next.has(type) && next.size > 1) next.delete(type)
      else next.add(type)
      return next
    })

  let body: ReactNode = null
  if (resource.loading || supplementalResource.loading || materialsResource.loading)
    body = <PageSkeleton rows={4} />
  else if (resource.error || supplementalResource.error || materialsResource.error)
    body = (
      <ErrorState
        title="搜索索引建立失败"
        retrying={resource.retrying}
        onRetry={() => {
          resource.retry()
          supplementalResource.retry()
          materialsResource.retry()
        }}
      />
    )
  else if (!debouncedQuery.trim())
    body = (
      <EmptyState
        title={`已索引 ${index.length} 个条目，输入关键词开始搜索`}
        description="可按姓名、日期、原话或资料内容查找。"
      />
    )
  else if (!total)
    body = <EmptyState title="没有找到匹配条目" description="试试更短的关键词，或放宽筛选范围。" />
  else
    body = (
      <div className="grid gap-5">
        <div className="flex min-h-9 flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <p className="text-sm tabular-nums text-muted-foreground" role="status">
            找到 {total} 个结果
          </p>
          {grouped.length > 1 && (
            <nav className="flex flex-wrap gap-1" aria-label="跳转到搜索结果分组">
              {grouped.map(({ type, items }) => (
                <Button
                  key={type}
                  variant="ghost"
                  className="min-h-9 px-2 text-primary"
                  aria-label={`${labels[type]} ${items.length} 项，跳到此组结果`}
                  onClick={() => jumpToGroup(type)}
                >
                  {labels[type]}{' '}
                  <span className="text-meta font-normal tabular-nums">{items.length}</span>
                </Button>
              ))}
            </nav>
          )}
        </div>
        {grouped.map(({ type, items }) => {
          const Icon = icons[type]
          return (
            <section key={type} aria-labelledby={`search-${type}`} className="min-w-0">
              <h2
                id={`search-${type}`}
                tabIndex={-1}
                className="mb-3 flex scroll-mt-20 items-center gap-2 font-heading text-section-title font-semibold"
              >
                <Icon className="size-5 text-primary" aria-hidden="true" />
                {labels[type]}{' '}
                <span className="font-sans text-sm font-normal tabular-nums text-muted-foreground">
                  {items.length}
                </span>
              </h2>
              <ul className="divide-y border-y border-(--rule) bg-(--paper)">
                {items.map((result) => (
                  <li key={result.id}>
                    <SearchRow result={result} query={debouncedQuery} />
                  </li>
                ))}
              </ul>
            </section>
          )
        })}
      </div>
    )

  return (
    <div className="search-index">
      <PageHeading title="搜索" />
      <search className="search-tools">
        <ArchiveSearchInput
          label="搜索档案"
          clearLabel="清空搜索"
          value={query}
          onValueChange={setQuery}
          placeholder="搜索姓名、日期、原话或资料"
          autoFocus={!returning}
        />
        <div className="search-options">
          <RecordChapterTabs value={chapter} onValueChange={updateSearch} />
          <fieldset className="flex min-w-0 gap-1.5">
            <legend className="sr-only">结果类型</legend>
            {(['record', 'person', 'quote', 'material'] as const).map((type) => (
              <FilterToggle
                className="min-h-9 flex-1 px-2"
                key={type}
                pressed={types.has(type)}
                onPressedChange={() => toggle(type)}
              >
                {labels[type]}
              </FilterToggle>
            ))}
          </fieldset>
          <div
            className={types.has('record') ? undefined : 'invisible'}
            inert={!types.has('record')}
          >
            <RecordOrderToggle
              value={recordOrder}
              onValueChange={setRecordOrder}
              ariaLabel="搜索记录结果显示顺序"
            />
          </div>
        </div>
      </search>
      {body}
    </div>
  )
}
