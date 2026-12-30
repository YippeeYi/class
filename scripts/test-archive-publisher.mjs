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
const run = (script, args, expected = 0, reviewed = '') => {
  const result = spawnSync(process.execPath, ['--import', preload, script, ...args], {
    cwd: temp,
    encoding: 'utf8',
    env: { ...process.env, CLASS_REVIEWED_PLAN:reviewed, SUPABASE_URL: 'https://archive-fixture.invalid', SUPABASE_SERVICE_ROLE_KEY: 'fixture', CLASS_RECORD_BUCKET: 'classrecord-private' },
  })
  assert.equal(result.status, expected, result.stderr || result.stdout)
  return expected ? result.stderr : result.stdout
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
      if (endpoint === '/rest/v1/rpc/publish_exam_archive') {
        const {action,operation_id,changes} = JSON.parse(request.body)
        if (action==='prepare') return send({expected:'fixture',input:null})
        if (action==='validate') return send({pending:false})
        assert.equal(action,'apply')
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
        return state.loseResponse ? new Response(null, {status:503}) : send({journal:state.receipts[operation_id],pending:false})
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
    definitions: definition, paths: Object.fromEntries(['get_class_paper_members','apply_class_archive_patch_v2','publish_exam_archive','get_class_archive_write_contract'].map(rpc => ['/rpc/'+rpc, {post:{}}])),
  } }
  put(stateFile, fixture)
  const review=JSON.parse(run(admin,['publish','--json']))
  assert.match(review.fingerprint,/^[a-f0-9]{64}$/)
  assert.match(run(admin,['publish','--confirm-publish'],1,'wrong'),/Console review expired/)
  assert.equal(fs.existsSync(snapshots),false)
  assert.deepEqual(readJson(stateFile), fixture)
  run(admin, ['publish','--confirm-publish'], 1,review.fingerprint)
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

  const draftDir = path.join(root,'metadata')
  const drafts = () => run(editor,['record','drafts'])
  const attempt = (args, edit, expected = 1) => {
    fs.writeFileSync(script, `#!/usr/bin/env node
      const fs = require('node:fs'), file = process.argv[2]
      const text = fs.readFileSync(file,'utf8')
      ${edit}
    `, {mode:0o700})
    return run(editor,['record',...args,'--editor',script],expected)
  }
  const draftFrom = output => {
    const name = output.match(/record resume (\.edit-[a-zA-Z0-9]{6})/)?.[1]
    assert.ok(name && drafts().includes(name))
    return name
  }
  assert.match(drafts(),/没有待恢复/)
  attempt(['new'],'process.exit(1)')
  assert.match(drafts(),/没有待恢复/, 'an untouched editor cancellation creates no recovery copy')
  const broken = attempt(['new'],`
    const row = JSON.parse(text)
    row.record_date = '2052-02-29'
    row.content = '合成草稿保密段落'
    fs.writeFileSync(file,JSON.stringify(row).replace('合成草稿保密段落','合成草稿保密段落" invalid'))
  `)
  assert.match(broken,/JSON 格式/)
  assert.doesNotMatch(broken,/合成草稿/)
  const name = draftFrom(broken)
  const folder = path.join(draftDir,name)
  const draftId = readJson(path.join(folder,'base.json')).id
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(folder).mode & 0o077,0)
    for (const file of ['record.json','base.json']) assert.equal(fs.statSync(path.join(folder,file)).mode & 0o077,0)
  }
  assert.doesNotMatch(drafts(),/合成草稿/)
  assert.ok(!drafts().includes(draftId))
  assert.equal(run(editor,['find','合成草稿']), '')
  const compiled = await compileArchive(root)
  assert.ok(!compiled.tables.get('class_records').rows.some(row=>row.archive_id===draftId))
  assert.ok(![...compiled.files.keys()].some(file=>file.includes(name)))
  run(editor,['references','check'])
  assert.equal(draftFrom(attempt(['resume',name],'fs.writeFileSync(file,""); process.exit(1)')),name)
  const extra = addEntry('--date','2052-02-29')
  const repaired = readJson(attempt(['resume',name],`fs.writeFileSync(file,text.replace('" invalid',''))`,0).trim())
  assert.equal(repaired.id,draftId)
  assert.equal(repaired.content,'合成草稿保密段落')
  assert.equal(repaired.within_day_order,extra.within_day_order+1)
  assert.ok(!fs.existsSync(folder))
  run(editor,['record','resume',name,'--editor',script],1)
  run(editor,['record','resume','../legacy','--editor',script],1)
  const collision = draftFrom(attempt(['new','--date','2052-02-29','--order','4'],`
    const row = JSON.parse(text)
    row.content = '合成序号校验'
    fs.writeFileSync(file,JSON.stringify(row))
  `))
  assert.match(attempt(['resume',collision],''),/已使用此编排序号/)
  const fixed = readJson(attempt(['resume',collision],`
    const row = JSON.parse(text)
    row.within_day_order = 9
    fs.writeFileSync(file,JSON.stringify(row))
  `,0).trim())
  assert.equal(fixed.within_day_order,9)
  const beforeEdit = fs.readFileSync(recordFile,'utf8')
  const failedEdit = draftFrom(attempt(['edit',key],`
    const row = JSON.parse(text)
    row.content = '编辑器中断后保留的更改'
    fs.writeFileSync(file,JSON.stringify(row))
    process.exit(1)
  `))
  assert.equal(fs.readFileSync(recordFile,'utf8'),beforeEdit)
  const compare = path.join(draftDir,failedEdit,'comparison.txt')
  fs.writeFileSync(compare,'local notes')
  const concurrent = {...readJson(recordFile),title:'另一份在先保存的修改'}
  put(recordFile,concurrent)
  assert.match(attempt(['resume',failedEdit],''),/原记录已变化/)
  assert.deepEqual(readJson(recordFile),concurrent)
  assert.ok(drafts().includes(failedEdit))
  fs.writeFileSync(recordFile,beforeEdit)
  assert.equal(attempt(['resume',failedEdit],'',0).trim(),recordFile)
  assert.equal(fs.readFileSync(compare,'utf8'),'local notes')
  assert.equal(readJson(recordFile).content,'编辑器中断后保留的更改')
  assert.equal(readJson(recordFile).id,key)
  assert.match(drafts(),/没有待恢复/)
  run(editor,['references','check'])

  const namesake = randomUUID()
  put(path.join(root,'content/people',person+'.json'),{ id:person, name:'同名测试', alias:'小明同学', aliases:['阿明同学'] })
  put(path.join(root,'content/people',namesake+'.json'),{id:namesake,name:'同名测试',aliases:['另一位同学']})
  put(path.join(root,'metadata/legacy/aliases.json'),[
    {kind:'people',id:person,alias:'fixture-editor',file:'fixture-editor.json'},
    {kind:'records',id:key,alias:'R996',file:'2050-02-01-01.json'},
  ])
  fs.writeFileSync(textFile,'[[person:fixture-editor|这位同学]]')
  const participant = addEntry()
  fs.writeFileSync(textFile,'[[author:'+person+'|共同记录]]')
  const contributor = addEntry()
  fs.writeFileSync(textFile,'同名者写的正文')
  const different = addEntry('--author',namesake)
  for (const query of [person,'fixture-editor','小明同学','阿明同学']) {
    const matches = run(editor,['find',query])
    for (const id of [person,precise.id,participant.id,contributor.id]) assert.ok(matches.includes(id))
    assert.ok(!matches.includes(namesake) && !matches.includes(different.id))
  }
  assert.equal(run(editor,['find','R996']),'')
  assert.equal(run(editor,['find','2050-02-01-01']),'')
  run(editor,['references','check'])

  console.log('Archive publishing passed: editor, private draft recovery, linked people, no-write plan, immutable uploads, lost response, safe resume, SHA-256 backup and targeted rollback.')
} finally {
  fs.rmSync(temp, { recursive: true, force: true })
}
