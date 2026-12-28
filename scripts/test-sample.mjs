import assert from 'node:assert/strict'
import { chromium, webkit } from 'playwright'
import { findSystemChromium } from './layout/browser-runtime.mjs'
import { startSample } from './preview-sample.mjs'

const engine = process.env.CLASS_RECORD_BROWSER === 'webkit' ? webkit : chromium
const browser = await engine.launch({
  headless:true, executablePath:engine === chromium ? await findSystemChromium() : undefined,
})
const sample = await startSample()
const origin = new URL(sample.url).origin
const errors = []
const requests = []
const controls = ['DEMO-MAIN','DEMO','DEMO-ADMIN']

// WebKit may hand requests to the service worker before Playwright's routes see them.
function interceptRequest(matches, respond) {
  const [serve] = sample.server.listeners('request')
  const intercept = (request, response) => matches(new URL(request.url, origin))
    ? respond(request, response)
    : serve(request, response)
  sample.server.off('request', serve).on('request', intercept)
  return () => sample.server.off('request', intercept).on('request', serve)
}

function pauseRequest(matches) {
  const [serve] = sample.server.listeners('request')
  const started = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const hold = async (request, response) => {
    if (matches(new URL(request.url, origin))) {
      started.resolve()
      await resume.promise
    }
    return serve(request, response)
  }
  const timer = setTimeout(() => started.reject(new Error('Expected sample request did not start')), 12000)
  sample.server.off('request', serve).on('request', hold)
  return {
    started: started.promise,
    release() {
      clearTimeout(timer)
      sample.server.off('request', hold).on('request', serve)
      resume.resolve()
    },
  }
}

async function assertChapterStability(page) {
  // A single bad frame after a click is excluded from CLS and gone by the next assertion.
  await page.emulateMedia({reducedMotion:'no-preference'})
  await page.evaluate(async () => {
    await document.fonts.ready
    scrollTo(0,16)
    const positions = new Set()
    let frame
    const sample = () => {
      const filters = document.querySelector('.record-filter-bar').getBoundingClientRect()
      const first = document.querySelector('.record-surface')?.getBoundingClientRect()
      positions.add(JSON.stringify([scrollY,filters.y,first?.x,first?.y]))
      frame = requestAnimationFrame(sample)
    }
    sample()
    window.finishChapterCheck = () => {
      cancelAnimationFrame(frame)
      return [...positions]
    }
  })
  for (const name of ['全部篇章','正篇','全部篇章','续篇']) {
    await page.getByRole('tab',{name,exact:true}).click()
    await page.waitForFunction(() => !document.getAnimations().some(a => a.id === 'record-chapter-rule'))
  }
  const positions = await page.evaluate(() => window.finishChapterCheck())
  assert.equal(positions.length,1,'chapter filtering moved the viewport or first row: '+positions.join(' → '))
  await page.evaluate(() => scrollTo(0,0))
  await page.emulateMedia({reducedMotion:'reduce'})
}

