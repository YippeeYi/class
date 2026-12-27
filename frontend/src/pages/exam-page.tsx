import { ArrowLeft, ArrowRight, Check, ClipboardPenLine } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { PageSkeleton } from '@/components/archive/async-state'
import { PageHeading, SectionHeading } from '@/components/archive/page-heading'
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
import { useAuth } from '@/features/auth/auth-context'
import {
  type Answer,
  complete,
  describe,
  examRequest,
  type Paper,
  titles,
} from '@/features/exam/model'
import { ExamQuestion } from '@/features/exam/question'
import { Board } from '@/features/games/shared'
import { useDataVersion } from '@/hooks/use-data-version'
import { recordHref } from '@/lib/record-identity'

function ExamSheet({ paper, update }: { paper: Paper; update: (paper: Paper) => void }) {
  const { token, clearAccess } = useAuth()
  const questions = paper.questions ?? []
  const [index, setIndex] = useState(0)
  const [answers, setAnswers] = useState<Answer[]>(() => questions.map(() => null))
  const [confirm, setConfirm] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const lock = useRef(false)
  const result = paper.result
  const question = questions[index]
  const count = questions.filter((q, i) => complete(q, answers[i])).length
  const submit = async () => {
    if (lock.current || paper.submitted) return
    lock.current = true
    setError('')
    setSending(true)
    try {
      const clean = questions.map((q, i) => (complete(q, answers[i]) ? answers[i] : null))
      const next = await examRequest(
        token,
        clearAccess,
        paper.closed ? 'practice' : 'submit',
        paper.id,
        { answers: clean },
      )
      setConfirm(false)
      setIndex(0)
      update(next)
      window.scrollTo({ top: 0, behavior: 'instant' })
    } catch (e) {
      setError((e as Error).message)
    } finally {
      lock.current = false
      setSending(false)
    }
  }
  if (paper.submitted && !result)
    return (
      <Board label="已交卷" score={paper.date ?? ''}>
        <p>
          成绩和排行榜将于北京时间{' '}
          {paper.releaseAt &&
            new Date(paper.releaseAt).toLocaleDateString('zh-CN', {
              timeZone: 'Asia/Shanghai',
            })}{' '}
          00:00 公布。
        </p>
      </Board>
    )
  if (!question) return null
  const key = result?.key[index]
  const jump = (i: number) => {
    setIndex(i)
    window.scrollTo({ top: 0, behavior: 'instant' })
  }
  return (
    <>
      <Board
        label={paper.date || '好友挑战'}
        score={result ? `${result.score} 分` : `已答 ${count} / ${questions.length}`}
      >
        {paper.closed && (!result || result.practice) && (
          <p className="text-primary">往期练习，不计入排行榜。</p>
        )}
        <nav aria-label="题号" className="flex flex-wrap gap-2">
          {questions.map((q, i) => {
            const done = complete(q, answers[i])
            return (
              <Button
                key={q.number}
                className="relative size-10 tabular-nums"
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
      </Board>
      <Board
        label={`第 ${index + 1} 题 · ${titles[question.type]}`}
        score={result ? `${result.marks[index]} / ${question.points} 分` : `${question.points} 分`}
      >
        <ExamQuestion
          key={index}
          q={question}
          value={answers[index] ?? null}
          onChange={
            result ? undefined : (a) => setAnswers(answers.map((v, i) => (i === index ? a : v)))
          }
        />
        {key && result && (
          <div className="grid gap-2 border-t pt-4">
            <p>你的答案　{describe(question, result.answers[index] ?? null)}</p>
            <p className="font-semibold text-primary">参考答案　{describe(question, key.answer)}</p>
            <div className="flex flex-wrap gap-3">
              {key.sources.map((id, i) => (
                <Link key={id} className="app-text-link" to={recordHref({ archiveId: id })}>
                  原文 {i + 1}
                </Link>
              ))}
            </div>
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            className="min-h-11"
            disabled={!index}
            onClick={() => jump(index - 1)}
          >
            <ArrowLeft />
            上一题
          </Button>
          <Button
            variant="outline"
            className="min-h-11"
            disabled={index === questions.length - 1}
            onClick={() => jump(index + 1)}
          >
            下一题
            <ArrowRight />
          </Button>
          {!result && (
            <Button
              className="ml-auto min-h-11"
              onClick={() => {
                setError('')
                setConfirm(true)
              }}
            >
              交卷
            </Button>
          )}
        </div>
      </Board>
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
                : `还有 ${questions.length - count} 题未答或未填完整，将按零分计算。`}
              交卷后无法修改。
              {paper.date && !paper.closed
                ? '次日北京时间 00:00 公布成绩。'
                : '交卷后即可查看成绩。'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={sending}>继续作答</AlertDialogCancel>
            <AlertDialogAction disabled={sending} onClick={submit}>
              {sending ? '正在交卷' : '确认交卷'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

function Exam({ id }: { id: string | null }) {
  const { token, clearAccess } = useAuth()
  const [, navigate] = useSearchParams()
  const [paper, setPaper] = useState<Paper>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [retry, setRetry] = useState(0)
  // biome-ignore lint/correctness/useExhaustiveDependencies: retry explicitly starts another read.
  useEffect(() => {
    if (!id) return
    const controller = new AbortController()
    setError('')
    examRequest(token, clearAccess, 'read', id, {}, controller.signal)
      .then(setPaper)
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message)
      })
    return () => controller.abort()
  }, [token, clearAccess, id, retry])
  const begin = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const next = await examRequest(token, clearAccess, 'today')
      navigate({ paper: next.id })
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      {id ? (
        <Button variant="ghost" className="justify-self-start" onClick={() => navigate({})}>
          <ArrowLeft />
          考试首页
        </Button>
      ) : (
        <Card className="gap-4 p-5 sm:p-7">
          <SectionHeading>每日试卷</SectionHeading>
          <p className="text-data">
            满分 100 分，建议用时 15～20 分钟。每日北京时间 00:00 换卷并公布上一日成绩。
          </p>
          <Button className="min-h-11" disabled={busy} onClick={begin}>
            <ClipboardPenLine />
            进入每日试卷
          </Button>
        </Card>
      )}
      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-destructive">
          {error}
          {id && (
            <Button variant="outline" onClick={() => setRetry(retry + 1)}>
              重试
            </Button>
          )}
        </div>
      )}
      {id &&
        !error &&
        (paper ? (
          <ExamSheet key={paper.id} paper={paper} update={setPaper} />
        ) : (
          <PageSkeleton rows={3} />
        ))}
    </>
  )
}

export function ExamPage() {
  const [params] = useSearchParams()
  const id = params.get('paper')
  const version = useDataVersion()
  return (
    <div className="quiz-question-card mx-auto grid max-w-3xl min-w-0 gap-4 wrap-anywhere">
      <PageHeading title="考试" />
      <Exam key={`${id}:${version}`} id={id} />
    </div>
  )
}
