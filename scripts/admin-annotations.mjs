import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { uuidPattern } from './archive-model.mjs'

const digest = rows => createHash('sha256').update(JSON.stringify(rows)).digest('hex')

export async function runAnnotations(request, [action, ...args], root, url) {
  const flags = {
    list: ['status'], show: ['id'], approve: ['id', 'body-file', 'nickname', 'person', 'anonymous', 'confirm-approve'],
    reject: ['id', 'confirm-reject'], withdraw: ['id', 'confirm-withdraw'],
    export: [], restore: ['snapshot', 'confirm-restore'],
  }
  if (!Object.hasOwn(flags, action)) throw Error('Use annotations list, show, approve, reject, withdraw, export or restore.')
  const { values } = parseArgs({ args, options: Object.fromEntries(flags[action].map(key =>
    [key, { type: key.startsWith('confirm-') || key === 'anonymous' ? 'boolean' : 'string' }])) })
  const options = {}
  if (flags[action].includes('id')) {
    if (!uuidPattern.test(values.id)) throw Error('Expected --id UUID.')
    options.id = values.id
  }
  if (flags[action].includes('confirm-' + action) && !values['confirm-' + action])
    throw Error('Review the submission or snapshot first, then pass --confirm-' + action)
  if (action === 'list') {
    options.status = values.status ?? 'pending'
    if (!['pending','published','rejected','withdrawn'].includes(options.status)) throw Error('Invalid status.')
  }
  if (action === 'approve') {
    if (values['body-file']) options.body = await readFile(values['body-file'], 'utf8')
    const choices = ['person','nickname','anonymous'].filter(key => key in values)
    if (choices.length > 1) throw Error('Choose only one signature.')
    if (choices.length) options.signature = choices[0]
    if ('nickname' in values) options.nickname = values.nickname
    if ('person' in values) {
      if (!uuidPattern.test(values.person)) throw Error('Expected --person UUID.')
      options.person_id = values.person
    }
  }
  const dir = path.join(root, 'private-exports', 'annotations')
  const project = new URL(url).origin
  if (action === 'restore') {
    if (!/^annotations-[0-9T-]+Z\.json$/.test(values.snapshot)) throw Error('Expected --snapshot backup filename.')
    const backup = JSON.parse(await readFile(path.join(dir, values.snapshot), 'utf8'))
    if (backup.version !== 1 || backup.project !== project || !Array.isArray(backup.rows) ||
        digest(backup.rows) !== backup.sha256) throw Error('Invalid snapshot or target project.')
    options.rows = backup.rows
  }
  const result = await manageAnnotations(request, action, options)
  if (action === 'export') {
    if (!Array.isArray(result)) throw Error('Incomplete export.')
    const file = 'annotations-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json'
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await writeFile(path.join(dir, file), JSON.stringify({ version: 1, project, sha256: digest(result), rows: result }),
      { flag: 'wx', mode: 0o600 })
    console.log(file)
    return
  }
  if (action === 'show' && !result.length) throw Error('Submission not found.')
  console.log(JSON.stringify(result, null, 2))
}

export function manageAnnotations(request, action, options) {
  return request('/rest/v1/rpc/manage_class_annotations', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, options }),
  })
}
