#!/usr/bin/env node
/*
 * admin.mjs — the only formal local administration entry point.
 *
 * Migrates local secure content into Supabase.
 *
 * It imports structured rows by scanning:
 *   - private-assets/content/records/<UUID>.json
 *   - private-assets/content/people/*.json
 *   - private-assets/content/page-supplements/*.json
 *   - private-assets/content/materials/*.json
 *
 * Storage uploads are reference-driven. Binary assets come from imported row
 * references; source JSON is not uploaded.
 * Private source files stay in ignored directories.
 *
 * Cross-platform commands (configuration is loaded from the ignored .env file):
 *   npm run admin -- audit
 *   npm run content:plan
 *   npm run content:publish
 *   npm run admin -- invites generate --count 30 --expires-days 14
 *   npm run admin -- invites list
 *   npm run admin -- invites check --code CR-ABCD-EFGH-2345
 *   npm run admin -- sessions overview
 *   npm run admin -- attempts cleanup --confirm-cleanup
 *
 * Invite-code values are displayed only at generation time. List/check output
 * never includes invite-code hashes or access-session tokens.
 */

import { preparePublication } from './exam-bank.mjs';
import { promises as fs } from 'node:fs';
import path from 'node:path';

import {
    auditPublication,
    buildPublicationDiff,
    publicationSummary,
    safeSnapshotPath
} from './archive-governance.mjs';
import { compileArchive } from './archive-model.mjs';
import { createHash, randomUUID } from 'node:crypto';
process.umask(0o077);
import { privateAssetCacheControl, repairStorageCache } from './storage-cache.mjs';
import { runAnnotations } from './admin-annotations.mjs';
import { createAccessAdmin } from './admin-access.mjs';
import {
    createAdminRequest,
    loadAdminDotEnv,
    parseAdminArguments,
    printAdminUsage
} from './admin-runtime.mjs';

const root = process.cwd();

await loadAdminDotEnv(root);

const url = process.env.SUPABASE_URL;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const bucket = process.env.CLASS_RECORD_BUCKET || 'classrecord-private';
const {
    argv,
    command,
    commandArgs,
    confirmPublish,
    uploadConcurrency
} = parseAdminArguments(process.argv.slice(2));
const publicationTables = new Map();
const publicationTableKeys = new Map([
    ['class_archive_media', 'id'],
    ['class_records', 'file_name'],
    ['class_people', 'id'],
    ['class_record_pages', 'page'],
    ['class_page_messages', 'page'],
    ['class_page_supplements', 'file_name'],
    ['class_materials', 'id'],
    ['class_quiz_questions', 'id'],
    ['class_private_assets','asset_key'],
    ['class_credits_page', 'id']
]);
const storageUploadManifest = new Map();
const requiredDatabaseColumns = {
    class_quiz_questions: [
        'id', 'content_key', 'question_group', 'question_type', 'prompt',
        'choices', 'answer', 'explanation', 'image_path', 'sort_order', 'raw'
    ],
    class_private_assets: ['asset_key', 'width', 'height', 'updated_at']
};

if (command === 'help' || command === '--help' || command === '-h') {
    printAdminUsage();
    process.exit(0);
}

if (!['audit', 'publish', 'resume', 'rollback', 'invites', 'sessions', 'attempts', 'annotations', 'storage-cache'].includes(command)) {
    console.error(`Unknown command: ${command}`);
    printAdminUsage();
    process.exit(1);
}

if (command !== 'audit' && (!url || !serviceRoleKey)) {
    console.error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY.');
    process.exit(1);
}

const request = createAdminRequest({ url, serviceRoleKey });
const normalizeSlash = (value) => String(value || '').replace(/\\/g, '/');

const { createInvites, listInvites, checkInvite, runSessions, runAttempts } = createAccessAdmin({
    request,
    commandArgs,
    argv
});

