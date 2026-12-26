// The stand-ins of tests/invoice-intake.test.mjs (Google Drive, the AI, mail, an empty database with the real SQL) for other invoice tests.
// Synthetic data only.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { createHandler } from '../supabase/functions/invoice-intake/handler.mjs';
import { parseResponse } from '../invoice/extract.mjs';

const { PGlite } = await import(process.env.BOT_PGLITE_MODULE || './runtime/node_modules/@electric-sql/pglite/dist/index.js');
const SQL = fs.readFileSync(new URL('../db/invoice-intake.sql', import.meta.url), 'utf8');
export const U = { gm: '00000000-0000-4000-8000-0000000000a1', office: '00000000-0000-4000-8000-0000000000a2', crew: '00000000-0000-4000-8000-0000000000a3',
  ceo: '00000000-0000-4000-8000-0000000000a4', other: '00000000-0000-4000-8000-0000000000a5' };
export const WORKER_KEY = 'synthetic-worker-key-0123456789';

// ---------------------------------------------------------------- stand-ins
export class FakeDrive {
  constructor() { this.items = new Map(); this.n = 0; this.failUpdate = 0; this.authDown = false; this.forbidden = new Set(); this.busy = new Set(); this.limited = new Set(); this.log = []; }
  folder(id, name, parent) { this.items.set(id, { id, name, mimeType: 'application/vnd.google-apps.folder', parents: parent ? [parent] : [], trashed: false }); return id; }
  file(name, bytes, parent, { id, mime = 'application/pdf', created = '2026-10-06T19:00:00Z', owner = null } = {}) {
    id = id || 'f' + (++this.n);
    const b = Buffer.from(bytes);
    this.items.set(id, { id, name, mimeType: mime, parents: [parent], trashed: false, bytes: b, size: String(b.length),
      md5Checksum: crypto.createHash('md5').update(b).digest('hex'), createdTime: created, modifiedTime: created,
      owners: owner ? [{ emailAddress: owner }] : [] });
    return id;
  }
  replaceContent(id, bytes) { const f = this.items.get(id); f.bytes = Buffer.from(bytes); f.size = String(f.bytes.length); f.md5Checksum = crypto.createHash('md5').update(f.bytes).digest('hex'); }
  meta(f) { const { bytes, ...m } = f; return m; }
  check() { if (this.authDown) { const e = new Error('drive_auth_400'); e.code = 'drive_auth_400'; throw e; } }
  async listFolder(folderId, pageToken, opts) {
    this.check(); this.log.push(['list', folderId, opts && opts.createdAfter || null]);
    const after = opts && opts.createdAfter ? Date.parse(opts.createdAfter) : null;   // like Drive's "createdTime >= …"
    const all = [...this.items.values()].filter(f => f.parents.includes(folderId) && !f.trashed && !f.mimeType.includes('folder')
      && (after == null || Date.parse(f.createdTime) >= after));
    const start = pageToken ? Number(pageToken) : 0;            // two per page: paging is exercised
    return { files: all.slice(start, start + 2).map(f => this.meta(f)), next: start + 2 < all.length ? String(start + 2) : null };
  }
  async get(id) {
    this.check();
    if (this.forbidden.has(id)) return { status: 403, file: null };
    if (this.busy.has(id)) return { status: 503, file: null };   // Drive briefly unavailable
    if (this.limited.has(id)) return { status: 403, file: null, limited: true };   // a rate limit, sent by Google as 403
    const f = this.items.get(id); return f ? { status: 200, file: this.meta(f) } : { status: 404, file: null };
  }
  async download(id) { this.check(); this.log.push(['download', id]); return new Uint8Array(this.items.get(id).bytes); }
  async update(id, { name, addParents, removeParents }) {
    this.check();
    if (this.failUpdate > 0) { this.failUpdate--; const e = new Error('drive_update_500'); e.status = 500; throw e; }
    const f = this.items.get(id);
    if (name) f.name = name;
    if (removeParents) f.parents = f.parents.filter(p => !removeParents.split(',').includes(p));
    if (addParents) f.parents.push(addParents);
    this.log.push(['update', id, name, addParents]);
    return this.meta(f);
  }
  async findFolders(parent, name) { this.check(); return [...this.items.values()].filter(f => f.mimeType.includes('folder') && f.parents.includes(parent) && f.name === name && !f.trashed).map(f => ({ id: f.id, name: f.name })); }
  async createFolder(parent, name) { this.check(); const id = 'd' + (++this.n); this.folder(id, name, parent); this.log.push(['mkdir', parent, name]); return { id, name }; }
  async listNames(folder) { this.check(); return [...this.items.values()].filter(f => f.parents.includes(folder) && !f.trashed).map(f => ({ id: f.id, name: f.name })); }
  pathOf(id) { const out = []; let f = this.items.get(id); while (f && f.parents[0]) { f = this.items.get(f.parents[0]); if (f) out.unshift(f.name); } return out.join('/'); }
}

