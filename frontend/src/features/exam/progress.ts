import { getStoredAccessToken } from '@/features/auth/auth-storage'
import {
  type Answer,
  type Catalog,
  examRequest,
  type LibraryPaper,
  type Paper,
  type Question,
  validPath,
} from './model'

type Progress = { index: number; answers: Answer[] }

function valid(q: Question, a: unknown) {
  if (a === null) return true
  if (q.type === 'pair')
    return (
      Array.isArray(a) &&
      a.length === 3 &&
      a.every((id, i) => id === '' || (a.indexOf(id) === i && q.people.some((p) => p.id === id)))
    )
  if (q.type === 'links') return validPath(q, a)
  if (typeof a !== 'string') return false
  if (q.type === 'fill') return a.length <= (q.extended ? 8192 : 64)
  if (q.type === 'guess') return q.people.some((p) => p.id === a)
  return q.options.some((_, i) => a === String(i))
}

export async function prefix(token: string) {
  const bytes = new TextEncoder().encode(`classRecord:exam:v1:${token}`)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return `classRecord:exam:v1:${btoa(String.fromCharCode(...new Uint8Array(digest)))}:`
}

export type Entry = LibraryPaper & { answered: number; draft: boolean }

export function dailyStatus(today?: LibraryPaper, draft = false) {
  return today && !today.available
    ? '暂不可用'
    : today?.submitted
      ? '已交卷，待公布'
      : draft
        ? '作答中'
        : '未作答'
}

export async function clearPaper(token: string, id: string, notify = false) {
  try {
    const scope = await prefix(token)
    localStorage.removeItem(scope + id)
    if (notify) {
      // A never-opened challenge has no draft key to remove.
      localStorage.setItem(`${scope}removed`, id)
      localStorage.removeItem(`${scope}removed`)
    }
  } catch {
    /* Server decisions survive unavailable storage. */
  }
}

function receipt(key: string, paper: Pick<Paper, 'date'>) {
  try {
    localStorage.setItem(
      key,
      JSON.stringify({ kind: paper.date ? 'daily' : 'challenge', submitted: true }),
    )
  } catch {
    // The server receipt always takes precedence over stale drafts.
  }
}

export async function savedPapers(token: string, clear: () => Promise<void>, signal: AbortSignal) {
  const prefixKey = await prefix(token)
  const drafts = new Map<string, { updatedAt?: string; answered: number; submitted: boolean }>()
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(prefixKey)) continue
    const id = key.slice(prefixKey.length)
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id)) continue
    try {
      const { answers, updatedAt, submitted } = JSON.parse(localStorage.getItem(key) ?? '{}')
      const answered = Array.isArray(answers)
        ? answers.filter((a) =>
            Array.isArray(a) ? a.length && a.every(Boolean) : typeof a === 'string' && a.trim(),
          ).length
        : 0
      drafts.set(id, {
        answered,
        submitted: submitted === true,
        updatedAt:
          typeof updatedAt === 'string' && Number.isFinite(Date.parse(updatedAt))
            ? updatedAt
            : undefined,
      })
    } catch {
      // One malformed draft must not obscure the other papers.
    }
  }
  const entries = new Map<string, Entry>()
  const ids = [...drafts.keys()]
  let catalog: Catalog
  // Stay below the existing RPC payload limit even after years of local drafts.
  do {
    catalog = await examRequest<Catalog>(
      token,
      clear,
      'catalog',
      null,
      { ids: ids.splice(0, 150) },
      signal,
    )
    signal.throwIfAborted()
    for (const paper of catalog.papers) {
      const draft = drafts.get(paper.id)
      if (paper.submitted && !draft?.submitted && getStoredAccessToken() === token)
        receipt(prefixKey + paper.id, paper)
      entries.set(paper.id, {
        ...paper,
        draft: !!draft && !paper.reviewed && !paper.submitted,
        answered: draft?.answered ?? 0,
        updatedAt: (!paper.submitted && draft?.updatedAt) || paper.updatedAt,
      })
    }
  } while (ids.length)
  for (const id of drafts.keys())
    if (!signal.aborted && (!entries.has(id) || entries.get(id)?.reviewed))
      await clearPaper(token, id)
  return {
    ...catalog,
    papers: [...entries.values()].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)),
  }
}

// Called only after a fresh server read. Never store the paper, scoring data or session token.
export async function openProgress(token: string, paper: Paper, signal?: AbortSignal) {
  const questions = paper.questions ?? []
  let initial: Progress = { index: 0, answers: questions.map(() => null) }
  let status = ''
  let key = ''
  let previous: string | null = null
  const serialize = (progress: Progress) =>
    JSON.stringify({
      ...progress,
      kind: paper.date ? 'daily' : 'challenge',
      updatedAt: new Date().toISOString(),
    })
  const unavailable = '本机暂时无法保存，请保持页面打开。'
  try {
    key = (await prefix(token)) + paper.id
    if (signal?.aborted || getStoredAccessToken() !== token) throw Error()
    previous = localStorage.getItem(key)
    if (paper.review) localStorage.removeItem(key)
    else if (paper.submitted) receipt(key, paper)
    else if (previous) {
      const { index, answers, submitted } = JSON.parse(previous)
      if (submitted) throw Error()
      if (
        Number.isInteger(index) &&
        questions[index] &&
        Array.isArray(answers) &&
        answers.length === questions.length &&
        questions.every((q, i) => valid(q, answers[i]))
      ) {
        initial = { index, answers }
        status = index || answers.some((a) => a !== null) ? '已恢复本机进度' : '进度已保存到本机'
      }
    } else {
      previous = serialize(initial)
      localStorage.setItem(key, previous)
    }
  } catch {
    previous = null
    status = unavailable
  }
  return {
    initial,
    status,
    save(progress: Progress) {
      try {
        if (!key || getStoredAccessToken() !== token) return unavailable
        if (previous !== localStorage.getItem(key)) return '其他窗口已更新进度，请刷新试卷。'
        const next = serialize(progress)
        localStorage.setItem(key, next)
        previous = next
        return '进度已保存到本机'
      } catch {
        return unavailable
      }
    },
    finish() {
      if (key && getStoredAccessToken() === token) receipt(key, paper)
    },
  }
}
export type ProgressStore = Awaited<ReturnType<typeof openProgress>>
