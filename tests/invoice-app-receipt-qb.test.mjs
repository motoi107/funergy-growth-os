// アプリのレシート → QuickBooks（20261231110000・Moto 2026-12-09 20:54 HST「登録したらすぐ送る」・18:30 HST「1/1 以降は FTM に絞る」）.
// Synthetic data only: real SQL (PGlite, db/invoice-intake.sql), the real invoice-intake handler, stand-ins for Drive, Storage and mail.
// The cases named "Codex …" are the ones of Codex's review of #281 (2026-12-10T17:16Z): each failed on 9b2beecd.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { createHandler as intakeHandler, APP_RECEIPT_TYPES, APP_RECEIPT_PER_RUN } from '../supabase/functions/invoice-intake/handler.mjs';
import { noticeText } from '../invoice/notices.mjs';

const { PGlite } = await import(process.env.BOT_PGLITE_MODULE || './runtime/node_modules/@electric-sql/pglite/dist/index.js');
const SQL = fs.readFileSync(new URL('../db/invoice-intake.sql', import.meta.url), 'utf8');
const WORKER_KEY = 'synthetic-worker-key-0123456789';
const OFFICE = '00000000-0000-4000-8000-0000000000a2';
const NOW = Date.parse('2026-12-10T08:00:00Z');
const SINCE = '2026-12-10T07:00:00Z';
const LABEL = { F06: 'LaLa', 'F04-K': 'Kaimuki', OFFICE: 'OFFICE' };
const at = iso => 'inv' + Date.parse(iso);          // the app's entry number: inv + the registering device's milliseconds
const jpg = tag => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(tag)]);
const sha = b => crypto.createHash('sha256').update(b).digest('hex');

class FakeDrive {
  constructor() { this.items = new Map(); this.downloads = 0; this.down = false; this.noAccess = new Set(); this.failing = new Set(); this.onDownload = null; }
  file(id, name, bytes, { mime = 'image/jpeg', trashed = false, parent = 'CCR', size } = {}) {
    const b = Buffer.from(bytes);
    this.items.set(id, { id, name, mimeType: mime, parents: [parent], trashed, bytes: b, size: size === undefined ? String(b.length) : size,
      md5Checksum: crypto.createHash('md5').update(b).digest('hex'), createdTime: '2026-12-10T07:30:00Z', modifiedTime: '2026-12-10T07:30:00Z' });
    return id;
  }
  meta(f) { const { bytes, ...m } = f; return m; }
  async listFolder() { return { files: [], next: null }; }
  async get(id) {
    if (this.down || this.failing.has(id)) return { status: 503, file: null };
    if (this.noAccess.has(id)) return { status: 403, file: null };
    const f = this.items.get(id); return f ? { status: 200, file: this.meta(f) } : { status: 404, file: null };
  }
  async download(id) {
    this.downloads++;
    if (this.onDownload) await this.onDownload(id);
    const f = this.items.get(id);
    if (!f) { const e = new Error('drive_download_404'); e.status = 404; throw e; }
    return new Uint8Array(f.bytes);
  }
  async update(id) { return this.meta(this.items.get(id)); }
  async findFolders() { return []; }
  async createFolder(parent, name) { return { id: 'd-' + name, name }; }
  async listNames() { return []; }
}

// The app's uploads (Supabase Storage, bucket invoices): the bytes here, the server's record (storage.objects) in the database.
class FakeStorage {
  constructor() { this.objects = new Map(); this.downloads = 0; this.down = false; }
  async download(bucket, path) {
    this.downloads++;
    if (this.down) return { status: 503 };
    const b = bucket === 'invoices' && this.objects.get(path);
    return b ? { status: 200, bytes: new Uint8Array(b) } : { status: 400 };
  }
}

