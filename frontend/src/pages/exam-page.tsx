import { ArrowLeft, ArrowRight, CalendarDays, Check, ClipboardPenLine, Users } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { PageSkeleton } from '@/components/archive/async-state'
import { ContentFrame } from '@/components/archive/content-frame'
import { textLinkClassName } from '@/components/archive/interaction'
import { SectionHeading } from '@/components/archive/page-heading'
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
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { useAuth } from '@/features/auth/auth-context'
import {
  type Answer,
  complete,
  describe,
  examRequest,
  type History,
  type Paper,
  titles,
} from '@/features/exam/model'
import { type Entry, openProgress, type ProgressStore, savedPapers } from '@/features/exam/progress'
import { ExamQuestion } from '@/features/exam/question'
import { Invitation, Score, ShareSlip } from '@/features/exam/score'
import {
  QuestionCard,
  QuestionFooter,
  QuestionPage,
  QuestionWorkspace,
  useQuestionEnter,
  useQuestionPosition,
} from '@/features/quiz/workspace'
import { useDataVersion } from '@/hooks/use-data-version'
import { recordHref } from '@/lib/record-identity'

function revealNumber(node: HTMLElement | null) {
  node?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

function ExamSheet({
  paper,
  store,
  update,
}: {
  paper: Paper
  store: ProgressStore
  update: (paper: Paper) => void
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
  const result = paper.result
  const question = questions[index]
  const count = questions.filter((q, i) => complete(q, answers[i])).length
  const submit = async () => {
    if (invalid || lock.current || paper.submitted) return
    lock.current = true
    setError('')
    setSending(true)
    try {
      const clean = questions.map((q, i) =>
        q.type === 'pair' || complete(q, answers[i]) ? answers[i] : null,
      )
      const next = await examRequest(
        token,
        clearAccess,
        paper.closed ? 'practice' : 'submit',
        paper.id,
        { answers: clean, nickname: ranked ? nickname : null },
      )
      store.finish()
      setAnswers([])
      setConfirm(false)
      setIndex(0)
      update(next)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      lock.current = false
      setSending(false)
    }
  }
  const { questionAnchorRef, captureQuestionPosition } = useQuestionPosition()
  const jump = (i: number) => {
    if (!paper.submitted) setStatus(store.save({ answers, index: i }))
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
  const key = result?.key[index]
  const feedback = result ? (result.marks[index] === question.points ? 'correct' : 'wrong') : null
  return (
    <QuestionWorkspace>
      <ContentFrame region="tools" className="quiz-numbers">
        <nav aria-label="题号" className="flex gap-2 overflow-x-auto p-2">
          {questions.map((q, i) => {
            const done = result ? result.marks[i] === q.points : complete(q, answers[i])
            return (
              <Button
                key={q.number}
                ref={i === index ? revealNumber : undefined}
                className="relative size-10 shrink-0 tabular-nums"
                variant={i === index ? 'default' : done ? 'secondary' : 'outline'}
                aria-label={`第 ${i + 1} 题，${result ? `${result.marks[i]} 分` : done ? '已答' : '未答'}`}
                aria-current={i === index ? 'step' : undefined}
                onClick={() => jump(i)}
              >
                {i + 1}
                {done && !result && <Check className="absolute right-0 bottom-0 size-3" />}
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
        score={result ? `${result.marks[index]} / ${question.points} 分` : `${question.points} 分`}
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
              {!result && (
                <Button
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
          <p className="text-meta text-muted-foreground">
            {result ? '逐题批改' : `已答 ${count} / ${questions.length}`}{' '}
            {!result && <span role="status">{status || '作答进度仅保存在本机。'}</span>}
          </p>
          {paper.closed && (!result || result.practice) && (
            <p className="text-primary">往期练习，不计入排行榜。</p>
          )}
          <ExamQuestion
            key={index}
            q={question}
            value={answers[index] ?? null}
            onChange={result ? undefined : edit}
          />
          {key && result && (
            <div className="grid gap-2 border-t pt-4">
              <p>你的答案　{describe(question, result.answers[index] ?? null)}</p>
              <p className="font-semibold text-primary">
                参考答案　{describe(question, key.answer)}
              </p>
              <div className="flex flex-wrap gap-3">
                {key.sources.map((id, i) => (
                  <Link key={id} className={textLinkClassName} to={recordHref({ archiveId: id })}>
                    原文 {i + 1}
                  </Link>
                ))}
              </div>
            </div>
          )}
          {!paper.date && !result && <Invitation id={paper.id} />}
          {result && <Score paper={paper} result={result} />}
          {paper.board && (
            <section>
              <SectionHeading>每日排行榜</SectionHeading>
              {paper.board.length === 0 ? (
                <p>当日暂无人参加排名。</p>
              ) : (
                <ol className="max-h-60 divide-y overflow-y-auto">
                  {paper.board.map((entry, i) => (
                    <li
                      key={JSON.stringify([entry.rank, entry.nickname, i])}
                      className="flex items-center gap-3 py-2 tabular-nums"
                    >
                      <span className="min-w-8 text-primary">{entry.rank}</span>
                      <span>
                        {entry.nickname}
                        {entry.mine ? '（我）' : ''}
                      </span>
                      <strong className="ml-auto shrink-0">{entry.score} 分</strong>
                    </li>
                  ))}
                </ol>
              )}
            </section>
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
            <AlertDialogAction disabled={sending || invalid} aria-busy={sending} onClick={submit}>
              {sending && <Spinner />}
              {sending ? '正在交卷' : '确认交卷'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </QuestionWorkspace>
  )
}

function PaperList({
  entries,
  submitted,
  open,
}: {
  entries: Entry[]
  submitted: boolean
  open: (id: string) => void
}) {
  const rows = entries.filter((entry) => entry.submitted === submitted)
  const title = submitted ? '已完成' : '未完成'
  return (
    <section aria-label={title}>
      <SectionHeading>{title}</SectionHeading>
      {!rows.length && <p className="mt-2 text-control text-muted-foreground">暂无{title}试卷。</p>}
      <ul className="mt-2 divide-y border-y empty:hidden">
        {rows.map((paper) => {
          const released = paper.score !== undefined
          return (
            <li key={paper.id} className="flex flex-wrap items-center gap-3 py-3">
              <div className="mr-auto grid gap-1">
                <strong className="text-data tabular-nums">
                  {paper.date || `好友挑战 · ${paper.id.slice(0, 8)}`}
                </strong>
                <span className="text-meta text-muted-foreground">
                  {!paper.available
                    ? '试卷暂不可用'
                    : submitted
                      ? released
                        ? `${paper.score} 分`
                        : '已交卷，待公布'
                      : `已答 ${paper.answered} / ${paper.total} · 更新于 ${new Date(paper.updatedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}`}
                </span>
              </div>
              {paper.available && (!submitted || released) && (
                <div className="flex flex-wrap gap-2">
                  <Button className="min-h-10" variant="outline" onClick={() => open(paper.id)}>
                    {submitted ? '查看答卷' : '继续作答'}
                  </Button>
                  {released && <ShareSlip paper={paper} />}
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

function Exam({ id }: { id: string | null }) {
  const { token, clearAccess } = useAuth()
  const [, navigate] = useSearchParams()
  const [attempt, setAttempt] = useState<{ paper: Paper; store: ProgressStore }>()
  const [entries, setEntries] = useState<Entry[]>()
  const [history, setHistory] = useState<History>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState('')
  const busy = !!loading
  const request = useRef('')
  const [retry, setRetry] = useState(0)
  const paper = attempt?.paper
  // biome-ignore lint/correctness/useExhaustiveDependencies: retry explicitly starts another read.
  useEffect(() => {
    const controller = new AbortController()
    setError('')
    if (!id) {
      savedPapers(token, clearAccess, controller.signal)
        .then((rows) => {
          if (!controller.signal.aborted) setEntries(rows)
        })
        .catch((e) => {
          if (!controller.signal.aborted) {
            setEntries(undefined)
            setError(e.message)
          }
        })
      return () => controller.abort()
    }
    examRequest(token, clearAccess, 'read', id, {}, controller.signal)
      .then(async (next) => {
        const store = await openProgress(token, next, controller.signal)
        if (!controller.signal.aborted)
          setAttempt((previous) =>
            previous?.paper.submitted && !next.submitted
              ? previous
              : { paper: next, store: previous && !next.submitted ? previous.store : store },
          )
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message)
      })
    return () => controller.abort()
  }, [token, clearAccess, id, retry])
  const releaseAt = paper?.closed
    ? null
    : (paper?.releaseAt ?? entries?.find((entry) => entry.releaseAt)?.releaseAt)
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'visible') setRetry((v) => v + 1)
    }
    document.addEventListener('visibilitychange', refresh)
    // The timer only requests a new server decision, including for an open receipt.
    const timer = releaseAt
      ? window.setTimeout(refresh, Math.max(15000, Date.parse(releaseAt) - Date.now() + 250))
      : undefined
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [releaseAt])
  const begin = async (action: 'today' | 'challenge' | 'history') => {
    if (busy) return
    setLoading(action)
    setError('')
    try {
      if (action === 'history') {
        setHistory(await examRequest<History>(token, clearAccess, 'history'))
        return
      }
      if (action === 'challenge' && !request.current) request.current = crypto.randomUUID()
      const next = await examRequest(
        token,
        clearAccess,
        action,
        null,
        action === 'challenge' ? { request: request.current } : {},
      )
      await openProgress(token, next)
      navigate({ paper: next.id })
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setLoading('')
    }
  }
  return (
    <QuestionPage
      title="考试"
      actions={
        id && (
          <Button variant="ghost" className="min-h-10" onClick={() => navigate({})}>
            <ArrowLeft />
            考试首页
          </Button>
        )
      }
    >
      {!id && (
        <div className="grid gap-6 p-1 wrap-anywhere">
          <div className="grid gap-4 sm:grid-cols-2">
            <Card className="gap-3 p-4">
              <SectionHeading>每日试卷</SectionHeading>
              <p className="flex-1 text-data">
                满分 100 分，建议用时 15～20 分钟。每日北京时间 00:00 换卷并公布上一日成绩。
              </p>
              <Button
                className="min-h-11"
                disabled={busy}
                aria-busy={loading === 'today'}
                onClick={() => begin('today')}
              >
                {loading === 'today' ? <Spinner /> : <ClipboardPenLine />}
                进入每日试卷
              </Button>
            </Card>
            <Card className="gap-3 p-4">
              <SectionHeading>好友挑战</SectionHeading>
              <p className="flex-1 text-data">
                随机生成一份新卷，分享链接即可同卷作答。交卷即公布成绩，不参加每日排名。
              </p>
              <Button
                className="min-h-11"
                variant="outline"
                disabled={busy}
                aria-busy={loading === 'challenge'}
                onClick={() => begin('challenge')}
              >
                {loading === 'challenge' ? <Spinner /> : <Users />}
                发起好友挑战
              </Button>
            </Card>
          </div>
          {entries
            ? [false, true].map((submitted) => (
                <PaperList
                  key={String(submitted)}
                  entries={entries}
                  submitted={submitted}
                  open={(paper) => navigate({ paper })}
                />
              ))
            : !error && <PageSkeleton rows={2} />}
          <Button
            variant="outline"
            className="min-h-11"
            disabled={busy}
            aria-busy={loading === 'history'}
            onClick={() => begin('history')}
          >
            {loading === 'history' ? <Spinner /> : <CalendarDays />}往期试卷与排行榜
          </Button>
          {history && (
            <Card className="max-h-96 gap-1 overflow-auto p-3">
              {!history.days.length && <p className="p-2 text-meta">暂无已公布的每日试卷。</p>}
              {history.days.map((day) => (
                <Button
                  variant="ghost"
                  key={day.id}
                  className="min-h-11 justify-between"
                  onClick={() => navigate({ paper: day.id })}
                >
                  {day.date}
                  <span>{day.submitted ? '成绩' : '练习'} · 排行榜</span>
                </Button>
              ))}
            </Card>
          )}
        </div>
      )}
      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-destructive">
          {error}
          <Button variant="outline" onClick={() => setRetry(retry + 1)}>
            重试
          </Button>
        </div>
      )}
      {id &&
        !error &&
        (attempt ? (
          <ExamSheet
            key={attempt.paper.id + String(attempt.paper.submitted)}
            {...attempt}
            update={(paper) => setAttempt({ ...attempt, paper })}
          />
        ) : (
          <PageSkeleton rows={3} />
        ))}
    </QuestionPage>
  )
}

export function ExamPage() {
  const [params] = useSearchParams()
  const id = params.get('paper')
  const version = useDataVersion()
  return <Exam key={`${id}:${version}`} id={id} />
}
