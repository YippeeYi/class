import { ErrorState, PageSkeleton } from '@/components/archive/async-state'
import { PageHeading } from '@/components/archive/page-heading'
import { useArchiveSnapshot } from '@/features/archive/archive-context'
import { ConnectionGame } from '@/features/games/connection-game'
import { buildGraph } from '@/features/games/graph'
import { GuessGame } from '@/features/games/guess-game'
import { OrderGame } from '@/features/games/order-game'
import { useAsyncData } from '@/hooks/use-async-data'
import { useDataVersion } from '@/hooks/use-data-version'
import { GAME_TITLES } from '@/lib/page-title'
import { loadPeople, loadRecordStreamData } from '@/services/data'

type Game = 'links' | 'guess' | 'order'

function Round({ game, full }: { game: Game; full: boolean }) {
  const { data, error, retry, refreshing } = useAsyncData(async () => {
    const [{ records }, people] = await Promise.all([
      loadRecordStreamData(full),
      game === 'order' ? [] : loadPeople(),
    ])
    return game === 'order' ? { records } : { graph: buildGraph(records, people, full) }
  }, [game, full])
  if (error) return <ErrorState onRetry={retry} retrying={refreshing} />
  if (!data) return <PageSkeleton rows={3} />
  if (data.records) return <OrderGame records={data.records} full={full} />
  return game === 'links' ? <ConnectionGame graph={data.graph} /> : <GuessGame graph={data.graph} />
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
