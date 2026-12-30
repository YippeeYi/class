import { getStoredAccessToken } from '@/features/auth/auth-storage'
import type { QuizMarkupNode } from '@/lib/markup'
import { getSupabase } from '@/services/supabase'

export const titles = {
  choice: '选择',
  judge: '判断',
  fill: '填空',
  links: '连线',
  guess: '猜人',
  pair: '人物配对',
}
type PersonOption = { id: string; name: string }
type Ordinary = {
  type: 'choice' | 'judge' | 'fill'
  prompt: string
  body: string
  preview?: QuizMarkupNode[]
  options: string[]
  extended?: boolean
}
type Links = {
  type: 'links'
  distinctRecords?: boolean
  start: string
  end: string
  people: PersonOption[]
  records: { number: number; date: string; body: string; preview?: QuizMarkupNode[] }[]
} & (
  | { steps: number; maxSteps?: never; minSteps?: never }
  | { maxSteps: number; minSteps?: 2; steps?: never }
)
export const slots = ['A', 'B', 'C']
type Pair = { type: 'pair'; clues: string[][]; people: PersonOption[] }
// Issued v1 papers retain their original prompt and answer format.
type Guess = { type: 'guess'; clues: string[]; people: PersonOption[] }
export type Question = (Ordinary | Links | Guess | Pair) & { points: number; number: number }
export type Answer = string | string[] | null
export type Result = {
  score: number
  marks: number[]
  answers: Answer[]
  key: { answer: Answer; sources: string[] }[]
  practice: boolean
  nickname: string | null
  hostScore: number | null
}
export type Paper = {
  id: string
  date: string | null
  releaseAt: string | null
  closed: boolean
  submitted: boolean
  questions?: Question[]
  result?: Result
  review?: Result['key']
  board?: { rank: number; nickname: string; score: number; mine: boolean }[]
}

export function validPath(q: Links, a: unknown): a is string[] {
  if (
    !Array.isArray(a) ||
    a.length % 2 !== 1 ||
    (q.steps
      ? a.length !== 2 * q.steps - 1
      : a.length > 2 * (q.maxSteps ?? 0) - 1 || (q.minSteps === 2 && a.length < 3))
  )
    return false
  const records = new Set<string>()
  const used = new Set([q.start, q.end])
  return a.every((v, i) => {
    if (typeof v !== 'string') return false
    if (!v) return true
    if (i % 2 === 0) {
      if (q.distinctRecords && records.has(v)) return false
      records.add(v)
      return q.records.some((_, j) => String(j) === v)
    }
    if (used.has(v) || !q.people.some((p) => p.id === v)) return false
    used.add(v)
    return true
  })
}

export function complete(q: Question, a: Answer | undefined) {
  if (q.type === 'pair') return Array.isArray(a) && a.length === 3 && a.every(Boolean)
  if (q.type === 'links') return validPath(q, a) && a.every(Boolean)
  return typeof a === 'string' && a.trim() !== ''
}

export function describe(q: Question, a: Answer) {
  if (!a) return '未答'
  if (q.type === 'pair')
    return slots
      .map((s, i) => `${s} · ${q.people.find((p) => p.id === a[i])?.name || '未填'}`)
      .join('　')
  if (q.type === 'links') {
    if (!Array.isArray(a)) return '未答'
    const name = (id: string) => q.people.find((p) => p.id === id)?.name
    return [
      name(q.start),
      ...a.map((v, i) => (!v ? '未填' : i % 2 ? name(v) : `第 ${Number(v) + 1} 则`)),
      name(q.end),
    ].join(' → ')
  }
  if (q.type === 'guess') return q.people.find((p) => p.id === a)?.name || '未答'
  return q.type === 'fill' ? String(a) : q.options[Number(a)] || '未答'
}

export type Catalog = { today: string; releaseAt: string; papers: LibraryPaper[] }

export type LibraryPaper = Pick<Paper, 'id' | 'date' | 'submitted' | 'releaseAt'> & {
  available: boolean
  updatedAt: string
  total?: number
  score?: number
  reviewed: boolean
  rank?: number | null
  practice?: boolean
}
export async function examRequest<
  T extends Catalog | Paper | { deleted: boolean } | { midnight: number; launch: boolean } = Paper,
>(
  token: string,
  clear: () => Promise<void>,
  action: string,
  id: string | null = null,
  payload: object = {},
  signal?: AbortSignal,
) {
  const active = () => token && getStoredAccessToken() === token && !signal?.aborted
  if (!active()) throw Error('访问权限已变更。')
  const timeout = AbortSignal.timeout(25000)
  const { data, error } = await getSupabase(token)
    .rpc('class_exam', { action, paper_id: id, payload })
    .abortSignal(signal ? AbortSignal.any([signal, timeout]) : timeout)
  if (!active()) throw Error('访问权限已变更。')
  if (error?.code === '42501') {
    await clear()
    throw Error('访问权限已变更。')
  }
  if (error?.code === 'PT410' && error.message === 'Retired paper')
    throw Error('测试卷已退役。', { cause: error.code })
  if (error?.code === 'PT410') throw Error('挑战记录已删除。', { cause: error.code })
  if (error?.code === 'PT423') throw Error('已查看答案，无法再作答。')
  if (error?.code === 'PT409' && action === 'forget')
    throw Error('挑战状态已变更，请核对后重新确认删除。', { cause: error.code })
  if (error?.code === 'PT409') throw Error('考试时间已变更，请刷新试卷。')
  if (error?.code === 'PT429') throw Error('操作过于频繁，请稍后重试。')
  if (error?.code === 'P0002') throw Error('试卷暂不可用，请稍后重试。')
  if (error?.code === '22023' && action === 'forget') throw Error('删除失败，请重试。')
  if (error?.code === '22023') throw Error('请检查答案或昵称。')
  if (error || !data) throw Error('暂时无法连接考试服务，请重试。')
  return data as T
}
