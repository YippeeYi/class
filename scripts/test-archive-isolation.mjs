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
    alter table storage.objects enable row level security;grant usage on schema storage to anon;
    grant select on storage.objects to anon;`)
  await db.exec(setup.split('-- 20261207000000_archive_identity.sql')[0])
  await db.exec("create table public.class_quotes(id text primary key); grant select on public.class_quotes to anon; insert into class_quotes values ('fixture-legacy')")
  // Exercise the evidenced physical key, independently of the historical bootstrap's bigint identity.
  await db.exec('alter table class_records drop column id;alter table class_records add primary key(file_name)')
  const files=fs.readdirSync('supabase/migrations').filter(f=>f.startsWith('20261207')).sort()
  for(const f of files) await db.exec(sql('supabase/migrations/'+f))
  await db.exec('grant all on all tables in schema public to service_role;grant usage,select on all sequences in schema public to service_role')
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
  const patch=async (changes, id=randomUUID())=>query('select apply_class_archive_patch($1::uuid,$2::jsonb)',[id,JSON.stringify(changes)])
  const rows=[]
  let legacyInPlace=false
  if(root) {
    const archive=await compileArchive(root)
    for(const [table,p] of archive.tables) for(const row of p.rows) rows.push({table,key:String(row[p.onConflict]),before:null,after:row})
    const legacy=rows.find(change=>change.table==='class_records' && /^\d{4}-\d{2}-\d{2}-\d+\.json$/.test(change.key))
    assert.ok(legacy)
    await db.exec('alter table class_records add column server_fixture text')
    await db.query('insert into class_records(file_name,content,server_fixture) values ($1,$2,$3)',[legacy.key,legacy.after.content,'preserve'])
    legacy.before=(await query('select * from class_records where file_name=$1',[legacy.key]))[0]
    await patch(rows)
    assert.equal((await query('select server_fixture from class_records where file_name=$1',[legacy.key]))[0].server_fixture,'preserve')
    legacyInPlace=true
    const records=await query('select * from class_records')
    assert.equal(records.length,652)
    assert.equal(new Set(records.map(r=>r.archive_id)).size,652)
    assert.equal(records.filter(r=>r.record_kind==='date_entry').length,21)
    assert.equal(records.filter(r=>r.hidden).length,52)
    assert.equal(records.filter(r=>r.hidden).flatMap(r=>extractQuoteMarkers(r.content)).length,0)
    assert.equal(records.filter(r=>!r.hidden).flatMap(r=>extractQuoteMarkers(r.content)).length,7)
  }
  let order = 0
  const rec=(chapter,hidden)=>({file_name:randomUUID()+'.json',archive_id:randomUUID(),record_id:randomUUID(),record_date:'2030',within_day_order:order++,chapter,source_kind:'digital',hidden,content:'fixture',raw:{}})
  const publicRow=rec('continuation',false)
  const add=(table,key,after)=>({table,key,before:null,after})
  await patch([add('class_records',publicRow.file_name,publicRow)])
  const ordinarySnapshot=async()=>{
    await access('normal')
    await db.exec('set role anon')
    try {
      const list=await query('select file_name,archive_id,chapter,record_id,author,content from class_records order by file_name')
      return hash([list,await query('select * from get_class_paper_members(true)'),await query('select * from get_class_record_order(true) order by file_name'),
        await query('select get_class_data_version()'),await query('select * from get_class_credit_attachments()'),await query('select name from storage.objects order by name')])
    } finally {await db.exec('reset role')}
  }
  const before=await ordinarySnapshot()
  const hidden=[rec('main',true),rec('continuation',true)]
  hidden[0].source_kind='paper'
  const secretName='hidden/data/attachments/'+randomUUID()+'.jpeg'
  const media={id:randomUUID(),object_name:secretName,access_scope:'admin',sha256:'f'.repeat(64),mime:'image/jpeg'}
  const scan={id:randomUUID(),object_name:'images/record-pages/fixture.jpeg',access_scope:'admin',sha256:'a'.repeat(64),mime:'image/jpeg',
    preview_name:'images/record-pages/previews/fixture.jpeg',preview_sha256:'f'.repeat(64)}
  const page=(await query('select * from class_record_pages order by page limit 1'))[0]
  const newPaperMembership=page ? [{
    table:'class_record_pages', key:page.page, before:page,
    after:{...page,members:[...page.members,{entity_id:hidden[0].archive_id,role:'whole'}]},
  }] : []
  await patch([...hidden.map(r=>add('class_records',r.file_name,r)),...([media,scan].map(asset=>add('class_archive_media',asset.id,asset))),...newPaperMembership])
  for (const name of [secretName,scan.object_name,scan.preview_name,'images/games/fixture.png']) {
    await db.query('insert into storage.objects values ($1,$2)',['classrecord-private',name])
  }
  assert.equal(await ordinarySnapshot(),before)
  await access('normal')
  await db.exec('set role anon')
  for(const r of hidden) assert.equal((await query('select content from class_records where file_name=$1',[r.file_name])).length,0)
  assert.equal((await query('select class_media_readable($1,true) as ok',[secretName]))[0].ok,false)
  await assert.rejects(query('select * from class_archive_media'),/permission denied/)
  await assert.rejects(query('select raw from class_records'),/permission denied/)
  await assert.rejects(query('select * from class_quotes'),/permission denied/)
  assert.equal((await query('select get_class_scan_preview($1) as path',[scan.object_name]))[0].path,null)
  await assert.rejects(query('select * from class_archive_internal.patch_receipts'),/permission denied/)
  await assert.rejects(patch([]),/permission denied/)
  await access('admin')
  assert.equal((await query('select class_media_readable($1,true) as ok',[secretName]))[0].ok,true)
  assert.equal((await query('select get_class_scan_preview($1) as path',[scan.object_name]))[0].path,scan.preview_name)
  assert.equal((await query('select * from storage.objects')).length,0)
  assert.equal((await query('select content from class_records where file_name=$1',[hidden[1].file_name])).length,1)
  await db.exec('reset role')
  await db.query('update invite_access_sessions set revoked_at=now() where token_hash=hash_invite_secret($1)',[tokens.admin])
  await db.exec('set role anon')
  assert.equal((await query('select file_name from class_records')).length,0)
  assert.equal((await query('select class_media_readable($1,true) as ok',[secretName]))[0].ok,false)
  await db.exec('reset role')
  const prior=(await query('select * from class_records where file_name=$1',[publicRow.file_name]))[0]
  await assert.rejects(patch([{table:'class_records',key:prior.file_name,before:prior,after:{...prior,title:'changed'}},add('class_records',prior.file_name,prior)]),/changed since review/)
  assert.deepEqual((await query('select * from class_records where file_name=$1',[prior.file_name]))[0],prior)
  const amended={...prior,title:'edited'}
  const changes=[{table:'class_records',key:prior.file_name,before:prior,after:amended}]
  const operation=randomUUID()
  const resultRows=await patch(changes,operation)
  const journal=resultRows[0].apply_class_archive_patch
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
  const result={passed:true,backend:'PGlite',imported_rows:rows.length,ordinary_projection_sha256:before,full_scope:true,revocation:true,
    invite_rpc:true,retired_quote_cleanup:true,scan_preview_isolated:true,legacy_in_place:legacyInPlace,
    direct_sensitive_storage_denied:true,conflict_rollback:true,partial_dates:true,replayed_receipt:true,internal_fields_denied:true}
  if(root) fs.writeFileSync(path.resolve(root,'../isolated-database-test.json'),JSON.stringify(result,null,2))
  console.log(JSON.stringify(result))
} finally { await db.close() }
