import {
  ArrowLeft,
  ArrowRight,
  CalendarDays,
  ChevronDown,
  ClipboardPenLine,
  Trash2,
  Users,
} from 'lucide-react'
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { ErrorState, PageSkeleton } from '@/components/archive/async-state'
import { ContentFrame } from '@/components/archive/content-frame'
import { textLinkClassName } from '@/components/archive/interaction'
import { QuizMarkupContent } from '@/components/archive/markup-content'
import { SectionHeading } from '@/components/archive/page-heading'
import { SegmentedTabsList } from '@/components/archive/segmented-tabs'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { Tabs } from '@/components/ui/tabs'
import { useAuth } from '@/features/auth/auth-context'
import {
  type Answer,
  complete,
  describe,
  examRequest,
  type Paper,
  titles,
} from '@/features/exam/model'
import {
  clearPaper,
  dailyStatus,
  type Entry,
  openProgress,
  type ProgressStore,
  prefix,
  savedPapers,
} from '@/features/exam/progress'
import { ExamQuestion, RouteReview } from '@/features/exam/question'
import { Invitation, Score } from '@/features/exam/score'
import {
  QuestionCard,
  QuestionFooter,
  QuestionPage,
  QuestionWorkspace,
  useQuestionEnter,
  useQuestionPosition,
} from '@/features/quiz/workspace'
import { useAsyncData } from '@/hooks/use-async-data'
import { useDataVersion } from '@/hooks/use-data-version'
import { gameSourceKey, recordReadingHref } from '@/lib/record-identity'
import { loadRecords, loadSupplementalRecords } from '@/services/data'

