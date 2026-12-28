import { getStoredAccessToken } from '@/features/auth/auth-storage'
import type { Answer, Paper, Question } from './model'

type Progress = { index: number; answers: Answer[] }

function valid(q: Question, a: unknown) {
  if (a === null) return true
  if (q.type === 'pair')
    return (
      Array.isArray(a) &&
      a.length === 3 &&
      a.every((id, i) => id === '' || (a.indexOf(id) === i && q.people.some((p) => p.id === id)))
    )
  if (q.type === 'links')
    return (
      Array.isArray(a) &&
      a.length === q.steps * 2 - 1 &&
      a.every(
        (v, i) =>
          typeof v === 'string' &&
          (!v ||
            (i % 2 ? q.people.some((p) => p.id === v) : q.records.some((_, j) => String(j) === v))),
      )
    )
  if (typeof a !== 'string') return false
  if (q.type === 'fill') return a.length <= 64
  if (q.type === 'guess') return q.people.some((p) => p.id === a)
  return q.options.some((_, i) => a === String(i))
}

async function prefix(token: string) {
  const bytes = new TextEncoder().encode(`classRecord:exam:v1:${token}`)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return `classRecord:exam:v1:${btoa(String.fromCharCode(...new Uint8Array(digest)))}:`
}

export async function savedPapers(token: string) {
  try {
    const key = await prefix(token)
    return Object.keys(localStorage)
      .filter((k) => k.startsWith(key))
      .map((k) => k.slice(key.length))
      .filter((id) => /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id))
  } catch {
    return []
  }
}

// Called only after a fresh server read. Never store the paper, scoring data or session token.
export async function openProgress(token: string, paper: Paper) {
  const questions = paper.questions ?? []
  let initial: Progress = { index: 0, answers: questions.map(() => null) }
  let status = ''
  let key = ''
  let previous: string | null = null
  const unavailable = '本机暂时无法保存，请保持页面打开。'
  try {
    key = (await prefix(token)) + paper.id
    previous = localStorage.getItem(key)
    if (paper.submitted) localStorage.removeItem(key)
    else if (previous) {
      const { index, answers } = JSON.parse(previous)
      if (
        Number.isInteger(index) &&
        questions[index] &&
        Array.isArray(answers) &&
        answers.length === questions.length &&
        questions.every((q, i) => valid(q, answers[i]))
      ) {
        initial = { index, answers }
        status = '已恢复本机进度'
      }
    }
  } catch {
    status = unavailable
  }
  return {
    initial,
    status,
    save(progress: Progress) {
      try {
        if (!key || getStoredAccessToken() !== token) return unavailable
        if (previous !== localStorage.getItem(key)) return '其他窗口已更新进度，请刷新试卷。'
        const next = JSON.stringify(progress)
        localStorage.setItem(key, next)
        previous = next
        return '进度已保存到本机'
      } catch {
        return unavailable
      }
    },
    remove() {
      try {
        if (key) localStorage.removeItem(key)
      } catch {
        /* The server lock takes precedence over stale drafts. */
      }
    },
  }
}
export type ProgressStore = Awaited<ReturnType<typeof openProgress>>
