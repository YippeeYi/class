import { extractParticipantIds } from '../../lib/markup.ts'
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

export function connectionRound(graph: Graph, random = Math.random) {
  const starts = [...graph.edges.keys()]
  const offset = Math.floor(random() * starts.length)
  let fallback: Step[] = []
  for (let i = 0; i < starts.length; i++) {
    const start = starts[(i + offset) % starts.length]
    if (!start) continue
    const { distances, parents } = explore(graph, start)
    const best = [...distances].filter(([, d]) => d >= 2 && d <= 4)
    if (!best.length) {
      const adjacent = Array.from(parents.values())[Math.floor(random() * parents.size)]
      if (!fallback.length && adjacent) fallback = [adjacent]
      continue
    }
    const goal = best[Math.floor(random() * best.length)]?.[0]
    if (!goal) continue
    const path: Step[] = []
    for (let edge = parents.get(goal); edge; edge = parents.get(edge.from)) path.unshift(edge)
    return path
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
