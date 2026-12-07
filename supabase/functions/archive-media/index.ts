// Invitation authorization runs under anon for every read, including video seek requests.
const endpoint = Deno.env.get('SUPABASE_URL')!
const anon = Deno.env.get('SUPABASE_ANON_KEY')!
const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
Deno.serve(async (request) => {
  const origin = request.headers.get('origin') || ''
  const headers = new Headers({
    'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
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
  if (!token || !['GET','HEAD'].includes(request.method) || !name || name.length > 512 ||
      name.split('/').some(part=>!part || part === '.' || part === '..') || /[\\?#%\u0000-\u001f]/.test(name)) return missing()
  const range = request.headers.get('Range')
  if (range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) return new Response(null,{status:416,headers})
  try {
    const permitted = await fetch(endpoint + '/rest/v1/rpc/class_media_readable', {
      method:'POST', headers:{ apikey:anon, authorization:'Bearer '+anon,'x-class-record-access':token,'content-type':'application/json' },
      body:JSON.stringify({wanted:name,allow_admin:true}), signal:request.signal,
    })
    if (!permitted.ok || await permitted.json() !== true) return missing()
    const upstreamHeaders = new Headers({apikey:service,authorization:'Bearer '+service})
    if (range) upstreamHeaders.set('Range',range)
    const url = endpoint + '/storage/v1/object/authenticated/classrecord-private/' + name.split('/').map(encodeURIComponent).join('/')
    const result = await fetch(url,{method:request.method,headers:upstreamHeaders,signal:request.signal,redirect:'error'})
    if (!result.ok && result.status !== 416) { await result.body?.cancel(); return missing() }
    for (const key of ['content-length','content-range','content-type','accept-ranges']) {
      const value = result.headers.get(key)
      if (value) headers.set(key,value)
    }
    return new Response(result.body,{status:result.status,headers})
  } catch { return missing() }
})
