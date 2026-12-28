// This exercise never uses a configured database, Supabase key or personal archive.
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { promisify } from 'node:util'
import { examFixture } from './test-exams.mjs'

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
  assert.equal(current,ddl+'\n-- '+v2+'.sql\n'+pairing+'\n-- '+library+'.sql\n'+indexSql+'\n-- '+review+'.sql\n'+upgrade)
  query(`create role anon;create role authenticated;create role service_role bypassrls;
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(bucket_id text,name text);
    alter table storage.objects enable row level security;`+prior)
  const fixture=await examFixture()
  const {source,bank}=fixture
  await fixture.db.close()
  query(`insert into invite_code_settings(pepper) values ('restore-test-only');
    insert into invite_codes(code_hash,access_level) values
      (hash_invite_secret('NATIVE-NORMAL'),'normal'),(hash_invite_secret('NATIVE-ADMIN'),'admin');`+
    source.records.map((r,i)=>`insert into class_records(archive_id,file_name,content,chapter,hidden)
      values ('${r.archiveId}','synthetic-${i}',${quote(r.content)},'main',false);`).join('\n'))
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
  query('set role service_role;select manage_exam_bank('+quote(JSON.stringify(bank))+'::jsonb)')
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
  dump('after_exam')
  restore('after_exam')
  assert.equal(query(checksum,'after_exam'),expected)
  assert.equal(query(signature,'after_exam'),initial)
  assert.equal(JSON.parse(query(callers[0]+"'read','"+id+"');commit;",'after_exam')).submitted,true)
  query('update class_archive_internal.exam_papers set exam_day=exam_day-1','after_exam')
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
  query(await sqlFile('supabase/rollbacks/'+review+'.down.sql'),'after_exam')
  assert.equal(query("select has_function_privilege('anon','public.class_exam(text,uuid,jsonb)','execute')",'after_exam'),'f')
  query(await sqlFile('supabase/rollbacks/'+library+'.down.sql'))
  assert.equal(query(checksum),expected)
  assert.equal(query("select pg_get_functiondef('public.class_exam'::regproc)"),query("select pg_get_functiondef('public.class_exam'::regproc)",'before_library'))
  query(await sqlFile('supabase/rollbacks/'+v2+'.down.sql'))
  assert.equal(query(checksum),expected)
  assert.equal(query("select has_function_privilege('anon','public.class_exam(text,uuid,jsonb)','execute')"),'f')
  console.log('PostgreSQL synthetic migration passed: pre/post dumps restored, archive and attempt snapshots verified, 8 concurrent daily reads, 8 submissions, review vs practice race, one result, protective rollback.')
}finally{
  if(up)run('pg_ctl',['-D',dir+'/db','-m','fast','-w','stop'])
  await rm(dir,{recursive:true,force:true})
}
