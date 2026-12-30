import { connectionPreview, extractParticipantIds, previewText } from '../../lib/markup.ts'
import { recordStableKey } from '../../lib/record-identity.ts'
import { visibleRecords } from '../../lib/record-stream.ts'
import type { Person, RecordItem } from '../../types/domain.ts'

export type Step = { from: string; to: string; record: RecordItem }
export type Graph = ReturnType<typeof buildGraph>

export function buildGraph(records: RecordItem[], people: Person[], full: boolean) {
  const names = new Map<string, Person>()
  const ids = new Map<string, string>()
  for (const person of people) {
    if (!person.name.trim()) continue
    names.set(person.id, person)
    ids.set(person.id, person.id)
    if (person.archiveId) ids.set(person.archiveId, person.id)
  }
  const appearances = new Map<string, RecordItem[]>()
  const edges = new Map<string, Map<string, RecordItem[]>>()
  for (const record of visibleRecords(records, full)) {
    const group = new Set<string>()
    for (const marker of extractParticipantIds(record.content)) {
      const id = ids.get(marker)
      if (id) group.add(id)
    }
    for (const id of group) {
      const rows = appearances.get(id) ?? []
      rows.push(record)
      appearances.set(id, rows)
      const adjacent = edges.get(id) ?? new Map<string, RecordItem[]>()
      for (const other of group) {
        if (id === other) continue
        const evidence = adjacent.get(other) ?? []
        evidence.push(record)
        adjacent.set(other, evidence)
      }
      edges.set(id, adjacent)
    }
  }
  return { names, edges, appearances }
}

// Every discovered vertex remembers one real edge from the preceding BFS layer.
export function explore(graph: Graph, start: string, blocked = new Set<string>()) {
  const queue = [start]
  const distances = new Map([[start, 0]])
  const parents = new Map<string, Step>()
  for (const from of queue) {
    for (const [to, evidence] of graph.edges.get(from) ?? []) {
      if (!evidence[0] || blocked.has(to) || distances.has(to)) continue
      distances.set(to, (distances.get(from) ?? 0) + 1)
      parents.set(to, { from, to, record: evidence[0] })
      queue.push(to)
    }
  }
  return { distances, parents }
}

function pathTo(parents: Map<string, Step>, goal: string) {
  const path: Step[] = []
  for (let edge = parents.get(goal); edge; edge = parents.get(edge.from)) path.unshift(edge)
  return path
}

export function remainingPath(graph: Graph, start: string, goal: string, path: Step[]) {
  const current = path.at(-1)?.to ?? start
  return pathTo(explore(graph, current, new Set(path.map((step) => step.from))).parents, goal)
}

const endpoints = new WeakMap<Graph, Map<string, ReturnType<typeof explore>>>()

export function endpointSearch(graph: Graph, start: string) {
  const index = endpoints.get(graph) ?? new Map<string, ReturnType<typeof explore>>()
  endpoints.set(graph, index)
  const search = index.get(start) ?? explore(graph, start)
  index.set(start, search)
  return { ...search, goals: [...search.distances].filter(([, d]) => d >= 2 && d <= 6) }
}

const keys = new WeakMap<RecordItem, string>()
export function evidenceKey(row: RecordItem) {
  const cached = keys.get(row)
  if (cached) return cached
  const key = `${row.date}|${previewText(connectionPreview(row.content)).replace(/\s/g, '')}`
  keys.set(row, key)
  return key
}

export function edgeRecords(graph: Graph, from: string, to: string, random: () => number) {
  return shuffled(graph.edges.get(from)?.get(to) ?? [], random)
}

// Enumerate bounded alternatives, pruning any prefix that cannot finish in time.
// Only exam generation needs full trails. Free play expands just the next hop.
export function* boundedRoutes(
  graph: Graph,
  start: string,
  goal: string,
  length: number,
  back: Map<string, number>,
  random: () => number,
  avoid = new Set<string>(),
) {
  const path = [start]
  const adjacent = new Map<string, string[]>()
  // After taking a witness its intermediates no longer lead to a new
  // independent branch. Recompute the remaining bound once per witness.
  let excluded = 0
  let bounds = back
  function* visit(id: string): Generator<string[]> {
    if (id === goal) {
      if (path.length === length + 1) yield [...path]
      return
    }
    if (excluded !== avoid.size) {
      excluded = avoid.size
      bounds = explore(graph, goal, avoid).distances
    }
    const left = length - path.length
    if ((bounds.get(id) ?? Infinity) > left + 1) return
    if (left === 0) {
      if (graph.edges.get(id)?.has(goal)) yield [...path, goal]
      return
    }
    let options = adjacent.get(id)
    if (!options) {
      options = shuffled(graph.edges.get(id)?.keys() ?? [], random)
      adjacent.set(id, options)
    }
    for (const next of options) {
      if (
        path.includes(next) ||
        (bounds.get(next) ?? Infinity) > left ||
        (next === goal && left > 0) ||
        avoid.has(next)
      )
        continue
      path.push(next)
      yield* visit(next)
      path.pop()
      if (avoid.has(id)) return
      if (excluded !== avoid.size) {
        excluded = avoid.size
        bounds = explore(graph, goal, avoid).distances
        if ((bounds.get(id) ?? Infinity) > left + 1) return
      }
    }
  }
  yield* visit(start)
}

