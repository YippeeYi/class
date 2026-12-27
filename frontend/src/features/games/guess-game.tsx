import { BookOpen, CalendarDays, Check, RotateCcw, Route, SpellCheck, Users, X } from 'lucide-react'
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
        <div className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-2 [&>span]:flex [&>span]:items-center [&>span]:gap-2 [&_svg]:size-4 [&_svg]:shrink-0">
          <span className={result.surname || result.letter ? yes : no}>
            <SpellCheck />
            {result.surname ? '同姓' : '异姓'} · {result.length ? '等长' : '字数不同'} ·{' '}
            {result.letter ? '有共同字' : '无共同字'}
          </span>
          <span className="text-primary">
            <CalendarDays />
            首次{result.first} · 末次{result.last}
          </span>
          <span className={overlap ? yes : no}>
            <CalendarDays />
            {overlap ? (
              <>
                重合 {overlap} 个月（最早 {result.month}）
              </>
            ) : (
              '无已知重合月份'
            )}
          </span>
          <span className="text-primary">
            <BookOpen />
            {direction === 0 ? '同为' : direction > 0 ? '多于' : '少于'} {guess.records.length} 则
          </span>
          <span className={shared ? yes : no}>
            <Users />
            {shared ? `共同出现 ${shared} 则` : '未共同出现'}
          </span>
          <span className={distance ? 'text-primary' : no}>
            <Route />
            {distance ? `最短距离 ${distance} 步` : '无连通路径'}
          </span>
          {result.common && (
            <span className={yes}>
              <Users />
              都与{result.common}共同出现过
            </span>
          )}
          <span className="sm:col-span-2">
            <BookOpen />
            猜测 · {[...guess.chapters].sort().join('、')} / {[...guess.types].sort().join('、')}
            　目标 · {result.chapters} / {result.types}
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
      <EmptyState
        title="还不能开始猜人"
        description="需要至少两位有多则记录、已知月份且线索可区分的同学。"
      />
    )
  const { target, clue, evidence } = round
  const won = history.at(-1)?.guess === target
  const over = won || history.length >= guessLimit
  const remaining = history.at(-1)?.remaining ?? round.possible
  const available = students.filter((s) => !history.some((h) => h.guess === s))
  const choice = available.find((s) => s.person.id === selected)
  const hints = history.flatMap((r) => (r.hint ? [r.hint] : []))
  const restart = () => {
    setRound(guessRound(students, target))
    setHistory([])
    setSelected('')
  }
  const submit = () => {
    if (!choice || over) return
    const result = compareGuess(
      graph,
      choice,
      target,
      remaining,
      [clue, ...hints.map((h) => h.text)],
      history.length + 1,
    )
    setHistory([...history, result])
    setSelected('')
  }
  return (
    <>
      <Board label="猜人" score={`剩余 ${guessLimit - history.length} 次`}>
        <div className="flex gap-1.5" aria-hidden="true">
          {Array.from({ length: guessLimit }, (_, i) => i + 1).map((n) => (
            <span
              key={n}
              className={`h-1.5 flex-1 rounded-sm ${history[n - 1]?.guess === target ? 'bg-(--quiz-success-emphasis)' : n <= history.length ? 'bg-primary' : 'bg-muted-foreground/25'}`}
            />
          ))}
        </div>
        <p className="text-meta font-medium text-primary">初始线索</p>
        <p className="font-book text-section-title">{clue}。</p>
        {hints.length > 0 && (
          <div className="grid gap-1 border-l-2 border-primary/40 pl-3 text-data">
            {hints.map((h, i) => (
              <p key={h.text}>
                线索 {i + 2}　{h.text}。
              </p>
            ))}
          </div>
        )}
        {over ? (
          <>
            <Feedback correct={won}>
              {won ? `第 ${history.length} 次猜中！` : '六次机会已用完。'} 谜底是{' '}
              <PersonLink person={target.person} />。
            </Feedback>
            <NextRound onClick={restart} />
            <SectionHeading>线索出处</SectionHeading>
            <p className="text-sm">
              这位同学共出现在 {target.records.length} 则原文中，其中有 {target.months.size}{' '}
              个已知月份。已知首末时间为 {target.first} 至 {target.last}。
            </p>
            {[
              ...new Set([
                evidence,
                target.records.find((r) => r.date === target.first),
                target.records.find((r) => r.date === target.last),
                ...hints.map((h) => h.record),
                ...history.map((h) => h.commonRecord),
              ]),
            ].map(
              (record) =>
                record && (
                  <div key={record.archiveId || record.id}>
                    <p className="text-meta text-primary">
                      {[
                        record === evidence ? '初始线索' : '',
                        record.date === target.first ? '已知首次' : '',
                        record.date === target.last ? '已知末次' : '',
                        ...hints.filter((h) => h.record === record).map((h) => h.text),
                        ...history
                          .filter((h) => h.commonRecord === record)
                          .map((h) => `与${h.common}共同出现`),
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                    <Evidence record={record} expanded={record === evidence} />
                  </div>
                ),
            )}
          </>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-1 text-sm text-muted-foreground">
              每位同学只能猜一次。
              <Button variant="ghost" size="sm" onClick={restart}>
                <RotateCcw />
                重新开始
              </Button>
            </div>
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
          比较方向为目标相对猜测。姓氏按姓名首字或常见复姓推定。首末时间只取已知事件年月，双方日期完整时比较到日。每则正文只计一次，同则为一步，共现仅表示档案关联。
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
