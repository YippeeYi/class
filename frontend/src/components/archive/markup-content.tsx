import { PreviewCard } from '@base-ui/react/preview-card'
import { Quote } from 'lucide-react'
import {
  type CSSProperties,
  createContext,
  Fragment,
  lazy,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  Suspense,
  useContext,
  useMemo,
  useRef,
  useState,
} from 'react'
import { Link, useNavigate } from 'react-router'

import { MediaRenderer } from '@/components/archive/media-renderer'
import { Button } from '@/components/ui/button'
import { HoverCard, HoverCardTrigger } from '@/components/ui/hover-card'
import { Table, TableBody, TableCell, TableRow } from '@/components/ui/table'
import { useContentPreferences } from '@/features/preferences/content-preferences'
import { useDismissOnVerticalScroll } from '@/hooks/use-dismiss-on-vertical-scroll'
import {
  type MarkupNode,
  parseMarkup,
  parseQuizMarkup,
  type QuizMarkupNode,
  recordAnchor,
} from '@/lib/markup'
import { normalizeMarkup } from '@/lib/markup-layout'
import { filterProfanity } from '@/lib/profanity'
import { recordAuthorHref } from '@/lib/record-identity'
import { isModifiedRecordClick, prepareRecordJump, recordClientHref } from '@/lib/record-navigation'

const LatexRenderer = lazy(() =>
  import('@/components/archive/latex-renderer').then(({ LatexRenderer }) => ({
    default: LatexRenderer,
  })),
)

function pointerMoved(
  previous: { x: number; y: number } | null,
  event: ReactPointerEvent<HTMLElement>,
) {
  return Boolean(
    previous &&
      (Math.abs(event.clientX - previous.x) > 0.5 || Math.abs(event.clientY - previous.y) > 0.5),
  )
}

// Base UI activates a non-native button directly on Enter/Space, without a bubbling click.
const ActivateAnnotation = createContext<((keyboard: boolean) => void) | null>(null)

function AnnotationLabel({ children }: { children: ReactNode }) {
  const activate = useContext(ActivateAnnotation)
  return (
    <Button
      nativeButton={false}
      onClick={(event) => activate?.(event.detail === 0)}
      render={<span />}
      variant="link"
      size="xs"
      className="record-annotation inline h-auto min-h-0 whitespace-normal rounded-sm border-0 px-0 py-0 align-baseline text-[1em] leading-[inherit] font-[inherit] select-text focus-visible:border-transparent"
    >
      {children}
    </Button>
  )
}

function annotationPlacement(trigger: HTMLElement, pointer: { x: number; y: number } | null) {
  const focused = trigger.ownerDocument.activeElement
  const target = !pointer && focused && trigger.contains(focused) ? focused : trigger
  const fragments = Array.from(target.getClientRects()).filter((rect) => rect.width && rect.height)
  // Interline leading and tall formula glyphs can fall just outside the inline boxes.
  let bounds = fragments[0] ?? target.getBoundingClientRect()
  if (pointer) {
    let nearest = Infinity
    for (const rect of fragments) {
      const dx = Math.max(0, rect.left - pointer.x, pointer.x - rect.right)
      const dy = Math.max(0, rect.top - pointer.y, pointer.y - rect.bottom)
      const distance = dx * dx + dy * dy
      if (distance < nearest) {
        bounds = rect
        nearest = distance
      }
      if (!distance) break
    }
  }
  const pointerX = pointer?.x
  return {
    anchor: { contextElement: trigger, getBoundingClientRect: () => bounds },
    side: trigger.closest('.record-annotation-popup') ? ('bottom' as const) : ('top' as const),
    alignOffset: pointerX === undefined ? 0 : pointerX - (bounds.left + bounds.width / 2),
  }
}

