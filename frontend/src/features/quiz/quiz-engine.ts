import type { Person, QuizQuestion, Quote, RecordItem } from '@/types/domain'
import { normalizeText, unique } from '../../lib/archive.ts'
import {
  extractMarkupReferences,
  parseQuizMarkup,
  previewText,
  type QuizMarkupRedaction,
  stripMarkup,
} from '../../lib/markup.ts'
import { filterProfanity } from '../../lib/profanity.ts'
import { gameSourceKey, recordDisplayTitle } from '../../lib/record-identity.ts'
import { gameRecords } from '../../lib/record-stream.ts'

export type QuizCorrection = {
  index: number
  wrongText: string
  correctText: string
}

type TokenMarker = { id: string; label: string }

type JudgeTemplate =
  | {
      kind: 'author'
      answer: string
      alternatives: string[]
    }
  | {
      kind: 'token'
      content: 'person' | 'quote'
      truths: Set<string>
      originalBody: string
      originalMarkup: string
      marker: TokenMarker
      alternatives: string[]
    }

export type PlayQuestion = {
  id: string
  entryId: string
  sourceId: string
  type: 'choice' | 'fill' | 'judge'
  content: 'author' | 'date' | 'person' | 'quote' | 'secret'
  prompt: string
  body: string
  markupBody?: string
  answer: string
  choices: string[]
  explanation?: string
  image?: string
  blankReference?: QuizMarkupRedaction
  corrections?: QuizCorrection[]
  sideLabel?: string
  sideText?: string
  sideCorrection?: QuizCorrection
  judgeTemplate?: JudgeTemplate
}

function randomIndex(length: number, random = Math.random) {
  if (!length) return -1
  const value = Number(random())
  const normalized = Number.isFinite(value) ? Math.min(Math.max(value, 0), 0.9999999999999999) : 0
  return Math.floor(normalized * length)
}

function pickRandom<T>(items: T[], random = Math.random) {
  const index = randomIndex(items.length, random)
  return index < 0 ? undefined : items[index]
}

function shuffle<T>(items: T[], random = Math.random) {
  const copy = [...items]
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swap = randomIndex(index + 1, random)
    const current = copy[index]
    const other = copy[swap]
    if (current === undefined || other === undefined) continue
    copy[index] = other
    copy[swap] = current
  }
  return copy
}

function normalizedUnique(items: string[]) {
  const seen = new Set<string>()
  const output: string[] = []
  for (const item of items) {
    const value = String(item || '').trim()
    const key = normalizeText(filterProfanity(value))
    if (!value || !key || seen.has(key)) continue
    seen.add(key)
    output.push(value)
  }
  return output
}

function choicePool(answer: string, pool: string[], random = Math.random) {
  const options = [answer]
  const seen = new Set([normalizeText(filterProfanity(answer))])
  for (const label of shuffle(pool, random)) {
    const key = normalizeText(filterProfanity(label))
    if (!key || seen.has(key)) continue
    seen.add(key)
    options.push(label)
    if (options.length === 4) return shuffle(options, random)
  }
  return []
}

// Mix one distractor from each distance band. Every valid date remains eligible.
function dateChoicePool(answer: string, dates: string[], random = Math.random) {
  const origin = Date.parse(answer)
  const sorted = dates
    .filter((date) => date !== answer)
    .map((date) => ({ date, d: Math.abs(Date.parse(date) - origin) }))
    .sort((a, b) => a.d - b.d)
    .map((x) => x.date)
  const selected = [0, 1, 2].map(
    (i) =>
      pickRandom(sorted.slice((i * sorted.length) / 3, ((i + 1) * sorted.length) / 3), random) ??
      '',
  )
  return shuffle([answer, ...selected], random)
}

function addLabel(map: Map<string, string[]>, id: string, label: string) {
  const value = String(label || '').trim()
  if (!id || !value) return
  const labels = map.get(id) || []
  if (!labels.includes(value)) labels.push(value)
  map.set(id, labels)
}

