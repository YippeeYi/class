import { ArrowLeft, UserRound } from 'lucide-react'
import { Fragment, useMemo, useState } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router'

import { AnnotationAction } from '@/components/archive/annotation-action'
import { EmptyState, ErrorState, PageSkeleton } from '@/components/archive/async-state'
import { ImageViewer } from '@/components/archive/image-viewer'
import { interactiveSurfaceVariants } from '@/components/archive/interaction'
import { MarkupContent } from '@/components/archive/markup-content'
import { PageHeading, SectionHeading } from '@/components/archive/page-heading'
import { RecordCard } from '@/components/archive/record-card'
import {
  EMPTY_RECORD_CRITERIA,
  filterRecords,
  type RecordCriteria,
  RecordFilters,
} from '@/components/archive/record-filters'
import { type RecordOrder, RecordOrderToggle } from '@/components/archive/record-order-toggle'
import { SegmentedTabsList } from '@/components/archive/segmented-tabs'
import { PageHeaderActions } from '@/components/layout/page-header'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Button, buttonVariants } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { Tabs } from '@/components/ui/tabs'
import { useArchive, useReadingPosition } from '@/features/archive/archive-context'
import { useContentPreferences } from '@/features/preferences/content-preferences'
import { RecordSectionHeading } from '@/features/records/record-directory'
import { useAsyncData } from '@/hooks/use-async-data'
import { usePersonDocumentTitle } from '@/hooks/use-document-title'
import { useSignedAsset } from '@/hooks/use-signed-asset'
import { personRole, roleLabels } from '@/lib/archive'
import {
  extractAuthorIds,
  extractParticipantIds,
  stripMarkup,
  visiblePersonAliases,
} from '@/lib/markup'
import { recordStableKey } from '@/lib/record-identity'
import { isModifiedRecordClick } from '@/lib/record-navigation'
import { orderRecords } from '@/lib/record-order'
import { compareEventDates, recordChapter } from '@/lib/record-stream'
import { loadSupplementalRecords } from '@/services/data'
import type { Person, RecordItem } from '@/types/domain'
import '@/styles/people.css'

const participantCache = new WeakMap<RecordItem, string[]>()
const authorCache = new WeakMap<RecordItem, string[]>()
const personRecordModes = [
  { value: 'participated', label: '参与的事件' },
  { value: 'authored', label: '记录的事件' },
] as const

function participantIds(record: RecordItem) {
  const cached = participantCache.get(record)
  if (cached) return cached
  const value = extractParticipantIds(record.content)
  participantCache.set(record, value)
  return value
}

function authorIds(record: RecordItem) {
  const cached = authorCache.get(record)
  if (cached) return cached
  const value = extractAuthorIds(record)
  authorCache.set(record, value)
  return value
}

function PersonAvatar({ person }: { person: Person }) {
  const remote = /^https?:\/\//i.test(person.avatarUrl)
  const signed = useSignedAsset(remote ? '' : person.avatarUrl, {
    variant: 'preview',
    width: 384,
    quality: 76,
  })
  const src = remote ? person.avatarUrl : signed.src
  const label = stripMarkup(person.name || person.id) || person.id
  const avatar = (
    <Avatar className="size-full rounded-md after:rounded-md" aria-label={label}>
      {src && (
        <AvatarImage
          src={src}
          alt={label}
          width={192}
          height={192}
          loading="eager"
          decoding="async"
          fetchPriority="high"
          className="rounded-md"
        />
      )}
      <AvatarFallback className="rounded-md bg-muted font-heading text-3xl font-semibold text-primary">
        {label ? [...label][0] : <UserRound className="size-8" />}
      </AvatarFallback>
    </Avatar>
  )
  if (!src) return avatar
  return (
    <ImageViewer
      path={remote ? '' : person.avatarUrl}
      initialUrl={src}
      initialDimensions={{ width: 192, height: 192 }}
      alt={`${label}的头像`}
      trigger={
        <Button
          type="button"
          variant="ghost"
          className={`${interactiveSurfaceVariants({ kind: 'media' })} size-full rounded-md p-0`}
          aria-label={`查看${label}的头像大图`}
        >
          {avatar}
        </Button>
      }
    />
  )
}

export function PersonPage() {
  const location = useLocation()
  return <PersonVisit key={location.key} fromPeople={location.state?.fromPeople} />
}

