import { ArrowRight, ChevronDown, CornerUpLeft, RotateCcw, Route } from 'lucide-react'
import { useState } from 'react'
import { EmptyState } from '@/components/archive/async-state'
import { SectionHeading } from '@/components/archive/page-heading'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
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
import { recordStableKey } from '@/lib/record-identity'
import type { RecordItem } from '@/types/domain'
import { Endpoints } from './endpoints'
import {
  connectionChoices,
  connectionRound,
  type Graph,
  remainingPath,
  type Step,
  sharesRecord,
} from './graph'
import { Evidence, Excerpt, Feedback, PersonLink } from './shared'

function sameTrail(a: Step[], b: Step[]) {
  return (
    a.length === b.length &&
    a.every((step, i) => {
      const other = b[i]
      return other?.to === step.to && recordStableKey(other.record) === recordStableKey(step.record)
    })
  )
}

function Trail({
  graph,
  path,
  title,
  expanded = true,
}: {
  graph: Graph
  path: Step[]
  title?: string
  expanded?: boolean
}) {
  const first = graph.names.get(path[0]?.from ?? '')
  if (!first) return null
  return (
    <section className="min-w-0">
      {title && (
        <SectionHeading className="mb-3">
          {title} · {path.length} 步
        </SectionHeading>
      )}
      <PersonLink person={first} />
      {path.map((step) => {
        const next = graph.names.get(step.to)
        return (
          <div key={step.to}>
            <div className="my-1 ml-2 border-l-2 border-primary/40 pl-4">
              {!expanded && <Excerpt record={step.record} />}
              <Evidence record={step.record} expanded={expanded} />
            </div>
            {next && <PersonLink person={next} />}
          </div>
        )
      })}
    </section>
  )
}

export function ConnectionGame({ graph }: { graph: Graph }) {
  const [reference, setReference] = useState(() => connectionRound(graph))
  const [path, setPath] = useState<Step[]>([])
  const [answer, setAnswer] = useState<Step[]>()
  const [notice, setNotice] = useState('')
  const [person, setPerson] = useState('')
  const [record, setRecord] = useState<RecordItem>()
  const [wrong, setWrong] = useState(false)
  const [choices, setChoices] = useState(() =>
    connectionChoices(graph, reference[0]?.from ?? '', reference.at(-1)?.to ?? '', []),
  )
  const { questionAnchorRef, captureQuestionPosition } = useQuestionPosition()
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
        <EmptyState title="暂无可连线的人物" description="当前范围没有两位共同出现的人物。" />
      </QuestionPage>
    )
  const name = (id: string) => graph.names.get(id)?.name ?? ''
  const confirm = () => {
    if (!person || !record) return
    if (!sharesRecord(graph, current, person, record)) {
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
              <div className="min-w-0 flex-1 text-sm leading-[1.25] [&_[data-slot=alert-title]]:mb-0">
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
                  <Feedback correct={false}>该记录未同时包含两人</Feedback>
                ) : null}
              </div>
              <Button
                className="min-h-10 [--app-press-scale-x:1] [--app-press-scale-y:1] [--app-press-shift:0px]"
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
                    <ArrowRight
                      className="size-4 shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    />
                  )}
                  <span>{name(id)}</span>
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
                      key={recordStableKey(row)}
                      className="grid grid-cols-1 justify-items-start gap-1 @min-[34rem]/question:grid-cols-[7rem_1fr]"
                      aria-pressed={record === row}
                      onClick={() => {
                        setRecord(row)
                        setWrong(false)
                      }}
                    >
                      <span className="block text-meta text-primary">{row.date || '日期待考'}</span>
                      <span className="font-normal">
                        <Excerpt record={row} />
                      </span>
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
            {answer ? (
              <>
                <Trail graph={graph} path={reference} title="参考最短路径" />
                {path.length > 0 && !sameTrail(reference, answer) && (
                  <Trail graph={graph} path={answer} title="已走路径与后续答案" />
                )}
              </>
            ) : won ? (
              <Trail graph={graph} path={path} title="你的路径" />
            ) : (
              path.length > 0 && (
                <Collapsible className="min-w-0">
                  <CollapsibleTrigger
                    render={<Button variant="ghost" className="group min-h-10" />}
                  >
                    <ChevronDown className="group-aria-expanded:rotate-180" />
                    路径详情
                  </CollapsibleTrigger>
                  <CollapsibleContent className="py-2">
                    <Trail graph={graph} path={path} expanded={false} />
                  </CollapsibleContent>
                </Collapsible>
              )
            )}
            {won && !sameTrail(reference, path) && (
              <Trail graph={graph} path={reference} title="参考最短路径" />
            )}
          </div>
        </QuestionCard>
      </QuestionWorkspace>
    </QuestionPage>
  )
}
