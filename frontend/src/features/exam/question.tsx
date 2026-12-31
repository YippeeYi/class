import { ArrowRight, X } from 'lucide-react'
import {
  type DragEvent,
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { QuizMarkupContent } from '@/components/archive/markup-content'
import { SectionHeading } from '@/components/archive/page-heading'
import { PersonPicker } from '@/components/archive/person-picker'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { Endpoints } from '@/features/games/endpoints'
import { comparisonLayout, Trail } from '@/features/games/shared'
import { useFilteredText } from '@/features/preferences/content-preferences'
import { QuestionOption } from '@/features/quiz/workspace'
import { connectionPreview, previewSlice } from '@/lib/markup'
import { type Answer, type Question, type Result, slots } from './model'

function options(people: { id: string; name: string }[]) {
  return [...people.map((p) => ({ value: p.id, label: p.name })), { value: '', label: '清空选择' }]
}

function Text({ text }: { text: string }) {
  return (
    <span className="wrap-anywhere font-book text-reading whitespace-pre-wrap">
      {useFilteredText(text)}
    </span>
  )
}

type Assignment = Extract<Question, { type: 'links' | 'pair' }>
type Picked = { person: boolean; value: string; from?: number }

// Probe the actual desktop board after each viewport/slot change. A collapsed
// selector never determines whether the larger layout fits.
function useBoard(steps: number) {
  const root = useRef<HTMLDivElement>(null)
  const touch = navigator.maxTouchPoints > 0 || window.matchMedia('(pointer: coarse)').matches
  const [narrow, setNarrow] = useState(() => window.innerWidth < (touch ? 600 : 768))
  const [compact, setCompact] = useState(false)
  useLayoutEffect(() => {
    const media = window.matchMedia(touch ? '(max-width: 599px)' : '(max-width: 767px)')
    const resize = () => setNarrow(media.matches)
    media.addEventListener('change', resize)
    return () => media.removeEventListener('change', resize)
  }, [touch])
  useLayoutEffect(() => {
    const element = root.current
    const viewport = element?.closest<HTMLElement>('[data-slot=scroll-area-viewport]')
    if (!touch || !viewport || !element || narrow || !steps) return
    let width = viewport.clientWidth,
      height = viewport.clientHeight
    const check = () => {
      if (!element.isConnected) return
      if (width !== viewport.clientWidth || height !== viewport.clientHeight) {
        width = viewport.clientWidth
        height = viewport.clientHeight
        if (compact) {
          setCompact(false)
          return
        }
      }
      if (!compact && (viewport.scrollHeight > height + 1 || viewport.scrollWidth > width + 1))
        setCompact(true)
    }
    const observer = new ResizeObserver(check)
    observer.observe(viewport)
    observer.observe(element)
    check()
    return () => observer.disconnect()
  }, [touch, narrow, steps, compact])
  useLayoutEffect(() => {
    if (steps > 0 && !narrow) setCompact(false)
  }, [steps, narrow])
  return { root, mobile: narrow || compact }
}

function AssignmentQuestion({
  q,
  value,
  onChange,
}: {
  q: Assignment
  value: Answer
  onChange?: (a: Answer) => void
}) {
  const gesture = useRef<{ x: number; y: number; dragged: boolean } | null>(null)
  const [picked, pick] = useState<Picked>()
  const links = q.type === 'links'
  const people = links ? q.people.filter((p) => p.id !== q.start && p.id !== q.end) : q.people
  const ids = Array.isArray(value)
    ? value
    : Array<string>(links ? (q.steps ?? Math.min(3, q.maxSteps ?? 3)) * 2 - 1 : slots.length).fill(
        '',
      )
  const steps = (ids.length + 1) / 2
  const { root, mobile } = useBoard(steps)
  const desktop = !mobile && !!onChange
  function resize(delta: number) {
    pick(undefined)
    onChange?.(delta > 0 ? [...ids, '', ''] : ids.slice(0, -2))
  }
  const personAt = (i: number) => !links || i % 2 === 1
  const name = (id: string) => q.people.find((p) => p.id === id)?.name ?? ''
  const label = (i: number) =>
    links
      ? `第 ${Math.floor(i / 2) + 1} 步${personAt(i) ? '到达人物' : '共同记录'}`
      : `${slots[i]}对应人物`
  const recordName = (id: string) => `第 ${Number(id) + 1} 则`

  useEffect(() => {
    if (!desktop) pick(undefined)
  }, [desktop])

  function place(i: number, item: Picked) {
    if (item.person !== personAt(i)) return
    pick(undefined)
    if (item.from === i) return
    // Earlier papers allow the same record in several positions.
    const from =
      (item.person || (links && q.distinctRecords)) && item.value
        ? ids.findIndex((v, j) => personAt(j) === item.person && v === item.value)
        : item.from
    onChange?.(ids.map((v, j) => (j === i ? item.value : j === from ? (ids[i] ?? '') : v)))
  }
  function source(item: Picked) {
    const selected =
      picked?.person === item.person && picked.value === item.value && picked.from === item.from
    return {
      draggable: !!item.value,
      style: { touchAction: item.value ? 'none' : 'auto' },
      onPointerDown: (e: PointerEvent<HTMLButtonElement>) => {
        gesture.current = null
        if (e.pointerType === 'mouse' || !item.value || !e.isPrimary) return
        gesture.current = { x: e.clientX, y: e.clientY, dragged: false }
        if (!e.currentTarget.hasPointerCapture(e.pointerId) && e.isTrusted)
          e.currentTarget.setPointerCapture(e.pointerId)
      },
      onPointerMove: (e: PointerEvent<HTMLButtonElement>) => {
        const g = gesture.current
        if (g && !g.dragged && Math.hypot(g.x - e.clientX, g.y - e.clientY) > 6) {
          g.dragged = true
          pick(item)
        }
      },
      onClickCapture: (e: React.MouseEvent) => {
        if (e.detail && gesture.current?.dragged) e.stopPropagation()
        gesture.current = null
      },
      onPointerCancel: () => {
        // Native mouse dragstart also fires pointercancel. Only cancel a touch gesture here.
        if (!gesture.current) return
        gesture.current = null
        pick(undefined)
      },
      onPointerUp: (e: PointerEvent<HTMLButtonElement>) => {
        const g = gesture.current
        gesture.current = null
        if (!g?.dragged) return
        gesture.current = g
        const target = document
          .elementFromPoint(e.clientX, e.clientY)
          ?.closest<HTMLElement>('[data-drop]')
        if (target && root.current?.contains(target)) place(Number(target.dataset.drop), item)
        pick(undefined)
      },
      onKeyDown: cancel,
      'aria-pressed': selected,
      onDragStart: (event: DragEvent) => {
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('application/x-exam-option', '1')
        pick(item)
      },
      onDragEnd: () => pick(undefined),
      onClick: () => pick(selected ? undefined : item),
    }
  }
  function field(i: number) {
    const person = personAt(i)
    const id = ids[i] ?? ''
    const title = label(i)
    const placeholder = person ? (links ? '到达人物' : '选择人物') : '共同记录'
    const update = (v: string) => place(i, { person, value: v })
    if (mobile)
      return person ? (
        <PersonPicker
          label={title}
          placeholder={placeholder}
          value={id}
          people={options(people)}
          onChange={update}
        />
      ) : (
        links && (
          <Select value={id} onValueChange={(v) => update(v ?? '')}>
            <SelectTrigger aria-label={title} className="min-h-11 w-full min-w-0">
              {id ? recordName(id) : placeholder}
            </SelectTrigger>
            <SelectContent className="app-overlay" alignItemWithTrigger={false}>
              {q.records.map((r, j) => (
                <SelectItem className="min-h-11" key={r.number} value={String(j)}>
                  {recordName(String(j))}
                </SelectItem>
              ))}
              <SelectItem className="min-h-11" value="">
                清空选择
              </SelectItem>
            </SelectContent>
          </Select>
        )
      )
    const item = { person, value: id, from: i }
    const drag = source(item)
    const accepts = picked?.person === person
    return (
      <div className="relative inline-flex" data-drop={i}>
        <QuestionOption
          {...drag}
          data-paper="slot"
          aria-description={id ? (person ? name(id) : recordName(id)) : placeholder}
          onDragOver={(e) => {
            if (accepts) e.preventDefault()
          }}
          onDrop={(e) => {
            e.preventDefault()
            if (picked) place(i, picked)
          }}
          aria-label={title}
          data-ready={accepts || undefined}
          className="w-32 min-h-11 justify-center px-1 pr-8 data-ready:border-primary aria-pressed:cursor-grab"
          onClick={() => {
            if (picked) place(i, picked)
            else if (id) drag.onClick()
          }}
        >
          {id ? (person ? name(id) : recordName(id)) : placeholder}
        </QuestionOption>
        {id && (
          <Button
            variant="ghost"
            className="absolute inset-y-0 right-0 my-auto size-8"
            aria-label={`清空${title}`}
            onClick={() => update('')}
          >
            <X />
          </Button>
        )}
      </div>
    )
  }
  const names = desktop && (
    <fieldset aria-label="候选人物" className="flex flex-wrap gap-2">
      {people.map((p) => (
        <QuestionOption
          key={p.id}
          {...source({ person: true, value: p.id })}
          className="min-h-11 cursor-grab justify-center"
          disabled={ids.some((id, i) => personAt(i) && id === p.id)}
        >
          {p.name}
        </QuestionOption>
      ))}
    </fieldset>
  )
  function cancel(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      gesture.current = null
      pick(undefined)
    }
  }
  if (!links)
    return (
      <div ref={root} className="grid min-w-0 gap-4 [--quiz-type-accent:var(--primary)]">
        {onChange && (
          <p className="text-control">
            每人限用一次，改选时交换位置。答对 1、2、3 人分别得 3、6、10 分。
          </p>
        )}
        {names}
        {slots.map((slot, i) => (
          <div key={slot} className="flex items-center gap-3 border-t pt-3">
            <strong className="bg-primary px-2 text-section-title font-black text-primary-foreground self-start">
              {slot}
            </strong>
            <div className="grid min-w-0 flex-1 gap-2">
              {q.clues[i]?.map((c) => (
                <Text key={c} text={c} />
              ))}
              {mobile && onChange && field(i)}
            </div>
            {desktop && field(i)}
          </div>
        ))}
      </div>
    )
  return (
    <div ref={root} className="grid min-w-0 gap-4 [--quiz-type-accent:var(--primary)]">
      <SectionHeading className="quiz-question-prompt text-foreground">
        <Endpoints start={name(q.start)} goal={name(q.end)} />
      </SectionHeading>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 flex-1 basis-72 text-meta text-muted-foreground">
          {q.steps ? (
            <>共 {q.steps} 步。人物不可重复，所有连线有效得满分。</>
          ) : (
            `最多 ${q.maxSteps} 步，人物${q.distinctRecords ? '和记录' : ''}不可重复。最短路径得满分，每多一步扣 2 分，最低 2 分。无效路径不得分。`
          )}
        </p>
        {q.maxSteps && onChange && (
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              className="size-11"
              aria-label="减少一步"
              disabled={steps === (q.minSteps ?? 1)}
              onClick={() => resize(-1)}
            >
              −
            </Button>
            <span className="text-control tabular-nums" aria-live="polite">
              {steps} 步
            </span>
            <Button
              variant="outline"
              className="size-11"
              aria-label="增加一步"
              disabled={steps === q.maxSteps}
              onClick={() => resize(1)}
            >
              ＋
            </Button>
          </div>
        )}
      </div>
      {desktop && (
        <>
          <div className="flex flex-wrap items-center gap-2 border-y bg-card py-2 [@media(height>=40rem)]:sticky [@media(height>=40rem)]:top-0 z-10">
            <strong>{name(q.start)}</strong>
            {ids.map((_, i) => (
              <span key={label(i)} className="inline-flex items-center gap-2">
                <ArrowRight className="size-4 text-primary" />
                {field(i)}
              </span>
            ))}
            <strong className="inline-flex items-center gap-2 text-primary">
              <ArrowRight className="size-4" />
              {name(q.end)}
            </strong>
          </div>
          {names}
        </>
      )}
      <ol
        aria-label="共同记录"
        className={desktop ? 'grid gap-2 @min-[34rem]/question:grid-cols-2' : 'divide-y border-y'}
      >
        {q.records.map((record, i) => {
          const content = (
            <>
              <span className="block text-meta font-medium text-primary">
                {recordName(String(i))}　{record.date || '日期待考'}
              </span>
              <QuizMarkupContent content={record.preview ?? record.body} />
            </>
          )
          return (
            <li
              key={record.number}
              className={
                desktop
                  ? 'min-w-0'
                  : 'grid gap-1 py-2 @min-[34rem]/question:grid-cols-[10rem_1fr] @min-[34rem]/question:items-baseline'
              }
            >
              {desktop ? (
                <QuestionOption
                  {...source({ person: false, value: String(i) })}
                  className="h-full w-full cursor-grab flex-col items-start gap-1"
                >
                  {content}
                </QuestionOption>
              ) : (
                content
              )}
            </li>
          )
        })}
      </ol>
      {mobile && onChange && (
        <div className="grid gap-3">
          {Array.from({ length: steps }, (_, i) => (
            <div
              key={label(i * 2)}
              className="grid grid-cols-2 items-center gap-2 @min-[30rem]/question:grid-cols-[auto_minmax(0,1fr)_minmax(0,1fr)]"
            >
              <span className="col-span-2 text-control font-semibold @min-[30rem]/question:col-span-1">
                第 {i + 1} 步
              </span>
              {field(i * 2)}
              {i === steps - 1 ? (
                <strong className="text-center text-primary">{name(q.end)}</strong>
              ) : (
                field(i * 2 + 1)
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export function RouteReview({
  q,
  answer,
  result,
  index,
}: {
  q: Extract<Question, { type: 'links' }>
  answer: Answer
  result?: Result
  index: number
}) {
  const name = (id: string) => q.people.find((p) => p.id === id)?.name ?? '未填'
  const mine = result?.answers[index]
  const mark = result?.marks[index]
  const length = (path: Answer | undefined) => (Array.isArray(path) ? (path.length + 1) / 2 : 0)
  const invalid = result?.invalidSteps?.[index + 1]
  const trail = (path: Answer | undefined, title: string, failed?: number | null) => {
    if (!Array.isArray(path)) return <p>{title} · 未答</p>
    return (
      <Trail
        title={title}
        start={name(q.start)}
        steps={Array.from({ length: length(path) }, (_, i) => {
          const id = path[2 * i]
          const person = path[2 * i + 1] ?? q.end
          const row = id ? q.records[Number(id)] : undefined
          return {
            name: name(person),
            evidence: (
              <>
                <span className="text-meta text-primary">
                  第 {i + 1} 步 ·{' '}
                  {row ? `第 ${Number(id) + 1} 则　${row.date || '日期待考'}` : '记录未填'}
                </span>
                {row && (
                  <div className="font-book text-data">
                    <QuizMarkupContent
                      content={
                        row.preview ? previewSlice(row.preview) : connectionPreview(row.body)
                      }
                    />
                  </div>
                )}
                {failed === i + 1 && (
                  <p className="font-semibold text-destructive">
                    {!row || !person ? '此步缺项' : '首个无效连接'}
                  </p>
                )}
              </>
            ),
          }
        })}
      />
    )
  }
  return (
    <>
      <SectionHeading className="quiz-question-prompt">
        <Endpoints start={name(q.start)} goal={name(q.end)} />
      </SectionHeading>
      {result && (
        <p className="text-control">
          作答 {length(mine)} 步 ·{' '}
          {mark === q.points
            ? q.maxSteps
              ? '已走最短路径'
              : '连接有效'
            : mark
              ? `合法路径，多走 ${length(mine) - length(answer)} 步，扣 ${q.points - mark} 分`
              : '路径不完整或无效'}
        </p>
      )}
      <div className={comparisonLayout}>
        {result && trail(mine, '你的路径', invalid)}
        {trail(answer, q.maxSteps ? '参考最短路径' : '参考路径')}
      </div>
    </>
  )
}

export function ExamQuestion({
  q,
  answer,
  value,
  onChange,
}: {
  q: Question
  answer?: Answer
  value: Answer
  onChange?: (a: Answer) => void
}) {
  if (q.type === 'links' || q.type === 'pair')
    return <AssignmentQuestion q={q} value={value} onChange={onChange} />
  if (q.type === 'guess')
    return (
      <>
        <SectionHeading className="quiz-question-prompt text-foreground">
          根据往事，找出方框中的同一位同学。
        </SectionHeading>
        {q.clues.map((text) => (
          <p className="border-l-2 border-primary/40 pl-3" key={text}>
            <Text text={text} />
          </p>
        ))}
        {onChange && (
          <PersonPicker
            label="选择同学"
            value={String(value || '')}
            people={q.people.map((p) => ({ value: p.id, label: p.name }))}
            onChange={onChange}
          />
        )}
      </>
    )
  return (
    <>
      <SectionHeading className="quiz-question-prompt text-foreground">{q.prompt}</SectionHeading>
      <blockquote className="quiz-question-source text-foreground/90">
        <QuizMarkupContent content={q.preview ?? q.body} />
      </blockquote>
      {q.type === 'fill' ? (
        onChange && (
          <Textarea
            rows={1}
            aria-label="填写答案"
            autoComplete="off"
            className="min-h-11 max-h-40 resize-none"
            maxLength={q.extended ? 8192 : 64}
            value={String(value ?? '')}
            onChange={(e) => onChange(e.target.value)}
          />
        )
      ) : (
        <div className="quiz-options grid gap-2">
          {q.options.map((option, i) => (
            <QuestionOption
              key={option}
              aria-pressed={value === String(i)}
              disabled={!onChange}
              className={
                !onChange
                  ? answer === String(i)
                    ? 'is-correct'
                    : value === String(i)
                      ? 'is-wrong'
                      : undefined
                  : undefined
              }
              onClick={() => onChange?.(String(i))}
            >
              <span className="quiz-option-label">{String.fromCharCode(65 + i)}</span>
              <Text text={option} />
            </QuestionOption>
          ))}
        </div>
      )}
    </>
  )
}
