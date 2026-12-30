import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { bankStatus } from '../exam-bank.mjs'
import { manageAnnotations } from '../admin-annotations.mjs'
import { check, fields, localRecords, Notice, uuid } from './records.mjs'

const admin=fileURLToPath(new URL('../admin.mjs',import.meta.url))
export async function runAdmin(root, args, fingerprint='') {
  const json=args.includes('--json')
  try {
    const {stdout}=await promisify(execFile)(process.execPath,[admin,...args],{
      cwd:root,maxBuffer:32*1024*1024,env:{...process.env,CLASS_REVIEWED_PLAN:fingerprint},
    })
    return json ? JSON.parse(stdout) : {ok:true}
  } catch (error) {
    if(error.stderr?.includes('EXAM_BANK_PENDING')) throw new Notice('档案已发布，题库待更新。请刷新题库状态并重试。')
    if(json && error.stdout?.startsWith('{')) {
      const report=JSON.parse(error.stdout)
      if(report.ok===false) return report
    }
    throw new Notice(json?'审计或计划失败，请核查本地源、引用和目标配置。':
      '操作未确认成功。请核查计划是否变化，检查快照及回执，勿直接重复写入。')
  }
}

function reviewOptions(action,input) {
  fields(input,action==='approve'?['ticket','confirm','body','signature','person_id','nickname']:['ticket','confirm'])
  check(input.confirm===action)
  if(action!=='approve') return {}
  const {body,signature,person_id,nickname}=input
  check(typeof body==='string' && body.trim() && !body.includes('\0') && [...body].length<=2000,'集注需有正文，最多 2000 字。')
  if(signature==='person') check(uuid(person_id))
  if(signature==='nickname') check(typeof nickname==='string' && nickname.trim() && [...nickname].length<=24 &&
    !/[\p{Cc}<>\u200b-\u200f\u202a-\u202e\u2066-\u2069]/u.test(nickname),'请核实昵称，最多 24 字。')
  check((signature==='person')===('person_id' in input) && (signature==='nickname')===('nickname' in input))
  check(['keep','anonymous','person','nickname'].includes(signature))
  return signature==='keep'?{body}:{body,signature,person_id,nickname}
}

export function operations({root,request,project,execute=runAdmin}) {
  const local=localRecords(path.join(root,'private-assets'))
  const snapshots=path.join(root,'private-exports/publish-snapshots')
  let review,plan
  const snapshotList=()=>fs.existsSync(snapshots)?fs.readdirSync(snapshots,{withFileTypes:true})
    .filter(d=>d.isDirectory() && /^\d{4}-\d\d-\d\dT[\d-]+Z-[a-f0-9]{8}$/.test(d.name))
    .map(({name})=>({name,applied:fs.existsSync(path.join(snapshots,name,'applied-patch.json')),
      staged:fs.existsSync(path.join(snapshots,name,'pending-patch.json'))})).reverse():[]
  return async (action,input)=>{
    if(['catalog','open','save','draft'].includes(action)){
      const data=await local(action,input)
      if(action==='save') plan=null
      return action==='catalog'?{...data,project}:data
    }
    if(action==='audit'){fields(input,[]);return execute(root,['audit','--json'])}
    if(action==='snapshots'){fields(input,[]);return snapshotList()}
    check(project && request,'请在本机配置管理环境，重启后再操作。')
    if(action==='examStatus'||action==='examRetry'){
      const retry=action==='examRetry'
      fields(input,retry?['confirm']:[])
      if(retry)check(input.confirm==='examRetry')
      return bankStatus(request,retry)
    }
    if(action==='list'){
      fields(input,['status'])
      check(['pending','published','rejected','withdrawn'].includes(input.status))
      return manageAnnotations(request,'list',{status:input.status})
    }
    if(action==='show'){
      fields(input,['id'])
      check(uuid(input.id))
      const [note]=await manageAnnotations(request,'show',{id:input.id})
      check(note?.id===input.id,'未找到投稿。')
      review={note,ticket:randomUUID()}
      return review
    }
    if(['approve','reject','withdraw'].includes(action)){
      const options=reviewOptions(action,input)
      check(review && review.ticket===input.ticket,'请重新查看详情。')
      const {note}=review
      check(note.status===(action==='withdraw'?'published':'pending') &&
        (action!=='approve' || note.record?.content!=null),'当前状态或原记录不允许此操作。')
      review=null
      const [fresh]=await manageAnnotations(request,'show',{id:note.id})
      check(JSON.stringify(fresh)===JSON.stringify(note),'投稿或原记录已变化，请刷新。')
      return manageAnnotations(request,action,{id:note.id,...options})
    }
    if(action==='plan'){
      fields(input,[])
      plan=null
      const data=await execute(root,['publish','--json'])
      check(data.audit?.ok && /^[a-f0-9]{64}$/.test(data.fingerprint),'计划无效，请先检查审计结果。')
      const {database,fields:changes}=data.changes
      plan={fingerprint:data.fingerprint,expires:Date.now()+15*60_000,
        deletions:Object.values(database).some(d=>d.removed.length),
        conflicts:Object.values(changes).some(list=>list.some(field=>field.conflict))}
      return {...data,...plan}
    }
    if(action==='publish'){
      fields(input,['confirm','fingerprint','deletions','conflicts'])
      check(plan && plan.expires>Date.now() && input.confirm===action && input.fingerprint===plan.fingerprint &&
        plan.deletions===input.deletions && plan.conflicts===input.conflicts,'请重新核对计划与特殊变更。')
      const approved=plan
      plan=null
      const args=['publish','--confirm-publish']
      if(approved.deletions) args.push('--confirm-deletions')
      if(approved.conflicts) args.push('--confirm-field-overwrites')
      return execute(root,args,approved.fingerprint)
    }
    check(action==='resume' || action==='rollback')
    fields(input,['confirm','snapshot'])
    const snapshot=snapshotList().find(s=>s.name===input.snapshot)
    check(input.confirm===action && snapshot && (action==='rollback'?snapshot.applied:snapshot.staged && !snapshot.applied))
    plan=null
    return execute(root,[action,'--snapshot',snapshot.name,'--confirm-'+action])
  }
}