function PersonVisit({ fromPeople }: { fromPeople?: boolean }) {
  const { hideProfanity } = useContentPreferences()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const id = params.get('id') || ''
  const initialMode = params.get('mode') === 'authored' ? 'authored' : 'participated'
  const [mode, setMode] = useState(initialMode)
  const chapter = recordChapter(params.get('chapter'))
  const [criteria, setCriteria] = useState<RecordCriteria>({ ...EMPTY_RECORD_CRITERIA, chapter })
  const [recordOrder, setRecordOrder] = useState<RecordOrder>('descending')
  const resource = useArchive()
  const supplementalResource = useAsyncData(
    async () => [
      ...(await loadSupplementalRecords()),
      ...(resource.full ? await loadSupplementalRecords({ hidden: true }) : []),
    ],
    [resource.full],
    { readingKey: 'supplements' },
  )
  const person = resource.data?.people.find((item) => item.id === id || item.archiveId === id)
  const personKey = person?.id || id
  const personTitleName = person ? stripMarkup(person.name || '').trim() : ''
  usePersonDocumentTitle(personTitleName)
  const relatedSources = useMemo(
    () => [...(resource.data?.records || []), ...(supplementalResource.data || [])],
    [resource.data?.records, supplementalResource.data],
  )
  const participatedRecords = useMemo(
    () => relatedSources.filter((record) => participantIds(record).includes(personKey)),
    [personKey, relatedSources],
  )
  const authoredRecords = useMemo(
    () => relatedSources.filter((record) => authorIds(record).includes(personKey)),
    [personKey, relatedSources],
  )
  const allRelated = mode === 'authored' ? authoredRecords : participatedRecords
  const hasContinuation = allRelated.some((record) => record.chapter === 'continuation')
  const related = useMemo(
    () =>
      orderRecords(
        filterRecords(allRelated, criteria, hideProfanity),
        recordOrder,
        compareEventDates,
      ),
    [allRelated, criteria, hideProfanity, recordOrder],
  )

  useReadingPosition(
    { mode, criteria, recordOrder },
    Boolean(person) && !supplementalResource.loading,
    (saved) => {
      setMode(saved.mode)
      setCriteria(saved.criteria)
      setRecordOrder(saved.recordOrder)
    },
    32,
  )

  const displayName = person ? stripMarkup(person.name || person.id) || person.id : '人物资料'
  const heading = (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3">
      <PageHeading
        title={displayName}
        headerTitle={personTitleName || '人物'}
        showTitleInContent
        className="mb-0 min-w-0 [overflow-wrap:anywhere]"
      />
      {person && !resource.error && (
        <AnnotationAction records={relatedSources} preferred={related} />
      )}
      <PageHeaderActions>
        <Link
          to="/people"
          className={buttonVariants({ variant: 'ghost', className: 'h-10 px-2 text-primary' })}
          onClick={(event) => {
            if (!fromPeople || !window.history.state?.idx || isModifiedRecordClick(event)) return
            event.preventDefault()
            navigate(-1)
          }}
        >
          <ArrowLeft />
          返回人物
        </Link>
      </PageHeaderActions>
    </div>
  )
  if (resource.loading)
    return (
      <div className="person-file grid gap-4">
        {heading}
        <PageSkeleton rows={5} />
      </div>
    )
  if (resource.error)
    return (
      <div className="person-file grid gap-4">
        {heading}
        <ErrorState
          title="人物资料加载失败"
          onRetry={resource.retry}
          retrying={resource.retrying}
        />
      </div>
    )
  if (!person)
    return (
      <div className="person-file grid gap-4">
        {heading}
        <EmptyState
          title={id ? '没有找到这位人物' : '人物参数缺失'}
          description="请从人物页重新打开。"
        />
      </div>
    )
  const aliasText = visiblePersonAliases(person).join('、') || '—'
  return (
    <div
      className="person-file"
      onClickCapture={(event) => {
        if (
          event.button !== 0 ||
          isModifiedRecordClick(event) ||
          !(event.target instanceof Element)
        )
          return
        const link = event.target.closest<HTMLAnchorElement>('a[data-person-id]')
        if (!link || link.hasAttribute('download') || (link.target && link.target !== '_self'))
          return
        const targetId = link.dataset.personId
        if (targetId && (targetId === person.id || targetId === person.archiveId))
          event.preventDefault()
      }}
    >
      <section className="person-intro" aria-label="基本资料">
        <div className="person-portrait grid aspect-square min-w-0 self-start">
          <PersonAvatar key={person.id} person={person} />
        </div>
        <div className="min-w-0">
          <div className="mb-2 flex flex-wrap items-center gap-2 text-sm font-medium text-primary">
            <span>{roleLabels[personRole(person.role)]}</span>
            {person.subject && (
              <span className="border-l border-(--rule) pl-2">{stripMarkup(person.subject)}</span>
            )}
          </div>
          {heading}
        </div>
        <dl className="text-data">
          <div>
            <dt>别名</dt>
            <dd>{aliasText}</dd>
          </div>
          <div>
            <dt>人物 ID</dt>
            <dd>{person.id}</dd>
          </div>
        </dl>
        {person.bio && (
          <section className="person-bio" aria-label="简介">
            <MarkupContent content={person.bio} />
          </section>
        )}
      </section>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <SectionHeading>
            相关记录{' '}
            <span className="font-sans text-sm font-normal tabular-nums text-muted-foreground">
              {related.length}
            </span>
          </SectionHeading>
          {supplementalResource.loading && (
            <span className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
              <Spinner aria-hidden="true" />
              <span className="person-pending">正在补全书面记录…</span>
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {(authoredRecords.length > 0 || mode === 'authored') && (
            <Tabs
              value={mode}
              onValueChange={(value) => {
                setMode(value)
                setCriteria({ ...EMPTY_RECORD_CRITERIA, chapter: criteria.chapter })
              }}
            >
              <SegmentedTabsList
                value={mode as (typeof personRecordModes)[number]['value']}
                items={personRecordModes}
                ariaLabel="人物相关记录模式"
              />
            </Tabs>
          )}
          <RecordOrderToggle
            value={recordOrder}
            onValueChange={setRecordOrder}
            ariaLabel="人物相关记录显示顺序"
          />
        </div>
      </div>
      <RecordFilters records={allRelated} value={criteria} onChange={setCriteria} />
      {supplementalResource.error && (
        <Alert variant="destructive" className="mb-4" role="alert">
          <AlertTitle>补充记录暂未载入</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>人物资料和普通记录仍可使用；重试后会补全箴言与补充记录。</span>
            <Button size="sm" variant="outline" onClick={supplementalResource.retry}>
              重试
            </Button>
          </AlertDescription>
        </Alert>
      )}
      <div className="record-register">
        {related.length ? (
          related.map((record, index) => (
            <Fragment key={recordStableKey(record)}>
              <RecordSectionHeading
                records={related}
                index={index}
                hasContinuation={hasContinuation}
              />
              <RecordCard record={record} />
            </Fragment>
          ))
        ) : (
          <EmptyState title="暂时没有相关记录" />
        )}
      </div>
    </div>
  )
}
