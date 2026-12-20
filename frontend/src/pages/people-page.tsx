import { Search, X } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'

import { EmptyState, ErrorState, PageSkeleton } from '@/components/archive/async-state'
import { FilterToggle } from '@/components/archive/filter-toggle'
import { textLinkClassName } from '@/components/archive/interaction'
import { PageHeading } from '@/components/archive/page-heading'
import { RecordOrderToggle } from '@/components/archive/record-order-toggle'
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tabs } from '@/components/ui/tabs'
import { useArchive, useReadingPosition } from '@/features/archive/archive-context'
import { normalizeText, personRole, roleLabels } from '@/lib/archive'
import { stripMarkup } from '@/lib/markup'
import { buildPeopleStats } from '@/lib/stats'
import type { Person } from '@/types/domain'
import '@/styles/people.css'

const subjectOrder = ['语文', '数学', '英语', '物理', '化学', '生物', '历史', '政治', '地理']
type Role = keyof typeof roleLabels
type SortKey = 'id' | 'participation' | 'record' | 'characters' | 'subject'
type Stats = ReturnType<typeof buildPeopleStats>

type PeopleOrder = { sort: SortKey; descending: boolean; mainFirst: boolean }
const initialOrder: PeopleOrder = { sort: 'id', descending: false, mainFirst: false }
const roles = ['student', 'teacher', 'other'] as const
const roleItems = [
  { value: 'all', label: '全部' },
  ...roles.map((value) => ({ value, label: roleLabels[value] })),
] as const

function aliasOf(person: Person) {
  return stripMarkup(person.alias || person.aliases?.join('、') || '')
}

