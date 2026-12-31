// This exercise never uses a configured database, Supabase key or personal archive.
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { promisify } from 'node:util'
import { compileBank } from './exam-bank.mjs'
import { nextExamDay, examFixture,priorBank,checkV5,testGrades } from './test-exams.mjs'

const dir=await mkdtemp('/tmp/class-exam-pg-')
const env={PATH:process.env.PATH,HOME:dir,LC_ALL:'C',PGHOST:dir,PGPORT:'58379',PGUSER:'exam_test',PGDATABASE:'postgres'}
const run=(cmd,args,input)=>execFileSync(cmd,args,{env,input,encoding:'utf8',stdio:'pipe',maxBuffer:8*1024*1024}).trim()
const psql=['-X','-Atq','-v','ON_ERROR_STOP=1']
const query=(sql,name='postgres')=>run('psql',[...psql,'-d',name],sql)
const quote=value=>"'"+String(value).replaceAll("'","''")+"'"
const migration='20261228001600_archive_exams'
const sqlFile=path=>readFile(path,'utf8')
const dump=name=>run('pg_dump',['-Fc','-f',dir+'/'+name])
function restore(name){
  run('createdb',[name])
  run('pg_restore',['--exit-on-error','-d',name,dir+'/'+name])
}
const asyncRun=promisify(execFile)
async function concurrent(statements){
  return Promise.all(statements.map(async sql=>{
    const child=asyncRun('psql',psql,{env})
    child.child.stdin.end(sql)
    return JSON.parse((await child).stdout)
  }))
}
let up=false
try{
  run('initdb',['-D',dir+'/db','-U',env.PGUSER,'-A','trust','--encoding=UTF8','--locale=C'])
  run('pg_ctl',['-D',dir+'/db','-l',dir+'/postgres.log','-o',"-k "+dir+" -p "+env.PGPORT+" -c listen_addresses='' -c unix_socket_permissions=0700",'-w','start'])
  up=true
  const setup=await sqlFile('sql/setup.sql')
  const [prior,current]=setup.split('-- '+migration+'.sql\n')
  const ddl=await sqlFile('supabase/migrations/'+migration+'.sql')
  const v2='20261228022933_exam_pairing'
  const pairing=await sqlFile('supabase/migrations/'+v2+'.sql')
  const library='20261228115249_exam_library'
  const indexSql=await sqlFile('supabase/migrations/'+library+'.sql')
  const review='20261228163542_exam_review'
  const upgrade=await sqlFile('supabase/migrations/'+review+'.sql')
  const discard='20261229074303_exam_draft_forget'
  const draftSql=await sqlFile('supabase/migrations/'+discard+'.sql')
  const down=await sqlFile('supabase/rollbacks/'+discard+'.down.sql')
  const paths='20261229151128_exam_variable_paths'
  const v3=await sqlFile('supabase/migrations/'+paths+'.sql')
  const revert=await sqlFile('supabase/rollbacks/'+paths+'.down.sql')
  const launch='20261230062234_exam_launch'
  const release=await sqlFile('supabase/migrations/'+launch+'.sql')
  const undoLaunch=await sqlFile('supabase/rollbacks/'+launch+'.down.sql')
  const routes='20261230163500_exam_routes'
  const v5=await sqlFile('supabase/migrations/'+routes+'.sql')
  const undoV5=await sqlFile('supabase/rollbacks/'+routes+'.down.sql')
  const scope='20261230172500_exam_sources'
  const projection=await sqlFile('supabase/migrations/'+scope+'.sql')
  const undoScope=await sqlFile('supabase/rollbacks/'+scope+'.down.sql')
  const validation='20261231012500_exam_validation'
  const fast=await sqlFile('supabase/migrations/'+validation+'.sql')
  const undoFast=await sqlFile('supabase/rollbacks/'+validation+'.down.sql')
  const routeReview='20270101010000_exam_route_review'
  const preference=await sqlFile('supabase/migrations/'+routeReview+'.sql')
  const undoPreference=await sqlFile('supabase/rollbacks/'+routeReview+'.down.sql')
  assert.equal(current,ddl+'\n-- '+v2+'.sql\n'+pairing+'\n-- '+library+'.sql\n'+indexSql+'\n-- '+review+'.sql\n'+upgrade+'\n-- '+discard+'.sql\n'+draftSql+'\n-- '+paths+'.sql\n'+v3+'\n-- '+launch+'.sql\n'+release+'\n-- '+routes+'.sql\n'+v5+'\n-- '+scope+'.sql\n'+projection+'\n-- '+validation+'.sql\n'+fast+'\n-- '+routeReview+'.sql\n'+preference)
  query(`create role anon;create role authenticated;create role service_role bypassrls;
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(bucket_id text,name text);
    alter table storage.objects enable row level security;`+prior)
  const fixture=await examFixture()
  const {source}=fixture
  const bank=compileBank({...source,records:source.records.filter(r=>r.chapter==='main')})
  await fixture.db.close()
  query(`insert into invite_code_settings(pepper) values ('restore-test-only');
    insert into invite_codes(code_hash,access_level) values
      (hash_invite_secret('NATIVE-NORMAL'),'normal'),(hash_invite_secret('NATIVE-ADMIN'),'admin');`+
    source.people.map(p=>`insert into class_people(id,archive_id,name,role) values (${quote(p.id)},${p.archiveId?quote(p.archiveId):'null'},${quote(p.name??'')},${quote(p.role)});`).join('')+
    source.records.filter(r=>r.recordType==='record').map((r,i)=>`insert into class_records(archive_id,file_name,content,chapter,hidden,author,record_date)
      values ('${r.archiveId}','synthetic-${i}',${quote(r.content)},${quote(r.chapter)},false,${quote(r.author)},${r.date?quote(r.date):"null"});`).join('\n'))
  const signature="select md5(string_agg(row_to_json(t)::text,',' order by archive_id)) from class_records t"
  const initial=query(signature)
  dump('before_exam')
  restore('before_exam')
  assert.equal(query(signature,'before_exam'),initial)
  assert.equal(query("select to_regprocedure('public.class_exam(text,uuid,jsonb)') is null",'before_exam'),'t')
  query('begin;'+ddl+'commit;')
  query("insert into class_archive_internal.exam_papers (exam_day,bank_version,items) values (current_date-7,gen_random_uuid(),'[]')")
  query('begin;'+pairing+'commit;')
  assert.equal(query('select grader from class_archive_internal.exam_papers'),'1')
  query("delete from class_archive_internal.exam_papers where items='[]'")
  query('set role service_role;select manage_exam_bank('+quote(JSON.stringify(priorBank(bank)))+'::jsonb)')
  const callers=['NORMAL','ADMIN'].map(role=>{
    const token=query("select verify_invite_code('NATIVE-"+role+"')->>'accessToken'")
    return "begin;set local role anon;set local request.headers="+quote(JSON.stringify({'x-class-record-access':token}))+";select class_exam("
  })
  const papers=await concurrent(Array.from({length:8},(_,i)=>callers[i%2]+"'today');commit;"))
  assert.equal(new Set(papers.map(r=>JSON.stringify(r))).size,1)
  const id=papers[0].id
  assert.equal(query('select count(*) from class_archive_internal.exam_papers'),'1')
  const answers=query("select jsonb_agg(i->'answer' order by n) from class_archive_internal.exam_papers, jsonb_array_elements(items) with ordinality x(i,n)")
  const send=callers[0]+"'submit','"+id+"',jsonb_build_object('answers',"+quote(answers)+"::jsonb));commit;"
  const attempts=await concurrent(Array(8).fill(send))
  assert(attempts.every(r=>r.submitted&&!r.result&&!r.board&&!r.questions))
  assert.equal(query('select count(*),max(score) from class_archive_internal.exam_attempts'),'1|100')
  assert.equal(query(signature),initial)
  const checksum="select md5(to_jsonb(p)::text||to_jsonb(a)::text) from class_archive_internal.exam_papers p join class_archive_internal.exam_attempts a on p.id=a.paper_id"
  const expected=query(checksum)
  dump('before_library')
  restore('before_library')
  assert.equal(query(checksum,'before_library'),expected)
  query('begin;'+indexSql+'commit;')
  const list=callers[0]+"'library');commit;"
  assert.equal(JSON.parse(query(list)).papers[0].score,undefined)
  assert.equal(query(checksum),expected)
  dump('before_review')
  restore('before_review')
  assert.equal(query(checksum,'before_review'),expected)
  query('begin;'+upgrade+'commit;')
  assert.equal(query(checksum),expected)
  dump('pre_draft')
  restore('pre_draft')
  const rpc="select pg_get_functiondef('public.class_exam'::regproc)"
  assert.equal(query(checksum,'pre_draft'),expected)
  const previous=query(rpc)
  query('begin;'+draftSql+'commit;')
  query('begin;'+draftSql+down+'commit;','pre_draft')
  assert.equal(query(rpc,'pre_draft'),previous)
  const beforeV3=query(rpc)
  query('begin;'+v3+revert+'commit;')
  assert.equal(query(rpc),beforeV3)
  query('begin;'+v3+'commit;')
  const v3rpc=query(rpc)
  query('begin;'+release+`create or replace function class_archive_internal.exam_now() returns timestamptz language sql as $$select timestamptz '2026-12-30 12:00+00'$$;`+undoLaunch+'commit;')
  assert.equal(query(rpc),v3rpc)
  query('begin;'+release+'commit;')
  const v4rpc=query(rpc)
  query('begin;'+v5+undoV5+'commit;')
  assert.equal(query(rpc),v4rpc)
  query('begin;'+v5+'commit;')
  const restricted=query("select manage_exam_bank(null)->>'revision'")
  query('begin;'+projection+undoScope+'commit;')
  assert.equal(query("select manage_exam_bank(null)->>'revision'"),restricted)
  query('begin;'+projection+'commit;')
  assert.notEqual(query("select manage_exam_bank(null)->>'revision'"),restricted)
  const validators="select pg_get_functiondef('public.manage_exam_bank'::regproc)||pg_get_functiondef('class_archive_internal.exam_network_valid'::regproc)"
  const previousValidators=query(validators)
  query('begin;'+fast+undoFast+'commit;')
  assert.equal(query(validators),previousValidators)
  query('begin;'+fast+'commit;')
  const drawSql="select pg_get_functiondef('class_archive_internal.exam_assignment'::regproc)"
  const beforeDraw=query(drawSql)
  const beforeReview=query(rpc)
  query('begin;'+preference+undoPreference+'commit;')
  assert.equal(query(drawSql),beforeDraw)
  assert.equal(query(rpc),beforeReview)
  query('begin;'+preference+'commit;')
  assert.equal(query("select has_function_privilege('anon','class_archive_internal.exam_invalid_step(jsonb,jsonb)','execute')"),'f')
  const certified=compileBank(JSON.parse(query('select manage_exam_bank(null)')))
  await checkV5(async(item,value,v=5)=>JSON.parse(query('select class_archive_internal.exam_marks_v'+v+'('+quote(JSON.stringify([item]))+','+quote(JSON.stringify([value]))+')'))[0])
  await testGrades(async (item,value)=>JSON.parse(query('select class_archive_internal.exam_marks_v3('+quote(JSON.stringify([item]))+','+quote(JSON.stringify([value]))+')'))[0])
  assert.equal(query("select grader from class_archive_internal.exam_papers where id="+quote(id)),'2')
  query('set role service_role;select manage_exam_bank('+quote(JSON.stringify(certified))+'::jsonb)')
  assert.equal(JSON.parse(query(callers[0]+"'today');commit;")).id,id)
  assert.equal(query("select has_function_privilege('anon','class_archive_internal.exam_marks_v3(jsonb,jsonb)','execute')"),'f')
  dump('after_exam')
  restore('after_exam')
  assert.equal(query(checksum,'after_exam'),expected)
  assert.equal(query(signature,'after_exam'),initial)
  assert.equal(JSON.parse(query(callers[0]+"'read','"+id+"');commit;",'after_exam')).submitted,true)
  query(nextExamDay,'after_exam')
  assert.equal(JSON.parse(query(callers[0]+"'read','"+id+"');commit;",'after_exam')).result.score,100)
  assert.equal(JSON.parse(query(list,'after_exam')).papers[0].score,100)
  // Each candidate action must serialize on the same session, even on different connections.
  const reveal=callers[1]+"'reveal','"+id+"');commit;"
  const practice=callers[1]+"'practice','"+id+"',jsonb_build_object('answers',"+quote(answers)+"::jsonb));commit;"
  const racers=await Promise.allSettled([reveal,practice].map(sql=>{
    const child=asyncRun('psql',[...psql,'-d','after_exam'],{env})
    child.child.stdin.end(sql)
    return child
  }))
  assert.equal(racers.filter(r=>r.status==='fulfilled').length,1)
  assert.match(racers.find(r=>r.status==='rejected').reason.stderr,/Read only|Review unavailable/)
  const outcome=JSON.parse(query(callers[1]+"'read','"+id+"');commit;",'after_exam'))
  assert.notEqual(Boolean(outcome.review),Boolean(outcome.result))
  assert.equal(query('select (select count(*) from class_archive_internal.exam_attempts)+(select count(*) from class_archive_internal.exam_locks)','after_exam'),'2')
  const challenge=()=>JSON.parse(query(callers[0]+"'challenge',null,jsonb_build_object('request',gen_random_uuid()));commit;",'after_exam')).id
  const discardDraft=pid=>callers[0]+"'forget','"+pid+"','"+JSON.stringify({submitted:false})+"');commit;"
  const raceId=challenge()
  const submit=callers[0]+"'submit','"+raceId+"',jsonb_build_object('answers',"+quote(JSON.stringify(Array(16).fill(null)))+"::jsonb));commit;"
  const race=await Promise.allSettled([discardDraft(raceId),submit].map(sql=>{
    const child=asyncRun('psql',[...psql,'-d','after_exam'],{env})
    child.child.stdin.end(sql)
    return child
  }))
  assert.equal(race.filter(r=>r.status==='fulfilled').length,1)
  assert.match(race.find(r=>r.status==='rejected').reason.stderr,/Removed|Challenge state changed/)
  assert.equal(query("select count(*) from class_archive_internal.exam_attempts where paper_id="+quote(raceId),'after_exam'),race[1].status==='fulfilled'?'1':'0')
  const blank=challenge()
  assert.equal(query('select grader from class_archive_internal.exam_papers where id='+quote(blank),'after_exam'),'5')
  const results=await Promise.all(Array.from({length:4},()=>{
    const child=asyncRun('psql',[...psql,'-d','after_exam'],{env})
    child.child.stdin.end(discardDraft(blank))
    return child
  }))
  assert(results.every(r=>JSON.parse(r.stdout).deleted))
  query('begin;'+down+'commit;','after_exam')
  assert.equal(query(rpc,'after_exam'),previous)
  assert.equal(query("select count(*) from class_archive_internal.exam_locks where submitted_at is null and paper_id="+quote(blank),'after_exam'),'1')
  assert.throws(()=>query(callers[0]+"'read','"+blank+"');commit;",'after_exam'),/Removed/)
  assert(JSON.parse(query(callers[1]+"'read','"+blank+"');commit;",'after_exam')).questions)
  query(await sqlFile('supabase/rollbacks/'+review+'.down.sql'),'after_exam')
  assert.equal(query("select has_function_privilege('anon','public.class_exam(text,uuid,jsonb)','execute')",'after_exam'),'f')
  // Race two prospective releases against the first draw on a new Beijing day.
  query(`create or replace function class_archive_internal.exam_now() returns timestamptz language sql as $$select timestamptz '2030-12-31 16:00+00'$$`)
  const publish=[1,2].map(i=>{
    const change=quote(JSON.stringify([{table:'class_records',key:'race'+i,before:null,
      after:{file_name:'race'+i,content:'正式正篇'+i,chapter:'main',archive_id:'88888888-0000-4000-8000-00000000000'+i}}]))
    const args=`'88888888-0000-4000-8000-10000000000${i}',${change}`
    const plan=JSON.parse(query(`select publish_exam_archive('prepare',${args})`))
    const candidate=compileBank(plan.input)
    const params=`${args},${quote(plan.expected)},${quote(JSON.stringify(candidate))}`
    query(`select publish_exam_archive('validate',${params})`)
    return `select publish_exam_archive('apply',${params})`
  })
  const [a,b,...reads]=await Promise.allSettled([...publish,...Array(3).fill("select to_jsonb(class_archive_internal.make_exam())")].map(async sql=>(await concurrent([sql]))[0]))
  assert.equal([a,b].filter(r=>r.status==='fulfilled').length,1)
  assert.match([a,b].find(r=>r.status==='rejected').reason.stderr,/Archive changed/)
  assert(reads.every(r=>r.status==='fulfilled'&&r.value===reads[0].value))
  const status=JSON.parse(query("select publish_exam_archive('status')"))
  assert.equal(status.current,status.revision)
  const frozen=query("select bank_version from class_archive_internal.exam_papers where exam_day='2031-01-01'")
  assert([certified.version,status.version].includes(frozen))
  assert.notEqual(certified.version,status.version)
  assert.equal(query(checksum),expected)
  query(await sqlFile('supabase/rollbacks/'+library+'.down.sql'))
  assert.equal(query(checksum),expected)
  assert.equal(query("select pg_get_functiondef('public.class_exam'::regproc)"),query("select pg_get_functiondef('public.class_exam'::regproc)",'before_library'))
  query(await sqlFile('supabase/rollbacks/'+v2+'.down.sql'))
  assert.equal(query(checksum),expected)
  assert.equal(query("select has_function_privilege('anon','public.class_exam(text,uuid,jsonb)','execute')"),'f')
  console.log('PostgreSQL synthetic migration passed: pre/post dumps restored, archive and attempt snapshots verified, 8 concurrent daily reads, 8 submissions, review vs practice race, one result, concurrent draft deletion vs submission and duplicate deletion, retained locks after rollback.')
}finally{
  if(up)run('pg_ctl',['-D',dir+'/db','-m','fast','-w','stop'])
  await rm(dir,{recursive:true,force:true})
}
