import { ArrowDown } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'

import { EmptyState, ErrorState, PageSkeleton } from '@/components/archive/async-state'
import { PageHeading } from '@/components/archive/page-heading'
import { SegmentedTabsList } from '@/components/archive/segmented-tabs'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Tabs } from '@/components/ui/tabs'
import { useArchive, useReadingPosition } from '@/features/archive/archive-context'
import { useContentPreferences } from '@/features/preferences/content-preferences'
import { DailyDistributionCell, dailyAuthorColor } from '@/features/timeline/daily-distribution'
import {
  AuthorDistributionChartPanel,
  buildAuthorPie,
  TimelineBarChart,
} from '@/features/timeline/timeline-charts'
import {
  timelineDateParts as dateParts,
  groupTimelinePeriods,
  type TimelineMetric as Metric,
  timelineMetricValue as metricValue,
  recordMentions,
  timelineMonthStats,
  timelineScale,
  topTimelineEntries as topEntries,
} from '@/features/timeline/timeline-model'
import { usePersistentHighlight } from '@/hooks/use-persistent-highlight'
import { stripMarkup } from '@/lib/markup'
import { filterProfanity } from '@/lib/profanity'
import { quoteRecordTarget } from '@/lib/quote-navigation'
import { recordAuthorHref } from '@/lib/record-identity'
import { prepareRecordJump, recordClientHref, recordPeriodLink } from '@/lib/record-navigation'
import '@/features/timeline/timeline.css'

const metricItems = [
  { value: 'count', label: '记录条数' },
  { value: 'characters', label: '记录字数' },
] as const
function jumpToPeriod(id: string) {
  const section = document.getElementById(id)
  section?.focus({ preventScroll: true })
  section?.scrollIntoView({ block: 'start' })
}

