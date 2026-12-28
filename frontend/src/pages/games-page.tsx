import { ArrowRight, ClipboardPenLine, ListChecks, Route, ScanFace } from 'lucide-react'
import { Link } from 'react-router'
import { interactiveSurfaceVariants } from '@/components/archive/interaction'
import { PageHeading, SectionHeading } from '@/components/archive/page-heading'
import { Card } from '@/components/ui/card'
import { GAME_TITLES } from '@/lib/page-title'

const games = [
  ['/quiz', ListChecks],
  ['/games/links', Route],
  ['/games/guess', ScanFace],
  ['/games/exam', ClipboardPenLine],
] as const

export function GamesPage() {
  return (
    <div className="@container mx-auto max-w-5xl">
      <PageHeading title="游戏" />
      <div className="grid auto-rows-fr gap-4 @min-[38rem]:grid-cols-2">
        {games.map(([path, Icon]) => (
          <Link key={path} to={path} className={interactiveSurfaceVariants({ kind: 'card' })}>
            <Card className="h-full flex-row items-center gap-3 px-4 py-4 @min-[48rem]:py-6 @min-[56rem]:gap-4 @min-[56rem]:px-6">
              <Icon className="size-6 shrink-0 text-primary" aria-hidden="true" />
              <SectionHeading>{GAME_TITLES[path]}</SectionHeading>
              <ArrowRight className="ml-auto size-4 shrink-0 text-primary" aria-hidden="true" />
            </Card>
          </Link>
        ))}
      </div>
    </div>
  )
}
