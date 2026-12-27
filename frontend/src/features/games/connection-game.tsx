import { ArrowRight, CornerUpLeft, RotateCcw } from 'lucide-react'
import { useState } from 'react'
import { EmptyState } from '@/components/archive/async-state'
import { SectionHeading } from '@/components/archive/page-heading'
import { Button } from '@/components/ui/button'
import { recordStableKey } from '@/lib/record-identity'
import type { RecordItem } from '@/types/domain'
import {
  connectionChoices,
  connectionRound,
  type Graph,
  remainingPath,
  type Step,
  sharesRecord,
} from './graph'
import { Board, Evidence, Excerpt, Feedback, NextRound, PersonLink } from './shared'

function sameTrail(a: Step[], b: Step[]) {
  return (
    a.length === b.length &&
    a.every((step, i) => {
      const other = b[i]
      return other?.to === step.to && recordStableKey(other.record) === recordStableKey(step.record)
    })
  )
}

function Trail({ graph, path, title }: { graph: Graph; path: Step[]; title: string }) {
  const first = graph.names.get(path[0]?.from ?? '')
  if (!first) return null
  return (
    <section className="min-w-0">
      <SectionHeading className="mb-3">
        {title} · {path.length} 步
      </SectionHeading>
      <PersonLink person={first} />
      {path.map((step) => {
        const next = graph.names.get(step.to)
        return (
          <div key={step.to}>
            <div className="my-1 ml-2 border-l-2 border-primary/40 pl-4">
              <Excerpt record={step.record} />
              <Evidence record={step.record} />
            </div>
            {next && <PersonLink person={next} />}
          </div>
        )
      })}
    </section>
  )
}

function ConnectionStep({
  graph,
  start,
  goal,
  path,
  onPath,
  onReveal,
}: {
  graph: Graph
  start: string
  goal: string
  path: Step[]
  onPath: (path: Step[]) => void
  onReveal: () => void
}) {
  const current = path.at(-1)?.to ?? start
  const [choices] = useState(() => connectionChoices(graph, start, goal, path))
  const [person, setPerson] = useState<string>()
  const [record, setRecord] = useState<RecordItem>()
  const [wrong, setWrong] = useState(false)

  const confirm = () => {
    if (!person || !record) return
    if (!sharesRecord(graph, current, person, record)) {
      setWrong(true)
      return
    }
    onPath([...path, { from: current, to: person, record }])
  }

  return (
    <>
      <div>
        <h3 className="mb-2 text-control font-semibold">选择下一位人物</h3>
        <div className="flex flex-wrap gap-2">
          {choices.people.map((id) => (
            <Button
              key={id}
              variant="outline"
              className="connection-option quiz-option h-auto min-h-11 max-w-full whitespace-normal"
              aria-pressed={person === id}
              onClick={() => {
                setPerson(id)
                setWrong(false)
              }}
            >
              {graph.names.get(id)?.name}
            </Button>
          ))}
        </div>
      </div>
      <div className="grid min-w-0 gap-2">
        <h3 className="text-control font-semibold">选择共同记录</h3>
        {choices.records.map((row) => (
          <Button
            key={recordStableKey(row)}
            variant="outline"
            className="connection-option quiz-option block h-auto min-w-0 px-3 py-2 text-left whitespace-normal"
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
          </Button>
        ))}
      </div>
      {wrong && <Feedback correct={false}>回答错误，请重新选择</Feedback>}
      <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
        <Button className="min-h-11" disabled={!person || !record} onClick={confirm}>
          确认
        </Button>
        <Button
          variant="outline"
          className="min-h-11"
          disabled={!path.length}
          onClick={() => onPath(path.slice(0, -1))}
        >
          <CornerUpLeft />
          上一步
        </Button>
        <Button
          variant="outline"
          className="min-h-11"
          disabled={!path.length && !person && !record}
          onClick={() => {
            setPerson(undefined)
            setRecord(undefined)
            setWrong(false)
            onPath([])
          }}
        >
          <RotateCcw />
          重新开始
        </Button>
        <Button variant="ghost" className="min-h-11 sm:ml-auto" onClick={onReveal}>
          给出答案
        </Button>
      </div>
    </>
  )
}

export function ConnectionGame({ graph }: { graph: Graph }) {
  const [reference, setReference] = useState(() => connectionRound(graph))
  const [path, setPath] = useState<Step[]>([])
  const [answer, setAnswer] = useState<Step[]>()
  const start = reference[0]?.from
  const goal = reference.at(-1)?.to
  if (!start || !goal)
    return <EmptyState title="暂无可连线的人物" description="当前范围没有两位共同出现的人物。" />
  const current = path.at(-1)?.to ?? start
  const won = current === goal
  const name = (id: string) => graph.names.get(id)?.name
  return (
    <>
      <Board label="连线" score={`已走 ${path.length} 步`}>
        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-4 text-center">
          <div>
            <p className="text-meta text-muted-foreground">起点</p>
            <strong className="text-section-title">{name(start)}</strong>
          </div>
          <ArrowRight className="text-primary" aria-hidden="true" />
          <div>
            <p className="text-meta text-muted-foreground">终点</p>
            <strong className="text-section-title text-primary">{name(goal)}</strong>
          </div>
        </div>
        <p className="text-meta text-muted-foreground">
          沿原文中的人物标记逐步连线。连线仅表示同一则记录中出现过两人，与现实中的亲疏无关。
        </p>
        {won || answer ? (
          <>
            {won ? (
              <Feedback correct>
                抵达终点！
                {path.length === reference.length
                  ? '你走出了最短路径。'
                  : `最短路径只需 ${reference.length} 步。`}
              </Feedback>
            ) : (
              <p role="status" className="text-primary">
                已查看答案，本轮不计为自主通关。
              </p>
            )}
            <NextRound
              onClick={() => {
                setAnswer(undefined)
                setPath([])
                setReference(connectionRound(graph))
              }}
            />
          </>
        ) : (
          <>
            <p role="status" className="text-data">
              当前人物　<strong className="text-primary">{name(current)}</strong>
            </p>
            <ConnectionStep
              key={current}
              graph={graph}
              start={start}
              goal={goal}
              path={path}
              onPath={setPath}
              onReveal={() => setAnswer([...path, ...remainingPath(graph, start, goal, path)])}
            />
          </>
        )}
      </Board>
      {answer ? (
        <>
          <Trail graph={graph} path={reference} title="参考最短路径" />
          {path.length > 0 && !sameTrail(reference, answer) && (
            <Trail graph={graph} path={answer} title="已走路径与后续答案" />
          )}
        </>
      ) : (
        <Trail graph={graph} path={path} title={won ? '你的路径' : '已经过'} />
      )}
      {won && !sameTrail(reference, path) && (
        <Trail graph={graph} path={reference} title="参考最短路径" />
      )}
    </>
  )
}