function revealNumber(node: HTMLElement | null) {
  node?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

// Older papers freeze the key but have no separate explanation field.
function SourceComparison({ source }: { source: string }) {
  const supplemental = /^(message|supplement):/.test(source)
  const { data } = useAsyncData(
    () => (supplemental ? loadSupplementalRecords() : loadRecords()),
    [supplemental],
  )
  const row = data?.find((r) => !r.hidden && gameSourceKey(r) === source)
  if (!row) return null
  return (
    <div className="grid gap-1">
      <strong className="text-control">
        原文对照　{row.date}　{row.author}
      </strong>
      <div className="font-book text-data whitespace-pre-wrap">
        <QuizMarkupContent content={row.content} />
      </div>
    </div>
  )
}

function ExamSheet({
  paper,
  store,
  update,
  removed,
}: {
  paper: Paper
  store: ProgressStore
  update: (paper: Paper) => void
  removed: () => void
}) {
  const { token, clearAccess } = useAuth()
  const questions = paper.questions ?? []
  const [index, setIndex] = useState(paper.submitted ? 0 : store.initial.index)
  const [answers, setAnswers] = useState<Answer[]>(store.initial.answers)
  const [status, setStatus] = useState(store.status)
  const [join, setJoin] = useState(false)
  const [nickname, setNickname] = useState('')
  const ranked = join && !!paper.date && !paper.closed
  const invalid =
    ranked && (!/^[a-zA-Z0-9一-鿿·_-]{1,16}$/.test(nickname) || !/[a-zA-Z0-9一-鿿]/.test(nickname))
  const edit = (answer: Answer) => {
    const next = answers.map((v, i) => (i === index ? answer : v))
    setAnswers(next)
    setStatus(store.save({ answers: next, index }))
  }
  const [confirm, setConfirm] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const lock = useRef(false)
  const submission = useRef<AbortController | null>(null)
  useEffect(() => () => submission.current?.abort(), [])
  const result = paper.result
  const readonly = !!result || !!paper.review
  const question = questions[index]
  const count = questions.filter((q, i) => complete(q, answers[i])).length
  const submit = async () => {
    if (invalid || lock.current || paper.submitted || readonly) return
    lock.current = true
    submission.current = new AbortController()
    setError('')
    setSending(true)
    try {
      const clean = questions.map((q, i) =>
        q.type === 'pair' || (q.type === 'links' && q.maxSteps) || complete(q, answers[i])
          ? answers[i]
          : null,
      )
      const next = await examRequest(
        token,
        clearAccess,
        paper.closed ? 'practice' : 'submit',
        paper.id,
        { answers: clean, nickname: ranked ? nickname : null },
        submission.current.signal,
      )
      store.finish()
      setAnswers([])
      setConfirm(false)
      setIndex(0)
      update(next)
    } catch (e) {
      if (e instanceof Error && e.cause === 'PT410') {
        await clearPaper(token, paper.id)
        removed()
      } else setError((e as Error).message)
    } finally {
      lock.current = false
      setSending(false)
    }
  }
  const { questionAnchorRef, captureQuestionPosition } = useQuestionPosition()
  const jump = (i: number) => {
    if (!paper.submitted && !readonly) setStatus(store.save({ answers, index: i }))
    captureQuestionPosition()
    setIndex(i)
  }
  useQuestionEnter(!confirm && index + 1 < questions.length, () => jump(index + 1), index)
  if (paper.submitted && !result)
    return (
      <Card className="grid gap-4 p-5">
        <SectionHeading>已交卷</SectionHeading>
        <span>{paper.date}</span>
        <p>
          成绩和排行榜将于北京时间{' '}
          {paper.releaseAt &&
            new Date(paper.releaseAt).toLocaleDateString('zh-CN', {
              timeZone: 'Asia/Shanghai',
            })}{' '}
          00:00 公布。
        </p>
      </Card>
    )
  if (!question) return null
  const key = (result?.key ?? paper.review)?.[index]
  const mark = result?.marks[index]
  const feedback = result
    ? mark === question.points
      ? 'correct'
      : mark
        ? 'partial'
        : 'wrong'
    : null
  return (
    <QuestionWorkspace>
      <ContentFrame region="tools" className="quiz-numbers">
        <nav aria-label="题号" className="flex gap-2 overflow-x-auto p-2">
          {questions.map((q, i) => {
            const value = answers[i]
            const done = complete(q, value)
            const progress = done
              ? '已答'
              : Array.isArray(value) && value.some(Boolean)
                ? '部分作答'
                : '未答'
            const label = result ? `${result.marks[i]} 分` : paper.review ? '参考答案' : progress
            return (
              <Button
                key={q.number}
                ref={i === index ? revealNumber : undefined}
                className="relative size-10 shrink-0 tabular-nums"
                variant={
                  i === index
                    ? 'default'
                    : (result ? result.marks[i] === q.points : done)
                      ? 'secondary'
                      : 'outline'
                }
                aria-label={`第 ${i + 1} 题，${label}`}
                aria-current={i === index ? 'step' : undefined}
                onClick={() => jump(i)}
              >
                {i + 1}
                {!readonly && progress !== '未答' && (
                  <span
                    aria-hidden="true"
                    className={`absolute bottom-1 left-2 h-0.5 bg-current ${done ? 'w-6' : 'w-3'}`}
                  />
                )}
              </Button>
            )
          })}
        </nav>
      </ContentFrame>
      <QuestionCard
        id={index}
        anchor={questionAnchorRef}
        icon={ClipboardPenLine}
        label={`第 ${index + 1} 题 · ${titles[question.type]}`}
        type={question.type}
        source={paper.date || `好友挑战 · ${paper.id.slice(0, 8)}`}
        score={
          result
            ? `${feedback === 'partial' ? '部分得分 · ' : ''}${result.marks[index]} / ${question.points} 分`
            : `${question.points} 分`
        }
        result={feedback}
        footer={
          <QuestionFooter>
            <div className="flex w-full gap-1 sm:gap-2">
              <Button
                variant="outline"
                className="min-h-10 px-2"
                disabled={!index}
                onClick={() => jump(index - 1)}
              >
                <ArrowLeft className="hidden sm:block" />
                上一题
              </Button>
              <Button
                variant="outline"
                className="min-h-10 px-2"
                disabled={index === questions.length - 1}
                onClick={() => jump(index + 1)}
              >
                下一题
                <ArrowRight className="hidden sm:block" />
              </Button>
              {!readonly && (
                <Button
                  data-paper="primary"
                  className="ml-auto min-h-10 px-2"
                  onClick={() => {
                    setError('')
                    setConfirm(true)
                  }}
                >
                  交卷
                </Button>
              )}
            </div>
          </QuestionFooter>
        }
      >
        <div className="grid min-w-0 gap-4">
          {paper.review ? (
            <p className="text-primary">已查看答案 · 只读</p>
          ) : (
            !result && (
              <p className="text-meta text-muted-foreground">
                已答 {count} / {questions.length}　
                <span role="status">{status || '作答进度仅保存在本机。'}</span>
              </p>
            )
          )}
          {paper.closed && !paper.review && (!result || result.practice) && (
            <p className="text-primary">往期练习，不计入排行榜。</p>
          )}

          {key && question.type === 'links' ? (
            <RouteReview q={question} answer={key.answer} index={index} result={result} />
          ) : (
            <ExamQuestion
              key={index}
              q={question}
              value={(result?.answers ?? answers)[index] ?? null}
              answer={key?.answer}
              onChange={readonly ? undefined : edit}
            />
          )}
          {key && question.type !== 'links' && (
            <div className="grid gap-2 border-t pt-4">
              {result && <p>你的答案　{describe(question, result.answers[index] ?? null)}</p>}
              <p className="font-semibold text-primary">
                参考答案　{describe(question, key.answer)}
              </p>
              {key.sources[0] && question.type !== 'pair' && (
                <SourceComparison source={key.sources[0]} />
              )}
              <div className="flex flex-wrap gap-3">
                {key.sources.map((id, i) => (
                  <Link
                    key={id}
                    className={textLinkClassName}
                    to={recordReadingHref({
                      archiveId: id.split(':').at(-1),
                      chapter: id.startsWith('continuation:') ? 'continuation' : 'main',
                    })}
                  >
                    原文 {i + 1}
                  </Link>
                ))}
              </div>
            </div>
          )}
        </div>
      </QuestionCard>
      <AlertDialog
        open={confirm}
        onOpenChange={(open) => {
          if (!lock.current) setConfirm(open)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认交卷？</AlertDialogTitle>
            <AlertDialogDescription>
              {count === questions.length
                ? '所有题目均已作答。'
                : `还有 ${questions.length - count} 题未答或未填完整。未答题计零分，部分配对按正确项给分。`}
              交卷后无法修改。
              {paper.date && !paper.closed
                ? '次日北京时间 00:00 公布成绩。'
                : '交卷后即可查看成绩。'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {paper.date && !paper.closed && (
            <div className="grid gap-2">
              <label htmlFor="exam-join" className="flex min-h-10 items-center gap-3 text-control">
                <Switch
                  id="exam-join"
                  checked={join}
                  onCheckedChange={setJoin}
                  disabled={sending}
                />
                使用昵称参加当天排行榜
              </label>
              {join && (
                <>
                  <Input
                    aria-label="排行榜昵称"
                    placeholder="填写昵称"
                    maxLength={16}
                    autoComplete="off"
                    value={nickname}
                    onChange={(e) => setNickname(e.target.value)}
                    disabled={sending}
                    aria-invalid={invalid || undefined}
                  />
                  <p className="text-meta text-muted-foreground">
                    昵称将随成绩公布。限 1～16 字，可用汉字、字母、数字及 · _
                    -，至少包含一个文字或数字。
                  </p>
                </>
              )}
            </div>
          )}
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={sending}>继续作答</AlertDialogCancel>
            <AlertDialogAction
              data-paper="primary"
              disabled={sending || invalid}
              aria-busy={sending}
              onClick={submit}
            >
              {sending && <Spinner />}
              {sending ? '正在交卷' : '确认交卷'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </QuestionWorkspace>
  )
}

const rankColumns = 'grid grid-cols-[3rem_minmax(0,1fr)_4rem] items-center gap-2 px-2 tabular-nums'

function RankingList({ id }: { id: string }) {
  const { token, clearAccess } = useAuth()
  const { data, error, retry, refreshing } = useAsyncData(async () => {
    const { board } = await examRequest(token, clearAccess, 'read', id)
    if (!board) throw Error()
    return board
  }, [id, token])
  if (error) return <ErrorState title="排行榜加载失败" onRetry={retry} retrying={refreshing} />
  if (!data) return <Spinner aria-label="正在加载排行榜" />
  if (!data.length) return <p>当日暂无人参加排名。</p>
  return (
    <ol className="divide-y">
      {data.map((entry, i) => (
        <li
          key={JSON.stringify([entry.rank, entry.nickname, i])}
          className={`${rankColumns} py-3 aria-[current=true]:bg-secondary aria-[current=true]:font-bold`}
          aria-current={entry.mine || undefined}
        >
          <strong className={entry.rank <= 3 ? 'text-data text-primary italic' : ''}>
            {entry.rank}
          </strong>
          <span className="wrap-anywhere">
            {entry.nickname}
            {entry.mine ? '（我）' : ''}
          </span>
          <strong className="text-right whitespace-nowrap">{entry.score} 分</strong>
        </li>
      ))}
    </ol>
  )
}

function Ranking({ paper }: { paper: Pick<Paper, 'id' | 'date'> }) {
  return (
    <Dialog>
      <DialogTrigger render={<Button variant="ghost" className="min-h-10" />}>排行榜</DialogTrigger>
      <DialogContent className="app-overlay max-h-[90dvh] grid-rows-[auto_minmax(0,1fr)] sm:max-w-[29rem]">
        <DialogTitle className="pr-6 font-bold tabular-nums">{paper.date} · 每日排行榜</DialogTitle>
        <div className="overflow-y-auto overscroll-contain">
          <div
            className={`${rankColumns} sticky top-0 border-b bg-popover py-2 text-meta text-muted-foreground`}
          >
            <span>名次</span>
            <span>昵称</span>
            <span className="text-right">成绩</span>
          </div>
          <RankingList id={paper.id} />
        </div>
      </DialogContent>
    </Dialog>
  )
}

function PaperList({
  rows,
  daily,
  children,
}: {
  rows: Entry[]
  daily: boolean
  children: (paper: Entry) => ReactNode
}) {
  const list = (papers: Entry[]) => (
    <ul className="mt-2 divide-y border-y">{papers.map(children)}</ul>
  )
  if (!daily || rows.length <= 12) return list(rows)
  const months = new Map<string, Entry[]>()
  for (const p of rows) {
    const month = p.date?.slice(0, 7) ?? ''
    if (!months.has(month)) months.set(month, [])
    months.get(month)?.push(p)
  }
  return [...months].map(([month, papers], i) => (
    <Collapsible key={month} defaultOpen={i === 0 || papers.some((p) => p.draft)}>
      <CollapsibleTrigger
        render={<Button variant="ghost" className="group min-h-10 w-full justify-start px-0" />}
      >
        <ChevronDown className="group-aria-expanded:rotate-180" />
        {month.replace('-', ' 年 ')} 月 · {papers.length} 份
      </CollapsibleTrigger>
      <CollapsibleContent>{list(papers)}</CollapsibleContent>
    </Collapsible>
  ))
}

const tabs = [
  { value: 'daily', label: '每日试卷', icon: CalendarDays },
  { value: 'challenge', label: '好友挑战', icon: Users },
]
type Library = Awaited<ReturnType<typeof savedPapers>>

function Exam({ id }: { id: string | null }) {
  const { token, clearAccess } = useAuth()
  const [params, navigate] = useSearchParams()
  const [attempt, setAttempt] = useState<{ paper: Paper; store: ProgressStore }>()
  const [catalog, setCatalog] = useState<Library>()
  const catalogRead = useRef<AbortController | null>(null)
  const discard = useCallback(
    (removed: string) => {
      if (id && id !== removed) return
      catalogRead.current?.abort()
      setConfirm((prev) => (prev?.id === removed ? undefined : prev))
      setCatalog((prev) => prev && { ...prev, papers: prev.papers.filter((p) => p.id !== removed) })
      if (id) {
        setAttempt(undefined)
        setError('挑战记录已删除。')
        void clearPaper(token, id)
      }
    },
    [token, id],
  )
  const [conflict, setConflict] = useState('')

  const [error, setError] = useState('')
  const [loading, setLoading] = useState('')
  const [confirm, setConfirm] = useState<Entry>()
  const busy = !!loading
  const request = useRef('')
  const [retry, setRetry] = useState(0)
  const paper = attempt?.paper
  const daily = params.get('tab') !== 'challenge'
  const open = (paper: string, review = false) =>
    navigate(review ? { paper, review: '1' } : { paper })
  const grading = !!paper?.result && params.get('review') === '1'
  // biome-ignore lint/correctness/useExhaustiveDependencies: retry explicitly starts another read.
  useEffect(() => {
    const controller = new AbortController()
    catalogRead.current = controller
    const { signal } = controller
    async function load() {
      try {
        if (!id) {
          const value = await savedPapers(token, clearAccess, signal)
          if (!signal.aborted) {
            setCatalog(value)
            setConfirm((p) => (p && value.papers.some((row) => row.id === p.id) ? p : undefined))
          }
        } else {
          const next = await examRequest(token, clearAccess, 'read', id, {}, signal)
          const store = await openProgress(token, next, signal)
          if (!signal.aborted)
            setAttempt((previous) =>
              previous?.paper.submitted && !next.submitted
                ? previous
                : {
                    paper: next,
                    store: previous && !next.submitted && !next.review ? previous.store : store,
                  },
            )
        }
        if (!signal.aborted) setError('')
      } catch (e) {
        if (signal.aborted) return
        if (id && e instanceof Error && e.cause === 'PT410') await clearPaper(token, id)
        setError((e as Error).message)
        setCatalog(undefined)
        setAttempt(undefined)
      }
    }
    void load()
    return () => controller.abort()
  }, [token, clearAccess, id, retry])
  useEffect(() => {
    const refresh = () => setRetry((v) => v + 1)
    const visible = () => {
      if (document.visibilityState === 'visible') refresh()
    }
    const scope = prefix(token)
    let active = true
    const changed = async (e: StorageEvent) => {
      const key = await scope
      if (!active || !e.key?.startsWith(key)) return
      const paper = e.key.slice(key.length)
      if (paper === 'removed') {
        if (e.newValue && (!id || id === e.newValue)) {
          discard(e.newValue)
          if (!id) refresh()
        }
      } else if ((!id || paper === id) && (!e.newValue || e.newValue.includes('"submitted"'))) {
        if (!e.newValue) setAttempt(undefined)
        refresh()
      }
    }
    window.addEventListener('storage', changed)
    document.addEventListener('visibilitychange', visible)
    let timer: number
    const controller = new AbortController()
    async function schedule() {
      try {
        const { midnight, launch, live } = await examRequest<{
          midnight: number
          launch: boolean
          live: boolean
        }>(token, clearAccess, 'clock', null, {}, controller.signal)
        if (!active || !Number.isFinite(midnight)) return
        if (id && live) void savedPapers(token, clearAccess, controller.signal).catch(() => {})
        timer = window.setTimeout(
          () => {
            if (launch) {
              catalogRead.current?.abort()
              setAttempt(undefined)
              setConfirm(undefined)
              setCatalog(undefined)
              request.current = ''
            }
            refresh()
            void schedule()
          },
          Math.max(1, midnight),
        )
      } catch {
        if (active) timer = window.setTimeout(schedule, 15000)
      }
    }
    void schedule()
    return () => {
      controller.abort()
      clearTimeout(timer)
      active = false
      window.removeEventListener('storage', changed)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [clearAccess, id, token, discard])
  const act = async (action: 'today' | 'challenge' | 'reveal' | 'forget', entry?: Entry) => {
    if (busy) return
    setLoading(action)
    setConflict('')
    setError('')
    try {
      if (action === 'forget' && entry) {
        await examRequest<{ deleted: boolean }>(token, clearAccess, action, entry.id, {
          submitted: entry.submitted,
        })
        discard(entry.id)
        await clearPaper(token, entry.id, true)
        setConfirm(undefined)
        return
      }
      if (action === 'challenge' && !request.current) request.current = crypto.randomUUID()
      const next = await examRequest(
        token,
        clearAccess,
        action,
        entry?.id ?? null,
        action === 'challenge' ? { request: request.current } : {},
      )
      await openProgress(token, next)
      open(next.id)
    } catch (e) {
      if (action === 'forget' && e instanceof Error && e.cause === 'PT409') {
        setConfirm(undefined)
        setConflict(e.message)
        setCatalog(undefined)
        setRetry((v) => v + 1)
      } else setError((e as Error).message)
    } finally {
      setLoading('')
    }
  }
  const today = catalog?.papers.find((p) => p.date === catalog.today)
  const groups = daily
    ? [
        {
          title: '往期试卷',
          rows: catalog?.papers
            .filter((p) => p.date && p.date < catalog.today)
            .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '')),
        },
      ]
    : [false, true].map((done) => ({
        title: done ? '已完成' : '未完成',
        rows: catalog?.papers.filter((p) => !p.date && p.submitted === done),
      }))
  return (
    <QuestionPage
      title="考试"
      actions={
        id && (
          <>
            {grading && (
              <Button
                variant="outline"
                className="min-h-10"
                onClick={() => navigate({ paper: id }, { replace: true })}
              >
                成绩概览
              </Button>
            )}
            {paper && !paper.date && !paper.submitted && <Invitation id={id} />}
            <Button
              variant="ghost"
              className="min-h-10"
              onClick={() => navigate(paper?.date ? {} : { tab: 'challenge' })}
            >
              <ArrowLeft />
              考试首页
            </Button>
          </>
        )
      }
    >
      {!id && (
        <div className="@container grid gap-6 p-1 wrap-anywhere">
          <Tabs
            value={daily ? 'daily' : 'challenge'}
            onValueChange={(value) => {
              setError('')
              setConflict('')
              navigate(value === 'daily' ? {} : { tab: 'challenge' }, { replace: true })
            }}
          >
            <SegmentedTabsList
              items={tabs}
              ariaLabel="试卷类型"
              value={daily ? 'daily' : 'challenge'}
              className="w-full sm:w-fit"
              triggerClassName="min-h-10 px-5"
            />
          </Tabs>
          {catalog ? (
            <>
              <section className="flex flex-wrap items-center justify-between gap-4 border-y-2 border-foreground py-5 @min-[38rem]:py-8">
                {daily ? (
                  <>
                    <div className="grid gap-2">
                      <SectionHeading className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                        <span className="text-[clamp(2rem,6cqi,4rem)] font-black tracking-tighter italic tabular-nums">
                          {catalog.today}
                        </span>
                        <span className="text-data text-primary">
                          {dailyStatus(today, today?.draft)}
                        </span>
                      </SectionHeading>
                      <p className="text-meta text-muted-foreground">
                        满分 100 分 · 北京时间 00:00 换卷并公布前一天的成绩。
                      </p>
                    </div>
                    {(!today || (today.available && !today.submitted)) && (
                      <Button
                        data-paper="primary"
                        className="min-h-11 px-5"
                        disabled={busy}
                        aria-busy={loading === 'today'}
                        onClick={() => act('today')}
                      >
                        {loading === 'today' && <Spinner />}
                        {today?.draft ? '继续作答' : '开始作答'} <ArrowRight />
                      </Button>
                    )}
                  </>
                ) : (
                  <>
                    <Button
                      data-paper="primary"
                      className="h-auto gap-4 px-5 py-3"
                      disabled={busy}
                      aria-busy={loading === 'challenge'}
                      onClick={() => act('challenge')}
                    >
                      <span className="text-section-title font-black">发起挑战</span>
                      {loading === 'challenge' ? <Spinner /> : <ArrowRight className="size-6" />}
                    </Button>
                    <p className="text-control text-muted-foreground">
                      好友需有档案访问权限。同卷作答，交卷即公布成绩，不参加排名。
                    </p>
                  </>
                )}
              </section>
              {conflict && <p role="status">{conflict}</p>}
              {groups.map(({ title, rows }) => (
                <section key={title} aria-label={title}>
                  <SectionHeading>{title}</SectionHeading>
                  {!rows?.length ? (
                    <p className="mt-2 text-meta text-muted-foreground">
                      {daily ? '暂无往期试卷。' : '暂无挑战。'}
                    </p>
                  ) : (
                    <PaperList rows={rows} daily={daily}>
                      {(p) => (
                        <li
                          key={p.id}
                          className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2 py-4 tabular-nums @min-[49rem]:grid-cols-[9rem_1fr_18rem]"
                        >
                          <strong className="text-data font-extrabold">
                            {p.date || `#${p.id.slice(0, 8)}`}
                          </strong>
                          <div className="text-right text-control @min-[49rem]:text-left">
                            {!p.available ? (
                              '试卷暂不可用'
                            ) : p.reviewed ? (
                              '已查看答案'
                            ) : p.submitted ? (
                              <>
                                <span>{p.practice ? '往期练习' : '已交卷'} · </span>
                                <strong className="text-(--seal)">{p.score} 分</strong>
                              </>
                            ) : p.draft ? (
                              `未提交 · 已答 ${p.answered} / ${p.total}`
                            ) : daily ? (
                              '未参加'
                            ) : (
                              '未作答'
                            )}
                            {daily && p.available && (
                              <span className="block text-meta text-muted-foreground">
                                {p.rank ? `第 ${p.rank} 名` : '未参加排名'}
                              </span>
                            )}
                            {!daily && (
                              <time className="block text-meta text-muted-foreground">
                                {new Date(p.updatedAt).toLocaleString('zh-CN', {
                                  timeZone: 'Asia/Shanghai',
                                  hour12: false,
                                })}
                              </time>
                            )}
                          </div>
                          {(p.available || !daily) && (
                            <div className="col-span-2 flex flex-wrap items-center gap-1 @min-[49rem]:col-span-1 @min-[49rem]:justify-end">
                              {p.available && (
                                <>
                                  <Button
                                    className="min-h-10"
                                    variant="outline"
                                    onClick={() => open(p.id)}
                                  >
                                    {p.submitted
                                      ? '查看成绩'
                                      : p.reviewed
                                        ? '查看答案'
                                        : daily
                                          ? p.draft
                                            ? '继续练习'
                                            : '开始练习'
                                          : '继续作答'}
                                  </Button>
                                  {daily && !p.submitted && !p.reviewed && (
                                    <Button
                                      variant="ghost"
                                      className="min-h-10"
                                      disabled={busy}
                                      onClick={() => setConfirm(p)}
                                    >
                                      查看答案
                                    </Button>
                                  )}
                                  {daily && <Ranking paper={p} />}
                                  {!daily && <Invitation id={p.id} />}
                                </>
                              )}
                              {!daily && (
                                <Button
                                  variant="ghost"
                                  className="size-10 text-muted-foreground"
                                  aria-label="删除挑战记录"
                                  disabled={busy}
                                  onClick={() => setConfirm(p)}
                                >
                                  <Trash2 />
                                </Button>
                              )}
                            </div>
                          )}
                        </li>
                      )}
                    </PaperList>
                  )}
                </section>
              ))}
            </>
          ) : (
            !error && <PageSkeleton rows={2} />
          )}
        </div>
      )}
      {error && !confirm && (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-destructive">
          {error}
          <Button variant="outline" onClick={() => setRetry(retry + 1)}>
            重试
          </Button>
        </div>
      )}
      {id &&
        !error &&
        (paper?.result && !grading ? (
          <Score paper={paper} result={paper.result}>
            <Button className="min-h-11" onClick={() => open(paper.id, true)}>
              查看答卷
              <ArrowRight />
            </Button>
            {paper.date && paper.board && <Ranking paper={paper} />}
          </Score>
        ) : attempt ? (
          <ExamSheet
            key={String(attempt.paper.submitted) + String(!!attempt.paper.review)}
            {...attempt}
            removed={() => discard(attempt.paper.id)}
            update={(paper) => setAttempt((current) => current && { ...current, paper })}
          />
        ) : (
          <PageSkeleton rows={3} />
        ))}
      <AlertDialog
        open={!!confirm}
        onOpenChange={(open) => {
          if (!busy && !open) {
            setConfirm(undefined)
            setError('')
          }
        }}
      >
        <AlertDialogContent className="app-overlay">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirm?.date
                ? '查看答案？'
                : confirm?.submitted
                  ? '永久删除挑战记录？'
                  : '删除未完成的挑战？'}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirm?.date
                ? '查看答案后，将无法再作答这套试卷'
                : confirm?.submitted
                  ? '删除后无法恢复自己的答卷及成绩，不会删除朋友的答卷。'
                  : '本机作答进度将永久删除，不影响朋友的答卷。'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>取消</AlertDialogCancel>
            <AlertDialogAction
              data-paper={confirm?.date ? 'primary' : undefined}
              variant={confirm?.date ? 'default' : 'destructive'}
              disabled={busy}
              onClick={() => act(confirm?.date ? 'reveal' : 'forget', confirm)}
            >
              {busy && <Spinner />}
              {confirm?.date ? '确认查看' : '确认删除'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </QuestionPage>
  )
}

export function ExamPage() {
  const [params] = useSearchParams()
  const id = params.get('paper')
  const version = useDataVersion()
  return <Exam key={`${id}:${version}`} id={id} />
}
