import katex from 'katex'
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import 'katex/contrib/mhchem'
import 'katex/dist/katex.min.css'

type MathMarker = { className: string }
type MathSlot = { marker: MathMarker; element: Element; content: Node[] }

function MathContent({ content }: { content: Node[] }) {
  const ref = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const element = ref.current
    if (element) for (const node of content) element.appendChild(node)
  }, [content])
  return <span ref={ref} />
}

export function LatexRenderer({
  source,
  displayMode = false,
  mathSource,
  markers,
  renderMarker,
}: {
  source: string
  displayMode?: boolean
  mathSource?: string
  markers?: MathMarker[]
  renderMarker?: (className: string, content: ReactNode) => ReactNode
}) {
  const ref = useRef<HTMLSpanElement>(null)
  const [failed, setFailed] = useState(false)
  const [slots, setSlots] = useState<MathSlot[]>([])
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    try {
      const trustedClasses = new Set(markers?.map((marker) => marker.className))
      katex.render(mathSource || source, element, {
        displayMode,
        throwOnError: true,
        trust: (context) => context.command === '\\htmlClass' && trustedClasses.has(context.class),
        strict: (code) =>
          code === 'htmlExtension' && trustedClasses.size > 0 ? 'ignore' : 'error',
        maxExpand: 1000,
        maxSize: 10,
        output: 'htmlAndMathml',
        // Keep fraction text at the formula's base size while retaining native script sizes.
        macros: {
          '\\frac':
            '\\mathchoice{\\dfrac{#1}{#2}}{\\dfrac{#1}{#2}}{\\tfrac{#1}{#2}}{\\tfrac{#1}{#2}}',
        },
      })
      const html = element.querySelector('.katex-html')
      if (markers?.length && html) {
        html.removeAttribute('aria-hidden')
        element.querySelector('.katex-mathml')?.setAttribute('aria-hidden', 'true')
      }
      const nextSlots =
        markers?.map((marker) => {
          const target = html?.querySelector(`.${marker.className}`)
          if (!target) throw new Error('LaTeX marker was not rendered')
          const content = [...target.childNodes]
          target.replaceChildren()
          return { marker, element: target, content }
        }) || []
      setSlots(nextSlots)
      setFailed(false)
    } catch {
      element.replaceChildren()
      setSlots([])
      setFailed(true)
    }
  }, [displayMode, markers, mathSource, source])
  useLayoutEffect(() => {
    const formula = ref.current
    if (!formula || !slots.length) return
    // A deletion authored *inside* a KaTeX script lives in a shifted vlist.
    // Measure once after its portals mount, relative to the body-sized run.
    for (const deletion of formula.querySelectorAll<HTMLElement>('.msupsub .record-delete')) {
      const base = formula.getBoundingClientRect()
      const label = deletion.getBoundingClientRect()
      const em = Number.parseFloat(getComputedStyle(deletion).fontSize)
      const offset = base.top - label.top + (base.height - label.height) / 2
      deletion.style.setProperty('--strike-offset', `${offset / em}em`)
    }
  }, [slots])
  return (
    <span
      className={`record-latex${displayMode ? ' record-latex--block' : ''}`}
      title={failed ? '公式格式错误' : undefined}
    >
      <span ref={ref} />
      {renderMarker &&
        slots.map((slot) =>
          createPortal(
            renderMarker(slot.marker.className, <MathContent content={slot.content} />),
            slot.element,
            slot.marker.className,
          ),
        )}
      {failed && <span className="record-latex-error">公式格式错误</span>}
    </span>
  )
}
