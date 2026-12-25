// QuickBooks へ全件（20270111090000・Moto 2026-12-24）: 要確認・名前・反映を待たずに原本を転送する.
// Synthetic data only: real SQL (PGlite, db/invoice-intake.sql), the real invoice-intake and ftm-expense handlers, stand-ins for Drive, the AI and mail.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { createHandler as intakeHandler } from '../supabase/functions/invoice-intake/handler.mjs';
import { createHandler as ftmHandler } from '../supabase/functions/ftm-expense/handler.mjs';
import { parseResponse } from '../invoice/extract.mjs';
import { forwardName } from '../invoice/naming.mjs';
import { noticeText } from '../invoice/notices.mjs';
import { judgeHistory, readReply, createGmail } from '../invoice/gmail.mjs';

const { PDFDocument } = await import(process.env.INVOICE_PDFLIB_MODULE || './runtime/node_modules/pdf-lib/cjs/index.js');
const { PGlite } = await import(process.env.BOT_PGLITE_MODULE || './runtime/node_modules/@electric-sql/pglite/dist/index.js');
const SQL = fs.readFileSync(new URL('../db/invoice-intake.sql', import.meta.url), 'utf8');
const WORKER_KEY = 'synthetic-worker-key-0123456789';
const FTM_KEY = 'synthetic-ftm-key-0123456789abcdefghijklmnop';
const OFFICE = '00000000-0000-4000-8000-0000000000a2', GM = '00000000-0000-4000-8000-0000000000a1', CHEF = '00000000-0000-4000-8000-0000000000a3';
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

