type RouteModuleLoader = () => Promise<unknown>

export const routeModuleLoaders = {
  auth: () => import('@/pages/auth-page'),
  credits: () => import('@/pages/credits-page'),
  materials: () => import('@/pages/materials-page'),
  qb: () => import('@/pages/qb-page'),
  map: () => import('@/pages/meal-map-page'),
  notFound: () => import('@/pages/not-found-page'),
  people: () => import('@/pages/people-page'),
  person: () => import('@/pages/person-page'),
  games: () => import('@/pages/games-page'),
  exam: () => import('@/pages/exam-page'),
  play: () => import('@/pages/play-page'),
  quiz: () => import('@/pages/quiz-page'),
  quotes: () => import('@/pages/quotes-page'),
  records: () => import('@/pages/records-page'),
  search: () => import('@/pages/search-page'),
  timeline: () => import('@/pages/timeline-page'),
} satisfies Record<string, RouteModuleLoader>

const loadersByPath = new Map<string, RouteModuleLoader>([
  ['/auth', routeModuleLoaders.auth],
  ['/credits', routeModuleLoaders.credits],
  ['/materials', routeModuleLoaders.materials],
  ['/map', routeModuleLoaders.map],
  ['/people', routeModuleLoaders.people],
  ['/person', routeModuleLoaders.person],
  ['/games', routeModuleLoaders.games],
  ['/quiz', routeModuleLoaders.quiz],
  ['/quotes', routeModuleLoaders.quotes],
  ['/records', routeModuleLoaders.records],
  ['/search', routeModuleLoaders.search],
  ['/timeline', routeModuleLoaders.timeline],
])

export function preloadRoute(pathname: string) {
  const normalized =
    pathname === '/' ? pathname : `/${pathname.split('/').filter(Boolean)[0] || ''}`
  return loadersByPath
    .get(normalized)?.()
    .catch(() => undefined)
}