export function connectionRound(graph: Graph, random = Math.random, previous?: Step[]) {
  const starts = [...graph.edges.keys()]
  const offset = Math.floor(random() * starts.length)
  for (let i = 0; i < starts.length; i++) {
    const start = starts[(i + offset) % starts.length]
    if (!start) continue
    const { goals, parents } = endpointSearch(graph, start)
    const available = (goal: string) =>
      !(
        previous &&
        ((start === previous[0]?.from && goal === previous.at(-1)?.to) ||
          (goal === previous[0]?.from && start === previous.at(-1)?.to))
      )
    const best = goals.filter(([goal]) => available(goal))
    if (!best.length) continue
    const goal = best[Math.floor(random() * best.length)]?.[0]
    if (!goal) continue
    return pathTo(parents, goal)
  }
  return []
}

export function moves(graph: Graph, start: string, goal: string, path: Step[]) {
  const current = path.at(-1)?.to ?? start
  // Removing the visited vertices first avoids offering a branch whose only exit is a loop.
  const { distances } = explore(graph, goal, new Set([start, ...path.map((edge) => edge.to)]))
  const choices = new Map<RecordItem, string[]>()
  for (const [next, records] of graph.edges.get(current) ?? []) {
    if (!distances.has(next)) continue
    for (const record of records) {
      const options = choices.get(record) ?? []
      options.push(next)
      choices.set(record, options)
    }
  }
  return choices
}

export function shuffled<T>(values: Iterable<T>, random: () => number) {
  const items = [...values]
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    const a = items[i]
    const b = items[j]
    if (a === undefined || b === undefined) continue
    items[i] = b
    items[j] = a
  }
  return items
}

export function connectionChoices(
  graph: Graph,
  start: string,
  goal: string,
  path: Step[],
  random = Math.random,
) {
  const current = path.at(-1)?.to ?? start
  const people = new Set<string>()
  const records = new Map<string, RecordItem>()
  if (current === goal) return { people: [], records: [] }
  const { distances } = explore(graph, goal, new Set([start, ...path.map((s) => s.to)]))
  const neighbors = graph.edges.get(current)
  const candidates = shuffled(neighbors?.keys() ?? [], random).filter((id) => distances.has(id))
  const coverage = new Map<RecordItem, number>()
  for (const id of candidates)
    for (const row of neighbors?.get(id) ?? []) coverage.set(row, (coverage.get(row) ?? 0) + 1)
  const lengths = new Set<number>()
  // Pick a real edge for each new distance first, then fill from other reachable branches.
  while (people.size < 4) {
    const priority = (id: string) => {
      const d = distances.get(id) ?? 0
      return !people.size ? d : (lengths.has(d) ? 1 : 0) - d / (distances.size + 1)
    }
    candidates.sort((a, b) => priority(a) - priority(b))
    let found = false
    for (const id of candidates) {
      if (people.has(id)) continue
      const rows = edgeRecords(graph, current, id, random).sort(
        (a, b) => (coverage.get(b) ?? 0) - (coverage.get(a) ?? 0),
      )
      const row =
        rows.find((r) => !records.has(evidenceKey(r))) ||
        rows.find((r) => records.get(evidenceKey(r)) === r)
      if (!row) continue
      people.add(id)
      lengths.add(distances.get(id) ?? 0)
      records.set(evidenceKey(row), row)
      found = true
      break
    }
    if (!found) break
  }
  const extra = shuffled(coverage.keys(), random)
  for (const row of extra) {
    if (records.size === 6) break
    if (
      [...people].some((id) => neighbors?.get(id)?.includes(row)) &&
      !records.has(evidenceKey(row))
    )
      records.set(evidenceKey(row), row)
  }
  return { people: shuffled(people, random), records: shuffled(records.values(), random) }
}

export function sharesRecord(graph: Graph, from: string, to: string, record: RecordItem) {
  const key = recordStableKey(record)
  return (
    graph.edges
      .get(from)
      ?.get(to)
      ?.some((row) => recordStableKey(row) === key) ?? false
  )
}