export function TimelinePage() {
  const { hideProfanity } = useContentPreferences()
  const resource = useArchive()
  const navigate = useNavigate()
  const [routeParams, setParams] = useSearchParams()
  const [privateParams, setPrivateParams] = useState(routeParams)
  const params = resource.fullRequested ? privateParams : routeParams
  const [metric, setMetric] = useState<Metric>('count')
  const [navigationError, setNavigationError] = useState('')
  const {
    activeId: activeDailyAuthor,
    activatePointer: activateDailyAuthorPointer,
    clearPointer: clearDailyAuthorPointer,
    activateFocus: activateDailyAuthorFocus,
    clearFocusWhenLeaving: clearDailyAuthorFocusWhenLeaving,
  } = usePersistentHighlight()
  const scope = params.get('chapter')
  const chapter = scope === 'continuation' || scope === 'all' ? scope : 'main'
  useReadingPosition({ privateParams, metric }, Boolean(resource.data), (saved) => {
    setPrivateParams(saved.privateParams)
    setMetric(saved.metric)
  })
  const selectPeriod = (nextChapter: string, year = '', month = '') => {
    const next = new URLSearchParams()
    if (nextChapter !== 'main') next.set('chapter', nextChapter)
    if (year) next.set('year', year)
    if (month) next.set('month', month)
    if (resource.fullRequested) setPrivateParams(next)
    else setParams(next, { replace: true })
  }
  const records = useMemo(
    () =>
      (resource.data?.records || []).filter(
        (record) => chapter === 'all' || (record.chapter || 'main') === chapter,
      ),
    [resource.data, chapter],
  )
  const chapterQuotes = useMemo(() => {
    const sources = new Set(records.map((record) => record.archiveId || record.id))
    return (resource.data?.quotes || []).filter((quote) => sources.has(quote.recordFile))
  }, [records, resource.data?.quotes])
  const quoteTotal = chapterQuotes.length
  const archivePeriods = useMemo(() => groupTimelinePeriods(records), [records])
  const years = useMemo(() => [...archivePeriods.byYear.keys()].sort().reverse(), [archivePeriods])
  const yearTotals = useMemo(
    () =>
      new Map(
        years.map((item) => [item, metricValue(archivePeriods.byYear.get(item) || [], metric)]),
      ),
    [archivePeriods, metric, years],
  )
  const requestedYear = params.get('year') || ''
  const year = years.includes(requestedYear) ? requestedYear : years[0] || ''
  const requestedMonth = params.get('month') || ''

  const monthly = useMemo(
    () =>
      Array.from({ length: 12 }, (_, index) => {
        const key = String(index + 1).padStart(2, '0')
        const items = archivePeriods.byMonth.get(`${year}-${key}`) || []
        return { key, label: `${index + 1}月`, records: items, value: metricValue(items, metric) }
      }),
    [archivePeriods, metric, year],
  )

  const month = monthly.some((item) => item.key === requestedMonth && item.records.length)
    ? requestedMonth
    : [...monthly].reverse().find((item) => item.records.length)?.key || ''
  useEffect(() => {
    if (resource.fullRequested || !resource.data) return
    if (requestedYear === year && requestedMonth === month) return
    const next = new URLSearchParams(params)
    if (year) next.set('year', year)
    else next.delete('year')
    if (month) next.set('month', month)
    else next.delete('month')
    setParams(next, { replace: true })
  }, [
    year,
    month,
    requestedYear,
    requestedMonth,
    params,
    setParams,
    resource.data,
    resource.fullRequested,
  ])

  const selected = monthly.find((item) => item.key === month)
  const selectedRecords = selected?.records || []
  const yearRecords = archivePeriods.byYear.get(year) || []
  const unit = metric === 'count' ? '条' : '字'
  const knownPeople = useMemo(
    () =>
      new Map(
        (resource.data?.people || []).map((person) => [
          person.id,
          person.name || person.alias || person.id,
        ]),
      ),
    [resource.data?.people],
  )
  const knownQuotes = useMemo(
    () =>
      new Map(
        chapterQuotes.map((quote) => [
          quote.id,
          filterProfanity(stripMarkup(quote.quote), hideProfanity),
        ]),
      ),
    [hideProfanity, chapterQuotes],
  )
  const quoteById = useMemo(
    () => new Map(chapterQuotes.map((quote) => [quote.id, quote])),
    [chapterQuotes],
  )
  const daysInMonth = year && month ? new Date(Number(year), Number(month), 0).getDate() : 31
  const { people, authors, quotes, activeDays, daily } = useMemo(
    () => timelineMonthStats(selectedRecords, metric, knownQuotes, daysInMonth),
    [daysInMonth, knownQuotes, metric, selectedRecords],
  )
  const authorColors = useMemo(
    () =>
      new Map(
        [...new Set((resource.data?.records || []).map((record) => record.author || 'unknown'))]
          .sort((a, b) => a.localeCompare(b))
          .map((id, index) => [id, dailyAuthorColor(index)]),
      ),
    [resource.data?.records],
  )
  const overallAuthorPie = useMemo(
    () => buildAuthorPie(records, metric, knownPeople, authorColors),
    [authorColors, knownPeople, metric, records],
  )
  const yearAuthorPie = useMemo(
    () => buildAuthorPie(yearRecords, metric, knownPeople, authorColors),
    [authorColors, knownPeople, metric, yearRecords],
  )
  const monthAuthorPie = useMemo(
    () => buildAuthorPie(selectedRecords, metric, knownPeople, authorColors),
    [authorColors, knownPeople, metric, selectedRecords],
  )
  const allMonths = useMemo(() => {
    return [...archivePeriods.byMonth.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, items]) => ({ key, label: key, value: metricValue(items, metric) }))
  }, [archivePeriods, metric])
  const overallMonthScale = timelineScale(
    allMonths.map((item) => item.value),
    metric,
    'month',
  )
  const dailyScale = timelineScale(
    daily.map((item) => item.value),
    metric,
    'day',
  )
  const dailyAuthorLegend = useMemo(
    () => [...authors.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
    [authors],
  )
  const resolvedActiveDailyAuthor = dailyAuthorLegend.some(([id]) => id === activeDailyAuthor)
    ? activeDailyAuthor
    : null

  const openQuoteSource = (id: string) => {
    const quote = quoteById.get(id)
    if (!quote) {
      setNavigationError('没有找到这条名言。')
      return
    }
    const target = quoteRecordTarget(quote, records)
    if (!target.href || !target.anchor) {
      setNavigationError(
        target.sources.length > 1
          ? '这条名言匹配到多条记录，请检查记录标记。'
          : '没有找到这条名言对应的记录。',
      )
      return
    }
    setNavigationError('')
    prepareRecordJump(target.anchor)
    navigate(recordClientHref(target.href))
  }
  const summaryStats = useMemo(() => {
    const undated = records.filter((record) => !dateParts(record)).length
    return [
      {
        label: metric === 'count' ? '全部记录' : '档案总字数',
        value: metricValue(records, metric),
      },
      {
        label: '有记录月份',
        value: archivePeriods.byMonth.size,
      },
      {
        label: metric === 'count' ? '重要记录' : '重要记录字数',
        value: metricValue(
          records.filter((record) => record.importance === 'important'),
          metric,
        ),
      },
      {
        label: '活跃人物',
        value: new Set(records.flatMap((record) => recordMentions(record).peopleIds)).size,
      },
      { label: '名言', value: quoteTotal },
      ...(undated ? [{ label: '日期待考', value: undated }] : []),
    ]
  }, [archivePeriods, metric, records, quoteTotal])

  return (
    <div className="timeline-page">
      <div className="timeline-tools">
        <Tabs value={chapter} onValueChange={(value) => selectPeriod(value || 'main')}>
          <SegmentedTabsList
            value={chapter}
            items={[
              { value: 'main', label: '高中时期' },
              { value: 'continuation', label: '毕业以后' },
              { value: 'all', label: '全档案' },
            ]}
            ariaLabel="统计篇章"
            className="w-full"
            triggerClassName="min-h-8.5"
          />
        </Tabs>
        <PageHeading
          title="统计"
          className="mb-0"
          actions={
            <Tabs value={metric} onValueChange={(value) => setMetric(value as Metric)}>
              <SegmentedTabsList
                value={metric}
                items={metricItems}
                ariaLabel="统计指标"
                className="w-full"
                triggerClassName="min-h-8.5"
              />
            </Tabs>
          }
        />
        {year && (
          <nav aria-label="跳转到统计分区">
            <Button
              variant="ghost"
              aria-label={`${year} 年，跳到年度统计`}
              onClick={() => jumpToPeriod('timeline-year')}
            >
              {year} 年
            </Button>
            {selected && (
              <>
                <Button
                  variant="ghost"
                  aria-label={`${selected.label}，跳到月度统计`}
                  onClick={() => jumpToPeriod('timeline-month')}
                >
                  {selected.label}
                </Button>
                <Button variant="ghost" onClick={() => jumpToPeriod('timeline-daily')}>
                  每日分布 <ArrowDown aria-hidden="true" />
                </Button>
              </>
            )}
          </nav>
        )}
      </div>
      {resource.loading && <PageSkeleton rows={5} />}
      {resource.error && (
        <ErrorState title="统计加载失败" onRetry={resource.retry} retrying={resource.retrying} />
      )}
      {navigationError && (
        <Alert variant="destructive" className="mb-5" role="alert">
          <AlertTitle>无法打开名言来源</AlertTitle>
          <AlertDescription>{navigationError}</AlertDescription>
        </Alert>
      )}
      {resource.data && !resource.error && !records.length && (
        <EmptyState title={chapter === 'continuation' ? '续篇尚未落笔' : '暂无可统计的记录'} />
      )}
      {resource.data && records.length > 0 && (
        <div className="min-w-0 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-(--interaction-duration-slow)">
          <section aria-label="篇章统计摘要" className="timeline-totals">
            {summaryStats.map(({ label, value }) => (
              <article key={label}>
                {label === '日期待考' ? (
                  <Link
                    className="app-text-link"
                    {...recordPeriodLink(resource.full, chapter, 'unknown')}
                  >
                    {label}
                  </Link>
                ) : (
                  <p>{label}</p>
                )}
                <strong>{value.toLocaleString()}</strong>
              </article>
            ))}
          </section>
          <section className="timeline-pair" aria-label="篇章统计">
            <Card className="timeline-panel">
              <CardHeader>
                <CardTitle>
                  {chapter === 'all' ? '全档案月度' : chapter === 'main' ? '正篇月度' : '续篇月度'}
                  {metric === 'count' ? '记录' : '字数'}趋势
                </CardTitle>
              </CardHeader>
              <CardContent>
                {allMonths.length ? (
                  <TimelineBarChart
                    data={allMonths}
                    xKey="label"
                    scale={overallMonthScale}
                    unit={unit}
                  />
                ) : (
                  <EmptyState title="没有可绘制的月份" description="目前没有月份已知的记录。" />
                )}
              </CardContent>
            </Card>
            <AuthorDistributionChartPanel
              scope="整体"
              pie={overallAuthorPie}
              unit={unit}
              empty="暂无整体记录人数据"
            />
          </section>
          {years.length ? (
            <>
              <section
                id="timeline-year"
                tabIndex={-1}
                className="timeline-pair"
                aria-label="年度统计与年份选择"
              >
                <Card className="timeline-panel">
                  <CardHeader className="period-head">
                    <div>
                      <CardTitle>选择年份</CardTitle>
                      <p className="mt-1 text-meta text-muted-foreground">
                        切换后同步显示该年的月份和每日统计。
                      </p>
                      {yearRecords.some((record) => !dateParts(record)?.month) && (
                        <Link
                          className="app-text-link text-meta"
                          {...recordPeriodLink(resource.full, chapter, year, 'unknown')}
                        >
                          月日待考{' '}
                          {yearRecords.filter((record) => !dateParts(record)?.month).length} 条
                        </Link>
                      )}
                    </div>
                    <Button
                      className="min-h-9 shrink-0"
                      size="sm"
                      variant="outline"
                      nativeButton={false}
                      render={<Link {...recordPeriodLink(resource.full, chapter, year)} />}
                    >
                      查看本年记录
                    </Button>
                  </CardHeader>
                  <CardContent className="period-choices timeline-years">
                    {years.map((item) => (
                      <Button
                        key={item}
                        type="button"
                        variant={year === item ? 'default' : 'outline'}
                        className="h-auto min-h-16 min-w-0 flex-col gap-0.5 px-1"
                        aria-pressed={year === item}
                        onClick={() => selectPeriod(chapter, item)}
                      >
                        <span>{item} 年</span>
                        <span className="max-w-full text-meta font-normal whitespace-normal tabular-nums">
                          {yearTotals.get(item)?.toLocaleString()} {unit}
                        </span>
                      </Button>
                    ))}
                  </CardContent>
                </Card>
                <AuthorDistributionChartPanel
                  scope={`${year} 年`}
                  pie={yearAuthorPie}
                  unit={unit}
                  empty="本年没有记录人数据"
                />
              </section>
              {selected ? (
                <>
                  <section
                    id="timeline-month"
                    tabIndex={-1}
                    className="timeline-pair"
                    aria-label="月度统计与月份选择"
                  >
                    <Card className="timeline-panel">
                      <CardHeader className="period-head">
                        <div>
                          <CardTitle>选择月份</CardTitle>
                          <p className="mt-1 text-meta text-muted-foreground">
                            无记录月份保留位置并明确禁用。
                          </p>
                          {selectedRecords.some((record) => !dateParts(record)?.day) && (
                            <Link
                              className="app-text-link text-meta"
                              {...recordPeriodLink(resource.full, chapter, year, month, 'unknown')}
                            >
                              日期待考{' '}
                              {selectedRecords.filter((record) => !dateParts(record)?.day).length}{' '}
                              条
                            </Link>
                          )}
                        </div>
                        <Button
                          className="min-h-9 shrink-0"
                          size="sm"
                          variant="outline"
                          nativeButton={false}
                          render={
                            <Link {...recordPeriodLink(resource.full, chapter, year, month)} />
                          }
                        >
                          查看本月记录
                        </Button>
                      </CardHeader>
                      <CardContent className="period-choices timeline-months">
                        {monthly.map((item) => (
                          <Button
                            key={item.key}
                            type="button"
                            variant={month === item.key ? 'default' : 'outline'}
                            disabled={!item.records.length}
                            className="h-auto min-h-16 min-w-0 flex-col gap-0.5 px-1"
                            aria-pressed={month === item.key}
                            onClick={() => selectPeriod(chapter, year, item.key)}
                          >
                            <span>{item.label}</span>
                            <span className="max-w-full text-meta font-normal whitespace-normal tabular-nums">
                              {item.value.toLocaleString()} {unit}
                            </span>
                          </Button>
                        ))}
                      </CardContent>
                    </Card>
                    <AuthorDistributionChartPanel
                      scope={`${year} 年 ${month} 月`}
                      pie={monthAuthorPie}
                      unit={unit}
                      empty="本月没有记录人数据"
                    />
                  </section>
                  <section
                    className="timeline-month-stats"
                    aria-label={`${year} 年 ${month} 月统计摘要`}
                  >
                    {[
                      [
                        metric === 'count' ? '本月记录' : '本月字数',
                        metricValue(selectedRecords, metric),
                      ],
                      [
                        metric === 'count' ? '重要记录' : '重要记录字数',
                        metricValue(
                          selectedRecords.filter((record) => record.importance === 'important'),
                          metric,
                        ),
                      ],
                      ['有记录天数', activeDays],
                      ['全月天数', daysInMonth],
                      ['活跃人物', people.size],
                      ['记录人', authors.size],
                      ['高频名言', quotes.size],
                      [
                        '平均每条字数',
                        Math.round(
                          metricValue(selectedRecords, 'characters') / selectedRecords.length,
                        ),
                      ],
                    ].map(([label, value]) => (
                      <article key={String(label)}>
                        <p className="text-meta text-muted-foreground">{label}</p>
                        <strong className="font-heading text-xl leading-tight tabular-nums">
                          {Number(value).toLocaleString()}
                        </strong>
                      </article>
                    ))}
                  </section>
                  <Card className="timeline-panel timeline-daily">
                    <CardHeader>
                      <CardTitle>
                        {year} 年 {month} 月每日{metric === 'count' ? '记录' : '字数'}柱形图
                      </CardTitle>
                    </CardHeader>
                    <CardContent>
                      <TimelineBarChart
                        data={daily}
                        xKey="day"
                        scale={dailyScale}
                        interval={2}
                        unit={unit}
                      />
                    </CardContent>
                  </Card>
                  <Card id="timeline-daily" tabIndex={-1} className="timeline-panel timeline-daily">
                    <CardHeader>
                      <CardTitle>每日记录分布</CardTitle>
                    </CardHeader>
                    <CardContent>
                      <div className="grid grid-cols-4 gap-1 sm:grid-cols-7 lg:grid-cols-10 2xl:grid-cols-14">
                        {daily.map((item) => (
                          <DailyDistributionCell
                            key={item.day}
                            item={item}
                            chapter={chapter}
                            full={resource.full}
                            year={year}
                            month={month}
                            unit={unit}
                            colors={authorColors}
                            activeAuthor={resolvedActiveDailyAuthor}
                          />
                        ))}
                      </div>
                      {dailyAuthorLegend.length > 0 && (
                        <ul
                          className="daily-legend mt-3 flex list-none flex-wrap gap-1.5 border-t pt-3"
                          aria-label="记录人占比图例"
                          onPointerLeave={clearDailyAuthorPointer}
                          onBlur={clearDailyAuthorFocusWhenLeaving}
                        >
                          {dailyAuthorLegend.map(([id]) => (
                            <li key={id}>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                className="h-auto min-h-9 gap-2 px-2 text-meta whitespace-normal aria-pressed:bg-muted aria-pressed:text-foreground dark:aria-pressed:bg-muted/50"
                                aria-pressed={resolvedActiveDailyAuthor === id}
                                onPointerEnter={() => activateDailyAuthorPointer(id)}
                                onFocus={() => activateDailyAuthorFocus(id)}
                                onClick={(event) =>
                                  event.currentTarget.focus({ preventScroll: true })
                                }
                              >
                                <i
                                  className="size-2.5 shrink-0 rounded-full"
                                  style={{ backgroundColor: authorColors.get(id) }}
                                  aria-hidden="true"
                                />
                                {knownPeople.get(id) || id}
                              </Button>
                            </li>
                          ))}
                        </ul>
                      )}
                    </CardContent>
                  </Card>
                  <div className="timeline-top">
                    {[
                      {
                        title: '活跃人物',
                        values: topEntries(people, 10),
                        label: (id: string) => knownPeople.get(id) || id,
                        href: (id: string) =>
                          `/person?id=${encodeURIComponent(id)}${chapter === 'all' ? '' : `&chapter=${chapter}`}`,
                        onSelect: undefined,
                      },
                      {
                        title: '记录人',
                        values: topEntries(authors, 8),
                        label: (id: string) => knownPeople.get(id) || id,
                        href: (id: string) => recordAuthorHref(id, chapter),
                        onSelect: undefined,
                      },
                      {
                        title: '高频名言',
                        values: topEntries(quotes, 8),
                        label: (id: string) => knownQuotes.get(id) || id,
                        href: undefined,
                        onSelect: openQuoteSource,
                      },
                    ].map((group) => (
                      <Card key={group.title} className="timeline-panel">
                        <CardHeader>
                          <CardTitle>{group.title}</CardTitle>
                        </CardHeader>
                        <CardContent>
                          {group.values.length ? (
                            group.values.map(([id, value]) => {
                              const content = (
                                <>
                                  <span>{group.label(id)}</span>
                                  <Badge variant="secondary">
                                    {value.toLocaleString()} {unit}
                                  </Badge>
                                </>
                              )
                              const href = group.href?.(id)
                              return group.onSelect ? (
                                <Button
                                  key={id}
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => group.onSelect?.(id)}
                                >
                                  {content}
                                </Button>
                              ) : href ? (
                                <Button
                                  key={id}
                                  variant="ghost"
                                  size="sm"
                                  nativeButton={false}
                                  render={<Link to={href} />}
                                >
                                  {content}
                                </Button>
                              ) : (
                                <span
                                  key={id}
                                  className="flex items-center justify-between gap-2 p-2 text-control"
                                >
                                  {content}
                                </span>
                              )
                            })
                          ) : (
                            <span className="text-sm text-muted-foreground">暂无数据</span>
                          )}
                        </CardContent>
                      </Card>
                    ))}
                  </div>
                </>
              ) : (
                <EmptyState title="该年记录的月日待考" />
              )}
            </>
          ) : (
            <EmptyState
              title="没有可统计的日期"
              description="现有记录的年份待考，暂时无法按年、月、日统计。"
            />
          )}
        </div>
      )}
    </div>
  )
}
