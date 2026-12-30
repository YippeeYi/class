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
  const keys = new Set<string>()
  for (const record of visibleRecords(records, full)) {
    const key = recordStableKey(record)
    if (keys.has(key)) continue
    keys.add(key)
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
export function explore(
  graph: Graph,
  start: string,
  blocked = new Set<string>(),
  used?: Set<string>,
) {
  const queue = [start]
  const distances = new Map([[start, 0]])
  const parents = new Map<string, Step>()
  for (const from of queue) {
    for (const [to, evidence] of graph.edges.get(from) ?? []) {
      if (blocked.has(to) || distances.has(to)) continue
      const record = used?.size ? evidence.find((r) => !used.has(recordStableKey(r))) : evidence[0]
      if (!record) continue
      distances.set(to, (distances.get(from) ?? 0) + 1)
      parents.set(to, { from, to, record })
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
  if (current === goal || path.some((step) => step.from === goal)) return []
  return pathTo(
    explore(
      graph,
      current,
      new Set(path.map((step) => step.from)),
      new Set(path.map((s) => recordStableKey(s.record))),
    ).parents,
    goal,
  )
}

const endpoints = new WeakMap<Graph, Map<string, ReturnType<typeof explore>>>()

export function endpointSearch(graph: Graph, start: string) {
  const index = endpoints.get(graph) ?? new Map<string, ReturnType<typeof explore>>()
  endpoints.set(graph, index)
  const search = index.get(start) ?? explore(graph, start)
  index.set(start, search)
  return { ...search, goals: [...search.distances].filter(([, d]) => d >= 2) }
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

// A record is a clique. Reusing one in a shortest suffix would allow a
// shortcut. Only the proposed first record can conflict with that suffix.
export function branches(graph: Graph, start: string, goal: string, path: Step[] = []) {
  const current = path.at(-1)?.to ?? start
  const blocked = new Set([start, ...path.map((s) => s.to)])
  const routes = new Map<string, Step[][]>()
  if (blocked.has(goal)) return routes
  const used = new Set(path.map((s) => recordStableKey(s.record)))
  const base = explore(graph, goal, blocked, used)
  const alternatives = new Map<string, typeof base>()
  for (const [to, records] of graph.edges.get(current) ?? []) {
    if (!base.distances.has(to)) continue
    const suffix = pathTo(base.parents, to)
    const occupied = new Set(suffix.map((s) => recordStableKey(s.record)))
    for (const record of records) {
      const key = recordStableKey(record)
      if (used.has(key)) continue
      let back = suffix
      if (occupied.has(key)) {
        let other = alternatives.get(key)
        if (!other) {
          other = explore(graph, goal, blocked, new Set([...used, key]))
          alternatives.set(key, other)
        }
        if (!other.distances.has(to)) continue
        back = pathTo(other.parents, to)
      }
      const options = routes.get(to) ?? []
      options.push([
        { from: current, to, record },
        ...back.map((s) => ({ from: s.to, to: s.from, record: s.record })).reverse(),
      ])
      routes.set(to, options)
    }
  }
  return routes
}

const eligible = new WeakMap<Graph, Map<string, boolean>>()
function twoEnds(graph: Graph, a: string, b: string) {
  const cache = eligible.get(graph) ?? new Map<string, boolean>()
  eligible.set(graph, cache)
  const key = JSON.stringify([a, b].sort())
  let ok = cache.get(key)
  if (ok === undefined) {
    ok = branches(graph, a, b).size >= 2 && branches(graph, b, a).size >= 2
    cache.set(key, ok)
  }
  return ok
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
    const firstIndex = Math.floor(random() * best.length)
    for (let j = 0; j < best.length; j++) {
      const goal = best[(j + firstIndex) % best.length]?.[0]
      if (goal && twoEnds(graph, start, goal)) return pathTo(parents, goal)
    }
  }
  return []
}

export function moves(graph: Graph, start: string, goal: string, path: Step[]) {
  const choices = new Map<RecordItem, string[]>()
  for (const [id, paths] of branches(graph, start, goal, path)) {
    for (const [first] of paths)
      if (first) {
        const options = choices.get(first.record) ?? []
        options.push(id)
        choices.set(first.record, options)
      }
  }
  return choices
}

export function legalMove(
  graph: Graph,
  start: string,
  goal: string,
  path: Step[],
  person: string,
  row: RecordItem,
) {
  const key = recordStableKey(row)
  return (
    branches(graph, start, goal, path)
      .get(person)
      ?.some(([step]) => step && recordStableKey(step.record) === key) ?? false
  )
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
  const routes = branches(graph, start, goal, path)
  const people = new Set<string>()
  const rows = new Set<RecordItem>()
  const summaries = new Set<string>()
  const all = shuffled([...routes.values()].flat(), random)
  const coverage = new Map<RecordItem, number>()
  for (const [s] of all) if (s) coverage.set(s.record, (coverage.get(s.record) ?? 0) + 1)
  const add = (s: Step) => {
    people.add(s.to)
    rows.add(s.record)
    summaries.add(evidenceKey(s.record))
  }
  // One shortest continuation first. Prefer longer alternatives and evidence
  // covering several neighbours, then shuffle both displays independently.
  all.sort((a, b) => a.length - b.length)
  if (all[0]?.[0]) add(all[0][0])
  all.sort(
    (a, b) =>
      b.length - a.length ||
      ((b[0] && coverage.get(b[0].record)) ?? 0) - ((a[0] && coverage.get(a[0].record)) ?? 0),
  )
  for (const [s] of all) {
    if (people.size === 4) break
    if (!s || people.has(s.to)) continue
    if (!rows.has(s.record) && summaries.has(evidenceKey(s.record))) continue
    add(s)
  }
  if (people.size < 2 && routes.size >= 2) {
    const other = all.find(([s]) => s && !people.has(s.to))?.[0]
    if (other) add(other)
  }
  for (const [s] of shuffled(all, random)) {
    if (rows.size === 6) break
    if (s && people.has(s.to) && !summaries.has(evidenceKey(s.record))) add(s)
  }
  return { people: shuffled(people, random), records: shuffled(rows, random) }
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
