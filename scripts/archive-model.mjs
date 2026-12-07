// Compile the private source tree. The browser never receives the ledger or raw source files.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { projectMarkup } from '../frontend/src/lib/markup.ts'
import { buildMediaDimensionManifests } from './media-manifest.mjs'

export const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
export const readJson = f => JSON.parse(fs.readFileSync(f,'utf8'))
export function mediaType(bytes) {
  if (bytes[0]===255 && bytes[1]===216 && bytes[2]===255) return ['jpeg','image/jpeg']
  if (bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return ['png','image/png']
  if (bytes.subarray(0,4).toString()==='RIFF' && bytes.subarray(8,12).toString()==='WEBP') return ['webp','image/webp']
  if (bytes.subarray(4,8).toString()==='ftyp') return ['mp4','video/mp4']
  if (bytes.subarray(0,5).toString()==='%PDF-') return ['pdf','application/pdf']
  return null
}
export function validDate(value) {
  if (value === null || value === undefined) return true
  if (typeof value !== 'string' || !/^\d{4}(-\d{2}(-\d{2})?)?$/.test(value) || value.startsWith('0000')) return false
  const full = (value + '-01-01').slice(0,10)
  const date = new Date(full + 'T00:00:00Z')
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0,10) === full
}
export function assertRecord(row) {
  if (!uuidPattern.test(row.id) || !['main','continuation'].includes(row.chapter) ||
      !['paper','digital'].includes(row.source_kind) || !['entry','date_entry'].includes(row.record_kind) ||
      typeof row.hidden !== 'boolean' || typeof row.content !== 'string' || !row.content.trim() ||
      !validDate(row.record_date) || !validDate(row.written_date) ||
      !Number.isInteger(row.within_day_order) || row.within_day_order < 0 || row.within_day_order > 2147483647) throw Error('档案字段无效：'+row.id)
  if (row.hidden && [row.content,row.annotation].some(value => typeof value === 'string' && projectMarkup(value,'unwrap-quotes') !== value))
    throw Error('隐藏正文或注解含独立名言标记')
}
export async function compileArchive(root) {
  const content = path.join(root,'content')
  const ids = new Set()
  const load = kind => fs.readdirSync(path.join(content,kind)).filter(f=>f.endsWith('.json')).sort().map(file=>{
    const row = readJson(path.join(content,kind,file))
    if (!uuidPattern.test(row.id) || row.id+'.json' !== file || ids.has(row.id)) throw Error('重复或不匹配的档案永久身份')
    ids.add(row.id)
    return row
  })
  const aliases = readJson(path.join(root,'metadata/legacy/aliases.json'))
  const aliasById = new Map(aliases.map(a=>[a.id,a]))
  if (aliasById.size !== aliases.length) throw Error('重复的实体兼容键')
  const people = load('people'), materials = load('materials'), records = load('records')
  const messages = load('page-messages'), supplements = load('page-supplements'), pages = load('paper-pages')
  const media = load('media')
  const previewIndex = path.join(root,'metadata/previews.json')
  const previews = fs.existsSync(previewIndex) ? readJson(previewIndex) : {}
  const tables = new Map()
  const files = new Map()
  function table(name,onConflict,rows) {
    if (new Set(rows.map(r=>r[onConflict])).size !== rows.length) throw Error('重复数据库键 '+name)
    tables.set(name,{onConflict,rows})
  }
  const byKey = rows => {
    const map = new Map()
    for (const row of rows) {
      const a = aliasById.get(row.id)
      for (const k of [row.id,a?.alias,a?.file,a?.file?.replace(/\.json$/,'')].filter(Boolean)) {
        if (map.has(k) && map.get(k) !== row) throw Error('历史别名冲突')
        map.set(k,row)
      }
    }
    return map
  }
  const peopleKeys = byKey(people), materialKeys = byKey(materials), recordKeys = new Map(records.map(record => [record.id, record]))
  const credit = readJson(path.join(content,'credits-page.json'))
  const protectedHashes = new Set(media.filter(m=>m.access==='admin').map(m=>m.sha256))
  const sourceKeys = new Map(media.map(m=>[m.id,m]))
  for (const m of media.filter(m=>m.purpose==='attachment' && m.legacy_path)) sourceKeys.set(m.original_name,m)
  function protect(key) {
    const name = String(key).replace(/^hidden\//,'')
    const m=sourceKeys.get(name) || sourceKeys.get(path.basename(name))
    if (m) protectedHashes.add(m.sha256)
  }
  for (const r of [...records,...messages,...supplements].filter(r=>r.hidden)) {
    for(const value of [r.content,r.annotation]) projectMarkup(String(value || ''),{
      media:(_,key)=>{protect(key);return ''},reference:(_kind,_key,label)=>label
    })
    for(const item of r.attachments || []) protect(item.file || item)
  }
  const mediaByKey = new Map()
  const catalog = media.map(m=>{
    const localPath = path.resolve(root,m.path)
    if (!localPath.startsWith(path.resolve(root,'media')+path.sep) || !['invite','admin'].includes(m.access) ||
        !['scan','attachment','map','quiz'].includes(m.purpose)) throw Error('媒体路径、用途或权限无效')
    const bytes = fs.readFileSync(localPath)
    const type = mediaType(bytes)
    if (!type || m.mime!==type[1] || path.extname(localPath)!=='.'+type[0]) throw Error('媒体内容、MIME 或扩展名不一致')
    if (createHash('sha256').update(bytes).digest('hex') !== m.sha256) throw Error('媒体摘要不符')
    const scope = protectedHashes.has(m.sha256) || m.purpose === 'scan' ? 'admin' : 'invite'
    const filename = m.id + '-' + m.sha256.slice(0,16) + path.extname(localPath)
    const objectName = m.purpose === 'scan' ? 'images/record-pages/'+filename :
      m.purpose === 'quiz' ? 'images/quiz/'+filename : m.purpose === 'map' ? 'images/private/'+filename :
      (scope === 'admin' ? 'hidden/' : '')+'data/attachments/'+filename
    files.set(objectName,{localPath,remotePath:objectName})
    if (m.purpose==='map') table('class_private_assets','asset_key',[{asset_key:'meal-map',width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20)}])
    const entry = {id:m.id,logical_name:m.purpose==='map'?'images/private/meal-map.png':m.original_name === 'qb.jpg' && m.legacy_path==='private-assets/content/attachments/qb.jpg'?'data/attachments/qb.jpg':null,object_name:objectName,access_scope:scope,mime:m.mime,sha256:m.sha256,
      credits_order:credit.admin_attachments?.includes(m.id) ? credit.admin_attachments.indexOf(m.id) : null,
      preview_name:null,preview_sha256:null}
    const preview=previews[m.id]
    if (preview && m.purpose==='scan') {
      const localPath=path.join(root,'media/previews',m.id+'.jpeg')
      const payload=fs.readFileSync(localPath)
      if (preview.original_sha256!==m.sha256 || createHash('sha256').update(payload).digest('hex')!==preview.sha256 ||
          mediaType(payload)?.[1]!=='image/jpeg') throw Error('纸页预览需重新生成')
      const name='images/record-pages/previews/'+m.id+'-'+preview.sha256+'.jpeg'
      files.set(name,{localPath,remotePath:name})
      entry.preview_name=name
      entry.preview_sha256=preview.sha256
    }
    mediaByKey.set(m.id,entry)
    if (m.purpose === 'attachment') mediaByKey.set(m.original_name,entry)
    if (m.legacy_path) mediaByKey.set(m.legacy_path,entry)
    return entry
  })
  const personKey = key => { const p = peopleKeys.get(key); return p ? aliasById.get(p.id)?.alias || p.id : key || '' }
  const legacyFile = r => aliasById.get(r.id)?.file || r.id+'.json'
  const mediaRef = (key,hidden) => {
    const m = mediaByKey.get(key) || mediaByKey.get(path.basename(key))
    if (!m) throw Error('媒体引用无法解析：'+key)
    return m.access_scope === 'admin' && !hidden ? null : m
  }
  function markup(text,hidden=false) {
    return projectMarkup(String(text || ''), {
      media(kind,key) {
        const m=mediaRef(key.trim(),hidden)
        return m ? '[['+kind+':'+(m.access_scope==='admin'?'hidden/':'')+path.basename(m.object_name)+']]' : ''
      },
      reference(kind,key,label) {
        if(kind==='quote') return '[['+kind+':'+key+'|'+label+']]'
        const target=(kind==='record'?recordKeys:kind==='material'?materialKeys:peopleKeys).get(key)
        if(kind==='record' && !target) throw Error('记录引用必须使用永久 UUID')
        if(kind==='record' && target.hidden && !hidden) return '相关记录'
        const resolved=target?(kind==='record'?target.id:aliasById.get(target.id)?.alias || target.id):key
        return '[['+kind+':'+resolved+'|'+label+']]'
      }
    })
  }
  function projectFields(value) {
    if (typeof value === 'string' && value.includes('[[')) return markup(value)
    if (Array.isArray(value)) return value.map(projectFields)
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,projectFields(item)]))
    return value
  }
  const recordSet = new Map([...records,...messages,...supplements].map(row=>[row.id,row]))
  const linked = new Map()
  for (const p of [...pages].sort((a,b)=>Number(a.page)-Number(b.page))) {
    if (!/^\d+$/.test(p.page) || !media.some(m=>m.id===p.scan_id && m.purpose==='scan') || !Array.isArray(p.members))
      throw Error('纸页缺失原件或顺序')
    for (const m of p.members) {
      const row = recordSet.get(m.entity_id)
      if (!row || row.source_kind==='digital' || !['whole','start','middle','end'].includes(m.role)) throw Error('纸页成员无效')
      if (row.page && row.page!==p.page) throw Error('页箴言或补充归属纸页不符')
      const memberships = linked.get(m.entity_id) || new Map()
      if (memberships.has(p.page) && memberships.get(p.page)!==m.role) throw Error('同页跨页标记不一致')
      memberships.set(p.page,m.role)
      linked.set(m.entity_id,memberships)
    }
  }
  for (const memberships of linked.values()) {
    const roles = [...memberships.values()]
    if (roles.length===1 ? roles[0]!=='whole' : roles[0]!=='start' || roles.at(-1)!=='end' || roles.slice(1,-1).some(role=>role!=='middle'))
      throw Error('跨页起止编排不完整')
  }
  const eventPositions = new Set()
  for (const r of records) {
    assertRecord(r)
    const position = JSON.stringify([r.record_date ?? null, r.hidden, r.within_day_order])
    if (eventPositions.has(position)) throw Error('记录日期及同范围编排序号重复：'+r.id)
    eventPositions.add(position)
    if (r.source_kind==='paper' && !linked.has(r.id)) throw Error('纸本条目缺失真实页关联')
  }
  for (const a of aliases) if (!ids.has(a.id)) throw Error('孤立历史别名')
  const annotationFields = r => Object.hasOwn(r,'annotation') ? {
    annotation: r.annotation == null ? null : markup(r.annotation,r.hidden) || null,
  } : {}
  table('class_records','file_name',records.map(r=>{
    const attachment = (r.attachments || []).flatMap(item=>{
      const m = mediaRef(item.file || item,r.hidden)
      return m ? [{file:m.object_name,name:item.name || ''}] : []
    })
    return {file_name:legacyFile(r),archive_id:r.id,
      record_date:r.record_date,record_time:r.time || null,record_kind:r.record_kind,source_kind:r.source_kind,
      chapter:r.chapter,hidden:r.hidden,title:r.title || null,within_day_order:r.within_day_order,
      written_date:r.written_date || null,source_note:r.source_note || null,author:personKey(r.author),
      content:markup(r.content,r.hidden),importance:r.importance || 'normal',...(Object.hasOwn(r,'attachments') ? {attachments:attachment} : {}),
      ...(Object.hasOwn(r,'image_path') ? {image_path:r.image_path ? mediaRef(r.image_path,r.hidden)?.object_name || null : null} : {}),
      ...annotationFields(r),raw:{hidden:r.hidden,...annotationFields(r)}}
  }))
  table('class_people','id',people.map(p=>({id:personKey(p.id),archive_id:p.id,name:p.name,alias:p.alias||'',
    aliases:p.aliases || (p.alias?[p.alias]:[]),role:p.role||'student',subject:p.subject==null?null:String(p.subject),main:p.main===true,bio:markup(p.bio),
    ...(Object.hasOwn(p,'avatar') ? {avatar_url:p.avatar?mediaRef(p.avatar,false)?.object_name || null:null} : {}),raw:{}})))
  table('class_materials','id',materials.map((r,i)=>({id:aliasById.get(r.id)?.alias || r.id,archive_id:r.id,
    material_id:aliasById.get(r.id)?.alias||r.id,title:r.title,content:markup(r.content),sort_order:r.sortOrder??i,raw:{}})))
  table('class_record_pages','page',pages.map(p=>({page:p.page,archive_id:p.id,start_file:null,end_file:null,
    image_path:mediaByKey.get(p.scan_id).object_name,sort_order:Number(p.page)-1,hidden:p.hidden===true,members:p.members,raw:{}})))
  const aux = r => ({archive_id:r.id,page:r.page,hidden:r.hidden,author:personKey(r.author),content:markup(r.content,r.hidden),
    ...annotationFields(r),raw:{hidden:r.hidden,...annotationFields(r)}})
  table('class_page_messages','page',messages.map(aux))
  table('class_page_supplements','file_name',supplements.map(r=>({...aux(r),file_name:legacyFile(r),
    supplement_index:r.supplement_index,sort_order:r.supplement_index,...(Object.hasOwn(r,'date') ? {event_date:r.date} : {}),
    ...(Object.hasOwn(r,'time') ? {event_time:r.time} : {}),
    ...(Object.hasOwn(r,'importance') ? {importance:r.importance} : {}),
    raw:{...aux(r).raw,date:r.date,time:r.time,importance:r.importance}})))
  table('class_credits_page','id',[{id:'main',title:credit.title,sections:projectFields(credit.sections),thanks:projectFields(credit.thanks),
    original_images:credit.originalImages.map(item=>({...item,content:markup(item.content)})),raw:{}}])
  const questions=readJson(path.join(content,'quiz/lamian.json'))
  table('class_quiz_questions','id',questions.map((q,i)=>({id:q.id,content_key:'lamian',question_group:'lamian',question_type:'fill',
    prompt:q.prompt,answer:q.answer,image_path:mediaByKey.get('private-assets/'+q.image.replace(/^images\//,'')).object_name,sort_order:i,raw:{}})))
  const dimensions=await buildMediaDimensionManifests('.',files)
  for (const [scope,values] of Object.entries(dimensions)) {
    const admin=scope==='hidden'
    const key=(admin?'hidden/':'')+'data/attachments/record-media-dimensions.txt'
    const body=Buffer.from(JSON.stringify({version:1,dimensions:values}))
    const digest=createHash('sha256').update(body).digest('hex')
    const physical=key.replace('.txt','-'+digest+'.txt')
    files.set(physical,{localPath:physical,remotePath:physical,body})
    catalog.push({id:admin?'cc482afd-de59-404c-8939-5d903dfe28d7':'dbc42267-d411-479a-9dfc-4a2c36319b83',logical_name:key,object_name:physical,
      access_scope:admin?'admin':'invite',mime:'application/json',sha256:createHash('sha256').update(body).digest('hex'),credits_order:null})
  }
  table('class_archive_media','id',catalog)
  return {tables,files}
}
