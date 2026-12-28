import { ErrorState, PageSkeleton } from '@/components/archive/async-state'
import { useArchiveSnapshot } from '@/features/archive/archive-context'
import { ConnectionGame } from '@/features/games/connection-game'
import { buildGraph } from '@/features/games/graph'
import { archiveFacts } from '@/features/games/guess'
import { GuessGame } from '@/features/games/guess-game'
import { QuestionPage } from '@/features/quiz/workspace'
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
  if (!data || error)
    return (
      <QuestionPage title={GAME_TITLES[`/games/${game}`]}>
        {error ? <ErrorState onRetry={retry} retrying={refreshing} /> : <PageSkeleton rows={3} />}
      </QuestionPage>
    )
  return data.graph ? <ConnectionGame graph={data.graph} /> : <GuessGame pool={data.pool} />
}

export function PlayPage({ game }: { game: Game }) {
  const { full } = useArchiveSnapshot()
  const version = useDataVersion()
  return <Round key={`${game}:${full}:${version}`} game={game} full={full} />
}
