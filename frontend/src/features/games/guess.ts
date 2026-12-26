import { explore, type Graph } from './graph.ts'

export const guessLimit = 6
export function roster(graph: Graph) {
  return [...graph.names.values()]
    .filter((p) => p.role === 'student' && graph.appearances.has(p.id))
    .map((person) => {
      const records = graph.appearances.get(person.id) ?? []
      const months = new Set(
        records
          .map((record) => record.date.slice(0, 7))
          .filter((date) => /^\d{4}-(0[1-9]|1[0-2])$/.test(date)),
      )
      return { person, records, months }
    })
}
export type Student = ReturnType<typeof roster>[number]

export function guessRound(students: Student[], previous?: Student, random = Math.random) {
  const pool = students.filter((s) => s !== previous)
  const target = pool[Math.floor(random() * pool.length)]
  if (!target || students.length < 2) return null
  // Prefer a shared, informative month. A unique month would reveal the answer immediately.
  const groups = [...target.months].map((month) => ({
    month,
    students: students.filter((s) => s.months.has(month)),
  }))
  const minimum = Math.min(4, Math.max(2, Math.ceil(students.length / 4)))
  const shared = groups.filter(
    (g) => g.students.length >= minimum && g.students.length < students.length,
  )
  const score = (size: number) => Math.abs(size - students.length * 0.4)
  const clue = shared.sort((a, b) => score(a.students.length) - score(b.students.length))[0]
  const [year, month] = clue?.month.split('-') ?? []
  const frequent = target.records.length >= 3
  const group = students.filter((s) => (frequent ? s.records.length >= 3 : s.records.length < 3))
  const byCount = group.length >= minimum
  return {
    target,
    clue: clue
      ? `${year} 年 ${Number(month)} 月，原文里有这位同学的身影。`
      : byCount
        ? `这位同学在${frequent ? '至少 3' : '不到 3'} 则记录中出现过。`
        : '至少一则原文标记过这位同学。',
    evidence:
      target.records.find((r) => clue && r.date.startsWith(clue.month)) ?? target.records[0],
    possible: clue?.students ?? (byCount ? group : students),
  }
}

export function compareGuess(graph: Graph, guess: Student, target: Student, possible: Student[]) {
  const id = guess.person.id
  const { distances } = explore(graph, id)
  const compare = (candidate: Student) => ({
    shared: graph.edges.get(id)?.get(candidate.person.id)?.length ?? 0,
    distance: distances.get(candidate.person.id),
    overlap: [...candidate.months].filter((month) => guess.months.has(month)).length,
    direction: Math.sign(candidate.records.length - guess.records.length),
  })
  const answer = compare(target)
  const remaining = possible.filter((s) => {
    if (s === guess) return false
    const row = compare(s)
    return (
      row.shared === answer.shared &&
      row.distance === answer.distance &&
      row.overlap === answer.overlap &&
      row.direction === answer.direction
    )
  })
  return { ...answer, remaining, guess }
}
