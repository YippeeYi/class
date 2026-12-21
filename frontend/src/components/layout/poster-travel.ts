import { type MouseEvent, useLayoutEffect, useRef, useState } from 'react'
import { useLocation, useNavigate, useNavigationType } from 'react-router'
import { hasPendingRecordChapter, isRecordJumpActive } from '@/lib/record-navigation'

const reduce = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches
const coverSlideDuration = 320

export function drawChapterRule(rule: HTMLElement, delay = 0) {
  if (reduce()) return
  // A tab press can interrupt the entrance before the cover has cleared.
  const arrows = rule.querySelectorAll<HTMLElement>('.poster-track .ink-arrow')
  const motions: Animation[] = []
  for (const arrow of arrows) {
    for (const motion of arrow.getAnimations()) {
      if (motion.id === 'record-chapter-rule') motion.cancel()
    }
    if (!arrow.getClientRects().length) continue
    // The track clips the shaft while the arrowhead keeps its full size.
    motions.push(
      arrow.animate([{ translate: 'calc(-100% + 0.94em)' }, { translate: '0' }], {
        id: 'record-chapter-rule',
        duration: 420,
        delay,
        fill: 'backwards',
        easing: 'cubic-bezier(.65,0,.22,1)',
      }),
    )
  }
  return () => {
    for (const motion of motions) motion.cancel()
  }
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t
const ease = (t: number) => {
  const p = Math.max(0, Math.min(1, t))
  return p * p * (3 - 2 * p)
}

function captureCover(link: HTMLElement) {
  const art = document.querySelector<HTMLElement>('.guide-cover .poster-sheet')
  if (!art) return
  // Only the public cover can outlive a route. Never retain record DOM or a page snapshot.
  const sheet = art.cloneNode(true) as HTMLElement
  sheet.inert = true
  sheet.setAttribute('aria-hidden', 'true')
  for (const part of ['.poster-dial', '.poster-hand', '.poster-hand span']) {
    const original = art.querySelector<HTMLElement>(part)
    const copy = sheet.querySelector<HTMLElement>(part)
    if (original && copy) {
      copy.style.animation = 'none'
      copy.style.transition = 'none'
      copy.style.transform = getComputedStyle(original).transform
    }
  }
  const arrow = link.querySelector<HTMLElement>('.ink-arrow')
  const origin = arrow && {
    chapter: link.dataset.chapter,
    start: arrow.getBoundingClientRect(),
    expansion: Math.max(5, (window.innerHeight * 1.42) / link.offsetHeight),
    size: Number.parseFloat(getComputedStyle(arrow).fontSize),
  }
  return { sheet, origin }
}

function openCover(source: NonNullable<ReturnType<typeof captureCover>>, rule: HTMLElement) {
  const { sheet, origin } = source
  const end = rule.getBoundingClientRect()
  const gate = sheet.querySelector<HTMLElement>(`[data-chapter="${origin?.chapter}"]`)
  const flight = document.createElement('div')
  flight.className = 'poster-flight'
  flight.setAttribute('aria-hidden', 'true')
  if (!origin || !gate || !end.width) {
    flight.append(sheet)
    document.body.append(flight)
    const slide = flight.animate(
      [{ transform: 'translateY(0)' }, { transform: 'translateY(-100%)' }],
      {
        duration: coverSlideDuration,
        easing: 'cubic-bezier(.65,0,.22,1)',
      },
    )
    slide.onfinish = () => flight.remove()
    return () => {
      slide.cancel()
      flight.remove()
    }
  }
  const { start, size, expansion } = origin
  const reverse = origin.chapter === 'continuation'
  const tail = reverse ? 'right' : 'left'
  const tip = reverse ? 'left' : 'right'
  const ink = document.createElement('span')
  ink.className = 'ink-arrow'
  ink.style.color = getComputedStyle(rule).color
  const chalk = document.createElement('span')
  chalk.className = 'ink-arrow'
  const finalSize = Number.parseFloat(getComputedStyle(rule).fontSize)
  gate.dataset.opening = 'true'
  sheet.append(chalk)
  flight.append(ink, sheet)
  document.body.append(flight)
  rule.style.visibility = 'hidden'
  let frame = 0
  const finish = () => {
    cancelAnimationFrame(frame)
    flight.remove()
    rule.style.removeProperty('visibility')
    window.removeEventListener('resize', finish)
  }

  // The tip and the trailing edge define one line. Both inks use exactly the
  // same endpoints as the diagonal edge passes over that line.
  const started = performance.now()
  const draw = (now: number) => {
    const t = (now - started) / 560
    if (!rule.isConnected || reduce()) {
      finish()
      return
    }
    const travel = ease(t)
    const lift = ease(t / 0.54)
    const x = mix(start[tail], end[tail], travel)
    const y = mix(start.bottom, end.top, ease(t / 0.59))
    const dx = Math.abs(mix(start[tip], end[tip], travel) - x)
    const dy = mix(start.top, end.top, lift) - y
    const transform = `translate(${x}px,${y}px) scaleX(${reverse ? -1 : 1}) rotate(${Math.atan2(dy, dx)}rad)`
    const width = `${Math.hypot(dx, dy)}px`
    const fontSize = `${mix(size, finalSize, ease(t / 0.81))}px`
    for (const arrow of [ink, chalk]) {
      Object.assign(arrow.style, { transform, width, fontSize })
    }
    const edge = ease((t - 0.24) / 0.76) * 116
    sheet.style.clipPath = reverse
      ? `polygon(0 0, ${116 - edge}% 0, ${100 - edge}% 100%, 0 100%)`
      : `polygon(${edge - 16}% 0, 100% 0, 100% 100%, ${edge}% 100%)`
    gate.style.transform = `scale(${1 + ease(t / 0.64) * expansion})`
    // Paint the exact endpoints once, even when a slow frame crossed the deadline.
    frame = requestAnimationFrame(t >= 1 ? finish : draw)
  }
  window.addEventListener('resize', finish)
  draw(started)
  return finish
}

export function usePosterTravel(pathname: string) {
  const navigate = useNavigate()
  const location = useLocation()
  const action = useNavigationType()
  const previous = useRef(pathname)
  const pending = useRef<ReturnType<typeof captureCover>>(undefined)
  const cancel = useRef<(() => void) | undefined>(undefined)
  const returnRef = useRef<HTMLDivElement>(null)
  const [returnKey, setReturnKey] = useState<string | null>(null)
  const returning = returnKey === location.key

  // Move the artwork over the current page, then hand off to the interactive
  // cover in one paint. No intermediate screen or copy of private content.
  useLayoutEffect(() => {
    if (returnKey === null) return
    const sheet = returnRef.current
    if (!sheet || !returning) {
      setReturnKey(null)
      return
    }
    const pull = sheet.animate(
      [{ transform: 'translateY(-100%)' }, { transform: 'translateY(0)' }],
      {
        id: 'poster-return',
        duration: 420,
        easing: 'cubic-bezier(.65,0,.22,1)',
        fill: 'both',
      },
    )
    pull.onfinish = () => navigate('/')
    return () => {
      pull.onfinish = null
      pull.cancel()
    }
  }, [returnKey, returning, navigate])

  useLayoutEffect(() => {
    const from = previous.current
    // A page may normalize its query string immediately after mounting.
    // That update must not interrupt its in-flight motion.
    if (from === pathname) return
    cancel.current?.()
    cancel.current = undefined
    previous.current = pathname
    const source = pending.current
    pending.current = undefined
    if (reduce() || pathname === '/') return
    const rule = document.querySelector<HTMLElement>('.poster-rule')
    const openingCover = source && rule && from === '/'
    const locating = location.hash || isRecordJumpActive()
    const stopRule =
      rule?.dataset.chapter === 'all' && !locating && !hasPendingRecordChapter()
        ? drawChapterRule(rule, openingCover ? coverSlideDuration : 0)
        : undefined
    if (openingCover) {
      const closeCover = openCover(source, rule)
      cancel.current = () => {
        stopRule?.()
        closeCover()
      }
    } else if (!locating) {
      const section = document.getElementById('page-content')
      const back = action === 'POP' || (from === '/person' && pathname === '/people')
      const slide = section?.animate(
        [{ translate: back ? '8px 0' : '-8px 0' }, { translate: '0 0' }],
        { id: 'page-entry', duration: 180, easing: 'cubic-bezier(.2,0,0,1)' },
      )
      cancel.current = () => {
        stopRule?.()
        if (slide?.playState === 'running') slide.cancel()
      }
    }
  }, [pathname, location.hash, action])

  useLayoutEffect(() => () => cancel.current?.(), [])

  const onNavigate = (event: MouseEvent) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey ||
      !(event.target instanceof Element) ||
      reduce()
    )
      return
    const gate = event.target.closest<HTMLElement>(
      '.poster-gate, .poster-tools a, .poster-directory a',
    )
    if (gate) {
      pending.current = captureCover(gate)
      return
    }
    if (!event.target.closest('[data-cover-return]')) return
    event.preventDefault()
    if (returning) return
    cancel.current?.()
    setReturnKey(location.key)
  }

  return { onNavigate, returning, returnRef }
}