const validateDatabaseSchema = async () => {
    const specification = await request('/rest/v1/', {
        headers: { Accept: 'application/openapi+json' }
    });
    const definitions = specification?.definitions || specification?.components?.schemas || {};
    const missing = [];
    for (const rpc of ['get_class_paper_members', 'apply_class_archive_patch_v2', 'publish_exam_archive', 'get_class_archive_write_contract']) {
        if (!specification?.paths?.[`/rpc/${rpc}`]?.post) missing.push(`${rpc} RPC`);
    }

    const required = new Map(
        Object.entries(requiredDatabaseColumns).map(([table, columns]) => [table, new Set(columns)])
    );
    for (const [table, plan] of publicationTables) {
        const columns = required.get(table) || new Set();
        for (const row of plan.rows) Object.keys(row).forEach((column) => columns.add(column));
        required.set(table, columns);
    }

    for (const [table, requiredColumns] of required) {
        const properties = definitions?.[table]?.properties || {};
        for (const column of requiredColumns) {
            if (!Object.prototype.hasOwnProperty.call(properties, column)) {
                missing.push(`${table}.${column}`);
            }
        }
    }

    if (definitions.class_records?.properties?.record_date?.format !== 'text') {
        missing.push('class_records.record_date must be text');
    }
    if (missing.length) {
        throw new Error(
            `Supabase schema is missing required release objects: ${missing.join(', ')}. `
            + 'Apply pending supabase/migrations and run sql/check.sql before retrying.'
        );
    }
    const contract = await request('/rest/v1/rpc/get_class_archive_write_contract');
    if (contract?.version !== 2 || contract.date_type !== 'text' ||
        !contract.file_name_unique || !contract.uuid_unique || !contract.dates_checked ||
        !contract.legacy_writes_blocked || !contract.reader_ready) {
        throw new Error('Target does not satisfy the archive v2 publication contract.');
    }
};

const encodeStoragePath = (value) => normalizeSlash(value)
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');

const downloadStorageObject = (remotePath, responseType = 'buffer') => request(
    `/storage/v1/object/${encodeURIComponent(bucket)}/${encodeStoragePath(remotePath)}`,
    { responseType, cache: 'no-store' }
);

const listStorageObjects = async (prefix = '') => {
    const rows = [];
    const pageSize = 1000;
    for (let offset = 0; ; offset += pageSize) {
        const pageRows = await request(`/storage/v1/object/list/${bucket}`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                prefix,
                limit: pageSize,
                offset,
                sortBy: {
                    column: 'name',
                    order: 'asc'
                }
            })
        }) || [];
        rows.push(...pageRows);
        if (pageRows.length < pageSize) break;
    }

    const output = [];

    for (const row of rows) {
        const name = prefix ? `${prefix}/${row.name}` : row.name;

        if (row.metadata === null) {
            output.push(...await listStorageObjects(name));
        } else {
            output.push(name);
        }
    }

    return output;
};

const buildPublication = async () => {
    publicationTables.clear();
    storageUploadManifest.clear();
    const compiled = await compileArchive(path.join(root,'private-assets'));
    for (const [table,plan] of compiled.tables) publicationTables.set(table,plan);
    for (const [key,file] of compiled.files) storageUploadManifest.set(key,file);
};
const validatePublicationAssets = async () => {
    const missingAssets = [];
    for (const item of storageUploadManifest.values()) {
        if (item.body) continue;
        const absoluteSource = path.resolve(root, item.localPath);
        const relativeSource = normalizeSlash(path.relative(root, absoluteSource));
        if (relativeSource.startsWith('../') || path.isAbsolute(relativeSource)) {
            throw new Error(`Storage source escaped the project root: ${item.localPath}`);
        }
        const info = await fs.stat(absoluteSource).catch(() => null);
        if (!info?.isFile()) missingAssets.push(item);
    }
    return { missingAssets };
};

const printGovernanceReport = (report, { json = false } = {}) => {
    if (json) {
        console.log(JSON.stringify(report, null, 2));
        return;
    }
    console.log(`Content audit: ${report.ok ? 'PASS' : 'FAIL'}; errors=${report.errors.length}; warnings=${report.warnings.length}.`);
    console.log(`Content inventory: ${Object.entries(report.summary).map(([key, value]) => `${key}=${value}`).join(', ')}.`);
    report.errors.forEach((issue) => console.error(`ERROR [${issue.code}] ${issue.message}`));
    report.warnings.forEach((issue) => console.warn(`WARN [${issue.code}] ${issue.message}`));
};

const runGovernanceAudit = async ({ json = false, print = true } = {}) => {
    await buildPublication();
    const assets = await validatePublicationAssets();
    const report = auditPublication({
        tables: publicationTables,
        storageAssets: storageUploadManifest,
        missingAssets: assets.missingAssets
    });
    if (print || !report.ok) printGovernanceReport(report, { json });
    if (!report.ok) throw new Error('Content audit failed. No remote data was changed.');
    return { ...assets, report };
};