async function setup({ enabled = true, route = 'invoice-intake' } = {}) {
  const pg = new PGlite();
  await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls; create schema auth; create table auth.users(id uuid primary key);
    create table public.manager_auth(user_id uuid primary key, role text, emp_id text); grant select on public.manager_auth to service_role;
    create table public.app_state(key text primary key, value jsonb, updated_at timestamptz); grant select, insert, update on public.app_state to service_role;
    create table public.vendors(id text primary key, name text, data jsonb); grant select on public.vendors to service_role;
    create table public.ingredients(code text primary key, name text, unit text, vendor text, qty numeric, data jsonb); grant select on public.ingredients to service_role;
    create table public.employees(id bigint primary key, name text, store text, status text, role text); grant select on public.employees to service_role;
    create table public.stores(id text primary key, name text); grant select on public.stores to service_role;
    insert into public.stores values ('F06', 'LaLa'), ('F04-K', 'Kaimuki');
    create schema storage; create table storage.objects(bucket_id text, name text, created_at timestamptz, metadata jsonb, primary key (bucket_id, name));
    grant usage on schema storage to service_role; grant select on storage.objects to service_role;`);
  await pg.query('insert into manager_auth(user_id, role) values($1, $2)', [OFFICE, 'office']);
  await pg.exec(SQL);
  await pg.query(`update invoice_settings set value=jsonb_build_object('key',$1::text,'enabled',true) where key='worker'`, [WORKER_KEY]);
  await pg.exec(`
    update invoice_settings set value=value||'{"intake":true,"start_at":"2026-10-01T00:00:00Z"}' where key='mode';
    update invoice_settings set value=value||'{"batch":3}' where key='rules';
    insert into invoice_gmail_auth(id, account, refresh_token, scopes, status)
      values (1, 'sender@example.test', 'synthetic-refresh', '{https://www.googleapis.com/auth/gmail.send,https://www.googleapis.com/auth/gmail.readonly}', 'ok');
    insert into invoice_stores(store_id,label,root_folder_id,upload_folder_id,active,auto_post,aliases) values
     ('F06','LaLa','R6','U6',true,true,'{}'),('F04-K','Kaimuki','R4','U4',true,true,'{}');`);
  await pg.query(`update invoice_settings set value=value||jsonb_build_object('route',$1::text,'enabled',true,'from','sender@example.test') where key='qb'`, [route]);
  if (enabled) await pg.query(`update invoice_settings set value=value||jsonb_build_object('enabled',true,'since',$1::text) where key='app_receipt_qb'`, [SINCE]);
  await pg.exec('set role service_role');
  // hooks.before(name, p): a stand-in for a database call that fails (Codex 2026-12-18 P2: the ledger not taking a result).
  const hooks = { before: null };
  const db = { async rpc(name, p) { if (hooks.before) await hooks.before(name, p); const r = await pg.query(`select public.${name}($1::jsonb) as v`, [JSON.stringify(p ?? {})]); return r.rows[0].v; } };
  const drive = new FakeDrive(), storage = new FakeStorage();
  const sent = [];
  // lose: the mail goes but its answer never comes back (Codex 2026-12-18: B's result unknown, found later in the sent mail).
  const mailer = { fail: false, lose: false, async send(m) { if (this.fail) return { ok: false, error: 'send_failed' }; sent.push(m);
      if (this.lose) return { ok: false, unknown: true, error: 'send_unknown' }; return { ok: true, messageId: '<msg-' + sent.length + '@synthetic>' }; },
    async lookup(k) { return sent.find(x => x.idempotencyKey === k) ? { found: true, messageId: 'found' } : { found: false }; } };
  const fetch = async url => { throw new Error('unexpected network call ' + url); };
  const env = k => ({ SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'service', SUPABASE_ANON_KEY: 'anon-key' })[k];
  const intake = intakeHandler({ env, fetch, db, drive, storage, ai: async () => { throw new Error('nothing is read'); }, mailer, now: () => NOW, sleep: async () => {} });
  const call = async (body, headers = {}) => { const r = await intake(new Request('https://fn.test', { method: 'POST', headers, body: JSON.stringify(body) })); return { status: r.status, body: await r.json() }; };
  const q = async (sql, p = []) => (await pg.query(sql, p)).rows;
  const asOwner = async fn => { await pg.query('reset role'); try { return await fn(); } finally { await pg.query('set role service_role'); } };
  // The app's data as the app keeps it: one list per store (spl_<kind>_<store>), sometimes in a wrapper ({__st:'1', v:[…]}).
  const app = async (store, entries, { wrap = false, updated = '2026-12-10T07:59:00Z', kind = 'invoices' } = {}) =>
    asOwner(() => pg.query(`insert into app_state(key, value, updated_at) values ($1, $2::jsonb, $3) on conflict (key) do update set value=excluded.value, updated_at=excluded.updated_at`,
      ['spl_' + kind + '_' + store, JSON.stringify(wrap ? { __st: '1', v: entries } : entries), updated]));
  // The app's upload of a picture (uploadInvoiceImage: <store folder>/<YYYY-MM>/inv_<ms>.pdf, then drive-sync copies it to Drive).
  let up = 0;
  const upload = async (folder, bytes, { at: created = '2026-12-10T07:30:00Z' } = {}) => {
    const p = folder + '/2026-12/inv_' + (1796900000000 + (++up)) + '.pdf';
    storage.objects.set(p, Buffer.from(bytes));
    await asOwner(() => pg.query(`insert into storage.objects(bucket_id, name, created_at, metadata) values ('invoices', $1, $2, $3)`, [p, created, JSON.stringify({ size: Buffer.from(bytes).length })]));
    return p;
  };
  // One receipt as the app registers it: the upload in the store's folder, its copy in Drive, the record pointing at both.
  const receipt = async (store, iso, driveId, tag, extra = {}) => {
    const bytes = jpg(tag);
    const imagePath = await upload(LABEL[store] || store, bytes);
    drive.file(driveId, 'Crew_' + driveId + '.jpg', bytes);
    return rcpt(at(iso), store, driveId, { imagePath, ...extra });
  };
  const setting = async (key, v) => asOwner(() => pg.query(`update invoice_settings set value=value||$1::jsonb where key=$2`, [JSON.stringify(v), key]));
  const ledger = async () => q(`select store_id, entry_id, drive_file_id, state, why, tries from invoice_app_receipts order by registered_at, store_id, drive_file_id`);
  return { pg, db, hooks, drive, storage, sent, mailer, q, asOwner, app, upload, receipt, setting, ledger, worker: () => call({ action: 'worker' }, { 'x-invoice-worker-key': WORKER_KEY }) };
}

const rcpt = (id, store, drive, extra = {}) => ({ id, storeId: store, docType: 'Receipt', vendor: 'Synthetic Mart', total: 12.34, empName: 'Test Crew A', driveFileId: drive, ...extra });
const sentIds = E => E.sent.map(m => /FPQB-ID-(\S+)/.exec(m.subject)[1]);
const due = E => E.asOwner(() => E.pg.query(`update invoice_app_receipts set next_at = now() - interval '1 second' where state = 'retry'`));
// A person records what accounting says about one original (Codex 2026-12-19 #292 P1: 4_照合の結果_ひな形.sql).
// What it answers, or the reason it refused ({ error: 'not_held' }): checked by assertions either way.
const reconcile = (E, r, decision, by = 'Test Accounting') =>
  E.db.rpc('invoice_app_receipt_reconcile', { store_id: r.storeId, entry_id: r.id, drive_file_id: r.driveFileId, decision, by })
    .catch(e => ({ error: (/not_held|not_settled|not_found|bad_value|conflict/.exec(String(e && e.message)) || [String(e && e.message)])[0] }));

test('the receipt types QuickBooks takes', () => {
  for (const m of ['image/jpeg', 'image/png', 'application/pdf', 'image/heic']) assert.ok(APP_RECEIPT_TYPES.includes(m), m);
  assert.ok(!APP_RECEIPT_TYPES.includes('application/zip') && !APP_RECEIPT_TYPES.includes('text/plain'));
});

test('off (the switch, the ledger or the Gmail route): nothing is queued or sent', async () => {
  for (const [opts, extra] of [[{ enabled: false }, null], [{ route: 'external' }, null], [{}, { qb: { enabled: false } }]]) {
    const E = await setup(opts);
    if (extra) await E.setting('qb', extra.qb);
    await E.app('F06', [await E.receipt('F06', '2026-12-10T07:30:00Z', 'DRV-0000000001', 'A')]);
    assert.deepEqual(await E.db.rpc('invoice_app_receipt_due', { limit: 5 }), [], 'nothing waits while it is off');
    const w = await E.worker();
    assert.equal(w.status, 200, JSON.stringify(w.body));
    assert.equal((await E.q(`select count(*)::int n from invoice_app_receipts`))[0].n, 0);
    assert.equal((await E.q(`select count(*)::int n from invoice_qb_outbox`))[0].n, 0);
    assert.equal(E.sent.length, 0);
  }
});

test('on: a receipt registered after since is sent to QuickBooks once in the same run, without being read or posted', async () => {
  const E = await setup();
  const id = at('2026-12-10T07:30:00Z');
  const r = await E.receipt('F06', '2026-12-10T07:30:00Z', 'DRV-0000000001', 'A');
  E.drive.items.get('DRV-0000000001').name = 'Crew_2026-12-10_LaLa_Supplies_12.34.jpg';
  await E.app('F06', [r]);
  const w = await E.worker();
  assert.equal(w.status, 200, JSON.stringify(w.body));
  assert.equal(w.body.stats.app_receipt_queued, 1, JSON.stringify(w.body.stats));
  assert.equal(E.sent.length, 1);
  assert.equal(E.sent[0].to, (await E.q(`select value->>'to' t from invoice_settings where key='qb'`))[0].t);
  assert.match(E.sent[0].subject, /^Crew_2026-12-10_LaLa_Supplies_12\.34\.jpg FPQB-ID-DRV-0000000001 FPQB-SHA256-[0-9a-f]{64} FPQB-ATTEMPT-qb-/);
  assert.equal(Buffer.from(E.sent[0].attachment.bytes).toString('latin1'), jpg('A').toString('latin1'));
  const [f] = await E.q(`select source, intake_status, organize_status, rename_state, submitter, store_id from invoice_files`);
  assert.deepEqual(f, { source: 'app', intake_status: 'archived', organize_status: 'none', rename_state: 'none', submitter: 'Test Crew A', store_id: 'F06' });
  assert.equal((await E.q(`select count(*)::int n from invoice_docs`))[0].n, 0, 'nothing is read');
  const [o] = await E.q(`select state, route from invoice_qb_outbox`);
  assert.deepEqual(o, { state: 'sent', route: 'invoice-intake' });
  assert.deepEqual(await E.ledger(), [{ store_id: 'F06', entry_id: id, drive_file_id: 'DRV-0000000001', state: 'queued', why: null, tries: 0 }]);
  // The next runs: nothing again (the original is recorded).
  await E.worker(); await E.worker();
  assert.equal(E.sent.length, 1);
  assert.equal(E.drive.downloads, 2, 'Drive read once to compare and once to send');
  assert.equal(E.storage.downloads, 1, 'the upload read once to compare');
  // The ledger screen lists it like any other row.
  const st = await E.db.rpc('invoice_qb_status', { actor: OFFICE });
  assert.ok(st.rows.some(r => r.current_name === 'Crew_2026-12-10_LaLa_Supplies_12.34.jpg' && r.state === 'sent'));
});

test('only what waits inside the window: before since, from 1/1, deleted, without a Drive original, not a receipt, in another store\'s list — none goes', async () => {
  const E = await setup();
  const before = await E.receipt('F06', '2026-12-10T06:59:59Z', 'DRV-0000000010', 'B');
  const after = await E.receipt('F06', '2027-01-01T10:00:00Z', 'DRV-0000000011', 'C');
  await E.app('F06', [
    before,                                                                                  // registered before it was turned on
    after,                                                                                   // 1/1 00:00 HST: FTM only
    await E.receipt('F06', '2026-12-10T07:31:00Z', 'DRV-0000000012', 'D', { _deleted: true }),
    rcpt(at('2026-12-10T07:32:00Z'), 'F06', ''),                                             // the photo is not in Drive (yet)
    { ...(await E.receipt('F06', '2026-12-10T07:33:00Z', 'DRV-0000000013', 'E')), docType: 'Invoice' },
    await E.receipt('F04-K', '2026-12-10T07:34:00Z', 'DRV-0000000015', 'G'),                 // another store's receipt in this list
    await E.receipt('F06', '2026-12-31T09:59:59Z', 'DRV-0000000014', 'F'),                   // 12/31 23:59:59 HST: still goes
  ]);
  await E.worker();
  assert.deepEqual(sentIds(E), ['DRV-0000000014']);
  assert.equal((await E.q(`select count(*)::int n from invoice_app_receipts`))[0].n, 1);
  // The window is checked again when it is recorded (a worker that read the list before the switch moved).
  const out = (r, d) => E.db.rpc('invoice_app_receipt_put', { entry_id: r.id, store_id: 'F06', drive_file_id: d, image_path: r.imagePath, sha256: 'c'.repeat(64) });
  assert.deepEqual(await out(before, 'DRV-0000000010'), { state: 'skipped', why: 'outside_window' });
  assert.deepEqual(await out(after, 'DRV-0000000011'), { state: 'skipped', why: 'outside_window' });
  assert.equal(E.sent.length, 1);
});

test('the same picture registered twice goes once; a second store and a wrapped list are read; all that wait go in one run (Codex 2026-12-18 P2)', async () => {
  const E = await setup();
  await E.app('F06', [await E.receipt('F06', '2026-12-10T07:10:00Z', 'DRV-0000000020', 'SAME'), await E.receipt('F06', '2026-12-10T07:11:00Z', 'DRV-0000000021', 'SAME')]);
  const k = [];
  for (let i = 0; i < 4; i++) k.push(await E.receipt('F04-K', '2026-12-10T07:2' + i + ':00Z', 'DRV-000000003' + i, 'K' + i));
  await E.app('F04-K', k, { wrap: true });
  const w1 = await E.worker();
  assert.equal(w1.body.stats.app_receipt_queued + (w1.body.stats.app_receipt_skipped || 0), 6, 'all six in the first run');
  assert.equal(E.sent.length, 5, 'and sent in the same run');
  await E.worker(); await E.worker();
  const rows = await E.q(`select drive_file_id, state, why from invoice_app_receipts order by registered_at`);
  assert.deepEqual(rows.map(r => [r.drive_file_id, r.state, r.why]), [['DRV-0000000020', 'queued', null], ['DRV-0000000021', 'skipped', 'same_content'],
    ['DRV-0000000030', 'queued', null], ['DRV-0000000031', 'queued', null], ['DRV-0000000032', 'queued', null], ['DRV-0000000033', 'queued', null]]);
  assert.equal(E.sent.length, 5);
});

test('what Drive or the upload cannot give is recorded and never sent; Drive or Storage not answering is tried again for that original', async () => {
  const E = await setup();
  const gone = rcpt(at('2026-12-10T07:40:00Z'), 'F06', 'DRV-0000000040', { imagePath: await E.upload('LaLa', jpg('X')) });
  const trashed = await E.receipt('F06', '2026-12-10T07:41:00Z', 'DRV-0000000041', 'T'); E.drive.items.get('DRV-0000000041').trashed = true;
  const zip = await E.receipt('F06', '2026-12-10T07:42:00Z', 'DRV-0000000042', 'Z'); E.drive.items.get('DRV-0000000042').mimeType = 'application/zip';
  await E.app('F06', [gone, trashed, zip]);
  await E.worker();
  assert.deepEqual((await E.ledger()).map(r => r.why), ['drive_missing', 'drive_trashed', 'unsupported_type']);
  const sizeless = await E.receipt('F06', '2026-12-10T07:47:00Z', 'DRV-0000000047', 'S'); E.drive.items.get('DRV-0000000047').size = undefined;
  const late = await E.receipt('F06', '2026-12-10T07:43:00Z', 'DRV-0000000043', 'L');
  const locked = await E.receipt('F06', '2026-12-10T07:44:00Z', 'DRV-0000000044', 'N'); E.drive.noAccess.add('DRV-0000000044');
  await E.app('F06', [gone, trashed, zip, late, locked, sizeless], { updated: '2026-12-10T07:59:30Z' });
  E.drive.down = true;
  const w = await E.worker();
  assert.equal(w.body.stats.app_receipt_retry, 3, JSON.stringify(w.body.stats));
  assert.deepEqual((await E.ledger()).slice(3).map(r => [r.drive_file_id, r.state, r.why, r.tries]),
    [['DRV-0000000043', 'retry', 'drive_unavailable', 1], ['DRV-0000000044', 'retry', 'drive_unavailable', 1], ['DRV-0000000047', 'retry', 'drive_unavailable', 1]]);
  // Not again before its time; then again, each original on its own (no access is tried again too: a connection put right later).
  await E.worker();
  assert.equal((await E.q(`select max(tries)::int n from invoice_app_receipts`))[0].n, 1, 'not tried again before next_at');
  E.drive.down = false;
  await due(E);
  await E.worker();
  assert.deepEqual((await E.ledger()).slice(3).map(r => [r.drive_file_id, r.state, r.why]),
    [['DRV-0000000043', 'queued', null], ['DRV-0000000044', 'retry', 'drive_no_access'], ['DRV-0000000047', 'skipped', 'size_unknown']]);
  assert.equal((await E.q(`select next_at > now() + interval '9 minutes' later from invoice_app_receipts where drive_file_id = 'DRV-0000000044'`))[0].later, true, 'waits longer each time');
  E.drive.noAccess.clear();
  await due(E);
  await E.worker();
  assert.deepEqual(sentIds(E), ['DRV-0000000043', 'DRV-0000000044'], 'the connection put right: it goes');
  // The upload: Storage not answering waits; an upload that is not there is recorded.
  const s1 = await E.receipt('F06', '2026-12-10T07:48:00Z', 'DRV-0000000048', 'U');
  const s2 = await E.receipt('F06', '2026-12-10T07:49:00Z', 'DRV-0000000049', 'V');
  E.storage.objects.delete(s2.imagePath);
  await E.app('F06', [s1, s2], { updated: '2026-12-10T07:59:40Z' });
  E.storage.down = true;
  await E.worker();
  const two = async () => (await E.q(`select drive_file_id, state, why from invoice_app_receipts where drive_file_id in ('DRV-0000000048','DRV-0000000049') order by 1`)).map(r => [r.drive_file_id, r.state, r.why]);
  assert.deepEqual(await two(), [['DRV-0000000048', 'retry', 'upload_unavailable'], ['DRV-0000000049', 'retry', 'upload_unavailable']]);
  E.storage.down = false;
  await due(E);
  await E.worker();
  assert.deepEqual(await two(), [['DRV-0000000048', 'queued', null], ['DRV-0000000049', 'skipped', 'upload_missing']]);
  // A store the intake does not know, and an original it already has (a Drive invoice): recorded, not sent.
  await E.asOwner(() => E.pg.query(`insert into invoice_files(drive_file_id, store_id, original_name, current_name) values ('DRV-0000000046','F06','inv.pdf','inv.pdf')`));
  const office = await E.receipt('OFFICE', '2026-12-10T07:45:00Z', 'DRV-0000000045', 'O');
  const known = await E.receipt('F04-K', '2026-12-10T07:46:00Z', 'DRV-0000000046', 'I');
  await E.app('OFFICE', [office]);
  await E.app('F04-K', [known]);
  await E.worker();
  assert.deepEqual((await E.q(`select store_id, why from invoice_app_receipts where entry_id in ($1, $2) order by entry_id`, [office.id, known.id]))
    .map(r => [r.store_id, r.why]), [['OFFICE', 'store_unknown'], ['F04-K', 'known_file']]);
  assert.equal(E.sent.length, 3);
});

test('Codex P1: only the app\'s own upload of that receipt in that store goes — any other Drive file is recorded and not sent', async () => {
  const E = await setup();
  // A document in Drive that is not this receipt's upload (a contract, a payroll file): the upload is a picture, the Drive file is not it.
  const notIt = await E.receipt('F06', '2026-12-10T07:30:00Z', 'DRV-0000000101', 'RECEIPT');
  E.drive.file('DRV-0000000101', 'contract.pdf', Buffer.from('%PDF-1.7 a contract'), { mime: 'application/pdf' });
  // No upload record: no imagePath, or a path Storage never had.
  const noPath = rcpt(at('2026-12-10T07:31:00Z'), 'F06', E.drive.file('DRV-0000000102', 'p.pdf', jpg('P')));
  const noObj = rcpt(at('2026-12-10T07:32:00Z'), 'F06', E.drive.file('DRV-0000000103', 'q.pdf', jpg('Q')), { imagePath: 'LaLa/2026-12/inv_1.pdf' });
  // Another store's upload pointed at from this store's receipt.
  const otherStore = { ...(await E.receipt('F04-K', '2026-12-10T07:33:00Z', 'DRV-0000000104', 'K')), storeId: 'F06' };
  // An upload from before the window (an old picture of someone else's record).
  const old = rcpt(at('2026-12-10T07:34:00Z'), 'F06', E.drive.file('DRV-0000000105', 'o.pdf', jpg('OLD')), { imagePath: await E.upload('LaLa', jpg('OLD'), { at: '2026-11-20T00:00:00Z' }) });
  // The upload and Drive file of a reimbursement (立替: QuickBooks 対象外) pointed at from a receipt.
  const rb = await E.receipt('F06', '2026-12-10T07:20:00Z', 'DRV-0000000106', 'RB');
  await E.app('F06', [{ id: 'rb1796900000000', storeId: 'F06', imagePath: rb.imagePath, driveFileId: 'DRV-0000000106', amount: 40 }], { kind: 'reimbursements' });
  const shared = rcpt(at('2026-12-10T07:35:00Z'), 'F06', 'DRV-0000000106', { imagePath: rb.imagePath });
  await E.app('F06', [notIt, noPath, noObj, otherStore, old, shared]);
  for (let i = 0; i < 3; i++) await E.worker();
  assert.equal(E.sent.length, 0, 'nothing is sent');
  assert.deepEqual((await E.ledger()).map(r => [r.drive_file_id, r.state, r.why]), [
    ['DRV-0000000101', 'skipped', 'original_mismatch'], ['DRV-0000000102', 'skipped', 'no_upload_record'], ['DRV-0000000103', 'skipped', 'no_upload_record'],
    ['DRV-0000000104', 'held', 'other_store_upload'], ['DRV-0000000105', 'skipped', 'upload_before_window'], ['DRV-0000000106', 'skipped', 'shared_original']]);
  assert.equal(E.drive.downloads, 1, 'only the one the database could tie was read from Drive');
  assert.equal((await E.q(`select count(*)::int n from invoice_qb_outbox`))[0].n, 0);
  // Asked directly with bytes, the database still refuses what it cannot tie (the worker is not trusted for it).
  assert.deepEqual(await E.db.rpc('invoice_app_receipt_put', { entry_id: noObj.id, store_id: 'F06', drive_file_id: 'DRV-0000000103', image_path: noObj.imagePath, sha256: 'd'.repeat(64) }),
    { state: 'skipped', why: 'no_upload_record', already: true, outbox_id: null });
  assert.deepEqual(await E.db.rpc('invoice_app_receipt_put', { entry_id: noObj.id, store_id: 'F06', drive_file_id: 'DRV-0000000199', image_path: noObj.imagePath, sha256: 'd'.repeat(64) }),
    { state: 'changed' }, 'a Drive file the receipt does not point at is never recorded or queued');
  assert.equal((await E.q(`select count(*)::int n from invoice_qb_outbox`))[0].n, 0);
});

test('Codex P1: a picture sent again goes — the old original\'s failure is not carried over; one read while it changed is not sent', async () => {
  const E = await setup();
  // ① The first picture is gone from Drive: recorded for that original only. Sent again with a good picture: it goes.
  const first = rcpt(at('2026-12-10T07:30:00Z'), 'F06', 'DRV-0000000201', { imagePath: await E.upload('LaLa', jpg('OLD1')) });
  await E.app('F06', [first]);
  await E.worker();
  assert.deepEqual((await E.ledger()).map(r => [r.drive_file_id, r.why]), [['DRV-0000000201', 'drive_missing']]);
  const again = await E.receipt('F06', '2026-12-10T07:30:00Z', 'DRV-0000000202', 'NEW1');
  await E.app('F06', [again], { updated: '2026-12-10T07:59:10Z' });
  await E.worker();
  assert.deepEqual(sentIds(E), ['DRV-0000000202']);
  // ② Sent again while the first picture is being read: the first is not queued, the second goes.
  const id2 = at('2026-12-10T07:31:00Z');
  const a = await E.receipt('F06', '2026-12-10T07:31:00Z', 'DRV-0000000211', 'OLD2');
  const b = await E.receipt('F06', '2026-12-10T07:31:00Z', 'DRV-0000000212', 'NEW2');
  await E.app('F06', [again, a], { updated: '2026-12-10T07:59:20Z' });
  E.drive.onDownload = async d => { if (d === 'DRV-0000000211') { E.drive.onDownload = null; await E.app('F06', [again, b], { updated: '2026-12-10T07:59:30Z' }); } };
  await E.worker();
  await E.worker();
  assert.deepEqual(sentIds(E), ['DRV-0000000202', 'DRV-0000000212'], 'the old picture is never sent');
  assert.deepEqual((await E.q(`select drive_file_id, state from invoice_app_receipts where entry_id = $1 order by drive_file_id`, [id2])).map(r => [r.drive_file_id, r.state]),
    [['DRV-0000000212', 'queued']], 'nothing recorded for the picture that changed while it was read');
});

test('Codex P1: queued but not sent yet when the picture is sent again (or the receipt deleted) — set aside at the send check, never sent', async () => {
  const E = await setup();
  const a = await E.receipt('F06', '2026-12-10T07:30:00Z', 'DRV-0000000301', 'OLD');
  await E.app('F06', [a]);
  // Queued (the Gmail send fails once: the row waits as an error to be tried again).
  E.mailer.fail = true;
  await E.worker();
  E.mailer.fail = false;
  assert.equal((await E.q(`select state from invoice_qb_outbox`))[0].state, 'error');
  // The picture is sent again; the app receipts are off for a moment, so only the QuickBooks step runs and meets the old row.
  const b = await E.receipt('F06', '2026-12-10T07:30:00Z', 'DRV-0000000302', 'NEW');
  await E.app('F06', [b], { updated: '2026-12-10T07:59:10Z' });
  await E.setting('app_receipt_qb', { enabled: false });
  await E.asOwner(() => E.pg.query(`update invoice_qb_outbox set next_at = now() - interval '1 second'`));
  await E.worker();
  assert.equal(E.sent.length, 0, 'the old picture is not sent');
  assert.deepEqual(await E.q(`select state, last_error from invoice_qb_outbox`), [{ state: 'cancelled', last_error: 'app_superseded' }]);
  assert.deepEqual((await E.ledger()).map(r => [r.drive_file_id, r.state, r.why]), [['DRV-0000000301', 'superseded', 'entry_changed']]);
  await E.setting('app_receipt_qb', { enabled: true });
  await E.worker();
  assert.deepEqual(sentIds(E), ['DRV-0000000302']);
  // A queued receipt deleted before it goes: set aside too.
  const c = await E.receipt('F06', '2026-12-10T07:35:00Z', 'DRV-0000000303', 'DEL');
  await E.app('F06', [b, c], { updated: '2026-12-10T07:59:20Z' });
  E.mailer.fail = true; await E.worker(); E.mailer.fail = false;
  await E.app('F06', [b, { ...c, _deleted: true }], { updated: '2026-12-10T07:59:30Z' });
  await E.asOwner(() => E.pg.query(`update invoice_qb_outbox set next_at = now() - interval '1 second' where state = 'error'`));
  await E.worker();
  assert.deepEqual(sentIds(E), ['DRV-0000000302']);
  const row = d => E.q(`select o.state, o.last_error from invoice_qb_outbox o join invoice_files f on f.id = o.file_id where f.drive_file_id = $1`, [d]);
  assert.deepEqual(await row('DRV-0000000303'), [{ state: 'cancelled', last_error: 'app_entry_deleted' }]);
  // Queued and still waiting when the new picture is read: the old row is set aside when the new one is queued.
  const d1 = await E.receipt('F06', '2026-12-10T07:36:00Z', 'DRV-0000000304', 'D1');
  await E.app('F06', [b, d1], { updated: '2026-12-10T07:59:40Z' });
  E.mailer.fail = true; await E.worker(); E.mailer.fail = false;
  const d2 = await E.receipt('F06', '2026-12-10T07:36:00Z', 'DRV-0000000305', 'D2');
  await E.app('F06', [b, d2], { updated: '2026-12-10T07:59:50Z' });
  await E.worker();
  assert.deepEqual(sentIds(E), ['DRV-0000000302', 'DRV-0000000305']);
  assert.deepEqual(await row('DRV-0000000304'), [{ state: 'cancelled', last_error: 'app_superseded' }]);
});

test('Codex P1 / Moto 2026-12-10「自動で送り直す」: a picture sent again after one went goes as a correction (訂正_); the same picture never twice; the same picture in place of one set aside goes once', async () => {
  const E = await setup();
  const a = await E.receipt('F06', '2026-12-10T07:30:00Z', 'DRV-0000000401', 'FIRST');
  await E.app('F06', [a]);
  await E.worker();
  assert.deepEqual(sentIds(E), ['DRV-0000000401']);
  const b = await E.receipt('F06', '2026-12-10T07:30:00Z', 'DRV-0000000402', 'CORRECTED');
  await E.app('F06', [b], { updated: '2026-12-10T07:59:10Z' });
  await E.worker(); await E.worker();
  assert.deepEqual(sentIds(E), ['DRV-0000000401', 'DRV-0000000402'], 'the correction goes by itself, once');
  assert.match(E.sent[1].subject, /^訂正_Crew_DRV-0000000402\.jpg FPQB-ID-DRV-0000000402 /, 'its name says it is a correction');
  const corr = await E.q(`select kind, data from invoice_qb_alerts where kind = 'app_receipt_correction'`);
  assert.equal(corr.length, 1, 'accounting is told once');
  const [al] = corr;
  assert.equal(al.data.name, '訂正_Crew_DRV-0000000402.jpg', 'accounting is told: the new picture');
  assert.deepEqual(al.data.previous.map(x => [x.name, x.state]), [['Crew_DRV-0000000401.jpg', 'sent']], 'and the earlier one already in QuickBooks');
  assert.deepEqual([al.data.store, al.data.entry, al.data.vendor, al.data.emp], ['F06', a.id, 'Synthetic Mart', 'Test Crew A']);
  // The list accounting reads (deploy/…/5_要確認の一覧_読むだけ.sql) shows it with the earlier picture.
  const list = (await E.pg.query(fs.readFileSync(new URL('../deploy/invoice-app-receipt-qb-v1266/5_要確認の一覧_読むだけ.sql', import.meta.url), 'utf8'))).rows;
  assert.deepEqual(list.map(x => [x['区分'], x['番号'], x['写真（Drive）'], x['業者'], x['送る状態']]), [['① 訂正を送った（前の写真の取り消しが要る）', a.id, '訂正_Crew_DRV-0000000402.jpg', 'Synthetic Mart', 'sent']]);
  assert.match(list[0]['前に送った写真'], /^Crew_DRV-0000000401\.jpg（版 1・sent /);
  assert.equal(list[0]['版'], 2);
  assert.match(list[0]['残す写真'], /^訂正_Crew_DRV-0000000402\.jpg（版 2・\$12\.34）$/);
  assert.equal(E.sent[1].attachment.name, '訂正_Crew_DRV-0000000402.jpg');
  assert.equal(Buffer.from(E.sent[1].attachment.bytes).toString('latin1'), jpg('CORRECTED').toString('latin1'));
  assert.deepEqual((await E.ledger()).map(r => [r.drive_file_id, r.state, r.why]), [['DRV-0000000401', 'queued', null], ['DRV-0000000402', 'queued', 'correction']],
    'the first stays as sent (not superseded)');
  assert.deepEqual((await E.q(`select o.state from invoice_qb_outbox o order by o.created_at`)).map(r => r.state), ['sent', 'sent']);
  // The same picture as the one that went, registered again in its place: never sent twice.
  const b2 = await E.receipt('F06', '2026-12-10T07:30:00Z', 'DRV-0000000405', 'CORRECTED');
  await E.app('F06', [b2], { updated: '2026-12-10T07:59:15Z' });
  await E.worker();
  assert.equal(E.sent.length, 2);
  assert.deepEqual((await E.q(`select state, why from invoice_app_receipts where drive_file_id = 'DRV-0000000405'`)), [{ state: 'skipped', why: 'same_content' }]);
  // The same bytes sent again (a new upload and Drive copy) after the first was set aside before it went: it goes, once, not as a correction.
  const c = await E.receipt('F06', '2026-12-10T07:40:00Z', 'DRV-0000000403', 'SAMEPIC');
  await E.app('F06', [b2, c], { updated: '2026-12-10T07:59:20Z' });
  E.mailer.fail = true; await E.worker(); E.mailer.fail = false;
  const c2 = await E.receipt('F06', '2026-12-10T07:40:00Z', 'DRV-0000000404', 'SAMEPIC');
  await E.app('F06', [b2, c2], { updated: '2026-12-10T07:59:30Z' });
  await E.worker();
  assert.deepEqual(sentIds(E), ['DRV-0000000401', 'DRV-0000000402', 'DRV-0000000404']);
  assert.match(E.sent[2].subject, /^Crew_DRV-0000000404\.jpg /, 'nothing of it went before: not a correction');
  assert.equal((await E.q(`select count(*)::int n from invoice_qb_outbox where sha256 = $1`, [sha(jpg('SAMEPIC'))]))[0].n, 1, 'one row for that picture, taken back');
});

test('Codex 23:23Z: a correction that has not gone yet is not called sent — no notice, the list says so; the notice comes once when it goes', async () => {
  const E = await setup();
  const a = await E.receipt('F06', '2026-12-10T07:30:00Z', 'DRV-0000001001', 'FIRST');
  await E.app('F06', [a]);
  await E.worker();
  assert.deepEqual(sentIds(E), ['DRV-0000001001']);
  const b = await E.receipt('F06', '2026-12-10T07:30:00Z', 'DRV-0000001002', 'CORRECTED');
  await E.app('F06', [b], { updated: '2026-12-10T07:59:10Z' });
  E.mailer.fail = true;
  await E.worker();
  E.mailer.fail = false;
  assert.deepEqual(sentIds(E), ['DRV-0000001001'], 'only the first picture went');
  const LIST = fs.readFileSync(new URL('../deploy/invoice-app-receipt-qb-v1266/5_要確認の一覧_読むだけ.sql', import.meta.url), 'utf8');
  const list = async () => (await E.pg.query(LIST)).rows.map(x => [x['区分'], x['送る状態']]);
  const told = async () => (await E.q(`select count(*)::int n from invoice_qb_alerts where kind = 'app_receipt_correction'`))[0].n;
  assert.deepEqual(await list(), [['① 訂正：まだ送れていない（もう一度送る）', 'error']]);
  assert.equal(await told(), 0, 'accounting is not told to cancel the only picture QuickBooks has');
  // the result not known yet (unknown), and waiting (pending): not "sent" either
  await E.asOwner(() => E.pg.query(`update invoice_qb_outbox set state = 'unknown' where state = 'error'`));
  assert.deepEqual(await list(), [['① 訂正：送ったか分からない（QuickBooks の台帳で確かめる）', 'unknown']]);
  await E.asOwner(() => E.pg.query(`update invoice_qb_outbox set state = 'pending', next_at = now() - interval '1 second' where state = 'unknown'`));
  assert.deepEqual(await list(), [['① 訂正：送る待ち', 'pending']]);
  assert.equal(await told(), 0);
  // tried again and it goes: told once, with the earlier picture
  await E.worker();
  assert.deepEqual(sentIds(E), ['DRV-0000001001', 'DRV-0000001002']);
  assert.deepEqual(await list(), [['① 訂正を送った（前の写真の取り消しが要る）', 'sent']]);
  const [al] = await E.q(`select data from invoice_qb_alerts where kind = 'app_receipt_correction'`);
  assert.equal(al.data.name, '訂正_Crew_DRV-0000001002.jpg');
  assert.deepEqual(al.data.previous.map(x => [x.name, x.state]), [['Crew_DRV-0000001001.jpg', 'sent']]);
  assert.ok(al.data.sent_at, 'with the time it went');
  await E.worker(); await E.worker();
  assert.equal(await told(), 1, 'once');
  // a first picture that goes (not a correction) makes no correction notice
  await E.app('F06', [b, await E.receipt('F06', '2026-12-10T07:40:00Z', 'DRV-0000001003', 'OTHER')], { updated: '2026-12-10T07:59:20Z' });
  await E.worker();
  assert.equal(await told(), 1);
});

test('Codex P2: Drive failing for the first three does not hold the fourth back', async () => {
  const E = await setup();
  const r = [];
  for (let i = 0; i < 4; i++) r.push(await E.receipt('F06', '2026-12-10T07:1' + i + ':00Z', 'DRV-000000050' + i, 'H' + i));
  for (let i = 0; i < 3; i++) E.drive.failing.add('DRV-000000050' + i);
  await E.app('F06', r);
  await E.worker(); await E.worker(); await E.worker();
  assert.deepEqual(sentIds(E), ['DRV-0000000503'], 'the fourth goes while the first three wait');
  assert.deepEqual((await E.ledger()).map(x => [x.drive_file_id, x.state]), [['DRV-0000000500', 'retry'], ['DRV-0000000501', 'retry'], ['DRV-0000000502', 'retry'], ['DRV-0000000503', 'queued']]);
  E.drive.failing.clear();
  await due(E);
  await E.worker();
  assert.equal(E.sent.length, 4);
});

test('Codex P2: two stores registering in the same millisecond — both go (a receipt is its store and its number)', async () => {
  const E = await setup();
  const iso = '2026-12-10T07:30:00Z';
  await E.app('F06', [await E.receipt('F06', iso, 'DRV-0000000601', 'S6')]);
  await E.app('F04-K', [await E.receipt('F04-K', iso, 'DRV-0000000602', 'S4')]);
  await E.worker(); await E.worker();
  assert.deepEqual(sentIds(E).sort(), ['DRV-0000000601', 'DRV-0000000602']);
  assert.deepEqual((await E.ledger()).map(r => [r.store_id, r.entry_id, r.state]), [['F04-K', at(iso), 'queued'], ['F06', at(iso), 'queued']]);
});

test('Codex 18:18Z P2: Drive failing for 35 tries and more does not stop the next receipt; each one goes once when Drive is back', async () => {
  const E = await setup();
  // a whole run of ones that keep failing (Codex 2026-12-18: one run takes up to APP_RECEIPT_PER_RUN), and one new receipt after them
  const N = APP_RECEIPT_PER_RUN, id = i => 'DRV-00000007' + String(i).padStart(2, '0');
  const r = [];
  for (let i = 0; i < N; i++) r.push(await E.receipt('F06', '2026-12-10T07:' + String(10 + i) + ':00Z', id(i), 'L' + i));
  for (let i = 0; i < N; i++) E.drive.failing.add(id(i));
  await E.app('F06', r);
  await E.worker();
  // a long outage: 40 tries already, due again
  await E.asOwner(() => E.pg.query(`update invoice_app_receipts set tries = 40, next_at = now() - interval '1 second'`));
  r.push(await E.receipt('F06', '2026-12-10T07:30:00Z', id(N), 'L' + N));
  await E.app('F06', r, { updated: '2026-12-10T07:59:10Z' });
  for (let i = 0; i < 3; i++) { const w = await E.worker(); assert.equal(w.status, 200); assert.ok(!w.body.stats.app_receipt_errors, JSON.stringify(w.body.stats)); await due(E); }
  assert.deepEqual(sentIds(E), [id(N)], 'the new one goes while the old ones keep failing (new ones first, even when a full run of old ones is due)');
  const t = await E.q(`select tries, next_at - now() < interval '61 minutes' capped from invoice_app_receipts where state = 'retry' order by drive_file_id`);
  assert.equal(t.length, N);
  assert.ok(t.every(x => x.tries > 40 && x.capped), JSON.stringify(t));
  E.drive.failing.clear();
  await due(E);
  await E.worker();
  assert.deepEqual(sentIds(E).slice(1).sort(), r.slice(0, N).map(x => x.driveFileId).sort(), 'each one once, in one run');
  assert.equal(E.sent.length, N + 1);
  // a person was told once about the ones that waited long (six tries and more)
  assert.equal((await E.q(`select count(*)::int n from invoice_qb_alerts where kind = 'app_receipt_not_sent'`))[0].n, 0, 'the tries jumped past six in this test');
});

test('Codex 18:18Z P2: the store folder is the app\'s (the store master\'s name, like the app writes it) besides the label; a folder that is neither is held and goes once put right and found not sent by hand (Codex 2026-12-19 #292 P1)', async () => {
  const E = await setup();
  // A store whose name has spaces: the app writes Waikiki_Garlic_Shack, the intake's label cannot hold "_".
  await E.asOwner(async () => {
    await E.pg.query(`insert into invoice_stores(store_id,label,root_folder_id,upload_folder_id,active,auto_post,aliases) values ('F03-G','Garlic-Shack','R3','U3',true,true,'{}')`);
    await E.pg.query(`insert into stores values ('F03-G', 'Waikiki Garlic Shack')`);
  });
  LABEL['F03-G'] = 'Waikiki_Garlic_Shack';
  await E.app('F03-G', [await E.receipt('F03-G', '2026-12-10T07:30:00Z', 'DRV-0000000801', 'GS')]);
  await E.worker();
  assert.deepEqual(sentIds(E), ['DRV-0000000801']);
  // A store renamed in the app after the label was set (Kaimuki → Totoya Kaimuki): held, told once, and goes when the store master says so.
  LABEL['F04-K'] = 'Totoya_Kaimuki';
  const k = await E.receipt('F04-K', '2026-12-10T07:31:00Z', 'DRV-0000000802', 'TK');
  await E.app('F04-K', [k]);
  await E.worker(); await due(E); await E.worker();
  assert.deepEqual(sentIds(E), ['DRV-0000000801']);
  assert.deepEqual((await E.q(`select state, why, tries, next_at from invoice_app_receipts where drive_file_id = 'DRV-0000000802'`)), [{ state: 'held', why: 'other_store_upload', tries: 1, next_at: null }],
    'held: not looked at again by itself');
  assert.equal(E.drive.downloads, 2, 'a held one is not read from Drive');
  const al = await E.q(`select data from invoice_qb_alerts where kind = 'app_receipt_not_sent'`);
  assert.deepEqual(al.map(x => [x.data.why, x.data.held, x.data.hold, x.data.entry]), [['other_store_upload', true, 'person', k.id]], 'told once');
  assert.match(noticeText({ kind: 'app_receipt_not_sent', data: al[0].data }).text, /このレシートは自動では送りません[\s\S]*手で送ったか（送っていないか）を Moto さんに伝えてください/);
  // Put right: still held (accounting may have sent it by hand meanwhile) — it goes once a person has found it was not sent.
  await E.asOwner(() => E.pg.query(`update stores set name = 'Totoya Kaimuki' where id = 'F04-K'`));
  await due(E);
  await E.worker();
  assert.deepEqual(sentIds(E), ['DRV-0000000801']);
  assert.deepEqual(await reconcile(E, k, 'not_sent'), { state: 'retry', why: 'released', decision: 'not_sent' });
  await E.worker();
  assert.deepEqual(sentIds(E), ['DRV-0000000801', 'DRV-0000000802']);
  await E.worker();
  assert.equal(E.sent.length, 2, 'once');
  LABEL['F04-K'] = 'Kaimuki';
  delete LABEL['F03-G'];
});

// Moto 2026-12-19 01:15 HST「オフィスのレシートもお願いします」(20270106090000). As in production: the intake has OFFICE (label Office) and the
// store master has no row for it, so the app's folder is OFFICE/ (its id); and some receipts are saved without a store (the list
// spl_invoices_, storeId '', the stores in splitStores, the picture in store/). Both failed on 20261231110000 (held / bad_value every run).
const officeSetup = async () => {
  const E = await setup();
  await E.asOwner(() => E.pg.query(`insert into invoice_stores(store_id,label,root_folder_id,upload_folder_id,active,auto_post,aliases) values ('OFFICE','Office','R0','U0',true,true,'{}')`));
  // A receipt saved without a store: its picture in store/ (saniStore('')), shared between the stores in splitStores.
  const noStore = async (iso, driveId, tag, split, extra = {}) => {
    const bytes = jpg(tag);
    const imagePath = await E.upload('store', bytes);
    E.drive.file(driveId, 'Crew_' + driveId + '.jpg', bytes);
    return rcpt(at(iso), '', driveId, { imagePath, splitStores: split, ...extra });
  };
  return { E, noStore };
};

test('Moto 2026-12-19「オフィスのレシートもお願いします」: OFFICE (no row in the store master: the app\'s folder is its id) and a receipt saved without a store (store/, its stores in splitStores) go; one with none of its stores in the intake does not', async () => {
  const { E, noStore } = await officeSetup();
  const office = await E.receipt('OFFICE', '2026-12-10T07:30:00Z', 'DRV-0000000951', 'OFC');
  await E.app('OFFICE', [office]);
  const shared = await noStore('2026-12-10T07:31:00Z', 'DRV-0000000952', 'NS1', ['F04-K', 'F06']);
  const outside = await noStore('2026-12-10T07:32:00Z', 'DRV-0000000953', 'NS2', ['F99', '']);
  await E.app('', [shared, outside]);
  const w = await E.worker();
  assert.equal(w.status, 200);
  assert.deepEqual(sentIds(E).sort(), ['DRV-0000000951', 'DRV-0000000952'], 'both go, in the same run');
  assert.equal(w.body.stats.app_receipt_errors || 0, 0, 'no error');
  assert.deepEqual((await E.ledger()).map(r => [r.store_id, r.drive_file_id, r.state, r.why]),
    [['OFFICE', 'DRV-0000000951', 'queued', null], ['', 'DRV-0000000952', 'queued', null], ['', 'DRV-0000000953', 'skipped', 'store_unknown']]);
  assert.deepEqual((await E.q(`select drive_file_id, store_id from invoice_files where source = 'app' order by drive_file_id`)).map(r => [r.drive_file_id, r.store_id]),
    [['DRV-0000000951', 'OFFICE'], ['DRV-0000000952', 'F04-K']], 'filed under its own store; without one, under the first of its stores the intake has');
  assert.equal((await E.q(`select count(*)::int n from invoice_qb_alerts`))[0].n, 0, 'nothing to tell (none of its stores in the intake is by design)');
  // Run again: nothing more.
  await E.worker();
  assert.equal(E.sent.length, 2);
});

test('Moto 2026-12-19: a receipt saved without a store is told with the stores it is shared between (not sent, and a correction)', async () => {
  const { E, noStore } = await officeSetup();
  const bad = await noStore('2026-12-10T07:30:00Z', 'DRV-0000000961', 'NB', ['F04-K', 'F06']);
  E.drive.file('DRV-0000000961', 'x.pdf', Buffer.from('%PDF other'), { mime: 'application/pdf' });   // not the upload
  const first = await noStore('2026-12-10T07:31:00Z', 'DRV-0000000962', 'N1', ['F06']);
  await E.app('', [bad, first]);
  await E.worker();
  assert.deepEqual(sentIds(E), ['DRV-0000000962']);
  const no = await E.q(`select data from invoice_qb_alerts where kind = 'app_receipt_not_sent'`);
  assert.deepEqual(no.map(x => [x.data.why, x.data.store, x.data.store_label, x.data.entry]), [['original_mismatch', '', 'Kaimuki・LaLa（店舗の指定なし）', bad.id]]);
  assert.match(noticeText({ kind: 'app_receipt_not_sent', data: no[0].data }).text, /・レシート：Kaimuki・LaLa（店舗の指定なし）・Synthetic Mart \$12\.34/);
  // A new picture of the receipt that went: it goes as a correction, and accounting is told with its stores.
  const again = await noStore('2026-12-10T07:31:00Z', 'DRV-0000000963', 'N2', ['F06']);
  await E.app('', [bad, again], { updated: '2026-12-10T07:59:10Z' });
  await E.worker(); await E.worker();
  assert.deepEqual(sentIds(E), ['DRV-0000000962', 'DRV-0000000963']);
  const corr = await E.q(`select data from invoice_qb_alerts where kind = 'app_receipt_correction'`);
  assert.deepEqual(corr.map(x => [x.data.store, x.data.store_label, x.data.entry, x.data.name]), [['', 'LaLa（店舗の指定なし）', first.id, '訂正_Crew_DRV-0000000963.jpg']]);
  assert.deepEqual((await E.ledger()).filter(r => r.state === 'queued').map(r => [r.store_id, r.drive_file_id, r.why]), [['', 'DRV-0000000962', null], ['', 'DRV-0000000963', 'correction']]);
});

test('Moto 2026-12-19: a folder named after a store\'s id is not taken when another store has that folder — held, told once (Codex 2026-12-19 #292 P1: until found not sent by hand)', async () => {
  const { E, noStore } = await officeSetup();
  // Another store whose name in the store master the app writes as OFFICE, and one it writes as store (a name with no letters it keeps).
  await E.asOwner(() => E.pg.query(`insert into stores values ('F98', 'OFFICE!'), ('F97', '本部')`));
  const office = await E.receipt('OFFICE', '2026-12-10T07:30:00Z', 'DRV-0000000971', 'OC');
  const shared = await noStore('2026-12-10T07:31:00Z', 'DRV-0000000972', 'NC', ['F06']);
  await E.app('OFFICE', [office]);
  await E.app('', [shared]);
  await E.worker();
  assert.equal(E.sent.length, 0);
  assert.deepEqual((await E.ledger()).map(r => [r.store_id, r.state, r.why]), [['OFFICE', 'held', 'other_store_upload'], ['', 'held', 'other_store_upload']]);
  // The other store's names put right and accounting found neither sent by hand: both go at the next run.
  await E.asOwner(() => E.pg.exec(`update stores set name = 'Ward' where id = 'F98'; update stores set name = 'Waikiki' where id = 'F97'`));
  await due(E);
  await E.worker();
  assert.equal(E.sent.length, 0, 'put right alone is not enough');
  for (const r of [office, shared]) assert.deepEqual(await reconcile(E, r, 'not_sent'), { state: 'retry', why: 'released', decision: 'not_sent' });
  await E.worker();
  assert.deepEqual(sentIds(E).sort(), ['DRV-0000000971', 'DRV-0000000972']);
  // A label is another store's folder too: another store labelled OFFICE takes it away from OFFICE.
  const { E: E2 } = await officeSetup();
  await E2.asOwner(() => E2.pg.query(`insert into invoice_stores(store_id,label,root_folder_id,upload_folder_id,active,auto_post,aliases) values ('F96','OFFICE','R9','U9',true,true,'{}')`));
  await E2.app('OFFICE', [await E2.receipt('OFFICE', '2026-12-10T07:30:00Z', 'DRV-0000000973', 'OL')]);
  await E2.worker();
  assert.equal(E2.sent.length, 0);
  assert.deepEqual((await E2.ledger()).map(r => [r.store_id, r.state, r.why]), [['OFFICE', 'held', 'other_store_upload']]);
  // Found not sent while the folder is still another store's: it is looked at again and held again (never sent), told no second time.
  assert.deepEqual(await reconcile(E2, (await E2.q(`select entry_id id, store_id "storeId", drive_file_id "driveFileId" from invoice_app_receipts`))[0], 'not_sent'),
    { state: 'retry', why: 'released', decision: 'not_sent' });
  await E2.worker();
  assert.equal(E2.sent.length, 0);
  assert.deepEqual((await E2.ledger()).map(r => [r.store_id, r.state, r.why]), [['OFFICE', 'held', 'other_store_upload']]);
  assert.equal((await E2.q(`select count(*)::int n from invoice_qb_alerts`))[0].n, 1);
});

// Codex 2026-12-19 #292 P1. As production has it until 20270106090000 is in (its rollback puts 20261231110000's put and notice back):
// OFFICE's receipts held as another store's folder (told "send it by hand if needed", looked at again every hour) and one not read for two
// hours (told the same) — both could still go by themselves afterwards, so a receipt sent by hand would have gone twice.
const MIG_OFFICE = fs.readFileSync(new URL('../supabase/migrations/20270106090000_invoice_app_receipt_office.sql', import.meta.url), 'utf8');
const BACK_OFFICE = fs.readFileSync(new URL('../db/invoice-app-receipt-office-rollback.sql', import.meta.url), 'utf8');
const runs = async (E, n) => { for (let i = 0; i < n; i++) { await E.worker(); await due(E); } };

test('Codex 2026-12-19 #292 P1: receipts told "not sent" before 20270106090000 (OFFICE held, one not read for two hours) are held when it is put in — none goes by itself; run again, nothing more is held', async () => {
  const { E } = await officeSetup();
  await E.asOwner(() => E.pg.exec(BACK_OFFICE));
  const o1 = await E.receipt('OFFICE', '2026-12-10T07:30:00Z', 'DRV-0000001001', 'H1');
  const o2 = await E.receipt('OFFICE', '2026-12-10T07:31:00Z', 'DRV-0000001002', 'H2');
  const slow = await E.receipt('F06', '2026-12-10T07:32:00Z', 'DRV-0000001003', 'H3');
  E.drive.failing.add(slow.driveFileId);
  await E.app('OFFICE', [o1, o2]);
  await E.app('F06', [slow]);
  await runs(E, 6);
  const fresh = await E.receipt('F06', '2026-12-10T07:33:00Z', 'DRV-0000001004', 'H4');     // tried again, nobody told
  E.drive.failing.add(fresh.driveFileId);
  await E.app('F06', [slow, fresh], { updated: '2026-12-10T07:59:30Z' });
  await E.worker();
  assert.equal(E.sent.length, 0);
  const told = await E.q(`select data from invoice_qb_alerts order by key`);
  assert.deepEqual(told.map(x => [x.data.entry, !!x.data.held, !!x.data.late]), [[slow.id, false, true], [o1.id, true, false], [o2.id, true, false]]);
  assert.deepEqual((await E.ledger()).map(r => [r.drive_file_id, r.state, r.why]), [[o1.driveFileId, 'retry', 'other_store_upload'],
    [o2.driveFileId, 'retry', 'other_store_upload'], [slow.driveFileId, 'retry', 'drive_unavailable'], [fresh.driveFileId, 'retry', 'drive_unavailable']]);
  await E.asOwner(() => E.pg.exec(MIG_OFFICE));
  assert.deepEqual((await E.ledger()).map(r => [r.drive_file_id, r.state, r.why]), [[o1.driveFileId, 'held', 'other_store_upload'],
    [o2.driveFileId, 'held', 'other_store_upload'], [slow.driveFileId, 'held', 'drive_unavailable'], [fresh.driveFileId, 'retry', 'drive_unavailable']],
    'held: the ones accounting was told about; the one nobody was told about goes on');
  assert.equal((await E.q(`select count(*)::int n from invoice_events where kind = 'app_receipt_held'`))[0].n, 3);
  // The words those got now read the same as a held one's: not by itself, tell Moto whether it was sent by hand.
  const t = noticeText({ kind: 'app_receipt_not_sent', data: told[1].data }).text;
  assert.match(t, /このレシートは自動では送りません[\s\S]*手で送ったか（送っていないか）を Moto さんに伝えてください/);
  assert.ok(!t.includes('店の名前が直れば'), 'never "it goes once the name is put right"');
  E.drive.failing.clear();
  await runs(E, 2);
  assert.deepEqual(sentIds(E), [fresh.driveFileId], 'only the one nobody was told about');
  assert.equal(E.drive.downloads, 2, 'the held ones are not read (the one that went: read, then sent)');
  // Told after the file (not read for two hours): it still goes by itself, and accounting is told not to send it by hand.
  const late = await E.receipt('F04-K', '2026-12-10T07:34:00Z', 'DRV-0000001005', 'H5');
  E.drive.failing.add(late.driveFileId);
  await E.app('F04-K', [late]);
  await runs(E, 6);
  const lt = (await E.q(`select data from invoice_qb_alerts where data->>'entry' = $1`, [late.id]))[0].data;
  assert.equal(lt.late, true);
  assert.match(noticeText({ kind: 'app_receipt_not_sent', data: lt }).text, /読めたら自動で送るので、手では送らないでください（二重になります）。急いで手で送るときは、送る前に Moto さんに伝えてください/);
  // The file run again holds nothing more: that one was told not to send by hand, and goes by itself.
  await E.asOwner(() => E.pg.exec(MIG_OFFICE));
  assert.deepEqual((await E.q(`select state from invoice_app_receipts where drive_file_id = $1`, [late.driveFileId])).map(r => r.state), ['retry']);
  assert.equal((await E.q(`select count(*)::int n from invoice_events where kind = 'app_receipt_held'`))[0].n, 3);
  E.drive.failing.clear();
  await runs(E, 2);
  assert.deepEqual(sentIds(E), [fresh.driveFileId, late.driveFileId]);
  assert.deepEqual((await E.ledger()).filter(r => r.state === 'held').map(r => r.drive_file_id), [o1.driveFileId, o2.driveFileId, slow.driveFileId], 'still held');
});

test('Codex 2026-12-19 #292 P1: a person decides a held one — manual_sent never goes, not_sent goes once, unknown waits; one still read again can be stopped before a hand send; nothing else can be decided', async () => {
  const { E } = await officeSetup();
  await E.asOwner(() => E.pg.exec(BACK_OFFICE));
  const o1 = await E.receipt('OFFICE', '2026-12-10T07:30:00Z', 'DRV-0000001101', 'D1');
  const o2 = await E.receipt('OFFICE', '2026-12-10T07:31:00Z', 'DRV-0000001102', 'D2');
  const o3 = await E.receipt('OFFICE', '2026-12-10T07:32:00Z', 'DRV-0000001103', 'D3');
  await E.app('OFFICE', [o1, o2, o3]);
  await E.worker();
  await E.asOwner(() => E.pg.exec(MIG_OFFICE));
  assert.deepEqual((await E.ledger()).map(r => r.state), ['held', 'held', 'held']);
  assert.deepEqual(await reconcile(E, o1, 'manual_sent'), { state: 'skipped', why: 'manual_sent', decision: 'manual_sent' });
  assert.deepEqual(await reconcile(E, o2, 'not_sent'), { state: 'retry', why: 'released', decision: 'not_sent' });
  assert.deepEqual(await reconcile(E, o3, 'unknown'), { state: 'held', why: 'other_store_upload', decision: 'unknown' });
  await runs(E, 2);
  assert.deepEqual(sentIds(E), [o2.driveFileId], 'only the one found not sent (OFFICE/ is its own folder now)');
  const rec = async r => (await E.q(`select reconcile from invoice_app_receipts where drive_file_id = $1`, [r.driveFileId]))[0].reconcile.map(x => [x.decision, x.by]);
  assert.deepEqual(await rec(o1), [['hold', '20270106090000'], ['manual_sent', 'Test Accounting']]);
  assert.deepEqual(await rec(o3), [['hold', '20270106090000'], ['unknown', 'Test Accounting']]);
  // not known, then found not sent: it goes, once
  assert.deepEqual(await reconcile(E, o3, 'not_sent', 'Test Accounting B'), { state: 'retry', why: 'released', decision: 'not_sent' });
  await runs(E, 2);
  assert.deepEqual(sentIds(E), [o2.driveFileId, o3.driveFileId]);
  // One still read again (Drive not answering; told not to send it by hand): stopped before a hand send.
  const s1 = await E.receipt('F06', '2026-12-10T07:40:00Z', 'DRV-0000001104', 'S1');
  const s2 = await E.receipt('F06', '2026-12-10T07:41:00Z', 'DRV-0000001105', 'S2');
  E.drive.failing.add(s1.driveFileId); E.drive.failing.add(s2.driveFileId);
  await E.app('F06', [s1, s2]);
  await E.worker();
  assert.deepEqual(await reconcile(E, s1, 'not_sent'), { error: 'not_held' }, 'nothing to release: it goes by itself');
  assert.deepEqual(await reconcile(E, s1, 'manual_sent'), { state: 'skipped', why: 'manual_sent', decision: 'manual_sent' });
  assert.deepEqual(await reconcile(E, s2, 'unknown'), { state: 'held', why: 'drive_unavailable', decision: 'unknown' });
  E.drive.failing.clear();
  await runs(E, 2);
  assert.equal(E.sent.length, 2, 'neither goes by itself');
  // What cannot be decided: changes nothing.
  assert.deepEqual(await reconcile(E, o2, 'manual_sent'), { error: 'not_held' }, 'one queued');
  assert.deepEqual(await reconcile(E, o1, 'not_sent'), { error: 'not_held' }, 'one decided');
  assert.deepEqual(await reconcile(E, { ...o3, id: 'inv1796999999999' }, 'not_sent'), { error: 'not_found' });
  assert.deepEqual(await reconcile(E, s2, 'maybe'), { error: 'bad_value' });
  assert.deepEqual(await reconcile(E, s2, 'not_sent', '  '), { error: 'bad_value' }, 'who checked is needed');
  assert.equal((await E.q(`select count(*)::int n from invoice_events where kind = 'app_receipt_reconciled'`))[0].n, 6);
  assert.deepEqual((await E.ledger()).map(r => [r.drive_file_id, r.state, r.why]), [[o1.driveFileId, 'skipped', 'manual_sent'], [o2.driveFileId, 'queued', null],
    [o3.driveFileId, 'queued', null], [s1.driveFileId, 'skipped', 'manual_sent'], [s2.driveFileId, 'held', 'drive_unavailable']]);
});

test('Codex 2026-12-19 #292 P2: the rollback stops what only the new rules sent and has not gone (other stores go on); a stopped one goes back to the ledger only when found not sent', async () => {
  const { E, noStore } = await officeSetup();
  const outbox = d => E.q(`select o.state, o.last_error, o.stop_requested_at is not null stop from invoice_qb_outbox o join invoice_files f on f.id = o.file_id where f.drive_file_id = $1`, [d]);
  const r3 = await E.receipt('OFFICE', '2026-12-10T07:30:00Z', 'DRV-0000001203', 'R3');                 // sent: stays sent
  await E.app('OFFICE', [r3]);
  await E.worker();
  const r4 = await noStore('2026-12-10T07:31:00Z', 'DRV-0000001204', 'R4', ['F06']);                     // the answer lost: unknown
  await E.app('', [r4]);
  E.mailer.lose = true; await E.worker(); E.mailer.lose = false;
  const r1 = await E.receipt('OFFICE', '2026-12-10T07:32:00Z', 'DRV-0000001201', 'R1');                 // failed, tried again later
  const r5 = await E.receipt('OFFICE', '2026-12-10T07:33:00Z', 'DRV-0000001205', 'R5');                 // being sent
  const r2 = await noStore('2026-12-10T07:34:00Z', 'DRV-0000001202', 'R2', ['F06']);                     // waiting
  const r6 = await E.receipt('F06', '2026-12-10T07:35:00Z', 'DRV-0000001206', 'R6');                    // failed, but the old rules send it too
  await E.app('OFFICE', [r3, r1, r5], { updated: '2026-12-10T07:59:10Z' });
  await E.app('', [r4, r2], { updated: '2026-12-10T07:59:10Z' });
  await E.app('F06', [r6]);
  E.mailer.fail = true; await E.worker(); E.mailer.fail = false;
  await E.asOwner(() => E.pg.exec(`
    update invoice_qb_outbox o set state = 'pending', attempts = 0, last_error = null, next_at = null from invoice_files f where f.id = o.file_id and f.drive_file_id = 'DRV-0000001202';
    update invoice_qb_outbox o set state = 'sending', reserved_by = 'synthetic', reserved_at = now() from invoice_files f where f.id = o.file_id and f.drive_file_id = 'DRV-0000001205';`));
  assert.deepEqual([...await outbox(r1.driveFileId), ...await outbox(r2.driveFileId), ...await outbox(r3.driveFileId), ...await outbox(r4.driveFileId),
    ...await outbox(r5.driveFileId), ...await outbox(r6.driveFileId)].map(o => o.state), ['error', 'pending', 'sent', 'unknown', 'sending', 'error']);
  const res = await E.asOwner(() => E.pg.exec(BACK_OFFICE));
  const list = res[res.length - 1].rows;
  assert.deepEqual(list.map(x => [x['店'], x['番号'], x['台帳']]), [['', r4.id, 'unknown'], ['', r2.id, 'pending'], ['OFFICE', r1.id, 'error'], ['OFFICE', r5.id, 'sending']]);
  assert.match(list[1]['したこと・すること'], /止めて照合待ちに/);
  assert.deepEqual(await outbox(r1.driveFileId), [{ state: 'cancelled', last_error: 'held', stop: false }]);
  assert.deepEqual(await outbox(r2.driveFileId), [{ state: 'cancelled', last_error: 'held', stop: false }]);
  assert.deepEqual((await outbox(r5.driveFileId)).map(o => [o.state, o.stop]), [['sending', true]], 'being sent: asked to stop');
  assert.deepEqual((await outbox(r6.driveFileId)).map(o => o.state), ['error'], 'another store: not stopped');
  assert.deepEqual((await E.ledger()).filter(r => r.state === 'held').map(r => [r.drive_file_id, r.why]), [[r1.driveFileId, 'office_rollback'], [r2.driveFileId, 'office_rollback']]);
  // The next run: the other store's goes; the stopped ones do not.
  await E.asOwner(() => E.pg.query(`update invoice_qb_outbox set next_at = now() - interval '1 second' where state in ('error', 'pending')`));
  await E.worker();
  assert.deepEqual(sentIds(E).filter(d => d !== r4.driveFileId), [r3.driveFileId, r6.driveFileId]);
  // Found not sent: back to the ledger as it was, sent once. Sent by hand: never.
  assert.deepEqual(await reconcile(E, r1, 'not_sent'), { state: 'queued', why: null, decision: 'not_sent' });
  assert.deepEqual(await reconcile(E, r2, 'manual_sent'), { state: 'skipped', why: 'manual_sent', decision: 'manual_sent' });
  await E.worker(); await E.worker();
  assert.deepEqual(sentIds(E).filter(d => d !== r4.driveFileId), [r3.driveFileId, r6.driveFileId, r1.driveFileId]);
  assert.deepEqual(await outbox(r2.driveFileId), [{ state: 'cancelled', last_error: 'held', stop: false }]);
  // Run again: nothing more is stopped; the ones left to look at are listed again.
  const again = await E.asOwner(() => E.pg.exec(BACK_OFFICE));
  assert.deepEqual(again[again.length - 1].rows.map(x => [x['番号'], x['台帳']]), [[r4.id, 'unknown'], [r5.id, 'sending']]);
  assert.deepEqual((await outbox(r1.driveFileId)).map(o => o.state), ['sent']);
});


// Codex 2026-12-20 #292 P1/P2: what accounting was told to send by hand, and what a stop request stopped, whatever became of it since.
// The list before and after the file (deploy/invoice-app-receipt-office/0_照合の一覧_読むだけ.sql) and the accounting list (v1266 kit, 5_).
const LIST0 = fs.readFileSync(new URL('../deploy/invoice-app-receipt-office/0_照合の一覧_読むだけ.sql', import.meta.url), 'utf8');
const LIST5 = fs.readFileSync(new URL('../deploy/invoice-app-receipt-qb-v1266/5_要確認の一覧_読むだけ.sql', import.meta.url), 'utf8');
const list0 = async E => (await E.asOwner(() => E.pg.query(LIST0))).rows;
const obOf = async (E, r) => (await E.q(`select o.id, o.state, o.last_error, o.stop_requested_at is not null stop from invoice_qb_outbox o
  join invoice_files f on f.id = o.file_id where f.drive_file_id = $1`, [r.driveFileId]))[0];
const lastOf = async (E, r) => { const x = (await E.q(`select reconcile from invoice_app_receipts where drive_file_id = $1`, [r.driveFileId]))[0].reconcile || [];
  return x.length ? x[x.length - 1].decision : null; };
// The worker that holds a send (reserved by 'synthetic'): it asks before it sends; told to stop, it records the stop (as qbSendOne does).
const workerStops = async (E, r) => {
  const o = await obOf(E, r);
  const c = await E.db.rpc('invoice_qb_send_context', { id: o.id, owner: 'synthetic' });
  assert.deepEqual(c, { ok: false, why: 'recon_cancelled' }, 'asked to stop: not sent');
  await E.db.rpc('invoice_qb_result', { id: o.id, state: 'error', error: c.why });
};
const sendingOf = (E, r) => E.asOwner(() => E.pg.query(`update invoice_qb_outbox o set state = 'sending', reserved_by = 'synthetic', reserved_at = now()
  from invoice_files f where f.id = o.file_id and f.drive_file_id = $1`, [r.driveFileId]));

test('Codex 2026-12-20 #292 P1: told "send it by hand" before the file and read since (its mail failed, waiting, being sent, the answer lost, sent) — none goes by itself again, one being sent or not known is decided only once known, and all are listed', async () => {
  const { E } = await officeSetup();
  await E.asOwner(() => E.pg.exec(BACK_OFFICE));
  const mk = (d, iso, tag) => E.receipt('F06', iso, d, tag);
  const a = await mk('DRV-0000001401', '2026-12-10T07:30:00Z', 'Q1');    // its mail failed (Codex's case)
  const b = await mk('DRV-0000001402', '2026-12-10T07:31:00Z', 'Q2');    // waiting
  const c = await mk('DRV-0000001403', '2026-12-10T07:32:00Z', 'Q3');    // being sent: stops before it goes
  const c2 = await mk('DRV-0000001404', '2026-12-10T07:33:00Z', 'Q4');   // being sent: it goes
  const d = await mk('DRV-0000001405', '2026-12-10T07:34:00Z', 'Q5');    // the answer lost (unknown)
  const e = await mk('DRV-0000001406', '2026-12-10T07:35:00Z', 'Q6');    // sent after accounting was told
  const told = [a, b, c, c2, d, e];
  for (const r of told) E.drive.failing.add(r.driveFileId);
  await E.app('F06', told);
  await runs(E, 6);
  assert.equal((await E.q(`select count(*)::int n from invoice_qb_alerts where key like '%:late'`))[0].n, 6, 'all six told: send it by hand if needed');
  E.drive.failing.delete(e.driveFileId);
  await E.worker();
  assert.deepEqual(sentIds(E), [e.driveFileId], 'read and sent before the file (as 20261231110000 does)');
  E.drive.failing.clear();
  const f = await mk('DRV-0000001407', '2026-12-10T07:36:00Z', 'Q7');    // nobody told: goes as usual
  await E.app('F06', [...told, f], { updated: '2026-12-10T07:59:30Z' });
  await due(E);
  E.mailer.fail = true; await E.worker(); E.mailer.fail = false;
  assert.deepEqual((await E.ledger()).map(r => r.state), ['queued', 'queued', 'queued', 'queued', 'queued', 'queued', 'queued']);
  await E.asOwner(() => E.pg.exec(`
    update invoice_qb_outbox o set state = 'pending', next_at = null from invoice_files f where f.id = o.file_id and f.drive_file_id = 'DRV-0000001402';
    update invoice_qb_outbox o set state = 'unknown', last_error = 'send_unknown', next_at = null from invoice_files f where f.id = o.file_id and f.drive_file_id = 'DRV-0000001405';`));
  await sendingOf(E, c); await sendingOf(E, c2);
  assert.deepEqual(await Promise.all(told.map(r => obOf(E, r).then(o => o.state))), ['error', 'pending', 'sending', 'sending', 'unknown', 'sent']);
  // The list before the file: all six told, with what the file does to each; never the one nobody was told about.
  const before = await list0(E);
  assert.deepEqual(before.map(x => [x['番号'], x['台帳']]), told.map((r, i) => [r.id, ['error', 'pending', 'sending', 'sending', 'unknown', 'sent'][i]]));
  const does = x => /^この SQL で送る待ちから外して照合待ちに/.test(x) ? 'hold' : /^この SQL で止める合図/.test(x) ? 'stop' : /^もう自動で送った/.test(x) ? 'check' : x;
  assert.deepEqual(before.map(x => does(x['すること'])), ['hold', 'hold', 'stop', 'stop', 'stop', 'check']);
  await E.asOwner(() => E.pg.exec(MIG_OFFICE));
  // In: waiting or failed → held, its mail set aside; being sent or not known → asked to stop; sent → checked; the untold one is left alone.
  assert.deepEqual((await E.ledger()).map(r => [r.drive_file_id, r.state]), [[a.driveFileId, 'held'], [b.driveFileId, 'held'], [c.driveFileId, 'queued'],
    [c2.driveFileId, 'queued'], [d.driveFileId, 'queued'], [e.driveFileId, 'queued'], [f.driveFileId, 'queued']]);
  assert.deepEqual(await Promise.all([...told, f].map(r => obOf(E, r).then(o => [o.state, o.last_error, o.stop]))), [['cancelled', 'held', false], ['cancelled', 'held', false],
    ['sending', 'send_failed', true], ['sending', 'send_failed', true], ['unknown', 'send_unknown', true], ['sent', null, false], ['error', 'send_failed', false]]);
  assert.deepEqual(await Promise.all([...told, f].map(r => lastOf(E, r))), ['hold', 'hold', 'stop', 'stop', 'stop', 'check', null]);
  const ev = async k => (await E.q(`select count(*)::int n from invoice_events where kind = $1`, [k]))[0].n;
  assert.deepEqual([await ev('app_receipt_held'), await ev('app_receipt_stop_requested'), await ev('app_receipt_check')], [2, 3, 1]);
  assert.deepEqual((await list0(E)).map(x => x['番号']), told.map(r => r.id), 'the list after: the same six');
  // The accounting list shows the ones waiting for a person (③), whatever their send is doing.
  const l5 = (await E.asOwner(() => E.pg.query(LIST5))).rows.filter(x => x['区分'].startsWith('③'));
  assert.deepEqual(l5.map(x => [x['番号'], x['区分']]), [[a.id, '③ 照合待ち（自動では送らない）'], [b.id, '③ 照合待ち（自動では送らない）'],
    [c.id, '③ 照合待ち（送信中・止める合図）'], [c2.id, '③ 照合待ち（送信中・止める合図）'], [d.id, '③ 照合待ち（結果不明・止める合図）'], [e.id, '③ 照合待ち（自動で送った・二重かを確かめる）']]);
  // Codex's case: sent by hand is taken (it was refused before) and never goes.
  assert.deepEqual(await reconcile(E, a, 'manual_sent'), { state: 'skipped', why: 'manual_sent', decision: 'manual_sent' });
  // Being sent or not known: decided only once known (nothing changes).
  for (const r of [c, c2, d]) for (const dec of ['manual_sent', 'not_sent']) assert.deepEqual(await reconcile(E, r, dec), { error: 'not_settled' }, r.id + ' ' + dec);
  await workerStops(E, c);                                                                                     // stopped before it went
  await E.db.rpc('invoice_qb_result', { id: (await obOf(E, c2)).id, state: 'sent', message_id: '<synthetic-c2@x>' });   // it had gone
  await E.db.rpc('invoice_qb_result', { id: (await obOf(E, d)).id, state: 'pending', actor: OFFICE });       // a person: not sent → set aside, not sent again
  assert.deepEqual(await Promise.all([c, c2, d].map(r => obOf(E, r).then(o => [o.state, o.last_error]))), [['cancelled', 'recon_cancelled'], ['sent', null],
    ['cancelled', 'recon_cancelled']]);
  assert.deepEqual((await list0(E)).map(x => [x['番号'], x['すること'].slice(0, 6)]), [[b.id, '照合待ち（自'], [c.id, '止めた（送る'], [c2.id, '自動で送った'],
    [d.id, '止めた（送る'], [e.id, '自動で送った']]);
  // Found not sent: the set aside and the stopped one go back to the ledger and go once; the one that went is not sent again.
  assert.deepEqual(await reconcile(E, b, 'not_sent'), { state: 'queued', why: null, decision: 'not_sent' });
  assert.deepEqual(await reconcile(E, c, 'not_sent'), { state: 'queued', why: null, decision: 'not_sent' });
  assert.deepEqual(await obOf(E, c).then(o => [o.state, o.stop]), ['pending', false]);
  assert.deepEqual(await reconcile(E, c2, 'not_sent'), { state: 'queued', why: null, decision: 'not_sent' });
  assert.deepEqual(await reconcile(E, d, 'manual_sent'), { state: 'skipped', why: 'manual_sent', decision: 'manual_sent' });
  // Sent by hand after it went by itself: QuickBooks has it twice (accounting removes one); nothing is sent again.
  assert.deepEqual(await reconcile(E, e, 'manual_sent'), { state: 'queued', why: null, decision: 'manual_sent', double: true });
  assert.deepEqual(await list0(E), [], 'nothing left to decide');
  await E.asOwner(() => E.pg.query(`update invoice_qb_outbox set next_at = now() - interval '1 second' where state in ('error', 'pending')`));
  await E.worker(); await E.worker();
  assert.deepEqual(sentIds(E).slice(1).sort(), [b.driveFileId, c.driveFileId, f.driveFileId].sort(), 'only the ones found not sent, and the one nobody was told about');
  assert.equal(new Set(sentIds(E)).size, E.sent.length, 'none twice');
  assert.deepEqual(await Promise.all([a, d].map(r => obOf(E, r).then(o => o.state))), ['cancelled', 'cancelled'], 'sent by hand: never by this system');
  // Back and in again (the file then looks at what was told once more): what a person decided stays decided — nothing is held, asked to
  // stop or checked again.
  await E.asOwner(() => E.pg.exec(BACK_OFFICE));
  await E.asOwner(() => E.pg.exec(MIG_OFFICE));
  assert.deepEqual([await ev('app_receipt_held'), await ev('app_receipt_stop_requested'), await ev('app_receipt_check')], [2, 3, 1]);
  assert.deepEqual(await list0(E), []);
});

test('Codex 2026-12-20 #292 P2: one being sent when the rollback stops it and stopped before it went is listed and goes once when found not sent; one that went, or is not known yet, is not sent again', async () => {
  const { E } = await officeSetup();
  const r1 = await E.receipt('OFFICE', '2026-12-10T07:30:00Z', 'DRV-0000001501', 'P1');   // stopped before it went
  const r2 = await E.receipt('OFFICE', '2026-12-10T07:31:00Z', 'DRV-0000001502', 'P2');   // it went
  const r3 = await E.receipt('OFFICE', '2026-12-10T07:32:00Z', 'DRV-0000001503', 'P3');   // its answer lost
  await E.app('OFFICE', [r1, r2, r3]);
  E.mailer.fail = true; await E.worker(); E.mailer.fail = false;
  await sendingOf(E, r1); await sendingOf(E, r2);
  await E.asOwner(() => E.pg.query(`update invoice_qb_outbox o set state = 'unknown', last_error = 'send_unknown' from invoice_files f where f.id = o.file_id
    and f.drive_file_id = $1`, [r3.driveFileId]));
  const res = await E.asOwner(() => E.pg.exec(BACK_OFFICE));
  const list = res[res.length - 1].rows;
  assert.deepEqual(list.map(x => [x['番号'], x['台帳']]), [[r1.id, 'sending'], [r2.id, 'sending'], [r3.id, 'unknown']]);
  assert.match(list[2]['したこと・すること'], /結果不明：止める合図（送ったと分かるまで送り直さない）/);
  assert.deepEqual(await Promise.all([r1, r2, r3].map(r => obOf(E, r).then(o => [o.state, o.stop]))), [['sending', true], ['sending', true], ['unknown', true]]);
  assert.deepEqual(await Promise.all([r1, r2, r3].map(r => lastOf(E, r))), ['stop', 'stop', 'stop'], 'each waits for a person on its row');
  assert.deepEqual((await E.ledger()).map(r => r.state), ['queued', 'queued', 'queued']);
  await workerStops(E, r1);                                                                                     // (Codex's case)
  await E.db.rpc('invoice_qb_result', { id: (await obOf(E, r2)).id, state: 'sent', message_id: '<synthetic-r2@x>' });
  // The rollback run again lists them as they are now; nothing is asked twice.
  const again = await E.asOwner(() => E.pg.exec(BACK_OFFICE));
  assert.deepEqual(again[again.length - 1].rows.map(x => [x['番号'], x['台帳'], x['したこと・すること'].slice(0, 6)]),
    [[r1.id, 'cancelled', '止めた（送る'], [r2.id, 'sent', '送った：経理'], [r3.id, 'unknown', '結果不明：送']]);
  assert.equal((await E.q(`select count(*)::int n from invoice_events where kind = 'app_receipt_stop_requested'`))[0].n, 3);
  // The file again: all three listed; the one not known is decided only once known; the stopped one goes once; the one that went does not.
  await E.asOwner(() => E.pg.exec(MIG_OFFICE));
  assert.deepEqual((await list0(E)).map(x => [x['番号'], x['台帳']]), [[r1.id, 'cancelled（recon_cancelled）'], [r2.id, 'sent'], [r3.id, 'unknown・止める合図']]);
  assert.deepEqual(await reconcile(E, r3, 'not_sent'), { error: 'not_settled' });
  assert.deepEqual(await reconcile(E, r1, 'not_sent'), { state: 'queued', why: null, decision: 'not_sent' });
  assert.deepEqual(await reconcile(E, r2, 'not_sent'), { state: 'queued', why: null, decision: 'not_sent' });
  await E.worker(); await E.worker();
  assert.deepEqual(sentIds(E), [r1.driveFileId], 'the stopped one, once; the one that went: not again; the one not known: not');
  // Found later in the sent mail: it went; decided not sent by hand, it stays as it was sent.
  await E.db.rpc('invoice_qb_result', { id: (await obOf(E, r3)).id, state: 'sent', actor: OFFICE });
  assert.deepEqual(await reconcile(E, r3, 'not_sent'), { state: 'queued', why: null, decision: 'not_sent' });
  assert.deepEqual(await list0(E), []);
  await E.worker();
  assert.deepEqual(sentIds(E), [r1.driveFileId]);
  // A queued one nobody asked about: "unknown" stops it first (set aside, or asked to stop while it is being sent).
  const r4 = await E.receipt('F06', '2026-12-10T07:33:00Z', 'DRV-0000001504', 'P4');
  await E.app('F06', [r4]);
  E.mailer.fail = true; await E.worker(); E.mailer.fail = false;
  assert.deepEqual(await reconcile(E, r4, 'not_sent'), { error: 'not_held' }, 'nothing to release');
  assert.deepEqual(await reconcile(E, r4, 'unknown'), { state: 'held', why: null, decision: 'unknown' });
  assert.deepEqual(await obOf(E, r4).then(o => [o.state, o.last_error]), ['cancelled', 'held']);
  assert.deepEqual(await reconcile(E, r4, 'not_sent'), { state: 'queued', why: null, decision: 'not_sent' });
  await E.asOwner(() => E.pg.query(`update invoice_qb_outbox set next_at = now() - interval '1 second' where state = 'pending'`));
  await E.worker();
  assert.deepEqual(sentIds(E), [r1.driveFileId, r4.driveFileId]);
  // One being sent when accounting says "not known": asked to stop (it never goes before a person finds it was not sent).
  const r5 = await E.receipt('F06', '2026-12-10T07:34:00Z', 'DRV-0000001505', 'P5');
  await E.app('F06', [r5]);
  E.mailer.fail = true; await E.worker(); E.mailer.fail = false;
  await sendingOf(E, r5);
  assert.deepEqual(await reconcile(E, r5, 'unknown'), { state: 'queued', why: null, decision: 'unknown' });
  assert.deepEqual(await obOf(E, r5).then(o => [o.state, o.stop]), ['sending', true], 'asked to stop while it is being sent');
  assert.deepEqual(await reconcile(E, r5, 'not_sent'), { error: 'not_settled' }, 'decided only once its send is known');
  await workerStops(E, r5);
  assert.deepEqual(await obOf(E, r5).then(o => [o.state, o.last_error]), ['cancelled', 'recon_cancelled']);
  assert.deepEqual(await reconcile(E, r5, 'not_sent'), { state: 'queued', why: null, decision: 'not_sent' });
  await E.asOwner(() => E.pg.query(`update invoice_qb_outbox set next_at = now() - interval '1 second' where state = 'pending'`));
  await E.worker();
  assert.deepEqual(sentIds(E), [r1.driveFileId, r4.driveFileId, r5.driveFileId], 'it goes once, after it was found not sent');
});

test('Codex 2026-12-19 #292 P2: a receipt saved without a store is told and listed with all its stores, up to the last one', async () => {
  const { E, noStore } = await officeSetup();
  await E.asOwner(() => E.pg.exec(`insert into invoice_stores(store_id,label,root_folder_id,upload_folder_id,active,auto_post,aliases) values
    ('F01','ToriTon-Waikiki','R01','U01',true,true,'{}'),('F02','Tenkichi-Ward','R02','U02',true,true,'{}'),
    ('F05','Marujuu-Hamburg','R05','U05',true,true,'{}'),('F03','Five-Star-Poke','R03','U03',true,true,'{}')`));
  const all = ['F01', 'F02', 'F05', 'F03', 'F04-K', 'F06'];
  const label = 'ToriTon-Waikiki・Tenkichi-Ward・Marujuu-Hamburg・Five-Star-Poke・Kaimuki・LaLa（店舗の指定なし）';
  const bad = await noStore('2026-12-10T07:30:00Z', 'DRV-0000001301', 'LB', all);
  E.drive.file(bad.driveFileId, 'x.pdf', Buffer.from('%PDF other'), { mime: 'application/pdf' });   // not the upload: told, not sent
  const slow = await noStore('2026-12-10T07:31:00Z', 'DRV-0000001302', 'LS', all);
  E.drive.failing.add(slow.driveFileId);
  await E.app('', [bad, slow]);
  await E.worker();
  const al = await E.q(`select data from invoice_qb_alerts where kind = 'app_receipt_not_sent'`);
  assert.deepEqual(al.map(x => x.data.store_label), [label]);
  assert.ok(label.length > 30);
  assert.ok(noticeText({ kind: 'app_receipt_not_sent', data: al[0].data }).text.includes('・レシート：' + label + '・Synthetic Mart $12.34'), 'up to the last store');
  // The accounting list (deploy/invoice-app-receipt-qb-v1266/5_要確認の一覧_読むだけ.sql): 店 is the stores, never empty.
  assert.deepEqual(await reconcile(E, slow, 'unknown'), { state: 'held', why: 'drive_unavailable', decision: 'unknown' });
  const LIST = fs.readFileSync(new URL('../deploy/invoice-app-receipt-qb-v1266/5_要確認の一覧_読むだけ.sql', import.meta.url), 'utf8');
  const rows = (await E.asOwner(() => E.pg.query(LIST))).rows;
  assert.deepEqual(rows.map(r => [r['区分'], r['店'], r['番号']]), [['② 送らない', label, bad.id], ['③ 照合待ち（自動では送らない）', label, slow.id]]);
});

test('accounting is told about a receipt that does not go by itself (once), not about what is by design', async () => {
  const E = await setup();
  const bad = await E.receipt('F06', '2026-12-10T07:30:00Z', 'DRV-0000000901', 'UP');
  E.drive.file('DRV-0000000901', 'x.pdf', Buffer.from('%PDF other'), { mime: 'application/pdf' });   // not the upload
  const office = await E.receipt('OFFICE', '2026-12-10T07:31:00Z', 'DRV-0000000902', 'OF');         // a store the intake does not have: by design
  const slow = await E.receipt('F06', '2026-12-10T07:32:00Z', 'DRV-0000000903', 'SL');
  E.drive.failing.add('DRV-0000000903');
  await E.app('F06', [bad, slow]);
  await E.app('OFFICE', [office]);
  for (let i = 0; i < 7; i++) { await E.worker(); await due(E); }
  const al = await E.q(`select kind, data from invoice_qb_alerts order by created_at`);
  assert.deepEqual(al.map(x => [x.kind, x.data.why, !!x.data.late, x.data.entry]),
    [['app_receipt_not_sent', 'original_mismatch', false, bad.id], ['app_receipt_not_sent', 'drive_unavailable', true, slow.id]]);
  assert.equal(al[0].data.vendor, 'Synthetic Mart');
  assert.equal(E.sent.length, 0);
  // By mail only (Moto 2026-12-10 09:20 HST「Gmail だけ・LINE は後から」): LINE is off unless app_receipt_qb.line is turned on.
  assert.deepEqual((await E.q(`select email_state, line_state from invoice_qb_alerts order by created_at`)).map(x => [x.email_state === 'off', x.line_state]), [[false, 'off'], [false, 'off']]);
  await E.setting('app_receipt_qb', { line: true });
  const later = await E.receipt('F06', '2026-12-10T07:33:00Z', 'DRV-0000000904', 'LT');
  E.drive.file('DRV-0000000904', 'y.pdf', Buffer.from('%PDF other 2'), { mime: 'application/pdf' });
  await E.app('F06', [bad, slow, later], { updated: '2026-12-10T07:59:40Z' });
  await E.worker();
  // (no LINE route in this test: the LINE step marks it skipped — it was meant for LINE, not left off)
  assert.deepEqual((await E.q(`select line_state <> 'off' meant from invoice_qb_alerts where data->>'entry' = $1`, [later.id])).map(x => x.meant), [true], 'LINE once turned on');
  await assert.rejects(E.db.rpc('invoice_app_receipt_notice', { kind: 'first_sent', key: 'x', data: {} }), /bad_value/);
});

test('a receipt already in the sent mail (sent before by hand or another sender with the same marks) is recorded, not sent again', async () => {
  const E = await setup();
  const b = jpg('PREV');
  const to = (await E.q(`select value->>'to' t from invoice_settings where key='qb'`))[0].t;
  const key = 'qb-' + sha(b) + '-' + crypto.createHash('md5').update(to).digest('hex');
  E.sent.push({ idempotencyKey: key, to, subject: 'earlier' });
  await E.app('F06', [await E.receipt('F06', '2026-12-10T07:50:00Z', 'DRV-0000000050', 'PREV')]);
  await E.worker();
  assert.equal(E.sent.length, 1, 'not sent again');
  assert.equal((await E.q(`select state from invoice_qb_outbox`))[0].state, 'sent');
});

test('the send check: an app receipt goes only as an archived original still on its receipt; an unposted Drive invoice still waits; the switch off stops new ones', async () => {
  const E = await setup();
  const rc = await E.receipt('F06', '2026-12-10T07:55:00Z', 'DRV-0000000060', 'R');
  await E.app('F06', [rc]);
  const put = extra => E.db.rpc('invoice_app_receipt_put', { entry_id: rc.id, store_id: 'F06', drive_file_id: 'DRV-0000000060', image_path: rc.imagePath, ...extra });
  // Queue it, then make the original something the intake would read: it is not sent.
  await E.setting('qb', { enabled: false });
  assert.equal((await put({ sha256: 'a'.repeat(64) })).state, 'waiting');
  await E.setting('qb', { enabled: true });
  assert.deepEqual(await put({}), { state: 'read' }, 'nothing recorded before the bytes are read');
  const r = await put({ sha256: sha(jpg('R')), name: 'r.jpg' });
  assert.equal(r.state, 'queued');
  const ctx = async () => {
    await E.asOwner(() => E.pg.query(`update invoice_qb_outbox set state='sending', reserved_by='t', reserved_at=now() where id=$1`, [r.outbox_id]));
    const c = await E.db.rpc('invoice_qb_send_context', { id: r.outbox_id, owner: 't' });
    await E.asOwner(() => E.pg.query(`update invoice_qb_outbox set state='pending', reserved_by=null, reserved_at=null where id=$1`, [r.outbox_id]));
    return c;
  };
  assert.equal((await ctx()).ok, true);
  assert.equal((await ctx()).file.drive_file_id, 'DRV-0000000060');
  for (const st of ['pending', 'posted', 'review']) {
    await E.asOwner(() => E.pg.query(`update invoice_files set intake_status=$1 where drive_file_id='DRV-0000000060'`, [st]));
    assert.deepEqual(await ctx(), { ok: false, why: 'not_posted' }, 'an app receipt goes only as an archived original, not ' + st);
  }
  await E.asOwner(() => E.pg.query(`update invoice_files set intake_status='archived' where drive_file_id='DRV-0000000060'`));
  // The receipt as the app keeps it now: on another original, deleted, or its number twice in the list → not this row.
  await E.app('F06', [{ ...rc, driveFileId: 'DRV-0000000069' }]);
  assert.deepEqual(await ctx(), { ok: false, why: 'app_superseded' });
  await E.app('F06', [{ ...rc, _deleted: true }]);
  assert.deepEqual(await ctx(), { ok: false, why: 'app_entry_deleted' });
  await E.app('F06', [rc, rc]);
  assert.deepEqual(await ctx(), { ok: false, why: 'app_superseded' }, 'the number twice in the list');
  await E.app('F06', [rc]);
  await E.worker();
  assert.equal(E.sent.length, 1);
  // A Drive original that is archived (a past original) is never sent by the same check.
  const [ob] = await E.asOwner(async () => {
    const [bf] = (await E.pg.query(`insert into invoice_files(drive_file_id, store_id, source, original_name, current_name, current_sha256, intake_status, drive_created_at)
      values ('DRV-0000000061','F06','backfill','b.pdf','b.pdf',$1,'archived', now()) returning id`, ['b'.repeat(64)])).rows;
    await E.pg.query(`insert into invoice_qb_outbox(file_id, sha256, to_address, route, attempt_key) select $1, $2, value->>'to', 'invoice-intake', 'qb-bf' from invoice_settings where key='qb'`, [bf.id, 'b'.repeat(64)]);
    return (await E.pg.query(`update invoice_qb_outbox set state='sending', reserved_by='t', reserved_at=now() where attempt_key='qb-bf' returning id`)).rows;
  });
  assert.deepEqual(await E.db.rpc('invoice_qb_send_context', { id: ob.id, owner: 't' }), { ok: false, why: 'not_posted' });
  // Off again: nothing new is queued (what is already queued is the ledger's, as for any row).
  await E.setting('app_receipt_qb', { enabled: false });
  await E.app('F06', [rc, await E.receipt('F06', '2026-12-10T07:58:00Z', 'DRV-0000000062', 'S')], { updated: '2026-12-10T07:59:50Z' });
  await E.worker();
  assert.equal((await E.q(`select count(*)::int n from invoice_app_receipts where drive_file_id='DRV-0000000062'`))[0].n, 0);
});

test('the set-aside is only for the sender that holds an app receipt\'s row', async () => {
  const E = await setup();
  const rc = await E.receipt('F06', '2026-12-10T07:55:00Z', 'DRV-0000000070', 'W');
  await E.app('F06', [rc]);
  const r = await E.db.rpc('invoice_app_receipt_put', { entry_id: rc.id, store_id: 'F06', drive_file_id: 'DRV-0000000070', image_path: rc.imagePath, sha256: sha(jpg('W')) });
  await assert.rejects(E.db.rpc('invoice_app_receipt_set_aside', { id: r.outbox_id, owner: 't', why: 'content_changed' }), /bad_value/);
  assert.deepEqual(await E.db.rpc('invoice_app_receipt_set_aside', { id: r.outbox_id, owner: 't', why: 'app_superseded' }), { ok: false }, 'not reserved');
  await E.asOwner(() => E.pg.query(`update invoice_qb_outbox set state='sending', reserved_by='t', reserved_at=now() where id=$1`, [r.outbox_id]));
  assert.deepEqual(await E.db.rpc('invoice_app_receipt_set_aside', { id: r.outbox_id, owner: 'other', why: 'app_superseded' }), { ok: false }, 'another sender');
  assert.deepEqual(await E.db.rpc('invoice_app_receipt_set_aside', { id: r.outbox_id, owner: 't', why: 'app_superseded' }), { ok: true });
  assert.deepEqual(await E.q(`select state, last_error from invoice_qb_outbox`), [{ state: 'cancelled', last_error: 'app_superseded' }]);
});

test('the browser keys cannot call the new functions or read the table', async () => {
  const E = await setup();
  await E.pg.query('reset role');
  const fn = (await E.pg.query(`select p.proname from pg_proc p where p.pronamespace='public'::regnamespace and p.proname like 'invoice\\_app\\_receipt\\_%'
    and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))`)).rows;
  assert.deepEqual(fn, []);
  // nine, and the decision on a held one (20270106090000, Codex 2026-12-19 #292)
  assert.equal((await E.pg.query(`select count(*)::int n from pg_proc p where p.pronamespace='public'::regnamespace and p.proname like 'invoice\\_app\\_receipt\\_%'`)).rows[0].n, 10);
  const t = (await E.pg.query(`select relrowsecurity, has_table_privilege('anon', 'public.invoice_app_receipts', 'select') anon,
    has_table_privilege('authenticated', 'public.invoice_app_receipts', 'select') auth from pg_class where relname='invoice_app_receipts'`)).rows[0];
  assert.deepEqual(t, { relrowsecurity: true, anon: false, auth: false });
});

// ---------------------------------------------------------------- Codex 2026-12-18 (#281, a561d664)
const LIST_SQL = fs.readFileSync(new URL('../deploy/invoice-app-receipt-qb-v1266/5_要確認の一覧_読むだけ.sql', import.meta.url), 'utf8');
const corrections = E => E.q(`select key, data from invoice_qb_alerts where kind = 'app_receipt_correction' order by created_at, key`);
const corrList = async E => (await E.pg.query(LIST_SQL)).rows.filter(x => String(x['区分']).startsWith('①'));
const sendAt = (E, iso, id, tag, total, updated) => E.receipt('F06', iso, id, tag, { total }).then(r => E.app('F06', [r], { updated }).then(() => r));

test('Codex 2026-12-18 P1: A → B → C sent in order — keep C and cancel B and A, in the mails and in the list; B is history and never says "cancel C"', async () => {
  const E = await setup();
  const iso = '2026-12-10T07:30:00Z';
  const a = await sendAt(E, iso, 'DRV-0000002001', 'A', 10, '2026-12-10T07:59:00Z'); await E.worker();
  await sendAt(E, iso, 'DRV-0000002002', 'B', 20, '2026-12-10T07:59:10Z'); await E.worker();
  await sendAt(E, iso, 'DRV-0000002003', 'C', 30, '2026-12-10T07:59:20Z'); await E.worker();
  assert.deepEqual(sentIds(E), ['DRV-0000002001', 'DRV-0000002002', 'DRV-0000002003']);
  // each picture keeps its version, the amount it was queued with and what it replaces (recorded when it was queued)
  assert.deepEqual((await E.q(`select drive_file_id, gen, note->>'total' total, replaces from invoice_app_receipts order by gen`)).map(r =>
    [r.drive_file_id, r.gen, r.total, r.replaces.map(x => x.gen + ':' + x.state)]),
    [['DRV-0000002001', 1, '10', []], ['DRV-0000002002', 2, '20', ['1:sent']], ['DRV-0000002003', 3, '30', ['1:sent', '2:sent']]]);
  const al = await corrections(E);
  assert.deepEqual(al.map(x => [x.data.role, x.data.name, x.data.gen, x.data.total, x.data.previous.map(p => p.gen)]), [
    ['keep', '訂正_Crew_DRV-0000002002.jpg', 2, '20', [1]],
    ['keep', '訂正_Crew_DRV-0000002003.jpg', 3, '30', [2, 1]]], 'each mail: the picture it sent is kept, only older ones are cancelled');
  for (const x of al) assert.ok(!x.data.previous.some(p => /2003/.test(p.name)), 'no mail asks to cancel C');
  const tC = noticeText({ kind: 'app_receipt_correction', data: al[1].data }).text;
  assert.match(tC, /・送った写真（残す）：訂正_Crew_DRV-0000002003\.jpg（版 3・\$30・/);
  assert.match(tC, /・取り消す写真：訂正_Crew_DRV-0000002002\.jpg（版 2・\$20・送信済み [^\n]*\n・取り消す写真：Crew_DRV-0000002001\.jpg（版 1・\$10・/);
  // the list says the same: B is the old version (C is kept), C is kept and B, A are cancelled
  const list = await corrList(E);
  assert.deepEqual(list.map(x => [x['版'], x['区分'], x['金額']]), [[3, '① 訂正を送った（前の写真の取り消しが要る）', '30'], [2, '① 訂正の古い版（QuickBooks では取り消す・残すのは版 3）', '20']]);
  for (const x of list) assert.match(x['残す写真'], /^訂正_Crew_DRV-0000002003\.jpg（版 3・\$30）$/);
  assert.match(list[0]['前に送った写真'], /^訂正_Crew_DRV-0000002002\.jpg（版 2・sent [^）]*）・Crew_DRV-0000002001\.jpg（版 1・sent /);
  assert.match(list[1]['前に送った写真'], /^Crew_DRV-0000002001\.jpg（版 1・sent [^）]*）$/, 'B lists only A, never C');
  assert.equal(a.total, 10);
});

test('Codex 2026-12-18 P1: A ($10) → B ($20, mail went, answer lost) → C ($30) → B found in the sent mail — B is told as history with its own $20; C stays the one to keep', async () => {
  const E = await setup();
  const iso = '2026-12-10T07:30:00Z';
  await sendAt(E, iso, 'DRV-0000002101', 'A', 10, '2026-12-10T07:59:00Z'); await E.worker();
  E.mailer.lose = true;
  await sendAt(E, iso, 'DRV-0000002102', 'B', 20, '2026-12-10T07:59:10Z'); await E.worker();
  E.mailer.lose = false;
  assert.deepEqual((await E.q(`select o.state from invoice_qb_outbox o order by o.created_at`)).map(r => r.state), ['sent', 'unknown']);
  await sendAt(E, iso, 'DRV-0000002103', 'C', 30, '2026-12-10T07:59:20Z'); await E.worker();
  assert.deepEqual(sentIds(E), ['DRV-0000002101', 'DRV-0000002102', 'DRV-0000002103'], 'three mails, none sent twice');
  // B's sending is found later (its unknown row is due to be looked for in the sent mail)
  await E.asOwner(() => E.pg.query(`update invoice_qb_outbox set updated_at = now() - interval '20 minutes' where state = 'unknown'`));
  const w = await E.worker();
  assert.equal(w.body.stats.qb_found_later, 1);
  assert.equal(E.sent.length, 3);
  const al = await corrections(E);
  assert.deepEqual(al.map(x => [x.data.role, x.data.gen, x.data.total]), [['keep', 3, '30'], ['old', 2, '20']]);
  assert.deepEqual(al[0].data.previous.map(p => [p.gen, p.state, p.total]), [[2, 'unknown', '20'], [1, 'sent', '10']], 'C: cancel B (if QuickBooks has it) and A');
  assert.deepEqual([al[1].data.name, al[1].data.keep.name, al[1].data.keep.gen, al[1].data.keep.total],
    ['訂正_Crew_DRV-0000002102.jpg', '訂正_Crew_DRV-0000002103.jpg', 3, '30'], 'B: it is the old one, C is kept');
  assert.deepEqual(al[1].data.previous.map(p => p.gen), [1], 'the pictures before B are only A (never C)');
  const tB = noticeText({ kind: 'app_receipt_correction', data: al[1].data });
  assert.equal(tB.title, 'QuickBooks：アプリのレシートの古い写真が届いていました');
  assert.match(tB.text, /・届いていた古い写真（取り消す）：訂正_Crew_DRV-0000002102\.jpg（版 2・\$20・送信済み /);
  assert.match(tB.text, /・残す写真：訂正_Crew_DRV-0000002103\.jpg（版 3・\$30・送信済み /);
  assert.ok(!/\$30/.test(tB.text.split('\n').find(l => l.startsWith('・届いていた'))), 'B is told with its own amount, not the receipt as it is now');
  assert.ok(!/取り消す写真：訂正_Crew_DRV-0000002103/.test(tB.text), 'never "cancel C"');
  // the list agrees with the mails
  const list = await corrList(E);
  assert.deepEqual(list.map(x => [x['版'], x['区分']]), [[3, '① 訂正を送った（前の写真の取り消しが要る）'], [2, '① 訂正の古い版（QuickBooks では取り消す・残すのは版 3）']]);
  assert.match(list[0]['前に送った写真'], /^訂正_Crew_DRV-0000002102\.jpg（版 2・sent [^）]*）・Crew_DRV-0000002101\.jpg（版 1・sent /);
  assert.match(list[1]['前に送った写真'], /^Crew_DRV-0000002101\.jpg（版 1・sent [^）]*）$/);
});

test('Codex 2026-12-18 P1: five pictures in a row — the last mail lists all four earlier ones, newest first (never only the oldest three); past ten the rest is counted', async () => {
  const E = await setup();
  const iso = '2026-12-10T07:30:00Z';
  for (let i = 1; i <= 5; i++) { await sendAt(E, iso, 'DRV-000000220' + i, 'V' + i, 10 * i, '2026-12-10T07:59:' + String(10 + i) + 'Z'); await E.worker(); }
  assert.equal(E.sent.length, 5);
  const al = await corrections(E);
  assert.equal(al.length, 4);
  const last = al[3].data;
  assert.deepEqual([last.gen, last.previous.map(p => p.gen)], [5, [4, 3, 2, 1]]);
  const t = noticeText({ kind: 'app_receipt_correction', data: last }).text;
  assert.deepEqual(t.split('\n').filter(l => l.startsWith('・取り消す写真：')).map(l => /版 (\d)/.exec(l)[1]), ['4', '3', '2', '1']);
  const many = { ...last, previous: Array.from({ length: 12 }, (_, i) => ({ name: 'P' + (12 - i), gen: 12 - i, total: '1', state: 'sent', sent_at: '2026-12-10T07:00:00Z' })) };
  const tm = noticeText({ kind: 'app_receipt_correction', data: many }).text.split('\n');
  assert.equal(tm.filter(l => l.startsWith('・取り消す写真：')).length, 10);
  assert.ok(tm.includes('・ほか 2 件（一覧の SQL で確かめてください）'));
});

test('Codex 2026-12-18 P2: a notice that cannot be made never undoes the ledger\'s "sent" — it waits and is made once when it can be', async () => {
  const E = await setup();
  const iso = '2026-12-10T07:30:00Z';
  await sendAt(E, iso, 'DRV-0000002301', 'A', 10, '2026-12-10T07:59:00Z'); await E.worker();
  await E.setting('qb_notify', { email: 'not-a-boolean' });    // a broken notice setting: making any notice fails
  await sendAt(E, iso, 'DRV-0000002302', 'B', 20, '2026-12-10T07:59:10Z');
  const w = await E.worker();
  assert.deepEqual(sentIds(E), ['DRV-0000002301', 'DRV-0000002302']);
  assert.deepEqual((await E.q(`select o.state from invoice_qb_outbox o order by o.created_at`)).map(r => r.state), ['sent', 'sent'], 'the correction stays sent (not unknown)');
  assert.equal(w.body.stats.qb_sent, 1, 'counted as sent: the ledger took it');
  assert.equal((await corrections(E)).length, 0);
  const [r] = await E.q(`select notices_due, notice_error from invoice_app_receipts where drive_file_id = 'DRV-0000002302'`);
  assert.deepEqual(r.notices_due.map(n => n.kind), ['app_receipt_correction']);
  assert.ok(r.notice_error);
  const list = await E.pg.query(LIST_SQL);
  assert.ok(list.rows.some(x => x['写真（Drive）'] === '訂正_Crew_DRV-0000002302.jpg' && x['知らせを作れていない理由']), 'the list shows a notice not made yet');
  await E.worker();
  assert.equal((await corrections(E)).length, 0, 'still waiting while the setting is broken');
  await E.setting('qb_notify', { email: true });
  const w2 = await E.worker();
  assert.equal(w2.body.stats.app_receipt_notices_made, 1);
  const al = await corrections(E);
  assert.deepEqual(al.map(x => [x.data.role, x.data.gen, x.data.previous.map(p => p.gen)]), [['keep', 2, [1]]]);
  assert.deepEqual((await E.q(`select notices_due, notice_error from invoice_app_receipts where drive_file_id = 'DRV-0000002302'`))[0], { notices_due: [], notice_error: null });
  await E.worker(); await E.worker();
  assert.equal((await corrections(E)).length, 1, 'once');
  assert.equal(E.sent.length, 2, 'nothing sent again');
});

test('Codex 2026-12-18 P2: a mail that went but that the ledger did not take is not counted as sent; it is found in the sent mail later, once', async () => {
  const E = await setup();
  const iso = '2026-12-10T07:30:00Z';
  await sendAt(E, iso, 'DRV-0000002401', 'A', 10, '2026-12-10T07:59:00Z'); await E.worker();
  let failing = true;
  E.hooks.before = async (name, p) => { if (failing && name === 'invoice_qb_result' && p.state === 'sent') throw new Error('synthetic: the database did not answer'); };
  await sendAt(E, iso, 'DRV-0000002402', 'B', 20, '2026-12-10T07:59:10Z');
  const w = await E.worker();
  assert.equal(E.sent.length, 2, 'the mail went');
  assert.equal(w.body.stats.qb_sent, undefined, 'not counted as sent');
  assert.equal(w.body.stats.qb_record_failed, 1);
  assert.deepEqual((await E.q(`select o.state from invoice_qb_outbox o order by o.created_at`)).map(r => r.state), ['sent', 'sending']);
  await E.asOwner(() => E.pg.query(`update invoice_qb_outbox set reserved_at = now() - interval '20 minutes' where state = 'sending'`));
  await E.worker();                                                // swept to unknown, never sent again
  await E.asOwner(() => E.pg.query(`update invoice_qb_outbox set updated_at = now() - interval '20 minutes' where state = 'unknown'`));
  // found in the sent mail, but the ledger still does not take it: not counted as found, looked for again next time
  const w1 = await E.worker();
  assert.equal(w1.body.stats.qb_found_later, undefined);
  assert.equal(w1.body.stats.qb_record_failed, 1);
  assert.deepEqual((await E.q(`select o.state from invoice_qb_outbox o order by o.created_at`)).map(r => r.state), ['sent', 'unknown']);
  failing = false;
  const w2 = await E.worker();
  assert.equal(w2.body.stats.qb_found_later, 1);
  assert.equal(E.sent.length, 2, 'never sent twice');
  assert.deepEqual((await E.q(`select o.state from invoice_qb_outbox o order by o.created_at`)).map(r => r.state), ['sent', 'sent']);
  assert.deepEqual((await corrections(E)).map(x => [x.data.role, x.data.gen]), [['keep', 2]]);
});

// Moto 2026-12-24 23:49 HST「レシートは12月のものは送ってください、それ以前は不要です」(20270113090000).
test('receipts dated from a day on only: an older one is never taken up; since moved back takes the ones registered before, once', async () => {
  const E = await setup();
  const list = [await E.receipt('F06', '2026-12-10T07:30:00Z', 'DRV-0000009001', 'RF1', { date: '2026/12/01' }), await E.receipt('F06', '2026-12-10T07:31:00Z', 'DRV-0000009002', 'RF2', { date: '2026/11/30' }),
    await E.receipt('F06', '2026-12-10T07:32:00Z', 'DRV-0000009003', 'RF3', { date: '2026-12-09' }), await E.receipt('F06', '2026-12-10T07:33:00Z', 'DRV-0000009004', 'RF4')];
  const early = await E.receipt('F06', '2026-12-05T07:30:00Z', 'DRV-0000009005', 'RF5', { date: '2026/12/05' });
  await E.setting('app_receipt_qb', { receipts_from: '2026-12-01' });
  await E.app('F06', [...list, early]);
  await E.worker();
  assert.deepEqual(sentIds(E), ['DRV-0000009001', 'DRV-0000009003', 'DRV-0000009004'], 'the November one stays out; one without a date goes');
  await E.setting('app_receipt_qb', { since: '2026-12-01T10:00:00Z' });
  await E.asOwner(() => E.pg.query(`update storage.objects set created_at = '2026-12-05T07:30:00Z' where name = $1`, [early.imagePath]));
  await E.worker(); await E.worker();
  assert.deepEqual(sentIds(E), ['DRV-0000009001', 'DRV-0000009003', 'DRV-0000009004', 'DRV-0000009005'], 'registered before the switch was turned on: once');
  assert.equal((await E.ledger()).some(r => r.drive_file_id === 'DRV-0000009002'), false);
});

test('Codex 2026-12-18 P2: four receipts registered before one run all go in that run; past the run\'s limits the rest goes the next run, oldest first', async () => {
  const E = await setup();
  const four = [];
  for (let i = 0; i < 4; i++) four.push(await E.receipt('F06', '2026-12-10T07:4' + i + ':00Z', 'DRV-000000250' + i, 'R' + i));
  await E.app('F06', four);
  await E.worker();
  assert.deepEqual(sentIds(E), ['DRV-0000002500', 'DRV-0000002501', 'DRV-0000002502', 'DRV-0000002503'], 'all four in the first run (Codex: the fourth waited before)');
  // more than one run's count: 10, then the rest
  const E2 = await setup();
  const many = [];
  for (let i = 0; i < APP_RECEIPT_PER_RUN + 2; i++) many.push(await E2.receipt('F04-K', '2026-12-10T07:' + String(10 + i) + ':00Z', 'DRV-00000026' + String(10 + i), 'M' + i));
  await E2.app('F04-K', many);
  const w1 = await E2.worker();
  assert.equal(E2.sent.length, APP_RECEIPT_PER_RUN);
  assert.equal(w1.body.stats.app_receipt_deferred, 1);
  assert.deepEqual(sentIds(E2), many.slice(0, APP_RECEIPT_PER_RUN).map(x => x.driveFileId), 'the oldest first');
  await E2.worker();
  assert.equal(E2.sent.length, APP_RECEIPT_PER_RUN + 2);
  // the run's bytes: big pictures (12 MB each, read twice) go two per run
  const E3 = await setup();
  const big = [];
  for (let i = 0; i < 3; i++) { const r = await E3.receipt('F06', '2026-12-10T07:5' + i + ':00Z', 'DRV-000000270' + i, 'B' + i); E3.drive.items.get(r.driveFileId).size = String(12 * 1024 * 1024); big.push(r); }
  await E3.app('F06', big);
  const b1 = await E3.worker();
  assert.equal(E3.sent.length, 2);
  assert.equal(b1.body.stats.app_receipt_deferred, 1);
  assert.equal((await E3.q(`select count(*)::int n from invoice_app_receipts`))[0].n, 2, 'the one over the bytes is left untouched (nothing recorded)');
  await E3.worker();
  assert.equal(E3.sent.length, 3);
});
