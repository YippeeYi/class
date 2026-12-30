import type { Person, RecordItem } from '@/types/domain'

import { unique } from './archive.ts'
import { recordAnchorId } from './record-identity.ts'

export type MarkupNode =
  | { type: 'text'; value: string }
  | {
      type: 'style'
      style: 'del' | 'under' | 'sup' | 'sub' | 'red' | 'hide' | 'center' | 'right'
      children: MarkupNode[]
    }
  | {
      type: 'reference'
      kind: 'person' | 'author' | 'quote' | 'record' | 'material'
      id: string
      labelSource: string
      children: MarkupNode[]
    }
  | { type: 'annotation'; note: string; children: MarkupNode[] }
  | { type: 'media'; mediaType: 'image' | 'video'; src: string }
  | {
      type: 'latex'
      source: string
      displayMode?: 'block'
      mathSource?: string
      markers?: LatexMarker[]
    }
  | { type: 'table'; rows: MarkupNode[][][] }

export type LatexMarker = {
  className: string
  node: Extract<MarkupNode, { type: 'style' | 'reference' | 'annotation' }>
}

export type QuizMarkupNode =
  | { type: 'placeholder'; value: '〔隐藏〕' | '〔视频〕' | '〔插图〕' }
  | { type: 'text'; value: string }
  | {
      type: 'style'
      style: Extract<MarkupNode, { type: 'style' }>['style']
      children: QuizMarkupNode[]
    }
  | { type: 'blank'; answer: string }
  | {
      type: 'latex'
      source: string
      displayMode?: 'block'
      mathSource?: string
      markers?: Array<{ className: string; nodes: QuizMarkupNode[] }>
    }
  | { type: 'table'; rows: QuizMarkupNode[][][] }

export type MarkupReferences = {
  participantIds: string[]
  extraAuthorIds: string[]
  quoteIds: string[]
  materialIds: string[]
  illustrationPaths: string[]
  personMarkers: Array<{ id: string; label: string }>
  quoteMarkers: Array<{ id: string; quote: string; label: string }>
}

const treeCache = new Map<string, MarkupNode[]>()
const referenceCache = new Map<string, MarkupReferences>()

function escapedAt(source: string, index: number) {
  let slashes = 0
  for (let cursor = index - 1; cursor >= 0 && source[cursor] === '\\'; cursor -= 1) slashes += 1
  return slashes % 2 === 1
}

