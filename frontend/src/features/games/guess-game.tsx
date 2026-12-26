import { ArrowDown, ArrowUp, CalendarDays, Check, Equal, Route, Users, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { EmptyState } from '@/components/archive/async-state'
import { SectionHeading } from '@/components/archive/page-heading'
import { PersonPicker } from '@/components/archive/person-picker'
import { Button } from '@/components/ui/button'
import type { Graph } from './graph'
import { compareGuess, guessLimit, guessRound, roster } from './guess'
import { Board, Evidence, Feedback, NextRound, PersonLink } from './shared'

type Result = ReturnType<typeof compareGuess>

function GuessResult({ result, index }: { result: Result; index: number }) {
  const { guess, distance, overlap, direction, shared } = result
  const Trend = direction > 0 ? ArrowUp : direction < 0 ? ArrowDown : Equal
  const yes = 'text-(--quiz-success-foreground)'
  const no = 'text-muted-foreground'
  const Match = distance === 0 ? Check : X
  return (
    <li className="border-b border-border/65 py-4">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-1">
        <strong>
          {index + 1}　{guess.person.name}
        </strong>
        <span className={`flex items-center gap-1 text-meta ${distance === 0 ? yes : no}`}>
          <Match className="size-4" />
          {distance === 0 ? '猜中' : '未猜中'}
        </span>
      </div>
      {distance !== 0 && (
        <div className="grid gap-2 text-sm sm:grid-cols-2 [&>span]:flex [&>span]:items-center [&>span]:gap-2 [&_svg]:size-4 [&_svg]:shrink-0">
          <span className={shared ? yes : no}>
            <Users />
            {shared ? `共同出现 ${shared} 则` : '未共同出现'}
          </span>
          <span className={distance ? 'text-primary' : no}>
            <Route />
            {distance ? `最短距离 ${distance} 步` : '无连通路径'}
          </span>
          <span className={overlap ? yes : no}>
            <CalendarDays />
            {overlap ? `重合 ${overlap} 个月` : '无已知重合月份'}
          </span>
          <span className="text-primary">
            <Trend />
            目标出现次数
            {direction === 0
              ? `也是 ${guess.records.length} 则`
              : `比 ${guess.records.length} 则${direction > 0 ? '多' : '少'}`}
          </span>
        </div>
      )}
    </li>
  )
}

export function GuessGame({ graph }: { graph: Graph }) {
  const students = useMemo(() => roster(graph), [graph])
  const [round, setRound] = useState(() => guessRound(students))
  const [selected, setSelected] = useState('')
  const [history, setHistory] = useState<Result[]>([])
  if (!round)
    return (
      <EmptyState title="还不能开始猜人" description="需要至少两位在可见原文中出现过的同学。" />
    )
  const { target, clue, evidence } = round
  const won = history.at(-1)?.guess === target
  const over = won || history.length >= guessLimit
  const remaining = history.at(-1)?.remaining ?? round.possible
  const available = students.filter((s) => !history.some((h) => h.guess === s))
  const choice = available.find((s) => s.person.id === selected)
  const submit = () => {
    if (!choice || over) return
    const result = compareGuess(graph, choice, target, remaining)
    setHistory([...history, result])
    setSelected('')
  }
  return (
    <>
      <Board label="同窗猜人" score={`剩余 ${guessLimit - history.length} 次`}>
        <div className="flex gap-1.5" aria-hidden="true">
          {Array.from({ length: guessLimit }, (_, i) => i + 1).map((n) => (
            <span
              key={n}
              className={`h-1.5 flex-1 rounded-sm ${history[n - 1]?.guess === target ? 'bg-(--quiz-success-emphasis)' : n <= history.length ? 'bg-primary' : 'bg-muted-foreground/25'}`}
            />
          ))}
        </div>
        <p className="text-meta font-medium text-primary">初始线索</p>
        <p className="font-book text-section-title">{clue}</p>
        {over ? (
          <>
            <Feedback correct={won}>
              {won ? `第 ${history.length} 次猜中！` : '六次机会已用完。'} 谜底是{' '}
              <PersonLink person={target.person} />。
            </Feedback>
            <NextRound
              onClick={() => {
                setRound(guessRound(students, target))
                setHistory([])
                setSelected('')
              }}
            />
            <SectionHeading>线索出处</SectionHeading>
            <p className="text-sm">
              这位同学共出现在 {target.records.length} 则原文中，其中有 {target.months.size}{' '}
              个已知月份。
            </p>
            {evidence && <Evidence key={target.person.id} record={evidence} expanded />}
          </>
        ) : (
          <>
            <p className="text-sm text-muted-foreground">
              从原文标记过的同学中猜一人。每人只能猜一次。
            </p>
            <div className="grid min-w-0 gap-2 sm:grid-cols-[1fr_auto]">
              <PersonPicker
                label="选择同学"
                people={available.map((s) => ({ label: s.person.name, value: s.person.id }))}
                value={selected}
                onChange={setSelected}
              />
              <Button disabled={!choice} className="min-h-11" onClick={submit}>
                提交猜测
              </Button>
            </div>
            {history.length > 0 && (
              <div key={history.length} role="status" className="quiz-result-feedback text-primary">
                <Route className="size-5" />
                未猜中，仍有 {remaining.length} 位符合全部线索。
              </div>
            )}
            {history.length >= 3 && (
              <details className="text-sm">
                <summary className="min-h-10 cursor-pointer py-2 font-medium">
                  查看符合线索的同学
                </summary>
                <p>{remaining.map((s) => s.person.name).join('、')}</p>
              </details>
            )}
          </>
        )}
      </Board>
      <section aria-label="猜测记录">
        <SectionHeading>猜测记录</SectionHeading>
        <p className="mt-2 text-meta leading-6 text-muted-foreground">
          每则正文的人物标记只计一次。同一则中出现为一步，距离取最短路径。重合月份按两人都出现过的年月计算，日期不详不计。
        </p>
        <ol className="divide-y divide-border/50">
          {history
            .map((result, index) => (
              <GuessResult key={result.guess.person.id} result={result} index={index} />
            ))
            .reverse()}
        </ol>
      </section>
    </>
  )
}
