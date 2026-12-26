import assert from 'node:assert/strict'
import path from 'node:path'
import { createServer } from 'vite'
import { frontend, readFrontend } from './test-react-helpers.mjs'

const search = await readFrontend('src/pages/search-page.tsx')
const recordFilters = await readFrontend('src/components/archive/record-filters.tsx')
const filterToggle = await readFrontend('src/components/archive/filter-toggle.tsx')
const searchIndex = await readFrontend('src/lib/search-index.ts')
assert.match(search, /new Set\(\['record', 'person', 'quote', 'material'\]\)/, 'all search scopes must start enabled')
assert.match(search, /loadMaterials/, 'material data must participate in the search resource lifecycle')
assert.match(searchIndex, /visiblePlainText/, 'record markup must be reduced to visible text for search')
assert.match(searchIndex, /person\.bio/, 'person biography must be indexed')
assert.match(searchIndex, /quote\.quote/, 'quote text must be indexed')
assert.match(searchIndex, /record\.author/, 'independent full search must retain visible record metadata')
assert.match(searchIndex, /relatedRecords/, 'material results must include related visible record content')
assert.doesNotMatch(searchIndex, /attachment\.file/, 'storage paths must never become searchable')
assert.match(recordFilters, /recordBodySearchText/, 'record-list search must use an independent body-only index')
const recordBodyIndexer = recordFilters.slice(
  recordFilters.indexOf('export function recordBodySearchText'),
  recordFilters.indexOf('export function filterRecords'),
)
assert.match(recordBodyIndexer, /stripMarkup\(record\.content\)/, 'record-list search must normalize rendered record body text')
assert.doesNotMatch(recordBodyIndexer, /record\.date|record\.time|record\.author|record\.attachments/, 'record-list search must ignore metadata and attachments')
assert.doesNotMatch(search, /slice\(0, 100\)/, 'search results must not be silently truncated')
assert.match(searchIndex, /title === needle.*title\.startsWith.*title\.includes/s, 'search relevance levels are missing')
assert.match(search, /<Snippet text=\{result.text\}/, 'search rows must use shared excerpts')
assert.match(await readFrontend('src/components/archive/search-snippet.tsx'), /<mark>/, 'search snippets must highlight matches')
assert.match(search, /120/, 'search input must be debounced')
assert.match(search, /<FilterToggle/, 'search scopes must use the shared persistent filter control')
assert.match(recordFilters, /<FilterToggle/, 'record flags must use the shared persistent filter control')
assert.match(filterToggle, /components\/ui\/toggle/, 'the shared filter control must compose shadcn Toggle')

