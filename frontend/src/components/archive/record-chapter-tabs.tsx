import { BookOpen, Send } from 'lucide-react'

import { SegmentedTabsList } from '@/components/archive/segmented-tabs'
import { Tabs } from '@/components/ui/tabs'
import { recordChapter } from '@/lib/record-stream'

const chapters = [
  { value: 'all', label: '全部篇章' },
  { value: 'main', label: '正篇', icon: BookOpen },
  { value: 'continuation', label: '续篇', icon: Send },
] as const

export function RecordChapterTabs({
  value,
  onValueChange,
}: {
  value?: string
  onValueChange: (chapter: ReturnType<typeof recordChapter>) => void
}) {
  return (
    <Tabs value={value || 'all'} onValueChange={(next) => onValueChange(recordChapter(next))}>
      <SegmentedTabsList
        value={value || 'all'}
        items={chapters}
        ariaLabel="篇章"
        className="w-full"
        triggerClassName="min-h-8.5 px-2"
      />
    </Tabs>
  )
}
