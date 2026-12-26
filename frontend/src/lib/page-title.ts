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

export const GAME_TITLES = {
  '/quiz': '答题',
  '/games/links': '人物连线',
  '/games/guess': '同窗猜人',
  '/games/order': '时序挑战',
} as const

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
