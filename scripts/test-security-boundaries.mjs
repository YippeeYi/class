import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { readFrontend, root } from './test-react-helpers.mjs'

const auth = await readFrontend('src/features/auth/auth-context.tsx')
const data = await readFrontend('src/services/data.ts')
const config = await readFrontend('src/services/supabase.ts')
const setupSql = await readFile(path.join(root, 'sql/setup.sql'), 'utf8')
const hiddenConsumers = await Promise.all(
  ['src/features/archive/archive-context.tsx', 'src/pages/search-page.tsx', 'src/pages/timeline-page.tsx', 'src/pages/quiz-page.tsx'].map(readFrontend),
)

assert.match(auth, /refresh_invite_access/, 'server-side access refresh is required')
assert.match(auth, /90 \* 24 \* 60 \* 60/, '90-day idle boundary is missing')
assert.match(auth, /365 \* 24 \* 60 \* 60/, '365-day absolute boundary is missing')
assert.match(data, /has_class_record_admin_access/, 'admin-only data must check server access')
assert.match(data, /loadRecordPages[\s\S]*persistent: false/, 'scan rows must remain memory-only and protected by administrator RLS')
assert.match(hiddenConsumers[0], /full \? loadRecords\(\{ hidden: true/, 'protected archive requests hidden rows only in full mode')
for (const source of hiddenConsumers.slice(1)) {
  assert.doesNotMatch(source, /loadRecords\(\{\s*hidden:\s*true/, 'hidden ordinary records must not enter archive, search, statistics, or quiz consumers')
}
for (const key of ['page-messages', 'archive-supplements']) {
  assert.ok(data.includes(`key: hidden ? '${key}:hidden' : '${key}'`))
}
assert.match(data, /persistent: !hidden[\s\S]*sessionTtl: hidden \? 0 : undefined/)
assert.match(
  setupSql,
  /class_record_pages_read[\s\S]*public\.has_class_record_access\(\) and public\.has_class_record_admin_access\(\)/,
  'all original written pages must be administrator-only at the table boundary',
)
assert.match(
  setupSql,
  /name ~ '\^images\/record-pages\/[\s\S]*public\.has_class_record_admin_access\(\)/,
  'all original written-page objects must be administrator-only in Storage',
)
assert.match(
  setupSql,
  /class_page_messages_read[\s\S]*using \(public\.has_class_record_access\(\) and \(not hidden or public\.has_class_record_admin_access\(\)\)\)/,
  'hidden auxiliary records must require administrator access',
)
assert.doesNotMatch(config, /service_role|SERVICE_ROLE/, 'service role material must never enter the frontend')
assert.match(setupSql, /values \('classrecord-private', 'classrecord-private', false\)/, 'new buckets remain private')
const permissionMigration = await readFile(path.join(root, 'supabase/migrations/20261207000000_archive_identity.sql'), 'utf8')
assert.match(permissionMigration, /as restrictive for select to anon, authenticated\s+using \(bucket_id is distinct from 'classrecord-private'\)/, 'invite and admin objects cannot be served or signed directly')
assert.match(permissionMigration, /revoke all on public.class_quotes from public,anon,authenticated/, 'the retired quote origin must be inaccessible')
console.log('React security boundary checks passed.')
