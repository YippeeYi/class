import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {annotationFixture} from './test-annotations.mjs'
import {classmates,events} from './sample/deduction.mjs'
import {archiveFacts,guessRound} from '../frontend/src/features/games/guess.ts'
import {buildGraph} from "../frontend/src/features/games/graph.ts"
import {assignEvidence,connections,stageBank,bankStatus,preparePublication,assignments,compileBank,shortestPath,verifyRoutes} from './exam-bank.mjs'

const migration='20261228001600_archive_exams'
export function priorBank(bank){
  const copy=structuredClone(bank)
  copy.version=randomUUID()
  delete copy.grader
  for(const {question:q,answer} of copy.items){
    delete q.preview
    delete q.extended
    if(q.type==='links'){
      delete q.distinctRecords
      delete q.maxSteps
      delete q.minSteps
      q.steps=(answer.length+1)/2
      q.records.forEach(r=>{delete r.preview})
    }
  }
  return copy
}

export async function testGrades(grade){
  const routes=['abz','acz','adez','afghz','aijklz','amnopqz']
  const people=[...new Set(routes.join(''))].map(id=>({id,name:id}))
  const members=[]
  const paths=routes.map(s=>[...s.slice(1)].flatMap((p,i)=>[String(members.push([s[i],p])-1),p]).slice(0,-1))
  const item={question:{type:'links',maxSteps:6,people,start:'a',end:'z',records:members.map(()=>({}))},members,answer:paths.at(-1)}
  const scores=[]
  for(const path of paths)scores.push(await grade(item,path))
  assert.deepEqual(scores,[10,10,8,6,4,2])
  for(const a of [null,'1',[],['0'],['0','b'],['0','','1'],['0','b','0','a','0','b','1'],['0','b','3'],['999','b','1'],[0,'b','1'],['0','unknown','1'],[...paths.at(-1),'x','0']]){
    assert.equal(await grade(item,a),0)
  }
  console.log('Server path scores for 2/2/3/4/5/6 steps:',scores.join('/'),'invalid=0')
}
export async function checkV5(grade){
  const routes=['abz','acz','adez','afghz','aijklz','amnopqz','arstuvxz']
  const people=[...new Set(routes.join(''))].map(id=>({id,name:id}))
  const members=[]
  const paths=routes.map(s=>[...s.slice(1)].flatMap((p,i)=>[String(members.push([s[i],p])-1),p]).slice(0,-1))
  const item={question:{type:'links',maxSteps:5,minSteps:2,distinctRecords:true,people,start:'a',end:'z',records:members.map(()=>({}))},
    members,sources:members.map((_,i)=>String(i)),answer:paths[0],distance:2}
  const scores=async()=>Promise.all(paths.map(path=>grade(item,path)))
  assert.deepEqual(await scores(),[10,10,8,6,4,0,0])
  item.question.maxSteps=7
  assert.deepEqual(await scores(),[10,10,8,6,4,2,2])
  const common=String(members.push(['a','b','c'])-1)
  item.sources.push(common)
  item.question.records.push({})
  const repeated=[common,'b',common,'c',paths[1][2]]
  assert.equal(await grade(item,repeated),0)
  assert.equal(await grade(item,repeated,4),8,'legacy rubric allows the same row twice')
  for(const a of [null,[],['0','b'],['0','a','0'],['0','b','0','a','0'],['00','b','1'],['0','b',''],['0','c','1'],[0,'b','1'],['1','z','0']])
    assert.equal(await grade(item,a),0)
  console.log('V5 passed: two shortest, 5/7 limits, long detours, repeated records and frozen V4 rules.')
}

function testNetworks(){
  const people=Array.from({length:18},(_,i)=>({id:String(i),name:'合成'+i}))
  const make=edges=>buildGraph(edges.map((ids,i)=>({archiveId:'r'+i,id:'r'+i,date:'2025-02-03',
    content:'第'+i+'则'+ids.map(id=>'[[person:'+id+'|合成'+id+']]').join('')})),people,false)
  const random=()=>0.2
  const abc=make([[0,1,2]])
  assert.equal(assignEvidence(abc,['0','1','2'],random),null)
  const spare=make([[0,1],[0,1,2]])
  assert.deepEqual(assignEvidence(spare,['0','1','2'],random).map(r=>r.id),['r0','r1'])
  const overlap=connections(make([[0,1],[0,2],[1,3],[2,3],[3,4],[4,5],[4,6],[5,7],[6,7]]),random)
  assert(overlap.list.some(i=>i.group==='0/7'&&verifyRoutes(i)),'shared bridge is legal across distinct paths')
  for(const n of [3,4,5,6,7,8]){
    const ring=make(Array.from({length:2*n},(_,i)=>[i,(i+1)%(2*n)]))
    const result=connections(ring,random)
    assert.equal(result.diameter,n)
    assert.equal(result.covered,result.eligible)
    assert(result.list.every(i=>i.question.maxSteps===n&&verifyRoutes(i)))
    assert(result.list.some(i=>i.distance===n))
    assert(result.over>0)
  }
  // One six-person ring plus a chord has diameter three, with a
  // four-step detour around its diameter endpoints.
  const chord=connections(make([[0,1],[1,2],[2,3],[3,4],[4,5],[5,0],[1,6],[6,2]]),random)
  assert(chord.list.some(i=>i.distance===chord.diameter&&i.paths.some(p=>p.length>i.answer.length)))
  const trap=connections(make([[0,1],[0,1],[1,2],[2,3],[3,4],[4,1],[0,5]]),random)
  assert(!trap.list.some(i=>[i.question.start,i.question.end].some(id=>id==='0'||id==='5')))
}

