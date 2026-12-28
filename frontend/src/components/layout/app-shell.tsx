import {
  ArrowUpRight,
  BookOpenText,
  ChartColumn,
  Compass,
  ContactRound,
  Files,
  Gamepad2,
  Heart,
  LogOut,
  Map as MapIcon,
  Maximize2,
  Menu,
  Minimize2,
  Quote,
  Search,
} from 'lucide-react'
import {
  type CSSProperties,
  type ReactElement,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import { Link, Outlet, useLocation, useNavigationType } from 'react-router'
import { ChronicleLogo, ChronicleWordmark } from '@/components/archive/chronicle-logo'
import { PAGE_HEADER_ACTIONS_ID, PageHeaderProvider } from '@/components/layout/page-header'
import { usePosterTravel } from '@/components/layout/poster-travel'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarRail,
  SidebarSeparator,
  SidebarTrigger,
  useSidebar,
} from '@/components/ui/sidebar'
import { Spinner } from '@/components/ui/spinner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAuth } from '@/features/auth/auth-context'
import { usePosterPointer } from '@/hooks/use-poster-pointer'
import { normalizeAppPathname } from '@/lib/app-route'
import { GAME_TITLES, NAVIGATION_PAGE_NAMES, pageNameForPath } from '@/lib/page-title'
import { completeRecordJump, isRecordJumpActive } from '@/lib/record-navigation'
import { recordChapter } from '@/lib/record-stream'
import { preloadRoute } from '@/lib/route-preload'
import { cn } from '@/lib/utils'
import { revealSelectedItem } from '@/lib/viewport-scroll'
import { PosterMotion } from './poster-motion'
import '@/styles/press.css'

const navigation = [
  { to: '/guide', label: NAVIGATION_PAGE_NAMES['/guide'], icon: Compass, section: '纪事' },
  { to: '/records', label: NAVIGATION_PAGE_NAMES['/records'], icon: BookOpenText },
  { to: '/people', label: NAVIGATION_PAGE_NAMES['/people'], icon: ContactRound },
  { to: '/quotes', label: NAVIGATION_PAGE_NAMES['/quotes'], icon: Quote },
  {
    to: '/timeline',
    label: NAVIGATION_PAGE_NAMES['/timeline'],
    icon: ChartColumn,
    section: '探索',
  },
  { to: '/search', label: NAVIGATION_PAGE_NAMES['/search'], icon: Search },
  { to: '/games', label: NAVIGATION_PAGE_NAMES['/games'], icon: Gamepad2 },
  { to: '/materials', label: NAVIGATION_PAGE_NAMES['/materials'], icon: Files },
  { to: '/map', label: NAVIGATION_PAGE_NAMES['/map'], icon: MapIcon },
  { to: '/credits', label: NAVIGATION_PAGE_NAMES['/credits'], icon: Heart, section: '附页' },
]

const FULLSCREEN_STORAGE_KEY = 'classRecord:keepFullscreen'
const viewportLockedPaths = new Set([
  '/materials',
  '/quiz',
  '/games/links',
  '/games/guess',
  '/games/exam',
  '/map',
  '/qb',
])
const wideContentPaths = new Set(['/timeline'])

function navigationPath(pathname: string) {
  const normalized = normalizeAppPathname(pathname)
  // The sidebar under the cover becomes interactive only after entering the guide.
  if (normalized === '/') return '/guide'
  if (Object.hasOwn(GAME_TITLES, normalized)) return '/games'
  return normalized === '/person' ? '/people' : normalized
}

function isNavigationActive(activePath: string, destination: string) {
  return destination === '/'
    ? activePath === '/'
    : activePath === destination || activePath.startsWith(`${destination}/`)
}

function preloadNavigationTarget(pathname: string) {
  void preloadRoute(pathname)
}

