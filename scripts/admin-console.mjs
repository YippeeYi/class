import http from 'node:http'
import { randomBytes } from 'node:crypto'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { createAdminRequest, loadAdminDotEnv } from './admin-runtime.mjs'
import { operations } from './console/actions.mjs'
import { Notice } from './console/records.mjs'

const dir = file => fileURLToPath(new URL(file,import.meta.url))
// No dev server, filesystem route, publicDir, .env substitution or on-disk bundle.
async function assets() {
  const result=await build({
    root:dir('../frontend/console'),configFile:false,envDir:false,publicDir:false,logLevel:'error',
    plugins:[react(),tailwindcss()],resolve:{alias:{'@/components/archive/media-renderer':dir('../frontend/console/media.tsx'),'@':dir('../frontend/src')}},
    build:{write:false,assetsInlineLimit:0},
  })
  const types={html:'text/html; charset=utf-8',js:'text/javascript',css:'text/css',woff2:'font/woff2',woff:'font/woff',ttf:'font/ttf'}
  return new Map(result.output.map(entry=>[
    entry.fileName==='index.html'?'/':'/'+entry.fileName,
    {type:types[entry.fileName.split('.').at(-1)],data:entry.type==='asset'?entry.source:entry.code},
  ]))
}

export async function startConsole({port=0,pair,createActions}) {
  const files=await assets()
  let origin,session,busy=false
  const server=http.createServer(async(req,res)=>{
    const send=(status,value,type='application/json')=>{
      res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
        'X-Frame-Options':'DENY','Referrer-Policy':'no-referrer','Cross-Origin-Resource-Policy':'same-origin',
        'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; font-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'"})
      res.end(type==='application/json'?JSON.stringify(value):value)
    }
    const deny=()=>send(403,{error:'会话无效或已过期，请重新连接。'})
    const headers=req.headers
    if('http://'+headers.host!==origin || (headers.origin && headers.origin!==origin)) return deny()
    const file=files.get(req.url)
    if(req.method==='GET' && file?.type) return send(200,file.data,file.type)
    if(req.method!=='POST'||req.url!=='/api'||headers.origin!==origin ||
      headers['content-type']!=='application/json' || headers['x-archive-console']!=='1' ||
      (headers['sec-fetch-site'] && headers['sec-fetch-site']!=='same-origin')) return deny()
    let body
    try {
      const chunks=[]
      let size=0
      for await(const chunk of req) {
        size+=chunk.length
        if(size>1024*1024)return send(413,{error:'内容超过 1 MiB。'})
        chunks.push(chunk)
      }
      body=JSON.parse(Buffer.concat(chunks).toString())
    } catch {return send(400,{error:'请求格式无效。'})}
    if(busy) return send(409,{error:'操作进行中，请稍后重试。'})
    busy=true
    try {
      const {action,input}=body
      if(action==='pair'){
        if(typeof input!=='string' || !/^[a-f0-9]{8}$/.test(input) || !await pair(input)) return deny()
        session={token:randomBytes(32).toString('hex'),expires:Date.now()+3600000,run:createActions()}
        return send(200,{token:session.token})
      }
      if(!session || session.expires<Date.now() || headers.authorization!=='Bearer '+session.token) return deny()
      if(action==='logout'){session=null;return send(200,{ok:true})}
      return send(200,await session.run(action,input))
    } catch(e) {
      send(400,{error:e instanceof Notice?e.message:'操作未确认成功。请检查本地源、目标配置或刷新状态。'})
    } finally {busy=false}
  })
  await new Promise((resolve,reject)=>server.once('error',reject).listen(port,'127.0.0.1',resolve))
  origin='http://127.0.0.1:'+server.address().port
  return {server,origin}
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  process.umask(0o077)
  const root=process.cwd()
  const pair=async code=>{
    const term=createInterface({input:process.stdin,output:process.stdout})
    try {
      const value=await term.question('仅批准自己发起的连接。请在 90 秒内输入浏览器显示的配对码 > ',{signal:AbortSignal.timeout(90000)})
      return value.trim()===code
    } catch {return false} finally {term.close()}
  }
  await loadAdminDotEnv(root)
  const {SUPABASE_URL:url,SUPABASE_SERVICE_ROLE_KEY:serviceRoleKey}=process.env
  const project=url && serviceRoleKey && URL.canParse(url)?new URL(url).origin:null
  const request=project?createAdminRequest({url,serviceRoleKey}):null
  const {origin}=await startConsole({pair,createActions:()=>operations({root,request,project})})
  console.log('本机维护控制台',origin,'· Ctrl+C 停止')
}
