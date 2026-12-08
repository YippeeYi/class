import assert from 'node:assert/strict'
import http from 'node:http'
import path from 'node:path'

import { chromium } from 'playwright'
import { createServer } from 'vite'

import { assertIllustrationLoading } from './layout/assert-illustration-loading.mjs'
import { assertFullscreenImageViewer } from './layout/assert-image-viewer.mjs'
import { findSystemChromium } from './layout/browser-runtime.mjs'
import { markupLayoutHarness } from './layout/markup-layout-harness.mjs'
import { frontend } from './test-react-helpers.mjs'

function withoutDeploymentBase(assetPath) {
  const publicAssetStart = assetPath.indexOf('/images/')
  return publicAssetStart >= 0 ? assetPath.slice(publicAssetStart) : assetPath
}

const layoutReadyTimeoutMs = 90_000

async function waitForMarkupLayoutReady(
  page,
  { pageErrors = [], consoleProblems = [] } = {},
) {
  await page
    .waitForFunction(() => window.__markupLayoutReady === true, undefined, {
      timeout: layoutReadyTimeoutMs,
    })
    .catch((error) => {
      error.message += `\nBrowser page errors: ${pageErrors.join('; ') || 'none'}\nBrowser console problems: ${consoleProblems.join('; ') || 'none'}`
      throw error
    })
  const coverLogo = page.locator('.guide-cover [data-guide-logo] img')
  assert.ok((await coverLogo.getAttribute('src')).endsWith('/logo-guide-preview.png'))
  await page.locator('.guide-cover').focus()
  await page.keyboard.press('Enter')
  await page.locator('.guide-cover').waitFor({ state: 'detached' })
}

const vite = await createServer({
  configFile: path.join(frontend, 'vite.config.ts'),
  root: frontend,
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'silent',
})
const base = vite.config.base

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url || '/', 'http://127.0.0.1')
  if (url.pathname === base && !url.searchParams.has('html-proxy')) {
    try {
      const html = await vite.transformIndexHtml(url.pathname, markupLayoutHarness)
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      response.end(html)
    } catch (error) {
      response.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
      response.end(String(error))
    }
    return
  }
  vite.middlewares(request, response, () => {
    response.writeHead(404)
    response.end('Not found')
  })
})

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const address = server.address()
assert.ok(address && typeof address === 'object')
// The fixture document must be inside the same scope as the deployed media worker.
const harnessUrl = `http://127.0.0.1:${address.port}${base}`
if (process.env.CLASS_RECORD_LAYOUT_SERVER_ONLY === '1') {
  console.log(`CLASS_RECORD_LAYOUT_ORIGIN=${harnessUrl}`)
  await new Promise((resolve) => {
    process.once('SIGINT', resolve)
    process.once('SIGTERM', resolve)
  })
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  )
  await vite.close()
  process.exit(0)
}
const systemEdge = await findSystemChromium()
const browser = await chromium.launch({ headless: true, executablePath: systemEdge })


