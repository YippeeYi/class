import assert from 'node:assert/strict'
import { readFrontend } from './test-react-helpers.mjs'

const data = await readFrontend('src/services/data.ts')
assert.doesNotMatch(data, /createSignedUrl|createSignedUrls/, 'private images must never mint Storage links')
assert.match(data, /return protectedMediaUrl\(objectPath\)/, 'private images must use the authorized worker')
assert.match(data, /normalizePrivatePath/, 'private paths must be normalized before requesting a handle')
assert.match(data, /segment === '\.\.'/, 'path traversal must be rejected')
assert.match(data, /images\/private\/meal-map\.png/, 'meal map must use the private object path')
console.log('React secure image checks passed.')
