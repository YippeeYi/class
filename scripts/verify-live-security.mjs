#!/usr/bin/env node

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const configSource = await readFile(new URL('frontend/src/services/supabase.ts', root), 'utf8');
const url = (process.env.VITE_SUPABASE_URL || configSource.match(/FALLBACK_URL\s*=\s*["']([^"']+)["']/)?.[1])?.replace(/\/$/, '');
const anonKey = process.env.VITE_SUPABASE_ANON_KEY || configSource.match(/FALLBACK_ANON_KEY\s*=\s*\n?\s*["']([^"']+)["']/)?.[1];
const bucket = configSource.match(/bucket:\s*["']([^"']+)["']/)?.[1] || 'classrecord-private';
const assetArgument = process.argv.find((value) => value.startsWith('--asset='));
const knownAsset = assetArgument?.slice('--asset='.length) || 'data/attachments/qb.jpg';
const protectedArgument = process.argv.find(value => value.startsWith('--protected-asset='));
const accessToken = String(process.env.CLASS_RECORD_ACCESS_TOKEN || '').trim();
const invalidToken = '0'.repeat(64);

assert.ok(url && anonKey, 'Unable to read Supabase URL/anon key from frontend/src/services/supabase.ts');
assert.ok(!knownAsset.includes('..') && !knownAsset.startsWith('/'), 'Invalid --asset path');

const headers = {
    apikey: anonKey,
    Authorization: `Bearer ${anonKey}`
};

const request = (path, options = {}, token = '') => fetch(`${url}${path}`, {
    ...options,
    headers: {
        ...headers,
        ...(token ? { 'x-class-record-access': token } : {}),
        ...(options.headers || {})
    }
});

const cacheBuster = () => `cb=${Date.now()}-${Math.random().toString(16).slice(2)}`;

const authenticatedObjectPath = (assetPath) => (
    `/storage/v1/object/authenticated/${encodeURIComponent(bucket)}/${assetPath.split('/').map(encodeURIComponent).join('/')}`
);

const authenticatedObjectRequest = (assetPath, token = '') => request(
    `${authenticatedObjectPath(assetPath)}?${cacheBuster()}`,
    {
        cache: 'no-store',
        headers: {
            'Cache-Control': 'no-store, no-cache, max-age=0',
            Pragma: 'no-cache'
        }
    },
    token
);

const signObject = async (token, expiresIn, assetPath = knownAsset) => {
    const encodedPath = assetPath.split('/').map(encodeURIComponent).join('/');
    const response = await request(`/storage/v1/object/sign/${encodeURIComponent(bucket)}/${encodedPath}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expiresIn })
    }, token);
    const body = await response.json().catch(() => ({}));
    return { response, signedUrl: body?.signedURL || body?.signedUrl || '' };
};

const resolveSignedTarget = (signedUrl) => {
    if (/^https?:\/\//i.test(signedUrl)) return signedUrl;
    const normalizedPath = signedUrl.startsWith('/storage/v1/')
        ? signedUrl
        : signedUrl.startsWith('/object/')
            ? `/storage/v1${signedUrl}`
            : `/storage/v1/${signedUrl.replace(/^\/+/, '')}`;
    return new URL(normalizedPath, url).href;
};

const listResponse = await request(`/storage/v1/object/list/${encodeURIComponent(bucket)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prefix: '', limit: 100, offset: 0 })
});
if (listResponse.ok) {
    const listed = await listResponse.json();
    assert.deepEqual(listed, [], 'FAIL: unauthenticated anon request can list private Storage objects');
}

if (assetArgument) {
    const downloadResponse = await authenticatedObjectRequest(knownAsset);
    assert.equal(downloadResponse.ok, false, `FAIL: unauthenticated anon can download the explicitly supplied private object (HTTP ${downloadResponse.status})`);

    const unauthorizedSign = await signObject('', 60, knownAsset);
    assert.ok(!unauthorizedSign.response.ok || !unauthorizedSign.signedUrl, 'FAIL: unauthenticated anon can sign the explicitly supplied private object');
}

