import { type RefObject, useLayoutEffect, useRef } from 'react'
import type { PosterPoint } from '@/hooks/use-poster-pointer'

// The same three pieces and registration dots persist across routes. Matching
// vertex counts allow interpolation from the currently visible outline.
type Piece = [string, number, number, number]
type Emblem = [Piece, Piece, Piece]
const emblems: Record<string, Emblem> = {
  '/guide': [
    ['14 98,20 68,35 43,59 26,90 20,90 34,53 50,32 98', 32, 75, 4],
    ['96 20,126 26,147 45,161 70,166 98,150 98,128 54,96 34', 135, 39, 4],
    ['67 110,75 99,112 65,145 41,129 60,96 103,87 110,81 110', 90, 99, 10],
  ],
  '/records': [
    ['14 41,44 37,78 32,152 21,149 31,146 36,28 42,18 42', 145, 30, 3],
    ['18 71,60 65,98 60,166 51,162 59,158 68,41 72,24 72', 153, 60, 8],
    ['12 103,44 98,89 92,144 82,142 93,136 100,44 103,25 103', 132, 93, 3],
  ],
  '/people': [
    ['11 101,15 86,23 77,37 73,51 77,59 86,63 101,37 101', 37, 55, 12],
    ['116 101,120 86,128 77,142 73,156 77,164 86,168 101,142 101', 142, 55, 12],
    ['53 101,56 82,70 68,89 62,108 68,122 82,125 101,89 101', 89, 38, 18],
  ],
  '/person': [
    ['10 104,12 92,20 81,32 76,45 81,53 92,55 104,32 104', 32, 61, 9],
    ['125 104,127 92,135 81,147 76,160 81,168 92,170 104,147 104', 147, 61, 9],
    ['40 104,47 84,61 70,90 62,119 70,133 84,140 104,90 104', 90, 34, 22],
  ],
  '/quotes': [
    ['11 101,47 99,89 96,164 91,162 95,159 100,42 103,18 103', 29, 101, 2],
    ['30 36,55 33,80 29,74 64,65 74,43 89,52 65,24 69', 155, 91, 7],
    ['100 29,124 26,151 22,145 57,134 67,112 82,121 58,94 62', 43, 100, 2],
  ],
  '/timeline': [
    ['16 100,22 74,26 55,45 55,60 55,54 78,49 100,33 100', 43, 42, 5],
    ['62 100,69 66,79 24,95 24,111 24,100 70,94 100,82 100', 94, 12, 6],
    ['108 100,112 83,117 66,132 66,151 66,147 83,142 100,126 100', 135, 54, 5],
  ],
  '/search': [
    ['24 95,39 63,68 45,125 13,130 20,85 51,54 71,30 101', 32, 93, 4],
    ['34 66,34 24,55 24,81 24,81 33,43 33,43 66,39 66', 88, 66, 11],
    ['93 108,93 99,131 99,131 66,140 66,140 108,113 108,102 108', 147, 47, 4],
  ],
  '/quiz': [
    ['94 28,109 44,126 63,143 81,130 81,111 81,94 81,94 50', 134, 33, 6],
    ['29 81,47 60,68 38,81 24,81 50,81 69,81 81,51 81', 40, 28, 5],
    ['16 107,28 92,63 92,153 92,149 99,141 107,84 107,49 107', 88, 87, 8],
  ],
  '/materials': [
    ['15 89,48 81,79 74,117 65,137 72,159 82,54 112,32 101', 39, 96, 2],
    ['24 65,57 57,91 49,123 41,143 51,161 61,62 89,42 76', 74, 70, 6],
    ['30 41,63 33,96 25,128 17,146 28,163 39,68 64,49 52', 70, 41, 6],
  ],
  '/map': [
    ['11 90,25 82,49 71,93 55,145 39,167 30,161 39,17 98', 24, 88, 5],
    ['40 108,54 88,82 54,87 57,99 70,77 85,56 101,44 109', 143, 80, 5],
    ['81 57,96 42,121 22,137 13,125 32,110 57,98 73,90 68', 90, 65, 9],
  ],
  '/qb': [
    ['38 92,42 68,48 42,93 42,130 42,125 73,120 92,76 92', 29, 95, 5],
    ['14 62,14 22,34 22,71 22,71 30,23 30,23 62,18 62', 94, 65, 12],
    ['107 110,107 102,155 102,155 67,164 67,164 110,132 110,114 110', 149, 31, 6],
  ],
  '/credits': [
    ['10 73,33 71,53 69,88 68,117 68,172 65,172 70,10 78', 34, 72, 10],
    ['56 101,69 94,89 92,108 89,123 85,119 92,91 103,61 106', 90, 70, 24],
    ['59 45,66 41,88 36,114 35,122 41,111 41,79 44,63 49', 146, 67, 10],
  ],
}

