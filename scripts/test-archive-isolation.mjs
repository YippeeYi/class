import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {randomUUID,createHash} from 'node:crypto'
import {PGlite} from '@electric-sql/pglite'
import {pgcrypto} from '@electric-sql/pglite/contrib/pgcrypto'
import {compileArchive, assertRecord, validDate} from './archive-model.mjs'
import {projectMarkup,extractQuoteMarkers,stripMarkup} from '../frontend/src/lib/markup.ts'

process.umask(0o077)
const root=process.argv[2]
const db=new PGlite({extensions:{pgcrypto}})
const sql=f=>fs.readFileSync(f,'utf8')
const query=async(s,args)=> (await db.query(s,args)).rows
const hash=data=>createHash('sha256').update(JSON.stringify(data)).digest('hex')
try {
  const setup=sql('sql/setup.sql')
  await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(bucket_id text,name text);
    alter table storage.objects enable row level security;
    grant usage on schema storage to anon,authenticated,service_role;
    grant select on storage.objects to anon,authenticated,service_role;`)
  await db.exec(setup.split('-- 20261207000000_archive_identity.sql')[0])
  await db.exec("create table public.class_quotes(id text primary key); grant select on public.class_quotes to anon; insert into class_quotes values ('fixture-legacy')")
  // Exercise the evidenced physical key, independently of the historical bootstrap's bigint identity.
  await db.exec('alter table class_records drop column id;alter table class_records add primary key(file_name);alter table class_records alter record_date type date using record_date::date')
  const datedLegacyKey='2001-02-03-09.json'
  if (!root) await query("insert into class_records(file_name,record_date,content,raw) values ($1,'2001-02-03','fixture',$2::jsonb)",[datedLegacyKey,JSON.stringify({server:true})])
  await db.exec('grant all on all tables in schema public to service_role;grant usage,select on all sequences in schema public to service_role')
  const files=fs.readdirSync('supabase/migrations').filter(f=>f.startsWith('20261207')).sort()
  for(const f of files) await db.exec(sql('supabase/migrations/'+f))
  const contract=(await query('select get_class_archive_write_contract() as contract'))[0].contract
  assert.deepEqual(contract,{version:2,date_type:'text',file_name_unique:true,uuid_unique:true,dates_checked:true,legacy_writes_blocked:true,reader_ready:true})
  await db.exec('set role service_role')
  await assert.rejects(query("insert into class_records(file_name) values ('old-tool')"),/permission denied/)
  await assert.rejects(query("select class_archive_internal.apply_class_archive_patch(gen_random_uuid(),'[]'::jsonb)"),/permission denied/)
  await db.exec('reset role')
  await db.exec(`insert into invite_code_settings(pepper) values('isolated-fixture-pepper');
    insert into invite_codes(code_hash,access_level) values
      (public.hash_invite_secret('FIXTURE-NORMAL'),'normal'),
      (public.hash_invite_secret('FIXTURE-ADMIN'),'admin')`)
  const tokens={}
  for (const level of ['normal','admin']) {
    const [{grant}] = await query('select verify_invite_code($1) as grant',['FIXTURE-'+level.toUpperCase()])
    assert.ok(grant.ok)
    tokens[level]=grant.accessToken
  }
  const access=level=>query("select set_config('request.headers',$1,false)",[JSON.stringify({'x-class-record-access':tokens[level]})])
  const patch=async (changes, id=randomUUID())=>query('select apply_class_archive_patch_v2($1::uuid,$2::jsonb)',[id,JSON.stringify(changes)])
  const rows=[]
  let legacyInPlace=false
  let legacyIdentity
  if(root) {
    const archive=await compileArchive(root)
    for(const [table,p] of archive.tables) for(const row of p.rows) rows.push({table,key:String(row[p.onConflict]),before:null,after:row})
    const legacy=rows.filter(change=>change.table==='class_records' && /^\d{4}-\d{2}-\d{2}-\d+\.json$/.test(change.key))
    assert.equal(legacy.length,651)
    await db.exec('alter table class_records add column server_fixture text')
    await db.query(`insert into class_records(file_name,record_date,content,server_fixture)
      select r.file_name,r.record_date,r.content,'preserve'
      from jsonb_to_recordset($1::jsonb) r(file_name text,record_date text,content text)`,[JSON.stringify(legacy.map(change=>change.after))])
    const originals=new Map((await query('select * from class_records')).map(r=>[r.file_name,r]))
    for (const change of legacy) change.before=originals.get(change.key)
    await patch(rows)
    assert.equal((await query("select file_name from class_records where server_fixture='preserve'")).length,651)
    legacyInPlace=true
    legacyIdentity=[legacy[0].key,legacy[0].after.archive_id]
    const records=await query('select * from class_records')
    assert.equal(records.length,652)
    assert.equal(new Set(records.map(r=>r.archive_id)).size,652)
    assert.equal(records.filter(r=>r.record_kind==='date_entry').length,21)
    assert.equal(records.filter(r=>r.hidden).length,52)
    assert.equal(records.filter(r=>r.hidden).flatMap(r=>extractQuoteMarkers(r.content)).length,0)
    assert.equal(records.filter(r=>!r.hidden).flatMap(r=>extractQuoteMarkers(r.content)).length,7)
  }
  if (!root) {
    const legacyKey=datedLegacyKey
    const before=(await query('select * from class_records where file_name=$1',[legacyKey]))[0]
    const id=randomUUID()
    await patch([{table:'class_records',key:legacyKey,before,after:{file_name:legacyKey,archive_id:id}}])
    const [kept]=(await query('select archive_id,record_date,raw from class_records where file_name=$1',[legacyKey]))
    assert.deepEqual(kept,{archive_id:id,record_date:'2001-02-03',raw:{server:true}})
    legacyInPlace=true
    legacyIdentity=[legacyKey,id]
  }
  let order = 0
  const rec=(chapter,hidden)=>({file_name:randomUUID()+'.json',archive_id:randomUUID(),record_date:'2030',within_day_order:order++,chapter,source_kind:'digital',hidden,content:'fixture',raw:{}})
  const publicRow=rec('continuation',false)
  const add=(table,key,after)=>({table,key,before:null,after})
  await patch([add('class_records',publicRow.file_name,publicRow)])
  const ordinarySnapshot=async()=>{
    await access('normal')
    await db.exec('set role anon')
    try {
      const list=await query('select * from class_archive_records order by archive_id')
      return hash([list,await query('select * from class_archive_supplements order by archive_id'),await query('select * from get_class_paper_members(true)'),
        await query('select get_class_data_version()'),await query('select * from get_class_credit_attachments()'),await query('select name from storage.objects order by name')])
    } finally {await db.exec('reset role')}
  }
  const hidden=[rec('main',true),rec('continuation',true)]
  hidden[0].source_kind='paper'
  const secretName='hidden/data/attachments/'+randomUUID()+'.jpeg'
  const media={id:randomUUID(),object_name:secretName,access_scope:'admin',sha256:'f'.repeat(64),mime:'image/jpeg'}
  const scan={id:randomUUID(),object_name:'images/record-pages/fixture.jpeg',access_scope:'admin',sha256:'a'.repeat(64),mime:'image/jpeg',
    preview_name:'images/record-pages/previews/fixture.jpeg',preview_sha256:'f'.repeat(64)}
  const inviteAssets=['images/private/invite-map.png','data/attachments/invite-image.jpeg','data/attachments/invite-video.mp4']
    .map(object_name=>({id:randomUUID(),object_name,access_scope:'invite',sha256:'b'.repeat(64),mime:'application/octet-stream'}))
  await patch(inviteAssets.map(asset=>add('class_archive_media',asset.id,asset)))
  const before=await ordinarySnapshot()
  const page=(await query('select * from class_record_pages order by page limit 1'))[0]
  const newPaperMembership=page ? [{
    table:'class_record_pages', key:page.page, before:page,
    after:{...page,members:[...page.members,{entity_id:hidden[0].archive_id,role:'whole'}]},
  }] : []
  await patch([...hidden.map(r=>add('class_records',r.file_name,r)),...([media,scan].map(asset=>add('class_archive_media',asset.id,asset))),...newPaperMembership])
  for (const name of [secretName,scan.object_name,scan.preview_name,'images/games/fixture.png',...inviteAssets.map(asset=>asset.object_name)]) {
    await db.query('insert into storage.objects values ($1,$2)',['classrecord-private',name])
  }
  assert.equal(await ordinarySnapshot(),before)
  await db.exec(`create policy test_permissive_storage on storage.objects for select to anon,authenticated using (true);
    insert into storage.objects values ('other-bucket','unrelated-object');`)
  const readable = async name => (await query('select class_media_readable($1,true) as ok',[name]))[0].ok
  for (const role of ['anon','authenticated']) {
    for (const level of [null,'normal','admin']) {
      await access(level)
      await db.exec(`set role ${role}`)
      for (const asset of inviteAssets) assert.equal(await readable(asset.object_name),Boolean(level))
      assert.equal(await readable(secretName),level==='admin')
      assert.equal(await readable(scan.preview_name),level==='admin')
      assert.deepEqual(await query('select name from storage.objects'),[{name:'unrelated-object'}])
      await db.exec('reset role')
    }
  }
  await db.exec('set role service_role')
  assert.equal((await query("select name from storage.objects where bucket_id='classrecord-private'")).length,7)
  await db.exec('reset role;drop policy test_permissive_storage on storage.objects')
  await access('normal')
  await db.exec('set role anon')
  assert.equal((await query('select resolve_class_archive_file($1,true) as id',[legacyIdentity[0]]))[0].id,null)
  assert.deepEqual(await query('select * from get_class_archive_complete_order()'),[])
  assert.equal((await query('select visible_order from class_archive_records where archive_id=$1',[publicRow.archive_id]))[0].visible_order,1)
  for(const r of hidden) assert.equal((await query('select content from class_archive_records where archive_id=$1',[r.archive_id])).length,0)
  assert.equal((await query('select class_media_readable($1,true) as ok',[secretName]))[0].ok,false)
  await assert.rejects(query('select * from class_archive_media'),/permission denied/)
  await assert.rejects(query('select raw from class_records'),/permission denied/)
  await assert.rejects(query('select file_name,supplement_index from class_page_supplements'),/permission denied/)
  await assert.rejects(query('select * from class_quotes'),/permission denied/)
  assert.equal((await query('select get_class_scan_preview($1) as path',[scan.object_name]))[0].path,null)
  await assert.rejects(query('select * from class_archive_internal.patch_receipts'),/permission denied/)
  await assert.rejects(patch([]),/permission denied/)
  await access('admin')
  assert.equal((await query('select resolve_class_archive_file($1,false) as id',[legacyIdentity[0]]))[0].id,null)
  assert.equal((await query('select resolve_class_archive_file($1,true) as id',[legacyIdentity[0]]))[0].id,legacyIdentity[1])
  assert.equal((await query('select editorial_order from get_class_archive_complete_order() where archive_id=$1',[hidden[1].archive_id]))[0].editorial_order,hidden[1].within_day_order)
  assert.equal((await query('select class_media_readable($1,true) as ok',[secretName]))[0].ok,true)
  assert.equal((await query('select get_class_scan_preview($1) as path',[scan.object_name]))[0].path,scan.preview_name)
  assert.equal((await query('select * from storage.objects')).length,0)
  assert.equal((await query('select content from class_archive_records where archive_id=$1',[hidden[1].archive_id])).length,1)
  await db.exec('reset role')
  await db.query('update invite_access_sessions set revoked_at=now() where token_hash=hash_invite_secret($1)',[tokens.admin])
  await db.exec('set role anon')
  assert.equal((await query('select archive_id from class_archive_records')).length,0)
  assert.equal((await query('select class_media_readable($1,true) as ok',[secretName]))[0].ok,false)
  await db.exec('reset role')
  const prior=(await query('select * from class_records where file_name=$1',[publicRow.file_name]))[0]
  await assert.rejects(patch([{table:'class_records',key:prior.file_name,before:prior,after:{...prior,title:'changed'}},add('class_records',prior.file_name,prior)]),/changed since review/)
  assert.deepEqual((await query('select * from class_records where file_name=$1',[prior.file_name]))[0],prior)
  const amended={...prior,title:'edited'}
  const changes=[{table:'class_records',key:prior.file_name,before:prior,after:amended}]
  const operation=randomUUID()
  const resultRows=await patch(changes,operation)
  const journal=resultRows[0].apply_class_archive_patch_v2
  assert.deepEqual(await patch(changes,operation),resultRows)
  await assert.rejects(patch([],operation),/operation ID reused/)
  const later=rec('main',false)
  await patch([add('class_records',later.file_name,later)])
  await patch(journal.map(c=>({...c,before:c.after,after:c.before})).reverse())
  assert.deepEqual((await query('select * from class_records where file_name=$1',[prior.file_name]))[0],prior)
  assert.equal((await query('select * from class_records where file_name=$1',[later.file_name])).length,1)
  const nested='a[[under:[[quote:fixture|b[[person:p|c]]]]]]d'
  assert.equal(projectMarkup(nested,'unwrap-quotes'),'a[[under:b[[person:p|c]]]]d')
  assert.deepEqual(extractQuoteMarkers('[[hide:[[quote:test|secret]]]]'),[])
  assert.equal(stripMarkup('before[[hide:secret]]after'),'beforeafter')
  assert.throws(()=>assertRecord({id:randomUUID(),chapter:'main',source_kind:'digital',record_kind:'entry',within_day_order:0,hidden:true,content:nested}),/名言/)
  assert.ok(validDate('2024-02-29') && !validDate('2025-02-29') && validDate('2050-07') && validDate(null))
  await assert.rejects(patch([{table:'class_records',key:prior.file_name,before:prior,after:{...prior,record_date:'2030-02-30'}}]),/class_record_archive_dates/)
  await db.exec(sql('sql/archive-retire-legacy-quotes.sql'))
  assert.equal((await query("select to_regclass('public.class_quotes') as table"))[0].table,null)
  const result={passed:true,backend:'PGlite',fixture:root?'private-history':'synthetic-production-DDL',imported_rows:root?rows.length:1,ordinary_projection_sha256:before,full_scope:true,revocation:true,
    invite_rpc:true,retired_quote_cleanup:true,scan_preview_isolated:true,legacy_in_place:legacyInPlace,
    all_direct_private_storage_denied:true,conflict_rollback:true,partial_dates:true,replayed_receipt:true,internal_fields_denied:true}
  console.log(JSON.stringify(result))
} finally { await db.close() }
