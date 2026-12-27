import { extractMarkupReferences, stripMarkup, visiblePersonAliases } from '../../lib/markup.ts'
import type { Person, RecordItem } from '../../types/domain.ts'
import type { Graph } from './graph.ts'

export const guessLimit = 6
type Memory = { text: string; record: RecordItem }
export type Student = { person: Person; memories: Memory[]; related: Memory[] }

function identityPattern(person: Person, records: RecordItem[]) {
  const labels = new Set([stripMarkup(person.name), ...visiblePersonAliases(person)])
  for (const record of records) {
    for (const marker of extractMarkupReferences(record.content).personMarkers) {
      if (marker.id === person.id || marker.id === person.archiveId)
        labels.add(stripMarkup(marker.label))
    }
  }
  const parts = [...labels]
    .map((label) => label.normalize('NFKC').replace(/[\s\p{Cf}]/gu, ''))
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .map((label) =>
      Array.from(label, (c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\s\\p{Cf}]*'),
    )
  return new RegExp(parts.join('|'), 'giu')
}

function memory(record: RecordItem, identity: RegExp) {
  const raw = stripMarkup(record.content)
    .normalize('NFKC')
    .replace(identity, '□□')
    .replace(/\s+/g, ' ')
    .trim()
  const at = raw.indexOf('□□')
  if (at < 0 || /\[\[|\]\]/.test(raw)) return
  const start = Math.max(0, at - 24)
  const end = Math.min(raw.length, start + 72)
  const text = (start ? '…' : '') + raw.slice(start, end) + (end < raw.length ? '…' : '')
  if (text.replace(/[^\p{L}]/gu, '').length < 6) return
  return { record, text }
}

export function roster(graph: Graph): Student[] {
  const students: Student[] = []
  for (const person of graph.names.values()) {
    const rows = graph.appearances.get(person.id)
    if (person.role !== 'student' || !rows) continue
    const identity = identityPattern(person, rows)
    const memories: Memory[] = []
    const related: Memory[] = []
    for (const row of rows) {
      const clue = memory(row, identity)
      if (clue && !memories.some((m) => m.text === clue.text)) memories.push(clue)
    }
    for (const [id, records] of graph.edges.get(person.id) ?? []) {
      const peer = graph.names.get(id)
      const record = records[0]
      if (peer?.role === 'student' && record && peer.name.replace(identity, '') === peer.name)
        related.push({ text: `与${peer.name}出现在同一则记录中。`, record })
    }
    students.push({ person, memories, related })
  }
  return students
}

// Require distinct events and a unique intersection of the visible excerpts.
// Neither the date nor a surname may be used to break a tie in an exam.
export function memoryRounds(students: Student[]) {
  return students.flatMap((target) => {
    const { person, memories, related } = target
    if (
      memories.length < 2 ||
      students.some(
        (s) =>
          s !== target &&
          (s.person.name === person.name ||
            (s.memories.length === memories.length &&
              memories.every((m) => s.memories.some((n) => n.record === m.record)))),
      )
    )
      return []
    const ordered = [...memories].sort(
      (a, b) => Number(/[“「：:]/.test(b.text)) - Number(/[“「：:]/.test(a.text)),
    )
    const proof: Memory[] = []
    let matching = students
    for (const m of ordered) {
      if (proof.length >= 4) break
      const next = matching.filter((s) => s.memories.some((n) => n.text === m.text))
      if (next.length < matching.length || proof.length < 2) {
        matching = next
        proof.push(m)
      }
      if (matching.length === 1 && proof.length >= 2) break
    }
    const first = proof[0]
    if (!first || matching.length !== 1) return []
    const clues = [...proof, ...ordered.filter((m) => !proof.includes(m)), ...related]
    for (const m of proof) {
      if (/^\d{4}-\d{2}/.test(m.record.date)) {
        clues.push({
          text: `第 ${proof.indexOf(m) + 1} 段往事发生在 ${m.record.date.slice(0, 7)}。`,
          record: m.record,
        })
      }
    }
    const name = Array.from(person.name)
    if (name.length > 1) {
      clues.push({ text: `姓名共 ${name.length} 个字。`, record: first.record })
      clues.push({ text: `姓名的第一个字是「${name[0]}」。`, record: first.record })
    }
    if (clues.length < guessLimit) return []
    return [{ target, proof, clues: clues.slice(0, guessLimit) }]
  })
}

export function guessRound(students: Student[], previous?: Student, random = Math.random) {
  const eligible = memoryRounds(students)
  if (eligible.length < 2) return null
  const pool = eligible.filter((round) => round.target !== previous)
  return pool[Math.floor(random() * pool.length)] ?? null
}