const clamp = (v: number) => Math.max(0, Math.min(1, v))
const patterns = ['poster-dotted', 'poster-rails']
const bandSpacing = 896
const bandWidth = 288
const stripePitch = patterns.length * bandSpacing
const dotPitch = 8
const markPaths = [
  { shape: 'ring', size: 17, x: 0.32, y: 0.23, vx: -7, vy: 5 },
  { shape: 'dot', size: 8, x: 0.86, y: 0.64, vx: 4, vy: -9 },
  { shape: 'diamond', size: 12, x: 0.57, y: 0.83, vx: -11, vy: -3 },
  { shape: 'dot', size: 5, x: 0.72, y: 0.12, vx: 8, vy: 6 },
  { shape: 'ring', size: 11, x: 0.94, y: 0.35, vx: -4, vy: 12 },
]

function travelRate(start: number, elapsed: number) {
  const peak = 2.6
  const t = elapsed / 0.16
  if (t < 1) return start + (peak - start) * t * t * (3 - 2 * t)
  const remaining = 1 - clamp((elapsed - 0.16) / 0.9)
  return 1 + (peak - 1) * remaining ** 2
}

function response(page: string, i: number, x: number, y: number, speed: number) {
  const near = clamp(1 - Math.hypot(x - 0.1, y - 0.87) * 1.25)
  switch (page) {
    case '/materials':
      return [(i - 1) * 9 * near, (1 - i) * 11 * near, (i - 1) * near * 4]
    case '/records':
      return [13 * clamp(1 - Math.abs(y - (i + 0.5) / 3) * 2.5) - 3, 2 * (y - 0.5)]
    case '/person':
    case '/people':
      return [
        (x - 0.5) * 4,
        -12 * clamp(1 - Math.abs(x - (i === 0 ? 0.16 : i === 1 ? 0.84 : 0.5)) * 2.3),
      ]
    case '/quotes':
      return [i === 0 ? 0 : (i === 1 ? -10 : 10) * speed, i ? -4 * speed : 0]
    case '/timeline':
      return [0, -9 * clamp(1 - Math.abs(x - (i + 0.5) / 3) * 3)]
    case '/qb':
    case '/search':
      return [i ? (x - 0.5) * 16 : 0, i ? (y - 0.5) * 13 : 0]
    case '/quiz':
      return [(i - 1) * speed * 5, i === 2 ? 4 * speed : 0]
    case '/credits':
      return [0, i === 1 ? -near * 3 : 0, Math.sin(Math.atan2(y - 0.87, x - 0.1) + 0.65) * 14]
    default:
      return [0, 0, (i === 2 ? 1 : 0.35) * Math.atan2(y - 0.87, Math.max(0.02, x - 0.1)) * 20]
  }
}

// Keep the contour in SVG user space like the dots. A CSS clip on a full-size
// rectangle can be rasterized at the previous viewBox scale during a sidebar resize.
function EmblemShape({ shape, fill }: { shape: string; fill: string }) {
  const ref = useRef<SVGPolygonElement>(null)
  useLayoutEffect(() => {
    const polygon = ref.current
    if (!polygon || polygon.getAttribute('points') === shape) return
    const from = polygon.getAttribute('points')
    if (!from || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      polygon.setAttribute('points', shape)
      return
    }
    // Keep the base points at the starting outline until the SVG timeline starts.
    const tween = document.createElementNS('http://www.w3.org/2000/svg', 'animate')
    tween.setAttribute('attributeName', 'points')
    tween.setAttribute('begin', 'indefinite')
    tween.setAttribute('dur', '0.45s')
    tween.setAttribute('fill', 'freeze')
    tween.setAttribute('calcMode', 'spline')
    tween.setAttribute('keyTimes', '0;1')
    tween.setAttribute('keySplines', '0.4 0 0.2 1')
    tween.setAttribute('from', from)
    tween.setAttribute('to', shape)
    polygon.append(tween)
    tween.beginElement()
    return () => {
      const points = polygon.animatedPoints
      if (points.numberOfItems) {
        const current = Array.from(points, (point) => `${point.x} ${point.y}`).join(',')
        polygon.setAttribute('points', current)
      }
      tween.remove()
    }
  }, [shape])
  return <polygon ref={ref} fill={fill} data-shape={shape} />
}