function buildPersonLabels(records: RecordItem[], people: Person[]) {
  const labels = new Map<string, string[]>()
  for (const person of people) {
    addLabel(labels, person.id, stripMarkup(person.name))
    addLabel(labels, person.id, stripMarkup(person.alias || ''))
    for (const alias of person.aliases || []) addLabel(labels, person.id, stripMarkup(alias))
  }
  for (const record of records) {
    for (const marker of extractMarkupReferences(record.content).personMarkers) {
      addLabel(labels, marker.id, stripMarkup(marker.label))
    }
  }
  return labels
}

function questionId(
  sourceId: string,
  content: PlayQuestion['content'],
  type: PlayQuestion['type'],
) {
  return `${sourceId}:${content}:${type}`
}

function baseQuestion(
  record: RecordItem,
  content: PlayQuestion['content'],
  type: PlayQuestion['type'],
) {
  const entryId = recordDisplayTitle(record)
  const sourceId = gameSourceKey(record)
  return {
    id: questionId(sourceId, content, type),
    entryId,
    sourceId,
    content,
    type,
    body: stripMarkup(record.content).trim(),
    markupBody: record.content.trim(),
  }
}

function randomizeTokenJudge(
  question: PlayQuestion,
  template: Extract<JudgeTemplate, { kind: 'token' }>,
  random: () => number,
): PlayQuestion {
  const { marker, content, originalBody, originalMarkup } = template
  if (random() >= 0.5) return question
  const replacement = pickRandom(template.alternatives, random)
  if (!replacement) return question
  const blankReference = { kind: content, ...marker, replacement }
  const shown = (ref?: QuizMarkupRedaction) =>
    normalizeText(filterProfanity(previewText(parseQuizMarkup(originalMarkup, ref))))
  const proposed = shown(blankReference)
  if (proposed === shown() || template.truths.has(proposed)) return question
  // Match the actual reference node, never identical ordinary text, notes or IDs.
  return {
    ...question,
    answer: '错误',
    markupBody: originalMarkup,
    blankReference,
    corrections: [
      {
        index: originalBody.indexOf(marker.label),
        wrongText: replacement,
        correctText: marker.label,
      },
    ],
    explanation: '标出的内容与原记录不符。',
  }
}

function randomizeQuestion(question: PlayQuestion, random: () => number) {
  const template = question.judgeTemplate
  if (!template) return question
  if (template.kind === 'author') {
    const wrongAuthor = pickRandom(shuffle(template.alternatives, random), random)
    const correct = random() >= 0.5 || !wrongAuthor
    const sideText = correct ? template.answer : wrongAuthor || template.answer
    return {
      ...question,
      answer: correct ? '正确' : '错误',
      sideText,
      sideCorrection: correct
        ? undefined
        : { index: 0, wrongText: sideText, correctText: template.answer },
      explanation: correct ? '' : `正确的记录人是“${template.answer}”。`,
    }
  }
  return randomizeTokenJudge(question, template, random)
}

