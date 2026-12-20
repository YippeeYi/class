// Private, local editorial commands. All edits are staged, validated and atomically replaced.
import fs from 'node:fs'
import path from 'node:path'
import {randomUUID,createHash} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {parseArgs} from 'node:util'
import {assertRecord, compileArchive, mediaType, readJson, uuidPattern} from './archive-model.mjs'
import {extractMarkupReferences, projectMarkup} from '../frontend/src/lib/markup.ts'
process.umask(0o077)
const {positionals,values}=parseArgs({allowPositionals:true,options:{
  root:{type:'string',default:'private-assets'},chapter:{type:'string',default:'continuation'},
  source:{type:'string',default:'digital'},kind:{type:'string',default:'entry'},hidden:{type:'boolean'},
  date:{type:'string'},time:{type:'string'},written:{type:'string'},author:{type:'string'},title:{type:'string'},
  body:{type:'string'},note:{type:'string'},order:{type:'string'},editor:{type:'string'}
}})
const [kind, action, arg]=positionals
const root=path.resolve(values.root)
const content=path.join(root,'content')
const metadataDir=path.join(root,'metadata')
const aliases=readJson(path.join(root,'metadata/legacy/aliases.json'))
function atomic(file,data,previous) {
  const tmp=file+'.'+randomUUID()+'.tmp'
  fs.writeFileSync(tmp,JSON.stringify(data,null,2)+'\n',{flag:'wx',mode:0o600})
  try {
    if (previous===null) fs.linkSync(tmp,file)
    else {
      if (fs.readFileSync(file,'utf8')!==previous) throw Error('源文件已变化，请重新核对')
      fs.renameSync(tmp,file)
    }
  } finally {fs.rmSync(tmp,{force:true})}
}
function resolveRecord(key) {
  const id=key || ''
  if (!uuidPattern.test(id)) throw Error('没有找到记录')
  return path.join(content,'records',id+'.json')
}
const draftName=/^\.edit-[a-zA-Z0-9]{6}$/
const sourceHash=before=>before===null?null:createHash('sha256').update(before).digest('hex')
function isDraft(name) {
  if (!draftName.test(name)) return false
  const folder=path.join(metadataDir,name)
  return fs.lstatSync(folder,{throwIfNoEntry:false})?.isDirectory() &&
    ['record.json','base.json'].every(file=>fs.lstatSync(path.join(folder,file),{throwIfNoEntry:false})?.isFile())
}
function readDraft(file) {
  const text=fs.readFileSync(file,'utf8')
  try { return JSON.parse(text) }
  catch(error) {
    // The default JSON error can include a fragment of a private transcription.
    const at=error.message.match(/\(line (\d+) column (\d+)\)$/)
    throw Error('草稿 JSON 格式有误'+(at?'，请检查第 '+at[1]+' 行第 '+at[2]+' 列。':'。'))
  }
}
function resumeDraft(name) {
  if (!isDraft(name)) throw Error('未找到可恢复的草稿，请运行 record drafts 查看。')
  const folder=path.join(metadataDir,name)
  const {id,previous,automaticOrder}=readDraft(path.join(folder,'base.json')) || {}
  if (typeof id!=='string' || !uuidPattern.test(id) || (previous!==null && !/^[a-f0-9]{64}$/.test(previous)) ||
      (automaticOrder!==null && !Number.isInteger(automaticOrder))) throw Error('草稿的原始信息不完整。')
  return {folder,id,previous,automaticOrder}
}
function editDraft(row,base,save) {
  const folder=base.folder || fs.mkdtempSync(path.join(metadataDir,'.edit-'))
  const file=path.join(folder,'record.json')
  const initial=base.folder?fs.readFileSync(file,'utf8'):JSON.stringify(row,null,2)+'\n'
  let saved=false
  try {
    if (!base.folder) {
      fs.writeFileSync(path.join(folder,'base.json'),JSON.stringify(base),{flag:'wx',mode:0o600})
      fs.writeFileSync(file,initial,{flag:'wx',mode:0o600})
    }
    const child=spawnSync(values.editor || process.env.VISUAL || process.env.EDITOR || 'vi',[file],{stdio:'inherit'})
    if (child.status!==0) throw Error('编辑器未正常关闭')
    if (!fs.lstatSync(file,{throwIfNoEntry:false})?.isFile()) throw Error('编辑器没有留下可读取的文件。')
    save(readDraft(file))
    saved=true
  } finally {
    const info=fs.lstatSync(file,{throwIfNoEntry:false})
    const empty=!info || (info.isFile() && !info.size)
    if (!base.folder && (saved || empty || (info.isFile() && fs.readFileSync(file,'utf8')===initial))) {
      fs.rmSync(folder,{recursive:true,force:true})
    } else if (saved) {
      // A resumed directory may also contain a maintainer's own comparison files.
      fs.unlinkSync(file)
      fs.unlinkSync(path.join(folder,'base.json'))
      if (!fs.readdirSync(folder).length) fs.rmdirSync(folder)
    } else {
      if (base.folder && empty) fs.writeFileSync(file,initial,{mode:0o600})
      if (isDraft(path.basename(folder))) {
        console.error('已保留本机草稿，可运行 npm run archive -- record resume '+path.basename(folder))
        if (values.root!=='private-assets') console.error('恢复时请沿用相同的 --root。')
      }
    }
  }
}
async function main() {
  if(kind==='references' && action==='check') {
    const {tables,files}=await compileArchive(root)
    const {auditPublication}=await import('./archive-governance.mjs')
    const report=auditPublication({tables,storageAssets:files})
    if(!report.ok) throw Error(report.errors.map(e=>e.code).join(', '))
    console.log('档案及引用检查通过。');return
  }
  if(kind==='find') {
    const q=(action || '').toLowerCase()
    const byId=new Map(aliases.map(entry=>[entry.id,entry]))
    const files=group=>fs.readdirSync(path.join(content,group)).filter(file=>file.endsWith('.json'))
    const people=new Map()
    const peopleByKey=new Map()
    for (const file of files('people')) {
      const person=readJson(path.join(content,'people',file))
      people.set(file,person)
      const entry=byId.get(person.id)
      const legacy=entry?.kind==='people'?entry.alias:null
      const terms=[person.name,person.alias,...(Array.isArray(person.aliases)?person.aliases:[]),person.id,legacy]
      // Only identity keys can join a record to a person. Display names can be shared.
      for (const key of [person.id,legacy]) if (key) peopleByKey.set(key,terms)
    }
    for(const group of ['records','people','materials']) for(const f of group==='people'?people.keys():files(group)) {
      const row=group==='people'?people.get(f):readJson(path.join(content,group,f))
      const entry=group==='records'?null:byId.get(row.id)
      const displayFields=[row.id,row.title,row.name,row.chapter,row.record_date,row.author,row.content,row.bio,
        entry?.alias,entry?.file]
      if(group==='people') displayFields.push(...(peopleByKey.get(row.id) || []))
      if(group==='records') {
        const references=extractMarkupReferences([row.content,row.annotation].filter(Boolean).join(' '))
        displayFields.push(row.hidden?'隐藏':'普通',row.chapter==='continuation'?'续篇':'正篇',
          row.record_date ? null : '日期待考',row.written_date,row.source_note,row.record_kind)
        for (const key of [row.author,...references.participantIds,...references.extraAuthorIds])
          displayFields.push(...(peopleByKey.get(key) || []))
      }
      if(displayFields.some(value=>typeof value==='string' && value.toLowerCase().includes(q))) {
        console.log(path.join(content,group,f),entry?.alias||'',row.title||row.name||row.record_date||'')
      }
    }
    return
  }
  if (kind==='media' && action==='previews') {
    const directory=path.join(root,'media/previews')
    const index=path.join(root,'metadata/previews.json')
    const previous=fs.existsSync(index) ? fs.readFileSync(index,'utf8') : null
    const known=previous ? JSON.parse(previous) : {}
    const previews={}
    const paper=path.join(content,'paper-pages')
    const scans=new Set(fs.readdirSync(paper).filter(name=>name.endsWith('.json')).map(name=>readJson(path.join(paper,name)).scan_id))
    fs.mkdirSync(directory,{recursive:true})
    for (const file of fs.readdirSync(path.join(content,'media')).filter(name=>name.endsWith('.json'))) {
      const row=readJson(path.join(content,'media',file))
      if (row.purpose!=='scan' || !scans.has(row.id)) continue
      if (!uuidPattern.test(row.id)) throw Error('纸页媒体身份无效')
      const original=path.resolve(root,row.path)
      if (!original.startsWith(path.resolve(root,'media/scans')+path.sep)) throw Error('原件路径无效')
      if (createHash('sha256').update(fs.readFileSync(original)).digest('hex')!==row.sha256) throw Error('纸页原件摘要不符')
      const existing=known[row.id]
      const target=path.join(directory,row.id+'.jpeg')
      if (existing?.original_sha256===row.sha256 && fs.existsSync(target) &&
          createHash('sha256').update(fs.readFileSync(target)).digest('hex')===existing.sha256) {
        previews[row.id]=existing
        continue
      }
      const temporary=path.join(directory,randomUUID()+'.jpeg')
      try {
        const result=spawnSync('sips',['-s','format','jpeg','-s','formatOptions','72','-Z','1200',original,'--out',temporary])
        if (result.status!==0) throw Error('生成纸页预览需要 macOS sips')
        const bytes=fs.readFileSync(temporary)
        if (mediaType(bytes)?.[1]!=='image/jpeg') throw Error('纸页预览格式错误')
        fs.renameSync(temporary,target)
        previews[row.id]={original_sha256:row.sha256,sha256:createHash('sha256').update(bytes).digest('hex')}
      } finally {fs.rmSync(temporary,{force:true})}
    }
    atomic(index,previews,previous)
    console.log(`纸页预览已检查：${Object.keys(previews).length}`)
    return
  }
  if (kind==='media' && action==='import' && arg) {
    const bytes=fs.readFileSync(arg)
    const type = mediaType(bytes)
    if (!type) throw Error('未识别文件格式')
    const [ext,mime] = type
    const id=randomUUID(), location='media/attachments/'+id+'.'+ext
    const metadata={id,path:location,mime,purpose:'attachment',access:values.hidden?'admin':'invite',original_name:path.basename(arg),sha256:createHash('sha256').update(bytes).digest('hex')}
    fs.writeFileSync(path.join(root,location),bytes,{flag:'wx'})
    try { atomic(path.join(content,'media',id+'.json'),metadata,null) }
    catch(error) { fs.unlinkSync(path.join(root,location));throw error }
    console.log(id);return
  }
  if(kind==='record' && action==='drafts') {
    const names=fs.readdirSync(metadataDir).filter(isDraft).sort()
    for (const name of names) console.log(name,fs.statSync(path.join(metadataDir,name,'record.json')).mtime.toISOString())
    if (!names.length) console.log('没有待恢复草稿。')
    return
  }
  if(kind==='record' && ['new','edit','resume','hide','unhide'].includes(action)) {
    const recovering=action==='resume'?resumeDraft(arg):null
    const id=recovering?.id || (action==='new'?randomUUID():arg)
    const file=resolveRecord(id)
    const before=action==='new' || (recovering && !fs.existsSync(file))?null:fs.readFileSync(file,'utf8')
    if (recovering && sourceHash(before)!==recovering.previous)
      throw Error('原记录已变化，未覆盖现有文件。请核对草稿与原记录。')
    const others=fs.readdirSync(path.join(content,'records'))
      .filter(name=>name.endsWith('.json') && name!==path.basename(file))
      .map(name=>readJson(path.join(content,'records',name)))
    const sameDay=(date,hidden)=>others.filter(row=>(row.record_date??null)===(date??null) && row.hidden===hidden)
    const nextOrder=rows=>rows.reduce((next,row)=>Math.max(next,row.within_day_order+1),0)
    const order=Number(values.order ?? nextOrder(sameDay(values.date,!!values.hidden)))
    const base=recovering || {id,previous:sourceHash(before),automaticOrder:action==='new' && values.order===undefined?order:null}
    const save=edited=>{
      if(edited?.id!==id) throw Error('永久身份不可更改，请与草稿目录 base.json 中的 id 核对。')
      if (edited.hidden) {
        if (typeof edited.content==='string') edited.content=projectMarkup(edited.content,'unwrap-quotes')
        if (typeof edited.annotation==='string') edited.annotation=projectMarkup(edited.annotation,'unwrap-quotes')
      }
      assertRecord(edited)
      const collisions=sameDay(edited.record_date,edited.hidden)
      // Use the saved event date and scope, which can differ from the initial draft.
      const automatic = base.automaticOrder!==null && edited.within_day_order===base.automaticOrder
      if (automatic || collisions.some(row=>row.within_day_order===edited.within_day_order)) {
        if (!automatic && action !== 'hide' && action !== 'unhide') throw Error('同一日期及可见范围已使用此编排序号')
        edited.within_day_order=nextOrder(collisions)
        assertRecord(edited)
      }
      atomic(file,edited,before)
    }
    const draft=action==='new'?{id,chapter:values.chapter,source_kind:values.source,record_kind:values.kind,
      hidden:!!values.hidden,record_date:values.date||null,written_date:values.written||null,within_day_order:order,
      ...(values.time ? {time:values.time} : {}),
      title:values.title||null,author:values.author||null,source_note:values.note||null,content:values.body?fs.readFileSync(values.body,'utf8'):''}:recovering?null:JSON.parse(before)
    if (action==='hide' || action==='unhide') save({...draft,hidden:action==='hide'})
    else if (action==='new' && values.body) save(draft)
    else editDraft(draft,base,save)
    console.log(file)
    return
  }
  throw Error('命令：record new | record edit/hide/unhide <身份> | record drafts | record resume <草稿名> | find <关键词> | media import <文件> | media previews | references check')
}
const lock=path.join(metadataDir,'.editor.lock')
const fd=fs.openSync(lock,'wx');fs.closeSync(fd)
try { await main() } finally {fs.unlinkSync(lock)}
