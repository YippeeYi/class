import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { text } from 'node:stream/consumers'
import { chromium, webkit } from 'playwright'
import { build, createServer, preview } from 'vite'
import { frontend } from './test-react-helpers.mjs'
import { findSystemChromium } from './layout/browser-runtime.mjs'
import qbAsset from '../frontend/src/lib/qb-asset.json' with { type: 'json' }

const qbContent = (page) => qbAsset.ready
  ? page.getByRole('img', { name: 'QB', exact: true })
  : page.getByText('图片尚未提供', { exact: true })
const waitQbContent = async (page) => {
  await qbContent(page).waitFor()
  if (qbAsset.ready) await page.waitForFunction(() => {
    const image = document.querySelector('img[alt="QB"]')
    return image?.complete && image.naturalWidth > 0
  })
}

const annotation = '普通注解 [[person:p1|人物一]] [[author:p2|额外记录人]] [[record:r2|跳转记录]] [[material:m1|查看资料]] [[anno:嵌套 [[red:说明]]|注解提示]] [[illu:test.png]] [[latex:\\mathrm{H}_{2}\\mathrm{O}]] [[latex:\\frac{2}{3}]] [[latex:\\xrightarrow[\\text{催化}]{\\text{加热}}]] [[table:2x2|甲|乙|[[under:丙]]|[[del:丁]]]] [[hide:黑幕]] [[center:居中]] [[right:右对齐]]'
const row = (id, hidden, annotation = null) => ({ record_id: id, file_name: `${id}.json`, record_index: Number(id.slice(1)), record_date: '2025-01-01', record_time: '', author: 'p1', content: `正文 ${id} [[person:p1|人物一]] [[quote:q${id}|原话${id}]]`, hidden, attachments: [], importance: 'normal', annotation })
const records = [row('r1', false, annotation), row('r2', false), row('r3', true, '   ')]
records[0].content = records[0].content.replace('原话r1', '原话r1[[red:[[under:[[person:p1|人物甲]]]]]]说[[latex:x+[[person:p2|y]]]]。')
records[0].content += ' [[latex:z+[[quote:math|a+[[person:p2|b]]]]]]'
records[0].content += ' [[quote:covered|[[hide:[[red:[[person:p2|幕内人名]]]]]]]]'
records[1].content = records[1].content.replace('原话r2', '原话r2[[hide:[[red:幕中文字]]]][[del:甲[[anno:说明|删文注释]][[person:p2|姓名]]乙]][[del:甲[[anno:上方|①]][[anno:下方|[[sub:下注]]]]乙]][[anno:人物注释|[[person:p1|同学]]]]')
// Full reading still supports nested controls, unlike the projected quote card.
records[0].content += ' [[del:甲[[anno:说明|删文注释]][[person:p2|姓名]]乙]]'
const people = ['p1', 'p2', 'p3', 'p4'].map((id) => ({ id, name: id === 'p1' ? '人物一' : `人物${id}`, aliases: [], alias: '', role: 'student', subject: '', main: false, bio: '人物简介', avatar_url: '' }))
people[0].archive_id = 'archive-p1'
records[0].content += ' [[author:p1|本人记录]] [[person:archive-p1|本人归档]]'
const tables = {
  class_people: people,
  class_page_messages: [{ page: '01', hidden: false, content: '箴言正文', author: 'p1', annotation: '箴言注解 [[red:[[under:嵌套文字]]]]' }],
  class_archive_supplements: [{ page: '01', hidden: false, visible_order: 1, content: '补充正文', author: 'p1', annotation: `补充注解 ${'长注解。'.repeat(800)}` }],
  class_materials: [{ id: 'm1', material_id: 'm1', title: '测试资料', content: '资料正文 [[record:r1|来源记录]]', raw: {} }],
  class_record_pages: [{ page: '01', start_file: 'r1.json', end_file: 'r3.json', image_path: 'images/record-pages/01.jpeg', hidden: false, sort_order: 0, raw: {} }],
  class_quiz_questions: [{ id: 'secret', answer: 'a', prompt: '隐藏题', image_path: 'images/quiz/test.png', raw: {} }],
  class_credits_page: { id: 'main', title: '致谢', sections: [], thanks: ['感谢记录者'], original_images: [], raw: {} },
  class_private_assets: { width: 800, height: 600 },
}
tables.class_page_messages.push({ page: '02', hidden: true, content: '隐藏箴言', author: 'p1', annotation: '隐藏箴言注解' })
tables.class_archive_supplements.push({ page: '02', hidden: true, visible_order: 1, content: '隐藏补充', author: 'p1', annotation: '隐藏补充注解' })
// WebKit may send worker-controlled requests directly to the server. Give each
// test context a separate loopback API while exercising the real media worker.
const engine = process.env.CLASS_RECORD_BROWSER === 'webkit' ? webkit : chromium
const problems = []
const localApis = new Map()
let nextApi = 0
function configureApi(server) {
  server.middlewares.use(async (req, res, next) => {
    if (!req.url.startsWith('/_fixture/')) return next()
    const base = new URL(origin)
    if (req.headers.host !== base.host || (req.headers.origin && req.headers.origin !== base.origin))
      return res.writeHead(403).end()
    const url = new URL(req.url, base)
    const prefix = url.pathname.split('/').slice(0, 3).join('/')
    const api = localApis.get(prefix)
    if (!api) return res.writeHead(404).end()
    url.pathname = url.pathname.slice(prefix.length)
    try {
      const reply = await api(url, req.method, req.headers, await text(req))
      res.writeHead(reply.status, reply.headers).end(reply.body)
    } catch (error) {
      problems.push(error.message)
      next(error)
    }
  })
}

const previewMode = Boolean(process.env.CLASS_RECORD_PREVIEW)
const useDist = previewMode && engine === chromium
const config = { configFile: path.join(frontend, 'vite.config.ts'), root: frontend, logLevel: 'error' }
const loopback = { port: 0, host: '127.0.0.1' }
const fixtureHost = {
  ...loopback,
  headers: { 'Content-Security-Policy': "connect-src 'self' ws://127.0.0.1:*; img-src 'self' blob: data:; media-src 'self'" },
}
const fixtureConfig = {
  ...config, envDir: false, server: fixtureHost, preview: fixtureHost,
  define: {
    'import.meta.env.VITE_SUPABASE_URL': 'window.__fixtureApi',
    'import.meta.env.VITE_SUPABASE_ANON_KEY': JSON.stringify('local-fixture'),
  },
  plugins: [{ name: 'archive-browser-fixture', configureServer: configureApi, configurePreviewServer: configureApi }],
}
// Chromium verifies the unmodified dist. WebKit needs an isolated build with
// the same loopback API as development, outside the deployable directory.
async function startApp() {
  if (!previewMode) return createServer(fixtureConfig)
  if (useDist) return preview({ ...config, preview: loopback })
  const scratch = mkdtempSync(path.join(tmpdir(), 'class-webkit-'))
  process.once('exit', () => rmSync(scratch, { recursive: true, force: true }))
  const options = { ...fixtureConfig, build: { outDir: scratch } }
  await build(options)
  return preview(options)
}
const vite = await startApp()
if ('listen' in vite) await vite.listen()
const origin = vite.resolvedUrls.local[0]

const browser = await engine.launch({ headless: true, ...(engine === chromium ? { executablePath: await findSystemChromium() } : {}) })
const requests = []
let validAccess = true
let businessVersion = '1'
let businessDelay = 0
let authDelay = 0
let versionDelay = 0
let versionFailure = false
let starRequests = 0
const networkEvents = []
async function contextFor({ admin = false, mobile = false, authenticated = true, contextEvents, onMediaRead, onValidate } = {}) {
  const context = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 }, hasTouch: mobile, reducedMotion: 'reduce' })
  if (authenticated) await context.addInitScript(({ admin }) => {
    if (!location.protocol.startsWith('http')) return
    const now = new Date().toISOString()
    if (localStorage.getItem('classRecord:inviteAccess')) return
    localStorage.setItem('classRecord:inviteAccess', JSON.stringify({ type: 'invite', token: admin ? 'fixture-admin' : 'fixture-normal', authorizedAt: now }))
    localStorage.setItem('classRecord:lastVisitAt', now)
  }, { admin })
  const api = async (url, method, requestHeaders, body) => {
    requests.push(url.pathname)
    if (method !== 'OPTIONS') {
      const event = { path: url.pathname, asset: url.searchParams.get('asset'), method, body }
      networkEvents.push(event)
      contextEvents?.push(event)
    }
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'content-type': 'application/json' }
    const respond = (data) => ({ status: 200, headers, body: JSON.stringify(data) })
    if (method === 'OPTIONS') return { status: 204, headers }
    if (url.pathname.includes('/rpc/get_class_annotations')) {
      const { wanted, include_hidden } = JSON.parse(body)
      const visible = ['r1','r2','message-01','supplement-01-1']
      if (admin && include_hidden) visible.push('r3','message-02','supplement-02-1')
      return respond(wanted ? [] : Object.fromEntries(visible.map(id=>[id,0])))
    }
    if (url.pathname.includes('/rpc/get_class_data_version')) {
      if (versionDelay) await new Promise((resolve) => setTimeout(resolve, versionDelay))
      if (versionFailure) return { status: 503, headers, body: JSON.stringify({ message: 'fixture unavailable' }) }
      return respond(businessVersion)
    }
    if (url.pathname.includes('/rpc/refresh_invite_access')) {
      if (onValidate) await onValidate()
      if (authDelay) await new Promise((resolve) => setTimeout(resolve, authDelay))
      return respond(validAccess)
    }
    if (url.pathname.includes('/rpc/verify_invite_code')) return respond({ ok: true, accessToken: admin ? 'fixture-admin' : 'fixture-normal' })
    if (url.pathname.includes('/rpc/get_class_media_location')) return respond(JSON.parse(body).wanted)
    if (url.pathname.includes('/rpc/get_class_scan_preview')) return respond(null)
    if (url.pathname.includes('/rpc/get_class_full_version')) return respond(admin && validAccess ? businessVersion : null)
    if (url.pathname.includes('/rpc/get_class_credit_attachments')) return respond([])
    if (url.pathname.includes('/functions/v1/archive-media')) {
      if (!validAccess || requestHeaders['x-class-record-access'] !== (admin ? 'fixture-admin' : 'fixture-normal'))
        return { status: 404 }
      await onMediaRead?.(method, url.searchParams.get('asset'), requestHeaders.range)
      if (url.searchParams.get('asset')?.endsWith('record-media-dimensions.txt')) {
        return respond({ version: 1, dimensions: { 'data/attachments/offscreen-proof.jpg': [300, 600] } })
      }
      return {status:200,headers:{...headers,'content-type':'image/svg+xml','cache-control':'private, no-store'},body:'<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="#779999"/></svg>'}
    }
    if (url.pathname.includes('/rpc/has_class_record_admin_access')) return respond(admin)
    if (url.pathname.includes('/rpc/get_class_paper_members')) {
      const includeHidden = admin && JSON.parse(body)?.include_hidden
      const included = item => !item.hidden || includeHidden
      return respond([
        ...tables.class_page_messages.filter(included).map(r=>({entity_id:`message-${r.page}`,page:r.page})),
        ...tables.class_archive_supplements.filter(included).map(r=>({entity_id:`supplement-${r.page}-${r.visible_order}`,page:r.page})),
        ...records.filter(included).map(r=>({entity_id:r.file_name.replace(/\.json$/,''),page:'01'})),
      ])
    }
    if (url.pathname.includes('/rpc/get_class_archive_complete_order')) return respond([])
    if (url.pathname.includes('/storage/v1/')) return { status: 403, headers }
    const table = url.pathname.split('/').at(-1)
    if (['class_archive_records', 'class_people', 'class_materials', 'class_record_pages', 'class_page_messages', 'class_archive_supplements'].includes(table)) {
      const selected = url.searchParams.get('select') || ''
      assert.ok(selected && selected !== '*' && !selected.split(',').includes('raw'), `${table} must request only rendered fields`)
    }
    if (businessDelay && table?.startsWith('class_')) await new Promise((resolve) => setTimeout(resolve, businessDelay))
    if (table === 'class_archive_records') return respond(records.filter((r) => r.hidden === (url.searchParams.get('hidden') === 'eq.true') && (!r.hidden || admin)).map(r=>({...r,archive_id:r.file_name.replace(/\.json$/,''),visible_order:r.record_index})))
    if ((table === 'class_record_pages' || table === 'class_quiz_questions') && !admin) return respond([])
    if (['class_page_messages', 'class_archive_supplements'].includes(table)) return respond(tables[table]
      .filter((r) => r.hidden === (url.searchParams.get('hidden') === 'eq.true') && (!r.hidden || admin))
      .map(r=>({...r,archive_id: table==='class_page_messages' ? `message-${r.page}` : `supplement-${r.page}-${r.visible_order}`})))
    if (table in tables) return respond(tables[table])
    throw new Error(`Unexpected API request ${url.pathname}`)
  }
  if (useDist) {
    await context.route('https://*.supabase.co/**', async route => {
      const request = route.request()
      await route.fulfill(await api(new URL(request.url()), request.method(), request.headers(), request.postData() || ''))
    })
  } else {
    const prefix = '/_fixture/' + ++nextApi
    localApis.set(prefix, api)
    context.on('close', () => localApis.delete(prefix))
    await context.addInitScript(prefix => { window.__fixtureApi = location.origin + prefix }, prefix)
  }
  await context.route('https://api.github.com/repos/YippeeYi/class', async (route) => {
    starRequests++
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ stargazers_count: 17 }) })
  })
  context.on('page', (page) => {
    page.on('pageerror', (error) => problems.push(error.message))
    page.on('console', (msg) => { if (versionFailure && msg.location().url.includes('/rpc/get_class_data_version')) return; if (['error', 'warning'].includes(msg.type())) problems.push(msg.text()) })
  })
  return context
}
// A mounted shell can still contain a skeleton while the route fetches data.
// Verify the actual fixture before measuring its layout or leaving the page.
const routes = {
  '': '.guide-cover', guide: '.guide-history', records: '#record-r1', people: '[data-people-role]', person: '.record-surface',
  quotes: '[data-quote-source]', timeline: '#timeline-year', backgrounds: '.guide-cover',
  quiz: '.quiz-question-card', materials: '[aria-label="资料阅读区"]', map: '.map-print:enabled',
  credits: 'main [data-slot="card"]', search: '#search-record', '404': '[data-slot="empty"]', missing: '[data-slot="empty"]',
}
async function visitRoute(page, route) {
  await page.goto(origin + route)
  await page.locator('main').waitFor()
  const name = route.split(/[/?]/)[0]
  if (name === 'backgrounds') {
    await page.waitForURL(origin)
    assert.equal(await page.locator('a[href$="/backgrounds"], [data-theme-preset-option]').count(), 0)
  }
  if (name === 'qb') await waitQbContent(page)
  else await page.locator(routes[name]).first().waitFor()
  await page.waitForFunction(() => !/正在打开档案|正在验证访问权限|正在准备页面插图/.test(document.body.innerText))
  assert.equal(await page.getByText('页面发生意外错误', { exact: true }).count(), 0, route)
}
async function assertCoverPull(page) {
  assert.equal(await page.locator('.app-topbar .lucide-house').count(), 0)
  await page.locator('[data-cover-return]:visible').click()
  const positions = await page.locator('.poster-return').evaluate(async el => {
    const pull = el.getAnimations().find(animation => animation.id === 'poster-return')
    pull.pause()
    const points = [0, 0.5, 1].map(t => {
      pull.currentTime = pull.effect.getTiming().duration * t
      const { x, y } = el.getBoundingClientRect()
      if (t === 0.5) {
        const link = document.querySelector('.app-sidebar-imprint').getBoundingClientRect()
        const hit = document.elementFromPoint(link.x + link.width / 2, link.y + link.height / 2)
        if (!el.contains(hit)) throw new Error('The descending cover must intercept taps over the underlying navigation')
      }
      return { x, y }
    })
    pull.finish()
    await pull.finished
    return points
  })
  assert.ok(positions.every(({x,y}, i) => x === 0 && (!i || y > positions[i - 1].y)), 'the full poster descends on one axis')
  assert.equal(positions[0].y, -page.viewportSize().height)
  assert.equal(positions.at(-1).y, 0)
  await page.locator('.guide-cover').waitFor()
  assert.equal(await page.locator('.poster-return, .poster-flight').count(), 0, 'the interactive cover takes over without a second transition')
}