const loadRemoteTable = async (table) => {
    const rows = [];
    for (let offset = 0; ; offset += 1000) {
        const page = await request(`/rest/v1/${table}?select=*&limit=1000&offset=${offset}`) || [];
        rows.push(...page);
        if (page.length < 1000) return rows;
    }
};

const loadRemotePublication = async () => {
    const tables = new Map();
    for (const table of publicationTableKeys.keys()) {
        tables.set(table, await loadRemoteTable(table));
    }
    const storage = await listStorageObjects();
    return { storage, tables };
};

const desiredStorageAssets = () => storageUploadManifest;

const compactPublicationChanges = (diff) => ({
    fields: diff.fields,
    database: Object.fromEntries(
        Object.entries(diff.database).map(([table, changes]) => [table, {
            added: changes.added,
            updated: changes.updated,
            removed: changes.removed
        }])
    ),
    storage: {
        added: diff.storage.added,
        existingUploadCount: diff.storage.replaced.length,
        removed: diff.storage.removed
    }
});

const printPublicationPlan = (diff, { audit = null, json = false, fingerprint } = {}) => {
    const summary = publicationSummary(diff);
    if (json) {
        console.log(JSON.stringify({ audit, summary, fingerprint, changes: compactPublicationChanges(diff) }, null, 2));
        return;
    }
    console.log('Publication plan:');
    for (const [table, counts] of Object.entries(summary.database)) {
        console.log(`  ${table}: add=${counts.added}, update=${counts.updated}, unchanged=${counts.unchanged}, remove=${counts.removed}`);
    }
    for (const [table, fields] of Object.entries(diff.fields || {})) {
        const counts = fields.reduce((totals, item) => {
            totals[item.change] = (totals[item.change] || 0) + 1;
            return totals;
        }, {});
        console.log(`  Fields (${table}): ${JSON.stringify(counts)}`);
    }
    console.log(`  Storage: add=${summary.storage.added}, upload-existing=${summary.storage.replaced}, remove=${summary.storage.removed}`);
};

const targetFingerprint = createHash('sha256').update(JSON.stringify([url, bucket])).digest('hex');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const mediaVersions = rows => new Map(rows.flatMap(media => [
    [media.object_name, { sha256: media.sha256, mime: media.mime }],
    ...(media.preview_name ? [[media.preview_name, { sha256: media.preview_sha256, mime: 'image/jpeg' }]] : [])
]));

const createPublicationSnapshot = async ({ diff = null, remote, reason = 'pre-publication' }) => {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const snapshotRoot = `private-exports/publish-snapshots/${stamp}-${randomUUID().slice(0, 8)}`;
    const databaseRoot = safeSnapshotPath(root, snapshotRoot, 'database');
    await fs.mkdir(databaseRoot, { recursive: true });
    const tableDigests = {};
    for (const [table, rows] of remote.tables) {
        const target = safeSnapshotPath(root, snapshotRoot, `database/${table}.json`);
        const payload = JSON.stringify(rows, null, 2) + '\n';
        await fs.writeFile(target, payload, 'utf8');
        tableDigests[table] = sha256(payload);
    }
    await fs.writeFile(
        safeSnapshotPath(root, snapshotRoot, 'database-sha256.json'),
        JSON.stringify(tableDigests, null, 2) + '\n',
        'utf8'
    );
    await fs.writeFile(
        safeSnapshotPath(root, snapshotRoot, 'storage-manifest.json'),
        `${JSON.stringify(remote.storage, null, 2)}\n`,
        'utf8'
    );
    const digests = {};
    let nextStorageIndex = 0;
    const snapshotStorageWorker = async () => {
        while (nextStorageIndex < remote.storage.length) {
            const remotePath = remote.storage[nextStorageIndex++];
            const target = safeSnapshotPath(root, snapshotRoot, `storage/${remotePath}`);
            await fs.mkdir(path.dirname(target), { recursive: true });
            const body = await downloadStorageObject(remotePath);
            await fs.writeFile(target, body);
            if (!(await fs.readFile(target)).equals(body)) throw new Error('Storage snapshot verification failed');
            digests[remotePath] = createHash('sha256').update(body).digest('hex');
        }
    };
    await Promise.all(
        Array.from(
            { length: Math.min(uploadConcurrency, Math.max(1, remote.storage.length)) },
            snapshotStorageWorker
        )
    );
    await fs.writeFile(safeSnapshotPath(root,snapshotRoot,'storage-sha256.json'),JSON.stringify(digests));
    await fs.writeFile(
        safeSnapshotPath(root, snapshotRoot, 'publication-plan.json'),
        `${JSON.stringify({
            formatVersion: 3,
            createdAt: new Date().toISOString(),
            reason,
            storageIncluded: true,
            targetFingerprint,
            summary: diff ? publicationSummary(diff) : null,
            diff
        }, null, 2)}\n`,
        'utf8'
    );
    console.log(`Created ${reason} snapshot (complete): ${snapshotRoot}; storage=${remote.storage.length}.`);
    return snapshotRoot;
};