function PeopleSection({
  role,
  people,
  stats,
  order,
  onOrderChange,
}: {
  role: Role
  people: Person[]
  stats: Stats
  order: PeopleOrder
  onOrderChange: (value: Partial<PeopleOrder>) => void
}) {
  const { sort, descending, mainFirst } = order
  const list = useMemo(() => {
    const direction = descending ? -1 : 1
    return [...people].sort((a, b) => {
      if (role === 'teacher' && mainFirst && a.main !== b.main)
        return Number(b.main) - Number(a.main)
      const idOrder = a.id.localeCompare(b.id) * direction
      if (sort === 'participation')
        return (
          ((stats.participation.get(a.id) || 0) - (stats.participation.get(b.id) || 0)) *
            direction || idOrder
        )
      if (sort === 'record')
        return (
          ((stats.authored.get(a.id) || 0) - (stats.authored.get(b.id) || 0)) * direction || idOrder
        )
      if (sort === 'characters')
        return (
          ((stats.characters.get(a.id) || 0) - (stats.characters.get(b.id) || 0)) * direction ||
          idOrder
        )
      if (sort === 'subject') {
        const rank = (person: Person) => {
          const index = subjectOrder.indexOf(stripMarkup(person.subject).trim())
          return index < 0 ? Number.MAX_SAFE_INTEGER : index
        }
        const aRank = rank(a)
        const bRank = rank(b)
        if (aRank === Number.MAX_SAFE_INTEGER || bRank === Number.MAX_SAFE_INTEGER) {
          if (aRank !== bRank) return aRank === Number.MAX_SAFE_INTEGER ? 1 : -1
        }
        return (aRank - bRank) * direction || idOrder
      }
      return idOrder
    })
  }, [descending, mainFirst, people, role, sort, stats])
  return (
    <section data-people-role={role} aria-labelledby={`people-${role}`} className="min-w-0">
      <header className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 id={`people-${role}`} className="font-heading text-section-title font-semibold">
          {roleLabels[role]}{' '}
          <span className="ml-1 font-sans text-sm font-normal tabular-nums text-muted-foreground">
            {list.length} 人
          </span>
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <Select value={sort} onValueChange={(value) => onOrderChange({ sort: value as SortKey })}>
            <SelectTrigger
              size="sm"
              aria-label={`${roleLabels[role]}排序方式`}
              className="min-h-9 min-w-32 bg-card"
            >
              <SelectValue>
                {
                  {
                    id: '按 ID',
                    participation: '按参与数',
                    record: '按记录数',
                    characters: '按记录字数',
                    subject: '按学科',
                  }[sort]
                }
              </SelectValue>
            </SelectTrigger>
            <SelectContent align="start">
              <SelectItem value="id">按 ID</SelectItem>
              <SelectItem value="participation">按参与数</SelectItem>
              {role === 'student' && <SelectItem value="record">按记录数</SelectItem>}
              {role === 'student' && <SelectItem value="characters">按记录字数</SelectItem>}
              {role === 'teacher' && <SelectItem value="subject">按学科</SelectItem>}
            </SelectContent>
          </Select>
          <RecordOrderToggle
            value={descending ? 'descending' : 'ascending'}
            onValueChange={(value) => onOrderChange({ descending: value === 'descending' })}
            ariaLabel={`${roleLabels[role]}显示顺序`}
          />
          {role === 'teacher' && (
            <FilterToggle
              className="min-h-9"
              pressed={mainFirst}
              onPressedChange={(mainFirst) => onOrderChange({ mainFirst })}
            >
              主要老师优先
            </FilterToggle>
          )}
        </div>
      </header>
      <div className="border-y border-(--rule) motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-(--interaction-duration-slow)">
        <Table className="people-table text-data leading-6" aria-label={`${roleLabels[role]}名册`}>
          <TableHeader>
            <TableRow>
              <TableHead>序号</TableHead>
              <TableHead>姓名</TableHead>
              <TableHead>别名</TableHead>
              <TableHead>参与</TableHead>
              {role === 'student' && (
                <>
                  <TableHead>记录</TableHead>
                  <TableHead>记录字数</TableHead>
                </>
              )}
              {role === 'teacher' && <TableHead>学科</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.map((person, index) => {
              const alias = aliasOf(person)
              const isMainTeacher = role === 'teacher' && person.main
              return (
                <TableRow
                  key={person.id}
                  className={
                    isMainTeacher
                      ? 'bg-primary/[0.045] hover:bg-primary/[0.085] dark:bg-primary/[0.075] dark:hover:bg-primary/[0.12] [&>td:first-child]:border-l-2 [&>td:first-child]:border-l-primary/55'
                      : undefined
                  }
                >
                  <TableCell className="text-muted-foreground">{index + 1}</TableCell>
                  <TableCell className="font-medium">
                    <Link
                      data-name
                      className={textLinkClassName}
                      state={{ fromPeople: true }}
                      to={`/person?id=${encodeURIComponent(person.id)}`}
                    >
                      {stripMarkup(person.name || person.id) || person.id}
                    </Link>
                    {alias && (
                      <span className="people-narrow-alias">
                        <span className="sr-only">别名 </span>
                        {alias}
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="text-muted-foreground">{alias || '—'}</TableCell>
                  <TableCell>{stats.participation.get(person.id) || 0}</TableCell>
                  {role === 'student' && (
                    <>
                      <TableCell>{stats.authored.get(person.id) || 0}</TableCell>
                      <TableCell>
                        {(stats.characters.get(person.id) || 0).toLocaleString()}
                      </TableCell>
                    </>
                  )}
                  {role === 'teacher' && (
                    <TableCell>{stripMarkup(person.subject) || '—'}</TableCell>
                  )}
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </div>
    </section>
  )
}

export function PeoplePage() {
  const resource = useArchive()
  const input = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [role, setRole] = useState<Role | 'all'>('all')
  const [orders, setOrders] = useState<Record<Role, PeopleOrder>>({
    student: initialOrder,
    teacher: initialOrder,
    other: initialOrder,
  })
  useReadingPosition({ query, role, orders }, Boolean(resource.data), (saved) => {
    setQuery(saved.query)
    setRole(saved.role)
    setOrders(saved.orders)
  })
  const stats = useMemo(() => buildPeopleStats(resource.data?.records || []), [resource.data])
  const groups = useMemo(() => {
    const needle = normalizeText(query)
    const output: Record<Role, Person[]> = { student: [], teacher: [], other: [] }
    for (const person of resource.data?.people || []) {
      const group = personRole(person.role)
      if (role !== 'all' && role !== group) continue
      if (
        needle &&
        !normalizeText([person.id, stripMarkup(person.name), aliasOf(person)].join(' ')).includes(
          needle,
        )
      )
        continue
      output[group].push(person)
    }
    return output
  }, [resource.data, role, query])
  const total = roles.reduce((sum, key) => sum + groups[key].length, 0)
  return (
    <div className="people-directory">
      <PageHeading title="人物" />
      {resource.loading && <PageSkeleton rows={5} />}
      {resource.error && <ErrorState title="人物加载失败" onRetry={resource.retry} />}
      {resource.data && resource.data.people.length === 0 && (
        <EmptyState title="人物为空" description="人物资料尚未上传，稍后再来查看。" />
      )}
      {resource.data && resource.data.people.length > 0 && (
        <>
          <div className="people-tools">
            <Tabs value={role} onValueChange={(value) => setRole(value as typeof role)}>
              <SegmentedTabsList
                value={role}
                items={roleItems}
                ariaLabel="人物分组"
                className="w-full"
                triggerClassName="min-h-8.5 px-3"
              />
            </Tabs>
            <div className="relative min-w-0">
              <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                ref={input}
                className="h-10 bg-card px-9 text-base"
                placeholder="搜索姓名、别名或 ID"
                aria-label="搜索姓名、别名或 ID"
                autoComplete="off"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
              {query && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="清空人物搜索"
                  className="absolute top-0 right-0 size-10"
                  onClick={() => {
                    setQuery('')
                    input.current?.focus()
                  }}
                >
                  <X />
                </Button>
              )}
            </div>
            <p className="sr-only" role="status">
              找到 {total} 人
            </p>
          </div>
          {total === 0 ? (
            <EmptyState title="没有找到匹配的人物" description="请尝试其他名字或分组。" />
          ) : (
            <div className="grid gap-8 pt-5">
              {roles.map(
                (key) =>
                  groups[key].length > 0 && (
                    <PeopleSection
                      key={key}
                      role={key}
                      people={groups[key]}
                      stats={stats}
                      order={orders[key]}
                      onOrderChange={(value) =>
                        setOrders((current) => ({
                          ...current,
                          [key]: { ...current[key], ...value },
                        }))
                      }
                    />
                  ),
              )}
            </div>
          )}
        </>
      )}
    </div>
  )
}