async function assertChapterRules(page) {
  for (const [label, directions] of [['续篇', [-1]], ['全部篇章', [1, -1]], ['正篇', [1]]]) {
    await page.getByRole('tab', { name: label, exact: true }).click()
    const tracks = await page.locator('.poster-rule').evaluate(rule => {
      const bounds = rule.getBoundingClientRect()
      return Array.from(rule.querySelectorAll('.ink-arrow')).filter(el => el.getClientRects().length).map(el => {
        const track = el.parentElement.getBoundingClientRect()
        const motion = el.getAnimations().find(anim => anim.id === 'record-chapter-rule')
        motion.pause()
        const points = [0, 0.5, 1].map(fraction => {
          motion.currentTime = motion.effect.getTiming().duration * fraction
          const rect = el.getBoundingClientRect()
          return [rect.left - track.left, rect.right - track.right, getComputedStyle(el, '::after').width]
        })
        motion.finish()
        return { points, portion: track.width / bounds.width }
      })
    })
    assert.equal(tracks.length, directions.length, label)
    tracks.forEach(({points, portion}, i) => {
      assert.ok(Math.abs(portion - 1 / directions.length) < 0.001, 'the two halves meet at the center')
      const delta = points.map(([left]) => left * directions[i])
      assert.ok(delta[0] < delta[1] && delta[1] < delta[2], label + ' draws in its own direction')
      assert.ok(points.every(([, , width]) => width === points[0][2]), 'the arrowhead never stretches')
      assert.ok(points.at(-1).slice(0, 2).every(offset => Math.abs(offset) < 1), 'each line ends at its track edges')
    })
  }
}

