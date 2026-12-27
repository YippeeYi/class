import { readFile, readdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { build } from 'vite'
import { findSystemChromium } from './layout/browser-runtime.mjs'
import { sampleArchive, sampleMedia, sampleTables } from './sample/archive.mjs'
import { sampleFilm } from './sample/film.mjs'

const root = fileURLToPath(new URL('../frontend/', import.meta.url))
const base = '/class/'
const mimeTypes = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.ico': 'image/x-icon', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
}

async function sampleBuild(origin) {
  const files = new Map()
  // Keep the sample completely separate from dist, .env files and the deployed build.
  const output = await build({
    root, base, envDir: false, logLevel: 'error', build: { write: false },
    define: {
      'import.meta.env.VITE_SUPABASE_URL': JSON.stringify(origin),
      'import.meta.env.VITE_SUPABASE_ANON_KEY': JSON.stringify('local-sample'),
    },
    plugins: [{
      name: 'local-sample',
      enforce: 'pre',
      transform(source, id) {
        if (id.endsWith('/lib/github-project.ts')) return source.replace('https://api.github.com', origin)
      },
    }],
  })
  for (const part of output.output) {
    const bytes = part.type === 'chunk' ? part.code : part.source
    if (part.type === 'chunk' && /https:\/\/[\w-]+\.supabase\.co/.test(bytes))
      throw Error('样例构建仍引用远端数据服务，已停止预览。')
    files.set(base + part.fileName, bytes)
  }
  const assets = path.join(root, 'public')
  for (const file of await readdir(assets, { recursive: true, withFileTypes: true })) {
    if (!file.isFile() || !mimeTypes[path.extname(file.name)]) continue
    const full = path.join(file.parentPath, file.name)
    files.set(base + path.relative(assets, full).split(path.sep).join('/'), await readFile(full))
  }
  return files
}

async function makeMovie() {
  const browser = await chromium.launch({ headless:true, executablePath:await findSystemChromium() })
  try {
    return await sampleFilm(browser)
  } finally {
    await browser.close()
  }
}

function sendMedia(request, response, item) {
  if (!item) return response.writeHead(404).end()
  const [type, data] = item
  response.setHeader('Content-Type', type)
  response.setHeader('Accept-Ranges', 'bytes')
  const range = request.headers.range?.match(/^bytes=(\d+)-(\d*)$/)
  const start = range ? Number(range[1]) : 0
  const end = range?.[2] ? Math.min(Number(range[2]), data.length - 1) : data.length - 1
  if (start > end) return response.writeHead(416, {'Content-Range':'bytes */' + data.length}).end()
  if (range) response.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + data.length)
  response.setHeader('Content-Length', end - start + 1)
  response.writeHead(range ? 206 : 200).end(data.subarray(start, end + 1))
}

export async function startSample(port = 0, date = undefined, exams = null) {
  const server = createServer()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', resolve)
  })
  const host = '127.0.0.1:' + server.address().port
  const origin = 'http://' + host
  try {
    const [files, film] = await Promise.all([
      sampleBuild(origin),
      makeMovie().catch(() => null),
    ])
    const archive = sampleArchive(Boolean(film), date)
    if (exams) {
      const { records, people } = exams.source
      archive.tables.class_people = [...archive.tables.class_people, ...people.map(p=>({...p,archive_id:p.archiveId}))]
      archive.tables.class_archive_records.push(...records.map((r,i)=>({
        ...r, archive_id:r.archiveId, record_date:r.date, visible_order:100+i, record_kind:'entry',source_kind:'digital',
      })))
    }
    const media = sampleMedia(film)
    server.on('request', async (request, response) => {
      response.setHeader('Cache-Control', 'no-store')
      response.setHeader('Content-Security-Policy', "connect-src 'self'; img-src 'self' data: blob:; media-src 'self'; frame-ancestors 'none'")
      if (request.headers.host !== host || (request.headers.origin && request.headers.origin !== origin))
        return response.writeHead(403).end()
      try {
        const url = new URL(request.url, origin)
        const role = request.headers['x-class-record-access']
        const json = data => response.writeHead(200, { 'Content-Type':'application/json' }).end(JSON.stringify(data))
        if (url.pathname.startsWith('/rest/v1/')) {
          let body = ''
          for await (const chunk of request) {
            body += chunk
            if (body.length > 8192) return response.writeHead(413).end()
          }
          if (exams && url.pathname === '/rest/v1/rpc/class_exam') {
            const {action,paper_id,payload}=JSON.parse(body)
            const token=role==='DEMO-ADMIN'?exams.admin:role==='DEMO'?exams.normal:role==='DEMO-MAIN'?exams.main:''
            try {
              return json(await exams.call(token,action,paper_id,payload))
            } catch(error) {
              return response.writeHead(error.code==='42501'?403:400,{'Content-Type':'application/json'}).end(JSON.stringify({code:error.code}))
            }
          }
          return json(sampleTables(archive, url.pathname.split('/').pop(), url, body ? JSON.parse(body) : {}, role))
        }
        if (!['GET','HEAD'].includes(request.method)) return response.writeHead(405).end()
        if (url.pathname.startsWith('/repos/')) return json({ stargazers_count: 0 })
        if (url.pathname === '/functions/v1/archive-media') {
          const name = url.searchParams.get('asset') || ''
          const restricted = /^(hidden\/|images\/(record-pages|quiz)\/)/.test(name)
          const allowed = role === 'DEMO-ADMIN' || (!restricted && ['DEMO','DEMO-MAIN'].includes(role))
          return sendMedia(request, response, allowed && media.get(name))
        }
        if (url.pathname === '/' || url.pathname === '/class') return response.writeHead(302,{location:base}).end()
        const file = files.has(url.pathname) ? url.pathname : url.pathname.replace(/\/$/, '') + '/index.html'
        response.setHeader('Content-Type', mimeTypes[path.extname(file)] || 'application/octet-stream')
        response.writeHead(files.has(file) ? 200 : 404).end(files.get(file) || files.get(base + '404.html'))
      } catch {
        response.writeHead(400).end()
      }
    })
    return {server, url:origin + base, video:Boolean(film)}
  } catch (error) {
    server.close()
    throw error
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const exams = process.argv[2]==='--exam' ? await (await import('./test-exams.mjs')).examFixture() : null
  const { url, video } = await startSample(exams ? 4179 : Number(process.argv[2] || 4178), undefined, exams)
  console.log('编日史本机合成样例  ' + url)
  console.log('仅使用以下演示码。普通 DEMO，管理员 DEMO-ADMIN，仅正篇 DEMO-MAIN。请勿输入真实邀请码。')
  if (!video) console.log('当前浏览器不支持生成样例影片，已省略影片。')
}