export function buildQuestions(
  records: RecordItem[],
  people: Person[],
  _quotes: Quote[],
  full = false,
  random = Math.random,
) {
  // A date heading alone is not an independent quiz prompt.
  const eligible = gameRecords(records, full).filter(
    (record) =>
      !(record.recordKind
        ? record.recordKind === 'date_entry'
        : !record.archiveId && /-00(?:\.json)?$/.test(record.fileName || record.id)),
  )
  const signedBy = (record: RecordItem) => record.author?.trim() && record.author !== '???'
  const authors = normalizedUnique(eligible.filter(signedBy).map((record) => record.author))
  const authorOptions = new Map(authors.map((a) => [a, authors.filter((x) => x !== a)]))
  const dates = normalizedUnique(
    eligible
      .filter((record) => record.recordType !== 'message')
      .map((record) => record.date)
      .filter(
        (date) =>
          /^\d{4}-\d{2}-\d{2}$/.test(date) &&
          Number.isFinite(Date.parse(date)) &&
          new Date(date).toISOString().startsWith(date),
      ),
  )
  const personLabels = buildPersonLabels(eligible, people)
  const names = new Map(people.map((p) => [p.archiveId || p.id, p.id]))
  const canonical = (id: string) => names.get(id) ?? id
  const replacements = new Map(people.map((p) => [p.id, stripMarkup(p.name).trim()]))
  for (const [id, labels] of personLabels)
    if (!replacements.has(canonical(id))) replacements.set(canonical(id), labels[0] ?? '')
  const quoteOptions = normalizedUnique(
    eligible.flatMap((record) =>
      extractMarkupReferences(record.content).quoteMarkers.map((marker) =>
        stripMarkup(marker.label),
      ),
    ),
  )
  const labels = normalizedUnique([...personLabels.values()].flat())
  const replacementsById = new Map<string, string[]>()
  const truths = new Set(
    eligible.map((row) =>
      normalizeText(filterProfanity(previewText(parseQuizMarkup(row.content)))),
    ),
  )
  const normalizedLabels = new Map<string, string>()
  const labelKey = (label: string) => {
    const previous = normalizedLabels.get(label)
    if (previous !== undefined) return previous
    const key = normalizeText(filterProfanity(label))
    normalizedLabels.set(label, key)
    return key
  }
  const signed = new Map<string, Set<string>>()
  for (const row of eligible) {
    const key = normalizeText(filterProfanity(stripMarkup(row.content)))
    const existing = signed.get(key) ?? new Set()
    existing.add(labelKey(row.author || ''))
    signed.set(key, existing)
  }
  const questions: PlayQuestion[] = []

  for (const record of eligible) {
    const body = stripMarkup(record.content).trim()
    if (!body) continue

    const references = extractMarkupReferences(record.content)
    for (const content of ['person', 'quote'] as const) {
      const markers = content === 'person' ? references.personMarkers : references.quoteMarkers
      const targets = new Set<string>()
      for (const raw of markers) {
        const marker = { id: raw.id, label: stripMarkup(raw.label).trim() }
        const target = JSON.stringify([marker.id, marker.label])
        if (!marker.id || !marker.label || !body.includes(marker.label) || targets.has(target))
          continue
        targets.add(target)
        const base = baseQuestion(record, content, 'fill')
        const keyed = (type: PlayQuestion['type']) => ({
          ...base,
          type,
          id: `${questionId(base.sourceId, content, type)}:${target}`,
        })
        const id = canonical(marker.id)
        let pool = replacementsById.get(id)
        if (!pool) {
          pool = normalizedUnique(
            [...replacements].filter(([key]) => key !== id).map(([, name]) => name),
          )
          replacementsById.set(id, pool)
        }
        const candidates = content === 'person' ? pool : quoteOptions
        const normalized = labelKey(marker.label)
        const alternatives = candidates.filter(
          (label) => !body.includes(label) && labelKey(label) !== normalized,
        )
        const options = choicePool(
          marker.label,
          content === 'person' ? labels : quoteOptions,
          random,
        )
        const blankReference = { kind: content, ...marker }
        if (options.length === 4)
          questions.push({
            ...keyed('choice'),
            prompt:
              content === 'person'
                ? '原记录中被挖空的文字是什么？'
                : '请根据记录内容选择被挖空的术语。',
            answer: marker.label,
            choices: options,
            blankReference,
          })
        questions.push({
          ...keyed('fill'),
          prompt:
            content === 'person' ? '原记录中被挖空的文字是什么？' : '请填写记录中被挖空的术语。',
          answer: marker.label,
          choices: [],
          blankReference,
        })
        questions.push({
          ...keyed('judge'),
          type: 'judge',
          prompt: '请判断下方记录内容是否正确。',
          answer: '正确',
          choices: ['正确', '错误'],
          judgeTemplate: {
            kind: 'token',
            content,
            truths,
            originalBody: body,
            originalMarkup: base.markupBody,
            marker,
            alternatives,
          },
        })
      }
    }

    if (signedBy(record)) {
      const credited = signed.get(normalizeText(filterProfanity(body)))
      if (authors.length >= 4) {
        const choices = choicePool(record.author, authors, random)
        if (choices.length === 4)
          questions.push({
            ...baseQuestion(record, 'author', 'choice'),
            prompt: '请选择这条记录的记录人。',
            answer: record.author,
            choices,
          })
      }
      if (/^[a-z]+$/i.test(record.author))
        questions.push({
          ...baseQuestion(record, 'author', 'fill'),
          prompt: '请填写这条记录的记录人姓名拼音首字母。',
          answer: record.author.toLocaleLowerCase('zh-CN'),
          choices: [],
        })
      questions.push({
        ...baseQuestion(record, 'author', 'judge'),
        type: 'judge',
        prompt: '请判断下方记录人与记录内容是否匹配。',
        answer: '正确',
        choices: ['正确', '错误'],
        sideLabel: '记录人',
        sideText: record.author,
        judgeTemplate: {
          kind: 'author',
          answer: record.author,
          alternatives: (authorOptions.get(record.author) ?? authors).filter(
            (a) => !credited?.has(labelKey(a)),
          ),
        },
      })
    }
    if (record.recordType !== 'message' && dates.includes(record.date) && dates.length >= 4) {
      const choices = dateChoicePool(record.date, dates, random)
      if (choices.length === 4)
        questions.push({
          ...baseQuestion(record, 'date', 'choice'),
          prompt: '请选择这条记录的记录时间。',
          answer: record.date,
          choices,
        })
    }
  }
  return [...new Map(questions.map((question) => [question.id, question])).values()]
}