function balancedEnd(source: string, start: number) {
  if (/^\[\[(?:illu|video):/.test(source.slice(start, start + 9))) {
    const end = source.indexOf(']]', start + 2)
    return end < 0 ? -1 : end + 2
  }
  let depth = 1
  for (let index = start + 2; index < source.length - 1; index += 1) {
    if (!escapedAt(source, index) && source.startsWith('[[', index)) {
      if (/^\[\[(?:illu|video):/.test(source.slice(index, index + 9))) {
        const end = source.indexOf(']]', index + 2)
        if (end < 0) return -1
        index = end + 1
        continue
      }
      depth += 1
      index += 1
    } else if (!escapedAt(source, index) && source.startsWith(']]', index)) {
      depth -= 1
      if (depth === 0) return index + 2
      index += 1
    }
  }
  return -1
}

function separatorIndex(source: string) {
  let depth = 0
  for (let index = 0; index < source.length; index += 1) {
    if (escapedAt(source, index)) continue
    if (source.startsWith('[[', index)) {
      depth += 1
      index += 1
    } else if (source.startsWith(']]', index) && depth > 0) {
      depth -= 1
      index += 1
    } else if (source[index] === '|' && depth === 0) return index
  }
  return -1
}

function splitOnce(source: string) {
  const index = separatorIndex(source)
  return index < 0 ? null : ([source.slice(0, index), source.slice(index + 1)] as const)
}

function splitAll(source: string) {
  const result: string[] = []
  let rest = source
  while (rest) {
    const index = separatorIndex(rest)
    if (index < 0) break
    result.push(rest.slice(0, index))
    rest = rest.slice(index + 1)
  }
  result.push(rest)
  return result
}

function mediaPath(value: string, mediaType: 'image' | 'video') {
  const raw = value.trim()
  const hasControlCharacter = Array.from(raw).some((character) => {
    const code = character.charCodeAt(0)
    return code < 32 || code === 127
  })
  if (
    !raw ||
    /[\\?#%|]/.test(raw) ||
    hasControlCharacter ||
    /^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(raw)
  )
    return ''
  const hidden = raw.startsWith('hidden/')
  const file = hidden ? raw.slice(7) : raw
  const extension =
    mediaType === 'image' ? /\.(?:png|jpe?g|gif|webp|svg)$/i : /\.(?:mp4|webm|ogg)$/i
  if (!file || file.includes('/') || !extension.test(file)) return ''
  return `${hidden ? 'hidden/' : ''}data/attachments/${file}`
}

function textNode(value: string): MarkupNode {
  return { type: 'text', value }
}

function latexNode(source: string, displayMode: boolean, depth = 0): MarkupNode {
  const base: Extract<MarkupNode, { type: 'latex' }> = displayMode
    ? { type: 'latex', source, displayMode: 'block' }
    : { type: 'latex', source }
  if (!source.includes('[[')) return base
  const nodes = parseNodes(source, depth + 1, true)
  const markers: LatexMarker[] = []
  let prefix = 'classrecordmathmarker'
  while (source.includes(prefix)) prefix += 'x'
  const compile = (children: MarkupNode[]): string | null => {
    let result = ''
    for (const node of children) {
      if (node.type === 'text') {
        result += node.value
        continue
      }
      if (node.type !== 'style' && node.type !== 'reference' && node.type !== 'annotation')
        return null
      if (node.type === 'style' && (node.style === 'center' || node.style === 'right')) return null
      const inner = compile(node.children)
      if (inner === null) return null
      if (node.type === 'style' && (node.style === 'sup' || node.style === 'sub')) {
        result += `${node.style === 'sup' ? '^' : '_'}{${inner}}`
        continue
      }
      const className = `${prefix}${markers.length}`
      markers.push({ className, node })
      result += `\\htmlClass{${className}}{${inner}}`
    }
    return result
  }
  const mathSource = compile(nodes)
  return mathSource && mathSource !== source ? { ...base, mathSource, markers } : base
}

function decorateLatex(node: MarkupNode, displayMode: boolean): MarkupNode | null {
  if (node.type === 'text') return node.value.trim() ? latexNode(node.value, displayMode) : null
  if (node.type !== 'style' && node.type !== 'reference' && node.type !== 'annotation') return null
  const onlyChild = node.children.length === 1 ? node.children[0] : null
  if (!onlyChild) return null
  const child = decorateLatex(onlyChild, displayMode)
  return child ? { ...node, children: [child] } : null
}

function parseSquare(
  body: string,
  raw: string,
  depth: number,
  preserveEscapes = false,
  inScript = false,
): MarkupNode {
  if (depth > 24) return textNode(raw)
  const colon = body.indexOf(':')
  if (colon < 1) return textNode(raw)
  const kind = body.slice(0, colon)
  const payload = body.slice(colon + 1)
  if (kind === 'latex' || kind === 'latex-block') {
    const trimmed = payload.trim()
    if (!trimmed) return textNode(raw)
    const nestedEnd = trimmed.startsWith('[[') ? balancedEnd(trimmed, 0) : -1
    if (nestedEnd === trimmed.length) {
      const nested = parseSquare(trimmed.slice(2, -2), trimmed, depth + 1, true)
      const decorated = decorateLatex(nested, kind === 'latex-block')
      if (decorated) return decorated
      const inline = latexNode(payload, kind === 'latex-block', depth)
      return inline.type === 'latex' && inline.markers?.length ? inline : textNode(raw)
    }
    return latexNode(payload, kind === 'latex-block', depth)
  }
  if (kind === 'illu' || kind === 'video') {
    const mediaType = kind === 'illu' ? 'image' : 'video'
    const src = mediaPath(payload, mediaType)
    return src ? { type: 'media', mediaType, src } : textNode(raw)
  }
  const styles = new Set(['del', 'under', 'sup', 'sub', 'red', 'hide', 'center', 'right'])
  if (styles.has(kind) && payload) {
    return {
      type: 'style',
      style: kind as Extract<MarkupNode, { type: 'style' }>['style'],
      children: parseNodes(
        payload,
        depth + 1,
        preserveEscapes,
        inScript || kind === 'sup' || kind === 'sub',
      ),
    }
  }
  if (kind === 'table') {
    const parts = splitAll(payload)
    const dimensions = /^(\d{1,2})x(\d{1,2})$/.exec(parts.shift() || '')
    if (!dimensions) return textNode(raw)
    const rowCount = Math.max(1, Math.min(30, Number(dimensions[1])))
    const columnCount = Math.max(1, Math.min(12, Number(dimensions[2])))
    const rows = Array.from({ length: rowCount }, (_, row) =>
      Array.from({ length: columnCount }, (_, column) =>
        parseNodes(parts[row * columnCount + column] || '', depth + 1, preserveEscapes, inScript),
      ),
    )
    return { type: 'table', rows }
  }
  const pair = splitOnce(payload)
  if (!pair) return textNode(raw)
  const [first, second] = pair
  if (
    ['person', 'author', 'quote', 'record', 'material'].includes(kind) &&
    /^[a-zA-Z0-9_.-]+$/.test(first)
  ) {
    return {
      type: 'reference',
      kind: kind as Extract<MarkupNode, { type: 'reference' }>['kind'],
      id: first.replace(kind === 'record' ? /\.json$/i : /$^/, ''),
      labelSource: second,
      children: parseNodes(second, depth + 1, preserveEscapes, inScript),
    }
  }
  if (kind === 'anno')
    return {
      type: 'annotation',
      note: first,
      // The old LaTeX migration unwrapped circled footnote labels.
      children:
        !preserveEscapes && !inScript && /^[①-⑳]$/u.test(second)
          ? [scriptRun(textNode(second), 'sup')]
          : parseNodes(second, depth + 1, preserveEscapes, inScript),
    }
  return textNode(raw)
}

// Keep deletion at the surrounding text baseline even when the author
// placed the script outside the deletion. Preserve one control per label.
function scriptRun(node: MarkupNode, style: 'sup' | 'sub'): MarkupNode {
  if ('children' in node)
    return { ...node, children: node.children.map((child) => scriptRun(child, style)) }
  return { type: 'style', style, children: [node] }
}

function parseNodes(
  source: string,
  depth = 0,
  preserveEscapes = false,
  inScript = false,
): MarkupNode[] {
  if (depth > 24) return [textNode(source)]
  const nodes: MarkupNode[] = []
  let plain = ''
  const flush = () => {
    if (plain) nodes.push(textNode(plain))
    plain = ''
  }
  for (let index = 0; index < source.length; ) {
    if (
      !preserveEscapes &&
      source[index] === '\\' &&
      index + 1 < source.length &&
      '\\|[]'.includes(source[index + 1] || '')
    ) {
      plain += source[index + 1]
      index += 2
      continue
    }
    if (source.startsWith('[[', index) && (!preserveEscapes || !escapedAt(source, index))) {
      const end = balancedEnd(source, index)
      if (end > 0) {
        const raw = source.slice(index, end)
        const node = parseSquare(raw.slice(2, -2), raw, depth, preserveEscapes, inScript)
        // The remaining legacy footnote follows prose just before punctuation
        // and a person reference. Leave numbered lists and adjacent digits alone.
        const footnote =
          depth === 0 && node.type === 'reference' && node.kind === 'person'
            ? /\p{Script=Han}([①-⑳])(\p{Po})$/u.exec(plain)
            : null
        if (footnote?.[1] && footnote[2]) {
          plain = plain.slice(0, -footnote[1].length - footnote[2].length)
          flush()
          nodes.push(scriptRun(textNode(footnote[1]), 'sup'))
          plain = footnote[2]
        }
        flush()
        if (
          !preserveEscapes &&
          node.type === 'style' &&
          (node.style === 'sup' || node.style === 'sub') &&
          raw.includes('[[del:')
        ) {
          for (const child of node.children) nodes.push(scriptRun(child, node.style))
        } else nodes.push(node)
        index = end
        continue
      }
    }
    plain += source[index]
    index += 1
  }
  flush()
  return nodes
}

/** Rewrite only balanced, recognized markers, preserving the spelling of every untouched span. */
type ArchiveMarkerProjection = {
  media: (kind: 'illu' | 'video', key: string) => string
  reference: (
    kind: 'person' | 'author' | 'record' | 'material' | 'quote',
    key: string,
    label: string,
  ) => string
}
export function projectMarkup(
  source: string,
  operation: 'unwrap-quotes' | 'omit-hidden' | ArchiveMarkerProjection,
): string {
  if (operation === 'omit-hidden' && !source.includes('[[hide:')) return source
  function rewrite(input: string, depth: number): string {
    if (depth > 24) return input
    let result = ''
    let offset = 0
    while (offset < input.length) {
      const start = input.indexOf('[[', offset)
      if (start < 0) return result + input.slice(offset)
      result += input.slice(offset, start)
      const end = escapedAt(input, start) ? -1 : balancedEnd(input, start)
      if (end < 0) {
        result += input[start]
        offset = start + 1
        continue
      }
      const raw = input.slice(start, end)
      const body = raw.slice(2, -2)
      const node = parseSquare(body, raw, depth)
      const colon = body.indexOf(':')
      const kind = body.slice(0, colon)
      if (typeof operation === 'object' && (kind === 'illu' || kind === 'video')) {
        result += operation.media(kind, body.slice(colon + 1))
      } else if (typeof operation === 'object' && node.type === 'reference') {
        result += operation.reference(node.kind, node.id, rewrite(node.labelSource, depth + 1))
      } else if (operation === 'omit-hidden' && node.type === 'style' && node.style === 'hide') {
        result += ''
      } else if (
        operation === 'unwrap-quotes' &&
        node.type === 'reference' &&
        node.kind === 'quote'
      ) {
        result += rewrite(node.labelSource, depth + 1)
      } else if (node.type === 'text' || node.type === 'media') {
        result += raw
      } else {
        result += `[[${rewrite(body, depth + 1)}]]`
      }
      offset = end
    }
    return result
  }
  return rewrite(source, 0)
}

export function clearMarkupCaches() {
  treeCache.clear()
  referenceCache.clear()
}

export function parseMarkup(value: unknown) {
  const source = String(value ?? '')
  const cached = treeCache.get(source)
  if (cached) return cached
  const tree = parseNodes(source)
  if (treeCache.size > 2000) treeCache.clear()
  treeCache.set(source, tree)
  return tree
}

const hidden: QuizMarkupNode = { type: 'placeholder', value: '〔隐藏〕' }

/**
 * Reduce the shared record AST to the non-interactive subset that is safe in a quiz prompt.
 * Sensitive identifiers, annotation notes and media paths never enter the returned tree,
 * so they cannot leak through links, attributes, portals, copied hidden nodes or accessibility text.
 */
export type QuizMarkupRedaction = {
  replacement?: string
  kind: 'person' | 'quote'
  id: string
  label: string
}

type NormalizedQuizMarkupRedaction = QuizMarkupRedaction & { normalizedLabel: string }

function quizSafeNodes(
  nodes: MarkupNode[],
  redaction?: NormalizedQuizMarkupRedaction,
): QuizMarkupNode[] {
  return nodes.flatMap((node): QuizMarkupNode[] => {
    if (node.type === 'text')
      return [
        /\[\[(?:hide|anno|illu|video|person|record|material|quote|author):/.test(node.value)
          ? hidden
          : node,
      ]
    if (node.type === 'style') {
      if (node.style === 'hide') return [hidden]
      return [{ ...node, children: quizSafeNodes(node.children, redaction) }]
    }
    if (node.type === 'reference') {
      const visibleLabel = nodesToText(node.children).trim().normalize('NFC')
      if (
        redaction &&
        node.kind === redaction.kind &&
        node.id === redaction.id &&
        visibleLabel === redaction.normalizedLabel
      )
        return redaction.replacement
          ? [{ type: 'text', value: redaction.replacement }]
          : [{ type: 'blank', answer: redaction.label }]
      return quizSafeNodes(node.children, redaction)
    }
    if (node.type === 'annotation') return quizSafeNodes(node.children, redaction)
    if (node.type === 'media')
      return [{ type: 'placeholder', value: node.mediaType === 'image' ? '〔插图〕' : '〔视频〕' }]
    if (node.type === 'latex') {
      if ((node.mathSource || node.source).includes('[[')) return [hidden]
      if (!node.markers?.length)
        return [
          { type: 'latex', source: node.mathSource || node.source, displayMode: node.displayMode },
        ]
      if (!node.mathSource) return [hidden]
      const markers = node.markers.map((marker) => ({
        className: marker.className,
        nodes: quizSafeNodes([marker.node], redaction),
      }))
      const concealed = (nodes: QuizMarkupNode[]): boolean =>
        nodes.some(
          (item) =>
            item.type === 'blank' ||
            item.type === 'placeholder' ||
            (item.type === 'style' && concealed(item.children)),
        )
      if (markers.some((marker) => concealed(marker.nodes))) return [hidden]
      return [
        {
          type: 'latex',
          source: node.mathSource,
          displayMode: node.displayMode,
          mathSource: node.mathSource,
          markers,
        },
      ]
    }
    return [
      {
        ...node,
        rows: node.rows.map((row) => row.map((cell) => quizSafeNodes(cell, redaction))),
      },
    ]
  })
}

export function parseQuizMarkup(value: unknown, redaction?: QuizMarkupRedaction) {
  const source = String(value ?? '')
  const normalizedRedaction = redaction
    ? { ...redaction, normalizedLabel: redaction.label.trim().normalize('NFC') }
    : undefined
  // Preview parsing must not retain the source, including as a cache key.
  return quizSafeNodes(parseNodes(source), normalizedRedaction)
}

const graphemes = new Intl.Segmenter('zh', { granularity: 'grapheme' })

export function previewText(nodes: QuizMarkupNode[]): string {
  return nodes
    .map((n) => {
      if (n.type === 'style') return previewText(n.children)
      if (n.type === 'table') return n.rows.flat().map(previewText).join('')
      if (n.type === 'latex') return '◊'
      if (n.type === 'blank') return '____'
      return n.value
    })
    .join('')
}

// Slice projected leaves only. Never split a formula, placeholder or grapheme cluster.
export function previewSlice(nodes: QuizMarkupNode[], limit = 20, start = 0) {
  let offset = 0
  const end = start + limit
  function visit(nodes: QuizMarkupNode[]): QuizMarkupNode[] {
    const result: QuizMarkupNode[] = []
    for (const node of nodes) {
      if (offset > end) break
      if (node.type === 'style') {
        const children = visit(node.children)
        if (children.length) result.push({ ...node, children })
      } else if (node.type === 'table') {
        const rows = node.rows
          .map((row) => row.map(visit))
          .filter((row) => row.some((cell) => cell.length))
        if (rows.length) result.push({ type: 'table', rows })
      } else if (node.type === 'text') {
        let value = ''
        for (const { segment } of graphemes.segment(node.value)) {
          if (offset++ >= end) break
          if (offset > start) value += segment
        }
        if (value) result.push({ type: 'text', value })
      } else if (offset++ >= start && offset <= end) result.push(node)
    }
    return result
  }
  const result = visit(nodes)
  if (start > 0) result.unshift({ type: 'text', value: '…' })
  if (offset > end) result.push({ type: 'text', value: '…' })
  return result
}

export function connectionPreview(source: string) {
  return previewSlice(parseQuizMarkup(source.trim()))
}

function nodesToText(nodes: MarkupNode[]): string {
  return nodes
    .map((node) => {
      if (node.type === 'text') return node.value
      if (node.type === 'style' || node.type === 'reference' || node.type === 'annotation')
        return nodesToText(node.children)
      if (node.type === 'media' || node.type === 'latex') return ''
      return node.rows.flat().map(nodesToText).join(' ')
    })
    .join('')
}

const plainText = new WeakMap<MarkupNode[], string>()
export function stripMarkup(value: unknown) {
  const nodes = parseMarkup(projectMarkup(String(value ?? ''), 'omit-hidden'))
  const cached = plainText.get(nodes)
  if (cached !== undefined) return cached
  const text = nodesToText(nodes)
  plainText.set(nodes, text)
  return text
}

export function visiblePersonAliases(person: Pick<Person, 'name' | 'alias' | 'aliases'>) {
  const name = stripMarkup(person.name).trim()
  const aliases = [person.alias, ...(person.aliases || [])]
    .map((value) => stripMarkup(value).replace(/\s+/g, ' ').trim())
    .filter((value) => value && value !== name)
  return unique(aliases)
}

export function extractMarkupReferences(value: unknown) {
  const source = String(value ?? '')
  const cached = referenceCache.get(source)
  if (cached) return cached
  const participants = new Set<string>()
  const authors = new Set<string>()
  const quotes = new Set<string>()
  const materials = new Set<string>()
  const illustrations = new Set<string>()
  const personMarkers: MarkupReferences['personMarkers'] = []
  const quoteMarkers: MarkupReferences['quoteMarkers'] = []
  const visited = new Set<MarkupNode>()
  const visit = (nodes: MarkupNode[]) => {
    for (const node of nodes) {
      if (visited.has(node)) continue
      visited.add(node)
      if (node.type === 'reference') {
        if (node.kind === 'person') {
          participants.add(node.id)
          personMarkers.push({ id: node.id, label: node.labelSource })
        }
        if (node.kind === 'author') authors.add(node.id)
        if (node.kind === 'quote') {
          quotes.add(node.id)
          quoteMarkers.push({ id: node.id, quote: node.labelSource, label: node.labelSource })
        }
        if (node.kind === 'material') materials.add(node.id)
        visit(node.children)
      } else if (node.type === 'media') {
        if (node.mediaType === 'image') illustrations.add(node.src)
      } else if (node.type === 'style' || node.type === 'annotation') visit(node.children)
      else if (node.type === 'latex') {
        for (const marker of node.markers || []) visit([marker.node])
      } else if (node.type === 'table') node.rows.flat().forEach(visit)
    }
  }
  visit(parseMarkup(projectMarkup(source, 'omit-hidden')))
  const result = {
    participantIds: [...participants],
    extraAuthorIds: [...authors],
    quoteIds: [...quotes],
    materialIds: [...materials],
    illustrationPaths: [...illustrations],
    personMarkers,
    quoteMarkers,
  }
  if (referenceCache.size > 2000) referenceCache.clear()
  referenceCache.set(source, result)
  return result
}

export function extractParticipantIds(value: unknown) {
  return extractMarkupReferences(value).participantIds
}

export function extractMarkupMedia(value: unknown) {
  const media = new Map<string, Extract<MarkupNode, { type: 'media' }>>()
  const visit = (nodes: MarkupNode[]) => {
    for (const node of nodes) {
      if (node.type === 'media') media.set(node.src, node)
      else if (node.type === 'annotation') {
        visit(parseMarkup(node.note))
        visit(node.children)
      } else if (node.type === 'style' || node.type === 'reference') visit(node.children)
      else if (node.type === 'table') node.rows.flat().forEach(visit)
    }
  }
  visit(parseMarkup(value))
  return [...media.values()]
}

export function extractAuthorIds(record: { author?: string; content?: string }) {
  return [
    ...new Set([record.author || '', ...extractMarkupReferences(record.content).extraAuthorIds]),
  ].filter(Boolean)
}

export function extractQuoteMarkers(value: unknown) {
  const markers = extractMarkupReferences(value).quoteMarkers
  const source = String(value ?? '')
  if (!markers.length || !source.includes('[[hide:')) return markers

  // Only restore formatting inside an already visible quote. An outer blackout
  // must never create a new quote, search result or quiz candidate.
  const labels = new Map<string, string>()
  const visit = (nodes: MarkupNode[]) => {
    for (const node of nodes) {
      if (node.type === 'style' && node.style === 'hide') continue
      if (node.type === 'reference' && node.kind === 'quote' && !labels.has(node.id))
        labels.set(node.id, node.labelSource)
      if ('children' in node) visit(node.children)
      else if (node.type === 'table') node.rows.flat().forEach(visit)
    }
  }
  visit(parseMarkup(source))
  return markers.map((marker) => ({ ...marker, quote: labels.get(marker.id) ?? marker.quote }))
}

export function countTextCharacters(value: unknown) {
  return (
    stripMarkup(value).match(/[\u4e00-\u9fffA-Za-z0-9\u2460-\u2473\u3251-\u325f\u32b1-\u32bf]/g) ||
    []
  ).length
}

export function recordAnchor(record: Partial<RecordItem>) {
  return recordAnchorId(record)
}
