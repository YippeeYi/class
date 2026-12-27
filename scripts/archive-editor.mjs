// Shared by the local CLI and the paired maintenance console. Never imported by the site.
import fs from 'node:fs'
import path from 'node:path'
import {randomUUID,createHash} from 'node:crypto'
import {assertRecord, readJson, uuidPattern} from './archive-model.mjs'
import {projectMarkup} from '../frontend/src/lib/markup.ts'

export function atomic(file,data,previous) {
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

export function archiveEditor(root) {
  const content=path.join(root,'content')
  const metadataDir=path.join(root,'metadata')
  async function locked(run) {
    const lock=path.join(metadataDir,'.editor.lock')
    const fd=fs.openSync(lock,'wx');fs.closeSync(fd)
    try { return await run() } finally {fs.unlinkSync(lock)}
  }
  function clearDraft(folder) {
    const file=path.join(folder,'record.json')
    // A resumed directory may also contain a maintainer's own comparison files.
    fs.unlinkSync(file)
    fs.unlinkSync(path.join(folder,'base.json'))
    if (!fs.readdirSync(folder).length) fs.rmdirSync(folder)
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
  function open(action,arg,values={},newId) {
    const recovering=action==='resume'?resumeDraft(arg):null
    const id=recovering?.id || (action==='new'?newId ?? randomUUID():arg)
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
    const save=(edited,autoOrder)=>{
      if(edited?.id!==id) throw Error('永久身份不可更改，请与草稿目录 base.json 中的 id 核对。')
      if (edited.hidden) {
        if (typeof edited.content==='string') edited.content=projectMarkup(edited.content,'unwrap-quotes')
        if (typeof edited.annotation==='string') edited.annotation=projectMarkup(edited.annotation,'unwrap-quotes')
      }
      assertRecord(edited)
      const collisions=sameDay(edited.record_date,edited.hidden)
      // Use the saved event date and scope, which can differ from the initial draft.
      const automatic = autoOrder ?? (base.automaticOrder!==null && edited.within_day_order===base.automaticOrder)
      if (automatic || collisions.some(row=>row.within_day_order===edited.within_day_order)) {
        if (!automatic && action !== 'hide' && action !== 'unhide') throw Error('同一日期及可见范围已使用此编排序号')
        edited.within_day_order=nextOrder(collisions)
        assertRecord(edited)
      }
      atomic(file,edited,before)
    }
    const draft=action==='new'?{id,chapter:values.chapter??'continuation',source_kind:values.source??'digital',record_kind:values.kind??'entry',
      hidden:!!values.hidden,record_date:values.date||null,written_date:values.written||null,within_day_order:order,
      ...(values.time ? {time:values.time} : {}),
      title:values.title||null,author:values.author||null,source_note:values.note||null,content:values.body?fs.readFileSync(values.body,'utf8'):''}:recovering?null:JSON.parse(before)
    return {draft,base,file,save}
  }
  function storeDraft(base, row, previous) {
    const folder=base.folder || fs.mkdtempSync(path.join(metadataDir,'.edit-'))
    const info=path.join(folder,'base.json')
    const {id,previous:hash,automaticOrder}=base
    atomic(info,{id,previous:hash,automaticOrder},base.folder?fs.readFileSync(info,'utf8'):null)
    atomic(path.join(folder,'record.json'),row,previous)
    return path.basename(folder)
  }
  return {isDraft,readDraft,clearDraft,open,locked,storeDraft}
}