export function filteredQuestions(
  questions: PlayQuestion[],
  types: Set<PlayQuestion['type']>,
  contents: Set<PlayQuestion['content']>,
) {
  return questions.filter((question) => types.has(question.type) && contents.has(question.content))
}

const sourceIndex = new WeakMap<
  PlayQuestion[],
  { sources: string[]; groups: Map<string, PlayQuestion[]> }
>()

export type RecentQuestion = Pick<PlayQuestion, 'id' | 'sourceId'>

function unseen<T>(items: T[], recent: string[], key: (item: T) => string) {
  if (items.length < 2 || !recent.length) return items
  const blocked = new Set(recent.slice(1 - items.length))
  return items.filter((item) => !blocked.has(key(item)))
}

export function pickQuestion(
  questions: PlayQuestion[],
  random = Math.random,
  recent: RecentQuestion[] = [],
) {
  let index = sourceIndex.get(questions)
  if (!index) {
    const groups = new Map<string, PlayQuestion[]>()
    for (const q of questions) {
      const group = groups.get(q.sourceId) ?? []
      group.push(q)
      groups.set(q.sourceId, group)
    }
    const sources = unique([...groups.keys()])
    index = { sources, groups }
    sourceIndex.set(questions, index)
  }
  const source = pickRandom(
    unseen(
      index.sources,
      recent.slice(-4).map((q) => q.sourceId),
      (s) => s,
    ),
    random,
  )
  const sourceQuestions = source ? (index.groups.get(source) ?? []) : []
  const fresh = unseen(
    sourceQuestions,
    recent.filter((q) => q.sourceId === source).map((q) => q.id),
    (q) => q.id,
  )
  const contents = unique(fresh.map((question) => question.content))
  const content = pickRandom(contents, random)
  const contentQuestions = fresh.filter((question) => question.content === content)
  const question = pickRandom(contentQuestions, random)
  return question ? randomizeQuestion(question, random) : null
}

export function normalizeSecretQuestion(question: QuizQuestion): PlayQuestion {
  return {
    id: `secret:${question.id}:secret:fill`,
    entryId: question.id,
    sourceId: `secret:${question.id}`,
    type: 'fill',
    content: 'secret',
    prompt: question.prompt || '请完成这道题。',
    body: '',
    answer: question.answer,
    choices: [],
    explanation: question.explanation,
    image: question.image,
  }
}