function Annotation({ note, children }: { note: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const [placement, setPlacement] = useState<ReturnType<typeof annotationPlacement>>()
  const lockedAlignOffset = placement?.alignOffset ?? 0
  const pointerType = useRef('')
  const popupRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLSpanElement | null>(null)
  const lastPointerPosition = useRef<{ x: number; y: number } | null>(null)
  const openRef = useRef(false)
  const dismissedByScroll = useRef(false)

  const focusFirstReference = () => {
    requestAnimationFrame(() => {
      popupRef.current?.querySelector<HTMLElement>('.markup-link')?.focus({ preventScroll: true })
    })
  }

  const rememberPointerPosition = (event: ReactPointerEvent<HTMLElement>) => {
    const previousPointer = lastPointerPosition.current
    const moved = pointerMoved(previousPointer, event)
    const resumedAfterScroll = dismissedByScroll.current && moved
    if (moved) dismissedByScroll.current = false
    lastPointerPosition.current = { x: event.clientX, y: event.clientY }
    if (event.pointerType === 'touch' || openRef.current) return
    if (resumedAfterScroll) changeOpen(true)
  }

  const changeOpen = (nextOpen: boolean) => {
    if (nextOpen) {
      if (dismissedByScroll.current) return
      if (!openRef.current && triggerRef.current) {
        setPlacement(annotationPlacement(triggerRef.current, lastPointerPosition.current))
      }
      openRef.current = true
      setOpen(true)
      return
    }
    openRef.current = false
    setOpen(false)
  }

  useDismissOnVerticalScroll(open, triggerRef, () => {
    dismissedByScroll.current = true
    changeOpen(false)
  })

  return (
    <HoverCard open={open} onOpenChange={changeOpen}>
      <HoverCardTrigger
        render={<span ref={triggerRef} className="annotation-range" />}
        onPointerDown={(event) => {
          dismissedByScroll.current = false
          pointerType.current = event.pointerType
          lastPointerPosition.current = { x: event.clientX, y: event.clientY }
        }}
        onPointerEnter={rememberPointerPosition}
        onPointerMove={rememberPointerPosition}
        onFocusCapture={(event) => {
          if (event.target.matches(':focus-visible')) {
            dismissedByScroll.current = false
            lastPointerPosition.current = null
          }
        }}
        onKeyDown={(event) => {
          if (!event.altKey && !event.ctrlKey && !event.metaKey) {
            dismissedByScroll.current = false
          }
        }}
      >
        <ActivateAnnotation.Provider
          value={(keyboard) => {
            if (keyboard) {
              lastPointerPosition.current = null
              dismissedByScroll.current = false
              changeOpen(true)
              focusFirstReference()
            } else if (pointerType.current === 'touch') changeOpen(true)
          }}
        >
          {children}
        </ActivateAnnotation.Provider>
      </HoverCardTrigger>
      {/* HoverCardContent does not forward a virtual anchor to its Positioner. */}
      <PreviewCard.Portal data-slot="hover-card-portal">
        <PreviewCard.Positioner
          anchor={placement?.anchor}
          positionMethod="fixed"
          side={placement?.side ?? 'top'}
          align="center"
          alignOffset={lockedAlignOffset}
          sideOffset={6}
          className="isolate z-50"
        >
          <PreviewCard.Popup
            ref={popupRef}
            data-slot="hover-card-content"
            className="record-annotation-popup z-50 block w-max origin-(--transform-origin) px-3 py-2 text-left text-sm leading-6 outline-hidden transition-[opacity,transform,filter] duration-(--interaction-duration-fast) data-[side=bottom]:slide-in-from-top-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95"
            style={{ maxWidth: 'min(22rem, calc(100vw - 3rem))', minWidth: 0 }}
          >
            <MarkupContent
              content={note}
              className="annotation-content"
              interactionMode="references"
            />
          </PreviewCard.Popup>
        </PreviewCard.Positioner>
      </PreviewCard.Portal>
    </HoverCard>
  )
}

type GeometryMarkupNode = MarkupNode | QuizMarkupNode

function markupNodesText(nodes: readonly GeometryMarkupNode[]): string {
  return nodes
    .map((node) => {
      if (node.type === 'text') return node.value
      if (node.type === 'blank') return node.answer
      if (node.type === 'style' || node.type === 'reference' || node.type === 'annotation')
        return markupNodesText(node.children)
      if (node.type === 'media' || node.type === 'latex') return ''
      return node.rows.flat().map(markupNodesText).join(' ')
    })
    .join('')
}

function visibleTextUnits(nodes: readonly GeometryMarkupNode[]) {
  return Array.from(markupNodesText(nodes).trim()).reduce((sum, character) => {
    if (/\s/u.test(character)) return sum + 0.35
    if ((character.codePointAt(0) || 0) <= 0x7f) return sum + 0.58
    return sum + 1
  }, 0)
}

function visibleHanCount(nodes: readonly GeometryMarkupNode[]) {
  return (markupNodesText(nodes).match(/[\u4e00-\u9fff]/gu) || []).length
}

type TableGeometry = {
  columnCount: number
  columns: Array<{ id: string; width: string }>
  preferredWidth: string
  hasMedia: boolean
}

const tableGeometryCache = new WeakMap<object, TableGeometry>()

function containsImage(nodes: readonly GeometryMarkupNode[]): boolean {
  return nodes.some((node) => {
    if (node.type === 'media') return node.mediaType === 'image'
    if (node.type === 'style' || node.type === 'reference' || node.type === 'annotation')
      return containsImage(node.children)
    if (node.type === 'table') return node.rows.flat().some(containsImage)
    return false
  })
}

function tableCellClassName(columnCount: number, hasMedia: boolean) {
  const density =
    columnCount >= 10
      ? 'px-[0.06em] py-[0.34em] text-[0.88em] leading-[1.45]'
      : columnCount >= 7
        ? 'px-[0.3em] py-[0.34em]'
        : 'px-[0.62em] py-[0.34em]'
  return `${hasMedia ? 'px-[0.3em] py-[0.34em]' : density} align-top whitespace-normal break-words [overflow-wrap:anywhere]`
}

function tableGeometry(rows: MarkupNode[][][] | QuizMarkupNode[][][]): TableGeometry {
  const cached = tableGeometryCache.get(rows)
  if (cached) return cached
  const columnCount = Math.max(1, ...rows.map((row) => row.length))
  const stats = Array.from({ length: columnCount }, () => ({
    max: 0,
    shortMax: 0,
    mediumMax: 0,
    longMax: 0,
    longTotal: 0,
    longCount: 0,
    total: 0,
    count: 0,
    media: false,
  }))
  const cellMetrics: Array<{ column: number; units: number }> = []

  rows.forEach((row) => {
    for (let column = 0; column < columnCount; column += 1) {
      const cell = row[column] || []
      const units = visibleTextUnits(cell)
      const han = visibleHanCount(cell)
      const stat = stats[column]
      if (!stat) continue
      stat.media ||= containsImage(cell)
      cellMetrics.push({ column, units })
      stat.max = Math.max(stat.max, units)
      stat.total += units
      stat.count += 1
      if (han > 0 && han <= 10) stat.shortMax = Math.max(stat.shortMax, units, han)
      if (han > 0 && han < 15) stat.mediumMax = Math.max(stat.mediumMax, units, han)
      if (units >= 15) {
        stat.longMax = Math.max(stat.longMax, units)
        stat.longTotal += units
        stat.longCount += 1
      }
    }
  })

  const widthBudget = Math.max(34, Math.min(78, 84 - columnCount * 2.2))
  const maxColumnWidth = Math.max(
    13,
    Math.min(44, widthBudget / Math.max(1, Math.sqrt(columnCount))),
  )
  const columns = stats.map((stat) => {
    const average = stat.count ? stat.total / stat.count : 0
    const longAverage = stat.longCount ? stat.longTotal / stat.longCount : 0
    const shortFloor = stat.shortMax ? stat.shortMax + 3.2 : 0
    const mediumFloor = stat.mediumMax ? Math.ceil(stat.mediumMax / 2) + 2.6 : 0
    const longFloor = stat.longMax
      ? Math.min(Math.max(11, Math.sqrt(stat.longMax) * 3.7), maxColumnWidth * 0.72)
      : 0
    const floor = Math.min(
      Math.max(4.4, shortFloor, mediumFloor, longFloor, stat.media ? 10 : 0),
      maxColumnWidth,
    )
    const longTarget = stat.longMax
      ? Math.min(
          Math.max(longAverage * 0.62, stat.longMax * 0.52, Math.sqrt(stat.longMax) * 5.7),
          maxColumnWidth,
        )
      : 0
    const contentTarget =
      stat.max <= 5 ? stat.max + 2.2 : stat.max < 15 ? stat.max + 2.2 : longTarget
    return {
      floor,
      ideal: Math.min(
        Math.max(
          floor,
          contentTarget,
          Math.min(average + 3.2, maxColumnWidth * 0.76),
          stat.media ? 13 : 0,
        ),
        maxColumnWidth,
      ),
      max: stat.max,
      longMax: stat.longMax,
      weight: Math.max(1, stat.longMax || stat.max || average || 1),
    }
  })

  const idealTotal = columns.reduce((sum, column) => sum + column.ideal, 0)
  const floorTotal = columns.reduce((sum, column) => sum + column.floor, 0)
  let extraToRemove = Math.max(
    0,
    idealTotal - Math.max(floorTotal, Math.min(idealTotal, widthBudget)),
  )
  let widths = columns.map((column) => column.ideal)

  while (extraToRemove > 0.01) {
    const candidates = columns
      .map((column, index) => ({ column, index, room: (widths[index] || 0) - column.floor }))
      .filter((item) => item.room > 0.01)
      .sort((left, right) => left.column.weight - right.column.weight)
    if (!candidates.length) break
    const inverseWeightTotal = candidates.reduce((sum, item) => sum + 1 / item.column.weight, 0)
    let removed = 0
    candidates.forEach((item) => {
      const take = Math.min(
        item.room,
        extraToRemove * (1 / item.column.weight / inverseWeightTotal),
      )
      widths[item.index] = (widths[item.index] || 0) - take
      removed += take
    })
    if (removed <= 0.01) break
    extraToRemove -= removed
  }

  const shouldExpand =
    floorTotal > widthBudget ||
    cellMetrics.some((metric) => metric.units > (widths[metric.column] || 0) + 0.35)
  if (shouldExpand) {
    let extraSpace = Math.max(0, widthBudget - widths.reduce((sum, width) => sum + width, 0))
    while (extraSpace > 0.01) {
      const candidates = columns
        .map((column, index) => ({
          column,
          index,
          room: Math.max(0, maxColumnWidth - (widths[index] || 0)),
          need: Math.max(0, column.max - (widths[index] || 0)),
        }))
        .filter((item) => item.room > 0.01 && (item.need > 0.01 || item.column.longMax > 0))
        .sort((left, right) => right.column.weight - left.column.weight)
      if (!candidates.length) break
      const weightTotal = candidates.reduce(
        (sum, item) => sum + item.column.weight * (item.need > 0 ? 1.4 : 1),
        0,
      )
      let added = 0
      candidates.forEach((item) => {
        const weighted = item.column.weight * (item.need > 0 ? 1.4 : 1)
        const room = item.column.longMax > 0 ? item.room : Math.min(item.room, item.need)
        const amount = Math.min(room, extraSpace * (weighted / weightTotal))
        widths[item.index] = (widths[item.index] || 0) + amount
        added += amount
      })
      if (added <= 0.01) break
      extraSpace -= added
    }
  }

  widths = widths.map((width) => Number(width.toFixed(2)))
  const totalWidth = Number(widths.reduce((sum, width) => sum + width, 0).toFixed(2))
  const reservedFraction =
    columnCount >= 10 ? 0.86 : columnCount >= 8 ? 0.8 : columnCount >= 5 ? 0.72 : 0.32
  const minimumShare = shouldExpand ? Math.min(0.18, reservedFraction / columnCount) : 0
  const flexibleShare = Math.max(0, 1 - minimumShare * columnCount)
  const hasMedia = stats.some((stat) => stat.media)
  const geometry = {
    columnCount,
    hasMedia,
    columns: widths.map((width, column) => ({
      id: `column-${column}`,
      width: hasMedia
        ? `${width}em`
        : `${(minimumShare + flexibleShare * (width / totalWidth)) * 100}%`,
    })),
    preferredWidth: `${totalWidth}em`,
  }
  tableGeometryCache.set(rows, geometry)
  return geometry
}

// The cached parse tree is shared with quote extraction, search and quiz generation.
function recordQuoteLayout(nodes: MarkupNode[]) {
  const plainMath = new Set<MarkupNode>()
  // KaTeX portals use a flat list, but retain the original child identities.
  const markPeople = (children: MarkupNode[]) => {
    for (const child of children) {
      if (child.type === 'reference' && child.kind === 'person') plainMath.add(child)
      if ('children' in child) markPeople(child.children)
    }
  }
  const visit = (items: MarkupNode[], quoteId?: string, insideControl = false): MarkupNode[] =>
    items.flatMap<MarkupNode>((node) => {
      if (node.type === 'style')
        return { ...node, children: visit(node.children, quoteId, insideControl) }
      if (node.type === 'reference' && node.kind === 'quote')
        return { ...node, children: visit(node.children, node.id) }
      if (quoteId && node.type === 'reference' && node.kind === 'person') {
        const children = visit(node.children, quoteId)
        // A nested annotation must keep its own trigger beside the quote link.
        return insideControl ? { ...node, kind: 'quote', id: quoteId, children } : children
      }
      if (node.type === 'annotation' || node.type === 'reference')
        return { ...node, children: visit(node.children, quoteId, true) }
      if (node.type === 'table')
        return {
          ...node,
          rows: node.rows.map((row) => row.map((cell) => visit(cell, quoteId, true))),
        }
      if (node.type === 'latex' && node.markers) {
        for (const { node: marker } of node.markers) {
          if (quoteId && marker.type === 'reference' && marker.kind === 'person')
            plainMath.add(marker)
          if (marker.type === 'reference' && marker.kind === 'quote') markPeople(marker.children)
        }
        if (
          quoteId &&
          node.markers.some(({ node }) => plainMath.has(node)) &&
          node.markers.every(({ node }) => plainMath.has(node) || node.type === 'style')
        )
          plainMath.add(node)
      }
      return node
    })
  return { layout: normalizeMarkup(visit(nodes)), plainMath }
}

// Keep nested links and annotation buttons as siblings. Style wrappers still
// cover the entire phrase, including the inner control.
function splitInteractive(
  outer: Extract<MarkupNode, { type: 'reference' | 'annotation' }>,
  plainMath?: ReadonlySet<MarkupNode>,
) {
  if (outer.children.every((node) => node.type === 'text')) return null
  let nested = false
  let redacted = false
  let linked = false
  const wrap = (node: MarkupNode): MarkupNode => {
    if (node.type === 'style') {
      if (node.style === 'hide') redacted = true
      return { ...node, children: node.children.map(wrap) }
    }
    if (
      node.type === 'text' ||
      (node.type === 'latex' && (!node.markers?.length || plainMath?.has(node)))
    ) {
      if (node.type === 'text' && !node.value.trim()) return node
      linked = true
      const part = { ...outer, children: [node], fragment: true }
      return part
    }
    nested = true
    return node
  }
  const nodes = outer.children.map(wrap)
  return nested || redacted ? { nodes, linked, redacted } : null
}

export function MarkupContent({
  content,
  recordBody = false,
  className = '',
  onRecordReference,
  interactionMode = 'full',
}: {
  content: string
  recordBody?: boolean
  className?: string
  onRecordReference?: (recordId: string, source: HTMLElement) => void
  interactionMode?: 'full' | 'references' | 'plain' | 'preview'
}) {
  const preview = interactionMode === 'preview'
  const { layout, plainMath } = useMemo(() => {
    if (!preview && recordBody && content.includes('[[quote:') && content.includes('[[person:'))
      return recordQuoteLayout(parseMarkup(content))
    return { layout: preview ? [] : normalizeMarkup(parseMarkup(content)), plainMath: undefined }
  }, [preview, content, recordBody])
  const navigate = useNavigate()
  const { hideProfanity } = useContentPreferences()

  const renderNodes = (nodes: MarkupNode[], path: string, mathContent?: ReactNode): ReactNode =>
    nodes.map((node, position) => {
      const key = `${path}-${node.type}-${position}`
      if (node.type === 'text')
        return <Fragment key={key}>{filterProfanity(node.value, hideProfanity)}</Fragment>
      if (preview && node.type === 'media')
        return <Fragment key={key}>{node.mediaType === 'image' ? '〔图片〕' : '〔视频〕'}</Fragment>
      if (
        preview &&
        node.type === 'latex' &&
        node.markers?.some(({ node }) => node.type === 'style' && node.style === 'hide')
      )
        return <Fragment key={key}>〔黑幕〕</Fragment>
      if (preview && node.type === 'table') return <Fragment key={key}>〔表格〕</Fragment>
      if (node.type === 'style') {
        if (preview && node.style === 'hide') return <Fragment key={key}>〔黑幕〕</Fragment>
        const children = mathContent === undefined ? renderNodes(node.children, key) : mathContent
        if (preview && (node.style === 'center' || node.style === 'right'))
          return <Fragment key={key}>{children} </Fragment>
        if (node.style === 'del')
          return (
            <del key={key} className="record-delete">
              {children}
            </del>
          )
        return (
          <span
            key={key}
            tabIndex={node.style === 'hide' ? 0 : undefined}
            className={`record-${node.style === 'under' ? 'underline' : node.style === 'hide' ? 'redacted' : node.style}`}
          >
            {children}
          </span>
        )
      }
      if (node.type === 'reference') {
        if (interactionMode === 'plain' || preview)
          return (
            <Fragment key={key}>
              {mathContent === undefined ? renderNodes(node.children, key) : mathContent}
            </Fragment>
          )
        const recordTarget = node.kind === 'record' ? recordAnchor({ fileName: node.id }) : ''
        const target =
          node.kind === 'author'
            ? recordAuthorHref(node.id)
            : node.kind === 'person'
              ? `/person?id=${encodeURIComponent(node.id)}`
              : node.kind === 'record'
                ? `/records#${recordTarget}`
                : node.kind === 'material'
                  ? `/materials?id=${encodeURIComponent(node.id)}`
                  : node.kind === 'quote'
                    ? `/quotes#quote-${node.id}`
                    : ''
        if (mathContent === undefined) {
          const parts = splitInteractive(node, node.kind === 'quote' ? plainMath : undefined)
          if (
            parts?.linked &&
            node.kind === 'quote' &&
            (parts.redacted || (recordBody && node.labelSource.includes('[[person:')))
          )
            return (
              <span key={key} className="quote-fragments">
                {renderNodes(parts.nodes, key)}
              </span>
            )
          if (parts)
            return (
              <Fragment key={key}>
                {renderNodes(parts.nodes, key)}
                {!parts.linked &&
                  (node.kind === 'quote' ? (
                    <Link to={target} className="markup-link quote-link" aria-label="查看名言">
                      <Quote className="inline size-4" aria-hidden="true" />
                    </Link>
                  ) : (
                    renderNodes(
                      [node],
                      key,
                      <span role="img" aria-label="查看引用">
                        ↗
                      </span>,
                    )
                  ))}
              </Fragment>
            )
        }
        return (
          <Link
            key={key}
            to={target}
            data-person-id={node.kind === 'person' || node.kind === 'author' ? node.id : undefined}
            className={`markup-link ${node.kind}-link`}
            onClick={(event) => {
              if (node.kind !== 'record' || isModifiedRecordClick(event)) return
              if (onRecordReference) {
                event.preventDefault()
                onRecordReference(node.id, event.currentTarget)
                return
              }
              prepareRecordJump(recordTarget)
              event.preventDefault()
              navigate(recordClientHref(target))
            }}
          >
            {mathContent === undefined ? renderNodes(node.children, key) : mathContent}
          </Link>
        )
      }
      if (node.type === 'annotation')
        if (interactionMode !== 'full') {
          return (
            <Fragment key={key}>
              {mathContent === undefined ? renderNodes(node.children, key) : mathContent}
            </Fragment>
          )
        } else {
          // Only the neutral range owns a HoverCard. Its labels and links are siblings.
          if ('fragment' in node)
            return <AnnotationLabel key={key}>{renderNodes(node.children, key)}</AnnotationLabel>
          const parts = splitInteractive(node)
          const label = mathContent ?? renderNodes(parts ? parts.nodes : node.children, key)
          return (
            <Annotation key={key} note={node.note}>
              {parts ? label : <AnnotationLabel>{label}</AnnotationLabel>}
              {parts && (!parts.linked || mathContent !== undefined) && (
                <AnnotationLabel>
                  <span role="img" aria-label="查看注释">
                    ※
                  </span>
                </AnnotationLabel>
              )}
            </Annotation>
          )
        }
      if (node.type === 'media') return <MediaRenderer key={`${key}:${node.src}`} node={node} />
      if (node.type === 'latex')
        return (
          <Suspense key={`${key}:${node.source}`} fallback={<span className="record-latex" />}>
            <LatexRenderer
              source={node.source}
              mathSource={node.mathSource}
              markers={node.markers}
              displayMode={!preview && node.displayMode === 'block'}
              renderMarker={(className, content) => {
                const marker = node.markers?.find((item) => item.className === className)
                return marker && !plainMath?.has(marker.node)
                  ? renderNodes([marker.node], `${key}-math`, content)
                  : content
              }}
            />
          </Suspense>
        )
      const geometry = tableGeometry(node.rows)
      return (
        <div
          key={key}
          className={`record-table-scroll${geometry.hasMedia ? ' record-table-scroll--media' : ''}`}
          data-columns={geometry.columnCount}
          style={{ '--record-table-preferred-width': geometry.preferredWidth } as CSSProperties}
        >
          <Table
            aria-label="记录表格"
            className="w-[min(100%,var(--record-table-preferred-width))] table-fixed text-[1em] leading-[1.55]"
          >
            <colgroup>
              {geometry.columns.map((column) => (
                <col
                  key={`${key}-${column.id}`}
                  style={{ '--record-table-column-width': column.width } as CSSProperties}
                />
              ))}
            </colgroup>
            <TableBody>
              {node.rows.map((row, rowPosition) => {
                const rowKey = `${key}-row-${rowPosition}`
                return (
                  <TableRow key={rowKey}>
                    {row.map((cell, cellPosition) => {
                      const cellKey = `${rowKey}-cell-${cellPosition}`
                      const hasMedia = containsImage(cell)
                      return (
                        <TableCell
                          key={cellKey}
                          className={tableCellClassName(geometry.columnCount, hasMedia)}
                          data-media={hasMedia || undefined}
                        >
                          {renderNodes(cell, cellKey)}
                        </TableCell>
                      )
                    })}
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
      )
    })

  if (preview) return <>{renderNodes(parseMarkup(content), 'preview')}</>
  return (
    <div className={`record-markup ${className}`}>
      {layout.map((part) =>
        part.type === 'inline' ? (
          <span className="record-markup-run" key={part.key}>
            {renderNodes(part.nodes, part.key)}
          </span>
        ) : (
          <div
            className={`record-markup-block ${part.styles?.map((style) => `record-${style === 'hide' ? 'redacted' : style === 'under' ? 'underline' : style === 'del' ? 'delete' : style}`).join(' ') || ''}`}
            key={part.key}
          >
            {renderNodes([part.node], part.key)}
          </div>
        ),
      )}
    </div>
  )
}

type QuizCorrection = { wrongText: string; correctText: string }

function QuizAnswerBlank({ answer, revealed }: { answer: string; revealed: boolean }) {
  return (
    <span className={`quiz-answer-blank${revealed ? ' is-revealed' : ''}`}>
      <span className="quiz-answer-blank-text" aria-hidden={!revealed}>
        {answer}
      </span>
      {!revealed && <span className="sr-only">此处挖空</span>}
    </span>
  )
}

function decorateQuizText({
  value,
  keyPrefix,
  corrections,
  revealed,
}: {
  value: string
  keyPrefix: string
  corrections: QuizCorrection[]
  revealed: boolean
}) {
  if (!revealed || !corrections.length) return value
  const output: ReactNode[] = []
  let cursor = 0
  let segment = 0
  while (cursor < value.length) {
    const candidates = corrections
      .filter((item) => item.wrongText)
      .map((item) => ({ item, index: value.indexOf(item.wrongText, cursor) }))
      .filter((item) => item.index >= 0)
      .sort((left, right) => left.index - right.index)
    const next = candidates[0]
    if (!next) break
    if (next.index > cursor)
      output.push(
        <Fragment key={`${keyPrefix}-before-${segment}`}>
          {value.slice(cursor, next.index)}
        </Fragment>,
      )
    output.push(
      <span className="quiz-judge-correction" key={`${keyPrefix}-correction-${segment}`}>
        <span className="quiz-judge-wrong">{next.item.wrongText}</span>
        <span className="quiz-judge-answer">{next.item.correctText}</span>
      </span>,
    )
    cursor = next.index + next.item.wrongText.length
    segment += 1
  }
  if (!output.length) return value
  if (cursor < value.length)
    output.push(<Fragment key={`${keyPrefix}-after`}>{value.slice(cursor)}</Fragment>)
  return output
}

export function QuizMarkupContent({
  content,
  blankReference,
  corrections = [],
  revealed = false,
}: {
  content: string
  blankReference?: { kind: 'person' | 'quote'; id: string; label: string }
  corrections?: QuizCorrection[]
  revealed?: boolean
}) {
  const tree = useMemo(() => parseQuizMarkup(content, blankReference), [blankReference, content])
  const { hideProfanity } = useContentPreferences()
  const renderMathMarker = (nodes: QuizMarkupNode[], content: ReactNode): ReactNode => {
    const node = nodes.length === 1 ? nodes[0] : null
    if (node?.type !== 'style') return content
    const children = renderMathMarker(node.children, content)
    if (node.style === 'del') return <del className="record-delete">{children}</del>
    return (
      <span className={`record-${node.style === 'under' ? 'underline' : node.style}`}>
        {children}
      </span>
    )
  }
  const renderNodes = (nodes: QuizMarkupNode[], path: string): ReactNode =>
    nodes.map((node, position) => {
      const key = `${path}-${node.type}-${position}`
      if (node.type === 'blank')
        return (
          <QuizAnswerBlank
            key={key}
            answer={filterProfanity(node.answer, hideProfanity)}
            revealed={revealed}
          />
        )
      if (node.type === 'text')
        return (
          <Fragment key={key}>
            {decorateQuizText({
              value: filterProfanity(node.value, hideProfanity),
              keyPrefix: key,
              corrections,
              revealed,
            })}
          </Fragment>
        )
      if (node.type === 'style') {
        const children = renderNodes(node.children, key)
        if (node.style === 'del')
          return (
            <del key={key} className="record-delete">
              {children}
            </del>
          )
        return (
          <span key={key} className={`record-${node.style === 'under' ? 'underline' : node.style}`}>
            {children}
          </span>
        )
      }
      if (node.type === 'latex')
        return (
          <Suspense key={`${key}:${node.source}`} fallback={<span className="record-latex" />}>
            <LatexRenderer
              source={node.source}
              mathSource={node.mathSource}
              markers={node.markers}
              displayMode={node.displayMode === 'block'}
              renderMarker={(className, content) => {
                const marker = node.markers?.find((item) => item.className === className)
                return marker ? renderMathMarker(marker.nodes, content) : content
              }}
            />
          </Suspense>
        )
      const geometry = tableGeometry(node.rows)
      return (
        <div
          key={key}
          className="record-table-scroll quiz-markup-table"
          data-columns={geometry.columnCount}
          style={{ '--record-table-preferred-width': geometry.preferredWidth } as CSSProperties}
        >
          <Table
            aria-label="题目表格"
            className="!w-[min(100%,var(--record-table-preferred-width))] !min-w-0 !max-w-full table-fixed text-[1em] leading-[1.55]"
          >
            <colgroup>
              {geometry.columns.map((column) => (
                <col
                  key={`${key}-${column.id}`}
                  style={{ '--record-table-column-width': column.width } as CSSProperties}
                />
              ))}
            </colgroup>
            <TableBody>
              {node.rows.map((row, rowPosition) => {
                const rowKey = `${key}-row-${rowPosition}`
                return (
                  <TableRow key={rowKey}>
                    {row.map((cell, cellPosition) => {
                      const cellKey = `${rowKey}-cell-${cellPosition}`
                      return (
                        <TableCell
                          key={cellKey}
                          className={tableCellClassName(geometry.columnCount, false)}
                        >
                          {renderNodes(cell, cellKey)}
                        </TableCell>
                      )
                    })}
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
      )
    })

  return <div className="record-markup quiz-safe-markup">{renderNodes(tree, 'quiz-root')}</div>
}
