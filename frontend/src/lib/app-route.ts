export function normalizeAppPathname(pathname: string) {
  if (pathname === '/') return pathname
  return pathname.replace(/\/+$/, '') || '/'
}

export const protectedPaths = new Set([
  '/',
  '/guide',
  '/records',
  '/people',
  '/person',
  '/quotes',
  '/timeline',
  '/search',
  '/games',
  '/games/links',
  '/games/guess',
  '/games/order',
  '/quiz',
  '/materials',
  '/map',
  '/qb',
  // Preserve the protected static entry for old bookmarks redirected to the cover.
  '/backgrounds',
  '/credits',
])
