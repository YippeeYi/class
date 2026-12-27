import { lazy, type ReactElement, Suspense, useCallback, useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Navigate, Outlet, Route, Routes, useLocation, useNavigationType } from 'react-router'
import { PageSkeleton } from '@/components/archive/async-state'
import { AppShell } from '@/components/layout/app-shell'
import { Spinner } from '@/components/ui/spinner'
import { ArchiveProvider, useArchive, useReadingPosition } from '@/features/archive/archive-context'
import { AccessChecking, AccessGate } from '@/features/auth/access-gate'
import { useAuth } from '@/features/auth/auth-context'
import { DataUpdateMonitor } from '@/features/data/data-update-monitor'
import { ContentPreferenceProvider } from '@/features/preferences/content-preferences'
import { DocumentTitleProvider } from '@/hooks/use-document-title'
import { normalizeAppPathname, protectedPaths } from '@/lib/app-route'
import { routeModuleLoaders } from '@/lib/route-preload'
import { HomePage, PosterSheet } from '@/pages/home-page'

const AuthPage = lazy(() =>
  routeModuleLoaders.auth().then((module) => ({ default: module.AuthPage })),
)
const CreditsPage = lazy(() =>
  routeModuleLoaders.credits().then((module) => ({ default: module.CreditsPage })),
)
const MaterialsPage = lazy(() =>
  routeModuleLoaders.materials().then((module) => ({ default: module.MaterialsPage })),
)
const MealMapPage = lazy(() =>
  routeModuleLoaders.map().then((module) => ({ default: module.MealMapPage })),
)
const QbPage = lazy(() => routeModuleLoaders.qb().then((module) => ({ default: module.QbPage })))
const NotFoundPage = lazy(() =>
  routeModuleLoaders.notFound().then((module) => ({ default: module.NotFoundPage })),
)
const PeoplePage = lazy(() =>
  routeModuleLoaders.people().then((module) => ({ default: module.PeoplePage })),
)
const PersonPage = lazy(() =>
  routeModuleLoaders.person().then((module) => ({ default: module.PersonPage })),
)
const GamesPage = lazy(() =>
  routeModuleLoaders.games().then((module) => ({ default: module.GamesPage })),
)
const ExamPage = lazy(() =>
  routeModuleLoaders.exam().then((module) => ({ default: module.ExamPage })),
)
const PlayPage = lazy(() =>
  routeModuleLoaders.play().then((module) => ({ default: module.PlayPage })),
)
const QuizPage = lazy(() =>
  routeModuleLoaders.quiz().then((module) => ({ default: module.QuizPage })),
)
const QuotesPage = lazy(() =>
  routeModuleLoaders.quotes().then((module) => ({ default: module.QuotesPage })),
)
const RecordsPage = lazy(() =>
  routeModuleLoaders.records().then((module) => ({ default: module.RecordsPage })),
)
const SearchPage = lazy(() =>
  routeModuleLoaders.search().then((module) => ({ default: module.SearchPage })),
)
const TimelinePage = lazy(() =>
  routeModuleLoaders.timeline().then((module) => ({ default: module.TimelinePage })),
)

export function App() {
  const location = useLocation()

  return (
    <DocumentTitleProvider
      pathname={location.pathname}
      locationKey={`${location.pathname}${location.search}`}
    >
      <ContentPreferenceProvider>
        <Suspense
          fallback={
            <div className="grid min-h-svh place-items-center text-sm text-muted-foreground">
              <div className="flex items-center gap-3" role="status">
                <Spinner className="size-5" />
                正在打开档案…
              </div>
            </div>
          }
        >
          <Routes>
            <Route path="/auth" element={<AuthPage />} />
            <Route path="/404" element={<NotFoundPage />} />
            <Route path="*" element={<AppEntry />} />
          </Routes>
        </Suspense>
      </ContentPreferenceProvider>
    </DocumentTitleProvider>
  )
}

function AppEntry(): ReactElement {
  const location = useLocation()
  const pathname = normalizeAppPathname(location.pathname)
  return protectedPaths.has(pathname) ? <ProtectedApp /> : <NotFoundPage />
}

function ProtectedApp(): ReactElement {
  const { token } = useAuth()
  return (
    <AccessGate>
      <DataUpdateMonitor />
      <ArchiveRoutes key={token} />
    </AccessGate>
  )
}

function ArchiveRoutes() {
  // Only remember the cover for this visit. A background check is not a new visit.
  const { pathname, key } = useLocation()
  const [guideKey, setGuideKey] = useState<string | null>(null)
  const setEntered = useCallback((entered: boolean) => setGuideKey(entered ? key : null), [key])
  useLayoutEffect(() => {
    if (normalizeAppPathname(pathname) !== '/') setGuideKey(null)
  }, [pathname])
  return (
    <Routes>
      <Route path="backgrounds" element={<Navigate replace to="/" />} />
      <Route element={<AppShell cover={<PosterSheet />} />}>
        <Route
          element={
            <ArchiveProvider>
              <Outlet />
            </ArchiveProvider>
          }
        >
          <Route
            index
            element={
              <HomeInitializationGate
                key={key}
                entered={guideKey === key}
                setEntered={setEntered}
              />
            }
          />
          <Route path="guide" element={<HomeInitializationGate entered />} />
          <Route path="records" element={<RecordsPage />} />
          <Route path="people" element={<PeoplePage />} />
          <Route path="person" element={<PersonPage />} />
          <Route path="quotes" element={<QuotesPage />} />
          <Route path="timeline" element={<TimelinePage />} />
          <Route path="search" element={<SearchPage />} />
          <Route path="games" element={<GamesPage />} />
          <Route path="games/links" element={<PlayPage game="links" />} />
          <Route path="games/exam" element={<ExamPage />} />
          <Route path="games/guess" element={<PlayPage game="guess" />} />
          <Route path="quiz" element={<QuizPage />} />
          <Route path="materials" element={<MaterialsPage />} />
          <Route path="map" element={<MealMapPage />} />
          <Route path="qb" element={<QbPage />} />
          <Route path="credits" element={<CreditsPage />} />
        </Route>
      </Route>
    </Routes>
  )
}

function HomeInitializationGate({
  entered,
  setEntered,
}: {
  entered: boolean
  setEntered?: (entered: boolean) => void
}): ReactElement {
  const archive = useArchive()
  const loading = !archive.data && !archive.error
  // Shell links push a new entry after access has already been checked. The
  // cover can take input while the guide fetches its data on a direct return.
  const initializing = useNavigationType() !== 'PUSH' && loading
  useReadingPosition(null, entered && !loading, () => undefined)
  // Keep the navigation behind the same full-screen gate as the cover.
  useLayoutEffect(() => {
    const root = document.getElementById('root')
    if (entered || !initializing || !root) return
    const inert = root.inert
    root.inert = true
    return () => {
      root.inert = inert
    }
  }, [entered, initializing])

  if (entered && loading) return <PageSkeleton />
  return initializing ? (
    createPortal(
      <div className="fixed inset-0 z-50">
        <AccessChecking />
      </div>,
      document.body,
    )
  ) : (
    <HomePage entered={entered} setEntered={setEntered} />
  )
}
