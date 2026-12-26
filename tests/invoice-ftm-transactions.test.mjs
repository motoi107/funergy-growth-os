// Saving and syncing, one receipt at a time, from the normal entrance to the QuickBooks ledger (Moto 2026-12-08 15:38 HST の依頼 3).
// Synthetic data only: the real SQL (PGlite, kept on disk so the database can be closed and opened again), the real ftm-expense and
// invoice-intake handlers, stand-ins for Drive, the AI and Gmail. Nothing here reaches production.
//
// Every stage is checked against what it should hold: counts (originals in Drive, records, documents, lines, ledger rows, mails),
// amounts (the receipt, each line, the store's purchases by class) and states (what FTM is told, what the accounting screen shows).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createHandler as intakeHandler } from '../supabase/functions/invoice-intake/handler.mjs';
import { createHandler as ftmHandler } from '../supabase/functions/ftm-expense/handler.mjs';
import { parseResponse } from '../invoice/extract.mjs';
import { INFO_REASONS } from '../invoice/rules.mjs';

const { PGlite } = await import(process.env.BOT_PGLITE_MODULE || './runtime/node_modules/@electric-sql/pglite/dist/index.js');
const SQL = fs.readFileSync(new URL('../db/invoice-intake.sql', import.meta.url), 'utf8');
const WORKER_KEY = 'synthetic-worker-key-0123456789';
const FTM_KEY = 'synthetic-ftm-key-0123456789abcdefghijklmnop';
const OFFICE = '00000000-0000-4000-8000-0000000000a2', OFFICE2 = '00000000-0000-4000-8000-0000000000a3';
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const NOW = Date.parse('2026-10-06T20:00:00Z');
const holding = d => d.reasons.map(x => x.code).filter(c => !INFO_REASONS.includes(c)).sort();

class FakeDrive {
  constructor() { this.items = new Map(); this.n = 0; this.uploads = 0; this.uploadCalls = 0; this.gate = null; }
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
  // A person puts something in the bin (this system never does: the adapter has no delete and no trash).
  removeByPerson(id) { this.items.get(id).trashed = true; }
  async findFolders(parent, name) { return [...this.items.values()].filter(f => f.mimeType.includes('folder') && f.parents.includes(parent) && f.name === name && !f.trashed).map(f => ({ id: f.id, name: f.name })); }
  async createFolder(parent, name) { const id = 'd' + (++this.n); this.folder(id, name, parent); return { id, name }; }
  async listNames(folder) { return [...this.items.values()].filter(f => f.parents.includes(folder) && !f.trashed).map(f => ({ id: f.id, name: f.name })); }
  async upload({ parentId, name, mime, bytes, appProperties, id: want }) {
    const gate = this.gate;
    if (gate) await gate;
    if (!this.items.has(parentId) || this.items.get(parentId).trashed) { const e = new Error('drive_upload_404'); e.status = 404; throw e; }
    this.uploadCalls++;   // also the ones Drive refuses (an ID in use): a try should look under the ID first, not send the bytes again
    if (want && this.items.has(want)) { const e = new Error('drive_upload_409'); e.status = 409; throw e; }
    this.uploads++;
    const id = this.file(name, bytes, parentId, { mime, created: new Date(NOW).toISOString(), id: want });
    this.items.get(id).appProperties = { ...appProperties };
    return this.meta(this.items.get(id));
  }
  async findByAppProperty(folderId, key, value) {
    return [...this.items.values()].filter(f => f.parents.includes(folderId) && !f.trashed && f.appProperties && f.appProperties[key] === value).map(f => this.meta(f));
  }
  // Every live (not in the bin) original that carries this evidence ID, wherever it was moved.
  copies(ev) { return [...this.items.values()].filter(f => !f.trashed && f.appProperties && f.appProperties.ftm_evidence === ev); }
  pathOf(id) { const out = []; let f = this.items.get(id); while (f && f.parents[0]) { f = this.items.get(f.parents[0]); if (f) out.unshift(f.name); } return out.join('/'); }
}

const pdf = tag => '%PDF-1.4\n<< /Type /Page >>\n' + tag + '\n%%EOF';
// What the AI answers for one original: one document.
const fx = d => ({ readable: true, documents: [d] });
// A shop receipt as the AI reads it (no ship-to, no invoice number); lines [item code, name, amount].
function receipt(date, lines, { total, vendor = 'Vendor A Inc.', type = 'receipt' } = {}) {
  const sum = lines.reduce((a, l) => a + Math.round(Number(l[2]) * 100), 0);
  return { doc_type: type, pages: [1], pages_marked: [], vendor_name: vendor, ship_to: null, invoice_number: null,
    invoice_date_text: `${date.slice(5, 7)}/${date.slice(8, 10)}/${date.slice(0, 4)}`, invoice_date: date,
    currency: 'USD', subtotal: (sum / 100).toFixed(2), tax: '0.00', total: total ?? (sum / 100).toFixed(2), references: [],
    lines: lines.map(([code, name, amount]) => ({ page: 1, item_code: code, description: name, qty: '1', unit: null, pack: null, unit_price: amount, amount })) };
}
const RICE_TOWEL = ['2026-10-06', [['R100', 'RICE 20LB', '40.00'], ['T200', 'PAPER TOWEL', '10.00']]];
// Another receipt of the same kind with other amounts (the same vendor, day and total would be a possible duplicate, rightly held).
const rt = (rice, towel) => receipt('2026-10-06', [['R100', 'RICE 20LB', rice], ['T200', 'PAPER TOWEL', towel]]);
const cents = (...a) => a.reduce((x, y) => x + Math.round(Number(y) * 100), 0);