const contentTables = [
    'class_archive_records',
    'class_people',
    'class_record_pages',
    'class_page_messages',
    'class_archive_supplements',
    'class_materials',
    'class_quiz_questions',
    'class_credits_page'
];

for (const table of contentTables) {
    const response = await request(`/rest/v1/${table}?select=*&limit=1`, {
        headers: { Accept: 'application/json' }
    });
    if (!response.ok) continue;
    const rows = await response.json();
    assert.deepEqual(rows, [], `FAIL: unauthenticated anon request can read ${table}`);
}

for (const token of ['', invalidToken]) {
    const response = await request('/rest/v1/rpc/get_class_archive_complete_order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}'
    }, token);
    assert.equal(response.ok, true, 'Record ordering RPC is missing or unavailable; apply the current database migration before release');
    const rows = await response.json();
    assert.equal(Array.isArray(rows) && rows.length === 0, true, 'Unauthenticated or fabricated tokens must not obtain record ordering data');
}
const retiredOrder = await request('/rest/v1/rpc/get_class_record_order', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"include_hidden":true}'
});
assert.ok(!retiredOrder.ok, 'The old physical ordering API must be unavailable to anonymous readers');

const invalidAccessResponse = await request('/rest/v1/rpc/has_class_record_access', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}'
}, invalidToken);
assert.equal(invalidAccessResponse.ok, true, 'invalid-token access RPC failed unexpectedly');
assert.equal(await invalidAccessResponse.json(), false, 'FAIL: a fabricated localStorage token obtained access');

const invalidRecordResponse = await request('/rest/v1/class_archive_records?select=archive_id&limit=1', {
    headers: { Accept: 'application/json' }
}, invalidToken);
if (invalidRecordResponse.ok) {
    assert.deepEqual(await invalidRecordResponse.json(), [], 'FAIL: a fabricated bearer token can read records');
}

console.log(`PASS: unauthenticated and fabricated-token requests cannot list Storage or read protected tables; object download/sign is confirmed below with a real asset when a valid token is supplied.`);