export function CoverNavigation({ active }: { active: boolean }) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!active) return
    // While the archive is inert, its sidebar shortcut belongs to the cover directory.
    const toggleDirectory = (event: KeyboardEvent) => {
      if (event.key !== 'b' || !(event.ctrlKey || event.metaKey)) return
      event.preventDefault()
      event.stopPropagation()
      setOpen((current) => !current)
    }
    document.addEventListener('keydown', toggleDirectory)
    return () => document.removeEventListener('keydown', toggleDirectory)
  }, [active])

  return (
    <nav className="poster-tools" aria-label="封面导航">
      <Link
        to="/search"
        aria-label="搜索"
        onPointerDown={() => preloadNavigationTarget('/search')}
        onPointerEnter={() => preloadNavigationTarget('/search')}
        onFocus={() => preloadNavigationTarget('/search')}
      >
        <Search className="size-[60%] stroke-[2.75]" />
      </Link>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetTrigger render={<Button variant="ghost" size="icon" aria-label="目录" />}>
          <Menu className="size-[65%] stroke-[2.85]" />
        </SheetTrigger>
        <SheetContent className="poster-directory">
          <SheetTitle>目录</SheetTitle>
          <nav aria-label="档案目录">
            {navigation.map(({ to, label, icon: Icon }) => (
              <Link
                key={to}
                to={to}
                onPointerDown={() => preloadNavigationTarget(to)}
                onPointerEnter={() => preloadNavigationTarget(to)}
                onFocus={() => preloadNavigationTarget(to)}
              >
                <Icon aria-hidden="true" />
                {label}
                <ArrowUpRight className="ml-auto" aria-hidden="true" />
              </Link>
            ))}
          </nav>
        </SheetContent>
      </Sheet>
    </nav>
  )
}

function RouteScrollManager() {
  const location = useLocation()
  const navigationType = useNavigationType()
  const previous = useRef<{ pathname: string; search: string } | null>(null)

  useEffect(() => {
    if (!('scrollRestoration' in window.history)) return
    const previousMode = window.history.scrollRestoration
    window.history.scrollRestoration = 'manual'
    return () => {
      window.history.scrollRestoration = previousMode
    }
  }, [])

  useLayoutEffect(() => {
    const last = previous.current
    const isInitialRender = last === null
    const pathname = normalizeAppPathname(location.pathname)
    const changedPage = last?.pathname !== pathname
    const changedPerson = pathname === '/person' && last?.search !== location.search
    // Record links own their one clamped movement. Resetting here in the same
    // layout commit races the records page when its data is already cached and
    // produces the visible overshoot/rebound that normal route resets avoid.
    const recordJumpOwnsScroll = pathname === '/records' && isRecordJumpActive()
    if (pathname !== '/records' && isRecordJumpActive()) completeRecordJump()
    if (
      !recordJumpOwnsScroll &&
      (isInitialRender || (navigationType !== 'POP' && (changedPage || changedPerson)))
    ) {
      window.scrollTo({ top: 0, left: 0, behavior: 'auto' })
    }
    previous.current = { pathname, search: location.search }
  }, [location.pathname, location.search, navigationType])

  return null
}

function CloseMobileSidebar() {
  const { setOpenMobile } = useSidebar()
  useEffect(() => {
    setOpenMobile(false)
  }, [setOpenMobile])
  return null
}

function ArchiveNavigation() {
  const { state, isMobile } = useSidebar()
  const location = useLocation()
  const activePath = navigationPath(location.pathname)
  return (
    <SidebarMenu className="app-sidebar-navigation gap-1" aria-label="主要导航">
      {navigation.map(({ to, label, icon: Icon, section }, index) => {
        const isActive = isNavigationActive(activePath, to)
        const destination =
          normalizeAppPathname(location.pathname) === to
            ? {
                pathname: location.pathname,
                search: location.search,
                hash: location.hash,
              }
            : to

        return (
          <SidebarMenuItem
            key={to}
            ref={isActive ? revealSelectedItem : undefined}
            className={cn(section && index > 0 && 'mt-4')}
          >
            {section && (
              <SidebarGroupLabel className="px-3 tracking-[0.2em] text-sidebar-foreground/85 group-data-[collapsible=icon]:hidden">
                {section}
              </SidebarGroupLabel>
            )}
            <SidebarMenuButton
              isActive={isActive}
              tooltip={state === 'collapsed' && !isMobile ? label : undefined}
              aria-label={label}
              className="app-sidebar-navigation-item h-11 gap-3 rounded-lg px-3 text-data tracking-[0.08em] [&_svg]:size-[1.125rem] group-data-[collapsible=icon]:[&_svg]:size-4"
              onPointerDown={() => preloadNavigationTarget(to)}
              onPointerEnter={() => preloadNavigationTarget(to)}
              onFocus={() => preloadNavigationTarget(to)}
              render={<Link to={destination} aria-current={isActive ? 'page' : undefined} />}
            >
              <Icon />
              <span>{label}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        )
      })}
    </SidebarMenu>
  )
}

