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

export function connectionRound(graph: Graph, random = Math.random, previous?: Step[]) {
  const starts = [...graph.edges.keys()]
  const offset = Math.floor(random() * starts.length)
  let fallback: Step[] = []
  for (let i = 0; i < starts.length; i++) {
    const start = starts[(i + offset) % starts.length]
    if (!start) continue
    const { distances, parents } = explore(graph, start)
    const available = (goal: string) =>
      !(
        previous &&
        ((start === previous[0]?.from && goal === previous.at(-1)?.to) ||
          (goal === previous[0]?.from && start === previous.at(-1)?.to))
      )
    const best = [...distances].filter(([goal, d]) => d >= 2 && d <= 4 && available(goal))
    if (!best.length) {
      const neighbors = [...parents.values()].filter(
        (edge) => edge.from === start && available(edge.to),
      )
      const adjacent = neighbors[Math.floor(random() * neighbors.length)]
      if (!fallback.length && adjacent) fallback = [adjacent]
      continue
    }
    const goal = best[Math.floor(random() * best.length)]?.[0]
    if (!goal) continue
    return pathTo(parents, goal)
  }
  return fallback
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
  const candidates = [...(neighbors?.keys() ?? [])].filter((id) => distances.has(id))
  const coverage = new Map<RecordItem, number>()
  for (const id of candidates)
    for (const row of neighbors?.get(id) ?? []) coverage.set(row, (coverage.get(row) ?? 0) + 1)
  const lengths = new Set<number>()
  const keys = new Map<RecordItem, string>()
  function key(r: RecordItem) {
    if (!keys.has(r))
      keys.set(r, r.date + '|' + previewText(connectionPreview(r.content)).replace(/\s/g, ''))
    return keys.get(r) as string
  }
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
      const rows = shuffled(neighbors?.get(id) ?? [], random).sort(
        (a, b) => (coverage.get(b) ?? 0) - (coverage.get(a) ?? 0),
      )
      const row =
        (records.size < 3 && rows.find((r) => !records.has(key(r)))) ||
        rows.find((r) => records.get(key(r)) === r)
      if (!row) continue
      people.add(id)
      lengths.add(distances.get(id) ?? 0)
      records.set(key(row), row)
      found = true
      break
    }
    if (!found) break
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
