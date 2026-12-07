import { getStoredAccessToken } from '@/features/auth/auth-storage'
import { supabaseConfig } from './supabase'

const base = new URL(import.meta.env.BASE_URL, window.location.origin)
const worker = new URL('archive-media-worker.js', base).href
const handles = new Map<string, { path: string; token: string }>()
const downloads = new Map<string, ReturnType<typeof setTimeout>>()
let downloadRequests = new AbortController()
let generation = 0
let ready: Promise<void> | undefined
function releaseDownload(url: string) {
  clearTimeout(downloads.get(url))
  downloads.delete(url)
  URL.revokeObjectURL(url)
}
function reset() {
  generation++
  handles.clear()
  downloadRequests.abort()
  downloadRequests = new AbortController()
  for (const url of downloads.keys()) releaseDownload(url)
}
window.addEventListener('classrecordcacheclearing', reset)
window.addEventListener('pagehide', reset)
navigator.serviceWorker?.addEventListener('message', (event) => {
  if (
    event.source !== navigator.serviceWorker.controller ||
    event.data?.type !== 'archive-media-read'
  )
    return
  const grant = handles.get(event.data.handle)
  const token = getStoredAccessToken()
  event.ports[0]?.postMessage(
    grant && token === grant.token
      ? {
          url:
            supabaseConfig.url +
            '/functions/v1/archive-media?asset=' +
            encodeURIComponent(grant.path),
          headers: {
            apikey: supabaseConfig.anonKey,
            authorization: `Bearer ${supabaseConfig.anonKey}`,
            'x-class-record-access': token,
          },
        }
      : null,
  )
})
async function control() {
  if (!navigator.serviceWorker) throw new Error('当前浏览器无法打开受保护的媒体。')
  await navigator.serviceWorker.register(worker, { scope: base.pathname })
  if (navigator.serviceWorker.controller?.scriptURL === worker) return
  await new Promise<void>((resolve, reject) => {
    const done = () => {
      if (navigator.serviceWorker.controller?.scriptURL !== worker) return
      clearTimeout(timer)
      navigator.serviceWorker.removeEventListener('controllerchange', done)
      resolve()
    }
    const timer = setTimeout(() => {
      navigator.serviceWorker.removeEventListener('controllerchange', done)
      reject(new Error('媒体访问初始化失败，请刷新后重试。'))
    }, 8000)
    navigator.serviceWorker.addEventListener('controllerchange', done)
    done()
  })
}
export async function protectedMediaUrl(path: string) {
  const before = generation
  const token = getStoredAccessToken()
  ready ??= control().catch((error) => {
    ready = undefined
    throw error
  })
  await ready
  if (!token || before !== generation || token !== getStoredAccessToken())
    throw new Error('访问范围已改变。')
  const handle = crypto.randomUUID()
  handles.set(handle, { path, token })
  return new URL(`_archive_media/${handle}`, base).href
}

export function isProtectedMediaUrl(url: string) {
  return url.startsWith(new URL('_archive_media/', base).href)
}

export async function downloadProtectedMedia(url: string, name: string) {
  if (!isProtectedMediaUrl(url)) throw new Error('原件地址不可用。')
  const { signal } = downloadRequests
  const response = await fetch(url, { signal, cache: 'no-store' })
  if (!response.ok) throw new Error('原件下载失败。')
  const bytes = await response.blob()
  signal.throwIfAborted()
  const blobUrl = URL.createObjectURL(bytes)
  downloads.set(
    blobUrl,
    setTimeout(() => releaseDownload(blobUrl), 30_000),
  )
  const link = document.createElement('a')
  link.href = blobUrl
  link.download = name
  document.body.append(link)
  link.click()
  link.remove()
}