function AppSidebar({ onClearAccess }: { onClearAccess: () => Promise<void> }) {
  const { state, isMobile } = useSidebar()
  const compact = state === 'collapsed' && !isMobile
  const [clearing, setClearing] = useState(false)
  const clearAccess = async () => {
    if (clearing) return
    setClearing(true)
    try {
      await onClearAccess()
    } finally {
      setClearing(false)
    }
  }

  return (
    <Sidebar collapsible="icon" className="app-sidebar" role="navigation" aria-label="主要导航">
      <SidebarHeader className="px-4 pt-5 pb-3 group-data-[collapsible=icon]:px-2">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              size="lg"
              tooltip={compact ? '编日史' : undefined}
              aria-label="编日史"
              className="app-sidebar-imprint rounded-lg hover:bg-transparent"
              onPointerEnter={() => preloadNavigationTarget('/')}
              onFocus={() => preloadNavigationTarget('/')}
              render={<Link to="/" data-cover-return />}
            >
              <ChronicleLogo className="hidden size-8 group-data-[collapsible=icon]:block" />
              <ChronicleWordmark />
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      <SidebarContent
        data-selection-viewport=""
        className="group-data-[collapsible=icon]:overflow-y-auto"
      >
        <SidebarGroup className="px-4 group-data-[collapsible=icon]:px-2">
          <SidebarGroupContent>
            <ArchiveNavigation />
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter className="px-4 pb-4 group-data-[collapsible=icon]:px-2">
        <SidebarSeparator className="mx-0" />
        <SidebarMenu>
          <SidebarMenuItem>
            <AlertDialog>
              <AlertDialogTrigger
                render={
                  <SidebarMenuButton
                    tooltip={compact ? '移除访问权限' : undefined}
                    aria-label="移除访问权限"
                    className="h-11 gap-3 px-3 text-sidebar-foreground/90"
                  >
                    <LogOut />
                    <span>移除访问权限</span>
                  </SidebarMenuButton>
                }
              />
              <AlertDialogContent className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] overflow-y-auto">
                <AlertDialogHeader className="gap-3 p-1">
                  <AlertDialogTitle className="text-xl font-semibold">
                    移除本机访问权限？
                  </AlertDialogTitle>
                  <AlertDialogDescription className="leading-6">
                    这会清除本机保存的访问凭证、档案缓存和私有图片缓存；下次访问需要新的邀请码。
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel className="min-h-11 px-5" disabled={clearing}>
                    取消
                  </AlertDialogCancel>
                  <AlertDialogAction
                    variant="destructive"
                    className="min-h-11 px-5"
                    disabled={clearing}
                    aria-busy={clearing || undefined}
                    onClick={() => void clearAccess()}
                  >
                    {clearing && <Spinner />}
                    {clearing ? '正在移除…' : '移除并清理'}
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
      <SidebarRail aria-label="展开或收起侧栏" title="展开或收起侧栏" />
    </Sidebar>
  )
}

