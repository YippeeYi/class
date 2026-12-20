import { BookOpenText, FileText, MessageSquareQuote, Search, Users } from 'lucide-react'
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'

import { EmptyState, ErrorState, PageSkeleton } from '@/components/archive/async-state'
import { FilterToggle } from '@/components/archive/filter-toggle'
import { interactiveSurfaceVariants } from '@/components/archive/interaction'
import { PageHeading } from '@/components/archive/page-heading'
import { type RecordOrder, RecordOrderToggle } from '@/components/archive/record-order-toggle'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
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
} from '@/lib/search-index'
import { loadMaterials, loadSupplementalRecords } from '@/services/data'

const labels: Record<SearchType, string> = {
  record: '记录',
  person: '人物',
  quote: '名言',
  material: '资料',
}
const icons = { record: BookOpenText, person: Users, quote: MessageSquareQuote, material: FileText }

function Snippet({ text, query }: { text: string; query: string }) {
  const plain = text.replace(/\s+/g, ' ').trim()
  const needle = normalizeText(query)
  const index = needle ? plain.toLocaleLowerCase('zh-CN').indexOf(needle) : -1
  const start = index >= 0 ? Math.max(0, index - 34) : 0
  const end =
    index >= 0 ? Math.min(plain.length, index + needle.length + 56) : Math.min(96, plain.length)
  const before = plain.slice(start, index >= 0 ? index : end)
  const match = index >= 0 ? plain.slice(index, index + needle.length) : ''
  const after = index >= 0 ? plain.slice(index + needle.length, end) : ''
  return (
    <>
      {start > 0 && '···'}
      {before}
      {match && <mark>{match}</mark>}
      {after}
      {end < plain.length && '···'}
    </>
  )
}

