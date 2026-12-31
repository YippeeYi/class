import { extractMarkupReferences, stripMarkup, visiblePersonAliases } from '../../lib/markup.ts'
import { gameRecords } from '../../lib/record-stream.ts'
import type { Person, RecordItem } from '../../types/domain.ts'
import { shuffled } from './graph.ts'

type Category = 'identity' | 'form' | 'topic' | 'contact' | 'profile' | 'structure'
export type Fact = {
  id: string
  category: Category
  text: string
  referenceId?: string
  evidence: Map<Person, RecordItem[]>
}
export const questionLimit = 4
export const guessLimit = 2

// Literal matches in visible text only. These describe the record, not attendance.
const topics = {
  place: ['教室', '食堂', '黑板', '操场', '图书馆', '宿舍', '实验室'],
  campus: [
    '军训',
    '校运会',
    '开学典礼',
    '毕业典礼',
    '春游',
    '秋游',
    '研学',
    '艺术节',
    '科技节',
    '升旗',
    '合唱',
    '接力',
  ],
  publication: ['板报', '校刊', '手抄报', '纪念册', '毕业照', '班服'],
  phrases: ['口号', '外号', '接龙', '顺口溜', '绕口令', '冷笑话', '流行语'],
  duties: ['值日', '大扫除', '广播操', '眼保健操', '晨读', '晚自习'],
  event: ['运动会', '篮球', '足球', '排球', '乒乓球', '晚会', '班会'],
  study: ['体育课', '考试', '作业'],
  routine: ['课间', '放学', '午休', '上课'],
  lesson: ['语文课', '英语课', '数学课', '物理', '化学'],
  class: ['自习', '讲台', '试卷'],
}

// Never infer a speaker from proximity to a quotation. Only scoped, structured
// archive references count, and an event can contribute once per person.
export function archiveFacts(records: RecordItem[], people: Person[], full = false) {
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
  const names = new Map<string, number>()
  for (const p of people) names.set(p.name, (names.get(p.name) ?? 0) + 1)
  const uniqueName = (p: Person) => names.get(p.name) === 1
  const add = (
    category: Category,
    id: string,
    text: string,
    p: Person,
    row?: RecordItem,
    referenceId?: string,
  ) => {
    let fact = facts.get(id)
    if (!fact) {
      fact = { id, category, text, referenceId, evidence: new Map() }
      facts.set(id, fact)
    }
    const rows = fact.evidence.get(p) ?? []
    if (row && rows.length < 2 && !rows.includes(row)) rows.push(row)
    fact.evidence.set(p, rows)
  }
  for (const row of gameRecords(records, full)) {
    const refs = extractMarkupReferences(row.content)
    const members = resolve(refs.participantIds)
    const authors = resolve([row.author, ...refs.extraAuthorIds])
    const text = stripMarkup(row.content)
    const mentioned = Object.entries(topics).flatMap(([kind, words]) =>
      words.filter((word) => text.includes(word)).map((word) => ({ kind, word })),
    )
    for (const p of authors) {
      add('identity', 'author', '有署名的记录', p, row)
      if (row.recordType === 'supplement')
        add('identity', 'signed-supplement', '署名撰写过页补充', p, row)
    }
    for (const p of members) {
      if (p.role !== 'student') continue
      seen.set(p, row)
      const mark = (category: Category, id: string, label: string, referenceId?: string) =>
        add(category, id, label, p, row, referenceId)
      if (
        refs.personMarkers.some(
          (m) => lookup.get(m.id) === p && visiblePersonAliases(p).includes(m.label),
        )
      )
        mark('form', 'alias-marker', '人物标记使用过档案收录的别名')
      if (members.size === 1) mark('structure', 'solo', '出现在只标记了一位人物的记录中')
      if (refs.quoteIds.length) mark('form', 'quote', '出现在收录名言的记录中')
      if (refs.materialIds.length) mark('form', 'material', '出现在引用资料的记录中')
      if (refs.illustrationPaths.length) mark('form', 'image', '出现在附插图的记录中')
      if (row.chapter === 'continuation') mark('form', 'continuation', '出现在续篇记录中')
      if (authors.size > 1) mark('structure', 'coauthored', '出现在有多位署名人的记录中')
      if (row.recordType === 'message') mark('form', 'message', '出现在箴言中')
      if (row.recordType === 'supplement') mark('form', 'supplement', '出现在页补充中')
      if (row.recordKind === 'date_entry') mark('structure', 'dated', '出现在日期条目中')
      if (refs.extraAuthorIds.length) mark('structure', 'extra', '出现在正文另有署名标记的记录中')
      if (authors.has(p))
        mark('structure', 'self', '同一则记录中既有本人的署名，也有本人的人物标记')
      for (const { kind, word } of mentioned)
        mark('topic', `topic:${kind}:${word}`, `出现在提到“${word}”的记录中`)
      for (const a of authors)
        if (uniqueName(a)) mark('contact', `writer:${a.id}`, `出现在${a.name}署名的记录中`, a.id)
      for (const peer of members) {
        if (peer === p) continue
        if (peer.role === 'teacher') mark('contact', 'teacher', '与老师在同一则记录中出现')
        if (peer.role === 'student' && uniqueName(peer))
          mark('contact', `peer:${peer.id}`, `与${peer.name}共同出现过`, peer.id)
      }
    }
  }
  const students = [...seen.keys()].filter(uniqueName)
  for (const p of students) {
    if (visiblePersonAliases(p).length) add('profile', 'alias', '人物档案列有别名', p)
    if (Array.from(p.name.trim()).length === 3) add('profile', 'length', '档案姓名为三个字', p)
  }
  return { full, students, seen, facts: [...facts.values()] }
}
export type Pool = ReturnType<typeof archiveFacts>