export function AppShell({ cover }: { cover: ReactElement }) {
  const { clearAccess } = useAuth()
  const location = useLocation()
  const pathname = normalizeAppPathname(location.pathname)
  const { onNavigate, returning, returnRef } = usePosterTravel(pathname)
  const { events, pointer } = usePosterPointer()
  const isViewportLocked = viewportLockedPaths.has(pathname)
  const isWideContent = wideContentPaths.has(pathname)
  const [fullscreen, setFullscreen] = useState(Boolean(document.fullscreenElement))
  const [fullscreenPending, setFullscreenPending] = useState(false)
  const [registeredTitle, setRegisteredTitle] = useState<{
    locationKey: string
    token: symbol
    title: string
  } | null>(null)
  // Only a person breadcrumb depends on a page-provided title. Static titles
  // should not force a second shell render just before the first paint.
  const isPersonPage = pathname === '/person'
  const titleLocationKey = isPersonPage ? `${location.pathname}${location.search}` : ''
  const registerTitle = useCallback(
    (title: string) => {
      if (!titleLocationKey) return () => {}
      const token = Symbol(title)
      setRegisteredTitle({ locationKey: titleLocationKey, token, title })
      return () => setRegisteredTitle((current) => (current?.token === token ? null : current))
    },
    [titleLocationKey],
  )
  const currentRegisteredTitle =
    registeredTitle?.locationKey === titleLocationKey ? registeredTitle.title : ''
  const sectionTitle = navigation.find((item) => item.to === navigationPath(location.pathname))
  const personName =
    isPersonPage && currentRegisteredTitle !== NAVIGATION_PAGE_NAMES['/people']
      ? currentRegisteredTitle
      : ''
  const gameTitle = Object.hasOwn(GAME_TITLES, pathname) ? pageNameForPath(pathname) : ''
  const detailTitle = personName || gameTitle
  const pageTitle = isPersonPage
    ? personName || NAVIGATION_PAGE_NAMES['/people']
    : sectionTitle?.label || pageNameForPath(location.pathname)

  useLayoutEffect(() => {
    const root = document.documentElement
    if (isViewportLocked) {
      root.dataset.viewportLocked = 'true'
      document.body.dataset.viewportLocked = 'true'
    } else {
      delete root.dataset.viewportLocked
      delete document.body.dataset.viewportLocked
    }
    return () => {
      delete root.dataset.viewportLocked
      delete document.body.dataset.viewportLocked
    }
  }, [isViewportLocked])

  useEffect(() => {
    const update = () => {
      const active = Boolean(document.fullscreenElement)
      setFullscreen(active)
      try {
        if (active) sessionStorage.setItem(FULLSCREEN_STORAGE_KEY, '1')
        else sessionStorage.removeItem(FULLSCREEN_STORAGE_KEY)
      } catch {
        // Fullscreen remains usable when storage is unavailable.
      }
    }
    const shouldRestore = () => {
      try {
        return sessionStorage.getItem(FULLSCREEN_STORAGE_KEY) === '1'
      } catch {
        return false
      }
    }
    const restore = (event?: PointerEvent) => {
      if (event?.target instanceof Element && event.target.closest('[data-fullscreen-toggle]'))
        return
      if (!shouldRestore() || document.fullscreenElement || !document.fullscreenEnabled) return
      void document.documentElement.requestFullscreen().catch(() => undefined)
    }
    const preserveBeforeExit = () => {
      if (!document.fullscreenElement) return
      try {
        sessionStorage.setItem(FULLSCREEN_STORAGE_KEY, '1')
      } catch {
        // Ignore storage failures during navigation.
      }
    }
    document.addEventListener('fullscreenchange', update)
    document.addEventListener('pointerdown', restore, { once: true, capture: true })
    window.addEventListener('pagehide', preserveBeforeExit)
    restore()
    return () => {
      document.removeEventListener('fullscreenchange', update)
      document.removeEventListener('pointerdown', restore, true)
      window.removeEventListener('pagehide', preserveBeforeExit)
    }
  }, [])

  const toggleFullscreen = async () => {
    if (fullscreenPending) return
    setFullscreenPending(true)
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else await document.documentElement.requestFullscreen()
    } catch {
      // Fullscreen may be blocked by browser or embedding policy.
    } finally {
      setFullscreenPending(false)
    }
  }

  return (
    <PageHeaderProvider registerTitle={registerTitle}>
      <TooltipProvider>
        <SidebarProvider
          {...events}
          onClickCapture={onNavigate}
          style={{ '--sidebar-width': 'clamp(12rem, 17vw, 15rem)' } as CSSProperties}
          className="min-w-0 max-w-full"
        >
          {returning &&
            createPortal(
              <div ref={returnRef} className="poster-return" aria-hidden="true">
                <div inert>{cover}</div>
              </div>,
              document.body,
            )}
          <RouteScrollManager />
          <CloseMobileSidebar key={location.key} />
          <a
            href="#page-content"
            className="sr-only fixed left-3 top-3 z-50 rounded-md bg-background px-3 py-2 text-sm font-medium shadow focus:not-sr-only"
          >
            跳到主要内容
          </a>
          <AppSidebar onClearAccess={clearAccess} />
          <SidebarInset
            className={cn(
              'app-main-surface min-w-0 max-w-full',
              isViewportLocked && 'h-svh min-h-0 overflow-hidden',
            )}
          >
            <PosterMotion
              pathname={gameTitle || pathname === '/games' ? '/quiz' : pathname}
              pointer={pointer}
            />
            <header
              className={cn(
                'app-topbar sticky top-0 z-30 flex h-16 shrink-0 items-center gap-2 px-4 lg:gap-3 lg:px-6',
                (isPersonPage || gameTitle) && 'max-[360px]:gap-1 max-[360px]:px-3',
              )}
            >
              <span
                className="poster-rule"
                aria-hidden="true"
                data-chapter={
                  pathname === '/records'
                    ? recordChapter(new URLSearchParams(location.search).get('chapter')) || 'all'
                    : undefined
                }
              >
                <span className="poster-track">
                  <span className="ink-arrow" />
                </span>
                {pathname === '/records' && (
                  <span className="poster-track">
                    <span className="ink-arrow" />
                  </span>
                )}
              </span>
              <SidebarTrigger className="size-10 shrink-0" aria-label="切换侧栏" title="切换侧栏" />
              <Breadcrumb className="min-w-0">
                <BreadcrumbList
                  className={cn(
                    'flex-nowrap gap-1.5 sm:gap-2',
                    (isPersonPage || gameTitle) && 'max-[360px]:gap-1',
                  )}
                >
                  <BreadcrumbItem className="shrink-0 md:hidden">
                    <BreadcrumbLink
                      render={<Link to="/" data-cover-return />}
                      aria-label="返回编日史封面"
                      title="返回封面"
                      className="poster-home-link"
                    >
                      <ChronicleWordmark />
                    </BreadcrumbLink>
                  </BreadcrumbItem>
                  <BreadcrumbSeparator className="shrink-0 text-muted-foreground/70" />
                  <BreadcrumbItem className={isPersonPage ? 'shrink-0' : 'min-w-0'}>
                    {detailTitle ? (
                      <BreadcrumbLink
                        render={<Link to={gameTitle ? '/games' : '/people'} />}
                        className="truncate text-sm font-medium sm:text-base"
                      >
                        {gameTitle ? '游戏' : NAVIGATION_PAGE_NAMES['/people']}
                      </BreadcrumbLink>
                    ) : (
                      <BreadcrumbPage className="truncate text-sm font-medium sm:text-base">
                        {pageTitle}
                      </BreadcrumbPage>
                    )}
                  </BreadcrumbItem>
                  {detailTitle && (
                    <>
                      <BreadcrumbSeparator className="shrink-0 text-muted-foreground/70" />
                      <BreadcrumbItem className="min-w-0">
                        <BreadcrumbPage className="truncate text-sm font-medium sm:text-base">
                          {detailTitle}
                        </BreadcrumbPage>
                      </BreadcrumbItem>
                    </>
                  )}
                </BreadcrumbList>
              </Breadcrumb>
              <div
                id={PAGE_HEADER_ACTIONS_ID}
                className="ml-auto flex min-h-10 flex-auto items-center justify-end gap-2 max-sm:empty:hidden"
              />
              {document.fullscreenEnabled && (
                <Button
                  className="size-10 shrink-0 max-sm:ml-auto"
                  data-fullscreen-toggle
                  variant="ghost"
                  size="icon-sm"
                  disabled={fullscreenPending}
                  aria-busy={fullscreenPending || undefined}
                  aria-pressed={fullscreen}
                  aria-label={fullscreen ? '退出全屏' : '进入全屏'}
                  title={fullscreen ? '退出全屏' : '进入全屏'}
                  onClick={() => void toggleFullscreen()}
                >
                  {fullscreenPending ? <Spinner /> : fullscreen ? <Minimize2 /> : <Maximize2 />}
                </Button>
              )}
            </header>
            <div
              id="page-content"
              tabIndex={-1}
              className={cn(
                'relative mx-auto w-full min-w-0 max-w-full px-3.5 sm:px-6 lg:px-9',
                isViewportLocked
                  ? 'h-[calc(100dvh-4rem)] min-h-0 max-w-[96rem] overflow-hidden py-4 sm:py-5 lg:py-6'
                  : 'min-h-[calc(100svh-4rem)] pt-4 pb-10 sm:pt-6 sm:pb-12 lg:pt-8',
                !isViewportLocked && (isWideContent ? 'max-w-[90rem]' : 'max-w-6xl'),
              )}
            >
              <Suspense
                fallback={
                  <div className="page-loading grid min-h-48 place-items-center text-sm text-muted-foreground">
                    <div className="flex items-center gap-3" role="status" aria-live="polite">
                      <Spinner className="size-5" />
                      正在打开档案…
                    </div>
                  </div>
                }
              >
                <Outlet />
              </Suspense>
            </div>
          </SidebarInset>
        </SidebarProvider>
      </TooltipProvider>
    </PageHeaderProvider>
  )
}
