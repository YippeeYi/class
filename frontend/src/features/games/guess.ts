import { extractMarkupReferences } from '../../lib/markup.ts'
import type { Person, RecordItem } from '../../types/domain.ts'
import { shuffled } from './graph.ts'

export type Fact = { text: string; evidence: Map<Person, RecordItem[]> }
export const questionLimit = 5
export const guessLimit = 2

// Never infer a speaker from proximity to a quotation. Only structured, ordinary
// archive references count, and an event can contribute once per person.
export function archiveFacts(records: RecordItem[], people: Person[]) {
  const lookup = new Map<string, Person>()
  for (const p of people) {
    if (!p.name.trim()) continue
    lookup.set(p.id, p)
    if (p.archiveId) lookup.set(p.archiveId, p)
  }
  const resolve = (ids: string[]) =>
    new Set(ids.map((id) => lookup.get(id)).filter((p): p is Person => !!p))
  const seen = new Map<Person, RecordItem>()
  const facts = new Map<string, Fact>()
  const add = (text: string, p: Person, row: RecordItem) => {
    let fact = facts.get(text)
    if (!fact) {
      fact = { text, evidence: new Map() }
      facts.set(text, fact)
    }
    const rows = fact.evidence.get(p) ?? []
    if (rows.length < 2 && !rows.includes(row)) rows.push(row)
    fact.evidence.set(p, rows)
  }
  for (const row of records) {
    if (row.hidden || row.chapter === 'continuation') continue
    const refs = extractMarkupReferences(row.content)
    const members = resolve(refs.participantIds)
    const authors = resolve([row.author, ...refs.extraAuthorIds])
    for (const p of authors) add('撰写过记录', p, row)
    for (const p of members) {
      if (p.role !== 'student') continue
      seen.set(p, row)
      if (refs.quoteIds.length) add('出现在有名言的记录中', p, row)
      if (refs.materialIds.length) add('出现在引用资料的记录中', p, row)
      if (refs.illustrationPaths.length) add('出现在有插图的记录中', p, row)
      if (row.recordType === 'message') add('出现在箴言中', p, row)
      if (row.recordType === 'supplement') add('出现在页补充中', p, row)
      if (row.recordKind === 'date_entry') add('出现在日期条目中', p, row)
      for (const a of authors) add(`出现在${a.name}的记录中`, p, row)
      for (const peer of members)
        if (p !== peer) {
          if (peer.role === 'teacher') add('与老师在同一则记录中出现', p, row)
          if (peer.role === 'student') {
            add(`与${peer.name}共同出现过`, p, row)
            add(`与${peer.name}在多则记录中共同出现`, p, row)
          }
        }
    }
  }
  const students = [...seen.keys()].filter(
    (p) => people.filter((other) => other.name === p.name).length === 1,
  )
  for (const { text, evidence } of facts.values())
    if (text.endsWith('在多则记录中共同出现')) {
      for (const [person, rows] of evidence) if (rows.length < 2) evidence.delete(person)
    }
  return { students, seen, facts: [...facts.values()] }
}
export type Pool = ReturnType<typeof archiveFacts>

// Two questions partitioning the board identically (including complements)
// provide the same information. Reject single-person giveaways as well.
export function partitions(people: Person[], facts: Fact[]) {
  const unique = new Map<number, Fact>()
  for (const f of facts) {
    const yes = people.filter((p) => f.evidence.has(p))
    if (yes.length < 2 || people.length - yes.length < 2) continue
    const mask = people.reduce((n, p) => 2 * n + Number(f.evidence.has(p)), 0)
    const key = Math.min(mask, 2 ** people.length - 1 - mask)
    if (!unique.has(key)) unique.set(key, f)
  }
  return [...unique.values()]
}

// Verify both answers at every fork before picking a target. The question menu
// is independent of the target and stays fixed while the player reasons.
export function plan(people: Person[], facts: Fact[], left = questionLimit): Fact[] | null {
  if (people.length <= 1) return []
  if (people.length > 2 ** left) return null
  const splits = facts
    .map((f) => {
      const yes = people.filter((p) => f.evidence.has(p))
      const no = people.filter((p) => !f.evidence.has(p))
      return { f, yes, no, size: Math.max(yes.length, no.length) }
    })
    .filter((s) => s.size < people.length && s.size <= 2 ** (left - 1))
    .sort((a, b) => a.size - b.size)
  for (const { f, yes, no } of splits.slice(0, 3)) {
    const a = plan(yes, facts, left - 1)
    if (!a) continue
    const b = plan(no, facts, left - 1)
    if (b) return [f, ...a, ...b]
  }
  return null
}

export function guessRound({ students, facts }: Pool, previous?: Person, random = Math.random) {
  const pool = shuffled(students, random)
  const distinct = [
    ...new Map(pool.map((p) => [facts.map((f) => Number(f.evidence.has(p))).join(''), p])).values(),
  ]
  for (let i = 0; i < 24 && distinct.length >= 12; i++) {
    const people = shuffled(distinct, random).slice(
      0,
      Math.min(distinct.length, 12 + Math.floor(random() * 5)),
    )
    const options = partitions(people, shuffled(facts, random))
    if (options.length < questionLimit) continue
    const tree = plan(people, options)
    if (!tree) continue
    const menu = shuffled(new Set([...tree, ...options.slice(0, 6)]), random)
    const target = shuffled(people, random).find((p) => p !== previous)
    if (target) return { people, menu, target }
  }
  return null
}
