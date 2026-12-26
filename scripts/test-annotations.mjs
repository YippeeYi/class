import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto'

export async function annotationFixture() {
  const db = new PGlite({ extensions: { pgcrypto } })
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(bucket_id text,name text);
    alter table storage.objects enable row level security;`)
  await db.exec(await readFile('sql/setup.sql','utf8'))
  const scalar = async (sql, args = []) => (await db.query('select '+sql+' as value',args)).rows[0].value
  const id = randomUUID(), hidden = randomUUID(), person = randomUUID(), message = randomUUID(), supplement = randomUUID()
  await db.exec(`insert into invite_code_settings(pepper) values ('annotations-fixture-only');
    insert into invite_codes(code_hash,access_level) values (hash_invite_secret('FIXTURE-NORMAL'),'normal'),
      (hash_invite_secret('FIXTURE-ADMIN'),'admin');
    insert into class_records(file_name,archive_id,content,hidden) values
      ('one.json','${id}','合成原文',false), ('two.json','${hidden}','合成私藏',true);
    insert into class_people(id,name,archive_id) values ('fixture','测试人物','${person}');
    insert into class_page_messages(page,content,archive_id) values ('01','箴言','${message}');
    insert into class_page_supplements(file_name,page,supplement_index,content,archive_id)
      values ('supplement','01',1,'页补充','${supplement}');`)
  const normal = (await scalar("verify_invite_code('FIXTURE-NORMAL')")).accessToken
  const admin = (await scalar("verify_invite_code('FIXTURE-ADMIN')")).accessToken
  assert.equal(normal.length,64)
  const rpc = (token, name, params, role = 'anon') => db.transaction(async tx => {
    await tx.exec('set local role '+role)
    await tx.query("select set_config('request.headers',$1,true)",[JSON.stringify({'x-class-record-access':token})])
    const keys = Object.keys(params)
    const values = Object.values(params).map(v => v && typeof v==='object' ? JSON.stringify(v) : v)
    assert.ok([name,...keys].every(k=>/^[a-z_]+$/.test(k)))
    const sql = 'select public.'+name+'('+keys.map((k,i)=>k+'=> $'+(i+1)).join(',')+') as value'
    return (await tx.query(sql, values)).rows[0].value
  })
  const manage = (action,options={}) => rpc('', 'manage_class_annotations', {action,options},'service_role')
  return { db, scalar, id, hidden, message, supplement, person, normal, admin, rpc, manage }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { db, scalar, id, hidden, message, supplement, person, normal, admin, rpc, manage } = await annotationFixture()
  try {
    const audit = await readFile('sql/check.sql','utf8')
    const storageFailures = async () => (await db.exec(audit))[0].rows
      .filter(row => row.check_item.startsWith('storage.') && row.result !== 'PASS')
      .map(row => row.check_item)
    assert.deepEqual(await storageFailures(), [])
    await db.exec(`begin;
      create policy classrecord_emergency_map_deny on storage.objects as restrictive for select to anon, authenticated
        using (bucket_id is distinct from 'classrecord-private' or name is distinct from 'images/private/meal-map.png');
      create policy classrecord_emergency_scan_83_deny on storage.objects as restrictive for select to anon, authenticated
        using (bucket_id is distinct from 'classrecord-private' or name is distinct from 'images/record-pages/83.jpeg');`)
    assert.deepEqual(await storageFailures(), [])
    for (const [change, expected] of [
      ['alter table storage.objects disable row level security', 'select_policy_access_check'],
      ['alter policy classrecord_private_edge_only on storage.objects to anon', 'select_policy_access_check'],
      ['alter policy classrecord_private_edge_only on storage.objects using (true)', 'select_policy_access_check'],
      ['alter policy classrecord_emergency_map_deny on storage.objects using (true)', 'no_extra_select_policy'],
      ['create policy unexpected on storage.objects for all using (true)', 'no_extra_select_policy'],
      [`drop policy classrecord_private_edge_only on storage.objects;
        create policy classrecord_private_edge_only on storage.objects for select to anon, authenticated
          using (bucket_id is distinct from 'classrecord-private')`, 'select_policy_access_check'],
    ]) {
      await db.exec('savepoint policy_test; ' + change)
      assert.ok((await storageFailures()).includes('storage.' + expected), change)
      await db.exec('rollback to policy_test')
    }
    await db.exec('rollback')

    const read = (wanted=null,token=normal,include_hidden=false) => rpc(token,'get_class_annotations',{wanted,include_hidden})
    const submit = (wanted=id,options={},token=normal) => rpc(token,'submit_class_annotation',{
      wanted, include_hidden:false, request_id:randomUUID(), body:'第一行\n第二行', signature:'anonymous',
      person_id:null,nickname:null,...options,
    })
    const initialVersion = await scalar("(select row_to_json(v) from class_data_version v)")
    for (const role of ['anon','authenticated']) {
      await assert.rejects(rpc(admin,'manage_class_annotations',{action:'export',options:{}},role),/permission denied/)
      for (const statement of ['select * from','delete from','insert into']) {
        await assert.rejects(db.transaction(async tx=>{
          await tx.exec('set local role '+role)
          await tx.exec(statement+' class_archive_internal.annotations'+(statement==='insert into'?' default values':''))
        }),/permission denied/)
      }
    }
    for (const token of ['', '0'.repeat(64)]) {
      await assert.rejects(read(null,token))
      await assert.rejects(submit(id,{},token))
    }
    assert.equal(await read(hidden),null)
    assert.equal(await read(hidden,admin),null)
    await assert.rejects(read(null,normal,true))
    await assert.rejects(submit(hidden))
    await assert.rejects(submit(hidden,{include_hidden:true}))
    await assert.rejects(submit(randomUUID()))
    for (const options of [{body:'  \n　'}, {body:'字'.repeat(2001)}, {signature:'nickname',nickname:'a\nb'},
      {signature:'person',person_id:randomUUID()}, {nickname:'forged'}, {status:'published'}])
      await assert.rejects(submit(id,options))
    const secret = await submit(hidden,{include_hidden:true},admin)
    await manage('approve',{id:secret})
    assert.equal((await read(hidden,admin,true)).length,1)
    assert.equal((await read())[hidden],undefined)
    assert.equal(await read(hidden),null)
    const key = {request_id:randomUUID()}
    const retries = await Promise.all(Array.from({length:8},()=>submit(id,key)))
    assert.equal(new Set(retries).size,1)
    const first = retries[0]
    await assert.rejects(submit(id,{...key,body:'changed'}))
    const second = await submit(id,{signature:'person',person_id:person},admin)
    const third = await submit(id,{signature:'nickname',nickname:'同窗'})
    const rejected = await submit(message)
    const auxiliary = await submit(supplement)
    assert.equal((await read())[id],0)
    assert.deepEqual(await read(id),[])
    assert.equal((await manage('list',{status:'pending'})).length,5)
    await manage('reject',{id:rejected})
    await assert.rejects(manage('approve',{id:rejected}))
    await manage('approve',{id:auxiliary})
    assert.deepEqual(await read(message),[])
    assert.equal((await read(supplement))[0].byline,'佚名')
    await manage('approve',{id:first,body:'校正',signature:'nickname',nickname:'笔名'})
    await manage('approve',{id:second})
    await manage('approve',{id:third})
    const [review] = await manage('show',{id:first})
    assert.equal(review.original.body,'第一行\n第二行')
    assert.equal(review.original.byline,'佚名')
    assert.equal(review.record.content,'合成原文')
    assert.equal(review.history.length,1)
    const notes = await read(id)
    assert.deepEqual(notes.map(n=>n.byline),['笔名','测试人物','同窗'])
    assert.deepEqual(Object.keys(notes[0]).sort(),['body','byline','id','published_at'])
    assert.equal((await read())[id],3)
    await manage('withdraw',{id:first})
    assert.deepEqual(await read(id),notes.slice(1))
    assert.equal((await read())[id],2)
    assert.deepEqual(await scalar("(select row_to_json(v) from class_data_version v)"),initialVersion)
    await submit(message)
    await assert.rejects(submit(message),/Submission limit/)
    await db.exec(`update class_page_messages set archive_id='${id}'`)
    assert.equal(await read(id),null)
    await assert.rejects(submit(id))
    await db.exec(`update class_page_messages set archive_id='${message}'`)
    const original = await scalar("(select to_jsonb(t) from class_records t where file_name='one.json')")
    const patch = (before,after) => scalar('apply_class_archive_patch_v2(gen_random_uuid(),$1)',[
      JSON.stringify([{table:'class_records',key:'one.json',before,after}])])
    const renamed = {...original,record_date:'2032',title:'改名',within_day_order:10}
    await patch(original,renamed)
    assert.deepEqual(await read(id),notes.slice(1))
    await patch(renamed,original)
    await db.exec("update class_records set file_name='renamed.json',hidden=true where file_name='one.json'")
    assert.equal(await read(id),null)
    assert.deepEqual(await read(id,admin,true),notes.slice(1))
    await db.exec("delete from class_records where file_name='renamed.json'")
    assert.equal(await read(id,admin,true),null)
    const backup = await manage('export')
    assert.equal(backup.length,7)
    await db.exec('delete from class_archive_internal.annotations')
    assert.equal((await manage('restore',{rows:backup})).restored,7)
    assert.deepEqual(await manage('export'),backup)
    await assert.rejects(manage('restore',{rows:[{...backup[0],body:'conflict'}]}))
    for (const [token,change] of [[normal,"expires_at=now()-interval '1 minute'"],[admin,'revoked_at=now()']]) {
      await db.query('update invite_access_sessions set '+change+' where token_hash=hash_invite_secret($1)',[token])
      await assert.rejects(read(null,token))
      await assert.rejects(submit(message,{},token))
    }
    await db.exec(await readFile('supabase/rollbacks/20261226034302_collective_annotations.down.sql','utf8'))
    assert.deepEqual(await manage('export'),backup)
    await assert.rejects(read(),/permission denied/)
    console.log('Annotation sessions, targets, moderation, retries, publication isolation and restore passed.')
  } finally { await db.close() }
}