// Advance the isolated clock. Backdating a launch-day paper retires it.
export const nextExamDay = `create or replace function class_archive_internal.exam_now() returns timestamptz
  language sql volatile set search_path=pg_catalog,pg_temp as $$select clock_timestamp()+interval '1 day'$$`

export async function examFixture(){
  const fixture=await annotationFixture()
  const {db,scalar,rpc}=fixture
  if(!await scalar("to_regprocedure('public.class_exam(text,uuid,jsonb)') is not null"))
    await db.exec(await readFile('supabase/migrations/'+migration+'.sql','utf8'))
  if(!await scalar("position('action=''library''' in pg_get_functiondef('public.class_exam'::regproc))>0"))
    await db.exec(await readFile('supabase/migrations/20261228115249_exam_library.sql','utf8'))
  const names=Array.from('甲乙丙丁戊己庚辛',letter=>'小'+letter)
  for(const [i,name] of names.entries()){
    await db.query('insert into public.class_people(id,name,role,archive_id) values ($1,$2,$3,$4)',['s'+i,name,'student',randomUUID()])
  }
  for(let i=0;i<40;i++){
    const a=i%8,b=(i+1)%8
    const content=(i===0?'合成段落。'.repeat(30):'')+'[[person:s'+a+'|'+names[a]+']]和[[person:s'+b+'|'+names[b]+']]在第'+(i+1)+'场运动会接力赛中交换了接力棒。[[hide:遮蔽样例]][[anno:未公开注释|注]][[illu:private-image.png]][[video:private-video.mp4]][[latex:x+[[hide:遮蔽公式]]]]'
    await db.query('insert into public.class_records(archive_id,record_date,author,file_name,content,chapter,hidden) values ($1,$2,$3,$4,$5,$6,$7)',
      [randomUUID(),'2025-03-'+String(i%28+1).padStart(2,'0'),'abc'+String.fromCharCode(97+a),'fixture-'+i,content,i===39?'continuation':'main',i===38])
  }
  for(const p of classmates)await db.query('insert into class_people(id,name,role,archive_id) values ($1,$2,$3,$4)',[p.id,p.name,p.role,p.archive_id])
  for(const r of events)await db.query('insert into class_records(archive_id,record_date,author,file_name,content,chapter,hidden) values ($1,$2,$3,$4,$5,$6,$7)',
    [r.archive_id,r.record_date,r.author,'sketch-'+r.visible_order,r.content,r.chapter,r.hidden])
  for(const [id,name] of [['u','同学优'],['v','同学维']])
    await db.query('insert into class_people(id,name,role,archive_id) values ($1,$2,$3,$4)',[id,name,'teacher',randomUUID()])
  for(const [i,[a,b]] of [['s0','u'],['u','v'],['v','s1']].entries()){
    await db.query('insert into class_records(archive_id,file_name,record_date,content,chapter,hidden) values ($1,$2,$3,$4,$5,false)',
      [randomUUID(),'detour'+i,'2025-05-0'+(i+1),'没有出现姓名的开头'.repeat(4)+'[[person:'+a+'|甲]][[person:'+b+'|乙]]','main'])
  }
  const install=bank=>rpc('','manage_exam_bank',{bank},'service_role')
  const source=await install(null)
  const bank=compileBank(source)
  const {facts,students}=archiveFacts(source.records,source.people)
  for(const item of bank.items.filter(i=>i.question.type==='pair')){
    const candidates=item.question.people.map(p=>students.find(s=>s.id===p.id))
    const groups=item.question.clues.map(group=>group.map(clue=>facts.find(f=>f.text===clue)))
    assert(groups.length===3 && groups.every(g=>g.length>=2))
    assert(groups.every(g=>new Set(g.map(f=>f.category)).size===g.length))
    assert(new Set(groups.flat().map(f=>f.category)).size>=4)
    assert(groups.flat().filter(f=>f.category==='contact').length<=2)
    assert.deepEqual(assignments(candidates,groups).map(a=>a.map(p=>p.id)),[item.answer])
    assert.equal(assignments(candidates,[[],[],[]]).length,120)
    assert.equal(assignments(candidates,[[{evidence:new Map()}],[],[]]).length,0)
  }
  assert.match(JSON.stringify(bank),/第40场/)
  assert.doesNotMatch(JSON.stringify(bank),/第39场|合成私藏|遮蔽样例|遮蔽公式|未公开注释|private-image|private-video/)
  const paths=bank.items.filter(i=>i.question.type==='links')
  assert(paths.some(item=>item.question.records.some(r=>r.body.startsWith('没有出现姓名'))))
  assert(new Set(paths.map(i=>i.group)).size>=6)
  assert.deepEqual(compileBank(source).items,bank.items)
  for(const item of paths){
    assert(verifyRoutes(item))
    assert(item.question.people.length>=4 && item.question.records.length>=item.distance && item.question.distinctRecords)
    assert.equal(item.question.minSteps,2)
    assert.doesNotMatch(JSON.stringify(item.question),/"(six|members|answer|distance|steps|sources)"/)
    assert.equal(item.question.steps,undefined)
    assert.equal(item.question.maxSteps,bank.diameter)
    assert.equal(item.answer.length,shortestPath(item).length)
    const summaries=item.question.records.map(r=>r.date+r.body)
    assert.equal(new Set(summaries).size,summaries.length)
    for(const record of item.question.records)assert(Array.from(record.body).length<=21)
  }
  assert.equal(await install(bank),bank.version)
  const call=(token,action,paper_id=null,payload={})=>rpc(token,'class_exam',{action,paper_id,payload})
  const closeDay=()=>db.exec(nextExamDay)
  await db.exec("insert into invite_codes(code_hash,access_level) values (hash_invite_secret('FIXTURE-MAIN'),'normal')")
  const main=(await scalar("verify_invite_code('FIXTURE-MAIN')")).accessToken
  return {...fixture,main,call,closeDay,bank,source,install}
}

