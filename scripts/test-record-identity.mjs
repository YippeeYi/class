import assert from 'node:assert/strict'
import path from 'node:path'
import { createServer } from 'vite'
import { frontend } from './test-react-helpers.mjs'

const vite = await createServer({
  configFile: false,
  root: frontend,
  resolve: { alias: { '@': path.join(frontend, 'src') } },
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'silent',
})

try {
  const {
    buildSupplementalRecords,
    recordAnchorId,
    recordAuthorHref,
    recordDisplayTitle,
    recordStableKey,
    recordHref,
  } = await vite.ssrLoadModule('/src/lib/record-identity.ts')
  const message = { page: '7', content: '箴言正文', author: 'alice' }
  const supplement = {
    id: 'private-source.json',
    fileName: 'private-source.json',
    page: '7',
    supplementIndex: 2,
    author: 'bob',
    content: '补充正文',
    importance: 'normal',
    date: '',
    time: '',
  }
  const [messageRecord, supplementRecord] = buildSupplementalRecords([message], [supplement])

  assert.equal(recordDisplayTitle(messageRecord), '箴言')
  assert.equal(recordDisplayTitle(supplementRecord), '补充')
  assert.equal(messageRecord.fileName, '')
  assert.equal(supplementRecord.fileName, '')
  assert.doesNotMatch(JSON.stringify([messageRecord.id, supplementRecord.id]), /\.json/i)
  assert.equal(messageRecord.date, '', 'a missing proverb date must stay absent')
  assert.equal(messageRecord.hidden, false, 'a proverb must never enter the hidden-record partition')
  assert.equal(supplementRecord.date, '', 'a missing supplement date must stay absent')
  assert.notEqual(recordStableKey(messageRecord), recordStableKey(supplementRecord))
  assert.notEqual(recordAnchorId(messageRecord), recordAnchorId(supplementRecord))
  assert.match(recordHref(supplementRecord), /^\/records#record-/)
  assert.equal(recordAuthorHref('???'),'')
  assert.equal(recordAuthorHref(''),'')
  assert.equal(recordAuthorHref('alice','all'),'/person?id=alice&mode=authored')
  assert.equal(recordAuthorHref('alice & bob','continuation'),'/person?id=alice%20%26%20bob&mode=authored&chapter=continuation')

  const [, sameMessage] = buildSupplementalRecords(
    [{ page: '1', content: '新增正文', author: 'alice' }, message],
    [],
  )
  assert.equal(
    recordDisplayTitle(sameMessage),
    '箴言',
    'an earlier page must not change a source label',
  )
} finally {
  await vite.close()
}

console.log('Record identity checks passed.')
