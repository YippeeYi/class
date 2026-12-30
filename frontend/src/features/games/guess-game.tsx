import { ScanFace, X } from 'lucide-react'
import { useState } from 'react'
import { EmptyState } from '@/components/archive/async-state'
import { SectionHeading } from '@/components/archive/page-heading'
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
import { recordStableKey } from '@/lib/record-identity'
import type { Person } from '@/types/domain'
import {
  type Fact,
  guessLimit,
  guessRound,
  moreCandidates,
  type Pool,
  questionLimit,
} from './guess'
import { CompactFeedback, Evidence, Feedback, PersonLink, steadyAction } from './shared'

export function GuessGame({ pool }: { pool: Pool }) {
  const [round, setRound] = useState(() => guessRound(pool))
  const [marked, mark] = useState<Person[]>([])
  const [asked, ask] = useState<Fact[]>([])
  const [guesses, guess] = useState<Person[]>([])
  const [id, select] = useState('')
  const [ended, end] = useState(false)
  const [notice, setNotice] = useState('')
  const [revision, reset] = useState(0)
  const { questionAnchorRef, captureQuestionPosition } = useQuestionPosition()
  const restart = () => {
    captureQuestionPosition()
    reset((v) => v + 1)
    mark([])
    ask([])
    guess([])
    select('')
    end(false)
    setNotice('')
  }
  const next = () => {
    const fresh = guessRound(pool, round?.target)
    if (!fresh) {
      setNotice('暂时无法生成另一道可解的题目。')
      return
    }
    setRound(fresh)
    restart()
  }
  const won = !!round && guesses.includes(round.target)
  const over = won || ended || guesses.length === guessLimit
  useQuestionEnter(over, next)
  if (!round)
    return (
      <QuestionPage title="猜人">
        {moreCandidates(pool) ? (
          <Button
            variant="outline"
            onClick={() => {
              setRound(guessRound(pool))
              reset((v) => v + 1)
            }}
          >
            继续寻找可解题目
          </Button>
        ) : (
          <EmptyState title="暂时无法出题" description="普通档案中可区分的同学或线索不足。" />
        )}
      </QuestionPage>
    )
  const { people, menu, target } = round
  const available = people.filter((p) => !marked.includes(p) && !guesses.includes(p))
  const choice = available.find((p) => p.id === id)
  const result = over && !ended ? (won ? 'correct' : 'wrong') : null
  return (
    <QuestionPage title="猜人" actions={<ChangeQuestion next={next} />}>
      <QuestionWorkspace>
        <QuestionCard
          id={`${revision}:${over}`}
          anchor={questionAnchorRef}
          icon={ScanFace}
          label="猜人"
          source="普通档案"
          result={result}
          score={
            <span>
              提问 <strong>{asked.length}</strong>/{questionLimit}　猜测{' '}
              <strong>{guesses.length}</strong>/{guessLimit}
            </span>
          }
          prompt={over ? '本局回顾' : undefined}
          footer={
            <QuestionFooter>
              <CompactFeedback>
                {notice ? (
                  <span role="status">{notice}</span>
                ) : over ? (
                  <Feedback correct={won}>
                    {won ? '猜中了！' : ended ? '本局结束。' : '猜测机会已用完。'}
                    <PersonLink person={target} />
                  </Feedback>
                ) : guesses.length > 0 && !id ? (
                  <Feedback correct={false}>猜错了 · 剩余{guessLimit - guesses.length}次</Feedback>
                ) : null}
              </CompactFeedback>
              <Button
                className={steadyAction + ' w-20'}
                variant={over ? 'default' : 'ghost'}
                onClick={over ? next : () => end(true)}
              >
                {over ? '下一题' : '结束本局'}
              </Button>
            </QuestionFooter>
          }
        >
          <div className="grid min-w-0 gap-4">
            {!over && (
              <>
                <fieldset
                  aria-label="候选同学"
                  className={`grid grid-cols-2 gap-2 @min-[25rem]/question:grid-cols-4 ${people.length > 8 ? '@min-[34rem]/question:grid-cols-5' : ''}`}
                >
                  {people.map((p) => {
                    const excluded = marked.includes(p)
                    const missed = guesses.includes(p)
                    return (
                      <div key={p.id} className="relative min-w-0">
                        <QuestionOption
                          aria-label={missed ? `${p.name}，已猜错` : p.name}
                          className={`w-full min-h-11 justify-center pl-1 pr-10 py-1 ${missed ? 'is-wrong' : excluded ? 'line-through' : ''}`}
                          disabled={excluded || missed}
                          aria-pressed={id === p.id}
                          onClick={() => select(id === p.id ? '' : p.id)}
                        >
                          {p.name}
                        </QuestionOption>
                        <Button
                          data-question-option=""
                          aria-label={`${excluded ? '恢复' : '划除'}${p.name}`}
                          aria-pressed={excluded}
                          disabled={missed}
                          variant="ghost"
                          className="absolute right-0 top-0 h-full w-10 px-0 aria-pressed:text-primary"
                          onClick={() => {
                            if (id === p.id) select('')
                            mark(excluded ? marked.filter((x) => x !== p) : [...marked, p])
                          }}
                        >
                          <X />
                        </Button>
                      </div>
                    )
                  })}
                </fieldset>
                <div className="flex justify-end border-b pb-4">
                  <Button
                    className="min-h-11"
                    disabled={!choice}
                    onClick={() => {
                      if (choice) {
                        guess([...guesses, choice])
                        select('')
                      }
                    }}
                  >
                    提交猜测
                  </Button>
                </div>
                {!available.length && (
                  <p role="status" className="text-control text-muted-foreground">
                    请使用姓名右侧的叉号恢复选择。
                  </p>
                )}
              </>
            )}
            <p
              aria-live="polite"
              className={over ? 'text-control text-(--seal) empty:hidden' : 'sr-only'}
            >
              {guesses.map((p) => p.name + (p === target ? ' ✓' : ' ×')).join('　')}
            </p>
            {!over && (
              <>
                <SectionHeading>向档案提问</SectionHeading>
                <fieldset aria-label="问题" className="grid min-w-0 divide-y border-y">
                  {menu.map((f) => (
                    <Button
                      data-question-option=""
                      variant="ghost"
                      key={f.id}
                      disabled={asked.includes(f) || asked.length >= questionLimit}
                      className={`guess-clue h-auto min-h-11 justify-start gap-3 rounded-none px-1 py-2 text-left whitespace-normal ${asked.includes(f) ? '[--interaction-disabled-opacity:1]' : ''}`}
                      onClick={() => ask([...asked, f])}
                    >
                      <span className="min-w-0">{f.text}？</span>
                      <strong
                        className={`w-9 shrink-0 whitespace-nowrap ${asked.includes(f) && !f.evidence.has(target) ? 'text-(--seal)' : 'text-primary'}`}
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
              {asked.map((f, i) => {
                const yes = f.evidence.has(target)
                return (
                  <li key={f.id} className="flex items-center gap-3 px-1 py-2">
                    <span className="min-w-0">{f.text}？</span>
                    <strong
                      className={`w-9 shrink-0 whitespace-nowrap ${yes ? 'text-primary' : 'text-(--seal)'}`}
                    >
                      {i + 1} {yes ? '是' : '否'}
                    </strong>
                  </li>
                )
              })}
            </ol>
            {over ? (
              <>
                <SectionHeading>原文依据</SectionHeading>
                {asked.some((f) => f.category === 'profile') && (
                  <p className="text-control">
                    姓名与别名见人物档案 · <PersonLink person={target} />
                  </p>
                )}
                {[
                  ...new Set([
                    ...asked.flatMap((f) => f.evidence.get(target) ?? []),
                    pool.seen.get(target),
                  ]),
                ].map((row) => row && <Evidence key={recordStableKey(row)} record={row} />)}
              </>
            ) : null}
          </div>
        </QuestionCard>
      </QuestionWorkspace>
    </QuestionPage>
  )
}
