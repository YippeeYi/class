// Local rehearsal. The protected review and the committed decision basis are inputs, never build assets.
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { projectMarkup, extractMarkupMedia } from '../frontend/src/lib/markup.ts'
import { mediaType } from './archive-model.mjs'

process.umask(0o077)
const base = path.resolve('private-exports/migration-snapshots/archive-v2')
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const check = (condition, message) => { if (!condition) throw Error(message) }
const write = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.' + randomUUID()
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  fs.renameSync(tmp, file)
}
const lock = path.join(base, 'migration.lock')
const fd = fs.openSync(lock, 'wx')
fs.closeSync(fd)
try {
  migrate()
} finally {
  fs.unlinkSync(lock)
}

function migrate() {
  const report = JSON.parse(fs.readFileSync(path.join(base,'index.html'),'utf8')
    .match(/<script type="application\/json" id="archive">([\s\S]*?)<\/script>/)[1])
  const decision = read(path.join(base, '纸本裁决(1).json'))
  const note = read(path.join(base, 'transcription.json'))
  check(decision.schema === 'class-paper-review/1' && decision.basis === report.basis, '裁决输入不匹配')
  check(Object.keys(report.cases).sort().join() === Object.keys(decision.decisions).sort().join(), '裁决事项不完整')
  const baseline = read(path.join(base, 'baseline-sha256.json'))
  const sourcePath = file => fs.existsSync(path.join(base,'original-tree',file.slice(15))) ? path.join(base,'original-tree',file.slice(15)) : file
  function bytes(file) {
    const data = fs.readFileSync(sourcePath(file))
    check(hash(data) === baseline[file], '源文件与迁移基线不匹配')
    return data
  }
  const source = (file) => JSON.parse(bytes(file))
  const out = path.join(base, 'isolated')
  const ledgerPath = path.join(base, 'identities.json')
  check(fs.existsSync(ledgerPath) || !fs.existsSync(out),'缺少原永久身份账本，已停止迁移')
  const ledger = fs.existsSync(ledgerPath) ? read(ledgerPath) : {}
  const allocated = new Set(Object.values(ledger))
  check(allocated.size === Object.keys(ledger).length, '重复身份')
  function id(kind, key) {
    const name = kind + '/' + key
    if (!ledger[name]) {
      const value = randomUUID()
      check(!allocated.has(value), '随机身份碰撞')
      allocated.add(value)
      ledger[name] = value
    }
    return ledger[name]
  }
  const entities = new Map()
  function add(kind, key, data) {
    const uuid = id(kind, key)
    check(!entities.has(uuid), '重复实体')
    entities.set(uuid, { kind, data: { ...data, id: uuid } })
    return uuid
  }
  const entityFor = new Map()
  const protectedMedia = new Set()
  const knownMedia = new Set()
  function useMedia(value, hidden) {
    for (const media of extractMarkupMedia(value)) {
      const name = path.basename(media.src)
      knownMedia.add(name)
      if (hidden || media.src.startsWith('hidden/')) protectedMedia.add(name)
    }
  }
  const groups = { record: ['record', 'records'], supplement: ['page-supplements','page-supplements'], message: ['messages','page-messages'] }
  const aliases = []
  for (const [alias,row] of Object.entries(report.rows)) {
    const [old,kind] = groups[row.kind]
    const raw = source('private-assets/content/' + old + '/' + row.file)
    check(row.hidden === (raw.hidden === true) && raw.content === row.body, '历史文本或权限不匹配')
    const content = row.hidden ? projectMarkup(raw.content,'unwrap-quotes') : raw.content
    if (content !== raw.content) check(report.affected.find(item => item.id === alias)?.after === content, '正文清理与审定结果不一致')
    const data = { ...raw, content, hidden: row.hidden }
    if (kind === 'records') {
      const n = Number(row.file.match(/-(\d+)\.json$/)[1])
      Object.assign(data,{ chapter:'main', source_kind:'paper', record_kind:n === 0 ? 'date_entry':'entry', record_date:row.date, within_day_order:n, written_date:null })
    } else {
      data.page = row.pages[0]
      if (kind === 'page-supplements') data.supplement_index = Number(row.file.slice(3,-5))
    }
    const uuid = add(kind,row.file,data)
    entityFor.set(alias,uuid)
    aliases.push({kind, id:uuid, alias, file:row.file})
    useMedia(content,row.hidden)
  }
  entityFor.set(note.case,add('records',note.case,{
    chapter:'main',source_kind:'paper',record_kind:'entry',hidden:true,
    content:note.content,source_note:note.source_note,record_date:note.record_date,
    author:note.author,written_date:null,within_day_order:0,
  }))
  for (const kind of ['people','materials']) {
    const folder = 'private-assets/content/' + kind + '/'
    for (const file of Object.keys(baseline).filter(f => f.startsWith(folder) && f.endsWith('.json'))) {
      const raw = source(file)
      const alias = raw.id || path.basename(file,'.json')
      if (kind === 'materials') raw.sortOrder ??= aliases.filter(item=>item.kind === 'materials').length
      const uuid = add(kind,path.basename(file),raw)
      aliases.push({kind,id:uuid,alias,file:path.basename(file)})
      for (const value of Object.values(raw)) if (typeof value === 'string') useMedia(value,raw.hidden === true)
    }
  }
  const credits = source('private-assets/content/credits-page.json')
  useMedia(JSON.stringify(credits),false)
  const mediaFiles = Object.keys(baseline).filter(f => /\.(?:png|jpe?g|webp|mp4)$/i.test(f) && !f.includes('/games/'))
  const protectedCredits = new Set(Object.values(report.media).map(m=>m.file))
  const mediaIds = new Map()
  const copies = []
  const knownOrdinaryHashes = new Set(mediaFiles.filter(f=>f.includes('/content/attachments/') && knownMedia.has(path.basename(f)) && !protectedMedia.has(path.basename(f))).map(f=>baseline[f]))
  for (const file of mediaFiles) {
    const data = bytes(file)
    const name = path.basename(file)
    const scan = file.includes('/record-pages/')
    const type = mediaType(data)
    check(type,'不支持的媒体格式')
    const uuid = id('media',file)
    const location = 'media/' + (scan && !protectedCredits.has(name) ? 'scans/' : 'attachments/') + uuid + '.' + type[0]
    const sensitiveScan = scan && (/^\d+\./.test(name) || protectedCredits.has(name) || !knownOrdinaryHashes.has(baseline[file]))
    const scope = sensitiveScan || file.includes('/quiz/') || protectedMedia.has(name) || (!scan && !knownMedia.has(name) && !file.includes('/meal-map/') && name !== 'qb.jpg') ? 'admin' : 'invite'
    const purpose = file.includes('/quiz/') ? 'quiz' : file.includes('/meal-map/') ? 'map' :
      scan && !protectedCredits.has(name) ? 'scan' : 'attachment'
    add('media',file,{purpose, legacy_path:file,path:location,mime:type[1],sha256:baseline[file],access:scope,original_name:name})
    mediaIds.set(file,uuid)
    copies.push([file,location])
  }
  const paper = new Map()
  for (const [page,info] of Object.entries(report.pages).sort()) {
    const caseId = 'P-' + page
    const order = [...(decision.decisions[caseId]?.order || info.order)]
    if (page === '61') order.splice(order.indexOf('R451'), Number(order.includes('R451')))
    if (page === note.page) order.push(note.case)
    paper.set(page, order)
  }
  const appearances = new Map()
  for (const [page,order] of paper) for (const key of new Set(order)) {
    check(entityFor.has(key),'纸页引用未解析')
    appearances.set(key,[...(appearances.get(key) || []),page])
  }
  check(entityFor.size === appearances.size,'存在未关联纸页的历史记录')
  check(appearances.get('R556').join() === '74,75,76' && appearances.get('R557').join() === '75' && appearances.get('R451').join() === '62','跨页裁决不匹配')
  for (const [page,order] of paper) {
    const scan = mediaIds.get('private-assets/record-pages/' + page + '.jpeg')
    check(scan,'原件缺失')
    add('paper-pages',page,{page,scan_id:scan,members:order.map(key=>{
      const pages = appearances.get(key)
      const role = pages.length === 1 ? 'whole' : page === pages[0] ? 'start' : page === pages.at(-1) ? 'end' : 'middle'
      return {entity_id:entityFor.get(key),role}
    })})
  }
  credits.admin_attachments = [...protectedCredits].map(name=>mediaIds.get('private-assets/record-pages/' + name))
  check(credits.admin_attachments.length === 6 && credits.admin_attachments.every(Boolean),'致谢附件关联不完整')
  // Persist all allocated identities before materializing any derived files.
  write(ledgerPath,ledger)
  for (const {kind,data} of entities.values()) write(path.join(out,'content',kind,data.id + '.json'),data)
  write(path.join(out,'content/credits-page.json'),credits)
  write(path.join(out,'content/quiz/lamian.json'),source('private-assets/content/quiz/lamian.json'))
  write(path.join(out,'metadata/legacy/aliases.json'),aliases)
  for (const [file,location] of copies) {
    const target = path.join(out,location)
    fs.mkdirSync(path.dirname(target),{recursive:true})
    if (!fs.existsSync(target)) fs.copyFileSync(sourcePath(file),target)
    fs.chmodSync(target,0o600)
    check(hash(fs.readFileSync(target)) === baseline[file],'媒体副本散列不一致')
  }
  const counts = {}
  for (const {kind,data} of entities.values()) {
    const saved = read(path.join(out,'content',kind,data.id + '.json'))
    check(JSON.stringify(data) === JSON.stringify(saved),'实体回读不匹配')
    counts[kind] = (counts[kind] || 0) + 1
  }
  write(path.join(base,'migration-verification.json'),{basis:report.basis,counts,decisions:Object.keys(decision.decisions),
    multipage:[...appearances].filter(([,pages])=>pages.length>1), media_verified:copies.length,
    legacy_aliases:aliases.length, old_rows_verified:Object.keys(report.rows).length,
    date_entries:[...entities.values()].filter(v=>v.data.record_kind==='date_entry').length,
    credits_attachments:credits.admin_attachments, ledger_sha256:hash(fs.readFileSync(ledgerPath))})
  console.log('隔离迁移通过',counts)
}