const resolveRollbackSnapshot = (value) => {
    const snapshotsRoot = path.resolve(root, 'private-exports/publish-snapshots');
    const normalized = normalizeSlash(value);
    const candidate = normalized.includes('/')
        ? path.resolve(root, normalized)
        : path.resolve(snapshotsRoot, normalized);
    if (candidate === snapshotsRoot || !candidate.startsWith(`${snapshotsRoot}${path.sep}`)) {
        throw new Error('--snapshot must name one directory below private-exports/publish-snapshots.');
    }
    return {
        absolute: candidate,
        relative: normalizeSlash(path.relative(root, candidate))
    };
};

const readSnapshotJson = async (snapshotRoot, relativePath) => {
    const target = safeSnapshotPath(root, snapshotRoot, relativePath);
    return JSON.parse(await fs.readFile(target, 'utf8'));
};

const verifiedSnapshotJson = async (snapshot, file, expected) => {
    const bytes = await fs.readFile(safeSnapshotPath(root, snapshot, file));
    if (sha256(bytes) !== expected) throw new Error('Snapshot JSON digest does not match.');
    return JSON.parse(bytes);
};

const loadRollbackSnapshot = async (snapshotRoot) => {
    const plan = await readSnapshotJson(snapshotRoot, 'publication-plan.json');
    if (plan?.formatVersion !== 3 || plan?.storageIncluded !== true || plan.targetFingerprint !== targetFingerprint) {
        throw new Error('Snapshot format or target does not match the active archive.');
    }
    const storage = await readSnapshotJson(snapshotRoot, 'storage-manifest.json');
    if (!Array.isArray(storage) || new Set(storage).size !== storage.length) {
        throw new Error('Snapshot Storage manifest is invalid or contains duplicate paths.');
    }
    const digests = await readSnapshotJson(snapshotRoot, 'storage-sha256.json');
    for (const remotePath of storage) {
        if (typeof remotePath !== 'string' || !remotePath) throw new Error('Snapshot Storage path is invalid.');
        const source = safeSnapshotPath(root, snapshotRoot, `storage/${remotePath}`);
        const bytes = await fs.readFile(source);
        if (sha256(bytes) !== digests[remotePath]) throw new Error('Snapshot Storage digest does not match.');
    }
    const tableDigests = await readSnapshotJson(snapshotRoot, 'database-sha256.json');
    for (const table of publicationTableKeys.keys()) {
        const rows = await verifiedSnapshotJson(snapshotRoot, `database/${table}.json`, tableDigests[table]);
        if (!Array.isArray(rows)) throw new Error(`Snapshot table is invalid: ${table}`);
    }
    return { storage, digests };
};

const snapshotArgument = (confirmation) => {
    const allowed = new Set(['--snapshot', confirmation]);
    for (let index = 0; index < commandArgs.length; index += 1) {
        const value = commandArgs[index];
        if (!allowed.has(value)) throw new Error(`Unknown snapshot option: ${value}`);
        if (value === '--snapshot') index += 1;
    }
    const optionIndex = commandArgs.indexOf('--snapshot');
    const snapshotValue = optionIndex >= 0 ? commandArgs[optionIndex + 1] : '';
    if (!snapshotValue || snapshotValue.startsWith('--')) throw new Error('--snapshot requires a snapshot name.');
    if (!argv.has(confirmation)) throw new Error(`${confirmation} is required before writing to the target.`);
    return resolveRollbackSnapshot(snapshotValue).relative;
};

