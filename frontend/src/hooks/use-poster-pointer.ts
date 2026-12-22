import { type FocusEvent, type PointerEvent, useRef } from 'react'

export type PosterPoint = { x: number; y: number; at: number; speed: number; touch: boolean }

export function usePosterPointer<T extends HTMLElement = HTMLSpanElement>() {
  const ornament = useRef<T>(null)
  const reduced = useRef<MediaQueryList | null>(null)
  const pointer = useRef<PosterPoint | null>(null)

  // Keep high-frequency changes on the decoration, outside the reading subtree.
  const aim = (x: number, y: number, touch = false) => {
    const node = ornament.current
    reduced.current ??= window.matchMedia('(prefers-reduced-motion: reduce)')
    if (reduced.current.matches) return
    if (node) {
      node.style.setProperty('--aim-x', String(x / window.innerWidth - 0.5))
      node.style.setProperty('--aim-y', String(y / window.innerHeight - 0.5))
      return
    }
    const prev = pointer.current
    const at = performance.now()
    const speed =
      prev && at - prev.at < 120
        ? Math.min(1, Math.hypot(x - prev.x, y - prev.y) / Math.max(5, at - prev.at))
        : 0
    pointer.current = { x, y, at, speed, touch }
  }
  const point = (event: PointerEvent) => {
    if (event.currentTarget.contains(event.target as Node))
      aim(event.clientX, event.clientY, event.pointerType === 'touch')
  }
  return {
    ornament,
    pointer,
    events: {
      onPointerDown: point,
      onPointerMove(event: PointerEvent) {
        if (event.pointerType !== 'touch') point(event)
      },
      onPointerLeave(event: PointerEvent) {
        if (event.pointerType !== 'touch') {
          pointer.current = null
          ornament.current?.style.removeProperty('--aim-x')
          ornament.current?.style.removeProperty('--aim-y')
        }
      },
      onFocusCapture(event: FocusEvent) {
        if (!event.target.matches(':focus-visible') || !event.currentTarget.contains(event.target))
          return
        const rect = event.target.getBoundingClientRect()
        aim(rect.left + rect.width / 2, rect.top + rect.height / 2)
      },
    },
  }
}
