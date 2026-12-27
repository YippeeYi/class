import { Check, RotateCcw, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { EmptyState } from '@/components/archive/async-state'
import { SectionHeading } from '@/components/archive/page-heading'
import { PersonPicker } from '@/components/archive/person-picker'
import { Button } from '@/components/ui/button'
import { useFilteredText } from '@/features/preferences/content-preferences'
import { recordStableKey } from '@/lib/record-identity'
import type { Graph } from './graph'
import { guessLimit, guessRound, roster, type Student } from './guess'
import { Board, Evidence, Feedback, NextRound, PersonLink } from './shared'

function Clue({ text, index }: { text: string; index: number }) {
  return (
    <div className="grid gap-1 border-l-2 border-primary/40 pl-3">
      <span className="text-meta font-medium text-primary">
        {index === 0 ? '初始线索' : `线索 ${index + 1}`}
      </span>
      <p className="font-book text-reading">{useFilteredText(text)}</p>
    </div>
  )
}

export function GuessGame({ graph }: { graph: Graph }) {
  const students = useMemo(() => roster(graph), [graph])
  const [round, setRound] = useState(() => guessRound(students))
  const [selected, setSelected] = useState('')
  const [history, setHistory] = useState<Student[]>([])
  if (!round)
    return (
      <EmptyState
        title="还不能开始猜人"
        description="当前范围内可用的独立往事不足，暂时无法区分谜底。"
      />
    )
  const { target, clues } = round
  const won = history.at(-1) === target
  const over = won || history.length >= guessLimit
  const available = students.filter((s) => !history.includes(s))
  const choice = available.find((s) => s.person.id === selected)
  const visible = clues.slice(0, history.length + (won ? 0 : 1))
  const restart = () => {
    setRound(guessRound(students, target))
    setHistory([])
    setSelected('')
  }
  return (
    <Board label="猜人" score={`剩余 ${guessLimit - history.length} 次`}>
      {visible.map((clue, i) => (
        <Clue key={clue.text} text={clue.text} index={i} />
      ))}
      <ol
        aria-label="猜测记录"
        aria-live="polite"
        className="flex flex-wrap gap-3 text-control empty:hidden"
      >
        {history.map((student) => {
          const correct = student === target
          const Icon = correct ? Check : X
          return (
            <li key={student.person.id} className="flex items-center gap-1">
              {student.person.name}
              <Icon className="size-4 text-primary" aria-hidden="true" />
              <span className="text-meta text-muted-foreground">{correct ? '猜中' : '未猜中'}</span>
            </li>
          )
        })}
      </ol>
      {over ? (
        <>
          <Feedback correct={won}>
            {won ? `第 ${history.length} 次猜中！` : '六次机会已用完。'} 谜底是{' '}
            <PersonLink person={target.person} />。
          </Feedback>
          <NextRound onClick={restart} />
          <SectionHeading>线索出处</SectionHeading>
          {[...new Set(visible.map((h) => h.record))].map((record, i) => (
            <Evidence key={recordStableKey(record)} record={record} expanded={i === 0} />
          ))}
        </>
      ) : (
        <>
          <div className="grid min-w-0 gap-2 sm:grid-cols-[1fr_auto]">
            <PersonPicker
              label="选择同学"
              people={available.map((s) => ({ label: s.person.name, value: s.person.id }))}
              value={selected}
              onChange={setSelected}
            />
            <Button
              disabled={!choice}
              className="min-h-11"
              onClick={() => {
                if (!choice) return
                setHistory([...history, choice])
                setSelected('')
              }}
            >
              提交猜测
            </Button>
          </div>
          <Button variant="ghost" className="justify-self-start" onClick={restart}>
            <RotateCcw />
            重新开始
          </Button>
        </>
      )}
    </Board>
  )
}
