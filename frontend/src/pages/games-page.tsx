import { ArrowRight, ClipboardPenLine, ListChecks, Route, ScanFace } from 'lucide-react'
import { Link } from 'react-router'
import { interactiveSurfaceVariants } from '@/components/archive/interaction'
import { PageHeading } from '@/components/archive/page-heading'
import { Card } from '@/components/ui/card'
import { GAME_TITLES } from '@/lib/page-title'

const games = [
  ['/quiz', ListChecks, '重温往事中的细节。'],
  ['/games/links', Route, '沿共同记录连接人物。'],
  ['/games/guess', ScanFace, '根据线索推理人物。'],
  ['/games/exam', ClipboardPenLine, '参加每日考试或好友挑战。'],
] as const

export function GamesPage() {
  return (
    <div className="@container mx-auto max-w-5xl">
      <PageHeading title="游戏" />
      <div className="grid auto-rows-fr gap-4 @min-[38rem]:grid-cols-2">
        {games.map(([path, Icon, description]) => (
          <Link key={path} to={path} className={interactiveSurfaceVariants({ kind: 'card' })}>
            <Card className="h-full flex-row items-center gap-3 px-4 py-6 @min-[48rem]:py-8 @min-[56rem]:gap-4 @min-[56rem]:px-6">
              <Icon className="size-6 shrink-0 text-primary" aria-hidden="true" />
              <div className="grid min-w-0 gap-2">
                <h2 className="text-section-title font-semibold">{GAME_TITLES[path]}</h2>
                <p className="text-control text-muted-foreground">{description}</p>
              </div>
              <ArrowRight className="ml-auto size-4 shrink-0 text-primary" aria-hidden="true" />
            </Card>
          </Link>
        ))}
      </div>
    </div>
  )
}
