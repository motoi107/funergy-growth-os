// UI案114 段階 2 (Moto 2026-12-08 の 2・7): FTM の通常レシート → Funergy＋ が Drive に保存 → Invoice と同じ取込 → 名前 → QuickBooks の台帳.
// Synthetic data only: real SQL (PGlite), the real ftm-expense and invoice-intake handlers, stand-ins for Drive, the AI and mail.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { createHandler as intakeHandler } from '../supabase/functions/invoice-intake/handler.mjs';
import { createHandler as ftmHandler } from '../supabase/functions/ftm-expense/handler.mjs';
import { parseResponse } from '../invoice/extract.mjs';
import { INFO_REASONS } from '../invoice/rules.mjs';
// The reasons that hold a document (those for reference, like an unmapped product, never do).
const holding = d => d.reasons.map(x => x.code).filter(c => !INFO_REASONS.includes(c)).sort();

const { PGlite } = await import(process.env.BOT_PGLITE_MODULE || './runtime/node_modules/@electric-sql/pglite/dist/index.js');
const SQL = fs.readFileSync(new URL('../db/invoice-intake.sql', import.meta.url), 'utf8');
const WORKER_KEY = 'synthetic-worker-key-0123456789';
const FTM_KEY = 'synthetic-ftm-key-0123456789abcdefghijklmnop';
const OFFICE = '00000000-0000-4000-8000-0000000000a2';
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const NOW = Date.parse('2026-10-06T20:00:00Z');

class FakeDrive {
  constructor() { this.items = new Map(); this.n = 0; this.uploads = 0; this.failUpload = 0; this.gate = null; }
  folder(id, name, parent) { this.items.set(id, { id, name, mimeType: 'application/vnd.google-apps.folder', parents: parent ? [parent] : [], trashed: false }); return id; }
  file(name, bytes, parent, { mime = 'application/pdf', created = '2026-10-06T19:00:00Z', id: want } = {}) {
    const id = want || 'f' + (++this.n), b = Buffer.from(bytes);
    this.items.set(id, { id, name, mimeType: mime, parents: [parent], trashed: false, bytes: b, size: String(b.length),
      md5Checksum: crypto.createHash('md5').update(b).digest('hex'), createdTime: created, modifiedTime: created, owners: [] });
    return id;
  }
  meta(f) { const { bytes, ...m } = f; return m; }
  async listFolder(folderId, pageToken, opts) {
    const after = opts && opts.createdAfter ? Date.parse(opts.createdAfter) : null;
    const all = [...this.items.values()].filter(f => f.parents.includes(folderId) && !f.trashed && !f.mimeType.includes('folder') && (after == null || Date.parse(f.createdTime) >= after));
    return { files: all.map(f => this.meta(f)), next: null };
  }
  async get(id) { const f = this.items.get(id); return f ? { status: 200, file: this.meta(f) } : { status: 404, file: null }; }
  // An ID made before the upload (Codex 2026-12-09 #272); Drive refuses a second file with an ID that is in use.
  async generateId() { this.generated = (this.generated || 0) + 1; return 'gen-id-' + String(this.generated).padStart(6, '0') + '-' + this.n; }
  async download(id) { return new Uint8Array(this.items.get(id).bytes); }
  async update(id, { name, addParents, removeParents }) {
    const f = this.items.get(id);
    if (name) f.name = name;
    if (removeParents) f.parents = f.parents.filter(p => !removeParents.split(',').includes(p));
    if (addParents) f.parents.push(addParents);
    return this.meta(f);
  }
  async findFolders(parent, name) { return [...this.items.values()].filter(f => f.mimeType.includes('folder') && f.parents.includes(parent) && f.name === name && !f.trashed).map(f => ({ id: f.id, name: f.name })); }
  async createFolder(parent, name) { const id = 'd' + (++this.n); this.folder(id, name, parent); return { id, name }; }
  async listNames(folder) { return [...this.items.values()].filter(f => f.parents.includes(folder) && !f.trashed).map(f => ({ id: f.id, name: f.name })); }
  async upload({ parentId, name, mime, bytes, appProperties, id: want }) {
    if (this.gate) await this.gate;
    if (this.failUpload > 0) { this.failUpload--; const e = new Error('drive_upload_500'); e.status = 500; throw e; }
    if (want && this.items.has(want)) { const e = new Error('drive_upload_409'); e.status = 409; throw e; }
    this.uploads++;
    const id = this.file(name, bytes, parentId, { mime, created: new Date(NOW).toISOString(), id: want });
    this.items.get(id).appProperties = { ...appProperties };
    return this.meta(this.items.get(id));
  }
  async findByAppProperty(folderId, key, value) {
    return [...this.items.values()].filter(f => f.parents.includes(folderId) && !f.trashed && f.appProperties && f.appProperties[key] === value).map(f => this.meta(f));
  }
  pathOf(id) { const out = []; let f = this.items.get(id); while (f && f.parents[0]) { f = this.items.get(f.parents[0]); if (f) out.unshift(f.name); } return out.join('/'); }
}

