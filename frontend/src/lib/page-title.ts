import { normalizeAppPathname } from '@/lib/app-route'

export const SITE_TITLE = '编日史'
export const NAVIGATION_PAGE_NAMES = {
  '/': '编日史',
  '/guide': '导览',
  '/records': '记录',
  '/people': '人物',
  '/quotes': '名言',
  '/timeline': '统计',
  '/search': '搜索',
  '/games': '游戏',
  '/materials': '资料',
  '/map': '地图',
  '/credits': '致谢',
} as const

export type PageName = (typeof NAVIGATION_PAGE_NAMES)[keyof typeof NAVIGATION_PAGE_NAMES]

export type GameEntry = {
  path: string
  name: string
  subtitle?: string
  variant: 'featured' | 'standard'
  art: 'paper' | 'choice' | 'route' | 'profile'
}

type GameGroup = {
  layout: 'banner' | 'grid'
  heading?: string
  entries: readonly [GameEntry, ...GameEntry[]]
}

const groups = [
  {
    layout: 'banner',
    entries: [
      {
        path: '/games/exam',
        name: '考试',
        variant: 'featured',
        art: 'paper',
        subtitle: '每日试卷 · 好友挑战',
      },
    ],
  },
  {
    layout: 'grid',
    heading: '自由游戏',
    entries: [
      { path: '/quiz', name: '答题', variant: 'standard', art: 'choice' },
      { path: '/games/links', name: '连线', variant: 'standard', art: 'route' },
      { path: '/games/guess', name: '猜人', variant: 'standard', art: 'profile' },
    ],
  },
] as const satisfies readonly GameGroup[]
export const gameGroups: readonly GameGroup[] = groups
type ListedGame = (typeof groups)[number]['entries'][number]
export const GAME_TITLES = Object.fromEntries(
  gameGroups.flatMap(({ entries }) => entries.map(({ path, name }) => [path, name])),
) as { [E in ListedGame as E['path']]: E['name'] }

type GameTitle = (typeof GAME_TITLES)[keyof typeof GAME_TITLES]
const ROUTE_PAGE_NAMES: Readonly<Record<string, PageName | GameTitle | '验证' | '错误' | 'QB'>> = {
  ...GAME_TITLES,
  ...NAVIGATION_PAGE_NAMES,
  '/backgrounds': NAVIGATION_PAGE_NAMES['/'],
  '/person': NAVIGATION_PAGE_NAMES['/people'],
  '/auth': '验证',
  '/qb': 'QB',
  '/404': '错误',
}

export function pageNameForPath(pathname: string) {
  return ROUTE_PAGE_NAMES[normalizeAppPathname(pathname)] || '错误'
}

export function formatRouteDocumentTitle(pathname: string) {
  void pathname
  return SITE_TITLE
}

export function formatDocumentTitle(pathname: string, personName = '') {
  void pathname
  void personName
  return SITE_TITLE
}