async function open(dir, { vendorAuto = false, completeKnown = false, excName = false, route = 'invoice-intake', fresh = true } = {}) {
  const pg = new PGlite(dir);
  if (fresh) {
    await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls; create schema auth; create table auth.users(id uuid primary key);
      create table public.manager_auth(user_id uuid primary key, role text, emp_id text); grant select on public.manager_auth to service_role;
      create table public.app_state(key text primary key, value jsonb, updated_at timestamptz); grant select, insert, update on public.app_state to service_role;
      create table public.vendors(id text primary key, name text, data jsonb); grant select on public.vendors to service_role;
      create table public.ingredients(code text primary key, name text, unit text, vendor text, qty numeric, data jsonb); grant select on public.ingredients to service_role;
      insert into public.ingredients values ('I-RICE','Rice','BAG','VendorA',1,'{"cat":1000}'),('I-TOWEL','Paper towel','PK','VendorA',1,'{"cat":40000}');
      create table public.employees(id bigint primary key, name text, store text, status text, role text); grant select on public.employees to service_role;
      insert into public.employees values (101, 'Test Crew A', 'F06', '在籍', 'crew'), (103, 'Test Crew C', 'F01', '在籍', 'crew');`);
    await pg.query('insert into manager_auth(user_id, role) values($1, $2), ($3, $2)', [OFFICE, 'office', OFFICE2]);
    await pg.exec(SQL);
    await pg.query(`update invoice_settings set value=jsonb_build_object('key',$1::text,'enabled',true) where key='worker'`, [WORKER_KEY]);
    await pg.query(`update invoice_settings set value=jsonb_build_object('sha256',$1::text,'enabled',true) where key='ftm'`, [sha(FTM_KEY)]);
    await pg.query(`update invoice_settings set value=value||$1::jsonb where key='mode'`, [JSON.stringify({ intake: true, auto_post: true, organize: true, mirror: true,
      start_at: '2026-10-01T00:00:00Z', rename: true, rename_since: '2026-10-01T00:00:00Z', complete_known: completeKnown, exc_name: excName })]);
    await pg.exec(`
      update invoice_settings set value=value||'{"currency_when_absent":"USD","closed_through":"2026-08","batch":10}' where key='rules';
      update invoice_settings set value=value||'{"enabled":true,"from":"sender@example.test","to":"qb@example.test","since":"2026-10-01T00:00:00Z"}' where key='qb';
      insert into invoice_gmail_auth(id, account, refresh_token, scopes, status)
        values (1, 'sender@example.test', 'synthetic-refresh', '{https://www.googleapis.com/auth/gmail.send,https://www.googleapis.com/auth/gmail.readonly}', 'ok');
      insert into invoice_stores(store_id,label,root_folder_id,upload_folder_id,active,auto_post,aliases) values
       ('F06','LaLa','R6','U6',true,true,'{"LaLa Izakaya","100 Test Street"}'),('F01','ToriTon','R1','U1',true,true,'{"ToriTon","200 Test Street"}');
      insert into invoice_item_maps(vendor_key,vendor_item_code,spec_key,purchase_unit,ingredient_code,verified,auto_post) values
       ('v1','R100','','','I-RICE',true,true),('v1','T200','','','I-TOWEL',true,true);`);
    await pg.query(`insert into invoice_vendor_rules(vendor_key,display_name,aliases,food_kind,auto_post) values ('v1','VendorA','{"VENDOR A INC."}','food',$1)`, [vendorAuto]);
    await pg.query(`update invoice_settings set value=value||jsonb_build_object('route',$1::text) where key='qb'`, [route]);
  }
  await pg.exec('set role service_role');
  return pg;
}

// One "session": handlers on one database connection, with the Drive, the AI and the mailbox that outlive a restart.
function session(pg, world, { token = 'tok-office' } = {}) {
  let failNext = null;
  const db = { async rpc(name, p) {
    if (failNext === name) { failNext = null; throw new Error('connection_lost'); }
    const r = await pg.query(`select public.${name}($1::jsonb) as v`, [JSON.stringify(p ?? {})]); return r.rows[0].v; } };
  const ai = async parts => {
    const key = Buffer.from(parts[0].base64, 'base64').toString('latin1');
    const fx = [...world.fixtures.entries()].find(([tag]) => key.includes(tag));
    if (!fx) return { ok: true, readable: false, reason: 'unreadable', documents: [] };
    return { ...parseResponse(JSON.stringify(fx[1])), model: 'synthetic' };
  };
  const mailer = {
    async send(m) {
      world.sent.push(m);
      if (world.timeoutAfterSend) { world.timeoutAfterSend = false; throw new Error('timeout after the mail went'); }
      return { ok: true, messageId: '<msg-' + world.sent.length + '@synthetic>' };
    },
    async lookup(k) { return world.sent.find(x => x.idempotencyKey === k) ? { found: true, messageId: 'found' } : { found: false }; },
  };
  const users = { 'tok-office': OFFICE, 'tok-office2': OFFICE2 };
  const fetch = async (url, init) => {
    if (String(url).endsWith('/auth/v1/user')) { const id = users[(init.headers.authorization || '').replace('Bearer ', '')]; return id ? Response.json({ id }) : new Response('{}', { status: 401 }); }
    throw new Error('unexpected network call ' + url);
  };
  const env = k => ({ SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'service', SUPABASE_ANON_KEY: 'anon-key' })[k];
  const intake = intakeHandler({ env, fetch, db, drive: world.drive, ai, mailer, now: () => NOW });
  const ftm = ftmHandler({ env, fetch, db, drive: world.drive, now: () => NOW });
  const call = async (h, body, headers = {}) => { const r = await h(new Request('https://fn.test', { method: 'POST', headers, body: JSON.stringify(body) })); return { status: r.status, body: await r.json() }; };
  const q = async (s, p = []) => { await pg.query('reset role'); try { return (await pg.query(s, p)).rows; } finally { await pg.query('set role service_role'); } };
  return {
    pg, db, q, failNext(n) { failNext = n; },
    worker: () => call(intake, { action: 'worker' }, { 'x-invoice-worker-key': WORKER_KEY }),
    api: body => call(intake, body, { authorization: 'Bearer ' + token }),
    ftm: (body, headers = { authorization: 'Bearer ' + FTM_KEY }) => call(ftm, body, headers),
    status: async ids => (await call(ftm, { op: 'status', evidence_ids: ids }, { authorization: 'Bearer ' + FTM_KEY })).body.receipts,
    month: async ym => (await q(`select public.invoice_purchase_month($1) v`, [ym]))[0].v,
  };
}
function world() {
  const drive = new FakeDrive();
  drive.folder('R6', 'LaLa', 'INV'); drive.folder('U6', '00_Upload', 'R6');
  drive.folder('R1', 'ToriTon', 'INV'); drive.folder('U1', '00_Upload', 'R1');
  return { drive, fixtures: new Map(), sent: [], timeoutAfterSend: false };
}
const put = (id, bytes, extra = {}) => ({ op: 'receipt_put', evidence_id: id, emp_id: '101', store_id: 'F06', category_id: 'food',
  purpose: 'Test purpose', amount_cents: 5000, files: [{ name: 'receipt.pdf', mime: 'application/pdf', base64: Buffer.from(bytes).toString('base64'), sha256: sha(Buffer.from(bytes)) }], ...extra });
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ftm-tx-'));
const N = x => Number(x || 0);
const tot = (s, k) => (s && s.tot && s.tot[k]) || { n: 0, c: 0 };
// What the store's purchases say for the month: confirmed (A) count and amount, by class; waiting (C); every other store.
async function purchases(S, store = 'F06') {
  const m = (await S.month('2026-10')).summary;
  const s = m.stores[store] || null;
  return { A: [N(tot(s, 'A').n), N(tot(s, 'A').c)], C: [N(tot(s, 'C').n), N(tot(s, 'C').c)], cls: s ? Object.fromEntries(Object.entries(s.cls).map(([k, v]) => [k, N(v)])) : null,
    others: Object.keys(m.stores).filter(k => k !== store && (N(tot(m.stores[k], 'A').c) || N(tot(m.stores[k], 'C').c))) };
}
// The counts that must never grow by retrying, restarting or reading again.
async function counts(S, W, ev) {
  const [r] = await S.q(`select (select count(*) from invoice_ftm_receipts where evidence_id=$1) rec, (select count(*) from invoice_files f join invoice_ftm_receipts x on x.file_id=f.id where x.evidence_id=$1) files,
    (select count(*) from invoice_docs d join invoice_ftm_receipts x on x.file_id=d.file_id where x.evidence_id=$1) docs,
    (select count(*) from invoice_lines l join invoice_docs d on d.id=l.doc_id join invoice_ftm_receipts x on x.file_id=d.file_id where x.evidence_id=$1) lines,
    (select count(*) from invoice_qb_outbox o join invoice_ftm_receipts x on x.file_id=o.file_id where x.evidence_id=$1) ledger`, [ev]);
  return { drive: W.drive.copies(ev).length, rec: N(r.rec), files: N(r.files), docs: N(r.docs), lines: N(r.lines), ledger: N(r.ledger), mails: W.sent.length };
}
const docOf = async (S, ev) => (await S.q(`select d.* from invoice_docs d join invoice_ftm_receipts x on x.file_id=d.file_id where x.evidence_id=$1`, [ev]))[0];
const fileOf = async (S, ev) => (await S.q(`select f.* from invoice_files f join invoice_ftm_receipts x on x.file_id=f.id where x.evidence_id=$1`, [ev]))[0];

test('1. FTM receipt 食材 $40 + 備品 $10 = $50, complete_known OFF (vendor in 確認 mode): waits for accounting, then once to QuickBooks; the same after a restart', async () => {
  const dir = tmpDir(), W = world();
  try {
    let S = session(await open(dir), W);
    const ev = 'EV-TX0001', bytes = pdf('TX0001');
    W.fixtures.set('TX0001', fx(receipt(...RICE_TOWEL)));

    // 受付: saved by Funergy＋ in the store's Drive (FTM Receipts), once
    const r = await S.ftm(put(ev, bytes));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.state, 'reading');
    assert.deepEqual(await counts(S, W, ev), { drive: 1, rec: 1, files: 1, docs: 0, lines: 0, ledger: 0, mails: 0 });
    const f0 = W.drive.copies(ev)[0];
    assert.equal(W.drive.pathOf(f0.id), 'LaLa/FTM Receipts');
    assert.match(f0.name, /^Test_Crew_A_\d{4}-\d{2}-\d{2}_LaLa_仕入れ・仕込み_50\.00\.pdf$/, 'with the amount the employee entered; named as the app names its receipts (Moto 2026-12-26)');

    // 取込: read like an invoice; the vendor's 確認 mode holds it for accounting (complete_known OFF): nothing confirmed, nothing queued
    assert.equal((await S.worker()).status, 200);
    let d = await docOf(S, ev);
    assert.deepEqual([d.status, d.doc_type, d.posting_kind, d.store_id, N(d.total_cents), d.food_kind], ['review', 'receipt', 'purchase', 'F06', 5000, 'food']);
    assert.deepEqual(holding(d), ['mode_review_vendor']);
    const lines = await S.q(`select line_no, amount_cents, ingredient_code from invoice_lines where doc_id=$1 order by line_no`, [d.id]);
    assert.deepEqual(lines.map(l => [N(l.amount_cents), l.ingredient_code]), [[4000, 'I-RICE'], [1000, 'I-TOWEL']]);
    assert.deepEqual(await counts(S, W, ev), { drive: 1, rec: 1, files: 1, docs: 1, lines: 2, ledger: 0, mails: 0 });
    let st = (await S.status([ev]))[0];
    assert.equal(st.state, 'exception'); assert.deepEqual(st.reasons.map(x => x.code), ['mode_review_vendor']);
    assert.deepEqual(await purchases(S), { A: [0, 0], C: [1, 5000], cls: { food: 0, liquor: 0, beverage: 0, supply: 0, nonfood: 0 }, others: [] }, 'waiting, not in the cost');

    // 経理が反映 (この内容で反映): named now, queued and sent once
    const p = await S.api({ action: 'post', doc_id: d.id, version: d.version, reason: 'レシートと金額を確認' });
    assert.equal(p.status, 200, JSON.stringify(p.body));
    await S.worker();
    d = await docOf(S, ev);
    assert.deepEqual([d.status, d.posted_mode], ['posted', 'manual']);
    const f1 = W.drive.copies(ev)[0];
    assert.match(f1.name, /^Test_Crew_A_\d{4}-\d{2}-\d{2}_LaLa_仕入れ・仕込み_50\.00\.pdf$/);
    assert.equal(W.drive.pathOf(f1.id), 'LaLa/2026/10/未照合', 'filed in the month folder (未照合)');
    assert.deepEqual(await counts(S, W, ev), { drive: 1, rec: 1, files: 1, docs: 1, lines: 2, ledger: 1, mails: 1 });
    assert.equal(W.sent[0].attachment.name, f1.name);
    assert.equal(sha(Buffer.from(W.sent[0].attachment.bytes)), sha(Buffer.from(bytes)), 'the original as saved, byte for byte');
    st = (await S.status([ev]))[0];
    assert.equal(st.state, 'qb_sent');
    // Posted by a person: in the store's cost at once, by line class (the towel is a supply)
    assert.deepEqual(await purchases(S), { A: [1, 5000], C: [0, 0], cls: { food: 4000, liquor: 0, beverage: 0, supply: 1000, nonfood: 0 }, others: [] });

    // 再起動: the database closed and opened again, a new session (another accounting user) opens the same receipt
    await S.pg.close();
    S = session(await open(dir, { fresh: false }), W, { token: 'tok-office2' });
    const g = await S.api({ action: 'get', doc_id: d.id });
    assert.equal(g.status, 200);
    assert.deepEqual([g.body.doc.store_id, N(g.body.doc.total_cents), g.body.doc.status, g.body.ftm.evidence_id, N(g.body.ftm.amount_cents)], ['F06', 5000, 'posted', ev, 5000]);
    assert.deepEqual((await S.status([ev]))[0].state, 'qb_sent');
    // Reading again changes nothing (no second record, document, line, ledger row or mail)
    await S.worker(); await S.worker();
    assert.deepEqual(await counts(S, W, ev), { drive: 1, rec: 1, files: 1, docs: 1, lines: 2, ledger: 1, mails: 1 });
    assert.deepEqual(await purchases(S), { A: [1, 5000], C: [0, 0], cls: { food: 4000, liquor: 0, beverage: 0, supply: 1000, nonfood: 0 }, others: [] });
    // A late answer to the first put (FTM sends it again) tells the newest state, never "received"
    assert.equal((await S.ftm(put(ev, bytes))).body.state, 'qb_sent');
    await S.pg.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('1b. the same receipt with complete_known ON: completed and sent by the worker; in the cost once accounting reconciles it', async () => {
  const dir = tmpDir(), W = world();
  try {
    const S = session(await open(dir, { completeKnown: true }), W);
    const ev = 'EV-TX0002';
    W.fixtures.set('TX0002', fx(receipt(...RICE_TOWEL)));
    assert.equal((await S.ftm(put(ev, pdf('TX0002')))).status, 200);
    await S.worker(); await S.worker();
    let d = await docOf(S, ev);
    assert.deepEqual([d.status, d.posted_mode], ['posted', 'auto'], 'the vendor\'s 確認 mode does not hold it');
    assert.deepEqual(await counts(S, W, ev), { drive: 1, rec: 1, files: 1, docs: 1, lines: 2, ledger: 1, mails: 1 });
    assert.equal((await S.status([ev]))[0].state, 'qb_sent');
    // Posted by the worker: waiting for accounting's reconciliation before it is in the cost
    assert.deepEqual(await purchases(S), { A: [0, 0], C: [1, 5000], cls: { food: 0, liquor: 0, beverage: 0, supply: 0, nonfood: 0 }, others: [] });
    const r = await S.api({ action: 'reconcile', doc_id: d.id, version: d.version, result: 'reconciled', note: '' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(await purchases(S), { A: [1, 5000], C: [0, 0], cls: { food: 4000, liquor: 0, beverage: 0, supply: 1000, nonfood: 0 }, others: [] });
    await S.worker();
    assert.deepEqual(await counts(S, W, ev), { drive: 1, rec: 1, files: 1, docs: 1, lines: 2, ledger: 1, mails: 1 }, 'reconciling sends nothing twice');
    // A line no product decides goes by the category the employee chose (not guessed): here, all of an unmapped receipt is food
    const ev2 = 'EV-TX0003';
    W.fixtures.set('TX0003', fx(receipt('2026-10-06', [[null, 'SOMETHING', '12.00']])));
    assert.equal((await S.ftm(put(ev2, pdf('TX0003'), { amount_cents: 1200 }))).status, 200);
    await S.worker(); await S.worker();
    d = await docOf(S, ev2);
    await S.api({ action: 'reconcile', doc_id: d.id, version: d.version, result: 'reconciled', note: '' });
    assert.deepEqual((await purchases(S)).cls, { food: 5200, liquor: 0, beverage: 0, supply: 1000, nonfood: 0 });
    await S.pg.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('2. sent again and stopped half way: every completed step is reused, the rest goes on from where it stopped', async (t) => {
  const dir = tmpDir(), W = world();
  try {
    const S = session(await open(dir, { completeKnown: true }), W);

    await t.test('the same ID and content twice, and two at the same moment: one original, one record', async () => {
      const ev = 'EV-TX0101', b = pdf('TX0101');
      W.fixtures.set('TX0101', fx(rt('41.00', '10.00')));
      let release; W.drive.gate = new Promise(r => { release = r; });
      const first = S.ftm(put(ev, b, { amount_cents: cents('41.00', '10.00') }));
      await new Promise(r => setTimeout(r, 20));
      const second = await Promise.race([S.ftm(put(ev, b, { amount_cents: cents('41.00', '10.00') })), new Promise(r => setTimeout(() => r({ status: 'no answer', body: {} }), 500))]);
      assert.deepEqual([second.status, second.body.error, second.body.retry], [409, 'busy', true], 'the second waits for the first');
      W.drive.gate = null; release();
      assert.equal((await first).body.state, 'reading');
      assert.equal((await S.ftm(put(ev, b, { amount_cents: cents('41.00', '10.00') }))).body.state, 'reading', 'sent again: the same answer');
      assert.deepEqual(await counts(S, W, ev), { drive: 1, rec: 1, files: 1, docs: 0, lines: 0, ledger: 0, mails: 0 });
    });

    await t.test('saved in Drive, then no answer from the database: the next try finds the original and records it (no second upload)', async () => {
      const ev = 'EV-TX0102', b = pdf('TX0102'), a = { amount_cents: cents('42.00', '10.00') };
      W.fixtures.set('TX0102', fx(rt('42.00', '10.00')));
      const up = W.drive.uploads;
      S.failNext('invoice_ftm_receipt_done');
      const r = await S.ftm(put(ev, b, a));
      assert.equal(r.status, 500); assert.equal(r.body.retry, true);
      assert.equal(W.drive.uploads, up + 1);
      assert.deepEqual((await S.status([ev]))[0], { evidence_id: ev, state: 'saving', retry: true }, 'not recorded yet: FTM is told to send it again');
      assert.equal((await S.ftm(put(ev, b, a))).body.state, 'reading');
      assert.equal(W.drive.uploads, up + 1, 'the original in Drive was used');
      assert.deepEqual(await counts(S, W, ev), { drive: 1, rec: 1, files: 1, docs: 0, lines: 0, ledger: 0, mails: 0 });
    });

    await t.test('a slow upload is never overlapped: the lease outlasts any Edge Function run, a second try waits, then uses the one original (PR #271 review P3-2)', async () => {
      const ev = 'EV-TX0103', b = pdf('TX0103'), a = { amount_cents: cents('43.00', '10.00') };
      W.fixtures.set('TX0103', fx(rt('43.00', '10.00')));
      let release; W.drive.gate = new Promise(r => { release = r; });
      const slow = S.ftm(put(ev, b, a));
      await new Promise(r => setTimeout(r, 20));
      const [l] = await S.q(`select extract(epoch from lease_until - now()) s from invoice_ftm_receipts where evidence_id=$1`, [ev]);
      assert.ok(Number(l.s) > 400, 'longer than the 400 s an Edge Function may run on a paid plan (150 s free)');
      // FTM sends it again while the first is still uploading (a slow line, no answer yet): told to wait, nothing uploaded
      const again = await Promise.race([S.ftm(put(ev, b, a)), new Promise(r => setTimeout(() => r({ status: 'no answer', body: {} }), 500))]);
      assert.deepEqual([again.status, again.body.error, again.body.retry], [409, 'busy', true]);
      W.drive.gate = null; release();
      assert.equal((await slow).body.state, 'reading');
      assert.equal((await S.ftm(put(ev, b, a))).body.state, 'reading', 'and then the same answer');
      assert.deepEqual(await counts(S, W, ev), { drive: 1, rec: 1, files: 1, docs: 0, lines: 0, ledger: 0, mails: 0 });
      // A try whose function was stopped before it uploaded (its lease ran out): the next try uploads the one original
      const ev2 = 'EV-TX0105', b2 = pdf('TX0105'), a2 = { amount_cents: cents('45.00', '10.00') };
      W.fixtures.set('TX0105', fx(rt('45.00', '10.00')));
      const tok = crypto.randomUUID();
      await S.q(`insert into invoice_ftm_receipts(evidence_id, emp_id, emp_name, store_id, category_id, purpose, amount_cents, mime_type, size_bytes, sha256, body_hash, lease_token, lease_until, attempts)
        values($1,'101','Test Crew A','F06','food','Test purpose',$2,'application/pdf',$3,$4,$5,$6,now() - interval '1 second',1)`,
        [ev2, a2.amount_cents, Buffer.from(b2).length, sha(Buffer.from(b2)), sha(Buffer.from(JSON.stringify([ev2, '101', 'F06', 'food', 'Test purpose', a2.amount_cents, sha(Buffer.from(b2)), 'application/pdf']))), tok]);
      assert.deepEqual((await S.status([ev2]))[0], { evidence_id: ev2, state: 'saving', retry: true });
      assert.equal((await S.ftm(put(ev2, b2, a2))).body.state, 'reading');
      assert.deepEqual(await counts(S, W, ev2), { drive: 1, rec: 1, files: 1, docs: 0, lines: 0, ledger: 0, mails: 0 });
    });

    await t.test('two readings at once, renaming and reading again: one document each, named once, sent once', async () => {
      await Promise.all([S.worker(), S.worker()]);
      await S.worker(); await S.worker();
      for (const ev of ['EV-TX0101', 'EV-TX0102', 'EV-TX0103', 'EV-TX0105']) {
        assert.deepEqual(await counts(S, W, ev).then(c => ({ ...c, mails: undefined })), { drive: 1, rec: 1, files: 1, docs: 1, lines: 2, ledger: 1, mails: undefined }, ev);
        assert.equal((await docOf(S, ev)).status, 'posted');
        assert.match(W.drive.copies(ev)[0].name, /^Test_Crew_A_\d{4}-\d{2}-\d{2}_LaLa_仕入れ・仕込み_\d+\.\d{2}(_\d+)?\.pdf$/);
        assert.equal((await S.status([ev]))[0].state, 'qb_sent');
      }
      assert.equal(W.sent.length, 4);
      assert.equal(new Set(W.sent.map(m => m.idempotencyKey)).size, 4);
    });

    await t.test('no answer right after the mail went: the result waits for a check against the sent mail, nothing is sent twice', async () => {
      const ev = 'EV-TX0104';
      W.fixtures.set('TX0104', fx(rt('44.00', '10.00')));
      W.timeoutAfterSend = true;
      assert.equal((await S.ftm(put(ev, pdf('TX0104'), { amount_cents: cents('44.00', '10.00') }))).status, 200);
      await S.worker(); await S.worker();
      const o = (await S.q(`select o.* from invoice_qb_outbox o join invoice_ftm_receipts x on x.file_id=o.file_id where x.evidence_id=$1`, [ev]))[0];
      assert.equal(o.state, 'unknown', 'registered in the ledger and handed to Gmail; the outcome is not known');
      assert.equal((await S.status([ev]))[0].state, 'qb_unknown');
      await S.worker(); await S.worker();
      assert.equal(W.sent.length, 5, 'not sent again by itself');
      const k = await S.api({ action: 'qb_lookup', id: o.id });
      assert.equal(k.status, 200, JSON.stringify(k.body));
      assert.equal((await S.status([ev]))[0].state, 'qb_sent', 'found in the sent mail');
      assert.equal(W.sent.length, 5);
      assert.deepEqual(await counts(S, W, ev), { drive: 1, rec: 1, files: 1, docs: 1, lines: 2, ledger: 1, mails: 5 });
    });

    await t.test('a late answer of an old try changes nothing', async () => {
      const ev = 'EV-TX0101';
      const before = await counts(S, W, ev);
      const r = await S.db.rpc('invoice_ftm_receipt_done', { evidence_id: ev, lease: crypto.randomUUID(), drive_file_id: 'not-the-receipt' }).catch(e => ({ error: e.message }));
      assert.equal(r.existing, true, JSON.stringify(r));
      assert.equal(r.drive_file_id, (await fileOf(S, ev)).drive_file_id, 'still the recorded original');
      assert.deepEqual(await counts(S, W, ev), before);
      assert.equal((await S.status([ev]))[0].state, 'qb_sent');
    });
    await S.pg.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('3. a different amount, a different content under the same ID, two stores: nothing unconfirmed reaches the cost or QuickBooks', async (t) => {
  const dir = tmpDir(), W = world();
  try {
    const S = session(await open(dir, { completeKnown: true, vendorAuto: true, excName: true }), W);
    await t.test('the amount entered differs from the receipt: 要確認 with its name, kept out of the cost and the ledger', async () => {
      const ev = 'EV-TX0201', b = pdf('TX0201');
      W.fixtures.set('TX0201', fx(receipt(...RICE_TOWEL)));
      assert.equal((await S.ftm(put(ev, b, { amount_cents: 6000 }))).status, 200);
      await S.worker(); await S.worker();
      const d = await docOf(S, ev);
      assert.equal(d.status, 'review', 'complete_known does not complete it');
      assert.deepEqual(holding(d), ['ftm_amount_differs']);
      assert.equal(W.drive.copies(ev)[0].name, '要確認_申告額と違う_2026-10-06_VendorA_不明.pdf', 'a receipt has no number: 不明');
      assert.deepEqual(await counts(S, W, ev), { drive: 1, rec: 1, files: 1, docs: 1, lines: 2, ledger: 0, mails: 0 });
      assert.deepEqual(await purchases(S), { A: [0, 0], C: [1, 5000], cls: { food: 0, liquor: 0, beverage: 0, supply: 0, nonfood: 0 }, others: [] });
      const st = (await S.status([ev]))[0];
      assert.deepEqual([st.state, st.reasons.map(x => x.code)], ['exception', ['ftm_amount_differs']]);
    });

    await t.test('the same evidence ID with other content: refused; the saved receipt, its record and its original are unchanged', async () => {
      const ev = 'EV-TX0201';
      const before = { rec: (await S.q(`select amount_cents, body_hash, sha256, file_id from invoice_ftm_receipts where evidence_id=$1`, [ev]))[0], drive: W.drive.copies(ev).map(f => [f.id, f.md5Checksum]) };
      const r = await S.ftm(put(ev, pdf('TX0201-OTHER'), { amount_cents: 5000 }));
      assert.deepEqual([r.status, r.body.error], [409, 'evidence_conflict']);
      const r2 = await S.ftm(put(ev, pdf('TX0201'), { amount_cents: 5000 }));   // only the amount changed
      assert.deepEqual([r2.status, r2.body.error], [409, 'evidence_conflict']);
      assert.deepEqual((await S.q(`select amount_cents, body_hash, sha256, file_id from invoice_ftm_receipts where evidence_id=$1`, [ev]))[0], before.rec);
      assert.deepEqual(W.drive.copies(ev).map(f => [f.id, f.md5Checksum]), before.drive);
      assert.deepEqual(await counts(S, W, ev), { drive: 1, rec: 1, files: 1, docs: 1, lines: 2, ledger: 0, mails: 0 });
    });

    await t.test('a receipt of another store stays in that store', async () => {
      const ev = 'EV-TX0202';
      W.fixtures.set('TX0202', fx(receipt('2026-10-06', [['R100', 'RICE 20LB', '20.00']])));
      assert.equal((await S.ftm(put(ev, pdf('TX0202'), { store_id: 'F01', emp_id: '103', amount_cents: 2000 }))).status, 200);
      await S.worker(); await S.worker();
      const d = await docOf(S, ev);
      assert.deepEqual([d.status, d.store_id], ['posted', 'F01']);
      assert.equal(W.drive.pathOf(W.drive.copies(ev)[0].id).split('/')[0], 'ToriTon');
      await S.api({ action: 'reconcile', doc_id: d.id, version: d.version, result: 'reconciled', note: '' });
      const f01 = await purchases(S, 'F01'), f06 = await purchases(S, 'F06');
      assert.deepEqual([f01.A, f01.cls.food, f01.others], [[1, 2000], 2000, ['F06']]);
      assert.deepEqual([f06.A, f06.C, f06.cls.food], [[0, 0], [1, 5000], 0], 'F06 has only its own (still waiting) receipt');
    });
    await S.pg.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('4. the work that was there before goes on as before (vendor invoices, a receipt put in Drive by hand, the old forwarder), and reimbursements never come this way', async (t) => {
  const dir = tmpDir(), W = world();
  try {
    const S = session(await open(dir, { vendorAuto: true, route: 'external' }), W);
    // A row the old forwarder (ChatGPT) sent before: it stays sent and is never listed again.
    W.drive.file('2026-09-30_VendorA_OLD.pdf', pdf('OLD'), 'R6', { created: '2026-09-30T19:00:00Z' });
    const [oldFile] = await S.q(`insert into invoice_files(drive_file_id,store_id,source,original_name,current_name,drive_created_at,current_sha256,intake_status)
      values('f1','F06','drive','old.pdf','2026-09-30_VendorA_OLD.pdf','2026-09-30T19:00:00Z',$1,'posted') returning id`, [sha(Buffer.from(pdf('OLD')))]);
    await S.q(`insert into invoice_qb_outbox(file_id,sha256,to_address,route,state,attempt_key,attempts) values($1,$2,'qb@example.test','external','sent','qb-old',1)`, [oldFile.id, sha(Buffer.from(pdf('OLD')))]);

    await t.test('a vendor invoice put straight into Drive: read, posted, named, listed once for the forwarder', async () => {
      W.fixtures.set('INV-0001', fx({ ...receipt(...RICE_TOWEL, { type: 'invoice' }), invoice_number: 'INV-0001', ship_to: 'LaLa Izakaya' }));
      const id = W.drive.file('scan.pdf', pdf('INV-0001'), 'U6', { created: '2026-10-06T19:00:00Z' });
      await S.worker(); await S.worker();
      const [d] = await S.q(`select d.* from invoice_docs d join invoice_files f on f.id=d.file_id where f.drive_file_id=$1`, [id]);
      assert.deepEqual([d.status, d.doc_type, d.store_id], ['posted', 'invoice', 'F06']);
      const list = (await S.q(`select public.invoice_qb_external_list('{}') v`))[0].v;
      assert.deepEqual(list.map(x => x.drive_file_id), [id], 'the new invoice only (the old sent row is not listed again)');
      assert.equal((await S.q(`select state from invoice_qb_outbox where attempt_key='qb-old'`))[0].state, 'sent');
    });

    await t.test('a receipt a person put in Drive is not a purchase and is not forwarded (receipt_route)', async () => {
      W.fixtures.set('HAND-0001', fx(receipt(...RICE_TOWEL)));
      const id = W.drive.file('receipt.pdf', pdf('HAND-0001'), 'U6', { created: '2026-10-06T19:05:00Z' });
      await S.worker(); await S.worker();
      const [d] = await S.q(`select d.* from invoice_docs d join invoice_files f on f.id=d.file_id where f.drive_file_id=$1`, [id]);
      assert.deepEqual([d.status, d.posting_kind], ['review', 'none']);
      assert.ok(d.reasons.some(x => x.code === 'receipt_route'));
      // v1263: the list never ticks it for 「まとめて反映」; sent anyway with that reason, the server still refuses it.
      const p = await S.api({ action: 'post', doc_id: d.id, version: d.version, reason: '経理の確認（業者・invoice番号・金額・店舗）' });
      assert.deepEqual([p.status, p.body.error], [409, 'not_a_purchase'], JSON.stringify(p.body));
      assert.equal((await S.q(`select status from invoice_docs where id=$1`, [d.id]))[0].status, 'review');
      assert.equal((await S.q(`select count(*) n from invoice_qb_outbox o join invoice_files f on f.id=o.file_id where f.drive_file_id=$1`, [id]))[0].n, 0);
    });

    await t.test('an FTM receipt is listed for the old forwarder too (answer 7: receipts are forwarded as well)', async () => {
      const ev = 'EV-TX0301';
      W.fixtures.set('TX0301', fx(rt('31.00', '9.00')));
      assert.equal((await S.ftm(put(ev, pdf('TX0301'), { category_id: 'supply', amount_cents: 4000 }))).status, 200);
      await S.worker(); await S.worker();
      const f = await fileOf(S, ev);
      const list = (await S.q(`select public.invoice_qb_external_list('{}') v`))[0].v;
      assert.ok(list.some(x => x.drive_file_id === f.drive_file_id), 'listed for the forwarder');
      assert.equal((await S.status([ev]))[0].state, 'qb_queued');
      assert.equal(W.sent.length, 0, 'this system sends nothing while the forwarder is the sender');
    });

    await t.test('gas and reimbursements (段階 3) are refused here: nothing saved, nothing queued', async () => {
      const before = { up: W.drive.uploads, rec: (await S.q(`select count(*) n from invoice_ftm_receipts`))[0].n };
      const g = await S.ftm(put('EV-TX0302', pdf('TX0302'), { category_id: 'gas' }));
      assert.deepEqual([g.status, g.body.error], [409, 'category_not_usable']);
      // 立替・ガソリン代は段階 3 の別の操作（expense_approved・申請の表へ・tests/ftm-reimburse.test.mjs）。段階 3 の SQL が無ければ受けない
      const x = await S.ftm({ op: 'expense_approved', request_id: 'RQ-0001', version: 1, kind: 'reimburse', emp_id: '101', store_id: 'F06', used_on: '2026-10-06',
        amount_cents: 4000, category_id: 'food', vendor: 'Market A', approver_emp_id: '101', approved_at: '2026-10-06T19:00:00Z' });
      assert.notEqual(x.status, 200, JSON.stringify(x.body));
      assert.equal(W.drive.uploads, before.up);
      assert.equal((await S.q(`select count(*) n from invoice_ftm_receipts`))[0].n, before.rec);
    });
    await S.pg.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('5. a remembered FTM Receipts folder that a person removed is replaced, so receipts keep going in (PR #271 review P3-3)', async () => {
  const dir = tmpDir(), W = world();
  try {
    const S = session(await open(dir), W);
    W.fixtures.set('TX0401', fx(receipt(...RICE_TOWEL)));
    assert.equal((await S.ftm(put('EV-TX0401', pdf('TX0401')))).status, 200);
    const [fo] = await S.q(`select id from invoice_folders where role='ftm_receipts' and store_id='F06'`);
    W.drive.removeByPerson(fo.id);
    const r = await S.ftm(put('EV-TX0402', pdf('TX0402')));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const now = await S.q(`select id from invoice_folders where role='ftm_receipts' and store_id='F06'`);
    assert.equal(now.length, 1); assert.notEqual(now[0].id, fo.id);
    assert.equal(W.drive.pathOf(W.drive.copies('EV-TX0402')[0].id), 'LaLa/FTM Receipts');
    await S.pg.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test('5b. a try that uploaded and stopped, the folder moved out of the store folder, another receipt, then the same try again: one original each, held until put back, then sent (PR #272 review P3-3, Codex 2026-12-09)', async () => {
  const dir = tmpDir(), W = world();
  try {
    const S = session(await open(dir, { vendorAuto: true }), W);
    for (const [tag, r, t] of [['TX0501', '51.00', '10.00'], ['TX0502', '52.00', '10.00'], ['TX0503', '53.00', '10.00']]) W.fixtures.set(tag, fx(rt(r, t)));
    assert.equal((await S.ftm(put('EV-TX0501', pdf('TX0501'), { amount_cents: cents('51.00', '10.00') }))).status, 200);   // the folder exists now
    const [fo] = await S.q(`select id from invoice_folders where role='ftm_receipts' and store_id='F06'`);
    // A: uploaded, not recorded (its Drive ID was recorded before the upload).
    const A = 'EV-TX0502', a = put(A, pdf('TX0502'), { amount_cents: cents('52.00', '10.00') });
    S.failNext('invoice_ftm_receipt_done');
    assert.equal((await S.ftm(a)).status, 500, 'uploaded, not recorded');
    const [{ drive_id: pinned }] = await S.q(`select drive_id from invoice_ftm_receipts where evidence_id=$1`, [A]);
    assert.ok(pinned); assert.equal(W.drive.copies(A)[0].id, pinned);
    // A person moves FTM Receipts out of the store folder; then B comes first (a new folder is made for the store).
    W.drive.folder('ELSEWHERE', 'Old things', 'INV');
    W.drive.items.get(fo.id).parents = ['ELSEWHERE'];
    const B = 'EV-TX0503';
    assert.equal((await S.ftm(put(B, pdf('TX0503'), { amount_cents: cents('53.00', '10.00') }))).status, 200);
    const now = await S.q(`select id from invoice_folders where role='ftm_receipts' and store_id='F06'`);
    assert.equal(now.length, 1); assert.notEqual(now[0].id, fo.id, 'a new FTM Receipts folder is used from now on');
    assert.equal(W.drive.pathOf(W.drive.copies(B)[0].id), 'LaLa/FTM Receipts');
    // A again: its original is the one under its ID (in the moved folder), never a second one; the bytes are not sent again.
    const up = W.drive.uploads, calls = W.drive.uploadCalls;
    const r = await S.ftm(a);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(W.drive.uploads, up, 'the original in the moved folder was used');
    assert.equal(W.drive.uploadCalls, calls, 'looked for under its ID first: no upload sent');
    assert.equal(W.drive.copies(A).length, 1);
    assert.equal((await fileOf(S, A)).drive_file_id, pinned);
    // Read and posted; it is outside the store's folders, so it is never renamed, filed or sent from there: FTM is told it is held.
    await S.worker(); await S.worker();
    assert.equal((await docOf(S, A)).status, 'posted');
    assert.equal((await counts(S, W, A)).ledger, 0, 'not in the QuickBooks ledger while it is outside');
    const held = (await S.status([A]))[0];
    assert.equal(held.state, 'held', JSON.stringify(held));
    assert.deepEqual(held.reasons.map(x => x.code), ['outside_store_folders']);
    assert.match(held.reasons[0].ja, /店舗のフォルダの外/);
    assert.equal(W.drive.pathOf(pinned), 'Old things/FTM Receipts', 'nothing outside the store folders is touched');
    assert.equal((await S.status([B]))[0].state, 'qb_sent');
    // A person puts it back in the store's FTM Receipts folder; the next tries rename, file and send it.
    W.drive.items.get(pinned).parents = [now[0].id];
    await S.q(`update invoice_files set rename_next_at=now() - interval '1 minute', organize_next_at=now() - interval '1 minute' where drive_file_id=$1`, [pinned]);
    await S.worker(); await S.worker();
    assert.equal((await S.status([A]))[0].state, 'qb_sent');
    assert.equal((await counts(S, W, A)).ledger, 1);
    assert.match(W.drive.items.get(pinned).name, /^Test_Crew_A_.*_\d+\.\d{2}\.pdf$/);
    assert.equal(W.drive.copies(A).length, 1);
    await S.pg.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
test('5c. a try whose lease ran out while it was still uploading, and a second try at the same time: one original under the one ID (Codex 2026-12-09 #272)', async () => {
  const dir = tmpDir(), W = world();
  try {
    const S = session(await open(dir), W);
    W.fixtures.set('TX0601', fx(rt('61.00', '10.00')));
    const ev = 'EV-TX0601', a = put(ev, pdf('TX0601'), { amount_cents: cents('61.00', '10.00') });
    let release; W.drive.gate = new Promise(r => { release = r; });
    const slow = S.ftm(a);
    await new Promise(r => setTimeout(r, 30));
    // The first try's function is still uploading when its lease runs out (it was stopped by Edge, or Drive was slow).
    await S.q(`update invoice_ftm_receipts set lease_until=now() - interval '1 second' where evidence_id=$1`, [ev]);
    const second = S.ftm(a);
    await new Promise(r => setTimeout(r, 30));
    W.drive.gate = null; release();
    const [r1, r2] = await Promise.all([slow, second]);
    assert.ok([r1, r2].some(r => r.status === 200), JSON.stringify([r1, r2]));
    for (const r of [r1, r2]) assert.ok(r.status === 200 || (r.status === 409 && r.body.retry), JSON.stringify(r));
    assert.equal((await S.ftm(a)).status, 200);
    assert.equal(W.drive.uploads, 1, 'Drive refused a second file under the same ID');
    assert.deepEqual(await counts(S, W, ev), { drive: 1, rec: 1, files: 1, docs: 0, lines: 0, ledger: 0, mails: 0 });
    await S.pg.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

