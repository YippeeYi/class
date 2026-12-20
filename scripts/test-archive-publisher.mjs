import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { compileArchive, readJson } from './archive-model.mjs'

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'class-archive-publisher-'))
const root = path.join(temp, 'private-assets')
const put = (file, data) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(data))
}
const stateFile = path.join(temp, 'remote.json')
const preload = path.join(temp, 'mock.mjs')
const snapshots = path.join(temp, 'private-exports/publish-snapshots')
const admin = fileURLToPath(new URL('./admin.mjs', import.meta.url))
const editor = fileURLToPath(new URL('./archive-content.mjs', import.meta.url))
const run = (script, args, expected = 0) => {
  const result = spawnSync(process.execPath, ['--import', preload, script, ...args], {
    cwd: temp,
    encoding: 'utf8',
    env: { ...process.env, SUPABASE_URL: 'https://archive-fixture.invalid', SUPABASE_SERVICE_ROLE_KEY: 'fixture', CLASS_RECORD_BUCKET: 'classrecord-private' },
  })
  assert.equal(result.status, expected, result.stderr || result.stdout)
  return result.stdout
}

try {
  for (const group of ['records','people','materials','paper-pages','page-messages','page-supplements','media']) {
    fs.mkdirSync(path.join(root, 'content', group), { recursive: true })
  }
  put(path.join(root, 'metadata/legacy/aliases.json'), [])
  put(path.join(root, 'content/quiz/lamian.json'), [])
  put(path.join(root, 'content/credits-page.json'), { title: 'fixture', sections: [], thanks: [], originalImages: [] })
  const person = randomUUID()
  put(path.join(root, 'content/people', person + '.json'), { id: person, name: 'fixture' })
  fs.mkdirSync(path.join(root, 'media/attachments'), { recursive: true })
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/0YQAAAAASUVORK5CYII=', 'base64')
  const map = randomUUID()
  const mapPath = 'media/attachments/' + map + '.png'
  fs.writeFileSync(path.join(root, mapPath), png)
  put(path.join(root, 'content/media', map + '.json'), {
    id: map, path: mapPath, mime: 'image/png', purpose: 'map', access: 'invite',
    original_name: 'map.png', sha256: createHash('sha256').update(png).digest('hex'),
  })

  // A saved sender-side mock exercises the real command line without opening a socket.
  fs.writeFileSync(preload, `
    import assert from 'node:assert/strict'
    import fs from 'node:fs'
    const file = ${JSON.stringify(stateFile)}
    globalThis.fetch = async (value, request) => {
      const url = new URL(value)
      assert.equal(url.origin, 'https://archive-fixture.invalid')
      const state = JSON.parse(fs.readFileSync(file))
      const endpoint = url.pathname
      const send = value => Response.json(value)
      if (endpoint === '/rest/v1/') return send(state.schema)
      if (endpoint === '/rest/v1/rpc/get_class_archive_write_contract') return send({
        version:2,date_type:'text',file_name_unique:true,uuid_unique:true,dates_checked:true,legacy_writes_blocked:true,reader_ready:true
      })
      if (endpoint === '/storage/v1/object/list/classrecord-private') {
        const { prefix } = JSON.parse(request.body)
        const list = new Map()
        for (const key of Object.keys(state.objects)) {
          if (!key.startsWith(prefix ? prefix+'/' : '')) continue
          const [name, ...tail] = key.slice(prefix ? prefix.length+1 : 0).split('/')
          list.set(name, {name, metadata: tail.length ? null : {}})
        }
        return send([...list.values()])
      }
      if (endpoint.startsWith('/storage/v1/object/classrecord-private/')) {
        const key = decodeURIComponent(endpoint.slice('/storage/v1/object/classrecord-private/'.length))
        if (request.method !== 'POST') return state.objects[key]
          ? new Response(Buffer.from(state.objects[key], 'base64'), {headers:{'content-type':
              state.types?.[key] || (key.endsWith('.txt') ? 'application/json' : 'image/png')}}) : new Response(null, {status:404})
        assert.equal(request.headers['x-upsert'], 'false')
        if (state.objects[key]) return new Response(null, {status:409})
        state.objects[key] = request.body.toString('base64')
        fs.writeFileSync(file, JSON.stringify(state))
        return send({})
      }
      if (endpoint === '/rest/v1/rpc/apply_class_archive_patch_v2') {
        const {operation_id,changes} = JSON.parse(request.body)
        if (!state.receipts[operation_id]) {
          for (const change of changes) {
            const table = state.rows[change.table] ??= {}
            assert.deepEqual(table[change.key] ?? null, change.before)
            if (change.after) table[change.key] = change.after
            else delete table[change.key]
          }
          state.receipts[operation_id] = changes
          fs.writeFileSync(file, JSON.stringify(state))
        }
        return state.loseResponse ? new Response(null, {status:503}) : send(state.receipts[operation_id])
      }
      return send(Object.values(state.rows[endpoint.split('/').at(-1)] || {}))
    }
  `)
  const body = path.join(temp, 'body.txt')
  fs.writeFileSync(body, '测试 [[quote:fixture|原话 [[person:' + person + '|人物]]]]')
  const recordFile = run(editor, ['record','new','--body',body,'--date','2050-02','--written','2050','--title','fixture']).trim()
  const key = readJson(recordFile).id
  run(editor, ['record','hide', key])
  assert.ok(readJson(recordFile).hidden)
  assert.ok(!readJson(recordFile).content.includes('[[quote:'))
  assert.ok(readJson(recordFile).content.includes('[[person:'))
  run(editor, ['record','unhide', key])
  assert.equal(readJson(recordFile).id, key)
  assert.equal(readJson(recordFile).record_date, '2050-02')
  assert.equal(readJson(recordFile).written_date, '2050')
  assert.ok(run(editor, ['find', 'fixture']).includes(key))
  run(editor, ['media','import',path.join(root,mapPath),'--hidden'])
  run(editor, ['references','check'])

  const { tables } = await compileArchive(root)
  const definition = Object.fromEntries([...tables].map(([name, plan]) => [name, {
    properties: Object.fromEntries(Object.keys(plan.rows[0] || {}).map(k => [k, {}])),
  }]))
  for (const column of ['id','content_key','question_group','question_type','prompt','choices','answer','explanation','image_path','sort_order','raw']) {
    definition.class_quiz_questions.properties[column] = {}
  }
  definition.class_private_assets.properties.updated_at = {}
  definition.class_records.properties.record_date = {format:'text'}
  definition.class_records.properties.annotation = {}
  const oldObject = 'data/attachments/retired.png'
  const fixture = { rows: {}, objects: { [oldObject]: png.toString('base64') }, receipts: {}, loseResponse: true, schema: {
    definitions: definition, paths: Object.fromEntries(['get_class_paper_members','apply_class_archive_patch_v2','get_class_archive_write_contract'].map(rpc => ['/rpc/'+rpc, {post:{}}])),
  } }
  put(stateFile, fixture)
  run(admin, ['publish'])
  assert.deepEqual(readJson(stateFile), fixture)
  run(admin, ['publish','--confirm-publish'], 1)
  const [snapshot] = fs.readdirSync(snapshots)
  const after = readJson(stateFile)
  assert.equal(Object.keys(after.receipts).length, 1, 'the committed publication response was lost')
  after.loseResponse = false
  after.rows.class_records['later.json'] = { file_name: 'later.json', content: 'later' }
  put(stateFile, after)
  run(admin, ['resume','--snapshot',snapshot,'--confirm-resume'])
  assert.equal(Object.keys(readJson(stateFile).receipts).length, 1)
  const original = path.join(snapshots,snapshot,'storage',oldObject)
  fs.writeFileSync(original, 'bad backup')
  run(admin, ['rollback','--snapshot',snapshot,'--confirm-rollback'], 1)
  assert.deepEqual(readJson(stateFile), after)
  fs.writeFileSync(original, png)
  run(admin, ['rollback','--snapshot',snapshot,'--confirm-rollback'])
  assert.deepEqual(readJson(stateFile).rows.class_records, after.rows.class_records, 'content rollback retains legitimate new records')
  assert.deepEqual(readJson(stateFile).objects, after.objects, 'rollback leaves immutable files and unrelated objects intact')
  const beforeMediaExercise = readJson(stateFile)
  delete beforeMediaExercise.rows.class_records['later.json']
  put(stateFile,beforeMediaExercise)
  const originalMedia = readJson(path.join(root,'content/media',map+'.json'))
  const oldPath = `images/private/${map}-${originalMedia.sha256.slice(0,16)}.png`
  const modified = Buffer.concat([png,Buffer.from('fixture new bytes')])
  fs.writeFileSync(path.join(root,mapPath),modified)
  put(path.join(root,'content/media',map+'.json'),{...originalMedia,sha256:createHash('sha256').update(modified).digest('hex')})
  const savedSnapshots = new Set(fs.readdirSync(snapshots))
  run(admin,['publish'])
  run(admin,['publish','--confirm-publish'])
  const deltaSnapshot = fs.readdirSync(snapshots).find(name=>!savedSnapshots.has(name))
  const published = readJson(stateFile)
  const wrongBytes = structuredClone(published)
  wrongBytes.objects[oldPath] = Buffer.from('remote corruption').toString('base64')
  put(stateFile,wrongBytes)
  run(admin,['rollback','--snapshot',deltaSnapshot,'--confirm-rollback'],1)
  assert.deepEqual(readJson(stateFile),wrongBytes)
  const wrongMime = structuredClone(published)
  wrongMime.types = {[oldPath]:'application/json'}
  put(stateFile,wrongMime)
  run(admin,['rollback','--snapshot',deltaSnapshot,'--confirm-rollback'],1)
  assert.deepEqual(readJson(stateFile),wrongMime)
  const missing = structuredClone(published)
  delete missing.objects[oldPath]
  put(stateFile,missing)
  run(admin,['rollback','--snapshot',deltaSnapshot,'--confirm-rollback'])
  assert.equal(readJson(stateFile).objects[oldPath],png.toString('base64'))
  assert.equal(readJson(stateFile).rows.class_archive_media[map].object_name,oldPath)
  const stateWithServerFields = readJson(stateFile)
  const fileKey = key + '.json'
  stateWithServerFields.rows.class_records[fileKey].annotation = 'server annotation'
  stateWithServerFields.rows.class_records[fileKey].raw = {hidden:false,annotation:'server annotation',extras:{kept:true}}
  put(stateFile,stateWithServerFields)
  run(admin,['publish'])
  assert.deepEqual(readJson(stateFile),stateWithServerFields,'a dry run must never overwrite server fields')
  run(admin,['publish','--confirm-publish'])
  const afterOmission = readJson(stateFile)
  assert.equal(afterOmission.rows.class_records[fileKey].annotation,'server annotation')
  assert.equal(afterOmission.rows.class_records[fileKey].raw.annotation,'server annotation')
  const editedRecord = readJson(recordFile)
  put(recordFile,{...editedRecord,annotation:null})
  run(admin,['publish'])
  run(admin,['publish','--confirm-publish'],1)
  assert.deepEqual(readJson(stateFile),afterOmission,'explicit clearing needs field approval')
  run(admin,['publish','--confirm-publish','--confirm-field-overwrites'])
  const cleared = readJson(stateFile).rows.class_records[fileKey]
  assert.equal(cleared.annotation,null)
  assert.equal(cleared.raw.annotation,null)
  assert.deepEqual(cleared.raw.extras,{kept:true})

  const textFile = path.join(temp, 'continuation.txt')
  fs.writeFileSync(textFile, `合成正文 [[record:${key}|前文]]`)
  const addEntry = (...args) => readJson(run(editor, ['record','new','--body',textFile,...args]).trim())
  const undated = addEntry('--written','2051-02-03','--note','合成出处')
  assert.equal(undated.record_date, null)
  assert.equal(undated.chapter, 'continuation')
  assert.equal(undated.source_kind, 'digital')
  assert.ok(run(editor, ['find','日期待考']).includes(undated.id))
  assert.ok(run(editor, ['find','合成出处']).includes(undated.id))
  const precise = addEntry('--date','2052-02-29','--time','09:30','--author',person,'--order','4')
  assert.equal(precise.time, '09:30')
  const script = path.join(temp,'record-editor')
  fs.writeFileSync(script, `#!/usr/bin/env node
    const fs = require('node:fs')
    const file = process.argv[2], draft = JSON.parse(fs.readFileSync(file))
    draft.record_date = '2052-02-29'
    draft.content = '从编辑器保存的本地条目'
    fs.writeFileSync(file,JSON.stringify(draft))
  `, { mode: 0o700 })
  const saved = readJson(run(editor,['record','new','--editor',script]).trim())
  assert.equal(saved.within_day_order, 5, 'editor changes to the event date must use the final date for ordering')
  run(editor,['record','new','--body',textFile,'--date','2052-02-29','--order','4'],1)
  run(editor,['record','new','--body',textFile,'--date','2051-02-29'],1)
  assert.equal(addEntry('--date','2053','--hidden').hidden,true)
  assert.equal(addEntry('--chapter','main','--date','2019-05').chapter,'main')
  run(editor,['references','check'])

  console.log('Archive publishing passed: editor, no-write plan, immutable uploads, lost response, safe resume, SHA-256 backup and targeted rollback.')
} finally {
  fs.rmSync(temp, { recursive: true, force: true })
}
