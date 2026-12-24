import {
  ArrowRight,
  CalendarDays,
  ChevronDown,
  Eye,
  EyeOff,
  Lightbulb,
  ShieldAlert,
  Shuffle,
} from 'lucide-react'
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link, useNavigate } from 'react-router'

import { ErrorState } from '@/components/archive/async-state'
import { ChronicleWordmark } from '@/components/archive/chronicle-logo'
import { GuideInfo } from '@/components/archive/guide-panel'
import { interactiveSurfaceVariants } from '@/components/archive/interaction'
import { CoverNavigation } from '@/components/layout/app-shell'
import { Button } from '@/components/ui/button'
import { Item } from '@/components/ui/item'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { useArchive } from '@/features/archive/archive-context'
import { useContentPreferences } from '@/features/preferences/content-preferences'
import { usePosterPointer } from '@/hooks/use-poster-pointer'
import { stripMarkup } from '@/lib/markup'
import { filterProfanity } from '@/lib/profanity'
import { recordAnchorId } from '@/lib/record-identity'
import { prepareRecordJump } from '@/lib/record-navigation'
import { preloadRoute } from '@/lib/route-preload'
import { hasAdminAccess } from '@/services/data'
import '@/styles/home.css'

const HistoryMarkup = lazy(() =>
  import('@/components/archive/markup-content').then(({ MarkupContent }) => ({
    default: MarkupContent,
  })),
)

const tips = ['图片均可点击查看大图。', '人名可点击跳转至个人界面。', '看看注释吧！']

const chapters = [
  { chapter: 'main', title: '正篇' },
  { chapter: 'continuation', title: '续篇' },
]

export function PosterSheet({ onEnter }: { onEnter?: () => void }) {
  const { ornament, events } = usePosterPointer<HTMLDivElement>()
  return (
    <>
      <div className="poster-sheet" {...events}>
        <div className="guide-masthead" ref={ornament}>
          <div className="poster-dial" aria-hidden="true" />
          <h1 className="guide-brand" data-guide-logo>
            <ChronicleWordmark />
          </h1>
          <div className="poster-hand" aria-hidden="true">
            <span />
          </div>
        </div>
        <div className="poster-dots" aria-hidden="true" />
        <div className="poster-steps" aria-hidden="true" />
        {chapters.map(({ chapter, title }) => (
          <Link
            key={chapter}
            className="poster-gate"
            data-chapter={chapter}
            to={`/records?chapter=${chapter}`}
            onPointerDown={() => void preloadRoute('/records')}
            onPointerEnter={() => void preloadRoute('/records')}
            onFocus={() => void preloadRoute('/records')}
          >
            <span className="poster-caption">
              {title}
              <span className="poster-arrowbox" aria-hidden="true">
                <span className="ink-arrow" />
              </span>
            </span>
          </Link>
        ))}
        <Button
          type="button"
          variant="ghost"
          className="guide-scroll-hint"
          aria-label="向下滚动查看内容"
          onClick={onEnter}
        >
          <ChevronDown aria-hidden="true" />
        </Button>
      </div>
      <CoverNavigation active={Boolean(onEnter)} />
    </>
  )
}

type HomePhase = 'cover' | 'entering' | 'guide'

