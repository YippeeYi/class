import assert from 'node:assert/strict'
import { readFrontend } from './test-react-helpers.mjs'

const data = await readFrontend('src/services/data.ts')
const cache = await readFrontend('src/services/cache.ts')
assert.match(cache, /const inflight = new Map/, 'data requests need a shared promise cache')
assert.match(
  cache,
  /const pending = inflight\.get\(scoped\)[\s\S]*if \(pending\) return pending/,
  'normal loads and forced retries must share the same in-flight request',
)
assert.match(
  cache,
  /inflight\.get\(scoped\) === request/,
  'an older request must not remove a newer request from the dedupe map',
)
assert.match(cache, /inflight\.delete\(scoped\)/, 'completed resources must leave the request dedupe map')
assert.match(cache, /indexedDB\.open/, 'the archive needs a persistent IndexedDB cache')
assert.match(cache, /accessScope\(\).*authorizedAt/s, 'persistent cache entries must be scoped to the current access grant')
assert.match(data, /export function clearDataCache/, 'access removal must be able to clear data cache')
assert.match(data, /loadCached/, 'record reads must use the shared cache')
console.log('React data cache checks passed.')

// Exercise the actual loader with asynchronous IndexedDB, including teardown races.
const { createServer } = await import('vite')
const { frontend } = await import('./test-react-helpers.mjs')
const { default: path } = await import('node:path')
const memoryStorage = () => {
  const entries = new Map()
  return { getItem: (key) => entries.get(key) ?? null, setItem: (key, value) => entries.set(key, value), removeItem: (key) => entries.delete(key), clear: () => entries.clear(), entries }
}
globalThis.window = Object.assign(new EventTarget(), { navigation: new EventTarget() })
function traverse(sameDocument = false) {
  const controller = new AbortController()
  window.navigation.dispatchEvent(Object.assign(new Event('navigate'), {
    destination: { sameDocument }, navigationType: 'traverse', signal: controller.signal,
  }))
  return controller
}
let versionRequests = 0
let finishVersion
const versionReady = new Promise((resolve) => { finishVersion = resolve })
globalThis.fetch = async () => {
  versionRequests++
  await versionReady
  return new Response('\"1\"', { headers: { 'content-type': 'application/json' } })
}
globalThis.localStorage = memoryStorage()
globalThis.sessionStorage = memoryStorage()
const setScope = (authorizedAt) => localStorage.setItem('classRecord:inviteAccess', JSON.stringify({ type: 'invite', token: 'fixture', authorizedAt }))
setScope('first')
const stored = new Map()
let deferOpen = null
let failTransaction = false
const readFailures = new Map()
let abortAfterRead = false
let finishWrite = null
let deferWrite = false
const database = {
  close() {},
  objectStoreNames: { contains: () => true },
  transaction() {
    if (failTransaction) throw new Error('storage unavailable')
    const tx = { objectStore: () => ({
      get(key) { const request = {}; setImmediate(() => {
        const failures = readFailures.get(key) || 0
        if (failures) {
          readFailures.set(key, failures - 1)
          request.onerror?.()
          tx.onabort?.()
          return
        }
        request.result = stored.get(key)
        request.onsuccess?.()
        if (abortAfterRead) tx.onabort?.()
        else tx.oncomplete?.()
      }); return request },
      put(entry) { const commit = () => { stored.set(entry.key, entry); tx.oncomplete?.() }; setImmediate(() => { if (deferWrite) finishWrite = commit; else commit() }); return {} },
    }) }
    return tx
  },
}
window.indexedDB = globalThis.indexedDB = {
  open() { const request = { result: database }; setImmediate(() => { if (deferOpen) deferOpen(() => request.onsuccess()); else request.onsuccess() }); return request },
}
const vite = await createServer({ configFile: false, root: frontend, resolve: { alias: { '@': path.join(frontend, 'src') } }, server: { middlewareMode: true }, logLevel: 'silent' })
try {
  const { loadCached, clearRuntimeCache } = await vite.ssrLoadModule('/src/services/cache.ts')
  let requests = 0
  const loader = async () => { requests += 1; return ['loaded'] }
  const leaving = traverse()
  const initialReads = Promise.all(Array.from({ length: 10 }, () => loadCached({ key: 'shared', loader })))
  await new Promise(setImmediate)
  assert.equal(versionRequests, 0, 'a departing document must not initiate the revision check')
  leaving.abort()
  await new Promise(setImmediate)
  assert.equal(requests, 0, 'business reads wait for the single initial revision result')
  assert.equal(versionRequests, 1, 'simultaneous readers share one version request')
  finishVersion()
  const values = await initialReads
  assert.equal(requests, 1, 'concurrent IndexedDB misses must make one request')
  assert.equal(values.length, 10)
  traverse(true)
  assert.deepEqual(await loadCached({ key: 'shared', loader }), ['loaded'], 'same-document history must stay interactive')
  traverse()
  let resumed = false
  const restored = loadCached({ key: 'restored', business: false, persistent: false, loader: async () => {
    resumed = true
    return ['resumed']
  } })
  await new Promise(setImmediate)
  assert.equal(resumed, false, 'metadata reads pause during cross-document history traversal')
  window.dispatchEvent(new Event('pageshow'))
  assert.deepEqual(await restored, ['resumed'])
  traverse()
  const invalidated = loadCached({ key: 'revoked', persistent: false, loader: () => assert.fail('revoked read ran') })
  const revoked = assert.rejects(invalidated, /访问范围已改变/)
  await new Promise(setImmediate)
  clearRuntimeCache()
  window.dispatchEvent(new Event('pageshow'))
  await revoked
  console.log('History traversal cancellation, restoration, same-page navigation and revoked reads passed.')
  let resolveNetwork
  const pending = loadCached({ key: 'teardown', persistent: false, loader: () => new Promise((resolve) => { resolveNetwork = resolve }) })
  const pendingRejected = assert.rejects(pending, /访问范围已改变/)
  await new Promise(setImmediate)
  clearRuntimeCache()
  setScope('second')
  resolveNetwork(['private old result'])
  await pendingRejected
  assert.equal([...sessionStorage.entries.values()].some((value) => value.includes('private old result')), false)
  let finishOpen
  const opened = new Promise((resolve) => { deferOpen = (finish) => { finishOpen = finish; resolve() } })
  const opening = loadCached({ key: 'opening', loader: () => { assert.fail('cleared request must not start its network loader') } })
  const openingRejected = assert.rejects(opening, /访问范围已改变/)
  await opened
  clearRuntimeCache()
  deferOpen = null
  finishOpen()
  await openingRejected
  failTransaction = true
  assert.deepEqual(await loadCached({ key: 'broken-storage', loader }), ['loaded'])
  await new Promise(setImmediate)
  failTransaction = false
  clearRuntimeCache()
  sessionStorage.clear()
  stored.set('v7:access-second:transient-read', { time: Date.now(), version: '1', data: ['persisted'] })
  const regularOpen = indexedDB.open
  let failNextOpen = true
  indexedDB.open = (...args) => {
    if (!failNextOpen) return regularOpen(...args)
    failNextOpen = false
    const request = {}
    setImmediate(() => request.onerror?.())
    return request
  }
  try {
    assert.deepEqual(await loadCached({ key: 'transient-read', loader: () => assert.fail('transient IndexedDB failure must not refetch') }), ['persisted'])
  } finally {
    indexedDB.open = regularOpen
  }
  for (const key of ['archive-supplements', 'record-page-positions:false']) {
    clearRuntimeCache()
    sessionStorage.clear()
    const scoped = `v7:access-second:${key}`
    const original = { time: Date.now(), version: '1', data: ['existing'] }
    stored.set(scoped, original)
    readFailures.set(scoped, 1)
    assert.deepEqual(await loadCached({ key, loader: () => assert.fail('one read error must recover the existing entry') }), original.data)
    assert.deepEqual(stored.get(scoped), original, 'a failed read must preserve the existing entry')
    clearRuntimeCache()
    sessionStorage.clear()
    readFailures.set(scoped, 2)
    deferWrite = true
    let completed = false
    let fallbackRequests = 0
    const fallback = loadCached({ key, loader: async () => { fallbackRequests++; return ['updated'] } }).then((data) => { completed = true; return data })
    while (!finishWrite) await new Promise(setImmediate)
    assert.equal(completed, false, 'network fallback must finish persistence before the page can close')
    assert.deepEqual(stored.get(scoped), original, 'read failures never delete valid cached data')
    const concurrent = loadCached({ key, force: true, loader: () => assert.fail('a pending persistence write must still deduplicate readers') })
    finishWrite()
    finishWrite = null
    deferWrite = false
    assert.deepEqual(await fallback, ['updated'])
    assert.deepEqual(await concurrent, ['updated'])
    assert.equal(fallbackRequests, 1)
    clearRuntimeCache()
    sessionStorage.clear()
    assert.deepEqual(await loadCached({ key, loader: () => assert.fail('reopening must use the recovered IndexedDB entry') }), ['updated'])
  }
  clearRuntimeCache()
  sessionStorage.clear()
  stored.set('v7:access-second:aborted-read', { time: Date.now(), version: '1', data: ['uncommitted'] })
  abortAfterRead = true
  try {
    assert.deepEqual(await loadCached({ key: 'aborted-read', loader: async () => ['fallback after abort'] }), ['fallback after abort'], 'an aborted read transaction must not count as a cache hit')
  } finally { abortAfterRead = false }
  clearRuntimeCache()
  sessionStorage.clear()
  let failedLoads = 0
  await assert.rejects(loadCached({ key: 'failed-loader', loader: async () => { failedLoads++; throw new Error('offline') } }), /offline/)
  assert.deepEqual(await loadCached({ key: 'failed-loader', loader: async () => { failedLoads++; return ['recovered'] } }), ['recovered'])
  assert.equal(failedLoads, 2, 'a rejected request promise must not poison subsequent reads')
  deferWrite = true
  const writing = loadCached({ key: 'write-teardown', loader: async () => ['private pending write'] })
  const writingRejected = assert.rejects(writing, /访问范围已改变/)
  while (!finishWrite) await new Promise(setImmediate)
  clearRuntimeCache()
  finishWrite()
  finishWrite = null
  deferWrite = false
  await writingRejected
  assert.equal([...sessionStorage.entries.values()].some((value) => value.includes('private pending write')), false, 'teardown during persistence must not publish an old result')
  console.log('Transient read errors, aborted transactions, committed fallback writes, reopening and rejected-promise recovery passed.')
  clearRuntimeCache()
  const timestamp = Date.now() - 2000
  stored.set('v7:access-second:stale', { time: timestamp, version: '1', data: ['offline'] })
  assert.deepEqual(await loadCached({ key: 'stale', freshTtl: 1000, staleTtl: 5000, loader: () => Promise.reject(new Error('offline')) }), ['offline'])
  assert.equal(stored.get('v7:access-second:stale').time, timestamp, 'stale fallback cannot renew data freshness')
  stored.set('v7:access-second:verified-stale', { time: Date.now() - 2 * 24 * 60 * 60 * 1000, version: '1', data: ['still current'] })
  assert.deepEqual(await loadCached({ key: 'verified-stale', loader: () => assert.fail('verified revision must reuse retained data beyond the soft TTL') }), ['still current'])
  const { acceptDataVersion, getDataVersion } = await vite.ssrLoadModule('/src/services/data-revision.ts')
  const imageLoader = () => loadCached({ key: 'image-dimensions:retained', business: false, loader: async () => { requests++; return { width: 136, height: 127 } } })
  const dimensions = await imageLoader()
  await new Promise(setImmediate)
  const credentials = localStorage.getItem('classRecord:inviteAccess')
  const loadVersioned = (value) => loadCached({ key: 'versioned', loader: async () => { requests++; return value } })
  assert.equal(await loadVersioned('old'), 'old')
  await new Promise(setImmediate)
  const oldRequests = requests
  assert.equal(acceptDataVersion('2'), true)
  assert.equal(await loadVersioned('new'), 'new', 'version update bypasses old memory/session/IndexedDB entries')
  assert.equal(requests, oldRequests + 1)
  clearRuntimeCache()
  assert.equal(await loadVersioned('unexpected'), 'new', 'new version persists through runtime reset')
  assert.equal(acceptDataVersion('2'), false, 'duplicate notification must not invalidate')
  assert.equal(acceptDataVersion('1'), false, 'late response must not restore an old version')
  assert.equal(acceptDataVersion('invalid'), false)
  assert.equal(getDataVersion(), '2')
  const readsBeforeImage = requests
  assert.deepEqual(await imageLoader(), dimensions, 'image metadata survives business invalidation and memory reset')
  assert.equal(requests, readsBeforeImage, 'persisted image metadata must not be re-requested')
  assert.equal(localStorage.getItem('classRecord:inviteAccess'), credentials, 'revision never mutates credentials')
  let finishOld
  const oldRequest = loadCached({ key: 'changing-version', persistent: false, loader: () => new Promise((resolve) => { finishOld = resolve }) })
  const superseded = assert.rejects(oldRequest, /访问范围已改变/)
  await new Promise(setImmediate)
  acceptDataVersion('3')
  const newest = loadCached({ key: 'changing-version', persistent: false, loader: async () => 'latest' })
  finishOld('outdated')
  await superseded
  assert.equal(await newest, 'latest', 'in-flight old reads cannot overwrite a new revision')
  assert.equal([...sessionStorage.entries.values()].some((value) => value.includes('outdated')), false)
  console.log('Business revision cache invalidation, persistence, dedupe, stale response and credential preservation passed.')
  console.log('Runtime cache concurrency, access teardown, storage failure and stale-age checks passed.')
} finally { await vite.close() }
