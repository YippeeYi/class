import { ArrowRight } from 'lucide-react'
export function Endpoints({ start, goal }: { start: string; goal: string }) {
  return (
    <span className="grid grid-cols-[1fr_auto_1fr] items-center gap-4 text-center">
      <span>
        <span className="block text-meta font-normal text-muted-foreground">起点</span>
        <strong className="text-section-title">{start}</strong>
      </span>
      <ArrowRight className="text-primary" aria-hidden="true" />
      <span>
        <span className="block text-meta font-normal text-muted-foreground">终点</span>
        <strong className="text-section-title text-primary">{goal}</strong>
      </span>
    </span>
  )
}