async function testAllocation(){
  const {bank,source,install,db,scalar,call,normal,admin,rpc}=await examFixture()
  try{
    const groups=[...new Set(bank.items.filter(i=>i.question.type==='choice').map(i=>i.group))]
      .filter(g=>['judge','fill'].every(kind=>bank.items.some(i=>i.group===g&&i.question.type===kind)))
    assert(groups.length>=12)
    const pick=(kind,start,count)=>groups.slice(start,start+count).map(g=>bank.items.find(i=>i.question.type===kind&&i.group===g))
    const links=[...new Map(bank.items.filter(i=>i.paths).map(i=>[i.group,i])).values()].slice(0,6)
    const pairs=bank.items.filter(i=>i.question.type==='pair')
    const fills=structuredClone(pick('fill',10,2))
    fills[0].answer='Ab C!？'.repeat(100)
    const build=n=>({...bank,version:randomUUID(),items:[...pick('choice',0,n),...pick('judge',0,2),...fills,...links,...pairs]})
    await assert.rejects(install(build(8)),/No complete exam allocation/)
    const valid=build(10)
    const seeds=Array.from({length:96},(_,i)=>'00000000-0000-4000-8000-'+String(i).padStart(12,'0'))
    const samples=version=>scalar(`(select jsonb_agg(to_jsonb(class_archive_internal.exam_assignment($1,$2,seed::uuid)) order by seed)
      from unnest($3::text[]) t(seed))`,[version,JSON.stringify(bank.rules),seeds])
    const draws=await scalar(`(select jsonb_agg(jsonb_build_object('items',draw,'original',(
      select jsonb_agg(grp order by priority) from (
        select distinct grp,md5(seed||':group:links:'||grp) priority
        from class_archive_internal.exam_pool where version=$1 and kind='links' order by priority limit 4
      ) shortlist)) order by seed)
      from unnest($3::text[]) t(seed),lateral (select class_archive_internal.exam_draw($1,$2,seed::uuid) draw) d)`,
      [bank.version,JSON.stringify(bank.rules),seeds])
    const distance=new Map(bank.items.filter(i=>i.paths).map(i=>[i.group,i.distance]))
    let prior=0, varied=0
    for(const {items,original} of draws){
      assert.equal(items.length,16)
      assert.equal(new Set(items.map(i=>i.group)).size,16)
      assert.equal(items.reduce((n,i)=>n+i.question.points,0),100)
      const pair=items.filter(i=>i.paths)
      const alternative=original.find(g=>distance.get(g)!==distance.get(original[0]))
      assert.deepEqual(pair.map(i=>i.group),[original[0],alternative??original[1]])
      if(distance.get(original[0])!==distance.get(original[1]))prior++
      if(pair[0].distance!==pair[1].distance)varied++
    }
    console.log('96 complete papers, different route lengths before and after',prior,varied)
    assert(varied>prior && varied<seeds.length)
    await install(valid)
    const first=await samples(valid.version)
    for(const allocation of first){
      assert.deepEqual(allocation.slice(0,8).sort(),groups.slice(2,10).sort())
      assert.deepEqual(allocation.slice(8,10).sort(),groups.slice(0,2).sort())
      assert.equal(new Set(allocation).size,16)
    }
    const variants=compileBank({...source,records:[...source.records].reverse()}).items
    const extra=variants.find(i=>i.paths&&links.some(l=>l.group===i.group&&l.sources.slice().sort().join()!==i.sources.slice().sort().join()))
    assert(extra)
    const expanded=build(10)
    expanded.items.push(extra)
    const send=(url,opt)=>rpc('',url.split('/').at(-1),JSON.parse(opt.body),'service_role')
    const header=await stageBank(send,expanded)
    await assert.rejects(install({...header,batches:header.batches+1}))
    assert.equal(await install(header),expanded.version)
    assert.deepEqual(await samples(expanded.version),first,'variants cannot affect group sampling')
    const draw=seed=>scalar('class_archive_internal.exam_draw($1,$2,$3)',[expanded.version,JSON.stringify(bank.rules),seed])
    assert.deepEqual(await draw(seeds[0]),await draw(seeds[0]))
    const selected=new Set()
    for(const [i,a] of first.entries()){
      if(!a.includes(extra.group))continue
      selected.add((await draw(seeds[i])).find(q=>q.group===extra.group).sources.join())
    }
    assert.equal(selected.size,2)
    const paper=await call(normal,'challenge',null,{request:randomUUID()})
    const items=await scalar('(select items from class_archive_internal.exam_papers where id=$1)',[paper.id])
    const answers=items.map(i=>i.answer)
    const fill=items.findIndex(i=>i.answer===fills[0].answer)
    answers[fill]='　 '+fills[0].answer.toUpperCase().replaceAll(' ','\n\t　 ')+' '
    const cmp=answer=>scalar('class_archive_internal.exam_marks_v4($1,$2)',[JSON.stringify([items[fill]]),JSON.stringify([answer])])
    assert.deepEqual(await cmp(answers[fill]),[5])
    assert.deepEqual(await cmp(answers[fill].replace('!','')),[0])
    assert.deepEqual(await cmp('其他称呼'),[0])
    const result=await call(normal,'submit',paper.id,{answers})
    assert.equal(result.result.score,100)
    answers[12][2]=''
    answers[13][0]='999'
    const review=await call(admin,'submit',paper.id,{answers})
    assert.deepEqual(review.result.invalidSteps,{'13':2,'14':1})
    console.log('Allocation passed: forced A1/A2, impossible quotas, deterministic draw and identical groups over 96 seeds, extended fill.')
  }finally{await db.close()}
}

