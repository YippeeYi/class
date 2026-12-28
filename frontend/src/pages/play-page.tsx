import { ErrorState, PageSkeleton } from '@/components/archive/async-state'
import { PageHeading } from '@/components/archive/page-heading'
import { useArchiveSnapshot } from '@/features/archive/archive-context'
import { ConnectionGame } from '@/features/games/connection-game'
import { buildGraph } from '@/features/games/graph'
import { archiveFacts } from '@/features/games/guess'
import { GuessGame } from '@/features/games/guess-game'
import { useAsyncData } from '@/hooks/use-async-data'
import { useDataVersion } from '@/hooks/use-data-version'
import { GAME_TITLES } from '@/lib/page-title'
import { loadPeople, loadRecordStreamData } from '@/services/data'

type Game = 'links' | 'guess'

function Round({ game, full }: { game: Game; full: boolean }) {
  const { data, error, retry, refreshing } = useAsyncData(async () => {
    const [{ records }, people] = await Promise.all([
      loadRecordStreamData(game === 'links' && full),
      loadPeople(),
    ])
    return game === 'links'
      ? { graph: buildGraph(records, people, full) }
      : { pool: archiveFacts(records, people) }
  }, [game, full])
  if (error) return <ErrorState onRetry={retry} retrying={refreshing} />
  if (!data) return <PageSkeleton rows={3} />
  return data.graph ? <ConnectionGame graph={data.graph} /> : <GuessGame pool={data.pool} />
}

export function PlayPage({ game }: { game: Game }) {
  const { full } = useArchiveSnapshot()
  const version = useDataVersion()
  return (
    <div className="quiz-question-card mx-auto grid max-w-3xl min-w-0 gap-4 wrap-anywhere">
      <PageHeading title={GAME_TITLES[`/games/${game}`]} />
      <Round key={`${game}:${full}:${version}`} game={game} full={full} />
    </div>
  )
}
