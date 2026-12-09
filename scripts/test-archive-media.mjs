import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import vm from 'node:vm'
import { AwsClient } from 'aws4fetch'

const source = readFileSync('supabase/functions/archive-media/index.ts', 'utf8')
const dependency = "import { AwsClient } from 'npm:aws4fetch@1.0.20'"
assert.ok(source.includes(dependency))
const compiled = stripTypeScriptTypes(source.replace(dependency, ''))
const variables = {
  SUPABASE_URL: 'https://fixture.supabase.co', SUPABASE_ANON_KEY: 'fixture-api',
  ARCHIVE_S3_ACCESS_KEY_ID: 'fixture-storage-id', ARCHIVE_S3_SECRET_ACCESS_KEY: 'fixture-storage-secret',
  ARCHIVE_S3_REGION: 'us-east-1',
}
const normal = 'fixture-invite'
const admin = 'fixture-admin'
const map = 'images/private/map.png'
const video = 'data/attachments/fixture.mp4'
const scan = 'images/record-pages/fixture.jpeg'
const assets = new Map([[map, 'image/png'], [video, 'video/mp4'], [scan, 'image/jpeg']])
const scopes = new Map([[normal, 'invite'], [admin, 'admin']])
const reads = []
let authorizations = 0
const fakeFetch = async (request, options) => {
  if (typeof request === 'string') {
    authorizations++
    assert.equal(request, variables.SUPABASE_URL + '/rest/v1/rpc/class_media_readable')
    const headers = new Headers(options.headers)
    assert.equal(headers.get('authorization'), `Bearer ${variables.SUPABASE_ANON_KEY}`)
    const scope = scopes.get(headers.get('x-class-record-access'))
    const { wanted, allow_admin } = JSON.parse(options.body)
    assert.equal(allow_admin, true)
    return Response.json(Boolean(scope && assets.has(wanted) && (wanted !== scan || scope === 'admin')))
  }
  const url = new URL(request.url)
  assert.equal(url.origin, 'https://fixture.storage.supabase.co')
  assert.equal(url.search, '')
  assert.match(request.headers.get('authorization'), /^AWS4-HMAC-SHA256 Credential=fixture-storage-id\//u)
  assert.equal(request.headers.has('x-class-record-access'), false)
  assert.equal(request.headers.has('apikey'), false)
  assert.equal(options.redirect, 'error')
  assert.equal(options.cache, 'no-store')
  const name = url.pathname.split('/storage/v1/s3/classrecord-private/')[1]
  assert.ok(assets.has(name))
  const range = request.headers.get('range')
  reads.push([request.method, name, range])
  const headers = { 'Content-Type': assets.get(name), 'Content-Length': '10', 'Accept-Ranges': 'bytes' }
  if (range === 'bytes=2-4') return new Response('234', { status: 206, headers: { ...headers, 'Content-Length': '3', 'Content-Range': 'bytes 2-4/10' } })
  if (range === 'bytes=-2') return new Response('89', { status: 206, headers: { ...headers, 'Content-Length': '2', 'Content-Range': 'bytes 8-9/10' } })
  if (range === 'bytes=100-') return new Response('upstream details', {status:416})
  assert.equal(range, null)
  return new Response(request.method === 'HEAD' ? null : '0123456789', { headers })
}
function loadHandler(environment) {
  let handler
  vm.runInNewContext(compiled, {
    AwsClient, Headers, Response, URL, fetch: fakeFetch,
    Deno: { env: { get: key => environment[key] }, serve: fn => { handler = fn } },
  })
  return handler
}
const handler = loadHandler(variables)
const request = (name, token, headers = {}, method = 'GET', serve = handler) => serve(new Request(
  'https://edge.invalid/archive-media?asset=' + encodeURIComponent(name),
  { method, headers: { origin: 'https://yippeeyi.github.io', ...(token ? { 'x-class-record-access': token } : {}), ...headers } },
))
const preflight = await request(map, null, {}, 'OPTIONS')
assert.equal(preflight.status, 204)
assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://yippeeyi.github.io')
assert.match(preflight.headers.get('access-control-allow-methods'), /HEAD/)
assert.equal((await request(map, null)).status, 404)
assert.equal((await request(scan, normal, { range: 'malformed' })).status, 404)
assert.equal((await request('../unknown', admin)).status, 404)
assert.equal((await request(map, normal, {}, 'GET', loadHandler({ ...variables, ARCHIVE_S3_SECRET_ACCESS_KEY: undefined }))).status, 404)
assert.equal(reads.length, 0)

const image = await request(map, normal)
assert.equal(image.status, 200)
assert.equal(image.headers.get('content-type'), 'image/png')
assert.equal(image.headers.get('cache-control'), 'private, no-store')
assert.equal(await image.text(), '0123456789')
const header = await request(map, normal, { range: 'bytes=2-4' }, 'HEAD')
assert.equal(header.status, 200)
assert.equal(header.headers.get('content-length'), '10')
assert.equal(await header.text(), '')
const range = await request(video, normal, { range: 'bytes=2-4' })
assert.equal(range.status, 206)
assert.equal(await range.text(), '234')
assert.equal(range.headers.get('content-range'), 'bytes 2-4/10')
assert.equal(range.headers.get('cache-control'), 'private, no-store')
assert.equal(await (await request(video, normal, { range: 'bytes=-2' })).text(), '89')
for (const value of ['bytes=100-', 'bytes=1-2,3-4']) {
  const rejected = await request(video, normal, { range: value })
  assert.equal(rejected.status, 416)
  assert.equal(rejected.headers.get('content-range'), 'bytes */10')
  assert.equal(rejected.headers.get('cache-control'), 'private, no-store')
  assert.equal(await rejected.text(), '')
}
assert.equal(await (await request(scan, admin)).text(), '0123456789')
const before = reads.length
assert.equal((await request(map, null, { range: 'bytes=2-4' })).status, 404)
scopes.set(admin, 'invite')
assert.equal((await request(scan, admin)).status, 404)
scopes.delete(normal)
assert.equal((await request(video, normal, { range: 'bytes=2-4' })).status, 404)
assert.equal(reads.length, before)
assert.equal(authorizations, 10)
console.log('Edge media passed: real S3 request signer with fixture transport, current invitation on every read, no-store, GET, HEAD, Range, 416, demotion and revocation.')