async function testScope(){
 const {db,scalar,rpc,normal,admin,call,install}=await examFixture()
 try{
  const request=(url,options)=>rpc('',url.split('/').at(-1),JSON.parse(options.body),'service_role')
  const status=()=>bankStatus(request)
  const id=randomUUID()
  const sources=[
    ['class_records','file_name','scope-cont',{chapter:'continuation'} ,'continuation:'],
    ['class_page_messages','page','scope-page',{},'message:'],
    ['class_page_supplements','file_name','scope-note',{page:'77',supplement_index:1,event_date:'2024-06-15'},'supplement:'],
  ]
  const change=async ([table,pk,key],fields,expect=true)=>{
    const before=await scalar('(select to_jsonb(t) from '+table+' t where '+pk+'=$1)',[key])
    const after=fields?{[pk]:key,...fields}:null
    const prior=await status()
    const run=await preparePublication(request,{operation_id:randomUUID(),changes:[{table,key,before,after}]})
    assert(!(await run()).pending)
    const latest=await status()
    assert.equal(latest.current,latest.revision)
    assert.equal(latest.version!==prior.version,expect)
  }
  const body='[[person:s1|小乙]]和[[person:s2|小丙]]在教室[[hide:[[person:s7|遮蔽]]]][[anno:解释|注]]'
  for(const entry of sources){
    const [, ,key,extra,prefix]=entry
    await change(entry,{...extra,archive_id:id,author:'abc',content:body+key})
    await change(entry,{content:body+key+'修改'})
    await change(entry,{annotation:'独立原注'},false)
    const input=await install(null)
    const src=prefix+id
    assert.equal(input.records.filter(r=>r.id===src).length,1)
    assert(!JSON.stringify(input).includes('独立原注'))
    const bank=compileBank(input)
    assert.deepEqual(bank.incidence[src].sort(),['s1','s2'])
    const variants=bank.items.filter(i=>i.group===src)
    assert.deepEqual(new Set(variants.map(i=>i.question.type)),new Set(['choice','judge','fill']))
    assert.equal(variants.some(i=>i.question.prompt.includes('记录时间')),!!extra.event_date)
    assert.doesNotMatch(JSON.stringify(variants),/遮蔽|解释/)
  }
  const bank=compileBank(await install(null))
  for(const [,,key,,prefix] of sources){
    const src=prefix+id
    const item=bank.items.find(i=>i.group===src&&i.question.type==='fill')
    // Frozen review fixture forces each entity onto a submitted paper even if
    // a random draw happens not to include it. All three entities share a UUID.
    const paper=await call(normal,'challenge',null,{request:randomUUID()})
    await db.query("update class_archive_internal.exam_papers set items=jsonb_set(items,'{10}',$1) where id=$2",[JSON.stringify(item),paper.id])
    const result=await call(normal,'submit',paper.id,{answers:Array(16).fill(null)})
    assert.deepEqual(result.result.key[10].sources,[src])
    const entry=sources.find(e=>e[2]===key)
    await change(entry,{hidden:true})
    assert(!(await install(null)).records.some(r=>r.id===src))
    for(const token of [normal,admin])await assert.rejects(call(token,'read',paper.id),/withdrawn/)
    const row=(await call(normal,'catalog')).papers.find(p=>p.id===paper.id)
    assert(!row.available&&row.score===undefined)
    const stale=compileBank(await install(null))
    stale.items.push(item)
    await assert.rejects(install(stale),/stale exam source/)
    await change(entry,{content:'非公开变更'},false)
    await change(entry,{hidden:false})
    assert.deepEqual((await call(normal,'read',paper.id)).result,result.result)
    await change(entry,null)
    await assert.rejects(call(normal,'read',paper.id),/withdrawn/)
  }
  await change(['class_people','id','s0'],{alias:'合成别称'})
  await assert.rejects(db.exec(await readFile('supabase/rollbacks/20261230172500_exam_sources.down.sql','utf8')),/Keep source scope/)
  console.log('Four-source publication passed: typed IDs, extra dates, automatic rebuild, hidden edits, withdrawal, deletion and people.')
 }finally{await db.close()}
}

