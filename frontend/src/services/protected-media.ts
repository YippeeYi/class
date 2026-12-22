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
  handles.delete(url)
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
function mediaRequest(path: string, token: string) {
  return {
    url: `${supabaseConfig.url}/functions/v1/archive-media?asset=${encodeURIComponent(path)}`,
    headers: {
      apikey: supabaseConfig.anonKey,
      authorization: `Bearer ${supabaseConfig.anonKey}`,
      'x-class-record-access': token,
    },
  }
}

function workerContainer() {
  try {
    return navigator.serviceWorker
  } catch {
    // Some privacy modes throw even when reading the property.
    return undefined
  }
}

workerContainer()?.addEventListener('message', (event) => {
  if (event.source !== workerContainer()?.controller || event.data?.type !== 'archive-media-read')
    return
  const grant = handles.get(event.data.handle)
  const token = getStoredAccessToken()
  event.ports[0]?.postMessage(
    grant && token === grant.token ? mediaRequest(grant.path, token) : null,
  )
})

async function control(container: ServiceWorkerContainer) {
  await container.register(worker, { scope: base.pathname })
  if (container.controller?.scriptURL === worker) return
  await new Promise<void>((resolve, reject) => {
    const done = () => {
      if (container.controller?.scriptURL !== worker) return
      clearTimeout(timer)
      container.removeEventListener('controllerchange', done)
      resolve()
    }
    const timer = setTimeout(() => {
      container.removeEventListener('controllerchange', done)
      reject(new Error('媒体访问初始化失败，请刷新后重试。'))
    }, 8000)
    container.addEventListener('controllerchange', done)
    done()
  })
}

async function readMedia(path: string, token: string) {
  const { url, headers } = mediaRequest(path, token)
  const response = await fetch(url, {
    headers,
    signal: downloadRequests.signal,
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
  })
  if (!response.ok) throw new Error('媒体不可用。')
  return response
}

export async function protectedMediaUrl(path: string) {
  const before = generation
  const token = getStoredAccessToken()
  const container = workerContainer()
  if (container && container.controller?.scriptURL !== worker) {
    ready ??= control(container).finally(() => {
      ready = undefined
    })
    await ready.catch(() => undefined)
  }
  if (!token || before !== generation || token !== getStoredAccessToken())
    throw new Error('访问范围已改变。')
  if (workerContainer()?.controller?.scriptURL !== worker) {
    // Only passive images and their dimensions can use the in-memory fallback.
    // The same Edge endpoint checks each read. Never substitute a Storage URL.
    if (!/\.(?:png|jpe?g|webp|avif|gif|txt)$/i.test(path))
      throw new Error('当前浏览器无法打开受保护的媒体。')
    const response = await readMedia(path, token)
    const type = response.headers.get('content-type')?.split(';')[0] ?? ''
    if (!/^(?:image\/(?:png|jpeg|gif|webp|avif)|application\/json|text\/plain)$/.test(type))
      throw new Error('不支持的媒体类型。')
    const bytes = await response.blob()
    if (before !== generation || token !== getStoredAccessToken())
      throw new Error('访问范围已改变。')
    const url = URL.createObjectURL(bytes)
    handles.set(url, { path, token })
    downloads.set(
      url,
      setTimeout(() => releaseDownload(url), 180_000),
    )
    return url
  }
  const handle = crypto.randomUUID()
  handles.set(handle, { path, token })
  return new URL(`_archive_media/${handle}`, base).href
}

export function isProtectedMediaUrl(url: string) {
  return url.startsWith(new URL('_archive_media/', base).href) || handles.has(url)
}

export async function downloadProtectedMedia(url: string, name: string) {
  if (!isProtectedMediaUrl(url)) throw new Error('原件地址不可用。')
  const { signal } = downloadRequests
  const grant = handles.get(url)
  if (grant && grant.token !== getStoredAccessToken()) throw new Error('访问范围已改变。')
  const response = grant
    ? await readMedia(grant.path, grant.token)
    : await fetch(url, { signal, cache: 'no-store' })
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
