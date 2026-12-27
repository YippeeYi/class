import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { archiveEditor } from '../archive-editor.mjs'
import { readJson, uuidPattern, validDate } from '../archive-model.mjs'
import { extractMarkupReferences } from '../../frontend/src/lib/markup.ts'

export class Notice extends Error {}
export function check(condition, message = '请检查操作参数。') {
  if (!condition) throw new Notice(message)
}
export function fields(value, allowed) {
  check(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(k => allowed.includes(k)))
}
export const uuid = id => typeof id === 'string' && uuidPattern.test(id)
const editable = ['importance','title','content','annotation','author','record_date','written_date','time',
  'within_day_order','chapter','record_kind','source_kind','source_note','hidden']
function validate(row, saving) {
  const {record_date, written_date, time, within_day_order:order} = row
  for (const k of editable.filter(k=>!['hidden','within_day_order'].includes(k))) {
    check(row[k]==null || (typeof row[k]==='string' && !row[k].includes('\0')))
  }
  check(['main','continuation'].includes(row.chapter) && ['entry','date_entry'].includes(row.record_kind) &&
    ['digital','paper'].includes(row.source_kind) && typeof row.hidden==='boolean')
  check(typeof row.content==='string' && (!saving || row.content.trim()),'保存记录前请填写正文。')
  check(Number.isSafeInteger(order) && order>=0 && order<=2147483647,'同日顺序应为非负整数。')
  if (saving) {
    check(validDate(record_date) && validDate(written_date),'请核实日期，可填写年、年月、完整日期或留空。')
    check(!time || (record_date?.length===10 && /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(time)), '时刻需要完整事件日期和有效的时分。')
  }
}

export function localRecords(root) {
  const editor=archiveEditor(root)
  const metadata=path.join(root,'metadata')
  const load=kind=>fs.readdirSync(path.join(root,'content',kind),{withFileTypes:true})
    .filter(f=>f.isFile() && f.name.endsWith('.json'))
    .map(f=>readJson(path.join(root,'content',kind,f.name)))
  function catalog() {
    const aliases=new Map(readJson(path.join(metadata,'legacy/aliases.json')).map(r=>[r.id,r.alias]))
    const people=load('people').map(({id,name,alias,aliases:names})=>({
      id,name,legacy:aliases.get(id),labels:[aliases.get(id),alias,...(names||[])].filter(Boolean),
    }))
    const ids=new Map(people.flatMap(p=>[[p.id,p.id],[aliases.get(p.id),p.id]]))
    const records=load('records').map(r=>{
      const refs=extractMarkupReferences([r.content,r.annotation].join(' '))
      const participants=[r.author,...refs.participantIds,...refs.extraAuthorIds].filter(Boolean).map(k=>ids.get(k)||k)
      return {id:r.id,chapter:r.chapter,date:r.record_date,hidden:r.hidden,title:r.title,content:r.content,
        written:r.written_date,source:r.source_note,order:r.within_day_order,participants}
    }).sort((a,b)=>(b.date||'').localeCompare(a.date||'') || a.order-b.order)
    const drafts=fs.readdirSync(metadata).filter(editor.isDraft).map(name=>({
      name,time:fs.statSync(path.join(metadata,name,'record.json')).mtime.toISOString(),
    }))
    return {people,records,drafts}
  }

  // Keep the original file digest and immutable fields on the server. Re-open under
  // the CLI lock at save time so other entries added to the same day count too.
  let current
  function open(input) {
    fields(input,['id','draft'])
    check(!('id' in input && 'draft' in input))
    if ('id' in input) check(uuid(input.id))
    if ('draft' in input) check(typeof input.draft==='string' && editor.isDraft(input.draft))
    const action=input.id?'edit':input.draft?'resume':'new'
    const {base,draft}=editor.open(action,input.id||input.draft)
    const file=base.folder && path.join(base.folder,'record.json')
    const row=file?editor.readDraft(file):draft
    check(row?.id===base.id,'草稿的永久身份与原始信息不一致。')
    current={key:randomUUID(),base,row,previous:file?fs.readFileSync(file,'utf8'):null}
    return {key:current.key,id:base.id,auto:base.automaticOrder!==null && row.within_day_order===base.automaticOrder,
      row:Object.fromEntries(editable.filter(k=>Object.hasOwn(row,k)).map(k=>[k,row[k]]))}
  }
  function write(input, saving) {
    fields(input,['key','row','auto'])
    check(current && current.key===input.key && typeof input.auto==='boolean','编辑已过期，请重新打开。')
    fields(input.row,editable)
    const {base,previous}=current
    const row={...current.row,...input.row}
    validate(row,saving)
    check(row.importance===current.row.importance || ['normal','important'].includes(row.importance))
    if (row.author && row.author!==current.row.author)
      check(load('people').some(p=>p.id===row.author),'请从已有的人物中选择记录人。')
    const active=base.folder ? editor.open('resume',path.basename(base.folder)) :
      base.previous===null ? editor.open('new',null,{},base.id) : editor.open('edit',base.id)
    check(active.base.id===base.id)
    if (base.folder) check(fs.readFileSync(path.join(base.folder,'record.json'),'utf8')===previous,'草稿已被修改，请重新打开。')
    check(active.base.previous===base.previous,'原记录已变化，未覆盖现有文件。')
    if (!saving) {
      const next={...base,automaticOrder:input.auto?row.within_day_order:null}
      const name=editor.storeDraft(next,row,previous)
      return {...open({draft:name}),name}
    }
    active.save(row,input.auto)
    if (base.folder) editor.clearDraft(base.folder)
    current=null
    return open({id:row.id})
  }
  return async (action,input)=> {
    try {
      return await editor.locked(()=>{
        if(action==='catalog') { fields(input,[]);return catalog() }
        if(action==='open') return open(input)
        check(['save','draft'].includes(action))
        return write(input,action==='save')
      })
    } catch (e) {
      if(e.code==='EEXIST') throw new Notice('编辑锁被占用或记录已存在，请检查后重试。')
      if(/^(原记录已变化|同一日期及可见范围|草稿 JSON 格式)/.test(e.message)) throw new Notice(e.message)
      throw e
    }
  }
}