const stagedPatch = async (snapshot, changes, assets) => {
    const uploads = [];
    for (const item of assets) {
        const body = item.body ?? await fs.readFile(item.localPath);
        if (sha256(body) !== item.sha256) throw new Error('Storage source changed during staging.');
        const destination = safeSnapshotPath(root, snapshot, `pending-storage/${item.path}`);
        await fs.mkdir(path.dirname(destination), { recursive: true });
        await fs.writeFile(destination, body, { flag: 'wx' });
        uploads.push({ path: item.path, sha256: item.sha256, mime: item.mime });
    }
    const pending = JSON.stringify({ operation_id: randomUUID(), changes, uploads, targetFingerprint });
    await fs.writeFile(safeSnapshotPath(root, snapshot, 'pending-patch.json'), pending, { flag: 'wx' });
    await fs.writeFile(safeSnapshotPath(root, snapshot, 'pending-patch-sha256.json'), JSON.stringify(sha256(pending)), { flag: 'wx' });
};

const runStagedPatch = async (snapshot) => {
    const digest = await readSnapshotJson(snapshot, 'pending-patch-sha256.json');
    const pending = await verifiedSnapshotJson(snapshot, 'pending-patch.json', digest);
    if (pending.targetFingerprint !== targetFingerprint || !Array.isArray(pending.uploads) || !Array.isArray(pending.changes)) {
        throw new Error('The staged patch does not match the active target.');
    }
    const publish = await preparePublication(request, pending);
    const available = new Set(await listStorageObjects());
    for (const item of pending.uploads) {
        const body = await fs.readFile(safeSnapshotPath(root, snapshot, `pending-storage/${item.path}`));
        if (sha256(body) !== item.sha256) throw new Error('A prepared Storage file no longer matches its digest.');
        if (!available.has(item.path)) {
            await request(`/storage/v1/object/${encodeURIComponent(bucket)}/${encodeStoragePath(item.path)}`, {
                method: 'POST',
                headers: {
                    'Content-Type': item.mime,
                    'Cache-Control': privateAssetCacheControl(item.path),
                    'x-upsert': 'false'
                },
                body
            }).catch(error => {
                // A retry after a lost upload response can encounter the first successful write.
                if (![400, 409].includes(error.status)) throw error;
            });
        }
        const stored = await downloadStorageObject(item.path, 'asset');
        if (!stored.bytes.equals(body) || stored.mime !== item.mime) {
            throw new Error('Target Storage bytes or MIME differ from the staged object. No database patch was applied.');
        }
    }
    const { journal: applied, pending: bankPending } = await publish();
    if (!Array.isArray(applied)) throw new Error('The archive RPC did not return a patch receipt.');
    const journal = safeSnapshotPath(root, snapshot, 'applied-patch.json');
    const temporary = journal + '.' + randomUUID();
    const json = JSON.stringify(applied);
    await fs.writeFile(temporary, json, { flag: 'wx' });
    await fs.rename(temporary, journal);
    await fs.writeFile(safeSnapshotPath(root, snapshot, 'applied-patch-sha256.json'), JSON.stringify(sha256(json)));
    if (bankPending) throw new Error('EXAM_BANK_PENDING 档案已发布，请在控制台重试更新题库。');
};

const runResume = async () => {
    const snapshot = snapshotArgument('--confirm-resume');
    await validateDatabaseSchema();
    await runStagedPatch(snapshot);
    console.log('The staged patch receipt was saved.');
};