export const pdf = (tag, pages = 1) => '%PDF-1.4\n' + Array.from({ length: pages }, () => '<< /Type /Page >>\n').join('') + tag + '\n%%EOF';
export const jpg = tag => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(tag)]);

export function doc(no, date, lines, { total, tax = '0.00', ship = 'LaLa Izakaya, 100 Test Street', vendor = 'Vendor A Inc.', type = 'invoice', pages = [1],
  marks = ['Page 1 of 1'], refs = [], delivery = null } = {}) {
  const sum = lines.reduce((a, l) => a + Math.round(Number(l[4]) * 100), 0);
  return { doc_type: type, pages, pages_marked: marks, vendor_name: vendor, ship_to: ship, invoice_number: no,
    invoice_date_text: date ? `${date.slice(5, 7)}/${date.slice(8, 10)}/${date.slice(0, 4)}` : null, invoice_date: date,
    delivery_date_text: delivery ? `${delivery.slice(5, 7)}/${delivery.slice(8, 10)}/${delivery.slice(0, 4)}` : null, delivery_date: delivery,
    currency: 'USD', subtotal: (sum / 100).toFixed(2), tax, total: total ?? ((sum + Math.round(Number(tax) * 100)) / 100).toFixed(2), references: refs,
    lines: lines.map(([code, name, qty, price, amount, unit = 'CS', pack = null]) => ({ page: 1, item_code: code, description: name, qty, unit, pack, unit_price: price, amount })) };
}

