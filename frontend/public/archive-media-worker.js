// Only proxy this app's opaque media handles. The controlling page supplies fresh credentials.
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()))
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))
self.addEventListener('fetch', event => {
  const prefix = new URL('_archive_media/', self.registration.scope).href
  if (!event.request.url.startsWith(prefix)) return
  event.respondWith(read(event, event.request.url.slice(prefix.length)))
})
async function read(event, handle) {
  const absent = () => new Response(null, {status:404, headers:{'Cache-Control':'private, no-store'}})
  if (!['GET', 'HEAD'].includes(event.request.method)) return absent()
  const client = await self.clients.get(event.clientId)
  if (!client || !client.url.startsWith(self.registration.scope) || !/^[0-9a-f-]{36}$/.test(handle)) return absent()
  const port = new MessageChannel()
  const access = await new Promise(resolve => {
    const timer = setTimeout(() => resolve(null), 3000)
    port.port1.onmessage = message => { clearTimeout(timer); resolve(message.data) }
    client.postMessage({type:'archive-media-read', handle}, [port.port2])
  })
  port.port1.close()
  if (!access) return absent()
  const headers = new Headers(access.headers)
  const range = event.request.headers.get('range')
  if (range) headers.set('range', range)
  try {
    return await fetch(access.url, {method:event.request.method, headers, cache:'no-store', credentials:'omit', redirect:'error', signal:event.request.signal})
  } catch { return absent() }
}
