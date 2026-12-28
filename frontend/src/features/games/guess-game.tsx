import { useState } from 'react'
import { EmptyState } from '@/components/archive/async-state'
import { SectionHeading } from '@/components/archive/page-heading'
import { Button } from '@/components/ui/button'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { recordStableKey } from '@/lib/record-identity'
import type { Person } from '@/types/domain'
import { type Fact, guessLimit, guessRound, type Pool, questionLimit } from './guess'
import { Board, Evidence, Feedback, NextRound, PersonLink } from './shared'

export function GuessGame({ pool }: { pool: Pool }) {
  const [round, setRound] = useState(() => guessRound(pool))
  const [marked, mark] = useState<Person[]>([])
  const [asked, ask] = useState<Fact[]>([])
  const [guesses, guess] = useState<Person[]>([])
  const [id, select] = useState('')
  const [ended, end] = useState(false)
  if (!round)
    return <EmptyState title="暂时无法出题" description="普通档案中可区分的同学或线索不足。" />
  const { people, menu, target } = round
  const choice = people.find((p) => p.id === id)
  const won = guesses.includes(target)
  const over = won || ended || guesses.length === guessLimit
  const restart = () => {
    setRound(guessRound(pool, target))
    mark([])
    ask([])
    guess([])
    select('')
    end(false)
  }
  return (
    <Board
      label="猜人"
      score={`提问 ${asked.length}/${questionLimit}　猜测 ${guesses.length}/${guessLimit}`}
    >
      {over ? (
        <>
          <Feedback correct={won}>
            {won ? '猜中了！' : ended ? '本局结束。' : '猜测机会已用完。'} 谜底是{' '}
            <PersonLink person={target} />。
          </Feedback>
          <NextRound onClick={restart} />
        </>
      ) : (
        <>
          <p className="text-meta text-muted-foreground">
            点击姓名排除或恢复。提问越少、猜错越少，表现越好。
          </p>
          <fieldset aria-label="候选同学" className="grid grid-cols-3 gap-2 sm:grid-cols-4">
            {people.map((p) => {
              const excluded = marked.includes(p)
              return (
                <Button
                  key={p.id}
                  variant="outline"
                  className={`guess-option h-auto min-h-11 px-1 whitespace-normal ${excluded ? 'bg-muted text-(--seal) line-through' : 'text-primary'}`}
                  aria-pressed={excluded}
                  onClick={() => mark(excluded ? marked.filter((x) => x !== p) : [...marked, p])}
                >
                  {p.name}
                </Button>
              )
            })}
          </fieldset>
          <div className="flex min-w-0 gap-2">
            <NativeSelect
              aria-label="猜测人物"
              className="min-w-0 flex-1 [&_select]:h-11"
              value={id}
              onChange={(e) => select(e.target.value)}
            >
              <NativeSelectOption value="">选择同学</NativeSelectOption>
              {people.map((p) => (
                <NativeSelectOption key={p.id} value={p.id} disabled={guesses.includes(p)}>
                  {p.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <Button
              className="min-h-11"
              disabled={!choice}
              onClick={() => {
                if (choice && !guesses.includes(choice)) {
                  guess([...guesses, choice])
                  select('')
                }
              }}
            >
              提交猜测
            </Button>
          </div>
        </>
      )}
      <p aria-live="polite" className="min-h-5 text-control text-(--seal)">
        {guesses.map((p) => p.name + (p === target ? ' ✓' : ' ×')).join('　')}
      </p>
      {!over && (
        <>
          <SectionHeading>向档案提问</SectionHeading>
          <fieldset aria-label="问题" className="grid gap-2 sm:grid-cols-2">
            {menu.map((f) => (
              <Button
                key={f.text}
                variant="outline"
                disabled={asked.includes(f) || asked.length >= questionLimit}
                className="guess-option h-auto min-h-11 justify-between text-left whitespace-normal disabled:opacity-80"
                onClick={() => ask([...asked, f])}
              >
                <span>{f.text}？</span>
                <strong
                  className={`w-9 shrink-0 text-right ${asked.includes(f) && !f.evidence.has(target) ? 'text-(--seal)' : 'text-primary'}`}
                >
                  {asked.includes(f)
                    ? `${asked.indexOf(f) + 1} ${f.evidence.has(target) ? '是' : '否'}`
                    : ''}
                </strong>
              </Button>
            ))}
          </fieldset>
        </>
      )}
      <ol
        aria-label="提问历史"
        aria-live="polite"
        className={over ? 'divide-y text-control empty:hidden' : 'sr-only'}
      >
        {asked.map((f) => {
          const yes = f.evidence.has(target)
          return (
            <li key={f.text} className="flex justify-between gap-3 py-2">
              <span>{f.text}？</span>
              <strong className={yes ? 'text-primary' : 'text-(--seal)'}>
                {yes ? '是' : '否'}
              </strong>
            </li>
          )
        })}
      </ol>
      <p className="text-meta text-muted-foreground">
        “否”仅表示普通档案中未找到依据，不代表现实中没有发生。
      </p>
      {over ? (
        <>
          <SectionHeading>原文依据</SectionHeading>
          {[
            ...new Set([
              ...asked.flatMap((f) => f.evidence.get(target) ?? []),
              pool.seen.get(target),
            ]),
          ].map((row) => row && <Evidence key={recordStableKey(row)} record={row} />)}
        </>
      ) : (
        <Button variant="ghost" onClick={() => end(true)}>
          结束本局
        </Button>
      )}
    </Board>
  )
}