async function setup({ all = true } = {}) {
  const pg = new PGlite();
  await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls; create schema auth; create table auth.users(id uuid primary key);
    create table public.manager_auth(user_id uuid primary key, role text, emp_id text); grant select on public.manager_auth to service_role;
    create table public.app_state(key text primary key, value jsonb, updated_at timestamptz); grant select, insert, update on public.app_state to service_role;
    create table public.vendors(id text primary key, name text, data jsonb); grant select on public.vendors to service_role;
    create table public.ingredients(code text primary key, name text, unit text, vendor text, qty numeric, data jsonb); grant select on public.ingredients to service_role;
    create table public.employees(id bigint primary key, name text, store text, status text, role text); grant select on public.employees to service_role;
    insert into public.employees values (101, 'Test Crew A', 'F06', '在籍', 'crew'), (102, 'Test Crew B', 'F04-K', '退職', 'crew');`);
  for (const [u, r] of [[OFFICE, 'office'], [GM, 'gm'], [CHEF, 'head_chef']]) await pg.query('insert into manager_auth(user_id, role) values($1, $2)', [u, r]);
  await pg.exec(SQL);
  await pg.query(`update invoice_settings set value=jsonb_build_object('key',$1::text,'enabled',true) where key='worker'`, [WORKER_KEY]);
  await pg.exec(`
    update invoice_settings set value=value||'{"intake":true,"auto_post":true,"organize":true,"mirror":true,"start_at":"2026-10-01T00:00:00Z","rename":true,"rename_since":"2026-10-01T00:00:00Z"}' where key='mode';
    update invoice_settings set value=value||'{"currency_when_absent":"USD","closed_through":"2026-08","batch":10}' where key='rules';
    update invoice_settings set value=value||'{"route":"invoice-intake","enabled":true,"from":"sender@example.test","route_since":"2026-10-01T00:00:00Z"}' where key='qb';
    insert into invoice_gmail_auth(id, account, refresh_token, scopes, status)
      values (1, 'sender@example.test', 'synthetic-refresh', '{https://www.googleapis.com/auth/gmail.send,https://www.googleapis.com/auth/gmail.readonly}', 'ok');
    insert into invoice_stores(store_id,label,root_folder_id,upload_folder_id,active,auto_post,aliases) values
     ('F06','LaLa','R6','U6',true,true,'{"LaLa Izakaya","100 Test Street"}'),('F04-K','Kaimuki',null,null,true,true,'{}');
    insert into invoice_vendor_rules(vendor_key,display_name,aliases,food_kind,auto_post) values ('v1','VendorA','{"VENDOR A INC."}','food',true);`);
  if (all) await pg.exec(`update invoice_settings set value='{"enabled":true}' where key='qb_all'`);
  await pg.exec('set role service_role');
  let failNext = null;
  const db = { async rpc(name, p) {
    if (failNext === name) { failNext = null; throw new Error('connection_lost'); }
    const r = await pg.query(`select public.${name}($1::jsonb) as v`, [JSON.stringify(p ?? {})]); return r.rows[0].v; } };
  const drive = new FakeDrive();
  drive.folder('R6', 'LaLa', 'INV'); drive.folder('U6', '00_Upload', 'R6');
  const fixtures = new Map();
  const flags = { aiDown: false, fail: false, lose: false, rename: false, clock: NOW };
  const ai = async parts => {
    if (flags.aiDown) return { ok: false, error: 'synthetic_down' };
    const key = Buffer.from(parts[0].base64, 'base64').toString('latin1');
    const fx = [...fixtures.entries()].find(([tag]) => key.includes(tag));
    if (!fx) return { ok: true, readable: false, reason: 'unreadable', documents: [] };
    return { ...parseResponse(JSON.stringify(fx[1])), model: 'synthetic' };
  };
  const sent = [];
  // fail: Gmail refuses; lose: nothing goes and no answer comes; loseAfter: the mail goes, its answer does not come back.
  // The sent mail is judged by the real rules (judgeHistory); answers: what QuickBooks answered, as Gmail gives it (readReply).
  const answers = []; let looks = 0;
  const sentMail = () => sent.map((m, i) => ({ id: 'g' + (i + 1), labelIds: ['SENT'], internalDate: String(NOW + i), payload: { headers: [{ name: 'To', value: m.to }, { name: 'Subject', value: m.subject }],
    parts: [{ filename: m.attachment.name, mimeType: m.attachment.mime, body: { size: m.attachment.bytes.length } }] } }));
  const transport = {
    async ready() { return { ok: true, account: 'synthetic-sender' }; }, async history(o) { return judgeHistory(sentMail(), o); }, async notify() { return { ok: false, error: 'not_supported' }; },
    async send(m) { if (flags.fail) return { ok: false, error: 'send_failed' }; if (flags.lose) return { ok: false, unknown: true, error: 'send_unknown' };
      sent.push(m); if (flags.loseAfter) return { ok: false, unknown: true, error: 'send_unknown' }; return { ok: true, messageId: 'g' + sent.length }; },
    async replyIds(days) { looks++; transport.days = days; if (flags.replyFail) throw new Error('synthetic'); return answers.map(a => a.id); }, async reply(id) { transport.read = (transport.read || 0) + 1; return readReply(answers.find(a => a.id === id)); },
  };
  const users = { 'tok-office': OFFICE, 'tok-gm': GM, 'tok-chef': CHEF };
  const fetch = async (url, init) => {
    if (String(url).endsWith('/auth/v1/user')) { const id = users[(init.headers.authorization || '').replace('Bearer ', '')]; return id ? Response.json({ id }) : new Response('{}', { status: 401 }); }
    throw new Error('unexpected network call ' + url);
  };
  const env = k => ({ SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'service', SUPABASE_ANON_KEY: 'anon-key' })[k];
  const intake = intakeHandler({ env, fetch, db, drive, ai, qbTransport: () => transport, PDFDocument, now: () => flags.clock, sleep: async () => {} });
  const ftm = ftmHandler({ env, fetch, db, drive, now: () => NOW });
  const call = async (h, body, headers = {}) => { const r = await h(new Request('https://fn.test', { method: 'POST', headers, body: JSON.stringify(body) })); return { status: r.status, body: await r.json() }; };
  const q = async (sql, p = []) => (await pg.query(sql, p)).rows;
  const E = {
    pg, db, drive, fixtures, sent, q, flags, answers, transport, looks: () => looks,
    async owner(sql, p) { await pg.query('reset role'); try { return (await pg.query(sql, p || [])).rows; } finally { await pg.query('set role service_role'); } }, failNext(n) { failNext = n; },
    worker: () => call(intake, { action: 'worker' }, { 'x-invoice-worker-key': WORKER_KEY }),
    api: (body, tok = 'tok-office') => call(intake, body, { authorization: 'Bearer ' + tok }),
    ftm: (body, headers = { authorization: 'Bearer ' + FTM_KEY }) => call(ftm, body, headers),
    async enableKey() { await pg.query(`reset role`); await pg.query(`update invoice_settings set value=jsonb_build_object('sha256',$1::text,'enabled',true) where key='ftm'`, [sha(FTM_KEY)]); await pg.query('set role service_role'); },
    async setMode(m) { await pg.query(`reset role`); await pg.query(`update invoice_settings set value=value||$1::jsonb where key='mode'`, [JSON.stringify(m)]); await pg.query('set role service_role'); },
  };
  return E;
}

const put = (id, bytes, mime, extra = {}) => ({ op: 'receipt_put', evidence_id: id, emp_id: '101', store_id: 'F06', category_id: 'supply',
  purpose: 'Test purpose', files: [{ name: 'receipt.' + (mime === 'image/jpeg' ? 'jpg' : 'pdf'), mime, base64: Buffer.from(bytes).toString('base64'), sha256: sha(Buffer.from(bytes)) }], ...extra });

// A vendor's invoice as the AI reads it. ship null: the store's name is not on it (宛先不明 → 要確認).
const inv = (no, total, { lines = [['Onion', '1', total, total]], vendor = 'Vendor A Inc.', ship = 'LaLa Izakaya, 100 Test Street', date = '2026-10-05', printed = total, type = 'invoice', tax = '0.00' } = {}) =>
  ({ ...receipt(date, lines, { total: printed, tax, vendor, type, no }), ship_to: ship });
const drop = (E, name, tag, doc, opts = {}) => { if (doc) E.fixtures.set(tag, { documents: Array.isArray(doc) ? doc : [doc] }); return E.drive.file(name, opts.bytes || pdf(tag), opts.folder || 'U6', opts); };
const names = E => E.sent.map(m => m.attachment.name);
const cov = async E => (await E.db.rpc('invoice_qb_coverage', {}));
const old = (E, id) => E.owner(`update invoice_files set ingested_at=now()-interval '2 hours'; `).then(() => E.owner(`update invoice_file_versions set seen_at=now()-interval '2 hours'`));
const runs = async (E, n) => { for (let i = 0; i < n; i++) { const w = await E.worker(); assert.equal(w.status, 200, JSON.stringify(w.body)); assert.ok(!w.body.stats.qb_errors, JSON.stringify(w.body.stats)); } };

test('the name of what goes before a person looked: what was read, never 要確認, never a guess', () => {
  assert.equal(forwardName({ invoiceDate: '2026-12-23', vendor: 'THE CHERRY CO., LTD', invoiceNo: '2070723', originalName: 'scan.pdf', mimeType: 'application/pdf' }), '2026-12-23_THE-CHERRY-CO.,-LTD_2070723.pdf');
  assert.equal(forwardName({ vendor: 'Costco', docType: 'receipt', originalName: 'a.jpg', mimeType: 'image/jpeg' }), 'Costco_レシート.jpg');
  assert.equal(forwardName({ invoiceDate: '2026-13-40', originalName: '要確認_業者不明_不明.pdf', mimeType: 'application/pdf' }), '業者不明-不明.pdf');
  assert.equal(forwardName({ originalName: 'スキャン 12/15/26 午後2:13:48.pdf', mimeType: 'application/pdf' }), 'スキャン-12-15-26-午後2-13-48.pdf');
  assert.equal(forwardName({ invoiceDate: '2026-12-23', vendor: 'V', invoiceNo: '1', originalName: 'a.pdf', mimeType: 'application/pdf', correction: true }), '訂正_2026-12-23_V_1.pdf');
});

test('off: as before — only what is posted goes, 要確認 waits', async () => {
  const E = await setup({ all: false });
  drop(E, 'ok.pdf', 'AAA1', inv('1001', '10.00'));
  drop(E, 'bad.pdf', 'AAA2', inv('1002', '10.00', { printed: '99.00' }));
  await runs(E, 2);
  assert.deepEqual((await E.q(`select status, count(*)::int n from invoice_docs group by 1 order by 1`)), [{ status: 'posted', n: 1 }, { status: 'review', n: 1 }]);
  assert.equal(E.sent.length, 1);
  assert.equal((await E.db.rpc('invoice_qb_status', { actor: OFFICE })).all, false);
  assert.deepEqual(await E.db.rpc('invoice_qb_enqueue', { file_id: (await E.q(`select id from invoice_files where original_name='bad.pdf'`))[0].id }), { queued: false, why: 'not_ready' });
  await assert.rejects(E.db.rpc('invoice_qb_pick', { by: 'test', file_id: (await E.q(`select id from invoice_files where original_name='bad.pdf'`))[0].id }), /qb_all_off/);
});

test('on: every invoice and receipt goes in the run it was read in, whatever is not known', async (t) => {
  const E = await setup();
  await E.enableKey();
  drop(E, 'ok.pdf', 'BB01', inv('2001', '10.00'));
  drop(E, 'total.pdf', 'BB02', inv('2002', '10.00', { printed: '99.00' }));                               // 合計不一致
  drop(E, 'nostore.pdf', 'BB03', inv('2003', '11.00', { ship: 'Some Other Place, 9 Elsewhere Ave' }));    // 宛先不明
  drop(E, 'novendor.pdf', 'BB04', inv('2004', '12.00', { vendor: 'Mystery Foods LLC' }));                 // 業者不明
  drop(E, 'blur.pdf', 'BB05', null);                                                                      // 読めない
  drop(E, 'cm.pdf', 'BB06', inv('2006', '-5.00', { type: 'credit_memo' }));                               // クレジットメモ
  drop(E, 'photo.jpg', 'BB07', receipt('2026-10-05', [['Tape', '1', '3.00', '3.00']], { vendor: 'Hardware X' }), { bytes: jpg('BB07'), mime: 'image/jpeg' });
  drop(E, 'st.pdf', 'BB08', inv(null, '500.00', { type: 'statement' }));                                  // 対象外（Statement）
  E.fixtures.set('BB09', { documents: [receipt('2026-10-06', [['Cups', '1', '7.00', '7.00']], { vendor: 'Mart Y' })] });
  const r = await E.ftm(put('EV-0001', pdf('BB09'), 'application/pdf'));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await runs(E, 1);
  const st = await E.q(`select f.original_name n, f.intake_status s, (select o.state from invoice_qb_outbox o where o.file_id=f.id) q from invoice_files f order by 1`);
  await t.test('all but the statement went, in one run; 8 of 9', () => {
    assert.equal(E.sent.length, 8, JSON.stringify([names(E), st]));
    for (const x of st) assert.equal(x.q, x.n === 'st.pdf' ? null : 'sent', JSON.stringify(x));
  });
  await t.test('names: what was read, nothing that is not known, never 要確認; the posted one its own name', () => {
    assert.ok(names(E).every(n => !/要確認|不明/.test(n)), names(E).join());
    assert.ok(names(E).includes('2026-10-05_VendorA_2001.pdf') && names(E).includes('2026-10-05_VendorA_2002.pdf') && names(E).includes('2026-10-05_Mystery-Foods-LLC_2004.pdf') && names(E).includes('blur.pdf'), names(E).join());
    assert.ok(names(E).some(n => /^2026-10-05_Hardware-X_レシート\.jpg$/.test(n)), names(E).join());
  });
  await t.test('the posting is as before: only the clean one is posted, the rest wait for a person', async () => {
    assert.equal((await E.q(`select count(*)::int n from invoice_docs where status='posted'`))[0].n, 1);
  });
  await t.test('nothing goes twice, however often it runs', async () => { await runs(E, 3); assert.equal(E.sent.length, 8); });
  await t.test('a person corrects and posts one afterwards: posted, renamed, not sent again', async () => {
    const [d] = await E.q(`select d.id, d.version from invoice_docs d join invoice_files f on f.id=d.file_id where f.original_name='nostore.pdf'`);
    const p = await E.api({ action: 'post', doc_id: d.id, version: d.version, reason: 'synthetic check' });
    assert.equal(p.status, 200, JSON.stringify(p.body));
    await runs(E, 2);
    const [f] = await E.q(`select f.current_name, d.status from invoice_docs d join invoice_files f on f.id=d.file_id where d.id=$1`, [d.id]);
    assert.deepEqual(f, { current_name: '2026-10-05_VendorA_2003.pdf', status: 'posted' });
    assert.equal(E.sent.length, 8);
  });
  await t.test('the count by source and reason; 送信済み and QuickBooks が受け取った are apart', async () => {
    const c = await cov(E);
    assert.equal(c.total, 9); assert.deepEqual(c.by_source.ftm, { sent: 1, total: 1 }); assert.deepEqual(c.by_source.drive, { sent: 7, not_voucher: 1, total: 8 });
    assert.deepEqual(c.ack, { ok: 0, refused: 0, unknown: 8 });
    const [o] = await E.q(`select id from invoice_qb_outbox limit 1`);
    assert.equal((await E.api({ action: 'qb_ack', id: o.id, ack: 'refused', text: 'synthetic: could not process' })).status, 200);
    assert.equal((await E.api({ action: 'qb_ack', id: o.id, ack: 'ok' }, 'tok-chef')).status, 403);
    // what the worker reads never writes over a person's word
    assert.equal((await E.db.rpc('invoice_qb_ack', { by: 'reply', id: o.id, ack: 'ok' })).kept, true);
    assert.deepEqual((await cov(E)).ack, { ok: 0, refused: 1, unknown: 7 });
    assert.equal((await E.q(`select state from invoice_qb_outbox where id=$1`, [o.id]))[0].state, 'sent');
  });
  await t.test('the statement goes when a person says so, once', async () => {
    const [f] = await E.q(`select id from invoice_files where original_name='st.pdf'`);
    assert.equal((await E.api({ action: 'qb_pick', file_id: f.id }, 'tok-chef')).status, 403);
    assert.equal((await E.api({ action: 'qb_pick', file_id: f.id })).body.queued, true);
    await runs(E, 1); assert.equal(E.sent.length, 9);
    assert.equal((await E.api({ action: 'qb_pick', file_id: f.id })).body.queued, false);
    await runs(E, 1); assert.equal(E.sent.length, 9);
  });
});

test('the same invoice twice (same bytes, photographed again, a duplicate a person marked): once', async () => {
  const E = await setup();
  drop(E, 'a.pdf', 'CC01', inv('3001', '10.00'));
  drop(E, 'a-again.pdf', 'CC01', null);                                                                        // the same bytes
  drop(E, 'a-photo.pdf', 'CC02', inv('3001', '10.00', { lines: [['0nion', '1', '10.00', '10.00']] }));         // read a little differently
  drop(E, 'other-total.pdf', 'CC03', inv('3001', '25.00'));                                                    // the same number, another amount: goes
  drop(E, 'other-vendor.pdf', 'CC04', inv('3001', '10.00', { vendor: 'Mystery Foods LLC' }));                  // another vendor: goes
  await runs(E, 3);
  assert.equal(E.sent.length, 3, names(E).join());
  const c = await cov(E);
  assert.equal(c.by_source.drive.duplicate, 1); assert.equal(c.by_source.drive.sent, 4, 'the same bytes are one content in the ledger');
  assert.ok(c.rows.some(r => r.kind === 'duplicate' && r.current_name === 'a-photo.pdf'));
});

test('turned on with a backlog: what waited in 要確認 goes, what a person took out does not', async () => {
  const E = await setup({ all: false });
  for (let i = 0; i < 6; i++) drop(E, 'w' + i + '.pdf', 'DD0' + i, inv('40' + i, '10.00', { printed: '99.00' }));
  await runs(E, 2);
  assert.equal(E.sent.length, 0);
  const [d] = await E.q(`select d.id, d.version from invoice_docs d join invoice_files f on f.id=d.file_id where f.original_name='w0.pdf'`);
  assert.equal((await E.api({ action: 'mark', doc_id: d.id, version: d.version, mark: 'reject', reason: 'synthetic' })).status, 200, 'rejected by a person');
  assert.equal((await E.api({ action: 'settings_save', key: 'qb_all', value: { enabled: true } })).status, 403, 'accounting cannot turn it on');
  assert.equal((await E.api({ action: 'settings_save', key: 'qb_all', value: { enabled: 'yes' } }, 'tok-gm')).status >= 400, true);
  assert.equal((await E.api({ action: 'settings_save', key: 'qb_all', value: { enabled: true } }, 'tok-gm')).status, 200);
  await runs(E, 2);
  assert.equal(E.sent.length, 5, names(E).join());
  assert.equal((await cov(E)).by_source.drive.rejected, 1);
  // off again: what is queued already stays, nothing new is queued before it is posted
  await E.api({ action: 'settings_save', key: 'qb_all', value: { enabled: false } }, 'tok-gm');
  drop(E, 'late.pdf', 'DD99', inv('499', '10.00', { printed: '99.00' }));
  await runs(E, 2);
  assert.equal(E.sent.length, 5);
});

// Moto 2026-12-24 23:49 HST「却下したものは転送不要、レシートは12月のものは送ってください、それ以前は不要です」(20270113090000). The day here is a synthetic one.
test('receipts from a day on only: an older receipt does not go (Drive and FTM), an older invoice does; a person can still send it; without the day, as before', async () => {
  const E = await setup();
  await E.enableKey();
  await E.q('reset role'); await E.q(`update invoice_settings set value = value || '{"receipts_from":"2026-10-05"}' where key = 'qb_all'`); await E.q('set role service_role');
  drop(E, 'old-receipt.jpg', 'RF01', receipt('2026-10-04', [['Tape', '1', '3.00', '3.00']], { vendor: 'Hardware X' }), { bytes: jpg('RF01'), mime: 'image/jpeg' });
  drop(E, 'new-receipt.jpg', 'RF02', receipt('2026-10-05', [['Glue', '1', '4.00', '4.00']], { vendor: 'Hardware X' }), { bytes: jpg('RF02'), mime: 'image/jpeg' });
  drop(E, 'old-invoice.pdf', 'RF03', inv('5001', '10.00', { printed: '99.00', date: '2026-10-01' }));
  const noDate = receipt('2026-10-04', [['Rope', '1', '5.00', '5.00']], { vendor: 'Hardware X' }); noDate.invoice_date = null; noDate.invoice_date_text = null;
  drop(E, 'no-date.jpg', 'RF04', noDate, { bytes: jpg('RF04'), mime: 'image/jpeg' });                      // no date on it: the day it came in (10/6)
  E.fixtures.set('RF05', { documents: [receipt('2026-10-03', [['Cups', '1', '7.00', '7.00']], { vendor: 'Mart Y' })] });
  assert.equal((await E.ftm(put('EV-0005', pdf('RF05'), 'application/pdf'))).status, 200);
  await runs(E, 2);
  const st = Object.fromEntries((await E.q(`select f.original_name n, f.source s, (select o.state from invoice_qb_outbox o where o.file_id=f.id) q from invoice_files f`)).map(r => [r.s === 'ftm' ? 'ftm' : r.n, r.q]));
  assert.deepEqual(st, { 'old-receipt.jpg': null, 'new-receipt.jpg': 'sent', 'old-invoice.pdf': 'sent', 'no-date.jpg': 'sent', ftm: null });
  const c = await cov(E); assert.equal(c.by_source.drive.before_since, 1); assert.equal(c.by_source.ftm.before_since, 1);
  const [f] = await E.q(`select id from invoice_files where original_name = 'old-receipt.jpg'`);
  assert.equal((await E.api({ action: 'qb_pick', file_id: f.id })).body.queued, true, 'a person picks it: it goes');
  await runs(E, 1); assert.equal(E.sent.length, 4);
  // the switch on the screen keeps the day
  await E.api({ action: 'settings_save', key: 'qb_all', value: { enabled: true } }, 'tok-gm');
  assert.equal((await E.q(`select value->>'receipts_from' d from invoice_settings where key = 'qb_all'`))[0].d, '2026-10-05');
  await E.q('reset role'); await E.q(`update invoice_settings set value = value - 'receipts_from' where key = 'qb_all'`); await E.q('set role service_role');
  await runs(E, 1); assert.equal(E.sent.length, 5, 'without the day: every receipt, as before');
});

test('the reading is down: 30 minutes later the original goes all the same; read later, it does not go again', async () => {
  const E = await setup(); E.flags.aiDown = true;
  drop(E, 'x.pdf', 'EE01', inv('5001', '10.00'));
  await runs(E, 1);
  assert.equal(E.sent.length, 0); assert.equal((await cov(E)).by_source.drive.reading, 1);
  await old(E);
  await runs(E, 1);
  assert.deepEqual(names(E), ['x.pdf']);
  E.flags.aiDown = false; await E.owner(`update invoice_files set next_attempt_at=null`);
  await runs(E, 2);
  assert.equal((await E.q(`select status from invoice_docs`))[0].status, 'posted'); assert.equal(E.sent.length, 1);
});

test('a photo this system cannot read (HEIC) and a locked PDF go as they are; a zip does not', async () => {
  const E = await setup();
  drop(E, 'p.heic', 'FF01', null, { mime: 'image/heic', bytes: 'heic-FF01' });
  drop(E, 'locked.pdf', 'FF02', null, { bytes: '%PDF-1.4\ntrailer << /Encrypt 5 0 R >>\nFF02 %%EOF' });
  drop(E, 'z.zip', 'FF03', null, { mime: 'application/zip', bytes: 'zip' });
  await runs(E, 2);
  assert.deepEqual(names(E).sort(), ['locked.pdf', 'p.heic']);
  assert.equal((await cov(E)).by_source.drive.cannot_send, 1);
});

test('the name cannot be changed in Drive: QuickBooks does not wait for it', async () => {
  const E = await setup();
  E.drive.update = async () => { throw new Error('drive_update_403'); };
  drop(E, 'ok.pdf', 'GG01', inv('6001', '10.00'));
  await runs(E, 1);
  assert.deepEqual(names(E), ['2026-10-05_VendorA_6001.pdf']);
  assert.equal((await E.q(`select rename_state from invoice_files`))[0].rename_state, 'error');
});

test('replaced in Drive after it went: goes again as a correction (訂正_), once', async () => {
  const E = await setup();
  const id = drop(E, 'r.pdf', 'HH01', inv('7001', '10.00'));
  await runs(E, 1); assert.equal(E.sent.length, 1);
  E.fixtures.set('HH02', { documents: [inv('7001', '20.00')] });
  const f = E.drive.items.get(id); f.bytes = Buffer.from(pdf('HH02')); f.size = String(f.bytes.length); f.md5Checksum = crypto.createHash('md5').update(f.bytes).digest('hex'); f.modifiedTime = '2026-10-06T19:30:00Z';
  await E.owner(`update invoice_files set drive_checked_at=null`);
  await runs(E, 3);
  assert.equal(E.sent.length, 2, names(E).join()); assert.match(names(E)[1], /^訂正_2026-10-05_VendorA_7001\.pdf$/);
});

test('failures mend themselves: five tries, then every 6 hours; an unknown result is looked for, then sent again', async (t) => {
  await t.test('Gmail refuses for a while', async () => {
    const E = await setup(); E.flags.fail = true;
    drop(E, 'ok.pdf', 'II01', inv('8001', '10.00'));
    await runs(E, 1);
    for (let i = 0; i < 6; i++) { await E.owner(`update invoice_qb_outbox set next_at=now()`); await runs(E, 1); }
    const [o] = await E.q(`select state, attempts, next_at > now() + interval '5 hours' far from invoice_qb_outbox`);
    assert.deepEqual(o, { state: 'error', attempts: 7, far: true });
    const [a] = await E.q(`select data from invoice_qb_alerts where kind='error_final'`);
    assert.equal(a.data.goes_on, true); assert.match(noticeText({ kind: 'error_final', data: a.data }).text, /6 時間ごとに自動でやり直します/);
    assert.equal((await E.q(`select count(*)::int n from invoice_qb_alerts where kind='error_final'`))[0].n, 1, 'told once');
    E.flags.fail = false; await E.owner(`update invoice_qb_outbox set next_at=now()`); await runs(E, 1);
    assert.equal(E.sent.length, 1);
  });
  const later = E => E.owner(`update invoice_qb_outbox set updated_at=now()-interval '9 hours', gmail_checked_at=case when gmail_checked_at is null then null else now()-interval '9 hours' end where state='unknown'`);
  await t.test('no answer and nothing in the sent mail: again by itself after three looks, once', async () => {
    const E = await setup(); E.flags.lose = true;
    drop(E, 'ok.pdf', 'JJ01', inv('8002', '10.00'));
    await runs(E, 1); assert.equal((await E.q(`select state from invoice_qb_outbox`))[0].state, 'unknown');
    E.flags.lose = false;
    for (let i = 0; i < 2; i++) { await later(E); await runs(E, 1); assert.equal(E.sent.length, 0, 'not before three looks'); }
    await later(E); await runs(E, 2);
    assert.equal(E.sent.length, 1); assert.equal((await E.q(`select state from invoice_qb_outbox`))[0].state, 'sent');
    await runs(E, 2); assert.equal(E.sent.length, 1);
    assert.equal((await E.q(`select count(*)::int n from invoice_qb_alerts where kind='unknown'`))[0].n, 0, 'nobody is asked for what mends itself');
  });
  await t.test('no answer but it went: found in the sent mail, never sent twice', async () => {
    const E = await setup(); E.flags.loseAfter = true;
    drop(E, 'ok.pdf', 'JJ02', inv('8003', '10.00'));
    await runs(E, 1); assert.equal(E.sent.length, 1);
    await later(E); await runs(E, 2);
    assert.equal(E.sent.length, 1); assert.equal((await E.q(`select state from invoice_qb_outbox`))[0].state, 'sent');
  });
  await t.test('it keeps losing its answer: after three rounds a person is asked', async () => {
    const E = await setup(); E.flags.lose = true;
    drop(E, 'ok.pdf', 'JJ03', inv('8004', '10.00'));
    await runs(E, 1);
    for (let r = 0; r < 4; r++) for (let i = 0; i < 4; i++) { await later(E); await runs(E, 1); }
    assert.equal((await E.q(`select count(*)::int n from invoice_events where kind='qb_requeued'`))[0].n, 3);
    assert.equal((await E.q(`select state from invoice_qb_outbox`))[0].state, 'unknown');
    assert.ok((await E.q(`select count(*)::int n from invoice_qb_alerts where kind='unknown'`))[0].n >= 1);
  });
});

test('taken out by a person between the queue and the send: it does not go', async () => {
  const E = await setup(); E.flags.fail = true;
  drop(E, 'w.pdf', 'KK01', inv('9001', '10.00', { printed: '99.00' }));
  await runs(E, 1);
  const [d] = await E.q(`select id, version from invoice_docs`);
  assert.equal((await E.api({ action: 'mark', doc_id: d.id, version: d.version, mark: 'reject', reason: 'synthetic' })).status, 200);
  E.flags.fail = false; await E.owner(`update invoice_qb_outbox set next_at=now()`);
  await runs(E, 2);
  assert.equal(E.sent.length, 0); assert.equal((await E.q(`select state, last_error from invoice_qb_outbox`))[0].last_error, 'rejected');
});

const page = async tag => { const d = await PDFDocument.create(); d.addPage([200, 300]); return Buffer.concat([Buffer.from(await d.save({ useObjectStreams: false })), Buffer.from('\n%' + tag)]); };
const rowOf = async (E, n) => (await E.q(`select d.id, d.version, d.status from invoice_docs d join invoice_files f on f.id=d.file_id where f.original_name=$1`, [n]))[0];
// Two photos of one invoice: the first page does not add up to its total, the second has no number. between: what happens after the first.
async function twoPages(E, between = async () => {}) {
  drop(E, 'p1.pdf', 'LL01', inv('6101', '10.00', { printed: '99.00' }), { bytes: await page('LL01') });
  await between();
  drop(E, 'p2.pdf', 'LL02', inv(null, '20.00', { printed: '30.00' }), { bytes: await page('LL02') });
  await runs(E, 1);
  const x = await rowOf(E, 'p1.pdf'), y = await rowOf(E, 'p2.pdf');
  const put = async () => { const m = await E.api({ action: 'merge', docs: [x.id, y.id], versions: { [x.id]: x.version, [y.id]: y.version }, reason: 'synthetic: two photos', ack: ['total_mismatch'] });
    assert.equal(m.status, 200, JSON.stringify(m.body)); };
  const post = async () => { const d = (await E.q(`select id, version from invoice_docs where id=$1`, [x.id]))[0];
    const r = await E.api({ action: 'post', doc_id: d.id, version: d.version, reason: 'synthetic', ack: ['total_mismatch'] }); assert.equal(r.status, 200, JSON.stringify(r.body)); };
  return { put, post };
}
test('an invoice of two photos: one PDF when it was put together before it went; one by one when it had gone; never a page twice', async (t) => {
  await t.test('put together, then turned on: one PDF, nothing after it', async () => {
    const E = await setup({ all: false });
    const { put, post } = await twoPages(E);
    await E.owner(`update invoice_settings set value=value||'{"enabled":false}' where key='qb'`);   // nothing goes while it is put together
    await put(); await post();
    await E.owner(`update invoice_settings set value=value||'{"enabled":true}' where key='qb'`);
    await E.owner(`update invoice_settings set value='{"enabled":true}' where key='qb_all'`);
    await runs(E, 3);
    assert.equal(E.sent.length, 1, names(E).join());
    assert.equal((await PDFDocument.load(E.sent[0].attachment.bytes)).getPageCount(), 2);
    assert.deepEqual((await cov(E)).by_source.drive, { sent: 2, total: 2 });
  });
  await t.test('both went as they came; put together afterwards: nothing goes again', async () => {
    const E = await setup();
    const { put, post } = await twoPages(E);
    assert.equal(E.sent.length, 2, names(E).join());
    await put(); await runs(E, 3);
    assert.equal(E.sent.length, 2, names(E).join());
    await post(); await runs(E, 3);
    assert.equal(E.sent.length, 2, 'posted as one: still nothing again');
    assert.deepEqual((await cov(E)).by_source.drive, { sent: 2, total: 2 });
    for (const f of await E.q(`select id from invoice_files`)) assert.ok(!(await E.db.rpc('invoice_qb_enqueue', { file_id: f.id })).queued);
  });
  await t.test('one went, the other was still waiting when they were put together: the other goes alone', async () => {
    const E = await setup();
    const { put } = await twoPages(E, async () => { await runs(E, 1); assert.equal(E.sent.length, 1); E.flags.fail = true; });
    await put(); E.flags.fail = false;
    await E.owner(`update invoice_qb_outbox set next_at=now()`);
    await runs(E, 3);
    assert.equal(E.sent.length, 2, names(E).join());
  });
  await t.test('one went; the other came while the transfer was stopped and was put together and posted: it goes alone, it does not wait for the first page', async () => {
    const E = await setup(); const qb = on => E.owner(`update invoice_settings set value=value||'{"enabled":${on}}' where key='qb'`);
    const { put, post } = await twoPages(E, async () => { await runs(E, 1); assert.equal(E.sent.length, 1); await qb(false); });
    await put(); await post(); await qb(true); await runs(E, 3);
    assert.equal(E.sent.length, 2, names(E).join());
    assert.deepEqual((await cov(E)).by_source.drive, { sent: 2, total: 2 });
  });
  await t.test('the same, and posted as one invoice before the other went: the other still goes, alone (it never waits for the first page)', async () => {
    const E = await setup();
    const { put, post } = await twoPages(E, async () => { await runs(E, 1); assert.equal(E.sent.length, 1); E.flags.fail = true; });
    await put(); await post(); E.flags.fail = false;
    for (let i = 0; i < 3; i++) { await E.owner(`update invoice_qb_outbox set next_at=now() where state in ('pending','error')`); await runs(E, 1); }
    assert.equal(E.sent.length, 2, names(E).join());
    for (const m of E.sent) assert.equal((await PDFDocument.load(m.attachment.bytes)).getPageCount(), 1);
    assert.deepEqual((await cov(E)).by_source.drive, { sent: 2, total: 2 });
  });
});

// QuickBooks' own answer as Gmail gives it (synthetic words, the shape of the ones that came in October 2026): our subject inside the body.
const answer = (id, m, { from = 'QuickBooks <do_not_reply@intuit.com>', subject = 'We got your email', said = 'Intuit Assist is processing your message.', at = NOW } = {}) => ({ id, internalDate: String(at),
  payload: { mimeType: 'multipart/alternative', headers: [{ name: 'From', value: from }, { name: 'Subject', value: subject }],
    parts: [{ mimeType: 'text/html', body: { data: Buffer.from(`<html><style>.a{color:red}</style><p>${said}</p><b>Subject:</b> ${m.replace(/-SHA256-/, '-SHA256-<wbr>')}</html>`).toString('base64url') } }] } });
test('QuickBooks\' answer: read apart from "sent"; the latest decides; a person\'s word stays; the sending never waits for it', async (t) => {
  await t.test('what an answer says', () => {
    const subj = 'a.pdf FPQB-ID-f1 FPQB-SHA256-' + 'ab'.repeat(32) + ' FPQB-ATTEMPT-att_1-x';
    const r = readReply(answer('m1', subj));
    assert.deepEqual([r.kind, r.sha256, r.attempt_key, r.message_id], ['ok', 'ab'.repeat(32), 'att_1-x', 'm1']);
    for (const [subject, said] of [['We couldn\'t process your email', 'Please try again.'], ['About your email', 'The attachment is too small to read.'], ['Your receipt', 'We were unable to find an attachment.'], ['x', 'We couldn&#39;t read it']])
      assert.equal(readReply(answer('m2', subj, { subject, said })).kind, 'refused', subject + '/' + said);
    assert.equal(readReply(answer('m3', subj, { subject: 'News', said: 'Hello.' })).kind, 'other');
    assert.equal(readReply(answer('m4', 'no marks here')), null);
    assert.equal(readReply(answer('m5', subj, { from: '"do_not_reply@intuit.com" <someone@example.test>' })), null, 'the address, not the name shown');
    // a file name that holds the words of a refusal says nothing about the answer
    assert.equal(readReply(answer('m6', 'failed-too large.pdf ' + subj.slice(6))).kind, 'ok');
  });
  await t.test('beside the sends; every 30 minutes; each once', async () => {
    const E = await setup();
    drop(E, 'a.pdf', 'MM01', inv('6201', '10.00')); drop(E, 'b.pdf', 'MM02', inv('6202', '11.00')); drop(E, 'c.pdf', 'MM03', inv('6203', '12.00'));
    await runs(E, 1); assert.equal(E.sent.length, 3); assert.equal(E.transport.days, 90, 'the first look goes back');
    assert.deepEqual((await cov(E)).ack, { ok: 0, refused: 0, unknown: 3 }, 'sent is not received');
    const s = n => E.sent.find(m => m.attachment.name.includes(n)).subject;
    E.answers.push(answer('r1', s('6201')), answer('r2', s('6202'), { subject: 'We couldn\'t process your email', said: 'Try again.' }), answer('r3', 'x FPQB-SHA256-' + 'cd'.repeat(32)));
    await runs(E, 2); assert.equal(E.looks(), 1, 'not before 30 minutes'); 
    const due = () => E.owner(`update invoice_settings set value=value||jsonb_build_object('replies_at', now()-interval '31 minutes') where key='qb_all'`);
    await due(); await runs(E, 1); assert.equal(E.looks(), 2); assert.equal(E.transport.days, 4);
    assert.deepEqual((await cov(E)).ack, { ok: 1, refused: 1, unknown: 1 });
    assert.equal(E.transport.read, 3); await due(); await runs(E, 1); assert.equal(E.transport.read, 3, 'read once');
    assert.equal((await E.q(`select count(*)::int n from invoice_qb_replies where outbox_id is null`))[0].n, 1);
    // an older refusal that arrives after the newer "got it" changes nothing; a newer answer does
    E.answers.push(answer('r4', s('6201'), { subject: 'We couldn\'t process it', at: NOW - 9e6 }), answer('r5', s('6202'), { at: NOW + 9e6 }));
    await due(); await runs(E, 1); assert.deepEqual((await cov(E)).ack, { ok: 2, refused: 0, unknown: 1 });
    // a person's record is not written over
    const [o] = await E.q(`select id from invoice_qb_outbox where ack is null`);
    assert.equal((await E.api({ action: 'qb_ack', id: o.id, ack: 'refused', text: 'synthetic' })).status, 200);
    E.answers.push(answer('r6', s('6203'))); await due(); await runs(E, 1);
    assert.deepEqual((await cov(E)).ack, { ok: 2, refused: 1, unknown: 0 });
    assert.equal(E.sent.length, 3, 'an answer never sends anything');
  });
  await t.test('the mailbox cannot be read: the sending goes on, looked at again next run', async () => {
    const E = await setup(); E.flags.replyFail = true;
    drop(E, 'a.pdf', 'MM11', inv('6211', '10.00')); await runs(E, 1); assert.equal(E.sent.length, 1);
    E.flags.replyFail = false; await E.owner(`update invoice_settings set value=value||jsonb_build_object('replies_at', now()-interval '31 minutes') where key='qb_all'`);
    E.answers.push(answer('r1', E.sent[0].subject)); await runs(E, 1); assert.equal((await cov(E)).ack.ok, 1);
  });
  await t.test('more than one run can read: 25 a run, the rest in the next one, none lost', async () => {
    const E = await setup(); drop(E, 'a.pdf', 'MM31', inv('6231', '10.00')); E.flags.fail = true; await runs(E, 1);
    for (let i = 0; i < 30; i++) E.answers.push(answer('q' + i, 'x FPQB-SHA256-' + 'cd'.repeat(32)));
    await E.owner(`update invoice_settings set value=value-'replies_at'-'replies_all' where key='qb_all'`);
    const n = async () => (await E.q(`select count(*)::int n from invoice_qb_replies`))[0].n;
    await runs(E, 1); assert.equal(await n(), 25); await runs(E, 1); assert.equal(await n(), 30); assert.equal(E.transport.days, 90, 'still the whole first look');
  });
  await t.test('off: the mailbox is not looked at', async () => {
    const E = await setup({ all: false }); drop(E, 'a.pdf', 'MM21', inv('6221', '10.00')); await runs(E, 2); assert.equal(E.looks(), 0);
  });
  await t.test('the search Gmail is asked: Intuit\'s address, our mark, the days, spam too', async () => {
    const urls = [];
    const g = createGmail({ getCreds: async () => ({ clientId: 'c', clientSecret: 's', refreshToken: 'r', account: 'a@x' }), fetch: async u => { urls.push(String(u));
      return Response.json(/oauth2/.test(String(u)) ? { access_token: 't' } : /messages\?/.test(String(u)) ? { messages: [{ id: 'z1' }] } : answer('z1', 'x FPQB-SHA256-' + 'ef'.repeat(32))); } });
    await g.ready(); assert.deepEqual(await g.replyIds(90), ['z1']); assert.equal((await g.reply('z1')).kind, 'ok');
    const u = new URL(urls[1]); assert.equal(u.searchParams.get('q'), 'from:do_not_reply@intuit.com FPQB newer_than:90d'); assert.equal(u.searchParams.get('includeSpamTrash'), 'true');
  });
});

test('the screen: counts by source for a period and a store, also while the switch is off; a chef cannot see it', async () => {
  const E = await setup({ all: false });
  drop(E, 'ok.pdf', 'NN01', inv('6301', '10.00')); drop(E, 'bad.pdf', 'NN02', inv('6302', '10.00', { printed: '99.00' }));
  drop(E, 'old.pdf', 'NN03', inv('6303', '12.00'), { created: '2026-10-06T09:30:00Z' });   // 10/5 23:30 in Hawaii
  await runs(E, 2);
  const all = (await E.api({ action: 'qb_board' })).body, day = (await E.api({ action: 'qb_board', from: '2026-10-06', to: '2026-10-06' })).body;
  assert.equal(all.on, false); assert.deepEqual(all.by_source.drive, { sent: 2, waiting: 1, total: 3 }, 'off: what waits in 要確認 is what turning it on would send');
  assert.deepEqual(day.by_source.drive, { sent: 1, waiting: 1, total: 2 }, 'Hawaii days');
  assert.equal(day.rows.length, 1); assert.match(day.rows[0].original_url, /^https:/);
  assert.deepEqual([day.rows[0].doc.no, day.rows[0].doc.cents, day.rows[0].doc.status], ['6302', 9900, 'review']); assert.deepEqual(all.ack_by.drive, { ok: 0, refused: 0, unknown: 2 });
  assert.equal((await E.api({ action: 'qb_board', store_id: 'F04-K' })).body.total, 0);
  const no = await E.api({ action: 'qb_board' }, 'tok-chef'); assert.notEqual(no.status, 200, JSON.stringify(no.body)); assert.ok(!no.body.by_source);
});

test('nothing here can be called from a browser', async () => {
  const E = await setup();
  const rows = await E.owner(`select p.proname, has_function_privilege('anon', p.oid, 'execute') a, has_function_privilege('authenticated', p.oid, 'execute') b, has_function_privilege('service_role', p.oid, 'execute') s
    from pg_proc p where p.pronamespace='public'::regnamespace and p.proname like 'invoice\\_qb\\_%'`);
  assert.ok(rows.length > 30); for (const r of rows) assert.deepEqual([r.a, r.b, r.s], [false, false, true], r.proname);
});
