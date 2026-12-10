// アプリのレシート → QuickBooks（20261231110000・Moto 2026-12-09 20:54 HST「登録したらすぐ送る」・18:30 HST「1/1 以降は FTM に絞る」）.
// Synthetic data only: real SQL (PGlite, db/invoice-intake.sql), the real invoice-intake handler, stand-ins for Drive and mail.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { createHandler as intakeHandler, APP_RECEIPT_TYPES } from '../supabase/functions/invoice-intake/handler.mjs';

const { PGlite } = await import(process.env.BOT_PGLITE_MODULE || './runtime/node_modules/@electric-sql/pglite/dist/index.js');
const SQL = fs.readFileSync(new URL('../db/invoice-intake.sql', import.meta.url), 'utf8');
const WORKER_KEY = 'synthetic-worker-key-0123456789';
const OFFICE = '00000000-0000-4000-8000-0000000000a2';
const NOW = Date.parse('2026-12-10T08:00:00Z');
const SINCE = '2026-12-10T07:00:00Z';
const at = iso => 'inv' + Date.parse(iso);          // the app's entry number: inv + the registering device's milliseconds
const jpg = tag => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(tag)]);

class FakeDrive {
  constructor() { this.items = new Map(); this.downloads = 0; this.down = false; }
  file(id, name, bytes, { mime = 'image/jpeg', trashed = false, parent = 'CCR' } = {}) {
    const b = Buffer.from(bytes);
    this.items.set(id, { id, name, mimeType: mime, parents: [parent], trashed, bytes: b, size: String(b.length),
      md5Checksum: crypto.createHash('md5').update(b).digest('hex'), createdTime: '2026-12-10T07:30:00Z', modifiedTime: '2026-12-10T07:30:00Z' });
    return id;
  }
  meta(f) { const { bytes, ...m } = f; return m; }
  async listFolder() { return { files: [], next: null }; }
  async get(id) {
    if (this.down) return { status: 500, file: null };
    if (this.noAccess && this.noAccess.has(id)) return { status: 403, file: null };
    const f = this.items.get(id); return f ? { status: 200, file: this.meta(f) } : { status: 404, file: null };
  }
  async download(id) { this.downloads++; return new Uint8Array(this.items.get(id).bytes); }
  async update(id) { return this.meta(this.items.get(id)); }
  async findFolders() { return []; }
  async createFolder(parent, name) { return { id: 'd-' + name, name }; }
  async listNames() { return []; }
}

