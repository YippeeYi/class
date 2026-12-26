import { ArrowUpRight, CalendarRange, ListChecks, Route, ScanFace } from 'lucide-react'
import { Link } from 'react-router'
import { interactiveSurfaceVariants } from '@/components/archive/interaction'
import { PageHeading } from '@/components/archive/page-heading'
import { Card } from '@/components/ui/card'
import { GAME_TITLES } from '@/lib/page-title'

const games = [
  ['/quiz', ListChecks, '选择 · 填空 · 判断', '从原文里找出答案，看看那些细节还记得多少。'],
  ['/games/links', Route, '人物 · 记录 · 路径', '从起点人物出发，沿着共同出现的记录抵达终点。'],
  [
    '/games/guess',
    ScanFace,
    '线索 · 推理 · 六次机会',
    '谁藏在这段时光里？根据每次猜测的反馈缩小范围。',
  ],
  [
    '/games/order',
    CalendarRange,
    '事件 · 日期 · 最多十则',
    '给尚未标明日期的记录，在时间线上找个位置。',
  ],
] as const

function Motif({ index }: { index: number }) {
  return (
    <svg
      viewBox="0 0 144 88"
      className="w-20 shrink-0 text-primary sm:w-28"
      fill="none"
      stroke="currentColor"
      strokeWidth="4"
      aria-hidden="true"
    >
      {index === 0 ? (
        <>
          <path d="M8 16H33V40H8ZM8 54H33V78H8ZM51 29H134M51 66H110" />
          <path stroke="var(--seal)" strokeWidth="8" d="m11 21 11 10L46 5" />
        </>
      ) : index === 1 ? (
        <>
          <path d="M16 65 52 18 92 65 128 18" />
          {[16, 52, 92, 128].map((x, i) => (
            <circle
              key={x}
              cx={x}
              cy={i % 2 ? 18 : 65}
              r="10"
              fill={i === 3 ? 'var(--seal)' : 'var(--card)'}
            />
          ))}
        </>
      ) : index === 2 ? (
        <>
          <path d="M5 70Q24 28 45 70M99 70Q120 28 139 70" />
          <circle cx="25" cy="35" r="11" />
          <circle cx="119" cy="35" r="11" />
          <path d="M46 78Q72 23 98 78Z" fill="currentColor" />
          <circle cx="72" cy="25" r="17" stroke="var(--seal)" fill="var(--seal)" />
        </>
      ) : (
        <>
          <path d="M5 46H139M21 46V14H53V34H21M64 46V77H96V57H64" />
          <path d="M112 42V14H138V34H112" stroke="var(--seal)" />
          <circle cx="112" cy="46" r="6" fill="var(--seal)" stroke="none" />
        </>
      )}
    </svg>
  )
}

export function GamesPage() {
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeading title="游戏" showTitleInContent description="选一个玩法，重温档案里的故事。" />
      <div className="grid gap-4 md:grid-cols-2">
        {games.map(([path, Icon, meta, description], i) => (
          <Link key={path} to={path} className={interactiveSurfaceVariants({ kind: 'card' })}>
            <Card className="h-full gap-3 px-4 sm:gap-5 sm:p-6">
              <div className="flex items-center justify-between text-meta font-medium text-primary">
                <span className="flex items-center gap-2">
                  <Icon className="size-4" aria-hidden="true" />0{i + 1}　{meta}
                </span>
                <ArrowUpRight className="size-5" aria-hidden="true" />
              </div>
              <div className="flex items-center justify-between gap-3 border-t border-border/65 pt-3">
                <h2 className="text-section-title font-semibold sm:text-page-title">
                  {GAME_TITLES[path]}
                </h2>
                <Motif index={i} />
              </div>
              <p className="text-data text-muted-foreground">{description}</p>
            </Card>
          </Link>
        ))}
      </div>
    </div>
  )
}