const waitCards = async (page, count) => {
  try {
    await page.waitForFunction((count) => document.querySelectorAll('main .record-surface').length === count, count)
  } catch (error) {
    console.error(error.stack, await page.locator('body').innerText(), problems)
    throw error
  }
}
const cardKeys = (page) => page.locator('main .record-surface').evaluateAll((cards) => cards.map((card) => card.id))
const assertWrittenPageStart = async (page) => {
  await page.waitForFunction(() => {
    const content = document.querySelector('.written-record-content')
    const sticky = document.querySelector('.written-record-sticky')
    const top = document.querySelector('.app-topbar').getBoundingClientRect().bottom
    return Math.abs(content.getBoundingClientRect().top - top) < 1 && Math.abs(sticky.getBoundingClientRect().top - top) < 1
  })
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const geometry = await page.evaluate(() => {
    const rect = selector => document.querySelector(selector).getBoundingClientRect().toJSON()
    return { content: rect('.written-record-content'), sticky: rect('.written-record-sticky'), controls: rect('.written-record-controls'), image: document.querySelector('.written-record-image') ? rect('.written-record-image') : null, text: rect('.written-record-text'), first: rect('.written-record-text .record-surface'), topbar: rect('.app-topbar'), scrollY }
  })
  assert.ok(geometry.scrollY > 0 && Math.abs(geometry.content.top - geometry.topbar.bottom) < 1, 'pagination resets to the real sticky threshold, not the document top or the old depth')
  assert.ok(Math.abs(geometry.first.top - geometry.text.top) < 1, 'the new page starts at its first record')
  const sideBySide = geometry.image && geometry.image.right <= geometry.text.left
  const headerBottom = sideBySide ? geometry.controls.bottom : (geometry.image?.bottom ?? geometry.controls.bottom)
  assert.ok(geometry.text.top >= headerBottom, 'the first record starts beneath the sticky header in the existing responsive layout')
  assert.ok(geometry.first.top < page.viewportSize().height, 'the new page visibly starts with its first record beneath the sticky region')
  return geometry.scrollY
}
const beginWrittenScroll = async (page) => {
  await page.mouse.wheel(0, 1)
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
}
const assertWrittenSticky = async (page) => {
  await page.getByRole('button', { name: '查看手写记录第 01 页大图', exact: true }).waitFor()
  // A long body exercises window scrolling without changing the page fixtures or record order.
  await page.locator('#record-r3').evaluate(card => {
    const body = document.createElement('p')
    body.dataset.stickyTestBody = ''
    body.textContent = '长书面记录正文，用于检查连续滚动时页面选择和图片的整体吸顶。'.repeat(800)
    card.append(body)
  })
  for (const [width, height] of [[320, 568], [390, 844], [568, 320], [768, 900], [1280, 900], [1280, 568]]) {
    await beginWrittenScroll(page)
    await page.setViewportSize({ width, height })
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.waitForTimeout(100)
    const frameTop = await page.locator('.written-record-frame').evaluate(frame => frame.getBoundingClientRect().top + scrollY)
    const pageControls = await page.locator('.written-record-controls').evaluate(controls =>
      [...controls.querySelectorAll('button')].map(button => {
        const box = button.getBoundingClientRect()
        return { y: box.y, width: box.width, height: box.height, clipped: button.scrollWidth > button.clientWidth + 1 }
      }))
    assert.equal(pageControls.length, 3)
    assert.ok(pageControls.every(button => !button.clipped && button.width >= 40 && button.height >= 40 && Math.abs(button.y - pageControls[0].y) < 1), 'page turns and the directory share a row with full touch targets')
    let fixedTop
    let previousTextTop
    for (const distance of [100, 500, 1000]) {
      await page.evaluate(top => window.scrollTo(0, top), frameTop + distance)
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      const geometry = await page.evaluate(() => {
        const rect = selector => document.querySelector(selector).getBoundingClientRect().toJSON()
        const sticky = document.querySelector('.written-record-sticky')
        return {
          topbar: rect('.app-topbar'), sticky: rect('.written-record-sticky'), controls: rect('.written-record-controls'), image: document.querySelector('.written-record-image') ? rect('.written-record-image') : null, text: rect('.written-record-text'), scrollWidth: document.documentElement.scrollWidth,
          nestedSticky: [...sticky.querySelectorAll('*')].some(element => element.offsetWidth > 1 && element.offsetHeight > 1 && ['sticky', 'fixed'].includes(getComputedStyle(element).position))
        }
      })
      assert.ok(Math.abs(geometry.sticky.top - geometry.topbar.bottom) < 1, 'the whole written frame top sticks below the existing site navigation')
      assert.ok(geometry.controls.bottom <= geometry.image.top + 1 && (geometry.image?.bottom ?? geometry.controls.bottom) <= height, 'page controls and the image keep their order and fit within the viewport')
      if (width >= 1024 || width === 568) {
        assert.ok(geometry.image.right <= geometry.text.left, 'wide and landscape readers keep the scan beside the text')
        assert.ok(geometry.text.width >= 250 && geometry.image.width >= 118, 'both panes have readable widths')
      } else {
        const lineHeight = await page.locator('.written-record-text').evaluate(text => parseFloat(getComputedStyle(text).lineHeight))
        assert.ok(height - (geometry.image?.bottom ?? geometry.controls.bottom) >= lineHeight * 3, 'single-column written mode leaves readable text below the sticky scan')
      }
      assert.ok(geometry.scrollWidth <= width && !geometry.nestedSticky, `the written frame has no overflow or competing sticky children: ${width} ${JSON.stringify(geometry)}`)
      const tops = [geometry.controls.top, geometry.image.top]
      if (fixedTop) assert.deepEqual(tops, fixedTop, 'page controls and image stay together during long window scrolling')
      if (previousTextTop !== undefined) assert.ok(geometry.text.top < previousTextTop, 'record text still follows the window scroll')
      fixedTop = tops
      previousTextTop = geometry.text.top
    }
    await page.screenshot({ path: `/tmp/class-written-sticky-${width}-${height}.png` })
    await page.getByRole('button', { name: '下一页', exact: true }).click()
    await waitCards(page, 2)
    await assertWrittenPageStart(page)
    await page.evaluate(() => {
      const spacer = document.createElement('div')
      spacer.dataset.writtenAsyncLayout = ''
      document.querySelector('.written-record-frame').before(spacer)
      setTimeout(() => { spacer.style.height = '160px' }, 100)
    })
    await page.waitForFunction(() => document.querySelector('[data-written-async-layout]').offsetHeight > 0)
    await assertWrittenPageStart(page)
    await page.locator('[data-written-async-layout]').evaluate(element => element.remove())
    await assertWrittenPageStart(page)
    await page.locator('.written-record-text .record-surface').first().evaluate(card => {
      const body = document.createElement('p')
      body.textContent = '新页的长记录正文，必须从第一条开始显示。'.repeat(800)
      card.append(body)
    })
    await page.locator('.written-record-text').evaluate(image => {
      const media = document.createElement('img')
      media.dataset.writtenAsyncMedia = ''
      media.width = 240
      image.append(media)
      setTimeout(() => { media.src = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120"/>' }, 100)
    })
    await page.waitForFunction(() => document.querySelector('[data-written-async-media]')?.naturalHeight > 0)
    const pageStart = await assertWrittenPageStart(page)
    await page.evaluate(start => {
      window.__writtenLateRestore = false
      setTimeout(() => {
        window.scrollTo(0, start + 400)
        window.__writtenLateRestore = true
      }, 100)
    }, pageStart)
    await page.waitForFunction(() => window.__writtenLateRestore)
    await assertWrittenPageStart(page)
    await beginWrittenScroll(page)
    await page.evaluate(() => window.scrollBy(0, 400))
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.ok(await page.evaluate(start => scrollY > start + 100, pageStart), 'real reader input ends the page-start correction and allows normal reading')
    const lockSnapshot = width === 1280 && height === 900 ? await page.evaluate(() => {
      const snapshot = { body: document.body.style.cssText, html: document.documentElement.style.cssText, scrollY }
      Object.assign(document.body.style, { position: 'relative', height: '100dvh', overflow: 'hidden' })
      document.documentElement.style.overflowY = 'scroll'
      document.body.scrollTop = snapshot.scrollY
      return snapshot
    }) : null
    await page.getByRole('button', { name: '上一页', exact: true }).click()
    await waitCards(page, 5)
    if (lockSnapshot) {
      await page.waitForFunction(() => {
        const top = document.querySelector('.app-topbar').getBoundingClientRect().bottom
        return document.body.scrollTop > 0 && Math.abs(document.querySelector('.written-record-content').getBoundingClientRect().top - top) < 1
      })
      assert.ok(await page.locator('.written-record-text .record-surface').first().evaluate(first => first.getBoundingClientRect().top >= document.querySelector('.written-record-controls').getBoundingClientRect().bottom), 'temporary body scrolling also starts the new page beneath the sticky controls')
      await page.evaluate(snapshot => {
        document.body.style.cssText = snapshot.body
        document.documentElement.style.cssText = snapshot.html
        window.scrollTo(0, snapshot.scrollY)
      }, lockSnapshot)
    }
    const previousPageStart = await assertWrittenPageStart(page)
    await page.keyboard.press('Tab')
    await page.evaluate(start => window.scrollTo(0, start + 100), previousPageStart)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    assert.ok(await page.evaluate(start => scrollY > start, previousPageStart), 'keyboard focus navigation releases the correction without pulling the reader back')
    await page.locator('#record-r3').evaluate(card => {
      const body = document.createElement('p')
      body.dataset.stickyTestBody = ''
      body.textContent = '长书面记录正文，用于检查连续滚动时分页后的起始位置。'.repeat(800)
      card.append(body)
    })
  }
  await beginWrittenScroll(page)
  await page.evaluate(() => window.scrollBy(0, 700))
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.getByRole('combobox', { name: '跳转书面页' }).click({ delay: 100 })
  await page.getByRole('option', { name: '第 2 页', exact: true }).click()
  await waitCards(page, 2)
  assert.equal(await page.locator('.written-record-image').count(), 0, 'a page without an original has no scan column')
  await assertWrittenPageStart(page)
  await page.getByRole('listbox').waitFor({ state: 'detached' })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await beginWrittenScroll(page)
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.getByRole('button', { name: '上一页', exact: true }).click()
  await waitCards(page, 5)
  await page.getByRole('button', { name: '查看手写记录第 01 页大图', exact: true }).waitFor()
  assert.equal(await page.evaluate(() => scrollY), 0, 'pagination before sticky starts preserves normal window scroll')
  for (const distance of [0, 1, 400, 1200]) {
    await page.locator('#record-r3').evaluate(card => {
      const body = document.createElement('p')
      body.textContent = '长记录含媒体正文。'.repeat(800)
      card.append(body)
    })
    await beginWrittenScroll(page)
    await page.evaluate(distance => {
      const content = document.querySelector('.written-record-content')
      const sticky = document.querySelector('.written-record-sticky')
      window.scrollTo(0, scrollY + content.getBoundingClientRect().top - parseFloat(getComputedStyle(sticky).top) + distance)
    }, distance)
    await page.evaluate(async () => {
      document.querySelector('.written-record-controls > button:last-child').click()
      await new Promise(queueMicrotask)
      document.querySelector('.written-record-controls > button:first-child').click()
    })
    await waitCards(page, 5)
    const start = await assertWrittenPageStart(page)
    await page.locator('#record-r3').evaluate(card => {
      const media = document.createElement('img')
      media.width = 300
      media.height = 600
      media.src = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="300" height="600"/>'
      card.append(media)
      return media.decode()
    })
    await page.waitForTimeout(150)
    assert.equal(await page.evaluate(() => scrollY), start, 'rapid paging and late media loading cannot restore the previous scroll depth')
  }
  await page.getByRole('button', { name: '下一页', exact: true }).click()
  await waitCards(page, 2)
  await assertWrittenPageStart(page)
  await beginWrittenScroll(page)
  const beforeSticky = await page.evaluate(() => {
    const content = document.querySelector('.written-record-content')
    const sticky = document.querySelector('.written-record-sticky')
    window.scrollTo(0, scrollY + content.getBoundingClientRect().top - parseFloat(getComputedStyle(sticky).top) - 2)
    return scrollY
  })
  await page.getByRole('button', { name: '上一页', exact: true }).click()
  await waitCards(page, 5)
  assert.equal(await page.evaluate(() => scrollY), beforeSticky, 'pagination just before the sticky threshold does not snap to it')
  await page.getByRole('tab', { name: '按条记录', exact: true }).click()
  await waitCards(page, 7)
  assert.equal(await page.locator('.written-record-sticky').count(), 0, 'list mode has no written sticky boundary')
  await page.getByRole('tab', { name: '书面记录', exact: true }).click()
  await waitCards(page, 5)
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.evaluate(() => window.scrollTo(0, 0))
  console.log('Written frame sticky passed: page controls and image together, long window scroll, mobile/tablet/desktop.')
}
try {
  const context = await contextFor({ admin: true })
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  console.log('Browser ready', origin)
  await page.goto(origin + 'records')
  await waitCards(page, 4)
  console.log('Public records ready')
  const brandMarks = page.locator('[data-cover-return] :is(img, svg[role="img"]):visible')
  for (const [width, mark] of [[1280, 'wordmark'], [1280, 'icon'], [390, 'wordmark']]) {
    if (mark === 'icon') await page.getByRole('button', { name: '切换侧栏' }).click()
    await page.setViewportSize({ width, height: 900 })
    await page.waitForFunction(mobile => Boolean(document.querySelector('[data-slot="sidebar"]')) !== mobile, width < 768)
    assert.equal(await brandMarks.count(), 1, 'the sidebar and top bar share one visible logo')
    assert.equal(await brandMarks.evaluate(el => el.localName), mark === 'icon' ? 'img' : 'svg')
  }
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.locator('[data-slot="sidebar"][data-state="collapsed"]').waitFor()
  await page.getByRole('button', { name: '切换侧栏' }).click()
  assert.equal(await page.getByRole('combobox', { name: '全部年份' }).innerText(), '全部年份')
  assert.equal(await page.getByRole('button', { name: '原注', exact: true }).count(), 3)
  await page.getByRole('tab', { name: '正序', exact: true }).click()
  const forward = await cardKeys(page)
  assert.deepEqual(forward, ['record-message-01', 'record-supplement-01-1', 'record-r1', 'record-r2'])
  await page.getByRole('tab', { name: '逆序', exact: true }).click()
  assert.deepEqual(await cardKeys(page), [...forward].reverse())
  const card = page.locator('#record-r1')
  const button = card.getByRole('button', { name: '原注' })
  assert.equal(await button.evaluate((el) => getComputedStyle(el).opacity), '1')
  const addNote = page.getByRole('button', {name:'撰写集注'})
  await addNote.click()
  const overlayPaint = locator => locator.evaluate(el => {
    const { backgroundColor, color, borderRadius, boxShadow, borderWidth, borderColor } = getComputedStyle(el)
    const extraBorder = borderWidth !== '0px' && borderColor !== 'rgba(0, 0, 0, 0)'
    return { backgroundColor, color, borderRadius, boxShadow, extraBorder }
  })
  const editor = page.getByRole('dialog', { name: '撰写集注' })
  const paper = await overlayPaint(editor)
  assert.match(paper.boxShadow, /0px 0px 0px 1px, .*4px 4px 0px 0px$/)
  assert.equal(paper.extraBorder, false)
  await page.keyboard.press('Escape')
  await editor.waitFor({state:'hidden'})
  await button.focus()
  await page.keyboard.press('Enter')
  const dialog = card.getByRole('region', {name:'集注'})
  await dialog.waitFor()
  assert.equal(await page.locator('[data-slot="dialog-overlay"]').count(), 0, 'inline annotation has no overlay')
  assert.equal(await dialog.locator('.record-table-scroll').count(), 1)
  assert.equal(await dialog.locator('.person-link').count(), 1)
  await dialog.locator('.record-latex .katex').first().waitFor()
  assert.equal(await dialog.locator('.record-latex .katex').count(), 3)
  await dialog.getByRole('button', { name: '注解提示', exact: true }).hover()
  await page.getByText('嵌套 说明', { exact: true }).waitFor()
  await button.click()
  await dialog.waitFor({ state: 'hidden' })
  await button.click()
  await dialog.getByRole('button', { name: '查看大图' }).click()
  await page.locator('[data-image-viewer-dialog]').waitFor()
  await page.getByRole('button', { name: '关闭大图' }).click()
  await page.locator('[data-image-viewer-dialog]').waitFor({ state: 'hidden' })
  const nextRecordY = await page.locator('#record-r1').evaluate((element) => element.getBoundingClientRect().top + scrollY)
  await dialog.locator('a.record-link').click()
  await dialog.waitFor()
  const jumpPanel = page.locator('[data-record-jump-actions]')
  await jumpPanel.waitFor()
  assert.equal(await jumpPanel.evaluate((element) => element.parentElement?.previousElementSibling?.id), 'record-r2', 'jump actions follow the target record')
  assert.equal(await page.locator('[data-slot="alert-dialog-overlay"]').count(), 0, 'jump actions do not add a modal overlay')
  assert.equal(await page.evaluate(() => document.documentElement.style.overflow), '', 'jump actions do not lock page scrolling')
  const waitForJumpEntrance = () =>
    page.waitForFunction(() => getComputedStyle(document.querySelector('[data-record-jump-actions]')).opacity === '1')
  await waitForJumpEntrance()
  const targetBounds = await page.locator('#record-r2').boundingBox()
  const jumpBounds = await jumpPanel.boundingBox()
  assert.ok(jumpBounds.y >= targetBounds.y + targetBounds.height - 1 && Math.abs((jumpBounds.x + jumpBounds.width / 2) - (targetBounds.x + targetBounds.width / 2)) < 2 && jumpBounds.width < targetBounds.width, 'jump actions sit centered directly below the target record')
  assert.ok(await jumpPanel.evaluate((panel) => [...panel.querySelectorAll('button')].every((button) => button.getBoundingClientRect().right <= panel.getBoundingClientRect().right && button.scrollWidth <= button.clientWidth)), 'jump action buttons fit inside the narrower panel')
  assert.ok(Math.abs(await page.locator('#record-r1').evaluate((element) => element.getBoundingClientRect().top + scrollY) - nextRecordY) < 1, 'jump actions do not move following records')
  assert.ok(await jumpPanel.evaluate((element) => Math.abs(element.parentElement.parentElement.getBoundingClientRect().bottom - element.parentElement.previousElementSibling.getBoundingClientRect().bottom) < 1), 'jump actions do not enlarge the record wrapper')
  await page.screenshot({ path: '/tmp/class-record-jump-desktop.png' })
  assert.notEqual(await jumpPanel.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)', 'jump actions have an opaque paper surface')
  await page.waitForFunction(() =>
    getComputedStyle(document.querySelector('[data-record-jump-actions]')).color ===
    getComputedStyle(document.body).color,
  )
  await page.evaluate(() => window.scrollBy({ top: -2, behavior: 'instant' }))
  assert.equal(await jumpPanel.count(), 1, 'programmatic scroll does not close jump actions')
  await jumpPanel.getByRole('button', { name: '留在此处' }).click()
  await jumpPanel.waitFor({ state: 'detached' })
  const openJump = async () => {
    if (!await dialog.isVisible()) await button.click()
    await dialog.waitFor()
    await dialog.locator('a.record-link').click()
    await jumpPanel.waitFor()
  }
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await openJump()
  await jumpPanel.getByRole('button', { name: '留在此处' }).click()
  assert.equal(await jumpPanel.getAttribute('data-closing'), 'true', 'stay starts the exit animation')
  await jumpPanel.waitFor({ state: 'detached' })
  await openJump()
  await jumpPanel.getByRole('button', { name: '留在此处' }).focus()
  await page.keyboard.press('Escape')
  await jumpPanel.waitFor({ state: 'detached' })
  await page.evaluate(() => { document.body.style.paddingTop = '800px' })
  await openJump()
  await waitForJumpEntrance()
  assert.ok(await page.evaluate(() => window.scrollY > 0), 'upward scroll scenario starts below the top')
  await page.mouse.move(32, 160)
  await page.mouse.wheel(0, -240)
  await jumpPanel.waitFor({ state: 'detached' })
  await page.evaluate(() => { document.body.style.removeProperty('padding-top'); document.body.style.paddingBottom = '800px' })
  await openJump()
  await waitForJumpEntrance()
  await page.mouse.move(32, 160)
  await page.mouse.wheel(0, 240)
  await jumpPanel.waitFor({ state: 'detached' })
  await page.evaluate(() => { document.body.style.removeProperty('padding-bottom') })
  await openJump()
  const previousJumpSequence = await jumpPanel.getAttribute('data-jump-sequence')
  await openJump()
  await page.waitForFunction((sequence) => {
    const panel = document.querySelector('[data-record-jump-actions]')
    return panel && panel.getAttribute('data-jump-sequence') !== sequence
  }, previousJumpSequence)
  assert.equal(await jumpPanel.count(), 1, 'consecutive jumps leave one action panel')
  await jumpPanel.getByRole('button', { name: '返回' }).click()
  await jumpPanel.waitFor({ state: 'detached' })
  await page.waitForFunction(() => document.activeElement?.id === 'record-r1')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  console.log('Annotation navigation passed')
  await page.locator('#record-r2').focus()
  await page.keyboard.type('qibaishihuaxia')
  assert.equal(await page.locator('#record-r3').count(), 0)
  async function switchArchiveScope(enter) {
    await page.locator('.app-sidebar-navigation a[href$="/guide"]').click()
    await page.locator('.guide-body').waitFor()
    if (enter) {
      await page.keyboard.type('qibaishihuaxia')
      await page.getByText('已进入隐藏模式', { exact: true }).waitFor()
    } else {
      await page.getByRole('button', { name: '退出', exact: true }).click()
      await page.locator('.guide-tip-text').waitFor()
    }
    await page.locator('.app-sidebar-navigation a[href$="/records"]').click()
  }
  await switchArchiveScope(true)
  await waitCards(page, 7)
  await page.getByRole('tab', { name: '正序', exact: true }).click()
  const allForward = await cardKeys(page)
  assert.deepEqual(allForward, ['record-message-02', 'record-supplement-02-1', ...forward, 'record-r3'], 'missing event dates and paper order are independent')
  assert.equal(await page.getByRole('button', { name: '原注', exact: true }).count(), 5)
  await page.getByRole('tab', { name: '书面记录', exact: true }).click()
  await waitCards(page, 5)
  const writtenForward = await cardKeys(page)
  await assertWrittenSticky(page)
  await page.getByRole('button', { name: '下一页', exact: true }).click()
  await waitCards(page, 2)
  writtenForward.push(...await cardKeys(page))
  assert.deepEqual(writtenForward, [...forward, 'record-r3', 'record-message-02', 'record-supplement-02-1'], 'written mode follows page membership')
  await switchArchiveScope(false)
  await waitCards(page, 4)
  assert.deepEqual(await cardKeys(page), forward)
  assert.equal(await page.locator('.written-record-sticky').count(), 0, 'exiting hidden written mode removes its sticky boundary')
  assert.equal(await page.evaluate(() => Object.values(sessionStorage).some((value) => /隐藏箴言|隐藏补充|正文 r3/.test(value))), false, 'hidden data must not persist')
  await page.locator('#record-r1').focus()
  await switchArchiveScope(true)
  await waitCards(page, 7)
  assert.deepEqual(await cardKeys(page), allForward, 'reentering hidden mode keeps the same unique order')
  await switchArchiveScope(false)
  await waitCards(page, 4)
  await page.getByLabel('搜索记录正文').fill('箴言')
  await waitCards(page, 1)
  assert.deepEqual(await cardKeys(page), ['record-message-01'])
  await page.getByRole('button', { name: '清除', exact: true }).click()
  await waitCards(page, 4)
  await page.getByRole('combobox', { name: '全部年份' }).click()
  await page.getByRole('option', { name: '2025 年', exact: true }).click()
  await waitCards(page, 2)
  await page.getByRole('button', { name: '清除', exact: true }).click()
  await waitCards(page, 4)
  await page.screenshot({ path: '/tmp/class-release-records.png', fullPage: true })

  for (const route of ['', 'guide/', 'records/', 'qb', 'qb/', 'people', 'person?id=p1', 'quotes', 'timeline', 'backgrounds', 'quiz/', 'materials/', 'map/', 'credits', 'search?q=正文', '404', 'missing']) {
    console.log('Route', route || '/')
    await visitRoute(page, route)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, route)
    if (route === 'person?id=p1') {
      await page.locator('.person-pending').waitFor({ state: 'detached' })
      const order = page.getByRole('tab', { name: '正序', exact: true })
      await order.click()
      const search = page.getByLabel(/搜索记录正文/)
      await search.fill('正文')
      const entry = page.locator('#record-r1')
      // Both inline formulas start as empty Suspense placeholders on a cold route.
      await entry.locator('.record-latex .katex-html').nth(1).waitFor()
      await page.evaluate(() => document.fonts.ready)
      await entry.scrollIntoViewIfNeeded()
      const original = await entry.elementHandle()
      const snapshot = () => page.evaluate(() => ({
        url: location.href, key: history.state.key, length: history.length, y: scrollY,
        mode: document.querySelector('.person-file [aria-selected=true]')?.textContent,
        list: document.querySelector('.record-register').innerText,
      }))
      const before = await snapshot()
      const start = networkEvents.length
      for (const link of [entry.locator('.person-link').first(), entry.locator('.author-link'),
        entry.locator('.person-link').last(), entry.locator('.record-attribution a')]) {
        await link.click()
        assert.deepEqual(await snapshot(), before)
      }
      assert.ok(await original.evaluate(el => el.isConnected))
      assert.equal(await search.inputValue(), '正文')
      assert.equal(await order.getAttribute('aria-selected'), 'true')
      assert.ok(!networkEvents.slice(start).some(e => /class_page_messages|class_archive_supplements/.test(e.path)))
    }
    if (route === 'quotes') {
      const quote = page.locator('#quote-qr2')
      const excerpt=quote.locator('blockquote')
      const mask=excerpt.locator('.record-redacted')
      await mask.waitFor()
      const maskInk=()=>mask.locator('.record-red').evaluate(el=>getComputedStyle(el).color)
      const maskedColor=await maskInk()
      await mask.click()
      assert.notEqual(await maskInk(),maskedColor)
      assert.equal(await jumpPanel.count(),0)
      const person=excerpt.getByRole('link',{name:'姓名',exact:true})
      await person.hover()
      await excerpt.getByRole('button',{name:'删文注释'}).hover()
      await page.locator('.record-annotation-popup[data-open]').waitFor()
      assert.equal(await quote.locator('a a,button button,a button,button a').count(),0)
      assert.equal(await excerpt.locator('del').first().evaluate(el=>getComputedStyle(el).textDecorationLine),'line-through')
      await page.locator('#quote-qr1 .katex-html').first().waitFor()
      const scripts = quote.locator('del').nth(1)
      const centers = await scripts.evaluate(el=>[el.querySelector('.record-sup'),el,el.querySelector('.record-sub')].map(n=>{
        const rect=n.getBoundingClientRect()
        return rect.top+rect.height/2
      }))
      assert.ok(centers[0]<centers[1] && centers[1]<centers[2], 'annotation labels must follow the script baseline')
      await page.mouse.move(0,0)
      await quote.locator('[data-quote-source]').click()
      await jumpPanel.waitFor()
      assert.equal(await jumpPanel.evaluate(el => el.parentElement.previousElementSibling.id), 'record-r2')
      assert.deepEqual(await overlayPaint(jumpPanel), paper, 'jump actions share the annotation outline and shadow')
      const redaction = page.locator('#record-r2 .record-body .record-redacted')
      await redaction.waitFor()
      assert.equal(await redaction.innerText(),'幕中文字')
      const ink = () => redaction.locator('.record-red').evaluate(el=>getComputedStyle(el).color)
      const concealed = await ink()
      await redaction.focus()
      assert.notEqual(await ink(),concealed)
      await page.locator('#record-r1 del .person-link').waitFor()
      const ordinary = page.locator('#record-r1 .record-body del').first()
      const marked = ordinary.getByRole('button',{name:'删文注释'})
      const assertNativeLine = async () => {
        assert.deepEqual(await ordinary.evaluate(el=>{
          const root=getComputedStyle(el)
          const styled=[...el.querySelectorAll('.record-annotation,.person-link')].map(child=>{
            const style=getComputedStyle(child)
            // Both label types paint their shared rule below the native deletion.
            const paint=style.backgroundPositionY.split(', ').every(y=>y==='100%')
            return [style.display,paint,style.translate,style.scale]
          })
          return [root.textDecorationLine,root.backgroundImage,...styled]
        }),['line-through','none',['inline',true,'none','none'],['inline',true,'none','none']])
      }
      await assertNativeLine()
      await marked.hover()
      await assertNativeLine()
      await page.locator('.record-annotation-popup[data-open]').waitFor()
      await assertNativeLine()
      await page.mouse.move(0,0)
      const pieces = page.locator('#record-r2 .quote-link[href$="#quote-qr2"]')
      const body = page.locator('#record-r2 .record-body')
      assert.deepEqual(await body.locator('.person-link').allTextContents(), ['人物一'])
      assert.match(await body.locator('.person-link').getAttribute('href'), /person\?id=p1$/)
      assert.equal(await body.locator('a a, [role="button"] a, a [role="button"]').count(), 0)
      assert.equal(await pieces.filter({hasText:'姓名'}).count(), 1)
      assert.equal(await pieces.filter({hasText:'同学'}).count(), 1)
      await body.getByRole('button', {name:'查看注释'}).waitFor()
      const firstBody = page.locator('#record-r1 .record-body')
      const unified = firstBody.locator('a[href$="#quote-qr1"]')
      await unified.locator('.katex-html').waitFor()
      assert.equal(await unified.count(), 1)
      assert.equal(await unified.locator('.record-red .record-underline').innerText(), '人物甲')
      await firstBody.locator('.katex-html a[href$="#quote-math"]').waitFor()
      assert.equal(await firstBody.locator('.record-redacted .record-red a[href$="#quote-covered"]').innerText(), '幕内人名')
      assert.equal(await firstBody.locator('a a, .katex-html .person-link').count(), 0)
      const covered = page.locator('#record-r2 .record-redacted .quote-link')
      const assertLines = async (outside, inside) => {
        await pieces.evaluateAll(links => Promise.all(links.flatMap(link => link.getAnimations().map(animation=>animation.finished))))
        const lines = await pieces.evaluateAll(links => links.map(link => [
          Boolean(link.closest('.record-redacted')), Number(getComputedStyle(link).getPropertyValue('--link-emphasis')),
        ]))
        assert.ok(lines.length >= 3 && lines[1][0])
        for (const [hidden, style] of lines) assert.equal(style, hidden ? inside : outside)
      }
      for (const piece of [pieces.first(), pieces.nth(2)]) {
        await piece.hover()
        await assertLines(1, 0)
      }
      await covered.hover()
      await assertLines(1, 1)
      await page.mouse.move(0, 0)
      await assertLines(0, 0)
      await covered.click()
      await page.waitForURL(/quotes#quote-qr2$/)
      await quote.locator('[data-quote-source]').press('Enter')
      await jumpPanel.waitFor()
      await jumpPanel.getByRole('button', { name: '返回' }).click()
      await quote.waitFor()
      await person.click()
      await page.waitForURL(/person\?id=p2$/)
      await page.getByRole('heading', {level:1, name:'人物p2'}).waitFor()
    }
    if (route === 'timeline') {
      const summary = page.locator('main section[aria-label="篇章统计摘要"]')
      const cards = summary.locator(':scope > article')
      await cards.first().waitFor()
      assert.equal(await cards.count(), 5)
      for (const width of [1280, 1440, 1024, 768, 390, 320]) {
        await page.setViewportSize({ width, height: 900 })
        // The responsive sidebar transitions its width even during viewport changes.
        await page.waitForFunction(() => !document.querySelector('[data-slot="sidebar-gap"]')?.getAnimations().length)
        const rows = await cards.evaluateAll((items) => items.map((item) => item.getBoundingClientRect().top))
        const first = width >= 1024 ? 5 : 2
        assert.equal(rows.filter((top) => Math.abs(top - rows[0]) <= 1).length, first, `${width}px summary first row`)
        if (first < 5) assert.ok(rows.slice(first).every((top) => Math.abs(top - rows[first]) <= 1), `${width}px summary second row`)
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, `${width}px timeline has no horizontal overflow`)
      }
      for (const [name, id] of [['跳到年度统计', 'timeline-year'], ['跳到月度统计', 'timeline-month'], ['每日分布', 'timeline-daily']]) {
        const jump = page.getByRole('navigation', { name: '跳转到统计分区' }).getByRole('button', { name })
        assert.ok((await jump.getAttribute('aria-label') || await jump.innerText()).includes((await jump.innerText()).trim()))
        await jump.press('Enter')
        await page.waitForFunction((id) => {
          const target = document.activeElement
          const top = target.getBoundingClientRect().top
          return target.id === id && top >= 60 && top < innerHeight
        }, id)
      }
      await page.setViewportSize({ width: 1280, height: 900 })
      const average = page.getByText('平均每条字数', { exact: true }).locator('..').locator('strong')
      const count = Number(await summary.locator('strong').first().innerText())
      const initialAverage = Number(await average.innerText())
      await page.getByRole('tab', { name: '记录字数', exact: true }).click()
      await summary.getByText('档案总字数', { exact: true }).waitFor()
      const characters = Number(await summary.locator('strong').first().innerText())
      assert.ok(characters > count)
      assert.equal(initialAverage, Math.round(characters / count), 'count mode also shows the average length of a record')
      assert.equal(Number(await average.innerText()), initialAverage, 'average length does not change with chart units')
      const sectors = page.locator('main svg[aria-label="记录人占比"] path[tabindex="0"]')
      assert.equal(await sectors.count(), 3)
      assert.equal(await page.getByRole('img', {name:/占比 \d+%/}).count(), 3)
      await page.mouse.move(1, 1)
      await sectors.first().focus()
      const tooltip = page.getByText('占比', { exact: true })
      await tooltip.waitFor()
      assert.deepEqual(await overlayPaint(page.locator('.app-overlay').filter({ has: tooltip })), paper)
      assert.ok(await sectors.first().evaluate((el) => document.activeElement === el), 'updating the pie does not steal focus')
      await page.keyboard.press('Tab')
      await tooltip.waitFor({ state: 'detached' })
      assert.ok(await page.getByRole('list', { name: '记录人占比图例' }).first().locator('button').first().evaluate((el) => document.activeElement === el))
      assert.equal(await page.locator('main .share-ring path[id]').count(), 0, 'an author does not introduce duplicate element IDs')
    }
  }
  await page.goto(origin + 'search?q=正文')
  await page.locator('#search-record').locator('..').getByRole('link').first().click()
  await page.waitForURL(/\/records(?:#|$)/)
  const externalJumpPanel = page.locator('[data-record-jump-actions]')
  await externalJumpPanel.waitFor()
  await externalJumpPanel.getByRole('button', { name: '返回' }).click()
  await page.waitForURL(/search\?q=/)
  await page.getByRole('textbox', { name: '搜索档案' }).waitFor()
  await context.close()
  {
    let releaseDimensions
    const dimensionsGate = new Promise((resolve) => { releaseDimensions = resolve })
    let dimensionRequestStarted
    const dimensionRequest = new Promise((resolve) => { dimensionRequestStarted = resolve })
    let rangeReads = 0
    const quizContext = await contextFor({
      admin: true,
      async onMediaRead(method, asset, range) {
        if (method !== 'GET' || asset !== 'images/quiz/test.png' || !range) return
        rangeReads++
        dimensionRequestStarted()
        await dimensionsGate
      },
    })
    const quiz = await quizContext.newPage()
    const adminCheck = quiz.waitForResponse((response) => response.url().includes('/rpc/has_class_record_admin_access'))
    await quiz.goto(origin + 'quiz')
    await adminCheck
    await quiz.locator('.quiz-question-card').waitFor()
    await quiz.keyboard.type('lamian')
    let dimensionTimeout
    try {
      await Promise.race([dimensionRequest, new Promise((_, reject) => {
        dimensionTimeout = setTimeout(() => reject(Error('Protected quiz image did not request dimensions through archive-media')), 15000)
      })])
    } finally { clearTimeout(dimensionTimeout) }
    await quiz.getByText('正在准备隐藏题库与图片尺寸').waitFor()
    const secretFilter = quiz.getByRole('button', { name: '???', exact: true })
    assert.equal(await secretFilter.isDisabled(), true, 'hidden questions stay unavailable while dimensions load')
    assert.equal(await quiz.getByRole('button', { name: '换一题' }).isDisabled(), true, 'question changes stay locked during preparation')
    assert.equal(await quiz.locator('[data-secret-image-frame]').count(), 0, 'hidden images do not render before dimensions exist')
    releaseDimensions()
    await quiz.waitForFunction(() => !document.body.innerText.includes('正在准备隐藏题库与图片尺寸'))
    assert.equal(await secretFilter.isDisabled(), false, 'hidden questions unlock after dimensions are ready')
    if (!previewMode) {
      assert.deepEqual(await quiz.evaluate(async (base) => {
        const { getImageDimensions } = await import(base + 'src/services/image-metadata.ts')
        return getImageDimensions('images/quiz/test.png')
      }, origin), { width: 800, height: 600 })
    }
    await secretFilter.click()
    for (const label of ['记录人', '记录时间', '人名', '名言']) {
      await quiz.getByRole('button', { name: label, exact: true }).click()
    }
    const imageFrame = quiz.locator('[data-secret-image-frame]')
    await imageFrame.waitFor()
    assert.equal(await quiz.locator('[data-secret-image-dimensions-pending]').count(), 0, 'the hidden image starts with its reserved ratio')
    assert.equal(await imageFrame.evaluate((element) => getComputedStyle(element.closest('button') ?? element).aspectRatio), '800 / 600')
    assert.equal(rangeReads, 1, 'showing a prepared hidden image does not repeat its metadata request')
    await quiz.waitForFunction(() => document.querySelector('[data-secret-image-frame]')?.getAttribute('data-image-ready') === 'true')
    for (const [width, height, viewportWidth] of [[1600, 400, 1280], [400, 1600, 390], [2000, 100, 390]]) {
      await quiz.setViewportSize({ width: viewportWidth, height: 844 })
      await imageFrame.locator('img').evaluate((image, size) => {
        image.src = `data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="${size[0]}" height="${size[1]}"/>`
      }, [width, height])
      await quiz.waitForFunction(([expectedWidth, expectedHeight]) => {
        const image = document.querySelector('[data-secret-image-frame] img')
        return image?.complete && image.naturalWidth === expectedWidth && image.naturalHeight === expectedHeight &&
          getComputedStyle(image.closest('button')).aspectRatio === `${expectedWidth} / ${expectedHeight}`
      }, [width, height])
      const geometry = await imageFrame.evaluate((frame) => {
        const bounds = frame.getBoundingClientRect()
        const image = frame.querySelector('img')
        const badge = frame.parentElement.querySelector('.app-media-affordance').getBoundingClientRect()
        return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height, badgeY: badge.y, viewportWidth: innerWidth, documentWidth: document.documentElement.scrollWidth, fit: getComputedStyle(image).objectFit }
      })
      assert.ok(geometry.width > 0 && geometry.height > 0, 'hidden image frame must have usable dimensions')
      assert.ok(geometry.x >= 0 && geometry.x + geometry.width <= viewportWidth, 'hidden image frame must fit the viewport')
      assert.ok(geometry.badgeY >= geometry.y + geometry.height, 'large-image control must not cover the image')
      assert.equal(geometry.fit, 'contain', 'hidden images preserve their full extent')
      assert.ok(geometry.documentWidth <= viewportWidth, 'hidden images must not add horizontal page overflow')
    }
    await quizContext.close()
    const ordinaryContext = await contextFor()
    const ordinaryQuiz = await ordinaryContext.newPage()
    const ordinaryCheck = ordinaryQuiz.waitForResponse((response) => response.url().includes('/rpc/has_class_record_admin_access'))
    const hiddenReadsBefore = networkEvents.filter((event) => event.path.endsWith('/class_quiz_questions')).length
    await ordinaryQuiz.goto(origin + 'quiz')
    await ordinaryCheck
    await ordinaryQuiz.locator('.quiz-question-card').waitFor()
    await ordinaryQuiz.keyboard.type('lamian')
    assert.equal(await ordinaryQuiz.getByRole('button', { name: '???', exact: true }).count(), 0, 'ordinary visitors cannot unlock hidden questions')
    assert.equal(networkEvents.filter((event) => event.path.endsWith('/class_quiz_questions')).length, hiddenReadsBefore, 'ordinary visitors do not request hidden questions')
    await ordinaryQuiz.getByRole('button', { name: '填空题' }).click()
    await ordinaryQuiz.getByRole('button', { name: '判断题' }).click()
    await ordinaryQuiz.evaluate(() => document.activeElement?.blur())
    await ordinaryQuiz.keyboard.press('Enter')
    assert.equal(await ordinaryQuiz.locator('.quiz-question-card').getAttribute('data-answer-result'), 'pending', 'Enter does nothing before an answer')
    for (let index = 0; index < 3; index++) {
      await ordinaryQuiz.locator('.quiz-option').first().click()
      assert.notEqual(await ordinaryQuiz.locator('.quiz-question-card').getAttribute('data-answer-result'), 'pending')
      assert.equal(await ordinaryQuiz.locator('.quiz-feedback-slot [data-slot="alert"]').count(), 0, 'answer feedback must not mount a nested alert card')
      const spacing = await ordinaryQuiz.locator('.quiz-feedback-slot').evaluate((slot) => {
        const feedback = slot.querySelector('.quiz-result-feedback').getBoundingClientRect()
        const icon = slot.querySelector('.quiz-result-icon').getBoundingClientRect()
        const bounds = slot.getBoundingClientRect()
        const button = slot.parentElement.querySelector('button').getBoundingClientRect()
        return {
          top: feedback.top - bounds.top,
          bottom: bounds.bottom - feedback.bottom,
          iconCenters: Math.abs((icon.top + icon.bottom) / 2 - (feedback.top + feedback.bottom) / 2),
          buttonCenters: Math.abs((button.top + button.bottom) / 2 - (bounds.top + bounds.bottom) / 2),
        }
      })
      assert.ok(Math.abs(spacing.top - spacing.bottom) <= 1, 'answer feedback has balanced vertical space')
      assert.ok(spacing.iconCenters <= 1, 'answer icon is vertically centered in its feedback box')
      assert.ok(spacing.buttonCenters <= 1, 'next button aligns with the feedback slot')
      if (index === 0) {
        await ordinaryQuiz.evaluate(() => {
          const input = document.createElement('input')
          input.id = 'quiz-keyboard-proof'
          document.body.append(input)
          input.focus()
        })
        await ordinaryQuiz.keyboard.press('Enter')
        assert.notEqual(await ordinaryQuiz.locator('.quiz-question-card').getAttribute('data-answer-result'), 'pending', 'focused input retains Enter')
        await ordinaryQuiz.evaluate(() => document.getElementById('quiz-keyboard-proof').remove())
      }
      if (index === 1) {
        await ordinaryQuiz.getByRole('button', { name: '下一题' }).focus()
      } else {
        await ordinaryQuiz.evaluate(() => document.activeElement?.blur())
      }
      await ordinaryQuiz.keyboard.press('Enter')
      assert.equal(await ordinaryQuiz.locator('.quiz-question-card').getAttribute('data-answer-result'), 'pending', 'Enter advances exactly one question')
    }
    await ordinaryContext.close()
  }
  const mobile = await contextFor({ mobile: true })
  const touch = await mobile.newPage()
  await touch.goto(origin + 'records')
  await waitCards(touch, 4)
  const annotationButton = touch.locator('#record-supplement-01-1').getByRole('button', { name: '原注' })
  assert.equal(await annotationButton.evaluate((el) => getComputedStyle(el).opacity), '1')
  await annotationButton.tap()
  const longNote = touch.locator('#record-supplement-01-1').getByRole('region', {name:'集注'})
  await longNote.waitFor()
  assert.ok((await longNote.boundingBox()).height > 844, 'the long note flows with the page')
  assert.ok(await longNote.evaluate(el=>el.scrollWidth<=el.clientWidth))
  await touch.screenshot({ path: '/tmp/class-release-annotation-mobile.png' })
  await annotationButton.tap()
  await longNote.waitFor({state:'hidden'})
  await touch.locator('#record-r1').getByRole('button', { name: '原注' }).tap()
  const mobileReference = touch.locator('#record-r1').getByRole('region', {name:'集注'})
  await mobileReference.locator('a.record-link').tap()
  const mobileJumpPanel = touch.locator('[data-record-jump-actions]')
  await mobileJumpPanel.waitFor()
  const mobileJumpBounds = await mobileJumpPanel.boundingBox()
  assert.ok(mobileJumpBounds.x >= 0 && mobileJumpBounds.x + mobileJumpBounds.width <= 390, 'jump actions fit the mobile viewport')
  const mobileTargetBounds = await touch.locator('#record-r1').boundingBox()
  assert.ok(Math.abs((mobileJumpBounds.x + mobileJumpBounds.width / 2) - (mobileTargetBounds.x + mobileTargetBounds.width / 2)) < 2, 'mobile jump actions center on their target record')
  assert.ok(await mobileJumpPanel.evaluate((panel) => [...panel.querySelectorAll('button')].every((button) => button.getBoundingClientRect().right <= panel.getBoundingClientRect().right && button.scrollWidth <= button.clientWidth)), 'mobile jump action buttons remain readable and inside the panel')
  assert.equal(await touch.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, 'mobile jump actions do not overflow')
  await touch.screenshot({ path: '/tmp/class-record-jump-mobile.png' })
  await touch.setViewportSize({ width: 320, height: 844 })
  assert.equal(await touch.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, 'jump actions fit a narrow phone')
  await touch.setViewportSize({ width: 390, height: 844 })
  if (engine === chromium) {
    await touch.evaluate(() => { document.body.style.paddingBottom = '800px' })
    const cdp = await mobile.newCDPSession(touch)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 190, y: 700 }] })
    for (const y of [600, 500, 400, 300])
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 190, y }] })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await mobileJumpPanel.waitFor({ state: 'detached' })
    await touch.evaluate(() => { document.body.style.removeProperty('padding-bottom') })
  } else {
    await mobileJumpPanel.getByRole('button', { name: '留在此处' }).tap()
    await mobileJumpPanel.waitFor({ state: 'detached' })
  }
  await touch.locator('[data-slot="sidebar-trigger"]').click()
  const mobileMenu = touch.locator('[data-mobile="true"]:not([data-starting-style]) .app-sidebar-navigation')
  await mobileMenu.getByRole('link', { name: '记录', exact: true }).waitFor()
  assert.ok(await mobileMenu.locator('a[data-active]').evaluate(el =>
    el.getBoundingClientRect().width > 0 && new DOMMatrix(getComputedStyle(el, '::before').transform).a === 1
  ), 'the selected sidebar row must open fully on first mount')
  await mobileMenu.getByRole('link', { name: '人物', exact: true }).click()
  await touch.waitForURL(/people$/)
  await touch.locator('[data-mobile="true"]').waitFor({ state: 'hidden' })
  await touch.goto(origin + 'records')
  await waitCards(touch, 4)
  await touch.locator('#record-r1').focus()
  await touch.keyboard.type('qibaishihuaxia')
  assert.equal(await touch.locator('#record-r3').count(), 0, 'normal session cannot unlock hidden records')
  for (const route of ['', 'guide', 'qb', 'people', 'person?id=p1', 'quotes', 'timeline', 'backgrounds', 'quiz/', 'materials/', 'map/', 'credits', 'search?q=正文', 'missing']) {
    await visitRoute(touch, route)
    assert.equal(await touch.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `mobile ${route}`)
    if (route === 'quotes') {
      await touch.locator('#quote-qr2 [data-quote-source]').tap()
      await mobileJumpPanel.waitFor()
      assert.equal(await mobileJumpPanel.evaluate(el => el.parentElement.previousElementSibling.id), 'record-r2')
      await touch.locator('#record-r2 del .quote-link').filter({hasText:'姓名'}).tap()
      await touch.waitForURL(/quotes#quote-qr2$/)
      await touch.locator('#quote-qr2 .record-redacted').tap()
      assert.equal(await mobileJumpPanel.count(),0)
      await touch.locator('#quote-qr2 del .person-link').tap()
      await touch.waitForURL(/person\?id=p2$/)
      await touch.getByRole('heading', {level:1, name:'人物p2'}).waitFor()
    }
  }
  assert.notEqual(await touch.locator('main').evaluate((main) => getComputedStyle(main).userSelect), 'none', 'other pages retain text selection')
  await mobile.close()
  const anonymous = await contextFor({ authenticated: false })
  const auth = await anonymous.newPage()
  await auth.goto(origin + 'records')
  await auth.getByLabel('邀请码', { exact: true }).fill('CR-TEST-TEST-TEST')
  await auth.getByRole('button', { name: '进入档案' }).click()
  await waitCards(auth, 4)
  await anonymous.close()
  for (const admin of [false, true]) {
    const session = await contextFor({ authenticated: false, admin })
    const visitor = await session.newPage()
    const before = requests.length
    await visitor.goto(origin + 'qb')
    await visitor.getByLabel('邀请码', { exact: true }).waitFor()
    assert.equal(requests.slice(before).some((url) => url.includes('/storage/') || /class_archive_records|class_people/.test(url)), false, 'anonymous QB must not fetch protected content')
    await visitor.getByLabel('邀请码', { exact: true }).fill('CR-TEST-TEST-TEST')
    await visitor.getByRole('button', { name: '进入档案' }).click()
    await waitQbContent(visitor)
    assert.match(new URL(visitor.url()).pathname, /\/qb\/?$/)
    assert.equal(await visitor.locator('a[href$="/qb"], a[href$="/qb/"]').count(), 0, 'QB must have no navigation entry')
    await visitor.reload()
    await waitQbContent(visitor)
    await visitor.goto(origin + 'people')
    await visitor.getByRole('link', { name: '人物一', exact: true }).waitFor()
    await visitor.goBack()
    await waitQbContent(visitor)
    validAccess = false
    await visitor.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await visitor.getByLabel('邀请码', { exact: true }).waitFor()
    assert.equal(await qbContent(visitor).count(), 0, 'revocation must unmount protected QB')
    await visitor.reload()
    await visitor.getByLabel('邀请码', { exact: true }).waitFor()
    validAccess = true
    await visitor.getByLabel('邀请码', { exact: true }).fill('CR-TEST-TEST-TEST')
    await visitor.getByRole('button', { name: '进入档案' }).click()
    await visitor.locator('[data-slot="sidebar-menu-button"]').first().waitFor()
    await visitor.getByRole('button', { name: '移除访问权限', exact: true }).click()
    assert.deepEqual(await overlayPaint(visitor.getByRole('alertdialog')), paper)
    await visitor.getByRole('button', { name: '移除并清理', exact: true }).click()
    await visitor.getByLabel('邀请码', { exact: true }).waitFor()
    assert.equal(await visitor.evaluate(() => localStorage.getItem('classRecord:inviteAccess')), null, 'logout clears credentials')
    await session.close()
  }
  {
    let holdValidation
    // WebKit can omit worker-controlled requests from the page's network events.
    const pending = Promise.withResolvers()
    const historyContext = await contextFor({ onValidate: () => {
      if (holdValidation) pending.resolve()
      return holdValidation
    } })
    const history = await historyContext.newPage()
    await visitRoute(history, 'backgrounds')
    const redirects = []
    history.on('framenavigated', frame => {
      if (frame.url().startsWith(origin + 'auth')) redirects.push(frame.url())
    })
    const release = Promise.withResolvers()
    holdValidation = release.promise
    const deadline = setTimeout(() => pending.reject(Error('Expected access revalidation')), 30000)
    try {
      await Promise.all([history.goto(origin + 'people'), pending.promise])
      await history.getByText('正在验证访问权限…').waitFor()
      assert.equal(await history.locator('#page-content').count(), 0)
      await history.goBack()
    } finally {
      clearTimeout(deadline)
      holdValidation = undefined
      release.resolve()
    }
    await history.locator('.guide-cover').waitFor()
    await history.goForward()
    await history.getByRole('link', { name: '人物一', exact: true }).waitFor()
    assert.deepEqual(redirects, [], 'leaving during validation must not replace a history entry with the login route')
    await historyContext.close()
  }
  const tablet = await contextFor()
  const tabletPage = await tablet.newPage()
  await tabletPage.setViewportSize({ width: 768, height: 1024 })
  for (const route of ['qb', 'records', 'materials', 'timeline', 'quiz', 'backgrounds']) {
    await visitRoute(tabletPage, route)
    assert.equal(await tabletPage.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `tablet ${route}`)
  }
  await tablet.close()
  if (!previewMode) {
    // Exercise both placeholder and enabled states in this isolated browser,
    // independently of whether the production image has already been supplied.
    const images = await contextFor()
    const picture = await images.newPage()
    await picture.goto(origin + 'people')
    await picture.evaluate(async (origin) => {
      const { default: qbAsset } = await import(origin + 'src/lib/qb-asset.json?import')
      qbAsset.ready = false
      history.pushState({}, '', origin + 'qb')
      dispatchEvent(new PopStateEvent('popstate'))
    }, origin)
    await picture.getByText('图片尚未提供', { exact: true }).waitFor()
    await picture.evaluate(async (origin) => {
      const { default: qbAsset } = await import(origin + 'src/lib/qb-asset.json?import')
      qbAsset.ready = true
      history.pushState({}, '', origin + 'people')
      dispatchEvent(new PopStateEvent('popstate'))
    }, origin)
    await picture.getByText('图片尚未提供', { exact: true }).waitFor({ state: 'hidden' })
    await picture.evaluate((origin) => {
      history.pushState({}, '', origin + 'qb')
      dispatchEvent(new PopStateEvent('popstate'))
    }, origin)
    const qbImage = picture.getByRole('img', { name: 'QB', exact: true })
    await qbImage.waitFor()
    await picture.waitForFunction(() => { const img = document.querySelector('img[alt="QB"]'); return img?.complete && img.naturalWidth > 0 })
    for (const width of [320, 390, 768, 1280]) {
      await picture.setViewportSize({ width, height: 844 })
      const box = await qbImage.boundingBox()
      assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= 844, `QB image fits ${width}`)
      assert.ok(Math.abs(box.width / box.height - 800 / 600) < 0.02, 'QB image preserves its aspect ratio')
    }
    await picture.screenshot({ path: '/tmp/class-release-qb-image.png' })
    await images.close()
  }
  {
    const direct = await contextFor()
    const reader = await direct.newPage()
    await reader.emulateMedia({ reducedMotion: 'no-preference' })
    await visitRoute(reader, 'credits')
    await reader.evaluate(() => {
      window.__verificationShown = false
      const observer = new MutationObserver(() => {
        if (document.body.innerText.includes('正在验证访问权限')) window.__verificationShown = true
        if (document.querySelector('.guide-cover')) observer.disconnect()
      })
      observer.observe(document.body, { childList: true, subtree: true })
    })
    businessDelay = 150
    await assertCoverPull(reader)
    businessDelay = 0
    assert.equal(await reader.evaluate(() => window.__verificationShown), false, 'returning from a direct credits visit must not flash the verification screen')
    await reader.keyboard.press('Enter')
    await reader.locator('.guide-cover').waitFor({ state: 'detached' })
    await reader.locator('.guide-content').waitFor()
    // Observe the animation before the timeline replaces its URL with the default period.
    await reader.locator('#page-content').evaluate(content => {
      const observer = new MutationObserver(() => {
        const slide = content.getAnimations().find(animation => animation.id === 'page-entry')
        if (!slide) return
        observer.disconnect()
        window.__timelineEntry = slide.finished.then(() => 'finished', () => 'cancelled')
      })
      observer.observe(content, { childList: true, subtree: true })
    })
    await reader.locator('.app-sidebar-navigation a[href$="/timeline"]').click()
    await reader.waitForURL(url => url.searchParams.has('year') && url.searchParams.has('month'))
    assert.equal(await reader.evaluate(() => window.__timelineEntry), 'finished', 'normalizing the timeline period must not cancel its entry animation')
    await reader.locator('.app-sidebar-navigation a[href$="/guide"]').click()
    await reader.locator('.guide-history').waitFor()
    assert.equal(await reader.locator('.guide-cover, .poster-flight, #root[inert]').count(), 0)
    assert.equal(await reader.locator('.app-sidebar-navigation a[data-active]').innerText(), '导览')
    await reader.reload()
    await reader.locator('.guide-history').waitFor()
    assert.equal(await reader.locator('.guide-cover').count(), 0)
    await reader.locator('.app-topbar [data-slot="breadcrumb-separator"]').waitFor()
    const preview = reader.locator('.app-sidebar-navigation a[href$="/records"]')
    await preview.hover()
    await reader.waitForFunction(el => new DOMMatrix(getComputedStyle(el, '::before').transform).a === 0.08,
      await preview.elementHandle())
    assert.equal(await preview.getAttribute('data-popup-open'),null,'expanded navigation needs no hidden tooltip')
    assert.equal(await preview.evaluate(el => getComputedStyle(el, '::before').backgroundColor), 'rgb(231, 53, 22)')
    const active = reader.locator('.app-sidebar-navigation a[data-active]')
    await active.hover()
    assert.equal(await preview.evaluate(el => getComputedStyle(el, '::before').backgroundColor), 'rgb(231, 53, 22)', 'preview retracts in red')
    assert.equal(await active.evaluate(el => new DOMMatrix(getComputedStyle(el, '::before').transform).a), 1)
    assert.equal(await reader.locator('.poster-margin, .poster-marker, .poster-rules').count(), 0)
    const paper = await reader.locator('.poster-stream').elementHandle()
    const emblem = await reader.locator('.poster-emblem').elementHandle()
    assert.ok(await paper.evaluate(strip => {
      const matrix = new DOMMatrix(getComputedStyle(strip.parentElement).transform)
      const paper = strip.closest('.poster-paper').getBoundingClientRect()
      const angle = Math.atan2(-matrix.b, matrix.a) * 180 / Math.PI
      return angle >= 30 && angle <= 40 && strip.querySelector('.poster-rails') &&
        strip.clientWidth > paper.width * matrix.a - paper.height * matrix.b
    }), 'the bands extend past the projected viewport at the requested angle')
    const initialShape = await emblem.evaluate(svg => svg.querySelector('polygon').dataset.shape)
    await reader.waitForFunction(strip => {
      const style = getComputedStyle(strip)
      return parseFloat(style.translate) > 0 && new DOMMatrix(style.transform).f < 0
    }, paper)
    const before = await reader.locator('.poster-mark').evaluateAll(marks => marks.map(mark => parseFloat(getComputedStyle(mark).translate)))
    await reader.waitForFunction(before => {
      const movement = Array.from(document.querySelectorAll('.poster-mark'), (mark, i) =>
        mark.getClientRects().length ? parseFloat(getComputedStyle(mark).translate) - before[i] : 0)
      return movement.some(dx => dx < 0) && movement.some(dx => dx > 0)
    }, before)
    await reader.locator('.poster-rule').evaluate(rule => {
      window.__chapterEntries = []
      new MutationObserver(() => {
        if (!rule.dataset.chapter) return
        const draws = rule.getAnimations({ subtree: true }).filter(a => a.id === 'record-chapter-rule')
        window.__chapterEntries.push([rule.dataset.chapter, draws.length, getComputedStyle(rule, '::after').content !== 'none'])
      }).observe(rule, { attributes: true, attributeFilter: ['data-chapter'] })
    })
    await reader.locator('.guide-volume[data-volume=main]').click()
    await reader.getByRole('tab', { name: '正篇', selected: true }).waitFor()
    await reader.locator('.app-sidebar-navigation a[href$="/guide"]').click()
    await reader.locator('.guide-history').waitFor()
    await reader.locator('.app-sidebar-navigation a[href$="/records"]').click()
    await reader.getByRole('tab', { name: '全部篇章', selected: true }).waitFor()
    assert.deepEqual(await reader.evaluate(() => window.__chapterEntries), [
      ['main', 0, false], ['all', 2, true],
    ], 'only the default records entrance draws two arrows around the center mark')
    assert.ok(await emblem.evaluate((svg, before) => svg.isConnected &&
      svg.querySelector('polygon').dataset.shape !== before, initialShape), 'change the existing emblem in place')
    await reader.emulateMedia({ reducedMotion: 'reduce' })
    await reader.waitForFunction(() => {
      const motions = document.querySelector('.poster-paper').getAnimations({subtree:true})
        .filter(animation => animation.effect.getTiming().iterations === Infinity)
      return motions.length > 2 && motions.every(animation => !animation.pending && animation.playState === 'paused')
    })
    assert.ok(await paper.evaluate(async strip => {
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
      await frame()
      const positions = () => [getComputedStyle(strip).transform, getComputedStyle(strip).translate,
        ...Array.from(document.querySelectorAll('.poster-mark'), mark => getComputedStyle(mark).translate + getComputedStyle(mark).transform)]
      const before = positions()
      await frame()
      await frame()
      return strip.isConnected && positions().every((value, i) => value === before[i])
    }), 'the same paper and its shapes stay still with reduced motion')
    await direct.close()
  }
  {
    const entryContext = await contextFor({ admin: true })
    const entry = await entryContext.newPage()
    await entry.addInitScript(() => {
      window.__homeEntry = { states: [], requested: false }
      const observe = () => {
        const sample = window.__homeEntry
        if (sample.requested) return
        const stage = document.querySelector('.guide-body') ? 'guide'
          : document.querySelector('.guide-cover') ? 'logo'
            : document.body?.innerText.includes('正在打开档案') ? 'route-loading'
              : document.body?.innerText.includes('正在验证访问权限') ? 'verification'
                : ''
        if (stage && sample.states.at(-1) !== stage) sample.states.push(stage)
      }
      new MutationObserver(observe).observe(document, { childList: true, subtree: true })
    })
    authDelay = 450
    businessDelay = 450
    for (const visit of ['first', 'reload']) {
      const firstRecordRequest = visit === 'first'
        ? entry.waitForRequest((request) => request.url().includes('/class_archive_records'))
        : null
      if (visit === 'first') await entry.goto(origin)
      else await entry.reload()
      await entry.getByText('正在验证访问权限…').waitFor()
      if (firstRecordRequest) {
        await firstRecordRequest
        assert.equal(await entry.locator('.guide-cover').count(), 0, 'Logo waits for initial archive data')
        await entry.getByText('正在验证访问权限…').waitFor()
      }
      await entry.locator('.guide-cover').waitFor()
      await entry.waitForTimeout(550)
      assert.deepEqual(await entry.evaluate(() => window.__homeEntry.states), ['verification', 'logo'], `${visit} must go straight from access validation to the logo`)
      assert.equal(await entry.locator('.guide-body').count(), 0, 'guide content must not mount before entry')
      await entry.evaluate(() => { window.__homeEntry.requested = true })
      await entry.keyboard.press('Enter')
      await entry.locator('.guide-cover').waitFor({ state: 'detached' })
      await entry.locator('.guide-content').waitFor()
      assert.equal(await entry.locator('.guide-cover').count(), 0, 'logo must not restart after entry')
    }
    authDelay = 0
    businessDelay = 0
    // Enter can arrive between the first layout effect and its Strict Mode replay.
    const early = await entryContext.newPage()
    await early.addInitScript(() => {
      const observer = new MutationObserver(() => {
        const cover = document.querySelector('.guide-cover')
        if (!cover) return
        observer.disconnect()
        cover.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      })
      observer.observe(document, { childList: true, subtree: true })
    })
    await early.goto(origin)
    await early.locator('.guide-body:focus').waitFor()
    assert.equal(await early.locator('.guide-cover, #root[inert]').count(), 0, 'immediate entry releases the cover and its focus lock')
    await entryContext.close()
    const firstAccessContext = await contextFor({ authenticated: false })
    const firstAccess = await firstAccessContext.newPage()
    await firstAccess.goto(origin)
    await firstAccess.getByLabel('邀请码', { exact: true }).fill('CR-TEST-TEST-TEST')
    await firstAccess.getByRole('button', { name: '进入档案' }).click()
    await firstAccess.locator('.guide-cover').waitFor()
    assert.equal(await firstAccess.locator('.guide-body').count(), 0, 'a new grant opens at the logo')
    await firstAccess.getByRole('button', { name: '向下滚动查看内容' }).click()
    await firstAccess.locator('.guide-content').waitFor()
    await firstAccessContext.close()
    console.log('Home entry passed: new grant, slow validation, slow data, cached reload and no pre-entry guide mount.')
  }
  {
    const originals = records.map(record => ({ ...record }))
    const beforeStars = starRequests
    for (const hasHistory of [true, false]) {
      const homeContext = await contextFor({ admin: true })
      const home = await homeContext.newPage()
      const { today, other, month, day } = await home.evaluate(() => {
        const now = new Date()
        const month = String(now.getMonth() + 1).padStart(2, '0')
        const day = String(now.getDate()).padStart(2, '0')
        return { today: `2025-${month}-${day}`, other: `2025-${month}-${day === '01' ? '02' : '01'}`, month, day }
      })
      records[0].record_date = other
      records[1].record_date = hasHistory ? today : other
      records[1].content = '历史摘录 [[red:标记文字]] 傻逼 [[quote:home|摘录名言]] [[latex:x^2]] [[hide:保留遮挡]]'
      records[2].record_date = today
      await home.goto(origin)
      const setting = home.getByRole('switch', { name: '隐藏所有记录中的脏话' })
      const logo = home.locator('[data-guide-logo]')
      await logo.waitFor()
      assert.equal(await logo.getByRole('img', { name: '编日史' }).count(), 1)
      assert.ok(await logo.locator('svg path').count() >= 3)
      assert.deepEqual(await home.locator('.guide-cover .poster-gate').evaluateAll(links =>
        links.map(link => [link.innerText.trim(), new URL(link.href).search])),
      [['正篇', '?chapter=main'], ['续篇', '?chapter=continuation']])
      assert.equal(await home.locator('.guide-cover img').count(), 0)
      assert.equal(await home.locator('.guide-body').count(), 0, 'the logo phase has no guide body')
      await home.keyboard.press('Enter')
      await home.locator('.guide-cover').waitFor({ state: 'detached' })
      await home.waitForLoadState('networkidle')
      await home.waitForTimeout(300)
      const excerpt = home.locator('.guide-history-excerpt')
      await excerpt.waitFor()
      assert.equal(await home.locator('.app-sidebar-navigation [aria-current="page"]').innerText(), '导览')
      for (const volume of await home.locator('.guide-volume').all()) {
        const colors = () => volume.evaluate(el => [getComputedStyle(el).backgroundColor, getComputedStyle(el).color])
        const initial = await colors()
        await volume.hover()
        await volume.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)))
        assert.deepEqual(await colors(), initial, 'hover preserves the dark field and paper lettering')
      }
      if (hasHistory) {
        await excerpt.locator('.record-latex .katex-html').waitFor()
        assert.ok((await excerpt.innerText()).startsWith('历史摘录 标记文字 *** 摘录名言'))
        assert.ok(!(await excerpt.textContent()).includes('保留遮挡'))
        assert.equal(await excerpt.locator('a,button').count(),0)
      } else {
        assert.equal(await home.getByText('今日留白', { exact: true }).count(), 1)
        assert.equal(await excerpt.innerText(), '今天的篇章，留给正在发生的故事。')
        assert.equal(await home.locator('.guide-history [data-guide-panel="static"]').count(), 1, 'empty-date panel is reading content, not a button')
      }
      assert.equal(await home.locator('.guide-history').count(), 1, 'the date panel remains present without a matching record')
      assert.deepEqual(await home.getByRole('navigation', {name: '篇章入口'}).getByRole('link').evaluateAll(
        links => links.map(link => [
          new URL(link.href).search,
          link.getAttribute('aria-label'),
          link.innerText.trim().replace(/\s+/g, ' '),
        ]),
      ), [['?chapter=main','正篇 · 2 条','正篇 2 条'],['?chapter=continuation','续篇 · 待续','续篇 待续']], 'chapter counts only include authorized main records')
      assert.equal(await home.locator('.guide-home a').count(), Number(hasHistory) + 2, 'archive links and eligible history navigation')
      for (const preset of ['paper', 'midnight']) {
        await home.evaluate(theme => {
          localStorage.setItem('classRecord:appearance:v1', JSON.stringify({ theme, background: 'mountain' }))
        }, preset)
        for (const width of [320, 390, 768, 1024, 1920]) {
          await home.setViewportSize({ width, height: 900 })
          await home.reload()
          await home.locator('.guide-cover').waitFor()
          assert.equal(await home.locator('.guide-body').count(), 0)
          assert.equal(await home.evaluate(() => document.documentElement.classList.contains('dark')), false, 'legacy appearances cannot override the fixed paper palette')
          const cover = await home.locator('.guide-cover').boundingBox()
          const brand = await logo.boundingBox()
          const hint = await home.locator('.guide-scroll-hint').boundingBox()
          const masthead = await home.locator('.guide-masthead').boundingBox()
          assert.ok(cover.y === 0 && cover.height >= 899, 'opaque cover fills the viewport')
          assert.equal(masthead.width, width)
          assert.ok(brand.y > 50 && Math.abs(brand.x + brand.width / 2 - width / 2) < 1)
          assert.ok(brand.x >= 0 && brand.x + brand.width <= width, 'the wordmark fits the viewport')
          assert.ok(hint.height >= 44 && hint.y > brand.y + brand.height && hint.y + hint.height < 880)
          const controls = await home.locator('.poster-tools a, .poster-tools button, .poster-gate').evaluateAll(items =>
            items.map(item => {
              const { width, height, x, y } = item.getBoundingClientRect()
              return width >= 44 && height >= 44 && item.contains(document.elementFromPoint(x + width / 2, y + height / 2))
            }))
          assert.deepEqual(controls, [true,true,true,true], 'each poster entry has a reachable touch target')
          const [searchWidth, menuWidth] = await home.locator('.poster-tools svg').evaluateAll(icons =>
            icons.map(icon => icon.getBoundingClientRect().width))
          assert.ok(menuWidth >= searchWidth && menuWidth <= searchWidth * 1.15,
            'the directory icon stays optically balanced with search at each cover size')
          assert.equal(await home.locator('#root').evaluate(e => e.inert), true, 'covered content cannot receive focus')
          assert.equal(await home.locator('.guide-masthead').evaluate(e => getComputedStyle(e).animationName), 'none')
          if (width === 390 || width === 1920) await home.screenshot({ path: `/tmp/class-curtain-${hasHistory}-${preset}-${width}.png` })
          await home.mouse.move(width / 2, 500)
          await home.mouse.wheel(0, 8)
          assert.equal(await home.locator('.guide-cover').count(), 1, 'small trackpad jitter cannot dismiss the cover')
          const reducedExit = await home.locator('.guide-cover').evaluate(element => {
            element.dispatchEvent(new WheelEvent('wheel', { deltaY: 72, cancelable: true }))
            const animation = element.getAnimations().find(item => item.id === 'guide-cover-exit')
            animation.pause()
            animation.currentTime = 120
            const opacity = Number(getComputedStyle(element).opacity)
            animation.play()
            return { opacity, duration: animation.effect.getTiming().duration }
          })
          assert.equal(reducedExit.duration, 240)
          assert.ok(reducedExit.opacity > 0 && reducedExit.opacity < 1, 'reduced motion fades instead of removing the logo instantly')
          await home.locator('.guide-cover').waitFor({ state: 'detached' })
          assert.equal(await home.locator('#root').evaluate(e => e.inert), false)
          assert.equal(await home.evaluate(() => document.documentElement.style.overflow), '')
          await home.mouse.wheel(0, 160)
          assert.equal(await home.evaluate(() => window.scrollY), 0, 'default guide fits without vertical scrolling')
          const gutter = await home.evaluate(() => {
            const root = getComputedStyle(document.documentElement)
            return [root.scrollbarGutter, root.scrollbarWidth, root.scrollbarColor]
          })
          assert.deepEqual(gutter.slice(0,2), ['stable','thin'], 'guide keeps the reading layout width')
          if (gutter[2]) assert.equal(gutter[2], 'rgba(0, 0, 0, 0) rgba(0, 0, 0, 0)', 'the guide scrollbar remains invisible')
          assert.ok((await home.locator('.guide-content').boundingBox()).width <= 896)
          assert.equal(await home.locator('.guide-volume img').count(), 0)
          const [firstVolume, nextVolume] = await home.locator('.guide-volume').evaluateAll(links =>
            links.map(link => link.getBoundingClientRect().toJSON()))
          assert.ok(Math.abs(firstVolume.width - nextVolume.width) < 1 && firstVolume.height === nextVolume.height)
          assert.ok(firstVolume.right <= nextVolume.left || firstVolume.bottom <= nextVolume.top)
          assert.ok(firstVolume.height >= 88 && nextVolume.bottom < (await home.locator('.guide-history').boundingBox()).y)
          await home.mouse.wheel(0, -1200)
          await home.keyboard.press('Home')
          await home.evaluate(() => window.scrollTo(0, 0))
          assert.equal(await home.locator('.guide-cover').count(), 0, 'reverse scrolling and Home cannot restore the cover')
          assert.equal(await home.locator('.guide-home').evaluate(e => e.scrollWidth <= e.clientWidth + 1), true)
          assert.equal(await home.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
          const settingBounds = await home.locator('.guide-setting').boundingBox()
          assert.ok(settingBounds.height >= 44 && settingBounds.x >= 0 && settingBounds.x + settingBounds.width <= width)
          if (width === 390 || width === 1920) await home.screenshot({ path: `/tmp/class-curtain-content-${hasHistory}-${preset}-${width}.png` })
        }
      }
      for (const viewport of [{ width: 1280, height: 600 }, { width: 1366, height: 768 }, { width: 1440, height: 900 }, { width: 1536, height: 864 }, { width: 1024, height: 600 }]) {
        await home.setViewportSize(viewport)
        await home.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
        await home.evaluate(() => window.scrollTo(0, 0))
        const fit = await home.evaluate(() => ({ height: document.documentElement.scrollHeight, viewport: innerHeight, width: document.documentElement.scrollWidth, viewportWidth: innerWidth }))
        assert.ok(fit.height <= fit.viewport + 1, `desktop content fits one screen: ${JSON.stringify({ viewport, fit })}`)
        assert.ok(fit.width <= fit.viewportWidth)
        const privacy = await home.locator('.guide-privacy').boundingBox()
        assert.ok(privacy.y + privacy.height <= viewport.height, 'privacy footer stays visible')
        assert.ok(privacy.y + privacy.height > viewport.height * 0.75, 'guide sections use the available screen height')
        if (viewport.width === 1366) {
          const history = await home.locator('.guide-history').boundingBox()
          const setting = await home.locator('.guide-setting').boundingBox()
          const random = await home.locator('.guide-random').boundingBox()
          assert.ok(Math.abs(history.y - setting.y) <= 1, 'date and setting panels share a top edge')
          assert.ok(Math.abs(history.y + history.height - random.y - random.height) <= 1, 'date and random panels share a bottom edge')
          assert.ok(random.y - setting.y - setting.height >= 14 && random.y - setting.y - setting.height <= 25, 'right-side panel gap stays balanced')
          await home.screenshot({ path: `/tmp/class-guide-roomy-${hasHistory}.png` })
        }
      }
      for (const viewport of [{ width: 844, height: 390 }, { width: 667, height: 320 }, { width: 390, height: 667 }]) {
        await home.setViewportSize(viewport)
        await home.reload()
        await home.locator('.guide-cover').waitFor()
        const hint = await home.locator('.guide-scroll-hint').boundingBox()
        const brand = await logo.boundingBox()
        assert.ok(hint.y > brand.y + brand.height)
        assert.ok(hint.y + hint.height <= viewport.height - 16)
        await home.keyboard.press('Tab')
        await home.getByRole('button', { name: '向下滚动查看内容' }).press('Enter')
        await home.locator('.guide-cover').waitFor({ state: 'detached' })
        if (await home.evaluate(() => document.documentElement.scrollHeight > innerHeight)) {
          await home.keyboard.press('PageDown')
          await home.waitForFunction(() => window.scrollY > 0)
        }
      }
      await home.setViewportSize({ width: 1920, height: 900 })
      await home.emulateMedia({ reducedMotion: 'no-preference' })
      await home.reload()
      await home.locator('.guide-cover').waitFor()
      const triggerBox = await home.locator('.poster-tools button').evaluate(el => el.getBoundingClientRect().toJSON())
      await home.keyboard.press('Control+b')
      await home.waitForFunction(() => {
        const panel = document.querySelector('.poster-directory:not([data-starting-style])')
        return panel && !panel.getAnimations().length
      })
      const closeBox = await home.locator('.poster-directory [data-slot="sheet-close"]').evaluate(el => el.getBoundingClientRect().toJSON())
      for (const key of ['x','y','width','height']) assert.ok(Math.abs(triggerBox[key]-closeBox[key]) < 1,
        'the cover menu and close buttons must share a target: ' + JSON.stringify({triggerBox, closeBox}))
      assert.equal(await home.locator('.poster-directory a[href$="/guide"]').innerText(), '导览')
      await home.keyboard.press('Escape')
      await home.locator('.poster-directory').waitFor({ state: 'detached' })
      assert.equal(await home.locator('[data-slot="sidebar"]').getAttribute('data-state'), 'expanded', 'the directory shortcut leaves the underlying sidebar unchanged')
      for (const chapter of ['main', 'continuation']) {
        const gate = home.locator(`.guide-cover .poster-gate[data-chapter="${chapter}"]`)
        await gate.hover()
        assert.equal(await gate.locator('.poster-caption').evaluate(el => getComputedStyle(el).textDecorationLine), 'underline')
        const direction = chapter === 'main' ? 1 : -1
        const tip = chapter === 'main' ? 'right' : 'left'
        const heading = await gate.locator('.ink-arrow').evaluate(el => {
          const matrix = new DOMMatrix(getComputedStyle(el).transform)
          return [Math.sign(matrix.a), Math.sign(matrix.b)]
        })
        assert.deepEqual(heading, [direction, -1], 'each gate points up toward the center')
        await home.evaluate(() => {
          window.posterFrames = []
          const track = () => {
            const tip = document.querySelector('.poster-flight > .ink-arrow')
            if (tip) {
              const copy = document.querySelector('.poster-flight .poster-sheet > .ink-arrow')
              const axis = tip.getBoundingClientRect()
              window.posterFrames.push({
                width: axis.width, left: axis.left, right: axis.right, top: axis.top,
                direction: Math.sign(new DOMMatrix(getComputedStyle(tip).transform).a),
                joined: copy?.style.transform === tip.style.transform && copy?.style.width === tip.style.width,
              })
            } else if (window.posterFrames.length) return
            requestAnimationFrame(track)
          }
          requestAnimationFrame(track)
        })
        await gate.click()
        await home.waitForURL(`**/records?chapter=${chapter}`)
        await home.waitForFunction(() => document.querySelector('.poster-rule') && !document.querySelector('.guide-cover, .poster-flight'))
        const frames = await home.evaluate(() => window.posterFrames)
        const line = await home.locator('.poster-rule').evaluate(el => el.getBoundingClientRect().toJSON())
        assert.ok(frames.length >= 3 && frames.every(frame => frame.joined), 'the contrasting halves of the arrow follow one axis')
        assert.ok(frames.every((frame, i) => !i || frame.width >= frames[i-1].width - 1), 'the arrow draws its rule continuously')
        assert.ok(frames[0].top > line.top && Math.abs(frames.at(-1).top - line.top) < 1)
        assert.ok(frames.every(frame => frame.direction === direction), 'the arrow keeps its horizontal heading during flight')
        assert.ok((frames.at(-1)[tip] - frames[0][tip]) * direction > 0)
        assert.ok(Math.abs(frames.at(-1)[tip] - line[tip]) < 12 && frames.at(-1).width > line.width * 0.97)
        assert.equal(await home.locator('.poster-rule').evaluate(el => Math.sign(new DOMMatrix(getComputedStyle(el).transform).a)), direction)
        assert.equal(await home.locator('.guide-cover, #root[inert]').count(), 0)
        if (chapter === 'main' && hasHistory) await assertChapterRules(home)
        await assertCoverPull(home)
      }
      await home.mouse.move(960, 500)
      // Hold the first real exit before the round trips for the two inertia events.
      await home.locator('.guide-cover').evaluate(cover => {
        cover.addEventListener('wheel', () => {
          cover.getAnimations().find(item => item.id === 'guide-cover-exit')?.pause()
        }, { once: true })
      })
      await home.mouse.wheel(0, 80)
      await home.waitForFunction(() => {
        const cover = document.querySelector('.guide-cover')
        return cover?.dataset.state === 'leaving' &&
          cover.getAnimations().some(item => item.id === 'guide-cover-exit' && item.playState === 'paused')
      })
      await home.mouse.wheel(0, 600)
      await home.mouse.wheel(0, -300)
      const exitState = await home.locator('.guide-cover').evaluate(element => {
        const exits = element.getAnimations().filter(item => item.id === 'guide-cover-exit')
        const [animation] = exits
        const duration = animation.effect.getTiming().duration
        const samples = [0.2, 0.5, 0.85].map(progress => {
          animation.currentTime = duration * progress
          return element.getBoundingClientRect().y
        })
        animation.play()
        return { count: exits.length, samples, duration }
      })
      assert.equal(exitState.count, 1, 'inertia cannot start a second exit animation')
      assert.equal(exitState.duration, 440)
      assert.ok(exitState.samples.every((y,i) => y < 0 && y > -900 && (!i || y < exitState.samples[i-1])), 'one upward slide reveals the guide')
      await home.locator('.guide-cover').waitFor({ state: 'detached' })
      await assertCoverPull(home)
      await home.keyboard.press('Enter')
      await home.locator('.guide-cover').waitFor({ state: 'detached' })
      await home.emulateMedia({ reducedMotion: 'reduce' })
      await setting.focus()
      assert.notEqual(await home.locator('.guide-setting').evaluate(element => getComputedStyle(element).boxShadow), 'none', 'setting focus remains visible across the full row')
      const switchThumb = setting.locator('[data-slot="switch-thumb"]')
      const checkedTranslate = await switchThumb.evaluate(e => getComputedStyle(e).translate)
      await home.keyboard.press('Space')
      assert.equal(await setting.getAttribute('aria-checked'), 'false')
      await home.waitForFunction(previous => getComputedStyle(document.querySelector('.guide-setting [data-slot="switch-thumb"]')).translate !== previous, checkedTranslate)
      await home.getByText('已关闭', { exact: true }).waitFor()
      if (hasHistory) assert.match(await excerpt.innerText(), /傻逼/)
      await home.reload()
      await home.locator('.guide-cover').waitFor()
      await home.keyboard.press('PageDown')
      await home.locator('.guide-cover').waitFor({ state: 'detached' })
      await setting.waitFor()
      assert.equal(await setting.getAttribute('aria-checked'), 'false', 'preference persists across reload')
      await home.locator('.guide-setting .guide-action-description').click()
      assert.equal(await setting.getAttribute('aria-checked'), 'true', 'clicking the full label toggles exactly once')
      if (hasHistory) {
        await excerpt.waitFor()
        assert.doesNotMatch(await excerpt.innerText(), /傻逼/)
        const history = home.getByRole('link', { name: '历史上的今天' })
        assert.equal(await history.evaluate(link => link.href), new URL(`records?month=${month}&day=${day}`, origin).href)
        await history.click()
        await home.waitForURL(`**/records?month=${month}&day=${day}`)
        await home.locator('#record-r2').waitFor()
      }
      await home.goto(origin)
      await home.locator('.guide-cover').waitFor()
      await home.keyboard.press('Enter')
      await home.locator('.guide-cover').waitFor({ state: 'detached' })
      await home.getByRole('button', { name: '随机记录' }).click()
      await home.waitForURL('**/records*')
      await home.locator('#record-r1, #record-r2').first().waitFor()
      await homeContext.close()
    }
    {
      const historyContext = await contextFor({ admin: true })
      await historyContext.addInitScript(() => {
        if (location.protocol !== 'http:' || location.hostname !== '127.0.0.1') return
        window.__homeDraw = Number(sessionStorage.getItem('__homeDraw') ?? '0.01')
        Math.random = () => window.__homeDraw
      })
      const historyPage = await historyContext.newPage()
      const today = await historyPage.evaluate(() => {
        const now = new Date()
        return `2025-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
      })
      const firstExcerpt = `第一条历史 ${'中文内容'.repeat(40)} ${'LongEnglishContent'.repeat(20)} ${'1234567890'.repeat(20)}`
      const secondExcerpt = `第二条历史 ${'混合内容ABC123'.repeat(40)}`
      records[0].record_date = today
      records[0].content = firstExcerpt
      records[1].record_date = today
      records[1].content = secondExcerpt
      records[2].record_date = today
      records[2].content = '隐藏记录绝不展示'
      await historyPage.goto(origin)
      await historyPage.locator('.guide-cover').waitFor()
      await historyPage.keyboard.press('Enter')
      await historyPage.locator('.guide-cover').waitFor({ state: 'detached' })
      const historyExcerpt = historyPage.locator('.guide-history-excerpt')
      await historyExcerpt.waitFor()
      assert.equal(await historyExcerpt.innerText(), secondExcerpt, 'the first eligible record can be drawn')
      for (const width of [320, 390, 1280]) {
        await historyPage.setViewportSize({ width, height: 900 })
        const clipping = await historyExcerpt.evaluate(element => {
          const style = getComputedStyle(element)
          return {
            lineClamp: style.webkitLineClamp,
            overflow: style.overflow,
            clipped: element.scrollHeight > element.clientHeight,
            widthContained: element.scrollWidth <= element.clientWidth,
            height: element.getBoundingClientRect().height,
            lineHeight: Number.parseFloat(style.lineHeight),
            pageOverflow: document.documentElement.scrollWidth > innerWidth,
          }
        })
        assert.equal(clipping.lineClamp, '2')
        assert.equal(clipping.overflow, 'hidden')
        assert.equal(clipping.clipped, true, `${width}px long mixed excerpt must be truncated`)
        assert.ok(clipping.widthContained && Math.abs(clipping.height - 2 * clipping.lineHeight) <= 1,
          `${width}px excerpt reserves two lines with no horizontal overflow`)
        assert.equal(clipping.pageOverflow, false, `${width}px excerpt does not expand the page`)
        assert.equal(await historyExcerpt.innerText(), secondExcerpt, 'resizing does not reroll the history record')
      }
      await historyPage.getByRole('switch', { name: '隐藏所有记录中的脏话' }).click()
      assert.equal(await historyExcerpt.innerText(), secondExcerpt, 'preference updates do not reroll the history record')
      await historyPage.emulateMedia({ reducedMotion: 'no-preference' })
      const tip = historyPage.locator('.guide-tip-text')
      const firstTip = await tip.innerText()
      const tipBounds = await historyPage.locator('.guide-tip').boundingBox()
      await historyPage.waitForFunction(() => document.querySelector('.guide-tip-text')?.dataset.switching === 'true', undefined, { polling: 'raf', timeout: 8000 })
      assert.equal(await tip.innerText(), firstTip, 'old tip remains while it fades out')
      await historyPage.waitForTimeout(50)
      const fading = await tip.evaluate(element => ({ opacity: Number(getComputedStyle(element).opacity), transform: getComputedStyle(element).transform }))
      assert.ok(fading.opacity < 1 && fading.opacity > 0, 'the old tip fades out continuously')
      assert.notEqual(fading.transform, 'none', 'the old tip moves slightly during the fade')
      await historyPage.waitForFunction(previous => {
        const element = document.querySelector('.guide-tip-text')
        return element?.dataset.switching !== 'true' && element?.textContent !== previous
      }, firstTip)
      await historyPage.waitForFunction(() => Number(getComputedStyle(document.querySelector('.guide-tip-text')).opacity) === 1)
      assert.equal(await historyPage.locator('.guide-tip-text').count(), 1, 'tip transitions use one text node')
      const nextBounds = await historyPage.locator('.guide-tip').boundingBox()
      assert.ok(Math.abs(nextBounds.height - tipBounds.height) <= 1 && Math.abs(nextBounds.y - tipBounds.y) <= 1, 'tip switching keeps the module position and height')
      assert.equal(await historyExcerpt.innerText(), secondExcerpt, 'automatic tip changes do not reroll history')
      await historyPage.evaluate(() => { sessionStorage.setItem('__homeDraw', '0.99') })
      await historyPage.getByRole('link', { name: '历史上的今天' }).click()
      await historyPage.waitForURL('**/records?month=*')
      await historyPage.locator('#record-r2').waitFor()
      await historyPage.goto(origin)
      await historyPage.locator('.guide-cover').waitFor()
      await historyPage.keyboard.press('Enter')
      await historyPage.locator('.guide-cover').waitFor({ state: 'detached' })
      assert.equal(await historyExcerpt.innerText(), firstExcerpt, 're-entering the guide draws another eligible record')
      assert.notEqual(await historyExcerpt.innerText(), records[2].content, 'hidden records never enter the draw')
      await historyContext.close()
    }
    if (engine === chromium) {
      const touchContext = await contextFor({ admin: true, mobile: true })
      const touchPage = await touchContext.newPage()
      await touchPage.goto(origin)
      await touchPage.locator('.guide-cover').waitFor()
      const input = await touchContext.newCDPSession(touchPage)
      const touch = (type, y) => input.send('Input.dispatchTouchEvent', {
        type, touchPoints: y === undefined ? [] : [{ x: 195, y }],
      })
      await touch('touchStart', 550)
      await touch('touchMove', 515)
      assert.equal(await touchPage.locator('.guide-cover').count(), 1, 'short touch motion is below the threshold')
      await touch('touchMove', 460)
      await touch('touchEnd')
      await touchPage.locator('.guide-cover').waitFor({ state: 'detached' })
      await touch('touchStart', 250)
      await touch('touchMove', 550)
      await touch('touchEnd')
      assert.equal(await touchPage.locator('.guide-cover').count(), 0, 'touch pullback cannot reopen the cover')
      assert.equal(await touchPage.locator('#root').evaluate(e => e.inert), false)
      await touchPage.emulateMedia({ reducedMotion: 'no-preference' })
      await touchPage.reload()
      await touchPage.locator('.guide-cover').waitFor()
      const mobileLogoStart = await touchPage.locator('.guide-masthead').boundingBox()
      await touch('touchStart', 550)
      await touch('touchMove', 460)
      await touch('touchEnd')
      await touchPage.waitForFunction(() => document.querySelector('.guide-masthead')?.getBoundingClientRect().top < 0)
      const mobileLogoExit = await touchPage.locator('.guide-masthead').evaluate(element => ({
        opacity: Number(getComputedStyle(element).opacity),
        y: element.getBoundingClientRect().y,
      }))
      assert.ok(mobileLogoExit.opacity === 1 && mobileLogoExit.y < mobileLogoStart.y, 'the mobile poster slides away as one opaque plane')
      await touchPage.locator('.guide-cover').waitFor({ state: 'detached' })
      await touchPage.reload()
      await touchPage.locator('.guide-cover').waitFor()
      await touchPage.evaluate(url => {
        history.pushState({}, '', url)
        window.dispatchEvent(new PopStateEvent('popstate'))
      }, new URL('records', origin).href)
      await touchPage.locator('.guide-cover').waitFor({ state: 'detached' })
      assert.equal(await touchPage.locator('#root').evaluate(e => e.inert), false, 'route unmount clears inert')
      assert.equal(await touchPage.evaluate(() => document.documentElement.style.overflow), '', 'route unmount clears the scroll lock')
      assert.notEqual(await touchPage.evaluate(() => getComputedStyle(document.documentElement).scrollbarColor), 'rgba(0, 0, 0, 0) rgba(0, 0, 0, 0)', 'guide scrollbar styling does not leak to other routes')
      await touchPage.getByRole('button', { name: '切换侧栏' }).click()
      await touchPage.locator('[data-mobile=true] [data-cover-return]').click()
      await touchPage.locator('.guide-cover').waitFor()
      await touchPage.locator('[data-mobile=true]').waitFor({ state: 'hidden' })
      await touchPage.getByRole('button', { name: '向下滚动查看内容' }).click()
      await touchPage.locator('.guide-cover').waitFor({ state: 'detached' })
      assert.equal(await touchPage.evaluate(() => document.documentElement.style.overflow), '', 'a sidebar return releases both scroll locks')
      await touchContext.close()
    }
    records.forEach((record, index) => Object.assign(record, originals[index]))
    assert.equal(starRequests, beforeStars, 'home no longer loads project statistics')
    console.log('Home passed: conditional history, hidden records, filtered preview, responsive presence/absence, keyboard setting, persistence and date navigation.')
  }
  {
    // Background version polls from earlier pages are outside this cache fixture.
    const cacheEvents = []
    const cacheContext = await contextFor({ contextEvents: cacheEvents })
    const cachedPage = await cacheContext.newPage()
    await cachedPage.addInitScript(() => {
      window.__performance = { shifts: 0, longTasks: [], lcp: 0 }
      for (const type of ['layout-shift', 'longtask', 'largest-contentful-paint']) {
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            if (type === 'layout-shift' && !entry.hadRecentInput) window.__performance.shifts += entry.value
            if (type === 'longtask') window.__performance.longTasks.push(entry.duration)
            if (type === 'largest-contentful-paint') window.__performance.lcp = entry.startTime
          }
        }).observe({ type, buffered: true })
      }
    })
    const originalContent = records[0].content
    records[0].content += '离屏插图前的长段落。'.repeat(700) + ' [[illu:offscreen-proof.jpg]]'
    const since = cacheEvents.length
    versionDelay = 300
    await cachedPage.goto(origin + 'records')
    await waitCards(cachedPage, 4)
    const offscreen = cachedPage.locator('#record-r1 .record-media-image--measured')
    await offscreen.waitFor()
    assert.ok(await offscreen.evaluate(element =>
      element.getBoundingClientRect().top > innerHeight + 250 && element.style.getPropertyValue('--record-media-ratio') === '0.5',
    ), 'the protected manifest supplies a 300×600 ratio outside the preload margin')
    assert.equal(await offscreen.locator('img').count(), 0)
    const cold = cacheEvents.slice(since)
    const business = (events) => events.filter((e) => /\/class_|get_class_paper_members/.test(e.path))
    const versions = (events) => events.filter((e) => e.path.endsWith('get_class_data_version'))
    assert.equal(versions(cold).length, 1, 'cold concurrent readers share one initial version check')
    assert.equal(cold.some((e) => e.asset?.includes('offscreen-proof')), false, 'known dimensions must avoid offscreen image downloads')
    assert.ok(cold.some((e) => e.asset?.endsWith('record-media-dimensions.txt') && e.path.endsWith('/archive-media')), 'record data loads the protected dimensions manifest through Edge')
    assert.equal(new Set(business(cold).map((e) => e.path)).size, business(cold).length, 'cold business loads are deduplicated')
    const grant = await cachedPage.evaluate(() => JSON.parse(localStorage.getItem('classRecord:inviteAccess')))
    const warmStart = cacheEvents.length
    await cachedPage.reload()
    await waitCards(cachedPage, 4)
    const warm = cacheEvents.slice(warmStart)
    assert.equal(versions(warm).length, 1, 'full reload checks the version once')
    assert.equal(business(warm).length, 0, 'unchanged reload uses cached business data exclusively')
    // Persistence writes are asynchronous; verify they have landed before simulating a reopened tab.
    // waitForFunction tests the Promise itself for truthiness, so await each read here.
    const isPersisted = () => cachedPage.evaluate(async () => {
      const prefix = 'classRecord:dataCache:v7:'
      const keys = Object.keys(sessionStorage).filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length))
      if (!keys.length) return false
      const access = JSON.parse(localStorage.getItem('classRecord:inviteAccess'))
      const scope = `v7:access-${access.authorizedAt}:`
      const required = ['archive-records-v2:false:false', 'page-messages', 'archive-supplements', 'record-page-positions:false'].map((key) => scope + key)
      const database = await new Promise((resolve) => {
        const request = indexedDB.open('classRecord-data-cache-v2', 1)
        request.onsuccess = () => resolve(request.result)
        request.onerror = request.onblocked = () => resolve(null)
      })
      if (!database) return false
      const stored = await new Promise((resolve) => {
        const request = database.transaction('entries', 'readonly').objectStore('entries').getAll()
        request.onsuccess = () => resolve(new Map(request.result.map((entry) => [entry.key, entry])))
        request.onerror = () => resolve(new Map())
      })
      database.close()
      return required.every((key) => stored.has(key)) && keys.every((key) => {
        const session = JSON.parse(sessionStorage.getItem(prefix + key))
        const entry = stored.get(key)
        return entry && entry.time === session.time && entry.version === session.version
      })
    })
    const deadline = Date.now() + 15000
    while (!(await isPersisted())) {
      assert.ok(Date.now() < deadline, 'IndexedDB and the session must agree before reopening')
      await cachedPage.evaluate(() => new Promise(requestAnimationFrame))
    }
    const reopenWithoutSession = async () => {
      const reopenedPage = await cacheContext.newPage()
      await reopenedPage.addInitScript(() => {
        window.__initialCacheKeys = Object.keys(sessionStorage).filter((key) => key.startsWith('classRecord:dataCache:v7:'))
      })
      const reopenedStart = cacheEvents.length
      await reopenedPage.goto(origin + 'records')
      await waitCards(reopenedPage, 4)
      assert.deepEqual(await reopenedPage.evaluate(() => window.__initialCacheKeys), [], 'reopened page starts without session cache')
      const reopenedBusiness = business(cacheEvents.slice(reopenedStart))
      await reopenedPage.close()
      return reopenedBusiness
    }
    const reopenedBusiness = await reopenWithoutSession()
    if (reopenedBusiness.length) {
      const retryBusiness = await reopenWithoutSession()
      assert.equal(retryBusiness.length, 0, `reopened site must reuse IndexedDB after a transient read failure: ${JSON.stringify({ reopenedBusiness, retryBusiness })}`)
    }
    for (const failures of [1, 2]) {
      const faultPage = await cacheContext.newPage()
      await faultPage.addInitScript((failures) => {
        const remaining = new Map(['archive-supplements', 'record-page-positions:false'].map((key) => [key, failures]))
        window.__cacheReadFailures = 0
        const get = IDBObjectStore.prototype.get
        IDBObjectStore.prototype.get = function (key) {
          const request = get.call(this, key)
          const resource = typeof key === 'string' && [...remaining.keys()].find((resource) => key.endsWith(`:${resource}`))
          if (resource && remaining.get(resource) > 0) {
            remaining.set(resource, remaining.get(resource) - 1)
            window.__cacheReadFailures++
            this.transaction.abort()
          }
          return request
        }
      }, failures)
      const faultStart = cacheEvents.length
      await faultPage.goto(origin + 'records')
      await waitCards(faultPage, 4)
      assert.equal(await faultPage.evaluate(() => window.__cacheReadFailures), failures * 2, 'the fixture aborts the actual supplement and order reads')
      const fallbackBusiness = business(cacheEvents.slice(faultStart))
      assert.deepEqual(fallbackBusiness.map((event) => event.path).sort(), failures === 1 ? [] : ['/rest/v1/class_archive_supplements', '/rest/v1/rpc/get_class_paper_members'], 'a single read failure retries cached data; exhausted reads fetch each affected resource once')
      if (failures === 2) {
        assert.equal(await faultPage.evaluate(async () => {
          const request = indexedDB.open('classRecord-data-cache-v2', 1)
          const database = await new Promise((resolve) => { request.onsuccess = () => resolve(request.result) })
          try {
            const read = database.transaction('entries', 'readonly').objectStore('entries').getAll()
            const entries = await new Promise((resolve) => { read.onsuccess = () => resolve(read.result) })
            const prefix = 'classRecord:dataCache:v7:'
            return ['archive-supplements', 'record-page-positions:false'].every((resource) => {
              const entry = entries.find((entry) => entry.key.endsWith(`:${resource}`))
              const session = entry && JSON.parse(sessionStorage.getItem(prefix + entry.key) || 'null')
              return session && session.time === entry.time && JSON.stringify(session.data) === JSON.stringify(entry.data)
            })
          } finally { database.close() }
        }), true, 'successful network fallbacks commit the recovered entries before the loaded page closes')
      }
      await faultPage.close()
      assert.deepEqual(await reopenWithoutSession(), [], 'reopening after a transient read failure reuses persisted business data')
    }
    businessVersion = '2'
    records[0].content += ' 再次进入前已更新'
    const updatedStart = cacheEvents.length
    await cachedPage.reload()
    await cachedPage.getByText('再次进入前已更新', { exact: false }).waitFor()
    const updated = cacheEvents.slice(updatedStart)
    assert.equal(versions(updated).length, 1)
    assert.equal(business(updated).length, business(cold).length, 'new revision loads each resource once, without an old-data first pass')
    versionDelay = 0
    versionFailure = true
    const failedStart = cacheEvents.length
    await cachedPage.reload()
    await cachedPage.getByText('再次进入前已更新', { exact: false }).waitFor()
    assert.equal(business(cacheEvents.slice(failedStart)).length, 0, 'version outage keeps valid cached content usable')
    const after = await cachedPage.evaluate(() => JSON.parse(localStorage.getItem('classRecord:inviteAccess')))
    assert.equal(after.token, grant.token)
    assert.equal(after.authorizedAt, grant.authorizedAt)
    const metrics = await cachedPage.evaluate(() => ({ ...window.__performance, resources: performance.getEntriesByType('resource').length }))
    console.log('Cache entry performance:', JSON.stringify({ coldBusinessReads: business(cold).length, warmBusinessReads: business(warm).length, versionChecksPerEntry: versions(warm).length, ...metrics }))
    versionFailure = false
    assert.equal(cacheEvents.some(e => e.asset?.includes('offscreen-proof')), false, 'reopening the page keeps offscreen images deferred')
    await offscreen.scrollIntoViewIfNeeded()
    await offscreen.locator('img.is-loaded').waitFor()
    assert.ok(cacheEvents.some(e => e.asset?.includes('offscreen-proof')), 'scrolling to the known-size illustration loads its bytes')
    businessVersion = '1'
    records[0].content = originalContent
    await cacheContext.close()
  }
  if (!previewMode) {
    const tabs = await contextFor()
    const first = await tabs.newPage()
    const second = await tabs.newPage()
    const now = new Date()
    await first.clock.install({ time: now })
    await second.clock.install({ time: now })
    await first.goto(origin + 'records')
    await waitCards(first, 4)
    await second.goto(origin + 'materials')
    await second.getByText('资料正文', { exact: false }).waitFor()
    await first.waitForFunction(() => localStorage.getItem('classRecord:businessVersion') === '1')
    const grantBefore = await first.evaluate(() => JSON.parse(localStorage.getItem('classRecord:inviteAccess')))
    const initialMediaHandle = await first.evaluate(async (origin) => {
      const { signAssetUrl, getCachedAssetUrl } = await import(origin + 'src/services/data.ts')
      const { preloadImageDimensions, preloadMediaManifest } = await import(origin + 'src/services/image-metadata.ts')
      await preloadMediaManifest()
      const path = 'data/attachments/cache-proof.png'
      const [small, large, source] = await Promise.all([
        signAssetUrl(path, { variant:'preview', width:384 }),
        signAssetUrl(path, { variant:'preview', width:960, quality:90 }),
        signAssetUrl(path),
      ])
      if (!small || small !== large || small !== source || getCachedAssetUrl(path) !== source)
        throw new Error('concurrent requests for the same protected image created redundant handles')
      const mediaHandle = await signAssetUrl(path, { variant:'preview', forceRefresh:true })
      if (mediaHandle === source || getCachedAssetUrl(path) !== mediaHandle || getCachedAssetUrl(path, 30))
        throw new Error('forced refresh or independent handle lifetime was ignored')
      await preloadImageDimensions(path)
      await (await caches.open('static-proof')).put('/static-proof', new Response('preserved'))
      window.__recordNode = document.querySelector('#record-r1')
      return mediaHandle
    }, origin)
    await second.evaluate(async (origin) => {
      const { preloadMediaManifest } = await import(origin + 'src/services/image-metadata.ts')
      await preloadMediaManifest()
    }, origin)
    const businessCount = () => requests.filter((path) => /\/class_|get_class_paper_members/.test(path)).length
    const authCount = () => requests.filter((path) => path.endsWith('refresh_invite_access')).length
    const initialReads = businessCount()
    const initialAuth = authCount()
    await first.clock.fastForward(60_000)
    await new Promise((resolve) => setTimeout(resolve, 250))
    assert.equal(businessCount(), initialReads, 'unchanged version must not reload any business data')
    assert.ok(authCount() <= initialAuth + 2, 'same-token storage notifications must not cause an auth request storm')
    // A hidden second tab does not poll; it still receives the revision broadcast.
    await second.evaluate(() => Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }))
    records[0].content += ' 数据版本已更新'
    tables.class_materials[0].content = '更新后的资料正文'
    people[0].name = '人物一更新'
    businessVersion = '2'
    businessDelay = 200
    await first.clock.fastForward(60_000)
    assert.ok(await first.locator('#record-r1').count(), 'existing records stay mounted during revalidation')
    await first.getByText('数据版本已更新', { exact: false }).first().waitFor()
    await second.getByText('更新后的资料正文', { exact: false }).waitFor()
    businessDelay = 0
    assert.equal(await first.evaluate(() => document.querySelector('#record-r1') === window.__recordNode), true, 'background refresh updates in place')
    assert.equal(await second.evaluate(() => localStorage.getItem('classRecord:businessVersion')), '2')
    const retainedMediaHandle = await first.evaluate(async (origin) => {
      const { signAssetUrl } = await import(origin + 'src/services/data.ts')
      const { getImageDimensions } = await import(origin + 'src/services/image-metadata.ts')
      const mediaHandle = await signAssetUrl('data/attachments/cache-proof.png')
      if (!getImageDimensions('data/attachments/cache-proof.png')) throw new Error('image dimensions were discarded')
      if (!(await caches.match('/static-proof'))) throw new Error('static cache was discarded')
      return mediaHandle
    }, origin)
    assert.match(initialMediaHandle, /\/_archive_media\//)
    assert.equal(retainedMediaHandle, initialMediaHandle, 'database changes retain the in-memory handle for an unchanged image')
    assert.equal(requests.filter(path => path.includes('/storage/v1/')).length, 0)
    const grantAfter = await first.evaluate(() => JSON.parse(localStorage.getItem('classRecord:inviteAccess')))
    assert.equal(grantAfter.token, grantBefore.token)
    assert.equal(grantAfter.authorizedAt, grantBefore.authorizedAt)
    assert.equal(await first.getByLabel('邀请码', { exact: true }).count(), 0)
    const readsAfter = businessCount()
    await first.clock.fastForward(60_000)
    await new Promise((resolve) => setTimeout(resolve, 250))
    assert.equal(businessCount(), readsAfter, 'settled version must not create a refresh loop')
    await first.reload()
    await first.getByText('数据版本已更新', { exact: false }).first().waitFor()
    assert.equal((await first.evaluate(() => JSON.parse(localStorage.getItem('classRecord:inviteAccess')))).token, grantBefore.token, 'page refresh retains access')
    await first.goto(origin + 'people')
    await first.getByRole('link', { name: '人物一更新', exact: true }).waitFor()
    await tabs.close()
    console.log('Business updates passed: open clients, hidden second tab, retained credentials, reload, in-place UI, idle dedupe, image/static cache preservation.')
  }
  assert.deepEqual(problems, [], 'browser console and page errors')
  console.log(`Application browser regression passed (${engine === webkit ? 'WebKit' : 'Chromium'}): routes, stream order, permissions, annotations, nested images, keyboard and mobile; API requests=${requests.length}.`)
} catch (error) {
  if (process.env.GITHUB_ACTIONS) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`::error title=Application browser regression::${message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`)
  }
  throw error
} finally {
  await browser.close()
  if ('close' in vite) await vite.close()
  else await new Promise((resolve) => vite.httpServer.close(resolve))
}