async function setup({ enabled = true, route = 'invoice-intake' } = {}) {
  const pg = new PGlite();
  await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls; create schema auth; create table auth.users(id uuid primary key);
    create table public.manager_auth(user_id uuid primary key, role text, emp_id text); grant select on public.manager_auth to service_role;
    create table public.app_state(key text primary key, value jsonb, updated_at timestamptz); grant select, insert, update on public.app_state to service_role;
    create table public.vendors(id text primary key, name text, data jsonb); grant select on public.vendors to service_role;
    create table public.ingredients(code text primary key, name text, unit text, vendor text, qty numeric, data jsonb); grant select on public.ingredients to service_role;
    create table public.employees(id bigint primary key, name text, store text, status text, role text); grant select on public.employees to service_role;`);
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
  const db = { async rpc(name, p) { const r = await pg.query(`select public.${name}($1::jsonb) as v`, [JSON.stringify(p ?? {})]); return r.rows[0].v; } };
  const drive = new FakeDrive();
  const sent = [];
  const mailer = { async send(m) { sent.push(m); return { ok: true, messageId: '<msg-' + sent.length + '@synthetic>' }; },
    async lookup(k) { return sent.find(x => x.idempotencyKey === k) ? { found: true, messageId: 'found' } : { found: false }; } };
  const fetch = async url => { throw new Error('unexpected network call ' + url); };
  const env = k => ({ SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'service', SUPABASE_ANON_KEY: 'anon-key' })[k];
  const intake = intakeHandler({ env, fetch, db, drive, ai: async () => { throw new Error('nothing is read'); }, mailer, now: () => NOW });
  const call = async (body, headers = {}) => { const r = await intake(new Request('https://fn.test', { method: 'POST', headers, body: JSON.stringify(body) })); return { status: r.status, body: await r.json() }; };
  const q = async (sql, p = []) => (await pg.query(sql, p)).rows;
  // The app's data as the app keeps it: one list per store (spl_invoices_<store>), sometimes in a wrapper ({__st:'1', v:[…]}).
  const app = async (store, entries, { wrap = false, updated = '2026-12-10T07:59:00Z' } = {}) => {
    await pg.query('reset role');
    await pg.query(`insert into app_state(key, value, updated_at) values ($1, $2::jsonb, $3) on conflict (key) do update set value=excluded.value, updated_at=excluded.updated_at`,
      ['spl_invoices_' + store, JSON.stringify(wrap ? { __st: '1', v: entries } : entries), updated]);
    await pg.query('set role service_role');
  };
  const setting = async (key, v) => { await pg.query('reset role'); await pg.query(`update invoice_settings set value=value||$1::jsonb where key=$2`, [JSON.stringify(v), key]); await pg.query('set role service_role'); };
  return { pg, db, drive, sent, q, app, setting, worker: () => call({ action: 'worker' }, { 'x-invoice-worker-key': WORKER_KEY }) };
}

const rcpt = (id, store, drive, extra = {}) => ({ id, storeId: store, docType: 'Receipt', vendor: 'Synthetic Mart', total: 12.34, empName: 'Test Crew A', driveFileId: drive, ...extra });

test('the receipt types QuickBooks takes', () => {
  for (const m of ['image/jpeg', 'image/png', 'application/pdf', 'image/heic']) assert.ok(APP_RECEIPT_TYPES.includes(m), m);
  assert.ok(!APP_RECEIPT_TYPES.includes('application/zip') && !APP_RECEIPT_TYPES.includes('text/plain'));
});

test('off (the switch, the ledger or the Gmail route): nothing is queued or sent', async () => {
  for (const [opts, extra] of [[{ enabled: false }, null], [{ route: 'external' }, null], [{}, { qb: { enabled: false } }]]) {
    const E = await setup(opts);
    if (extra) await E.setting('qb', extra.qb);
    E.drive.file('DRV-0000000001', 'Crew_2026-12-10_LaLa_12.34.jpg', jpg('A'));
    await E.app('F06', [rcpt(at('2026-12-10T07:30:00Z'), 'F06', 'DRV-0000000001')]);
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
  E.drive.file('DRV-0000000001', 'Crew_2026-12-10_LaLa_Supplies_12.34.jpg', jpg('A'));
  await E.app('F06', [rcpt(id, 'F06', 'DRV-0000000001')]);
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
  assert.deepEqual(await E.q(`select entry_id, state, why from invoice_app_receipts`), [{ entry_id: id, state: 'queued', why: null }]);
  // The next runs: nothing again (the entry and the original are recorded).
  await E.worker(); await E.worker();
  assert.equal(E.sent.length, 1);
  assert.equal(E.drive.downloads, 2, 'read once for its SHA-256 and once to send');
  // The ledger screen lists it like any other row.
  const st = await E.db.rpc('invoice_qb_status', { actor: OFFICE });
  assert.ok(st.rows.some(r => r.current_name === 'Crew_2026-12-10_LaLa_Supplies_12.34.jpg' && r.state === 'sent'));
});

test('only what waits inside the window: before since, from 1/1, deleted, without a Drive original, not a receipt — none goes', async () => {
  const E = await setup();
  for (const [d, tag] of [['DRV-0000000010', 'B'], ['DRV-0000000011', 'C'], ['DRV-0000000012', 'D'], ['DRV-0000000013', 'E'], ['DRV-0000000014', 'F']]) E.drive.file(d, d + '.jpg', jpg(tag));
  await E.app('F06', [
    rcpt(at('2026-12-10T06:59:59Z'), 'F06', 'DRV-0000000010'),                       // registered before it was turned on
    rcpt(at('2027-01-01T10:00:00Z'), 'F06', 'DRV-0000000011'),                       // 1/1 00:00 HST: FTM only
    rcpt(at('2026-12-10T07:31:00Z'), 'F06', 'DRV-0000000012', { _deleted: true }),
    rcpt(at('2026-12-10T07:32:00Z'), 'F06', ''),                                     // the photo is not in Drive (yet)
    { ...rcpt(at('2026-12-10T07:33:00Z'), 'F06', 'DRV-0000000013'), docType: 'Invoice' },
    rcpt(at('2026-12-31T09:59:59Z'), 'F06', 'DRV-0000000014'),                       // 12/31 23:59:59 HST: still goes
  ]);
  await E.worker();
  assert.deepEqual(E.sent.map(m => /FPQB-ID-(\S+)/.exec(m.subject)[1]), ['DRV-0000000014']);
  assert.equal((await E.q(`select count(*)::int n from invoice_app_receipts`))[0].n, 1);
  // The window is checked again when it is recorded (a worker that read the list before the switch moved).
  const out = (id, d) => E.db.rpc('invoice_app_receipt_put', { entry_id: at(id), store_id: 'F06', drive_file_id: d, sha256: 'c'.repeat(64) });
  assert.deepEqual(await out('2026-12-10T06:59:59Z', 'DRV-0000000010'), { state: 'skipped', why: 'outside_window' });
  assert.deepEqual(await out('2027-01-01T10:00:00Z', 'DRV-0000000011'), { state: 'skipped', why: 'outside_window' });
  assert.equal(E.sent.length, 1);
});

test('the same picture registered twice goes once; a second store and a wrapped list are read; a few per run', async () => {
  const E = await setup();
  E.drive.file('DRV-0000000020', 'a.jpg', jpg('SAME'));
  E.drive.file('DRV-0000000021', 'b.jpg', jpg('SAME'));
  for (let i = 0; i < 4; i++) E.drive.file('DRV-000000003' + i, 'k' + i + '.png', jpg('K' + i), { mime: 'image/png' });
  await E.app('F06', [rcpt(at('2026-12-10T07:10:00Z'), 'F06', 'DRV-0000000020'), rcpt(at('2026-12-10T07:11:00Z'), 'F06', 'DRV-0000000021')]);
  await E.app('F04-K', [0, 1, 2, 3].map(i => rcpt(at('2026-12-10T07:2' + i + ':00Z'), 'F04-K', 'DRV-000000003' + i)), { wrap: true });
  const w1 = await E.worker();
  assert.equal(w1.body.stats.app_receipt_queued + (w1.body.stats.app_receipt_skipped || 0), 3, 'three per run');
  await E.worker(); await E.worker();
  const rows = await E.q(`select drive_file_id, state, why from invoice_app_receipts order by entry_id`);
  assert.deepEqual(rows.map(r => [r.drive_file_id, r.state, r.why]), [['DRV-0000000020', 'queued', null], ['DRV-0000000021', 'skipped', 'same_content'],
    ['DRV-0000000030', 'queued', null], ['DRV-0000000031', 'queued', null], ['DRV-0000000032', 'queued', null], ['DRV-0000000033', 'queued', null]]);
  assert.equal(E.sent.length, 5);
});

test('what Drive cannot give is recorded once and never sent; Drive not answering is tried again', async () => {
  const E = await setup();
  E.drive.file('DRV-0000000041', 'gone.jpg', jpg('T'), { trashed: true });
  E.drive.file('DRV-0000000042', 'x.zip', jpg('Z'), { mime: 'application/zip' });
  E.drive.file('DRV-0000000043', 'late.jpg', jpg('L'));
  E.drive.noAccess = new Set(['DRV-0000000044']);
  await E.app('F06', [rcpt(at('2026-12-10T07:40:00Z'), 'F06', 'DRV-0000000040'), rcpt(at('2026-12-10T07:41:00Z'), 'F06', 'DRV-0000000041'),
    rcpt(at('2026-12-10T07:42:00Z'), 'F06', 'DRV-0000000042')]);
  await E.worker();
  assert.deepEqual((await E.q(`select why from invoice_app_receipts order by entry_id`)).map(r => r.why), ['drive_missing', 'drive_trashed', 'unsupported_type']);
  await E.app('F06', [rcpt(at('2026-12-10T07:43:00Z'), 'F06', 'DRV-0000000043'), rcpt(at('2026-12-10T07:44:00Z'), 'F06', 'DRV-0000000044')], { updated: '2026-12-10T07:59:30Z' });
  E.drive.down = true;
  const w = await E.worker();
  assert.equal(w.body.stats.app_receipt_errors, 2);
  assert.equal((await E.q(`select count(*)::int n from invoice_app_receipts`))[0].n, 3, 'nothing recorded while Drive does not answer');
  E.drive.down = false;
  await E.worker();
  assert.deepEqual((await E.q(`select drive_file_id, why from invoice_app_receipts order by entry_id`)).slice(3).map(r => [r.drive_file_id, r.why]),
    [['DRV-0000000043', null], ['DRV-0000000044', 'drive_no_access']]);
  assert.equal(E.sent.length, 1);
  // A store the intake does not know, and an original it already has (a Drive invoice): recorded, not sent.
  await E.pg.query('reset role');
  await E.pg.query(`insert into invoice_files(drive_file_id, store_id, original_name, current_name) values ('DRV-0000000046','F06','inv.pdf','inv.pdf')`);
  await E.pg.query('set role service_role');
  E.drive.file('DRV-0000000045', 'o.jpg', jpg('O')); E.drive.file('DRV-0000000046', 'inv.pdf', jpg('I'));
  await E.app('OFFICE', [rcpt(at('2026-12-10T07:45:00Z'), 'OFFICE', 'DRV-0000000045')]);
  await E.app('F04-K', [rcpt(at('2026-12-10T07:46:00Z'), 'F04-K', 'DRV-0000000046')]);
  await E.worker();
  assert.deepEqual((await E.q(`select store_id, why from invoice_app_receipts where entry_id in ($1, $2) order by entry_id`, [at('2026-12-10T07:45:00Z'), at('2026-12-10T07:46:00Z')]))
    .map(r => [r.store_id, r.why]), [['OFFICE', 'store_unknown'], ['F04-K', 'known_file']]);
  assert.equal(E.sent.length, 1);
});

test('a receipt already in the sent mail (sent before by hand or another sender with the same marks) is recorded, not sent again', async () => {
  const E = await setup();
  const b = jpg('PREV');
  E.drive.file('DRV-0000000050', 'p.jpg', b);
  const to = (await E.q(`select value->>'to' t from invoice_settings where key='qb'`))[0].t;
  const key = 'qb-' + crypto.createHash('sha256').update(b).digest('hex') + '-' + crypto.createHash('md5').update(to).digest('hex');
  E.sent.push({ idempotencyKey: key, to, subject: 'earlier' });
  await E.app('F06', [rcpt(at('2026-12-10T07:50:00Z'), 'F06', 'DRV-0000000050')]);
  await E.worker();
  assert.equal(E.sent.length, 1, 'not sent again');
  assert.equal((await E.q(`select state from invoice_qb_outbox`))[0].state, 'sent');
});

test('the send check: an app receipt goes only as an archived original; an unposted Drive invoice still waits; the switch off stops new ones', async () => {
  const E = await setup();
  E.drive.file('DRV-0000000060', 'r.jpg', jpg('R'));
  await E.app('F06', [rcpt(at('2026-12-10T07:55:00Z'), 'F06', 'DRV-0000000060')]);
  // Queue it, then make the original something the intake would read: it is not sent.
  await E.setting('qb', { enabled: false });
  assert.equal((await E.db.rpc('invoice_app_receipt_put', { entry_id: at('2026-12-10T07:55:00Z'), store_id: 'F06', drive_file_id: 'DRV-0000000060', sha256: 'a'.repeat(64) })).state, 'waiting');
  await E.setting('qb', { enabled: true });
  const r = await E.db.rpc('invoice_app_receipt_put', { entry_id: at('2026-12-10T07:55:00Z'), store_id: 'F06', drive_file_id: 'DRV-0000000060',
    sha256: crypto.createHash('sha256').update(jpg('R')).digest('hex'), name: 'r.jpg' });
  assert.equal(r.state, 'queued');
  const ctx = async () => {
    await E.pg.query('reset role'); await E.pg.query(`update invoice_qb_outbox set state='sending', reserved_by='t', reserved_at=now() where id=$1`, [r.outbox_id]); await E.pg.query('set role service_role');
    const c = await E.db.rpc('invoice_qb_send_context', { id: r.outbox_id, owner: 't' });
    await E.pg.query('reset role'); await E.pg.query(`update invoice_qb_outbox set state='pending', reserved_by=null, reserved_at=null where id=$1`, [r.outbox_id]); await E.pg.query('set role service_role');
    return c;
  };
  assert.equal((await ctx()).ok, true);
  assert.equal((await ctx()).file.drive_file_id, 'DRV-0000000060');
  for (const st of ['pending', 'posted', 'review']) {
    await E.pg.query('reset role'); await E.pg.query(`update invoice_files set intake_status=$1 where drive_file_id='DRV-0000000060'`, [st]); await E.pg.query('set role service_role');
    assert.deepEqual(await ctx(), { ok: false, why: 'not_posted' }, 'an app receipt goes only as an archived original, not ' + st);
  }
  await E.pg.query('reset role'); await E.pg.query(`update invoice_files set intake_status='archived' where drive_file_id='DRV-0000000060'`); await E.pg.query('set role service_role');
  await E.worker();
  assert.equal(E.sent.length, 1);
  // A Drive original that is archived (a past original) is never sent by the same check.
  await E.pg.query('reset role');
  const [bf] = (await E.pg.query(`insert into invoice_files(drive_file_id, store_id, source, original_name, current_name, current_sha256, intake_status, drive_created_at)
    values ('DRV-0000000061','F06','backfill','b.pdf','b.pdf',$1,'archived', now()) returning id`, ['b'.repeat(64)])).rows;
  await E.pg.query(`insert into invoice_qb_outbox(file_id, sha256, to_address, route, attempt_key) select $1, $2, value->>'to', 'invoice-intake', 'qb-bf' from invoice_settings where key='qb'`, [bf.id, 'b'.repeat(64)]);
  const [ob] = (await E.pg.query(`update invoice_qb_outbox set state='sending', reserved_by='t', reserved_at=now() where attempt_key='qb-bf' returning id`)).rows;
  await E.pg.query('set role service_role');
  assert.deepEqual(await E.db.rpc('invoice_qb_send_context', { id: ob.id, owner: 't' }), { ok: false, why: 'not_posted' });
  // Off again: nothing new is queued (what is already queued is the ledger's, as for any row).
  await E.setting('app_receipt_qb', { enabled: false });
  E.drive.file('DRV-0000000062', 's.jpg', jpg('S'));
  await E.app('F06', [rcpt(at('2026-12-10T07:58:00Z'), 'F06', 'DRV-0000000062')], { updated: '2026-12-10T07:59:50Z' });
  await E.worker();
  assert.equal((await E.q(`select count(*)::int n from invoice_app_receipts where drive_file_id='DRV-0000000062'`))[0].n, 0);
});

test('the browser keys cannot call the new functions or read the table', async () => {
  const E = await setup();
  await E.pg.query('reset role');
  const fn = (await E.pg.query(`select p.proname from pg_proc p where p.pronamespace='public'::regnamespace and p.proname like 'invoice\\_app\\_receipt\\_%'
    and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))`)).rows;
  assert.deepEqual(fn, []);
  const t = (await E.pg.query(`select relrowsecurity, has_table_privilege('anon', 'public.invoice_app_receipts', 'select') anon,
    has_table_privilege('authenticated', 'public.invoice_app_receipts', 'select') auth from pg_class where relname='invoice_app_receipts'`)).rows[0];
  assert.deepEqual(t, { relrowsecurity: true, anon: false, auth: false });
});