if (accessToken) {
    assert.equal(accessToken.length, 64, 'CLASS_RECORD_ACCESS_TOKEN must be the 64-character browser access token');
    const accessResponse = await request('/rest/v1/rpc/has_class_record_access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}'
    }, accessToken);
    assert.equal(accessResponse.ok, true, 'authorized access RPC failed');
    assert.equal(await accessResponse.json(), true, 'provided access token is expired or revoked');

    const adminResponse = await request('/rest/v1/rpc/has_class_record_admin_access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}'
    }, accessToken);
    assert.equal(adminResponse.ok, true, 'administrator access RPC failed');
    const isAdmin = await adminResponse.json();

    for (const table of ['class_archive_records', 'class_page_messages', 'class_archive_supplements']) {
        const response = await request(`/rest/v1/${table}?select=hidden&hidden=eq.true`, {}, accessToken);
        assert.equal(response.ok, true, `Hidden permission query failed for ${table}`);
        const rows = await response.json();
        assert.equal(Array.isArray(rows), true);
        if (!isAdmin) assert.equal(rows.length, 0, `Normal token can read hidden rows from ${table}`);
    }

    const recordResponse = await request('/rest/v1/class_archive_records?select=archive_id&limit=1', {
        headers: { Accept: 'application/json' }
    }, accessToken);
    assert.equal(recordResponse.ok, true, 'authorized token could not query ordinary records');

    for (const table of ['class_records', 'class_page_supplements']) {
        const physical = await request(`/rest/v1/${table}?select=file_name&limit=1`, {}, accessToken);
        assert.ok(!physical.ok, `The reader must not query the physical keys of ${table}`);
    }
    const retired = await request('/rest/v1/class_quotes?select=content&limit=1', {}, accessToken);
    assert.ok(!retired.ok, 'The retired quote store must deny direct access');

    const writtenPageResponse = await request('/rest/v1/class_record_pages?select=page&limit=1', {
        headers: { Accept: 'application/json' }
    }, accessToken);
    assert.equal(writtenPageResponse.ok, true, 'written-page permission query failed');
    const writtenPageRows = await writtenPageResponse.json();
    if (isAdmin) assert.ok(writtenPageRows.length > 0, 'admin token could not read written-page metadata');
    else assert.deepEqual(writtenPageRows, [], 'normal token can read administrator-only written-page metadata');

    const aliasLookup = await request('/rest/v1/rpc/get_class_media_location', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ wanted: knownAsset })
    }, accessToken);
    assert.ok(aliasLookup.ok, 'Media directory lookup failed');
    const selectedAsset = (await aliasLookup.json()) || knownAsset;
    const selectedAssetNeedsAdmin = selectedAsset.startsWith('images/record-pages/') || selectedAsset.startsWith('hidden/') || selectedAsset.startsWith('images/quiz/');
    const selectedAssetAllowed = !selectedAssetNeedsAdmin;
    const realUnauthorizedDownload = await authenticatedObjectRequest(selectedAsset);
    assert.equal(
        realUnauthorizedDownload.ok,
        false,
        `FAIL: unauthenticated anon can download a confirmed existing ordinary asset (HTTP ${realUnauthorizedDownload.status})`
    );

    const directDownload = await authenticatedObjectRequest(selectedAsset, accessToken);
    assert.equal(directDownload.ok, selectedAssetAllowed, `${isAdmin ? 'admin' : 'normal'} token received an incorrect direct-download decision for ${selectedAsset} (HTTP ${directDownload.status})`);

    const realUnauthorizedSign = await signObject('', 60, selectedAsset);
    assert.ok(!realUnauthorizedSign.response.ok || !realUnauthorizedSign.signedUrl, 'FAIL: unauthenticated anon can sign a confirmed existing ordinary asset');

    const authorizedSign = await signObject(accessToken, 5, selectedAsset);
    assert.equal(Boolean(authorizedSign.response.ok && authorizedSign.signedUrl), selectedAssetAllowed, `${isAdmin ? 'admin' : 'normal'} token received an incorrect signing decision for ${selectedAsset}`);
    if (selectedAssetAllowed) {
        const signedTarget = resolveSignedTarget(authorizedSign.signedUrl);
        const immediateDownload = await fetch(signedTarget, { redirect: 'follow', cache: 'no-store' });
        assert.equal(immediateDownload.ok, true, `newly signed URL did not download immediately (HTTP ${immediateDownload.status})`);
        await new Promise((resolve) => setTimeout(resolve, 6000));
        const expiredDownload = await fetch(signedTarget, { redirect: 'follow', cache: 'no-store' });
        assert.equal(expiredDownload.ok, false, `short-lived signed URL remained usable after expiry (HTTP ${expiredDownload.status})`);
    }

    const quizResponse = await request('/rest/v1/class_quiz_questions?select=id&limit=1', {
        headers: { Accept: 'application/json' }
    }, accessToken);
    assert.equal(quizResponse.ok, true, 'quiz permission query failed');
    const quizRows = await quizResponse.json();
    if (isAdmin) {
        assert.ok(Array.isArray(quizRows) && quizRows.length > 0, 'admin token could not read hidden quiz rows');
    } else {
        assert.deepEqual(quizRows, [], 'normal token can read admin-only hidden quiz rows');
    }

    if (protectedArgument) {
        const path = protectedArgument.slice('--protected-asset='.length);
        assert.ok(/^(hidden\/|images\/(quiz|record-pages)\/)/u.test(path), 'Supply a known registered administrator object');
        const signed = await signObject(accessToken, 5, path);
        assert.ok(!signed.response.ok || !signed.signedUrl, 'Sensitive media must not support direct signing');
        const endpoint = '/functions/v1/archive-media?asset=' + encodeURIComponent(path);
        const stream = await request(endpoint, { method: 'HEAD' }, accessToken);
        assert.equal(stream.ok, isAdmin, 'Sensitive media decision differs from the session role');
        assert.match(stream.headers.get('cache-control') || '', /no-store/u);
    }
    console.log(`PASS: authorized ${isAdmin ? 'admin' : 'normal'} token, Storage boundary, and signed URL expiry checks passed.`);
}
