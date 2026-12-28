import { SectionHeading } from '@/components/archive/page-heading'
import { PersonPicker } from '@/components/archive/person-picker'
import { Input } from '@/components/ui/input'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { useFilteredText } from '@/features/preferences/content-preferences'
import { QuestionOption } from '@/features/quiz/workspace'
import { type Answer, type Question, slots } from './model'

function Text({ text }: { text: string }) {
  return <span className="font-book text-reading whitespace-pre-wrap">{useFilteredText(text)}</span>
}

export function ExamQuestion({
  q,
  value,
  onChange,
}: {
  q: Question
  value: Answer
  onChange?: (a: Answer) => void
}) {
  if (q.type === 'links') {
    const name = (id: string) => q.people.find((p) => p.id === id)?.name
    const ids = Array.isArray(value) ? value : Array<string>(q.steps * 2 - 1).fill('')
    const update = (i: number, v: string) => onChange?.(ids.map((x, j) => (i === j ? v : x)))
    return (
      <>
        <SectionHeading className="quiz-question-prompt text-foreground">
          {name(q.start)} → {name(q.end)} · {q.steps} 步
        </SectionHeading>
        <p className="text-meta text-muted-foreground">
          逐步填写共同记录和中间人物。人物不可重复，所有连线有效得满分。
        </p>
        <ol className="divide-y">
          {q.records.map((record, i) => (
            <li key={record.number} className="py-2">
              <span className="block text-meta font-medium text-primary">
                第 {i + 1} 则　{record.date || '日期待考'}
              </span>
              <Text text={record.body} />
            </li>
          ))}
        </ol>
        {onChange && (
          <div className="grid gap-3">
            {Array.from({ length: q.steps }, (_, i) => i).map((i) => (
              <div
                key={`edge-${i + 1}`}
                className="grid grid-cols-[auto_1fr_1fr] items-center gap-2"
              >
                <span className="text-control">第 {i + 1} 步</span>
                <NativeSelect
                  className="w-full min-w-0 [&_select]:h-11"
                  aria-label={`第 ${i + 1} 步共同记录`}
                  value={ids[2 * i]}
                  onChange={(e) => update(2 * i, e.target.value)}
                >
                  <NativeSelectOption value="">共同记录</NativeSelectOption>
                  {q.records.map((r, j) => (
                    <NativeSelectOption key={r.number} value={j}>
                      第 {j + 1} 则
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
                {i === q.steps - 1 ? (
                  <strong className="text-center text-primary">{name(q.end)}</strong>
                ) : (
                  <NativeSelect
                    className="w-full min-w-0 [&_select]:h-11"
                    aria-label={`第 ${i + 1} 步到达人物`}
                    value={ids[2 * i + 1]}
                    onChange={(e) => update(2 * i + 1, e.target.value)}
                  >
                    <NativeSelectOption value="">到达人物</NativeSelectOption>
                    {q.people
                      .filter((p) => p.id !== q.start && p.id !== q.end)
                      .map((p) => (
                        <NativeSelectOption key={p.id} value={p.id}>
                          {p.name}
                        </NativeSelectOption>
                      ))}
                  </NativeSelect>
                )}
              </div>
            ))}
          </div>
        )}
      </>
    )
  }
  if (q.type === 'pair') {
    const ids = Array.isArray(value) ? value : ['', '', '']
    return (
      <>
        <p className="text-control">每位同学只能配对一次。改选已用的姓名会交换位置。</p>
        <p className="text-primary">{q.people.map((p) => p.name).join('　')}</p>
        {slots.map((slot, i) => (
          <div key={slot} className="grid grid-cols-[auto_1fr] gap-3 border-t pt-3">
            <strong className="text-section-title text-primary">{slot}</strong>
            <div className="grid min-w-0 gap-2">
              {q.clues[i]?.map((c) => (
                <Text key={c} text={c} />
              ))}
              {onChange && (
                <NativeSelect
                  aria-label={`${slot}对应人物`}
                  className="w-full min-w-0 [&_select]:h-11"
                  value={ids[i]}
                  onChange={(e) => {
                    const next = e.target.value
                    onChange(
                      ids.map((id, j) =>
                        i === j ? next : next && id === next ? (ids[i] ?? '') : id,
                      ),
                    )
                  }}
                >
                  <NativeSelectOption value="">选择同学</NativeSelectOption>
                  {q.people.map((p) => (
                    <NativeSelectOption key={p.id} value={p.id}>
                      {p.name}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              )}
            </div>
          </div>
        ))}
      </>
    )
  }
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
        <Text text={q.body} />
      </blockquote>
      {onChange &&
        (q.type === 'fill' ? (
          <Input
            aria-label="填写答案"
            autoComplete="off"
            className="min-h-11"
            maxLength={64}
            value={String(value ?? '')}
            onChange={(e) => onChange(e.target.value)}
          />
        ) : (
          <div className="quiz-options grid gap-2">
            {q.options.map((option, i) => (
              <QuestionOption
                key={option}
                aria-pressed={value === String(i)}
                onClick={() => onChange(String(i))}
              >
                <span className="quiz-option-label">{String.fromCharCode(65 + i)}</span>
                <Text text={option} />
              </QuestionOption>
            ))}
          </div>
        ))}
    </>
  )
}