async function assertReaderStability() {
  // Exercise real motion. CLS alone ignores changes immediately after input.
  const reader = await browser.newPage({viewport:{width:1280,height:630}, reducedMotion:'no-preference'})
  reader.setDefaultTimeout(12000)
  reader.on('pageerror', error => errors.push(error.message))
  await reader.addInitScript(() => {
    const interval = window.setInterval
    window.setInterval = (callback, delay, ...args) => {
      if (delay === 55_000) window.renewArchive = callback
      return interval(callback, delay, ...args)
    }
    window.translucentSections = []
    document.addEventListener('animationstart', event => {
      if (event.target.matches('.record-register, .quiz-body, .written-record-text') || event.target.querySelector('.record-surface, .quiz-body'))
        window.translucentSections.push(event.target.className)
    })
  })
  await reader.goto(sample.url + 'records')
  await reader.fill('#invite-code','DEMO-ADMIN')
  const dimensions = pauseRequest(url => url.searchParams.get('asset')?.endsWith('/record-media-dimensions.txt'))
  const frame = reader.locator('main .record-media-image').first()
  const imageHeight = () => frame.evaluate(node => node.getBoundingClientRect().height)
  let reservedHeight
  try {
    await Promise.all([reader.keyboard.press('Enter'), dimensions.started])
    await reader.locator('main .record-media-image--pending').first().waitFor({state:'attached'})
    reservedHeight = await imageHeight()
  } finally {
    dimensions.release()
  }
  await reader.locator('main .record-media-image--measured').first().waitFor()
  assert.ok(Math.abs(await imageHeight() - reservedHeight) < 1, 'metadata must not expand the illustration line')
  const openSection = path => reader.locator('a[href$="/'+path+'"]').last().click()
  await openSection('search')
  await reader.getByLabel('搜索档案').fill('记录')
  await reader.locator('main a[href*="#record-"]').last().click()
  await reader.locator('[data-record-jump-actions]').waitFor()
  const fragment = new URL(reader.url()).hash
  const readingY = await reader.evaluate(() => { scrollTo(0,716); return scrollY })
  const restoredEntry = await reader.locator('main .record-surface').first().elementHandle()
  const restoredCheck = pauseRequest(url => url.pathname.endsWith('/rpc/refresh_invite_access'))
  try {
    await reader.evaluate(() => dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})))
    await restoredCheck.started
    assert.ok(await restoredEntry.evaluate(el=>el.isConnected),'restoring the same grant must keep the current reader')
    assert.equal(await reader.evaluate(()=>scrollY),readingY)
  } finally {
    restoredCheck.release()
  }
  await reader.goto('about:blank')
  await reader.goBack()
  await reader.locator('main .record-surface').first().waitFor()
  await reader.waitForFunction(y=>Math.abs(scrollY-y)<=2,readingY)
  assert.ok(readingY > 500)
  await openSection('people')
  await reader.locator('.people-tools').waitFor()
  const rosterY = await reader.evaluate(() => { scrollTo(0,200); return scrollY })
  assert.ok(rosterY > 0)
  await openSection('games')
  await openSection('quiz')
  await reader.locator('.quiz-question-prompt').waitFor()
  await reader.goBack()
  await reader.getByRole('heading',{name:'游戏',exact:true}).waitFor()
  await reader.goBack()
  await reader.locator('.people-tools').waitFor()
  await reader.waitForFunction(y => Math.abs(scrollY-y)<=2,rosterY)
  await reader.goBack()
  await reader.waitForFunction(hash => location.hash === hash && !document.documentElement.dataset.recordJumpActive, fragment)
  assert.equal(await reader.evaluate(() => scrollY),readingY,'history restoration must win over the stale record fragment')
  await openSection('guide')
  await reader.locator('.guide-body').waitFor()
  await reader.keyboard.type(['qi','baishi','huaxia'].join(''))
  await reader.getByText('已进入隐藏模式',{exact:true}).waitFor()
  await openSection('records')
  const fullEntry = reader.getByText('留在相册里',{exact:true})
  await fullEntry.waitFor()
  await reader.getByRole('button',{name:'切换侧栏',exact:true}).click()
  await reader.waitForFunction(() => document.querySelector('.app-topbar').getBoundingClientRect().left <= 50)
  const header = await reader.locator('.app-topbar').elementHandle()
  const entry = await fullEntry.elementHandle()
  const input = reader.getByLabel('搜索记录正文')
  await input.focus()
  await reader.evaluate(async () => {
    window.renewalClears = 0
    window.addEventListener('classrecordcacheclearing', () => window.renewalClears++)
    await window.renewArchive()
    await window.renewArchive()
  })
  assert.ok(await entry.evaluate(el=>el.isConnected && window.renewalClears===0))
  assert.ok(await input.evaluate(el=>el===document.activeElement), 'renewal preserves keyboard focus')
  const verify = pauseRequest(url => url.pathname.endsWith('/rpc/get_class_full_version'))
  try {
    await reader.evaluate(() => {
      scrollTo(0,document.documentElement.scrollHeight)
      window.readingOffsets = []
      const sample = () => {
        window.readingOffsets.push(scrollY)
        window.readingFrame = requestAnimationFrame(sample)
      }
      sample()
      dispatchEvent(new Event('focus'))
    })
    await verify.started
    await reader.waitForTimeout(320)
    assert.ok(await entry.evaluate(el => el.isConnected && el.getClientRects().length > 0))
    assert.equal(await reader.locator('main .record-surface').count(),19)
  } finally {
    verify.release()
  }
  await fullEntry.waitFor()
  const offsets = await reader.evaluate(() => {
    cancelAnimationFrame(window.readingFrame)
    return [...window.readingOffsets,scrollY]
  })
  assert.ok(offsets[0]>2000 && offsets.every(y => Math.abs(y-offsets[0])<=2),'recheck scroll offsets: ' + offsets.join(','))
  assert.ok(await header.evaluate(el => el.isConnected && el.getBoundingClientRect().left <= 50),
    'the collapsed shell must survive an access recheck')
  let rowReads = 0
  let resumeChecks = 0
  reader.on('request', request => {
    const url = new URL(request.url())
    if (url.pathname.endsWith('/class_archive_records')) rowReads++
    if (url.pathname.endsWith('/rpc/get_class_full_version')) resumeChecks++
  })
  const originalY = await reader.evaluate(()=>scrollY)
  await reader.evaluate(() => {
    window.readerReloads = 0
    new MutationObserver(changes => {
      for (const change of changes) for (const node of change.addedNodes)
        if (node.nodeType === 1 && (node.matches('.page-loading') || node.querySelector('.page-loading')))
          window.readerReloads++
    }).observe(document.querySelector('#page-content'), {childList:true, subtree:true})
  })
  const changeVisibility = hidden => reader.evaluate(hidden => {
    if (hidden) Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'})
    else delete document.visibilityState
    document.dispatchEvent(new Event('visibilitychange'))
    if (!hidden) dispatchEvent(new Event('focus'))
  },hidden)
  await changeVisibility(true)
  assert.ok(await entry.evaluate(el => el.isConnected))
  const checked = reader.waitForResponse(r => r.url().endsWith('/rpc/get_class_full_version'))
  await changeVisibility(false)
  await checked
  await fullEntry.waitFor()
  assert.equal(await reader.evaluate(()=>window.readerReloads),0,'return must not insert a second loading screen')
  await reader.waitForFunction(y=>Math.abs(scrollY-y)<=2, originalY)
  assert.equal(rowReads,0,'resuming unchanged scope must not download the archive again')
  assert.equal(resumeChecks,1,'visibility and focus must share a check')
  await input.fill('相册')
  await reader.waitForFunction(()=>document.querySelectorAll('main .record-surface').length===1)
  await changeVisibility(true)
  assert.ok(await entry.evaluate(el => el.isConnected))
  await changeVisibility(false)
  await fullEntry.waitFor()
  assert.equal(await input.inputValue(),'相册')
  assert.equal(await reader.evaluate(()=>window.readerReloads),0,'both warm projections must resume without skeletons')
  await input.fill('')
  await reader.waitForFunction(()=>document.querySelectorAll('main .record-surface').length===19)
  await reader.evaluate(y=>scrollTo(0,y),originalY)
  await reader.waitForTimeout(300)
  const checksBeforeBurst = resumeChecks
  const interrupted = pauseRequest(url => url.pathname.endsWith('/rpc/get_class_full_version'))
  try {
    await changeVisibility(true)
    assert.ok(await entry.evaluate(el => el.isConnected))
    await changeVisibility(false)
    await interrupted.started
    for (let i=0; i<5; i++) {
      await changeVisibility(true)
      await changeVisibility(false)
      assert.ok(await entry.evaluate(el => el.isConnected && window.readerReloads === 0))
    }
  } finally {
    interrupted.release()
  }
  await fullEntry.waitFor()
  await reader.waitForFunction(y=>Math.abs(scrollY-y)<=2, originalY)
  assert.equal(resumeChecks,checksBeforeBurst+1,'rapid returns share the in-flight check')
  assert.equal(rowReads,0)
  await reader.locator('[data-cover-return]:visible').click()
  await reader.locator('.guide-cover').waitFor()
  await reader.keyboard.press('Enter')
  await reader.locator('.guide-cover').waitFor({state:'detached'})
  const fullChapter = reader.getByRole('link',{name:'续篇 · 7 条'})
  await fullChapter.waitFor()
  await reader.waitForTimeout(300)
  const homeCheck = pauseRequest(url => url.pathname.endsWith('/rpc/get_class_full_version'))
  try {
    await reader.evaluate(() => dispatchEvent(new Event('focus')))
    await homeCheck.started
    assert.ok(await fullChapter.isVisible())
  } finally {
    homeCheck.release()
  }
  await fullChapter.waitFor()
  assert.equal(await reader.locator('.guide-cover').count(),0,'rechecks must not replay the home cover')
  assert.deepEqual(await reader.evaluate(() => window.translucentSections),[], 'reading surfaces must not replay entrance animations')
  await reader.setViewportSize({width:1280,height:820})
  await openSection('games')
  await openSection('games/links')
  await reader.getByRole('heading',{name:'选择共同记录'}).waitFor()
  await reader.locator('.app-topbar a[href$="/games"]').click()
  await openSection('quiz')
  await reader.locator('.quiz-question-prompt').waitFor()
  for (const name of ['填空题','判断题']) await reader.getByRole('button',{name,exact:true}).click()
  await reader.locator('.quiz-option').first().click()
  const feedback = reader.locator('.quiz-result-feedback')
  await feedback.waitFor()
  const question = reader.locator('.quiz-question-card')
  const answer = await question.innerText()
  await changeVisibility(true)
  const answered = await feedback.elementHandle()
  await changeVisibility(false)
  await reader.waitForTimeout(300)
  assert.ok(await answered.evaluate(el => el.isConnected))
  assert.equal(await question.innerText(),answer,'return to the same answered question')
  await reader.close()
}

