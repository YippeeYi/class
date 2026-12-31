import { ArrowRight, CornerUpLeft, RotateCcw, Route } from 'lucide-react'
import { useLayoutEffect, useState } from 'react'
import { EmptyState } from '@/components/archive/async-state'
import { Button } from '@/components/ui/button'
import {
  ChangeQuestion,
  QuestionCard,
  QuestionFooter,
  QuestionOption,
  QuestionPage,
  QuestionWorkspace,
  useQuestionEnter,
  useQuestionPosition,
} from '@/features/quiz/workspace'
import { gameSourceKey } from '@/lib/record-identity'
import type { RecordItem } from '@/types/domain'
import { Endpoints } from './endpoints'
import {
  connectionChoices,
  connectionRound,
  type Graph,
  legalMove,
  remainingPath,
  type Step,
  sharesRecord,
} from './graph'
import { useGameSeed } from './session'
import { CompactFeedback, comparisonLayout, Excerpt, Feedback, steadyAction, Trail } from './shared'

function sameTrail(a: Step[], b: Step[]) {
  return (
    a.length === b.length &&
    a.every((step, i) => {
      const other = b[i]
      return other?.to === step.to && gameSourceKey(other.record) === gameSourceKey(step.record)
    })
  )
}

function RecordLabel({ graph, row }: { graph: Graph; row: RecordItem }) {
  return (
    <span className="flex flex-wrap gap-x-2 text-meta text-primary">
      <span className="font-semibold tabular-nums">#{graph.numbers.get(gameSourceKey(row))}</span>
      {row.date || '日期待考'}
    </span>
  )
}

function GameTrail({ graph, path, title }: { graph: Graph; path: Step[]; title: string }) {
  const name = (id: string) => graph.names.get(id)?.name ?? ''
  return (
    <Trail
      title={title}
      start={name(path[0]?.from ?? '')}
      steps={path.map((step) => ({
        name: name(step.to),
        evidence: (
          <>
            <RecordLabel graph={graph} row={step.record} />
            <Excerpt record={step.record} />
          </>
        ),
      }))}
    />
  )
}