export function HomePage({
  entered = false,
  setEntered,
}: {
  entered?: boolean
  setEntered?: (entered: boolean) => void
}) {
  const resource = useArchive()
  const { full, fullRequested, changeScope } = resource
  const navigate = useNavigate()
  const [tipIndex, setTipIndex] = useState(() => Math.floor(Math.random() * tips.length))
  const [tipSwitching, setTipSwitching] = useState(false)
  const [historyDraw] = useState(() => Math.random())
  const [historyRecordId, setHistoryRecordId] = useState<string | null>(null)
  const [phase, setPhase] = useState<HomePhase>(entered ? 'guide' : 'cover')
  const coverOpen = phase !== 'guide'
  const coverRef = useRef<HTMLElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const enterCoverRef = useRef(() => {})
  const { hideProfanity, setHideProfanity } = useContentPreferences()

  useEffect(() => {
    if (!entered) window.scrollTo({ top: 0, left: 0, behavior: 'auto' })
  }, [entered])

  useLayoutEffect(() => {
    if (!coverOpen) {
      if (!entered) {
        contentRef.current?.focus({ preventScroll: true })
        setEntered?.(true)
      }
      return
    }
    const cover = coverRef.current
    if (!cover) return
    const root = document.getElementById('root')
    const wasInert = root?.inert ?? false
    if (root) root.inert = true
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' })
    cover.focus({ preventScroll: true })

    let leaving = false
    let animation: Animation | undefined
    let distance = 0
    let lastWheelAt = 0
    let touchStart: { x: number; y: number } | undefined
    const enter = () => {
      if (leaving) return
      leaving = true
      setPhase('entering')
      cover.dataset.state = 'leaving'
      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      animation = cover.animate(
        reducedMotion
          ? [{ opacity: 1 }, { opacity: 0 }]
          : [{ transform: 'translateY(0)' }, { transform: 'translateY(-100%)' }],
        {
          id: 'guide-cover-exit',
          duration: reducedMotion ? 240 : 440,
          easing: 'cubic-bezier(0.65,0,0.22,1)',
          fill: 'forwards',
        },
      )
      const finish = () => {
        if (cover.isConnected) setPhase('guide')
      }
      animation.onfinish = finish
      animation.oncancel = finish
    }
    enterCoverRef.current = enter
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return
      event.preventDefault()
      if (leaving) return
      const now = performance.now()
      if (now - lastWheelAt > 200) distance = 0
      lastWheelAt = now
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? cover.clientHeight : 1
      distance = Math.max(0, distance + event.deltaY * unit)
      if (distance >= 64) enter()
    }
    const onTouchStart = (event: TouchEvent) => {
      const touch = event.touches.length === 1 ? event.touches[0] : undefined
      touchStart = touch ? { x: touch.clientX, y: touch.clientY } : undefined
    }
    const onTouchMove = (event: TouchEvent) => {
      if (!touchStart || event.touches.length !== 1) return
      event.preventDefault()
      if (leaving) return
      const touch = event.touches[0]
      if (!touch) return
      const vertical = touchStart.y - touch.clientY
      if (vertical >= 64 && vertical > Math.abs(touchStart.x - touch.clientX)) enter()
    }
    const onTouchEnd = () => {
      touchStart = undefined
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return
      if (event.target instanceof Element && !cover.contains(event.target)) return
      if (event.target !== cover && ['Enter', ' '].includes(event.key)) return
      if (['ArrowDown', 'PageDown', ' ', 'Enter', 'End'].includes(event.key)) {
        event.preventDefault()
        if (event.key === 'ArrowDown') {
          distance += 32
          if (distance >= 64) enter()
        } else enter()
      } else if (['ArrowUp', 'PageUp', 'Home'].includes(event.key)) {
        event.preventDefault()
        distance = 0
      } else if (event.key === 'Tab') {
        const buttons = cover.querySelectorAll<HTMLElement>('a[href], button:not(:disabled)')
        const first = buttons[0]
        const last = buttons[buttons.length - 1]
        if (event.target === cover || event.target === (event.shiftKey ? first : last)) {
          event.preventDefault()
          ;(event.shiftKey ? last : first)?.focus({ preventScroll: true })
        }
      }
    }
    cover.addEventListener('wheel', onWheel, { passive: false })
    cover.addEventListener('touchstart', onTouchStart, { passive: true })
    cover.addEventListener('touchmove', onTouchMove, { passive: false })
    cover.addEventListener('touchend', onTouchEnd)
    cover.addEventListener('touchcancel', onTouchEnd)
    cover.addEventListener('keydown', onKeyDown)
    return () => {
      animation?.cancel()
      enterCoverRef.current = () => {}
      cover.removeEventListener('wheel', onWheel)
      cover.removeEventListener('touchstart', onTouchStart)
      cover.removeEventListener('touchmove', onTouchMove)
      cover.removeEventListener('touchend', onTouchEnd)
      cover.removeEventListener('touchcancel', onTouchEnd)
      cover.removeEventListener('keydown', onKeyDown)
      if (root) root.inert = wasInert
    }
  }, [coverOpen, entered, setEntered])

  useEffect(() => {
    if (coverOpen || fullRequested) return
    let buffer = ''
    let active = true
    let unlocking = false
    const reset = () => {
      buffer = ''
    }
    const listener = async (event: KeyboardEvent) => {
      if (event.key === 'Shift') return
      if (
        event.isComposing ||
        event.repeat ||
        event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        !/^[a-z]$/i.test(event.key) ||
        event
          .composedPath()
          .some(
            (node) =>
              node instanceof HTMLElement &&
              (node.isContentEditable || node.matches('input,textarea,select,[role="textbox"]')),
          )
      ) {
        reset()
        return
      }
      const sequence = 'qibaishihuaxia'
      buffer = (buffer + event.key.toLowerCase()).slice(-sequence.length)
      if (buffer !== sequence) return
      reset()
      if (unlocking) return
      unlocking = true
      try {
        if ((await hasAdminAccess().catch(() => false)) && active) changeScope(true)
      } finally {
        unlocking = false
      }
    }
    window.addEventListener('keydown', listener)
    window.addEventListener('blur', reset)
    window.addEventListener('compositionstart', reset)
    return () => {
      active = false
      window.removeEventListener('keydown', listener)
      window.removeEventListener('blur', reset)
      window.removeEventListener('compositionstart', reset)
    }
  }, [coverOpen, fullRequested, changeScope])

  useEffect(() => {
    let switchTimer: number | undefined
    const timer = window.setInterval(() => {
      if (switchTimer !== undefined) return
      const changeTip = () => {
        setTipIndex((current) => {
          const next = Math.floor(Math.random() * (tips.length - 1))
          return next >= current ? next + 1 : next
        })
        setTipSwitching(false)
        switchTimer = undefined
      }
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        changeTip()
        return
      }
      setTipSwitching(true)
      switchTimer = window.setTimeout(changeTip, 120)
    }, 3600)
    return () => {
      window.clearInterval(timer)
      window.clearTimeout(switchTimer)
    }
  }, [])

  const archiveData = resource.data
  const edition = useMemo(() => {
    const now = new Date()
    const month = String(now.getMonth() + 1).padStart(2, '0')
    const day = String(now.getDate()).padStart(2, '0')
    const visible = archiveData?.records || []
    const today = `${month}-${day}`
    const matches = visible
      .filter((record) => record.date.slice(5) === today && /^\d{4}-\d{2}-\d{2}$/.test(record.date))
      .sort(
        (a, b) =>
          b.date.localeCompare(a.date) ||
          b.time.localeCompare(a.time) ||
          b.recordIndex - a.recordIndex,
      )
    const continuation = visible.filter((record) => record.chapter === 'continuation').length
    return {
      month,
      day,
      matches,
      visible,
      continuation,
    }
  }, [archiveData])
  const historyRecord =
    edition.matches.find((record) => recordAnchorId(record) === historyRecordId) ||
    edition.matches[Math.floor(historyDraw * edition.matches.length)]
  useEffect(() => {
    if (historyRecord) setHistoryRecordId(recordAnchorId(historyRecord))
  }, [historyRecord])
  const excerpt = historyRecord?.content.trim() || ''
  const preview = useMemo(
    () => filterProfanity(stripMarkup(excerpt), hideProfanity).replace(/\s+/g, ' ').trim(),
    [excerpt, hideProfanity],
  )

  const actionClassName = `guide-action ${interactiveSurfaceVariants({ kind: 'item' })}`
  const volumes = chapters.map((chapter) => {
    const main = chapter.chapter === 'main'
    const count = main ? edition.visible.length - edition.continuation : edition.continuation
    return { ...chapter, count: main || count ? `${count} 条` : '待续' }
  })
  const openRandomRecord = () => {
    const record = edition.visible[Math.floor(Math.random() * edition.visible.length)]
    if (!record) return
    prepareRecordJump(recordAnchorId(record))
    navigate('/records')
  }

  return (
    <div className="guide-home text-card-foreground">
      {coverOpen &&
        createPortal(
          <section
            ref={coverRef}
            className="guide-cover"
            tabIndex={-1}
            aria-label="编日史封面，选择篇章或向下滚动进入导览"
          >
            <PosterSheet onEnter={() => enterCoverRef.current()} />
          </section>,
          document.body,
        )}
      {phase !== 'cover' && (archiveData || resource.error) && (
        <div className="guide-body" ref={contentRef} tabIndex={-1}>
          <h1 className="sr-only">编日史</h1>
          <div className="guide-content">
            {resource.error && (
              <div className="col-span-full">
                <ErrorState
                  title="记录加载失败"
                  onRetry={resource.retry}
                  retrying={resource.retrying}
                />
              </div>
            )}
            {archiveData && !resource.error && (
              <nav aria-label="篇章入口" className="guide-chapters">
                {volumes.map(({ chapter, title, count }) => (
                  <Link
                    key={chapter}
                    className={`guide-volume ${interactiveSurfaceVariants({ kind: 'item' })}`}
                    to={`/records?chapter=${chapter}`}
                    data-volume={chapter}
                    aria-label={`${title} · ${count}`}
                  >
                    <span className="guide-volume-title font-heading">{title}</span>
                    <span className="guide-volume-count tabular-nums">
                      {count}
                      <ArrowRight className="size-4" aria-hidden="true" />
                    </span>
                  </Link>
                ))}
              </nav>
            )}
            <div className="guide-entries">
              {edition.matches.length > 0 && (
                <section className="guide-history" aria-labelledby="guide-history-title">
                  <Item className={`relative ${actionClassName}`} data-guide-panel="interactive">
                    <Link
                      className="absolute inset-0 z-1 rounded-md outline-none"
                      to={`/records?month=${edition.month}&day=${edition.day}`}
                      aria-labelledby="guide-history-title guide-history-date"
                    />
                    <span className="guide-action-heading" id="guide-history-title">
                      <CalendarDays className="size-4" aria-hidden="true" />
                      历史上的今天
                      <ArrowRight className="guide-action-arrow size-4" aria-hidden="true" />
                    </span>
                    <span
                      id="guide-history-date"
                      className="guide-calendar font-heading tabular-nums"
                    >
                      {edition.month}
                      <span> / </span>
                      {edition.day}
                    </span>
                    <span className="guide-history-excerpt">
                      {excerpt.includes('[[') ? (
                        <Suspense fallback={preview}>
                          <HistoryMarkup content={excerpt} interactionMode="preview" />
                        </Suspense>
                      ) : (
                        preview || '这一天留下了记录。'
                      )}
                    </span>
                  </Item>
                </section>
              )}
              {archiveData && !resource.error && edition.matches.length === 0 && (
                <section className="guide-history" aria-labelledby="guide-history-empty-title">
                  <Item className="guide-action guide-history-note" data-guide-panel="static">
                    <span className="guide-action-heading" id="guide-history-empty-title">
                      <CalendarDays className="size-4" aria-hidden="true" />
                      今日留白
                    </span>
                    <span className="guide-calendar font-heading tabular-nums">
                      {edition.month}
                      <span> / </span>
                      {edition.day}
                    </span>
                    <span className="guide-history-excerpt">今天的篇章，留给正在发生的故事。</span>
                  </Item>
                </section>
              )}
              <Item
                className={`${actionClassName} guide-setting`}
                data-guide-panel="interactive"
                render={<Label htmlFor="guide-hide-profanity" />}
              >
                <span className="guide-action-heading">
                  <EyeOff className="size-4" aria-hidden="true" />
                  隐藏脏话
                  <span className="guide-setting-status">
                    <span className="guide-setting-state" data-enabled={hideProfanity}>
                      {hideProfanity ? '已开启' : '已关闭'}
                    </span>
                    <Switch
                      id="guide-hide-profanity"
                      checked={hideProfanity}
                      onCheckedChange={setHideProfanity}
                      aria-label="隐藏所有记录中的脏话"
                      className="focus-visible:ring-0"
                    />
                  </span>
                </span>
                <span className="guide-action-description">在全部记录中以 *** 替代粗俗用语</span>
              </Item>
              <Item
                className={`${actionClassName} guide-random`}
                data-guide-panel="interactive"
                render={<button type="button" disabled={edition.visible.length === 0} />}
                onClick={openRandomRecord}
              >
                <span className="guide-action-heading">
                  <Shuffle className="size-4" aria-hidden="true" />
                  随机记录
                  <ArrowRight className="guide-action-arrow size-4" aria-hidden="true" />
                </span>
              </Item>
            </div>
            <div className="guide-notices">
              <aside className="guide-tip">
                <GuideInfo icon={Lightbulb} title="小提示">
                  <span
                    className="guide-tip-text block"
                    data-switching={tipSwitching || undefined}
                    aria-live="off"
                  >
                    {tips[tipIndex]}
                  </span>
                </GuideInfo>
              </aside>
              {full && (
                <aside className="guide-scope">
                  <div role="status">
                    <GuideInfo icon={Eye} title="已进入隐藏模式">
                      点击退出即可恢复普通模式。
                    </GuideInfo>
                  </div>
                  <Button
                    variant="outline"
                    className="min-h-10 shrink-0"
                    onClick={() => changeScope(false)}
                  >
                    退出
                  </Button>
                </aside>
              )}
            </div>
          </div>
          <footer className="guide-privacy" data-guide-info>
            <h2 id="guide-privacy-title">
              <ShieldAlert className="size-4" aria-hidden="true" />
              仅供班级内部查看
            </h2>
            <p>请尊重个人信息与共同记忆，不要外传。</p>
          </footer>
        </div>
      )}
    </div>
  )
}