try {
  for (const code of controls) {
    const admin = code === 'DEMO-ADMIN'
    const width = admin ? 1280 : code === 'DEMO' ? 390 : 768
    const context = await browser.newContext({ viewport:{width,height:800}, reducedMotion:'reduce' })
    const page = await context.newPage()
    const fullReads = new Map()
    const countMedia = request => {
      const url = new URL(request.url, origin)
      if (url.pathname !== '/functions/v1/archive-media' || request.method !== 'GET' || request.headers.range) return
      const asset = url.searchParams.get('asset')
      fullReads.set(asset, (fullReads.get(asset) || 0) + 1)
    }
    sample.server.on('request', countMedia)
    context.setDefaultTimeout(12000)
    context.on('request', request => {
      const url = new URL(request.url())
      if (!['data:', 'blob:', 'edge:', 'chrome:'].includes(url.protocol) && url.origin !== origin)
        errors.push('Unexpected external request ' + url.protocol + ' ' + url.origin)
      if (url.pathname.startsWith('/rest/')) requests.push(url.pathname)
    })
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', entry => {
      if (['error','warning'].includes(entry.type())) errors.push(entry.text().slice(0,200))
    })
    const tab = name => page.getByRole('tab',{name,exact:true})
    const count = n => page.waitForFunction(n => document.querySelectorAll('main .record-surface').length === n, n)
    const fit = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), page.url())
    try {
      await page.goto(sample.url + 'records/?chapter=continuation')
      const input = page.locator('#invite-code')
      await input.waitFor()
      if (code === 'DEMO-MAIN') {
        await input.fill('INVALID')
        await input.press('Enter')
        await page.locator('#invite-code-error').waitFor()
        assert.equal(requests.some(key => key.includes('/class_archive')), false)
        const response = await context.request.get(origin + '/rest/v1/class_archive_records')
        assert.equal(await response.json(), null)
        const scan = await context.request.get(origin + '/functions/v1/archive-media?asset=images/record-pages/01.svg',
          {headers:{'x-class-record-access':'DEMO'}})
        assert.equal(scan.status(), 404)
      }
      await input.fill(code)
      await input.press('Enter')
      if (code === 'DEMO-MAIN') {
        await page.getByText('续篇尚未落笔').waitFor()
        await fit()
        await tab('全部篇章').click()
        await count(11)
        assert.equal(await page.locator('#continuation-directory').count(), 0)
        continue
      }
      await count(6)
      await assertChapterStability(page)
      await fit()
      if (sample.video) {
        const video = page.locator('main video')
        await video.scrollIntoViewIfNeeded()
        await page.waitForFunction(() => document.querySelector('main video')?.videoWidth === 640)
        const probe = await video.evaluate(async media => {
          const response = await fetch(media.currentSrc, { headers:{Range:'bytes=0-1'} })
          return {
            src:media.currentSrc, url:response.url, status:response.status,
            range:response.headers.get('content-range'), cache:response.headers.get('cache-control'),
            length:(await response.arrayBuffer()).byteLength,
          }
        })
        assert.ok(probe.src.startsWith(sample.url + '_archive_media/'))
        assert.equal(probe.url, probe.src, 'WebKit must keep requesting ranges through the protected handle')
        assert.equal(probe.status, 206)
        assert.equal(probe.length, 2)
        assert.match(probe.range, /^bytes 0-1\/[1-9]\d*$/)
        assert.match(probe.cache, /no-store/)
        await video.evaluate(async media => {
          media.muted = true
          await media.play()
          media.pause()
          media.currentTime = media.duration * 0.7
        })
        await page.waitForFunction(() => {
          const media = document.querySelector('main video')
          return media && !media.seeking && Math.abs(media.duration * 0.7 - media.currentTime) < 0.2
        })
      }
      const next = page.getByText('回到老校门', {exact:true})
      await next.scrollIntoViewIfNeeded()
      await page.waitForFunction(() => [...document.querySelectorAll('main img')].some(img => img.complete && img.naturalWidth > 0))
      const illustration = page.locator('main .record-surface').filter({has:next}).getByRole('button',{name:'查看大图'})
      await illustration.press('Enter')
      await page.locator('.image-viewer-image').evaluate(image => image.decode())
      await page.getByRole('button',{name:'关闭大图'}).click()
      assert.equal(fullReads.get('data/attachments/gate.svg'),1,'opening the illustration reuses its full image')
      await page.getByRole('button',{name:/附件 1/}).click()
      const download = page.waitForEvent('download')
      await page.getByText('当日行程.txt').click()
      assert.equal((await download).suggestedFilename(), '当日行程.txt')
      const entry = page.locator('main .record-surface').filter({has:next})
      const copy = entry.getByRole('button',{name:'复制记录链接'})
      const permanent = sample.url + 'records#' + await entry.getAttribute('id')
      await page.evaluate(() => {
        Object.defineProperty(navigator, 'clipboard', {
          configurable:true, value:{writeText:async () => {throw new DOMException('Blocked','NotAllowedError')}},
        })
      })
      await copy.press('Enter')
      const manual = page.getByRole('dialog',{name:'手动复制记录链接'})
      const address = manual.getByLabel('记录永久链接')
      assert.equal(await address.inputValue(),permanent)
      await address.click()
      await page.waitForFunction(() => {
        const field = document.activeElement
        return field instanceof HTMLTextAreaElement && field.readOnly && field.selectionStart === 0 && field.selectionEnd === field.value.length
      })
      await page.keyboard.press('Escape')
      await manual.waitFor({state:'detached'})
      assert.ok(await copy.evaluate(button => document.activeElement === button))
      await page.evaluate(() => {
        navigator.clipboard.writeText = async value => {window.lastSampleCopy = value}
      })
      await copy.press('Enter')
      await entry.getByText('已复制链接',{exact:true}).waitFor({state:'attached'})
      assert.equal(await page.evaluate(() => window.lastSampleCopy),permanent)
      assert.equal(await manual.count(),0)
      const byline = entry.locator('.record-attribution a')
      await byline.press('Enter')
      await page.getByRole('heading',{name:'许言',exact:true}).waitFor()
      assert.equal(await tab('记录的事件').getAttribute('aria-selected'),'true')
      await next.waitFor()
      await tab('续篇').click()
      await tab('正序').click()
      const personSearch = page.getByLabel('搜索记录正文或标题')
      await personSearch.fill('老校门')
      const participant = page.locator('.record-surface').filter({has:next}).locator('.person-link')
      await participant.scrollIntoViewIfNeeded()
      const profileY = await page.evaluate(() => scrollY)
      await participant.click()
      await page.getByRole('heading',{name:'乔一',exact:true}).waitFor()
      assert.equal(await personSearch.inputValue(),'')
      assert.equal(await tab('参与的事件').getAttribute('aria-selected'),'true')
      await page.goBack()
      await page.getByRole('heading',{name:'许言',exact:true}).waitFor()
      assert.equal(await personSearch.inputValue(),'老校门')
      assert.equal(await tab('续篇').getAttribute('aria-selected'),'true')
      assert.equal(await tab('正序').getAttribute('aria-selected'),'true')
      await page.waitForFunction(y => Math.abs(scrollY - y) <= 3, profileY)
      await page.goBack()
      await count(6)
      assert.equal(await tab('续篇').getAttribute('aria-selected'),'true')
      await page.goto(sample.url + 'search?q=记录')
      await page.locator('#search-record').waitFor()
      assert.equal(await page.getByLabel('搜索档案').evaluate(input => document.activeElement === input), true)
      const item = page.locator('main a[href*="#record-"]').last()
      await item.scrollIntoViewIfNeeded()
      const offset = await page.evaluate(() => scrollY)
      assert.ok(offset > 0, 'sample search should exercise scroll restoration')
      await item.click()
      await page.getByRole('group',{name:'记录跳转操作'}).getByRole('button',{name:'返回'}).click()
      await page.locator('#search-record').waitFor()
      assert.equal(await page.getByLabel('搜索档案').evaluate(input => document.activeElement === input), false)
      await page.waitForFunction(y => Math.abs(scrollY - y) <= 3, offset)
      const globalQuery = page.getByLabel('搜索档案')
      await globalQuery.fill('青禾')
      const peopleJump = page.getByRole('button',{name:'人物 1 项，跳到此组结果'})
      await peopleJump.waitFor()
      await peopleJump.press('Enter')
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'search-person')
      const hit = page.locator('#search-person + ul').getByRole('link')
      assert.equal(await hit.locator('h3 mark').textContent(), '青禾')
      assert.equal((await hit.textContent()).split('禾苗').length, 2)
      await hit.click()
      await page.getByRole('heading',{name:'青禾'}).waitFor()
      await page.goBack()
      await peopleJump.waitFor()
      await tab('续篇').click()
      await page.waitForFunction(() => document.querySelectorAll('#search-record + ul a').length === 1)
      assert.equal(new URL(page.url()).searchParams.get('chapter'), 'continuation')
      const links = page.locator('#search-record + ul a')
      await globalQuery.fill('小许')
      await page.waitForFunction(() => document.querySelectorAll('#search-record + ul mark').length === 3)
      assert.equal(await links.count(),3)
      assert.equal(await links.filter({hasText:'记录人 许言（小许）'}).count(),2)
      assert.equal(await links.filter({hasText:'参与者 许言（小许）'}).count(),1)
      assert.ok(await links.locator('mark').evaluateAll(marks => marks.every(mark =>
        getComputedStyle(mark).color === getComputedStyle(mark.closest('a').querySelector('h3')).color
      )), 'alias matches in secondary text use the same high contrast ink as titles')
      await links.filter({hasText:'回到老校门'}).press('Enter')
      await page.getByRole('group',{name:'记录跳转操作'}).getByRole('button',{name:'返回'}).click()
      await links.filter({hasText:'回到老校门'}).waitFor()
      assert.equal(await globalQuery.inputValue(),'小许')
      assert.equal(await tab('续篇').getAttribute('aria-selected'),'true')
      await globalQuery.fill('青禾')
      await page.waitForFunction(() => document.querySelectorAll('#search-record + ul a').length === 1)
      const recordScope = page.locator('search').getByRole('button',{name:'记录',exact:true})
      const scopeWidth = (await recordScope.boundingBox()).width
      await recordScope.click()
      assert.equal(await recordScope.getAttribute('aria-pressed'), 'false')
      assert.equal((await recordScope.boundingBox()).width,scopeWidth,'disabling record order must not resize the filters')
      assert.equal(await page.getByRole('tablist',{name:'搜索记录结果显示顺序'}).count(),0)
      assert.equal(await page.locator('#search-record').count(), 0)
      assert.equal(await hit.count(), 1)
      await page.getByRole('button',{name:'清空搜索',exact:true}).click()
      await page.getByText(/已索引 .* 个条目/).waitFor()
      assert.equal(await globalQuery.evaluate(input => document.activeElement === input), true)
      assert.equal(new URL(page.url()).searchParams.has('q'), false)
      await page.goto(sample.url + 'people')
      const filter = page.getByLabel('搜索姓名、别名或 ID')
      const roster = page.getByRole('table',{name:'同学名册'})
      await tab('同学').click()
      await tab('逆序').click()
      await filter.fill('禾苗')
      assert.equal(await roster.locator('tbody tr').count(), 1)
      await filter.fill('小画家')
      assert.equal(await roster.locator('tbody tr').count(), 1)
      await roster.getByRole('link',{name:'青禾'}).click()
      await page.locator('.person-intro').getByText('禾苗、小画家',{exact:true}).waitFor()
      await page.getByRole('button',{name:'查看青禾的头像大图'}).click()
      await page.getByRole('button',{name:'关闭大图'}).click()
      await page.getByRole('link',{name:'返回人物'}).click()
      await filter.waitFor()
      assert.equal(await filter.inputValue(), '小画家')
      assert.equal(await tab('同学').getAttribute('aria-selected'), 'true')
      assert.equal(await tab('逆序').getAttribute('aria-selected'), 'true')
      assert.equal(new URL(page.url()).search, '')
      await filter.fill('no-matching-person')
      await page.getByText('没有找到匹配的人物').waitFor()
      await page.getByRole('button',{name:'清空人物搜索'}).click()
      assert.equal(await roster.locator('tbody tr').count(), 4)
      await tab('全部').click()
      await page.getByRole('button',{name:'主要老师优先'}).click()
      const teacher = page.getByRole('table',{name:'老师名册'}).locator('tbody a').first()
      assert.equal(await teacher.textContent(), '周老师')
      await teacher.scrollIntoViewIfNeeded()
      const beforePerson = await page.evaluate(() => scrollY)
      await teacher.click()
      await page.getByRole('heading',{name:'周老师'}).waitFor()
      await page.goBack()
      await teacher.waitFor()
      assert.equal(await teacher.textContent(), '周老师')
      await page.waitForFunction(y => Math.abs(scrollY-y)<=3, beforePerson)
      await fit()
      await page.goto(sample.url + 'materials?id=00000000-0000-4000-8000-000000000042')
      const materials = page.getByRole('region',{name:'资料阅读区'})
      const material = name => materials.getByRole('heading',{name,exact:true})
      await material('图书角借阅约定').waitFor()
      assert.ok(await materials.getByRole('button',{name:'下一份资料'}).isDisabled())
      if (admin) {
        await materials.getByRole('navigation',{name:'资料目录'}).getByRole('button',{name:'秋季运动会赛程'}).press('Enter')
      } else {
        await materials.getByRole('combobox',{name:'资料目录'}).click()
        await page.getByRole('option',{name:'秋季运动会赛程'}).click()
      }
      await material('秋季运动会赛程').waitFor()
      assert.equal(new URL(page.url()).searchParams.get('id'),'games')
      assert.ok(await materials.getByRole('button',{name:'上一份资料'}).isDisabled())
      await fit()
      for (const [route, label, title] of [['map',/地图.*查看大图/,'地图'],['qb',/QB.*查看大图/,'QB']]) {
        await page.goto(sample.url + route)
        const open = page.getByRole('button',{name:label})
        await open.waitFor()
        if (route === 'qb') {
          const photo = await open.locator('img').boundingBox()
          assert.deepEqual([photo.width,photo.height],[136,127])
        }
        const previewSrc = await open.locator('img').getAttribute('src')
        await open.press('Enter')
        const viewer = page.getByRole('dialog',{name:title,exact:true})
        await viewer.getByRole('application').press('+')
        await viewer.getByText('125%',{exact:true}).waitFor()
        const asset = route === 'map' ? 'images/private/meal-map.png' : 'data/attachments/qb.jpg'
        assert.equal(fullReads.get(asset),1,'zooming ' + route + ' reuses its full image')
        assert.equal(await viewer.locator('img').getAttribute('src'),previewSrc)
        await page.keyboard.press('Escape')
        await viewer.waitFor({state:'hidden'})
        await page.waitForFunction(el => document.activeElement === el,await open.elementHandle())
        await fit()
      }
      if (!admin) {
        await page.evaluate(() => localStorage.setItem('classRecord:appearance:v1', JSON.stringify({ background:'cloud', theme:'midnight' })))
        await page.goto(sample.url + 'backgrounds')
        await page.waitForURL(url => url.href.replace(/\/$/, '') === sample.url.replace(/\/$/, ''))
        await page.locator('.guide-cover').waitFor()
        assert.equal(await page.locator('a[href$="/backgrounds"], [data-theme-preset-option]').count(), 0)
        await fit()
        await page.goto(sample.url + 'timeline?chapter=continuation')
        await page.locator('[aria-label="篇章统计"]').scrollIntoViewIfNeeded()
        const ticks = page.locator('main .timeline-bars .recharts-cartesian-axis-tick-value')
        await ticks.first().waitFor()
        const axisColors = await ticks.evaluateAll(nodes => ({
          dark:document.documentElement.classList.contains('dark'),
          colors:[...new Set(nodes.map(el => getComputedStyle(el).fill))],
          caption:getComputedStyle(document.querySelector('.timeline-totals')).color,
        }))
        assert.equal(axisColors.dark,false,'a retired palette never affects chart colors')
        assert.deepEqual(axisColors.colors,[axisColors.caption], 'both axes use the readable theme caption color')
      }
      await page.goto(sample.url + 'credits')
      const scans = page.getByRole('heading',{name:'原始扫描附件'})
      const thanks = page.locator('main a[href$="/person?id=zhou"]')
      await thanks.waitFor()
      assert.equal(await scans.count(),0)
      assert.ok(!requests.some(path => path.endsWith('/get_class_credit_attachments')))
      await thanks.evaluate(link => link.scrollIntoView({block:'center'}))
      const thanksPosition = await page.evaluate(() => scrollY)
      await thanks.click()
      await page.getByRole('heading',{name:'周老师'}).waitFor()
      await page.goBack()
      await thanks.waitFor()
      await page.waitForFunction(y => Math.abs(scrollY-y)<=3, thanksPosition)
      if (width === 390) {
        await page.setViewportSize({width,height:400})
        await page.getByRole('button',{name:'切换侧栏'}).click()
        const sidebar = page.locator('[data-mobile=true]')
        const current = sidebar.getByRole('link',{name:'致谢',exact:true})
        await current.waitFor()
        await page.waitForFunction(() => {
          const panel = document.querySelector('[data-mobile=true] [data-sidebar=content]')
          const rect = panel?.querySelector('a[data-active]')?.getBoundingClientRect()
          return rect && rect.top >= panel.getBoundingClientRect().top && rect.bottom <= panel.getBoundingClientRect().bottom
        })
        await page.setViewportSize({width:568,height:320})
        await page.waitForFunction(() => {
          const panel = document.querySelector('[data-mobile=true] [data-sidebar=content]')
          return panel && panel.scrollHeight <= panel.clientHeight
        })
        await current.click()
        await sidebar.waitFor({state:'hidden'})
        assert.equal(page.url(), sample.url + 'credits')
        await page.setViewportSize({width,height:800})
      }
      await fit()
      await page.goto(sample.url + 'records')
      await count(17)
      if (!admin) {
        const rows = page.locator('main .record-surface')
        const jump = async row => {
          const id = await row.getAttribute('id')
          await page.evaluate(id => {location.hash = id},id)
          await page.waitForFunction(id => {
            const box = document.getElementById(id)?.getBoundingClientRect()
            return location.hash === '#' + id && box && box.bottom > 64 && box.top < innerHeight
              && !document.documentElement.dataset.recordJumpActive
              && !sessionStorage.getItem('classrecord:pending-record-jump')
          },id)
        }
        await jump(rows.first())
        await jump(rows.last())
        const unavailable = page.getByText(/未找到要跳转的记录/)
        await page.evaluate(() => {location.hash = 'record-00000000-0000-4000-8000-000000000999'})
        await unavailable.waitFor()
        assert.ok(await unavailable.evaluate(node => {
          const box = node.getBoundingClientRect()
          return box.top >= 64 && box.bottom <= innerHeight
        }))
        await jump(rows.first())
        assert.equal(await unavailable.count(),0)
      }
      if (admin) {
        await page.locator('.app-sidebar-navigation a[href$="/guide"]').click()
        await page.locator('.guide-body').waitFor()
        await page.keyboard.type(['qi','baishi','huaxia'].join(''))
        await page.getByText('已进入隐藏模式',{exact:true}).waitFor()
        await page.locator('.app-sidebar-navigation a[href$="/records"]').click()
        await count(19)
        await tab('书面记录').click()
        await page.locator('.written-record-image img').waitFor()
        assert.equal(await tab('续篇').count(),0)
        assert.equal(await page.locator('.record-total').innerText(),'12 条记录')
        await tab('按条记录').click()
        await count(19)
        assert.equal(await page.locator('.record-total').innerText(),'19 条记录')
        await page.locator('a[href$="/timeline"]').last().click()
        await tab('毕业以后').click()
        await page.getByRole('region',{name:'年度统计与年份选择'}).getByRole('button',{name:/^2028 年/}).click()
        await page.getByText('查看本月记录').click()
        await page.getByText('留在相册里',{exact:true}).waitFor()
        await count(1)
        assert.equal(new URL(page.url()).search, '')
        await page.locator('a[href$="/credits"]').last().click()
        await scans.waitFor()
        const image = scans.locator('..').getByRole('button',{name:'查看大图'})
        await image.press('Enter')
        await page.getByRole('button',{name:'关闭大图'}).click()
        assert.equal(requests.filter(path => path.endsWith('/get_class_credit_attachments')).length,1)
        await page.locator('a[href$="/records"]').last().click()
        await count(19)
        await page.reload()
        await count(19)
        await page.locator('a[href$="/guide"]').last().click()
        await page.getByRole('button',{name:'退出',exact:true}).click()
        await page.locator('.guide-scope').waitFor({state:'detached'})
        await page.locator('a[href$="/records"]').last().click()
        await page.reload()
        await count(17)
      }
      assert.equal(await tab('书面记录').count(), 0)
      await fit()
    } catch (error) {
      console.error({code, url:page.url(), errors, visible: (await page.locator('body').innerText()).slice(0,380)})
      throw error
    } finally {
      sample.server.off('request', countMedia)
      await context.close()
    }
  }
  // A browser can prohibit worker registration while ordinary authenticated fetch still works.
  const isolated = await browser.newPage({viewport:{width:390,height:844}, reducedMotion:'reduce'})
  await isolated.addInitScript(() => Object.defineProperty(navigator, 'serviceWorker', {value:undefined}))
  const raster = await (await isolated.request.get(sample.url+'images/campus.webp')).body()
  let denied = true
  const restoreMedia = interceptRequest(url => url.searchParams.get('asset')==='images/private/meal-map.png',
    (request, response) => {
      assert.equal(request.headers['x-class-record-access'],'DEMO')
      if (denied) return response.writeHead(404).end()
      response.writeHead(200,{'Content-Type':'image/webp','Cache-Control':'private, no-store'}).end(raster)
    })
  try {
    await isolated.goto(sample.url+'map')
    await isolated.fill('#invite-code','DEMO')
    await isolated.keyboard.press('Enter')
    await isolated.getByText(/地图加载失败/).waitFor()
    assert.equal(await isolated.locator('.map-page img').count(),0)
    denied = false
    await isolated.getByRole('button',{name:/重试/}).click()
    await isolated.waitForFunction(() => document.querySelector('.map-page img')?.naturalWidth > 0)
    const released = await isolated.evaluate(async () => {
      const src = document.querySelector('.map-page img').src
      dispatchEvent(new Event('classrecordcacheclearing'))
      return src.startsWith('blob:') && await fetch(src).then(() => false, () => true)
    })
    assert.ok(released, 'clearing access must release fallback images')
  } finally {
    restoreMedia()
    await isolated.close()
  }
  const outage = await browser.newPage({ viewport:{width:390,height:844}, reducedMotion:'reduce' })
  outage.setDefaultTimeout(12000)
  outage.on('pageerror', error => errors.push(error.message))
  await outage.goto(sample.url + 'backgrounds')
  await outage.fill('#invite-code','DEMO')
  await outage.keyboard.press('Enter')
  await outage.locator('.guide-cover').waitFor()
  const restoreValidation = interceptRequest(url => url.pathname.endsWith('/rpc/refresh_invite_access'),
    (_, response) => response.writeHead(503,{'Content-Type':'application/json'}).end('{"message":"verification offline"}'))
  const destination = sample.url + 'records?chapter=continuation'
  await outage.goto(destination)
  await outage.getByText(/无法确认本机已有的访问凭证/).waitFor()
  assert.equal(outage.url(), sample.url + 'auth')
  assert.equal(await outage.locator('#page-content').count(), 0)
  restoreValidation()
  await outage.fill('#invite-code','DEMO')
  await outage.keyboard.press('Enter')
  await outage.locator('.record-surface').first().waitFor()
  assert.equal(outage.url(), destination)
  await outage.close()
  const retry = await browser.newPage({ viewport:{width:390,height:844}, reducedMotion:'reduce' })
  retry.setDefaultTimeout(12000)
  const archive = '**/rest/v1/class_archive_records**'
  await retry.route(archive, route => route.fulfill({status:400,json:{message:'offline sample'}}))
  await retry.goto(sample.url)
  await retry.fill('#invite-code', 'DEMO')
  await retry.keyboard.press('Enter')
  await retry.locator('.guide-cover').waitFor()
  await retry.keyboard.press('Enter')
  const reload = retry.getByRole('button', {name:'重试'})
  await reload.waitFor()
  assert.equal(await retry.getByRole('navigation',{name:'篇章入口'}).count(), 0)
  await retry.unroute(archive)
  const held = pauseRequest(url => url.pathname === '/rest/v1/class_archive_records')
  try {
    await Promise.all([reload.click(), held.started])
    const busy = retry.getByRole('button', {name:'重试中'})
    await busy.waitFor()
    assert.equal(await busy.isDisabled(), true)
    assert.equal(await retry.getByRole('navigation',{name:'篇章入口'}).count(), 0)
    assert.equal(await retry.getByText('今日留白').count(), 0)
    assert.equal(await retry.locator('.guide-cover').count(), 0)
  } finally {
    held.release()
  }
  await retry.getByRole('link',{name:'续篇 · 6 条'}).waitFor()
  assert.equal(await reload.count(), 0)
  await retry.close()
  await assertReaderStability()
  const leaving = await browser.newPage({viewport:{width:390,height:844}, reducedMotion:'reduce'})
  leaving.setDefaultTimeout(12000)
  leaving.on('pageerror', error => errors.push(error.message))
  await leaving.goto(sample.url + 'people')
  await leaving.fill('#invite-code','DEMO')
  const manifest = pauseRequest(url => url.searchParams.get('asset')?.endsWith('/record-media-dimensions.txt'))
  try {
    await Promise.all([leaving.keyboard.press('Enter'), manifest.started, leaving.locator('[data-name]').first().waitFor()])
    await leaving.goto(sample.url + 'credits')
    await leaving.locator('main [data-slot="card"]').first().waitFor()
  } finally {
    manifest.release()
    await leaving.close()
  }
  const records = await browser.newPage({viewport:{width:390,height:844}, reducedMotion:'reduce'})
  records.setDefaultTimeout(12000)
  await records.route(archive, route => route.fulfill({status:400,json:{message:'offline sample'}}))
  await records.goto(sample.url + 'records?chapter=continuation')
  await records.fill('#invite-code','DEMO')
  await records.keyboard.press('Enter')
  await records.getByText('记录加载失败').waitFor()
  const order = records.getByRole('tablist',{name:'记录显示顺序'})
  const before = await order.boundingBox()
  assert.ok(before)
  await records.unroute(archive)
  await records.getByRole('button',{name:'重试'}).click()
  await records.locator('.record-index-actions [role=status]').filter({hasText:'6 条记录'}).waitFor()
  assert.deepEqual(await order.boundingBox(), before, 'showing the result count must not move the sort controls')
  await records.close()
  const quiz = await browser.newPage({
    viewport:{width:320,height:568}, isMobile:true, hasTouch:true, reducedMotion:'reduce',
  })
  quiz.setDefaultTimeout(12000)
  quiz.on('pageerror', error => errors.push(error.message))
  await quiz.route(archive, async route => {
    const response = await route.fetch()
    const rows = await response.json()
    await route.fulfill({response,json:rows.map(row => ({...row,title:null}))})
  })
  await quiz.goto(sample.url + 'quiz')
  await quiz.fill('#invite-code','DEMO')
  await quiz.keyboard.press('Enter')
  await quiz.locator('.quiz-question-prompt').waitFor()
  const button = name => quiz.getByRole('button',{name,exact:true})
  await button('答题筛选').tap()
  const panel = quiz.getByRole('dialog',{name:'答题筛选'})
  await panel.waitFor()
  const filters = panel.getByRole('group',{name:'答题筛选',exact:true})
  assert.equal(await filters.getByRole('group',{name:'题型',exact:true}).getByRole('button').count(),3)
  assert.equal(await filters.getByRole('group',{name:'内容',exact:true}).getByRole('button').count(),4)
  await quiz.locator('.quiz-question-card').evaluate(card => {
    window.emptyQuestions = 0
    new MutationObserver(() => {
      if (card.querySelector('[data-slot="empty"]')) window.emptyQuestions++
    }).observe(card,{childList:true,subtree:true})
  })
  for (const label of ['填空题','判断题','记录人','人名','名言']) await button(label).tap()
  assert.equal(await quiz.evaluate(() => window.emptyQuestions),0,'filtering must not briefly replace a question with the empty state')
  assert.equal(await button('记录时间').isDisabled(),true)
  assert.equal(await button('???').count(),0)
  await button('收起筛选').tap()
  await panel.waitFor({state:'hidden'})
  const header = quiz.locator('.quiz-question-header')
  const choices = quiz.locator('.quiz-option')
  for (const [width,height] of [[320,568],[568,320]]) {
    await quiz.setViewportSize({width,height})
    await quiz.getByText('作答后显示出处').waitFor()
    assert.equal(await choices.count(),4)
    assert.doesNotMatch(await header.innerText(),/\d{4}-\d{2}-\d{2}/)
    const body = quiz.locator('.quiz-question-content')
    const area = await body.boundingBox()
    assert.ok(area.height >= 120, 'the fixed header and footer leave room to read')
    await choices.last().scrollIntoViewIfNeeded()
    const optionBoxes=()=>choices.evaluateAll(nodes=>nodes.map(n=>{
      const {x,y,width,height}=n.getBoundingClientRect()
      const {scale,translate,transform,fontWeight,lineHeight}=getComputedStyle(n)
      return [x,y,width,height,scale,translate,transform,fontWeight,lineHeight]
    }))
    const beforeTap=await optionBoxes()
    await choices.last().tap()
    await quiz.locator('.quiz-result-feedback').waitFor()
    const date = (await header.innerText()).match(/\d{4}-\d{2}-\d{2}/)?.[0]
    assert.ok(date && (await choices.allInnerTexts()).some(text => text.includes(date)))
    assert.deepEqual(await body.boundingBox(),area)
    assert.deepEqual(await optionBoxes(),beforeTap,'grading must not move or reflow any option')
    const next = await button('下一题').boundingBox()
    assert.ok(next.y + next.height <= height && next.x + next.width <= width)
    await button('下一题').tap()
  }
  await quiz.close()
  assert.deepEqual(errors, [])
  console.log(engine.name(), 'sample preview passed: loopback only, three roles, auth, retry, date filters, people, restricted timeline, media, reading position, materials, map, QB, legacy style redirect, credits, mobile quiz. Film:', sample.video)
} finally {
  await browser.close()
  sample.server.close()
}
