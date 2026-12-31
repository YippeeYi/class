import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createServer } from 'vite'
import { chromium } from 'playwright'
import { findSystemChromium } from './layout/browser-runtime.mjs'
import { startSample } from './preview-sample.mjs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
// Always write a fresh local run. Never replace the review baseline.
const dir = path.resolve(process.argv[2] || path.join(tmpdir(), 'press-' + Date.now()))
const reference = process.argv[3]
await mkdir(dir)
console.log('Screenshots', dir)
const date = new Date(2026, 11, 24, 12)
const site = await startSample(0, date)
const browser = await chromium.launch({
  executablePath: await findSystemChromium(),
})
const p = await browser.newPage({
  viewport: { width: 1440, height: 900 },
  reducedMotion: 'reduce',
})
p.setDefaultTimeout(15000)
const stats = {},
  errs = [],
  changes = {}
const canvas = await browser.newPage()
await p.clock.setFixedTime(date)
p.on('pageerror', (e) => errs.push(e.message))
await p.addInitScript(() => {
  let seed = 1234
  Math.random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
})
await p.route('**/rest/v1/class_archive_records*', async (r) => {
  const rows = await (await r.fetch()).json()
  for (const row of rows)
    if (row.title === '晚一点的来信')
      row.content =
        '[[person:lin|林[[latex:x^2]]舟]] 与 [[person:he|[[latex:\\frac{a}{b}]]]] [[person:xu|徐[[red:同学]]]]。' +
        row.content
  await r.fulfill({ json: rows })
})
async function snap(name, sel, clip = false) {
  const t = p.locator(sel).first()
  await t.waitFor()
  await p.evaluate(() => document.fonts.ready)
  await p.waitForTimeout(200)
  const file = dir + '/' + name + '.png'
  if (clip && name.startsWith('math'))
    await p.screenshot({
      path: file,
      clip: { ...(await t.boundingBox()), height: 78 },
      animations: 'disabled',
    })
  else if (clip) await t.screenshot({ path: file, animations: 'disabled' })
  else
    await p.screenshot({
      path: file,
      animations: 'disabled',
      style: '.guide-tip-text { visibility: hidden }',
    })
  if (reference) {
    const images = await Promise.all(
      [file, path.join(reference, name + '.png')].map((f) => readFile(f, 'base64')),
    )
    const result = await canvas.evaluate(async (images) => {
      const [a, b] = await Promise.all(
        images.map(async (src) => {
          const image = new Image()
          image.src = 'data:image/png;base64,' + src
          await image.decode()
          const c = document.createElement('canvas')
          c.width = image.width
          c.height = image.height
          const ctx = c.getContext('2d')
          ctx.drawImage(image, 0, 0)
          return ctx.getImageData(0, 0, c.width, c.height)
        }),
      )
      if (a.width !== b.width || a.height !== b.height) return 'size'
      let pixels = 0
      for (let i = 0; i < a.data.length; i += 4) {
        if (
          Math.abs(a.data[i] - b.data[i]) > 12 ||
          Math.abs(a.data[i + 1] - b.data[i + 1]) > 12 ||
          Math.abs(a.data[i + 2] - b.data[i + 2]) > 12
        )
          pixels++
      }
      return pixels
    }, images)
    if (result) changes[name] = result
  }
  stats[name] = await p.evaluate((sel) => {
    const node = document.querySelector(sel),
      r = node.getBoundingClientRect(),
      h = node.querySelector('.guide-action-heading')?.getBoundingClientRect()
    const styles = {}
    for (const el of document.querySelectorAll(
      'h1,h2,button,label,input,table,th,td,blockquote,.guide-action-heading,.guide-volume,.record-total,.record-markup,.record-surface,.markup-link,.record-latex,.app-topbar,.guide-calendar,[data-slot=card],[role=tab],.written-record-text,.quiz-question-prompt',
    )) {
      if (!el.getClientRects().length) continue
      const s = getComputedStyle(el),
        key = el.tagName + '.' + el.classList[0]
      styles[key] ??= [
        s.fontFamily.split(',')[0],
        s.fontSize,
        s.fontWeight,
        s.lineHeight,
        s.letterSpacing,
        s.color,
        s.backgroundColor,
        s.padding,
        s.borderRadius,
        s.boxShadow,
        s.textDecorationStyle,
        s.borderBottomStyle,
      ]
    }
    return {
      overflow: document.documentElement.scrollWidth - innerWidth,
      box: [r.width, r.height],
      gap: h ? [h.top - r.top, h.left - r.left, r.right - h.right] : null,
      styles,
      unnamed: [...document.querySelectorAll('button:not([aria-label],[aria-labelledby],[title])')]
        .filter((e) => e.getClientRects().length && !e.textContent.trim())
        .map((e) => e.classList[0]),
    }
  }, sel)
  assert.ok(stats[name].overflow <= 1, name + ' overflows')
  console.log(name, changes[name] || 0)
  await writeFile(dir + '/audit.json', JSON.stringify({ stats, errs, changes }, null, 2))
}
const go = async (path) => {
  await p.mouse.move(0, 0)
  await p.goto(site.url + path, { waitUntil: 'networkidle' })
}
try {
  await gallery()
  await p.setViewportSize({ width: 1440, height: 900 })
  await go('guide')
  await snap('auth', '#invite-code')
  await p.fill('#invite-code', 'DEMO-ADMIN')
  await p.keyboard.press('Enter')
  await p.locator('.guide-history').waitFor()
  for (const width of [1440, 1024, 769, 768, 767, 688, 390, 375, 320]) {
    await p.setViewportSize({ width, height: width >= 768 ? 900 : 812 })
    for (const [name, path, sel] of [
      ['cover', '', '.guide-cover'],
      ['guide', 'guide', '.guide-history .guide-action'],
      ['records', 'records', '.record-surface'],
    ]) {
      await go(path)
      await snap(name + width, sel)
      if (name === 'guide') {
        await p.locator(sel).hover()
        await snap('today' + width, sel, true)
      }
      if (name === 'records') {
        const link = p.locator('.person-link:has(.katex)').first()
        await link.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
        await link.locator('.katex-html').hover()
        assert.deepEqual(
          await link.evaluate((el) => [
            el.matches(':hover'),
            getComputedStyle(el).getPropertyValue('--link-emphasis'),
            getComputedStyle(el.querySelector('.record-latex')).borderBottomWidth,
          ]),
          [true, '1', '0px'],
        )
        await snap('math' + width, '.record-surface:has(.person-link .katex) .record-markup', true)
      }
    }
    if (![1440, 390].includes(width)) continue
    for (const [name, path] of Object.entries({
      people: 'people',
      person: 'person?id=zhou',
      quotes: 'quotes',
      timeline: 'timeline',
      search: 'search?q=操场',
      empty: 'search?q=abcdefghijklmno',
      quiz: 'quiz',
      materials: 'materials',
      map: 'map',
      qb: 'qb',
      credits: 'credits',
      main: 'records?chapter=main',
      next: 'records?chapter=continuation',
    })) {
      await go(path)
      if (name === 'quiz') {
        // Compare the same synthetic question even when the eligible pool changes.
        const card = p.locator('.quiz-question-card')
        await card.waitFor()
        const target = card.filter({ hasText: '三月的课间' }).filter({ hasText: '姓名拼音首字母' })
        const next = p.getByRole('button', { name: '换一题' })
        await next.evaluate(button => {
          // Reset only the draw, independent of randomness consumed building distractors.
          const random = Math.random
          let seed = 27098
          try {
            Math.random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
            button.click()
          } finally {
            Math.random = random
          }
        })
        await target.waitFor()
        await target.locator('input, textarea').first().focus()
      }
      await snap(name + width, ['map', 'qb'].includes(name) ? 'main img' : 'main')
    }
  }
  await p.setViewportSize({ width: 1440, height: 900 })
  await go('guide')
  await p.keyboard.type(['qi', 'baishi', 'huaxia'].join(''))
  await p.getByText('已进入隐藏模式', { exact: true }).waitFor()
  await p.locator('.app-sidebar-navigation a[href$="/records"]').click()
  const hidden = p.getByText('留在相册里', { exact: true })
  await hidden.waitFor()
  await snap('full', '.record-surface')

  await p.evaluate(() => window.dispatchEvent(new Event('focus')))
  await hidden.waitFor()
  await p.getByRole('tab', { name: '书面记录' }).click()
  await p.waitForFunction(() => document.querySelector('.written-record-image img')?.naturalWidth > 0)
  await snap('book', '.written-record-image img')
  await p.setViewportSize({ width: 390, height: 812 })
  await snap('book390', '.written-record-image img')
  assert.deepEqual(errs, [])
  console.log('Pixel differences', changes)
  assert.deepEqual(
    Object.keys(changes).filter((k) => changes[k] === 'size' || changes[k] > 32),
    [],
    'Review changed snapshots before adopting a new baseline',
  )
} finally {
  await browser.close()
  site.server.close()
}
async function gallery() {
  // The in-memory sample build above sets Vite's process mode to production.
  process.env.NODE_ENV = 'development'
  const dev = await createServer({
    root: path.resolve('frontend'),
    envDir: false,
    base: '/',
    server: { port: 0, host: '127.0.0.1', hmr: false },
    logLevel: 'error',
  })
  try {
    await dev.listen()
    await p.goto('http://127.0.0.1:' + dev.httpServer.address().port + '/design.html')
    await p.locator('.katex').first().waitFor()
    for (const width of [1440, 768, 390, 320]) {
      await p.setViewportSize({ width, height: 900 })
      await p.evaluate(() => scrollTo(0, 0))
      await snap('gallery' + width, 'main')
    }
    const button = (name) => p.getByRole('button', { name, exact: true })
    await p.getByRole('tab', { name: '续篇' }).click()
    await p.getByText('已切换至续篇').waitFor()
    await button('展开长文').click()
    await snap('long', 'article', true)
    await button('说明').click()
    await p.getByText('这组样本只在当前页面保留状态。').waitFor()
    await p.keyboard.press('Escape')
    const open = button('打开对话框')
    await open.focus()
    await p.keyboard.press('Enter')
    await snap('dialog', '[role=dialog]')
    await p.keyboard.press('Escape')
    await p.waitForFunction(() => document.activeElement?.textContent === '打开对话框')
    await button('重试').scrollIntoViewIfNeeded()
    await snap('error', '[role=alert]')
    await button('重试').click()
    await snap('loading', '[aria-busy=true]')
  } finally {
    await p.goto('about:blank')
    await dev.close()
  }
}