export function ConnectionGame({ graph }: { graph: Graph }) {
  const { initial, remember, scroll } = useGameSeed<{
    reference: Step[]
    path: Step[]
    answer?: Step[]
    notice: string
    person: string
    record?: RecordItem
    wrong: boolean
    choices: ReturnType<typeof connectionChoices>
  }>('links')
  const [reference, setReference] = useState(() => initial?.reference ?? connectionRound(graph))
  const [path, setPath] = useState<Step[]>(initial?.path ?? [])
  const [answer, setAnswer] = useState(initial?.answer)
  const [notice, setNotice] = useState(initial?.notice ?? '')
  const [person, setPerson] = useState(initial?.person ?? '')
  const [record, setRecord] = useState(initial?.record)
  const [wrong, setWrong] = useState(initial?.wrong ?? false)
  const [choices, setChoices] = useState(
    () =>
      initial?.choices ??
      connectionChoices(graph, reference[0]?.from ?? '', reference.at(-1)?.to ?? '', []),
  )
  const { questionAnchorRef, captureQuestionPosition } = useQuestionPosition(scroll)
  useLayoutEffect(() => {
    remember({ reference, path, answer, notice, person, record, wrong, choices })
  }, [remember, reference, path, answer, notice, person, record, wrong, choices])
  const start = reference[0]?.from ?? ''
  const goal = reference.at(-1)?.to ?? ''
  const current = path.at(-1)?.to ?? start
  const won = !!goal && current === goal
  const over = won || !!answer
  const move = (steps: Step[], route = reference) => {
    captureQuestionPosition()
    setPath(steps)
    setPerson('')
    setRecord(undefined)
    setWrong(false)
    setAnswer(undefined)
    setNotice('')
    setChoices(connectionChoices(graph, route[0]?.from ?? '', route.at(-1)?.to ?? '', steps))
  }
  const next = () => {
    const route = connectionRound(graph, Math.random, reference)
    if (!route.length) {
      setNotice('目前没有其他可连线的题目。')
      return
    }
    setReference(route)
    move([], route)
  }
  useQuestionEnter(over, next)
  if (!start || !goal)
    return (
      <QuestionPage title="连线">
        <EmptyState title="暂无可连线的人物" description="当前范围没有满足分支条件的路线。" />
      </QuestionPage>
    )
  const name = (id: string) => graph.names.get(id)?.name ?? ''
  const confirm = () => {
    if (!person || !record) return
    if (!legalMove(graph, start, goal, path, person, record)) {
      setWrong(true)
      return
    }
    move([...path, { from: current, to: person, record }])
  }
  const result = won ? 'correct' : wrong ? 'wrong' : null
  return (
    <QuestionPage title="连线" actions={<ChangeQuestion next={next} />}>
      <QuestionWorkspace>
        <QuestionCard
          anchor={questionAnchorRef}
          id={JSON.stringify([start, goal, current, over])}
          icon={Route}
          label="连线"
          source="共同记录"
          score={`已走 ${path.length} 步`}
          result={result}
          prompt={<Endpoints start={name(start)} goal={name(goal)} />}
          footer={
            <QuestionFooter>
              <CompactFeedback>
                {notice ? (
                  <span role="status">{notice}</span>
                ) : won ? (
                  <Feedback correct>
                    抵达终点！
                    {path.length === reference.length
                      ? '你走出了最短路径。'
                      : `最短路径只需 ${reference.length} 步。`}
                  </Feedback>
                ) : answer ? (
                  <span role="status">已查看答案，本轮不计为自主通关。</span>
                ) : wrong ? (
                  <Feedback correct={false}>
                    {record && sharesRecord(graph, current, person, record)
                      ? '该组合无法续接终点'
                      : '该记录未同时包含两人'}
                  </Feedback>
                ) : null}
              </CompactFeedback>
              <Button
                data-paper="primary"
                className={steadyAction}
                disabled={!over && (!person || !record)}
                onClick={over ? next : confirm}
              >
                {over ? '下一题' : '确认'}
              </Button>
            </QuestionFooter>
          }
        >
          <div className="quiz-answers grid min-w-0 gap-4">
            <ol
              aria-label="已走路径"
              className="flex flex-wrap items-center gap-2 border-y py-2 text-control"
            >
              {[start, ...path.map((step) => step.to)].map((id, i) => (
                <li
                  key={id}
                  aria-current={id === current ? 'step' : undefined}
                  className="flex min-w-0 items-center gap-2 aria-[current=step]:font-bold aria-[current=step]:text-primary"
                >
                  {i > 0 && (
                    <ArrowRight className="size-4 shrink-0 text-primary" aria-hidden="true" />
                  )}
                  <span className={id === current ? 'bg-primary/10 px-2 py-1' : undefined}>
                    {name(id)}
                  </span>
                </li>
              ))}
            </ol>
            {!over && (
              <>
                <fieldset
                  aria-label="选择下一位人物"
                  className="grid grid-cols-2 gap-2 @min-[30rem]/question:grid-cols-4"
                >
                  <legend className="mb-2 text-control font-semibold">选择下一位人物</legend>
                  {choices.people.map((id) => (
                    <QuestionOption
                      key={id}
                      className="justify-center"
                      aria-pressed={person === id}
                      onClick={() => {
                        setPerson(id)
                        setWrong(false)
                      }}
                    >
                      {name(id)}
                    </QuestionOption>
                  ))}
                </fieldset>
                <div className="grid min-w-0 gap-2">
                  <h3 className="text-control font-semibold">选择共同记录</h3>
                  {choices.records.map((row) => (
                    <QuestionOption
                      key={gameSourceKey(row)}
                      className="grid grid-cols-1 justify-items-stretch gap-1 @min-[34rem]/question:grid-cols-[10rem_minmax(0,1fr)]"
                      aria-pressed={!!record && gameSourceKey(record) === gameSourceKey(row)}
                      onClick={() => {
                        setRecord(row)
                        setWrong(false)
                      }}
                    >
                      <RecordLabel graph={graph} row={row} />
                      <Excerpt record={row} />
                    </QuestionOption>
                  ))}
                </div>
                <div className="flex flex-wrap gap-1">
                  <Button
                    className="min-h-10"
                    variant="ghost"
                    disabled={!path.length}
                    onClick={() => move(path.slice(0, -1))}
                  >
                    <CornerUpLeft />
                    上一步
                  </Button>
                  <Button
                    className="min-h-10"
                    variant="ghost"
                    disabled={!path.length && !person && !record}
                    onClick={() => move([])}
                  >
                    <RotateCcw />
                    重新开始
                  </Button>
                  <Button
                    className="min-h-10"
                    variant="ghost"
                    onClick={() => setAnswer([...path, ...remainingPath(graph, start, goal, path)])}
                  >
                    给出答案
                  </Button>
                </div>
              </>
            )}
            {over && (
              <div className={comparisonLayout}>
                {answer ? (
                  <>
                    <GameTrail graph={graph} path={reference} title="参考最短路径" />
                    {path.length > 0 && !sameTrail(reference, answer) && (
                      <GameTrail graph={graph} path={answer} title="已走路径与后续答案" />
                    )}
                  </>
                ) : won ? (
                  <GameTrail graph={graph} path={path} title="你的路径" />
                ) : null}
                {won && !sameTrail(reference, path) && (
                  <GameTrail graph={graph} path={reference} title="参考最短路径" />
                )}
              </div>
            )}
          </div>
        </QuestionCard>
      </QuestionWorkspace>
    </QuestionPage>
  )
}