const vite = await createServer({
  configFile: false,
  root: frontend,
  resolve: { alias: { '@': path.join(frontend, 'src') } },
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'silent',
})
try {
  const { buildSearchIndex, scoreSearchResult, searchResultMeta } = await vite.ssrLoadModule('/src/lib/search-index.ts')
  const { filterProfanity } = await vite.ssrLoadModule('/src/lib/profanity.ts')
  const { parseMarkup } = await vite.ssrLoadModule('/src/lib/markup.ts')
  const records = [
    {
      id: 'R001',
      fileName: '2026-01-01-01.json',
      recordIndex: 1,
      date: '2026-01-01',
      time: '',
      author: '记录人',
      recorder: '记录人',
      content: '他妈的，阅读 [[material:m1|校史专题]] 与 [[person:sb|正常姓名]]。',
      text: '',
      importance: 'normal',
      attachments: [{ file: 'data/attachments/internal-private-name.png', name: '课堂照片' }],
      hidden: false,
    },
  ]
  const index = buildSearchIndex({
    records,
    people: [
      { id: 'person1', name: '名字', alias: '小名', aliases: ['小名','另一名字'], role: 'student', bio: '简介' },
      { id: 'person2', name: '名字二', alias: '', aliases: [], role: 'teacher', subject: '地理', bio: '' },
    ],
    quotes: [],
    materials: [{ id: 'm1', title: '校史专题', content: '校园历史正文' }],
    hideProfanity: true,
  })
  const record = index.find((item) => item.type === 'record')
  const material = index.find((item) => item.type === 'material')
  const [student, teacher] = index.filter((item) => item.type === 'person')
  assert.equal(student.meta, '同学')
  assert.equal(student.text, '小名、另一名字 · 简介')
  assert.ok(scoreSearchResult(student, 'student') > 0)
  assert.ok(scoreSearchResult(student, '同学') > 0)
  assert.equal(teacher.meta, '老师 · 地理')
  assert.ok(scoreSearchResult(teacher, '地理') > 0)
  assert.ok(scoreSearchResult(teacher, 'teacher') > 0)
  assert.ok(scoreSearchResult(record, '2026-01-01') > 0)
  assert.equal(record.title, '2026-01-01')
  assert.ok(!record.meta.includes(record.title), 'avoid a duplicate date below the date heading')
  assert.ok(record.text.includes('***'))
  assert.ok(!record.text.includes('他妈的'))
  assert.ok(record.text.includes('正常姓名'), 'markup labels must stay searchable')
  assert.equal(scoreSearchResult(record, 'internal-private-name'), 0, 'asset paths must not leak into the index')
  assert.ok(scoreSearchResult(material, '校园历史正文') > 0, 'material body must be searchable')
  assert.ok(scoreSearchResult(material, '正常姓名') > 0, 'related record body must lead to its material')
  assert.equal(material.href, '/materials?id=m1')
  const authors = [
    { id:'wm', archiveId:'permanent-author', name:'王敏', alias:'小敏', aliases:['敏敏','小敏'], role:'student', bio:'仅存在于人物简介' },
    { id:'cz', name:'陈舟', alias:'阿舟', aliases:['阿舟'], role:'student', bio:'' },
    { id:'lx', name:'李晓', alias:'晓晓', aliases:['晓晓','[[hide:不可见别名]]'], role:'student', bio:'' },
    { id:'hidden', name:'未公开关联', alias:'', aliases:[], role:'other', bio:'' },
  ]
  const related = {
    ...records[0], chapter:'continuation', author:'wm', archiveId:'permanent-record',
    content:'[[person:lx|同桌]]和[[person:lx|同一个人]]。[[author:cz|另一位执笔者]]。[[hide:[[person:hidden|不索引]]]]',
  }
  const linked = (record, people = authors) => buildSearchIndex({
    records:[record], people, quotes:[], materials:[], hideProfanity:true,
  }).filter(hit=>hit.type==='record')
  const hits = linked(related)
  assert.equal(hits.length,1)
  const [entry] = hits
  assert.equal(entry.meta,'续篇 · 记录人 王敏')
  for (const term of ['王敏','小敏','敏敏','wm','陈舟','阿舟','李晓','晓晓']) {
    assert.ok(scoreSearchResult(entry,term)>0,term)
    assert.ok(searchResultMeta(entry,term).includes(term),term)
  }
  assert.equal(searchResultMeta(entry,'晓晓'),'续篇 · 记录人 王敏 · 参与者 李晓（晓晓）')
  assert.equal(searchResultMeta(entry,'陈舟'),'续篇 · 记录人 王敏 · 共同记录人 陈舟')
  for (const term of ['未公开关联','不可见别名','仅存在于人物简介','permanent-author','不索引'])
    assert.equal(scoreSearchResult(entry,term),0,term)
  const [renamed] = linked({...related,author:'permanent-author'},[{...authors[0],name:'王文'},...authors.slice(1)])
  assert.equal(renamed.href,entry.href)
  assert.equal(scoreSearchResult(renamed,'王敏'),0)
  assert.ok(scoreSearchResult(renamed,'王文')>0)
  const [sameName] = linked(related,[...authors,{...authors[1],id:'other',name:'王敏',alias:'同名同学',aliases:[]}])
  assert.equal(scoreSearchResult(sameName,'同名同学'),0, 'same names do not transfer associations')
  const [visible] = linked({...related,content:'[[person:lx|李晓]]'})
  assert.equal(searchResultMeta(visible,'李晓'),visible.meta, 'do not repeat a participant already named in the snippet')
  assert.equal(
    filterProfanity('cocktail 与 gearbox 保留，dick 与 傻逼 隐藏。', true),
    'cocktail 与 gearbox 保留，*** 与 *** 隐藏。',
    'Latin profanity must use word boundaries and avoid ordinary-word false positives',
  )
  assert.equal(
    filterProfanity('出生日期与历史叙述保留，化身为出生与拉完屎隐藏。', true),
    '出生日期与历史叙述保留，***与***隐藏。',
    'ambiguous Chinese characters must only be filtered as maintained abusive phrases',
  )
  const [personReference] = parseMarkup('[[person:sb|傻逼]]')
  assert.equal(personReference.id, 'sb', 'filtering must never rewrite a markup reference identifier')
  assert.equal(filterProfanity(personReference.children[0].value, true), '***')
} finally {
  await vite.close()
}
console.log('React search checks passed.')
