import { ArrowRight } from 'lucide-react'
import { Link } from 'react-router'
import { interactiveSurfaceVariants } from '@/components/archive/interaction'
import { PageHeading, SectionHeading } from '@/components/archive/page-heading'
import { Card } from '@/components/ui/card'
import { type GameEntry, gameGroups } from '@/lib/page-title'

const graphics = {
  paper: (
    <>
      <path d="M90 0H320V180H18Z" fill="var(--primary)" />
      <path d="M252 0H320V180H183ZM57 0H68L0 170V142Z" />
      <g transform="rotate(-12 173 90)">
        <path d="M91 22H265V225H91Z" />
        <path d="M80 12H254V220H80Z" fill="var(--card)" />
        <path d="M98 35H159" strokeWidth="10" stroke="currentColor" />
        <path
          d="M98 56H236M98 78H236M98 100H236M98 122H236M98 144H236M98 166H236"
          stroke="currentColor"
          strokeWidth="2"
        />
        <path
          d="M174 35l18 17 35-45M143 114l16 18 52-54"
          stroke="var(--poster-red)"
          fill="none"
          strokeWidth="10"
        />
      </g>
    </>
  ),
  choice: (
    <>
      <path d="M9 13h22v22H9zM9 55h22v22H9z" />
      <path fill="var(--foreground)" d="M45 19h57v10H45zM45 61h57v10H45z" />
      <path d="M0 62l16 14 28-36" stroke="var(--poster-red)" strokeWidth="9" fill="none" />
    </>
  ),
  route: (
    <>
      <path d="M14 64L51 20l44 38" stroke="var(--foreground)" strokeWidth="6" fill="none" />
      <circle cx="14" cy="64" r="13" />
      <circle cx="51" cy="20" r="13" />
      <circle cx="95" cy="58" r="13" fill="var(--poster-red)" />
    </>
  ),
  profile: (
    <>
      <circle cx="39" cy="26" r="21" />
      <path d="M2 83a37 32 0 0 1 74 0" />
      <path
        fill="var(--poster-red)"
        d="M65 25a21 20 0 1 1 34 16l-9 7v8H77V42l13-11a8 8 0 1 0-12-6ZM76 64h15v15H76Z"
      />
    </>
  ),
}

function GameCard({ entry }: { entry: GameEntry }) {
  const cover = entry.variant === 'featured'
  return (
    <Link to={entry.path} className={interactiveSurfaceVariants({ kind: 'card' })}>
      <Card
        className={
          cover
            ? 'relative justify-center gap-2 px-[5cqi] py-[clamp(2rem,6cqi,4rem)]'
            : 'relative h-full justify-center gap-2 p-5 pr-[46%]'
        }
      >
        <svg
          aria-hidden="true"
          className={
            cover
              ? 'pointer-events-none absolute inset-y-0 right-0 h-full w-[44%]'
              : 'pointer-events-none absolute right-[6%] top-1/2 w-[37%] max-w-32 -translate-y-1/2 -rotate-6 text-primary'
          }
          viewBox={cover ? '0 0 320 180' : '0 0 110 90'}
          preserveAspectRatio={cover ? 'xMidYMid slice' : 'xMinYMid meet'}
          fill="currentColor"
        >
          {graphics[entry.art]}
        </svg>
        <div className={cover ? 'flex grow items-center gap-3' : 'grid gap-5'}>
          <span
            className={
              cover
                ? 'text-[clamp(2.25rem,7cqi,5rem)] font-black leading-tight tracking-tighter -skew-x-10'
                : 'text-page-title font-black tracking-tight -skew-x-10'
            }
          >
            {entry.name}
          </span>
          <ArrowRight
            className={cover ? 'size-6 text-primary' : 'size-5 text-primary'}
            aria-hidden="true"
          />
        </div>
        {entry.subtitle && (
          <span className={cover ? 'max-w-1/2 text-control font-medium' : 'text-meta'}>
            {entry.subtitle}
          </span>
        )}
      </Card>
    </Link>
  )
}
export function GamesPage() {
  return (
    <div className="@container mx-auto grid max-w-5xl gap-8">
      <PageHeading title="游戏" />
      {gameGroups.map(({ heading, layout, entries }) => (
        <section key={entries[0].path}>
          {heading && (
            <SectionHeading className="mb-4 flex items-center gap-3 after:h-px after:flex-1 after:bg-border">
              {heading}
            </SectionHeading>
          )}
          <div
            className={
              layout === 'grid'
                ? 'grid auto-rows-fr gap-4 @min-[30rem]:grid-cols-2 @min-[50rem]:grid-cols-3'
                : 'grid gap-4'
            }
          >
            {entries.map((entry) => (
              <GameCard key={entry.path} entry={entry} />
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}