function ResultCard({ result, query }: { result: SearchResult; query: string }) {
  const Icon = icons[result.type]
  const navigate = useNavigate()
  const content = (
    <Card>
      <CardContent className="flex gap-4">
        <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-muted">
          <Icon className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="mb-1 flex flex-wrap items-center gap-2">
            <strong className="text-sm">{result.title}</strong>
            <Badge variant="outline">{labels[result.type]}</Badge>
            {result.type === 'record' || result.type === 'quote' ? (
              <span className="record-source-action ml-auto inline-flex items-center gap-1.5 text-meta font-medium text-primary">
                <BookOpenText className="size-3.5" />
                跳转到原记录
              </span>
            ) : result.type === 'material' ? (
              <span className="record-source-action ml-auto inline-flex items-center gap-1.5 text-meta font-medium text-primary">
                <FileText className="size-3.5" />
                打开资料
              </span>
            ) : null}
          </div>
          <p className="mb-1 text-meta text-muted-foreground">{result.meta || result.id}</p>
          <p className="line-clamp-2 text-sm leading-6 text-muted-foreground">
            <Snippet text={result.text} query={query} />
          </p>
        </div>
      </CardContent>
    </Card>
  )
  if (!result.href) return <div aria-disabled="true">{content}</div>
  const anchor = result.href.split('#')[1]
  return (
    <Link
      to={result.href}
      className={interactiveSurfaceVariants({ kind: 'card' })}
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
}

export function SearchPage() {
  const [params, setParams] = useSearchParams()
  const [query, setQuery] = useState(() => params.get('q') || '')
  const [debouncedQuery, setDebouncedQuery] = useState(query)
  const [types, setTypes] = useState<Set<SearchType>>(
    new Set(['record', 'person', 'quote', 'material']),
  )
  const [recordOrder, setRecordOrder] = useState<RecordOrder>('descending')
  const [privateChapter, setPrivateChapter] = useState<string>(() =>
    recordChapter(params.get('chapter')),
  )
  const resource = useArchive()
  const chapter = resource.fullRequested ? privateChapter : recordChapter(params.get('chapter'))
  const supplementalResource = useAsyncData(
    async () => [
      ...(await loadSupplementalRecords()),
      ...(resource.full ? await loadSupplementalRecords({ hidden: true }) : []),
    ],
    [resource.full],
  )
  const materialsResource = useAsyncData(() => loadMaterials())
  const { hideProfanity } = useContentPreferences()

  const returning = useReadingPosition(
    { query, chapter, recordOrder, types },
    Boolean(resource.data) && !supplementalResource.loading && !materialsResource.loading,
    (saved) => {
      setQuery(saved.query)
      setDebouncedQuery(saved.query)
      setPrivateChapter(saved.chapter)
      setRecordOrder(saved.recordOrder)
      setTypes(saved.types)
    },
  )
  useEffect(() => {
    if (resource.fullRequested) return
    const next = params.get('q') || ''
    setQuery(next)
    setDebouncedQuery(next)
  }, [params, resource.fullRequested])
  const updateSearch = useCallback(
    (nextChapter: string) => {
      if (resource.fullRequested) {
        setPrivateChapter(nextChapter)
        return
      }
      setParams(
        (current) => {
          const next = new URLSearchParams(current)
          if (query.trim()) next.set('q', query)
          else next.delete('q')
          if (nextChapter) next.set('chapter', nextChapter)
          else next.delete('chapter')
          return next
        },
        { replace: true },
      )
    },
    [query, resource.fullRequested, setParams],
  )
  useEffect(() => {
    if (resource.fullRequested ? query === debouncedQuery : query === (params.get('q') || ''))
      return
    const timer = window.setTimeout(() => {
      setDebouncedQuery(query)
      if (!resource.fullRequested) updateSearch(chapter)
    }, 120)
    return () => window.clearTimeout(timer)
  }, [chapter, debouncedQuery, params, query, resource.fullRequested, updateSearch])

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
        onRetry={() => {
          resource.retry()
          supplementalResource.retry()
          materialsResource.retry()
        }}
      />
    )
  else if (!debouncedQuery.trim())
    body = <EmptyState title={`已索引 ${index.length} 个条目，输入关键词开始搜索`} />
  else if (!total) body = <EmptyState title="没有找到匹配条目" />
  else
    body = (
      <div className="grid gap-5">
        <p className="text-sm text-muted-foreground">找到 {total} 个结果</p>
        {grouped.map((group) => (
          <section key={group.type} aria-labelledby={`search-${group.type}`}>
            <h2
              id={`search-${group.type}`}
              className="mb-3 font-heading text-section-title font-semibold"
            >
              {labels[group.type]}{' '}
              <span className="text-sm font-normal text-muted-foreground">
                {group.items.length}
              </span>
            </h2>
            <div className="grid gap-3">
              {group.items.map((result) => (
                <ResultCard
                  key={`${result.type}-${result.id}`}
                  result={result}
                  query={debouncedQuery}
                />
              ))}
            </div>
          </section>
        ))}
      </div>
    )

  return (
    <div>
      <PageHeading title="搜索" />
      <Card className="mb-6">
        <CardContent>
          <div className="relative">
            <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              className="h-12 pl-10 text-base"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="输入人名、日期、原话、记录或资料内容"
              aria-label="搜索档案"
              autoFocus={!returning}
            />
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {['', 'main', 'continuation'].map((value, index) => (
              <FilterToggle
                key={value}
                pressed={chapter === value}
                onPressedChange={() => updateSearch(value)}
              >
                {['全部篇章', '正篇', '续篇'][index]}
              </FilterToggle>
            ))}
            {(['record', 'person', 'quote', 'material'] as const).map((type) => (
              <FilterToggle
                key={type}
                pressed={types.has(type)}
                onPressedChange={() => toggle(type)}
              >
                {labels[type]}
              </FilterToggle>
            ))}
            {types.has('record') && (
              <RecordOrderToggle
                value={recordOrder}
                onValueChange={setRecordOrder}
                ariaLabel="搜索记录结果显示顺序"
              />
            )}
          </div>
        </CardContent>
      </Card>
      <div className="motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-(--interaction-duration-slow)">
        {body}
      </div>
    </div>
  )
}