try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } })
  const pageErrors = []
  const consoleProblems = []
  const imageRequests = []
  const storageRequests = []
  const protectedReads = []
  let videoReleased = false
  const videoWaiters = []
  let releaseProgressiveOriginal
  const progressiveOriginalReady = new Promise((resolve) => { releaseProgressiveOriginal = resolve })
  let expectedHarnessNetworkFailures = 0
  page.on('pageerror', (error) => pageErrors.push(error.message))
  page.on('request', (request) => {
    if (request.url().includes('/storage/v1/object/sign/')) {
      storageRequests.push({
        method: request.method(),
        path: new URL(request.url()).pathname,
        url: request.url(),
        resourceType: request.resourceType(),
        postData: request.postData() || '',
      })
    }
    if (request.resourceType() !== 'image') return
    try {
      imageRequests.push(new URL(request.url()).pathname)
    } catch {
      imageRequests.push(request.url())
    }
  })
  await page.route('**/storage/v1/object/sign/**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const corsHeaders = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
    }
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: corsHeaders })
      return
    }
    if (request.method() === 'POST') {
      const requestBody = JSON.parse(request.postData() || '{}')
      const rendition = requestBody.transform ? 'preview' : 'original'
      await route.fulfill({
        status: 200,
        headers: { ...corsHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({
          signedURL: `${url.pathname.replace('/storage/v1', '')}?token=layout-image&rendition=${rendition}`,
        }),
      })
      return
    }
    if (
      request.method() === 'GET' &&
      /\/fixtures\/progressive-(?:original|cancel)\.svg$/u.test(url.pathname) &&
      url.searchParams.get('rendition') === 'original'
    ) {
      if (url.pathname.endsWith('/fixtures/progressive-original.svg')) {
        await progressiveOriginalReady
      } else {
        await new Promise((resolve) => setTimeout(resolve, 180))
      }
    }
    const svg = url.pathname.endsWith('/fixtures/quiz-wide.svg')
      ? '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="600" viewBox="0 0 1200 600"><rect width="1200" height="600" fill="#233a5b"/></svg>'
      : url.pathname.endsWith('/fixtures/quiz-tall.svg')
        ? '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="1200" viewBox="0 0 600 1200"><rect width="600" height="1200" fill="#7a4f68"/></svg>'
        : '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1200" viewBox="0 0 1600 1200"><rect width="1600" height="1200" fill="#233a5b"/><circle cx="800" cy="600" r="320" fill="#7ac7c4"/></svg>'
    await route.fulfill({
      status: 200,
      headers: {
        ...corsHeaders,
        'cache-control': 'public, max-age=3600, immutable',
        'content-type': 'image/svg+xml',
      },
      body: svg,
    })
  })
  await page.route('**/sample.mp4*', async (route) => {
    if (route.request().method() === 'GET' && !videoReleased)
      await new Promise((resolve) => videoWaiters.push(resolve))
    await route.fallback()
  })
  const apiHeaders = {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': '*',
    'content-type': 'application/json',
  }
  await page.context().route('**/functions/v1/archive-media?**', (route) => {
    const request = route.request()
    const asset = new URL(request.url()).searchParams.get('asset')
    if (request.method()==='OPTIONS') return route.fulfill({status:204,headers:apiHeaders})
    assert.equal(request.headers()['x-class-record-access'],'layout-test-token')
    assert.ok(!request.url().includes('layout-test-token'))
    protectedReads.push(asset)
    if (asset?.endsWith('record-media-dimensions.txt')) return route.fulfill({
      headers:apiHeaders,json:{version:1,dimensions:{}}
    })
    return route.fulfill({
      headers:{...apiHeaders,'content-type':'image/svg+xml','cache-control':'private, no-store'},
      body:'<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1200"><rect width="800" height="1200" fill="#779999"/></svg>',
    })
  })
  const mockVersion = (target) => target.route('**/rest/v1/rpc/get_class_data_version', (route) =>
    route.fulfill({ status: route.request().method() === 'OPTIONS' ? 204 : 200, headers: apiHeaders, body: '"1"' }),
  )
  await page.context().route('https://api.github.com/repos/YippeeYi/class', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ stargazers_count: 17 }) }))
  await mockVersion(page)
  await page.route('**/rest/v1/rpc/refresh_invite_access', route => route.fulfill({status:200, headers:apiHeaders,body:'true'}))
  await page.route('**/rest/v1/rpc/get_class_media_location',route=>route.fulfill({headers:apiHeaders,json:route.request().postDataJSON()?.wanted}))
  await page.route('**/rest/v1/rpc/get_class_scan_preview', route => {
    const name=route.request().postDataJSON()?.wanted
    return route.fulfill({headers:apiHeaders,json:name?.replace('record-pages/','record-pages/previews/') || null})
  })
  await page.route('**/rest/v1/rpc/get_class_full_version', route => route.fulfill({status:200,headers:apiHeaders,body:'"1"'}))
  await page.route('**/rest/v1/rpc/get_class_archive_complete_order*', route => route.fulfill({headers:apiHeaders,json:[]}))
  await page.route('**/rest/v1/rpc/has_class_record_admin_access', (route) =>
    route.fulfill({ status: 200, headers: apiHeaders, body: 'true' }),
  )
  await page.route('**/rest/v1/rpc/get_class_paper_members', (route) => route.fulfill({ status: 200, headers: apiHeaders, body: JSON.stringify([{ entity_id: 'r1', page: '1' }, { entity_id: 'r2', page: '1' }, { entity_id: 'r3', page: '2' }]) }))
  for (const table of ['class_page_messages', 'class_archive_supplements']) {
    await page.route(`**/rest/v1/${table}*`, (route) => route.fulfill({ status: 200, headers: apiHeaders, body: '[]' }))
  }
  await page.route('**/rest/v1/class_archive_records*', (route) =>
    route.fulfill({
      status: 200,
      headers: apiHeaders,
      body: JSON.stringify([
        { archive_id: 'r1', visible_order: 1, record_date: '2025-01-01', content: '第一条隐藏记录，继续查看 [[record:r2|第二条记录]]。', hidden: true, attachments: [], raw: {} },
        { archive_id: 'r2', visible_order: 2, record_date: '2025-01-02', content: '第二条隐藏记录', hidden: true, attachments: [], raw: {} },
        { archive_id: 'r3', visible_order: 3, record_date: '2025-01-03', content: '第三条隐藏记录 [[anno:定位后仍可稳定操作弹出内容。|跳转后注释]]，继续查看 [[record:r1|第一条记录]]。', hidden: true, attachments: [], raw: {} },
      ]),
    }),
  )
  await page.route('**/rest/v1/class_record_pages*', (route) =>
    route.fulfill({
      status: 200,
      headers: apiHeaders,
      body: JSON.stringify([
        { page: '1', start_file: 'r1.json', end_file: 'r2.json', image_path: 'images/record-pages/01.jpeg', hidden: false, sort_order: 0, raw: {} },
        { page: '2', start_file: 'r3.json', end_file: 'r3.json', image_path: 'images/record-pages/02.jpeg', hidden: false, sort_order: 1, raw: {} },
      ]),
    }),
  )
  page.on('console', (message) => {
    if (/^Failed to load resource: the server responded with a status of 400/u.test(message.text())) {
      expectedHarnessNetworkFailures += 1
      return
    }
    if (message.type() === 'error' || message.type() === 'warning')
      consoleProblems.push(`${message.type()}: ${message.text()}`)
  })
  await page.goto(harnessUrl, { waitUntil: 'domcontentloaded' })
  await waitForMarkupLayoutReady(page, { pageErrors, consoleProblems })
  assert.deepEqual(pageErrors, [], `browser page errors during initial render: ${pageErrors.join('; ')}`)
  await assertIllustrationLoading(page)
  assert.equal(await page.title(), '编日史')
  for (const route of ['/records', '/person?id=p01', '/credits', '/unknown', '/']) {
    await page.evaluate((nextRoute) => window.__memoryNavigate(nextRoute), route)
    await page.waitForFunction((expected) => window.__memoryLocation === expected, route)
    await page.waitForFunction(() => document.title === '编日史')
  }

  const profanityCase = page.locator('[data-case="profanity"]')
  const profanitySwitch = page.locator('[data-case="guide"] [role="switch"]')
  await profanitySwitch.waitFor({ state: 'visible' })
  assert.equal(
    await profanitySwitch.getAttribute('aria-label'),
    '隐藏所有记录中的脏话',
    'the homepage preference must expose an accessible label',
  )
  assert.match(await profanityCase.innerText(), /过滤：\*\*\*/)
  assert.doesNotMatch(await profanityCase.innerText(), /傻逼/)
  assert.equal(
    await profanityCase.locator('a.person-link').getAttribute('href'),
    '/person?id=sb',
    'text filtering must not mutate reference identifiers',
  )
  assert.equal(await profanitySwitch.isChecked(), true, 'profanity filtering must default to on')
  await profanitySwitch.click()
  assert.match(await profanityCase.innerText(), /过滤：傻逼/)
  assert.equal(
    await page.evaluate(
      () => JSON.parse(localStorage.getItem('classRecord:contentPreferences:v1') || '{}').hideProfanity,
    ),
    false,
    'the homepage preference must persist immediately',
  )
  await profanitySwitch.click()
  assert.match(await profanityCase.innerText(), /过滤：\*\*\*/)

  const quizFormula = page.locator('[data-quiz-formula-fixture]')
  await quizFormula.locator('.record-latex .katex').first().waitFor()
  assert.equal(await quizFormula.locator('.record-latex .katex').count(), 4)
  assert.equal(await quizFormula.locator('.record-latex--block .katex').count(), 1)
  assert.doesNotMatch(await quizFormula.innerText(), /\[\[latex|person:p1/)
  assert.equal(await quizFormula.locator('.quiz-answer-blank').count(), 0)
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: 800 })
    assert.equal(
      await quizFormula.evaluate((element) => element.scrollWidth > element.clientWidth + 1),
      false,
      `${width}px quiz formulas must stay within the question source`,
    )
  }
  await page.setViewportSize({ width: 1280, height: 1000 })

  const quizPage = page.locator('[data-case="quiz-page"]')
  await quizPage.locator('.quiz-question-card').waitFor({ state: 'visible' })
  assert.equal(
    await quizPage.locator('#quiz-answer-feedback').innerText(),
    '选择答案或填写完整内容后提交。',
    'the complete quiz page must render its initial feedback without a runtime error',
  )
  for (const label of ['选择题', '判断题', '记录人', '记录时间', '人名']) {
    await quizPage.getByRole('button', { name: label, exact: true }).click()
  }
  const quizCard = quizPage.locator('.quiz-question-card')
  await quizCard.locator('#quiz-answer').waitFor()
  const quizGeometry = () => quizCard.evaluate(card => {
    const footer = card.querySelector('[data-slot="card-footer"]')
    const feedback = card.querySelector('#quiz-answer-feedback')
    return {
      cardHeight: card.getBoundingClientRect().height,
      parentHeight: card.parentElement.getBoundingClientRect().height,
      headerHeight: card.querySelector('[data-slot="card-header"]').getBoundingClientRect().height,
      contentHeight: card.querySelector('[data-slot="card-content"]').getBoundingClientRect().height,
      footerHeight: footer.getBoundingClientRect().height,
      feedbackHeight: feedback.getBoundingClientRect().height,
      feedbackOverflow: feedback.scrollWidth > feedback.clientWidth + 1,
      feedbackClipped: feedback.scrollHeight > feedback.clientHeight + 1,
      pageOverflow: document.documentElement.scrollWidth > innerWidth + 1,
    }
  })
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: width === 1280 ? 1000 : 800 })
    const before = await quizGeometry()
    assert.equal(await quizPage.locator('[data-slot="card-footer"] button').isVisible(), false)
    await quizPage.getByRole('textbox', { name: '填入完整答案（需完全相同）' }).fill('错误答案')
    await quizPage.getByRole('button', { name: '提交', exact: true }).click()
    await quizPage.getByText('回答错误', { exact: true }).waitFor()
    assert.match(
      await quizPage.locator('.quiz-result-feedback').evaluate(element => getComputedStyle(element).animationName),
      /quiz-result-feedback-in/,
      'answer feedback keeps the existing light entrance animation',
    )
    const wrong = await quizGeometry()
    assert.deepEqual(wrong, before, `${width}px wrong-answer feedback must not resize the card or footer`)
    if (width === 390) await quizPage.screenshot({ path: '/tmp/class-quiz-feedback-mobile.png' })
    assert.equal(await quizPage.getByRole('button', { name: '下一题' }).isVisible(), true)
    await quizPage.locator('.quiz-result-answer strong').evaluate(element => {
      element.textContent = '超长中文English1234567890'.repeat(30)
    })
    const longFeedback = await quizGeometry()
    assert.equal(longFeedback.cardHeight, before.cardHeight, `${width}px long feedback stays inside the card`)
    assert.equal(longFeedback.footerHeight, before.footerHeight, `${width}px long feedback stays inside the footer`)
    assert.equal(longFeedback.feedbackOverflow, false, `${width}px long feedback wraps inside its slot`)
    assert.equal(longFeedback.pageOverflow, false, `${width}px long feedback does not overflow the page`)
    assert.equal(
      await quizPage.locator('#quiz-answer-feedback').evaluate(element => {
        element.scrollTop = element.scrollHeight
        return element.scrollTop > 0
      }),
      true,
      `${width}px long feedback remains readable within its reserved slot`,
    )
    await quizPage.getByRole('button', { name: '下一题' }).click()
    await quizPage.locator('#quiz-answer').waitFor()
    assert.deepEqual(await quizGeometry(), before, `${width}px changing questions keeps the reserved feedback geometry`)
    await quizPage.getByRole('textbox', { name: '填入完整答案（需完全相同）' }).fill('一句话')
    await quizPage.getByRole('button', { name: '提交', exact: true }).click()
    await quizPage.getByText('回答正确', { exact: true }).waitFor()
    assert.deepEqual(await quizGeometry(), before, `${width}px correct-answer feedback must not resize the card or footer`)
    await quizPage.getByRole('button', { name: '下一题' }).click()
    await quizPage.locator('#quiz-answer').waitFor()
  }
  await page.setViewportSize({ width: 1280, height: 1000 })

  await page.waitForFunction(() =>
    [...document.querySelectorAll('[data-secret-image-case] img[alt="题目插图"]')].every(
      (image) => image.naturalWidth > 0 && getComputedStyle(image).opacity === '1',
    ),
  )
  const readSecretImageGeometry = () =>
    page.locator('[data-secret-image-case]').evaluateAll((cases) =>
      cases.map((item) => {
        const trigger = item.querySelector('button[aria-label="查看题目插图大图"]')
        const frame = trigger?.firstElementChild
        const image = frame?.querySelector('img[alt="题目插图"]')
        const itemBounds = item.getBoundingClientRect()
        const triggerBounds = trigger?.getBoundingClientRect()
        const frameBounds = frame?.getBoundingClientRect()
        const imageBounds = image?.getBoundingClientRect()
        return {
          id: item.getAttribute('data-secret-image-case'),
          itemWidth: itemBounds.width,
          centerDelta: triggerBounds
            ? Math.abs(
                triggerBounds.left + triggerBounds.width / 2 -
                  (itemBounds.left + itemBounds.width / 2),
              )
            : Number.POSITIVE_INFINITY,
          triggerWidth: triggerBounds?.width || 0,
          triggerHeight: triggerBounds?.height || 0,
          frameWidth: frameBounds?.width || 0,
          frameHeight: frameBounds?.height || 0,
          imageWidth: imageBounds?.width || 0,
          imageHeight: imageBounds?.height || 0,
          overflow: frame ? frame.scrollWidth - frame.clientWidth : Number.POSITIVE_INFINITY,
        }
      }),
    )
  const assertSecretImageGeometry = (geometry, label) => {
    assert.equal(geometry.length, 2, `${label} must render both hidden-image aspect ratios`)
    for (const item of geometry) {
      assert.ok(item.centerDelta <= 1, `${label} ${item.id} hidden image must be horizontally centered: ${JSON.stringify(item)}`)
      assert.ok(
        Math.abs(item.triggerWidth - item.frameWidth) <= 2.1 &&
          Math.abs(item.triggerHeight - item.frameHeight) <= 2.1,
        `${label} ${item.id} clickable frame must tightly wrap the displayed image: ${JSON.stringify(item)}`,
      )
      assert.ok(
        Math.abs(item.frameWidth - item.imageWidth) <= 1 &&
          Math.abs(item.frameHeight - item.imageHeight) <= 1,
        `${label} ${item.id} preview must fill its aspect-ratio frame without extra blank space: ${JSON.stringify(item)}`,
      )
      assert.ok(item.triggerWidth < item.itemWidth - 16, `${label} ${item.id} frame must not be forced to the full content width`)
      assert.ok(item.overflow <= 1, `${label} ${item.id} hidden image must not overflow its frame`)
    }
    const wide = geometry.find((item) => item.id === 'wide')
    const tall = geometry.find((item) => item.id === 'tall')
    assert.ok(wide && Math.abs(wide.imageWidth / wide.imageHeight - 2) <= 0.02)
    assert.ok(tall && Math.abs(tall.imageWidth / tall.imageHeight - 0.5) <= 0.02)
  }
  assertSecretImageGeometry(await readSecretImageGeometry(), '1280px')
  for (const name of ['quiz-wide.svg', 'quiz-tall.svg']) {
    const requestPath = `/storage/v1/object/sign/classrecord-private/fixtures/${name}`
    const signs = storageRequests.filter(
      (request) => request.method === 'POST' && request.path === requestPath,
    )
    assert.equal(signs.length, 1, `${name} compressed preview must be signed exactly once`)
    assert.equal(JSON.parse(signs[0].postData).transform?.width, 960)
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(50)
  assertSecretImageGeometry(await readSecretImageGeometry(), '390px')
  await page.setViewportSize({ width: 1280, height: 1000 })
  await page.waitForTimeout(50)
  const wideSecretTrigger = page
    .locator('[data-secret-image-case="wide"]')
    .getByRole('button', { name: '查看题目插图大图' })
  await wideSecretTrigger.click()
  const secretImageDialog = page.locator('.image-viewer-dialog[data-slot="dialog-content"]')
  await secretImageDialog.waitFor({ state: 'visible' })
  await page.waitForFunction(() =>
    document
      .querySelector('.image-viewer-dialog img[alt="题目插图"]')
      ?.src.includes('/fixtures/quiz-wide.svg'),
  )
  const wideSecretPath = '/storage/v1/object/sign/classrecord-private/fixtures/quiz-wide.svg'
  const wideOriginalSigns = storageRequests.filter(
    (request) =>
      request.method === 'POST' &&
      request.path === wideSecretPath &&
      !JSON.parse(request.postData).transform,
  )
  assert.equal(wideOriginalSigns.length, 1, 'opening one hidden image must sign only its matching original')
  assert.equal(
    storageRequests.filter(
      (request) =>
        request.method === 'POST' &&
        request.path.endsWith('/fixtures/quiz-tall.svg') &&
        !JSON.parse(request.postData).transform,
    ).length,
    0,
    'opening the wide hidden image must not sign another hidden image original',
  )
  await page.getByRole('button', { name: '关闭大图' }).click()
  await secretImageDialog.waitFor({ state: 'hidden' })
  await wideSecretTrigger.click()
  await secretImageDialog.waitFor({ state: 'visible' })
  assert.match(
    (await secretImageDialog.locator('img[alt="题目插图"]').getAttribute('src')) || '',
    /rendition=original/,
    'reopening a decoded hidden image must display the cached original immediately',
  )
  await page.waitForFunction(() =>
    document
      .querySelector('.image-viewer-dialog img[alt="题目插图"]')
      ?.src.includes('/fixtures/quiz-wide.svg'),
  )
  assert.equal(
    storageRequests.filter(
      (request) =>
        request.method === 'POST' &&
        request.path === wideSecretPath &&
        !JSON.parse(request.postData).transform,
    ).length,
    1,
    'reopening a hidden image must reuse its signed original URL during the same session',
  )
  await page.getByRole('button', { name: '关闭大图' }).click()
  await secretImageDialog.waitFor({ state: 'hidden' })

  const segmentedMotionFixture = page.getByRole('tablist', { name: '分段切换动画测试' })
  const firstSegment = segmentedMotionFixture.getByRole('tab', { name: '第一个模式' })
  const secondSegment = segmentedMotionFixture.getByRole('tab', { name: '第二个模式' })
  const readSegmentedAlignment = () => segmentedMotionFixture.evaluate((list) => {
    const indicator = list.querySelector('.app-selection-indicator')?.getBoundingClientRect()
    const active = list.querySelector('[data-slot="tabs-trigger"][data-active]')?.getBoundingClientRect()
    return {
      activeLabel: list.querySelector('[data-slot="tabs-trigger"][data-active]')?.textContent?.trim(),
      centerDelta: indicator && active
        ? Math.abs(indicator.left + indicator.width / 2 - (active.left + active.width / 2))
        : Number.POSITIVE_INFINITY,
      sizeDelta: indicator && active
        ? Math.max(Math.abs(indicator.width - active.width), Math.abs(indicator.height - active.height))
        : Number.POSITIVE_INFINITY,
      switching: list.hasAttribute('data-selection-switching'),
      animationIds: list.getAnimations({ subtree: true }).map((animation) => animation.id).filter(Boolean),
    }
  })
  const initialSegmentedAlignment = await readSegmentedAlignment()
  assert.equal(initialSegmentedAlignment.activeLabel, '第一个模式')
  assert.ok(initialSegmentedAlignment.centerDelta <= 1 && initialSegmentedAlignment.sizeDelta <= 1)
  await secondSegment.click()
  const movingSegmentedState = await readSegmentedAlignment()
  assert.equal(movingSegmentedState.switching, true)
  assert.deepEqual(movingSegmentedState.animationIds, ['app-selection-move'])
  await firstSegment.click()
  await secondSegment.click()
  await firstSegment.click()
  const interruptedSegmentedState = await readSegmentedAlignment()
  assert.equal(interruptedSegmentedState.activeLabel, '第一个模式')
  assert.ok(
    interruptedSegmentedState.animationIds.length <= 1,
    `rapid segmented switching must retain one interruptible animation: ${JSON.stringify(interruptedSegmentedState)}`,
  )
  await page.waitForTimeout(260)
  const settledSegmentedAlignment = await readSegmentedAlignment()
  assert.ok(
    settledSegmentedAlignment.centerDelta <= 1 && settledSegmentedAlignment.sizeDelta <= 1,
    `the moving selected surface must settle exactly on its shadcn trigger: ${JSON.stringify(settledSegmentedAlignment)}`,
  )
  await page.locator('[data-segmented-motion-fixture]').evaluate((fixture) => {
    fixture.style.width = '17rem'
  })
  await page.waitForTimeout(50)
  const resizedSegmentedAlignment = await readSegmentedAlignment()
  assert.ok(
    resizedSegmentedAlignment.centerDelta <= 1 && resizedSegmentedAlignment.sizeDelta <= 1,
    `the selected surface must remeasure its real trigger after responsive resizing: ${JSON.stringify(resizedSegmentedAlignment)}`,
  )
  await page.locator('[data-segmented-motion-fixture]').evaluate((fixture) => {
    fixture.style.width = '24rem'
  })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await secondSegment.click()
  const reducedSegmentedState = await readSegmentedAlignment()
  assert.equal(reducedSegmentedState.switching, false)
  assert.deepEqual(reducedSegmentedState.animationIds, [])
  await page.emulateMedia({ reducedMotion: 'no-preference' })

  const orderControlState = (control) =>
    control.evaluate((list) => {
      const indicator = list.querySelector('.app-selection-indicator')?.getBoundingClientRect()
      const active = list.querySelector('[data-slot="tabs-trigger"][data-active]')?.getBoundingClientRect()
      return {
        active: list.querySelector('[data-slot="tabs-trigger"][data-active]')?.textContent?.trim(),
        centerDelta: indicator && active
          ? Math.abs(indicator.left + indicator.width / 2 - (active.left + active.width / 2))
          : Number.POSITIVE_INFINITY,
        sizeDelta: indicator && active
          ? Math.max(Math.abs(indicator.width - active.width), Math.abs(indicator.height - active.height))
          : Number.POSITIVE_INFINITY,
        switching: list.hasAttribute('data-selection-switching'),
        animationIds: list.getAnimations({ subtree: true }).map((animation) => animation.id).filter(Boolean),
      }
    })

  const peopleFixture = page.locator('[data-case="people"]')
  const peopleOrderControls = peopleFixture.getByRole('tablist', { name: /显示顺序/ })
  assert.equal(
    await peopleOrderControls.count(),
    await peopleFixture.locator('[data-people-role]').count(),
    'every visible people-list section must expose the shared order control',
  )
  const studentOrderControl = peopleFixture.getByRole('tablist', { name: '同学显示顺序' })
  const studentNames = () =>
    peopleFixture
      .locator('[data-people-role="student"] tbody tr a')
      .evaluateAll((links) => links.map((link) => link.textContent?.trim()))
  assert.deepEqual(await studentNames(), ['人物一', '人物二'])
  assert.equal((await orderControlState(studentOrderControl)).active, '正序')
  await studentOrderControl.getByRole('tab', { name: '逆序' }).click()
  const movingStudentOrder = await orderControlState(studentOrderControl)
  assert.equal(movingStudentOrder.switching, true)
  assert.deepEqual(movingStudentOrder.animationIds, ['app-selection-move'])
  assert.deepEqual(await studentNames(), ['人物二', '人物一'])
  await page.waitForTimeout(260)
  const settledStudentOrder = await orderControlState(studentOrderControl)
  assert.ok(
    settledStudentOrder.centerDelta <= 1 && settledStudentOrder.sizeDelta <= 1,
    `student order selection did not settle: ${JSON.stringify(settledStudentOrder)}`,
  )

  const teacherOrderControl = peopleFixture.getByRole('tablist', { name: '老师显示顺序' })
  assert.equal((await orderControlState(teacherOrderControl)).active, '正序')
  await teacherOrderControl.getByRole('tab', { name: '逆序' }).click()
  assert.equal((await orderControlState(teacherOrderControl)).switching, true)
  await page.waitForTimeout(260)
  const settledTeacherOrder = await orderControlState(teacherOrderControl)
  assert.ok(
    settledTeacherOrder.centerDelta <= 1 && settledTeacherOrder.sizeDelta <= 1,
    `teacher order selection did not settle: ${JSON.stringify(settledTeacherOrder)}`,
  )

  await page.evaluate(() => window.__memoryNavigate('/person?id=p1'))
  await page.waitForFunction(() => window.__memoryLocation === '/person?id=p1')
  await page.waitForFunction(() => document.title === '编日史')
  const personFixture = page.locator('[data-case="person"]')
  const personOrderControl = personFixture.getByRole('tablist', {
    name: '人物相关记录显示顺序',
  })
  await personOrderControl.waitFor({ state: 'visible' })
  assert.equal((await orderControlState(personOrderControl)).active, '逆序')
  await personOrderControl.getByRole('tab', { name: '正序' }).click()
  const movingPersonOrder = await orderControlState(personOrderControl)
  assert.equal(movingPersonOrder.switching, true)
  assert.deepEqual(movingPersonOrder.animationIds, ['app-selection-move'])
  await page.waitForTimeout(260)
  const settledPersonOrder = await orderControlState(personOrderControl)
  assert.ok(
    settledPersonOrder.centerDelta <= 1 && settledPersonOrder.sizeDelta <= 1,
    `person order selection did not settle: ${JSON.stringify(settledPersonOrder)}`,
  )
  await page.evaluate(() => window.__memoryNavigate('/'))
  await page.waitForFunction(() => window.__memoryLocation === '/')
  await page.waitForFunction(() => document.title === '编日史')

  const nestedRedaction = page.locator('[data-case="nested-redaction"] .record-redacted')
  assert.equal(await nestedRedaction.evaluate((element) => getComputedStyle(element).borderRadius), '0px', 'redaction must keep square corners')
  const nestedRedactionLink = nestedRedaction.locator('.markup-link').first()
  const concealedNestedRedaction = await nestedRedactionLink.evaluate((link) => ({
    color: getComputedStyle(link).color,
    decoration: getComputedStyle(link).textDecorationColor,
  }))
  assert.match(
    concealedNestedRedaction.color,
    /(?:rgba\(0, 0, 0, 0\)|\/ 0\))$/,
    `nested reference color must remain concealed by its parent redaction: ${JSON.stringify(concealedNestedRedaction)}`,
  )
  await nestedRedaction.hover()
  const revealedNestedRedaction = await nestedRedactionLink.evaluate((link) => ({
    color: getComputedStyle(link).color,
    decoration: getComputedStyle(link).textDecorationColor,
  }))
  assert.notEqual(
    revealedNestedRedaction.color,
    concealedNestedRedaction.color,
    'hovering a redaction must reveal the recursively rendered reference without replacing it',
  )
  await page.mouse.move(4, 4)

  await page.evaluate(() => window.__memoryNavigate('/records?view=written'))
  await page.waitForFunction(() => window.__memoryLocation === '/records')
  const recordsFixture = page.locator('[data-case="records"]')
  await page.setViewportSize({ width: 600, height: 1000 })
  await page.waitForTimeout(50)
  const recordOrderTabs = recordsFixture.getByRole('tablist', { name: '记录显示顺序' })
  const visibleRecordIds = () =>
    recordsFixture.locator('.record-surface').evaluateAll((records) => records.map((record) => record.id))
  assert.deepEqual(await visibleRecordIds(), ['record-r3', 'record-r2', 'record-r1'])
  await recordOrderTabs.getByRole('tab', { name: '正序' }).click()
  assert.deepEqual(await visibleRecordIds(), ['record-r1', 'record-r2', 'record-r3'])
  await recordOrderTabs.getByRole('tab', { name: '逆序' }).click()
  assert.deepEqual(await visibleRecordIds(), ['record-r3', 'record-r2', 'record-r1'])

  assert.equal(
    await recordsFixture.getByRole('tablist', { name: '记录显示模式' }).count(),
    0,
    'ordinary sessions must ignore direct written URLs and not expose the list/written mode control',
  )
  await page.keyboard.type('qibaishihuaxia')
  await recordsFixture.getByText('隐藏记录模式').waitFor({ state: 'visible' })
  const recordModeTabs = recordsFixture.getByRole('tablist', { name: '记录显示模式' })
  const recordControlRoot = recordsFixture.locator('.record-view-controls')
  const initialRecordControls = await recordControlRoot.evaluate((root) => {
    const mode = root.querySelector('.record-view-mode-control')
    const order = root.querySelector('.record-view-order-control')
    return {
      modeLeft: mode.getBoundingClientRect().left,
      orderLeft: order.getBoundingClientRect().left,
      modeRight: mode.getBoundingClientRect().right,
      orderRight: order.getBoundingClientRect().right,
    }
  })
  await recordModeTabs.getByRole('tab', { name: '书面记录' }).click()
  await recordControlRoot.waitFor({ state: 'visible' })
  await page.waitForFunction(
    () => document.querySelector('.record-view-controls')?.getAttribute('data-view') === 'written',
  )
  await page.waitForTimeout(32)
  const forwardControlMotion = await recordControlRoot.evaluate((root) => {
    const mode = root.querySelector('.record-view-mode-control')
    const order = root.querySelector('.record-view-order-control')
    const inner = root.querySelector('[aria-label="记录显示模式"]')
    return {
      orderMounted: Boolean(order),
      orderDisplay: getComputedStyle(order).display,
      orderOpacity: Number(getComputedStyle(order).opacity),
      outerAnimations: mode.getAnimations().length,
      orderAnimations: order.getAnimations().length,
      innerAnimationIds: inner
        .getAnimations({ subtree: true })
        .map((animation) => animation.id)
        .filter(Boolean),
    }
  })
  assert.equal(forwardControlMotion.orderMounted, true, 'order controls must stay mounted while covered')
  assert.notEqual(forwardControlMotion.orderDisplay, 'none', 'order controls must fade without display removal')
  assert.ok(
    forwardControlMotion.outerAnimations >= 1 && forwardControlMotion.orderAnimations >= 1,
    `outer and order controls must animate together: ${JSON.stringify(forwardControlMotion)}`,
  )
  assert.deepEqual(
    forwardControlMotion.innerAnimationIds,
    ['app-selection-move'],
    'the original inner selected-box animation must run at the same time',
  )
  await page.waitForTimeout(220)
  const writtenRecordControls = await recordControlRoot.evaluate((root) => {
    const mode = root.querySelector('.record-view-mode-control')
    const order = root.querySelector('.record-view-order-control')
    return {
      modeLeft: mode.getBoundingClientRect().left,
      modeRight: mode.getBoundingClientRect().right,
      orderOpacity: Number(getComputedStyle(order).opacity),
    }
  })
  assert.ok(
    Math.abs(writtenRecordControls.modeRight - initialRecordControls.orderRight) <= 1 &&
      writtenRecordControls.modeLeft < initialRecordControls.orderLeft,
    `the wider outer mode box must align to the order control's right edge without overshooting: ${JSON.stringify({ initialRecordControls, writtenRecordControls })}`,
  )
  assert.equal(writtenRecordControls.orderOpacity, 0)
  await recordModeTabs.getByRole('tab', { name: '按条记录' }).click()
  await page.waitForFunction(
    () => document.querySelector('.record-view-controls')?.getAttribute('data-view') === 'list',
  )
  await page.waitForTimeout(32)
  const reverseControlMotion = await recordControlRoot.evaluate((root) => ({
    outerAnimations: root.querySelector('.record-view-mode-control').getAnimations().length,
    orderAnimations: root.querySelector('.record-view-order-control').getAnimations().length,
    orderDisplay: getComputedStyle(root.querySelector('.record-view-order-control')).display,
    innerAnimationIds: root
      .querySelector('[aria-label="记录显示模式"]')
      .getAnimations({ subtree: true })
      .map((animation) => animation.id)
      .filter(Boolean),
  }))
  assert.notEqual(reverseControlMotion.orderDisplay, 'none')
  assert.ok(reverseControlMotion.outerAnimations >= 1 && reverseControlMotion.orderAnimations >= 1)
  assert.deepEqual(reverseControlMotion.innerAnimationIds, ['app-selection-move'])
  await page.waitForTimeout(220)
  const restoredRecordControls = await recordControlRoot.evaluate((root) => ({
    modeLeft: root.querySelector('.record-view-mode-control').getBoundingClientRect().left,
    orderOpacity: Number(getComputedStyle(root.querySelector('.record-view-order-control')).opacity),
  }))
  assert.ok(Math.abs(restoredRecordControls.modeLeft - initialRecordControls.modeLeft) <= 1)
  assert.equal(restoredRecordControls.orderOpacity, 1)

  await page.setViewportSize({ width: 1280, height: 1000 })
  await page.waitForTimeout(50)
  const sourceJump = recordsFixture.getByRole('button', {
    name: '在书面记录中查看2025-01-03',
  })
  await sourceJump.scrollIntoViewIfNeeded()
  await sourceJump.hover()
  const sourceJumpBounds = await sourceJump.boundingBox()
  assert.ok(sourceJumpBounds, 'record source control must be visible before its real pointer click')
  await page.evaluate(() => {
    window.__recordNativeScrollTo = window.scrollTo.bind(window)
    window.__recordScrollCalls = []
    window.scrollTo = (...args) => {
      window.__recordScrollCalls.push({ args, current: window.scrollY, time: performance.now() })
      return window.__recordNativeScrollTo(...args)
    }
    window.__recordScrollSamples = [window.scrollY]
    window.__recordScrollListener = () => window.__recordScrollSamples.push(window.scrollY)
    window.addEventListener('scroll', window.__recordScrollListener, { passive: true })
  })
  await page.mouse.click(
    sourceJumpBounds.x + sourceJumpBounds.width / 2,
    sourceJumpBounds.y + sourceJumpBounds.height / 2,
  )
  await recordsFixture.locator('#record-r3').waitFor({ state: 'visible' })
  await page.locator('[data-record-jump-actions]').waitFor({ state: 'visible' }).catch(async error => {
    const state = await page.evaluate(() => ({
      route: window.__memoryLocation,
      hash: window.location.hash,
      scrollY,
      active: document.documentElement.dataset.recordJumpActive,
      history: window.__recordScrollCalls,
      written: Boolean(document.querySelector('.written-record-content')),
      target: document.getElementById('record-r3')?.getBoundingClientRect().top,
    }))
    throw new Error(JSON.stringify(state), { cause: error })
  })
  const recordJumpLocation = await page.evaluate(() => window.__memoryLocation)
  assert.equal(
    recordJumpLocation,
    '/records?view=written',
    'client routing must not publish a live fragment before the target is measured',
  )
  assert.equal(
    await page.evaluate(() => window.location.hash),
    '#record-r3',
    'the shareable fragment must be written only after exact positioning',
  )
  assert.equal(
    await recordsFixture.getByText('未找到要跳转的记录，请检查来源是否仍然存在。').count(),
    0,
    'same-route list-to-written source jumps must not discard their anchor before written data loads',
  )
  assert.match(
    (await recordsFixture.getByText(/第 2 页/).first().textContent()) || '',
    /第 2 页/,
    'a source jump must switch to the written page that actually contains the record',
  )
  // Page selection and anchor positioning do not wait for the worker to decode the scan.
  const workerUrl = new URL('archive-media-worker.js', harnessUrl).href
  await page.waitForFunction((url) => navigator.serviceWorker.controller?.scriptURL === url, workerUrl)
  const inlinePreview = recordsFixture.locator('.written-record-image img')
  await inlinePreview.waitFor({state:'visible'})
  await inlinePreview.evaluate(image => image.decode())
  assert.ok((await inlinePreview.getAttribute('src'))?.startsWith(new URL('_archive_media/', harnessUrl).href),
    'the inline scan must be loaded through an opaque handle in the deployed worker scope')
  assert.ok(protectedReads.includes('images/record-pages/previews/02.jpeg'), 'the visible written page requests its compressed rendition through the authenticated stream')
  assert.ok(!protectedReads.includes('images/record-pages/02.jpeg'), 'inline rendering leaves the original unread')
  const writtenPageSelector = recordsFixture.getByLabel('跳转书面页')
  assert.match(
    (await writtenPageSelector.textContent()) || '',
    /第 2 页/,
    'the written page selector must display the actual one-based page instead of its zero-based index',
  )
  const initialJumpHighlight = await recordsFixture.locator('#record-r3').evaluate((target) => {
    const style = getComputedStyle(target)
    return {
      active: target.getAttribute('data-record-jump-highlight'),
      cycle: target.getAttribute('data-record-jump-cycle'),
      borderStyle: style.borderStyle,
      borderWidth: style.borderWidth,
      borderColor: style.borderColor,
      backgroundColor: style.backgroundColor,
      boxShadow: style.boxShadow,
    }
  })
  assert.equal(
    initialJumpHighlight.active,
    'true',
    'the located record must expose one semantic highlight state after scrolling settles',
  )
  assert.equal(
    initialJumpHighlight.borderStyle,
    'solid',
    'the located record highlight must retain its real material boundary',
  )
  assert.ok(
    Number.parseFloat(initialJumpHighlight.borderWidth) >= 1,
    `the located record highlight must be clearly visible: ${JSON.stringify(initialJumpHighlight)}`,
  )
  assert.doesNotMatch(
    initialJumpHighlight.borderColor,
    /(?:\/ 0\)|, 0\))$/,
    `the located record highlight must retain theme color: ${JSON.stringify(initialJumpHighlight)}`,
  )
  assert.equal(
    initialJumpHighlight.boxShadow,
    'none',
    'the located record highlight must not use an outer shadow that a scroll container can clip',
  )
  assert.doesNotMatch(
    initialJumpHighlight.backgroundColor,
    /(?:\/ 0\)|, 0\))$/,
    'the located record highlight must reinforce its real border with an in-box surface tint',
  )
  const recordScrollTrajectory = await page.evaluate(() => {
    window.removeEventListener('scroll', window.__recordScrollListener)
    const samples = window.__recordScrollSamples || []
    const calls = window.__recordScrollCalls || []
    window.scrollTo = window.__recordNativeScrollTo
    const viewportHeight = window.visualViewport?.height || window.innerHeight
    return {
      samples,
      calls,
      maximum: Math.max(0, document.documentElement.scrollHeight - viewportHeight),
    }
  })
  assert.ok(recordScrollTrajectory.samples.length >= 1, 'record positioning must expose a stable scroll sample')
  assert.equal(recordScrollTrajectory.calls.length, 1, `record positioning must issue one window.scrollTo call: ${JSON.stringify(recordScrollTrajectory)}`)
  assert.equal(recordScrollTrajectory.calls[0]?.args?.[0]?.behavior, 'smooth', 'the single record scroll must remain browser-native smooth movement')
  const recordScrollStart = recordScrollTrajectory.samples[0]
  const recordScrollEnd = recordScrollTrajectory.samples.at(-1)
  assert.ok(
    recordScrollTrajectory.samples.every(
      (value) => value >= -1 && value <= recordScrollTrajectory.maximum + 1,
    ),
    `record positioning must stay inside the real document range: ${JSON.stringify(recordScrollTrajectory)}`,
  )
  if (recordScrollEnd >= recordScrollStart) {
    assert.ok(
      Math.min(...recordScrollTrajectory.samples) >= recordScrollStart - 1 &&
        Math.max(...recordScrollTrajectory.samples) <= recordScrollEnd + 1,
      `record positioning must not overshoot and rebound: ${JSON.stringify(recordScrollTrajectory)}`,
    )
  } else {
    assert.ok(
      Math.max(...recordScrollTrajectory.samples) <= recordScrollStart + 1 &&
        Math.min(...recordScrollTrajectory.samples) >= recordScrollEnd - 1,
      `record positioning must not undershoot and rebound: ${JSON.stringify(recordScrollTrajectory)}`,
    )
  }
  const stayAtTarget = page.getByRole('button', { name: '留在此处' })
  await stayAtTarget.scrollIntoViewIfNeeded()
  const scrollBeforePanelClose = await page.evaluate(() => window.scrollY)
  await recordsFixture.locator('#record-r3').evaluate((target) => {
    const transitions = []
    const capture = () => {
      transitions.push({
        at: performance.now(),
        highlight: target.getAttribute('data-record-jump-highlight'),
        pending: target.getAttribute('data-record-jump-pending-fade'),
        fading: target.getAttribute('data-record-jump-fading'),
      })
    }
    const observer = new MutationObserver(capture)
    observer.observe(target, {
      attributes: true,
      attributeFilter: [
        'data-record-jump-highlight',
        'data-record-jump-pending-fade',
        'data-record-jump-fading',
      ],
    })
    window.__recordJumpFadeObserver = observer
    window.__recordJumpFadeTransitions = transitions
    capture()
  })
  await stayAtTarget.click()
  await page.locator('[data-record-jump-actions]').waitFor({ state: 'detached' })
  const panelCloseState = await page.evaluate(() => ({
    scrollY: window.scrollY,
    focusedId: document.activeElement?.id || '',
    highlight: document.querySelector('#record-r3')?.getAttribute('data-record-jump-highlight'),
    highlightPending: document
      .querySelector('#record-r3')
      ?.getAttribute('data-record-jump-pending-fade'),
    highlightAnimation: document.querySelector('#record-r3')
      ? getComputedStyle(document.querySelector('#record-r3')).animationName
      : '',
  }))
  assert.ok(
    Math.abs(panelCloseState.scrollY - scrollBeforePanelClose) <= 1,
    `closing the jump actions must preserve target scroll: ${JSON.stringify({ scrollBeforePanelClose, panelCloseState })}`,
  )
  assert.equal(
    panelCloseState.focusedId,
    'record-r3',
    'closing the jump actions must leave focus on the visible record',
  )
  assert.equal(
    panelCloseState.highlight,
    'true',
    'closing the jump actions must expose a fresh visible target highlight',
  )
  await page.waitForFunction(
    () =>
      document.querySelector('#record-r3')?.getAttribute('data-record-jump-fading') === 'true',
  )
  const highlightTransitions = await page.evaluate(() => {
    window.__recordJumpFadeObserver?.disconnect()
    const transitions = window.__recordJumpFadeTransitions || []
    delete window.__recordJumpFadeObserver
    delete window.__recordJumpFadeTransitions
    return transitions
  })
  const pendingTransition = highlightTransitions.find((transition) => transition.pending === 'true')
  const fadingTransition = highlightTransitions.find((transition) => transition.fading === 'true')
  assert.ok(
    pendingTransition,
    `the visible record highlight must enter its hold state: ${JSON.stringify(highlightTransitions)}`,
  )
  assert.ok(
    fadingTransition && fadingTransition.at - pendingTransition.at >= 500,
    `the visible record highlight must hold before its fade begins: ${JSON.stringify(highlightTransitions)}`,
  )
  const postJumpScroll = panelCloseState.scrollY
  const postJumpAnnotation = recordsFixture
    .locator('#record-r3')
    .getByRole('button', { name: '跳转后注释' })
  await postJumpAnnotation.hover()
  await page.locator('.record-annotation-popup[data-open]').waitFor({ state: 'visible' })
  assert.ok(
    Math.abs((await page.evaluate(() => window.scrollY)) - postJumpScroll) <= 1,
    'opening a popover immediately after record location must not move the document',
  )
  await page.mouse.move(4, 4)
  await page.locator('.record-annotation-popup[data-open]').waitFor({ state: 'hidden' })
  const locatedRecordGeometry = await recordsFixture.locator('#record-r3').evaluate((target) => {
    const bounds = target.getBoundingClientRect()
    const viewportHeight = window.visualViewport?.height || window.innerHeight
    return {
      top: bounds.top,
      bottom: bounds.bottom,
      viewportHeight,
      scrollY: window.scrollY,
      maximumScroll: Math.max(0, document.documentElement.scrollHeight - viewportHeight),
    }
  })
  assert.ok(
    locatedRecordGeometry.top >= -1 && locatedRecordGeometry.bottom <= locatedRecordGeometry.viewportHeight + 1,
    `the written record target must settle inside the real viewport: ${JSON.stringify(locatedRecordGeometry)}`,
  )
  assert.ok(
    locatedRecordGeometry.scrollY <= locatedRecordGeometry.maximumScroll + 1,
    `record location must not exceed the real document scroll range: ${JSON.stringify(locatedRecordGeometry)}`,
  )

  for (const [sourceId, linkName, targetId] of [
    ['record-r3', '第一条记录', 'record-r1'],
    ['record-r1', '第二条记录', 'record-r2'],
  ]) {
    const repeatLink = recordsFixture
      .locator(`#${sourceId} .record-link`)
      .filter({ hasText: linkName })
    await repeatLink.scrollIntoViewIfNeeded()
    const repeatLinkBounds = await repeatLink.boundingBox()
    assert.ok(repeatLinkBounds, `${sourceId} link must be visible before jumping to ${targetId}`)
    await page.evaluate(() => {
      window.__recordRepeatSamples = [window.scrollY]
      window.__recordRepeatListener = () => window.__recordRepeatSamples.push(window.scrollY)
      window.addEventListener('scroll', window.__recordRepeatListener, { passive: true })
    })
    await page.mouse.click(
      repeatLinkBounds.x + repeatLinkBounds.width / 2,
      repeatLinkBounds.y + repeatLinkBounds.height / 2,
    )
    await recordsFixture.locator(`#${targetId}`).waitFor({ state: 'visible' })
    await page.locator('[data-record-jump-actions]').waitFor({ state: 'visible' })
    const repeatTrajectory = await page.evaluate(() => {
      window.removeEventListener('scroll', window.__recordRepeatListener)
      const samples = window.__recordRepeatSamples || []
      const viewportHeight = window.visualViewport?.height || window.innerHeight
      return {
        samples,
        maximum: Math.max(0, document.documentElement.scrollHeight - viewportHeight),
      }
    })
    const repeatStart = repeatTrajectory.samples[0]
    const repeatEnd = repeatTrajectory.samples.at(-1)
    assert.ok(
      repeatTrajectory.samples.every(
        (value) => value >= -1 && value <= repeatTrajectory.maximum + 1,
      ),
      `repeated jump to ${targetId} must stay inside the document: ${JSON.stringify(repeatTrajectory)}`,
    )
    if (repeatEnd >= repeatStart) {
      assert.ok(
        Math.min(...repeatTrajectory.samples) >= repeatStart - 1 &&
          Math.max(...repeatTrajectory.samples) <= repeatEnd + 1,
        `repeated jump to ${targetId} must move downward without overshoot: ${JSON.stringify(repeatTrajectory)}`,
      )
    } else {
      assert.ok(
        Math.max(...repeatTrajectory.samples) <= repeatStart + 1 &&
          Math.min(...repeatTrajectory.samples) >= repeatEnd - 1,
        `repeated jump to ${targetId} must move upward without rebound: ${JSON.stringify(repeatTrajectory)}`,
      )
    }
    const stayButton = page.getByRole('button', { name: '留在此处' })
    await stayButton.scrollIntoViewIfNeeded()
    const beforeClose = await page.evaluate(() => window.scrollY)
    await stayButton.click()
    await page.locator('[data-record-jump-actions]').waitFor({ state: 'detached' })
    const afterClose = await page.evaluate(() => ({
      scrollY: window.scrollY,
      focusedId: document.activeElement?.id || '',
      maximum: Math.max(
        0,
        document.documentElement.scrollHeight -
          (window.visualViewport?.height || window.innerHeight),
      ),
    }))
    assert.ok(
      Math.abs(afterClose.scrollY - beforeClose) <= 1,
      `repeated record jump action close must preserve scroll: ${JSON.stringify({ sourceId, targetId, beforeClose, afterClose })}`,
    )
    assert.equal(afterClose.focusedId, targetId, `repeated record jump must focus ${targetId}`)
    assert.ok(
      afterClose.scrollY >= -1 && afterClose.scrollY <= afterClose.maximum + 1,
      `repeated record jump must stay inside the document: ${JSON.stringify({ targetId, afterClose })}`,
    )
  }

  for (const width of [1280, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 1000 })
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    const layout = await page.evaluate(() => ({
      documentOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      tables: [...document.querySelectorAll('.record-table-scroll')].map((wrapper) => {
        const table = wrapper.querySelector('table')
        const container = wrapper.querySelector('[data-slot="table-container"]')
        return {
          wrapperWidth: wrapper.clientWidth,
          wrapperOverflow: wrapper.scrollWidth - wrapper.clientWidth,
          containerWidth: container?.clientWidth || 0,
          containerOverflow: container ? container.scrollWidth - container.clientWidth : 0,
          containerOverflowMode: container ? getComputedStyle(container).overflowX : '',
          tableWidth: table?.getBoundingClientRect().width || 0,
          tableLeft: table?.getBoundingClientRect().left || 0,
          tableRight: table?.getBoundingClientRect().right || 0,
          wrapperRight: wrapper.getBoundingClientRect().right,
          cellOverflows: [...wrapper.querySelectorAll('td')].map((cell) => cell.scrollWidth - cell.clientWidth),
        }
      }),
    }))
    assert.ok(layout.documentOverflow <= 1, `${width}px viewport must not overflow horizontally`)
    layout.tables.forEach((table, index) => {
      assert.ok(table.wrapperOverflow <= 1, `${width}px table ${index + 1} wrapper overflowed by ${table.wrapperOverflow}px`)
      assert.ok(
        table.containerOverflow <= 1,
        `${width}px table ${index + 1} shadcn container overflowed: ${JSON.stringify(table)}`,
      )
      assert.equal(
        table.containerOverflowMode,
        'visible',
        `${width}px table ${index + 1} shadcn container must not be a horizontal scroller`,
      )
      assert.ok(table.tableRight <= table.wrapperRight + 1, `${width}px table ${index + 1} must stay inside its content lane`)
      assert.ok(table.cellOverflows.every((overflow) => overflow <= 1), `${width}px table ${index + 1} cell overflows: ${table.cellOverflows.join(', ')}`)
    })
  }

  await page.setViewportSize({ width: 1280, height: 1000 })
  const videoFixture = page.locator('[data-case="media-formula"] .record-media-video')
  await videoFixture.scrollIntoViewIfNeeded()
  await page
    .locator('[data-case="media-formula"] .record-media-video:not(.record-media-video--pending)')
    .waitFor()
  await videoFixture.locator('video[src]').waitFor()
  assert.equal(
    await videoFixture.locator('.record-media-spinner').count(),
    0,
    'the native video loading indicator must not overlap a custom spinner',
  )
  await assertFullscreenImageViewer(page, 'default 1280px')
  const privateViewerPath = '/storage/v1/object/sign/classrecord-private/fixtures/progressive-original.svg'
  assert.equal(
    storageRequests.filter(
      (request) => request.path === privateViewerPath && request.method === 'POST',
    ).length,
    0,
    'rendering a compressed private-image trigger must not sign its original',
  )
  const privateViewerTrigger = page.getByRole('button', { name: '打开按需高清测试图片' })
  await privateViewerTrigger.scrollIntoViewIfNeeded()
  const backgroundScrollViewport = page.locator(
    '[data-scroll-area-fixture] [data-slot="scroll-area-viewport"]',
  )
  await backgroundScrollViewport.evaluate((element) => {
    element.scrollTop = 72
  })
  const backgroundScrollBefore = await page.evaluate(() => ({
    windowY: window.scrollY,
    viewportY: document.querySelector(
      '[data-scroll-area-fixture] [data-slot="scroll-area-viewport"]',
    )?.scrollTop,
  }))
  await privateViewerTrigger.click()
  const privateViewerDialog = page.locator('.image-viewer-dialog[data-slot="dialog-content"]')
  await privateViewerDialog.waitFor({ state: 'visible' })
  assert.equal(
    await backgroundScrollViewport.evaluate((element) => element.style.overflow),
    'hidden',
    'opening a large image must lock independent background scroll containers',
  )
  await page.mouse.move(8, 500)
  await page.mouse.wheel(0, 480)
  const backgroundScrollDuring = await page.evaluate(() => ({
    windowY: window.scrollY,
    viewportY: document.querySelector(
      '[data-scroll-area-fixture] [data-slot="scroll-area-viewport"]',
    )?.scrollTop,
  }))
  assert.deepEqual(
    backgroundScrollDuring,
    backgroundScrollBefore,
    'wheel input over a large-image overlay must not move any background scroll position',
  )
  await privateViewerDialog.evaluate((dialog) => {
    const samples = []
    window.__viewerOpenSamples = samples
    const capture = () => {
      const image = dialog.querySelector('img[alt="按需高清测试图片"]')
      if (image) {
        const bounds = image.getBoundingClientRect()
        samples.push({
          width: bounds.width,
          height: bounds.height,
          original: image.src.includes('rendition=original'),
        })
      }
      if (dialog.isConnected && !samples.some((sample) => sample.original)) requestAnimationFrame(capture)
    }
    requestAnimationFrame(capture)
  })
  await page.waitForFunction(() => window.__viewerOpenSamples?.some((sample) => !sample.original))
  releaseProgressiveOriginal()
  await page.waitForFunction(() => window.__viewerOpenSamples?.some((sample) => sample.original))
  const viewerOpenSamples = await page.evaluate(() => window.__viewerOpenSamples || [])
  assert.ok(
    viewerOpenSamples.some((sample) => !sample.original) &&
      viewerOpenSamples.some((sample) => sample.original),
    `the viewer must keep its preview mounted until the delayed original is decoded: ${JSON.stringify(viewerOpenSamples)}`,
  )
  const viewerOpenWidths = viewerOpenSamples.map((sample) => sample.width)
  const viewerOpenHeights = viewerOpenSamples.map((sample) => sample.height)
  assert.ok(
    Math.max(...viewerOpenWidths) - Math.min(...viewerOpenWidths) <= 1 &&
      Math.max(...viewerOpenHeights) - Math.min(...viewerOpenHeights) <= 1,
    `preview-to-original replacement must preserve the exact large-image frame: ${JSON.stringify(viewerOpenSamples)}`,
  )
  const firstPrivateViewerRequests = storageRequests.filter(
    (request) => request.path === privateViewerPath,
  )
  assert.equal(
    firstPrivateViewerRequests.filter((request) => request.method === 'POST').length,
    1,
    `opening a large image must sign its original exactly once: ${JSON.stringify(firstPrivateViewerRequests)}`,
  )
  const firstPrivateViewerGets = firstPrivateViewerRequests.filter(
    (request) => request.method === 'GET' && request.resourceType === 'image',
  )
  assert.ok(
    firstPrivateViewerGets.length >= 1 &&
      new Set(firstPrivateViewerGets.map((request) => request.url)).size === 1,
    `opening a large image must use only its one signed original URL: ${JSON.stringify(firstPrivateViewerRequests)}`,
  )
  assert.equal(
    JSON.parse(firstPrivateViewerRequests.find((request) => request.method === 'POST').postData)
      .transform,
    undefined,
    'the viewer request must target the original rendition rather than another thumbnail',
  )
  const viewerBeforeClose = await privateViewerDialog
    .locator('img[alt="按需高清测试图片"]')
    .evaluate((image) => {
      const bounds = image.getBoundingClientRect()
      return { width: bounds.width, height: bounds.height }
    })
  await privateViewerDialog.evaluate((dialog) => {
    const samples = []
    window.__viewerCloseSamples = samples
    const started = performance.now()
    const capture = () => {
      const image = dialog.querySelector('img[alt="按需高清测试图片"]')
      if (image) {
        const bounds = image.getBoundingClientRect()
        if (bounds.width > 0 && bounds.height > 0)
          samples.push({
            closed: dialog.hasAttribute('data-closed'),
            width: bounds.width,
            height: bounds.height,
          })
      }
      if (dialog.isConnected && performance.now() - started < 800) requestAnimationFrame(capture)
    }
    requestAnimationFrame(capture)
  })
  await page.getByRole('button', { name: '关闭大图' }).click()
  await privateViewerDialog.waitFor({ state: 'hidden' })
  assert.deepEqual(
    await page.evaluate(() => ({
      windowY: window.scrollY,
      viewportY: document.querySelector(
        '[data-scroll-area-fixture] [data-slot="scroll-area-viewport"]',
      )?.scrollTop,
    })),
    backgroundScrollBefore,
    'closing a large image must restore every prior background scroll position',
  )
  const viewerCloseSamples = (await page.evaluate(() => window.__viewerCloseSamples || [])).filter(
    (sample) => sample.closed,
  )
  assert.ok(viewerCloseSamples.length > 0, 'the large viewer must retain its existing exit phase')
  assert.ok(
    viewerCloseSamples.every(
      (sample) =>
        Math.abs(sample.width - viewerBeforeClose.width) <= 1 &&
        Math.abs(sample.height - viewerBeforeClose.height) <= 1,
    ),
    `closing the viewer must preserve its frame until the exit animation unmounts: ${JSON.stringify(viewerCloseSamples)}`,
  )
  await privateViewerTrigger.click()
  await privateViewerDialog.waitFor({ state: 'visible' })
  await page.waitForFunction(() =>
    document
      .querySelector('img[alt="按需高清测试图片"]')
      ?.src.includes('/fixtures/progressive-original.svg'),
  )
  await page.getByRole('button', { name: '关闭大图' }).click()
  await privateViewerDialog.waitFor({ state: 'hidden' })
  const repeatedPrivateViewerRequests = storageRequests.filter(
    (request) => request.path === privateViewerPath,
  )
  assert.equal(
    repeatedPrivateViewerRequests.filter((request) => request.method === 'POST').length,
    1,
    `reopening a large image must reuse its signed URL: ${JSON.stringify(repeatedPrivateViewerRequests)}`,
  )
  const repeatedPrivateViewerGets = repeatedPrivateViewerRequests.filter(
    (request) => request.method === 'GET' && request.resourceType === 'image',
  )
  assert.deepEqual(
    [...new Set(repeatedPrivateViewerGets.map((request) => request.url))],
    [...new Set(firstPrivateViewerGets.map((request) => request.url))],
    `reopening a large image must reuse the same signed original URL: ${JSON.stringify(repeatedPrivateViewerRequests)}`,
  )
  const cancelledViewerPath =
    '/storage/v1/object/sign/classrecord-private/fixtures/progressive-cancel.svg'
  const cancelledViewerTrigger = page.getByRole('button', {
    name: '打开快速关闭测试图片',
  })
  await cancelledViewerTrigger.click()
  await privateViewerDialog.waitFor({ state: 'visible' })
  await page.waitForTimeout(40)
  await page.getByRole('button', { name: '关闭大图' }).click()
  await privateViewerDialog.waitFor({ state: 'hidden' })
  await cancelledViewerTrigger.click()
  await privateViewerDialog.waitFor({ state: 'visible' })
  await page.waitForFunction(() =>
    document
      .querySelector('img[alt="快速关闭测试图片"]')
      ?.src.includes('/fixtures/progressive-cancel.svg'),
  )
  const cancelledViewerRequests = storageRequests.filter(
    (request) => request.path === cancelledViewerPath,
  )
  assert.equal(
    cancelledViewerRequests.filter((request) => request.method === 'POST').length,
    1,
    `closing during load and reopening must reuse the pending signed URL: ${JSON.stringify(cancelledViewerRequests)}`,
  )
  const cancelledViewerGets = cancelledViewerRequests.filter(
    (request) => request.method === 'GET' && request.resourceType === 'image',
  )
  assert.ok(
    cancelledViewerGets.length >= 1 &&
      new Set(cancelledViewerGets.map((request) => request.url)).size === 1,
    `closing during load and reopening must reuse the pending original URL: ${JSON.stringify(cancelledViewerRequests)}`,
  )
  await page.getByRole('button', { name: '关闭大图' }).click()
  await privateViewerDialog.waitFor({ state: 'hidden' })
  assert.ok(storageRequests.every(request => !request.path.includes('/images/record-pages/')), 'paper scans must never use signed URLs')
  const tableBalance = await page.evaluate(() => {
    const small = document.querySelector('[data-case="small"]')
    const smallTable = small?.querySelector('table')
    const six = document.querySelector('[data-case="six"]')
    const firstRow = six?.querySelectorAll('tr')[0]
    const cells = firstRow ? [...firstRow.querySelectorAll('td')] : []
    return {
      smallRatio: smallTable && small ? smallTable.getBoundingClientRect().width / small.getBoundingClientRect().width : 1,
      smallComputedWidth: smallTable ? getComputedStyle(smallTable).width : '',
      smallPreferredWidth: small?.querySelector('.record-table-scroll')
        ? getComputedStyle(small.querySelector('.record-table-scroll')).getPropertyValue('--record-table-preferred-width')
        : '',
      sixWidths: cells.map((cell) => cell.getBoundingClientRect().width),
    }
  })
  assert.ok(
    tableBalance.smallRatio < 0.7,
    `a small two-column table must not consume the entire reading lane (${JSON.stringify(tableBalance)})`,
  )
  assert.ok(
    Math.max(...tableBalance.sixWidths.slice(0, 5)) > tableBalance.sixWidths[5] * 1.15,
    'content-heavy columns must receive more width than a short trailing column',
  )

  const identityBlankFixture = page.locator('[data-quiz-identity-blank-fixture]')
  const identityBlanks = identityBlankFixture.locator('.quiz-answer-blank')
  assert.equal(
    await identityBlanks.count(),
    3,
    'every repeated reference with the same entity and exact label must be blanked',
  )
  assert.equal(
    await identityBlankFixture.locator('.markup-link').count(),
    0,
    'quiz-safe markup must flatten all remaining entity references',
  )
  const hiddenBlankGeometry = await identityBlankFixture.evaluate((fixture) => {
    const body = fixture.querySelector('[data-quiz-blank-body]')
    const bounds = body.getBoundingClientRect()
    return {
      body: { width: bounds.width, height: bounds.height },
      blanks: [...fixture.querySelectorAll('.quiz-answer-blank')].map((blank) => {
        const blankBounds = blank.getBoundingClientRect()
        return {
          left: blankBounds.left - bounds.left,
          top: blankBounds.top - bounds.top,
          width: blankBounds.width,
          height: blankBounds.height,
        }
      }),
    }
  })
  await identityBlankFixture.getByRole('button', { name: '显示答案' }).click()
  const revealedBlankGeometry = await identityBlankFixture.evaluate((fixture) => {
    const body = fixture.querySelector('[data-quiz-blank-body]')
    const bounds = body.getBoundingClientRect()
    return {
      body: { width: bounds.width, height: bounds.height },
      blanks: [...fixture.querySelectorAll('.quiz-answer-blank')].map((blank) => {
        const blankBounds = blank.getBoundingClientRect()
        return {
          left: blankBounds.left - bounds.left,
          top: blankBounds.top - bounds.top,
          width: blankBounds.width,
          height: blankBounds.height,
        }
      }),
    }
  })
  assert.ok(
    Math.abs(hiddenBlankGeometry.body.height - revealedBlankGeometry.body.height) <= 0.5,
    `revealing all matching blanks must not change the question height: ${JSON.stringify({ hiddenBlankGeometry, revealedBlankGeometry })}`,
  )
  hiddenBlankGeometry.blanks.forEach((blank, index) => {
    const revealed = revealedBlankGeometry.blanks[index]
    assert.ok(
      revealed &&
        Math.abs(blank.left - revealed.left) <= 0.5 &&
        Math.abs(blank.top - revealed.top) <= 0.5 &&
        Math.abs(blank.width - revealed.width) <= 0.5 &&
        Math.abs(blank.height - revealed.height) <= 0.5,
      `blank ${index + 1} must preserve its exact inline geometry while revealing: ${JSON.stringify({ blank, revealed })}`,
    )
  })

  const dailyCells = await page.evaluate(() =>
    [...document.querySelectorAll('.daily-distribution-cell')].map((cell) => {
      const bounds = cell.getBoundingClientRect()
      const date = cell.querySelector('.daily-distribution-date')?.getBoundingClientRect()
      const important = cell.querySelector('.daily-distribution-important-marker')?.getBoundingClientRect()
      const pie = cell.querySelector('.daily-distribution-pie')?.getBoundingClientRect()
      const mainElement = cell.children[1]
      const main = mainElement?.getBoundingClientRect()
      const childrenInside = [...cell.querySelectorAll('*')].every((child) => {
        const childBounds = child.getBoundingClientRect()
        return (
          childBounds.left >= bounds.left - 1 &&
          childBounds.right <= bounds.right + 1 &&
          childBounds.top >= bounds.top - 1 &&
          childBounds.bottom <= bounds.bottom + 1
        )
      })
      return {
        overflowX: cell.scrollWidth - cell.clientWidth,
        overflowY: cell.scrollHeight - cell.clientHeight,
        height: bounds.height,
        squareDelta: Math.abs(bounds.width - bounds.height),
        childrenInside,
        grid: cell.closest('[data-daily-grid]')?.getAttribute('data-daily-grid'),
        pieWidth: pie?.width || 0,
        pieHeight: pie?.height || 0,
        mainHeight: main?.height || 0,
        mainWidth: main?.width || 0,
        mainChildren: mainElement ? Array.from(mainElement.children).map((child) => ({
          width: child.getBoundingClientRect().width,
          scrollWidth: child.scrollWidth,
          text: child.textContent,
        })) : [],
        computed: {
          paddingInline: getComputedStyle(cell).paddingInline,
          columnGap: mainElement ? getComputedStyle(mainElement).columnGap : '',
          fontSize: getComputedStyle(cell).fontSize,
        },
        bounds: { width: bounds.width, height: bounds.height, top: bounds.top, bottom: bounds.bottom },
        children: [...cell.children].map((child) => {
          const childBounds = child.getBoundingClientRect()
          return { top: childBounds.top, bottom: childBounds.bottom, height: childBounds.height, text: child.textContent }
        }),
        visibleText: cell.textContent || '',
        dateLeft: date ? date.left - bounds.left : -1,
        dateTop: date ? date.top - bounds.top : -1,
        hasImportantMarker: Boolean(important),
        topOverlap: date && important ? Math.max(0, date.right - important.left) : 0,
      }
    }),
  )
  assert.equal(dailyCells.length, 12)
  dailyCells.forEach((cell, index) => {
    assert.ok(
      cell.overflowX <= 1 && cell.overflowY <= 1,
      `daily cell ${index + 1} overflowed: ${JSON.stringify(cell)}`,
    )
    assert.ok(cell.squareDelta <= 1, `daily cell ${index + 1} must retain a stable square frame: ${JSON.stringify(cell)}`)
    assert.equal(cell.childrenInside, true, `daily cell ${index + 1} content must remain inside its frame`)
    assert.ok(cell.topOverlap <= 0.5, `daily cell ${index + 1} date and important marker must not overlap`)
    assert.ok(cell.dateLeft >= 3 && cell.dateLeft <= 8, `daily cell ${index + 1} date must keep a compact left inset: ${JSON.stringify(cell)}`)
    assert.ok(cell.dateTop >= 3 && cell.dateTop <= 8, `daily cell ${index + 1} date must keep a compact top inset: ${JSON.stringify(cell)}`)
    assert.ok(!/[日条字]/u.test(cell.visibleText), `daily cell ${index + 1} must omit redundant visible units: ${cell.visibleText}`)
    assert.ok(!/(?:重要|重)/u.test(cell.visibleText), `daily cell ${index + 1} must use a non-text important marker: ${cell.visibleText}`)
    assert.ok(cell.pieWidth >= 32 && Math.abs(cell.pieWidth - cell.pieHeight) <= 0.5, `daily cell ${index + 1} pie must remain prominent and circular: ${JSON.stringify(cell)}`)
    assert.ok(cell.pieWidth / cell.bounds.width >= 0.45, `daily cell ${index + 1} pie must be the square's primary visual: ${JSON.stringify(cell)}`)
    assert.ok(cell.mainHeight / cell.bounds.height >= 0.56, `daily cell ${index + 1} main visualization row must use most available space: ${JSON.stringify(cell)}`)
  })
  assert.ok(Math.max(...dailyCells.map((cell) => cell.dateLeft)) - Math.min(...dailyCells.map((cell) => cell.dateLeft)) <= 0.5, 'all daily dates must share one left alignment')
  assert.ok(Math.max(...dailyCells.map((cell) => cell.dateTop)) - Math.min(...dailyCells.map((cell) => cell.dateTop)) <= 0.5, 'all daily dates must share one top alignment')
  assert.equal(dailyCells.filter((cell) => cell.hasImportantMarker).length, 6, 'only important days may render the visual marker')
  const largeDailyValue = page.locator('.daily-distribution-value[title="9,876,543 字"]').first()
  await largeDailyValue.waitFor({ state: 'visible' })
  assert.notEqual(await largeDailyValue.textContent(), '9,876,543', 'large daily values must use compact visible notation')

  const themeOptions = page.locator('[data-theme-preset-option]')
  assert.equal(await themeOptions.count(), 10, 'automatic plus nine designed light/dark theme presets must remain available')
  const themeModeGroups = page.locator('[data-theme-mode-group]')
  assert.equal(await themeModeGroups.count(), 3, 'automatic, light, and dark choices must have separate visual groups')
  assert.equal(await page.locator('[data-theme-mode="light"]').count(), 5, 'five distinct light themes must remain available')
  assert.equal(await page.locator('[data-theme-mode="dark"]').count(), 4, 'four distinct dark themes must remain available')
  const autoThemeControl = page.locator('[data-theme-preset-option="auto"]')
  const autoThemeGeometry = await autoThemeControl.evaluate((element) => ({
    height: element.getBoundingClientRect().height,
    width: element.getBoundingClientRect().width,
    radioSlot: element.querySelector('[data-slot="radio-group-item"]')?.getAttribute('data-slot'),
    hasPreview: Boolean(element.querySelector('[data-theme-preview]')),
  }))
  assert.equal(
    autoThemeGeometry.radioSlot,
    'radio-group-item',
    'automatic palette must share the same shadcn RadioGroup as designed palettes',
  )
  assert.ok(
    autoThemeGeometry.height >= 40 && autoThemeGeometry.height <= 52,
    `automatic palette control must retain a readable touch target without becoming oversized: ${JSON.stringify(autoThemeGeometry)}`,
  )
  assert.equal(autoThemeGeometry.hasPreview, false, 'automatic palette must not render a full preview card')
  const appearanceTabsGeometry = await page
    .getByRole('tablist', { name: '风格设置分区' })
    .evaluate((list) => {
    const bounds = list.getBoundingClientRect()
    return {
      height: bounds.height,
      triggers: [...list.querySelectorAll('[data-slot="tabs-trigger"]')].map((trigger) => {
        const triggerBounds = trigger.getBoundingClientRect()
        return {
          top: triggerBounds.top - bounds.top,
          bottom: bounds.bottom - triggerBounds.bottom,
          height: triggerBounds.height,
        }
      }),
    }
  })
  assert.ok(
    appearanceTabsGeometry.height >= 40 && appearanceTabsGeometry.height <= 54,
    `appearance tab rail must reuse the compact standard control height: ${JSON.stringify(appearanceTabsGeometry)}`,
  )
  appearanceTabsGeometry.triggers.forEach((trigger) => {
    assert.ok(
      trigger.top >= -1 && trigger.bottom >= -1 && trigger.height >= 40,
      `appearance tab controls must stay fully inside the rail: ${JSON.stringify(appearanceTabsGeometry)}`,
    )
  })
  const designedThemeOptions = page.locator('[data-theme-preset-option]:not([data-theme-preset-option="auto"])')
  const themePreviewColors = await designedThemeOptions.evaluateAll((options) =>
    options.map((option) => {
      const preview = option.querySelector('[data-theme-preview]')
      const accent = option.querySelector('.appearance-preset-preview-accent')
      return {
        id: option.getAttribute('data-theme-preset-option'),
        background: preview ? getComputedStyle(preview).backgroundColor : '',
        accent: accent ? getComputedStyle(accent).backgroundColor : '',
      }
    }),
  )
  assert.equal(themePreviewColors.length, 9, 'all designed light/dark themes need compact previews')
  assert.equal(new Set(themePreviewColors.map((item) => `${item.background}|${item.accent}`)).size, 9, 'every designed theme preset needs a distinct visible preview')
  await page.locator('[data-theme-preset-option="midnight"]').click()
  await page.waitForFunction(() => {
    const value = JSON.parse(localStorage.getItem('classRecord:appearance:v1') || 'null')
    return value?.theme === 'midnight' && document.documentElement.dataset.themePreset === 'midnight' && document.documentElement.classList.contains('dark')
  })
  const darkThemeTokens = await page.evaluate(() => {
    const styles = getComputedStyle(document.documentElement)
    return ['--background', '--foreground', '--card', '--border', '--primary'].map((name) => styles.getPropertyValue(name).trim())
  })
  await page.locator('[data-theme-preset-option="paper"]').click()
  await page.waitForFunction(() => document.documentElement.dataset.themePreset === 'paper' && !document.documentElement.classList.contains('dark'))
  const lightThemeTokens = await page.evaluate(() => {
    const styles = getComputedStyle(document.documentElement)
    return ['--background', '--foreground', '--card', '--border', '--primary'].map((name) => styles.getPropertyValue(name).trim())
  })
  assert.notDeepEqual(lightThemeTokens, darkThemeTokens, 'switching light/dark presets must update the complete surface token set')
  const themeContrasts = await page.evaluate((ids) => {
    const root = document.documentElement
    const original = root.dataset.themePreset
    const originallyDark = root.classList.contains('dark')
    const darkIds = new Set(['ink', 'midnight', 'pine', 'aurora'])
    const relativeLuminance = (value) => {
      const oklch = value.match(/oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)/)
      if (oklch) {
        const lightness = Number(oklch[1])
        const chroma = Number(oklch[2])
        const hue = Number(oklch[3]) * Math.PI / 180
        const a = chroma * Math.cos(hue)
        const b = chroma * Math.sin(hue)
        const lPrime = lightness + 0.3963377774 * a + 0.2158037573 * b
        const mPrime = lightness - 0.1055613458 * a - 0.0638541728 * b
        const sPrime = lightness - 0.0894841775 * a - 1.291485548 * b
        const l = lPrime ** 3
        const m = mPrime ** 3
        const s = sPrime ** 3
        const red = Math.min(1, Math.max(0, 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s))
        const green = Math.min(1, Math.max(0, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s))
        const blue = Math.min(1, Math.max(0, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s))
        return 0.2126 * red + 0.7152 * green + 0.0722 * blue
      }
      const oklab = value.match(/oklab\(\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)/)
      if (oklab) {
        const lightness = Number(oklab[1])
        const a = Number(oklab[2])
        const b = Number(oklab[3])
        const lPrime = lightness + 0.3963377774 * a + 0.2158037573 * b
        const mPrime = lightness - 0.1055613458 * a - 0.0638541728 * b
        const sPrime = lightness - 0.0894841775 * a - 1.291485548 * b
        const l = lPrime ** 3
        const m = mPrime ** 3
        const s = sPrime ** 3
        const red = Math.min(1, Math.max(0, 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s))
        const green = Math.min(1, Math.max(0, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s))
        const blue = Math.min(1, Math.max(0, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s))
        return 0.2126 * red + 0.7152 * green + 0.0722 * blue
      }
      const toLinear = (channel) =>
        channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
      const srgb = value.match(/color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/)
      if (srgb) {
        const [red, green, blue] = srgb.slice(1, 4).map((channel) => toLinear(Number(channel)))
        return 0.2126 * red + 0.7152 * green + 0.0722 * blue
      }
      const rgb = value.match(/rgba?\(\s*([\d.]+)%?[,\s]+([\d.]+)%?[,\s]+([\d.]+)%?/)
      if (rgb) {
        const percent = value.includes('%')
        const divisor = percent ? 100 : 255
        const [red, green, blue] = rgb
          .slice(1, 4)
          .map((channel) => toLinear(Number(channel) / divisor))
        return 0.2126 * red + 0.7152 * green + 0.0722 * blue
      }
      return null
    }
    const ratio = (first, second) => {
      const a = relativeLuminance(first)
      const b = relativeLuminance(second)
      if (a === null || b === null) return 0
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
    }
    window.__contrastRatio = ratio
    const output = ids.map((id) => {
      root.dataset.themePreset = id
      root.classList.toggle('dark', darkIds.has(id))
      const styles = getComputedStyle(root)
      const quiz = [...document.querySelectorAll('[data-quiz-theme-fixture]')].map((card) => {
        const cardStyles = getComputedStyle(card)
        const options = [...card.querySelectorAll('[data-quiz-option-state]')].map((option) => {
          const optionStyles = getComputedStyle(option)
          const label = option.querySelector('.quiz-option-label')
          const labelStyles = getComputedStyle(label)
          return {
            state: option.getAttribute('data-quiz-option-state'),
            background: optionStyles.backgroundColor,
            foreground: optionStyles.color,
            text: ratio(optionStyles.backgroundColor, optionStyles.color),
            labelBackground: labelStyles.backgroundColor,
            labelForeground: labelStyles.color,
            label: ratio(labelStyles.backgroundColor, labelStyles.color),
          }
        })
        return {
          type: card.getAttribute('data-question-type'),
          typeText: ratio(cardStyles.getPropertyValue('--quiz-type-surface'), cardStyles.getPropertyValue('--quiz-type-ink')),
          success: ratio(cardStyles.getPropertyValue('--quiz-success-surface'), cardStyles.getPropertyValue('--quiz-success-foreground')),
          successEmphasis: ratio(cardStyles.getPropertyValue('--quiz-success-emphasis'), cardStyles.getPropertyValue('--quiz-success-emphasis-foreground')),
          error: ratio(cardStyles.getPropertyValue('--quiz-error-surface'), cardStyles.getPropertyValue('--quiz-error-foreground')),
          errorEmphasis: ratio(cardStyles.getPropertyValue('--quiz-error-emphasis'), cardStyles.getPropertyValue('--quiz-error-emphasis-foreground')),
          options,
        }
      })
      return {
        id,
        page: ratio(styles.getPropertyValue('--background'), styles.getPropertyValue('--foreground')),
        card: ratio(styles.getPropertyValue('--card'), styles.getPropertyValue('--card-foreground')),
        primary: ratio(styles.getPropertyValue('--primary'), styles.getPropertyValue('--primary-foreground')),
        muted: ratio(styles.getPropertyValue('--muted'), styles.getPropertyValue('--muted-foreground')),
        quiz,
      }
    })
    root.dataset.themePreset = original
    root.classList.toggle('dark', originallyDark)
    return output
  }, ['auto', 'paper', 'mist', 'apricot', 'sage', 'rose', 'ink', 'midnight', 'pine', 'aurora'])
  themeContrasts.forEach((theme) => {
    assert.ok(theme.page >= 7, `${theme.id} page text contrast is too low: ${JSON.stringify(theme)}`)
    assert.ok(theme.card >= 7, `${theme.id} card text contrast is too low: ${JSON.stringify(theme)}`)
    assert.ok(theme.primary >= 4.5, `${theme.id} primary control contrast is too low: ${JSON.stringify(theme)}`)
    assert.ok(theme.muted >= 4.5, `${theme.id} muted text contrast is too low: ${JSON.stringify(theme)}`)
    theme.quiz.forEach((sample) => {
      for (const [state, contrast] of Object.entries(sample).filter(
        ([key]) => key !== 'type' && key !== 'options',
      )) {
        assert.ok(contrast >= 4.5, `${theme.id} ${sample.type} quiz ${state} contrast is too low: ${JSON.stringify(sample)}`)
      }
      sample.options.forEach((option) => {
        assert.ok(option.text >= 4.5, `${theme.id} ${sample.type} quiz ${option.state} text contrast is too low: ${JSON.stringify(option)}`)
        assert.ok(option.label >= 4.5, `${theme.id} ${sample.type} quiz ${option.state} label contrast is too low: ${JSON.stringify(option)}`)
      })
    })
  })

  const assertQuizOptionInteractions = async (themeId) => {
    await page.locator(`[data-theme-preset-option="${themeId}"]`).click()
    await page.waitForFunction(
      (id) => document.documentElement.dataset.themePreset === id,
      themeId,
    )
    await page.waitForTimeout(220)
    const option = page.locator(
      '[data-quiz-theme-fixture="choice"] [data-quiz-option-state="default"]',
    )
    const readState = () =>
      option.evaluate((target) => {
        const style = getComputedStyle(target)
        return {
          contrast: window.__contrastRatio(style.backgroundColor, style.color),
          background: style.backgroundColor,
          foreground: style.color,
          boxShadow: style.boxShadow,
          outline: style.outlineStyle,
          bounds: target.getBoundingClientRect().toJSON(),
        }
      })
    const normal = await readState()
    assert.ok(normal.contrast >= 4.5, `${themeId} default quiz option contrast is too low`)
    await option.hover()
    const hovered = await readState()
    assert.ok(
      hovered.contrast >= 4.5,
      `${themeId} hovered quiz option contrast is too low: ${JSON.stringify(hovered)}`,
    )
    assert.deepEqual(hovered.bounds, normal.bounds, `${themeId} quiz option hover must not move or resize`)
    await page
      .locator('[data-quiz-theme-fixture="choice"] [data-quiz-option-state="selected"]')
      .focus()
    await page.keyboard.press('Shift+Tab')
    assert.equal(
      await option.evaluate((target) => document.activeElement === target),
      true,
      `${themeId} keyboard traversal must focus the default quiz option`,
    )
    const focused = await readState()
    assert.ok(
      focused.contrast >= 4.5,
      `${themeId} focused quiz option contrast is too low: ${JSON.stringify(focused)}`,
    )
    assert.ok(
      focused.boxShadow !== 'none' || focused.outline !== 'none',
      `${themeId} focused quiz option must keep an explicit keyboard indicator`,
    )
    const bounds = await option.boundingBox()
    assert.ok(bounds, `${themeId} quiz option must be measurable before pressed-state testing`)
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
    await page.mouse.down()
    const pressed = await readState()
    await page.mouse.up()
    assert.ok(pressed.contrast >= 4.5, `${themeId} pressed quiz option contrast is too low`)
    assert.notEqual(pressed.background, hovered.background, `${themeId} quiz option press must keep a visible shadcn state change`)
    assert.ok(
      pressed.bounds.width < normal.bounds.width &&
        pressed.bounds.width >= normal.bounds.width * 0.97 &&
        pressed.bounds.height < normal.bounds.height &&
        pressed.bounds.height >= normal.bounds.height * 0.96,
      `${themeId} quiz option press must use the shared restrained compression: ${JSON.stringify({ normal: normal.bounds, pressed: pressed.bounds })}`,
    )
    assert.ok(
      Math.abs(
        pressed.bounds.left + pressed.bounds.width / 2 -
          (normal.bounds.left + normal.bounds.width / 2),
      ) <= 1 &&
        Math.abs(
          pressed.bounds.top + pressed.bounds.height / 2 -
            (normal.bounds.top + normal.bounds.height / 2),
        ) <= 1.5,
      `${themeId} button press must preserve its perceived centre without layout movement`,
    )
    await page.waitForTimeout(240)
    const released = await readState()
    assert.ok(
      Math.abs(released.bounds.width - normal.bounds.width) <= 0.5 &&
        Math.abs(released.bounds.height - normal.bounds.height) <= 0.5,
      `${themeId} quiz option release must settle to its exact original geometry: ${JSON.stringify({ normal: normal.bounds, released: released.bounds })}`,
    )
  }
  await assertQuizOptionInteractions('paper')
  await assertQuizOptionInteractions('midnight')
  await page.locator('[data-theme-preset-option="auto"]').click()
  await page.waitForFunction(() => document.documentElement.dataset.themePreset === 'auto')

  await page.locator('[data-theme-preset-option="pine"]').click()
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('classRecord:appearance:v1') || 'null')?.theme === 'pine')
  await page.reload({ waitUntil: 'networkidle' })
  await waitForMarkupLayoutReady(page, { pageErrors, consoleProblems })
  await page.waitForFunction(() => document.documentElement.dataset.themePreset === 'pine' && document.documentElement.classList.contains('dark'))
  assert.equal(await page.locator('[data-theme-preset-option="pine"]').getAttribute('data-selected'), 'true', 'the selected dark preset must survive a full bootstrap and React remount')
  await page.locator('[data-theme-preset-option="auto"]').click()
  await page.waitForFunction(() => !document.documentElement.classList.contains('dark') && document.documentElement.dataset.themePreset === 'auto')

  const paletteChoice = page.locator('[data-theme-preset-option="mist"]')
  await paletteChoice.scrollIntoViewIfNeeded()
  const paletteBoundsBefore = await paletteChoice.boundingBox()
  await paletteChoice.hover()
  await page.waitForTimeout(220)
  const paletteBoundsAfter = await paletteChoice.boundingBox()
  assert.deepEqual(paletteBoundsAfter, paletteBoundsBefore, 'palette hover must not move or resize its real label hit target')

  await page.getByRole('tab', { name: /^背景/ }).click()
  const backgroundCards = page.locator('[data-background-id]')
  assert.equal(await backgroundCards.count(), 3, 'all baseline background choices must remain available')
  await backgroundCards.last().scrollIntoViewIfNeeded()
  await page.waitForFunction(() => [...document.querySelectorAll('[data-background-id] img')].every((image) => image.naturalWidth > 0))
  const chooserImageRequests = imageRequests.filter((request) =>
    /\/images\/backgrounds\/(?:mountain|cloud)(?:-preview)?\.(?:jpg|webp)$/u.test(request),
  )
  assert.deepEqual(
    [...new Set(chooserImageRequests.map(withoutDeploymentBase))].sort(),
    ['/images/backgrounds/cloud-preview.jpg', '/images/backgrounds/mountain-preview.jpg'],
    `opening the chooser must request only its two compressed previews: ${JSON.stringify(chooserImageRequests)}`,
  )
  const mountainBoundsBefore = await page.locator('[data-background-id="mountain"]').boundingBox()
  await page.locator('[data-background-id="mountain"]').hover()
  await page.waitForTimeout(220)
  const mountainBoundsAfter = await page.locator('[data-background-id="mountain"]').boundingBox()
  assert.deepEqual(mountainBoundsAfter, mountainBoundsBefore, 'background hover must preserve the exact selectable-card geometry')
  const backgroundHoverTransforms = await page.locator('[data-background-id] img').evaluateAll((images) =>
    images.map((image) => ({
      id: image.closest('[data-background-id]')?.getAttribute('data-background-id'),
      scale: getComputedStyle(image).scale,
    })),
  )
  assert.ok(
    backgroundHoverTransforms.every((item) => item.scale === 'none'),
    `background selection previews must not move when hovered: ${JSON.stringify(backgroundHoverTransforms)}`,
  )
  const backgroundGeometry = await backgroundCards.evaluateAll((cards) =>
    cards.map((card) => {
      const preview = card.querySelector('[data-slot="aspect-ratio"]')
      const strip = card.querySelector('[data-background-swatch]')
      const metadata = card.querySelector('.backdrop-blur-md')
      const bounds = preview?.getBoundingClientRect()
      return {
        id: card.getAttribute('data-background-id'),
        ratio: bounds ? bounds.width / bounds.height : 0,
        width: bounds?.width || 0,
        height: bounds?.height || 0,
        computedAspect: preview ? getComputedStyle(preview).aspectRatio : '',
        strip: strip ? getComputedStyle(strip).backgroundImage : '',
        stripWidthRatio: strip ? strip.getBoundingClientRect().width / card.getBoundingClientRect().width : 1,
        stripIntegrated: strip ? strip !== card.firstElementChild : false,
        backdrop: metadata ? getComputedStyle(metadata).backdropFilter : '',
      }
    }),
  )
  backgroundGeometry.forEach((card) => {
    assert.ok(Math.abs(card.ratio - 4 / 3) <= 0.02, `background ${card.id} must keep a stable 4:3 preview: ${JSON.stringify(card)}`)
    assert.notEqual(card.strip, 'none', `background ${card.id} needs a representative theme strip`)
    assert.ok(card.stripIntegrated && card.stripWidthRatio < 0.3, `background ${card.id} swatch must remain a secondary part of its metadata`)
    assert.notEqual(card.backdrop, 'none', `background ${card.id} metadata needs its existing readable overlay`)
  })
  assert.ok(
    await backgroundCards.evaluateAll((cards) => cards.every((card) => card.tagName === 'LABEL')),
    'each background visual boundary must itself be the complete label hit target',
  )
  assert.equal(new Set(backgroundGeometry.map((card) => card.strip)).size, 3, 'background theme strips must reflect distinct source palettes')
  const defaultBackgroundRadio = page.locator(
    '[data-background-id="default"] [data-slot="radio-group-item"]',
  )
  await defaultBackgroundRadio.focus()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  assert.equal(
    await defaultBackgroundRadio.evaluate((radio) => radio.matches(':focus-visible')),
    true,
    'the focus assertion must enter the control through keyboard modality',
  )
  const focusedBackground = await page.locator('[data-background-id="default"]').evaluate((card) => ({
    outline: getComputedStyle(card).outlineStyle,
    outlineOffset: getComputedStyle(card).outlineOffset,
    shadow: getComputedStyle(card).boxShadow,
    bounds: card.getBoundingClientRect().toJSON(),
  }))
  assert.equal(focusedBackground.outline, 'solid', 'keyboard focus must use an explicit non-shadow boundary')
  assert.ok(Number.parseFloat(focusedBackground.outlineOffset) >= 2, 'keyboard focus must remain separated from the selected border')
  const clippedShadowRisks = await page.locator('#root').evaluate((root) => {
    const risks = []
    const isVisible = (target) => {
      const bounds = target.getBoundingClientRect()
      const style = getComputedStyle(target)
      return bounds.width > 0 && bounds.height > 0 && style.visibility !== 'hidden' && style.display !== 'none'
    }
    const clips = (value) => /(?:hidden|clip|auto|scroll)/u.test(value)
    for (const target of root.querySelectorAll('*')) {
      const style = getComputedStyle(target)
      if (!isVisible(target) || style.boxShadow === 'none') continue
      const bounds = target.getBoundingClientRect()
      let ancestor = target.parentElement
      while (ancestor && ancestor !== root) {
        const ancestorStyle = getComputedStyle(ancestor)
        const clipsX = clips(ancestorStyle.overflowX)
        const clipsY = clips(ancestorStyle.overflowY)
        if (clipsX || clipsY) {
          const ancestorBounds = ancestor.getBoundingClientRect()
          const slack = {
            top: bounds.top - ancestorBounds.top,
            right: ancestorBounds.right - bounds.right,
            bottom: ancestorBounds.bottom - bounds.bottom,
            left: bounds.left - ancestorBounds.left,
          }
          if (
            (clipsX && (slack.left < 12 || slack.right < 12)) ||
            (clipsY && (slack.top < 12 || slack.bottom < 12))
          ) {
            risks.push({
              target: target.getAttribute('data-slot') || target.className || target.tagName,
              ancestor: ancestor.getAttribute('data-slot') || ancestor.className || ancestor.tagName,
              overflowX: ancestorStyle.overflowX,
              overflowY: ancestorStyle.overflowY,
              slack,
              shadow: style.boxShadow,
            })
          }
        }
        ancestor = ancestor.parentElement
      }
    }
    return risks
  })
  assert.deepEqual(
    clippedShadowRisks,
    [],
    `visible shadows need enough inset from every clipping ancestor: ${JSON.stringify(clippedShadowRisks)}`,
  )
  await page.keyboard.press('ArrowRight')
  await page.waitForFunction(() => document.querySelector('[data-background-id="mountain"]')?.getAttribute('data-selected') === 'true')
  await page.locator('[data-background-id="cloud"]').click()
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('classRecord:appearance:v1') || 'null')?.background === 'cloud')
  await page.waitForFunction(() => document.querySelector('[data-background-visible="cloud"]'))
  const selectedOriginalRequests = imageRequests.filter((request) =>
    /\/images\/backgrounds\/(?:mountain|cloud)\.webp$/u.test(request),
  )
  assert.deepEqual(
    [...new Set(selectedOriginalRequests.map(withoutDeploymentBase))].sort(),
    ['/images/backgrounds/cloud.webp', '/images/backgrounds/mountain.webp'],
    `only backgrounds actually selected during the test may request originals: ${JSON.stringify(selectedOriginalRequests)}`,
  )
  assert.ok(
    selectedOriginalRequests.filter((request) => request.endsWith('/cloud.webp')).length <= 2 &&
      selectedOriginalRequests.filter((request) => request.endsWith('/mountain.webp')).length <= 2,
    `selected originals must stay within one decode and one render request when interception disables the HTTP cache: ${JSON.stringify(selectedOriginalRequests)}`,
  )
  const surfaceGeometry = await page.locator('[data-case="app-surface"]').evaluate((surface) => {
    const layers = document.querySelectorAll('[data-background-visible="cloud"] > .background-layer')
    const layer = layers[layers.length - 1]
    const topbar = surface.querySelector('.app-topbar')
    const sidebar = surface.querySelector('[data-slot="sidebar-container"]')
    const card = surface.querySelector('[data-slot="card"]')
    return {
      layerImage: layer ? getComputedStyle(layer).backgroundImage : '',
      surfaceImage: getComputedStyle(surface).backgroundImage,
      surfaceColor: getComputedStyle(surface).backgroundColor,
      topbarBackdrop: topbar ? getComputedStyle(topbar).backdropFilter : '',
      sidebarBackdrop: sidebar ? getComputedStyle(sidebar).backdropFilter : '',
      cardColor: card ? getComputedStyle(card).backgroundColor : '',
      rootImage: getComputedStyle(document.documentElement).backgroundImage,
      bodyColor: getComputedStyle(document.body).backgroundColor,
      rootOverscroll: getComputedStyle(document.documentElement).overscrollBehaviorY,
      bodyOverscroll: getComputedStyle(document.body).overscrollBehaviorY,
    }
  })
  assert.match(surfaceGeometry.layerImage, /cloud\.webp/, 'the selected background must remain mounted behind the formal application surface')
  assert.notEqual(surfaceGeometry.surfaceImage, 'none', 'the application surface needs a translucent readability gradient')
  assert.match(surfaceGeometry.surfaceColor, /(?:\/ 0\)|, 0\))$/, `the application surface must not keep an opaque shadcn background: ${JSON.stringify(surfaceGeometry)}`)
  assert.notEqual(surfaceGeometry.topbarBackdrop, 'none', 'the top bar must keep its existing bounded backdrop treatment')
  assert.notEqual(surfaceGeometry.sidebarBackdrop, 'none', 'the sidebar must keep its existing bounded backdrop treatment')
  assert.match(surfaceGeometry.rootImage, /cloud\.webp/, 'elastic overscroll must reveal the same selected image on the document canvas')
  assert.match(surfaceGeometry.bodyColor, /(?:\/ 0\)|, 0\))$/, `the body must not cover the shared overscroll canvas: ${JSON.stringify(surfaceGeometry)}`)
  assert.equal(surfaceGeometry.rootOverscroll, 'none', 'the root must contain vertical elastic overscroll')
  assert.equal(surfaceGeometry.bodyOverscroll, 'none', 'the body must not reveal a mismatched canvas at either edge')

  await page.getByRole('tab', { name: /^背景/ }).click()
  await page.locator('[data-background-id="mountain"]').click()
  await page.locator('[data-background-id="cloud"]').click()
  const backgroundSelectionState = await page.locator('[data-background-id]').evaluateAll((cards) => {
    const panel = cards[0]?.closest('[data-slot="tabs-content"]')
    return {
      selected: cards.filter((card) => card.getAttribute('data-selected') === 'true').map((card) => card.getAttribute('data-background-id')),
      movingLayers: panel?.querySelectorAll('.app-selection-indicator, [data-selection-option]').length || 0,
    }
  })
  assert.deepEqual(backgroundSelectionState.selected, ['cloud'], 'background selection must update directly on the chosen label')
  assert.equal(backgroundSelectionState.movingLayers, 0, 'background selection must not mount a moving shared frame')
  await page.getByRole('tab', { name: /^配色/ }).click()
  await page.locator('[data-theme-preset-option="mist"]').click()
  await page.locator('[data-theme-preset-option="paper"]').click()
  const paletteSelectionState = await page.locator('[data-theme-preset-option]').evaluateAll((cards) => {
    const panel = cards[0]?.closest('[data-slot="tabs-content"]')
    return {
      selected: cards.filter((card) => card.getAttribute('data-selected') === 'true').map((card) => card.getAttribute('data-theme-preset-option')),
      movingLayers: panel?.querySelectorAll('.app-selection-indicator, [data-selection-option]').length || 0,
    }
  })
  assert.deepEqual(paletteSelectionState.selected, ['paper'], 'palette selection must update directly on the chosen label')
  assert.equal(paletteSelectionState.movingLayers, 0, 'palette selection must not mount a moving shared frame')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.getByRole('tab', { name: /^背景/ }).click()
  const reducedSelectionMotion = await page.getByRole('tablist', { name: '风格设置分区' }).evaluate((list) => ({
    transforms: [...list.querySelectorAll('[data-slot="tabs-trigger"]')].map((trigger) => getComputedStyle(trigger).transform),
    movingLayers: list.querySelectorAll('.app-selection-indicator').length,
    switching: list.hasAttribute('data-selection-switching'),
    animationIds: list.getAnimations({ subtree: true }).map((animation) => animation.id).filter(Boolean),
  }))
  assert.ok(reducedSelectionMotion.transforms.every((transform) => transform === 'none'))
  assert.equal(reducedSelectionMotion.movingLayers, 1, 'reduced motion must retain one stable selected surface')
  assert.equal(reducedSelectionMotion.switching, false)
  assert.deepEqual(reducedSelectionMotion.animationIds, [])
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.getByRole('tab', { name: /^配色/ }).click()
  await page.getByRole('tab', { name: /^背景/ }).click()
  await page.getByRole('tab', { name: /^配色/ }).click()
  const rapidSelectionState = await page.getByRole('tablist', { name: '风格设置分区' }).evaluate((list) => ({
    active: [...list.querySelectorAll('[data-slot="tabs-trigger"][data-active]')].map((trigger) => trigger.textContent?.trim()),
    transforms: [...list.querySelectorAll('[data-slot="tabs-trigger"]')].map((trigger) => getComputedStyle(trigger).transform),
    movingLayers: list.querySelectorAll('.app-selection-indicator').length,
    switching: list.hasAttribute('data-selection-switching'),
    animationIds: list.getAnimations({ subtree: true }).map((animation) => animation.id).filter(Boolean),
  }))
  assert.equal(rapidSelectionState.active.length, 1)
  assert.match(rapidSelectionState.active[0] || '', /^配色/)
  assert.ok(rapidSelectionState.transforms.every((transform) => transform === 'none'))
  assert.equal(rapidSelectionState.movingLayers, 1, 'rapid tab switching must retain one shared selected frame')
  assert.equal(rapidSelectionState.switching, true)
  assert.ok(
    rapidSelectionState.animationIds.length <= 1,
    'rapid appearance switching must retain one interruptible animation: ' + JSON.stringify(rapidSelectionState),
  )
  await page.waitForTimeout(260)
  const settledAppearanceSelection = await page.getByRole('tablist', { name: '风格设置分区' }).evaluate((list) => {
    const indicator = list.querySelector('.app-selection-indicator')?.getBoundingClientRect()
    const active = list.querySelector('[data-slot="tabs-trigger"][data-active]')?.getBoundingClientRect()
    return {
      centerDelta: indicator && active
        ? Math.abs(indicator.left + indicator.width / 2 - (active.left + active.width / 2))
        : Number.POSITIVE_INFINITY,
      sizeDelta: indicator && active
        ? Math.max(Math.abs(indicator.width - active.width), Math.abs(indicator.height - active.height))
        : Number.POSITIVE_INFINITY,
    }
  })
  assert.ok(
    settledAppearanceSelection.centerDelta <= 1 && settledAppearanceSelection.sizeDelta <= 1,
    'appearance selection must settle exactly on its shadcn trigger: ' + JSON.stringify(settledAppearanceSelection),
  )

  const sidebarFixture = page.locator('[data-sidebar-fixture]')
  await sidebarFixture.evaluate((fixture) => {
    fixture.hidden = false
  })
  await sidebarFixture.scrollIntoViewIfNeeded()
  const sidebarTrigger = sidebarFixture.getByRole('button', { name: '侧栏折叠测试' })
  for (let index = 0; index < 8; index += 1) await sidebarTrigger.click()
  await page.waitForTimeout(240)
  assert.equal(
    await sidebarFixture.locator('[data-slot="sidebar"]').first().getAttribute('data-state'),
    'expanded',
    'rapid shadcn Sidebar toggles must preserve the final controlled state',
  )
  await sidebarTrigger.click()
  await page.waitForTimeout(240)
  const collapsedSidebar = await sidebarFixture.locator('[data-slot="sidebar-container"]').evaluate((container) => ({
    width: container.getBoundingClientRect().width,
    contentOverflow: (() => {
      const content = container.querySelector('[data-slot="sidebar-inner"]')
      return content ? content.scrollWidth - content.clientWidth : Number.POSITIVE_INFINITY
    })(),
    overflowingNodes: (() => {
      const content = container.querySelector('[data-slot="sidebar-inner"]')
      if (!content) return []
      const bounds = content.getBoundingClientRect()
      return [...content.querySelectorAll('*')]
        .map((node) => {
          const nodeBounds = node.getBoundingClientRect()
          return {
            slot: node.getAttribute('data-slot'),
            className: node.className?.baseVal || node.className || '',
            left: Math.round((nodeBounds.left - bounds.left) * 10) / 10,
            right: Math.round((nodeBounds.right - bounds.right) * 10) / 10,
            width: Math.round(nodeBounds.width * 10) / 10,
            position: getComputedStyle(node).position,
          }
        })
        .filter((node) => node.left < -1 || node.right > 1)
    })(),
  }))
  assert.ok(
    collapsedSidebar.width <= 52 && collapsedSidebar.contentOverflow <= 1,
    `shadcn icon collapse must settle without clipped or overflowing content: ${JSON.stringify(collapsedSidebar)}`,
  )
  await sidebarTrigger.click()
  await page.waitForTimeout(240)
  const sidebarBoundary = await sidebarFixture.evaluate((fixture) => {
    const container = fixture.querySelector('[data-slot="sidebar-container"]')
    const inset = fixture.querySelector('[data-slot="sidebar-inset"]')
    const rail = fixture.querySelector('[data-slot="sidebar-rail"]')
    const containerBounds = container?.getBoundingClientRect()
    const railBounds = rail?.getBoundingClientRect()
    return {
      sidebarBorder: container ? Number.parseFloat(getComputedStyle(container).borderRightWidth) : -1,
      insetBorder: inset ? Number.parseFloat(getComputedStyle(inset).borderLeftWidth) : -1,
      railCenterDelta: containerBounds && railBounds
        ? Math.abs(containerBounds.right - (railBounds.left + railBounds.width / 2))
        : Number.POSITIVE_INFINITY,
    }
  })
  assert.equal(sidebarBoundary.sidebarBorder, 1, 'the official Sidebar container must own the single right boundary')
  assert.equal(sidebarBoundary.insetBorder, 0, 'SidebarInset must not draw a duplicate adjacent boundary')
  assert.ok(
    sidebarBoundary.railCenterDelta <= 1,
    'SidebarRail must stay centered on the official boundary: ' + JSON.stringify(sidebarBoundary),
  )
  const unselectedSidebarItem = sidebarFixture.getByRole('button', { name: /侧栏项目二/ })
  const selectedSidebarWeight = await sidebarFixture
    .getByRole('button', { name: /侧栏项目一/ })
    .evaluate((button) => getComputedStyle(button.lastElementChild).fontWeight)
  const unselectedSidebarBefore = await unselectedSidebarItem.evaluate((button) => ({
    background: getComputedStyle(button).backgroundColor,
    color: getComputedStyle(button).color,
    labelColor: getComputedStyle(button.lastElementChild).color,
    labelWeight: getComputedStyle(button.lastElementChild).fontWeight,
  }))
  await unselectedSidebarItem.hover()
  await page.waitForTimeout(180)
  const unselectedSidebarAfter = await unselectedSidebarItem.evaluate((button) => ({
    background: getComputedStyle(button).backgroundColor,
    color: getComputedStyle(button).color,
    labelColor: getComputedStyle(button.lastElementChild).color,
    labelWeight: getComputedStyle(button.lastElementChild).fontWeight,
  }))
  assert.equal(
    unselectedSidebarAfter.background,
    unselectedSidebarBefore.background,
    'unselected Sidebar hover must not paint a background block',
  )
  assert.equal(
    unselectedSidebarAfter.color,
    unselectedSidebarBefore.color,
    'unselected Sidebar hover must not recolor the complete option',
  )
  assert.equal(
    unselectedSidebarAfter.labelColor,
    unselectedSidebarBefore.labelColor,
    'unselected Sidebar hover must not recolor its text label',
  )
  assert.notEqual(
    unselectedSidebarAfter.labelWeight,
    unselectedSidebarBefore.labelWeight,
    'unselected Sidebar hover must only strengthen its text weight',
  )
  assert.equal(
    unselectedSidebarAfter.labelWeight,
    selectedSidebarWeight,
    'hovered and selected Sidebar labels must use the exact same bold weight',
  )
  await page.mouse.down()
  const unselectedSidebarPressed = await unselectedSidebarItem.evaluate((button) => ({
    background: getComputedStyle(button).backgroundColor,
    color: getComputedStyle(button).color,
    labelColor: getComputedStyle(button.lastElementChild).color,
    labelWeight: getComputedStyle(button.lastElementChild).fontWeight,
  }))
  assert.deepEqual(
    unselectedSidebarPressed,
    {
      ...unselectedSidebarBefore,
      labelWeight: selectedSidebarWeight,
    },
    'pressing an unselected Sidebar item must retain only the shared bold text feedback',
  )
  await page.mouse.up()
  await sidebarFixture.getByRole('button', { name: /侧栏项目一/ }).click()
  await sidebarFixture.getByRole('button', { name: /侧栏项目三/ }).click()
  await sidebarFixture.getByRole('button', { name: /侧栏项目二/ }).click()
  const sidebarMenuState = await sidebarFixture.locator('[data-slot="sidebar-menu"]').evaluate((list) => ({
    active: [...list.querySelectorAll('[data-slot="sidebar-menu-button"][data-active]')].map((button) => button.textContent?.trim()),
    movingLayers: list.querySelectorAll('.app-selection-indicator').length,
    switching: list.hasAttribute('data-selection-switching'),
    animationIds: list.getAnimations({ subtree: true }).map((animation) => animation.id).filter(Boolean),
  }))
  assert.deepEqual(sidebarMenuState.active, ['2侧栏项目二'])
  assert.equal(sidebarMenuState.movingLayers, 1)
  assert.equal(sidebarMenuState.switching, true)
  assert.ok(
    sidebarMenuState.animationIds.length <= 1,
    'rapid sidebar switching must retain one interruptible animation: ' + JSON.stringify(sidebarMenuState),
  )
  await page.waitForTimeout(260)
  const settledSidebarSelection = await sidebarFixture.locator('[data-slot="sidebar-menu"]').evaluate((list) => {
    const indicator = list.querySelector('.app-selection-indicator')?.getBoundingClientRect()
    const active = list.querySelector('[data-slot="sidebar-menu-button"][data-active]')?.getBoundingClientRect()
    return {
      centerDelta: indicator && active
        ? Math.max(
            Math.abs(indicator.left + indicator.width / 2 - (active.left + active.width / 2)),
            Math.abs(indicator.top + indicator.height / 2 - (active.top + active.height / 2)),
          )
        : Number.POSITIVE_INFINITY,
      sizeDelta: indicator && active
        ? Math.max(Math.abs(indicator.width - active.width), Math.abs(indicator.height - active.height))
        : Number.POSITIVE_INFINITY,
    }
  })
  assert.ok(
    settledSidebarSelection.centerDelta <= 1 && settledSidebarSelection.sizeDelta <= 1,
    'sidebar selection must settle exactly on its shadcn button: ' + JSON.stringify(settledSidebarSelection),
  )
  await sidebarFixture.evaluate((fixture) => {
    fixture.hidden = true
  })
  await page.getByRole('tab', { name: /^配色/ }).click()
  for (const themeId of [
    'paper',
    'mist',
    'apricot',
    'sage',
    'rose',
    'ink',
    'midnight',
    'pine',
    'aurora',
  ]) {
    await page.locator(`[data-theme-preset-option="${themeId}"]`).click()
    await page.waitForFunction(
      (id) => document.documentElement.dataset.themePreset === id,
      themeId,
    )
    const recordMaterial = await recordsFixture.locator('#record-r3').evaluate((target) => {
      const transition = target.style.transition
      const animation = target.style.animation
      // Compare theme colors without sampling an in-flight card transition.
      target.style.transition = 'none'
      target.style.animation = 'none'
      const borderState = () => {
        const style = getComputedStyle(target)
        return { style: style.borderStyle, width: style.borderWidth, color: style.borderColor }
      }
      try {
        target.removeAttribute('data-record-jump-highlight')
        const normalState = borderState()
        target.setAttribute('data-record-jump-highlight', 'true')
        const highlightedState = borderState()
        return { normalState, highlightedState }
      } finally {
        target.removeAttribute('data-record-jump-highlight')
        target.style.transition = transition
        target.style.animation = animation
      }
    })
    assert.equal(
      recordMaterial.normalState.style,
      'solid',
      `${themeId} written records must retain a material boundary`,
    )
    assert.ok(
      Number.parseFloat(recordMaterial.normalState.width) >= 1,
      `${themeId} written record boundary must remain visible: ${JSON.stringify(recordMaterial)}`,
    )
    assert.doesNotMatch(
      recordMaterial.normalState.color,
      /(?:\/ 0\)|, 0\))$/,
      `${themeId} written record boundary must not become transparent`,
    )
    assert.equal(
      recordMaterial.highlightedState.style,
      'solid',
      `${themeId} jump state must retain a semantic boundary`,
    )
    assert.ok(
      Number.parseFloat(recordMaterial.highlightedState.width) >= 1,
      `${themeId} jump highlight must retain the quiet material boundary: ${JSON.stringify(recordMaterial)}`,
    )
    assert.notEqual(
      recordMaterial.highlightedState.color,
      recordMaterial.normalState.color,
      `${themeId} jump highlight must remain distinguishable from the normal boundary`,
    )
  }
  await page.locator('[data-theme-preset-option="auto"]').click()
  await page.waitForFunction(() => document.documentElement.dataset.themePreset === 'auto')
  await page.setViewportSize({ width: 390, height: 720 })
  await assertFullscreenImageViewer(page, '390px')
  await page.setViewportSize({ width: 1280, height: 1000 })

  await page.evaluate(() => window.scrollTo({ top: Number.MAX_SAFE_INTEGER, behavior: 'auto' }))
  const bottomBoundary = await page.evaluate(() => {
    const viewportHeight = window.visualViewport?.height || window.innerHeight
    return {
      scrollY: window.scrollY,
      maximum: Math.max(0, document.documentElement.scrollHeight - viewportHeight),
      rootImage: getComputedStyle(document.documentElement).backgroundImage,
    }
  })
  assert.ok(Math.abs(bottomBoundary.scrollY - bottomBoundary.maximum) <= 1, `the document must clamp its final scroll position: ${JSON.stringify(bottomBoundary)}`)
  assert.match(bottomBoundary.rootImage, /cloud\.webp/, 'the selected root background must remain continuous at the lower scroll edge')

  const teacherSection = page.locator('[data-people-role="teacher"]')
  await teacherSection.scrollIntoViewIfNeeded()
  assert.equal(await teacherSection.locator('tbody tr').count(), 2, 'the teacher group must retain all people')
  assert.equal(await teacherSection.locator('tbody tr').first().getByRole('link').textContent(), '普通老师', 'default ID sorting must remain unchanged')
  assert.equal(await teacherSection.locator('tbody').getByText('主要', { exact: true }).count(), 0, 'main teachers must not expose a visible badge')
  await teacherSection.getByRole('button', { name: '主要老师优先' }).click()
  assert.equal(await teacherSection.locator('tbody tr').first().getByRole('link').textContent(), '重点老师', 'main-teacher priority must still move the marked person first')

  const guide = page.locator('[data-case="guide"]')
  const history = guide.getByRole('link', { name: '历史上的今天' })
  await history.waitFor()
  assert.equal(await guide.locator('a').count(), 1)
  assert.equal(await guide.locator('[data-guide-info]').count(), 2)
  const panelPaint = element => {
    const style = getComputedStyle(element)
    return { background: style.backgroundColor, border: style.borderColor, color: style.color, transform: `${style.translate} ${style.scale}` }
  }
  const originalTheme = await page.evaluate(() => ({ preset: document.documentElement.dataset.themePreset, dark: document.documentElement.classList.contains('dark') }))
  for (const preset of ['paper', 'midnight']) {
    await page.evaluate(preset => {
      document.documentElement.dataset.themePreset = preset
      document.documentElement.classList.toggle('dark', preset === 'midnight')
    }, preset)
    await page.waitForTimeout(650)
    for (const width of [320, 390, 768, 1024, 1280, 1920]) {
      await page.setViewportSize({ width, height: 1000 })
      await page.mouse.move(0, 0)
      await page.evaluate(() => document.activeElement?.blur())
      await page.waitForTimeout(300)
      for (const info of await guide.locator('[data-guide-info]').all()) {
        const before = await info.evaluate(panelPaint)
        await info.hover()
        await page.waitForTimeout(150)
        assert.deepEqual(await info.evaluate(panelPaint), before, 'pure information has no hover feedback')
        assert.equal(await info.evaluate(e => e.tabIndex >= 0 || getComputedStyle(e).cursor === 'pointer'), false)
      }
      const geometry = await guide.evaluate(element => {
        const rect = selector => {
          const e = element.querySelector(selector), r = e.getBoundingClientRect()
          return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, width: r.width }
        }
        return {
          overflow: element.scrollWidth > element.clientWidth + 1,
          privacy: rect('.guide-privacy'), setting: rect('.guide-setting'), tip: rect('.guide-tip'), history: rect('.guide-history'),
          columns: getComputedStyle(element.querySelector('.guide-content')).gridTemplateColumns.split(' ').length,
        }
      })
      assert.equal(geometry.overflow, false, `guide overflow at ${preset} ${width}px: ${JSON.stringify(geometry)}`)
      assert.ok(geometry.privacy.y > Math.max(geometry.tip.bottom, geometry.history.bottom, geometry.setting.bottom))
      for (const control of await guide.locator('[data-guide-panel]').all()) {
        assert.ok((await control.boundingBox()).height >= 44)
      }
      if (width === 390 || width === 1920) await guide.screenshot({ path: `/tmp/class-guide-${preset}-${width}.png` })
    }
    for (const control of await guide.locator('[data-guide-panel]').all()) {
      await page.mouse.move(0, 0)
      await page.waitForTimeout(220)
      const before = await control.evaluate(panelPaint)
      await control.hover()
      await page.waitForTimeout(220)
      assert.notEqual((await control.evaluate(panelPaint)).background, before.background)
      await page.mouse.down()
      await page.waitForTimeout(180)
      assert.notEqual((await control.evaluate(panelPaint)).transform, before.transform)
      await page.mouse.move(0, 0)
      await page.mouse.up()
    }
    for (const control of await guide.locator('[data-guide-panel]').all()) {
      await page.keyboard.press('Tab')
      const focusTarget = await control.evaluate(e => e.tagName === 'LABEL') ? control.getByRole('switch') : control
      await focusTarget.focus()
      assert.equal(await focusTarget.evaluate(e => e.matches(':focus-visible')), true)
      assert.notEqual(await control.evaluate(e => getComputedStyle(e).boxShadow), 'none')
    }
    const excerpt = guide.locator('.guide-history-excerpt')
    const originalText = await excerpt.innerText()
    await excerpt.evaluate(e => { e.textContent = '超长历史内容'.repeat(100) + 'Unbroken'.repeat(100) })
    await page.setViewportSize({ width: 320, height: 1000 })
    assert.equal(await guide.evaluate(e => e.scrollWidth <= e.clientWidth + 1), true)
    await excerpt.evaluate((e, text) => { e.textContent = text }, originalText)
  }
  await page.evaluate(({ preset, dark }) => {
    if (preset) document.documentElement.dataset.themePreset = preset
    else delete document.documentElement.dataset.themePreset
    document.documentElement.classList.toggle('dark', dark)
  }, originalTheme)
  await page.setViewportSize({ width: 1280, height: 1000 })
  console.log('Guide passed: four content roles, light/dark, six widths, reading order, hover/press/focus and long text.')
  if (process.env.CLASS_RECORD_LAYOUT_SCREENSHOT) {
    await page.screenshot({ path: process.env.CLASS_RECORD_LAYOUT_SCREENSHOT, fullPage: true })
  }

  assert.equal(await page.locator('[data-case="formula"] .record-latex .katex').count(), 2)
  assert.doesNotMatch(await page.locator('[data-case="formula"]').innerText(), /\\frac|\\xrightarrow/)
  await page.locator('[data-case="formula-types"] .record-latex .katex').last().waitFor()
  const formulaStyles = await page.locator('[data-case="formula-types"]').evaluate(caseElement => {
    const text = caseElement.querySelector('.record-markup')
    const formulas = [...caseElement.querySelectorAll('.record-latex')]
    return {
      fontSize: Number.parseFloat(getComputedStyle(text).fontSize),
      mathFontSize: getComputedStyle(text).getPropertyValue('--record-math-font-size').trim(),
      pageWidth: document.documentElement.scrollWidth,
      viewportWidth: window.innerWidth,
      formulas: formulas.map(formula => ({
        display: getComputedStyle(formula).display,
        overflowX: getComputedStyle(formula).overflowX,
        verticalAlign: getComputedStyle(formula).verticalAlign,
        marginInlineStart: Number.parseFloat(getComputedStyle(formula).marginInlineStart),
        marginInlineEnd: Number.parseFloat(getComputedStyle(formula).marginInlineEnd),
        katexSize: Number.parseFloat(getComputedStyle(formula.querySelector('.katex')).fontSize),
      })),
      fractionSize: Number.parseFloat(getComputedStyle(caseElement.querySelector('.record-latex .katex .mfrac')).fontSize),
    }
  })
  assert.equal(formulaStyles.formulas.length, 10)
  assert.equal(formulaStyles.mathFontSize, '1em')
  formulaStyles.formulas.forEach(formula => {
    assert.equal(formula.display, 'inline')
    assert.equal(formula.overflowX, 'visible')
    assert.equal(formula.verticalAlign, 'baseline')
    assert.ok(formula.marginInlineStart > 0 && formula.marginInlineEnd > 0)
    assert.ok(Math.abs(formula.katexSize - formulaStyles.fontSize) < 1)
  })
  assert.ok(Math.abs(formulaStyles.fractionSize - formulaStyles.fontSize) < 1, 'fractions must not receive an extra project font scale')
  assert.ok(formulaStyles.pageWidth <= formulaStyles.viewportWidth, 'inline formulas must not overflow the page')
  const largerFormula = await page.locator('[data-case="formula-types"]').evaluate(caseElement => {
    const text = caseElement.querySelector('.record-markup')
    text.style.fontSize = '20px'
    const result = Number.parseFloat(getComputedStyle(caseElement.querySelector('.record-latex .katex')).fontSize)
    text.style.fontSize = ''
    return result
  })
  assert.ok(Math.abs(largerFormula - 20) < 1, 'KaTeX must follow the actual surrounding text size')
  await page.setViewportSize({ width: 320, height: 800 })
  const mobileFormula = await page.locator('[data-case="formula-types"]').evaluate(caseElement => ({
    pageWidth: document.documentElement.scrollWidth,
    viewportWidth: window.innerWidth,
    formulaWidth: caseElement.getBoundingClientRect().width,
  }))
  assert.ok(mobileFormula.pageWidth <= mobileFormula.viewportWidth, `mobile formulas stay within the page: ${JSON.stringify(mobileFormula)}`)
  await page.setViewportSize({ width: 1280, height: 1000 })

  const nestedFormula = page.locator('[data-case="formula-nesting"]')
  await page.waitForFunction(() =>
    document.querySelectorAll('[data-case="formula-nesting"] .record-latex--block .katex-display').length === 3)
  const nestedFormulaState = await nestedFormula.evaluate(element => {
    const formulas = [...element.querySelectorAll('.record-latex .katex')]
    const red = element.querySelector('.record-red .person-link')
    const under = element.querySelector('.record-underline')
    const underFormula = under?.querySelector('.record-latex')
    const blocks = [...element.querySelectorAll('.record-latex--block')]
    const sample = document.createElement('canvas')
    sample.width = sample.height = 1
    const pixel = sample.getContext('2d', { willReadFrequently: true })
    const color = node => {
      if (!node) return null
      pixel.clearRect(0, 0, 1, 1)
      pixel.fillStyle = getComputedStyle(node).color
      pixel.fillRect(0, 0, 1, 1)
      return [...pixel.getImageData(0, 0, 1, 1).data]
    }
    return {
      formulaMarkup: formulas.slice(0, 4).map(formula => formula.innerHTML),
      formulaFonts: formulas.slice(0, 4).map(formula => getComputedStyle(formula).fontFamily),
      inlineFormulaSizes: formulas.filter(formula => !formula.closest('.record-latex--block')).map(formula => Number.parseFloat(getComputedStyle(formula).fontSize)),
      blockFormulaSizes: formulas.filter(formula => formula.closest('.record-latex--block')).map(formula => Number.parseFloat(getComputedStyle(formula).fontSize)),
      blockMarkup: blocks.map(block => block.querySelector('.katex')?.innerHTML),
      plainFormulaColor: color(formulas[0]),
      redWrapper: color(red?.closest('.record-red')),
      redLink: color(red),
      redFormula: color(red?.querySelector('.katex')),
      underline: under && getComputedStyle(under).textDecorationLine,
      underlineFormulaBorder: underFormula && getComputedStyle(underFormula).borderBottomStyle,
      linkFormulaBorder: getComputedStyle(element.querySelector('.person-link .record-latex')).borderBottomStyle,
      blockDisplays: blocks.map(block => getComputedStyle(block).display),
      blockParents: blocks.every(block => block.closest('.record-markup-block') !== null),
      formulaErrors: element.querySelectorAll('.record-latex-error').length,
    }
  })
  assert.equal(nestedFormulaState.formulaMarkup.length, 4)
  assert.ok(nestedFormulaState.formulaMarkup.every(markup => markup === nestedFormulaState.formulaMarkup[0]), 'nested markers must leave KaTeX output untouched')
  assert.ok(nestedFormulaState.formulaFonts.every(font => font === nestedFormulaState.formulaFonts[0]), 'nested markers must preserve KaTeX fonts')
  assert.ok(nestedFormulaState.inlineFormulaSizes.every(size => Math.abs(size - nestedFormulaState.inlineFormulaSizes[0]) < 1), 'inline LaTeX follows one surrounding-text size')
  assert.ok(nestedFormulaState.blockFormulaSizes.every(size => Math.abs(size - nestedFormulaState.inlineFormulaSizes[0]) < 1), 'block and inline LaTeX share one base font size')
  assert.notDeepEqual(nestedFormulaState.redLink, nestedFormulaState.plainFormulaColor, 'red decoration must change the formula color')
  assert.deepEqual(nestedFormulaState.redLink, nestedFormulaState.redWrapper)
  assert.deepEqual(nestedFormulaState.redLink, nestedFormulaState.redFormula, 'red and link effects must compose without recoloring KaTeX internally')
  assert.match(nestedFormulaState.underline, /underline/)
  assert.equal(nestedFormulaState.underlineFormulaBorder, 'solid')
  assert.equal(nestedFormulaState.linkFormulaBorder, 'dotted')
  assert.equal(nestedFormulaState.blockMarkup.length, 3)
  assert.ok(nestedFormulaState.blockMarkup.every(markup => markup === nestedFormulaState.blockMarkup[0]), 'decorated block formulas must preserve KaTeX output')
  assert.deepEqual(nestedFormulaState.blockDisplays, ['block', 'block', 'block'])
  assert.equal(nestedFormulaState.blockParents, true)
  assert.equal(nestedFormulaState.formulaErrors, 0)
  assert.equal(await nestedFormula.locator('.record-link').getAttribute('href'), '/records#record-r1')
  assert.equal(await nestedFormula.locator('.material-link').getAttribute('href'), '/materials?id=m1')
  const formulaPersonLink = nestedFormula.locator('.person-link').first()
  assert.equal(await formulaPersonLink.getAttribute('href'), '/person?id=p01')
  await formulaPersonLink.click()
  await page.waitForFunction(() => window.__memoryLocation === '/person?id=p01')
  await page.evaluate(() => window.__memoryNavigate('/'))
  await page.waitForFunction(() => window.__memoryLocation === '/')
  await nestedFormula.locator('.person-link').last().click()
  await page.waitForFunction(() => window.__memoryLocation === '/person?id=p01')
  await page.evaluate(() => window.__memoryNavigate('/'))
  await page.waitForFunction(() => window.__memoryLocation === '/')
  await nestedFormula.locator('.record-annotation').click()
  await page.locator('.record-annotation-popup[data-open]').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.record-annotation-popup[data-open]').waitFor({ state: 'hidden' })
  await page.setViewportSize({ width: 320, height: 800 })
  const narrowNestedFormula = await nestedFormula.evaluate(element => ({
    pageWidth: document.documentElement.scrollWidth,
    viewportWidth: window.innerWidth,
    blockWidths: [...element.querySelectorAll('.record-latex--block')].map(block => block.getBoundingClientRect().width),
    contentWidth: element.querySelector('.record-markup').getBoundingClientRect().width,
  }))
  assert.ok(narrowNestedFormula.pageWidth <= narrowNestedFormula.viewportWidth, `nested formulas must not overflow the mobile page: ${JSON.stringify(narrowNestedFormula)}`)
  assert.ok(narrowNestedFormula.blockWidths.every(width => width <= narrowNestedFormula.contentWidth), 'decorated block formulas must stay within the mobile content lane')
  await page.setViewportSize({ width: 1280, height: 1000 })

  const internalFormula = page.locator('[data-case="formula-internal"]')
  await page.waitForFunction(() => document.querySelectorAll('[data-case="formula-internal"] .record-latex .katex').length === 7)
  const internalState = await internalFormula.evaluate(element => {
    const formulas = [...element.querySelectorAll('.record-latex .katex')]
    const fontSize = node => Number.parseFloat(getComputedStyle(node).fontSize)
    const textSize = (formula, value) => {
      const text = [...formula.querySelectorAll('.katex-html .mord')]
        .find(node => node.children.length === 0 && node.textContent === value)
      return text ? fontSize(text) : null
    }
    return {
      baseSize: fontSize(formulas[0]),
      textSizes: [
        textSize(formulas[0], '中文'), textSize(formulas[0], 'English'),
        textSize(formulas[1], '中文'), textSize(formulas[1], '张三'),
        textSize(formulas[1], 'denominator'), textSize(formulas[2], '记录'),
        textSize(formulas[2], '资料'),
        textSize(formulas[3], 'B'),
      ],
      scriptSize: fontSize(formulas[6].querySelector('.person-link')),
      errors: element.querySelectorAll('.record-latex-error').length,
      blockCount: element.querySelectorAll('.record-latex--block').length,
      personLinks: element.querySelectorAll('.katex-html .person-link').length,
      recordLinks: element.querySelectorAll('.katex-html .record-link').length,
      materialLinks: element.querySelectorAll('.katex-html .material-link').length,
      annotations: element.querySelectorAll('.katex-html .record-annotation').length,
      singleLineMarkers: [...element.querySelectorAll('.katex-html .markup-link, .katex-html .record-annotation')]
        .every(marker => getComputedStyle(marker).whiteSpace === 'nowrap' && marker.getClientRects().length === 1),
      styledCombo: Boolean(element.querySelector('.katex-html .record-red .record-underline .record-delete .person-link')),
      accessibleHtml: [...element.querySelectorAll('.record-latex .katex-html')].every(html =>
        !html.hasAttribute('aria-hidden') || !html.querySelector('.markup-link, .record-annotation')),
    }
  })
  assert.equal(internalState.errors, 0, 'inline markers must not break KaTeX parsing')
  assert.equal(internalState.blockCount, 1)
  assert.equal(internalState.personLinks, 3)
  assert.equal(internalState.recordLinks, 1)
  assert.equal(internalState.materialLinks, 1)
  assert.equal(internalState.annotations, 1)
  assert.equal(internalState.singleLineMarkers, true, 'math labels must stay inside their KaTeX boxes')
  assert.equal(internalState.styledCombo, true)
  assert.equal(internalState.accessibleHtml, true)
  assert.ok(internalState.textSizes.every(size => size !== null && Math.abs(size - internalState.baseSize) < 1), `ordinary LaTeX text shares one font size: ${JSON.stringify(internalState)}`)
  assert.ok(internalState.scriptSize < internalState.baseSize && internalState.scriptSize > internalState.baseSize * 0.6, 'superscript markers retain KaTeX script sizing')
  await page.locator('[data-case="formula-security"] .katex').first().waitFor()
  assert.equal(await page.locator('[data-case="formula-security"] img').count(), 0, 'LaTeX marker text must not inject HTML elements')
  assert.equal(await page.locator('[data-case="formula-security"] a[href^="javascript:"]').count(), 0, 'untrusted KaTeX links must not become active')
  assert.equal(await internalFormula.locator('.person-link').first().getAttribute('href'), '/person?id=p01')
  await internalFormula.locator('.person-link').first().click()
  await page.waitForFunction(() => window.__memoryLocation === '/person?id=p01')
  await page.evaluate(() => window.__memoryNavigate('/'))
  await internalFormula.locator('.record-link').click()
  await page.waitForFunction(() => window.__memoryLocation === '/records')
  await page.locator('[data-record-jump-actions]').waitFor({ state: 'visible' })
  await page.getByRole('button', { name: '留在此处' }).click()
  await page.locator('[data-record-jump-actions]').waitFor({ state: 'detached' })
  await page.evaluate(() => window.__memoryNavigate('/'))
  await internalFormula.locator('.material-link').click()
  await page.waitForFunction(() => window.__memoryLocation === '/materials?id=m1')
  await page.evaluate(() => window.__memoryNavigate('/'))
  await internalFormula.locator('.record-annotation').click()
  await page.locator('.record-annotation-popup[data-open]').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.record-annotation-popup[data-open]').waitFor({ state: 'hidden' })
  await page.setViewportSize({ width: 320, height: 800 })
  const narrowInternalFormula = await internalFormula.evaluate(element => ({
    pageWidth: document.documentElement.scrollWidth,
    viewportWidth: window.innerWidth,
    blockWidth: element.querySelector('.record-latex--block').getBoundingClientRect().width,
    contentWidth: element.querySelector('.record-markup').getBoundingClientRect().width,
  }))
  assert.ok(narrowInternalFormula.pageWidth <= narrowInternalFormula.viewportWidth, `nested math stays inside the mobile page: ${JSON.stringify(narrowInternalFormula)}`)
  assert.ok(narrowInternalFormula.blockWidth <= narrowInternalFormula.contentWidth)
  await page.setViewportSize({ width: 1280, height: 1000 })

  const shortTrigger = page.getByRole('button', { name: '短注触发' })
  await shortTrigger.scrollIntoViewIfNeeded()
  const shortTriggerBox = await shortTrigger.boundingBox()
  assert.ok(shortTriggerBox)
  const annotationPointerX = shortTriggerBox.x + Math.min(8, shortTriggerBox.width / 3)
  await page.mouse.move(annotationPointerX, shortTriggerBox.y + shortTriggerBox.height / 2)
  const annotationPopup = page.locator('.record-annotation-popup[data-open]')
  await annotationPopup.waitFor({ state: 'visible' })
  const firstAnnotationPopup = await annotationPopup.boundingBox()
  assert.ok(firstAnnotationPopup)
  assert.ok(Math.abs(firstAnnotationPopup.x + firstAnnotationPopup.width / 2 - annotationPointerX) <= 2, 'annotation popup must initially center on pointer clientX')
  await page.mouse.move(shortTriggerBox.x + shortTriggerBox.width - 2, shortTriggerBox.y + shortTriggerBox.height / 2)
  await page.waitForTimeout(80)
  const movedAnnotationPopup = await annotationPopup.boundingBox()
  assert.ok(movedAnnotationPopup)
  assert.ok(Math.abs(movedAnnotationPopup.x - firstAnnotationPopup.x) <= 1, 'an open annotation popup must not follow later pointer movement')
  await page.locator('.record-annotation-popup').evaluate((element) => {
    window.__annotationScrollCloseCount = 0
    const observer = new MutationObserver(() => {
      if (element.hasAttribute('data-closed')) window.__annotationScrollCloseCount += 1
    })
    observer.observe(element, { attributes: true, attributeFilter: ['data-closed'] })
    window.setTimeout(() => observer.disconnect(), 800)
  })
  await page.evaluate(() => window.scrollBy(0, 2))
  await page.locator('.record-annotation-popup[data-closed]').waitFor({ state: 'visible' })
  await annotationPopup.waitFor({ state: 'hidden' })
  await page.waitForTimeout(180)
  assert.equal(
    await page.evaluate(() => window.__annotationScrollCloseCount),
    1,
    'one vertical scroll must start exactly one annotation exit lifecycle',
  )
  assert.equal(
    await page.locator('.record-annotation-popup[data-open]').count(),
    0,
    'a stationary pointer must not reopen an annotation after scrolling',
  )
  await page.mouse.move(4, 4)
  await shortTrigger.hover()
  await annotationPopup.waitFor({ state: 'visible' })
  const shortWidth = await annotationPopup.evaluate((element) => element.getBoundingClientRect().width)
  const annotationExitOrigin = await annotationPopup.evaluate((element) => {
    const bounds = element.parentElement?.getBoundingClientRect()
    return { left: bounds?.left || 0, top: bounds?.top || 0 }
  })
  await annotationPopup.evaluate((element) => {
    const samples = []
    window.__annotationExitSamples = samples
    const started = performance.now()
    const sample = () => {
      if (element.isConnected) {
        const bounds = element.parentElement?.getBoundingClientRect()
        samples.push({
          closed: element.hasAttribute('data-closed'),
          left: bounds?.left || 0,
          top: bounds?.top || 0,
        })
      }
    }
    const capture = () => {
      sample()
      if (element.isConnected && performance.now() - started < 2000) requestAnimationFrame(capture)
    }
    window.__annotationExitObserver = new MutationObserver(sample)
    window.__annotationExitObserver.observe(element, {
      attributes: true,
      attributeFilter: ['data-closed'],
    })
    requestAnimationFrame(capture)
  })
  await page.mouse.move(4, 4)
  await annotationPopup.waitFor({ state: 'hidden' })
  const annotationExitSamples = await page.evaluate(() => {
    window.__annotationExitObserver?.disconnect()
    delete window.__annotationExitObserver
    return window.__annotationExitSamples || []
  })
  const closedAnnotationSamples = annotationExitSamples.filter((sample) => sample.closed)
  assert.ok(closedAnnotationSamples.length > 0, 'annotation popup must retain a real exit-animation phase')
  assert.ok(
    closedAnnotationSamples.every(
      (sample) =>
        Math.abs(sample.left - annotationExitOrigin.left) <= 1 &&
        Math.abs(sample.top - annotationExitOrigin.top) <= 1,
    ),
    `annotation exit position jumped: ${JSON.stringify(closedAnnotationSamples)}`,
  )
  await shortTrigger.focus()
  await page.keyboard.press('Enter')
  await annotationPopup.waitFor({ state: 'visible' })
  await page.keyboard.press('Escape')
  await annotationPopup.waitFor({ state: 'hidden' })
  const longTrigger = page.getByRole('button', { name: '长注触发' })
  await longTrigger.hover()
  await annotationPopup.waitFor({ state: 'visible' })
  await page.waitForTimeout(50)
  const longGeometry = await annotationPopup.evaluate((element) => ({
    width: element.getBoundingClientRect().width,
    right: element.getBoundingClientRect().right,
    left: element.getBoundingClientRect().left,
    overflow: element.scrollWidth - element.clientWidth,
  }))
  assert.ok(shortWidth < longGeometry.width, 'short annotations must not reserve the long-content width')
  assert.ok(longGeometry.width <= 352.5, 'long annotations must respect the business max width')
  assert.ok(longGeometry.left >= 0 && longGeometry.right <= 1280, 'annotation collision handling must keep the popup visible')
  assert.ok(longGeometry.overflow <= 1, 'long and unbreakable annotation content must wrap safely')
  const annotationHtml = await annotationPopup.innerHTML()
  assert.match(annotationHtml, /person-link/, `nested person markup must render as a link: ${annotationHtml}`)
  const nestedPerson = annotationPopup.locator('a.person-link', { hasText: '人物标记' })
  assert.equal(await nestedPerson.getAttribute('href'), '/person?id=p01', 'nested person markup must keep the canonical person target')
  await nestedPerson.click()
  await page.waitForFunction(() => window.__memoryLocation === '/person?id=p01')
  await page.evaluate(() => window.__memoryNavigate('/'))
  await page.waitForFunction(() => window.__memoryLocation === '/')
  await longTrigger.scrollIntoViewIfNeeded()
  await page.waitForTimeout(50)
  await longTrigger.focus()
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.activeElement?.matches('a.person-link'))
  await nestedPerson.press('Enter')
  await page.waitForFunction(() => window.__memoryLocation === '/person?id=p01')
  await page.evaluate(() => window.__memoryNavigate('/'))
  await page.waitForFunction(() => window.__memoryLocation === '/')
  await page.keyboard.press('Escape')
  await annotationPopup.waitFor({ state: 'hidden' })

  await page.setViewportSize({ width: 320, height: 1000 })
  await page.mouse.move(4, 4)
  await longTrigger.focus()
  await page.keyboard.press('Enter')
  await annotationPopup.waitFor({ state: 'visible' })
  const mobileAnnotation = await annotationPopup.evaluate((element) => ({
    width: element.getBoundingClientRect().width,
    left: element.getBoundingClientRect().left,
    right: element.getBoundingClientRect().right,
    overflow: element.scrollWidth - element.clientWidth,
  }))
  assert.ok(mobileAnnotation.width <= 312.5, `mobile annotations must respect viewport padding: ${JSON.stringify(mobileAnnotation)}`)
  assert.ok(mobileAnnotation.left >= 0 && mobileAnnotation.right <= 320, `mobile annotation collision handling must keep the popup visible: ${JSON.stringify(mobileAnnotation)}`)
  assert.ok(mobileAnnotation.overflow <= 1, 'mobile annotation content must wrap without clipping')

  await page.setViewportSize({ width: 1280, height: 1000 })

  const edgeAnnotation = page.getByRole('button', { name: '边缘注释' })
  await edgeAnnotation.scrollIntoViewIfNeeded()
  const edgeAnnotationBox = await edgeAnnotation.boundingBox()
  assert.ok(edgeAnnotationBox)
  await page.mouse.move(edgeAnnotationBox.x + edgeAnnotationBox.width - 1, edgeAnnotationBox.y + edgeAnnotationBox.height / 2)
  await annotationPopup.waitFor({ state: 'visible' })
  const edgeAnnotationPopup = await annotationPopup.boundingBox()
  assert.ok(edgeAnnotationPopup)
  assert.ok(edgeAnnotationPopup.x >= 4 && edgeAnnotationPopup.x + edgeAnnotationPopup.width <= 1276, 'annotation collision handling must keep edge-anchored popups fully visible')

  const illustration = page.locator('[data-case="illustration"] .record-media-image img')
  await illustration.scrollIntoViewIfNeeded()
  await illustration.waitFor({ state: 'visible' })
  await illustration.evaluate(image => image.decode())
  await page.waitForFunction(() => {
    const image = document.querySelector('[data-case="illustration"] .record-media-image img')
    return image && Math.abs(image.getBoundingClientRect().width / image.getBoundingClientRect().height - image.naturalWidth / image.naturalHeight) < 0.02
  })
  await page.locator('[data-case="illustration"] [aria-label="查看大图"]').click()
  await page.locator('.image-viewer-dialog').waitFor({ state: 'visible' })
  await page.keyboard.press('Escape')
  await page.locator('.image-viewer-dialog').waitFor({ state: 'hidden' })
  const edgeIllustration = page.locator('[data-case="illustration-edge"] .record-media-image')
  const edgeBounds = await edgeIllustration.boundingBox()
  assert.ok(edgeBounds && edgeBounds.x >= 0 && edgeBounds.x + edgeBounds.width <= 1280)
  const mediaFormula = page.locator('[data-case="media-formula"]')
  await mediaFormula.scrollIntoViewIfNeeded()
  assert.equal(await mediaFormula.locator('.record-markup-run').count(), 2)
  assert.equal(await mediaFormula.locator('.record-markup-block video').count(), 1)
  assert.equal(await mediaFormula.locator('.record-latex .katex').count(), 2)
  const videoProperties = await mediaFormula.locator('video').evaluate(video => ({
    controls: video.controls,
    autoplay: video.autoplay,
    preload: video.preload,
    width: video.getBoundingClientRect().width,
    parentWidth: video.parentElement.getBoundingClientRect().width,
  }))
  assert.equal(videoProperties.controls, true)
  assert.equal(videoProperties.autoplay, false)
  assert.equal(videoProperties.preload, 'metadata')
  assert.ok(videoProperties.width <= videoProperties.parentWidth)
  videoReleased = true
  videoWaiters.splice(0).forEach((resolve) => resolve())
  await page.locator('[data-case="formula-error"] .record-latex-error').waitFor()
  assert.match(await page.locator('[data-case="formula-error"]').innerText(), /前.*后/u)
  assert.doesNotMatch(await page.locator('[data-case="formula-error"]').innerText(), /\\notARealCommand/u)

  const guardedDirectHash = await page.evaluate(() => {
    history.replaceState(history.state, '', '/class/records#record-r2')
    window.__installRecordJumpGuard()
    const pending = JSON.parse(
      sessionStorage.getItem('classrecord:pending-record-jump') || 'null',
    )
    const result = {
      pathname: location.pathname,
      search: location.search,
      hash: location.hash,
      pendingTarget: pending?.targetAnchorId || '',
    }
    sessionStorage.removeItem('classrecord:pending-record-jump')
    history.replaceState(history.state, '', '/')
    return result
  })
  assert.deepEqual(
    guardedDirectHash,
    {
      pathname: '/class/records',
      search: '',
      hash: '',
      pendingTarget: 'record-r2',
    },
    'direct record fragments under a deployment basename must be captured before native anchor scrolling',
  )

  assert.deepEqual(pageErrors, [], `browser page errors during interaction regression: ${pageErrors.join('; ')}`)
  assert.deepEqual(consoleProblems, [], `browser console warnings/errors: ${consoleProblems.join('; ')}`)
  assert.ok(
    expectedHarnessNetworkFailures <= 6,
    `the credential-free image harness exceeded the bounded page/illustration retry budget: ${expectedHarnessNetworkFailures}`,
  )

  const touchPage = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true })
  await touchPage.route('https://api.github.com/**', (route) => route.fulfill({ contentType: 'application/json', body: '{}' }))
  await mockVersion(touchPage)
  const touchErrors = []
  touchPage.on('pageerror', (error) => touchErrors.push(error.message))
  await touchPage.goto(harnessUrl, { waitUntil: 'domcontentloaded' })
  await waitForMarkupLayoutReady(touchPage, { pageErrors: touchErrors })
  const touchLongTrigger = touchPage.getByRole('button', { name: '长注触发' })
  await touchLongTrigger.scrollIntoViewIfNeeded()
  await touchPage.waitForTimeout(80)
  await touchLongTrigger.tap()
  const touchAnnotation = touchPage.locator('.record-annotation-popup[data-open]')
  await touchAnnotation.waitFor({ state: 'visible' })
  await touchPage.waitForTimeout(160)
  const touchPerson = touchAnnotation.locator('a.person-link', { hasText: '人物标记' })
  await touchPerson.tap()
  await touchPage.waitForFunction(() => window.__memoryLocation === '/person?id=p01')
  assert.deepEqual(touchErrors, [], `touch browser page errors: ${touchErrors.join('; ')}`)
  await touchPage.close()

  for (const deviceScaleFactor of [1.25, 2]) {
    const densityPage = await browser.newPage({
      viewport: { width: 960, height: 720 },
      deviceScaleFactor,
    })
    await densityPage.route('https://api.github.com/**', (route) => route.fulfill({ contentType: 'application/json', body: '{}' }))
    await mockVersion(densityPage)
    const densityErrors = []
    densityPage.on('pageerror', (error) => densityErrors.push(error.message))
    // Deliberately finish record loading only after the viewer opens. This
    // reproduces the 281px skeleton-to-content shrink seen in Linux CI.
    let releaseRecordOrder
    const recordOrderReady = new Promise((resolve) => { releaseRecordOrder = resolve })
    const densityRecords = ['r1', 'r2', 'r3'].map((id, index) => ({
      archive_id: id, record_date: '2025-01-01', visible_order: index + 1,
      author: '', content: '缩放测试正文', hidden: false,
    }))
    for (const table of ['class_page_messages', 'class_archive_supplements', 'class_people']) {
      await densityPage.route(`**/rest/v1/${table}*`, (route) =>
        route.fulfill({ status: route.request().method() === 'OPTIONS' ? 204 : 200, headers: apiHeaders, body: '[]' }),
      )
    }
    await densityPage.route('**/rest/v1/class_archive_records*', async (route) => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: apiHeaders })
      await recordOrderReady
      return route.fulfill({ headers: apiHeaders, json: densityRecords })
    })
    await densityPage.route('**/rest/v1/rpc/get_class_paper_members', async (route) => {
      if (route.request().method() === 'OPTIONS') {
        await route.fulfill({ status: 204, headers: apiHeaders })
        return
      }
      await recordOrderReady
      await route.fulfill({ headers: apiHeaders, json: densityRecords.map((record, index) => ({
        entity_id: record.archive_id, page: index < 2 ? '1' : '2', role: 'whole', position: index + 1,
      })) })
    })
    await densityPage.goto(harnessUrl, { waitUntil: 'domcontentloaded' })
    await waitForMarkupLayoutReady(densityPage)
    const densityQuizEdges = await densityPage
      .locator('[data-quiz-theme-fixture]')
      .evaluateAll((cards) =>
        cards.map((card) => {
          const style = getComputedStyle(card)
          return {
            outline: style.outlineStyle,
            borderWidths: [
              style.borderTopWidth,
              style.borderRightWidth,
              style.borderBottomWidth,
              style.borderLeftWidth,
            ],
            backdrop: style.backdropFilter,
            pseudoContent: getComputedStyle(card, '::before').content,
          }
        }),
      )
    densityQuizEdges.forEach((edge) => {
      assert.equal(edge.outline, 'none', `DPR ${deviceScaleFactor} quiz edge must not duplicate its border`)
      assert.deepEqual(
        edge.borderWidths,
        ['1px', '1px', '1px', '1px'],
        `DPR ${deviceScaleFactor} quiz edge must be one continuous box-model border`,
      )
      assert.equal(edge.backdrop, 'none', `DPR ${deviceScaleFactor} quiz edge must not resample the backdrop`)
      assert.equal(edge.pseudoContent, 'none', `DPR ${deviceScaleFactor} quiz edge must not add a masked rim`)
    })
    await assertFullscreenImageViewer(
      densityPage,
      `rounded DPR ${deviceScaleFactor}`,
      { afterOpen: async () => {
        assert.ok(await densityPage.locator('[data-case="records"] [data-slot="skeleton"]').count() > 0)
        releaseRecordOrder()
        await densityPage.waitForFunction(() =>
          document.querySelectorAll('[data-case="records"] .record-surface').length === 3)
        await densityPage.evaluate(() => new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve))))
      } },
    )
    assert.deepEqual(
      densityErrors,
      [],
      `DPR ${deviceScaleFactor} browser page errors: ${densityErrors.join('; ')}`,
    )
    await densityPage.close()
  }

  assert.deepEqual(pageErrors, [], `browser page errors: ${pageErrors.join('; ')}`)
} finally {
  await browser.close()
  await vite.close()
  await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
}

console.log(
  'Record markup browser layout checks passed at 1280, 768, 390 and 320 CSS pixels plus 1.25x and 2x DPR.',
)