export async function setup(sql = SQL, opts = {}) {   // sql: another schema to run on (e.g. the production upgrade path)
  const pg = new PGlite();
  await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls; create schema auth; create table auth.users(id uuid primary key);
    create table public.manager_auth(user_id uuid primary key, role text, emp_id text); grant select on public.manager_auth to service_role;
    create table public.app_state(key text primary key, value jsonb, updated_at timestamptz); grant select, insert, update on public.app_state to service_role;
    create table public.vendors(id text primary key, name text, data jsonb); grant select on public.vendors to service_role;
    create table public.ingredients(code text primary key, name text, unit text, vendor text, qty numeric, data jsonb); grant select on public.ingredients to service_role;
    insert into public.vendors values ('v1','VendorA','{"kind":"food"}'),('v3','VendorC','{"kind":"nonfood"}'),('v4','VendorD','{}'),('v5','VendorGone','{"kind":"food","vst":"deleted"}'),('v6','VendorOff','{"vst":"inactive"}');
    insert into public.ingredients values
     ('L-1','Shiro miso','BAG','VendorA',12,'{"sku":"06263","extId":"lala-1","orderUnit":"CS","unit":"BAG","qty":12}'),
     ('L-2','Gloves','PK','VendorC',10,'{"sku":"00123","extId":"lala-2","orderUnit":"CS","unit":"PK","qty":10}'),
     ('L-3','Wagyu','g','VendorC',453.59237,'{"sku":"00777","extId":"lala-3","orderUnit":"LB","unit":"g","qty":453.59237}'),
     ('L-4','Old item','EA','Unknown Vendor',1,'{"sku":"9","extId":"lala-4"}'),
     ('T-1','Totoya item','EA','VendorA',1,'{"sku":"55"}');`);
  for (const [k, r] of [['gm', 'gm'], ['office', 'office'], ['crew', 'office_crew'], ['ceo', 'ceo']]) await pg.query('insert into manager_auth(user_id, role) values($1,$2)', [U[k], r]);
  await pg.exec(sql);
  await pg.query(`update invoice_settings set value=jsonb_build_object('key',$1::text,'enabled',true) where key='worker'`, [WORKER_KEY]);
  await pg.exec(`
    update invoice_settings set value=value||'{"intake":true,"auto_post":true,"organize":true,"mirror":true,"start_at":"2026-10-01T00:00:00Z","rename":true,"rename_since":"2026-10-01T00:00:00Z"}' where key='mode';
    update invoice_settings set value=value||'{"currency_when_absent":"USD","closed_through":"2026-08","batch":10}' where key='rules';
    update invoice_settings set value=value||'{"route":"invoice-intake","enabled":true,"from":"sender@example.test"}' where key='qb';
    -- This system sends from the connected Gmail of qb.from (UI案56); the stand-in mailer sends in its place.
    do $g$ begin if to_regclass('public.invoice_gmail_auth') is not null then insert into invoice_gmail_auth(id, account, refresh_token, scopes, status)
      values (1, 'sender@example.test', 'synthetic-refresh', '{https://www.googleapis.com/auth/gmail.send,https://www.googleapis.com/auth/gmail.readonly}', 'ok'); end if; end $g$;
    insert into invoice_stores(store_id,label,root_folder_id,upload_folder_id,active,auto_post,aliases) values
     ('F06','LaLa','R6','U6',true,true,'{"LaLa Izakaya","100 Test Street"}'),('F04-K','Kaimuki','RK','UK',true,true,'{"Totoya Kaimuki","200 Sample Ave"}');
    insert into invoice_vendor_rules(vendor_key,display_name,aliases,food_kind,auto_post) values
     ('v1','VendorA','{"VENDOR A INC."}','food',true),('v2','VendorB','{}','food',false);
    insert into invoice_item_maps(vendor_key,vendor_item_code,spec_key,purchase_unit,ingredient_code,count_unit,count_per_purchase,base_unit,base_per_purchase,verified,auto_post) values
     ('v1','06263','12/500G','CS','I-1','BAG',12,'g',6000,true,true),('v1','01111','6/1.8L','CS','I-2','BTL',6,'ml',10800,true,true);
    insert into app_state(key,value) values
     ('inv_hist_F06','[{"ym":"2026-09","grand":1234.56,"lines":[{"code":"I-1","qty":3,"value":15}]}]'),
     ('inv_count_F06_2026-09','{"I-1":3}'),('fc_monthly_F06','{"2026-09":{"beginInv":1000,"endInv":1234.56}}'),
     ('spl_invoices_F06','[{"id":"inv123","storeId":"F06","vendor":"VendorA","docDate":"2026/10/07","total":122.4,"driveFileId":"app-drive-1"}]');`);
  await pg.exec('set role service_role');
  const db = { async rpc(name, p) { const r = await pg.query(`select public.${name}($1::jsonb) as v`, [JSON.stringify(p ?? {})]); return r.rows[0].v; } };
  const drive = new FakeDrive();
  drive.folder('R6', 'LaLa', 'INV'); drive.folder('U6', '00_Upload', 'R6'); drive.folder('RK', 'Kaimuki', 'INV'); drive.folder('UK', '00_Upload', 'RK');
  const fixtures = new Map(); let aiCalls = 0; let aiFail = 0; let aiDown = null;
  const ai = async parts => {
    aiCalls++;
    if (aiFail > 0) { aiFail--; return { ok: false, error: 'ai_network', retryable: true }; }
    if (aiDown) return { ok: false, error: aiDown };
    const key = Buffer.from(parts[0].base64, 'base64').toString('latin1');
    const fx = [...fixtures.entries()].filter(([tag]) => key.includes(tag)).sort((x, y) => y[0].length - x[0].length)[0];   // most specific tag
    if (!fx) return { ok: true, readable: false, reason: 'unreadable', documents: [] };
    const r = parseResponse(JSON.stringify(fx[1]));          // the same parsing as real responses
    return { ...r, model: 'synthetic' };
  };
  const sent = []; let mailMode = 'ok';
  const mailer = { async send(m) { if (mailMode === 'timeout') throw new Error('timeout'); sent.push(m); return { ok: true, messageId: '<msg-' + sent.length + '@synthetic>' }; },
    async lookup(k) { const m = sent.find(x => x.idempotencyKey === k); return m ? { found: true, messageId: 'found' } : { found: false }; } };
  const users = { 'tok-gm': U.gm, 'tok-office': U.office, 'tok-crew': U.crew, 'tok-ceo': U.ceo, 'tok-other': U.other };
  const fetch = async (url, init) => {
    if (String(url).endsWith('/auth/v1/user')) { const id = users[(init.headers.authorization || '').replace('Bearer ', '')]; return id ? Response.json({ id }) : new Response('{}', { status: 401 }); }
    throw new Error('unexpected network call ' + url);
  };
  const env = k => ({ SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'service', SUPABASE_ANON_KEY: 'anon-key' })[k];
  const h = createHandler({ env, fetch, db, drive, ai, mailer, now: () => Date.parse(opts.now || '2026-10-06T20:00:00Z') });
  const call = async (body, headers = {}) => { const r = await h(new Request('https://fn.test', { method: 'POST', headers, body: JSON.stringify(body) })); return { status: r.status, body: await r.json() }; };
  const worker = () => call({ action: 'worker' }, { 'x-invoice-worker-key': WORKER_KEY });
  const api = (tok, body) => call(body, tok ? { authorization: 'Bearer ' + tok } : {});
  const q = async (sql, p = []) => (await pg.query(sql, p)).rows;
  return { pg, db, drive, fixtures, get aiCalls() { return aiCalls; }, failAi(n) { aiFail = n; }, setAiDown(x) { aiDown = x; }, sent, setMail(m) { mailMode = m; }, worker, api, call, q };
}

export const docsOf = async (E, drive_file_id) => E.q(`select d.* from invoice_docs d join invoice_files f on f.id=d.file_id where f.drive_file_id=$1 order by d.created_at, d.doc_index`, [drive_file_id]);
export const codes = d => d.reasons.map(r => r.code);