// Two questions partitioning the board identically (including complements)
// provide the same information. Reject single-person giveaways as well.
export function partitions(people: Person[], facts: Fact[]) {
  const ids = new Set(people.map((p) => p.id))
  const unique = new Map<number, Fact>()
  for (const f of facts) {
    if (f.referenceId && ids.has(f.referenceId)) continue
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
export function plan(
  people: Person[],
  facts: Fact[],
  left = questionLimit,
  used: Category[] = [],
  failed = new Set<string>(),
): Fact[] | null {
  if (people.length <= 1) return []
  if (people.length > 2 ** left) return null
  const key = JSON.stringify([left, used, people.map((p) => p.id)])
  if (failed.has(key)) return null
  const splits = facts
    .map((f) => {
      const yes = people.filter((p) => f.evidence.has(p))
      const no = people.filter((p) => !f.evidence.has(p))
      return { f, yes, no, size: Math.max(yes.length, no.length) }
    })
    .filter((s) => s.size < people.length && s.size <= 2 ** (left - 1))
    .filter(({ f }) => used.length >= 3 || !used.includes(f.category))
    .sort((a, b) => a.size - b.size)
  for (const { f, yes, no } of splits) {
    const a = plan(yes, facts, left - 1, [...used, f.category], failed)
    if (!a) continue
    const b = plan(no, facts, left - 1, [...used, f.category], failed)
    if (b) return [f, ...a, ...b]
  }
  failed.add(key)
  return null
}

// Select the least represented category first. Among equal candidates prefer
// the split that separates the most still-indistinguishable classmates.
export function balancedFacts(people: Person[], facts: Fact[], random: () => number) {
  const options = partitions(
    people,
    shuffled(facts, random).sort(
      (a, b) => Number(a.category === 'contact') - Number(b.category === 'contact'),
    ),
  )
  const menu: Fact[] = []
  let groups = [people]
  const counts = new Map<Category, number>()
  const templates = new Set<string>()
  const template = (f: Fact) => f.id.replace(/:[^:]+$/, '')
  while (menu.length < 10) {
    let best: Fact | undefined
    let score = -1
    for (const f of options) {
      const count = counts.get(f.category) ?? 0
      if (count >= (f.category === 'profile' ? 1 : f.category === 'contact' ? 2 : 3)) continue
      if (templates.has(template(f))) continue
      const gain = groups.reduce((sum, g) => {
        const yes = g.filter((p) => f.evidence.has(p)).length
        return sum + yes * (g.length - yes)
      }, 0)
      const priority = (3 - count) * people.length ** 2 + gain
      if (priority > score) {
        score = priority
        best = f
      }
    }
    if (!best) break
    const chosen = best
    menu.push(chosen)
    templates.add(template(chosen))
    counts.set(chosen.category, (counts.get(chosen.category) ?? 0) + 1)
    groups = groups
      .flatMap((g) => [
        g.filter((p) => chosen.evidence.has(p)),
        g.filter((p) => !chosen.evidence.has(p)),
      ])
      .filter((g) => g.length)
  }
  return menu
}

// Reuse validated menus on sparse archives. Cache only within the live fact pool.
const known = new WeakMap<Fact[], { people: Person[]; menu: Fact[] }>()

const pending = new WeakMap<Fact[], Generator<Person[]>[]>()

export function moreCandidates(pool: Pool) {
  return Boolean(pending.get(pool.facts)?.length)
}

function* combinations(pool: Person[], size: number) {
  const indices = Array.from({ length: size }, (_, i) => i)
  while (size <= pool.length) {
    yield indices.map((i) => pool[i] as Person)
    let i = size - 1
    while (i >= 0 && indices[i] === pool.length - size + i) i--
    if (i < 0) return
    for (let next = (indices[i] ?? 0) + 1; i < size; i++, next++) indices[i] = next
  }
}

export function guessRound({ students, facts }: Pool, previous?: Person, random = Math.random) {
  const signature = (p: Person, fields: Fact[]) =>
    fields.map((f) => Number(f.evidence.has(p))).join('')
  const pool = shuffled(students, random)
  const distinct = [...new Map(pool.map((p) => [signature(p, facts), p])).values()]
  const core = facts.filter((f) => f.category !== 'contact')
  const profiles = new Map(distinct.map((p) => [p, signature(p, core)]))
  const choose = (people: Person[], options: Fact[]) => {
    const menu = shuffled(options, random)
    const target = shuffled(people, random).find((p) => p !== previous)
    return target ? { people, menu, target } : null
  }
  if (distinct.length < 8 || new Set(facts.map((f) => f.category)).size < 4) return null
  const varied = [...new Map(distinct.map((p) => [profiles.get(p), p])).values()]
  const order = [...new Set([...varied, ...distinct])]
  const visited = new Set<string>()
  // Sweep every starting candidate before exploring replacements. Charge the
  // search by evidence cells so large pools do not block the question page.
  let work = 0
  const budget = order.length * facts.length * 10 * 3 + 120000
  const tryGroup = (people: Person[]) => {
    const key = JSON.stringify(people.map((p) => p.id).sort())
    if (visited.has(key)) return null
    visited.add(key)
    work += people.length * facts.length
    const options = balancedFacts(people, facts, random)
    if (
      options.length < questionLimit + 1 ||
      new Set(options.map((f) => f.category)).size < 4 ||
      options.filter((f) => f.category === 'contact').length * 3 > options.length ||
      !plan(people, options)
    )
      return null
    known.set(facts, { people, menu: options })
    return choose(people, options)
  }
  const searches = pending.get(facts) ?? []
  const continuing = searches.length > 0
  for (let size = 8; size <= Math.min(10, order.length); size++) {
    for (let i = 0; i < order.length; i++) {
      const round = tryGroup([...order.slice(i), ...order.slice(0, i)].slice(0, size))
      if (round) return round
    }
    if (!continuing) searches.push(combinations(order, size))
  }
  pending.set(facts, searches)
  while (searches.length && work < budget) {
    for (const search of [...searches]) {
      const next = search.next()
      if (next.done) searches.splice(searches.indexOf(search), 1)
      else {
        const round = tryGroup(next.value)
        if (round) return round
      }
    }
  }
  const cached = known.get(facts)
  return cached?.people.every((p) => students.includes(p)) &&
    partitions(cached.people, cached.menu).length === cached.menu.length &&
    plan(cached.people, cached.menu)
    ? choose(cached.people, cached.menu)
    : null
}
