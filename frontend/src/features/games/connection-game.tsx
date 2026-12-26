import { ArrowRight, CornerUpLeft, RotateCcw } from 'lucide-react'
import { useState } from 'react'
import { EmptyState } from '@/components/archive/async-state'
import { SectionHeading } from '@/components/archive/page-heading'
import { Button } from '@/components/ui/button'
import { recordStableKey } from '@/lib/record-identity'
import type { RecordItem } from '@/types/domain'
import { connectionRound, type Graph, moves, type Step } from './graph'
import { Board, Evidence, Excerpt, Feedback, NextRound, PersonLink } from './shared'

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

export function ConnectionGame({ graph }: { graph: Graph }) {
  const [reference, setReference] = useState(() => connectionRound(graph))
  const [path, setPath] = useState<Step[]>([])
  const [selected, setSelected] = useState<RecordItem>()
  const start = reference[0]?.from
  const goal = reference.at(-1)?.to
  if (!start || !goal)
    return <EmptyState title="暂无可连线的人物" description="当前范围没有两位共同出现的人物。" />
  const current = path.at(-1)?.to ?? start
  const won = current === goal
  const choices = won ? new Map<RecordItem, string[]>() : moves(graph, start, goal, path)
  const name = (id: string) => graph.names.get(id)?.name
  const reset = () => {
    setSelected(undefined)
    setPath([])
  }
  return (
    <>
      <Board label="人物连线" score={`已走 ${path.length} 步`}>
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
        {won ? (
          <>
            <Feedback correct>
              抵达终点！
              {path.length === reference.length
                ? '你走出了最短路径。'
                : `最短路径只需 ${reference.length} 步。`}
            </Feedback>
            <NextRound
              onClick={() => {
                reset()
                setReference(connectionRound(graph))
              }}
            />
          </>
        ) : (
          <>
            <p role="status" className="text-data">
              当前人物　<strong className="text-primary">{name(current)}</strong>
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                className="min-h-10"
                disabled={!path.length && !selected}
                onClick={() => (selected ? setSelected(undefined) : setPath(path.slice(0, -1)))}
              >
                <CornerUpLeft />
                上一步
              </Button>
              <Button
                variant="outline"
                className="min-h-10"
                disabled={!path.length && !selected}
                onClick={reset}
              >
                <RotateCcw />
                重新开始
              </Button>
            </div>
          </>
        )}
      </Board>
      {!won &&
        (selected ? (
          <Board label="选择下一位人物" score={`第 ${path.length + 1} 步`}>
            <div className="flex flex-wrap gap-2">
              {choices.get(selected)?.map((id) => (
                <Button
                  key={id}
                  className="min-h-11"
                  onClick={() => {
                    setPath([...path, { from: current, to: id, record: selected }])
                    setSelected(undefined)
                  }}
                >
                  {name(id)}
                  <ArrowRight />
                </Button>
              ))}
            </div>
            <Evidence key={recordStableKey(selected)} record={selected} expanded />
          </Board>
        ) : (
          <Board label="选择一则共同记录" score={`${choices.size} 则`}>
            <p className="text-meta text-muted-foreground">
              只列出无需重访人物、仍能抵达终点的走法。
            </p>
            <div className="grid max-h-[42dvh] min-w-0 gap-1 overflow-y-auto overscroll-contain p-1">
              {[...choices].map(([record, ids]) => (
                <Button
                  key={recordStableKey(record)}
                  variant="ghost"
                  className="block h-auto min-h-11 w-full min-w-0 border-b px-2 py-3 text-left font-normal whitespace-normal"
                  onClick={() => setSelected(record)}
                >
                  <span className="mb-1 block text-meta font-medium text-primary">
                    {record.date || '日期待考'} · {ids.map(name).join('、')}
                  </span>
                  <Excerpt record={record} />
                </Button>
              ))}
            </div>
          </Board>
        ))}
      <Trail graph={graph} path={path} title={won ? '你的路径' : '已经过'} />
      {won && <Trail graph={graph} path={reference} title="参考最短路径" />}
    </>
  )
}