const pdf = tag => '%PDF-1.4\n<< /Type /Page >>\n' + tag + '\n%%EOF';
const jpg = tag => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(tag)]);
// A store receipt as the AI reads it: no ship-to, no invoice number.
function receipt(date, lines, { total, tax = '0.00', vendor = 'Vendor A Inc.', type = 'receipt', no = null } = {}) {
  const sum = lines.reduce((a, l) => a + Math.round(Number(l[3]) * 100), 0);
  return { doc_type: type, pages: [1], pages_marked: [], vendor_name: vendor, ship_to: null, invoice_number: no,
    invoice_date_text: `${date.slice(5, 7)}/${date.slice(8, 10)}/${date.slice(0, 4)}`, invoice_date: date,
    currency: 'USD', subtotal: (sum / 100).toFixed(2), tax, total: total ?? ((sum + Math.round(Number(tax) * 100)) / 100).toFixed(2), references: [],
    lines: lines.map(([name, qty, price, amount]) => ({ page: 1, item_code: null, description: name, qty, unit: 'EA', pack: null, unit_price: price, amount })) };
}

async function setup() {
  const pg = new PGlite();
  await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls; create schema auth; create table auth.users(id uuid primary key);
    create table public.manager_auth(user_id uuid primary key, role text, emp_id text); grant select on public.manager_auth to service_role;
    create table public.app_state(key text primary key, value jsonb, updated_at timestamptz); grant select, insert, update on public.app_state to service_role;
    create table public.vendors(id text primary key, name text, data jsonb); grant select on public.vendors to service_role;
    create table public.ingredients(code text primary key, name text, unit text, vendor text, qty numeric, data jsonb); grant select on public.ingredients to service_role;
    create table public.employees(id bigint primary key, name text, store text, status text, role text); grant select on public.employees to service_role;
    insert into public.employees values (101, 'Test Crew A', 'F06', '在籍', 'crew'), (102, 'Test Crew B', 'F04-K', '退職', 'crew');`);
  await pg.query('insert into manager_auth(user_id, role) values($1, $2)', [OFFICE, 'office']);
  await pg.exec(SQL);
  await pg.query(`update invoice_settings set value=jsonb_build_object('key',$1::text,'enabled',true) where key='worker'`, [WORKER_KEY]);
  await pg.exec(`
    update invoice_settings set value=value||'{"intake":true,"auto_post":true,"organize":true,"mirror":true,"start_at":"2026-10-01T00:00:00Z","rename":true,"rename_since":"2026-10-01T00:00:00Z"}' where key='mode';
    update invoice_settings set value=value||'{"currency_when_absent":"USD","closed_through":"2026-08","batch":10}' where key='rules';
    update invoice_settings set value=value||'{"route":"invoice-intake","enabled":true,"from":"sender@example.test"}' where key='qb';
    insert into invoice_gmail_auth(id, account, refresh_token, scopes, status)
      values (1, 'sender@example.test', 'synthetic-refresh', '{https://www.googleapis.com/auth/gmail.send,https://www.googleapis.com/auth/gmail.readonly}', 'ok');
    insert into invoice_stores(store_id,label,root_folder_id,upload_folder_id,active,auto_post,aliases) values
     ('F06','LaLa','R6','U6',true,true,'{"LaLa Izakaya","100 Test Street"}'),('F04-K','Kaimuki',null,null,true,true,'{}');
    insert into invoice_vendor_rules(vendor_key,display_name,aliases,food_kind,auto_post) values ('v1','VendorA','{"VENDOR A INC."}','food',true);`);
  await pg.exec('set role service_role');
  let failNext = null;
  const db = { async rpc(name, p) {
    if (failNext === name) { failNext = null; throw new Error('connection_lost'); }
    const r = await pg.query(`select public.${name}($1::jsonb) as v`, [JSON.stringify(p ?? {})]); return r.rows[0].v; } };
  const drive = new FakeDrive();
  drive.folder('R6', 'LaLa', 'INV'); drive.folder('U6', '00_Upload', 'R6');
  const fixtures = new Map();
  const ai = async parts => {
    const key = Buffer.from(parts[0].base64, 'base64').toString('latin1');
    const fx = [...fixtures.entries()].find(([tag]) => key.includes(tag));
    if (!fx) return { ok: true, readable: false, reason: 'unreadable', documents: [] };
    return { ...parseResponse(JSON.stringify(fx[1])), model: 'synthetic' };
  };
  const sent = [];
  const mailer = { async send(m) { sent.push(m); return { ok: true, messageId: '<msg-' + sent.length + '@synthetic>' }; },
    async lookup(k) { return sent.find(x => x.idempotencyKey === k) ? { found: true, messageId: 'found' } : { found: false }; } };
  const users = { 'tok-office': OFFICE };
  const fetch = async (url, init) => {
    if (String(url).endsWith('/auth/v1/user')) { const id = users[(init.headers.authorization || '').replace('Bearer ', '')]; return id ? Response.json({ id }) : new Response('{}', { status: 401 }); }
    throw new Error('unexpected network call ' + url);
  };
  const env = k => ({ SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'service', SUPABASE_ANON_KEY: 'anon-key' })[k];
  const intake = intakeHandler({ env, fetch, db, drive, ai, mailer, now: () => NOW });
  const ftm = ftmHandler({ env, fetch, db, drive, now: () => NOW });
  const call = async (h, body, headers = {}) => { const r = await h(new Request('https://fn.test', { method: 'POST', headers, body: JSON.stringify(body) })); return { status: r.status, body: await r.json() }; };
  const q = async (sql, p = []) => (await pg.query(sql, p)).rows;
  const E = {
    pg, db, drive, fixtures, sent, q, failNext(n) { failNext = n; },
    worker: () => call(intake, { action: 'worker' }, { 'x-invoice-worker-key': WORKER_KEY }),
    api: body => call(intake, body, { authorization: 'Bearer tok-office' }),
    ftm: (body, headers = { authorization: 'Bearer ' + FTM_KEY }) => call(ftm, body, headers),
    async enableKey() { await pg.query(`reset role`); await pg.query(`update invoice_settings set value=jsonb_build_object('sha256',$1::text,'enabled',true) where key='ftm'`, [sha(FTM_KEY)]); await pg.query('set role service_role'); },
    async setMode(m) { await pg.query(`reset role`); await pg.query(`update invoice_settings set value=value||$1::jsonb where key='mode'`, [JSON.stringify(m)]); await pg.query('set role service_role'); },
  };
  return E;
}

const put = (id, bytes, mime, extra = {}) => ({ op: 'receipt_put', evidence_id: id, emp_id: '101', store_id: 'F06', category_id: 'supply',
  purpose: 'Test purpose', files: [{ name: 'receipt.' + (mime === 'image/jpeg' ? 'jpg' : 'pdf'), mime, base64: Buffer.from(bytes).toString('base64'), sha256: sha(Buffer.from(bytes)) }], ...extra });

test('FTM receipts: saved by Funergy＋, read like an invoice, renamed and sent to QuickBooks once', async (t) => {
  const E = await setup();

  await t.test('the key: off until set, then only the right key; a browser (Origin) never', async () => {
    assert.equal((await E.ftm({ op: 'config' })).status, 401, 'no key stored yet');
    await E.enableKey();
    assert.equal((await E.ftm({ op: 'config' }, { authorization: 'Bearer ' + FTM_KEY.replace('a', 'b') })).status, 401);
    assert.equal((await E.ftm({ op: 'config' }, {})).status, 401);
    assert.equal((await E.ftm({ op: 'config' }, { authorization: 'Bearer ' + FTM_KEY, origin: 'https://example.test' })).status, 403);
    const c = await E.ftm({ op: 'config', emp_id: '101' });
    assert.equal(c.status, 200);
    assert.deepEqual(c.body.employee, { ok: true, name: 'Test Crew A', store: 'F06' });
    assert.deepEqual(c.body.stores.map(s => [s.store_id, s.ready]), [['F04-K', false], ['F06', true]]);
    assert.deepEqual(c.body.categories.map(x => [x.id, x.kind, x.receipt]), [['food', 'food', true], ['supply', 'supply', true], ['repair', 'other', true], ['gas', 'gas', false], ['other', 'other', true]]);
    assert.equal((await E.ftm({ op: 'config', emp_id: '102' })).body.employee.ok, false, 'a retired employee cannot send');
    assert.equal((await E.ftm({ op: 'nope' })).status, 400);
    // Switched off with the key still stored (戻す 1): every request is refused, and on again the same key works.
    await E.pg.query(`reset role`); await E.pg.query(`update invoice_settings set value=value||'{"enabled":false}' where key='ftm'`); await E.pg.query('set role service_role');
    assert.equal((await E.ftm({ op: 'config' })).status, 401, 'switched off');
    await E.enableKey();
    assert.equal((await E.ftm({ op: 'config' })).status, 200);
  });

  await t.test('what is refused before anything is saved', async () => {
    const b = pdf('REC-BAD');
    const err = async (body, code, st) => { const r = await E.ftm(body); assert.equal(r.status, st, JSON.stringify(r.body)); assert.equal(r.body.error, code); };
    await err(put('BAD-1', b, 'application/pdf'), 'bad_value', 400);
    await err({ ...put('EV-0001', b, 'application/pdf'), files: [] }, 'bad_file', 400);
    await err({ ...put('EV-0001', b, 'application/pdf'), files: [put('EV-0001', b, 'application/pdf').files[0], put('EV-0001', b, 'application/pdf').files[0]] }, 'bad_file', 400);
    await err(put('EV-0001', b, 'image/jpeg'), 'bad_file', 400);                                  // not a JPEG
    await err({ ...put('EV-0001', b, 'application/pdf'), files: [{ ...put('EV-0001', b, 'application/pdf').files[0], sha256: sha(Buffer.from('x')) }] }, 'sha_mismatch', 400);
    await err(put('EV-0001', b, 'application/pdf', { store_id: 'F04-K' }), 'store_not_ready', 409);  // no Drive folder for that store
    await err(put('EV-0001', b, 'application/pdf', { category_id: 'gas' }), 'category_not_usable', 409);   // gas is a reimbursement
    await err(put('EV-0001', b, 'application/pdf', { emp_id: '102' }), 'employee_not_active', 409);
    await err(put('EV-0001', b, 'application/pdf', { amount_cents: -1 }), 'bad_value', 400);
    assert.equal((await E.q(`select count(*)::int n from invoice_ftm_receipts`))[0].n, 0);
    assert.equal(E.drive.uploads, 0);
  });

  let fileId, driveId;
  await t.test('a supplies receipt: saved once in FTM Receipts, read, posted, renamed, filed and queued for QuickBooks', async () => {
    E.fixtures.set('REC-0001', { readable: true, documents: [receipt('2026-10-05', [['PAPER TOWEL', '2', '6.50', '13.00'], ['GLOVES', '1', '9.00', '9.00']], { tax: '1.04' })] });
    const bytes = jpg('REC-0001');
    const r = await E.ftm(put('EV-0001', bytes, 'image/jpeg', { amount_cents: 2304 }));
    assert.equal(r.status, 200, JSON.stringify(r.body)); assert.deepEqual(r.body, { evidence_id: 'EV-0001', state: 'reading' });
    const [f] = await E.q(`select * from invoice_files where source='ftm'`);
    fileId = f.id; driveId = f.drive_file_id;
    assert.equal(E.drive.pathOf(driveId), 'LaLa/FTM Receipts');
    assert.deepEqual(E.drive.items.get(driveId).appProperties, { ftm_evidence: 'EV-0001', ftm_sha256: sha(bytes) });
    assert.equal(f.submitter, 'Test Crew A'); assert.equal(f.store_id, 'F06'); assert.equal(f.intake_status, 'pending');
    // The same receipt again (FTM had no answer): the same answer, nothing saved twice.
    const again = await E.ftm(put('EV-0001', bytes, 'image/jpeg', { amount_cents: 2304, files: [{ ...put('EV-0001', bytes, 'image/jpeg').files[0], name: 'other-name.jpg' }] }));
    assert.equal(again.status, 200); assert.equal(again.body.state, 'reading'); assert.equal(E.drive.uploads, 1);
    // The same ID with other content is another receipt under a used ID.
    const other = await E.ftm(put('EV-0001', jpg('REC-OTHER'), 'image/jpeg'));
    assert.equal(other.status, 409); assert.equal(other.body.error, 'evidence_conflict');
    // The intake's scan never takes the FTM folder for an upload folder.
    assert.equal((await E.worker()).body.ok, true);
    const [d] = await E.q(`select * from invoice_docs where file_id=$1`, [fileId]);
    assert.equal(d.doc_type, 'receipt'); assert.equal(d.posting_kind, 'purchase');
    assert.equal(d.status, 'posted', JSON.stringify(d.reasons)); assert.equal(d.posted_mode, 'auto');
    const codes = d.reasons.map(x => x.code);
    for (const c of ['receipt_route', 'invoice_no_missing', 'vendor_kind_unset', 'ftm_amount_differs']) assert.ok(!codes.includes(c), c);
    // The employee chose 備品: the lines no product decides are not food, although the vendor sells food.
    assert.equal(d.food_kind, 'nonfood');
    assert.equal((await E.q(`select count(*)::int n from invoice_files`))[0].n, 1, 'no second record of the same original');
    const nf = E.drive.items.get(driveId);
    assert.match(nf.name, /^2026-10-05_VendorA_INT-[0-9A-F]+\.jpg$/);
    assert.equal(E.drive.pathOf(driveId), 'LaLa/2026/10/未照合');
    assert.equal(E.sent.length, 1, 'sent to QuickBooks once (Moto 2026-12-08 の 7: receipts too)');
    assert.equal(E.sent[0].attachment.name, nf.name);
    const s = await E.ftm({ op: 'status', evidence_ids: ['EV-0001', 'EV-9999'] });
    assert.deepEqual(s.body.receipts.map(x => [x.evidence_id, x.state]), [['EV-0001', 'qb_sent'], ['EV-9999', 'not_found']]);
    // The app's copy says 食材以外 (the existing cost screens).
    const [app] = await E.q(`select value from app_state where key='spl_invoices_F06'`);
    assert.equal(app.value.find(x => x.intakeDocId === d.id).purpose, '食材以外');
    // Review screens: the list says the source; one receipt shows who sent it and what for.
    const list = (await E.api({ action: 'list' })).body.rows;
    assert.equal(list.find(x => x.id === d.id).source, 'ftm');
    const g = (await E.api({ action: 'get', doc_id: d.id })).body;
    assert.equal(g.ftm.evidence_id, 'EV-0001'); assert.equal(g.ftm.emp_name, 'Test Crew A'); assert.equal(g.ftm.category, '備品・消耗品');
    assert.equal(g.ftm.purpose, 'Test purpose'); assert.equal(Number(g.ftm.amount_cents), 2304);
  });

  await t.test('a food receipt whose total is not the amount entered waits for a person, named for what to check', async () => {
    await E.setMode({ exc_name: true, complete_known: true });
    E.fixtures.set('REC-0002', { readable: true, documents: [receipt('2026-10-06', [['ONION 10LB', '1', '12.00', '12.00']])] });
    const r = await E.ftm(put('EV-0002', pdf('REC-0002'), 'application/pdf', { category_id: 'food', amount_cents: 1500 }));
    assert.equal(r.status, 200);
    await E.worker();
    const [f] = await E.q(`select * from invoice_files where id=(select file_id from invoice_ftm_receipts where evidence_id='EV-0002')`);
    const [d] = await E.q(`select * from invoice_docs where file_id=$1`, [f.id]);
    assert.equal(d.status, 'review'); assert.deepEqual(holding(d), ['ftm_amount_differs']); assert.equal(d.food_kind, 'food');
    assert.match(E.drive.items.get(f.drive_file_id).name, /^要確認_申告額と違う_2026-10-06_VendorA_不明\.pdf$/);
    const s = (await E.ftm({ op: 'status', evidence_ids: ['EV-0002'] })).body.receipts[0];
    assert.equal(s.state, 'exception'); assert.deepEqual(s.reasons, [{ code: 'ftm_amount_differs', ja: 'FTM で入れた金額とレシートの合計が違う', en: 'The total differs from the amount entered in FTM' }]);
    assert.equal(E.sent.length, 1, 'nothing more to QuickBooks');
    // Accounting finds the receipt says 12.00 and posts it with a reason: then it gets its name and goes to QuickBooks.
    const p = await E.api({ action: 'post', doc_id: d.id, version: d.version, reason: 'レシートの金額で確認' });
    assert.equal(p.status, 200, JSON.stringify(p.body));
    await E.worker();
    assert.match(E.drive.items.get(f.drive_file_id).name, /^2026-10-06_VendorA_INT-[0-9A-F]+\.pdf$/);
    assert.equal(E.sent.length, 2);
    assert.equal((await E.ftm({ op: 'status', evidence_ids: ['EV-0002'] })).body.receipts[0].state, 'qb_sent');
  });

  await t.test('a correction keeps what FTM sent: the amount check goes when the total is made right', async () => {
    E.fixtures.set('REC-0003', { readable: true, documents: [receipt('2026-10-06', [['RICE 50LB', '1', '40.00', '40.00']], { total: '41.00' })] });
    await E.ftm(put('EV-0003', pdf('REC-0003'), 'application/pdf', { category_id: 'food', amount_cents: 4000 }));
    await E.worker();
    const [d] = await E.q(`select * from invoice_docs where file_id=(select file_id from invoice_ftm_receipts where evidence_id='EV-0003')`);
    assert.deepEqual(holding(d), ['ftm_amount_differs', 'total_mismatch']);
    const ed = await E.api({ action: 'edit', doc_id: d.id, version: d.version, header: { total_cents: 4000 }, reason: '読み違い' });
    assert.equal(ed.status, 200, JSON.stringify(ed.body));
    const [d2] = await E.q(`select * from invoice_docs where id=$1`, [d.id]);
    assert.deepEqual(holding(d2), [], 'still a receipt from FTM: no receipt_route, no invoice number asked');
    assert.equal(d2.posting_kind, 'purchase'); assert.equal(d2.food_kind, 'food');
  });

  await t.test('a receipt put in Drive by hand is still not a purchase (receipt_route)', async () => {
    E.fixtures.set('REC-DRIVE', { readable: true, documents: [receipt('2026-10-06', [['TOWEL', '1', '5.00', '5.00']])] });
    const id = E.drive.file('scan.pdf', pdf('REC-DRIVE'), 'U6');
    await E.worker();
    const [d] = await E.q(`select d.* from invoice_docs d join invoice_files f on f.id=d.file_id where f.drive_file_id=$1`, [id]);
    assert.equal(d.status, 'review'); assert.equal(d.posting_kind, 'none'); assert.ok(d.reasons.some(x => x.code === 'receipt_route'));
  });

  await t.test('no answer from Drive or the database: the same request again saves it once', async () => {
    E.fixtures.set('REC-0004', { readable: true, documents: [receipt('2026-10-06', [['FOIL', '1', '8.00', '8.00']])] });
    const body = put('EV-0004', pdf('REC-0004'), 'application/pdf');
    E.drive.failUpload = 1;
    const a = await E.ftm(body);
    assert.equal(a.status, 503); assert.deepEqual(a.body, { error: 'drive_unavailable', retry: true });
    const [r1] = await E.q(`select state, last_error, file_id from invoice_ftm_receipts where evidence_id='EV-0004'`);
    assert.equal(r1.state, 'uploading'); assert.match(r1.last_error, /drive_upload_500/); assert.equal(r1.file_id, null);
    // Saved in Drive, then the answer to the database is lost: the next try finds the file it saved.
    const before = E.drive.uploads;
    E.failNext('invoice_ftm_receipt_done');
    const b = await E.ftm(body);
    assert.equal(b.status, 500);
    assert.equal(E.drive.uploads, before + 1);
    const c = await E.ftm(body);
    assert.equal(c.status, 200, JSON.stringify(c.body)); assert.equal(c.body.state, 'reading');
    assert.equal(E.drive.uploads, before + 1, 'not uploaded twice');
    assert.equal((await E.q(`select count(*)::int n from invoice_files where source='ftm'`))[0].n, 4);
  });

  await t.test('two tries of the same receipt at once: one saves it, the other is told to ask again', async () => {
    E.fixtures.set('REC-0005', { readable: true, documents: [receipt('2026-10-06', [['WRAP', '1', '3.00', '3.00']])] });
    const body = put('EV-0005', pdf('REC-0005'), 'application/pdf');
    let open; E.drive.gate = new Promise(r => { open = r; });
    const first = E.ftm(body);
    await new Promise(r => setTimeout(r, 30));
    // the second answers at once (it must not wait behind the first upload, or upload a copy of its own)
    const second = await Promise.race([E.ftm(body), new Promise(r => setTimeout(() => r({ status: 'no answer while the first was saving' }), 500))]);
    assert.equal(second.status, 409); assert.deepEqual(second.body, { error: 'busy', retry: true });
    open(); E.drive.gate = null;
    assert.equal((await first).status, 200);
    assert.equal((await E.ftm(body)).body.state, 'reading');
    assert.equal((await E.q(`select count(*)::int n from invoice_ftm_receipts r join invoice_files f on f.id=r.file_id where r.evidence_id='EV-0005'`))[0].n, 1);
  });

  await t.test('status: at most 100 IDs of the right form', async () => {
    assert.equal((await E.ftm({ op: 'status', evidence_ids: ['bad'] })).status, 400);
    assert.equal((await E.ftm({ op: 'status', evidence_ids: Array.from({ length: 101 }, (_, i) => 'EV-' + String(i).padStart(4, '0')) })).status, 400);
  });
});

// Codex 2026-12-09（#271 の再レビュー）on synthetic data:
//  1. An employee is stopped as the employee master stops one (emp_blocked_of: data.status first, 退職, or the OS account turned off),
//     for what FTM shows (config) and for a new receipt; turned back on, they can send again.
//  2. The first two receipts of a store sent at the same time, one of them recorded only on its second try: two receipts, two originals,
//     both in the one folder the database recorded for the store.
test('Codex 2026-12-09 (#271): the employee master decides who is stopped; two first receipts of a store share one folder', async (t) => {
  const E = await setup();
  try {
    await E.enableKey();
    await E.pg.exec(`reset role; alter table public.employees add column data jsonb; set role service_role`);
    const asOffice = async sql => { await E.pg.exec('reset role'); try { await E.pg.exec(sql); } finally { await E.pg.exec('set role service_role'); } };
    const ok = async () => (await E.ftm({ op: 'config', emp_id: '101' })).body.employee.ok;
    // The same reading as the employee master's (20261023090000), with that function and without it.
    const guard = fs.readFileSync(new URL('../supabase/migrations/20261023090000_employee_resign_guard.sql', import.meta.url), 'utf8');
    const fn = guard.match(/create or replace function public\.emp_blocked_of\(p_status text, d jsonb\)[\s\S]*?\$\$;\n/)[0];
    const cases = [['{"status":"退職"}', false], ['{"osDisabled":true}', false], ['{"status":"在籍"}', true], ['{}', true], ['null', true]];

    await t.test('stopped by the status in data or the OS account, though the column says 在籍; back again when turned on', async () => {
      for (const withFn of [false, true]) {
        if (withFn) await asOffice(fn);
        for (const [data, active] of cases) {
          await asOffice(`update public.employees set status='在籍', data=${data === 'null' ? 'null' : `'${data}'::jsonb`} where id=101`);
          assert.equal(await ok(), active, `${withFn ? 'emp_blocked_of' : 'inline'} ${data}`);
          const r = await E.ftm(put('EV-E' + (withFn ? 'F' : 'I') + String(cases.findIndex(c => c[0] === data)).padStart(3, '0'), pdf('EMP-' + data), 'application/pdf'));
          if (active) assert.equal(r.status, 200, JSON.stringify(r.body));
          else { assert.equal(r.status, 409, JSON.stringify(r.body)); assert.equal(r.body.error, 'employee_not_active'); }
        }
      }
      // The column alone still stops one with no status in data.
      await asOffice(`update public.employees set status='退職', data='{}'::jsonb where id=101`);
      assert.equal(await ok(), false);
      await asOffice(`update public.employees set status='在籍', data=null where id=101`);
    });

    await t.test('two first receipts of a store at the same time, one recorded on its second try: two originals in one folder', async () => {
      await asOffice(`delete from invoice_folders where role='ftm_receipts'`);
      for (const f of E.drive.items.values()) if (f.mimeType.includes('folder') && f.name === 'FTM Receipts') f.trashed = true;
      // Both look for the folder before either has made it.
      const find = E.drive.findFolders.bind(E.drive);
      let arrived = 0, both; const met = new Promise(r => { both = r; });
      E.drive.findFolders = async (...a) => { const r = await find(...a); if (++arrived === 2) both(); await met; return r; };
      const a = put('EV-C001', pdf('CONC-1'), 'application/pdf'), b = put('EV-C002', pdf('CONC-2'), 'application/pdf');
      const before = E.drive.uploads;
      E.failNext('invoice_ftm_receipt_done');
      const [ra, rb] = await Promise.all([E.ftm(a), E.ftm(b)]);
      E.drive.findFolders = find;
      const failed = [ra, rb].filter(r => r.status !== 200);
      assert.equal(failed.length, 1, JSON.stringify([ra, rb]));
      const again = await E.ftm(ra.status === 200 ? b : a);
      assert.equal(again.status, 200, JSON.stringify(again.body));
      assert.equal(E.drive.uploads, before + 2, 'one upload per receipt');
      const rows = await E.q(`select r.evidence_id, f.drive_file_id from invoice_ftm_receipts r join invoice_files f on f.id=r.file_id where r.evidence_id in ('EV-C001','EV-C002')`);
      assert.equal(rows.length, 2);
      const [folder] = await E.q(`select id from invoice_folders where store_id='F06' and role='ftm_receipts'`);
      for (const x of rows) assert.deepEqual(E.drive.items.get(x.drive_file_id).parents, [folder.id]);
      const originals = [...E.drive.items.values()].filter(f => f.appProperties && ['EV-C001', 'EV-C002'].includes(f.appProperties.ftm_evidence) && !f.trashed);
      assert.equal(originals.length, 2);
    });
  } finally { await E.pg.close(); }
});