const runRollback = async () => {
    const snapshot = snapshotArgument('--confirm-rollback');
    const {storage,digests} = await loadRollbackSnapshot(snapshot);
    const digest = await readSnapshotJson(snapshot, 'applied-patch-sha256.json');
    const journal = await verifiedSnapshotJson(snapshot, 'applied-patch.json', digest);
    if (journal.some(change => change.table === 'class_records' && change.before &&
        !change.before.archive_id && change.after?.archive_id)) {
        throw new Error('Restore the prepared readable archive checkpoint for the initial cutover.');
    }
    const undo = journal.filter(change => change.before ||
        !['class_records','class_archive_media'].includes(change.table))
        .map(change => ({...change,before:change.after,after:change.before})).reverse();
    await validateDatabaseSchema();
    const current = await loadRemotePublication();
    const safetySnapshot = await createPublicationSnapshot({ remote: current, reason: 'pre-rollback' });
    // Recover only missing objects from the verified backup. Existing objects remain immutable.
    const currentNames = new Set(current.storage);
    const affectedMedia = mediaVersions(undo.filter(row => row.table === 'class_archive_media' && row.after)
        .map(row => row.after));
    for (const name of affectedMedia.keys()) {
        if (!digests[name]) throw new Error('A media object required for rollback is absent from the verified backup.');
    }
    for (const [name, version] of affectedMedia) {
        if (digests[name] !== version.sha256) throw new Error('Rollback catalogue digest and backup disagree.');
        if (currentNames.has(name)) {
            const currentObject = await downloadStorageObject(name, 'asset');
            if (sha256(currentObject.bytes) !== version.sha256 || currentObject.mime !== version.mime) {
                throw new Error('An existing rollback object has incorrect bytes or MIME. No database patch was applied.');
            }
        }
    }
    const restore = storage.filter(name => affectedMedia.has(name) && !currentNames.has(name)).map(name => ({
        path: name, localPath: safeSnapshotPath(root, snapshot, `storage/${name}`),
        ...affectedMedia.get(name)
    }));
    await stagedPatch(safetySnapshot, undo, restore);
    await runStagedPatch(safetySnapshot);
    console.log('Rollback restored the reviewed rows. Unrelated and subsequent rows were preserved.');
};

const applyPublication = async ({ remote, diff, snapshot }) => {
    const changes = [];
    for (const [table, plan] of publicationTables) {
        const old = new Map(remote.tables.get(table).map(row => [String(row[plan.onConflict]), row]));
        const next = new Map(plan.rows.map(row => [String(row[plan.onConflict]), row]));
        const delta = diff.database[table];
        for (const key of [...delta.added, ...delta.updated, ...delta.removed]) {
            changes.push({ table, key, before: old.get(key) || null, after: next.get(key) || null });
        }
    }
    const catalog = mediaVersions(publicationTables.get('class_archive_media').rows);
    const assets = [...diff.storage.added, ...diff.storage.replaced].map(name => ({
        ...storageUploadManifest.get(name), path: name, ...catalog.get(name)
    }));
    await stagedPatch(snapshot, changes, assets);
    await runStagedPatch(snapshot);
};

const assertFlagArguments = (allowed) => {
    for (const value of commandArgs) {
        if (value.startsWith('--') && !allowed.has(value)) throw new Error(`Unknown option: ${value}`);
    }
};

const runAudit = async () => {
    assertFlagArguments(new Set(['--json']));
    await runGovernanceAudit({ json: argv.has('--json') });
};

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const mergePublicationJson = (remote, local) => Object.fromEntries([
    ...Object.entries(remote),
    ...Object.entries(local).map(([key, value]) => [key,
        isObject(value) && isObject(remote[key]) ? mergePublicationJson(remote[key], value) : value]),
]);

const serverFields = new Set(['annotation','raw.annotation','attachments','image_path','avatar_url',
    'display_name','claimed_by','choices','explanation','event_date','event_time']);
function publicationFieldChanges(before, after, prefix = '') {
    if (JSON.stringify(before) === JSON.stringify(after)) return [];
    if (isObject(before) && isObject(after)) {
        return [...new Set([...Object.keys(before), ...Object.keys(after)])]
            .flatMap(key => publicationFieldChanges(before[key], after[key], prefix ? `${prefix}.${key}` : key));
    }
    let change;
    if (after === undefined) change = 'server-only';
    else if (before == null) change = 'added';
    else if (after === null || after === '' || (Array.isArray(after) && !after.length)) change = 'cleared';
    else change = 'updated';
    return [{field:prefix, change,
        conflict: (change === 'cleared' || change === 'updated') && serverFields.has(prefix)}];
}

