import { AwsClient } from 'npm:aws4fetch@1.0.20'

const endpoint = Deno.env.get('SUPABASE_URL')!
const anon = Deno.env.get('SUPABASE_ANON_KEY')!
const project = new URL(endpoint).hostname.match(/^([a-z0-9]+)\.supabase\.co$/)?.[1]
const accessKeyId = Deno.env.get('ARCHIVE_S3_ACCESS_KEY_ID')
const secretAccessKey = Deno.env.get('ARCHIVE_S3_SECRET_ACCESS_KEY')
const region = Deno.env.get('ARCHIVE_S3_REGION')
// Supabase S3 object reads do not use the serving CDN. Never fall back to Storage's HTTP serving paths.
const storage = project && accessKeyId && secretAccessKey && region
  ? new AwsClient({ accessKeyId, secretAccessKey, region, service: 's3' })
  : null

Deno.serve(async (request) => {
  const origin = request.headers.get('origin') || ''
  const headers = new Headers({
    'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "sandbox; default-src 'none'",
    'Vary': 'Origin, Range', 'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
  })
  if (origin === 'https://yippeeyi.github.io' || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))
    headers.set('Access-Control-Allow-Origin', origin)
  const missing = () => new Response(null, { status: 404, headers })
  if (request.method === 'OPTIONS') {
    headers.set('Access-Control-Allow-Headers','authorization, apikey, range, x-class-record-access')
    headers.set('Access-Control-Allow-Methods','GET, HEAD, OPTIONS')
    return new Response(null, { status:204, headers })
  }
  const name = new URL(request.url).searchParams.get('asset') || ''
  const token = request.headers.get('x-class-record-access')
  if (!storage || !token || !['GET','HEAD'].includes(request.method) || !name || name.length > 512 ||
      name.split('/').some(part=>!part || part === '.' || part === '..') || /[\\?#%\u0000-\u001f]/.test(name)) return missing()
  const range = request.method === 'GET' ? request.headers.get('Range') : null
  try {
    // The invitation session and current resource scope are checked for every media request.
    const permitted = await fetch(endpoint + '/rest/v1/rpc/class_media_readable', {
      method:'POST', headers:{ apikey:anon, authorization:'Bearer '+anon,'x-class-record-access':token,'content-type':'application/json' },
      body:JSON.stringify({wanted:name,allow_admin:true}), signal:request.signal, redirect:'error',
    })
    if (!permitted.ok || await permitted.json() !== true) return missing()
    const url = `https://${project}.storage.supabase.co/storage/v1/s3/classrecord-private/` +
      name.split('/').map(encodeURIComponent).join('/')
    const read = async (method: string, byteRange: string | null) => {
      const signed = await storage.sign(url, { method, headers: byteRange ? { Range: byteRange } : undefined })
      return fetch(signed, { cache: 'no-store', redirect: 'error', signal: request.signal })
    }
    const invalidRange = async (contentRange?: string | null) => {
      if (!contentRange || !/^bytes \*\/\d+$/.test(contentRange)) {
        const meta = await read('HEAD', null)
        const length = meta.headers.get('content-length')
        if (!meta.ok || !length || !/^\d+$/.test(length)) return missing()
        contentRange = `bytes */${length}`
      }
      headers.set('Content-Range', contentRange)
      headers.set('Accept-Ranges', 'bytes')
      return new Response(null, { status: 416, headers })
    }
    if (range && !/^bytes=(?:\d{1,20}-\d{0,20}|-\d{1,20})$/.test(range)) return await invalidRange()
    const result = await read(request.method, range)
    if (result.status === 416 && range) {
      await result.body?.cancel()
      return await invalidRange(result.headers.get('content-range'))
    }
    if (result.status !== (range ? 206 : 200)) { await result.body?.cancel(); return missing() }
    for (const key of ['content-length','content-range','content-type','accept-ranges']) {
      const value = result.headers.get(key)
      if (value) headers.set(key,value)
    }
    return new Response(request.method === 'HEAD' ? null : result.body,{status:result.status,headers})
  } catch { return missing() }
})
