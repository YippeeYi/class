import { type FocusEvent, type PointerEvent, useRef } from 'react'

export function usePosterPointer<T extends HTMLElement = HTMLSpanElement>() {
  const ornament = useRef<T>(null)
  const reduced = useRef<MediaQueryList | null>(null)

  // Keep high-frequency changes on the decoration, outside the reading subtree.
  const aim = (x: number, y: number) => {
    const node = ornament.current
    reduced.current ??= window.matchMedia('(prefers-reduced-motion: reduce)')
    if (!node || reduced.current.matches) return
    node.style.setProperty('--aim-x', String(x / window.innerWidth - 0.5))
    node.style.setProperty('--aim-y', String(y / window.innerHeight - 0.5))
  }
  const point = (event: PointerEvent) => {
    if (event.currentTarget.contains(event.target as Node)) aim(event.clientX, event.clientY)
  }
  return {
    ornament,
    events: {
      onPointerDown: point,
      onPointerMove(event: PointerEvent) {
        if (event.pointerType !== 'touch') point(event)
      },
      onPointerLeave(event: PointerEvent) {
        if (event.pointerType !== 'touch') {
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