async function testLaunch(){
 const {db,scalar,rpc,normal,admin,call,bank,install}=await examFixture()
 try{
  const request=(url,options)=>rpc('',url.split('/').at(-1),JSON.parse(options.body),'service_role')
  const status=()=>bankStatus(request)
  const clock=time=>db.exec(`create or replace function class_archive_internal.exam_now() returns timestamptz
    language sql volatile as $$ select timestamptz '${time}+00' $$`)
  await clock('2026-12-31 15:59:59')
  assert.deepEqual(await call(normal,'clock'),{midnight:1000,launch:true,live:false})
  const daily=await call(normal,'today')
  const nonce={request:randomUUID()}
  const challenge=await call(normal,'challenge',null,nonce)
  const create=()=>call(normal,'challenge',null,{request:randomUUID()})
  const send=(id,nickname)=>call(normal,'submit',id,{answers:Array(16).fill(null),...(nickname?{nickname}:{})})
  assert.equal((await send(challenge.id)).result.score,0)
  assert.equal((await send(daily.id,'合成')).result,undefined)
  assert.equal((await call(normal,'catalog')).papers.length,2)
  await assert.rejects(rpc(admin,'publish_exam_archive',{action:'status'}),e=>e.code==='42501')
  for(const defect of [
    (b,i)=>{i.paths=[i.answer]},
    (b,i)=>{i.question.maxSteps++},
    (b,i)=>{i.distance++},
    (b,i)=>{i.paths[0][2]=i.paths[0][0]},
    (b,i)=>{i.paths[0][1]=i.question.end},
    (b,i)=>{i.sources[1]=i.sources[0]},
    (b,i)=>{delete b.incidence[i.sources[0]]},
    (b,i)=>{b.diameter++;for(const t of b.items)if(t.paths)t.question.maxSteps++},
  ]){
    const invalid=structuredClone(bank)
    invalid.version=randomUUID()
    defect(invalid,invalid.items.find(i=>i.paths))
    await assert.rejects(install(invalid))
  }
  const bad=structuredClone(bank)
  bad.items.find(i=>i.paths).paths[0][0]='999'
  await assert.rejects(install(bad))
  assert.equal((await status()).version,bank.version)
  const read=name=>scalar('(select to_jsonb(t) from class_records t where file_name=$1)',[name])
  const patch=async(key,after)=>({operation_id:randomUUID(),changes:[{table:'class_records',key,before:await read(key),after}]})
  for(const key of ['fixture-38']){
    const commit=await preparePublication(request,await patch(key,{file_name:key,content:'非题源修改'}))
    assert.equal((await commit()).pending,false)
    assert.equal((await status()).version,bank.version)
  }
  const key='publication'
  const stage=(content,values={})=>patch(key,content?{file_name:key,content,...values}:null)
  const add=await stage('新增普通档案',{archive_id:randomUUID(),chapter:'main',hidden:false})
  const commit=await preparePublication(request,add)
  assert.equal(await read(key),null)
  assert.equal((await status()).version,bank.version)
  const receipt=await commit()
  assert.deepEqual(await (await preparePublication(request,add))(),receipt)
  const added=await status()
  assert.notEqual(added.version,bank.version)
  assert.equal(added.certified,added.counts.links)
  const stale=await preparePublication(request,await stage('旧计划'))
  const update=await preparePublication(request,await stage('修订普通档案'))
  await db.exec(`create function fail_update() returns trigger language plpgsql as $$begin raise exception 'simulated'; end$$;
    create trigger simulate before update on class_archive_internal.exam_bank for each row
    when (new.version<>old.version) execute function fail_update();`)
  assert((await update()).pending)
  assert.equal((await read(key)).content,'修订普通档案')
  assert.equal((await status()).version,added.version)
  await assert.rejects(create(),/pending/)
  assert.equal((await call(normal,'today')).id,daily.id)
  await db.exec('drop trigger simulate on class_archive_internal.exam_bank')
  const retry=await bankStatus(request,true)
  assert(!retry.pending && retry.current===retry.revision && retry.version!==added.version)
  await assert.rejects(stale(),e=>e.code==='40001')
  let version=retry.version
  for(const change of [()=>stage('隐藏',{hidden:true}),()=>stage('重新公开',{hidden:false}),()=>stage(null)]){
    await (await preparePublication(request,await change()))()
    const current=await status()
    assert(!current.pending && current.version!==version)
    version=current.version
  }
  assert.equal(await read(key),null)
  assert.deepEqual(await call(admin,'today'),daily)
  const draft=await create()
  await clock('2026-12-31 16:00:00')
  const ids=[daily.id,challenge.id,draft.id]
  for(const action of ['catalog','library'])assert.deepEqual((await call(normal,action,null,{ids})).papers,[])
  assert.deepEqual((await call(normal,'history')).days,[])
  const retired=e=>e.code==='PT410'&&e.message==='Retired paper'
  await assert.rejects(call(normal,'challenge',null,nonce),retired)
  for(const id of ids)for(const action of ['read','submit','practice','reveal','forget'])
    await assert.rejects(call(normal,action,id),retired)
  const first=await call(normal,'today')
  assert.equal(first.date,'2027-01-01')
  assert.equal(await scalar('(select bank_version from class_archive_internal.exam_papers where id=$1)',[first.id]),version)
  assert.deepEqual(first,await call(admin,'today'))
  assert(first.questions.filter(q=>q.type==='links').every(q=>q.minSteps===2&&q.maxSteps===bank.diameter))
  assert.equal((await send(first.id,'正式')).result,undefined)
  assert.equal((await call(normal,'catalog')).papers[0].score,undefined)
  const fresh=await create()
  assert.equal((await call(admin,'read',fresh.id)).id,fresh.id)
  await clock('2027-01-01 16:00:00')
  assert.equal((await call(normal,'read',first.id)).result.score,0)
  assert.deepEqual((await call(normal,'history')).days.map(p=>p.id),[first.id])
  assert.equal((await call(normal,'catalog')).papers.find(p=>p.id===first.id).rank,1)
  assert.equal(await scalar('(select count(*)::int from class_archive_internal.exam_attempts)'),3)
  console.log('Launch passed: certified publication, replay, stale plan, failed install, retry, freeze, midnight retirement and next-day ranking.')
 }finally{await db.close()}
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
 testNetworks()
 await testAllocation()
 await testLaunch()
 await testScope()
 const {db,normal,admin,main,scalar,call,closeDay,bank,source,install,rpc}=await examFixture()
 try{
  // The preview mixes a ring of nearly identical students with richer event profiles.
  const pool=archiveFacts(source.records,source.people)
  let seed=17
  for(let i=0;i<50;i++)assert(guessRound(pool,undefined,()=> (seed=seed*16807%2147483647)/2147483647))
  assert.equal(await scalar("class_archive_internal.exam_day('2026-12-27 15:59:59.999+00')::text"),'2026-12-27')
  assert.equal(await scalar("class_archive_internal.exam_day('2026-12-27 16:00:00+00')::text"),'2026-12-28')
  const audit=await db.exec(await readFile('sql/check.sql','utf8'))
  assert.equal(audit.at(-1).rows[0].result,'PASS')
  for(const token of ['', '0'.repeat(64)])await assert.rejects(call(token,'today'))
  await assert.rejects(rpc(admin,'manage_exam_bank',{bank:null}))
  for(const table of ['exam_bank','exam_papers','exam_attempts','exam_locks']){
    assert.equal(await scalar("has_table_privilege('anon','class_archive_internal."+table+"','select,insert,update,delete')"),false)
  }
  const library=async(token,ids=[])=> (await call(token,'library',null,{ids})).papers
  await assert.rejects(library(''))
  await assert.rejects(library(admin,'bad'))
  const [paper,other]=await Promise.all([call(normal,'today'),call(admin,'today')])
  assert.deepEqual(other,paper)
  assert.equal(paper.questions.length,16)
  assert.equal(paper.questions.reduce((n,q)=>n+q.points,0),100)
  assert.doesNotMatch(JSON.stringify(paper),/"(solution|answer|key|marks|score|seed|members|board|sources|invalidSteps)"|第39场|遮蔽样例/)
  const id=paper.id
  assert.deepEqual(await library(normal),[])
  const catalog=async token=>(await call(token,'catalog')).papers
  const today=(await catalog(normal))[0]
  assert.equal(today.id,id)
  assert(!today.submitted && !today.reviewed)
  await assert.rejects(call(normal,'reveal',id))
  await assert.rejects(call(normal,'forget',id))
  const [opened]=await library(normal,[id,id])
  assert(opened.available&&!opened.submitted&&opened.total===16)
  const items=await scalar('(select items from class_archive_internal.exam_papers where id=$1)',[id])
  const answers=items.map(x=>x.answer)
  assert.equal(new Set(items.slice(0,12).map(i=>i.group)).size,12)
  assert.equal(items.filter(i=>i.question.type==='pair').length,2)
  const pair=items.find(i=>i.question.type==='pair')
  const [a,b,c]=pair.answer
  const pairGrade=value=>scalar('class_archive_internal.exam_marks_v2($1::jsonb,$2::jsonb)',[JSON.stringify([pair]),JSON.stringify([value])])
  for(const [value,expected] of [[[b,c,a],0],[[a,c,b],3],[[a,b,''],6],[[a,b,c],10],[null,0]]){
    assert.deepEqual(await pairGrade(value),[expected])
  }
  for(const invalid of [[a,a,c],[a,b,'missing'],[a,b],[a,b,null],a,[1,2,3]])await assert.rejects(pairGrade(invalid))
  assert.equal(await scalar('(select grader from class_archive_internal.exam_papers where id=$1)',[id]),5)
  await testGrades(async(item,value)=>(await scalar('class_archive_internal.exam_marks_v3($1::jsonb,$2::jsonb)',[JSON.stringify([item]),JSON.stringify([value])]))[0])
  await checkV5(async(item,value,v=5)=>(await scalar('class_archive_internal.exam_marks_v'+v+'($1::jsonb,$2::jsonb)',[JSON.stringify([item]),JSON.stringify([value])]))[0])
  const multi=priorBank(bank).items.find(i=>i.question.type==='links'&&i.question.steps===4&&i.question.start.startsWith('s')&&i.question.end.startsWith('s')&&
    Array.from({length:8},(_,n)=>i.members.some(m=>m.includes('s'+n)&&m.includes('s'+((n+1)%8)))).every(Boolean))
  assert(multi,'ring has two shortest routes')
  const q=multi.question
  const alternate=[]
  const direction=+multi.answer[1].slice(1)===(+q.start.slice(1)+1)%8?-1:1
  for(let i=0,from=q.start;i<4;i++){
    const to='s'+((+from.slice(1)+direction+8)%8)
    const edge=multi.members.findIndex(m=>m.includes(from)&&m.includes(to))
    assert(edge>=0)
    alternate.push(String(edge))
    if(i<3)alternate.push(to)
    from=to
  }
  const grade=a=>scalar('class_archive_internal.exam_marks_v1($1::jsonb,$2::jsonb)',[JSON.stringify([{...multi,question:{...q,points:10}}]),JSON.stringify([a])])
  assert.deepEqual(await grade(alternate),[10])
  for(const v of [2,3,4,5]){
    const path=v===2?multi:bank.items.find(i=>i.group===multi.group&&i.sources.join()===multi.sources.join())
    for(const a of [alternate,multi.answer]){
      const marks=await scalar('class_archive_internal.exam_marks_v'+v+'($1::jsonb,$2::jsonb)',[JSON.stringify([{...path,question:{...path.question,points:10}}]),JSON.stringify([a])])
      assert.deepEqual(marks,[10])
    }
  }
  assert.deepEqual(await grade(multi.answer),[10])
  assert.deepEqual(await grade([alternate[2],...alternate.slice(1)]),[0])
  await db.exec("update class_records set content='归档后修订' where file_name='fixture-0'")
  await assert.rejects(install(compileBank(source)),/Exam source changed/)
  await install(compileBank(await install(null)))
  assert.deepEqual(await call(normal,'today'),paper)
  const send=(token,values,nickname)=>call(token,'submit',id,{answers:values,nickname})
  await assert.rejects(send(normal,answers,'<script>'))
  await assert.rejects(send(normal,answers,'名字\u202e'))
  await assert.rejects(send(normal,answers,'字'.repeat(17)))
  await assert.rejects(call(normal,'submit',id,{answers,score:100}))
  await assert.rejects(call(normal,'submit',id,{answers,nickname:'a'.repeat(17000)}))
  await assert.rejects(send(normal,['1'],'匿名'))
  await assert.rejects(send(normal,['99',...answers.slice(1)],'匿名'))
  const [saved,retry]=await Promise.all([send(normal,answers,'同名'),send(normal,answers,'同名')])
  assert.deepEqual(saved,retry)
  assert.deepEqual(Object.keys(saved).sort(),['closed','date','id','releaseAt','submitted'])
  assert.equal(saved.submitted,true)
  assert.deepEqual(saved,await call(normal,'read',id))
  assert.deepEqual(saved,await send(normal,answers.map(()=>null),'改名'))
  assert.equal((await call(normal,'history')).days.length,0)
  assert.deepEqual(await library(admin),[])
  const pending=await library(normal,[id])
  assert.equal(pending.length,1)
  assert(pending[0].submitted && pending[0].releaseAt)
  assert.doesNotMatch(JSON.stringify(pending),/score|marks|answer|nickname|source|question|key|rank|board/i)
  assert.doesNotMatch(JSON.stringify(await catalog(normal)),/score|rank|marks|nickname|board|sources|answer/i)
  await assert.rejects(call(normal,'reveal',id))
  assert.deepEqual(saved,await send(admin,answers,'同名'))
  assert.equal(await scalar('(select count(*)::int from class_archive_internal.exam_attempts)'),2)
  await db.exec("insert into invite_codes(code_hash,access_level) values (hash_invite_secret('FIXTURE-LATE'),'normal')")
  const late=(await scalar("verify_invite_code('FIXTURE-LATE')")).accessToken
  await assert.rejects(call(late,'practice',id,{answers}))
  await closeDay()
  const released=await call(normal,'read',id)
  assert.equal(released.result.score,100)
  assert.equal((await catalog(normal))[0].rank,1)
  assert.equal((await catalog(admin))[0].rank,1)
  await assert.rejects(call(normal,'forget',id))
  const review=await call(main,'reveal',id)
  assert.deepEqual(review.review,released.result.key)
  assert.equal(review.submitted,false)
  assert(!review.result)
  assert.deepEqual(await call(main,'read',id),review)
  assert.deepEqual(await call(main,'reveal',id),review)
  for(const a of ['practice','submit'])await assert.rejects(call(main,a,id,{answers}),e=>e.code==='PT423')
  assert((await catalog(main))[0].reviewed)
  assert.equal(await scalar('(select count(*)::int from class_archive_internal.exam_attempts)'),2)
  assert.equal((await library(normal))[0].score,100)
  assert.deepEqual(await library(late),[])
  assert.equal(released.result.key.length,16)
  assert.deepEqual(released.board.map(row=>[row.nickname,row.rank]),[['同名',1],['同名',1]])
  assert.deepEqual(released.questions,paper.questions)
  assert.equal((await call(admin,'history')).days[0].id,id)
  assert.notEqual((await call(admin,'today')).id,id)
  await assert.rejects(call(late,'submit',id,{answers}))
  const practice=await call(late,'practice',id,{answers})
  assert(practice.result.practice && practice.board.length===2)
  assert.equal((await catalog(late)).find(x=>x.id===id).rank,null)
  const request=randomUUID()
  await assert.rejects(call('','read',id))
  await assert.rejects(call('','challenge',null,{request}))
  const challenge=await call(normal,'challenge',null,{request})
  assert.deepEqual(await call(normal,'challenge',null,{request}),challenge)
  assert.deepEqual(await call(admin,'read',challenge.id),challenge)
  assert.equal((await library(normal)).find(p=>p.id===challenge.id).submitted,false)
  assert(!(await library(admin)).some(p=>p.id===challenge.id))
  await assert.rejects(call(normal,'forget',challenge.id))
  await assert.rejects(call(normal,'reveal',challenge.id))
  const host=await call(normal,'submit',challenge.id,{answers:answers.map(()=>null)})
  assert.equal(host.result.score,0)
  assert(!host.board)
  assert(!(await call(admin,'read',challenge.id)).result)
  await assert.rejects(call(admin,'forget',challenge.id))
  const friend=await call(admin,'submit',challenge.id,{answers:answers.map(()=>null)})
  assert.equal(friend.result.hostScore,0)
  assert.equal((await library(admin)).find(p=>p.id===challenge.id).score,0)
  assert.equal((await library(normal,[id,challenge.id])).length,2)
  await assert.rejects(call(admin,'forget',challenge.id,{session_id:randomUUID()}))
  const stamp=await scalar('(select min(submitted_at)::text from class_archive_internal.exam_attempts where paper_id=$1 and session_id=(select creator from class_archive_internal.exam_papers where id=$1))',[challenge.id])
  const draft={submitted:false}
  await assert.rejects(call(normal,'forget',challenge.id,draft),e=>e.code==='PT409')
  assert.deepEqual(await call(normal,'read',challenge.id),host)
  for(let i=0;i<2;i++)assert.deepEqual(await call(normal,'forget',challenge.id),{deleted:true})
  for(const key of ['read','submit','practice','reveal'])await assert.rejects(call(normal,key,challenge.id,{answers}),e=>e.code==='PT410')
  await assert.rejects(call(normal,'challenge',null,{request}),e=>e.code==='PT410')
  assert(!(await library(normal,[challenge.id])).some(p=>p.id===challenge.id))
  assert(!(await catalog(normal)).some(p=>p.id===challenge.id))
  const retained=await call(admin,'read',challenge.id)
  assert.equal(retained.result.hostScore,null)
  assert.deepEqual(retained.result.answers,friend.result.answers)
  assert.deepEqual((await call(main,'read',challenge.id)).questions,challenge.questions)
  assert.equal(await scalar('(select submitted_at::text from class_archive_internal.exam_locks where paper_id=$1)',[challenge.id]),stamp)
  const unused=randomUUID()
  const blank=await call(normal,'challenge',null,{request:unused})
  for(const payload of [{submitted:null},{submitted:'false'},{...draft,session_id:randomUUID()},{...draft,answers:[]}]){
    await assert.rejects(call(admin,'forget',blank.id,payload),e=>e.code==='22023')
  }
  await assert.rejects(call(normal,'forget',id,draft),e=>e.code==='22023')
  await assert.rejects(call(normal,'forget',blank.id,{submitted:true}),e=>e.code==='PT409')
  for(const token of [admin,normal]){
    assert.deepEqual(await call(token,'read',blank.id),blank)
    for(let i=0;i<2;i++)assert.deepEqual(await call(token,'forget',blank.id,draft),{deleted:true})
    for(const key of ['catalog','library'])assert(!(await call(token,key,null,{ids:[blank.id]})).papers.some(p=>p.id===blank.id))
    for(const key of ['read','submit','practice'])await assert.rejects(call(token,key,blank.id,{answers}),e=>e.code==='PT410')
  }
  await assert.rejects(call(normal,'challenge',null,{request:unused}),e=>e.code==='PT410')
  assert.deepEqual(await call(main,'read',blank.id),blank)
  assert.equal(await scalar("(select count(*)::int from class_archive_internal.exam_locks where paper_id=$1 and kind='deleted' and submitted_at is null)",[blank.id]),2)
  for(let i=0;i<4;i++)await call(normal,'challenge',null,{request:randomUUID()})
  await assert.rejects(call(normal,'challenge',null,{request:randomUUID()}),e=>e.code==='PT429')
  const testSource=items.flatMap(i=>i.sources).find(id=>!id.includes(':'))
  await db.query('update class_records set hidden=true where archive_id=$1',[testSource])
  await assert.rejects(call(admin,'read',id))
  const withdrawn=(await library(admin)).find(p=>p.id===id)
  assert(!withdrawn.available && !('score' in withdrawn) && !('total' in withdrawn))
  await assert.rejects(call(main,'read',id))
  await db.query('update class_records set hidden=false where archive_id=$1',[testSource])
  // An outstanding legacy challenge and a graded v1 daily stay readable with their own keys.
  const legacy=randomUUID()
  const oldItem={question:{type:'guess',points:10,clues:['旧卷合成线索'],people:pair.question.people},answer:a,sources:pair.sources}
  await db.query("insert into class_archive_internal.exam_papers(id,creator,request_id,bank_version,items,grader) values ($1,gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),$2,1)",[legacy,JSON.stringify([oldItem])])
  assert.equal((await call(admin,'read',legacy)).questions[0].type,'guess')
  const oldResult=await call(admin,'submit',legacy,{answers:[a]})
  assert.equal(oldResult.result.score,10)
  assert.deepEqual(await call(admin,'read',legacy),oldResult)
  assert.equal((await library(admin)).find(p=>p.id===legacy).score,10)
  // One daily submission and one deleted submission already count. A discarded draft must not.
  const submission={answers:[a]}
  for(let i=0;i<10;i++){
    const pid=randomUUID()
    await db.query('insert into class_archive_internal.exam_papers(id,creator,request_id,bank_version,items,grader) select $1,creator,gen_random_uuid(),bank_version,items,grader from class_archive_internal.exam_papers where id=$2',[pid,legacy])
    await call(normal,'submit',pid,submission)
    await call(normal,'forget',pid,{submitted:true})
  }
  await assert.rejects(call(normal,'submit',legacy,submission),e=>e.code==='PT429')
  await db.exec("update class_records set hidden=true where chapter='main'")
  await assert.rejects(call(main,'read',blank.id),e=>e.code==='P0002')
  assert.deepEqual(await call(main,'forget',blank.id,draft),{deleted:true})
  await assert.rejects(call(main,'read',blank.id),e=>e.code==='PT410')
  await db.exec('update invite_access_sessions set revoked_at=now()')
  await assert.rejects(call(normal,'read',challenge.id))
  await assert.rejects(call(normal,'history'))
  await assert.rejects(library(normal))
  for(const action of ['reveal','catalog','forget'])await assert.rejects(call(normal,action,challenge.id),e=>e.code==='42501')
  await assert.rejects(call(normal,'forget',blank.id,draft),e=>e.code==='42501')
  await assert.rejects(db.exec(await readFile('supabase/rollbacks/20261230163500_exam_routes.down.sql','utf8')),/Keep V5/)
  await assert.rejects(db.exec(await readFile('supabase/rollbacks/20261230062234_exam_launch.down.sql','utf8')),/Keep launch/)
  await db.exec("insert into class_archive_internal.exam_papers(creator,request_id,bank_version,grader,items) select gen_random_uuid(),gen_random_uuid(),bank_version,3,items from class_archive_internal.exam_papers where grader=5 limit 1")
  await assert.rejects(db.exec(await readFile('supabase/rollbacks/20261229151128_exam_variable_paths.down.sql','utf8')),/Keep the active/)
  await db.exec(await readFile('supabase/rollbacks/20261229074303_exam_draft_forget.down.sql','utf8'))
  await db.exec(await readFile('supabase/rollbacks/20261228163542_exam_review.down.sql','utf8'))
  assert.equal(await scalar('(select count(*)::int from class_archive_internal.exam_locks)'),15)
  await db.exec(await readFile('supabase/rollbacks/20261228022933_exam_pairing.down.sql','utf8'))
  assert.equal(await scalar("has_function_privilege('anon','public.class_exam(text,uuid,jsonb)','execute')"),false)
  assert.equal(await scalar('(select count(*)::int from class_archive_internal.exam_attempts)'),5)
  console.log('Exams passed: permissions, frozen daily, alternative paths, duplicate submissions, delayed release, ties, practice, challenges, limits and rollback.')
 }finally{await db.close()}
}
