import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'
import {stripTypeScriptTypes} from 'node:module'
const source=readFileSync('supabase/functions/archive-media/index.ts','utf8')
const compiled=stripTypeScriptTypes(source)
let handler
let authorization=true
let reads=0
const name='hidden/data/attachments/fixture.mp4'
const variables={SUPABASE_URL:'https://supabase.invalid',SUPABASE_ANON_KEY:'fixture-reader',SUPABASE_SERVICE_ROLE_KEY:'fixture-server'}
vm.runInNewContext(compiled,{
  Headers,Response,URL,Deno:{env:{get:key=>variables[key]},serve:fn=>{handler=fn}},
  fetch:async(url,options)=>{
    const headers=new Headers(options.headers)
    if(url.endsWith('/rpc/class_media_readable')) {
      assert.equal(headers.get('apikey'),variables.SUPABASE_ANON_KEY)
      assert.equal(JSON.parse(options.body).wanted,name)
      return Response.json(authorization && headers.get('x-class-record-access')==='fixture-admin')
    }
    assert.equal(headers.get('apikey'),variables.SUPABASE_SERVICE_ROLE_KEY)
    assert.equal(headers.has('x-class-record-access'),false)
    assert.equal(new URL(url).pathname,'/storage/v1/object/authenticated/classrecord-private/'+name)
    reads++
    if(headers.get('Range')==='bytes=2-4') return new Response('234',{status:206,headers:{'Content-Type':'video/mp4','Content-Range':'bytes 2-4/10','Accept-Ranges':'bytes','Content-Length':'3'}})
    return new Response(options.method==='HEAD'?null:'0123456789',{headers:{'Content-Type':'video/mp4','Content-Length':'10'}})
  }
})
const request=(token,extra={},method='GET')=>handler(new Request('https://edge.invalid/archive-media?asset='+name,{method,headers:{origin:'https://yippeeyi.github.io','x-class-record-access':token,...extra}}))
assert.equal((await request('fixture-normal')).status,404)
assert.equal(reads,0)
const range=await request('fixture-admin',{range:'bytes=2-4'})
assert.equal(range.status,206)
assert.equal(await range.text(),'234')
assert.equal(range.headers.get('content-range'),'bytes 2-4/10')
assert.equal(range.headers.get('cache-control'),'private, no-store')
assert.equal((await request('fixture-admin',{},'HEAD')).headers.get('content-length'),'10')
authorization=false
assert.equal((await request('fixture-admin',{range:'bytes=2-4'})).status,404)
assert.equal(reads,2)
console.log('Edge handler passed: ordinary denial, admin HEAD and Range, revocation, no-store and credential separation.')
