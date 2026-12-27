import { recordTypeLabel } from '../../lib/record-identity.ts'
import type { RecordItem } from '../../types/domain.ts'
import { explore, type Graph } from './graph.ts'

export const guessLimit = 6
type Fact = { text: string; level: number; record: RecordItem }

function category(row: RecordItem) {
  if (row.recordType && row.recordType !== 'record') return recordTypeLabel(row)
  return row.recordKind === 'date_entry' ? '日期条目' : '普通条目'
}

export function roster(graph: Graph) {
  return [...graph.names.values()]
    .filter((p) => p.role === 'student' && graph.appearances.has(p.id))
    .map((person) => {
      const records = graph.appearances.get(person.id) ?? []
      const facts = new Map<string, Fact>()
      const dates: string[] = []
      const chapters = new Set<string>()
      const types = new Set<string>()
      const add = (text: string, level: number, record: RecordItem) => {
        if (!facts.has(text)) facts.set(text, { text, level, record })
      }
      for (const r of records) {
        const chapter = r.chapter === 'continuation' ? '续篇' : '正篇'
        const type = category(r)
        chapters.add(chapter)
        types.add(type)
        add(`在${chapter}的${type}里出现过`, 0, r)
        if (!/^\d{4}-(0[1-9]|1[0-2])(-\d{2})?$/.test(r.date)) continue
        dates.push(r.date)
        add(`${r.date.slice(0, 7)} 有这位同学的身影`, 0, r)
        if (r.date.length === 10) add(`${r.date} 的${chapter}${type}中有这位同学`, 3, r)
      }
      for (const [id, rows] of graph.edges.get(person.id) ?? []) {
        const name = graph.names.get(id)?.name
        if (!name || name === person.name) continue
        for (const row of rows) {
          add(`曾与${name}同见于一则原文`, 1, row)
          if (dates.includes(row.date)) add(`${row.date.slice(0, 7)} 与${name}共同出现`, 2, row)
        }
      }
      dates.sort()
      const last = dates.at(-1)
      const end = last && dates.includes(last.slice(0, 7)) ? last.slice(0, 7) : last
      const months = new Set(dates.map((d) => d.slice(0, 7)))
      return { person, records, months, facts, chapters, types, first: dates[0], last: end }
    })
}
export type Student = ReturnType<typeof roster>[number]

export function guessRound(students: Student[], previous?: Student, random = Math.random) {
  const eligible = students.filter(
    (s) =>
      s.records.length >= 2 &&
      s.months.size &&
      !students.some(
        (o) =>
          o !== s &&
          (o.person.name === s.person.name ||
            (o.records.length === s.records.length &&
              s.records.every((r, i) => r === o.records[i])) ||
            (o.facts.size === s.facts.size && [...s.facts.keys()].every((k) => o.facts.has(k)))),
      ),
  )
  if (eligible.length < 2) return null
  const pool = eligible.filter((s) => s !== previous)
  const target = pool[Math.floor(random() * pool.length)]
  if (!target) return null
  const min = Math.min(4, Math.max(2, Math.ceil(eligible.length / 4)))
  const broad = [...target.facts.values()]
    .filter((f) => f.level === 0)
    .map((f) => ({
      ...f,
      group: eligible.filter((s) => s.facts.has(f.text)),
    }))
    .filter((f) => f.group.length >= min)
  const score = (size: number) => Math.abs(size - eligible.length * 0.5)
  const initial = broad.sort(
    (a, b) =>
      score(a.group.length) - score(b.group.length) ||
      Number(/^\d/.test(b.text)) - Number(/^\d/.test(a.text)),
  )[0]
  return {
    target,
    possible: initial?.group ?? eligible,
    clue: initial?.text ?? '这位同学在至少两则原文中出现过',
    evidence: initial?.record ?? target.records[0],
  }
}

// A clue and its elimination rule always come from the very same evidence key.
function nextHint(target: Student, group: Student[], used: string[], turn: number) {
  const desired = Math.max(1, Math.round(group.length / (turn + 1)))
  const candidates = [...target.facts.values()]
    .filter((f) => !used.includes(f.text) && f.level <= turn)
    .map((f) => ({ ...f, remaining: group.filter((s) => s.facts.has(f.text)) }))
  const score = (f: (typeof candidates)[number]) => Math.abs(f.remaining.length - desired)
  return candidates.sort((a, b) => score(a) - score(b) || b.level - a.level)[0]
}

const surname = (name: string) =>
  name.match(
    /^(欧阳|司马|上官|诸葛|夏侯|皇甫|尉迟|慕容|令狐|长孙|司徒|司空|南宫|东方|宇文|公孙)/,
  )?.[0] ?? Array.from(name)[0]
function when(a?: string, b?: string) {
  if (!a || !b) return '不详'
  const x = a.slice(0, b.length),
    y = b.slice(0, a.length)
  return x < y ? '更早' : x > y ? '更晚' : x.length === 7 ? '同月' : '同日'
}

export function compareGuess(
  graph: Graph,
  guess: Student,
  target: Student,
  possible: Student[],
  used: string[] = [],
  turn = 1,
) {
  const { id, name } = guess.person
  const { distances } = explore(graph, id)
  const neighbors = graph.edges.get(id)
  const mutual = [...(neighbors?.keys() ?? [])].filter(
    (key) => target !== guess && graph.edges.get(target.person.id)?.has(key),
  )
  const support = (key: string) =>
    possible.filter((s) => graph.edges.get(s.person.id)?.has(key)).length
  const common = mutual
    .map((key) => ({ key, count: support(key) }))
    .sort((a, b) => a.count - b.count)[0]?.key
  const compare = (candidate: Student) => {
    const other = candidate.person.name
    const overlap = [...candidate.months].filter((month) => guess.months.has(month))
    return {
      surname: surname(name) === surname(other),
      length: [...name].length === [...other].length,
      letter: [...name].some((c) => other.includes(c)),
      first: when(candidate.first, guess.first),
      last: when(candidate.last, guess.last),
      chapters: [...candidate.chapters].sort().join('、'),
      types: [...candidate.types].sort().join('、'),
      shared: neighbors?.get(candidate.person.id)?.length ?? 0,
      distance: distances.get(candidate.person.id),
      overlap: overlap.length,
      month: overlap[0],
      direction: Math.sign(candidate.records.length - guess.records.length),
    }
  }
  const answer = compare(target)
  const matching = possible.filter(
    (s) =>
      s !== guess &&
      (!common || graph.edges.get(s.person.id)?.has(common)) &&
      JSON.stringify(compare(s)) === JSON.stringify(answer),
  )
  const hint =
    turn < guessLimit && target !== guess
      ? nextHint(
          target,
          matching,
          [
            ...used,
            `曾与${name}同见于一则原文`,
            `曾与${common && graph.names.get(common)?.name}同见于一则原文`,
          ],
          turn,
        )
      : undefined
  return {
    ...answer,
    remaining: hint?.remaining ?? matching,
    guess,
    hint,
    common: common ? graph.names.get(common)?.name : undefined,
    commonRecord: common ? graph.edges.get(target.person.id)?.get(common)?.[0] : undefined,
  }
}