const runPublish = async () => {
    assertFlagArguments(new Set(['--json', '--confirm-publish','--confirm-deletions','--confirm-field-overwrites']));
    const json = argv.has('--json');
    if (json && confirmPublish) throw new Error('--json is only available for the read-only publication plan.');
    const { report } = await runGovernanceAudit({ json, print: !json });
    await validateDatabaseSchema();
    const remote = await loadRemotePublication();
    const fields = {};
    for (const [table, plan] of publicationTables) {
        const existing = new Map(remote.tables.get(table).map(row => [String(row[plan.onConflict]), row]));
        for (const row of plan.rows) {
            const previous = existing.get(String(row[plan.onConflict]));
            if (!previous) continue;
            const before = {...previous};
            const merged = {...row, ...(row.raw && previous.raw
                ? {raw:mergePublicationJson(previous.raw,row.raw)} : {})};
            fields[table] ??= [];
            fields[table].push(...publicationFieldChanges(before, merged)
                .map(item=>({...item,key:row[plan.onConflict]})));
            Object.assign(row,merged);
        }
    }
    const diff = buildPublicationDiff({
        tables: publicationTables,
        remoteTables: remote.tables,
        storageAssets: desiredStorageAssets(),
        remoteStorage: remote.storage
    });
    diff.fields = fields;
    const hashes = mediaVersions(remote.tables.get('class_archive_media'));
    const wanted = mediaVersions(publicationTables.get('class_archive_media').rows);
    if (wanted.size !== storageUploadManifest.size) throw new Error('The media catalog does not cover every Storage object.');
    diff.storage.replaced = diff.storage.replaced.filter(key=>hashes.get(key)?.sha256 !== wanted.get(key)?.sha256);
    const reviewed = path.resolve(root,'private-exports/generated/publication-review.json');
    const stable = value => Array.isArray(value) ? value.map(stable) :
        value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(k=>[k,stable(value[k])])) : value;
    const inputs = [...publicationTables].map(([table,plan]) => {
        const sort = rows => [...rows].sort((a,b)=>String(a[plan.onConflict]).localeCompare(String(b[plan.onConflict])));
        const old = sort(remote.tables.get(table));
        const oldByKey=new Map(old.map(row=>[String(row[plan.onConflict]),row]));
        for (const row of plan.rows) {
            const prior=oldByKey.get(String(row[plan.onConflict]));
            if(prior?.archive_id && prior.archive_id !== row.archive_id) throw new Error('Existing permanent identity differs');
        }
        return [table,sort(plan.rows),old];
    });
    const fingerprint=createHash('sha256').update(JSON.stringify(stable([url,inputs,[...remote.storage].sort()]))).digest('hex');
    if(confirmPublish) {
        const review=JSON.parse(await fs.readFile(reviewed,'utf8'));
        if (process.env.CLASS_REVIEWED_PLAN && process.env.CLASS_REVIEWED_PLAN!==fingerprint) throw new Error('Console review expired.');
        if(review.fingerprint!==fingerprint) throw new Error('Input or target changed since content:plan; review the new plan.');
    } else {
        await fs.mkdir(path.dirname(reviewed),{recursive:true});
        await fs.writeFile(reviewed,JSON.stringify({fingerprint,diff},null,2),{mode:0o600});
    }
    printPublicationPlan(diff, { audit: report, json, fingerprint });
    if (!confirmPublish) {
        if (!json) {
            console.log('Plan only: no remote data was changed. Run npm run content:publish to create a snapshot and publish this exact local source.');
        }
        return;
    }
    if (Object.values(diff.database).some(change => change.removed.length) && !argv.has('--confirm-deletions'))
        throw new Error('Review the removal list and pass --confirm-deletions for intentional row removals.');
    if (Object.values(fields).some(items=>items.some(item=>item.conflict)) &&
        !argv.has('--confirm-field-overwrites')) {
        throw new Error('Review server field conflicts before approving their overwrite.');
    }
    const snapshot = await createPublicationSnapshot({ diff, remote });
    await applyPublication({ remote,diff,snapshot });
    console.log('Publication applied. Retired Storage objects remain available for reviewed cleanup.');
};

try {
    if (command === 'audit') await runAudit();
    else if (command === 'publish') await runPublish();
    else if (command === 'resume') await runResume();
    else if (command === 'rollback') await runRollback();
    else if (command === 'storage-cache') {
        assertFlagArguments(new Set(['--apply']));
        console.log(JSON.stringify(await repairStorageCache({ request, bucket, root, apply: argv.has('--apply') })));
    }
    else if (command === 'invites' && commandArgs[0] === 'generate') await createInvites();
    else if (command === 'invites' && commandArgs[0] === 'list') await listInvites();
    else if (command === 'invites' && commandArgs[0] === 'check') await checkInvite();
    else if (command === 'sessions') await runSessions();
    else if (command === 'annotations') await runAnnotations(request, commandArgs, root, url);
    else if (command === 'attempts') await runAttempts();
    else throw new Error('Use invites generate, invites list, or invites check.');
} catch (error) {
    console.error(`Admin command failed: ${error.message}`);
    process.exitCode = 1;
}
