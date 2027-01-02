import { ArrowRight } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { interactiveSurfaceVariants } from '@/components/archive/interaction'
import { PageHeading, SectionHeading } from '@/components/archive/page-heading'
import { Card } from '@/components/ui/card'
import { useAuth } from '@/features/auth/auth-context'
import { type Catalog, examRequest } from '@/features/exam/model'
import { dailyStatus, prefix } from '@/features/exam/progress'
import '@/features/quiz/quiz.css'
import { type GameEntry, gameGroups } from '@/lib/page-title'

const graphics = {
  paper: (
    <>
      <path d="M90 0H320V180H18Z" fill="var(--primary)" />
      <path d="M252 0H320V180H183ZM57 0H68L0 170V142Z" />
      <g transform="rotate(-12 173 90)">
        <path d="M91 22H265V225H91Z" />
        <path d="M80 12H254V220H80Z" fill="var(--card)" />
        <path d="M98 35H151" strokeWidth="10" stroke="currentColor" />
        <path
          d="M98 56H236M98 78H207M98 100H236M98 122H223M98 144H236M98 166H196"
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
      <path d="M9 13h22v22H9zM9 55h22v22H9zM14 60v12h12V60Z" />
      <path fill="var(--foreground)" d="M45 19h57v10H45zM45 61h44v10H45z" />
      <path d="M0 62l16 14 28-36" stroke="var(--poster-red)" strokeWidth="9" fill="none" />
    </>
  ),
  route: (
    <>
      <path d="M14 64L51 20l44 38" stroke="var(--foreground)" strokeWidth="6" fill="none" />
      <circle cx="14" cy="64" r="13" />
      <path d="M51 3 68 20 51 37 34 20Z" />
      <circle cx="95" cy="58" r="14" fill="var(--poster-red)" />
      <circle cx="95" cy="58" r="5" fill="var(--card)" />
    </>
  ),
  profile: (
    <>
      <circle cx="39" cy="26" r="21" />
      <path d="M2 83a36 32 0 0 1 72 0" />
      <path
        fill="var(--poster-red)"
        d="M65 25a21 20 0 1 1 34 16l-9 7v8H77V42l13-11a8 8 0 1 0-12-6ZM76 64h15v15H76Z"
      />
    </>
  ),
}

function DailyStatus() {
  const { token, clearAccess } = useAuth()
  const [status, setStatus] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    let timer: number | undefined
    let scope = ''
    let draftKey = ''
    const read = async () => {
      setStatus('')
      try {
        const catalog = await examRequest<Catalog>(
          token,
          clearAccess,
          'catalog',
          null,
          {},
          controller.signal,
        )
        const today = catalog.papers.find((p) => p.date === catalog.today)
        scope = await prefix(token)
        if (controller.signal.aborted || !catalog.today) return
        draftKey = today ? scope + today.id : ''
        const draft = draftKey && JSON.parse(localStorage.getItem(draftKey) ?? 'null')
        setStatus(
          dailyStatus(
            today,
            Array.isArray(draft?.answers) && draft.answers.length === today?.total,
          ),
        )
        const delay = Date.parse(catalog.releaseAt) - Date.now()
        if (delay > 0 && delay <= 86400000) timer = window.setTimeout(read, delay + 100)
      } catch {
        /* The catalog must never block the game links. */
      }
    }
    const changed = (e: StorageEvent) => {
      if (!scope || !e.key?.startsWith(scope)) return
      if (draftKey && e.key !== draftKey) return
      if (e.oldValue && e.newValue && !e.newValue.includes('"submitted"')) return
      window.clearTimeout(timer)
      setStatus('')
      timer = window.setTimeout(read, 500)
    }
    void read()
    window.addEventListener('storage', changed)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
      window.removeEventListener('storage', changed)
    }
  }, [token, clearAccess])
  return status ? <span className="ml-3 inline-block text-primary">今日 · {status}</span> : null
}

function GameCard({ entry }: { entry: GameEntry }) {
  const cover = entry.variant === 'featured'
  return (
    <Link
      data-stable-press=""
      to={entry.path}
      className={interactiveSurfaceVariants({ kind: 'card' })}
    >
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
                ? 'text-[clamp(2.25rem,7cqi,5rem)] font-black leading-tight tracking-tighter'
                : 'text-page-title font-black tracking-tight'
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
            {entry.path === '/games/exam' && <DailyStatus />}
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
