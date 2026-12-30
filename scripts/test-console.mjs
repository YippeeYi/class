import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { annotationFixture } from './test-annotations.mjs'
import { operations, runAdmin } from './console/actions.mjs'

export async function fixture(){
  const {db,person,normal,rpc,manage,id}=await annotationFixture()
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'class-console-'))
  const src=path.join(root,'private-assets')
  const put=(file,value)=>{
    fs.mkdirSync(path.dirname(file),{recursive:true})
    fs.writeFileSync(file,JSON.stringify(value))
  }
  for(const name of ['records','people','paper-pages','materials','media','page-supplements','page-messages']){
    fs.mkdirSync(path.join(src,'content',name),{recursive:true})
  }
  put(path.join(src,'content/people',person+'.json'),{id:person,name:'测试人物',aliases:['试同学']})
  put(path.join(src,'metadata/legacy/aliases.json'),[])
  put(path.join(src,'content/quiz/lamian.json'),[])
  put(path.join(src,'content/credits-page.json'),{title:'合成',sections:[],thanks:[],originalImages:[]})
  const file=path.join(src,'content/records',id+'.json')
  put(file,{id,title:'合成样例',chapter:'main',source_kind:'digital',record_kind:'entry',record_date:'2021-02',
    hidden:false,author:person,content:'合成原文',within_day_order:1,importance:'important'})
  for(const body of ['合成投稿','另一则投稿']){
    await rpc(normal,'submit_class_annotation',{wanted:id,include_hidden:false,request_id:randomUUID(),
      body,signature:'anonymous',nickname:null,person_id:null})
  }
  const writes=[]
  const createActions=()=>operations({root,project:'https://sample.invalid',
    request:(url,opts)=>{
      if(url==='/rest/v1/rpc/publish_exam_archive'){
        assert.deepEqual(JSON.parse(opts.body),{action:'status'})
        return {current:'x',revision:'x',pending:false,diameter:5,certified:12,counts:{links:12},distances:{2:7,3:5},seed:'private',items:['private']}
      }
      assert.equal(url,'/rest/v1/rpc/manage_class_annotations')
      const {action,options}=JSON.parse(opts.body)
      return manage(action,options)
    },
    execute:(cwd,args,hash)=>{
      if(args[0]==='audit')return runAdmin(cwd,args)
      if(args[1]==='--json')return {fingerprint:'a'.repeat(64),audit:{ok:true,errors:[],warnings:[]},
        changes:{database:{class_records:{added:['A'],updated:['B'],removed:['C']}},
          fields:{class_records:[{key:'B',field:'annotation',change:'updated',conflict:true}]},storage:{added:[],removed:[]}}}
      writes.push({args,hash})
      return {ok:true}
    }})
  return {createActions,writes,src,file,id,person,close:async()=>{await db.close();fs.rmSync(root,{recursive:true,force:true})}}
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  const {createActions,writes,src,file,id,person,close}=await fixture()
  const run=createActions()
  try {
    assert(!JSON.stringify(await run('examStatus',{})).includes('private'))
    await assert.rejects(run('examRetry',{}))
    const lock=path.join(src,'metadata/.editor.lock')
    fs.writeFileSync(lock,'')
    await assert.rejects(run('open',{}),/编辑锁/)
    fs.unlinkSync(lock)
    await assert.rejects(run('open',{id:'../bad'}))
    await assert.rejects(run('open',{draft:'../bad'}))
    const draft=await run('open',{})
    draft.row.record_date='2021-02'
    draft.row.content='[[person:'+person+'|合成]]'
    await assert.rejects(run('save',{...draft}),/参数/)
    const input=({key,row,auto})=>({key,row,auto})
    const saved=await run('draft',input(draft))
    const resumed=await run('open',{draft:saved.name})
    assert.equal(resumed.id,draft.id)
    await assert.rejects(run('save',input(saved)))
    const actual=await run('save',input(resumed))
    assert.equal(actual.row.within_day_order,2)
    assert.equal((await run('catalog',{})).drafts.length,0)
    assert.equal((await run('audit',{})).ok,true)
    const edit=input(await run('open',{id}))
    await assert.rejects(run('save',{...edit,row:{hidden:'false'}}))
    await assert.rejects(run('save',{...edit,row:{record_date:'2023-02-29'}}))
    await assert.rejects(run('save',{...edit,row:{within_day_order:2}}))
    await assert.rejects(run('save',{...edit,row:{id:person}}))
    fs.appendFileSync(file,' ')
    await assert.rejects(run('save',edit),/变化/)
    const list=await run('list',{status:'pending'})
    const {ticket}=await run('show',{id:list[0].id})
    const approval={ticket,confirm:'approve',body:'改稿',signature:'person',person_id:person}
    await assert.rejects(run('approve',{...approval,confirm:false}))
    await assert.rejects(run('approve',{...approval,body:' '.repeat(3000)}))
    await assert.rejects(run('withdraw',{ticket,confirm:'withdraw'}))
    await run('approve',approval)
    await assert.rejects(run('approve',approval))
    const published=await run('show',{id:list[0].id})
    assert.equal(published.note.original.body,list[0].body)
    assert.equal(published.note.byline,'测试人物')
    await run('withdraw',{ticket:published.ticket,confirm:'withdraw'})
    assert.equal((await run('list',{status:'withdrawn'}))[0].history.length,2)
    await run('reject',{ticket:(await run('show',{id:list[1].id})).ticket,confirm:'reject'})
    assert.equal((await run('list',{status:'rejected'})).length,1)
    await assert.rejects(run('rollback',{confirm:'rollback',snapshot:'../escape'}))
    await assert.rejects(run('publish',{}))
    const plan=await run('plan',{})
    const confirm={fingerprint:plan.fingerprint,confirm:'publish',deletions:true,conflicts:true}
    await assert.rejects(run('publish',{...confirm,deletions:false}))
    await assert.rejects(run('publish',{...confirm,fingerprint:'b'.repeat(64)}))
    await assert.rejects(run('publish',{...confirm,conflicts:false}))
    await run('publish',confirm)
    await assert.rejects(run('publish',confirm))
    assert.deepEqual(writes,[{args:['publish','--confirm-publish','--confirm-deletions','--confirm-field-overwrites'],hash:plan.fingerprint}])
    console.log('Console actions passed: drafts, lock, stale source, audit, real SQL moderation, scoped publication confirmations.')
  } finally {await close()}
}
