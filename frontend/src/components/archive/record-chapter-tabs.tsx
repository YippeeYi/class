import { createLucideIcon } from 'lucide-react'

import { SegmentedTabsList } from '@/components/archive/segmented-tabs'
import { Tabs } from '@/components/ui/tabs'
import { recordChapter } from '@/lib/record-stream'

export const MainChapterIcon = createLucideIcon('MainChapter', [
  [
    'path',
    { key: 'arch', d: 'M0 18a12 12 0 0 1 24 0Z', stroke: 'none', fill: 'var(--foreground)' },
  ],
])
export const ContinuationChapterIcon = createLucideIcon('ContinuationChapter', [
  ['path', { key: 'leaf', d: 'M5 4h19l-5 16H0Z', stroke: 'none', fill: 'var(--poster-accent)' }],
])

const chapters = [
  { value: 'all', label: '全部篇章' },
  { value: 'main', label: '正篇', icon: MainChapterIcon },
  { value: 'continuation', label: '续篇', icon: ContinuationChapterIcon },
] as const

export function RecordChapterTabs({
  value,
  onValueChange,
}: {
  value?: string
  onValueChange: (chapter: ReturnType<typeof recordChapter>) => void
}) {
  return (
    <Tabs
      value={value || 'all'}
      data-chapter={value || 'all'}
      className="data-[chapter=main]:[--selection-ink:var(--foreground)] data-[chapter=continuation]:[--selection-ink:var(--poster-accent)]"
      onValueChange={(next) => onValueChange(recordChapter(next))}
    >
      <SegmentedTabsList
        value={value || 'all'}
        items={chapters}
        ariaLabel="篇章"
        className="w-full"
        triggerClassName="min-h-10 px-1 text-base"
      />
    </Tabs>
  )
}
