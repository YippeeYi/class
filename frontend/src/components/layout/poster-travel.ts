import { type MouseEvent, useLayoutEffect, useRef } from 'react'
import { useLocation, useNavigate, useNavigationType } from 'react-router'
import { isRecordJumpActive } from '@/lib/record-navigation'

const reduce = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches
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
  for (const part of ['.poster-hand', '.poster-hand span']) {
    const needle = art.querySelector<HTMLElement>(part)
    const copy = sheet.querySelector<HTMLElement>(part)
    if (needle && copy) {
      copy.style.animation = 'none'
      copy.style.transition = 'none'
      copy.style.transform = getComputedStyle(needle).transform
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
      [{ transform: 'translateX(0)' }, { transform: 'translateX(100%)' }],
      {
        duration: 320,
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
    if (t >= 1 || !rule.isConnected || reduce()) {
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
    frame = requestAnimationFrame(draw)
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
  const returning = useRef<HTMLElement | null>(null)

  useLayoutEffect(() => {
    cancel.current?.()
    cancel.current = undefined
    const from = previous.current
    previous.current = pathname
    const source = pending.current
    pending.current = undefined
    const curtain = returning.current
    returning.current = null
    const rule = document.querySelector<HTMLElement>('.poster-rule')
    if (curtain) {
      curtain.remove()
    }
    if (reduce()) return
    if (source && rule && from === '/') {
      cancel.current = openCover(source, rule)
    } else if (pathname === '/' && (from !== '/' || curtain)) {
      const cover = document.querySelector('.guide-cover')
      const panels = cover?.querySelectorAll('.poster-sheet, .poster-tools')
      const reveal = Array.from(panels ?? [], (panel) =>
        panel.animate(
          [
            { transform: curtain ? 'translateX(100vw)' : 'translateX(16px)' },
            { transform: 'translateX(0)' },
          ],
          { duration: curtain ? 320 : 200, easing: 'cubic-bezier(.2,.5,.33,1)' },
        ),
      )
      cancel.current = () => {
        for (const motion of reveal) motion.cancel()
      }
    } else if (from !== pathname && !location.hash && !isRecordJumpActive()) {
      const section = document.getElementById('page-content')
      const back = action === 'POP' || (from === '/person' && pathname === '/people')
      const slide = section?.animate(
        [{ translate: back ? '16px 0' : '-16px 0' }, { translate: '0 0' }],
        { duration: 200, easing: 'cubic-bezier(.2,0,0,1)' },
      )
      cancel.current = () => slide?.cancel()
    }
  }, [pathname, location, action])

  useLayoutEffect(() => () => cancel.current?.(), [])

  return (event: MouseEvent) => {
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
    if (returning.current) return
    cancel.current?.()
    const curtain = document.createElement('div')
    curtain.className = 'poster-curtain'
    returning.current = curtain
    document.body.append(curtain)
    const close = curtain.animate(
      [{ transform: 'translateX(100%)' }, { transform: 'translateX(0)' }],
      { duration: 200, easing: 'cubic-bezier(.45,0,.7,.55)', fill: 'forwards' },
    )
    close.onfinish = () => navigate('/')
    cancel.current = () => {
      close.onfinish = null
      close.cancel()
      curtain.remove()
    }
  }
}