export function PosterMotion({
  pathname,
  pointer,
}: {
  pathname: string
  pointer: RefObject<PosterPoint | null>
}) {
  const paper = useRef<HTMLDivElement>(null)
  const emblem = useRef<SVGSVGElement>(null)
  const scene = pathname === '/' ? '/guide' : pathname
  const pieces = emblems[scene] ?? emblems['/guide']
  useLayoutEffect(() => {
    const sheet = paper.current
    const roll = sheet?.querySelector<HTMLElement>('.poster-stream')
    const skew = roll?.parentElement
    const art = emblem.current
    if (!sheet || !roll || !skew || !art) return
    const layers = Array.from(art.querySelectorAll('g'))
    const nodes = sheet.querySelectorAll<HTMLElement>('.poster-mark')
    const marks = markPaths.map((path, i) => ({
      ...path,
      node: nodes.item(i),
      crossing: false,
      horizontal: undefined as Animation | undefined,
      vertical: undefined as Animation | undefined,
    }))
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
    const root = document.getElementById('root')
    let frame = 0
    let previous = 0
    let elapsed = 2
    let start = 1
    let rate = 1
    let direction = 0.5
    // Independent, tile-aligned axes keep moving on the compositor during page renders.
    const along = roll.animate(
      { translate: ['0px', `${dotPitch}px`] },
      { duration: dotPitch * 1000, iterations: Infinity },
    )
    const across = roll.animate(
      { transform: ['translateY(0px)', `translateY(-${stripePitch}px)`] },
      { duration: stripePitch * 1000, iterations: Infinity },
    )
    const setSpeed = (animation: Animation, speed: number) => {
      if (Math.abs(animation.playbackRate - speed) > 0.05) animation.updatePlaybackRate(speed)
    }
    let impulse = 0
    let current = art.dataset.scene
    let width = 0
    let height = 0
    let viewportHeight = 0
    let cosine = 0
    let sine = 0
    let resting = false
    let lastPoint: PosterPoint | null = null
    // Each axis wraps outside the viewport. Preserve the phase across resizes.
    const moveAxis = (
      node: HTMLElement,
      previous: Animation | undefined,
      horizontal: boolean,
      span: number,
      speed: number,
      initial: number,
    ) => {
      const progress =
        previous?.effect?.getComputedTiming().progress ?? (speed > 0 ? initial : 1 - initial)
      previous?.cancel()
      const ends = [-16, span + 16]
      if (speed < 0) ends.reverse()
      const duration = ((span + 32) * 1000) / (Math.abs(speed) * 1.65)
      const angle = node.dataset.shape === 'diamond' ? 45 : 0
      const motion = node.animate(
        horizontal
          ? { translate: ends.map((x) => `${x}px`) }
          : {
              transform: ends.map((y) => `translate(-50%, calc(${y}px - 50%)) rotate(${angle}deg)`),
            },
        { duration, iterations: Infinity },
      )
      motion.currentTime = progress * duration
      if (reduced.matches || document.hidden || root?.inert) motion.pause()
      return motion
    }
    let lastDepth = 0
    const updateDepth = () => {
      const v = (Number(across.currentTime) / 1000) % stripePitch
      for (const mark of marks) {
        const u = mark.horizontal?.effect?.getComputedTiming().progress
        const w = mark.vertical?.effect?.getComputedTiming().progress
        if (u == null || w == null) continue
        const x = (mark.vx > 0 ? u : 1 - u) * (width + 32) - 16
        const y = (mark.vy > 0 ? w : 1 - w) * (height + 32) - 16
        // Project onto the unskewed sheet. Draw depth once per crossing, never per frame.
        const local = (x - width / 2) * sine + (y - height / 2) * cosine + v
        const crossing =
          Math.abs(local - Math.round(local / bandSpacing) * bandSpacing) < bandWidth / 2
        if (crossing !== mark.crossing) {
          mark.crossing = crossing
          mark.node.toggleAttribute('data-behind', crossing && Math.random() < 0.5)
        }
      }
    }
    const resize = new ResizeObserver(([entry]) => {
      // WebKit can send a zero-sized first observation before the route is visible.
      if (!entry?.contentRect.width || !entry.contentRect.height) return
      width = entry.contentRect.width
      height = entry.contentRect.height
      viewportHeight = window.innerHeight
      const rotation = new DOMMatrix(getComputedStyle(skew).transform)
      cosine = rotation.a
      sine = -rotation.b
      // Project the viewport onto the two axes of the paper. Only the narrow bands need paint.
      const half = Math.ceil((width * cosine + height * sine) / 2) + dotPitch + 2
      const count = Math.floor((width * sine + height * cosine + bandWidth) / (2 * bandSpacing))
      roll.style.width = `${half * 2}px`
      roll.style.left = `${-half}px`
      if (roll.childElementCount !== 2 * count + patterns.length + 1) {
        const bands = []
        for (let i = -count; i <= count + patterns.length; i++) {
          const band = document.createElement('span')
          band.className =
            patterns[((i % patterns.length) + patterns.length) % patterns.length] ?? ''
          band.style.top = `${i * bandSpacing - bandWidth / 2}px`
          bands.push(band)
        }
        roll.replaceChildren(...bands)
      }
      resting = false
      for (const mark of marks) {
        mark.horizontal = moveAxis(mark.node, mark.horizontal, true, width, mark.vx, mark.x)
        mark.vertical = moveAxis(mark.node, mark.vertical, false, height, mark.vy, mark.y)
      }
      updateDepth()
    })
    resize.observe(sheet)
    const drift = (now: number) => {
      const dt = previous ? Math.min(0.05, (now - previous) / 1000) : 0
      previous = now
      if (current !== art.dataset.scene) {
        current = art.dataset.scene
        resting = false
        start = rate
        elapsed = 0
      }
      elapsed += dt
      rate = travelRate(start, elapsed)
      const target = current === '/records' ? 0.62 : current === '/people' ? 0.4 : 0.5
      direction += (target + 0.05 * Math.sin(now / 7000) - direction) * (1 - Math.exp(-dt / 1.3))
      setSpeed(along, 11 * rate * Math.cos(direction))
      setSpeed(across, 11 * rate * Math.sin(direction))
      frame = requestAnimationFrame(drift)
      // Only overlap decisions need sampling. Motion itself runs at display refresh.
      if (now - lastDepth >= 80) {
        updateDepth()
        lastDepth = now
      }
      const point = pointer.current
      if (resting && point === lastPoint && !impulse) return
      lastPoint = point
      const age = point ? Math.max(0, now - point.at) : Infinity
      const active = point && (!point.touch || age < 700)
      const x = point && width ? point.x / width : 0
      const y = point && viewportHeight ? point.y / viewportHeight : 0
      const speed = point ? (point.touch ? 0.75 : point.speed) * Math.exp(-age / 220) : 0
      impulse = impulse > 0.05 ? impulse * Math.exp(-dt / 0.23) : 0
      resting = speed < 0.001 && !impulse
      layers.forEach((layer, i) => {
        const [dx = 0, dy = 0, a = 0] = active ? response(current || '', i, x, y, speed) : []
        const shift = dy + (i - 1) * impulse
        layer.style.transform = `translate(${dx.toFixed(1)}px,${shift.toFixed(1)}px) rotate(${a.toFixed(1)}deg)`
      })
    }
    const scroll = () => {
      impulse = 4
    }
    const sync = () => {
      cancelAnimationFrame(frame)
      previous = 0
      resting = false
      const running = !reduced.matches && !document.hidden && !root?.inert
      for (const motion of [
        along,
        across,
        ...marks.flatMap((mark) => [mark.horizontal, mark.vertical]),
      ]) {
        if (!motion) continue
        if (running) motion.play()
        else motion.pause()
      }
      if (reduced.matches) {
        for (const layer of layers) layer.style.removeProperty('transform')
      } else if (running) frame = requestAnimationFrame(drift)
    }
    const cover = new MutationObserver(sync)
    if (root) cover.observe(root, { attributes: true, attributeFilter: ['inert'] })
    document.addEventListener('scroll', scroll, { capture: true, passive: true })
    document.addEventListener('visibilitychange', sync)
    reduced.addEventListener('change', sync)
    sync()
    return () => {
      cancelAnimationFrame(frame)
      along.cancel()
      across.cancel()
      for (const mark of marks) {
        mark.horizontal?.cancel()
        mark.vertical?.cancel()
      }
      cover.disconnect()
      resize.disconnect()
      document.removeEventListener('scroll', scroll, true)
      document.removeEventListener('visibilitychange', sync)
      reduced.removeEventListener('change', sync)
    }
  }, [pointer])

  return (
    <>
      <div className="poster-paper" ref={paper} aria-hidden="true">
        {markPaths.map(({ shape, size }) => (
          <span key={size} className="poster-mark" data-shape={shape} style={{ width: size }} />
        ))}
        <div className="poster-skew">
          <div className="poster-stream" />
        </div>
      </div>
      <svg
        className="poster-emblem"
        data-scene={scene}
        ref={emblem}
        viewBox="0 0 180 130"
        aria-hidden="true"
      >
        <defs>
          <pattern
            id="press-hatch"
            width="5"
            height="5"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(28)"
          >
            <path stroke="currentColor" strokeWidth="2.5" d="M0 0V5" />
          </pattern>
        </defs>
        {pieces?.map(([shape, x, y, r], i) => (
          <g key={i === 0 ? 'hatch' : i === 1 ? 'blue' : 'ink'}>
            <EmblemShape
              shape={shape}
              fill={i === 0 ? 'url(#press-hatch)' : i === 1 ? 'var(--poster-blue)' : 'currentColor'}
            />
            <circle
              r="1"
              fill={i === 0 ? 'currentColor' : 'var(--poster-red)'}
              style={{ transform: `translate(${x}px,${y}px) scale(${r})` }}
            />
          </g>
        ))}
      </svg>
    </>
  )
}
