import { ArrowRight, Plus } from 'lucide-react'
import { Fragment, useState } from 'react'
import { EmptyState } from '@/components/archive/async-state'
import { SectionHeading } from '@/components/archive/page-heading'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { useFilteredText } from '@/features/preferences/content-preferences'
import { recordStableKey } from '@/lib/record-identity'
import type { RecordItem } from '@/types/domain'
import { insertEvent, maskedText, timelineRound } from './chronology'
import { Board, Evidence, Excerpt, Feedback, NextRound } from './shared'

function start(records: RecordItem[], full: boolean) {
  const [first, ...queue] = timelineRound(records, full)
  return { timeline: first ? [first] : [], queue, score: 0, streak: 0, best: 0 }
}

export function OrderGame({ records, full }: { records: RecordItem[]; full: boolean }) {
  const [round, setRound] = useState(() => start(records, full))
  const [answer, setAnswer] = useState<{ record: RecordItem; correct: boolean }>()
  const { timeline, queue, score, streak, best } = round
  const current = queue[0]
  const total = timeline.length + queue.length
  const prompt = useFilteredText(current ? maskedText(current) : '')
  if (total < 2)
    return <EmptyState title="还不能开始时序挑战" description="需要至少两则事件日期完整的记录。" />
  const choose = (position: number) => {
    if (!current || answer) return
    const placed = insertEvent(timeline, current, position)
    const run = placed.correct ? streak + 1 : 0
    setAnswer({ record: current, correct: placed.correct })
    setRound({
      timeline: placed.timeline,
      queue: queue.slice(1),
      score: score + Number(placed.correct),
      streak: run,
      best: Math.max(best, run),
    })
    window.scrollTo({ top: 0, behavior: 'instant' })
  }
  const slot = (i: number) => {
    if (answer || !current) return null
    const before = timeline[i - 1]?.date
    const after = timeline[i]?.date
    const label =
      before && after
        ? `在 ${before} 和 ${after} 之间`
        : before
          ? `排在 ${before} 之后`
          : `排在 ${after} 之前`
    return (
      <Button
        variant="outline"
        className="min-h-11 w-full border-dashed text-primary"
        aria-label={`位置 ${i + 1}，${label}`}
        onClick={() => choose(i)}
      >
        <Plus />
        {i === 0 ? '放在最前' : i === timeline.length ? '放在最后' : '插入这里'}
      </Button>
    )
  }
  return (
    <>
      <Board label="时序挑战" score={`答对 ${score} / ${total - 1}`}>
        {answer ? (
          <Feedback key={timeline.length} correct={answer.correct}>
            {answer.correct ? '顺序正确！' : '顺序有误，已归位。'} 事件日期为 {answer.record.date}。
          </Feedback>
        ) : (
          <>
            <p className="text-meta font-medium text-primary">
              第 {timeline.length} / {total - 1} 题　这则记录发生在何时？
            </p>
            <ScrollArea
              aria-label="待排序记录"
              className="[&_[data-slot=scroll-area-viewport]]:max-h-[29dvh] font-book text-reading whitespace-pre-wrap"
            >
              {prompt}
            </ScrollArea>
            <p className="text-meta text-muted-foreground">
              选择时间线上的插入位置。同一天的记录可以互换。
            </p>
          </>
        )}
        {answer && current && (
          <Button className="h-11" onClick={() => setAnswer(undefined)}>
            下一则
            <ArrowRight />
          </Button>
        )}
        {!current && (
          <>
            <strong className="text-data">本轮结束 · 最长连续答对 {best} 次</strong>
            <NextRound
              onClick={() => {
                setRound(start(records, full))
                setAnswer(undefined)
              }}
            />
          </>
        )}
      </Board>
      <SectionHeading>
        {current ? '时间线' : '完整时间线'} · {timeline.length} 则
      </SectionHeading>
      <div className="grid min-w-0 gap-2">
        {slot(0)}
        {timeline.map((item, i) => (
          <Fragment key={recordStableKey(item)}>
            <div
              className={`relative ml-2 min-w-0 border-l-2 px-4 py-2 before:absolute before:top-6 before:-left-1.5 before:size-2.5 before:rounded-full before:bg-primary ${item === answer?.record ? 'border-primary bg-primary/5' : 'border-border'}`}
            >
              <Evidence
                key={item === answer?.record ? 'reveal' : 'read'}
                record={item}
                expanded={item === answer?.record}
              />
              {item !== answer?.record && <Excerpt record={item} />}
            </div>
            {slot(i + 1)}
          </Fragment>
        ))}
      </div>
    </>
  )
}
