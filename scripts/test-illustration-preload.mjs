import assert from 'node:assert/strict'
import path from 'node:path'
import { createServer } from 'vite'
import { frontend, loadTypescriptModule, readFrontend } from './test-react-helpers.mjs'

const markup = await loadTypescriptModule('src/lib/markup.ts')
const imageMetadata = await loadTypescriptModule('src/lib/image-metadata.ts')
const component = await readFrontend('src/components/archive/markup-content.tsx')
const service = await readFrontend('src/services/image-metadata.ts')
const app = await readFrontend('src/app.tsx')
const writtenRecordPages = await readFrontend('src/features/records/written-record-pages.tsx')
const mapPage = await readFrontend('src/pages/meal-map-page.tsx')
const valid = markup.extractMarkupReferences('查看 [[illu:photo.webp]]。')
const invalid = markup.extractMarkupReferences('拒绝 [[illu:../secret.png]]。')
assert.deepEqual(valid.illustrationPaths, ['data/attachments/photo.webp'])
assert.deepEqual(invalid.illustrationPaths, [])

const png = new Uint8Array(24)
png.set([137, 80, 78, 71, 13, 10, 26, 10])
new DataView(png.buffer).setUint32(16, 640)
new DataView(png.buffer).setUint32(20, 360)
assert.deepEqual(imageMetadata.parseImageDimensions(png, 'image/png'), {
  width: 640,
  height: 360,
})

const gif = new Uint8Array([71, 73, 70, 56, 57, 97, 0x20, 0x03, 0x58, 0x02])
assert.deepEqual(imageMetadata.parseImageDimensions(gif, 'image/gif'), {
  width: 800,
  height: 600,
})

const jpeg = new Uint8Array(22)
jpeg.set([0xff, 0xd8, 0xff, 0xc0])
const jpegView = new DataView(jpeg.buffer)
jpegView.setUint16(4, 17)
jpegView.setUint16(7, 720)
jpegView.setUint16(9, 1280)
assert.deepEqual(imageMetadata.parseImageDimensions(jpeg, 'image/jpeg'), {
  width: 1280,
  height: 720,
})

const webp = new Uint8Array(31)
webp.set(new TextEncoder().encode('RIFF'), 0)
webp.set(new TextEncoder().encode('WEBP'), 8)
webp.set(new TextEncoder().encode('VP8X'), 12)
webp.set([0x7f, 0x02, 0x00], 24)
webp.set([0xdf, 0x01, 0x00], 27)
assert.deepEqual(imageMetadata.parseImageDimensions(webp, 'image/webp'), {
  width: 640,
  height: 480,
})

const svg = new TextEncoder().encode('<svg viewBox="0 0 1024 768"></svg>')
assert.deepEqual(imageMetadata.parseImageDimensions(svg, 'image/svg+xml'), {
  width: 1024,
  height: 768,
})

assert.match(component, /normalizeMarkup\(parseMarkup\(content\)\)/, 'records use the shared parse/layout pipeline')
const mediaRenderer = await readFrontend('src/components/archive/media-renderer.tsx')
assert.match(mediaRenderer, /ImageViewer/, 'images reuse the shared full-size viewer')
assert.match(mediaRenderer, /useImageDimensions\(src, visible, 720\)/, 'visible thumbnails share the metadata cache while record data prefetches all dimensions')
assert.match(mediaRenderer, /variant: 'preview'/, 'thumbnails use transformed assets')
assert.match(mediaRenderer, /const \{ ref, visible \} = useVisible</, 'media uses the shared visibility hook')
assert.match(await readFrontend('src/hooks/use-visible.ts'), /new IntersectionObserver\(/, 'offscreen media loading is deferred')
assert.match(mediaRenderer, /preload="metadata"/, 'video only preloads metadata')
assert.match(mediaRenderer, /controls/, 'video uses native controls')
assert.match(service, /Range: `bytes=0-\$\{METADATA_RANGE_BYTES - 1\}`/, 'metadata should use a bounded Range request')
assert.match(service, /key: `\$\{isVideo\(normalized\)/, 'image and video geometry share access-scoped persistent caching')
assert.match(service, /30 \* 24 \* 60 \* 60 \* 1000/, 'dimension metadata should remain fresh for 30 days')
assert.match(service, /controller.abort\(\)/, 'metadata requests must time out')
assert.match(service, /createRequestQueue\(4\)/, 'metadata network work must be bounded globally')
assert.doesNotMatch(
  app,
  /ImageMetadataPreloader/,
  'protected routes must not start an unrelated cross-page metadata crawl',
)
assert.match(
  await readFrontend('src/services/data.ts'),
  /preloadRecordMediaDimensions/,
  'record data loading must schedule media dimensions for every parsed record',
)
assert.match(
  writtenRecordPages,
  /useImageDimensions\(path, true, 1200\)/,
  'written previews must reserve their real ratio',
)
assert.match(
  mapPage,
  /<figure className="[^"]*min-h-0 flex-1[^"]*overflow-hidden/,
  'the meal map must keep one stable viewport frame while loading',
)
assert.match(mapPage, /object-contain/, 'the meal map must remain fully visible in its stable frame')

const vite = await createServer({
  configFile: false,
  root: frontend,
  resolve: { alias: { '@': path.join(frontend, 'src') } },
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'silent',
})
try {
  const runtime = await vite.ssrLoadModule('/src/services/image-metadata.ts')
  runtime.rememberImageDimensions('data/attachments/a.png', { width: 640, height: 360 })
  runtime.rememberImageDimensions('data/attachments/b.png', { width: 800, height: 600 })
  assert.deepEqual(runtime.getImageDimensions('data/attachments/a.png'), { width: 640, height: 360 })
  const { createRequestQueue } = await vite.ssrLoadModule('/src/services/request-queue.ts')
  const run = createRequestQueue(4)
  let active = 0
  let peak = 0
  const results = await Promise.allSettled(Array.from({ length: 20 }, (_, index) => run(async () => {
    active++
    peak = Math.max(peak, active)
    await new Promise((resolve) => setTimeout(resolve, 3))
    active--
    if (index === 5) throw new Error('fixture failure')
    return index
  })))
  assert.equal(peak, 4)
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 19)
  assert.equal(active, 0, 'failed jobs must release a slot')
} finally {
  await vite.close()
}
console.log('React illustration checks passed.')
