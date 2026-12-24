// 段階 3（立替・ガソリン代を FTM で承認した版だけ）の試験の世界：本物の SQL（PGlite）と本物の関数 ftm-expense・work-requests、作り物の Drive。
// 合成データだけ。tests/ftm-reimburse.test.mjs と tests/ftm-reimburse-app.test.mjs が使う。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { setup, M, NAME } from './approval-rules-world.mjs';
import { createHandler as ftmHandler } from '../supabase/functions/ftm-expense/handler.mjs';
export { NAME, M };

export const MIG = process.env.FTM_REIMB_MUT_FILE ? fs.readFileSync(process.env.FTM_REIMB_MUT_FILE, 'utf8') : M('20261230090000_ftm_reimburse');
const STAGE2 = M('20261229090000_invoice_ftm_receipts');
export const FTM_KEY = 'synthetic-ftm-key-0123456789abcdefghijklmnop';
export const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const between = (s, a, b) => { const i = s.indexOf(a), j = s.indexOf(b, i); assert.ok(i >= 0 && j > i, a); return s.slice(i, j + b.length); };
// The stage 2 pieces stage 3 uses: the categories and FTM's key (copied from the stage 2 SQL, so they stay the same).
const CATS = between(STAGE2, 'create table if not exists public.invoice_expense_categories(', 'on conflict (id) do nothing;');
const KEYFN = between(STAGE2, 'create or replace function public.invoice_ftm_key(p jsonb)', '$$;');
const RULE = { self: 'gm', default: { stages: [{ mode: 'any', slots: [{ t: 'role', role: 'gm', scope: 'all' }, { t: 'role', role: 'ceo', scope: 'all' },
  { t: 'role', role: 'acct_mgr', scope: 'all' }, { t: 'role', role: 'office_crew', scope: 'all' }] }] } };   // 本番（12/8）と同じ形

export class FakeDrive {
  constructor() { this.items = new Map(); this.n = 0; this.uploads = 0; this.failUpload = 0; this.gate = null; }
  folder(id, name, parent) { this.items.set(id, { id, name, mimeType: 'application/vnd.google-apps.folder', parents: parent ? [parent] : [], trashed: false }); return id; }
  meta(f) { const { bytes, ...m } = f; return m; }
  async get(id) { const f = this.items.get(id); return f ? { status: 200, file: this.meta(f) } : { status: 404, file: null }; }
  async findFolders(parent, name) { return [...this.items.values()].filter(f => f.mimeType.includes('folder') && f.parents.includes(parent) && f.name === name && !f.trashed).map(f => ({ id: f.id, name: f.name })); }
  async createFolder(parent, name) { const id = 'd' + (++this.n); this.folder(id, name, parent); return { id, name }; }
  // An ID made before the upload (2026-12-09・通常レシートと同じ); Drive refuses a second file with an ID that is in use.
  async generateId() { this.generated = (this.generated || 0) + 1; return 'gen-id-' + String(this.generated).padStart(6, '0') + '-' + this.n; }
  async upload({ parentId, name, mime, bytes, appProperties, id: want }) {
    this.uploadCalls = (this.uploadCalls || 0) + 1;
    if (this.gate) await this.gate;
    if (this.failUpload > 0) { this.failUpload--; const e = new Error('drive_upload_500'); e.status = 500; throw e; }
    if (want && this.items.has(want)) { const e = new Error('drive_upload_409'); e.status = 409; throw e; }
    this.uploads++;
    const id = want || 'file' + (++this.n), b = Buffer.from(bytes);
    if (want) this.n++;
    this.items.set(id, { id, name, mimeType: mime, parents: [parentId], trashed: false, bytes: b, size: String(b.length), appProperties: { ...appProperties } });
    // The file is made, but the answer is lost (the next try finds it by its ID).
    if (this.loseAnswer > 0) { this.loseAnswer--; const e = new Error('drive_upload_lost'); e.status = 502; throw e; }
    return this.meta(this.items.get(id));
  }
  async findByAppProperty(folderId, key, value) {
    return [...this.items.values()].filter(f => f.parents.includes(folderId) && !f.trashed && f.appProperties && f.appProperties[key] === value).map(f => this.meta(f));
  }
  files() { return [...this.items.values()].filter(f => !f.mimeType.includes('folder')); }
  pathOf(id) { const out = []; let f = this.items.get(id); while (f && f.parents[0]) { f = this.items.get(f.parents[0]); if (f) out.unshift(f.name); } return out.join('/'); }
}

export const jpg = tag => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(tag)]);
export const pdf = tag => Buffer.from('%PDF-1.4\n' + tag + '\n%%EOF');
export const file = (b, mime = 'image/jpeg') => ({ mime, sha256: sha(b), base64: b.toString('base64'), name: 'photo' });

// 段階 3 の SQL が要るもの（紛失届・事務Crew・Payroll・設定・費目・FTM の鍵）を入れる。v1278：ブラウザの試験も使う
export async function before3(pg) {
  await pg.exec(M('20261213090000_wr_lost'));
  await pg.exec(M('20261217090000_wr_actor_crew_grant'));
  await pg.exec(M('20261218090000_payroll_expense'));
  await pg.exec(`create table public.invoice_settings(key text primary key, value jsonb not null, updated_at timestamptz not null default now(), updated_by text);
    grant select, insert, update on public.invoice_settings to service_role;
    create function public.ss_guard_key(k text) returns boolean language sql immutable as $f$ select k = 'inv_unlock' $f$;
    create function public.invoice_ftm_config(p jsonb) returns jsonb language sql stable as $f$ select '{"stores":[]}'::jsonb $f$;`);
  await pg.exec(CATS + '\ngrant select, insert, update on public.invoice_expense_categories to service_role;');
  await pg.exec(KEYFN);
}
export async function world({ arLive = true, enabled = true, mig = true } = {}) {
  const s = await setup({});
  await s.pg.exec('reset role');
  await before3(s.pg);
  await s.pg.query(`insert into invoice_settings(key, value) values ('ftm', jsonb_build_object('sha256', $1::text, 'enabled', true))`, [sha(FTM_KEY)]);
  if (!mig) { await s.pg.exec('set role service_role'); return s; }   // 段階 3 の SQL の前（入れる一式の試験）
  await s.pg.exec(MIG);
  if (enabled) await s.pg.exec(`update invoice_settings set value = '{"enabled":true,"folder_id":"RB"}' where key = 'ftm_reimburse'`);
  await s.pg.exec('set role service_role');
  // 承認ルール（本番 12/8 と同じ形）。arLive: false は「共通ルールを使っていない」（前からの決まり・wr_can_approve）
  if (arLive) { await s.activate((await s.state()).kinds.map(k => k.kind)); await s.setRule('reimburse', RULE); await s.setRule('mileage', RULE); await s.live(); }
  // G1 の店のスタッフ（E8・E9）にもガソリン代・立替経費を出せる権限（今の作り・v1184）
  for (const t of ['E8', 'E9']) assert.equal((await s.call('E2', { action: 'exp_grant_save', target: t, mileage: true, reimburse: true, expect_rev: 0 })).status, 200);
  let failNext = null;
  const db = { async rpc(name, p) { if (failNext === name) { failNext = null; throw new Error('connection_lost'); } return s.db.rpc(name, p); } };
  const drive = new FakeDrive();
  drive.folder('RB', 'Reimbursements', 'ROOT');
  const h = ftmHandler({ env: k => ({ SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'service' })[k], db, drive, now: () => Date.now() });
  const ftm = async body => {
    const r = await h(new Request('https://fn.test/ftm-expense', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + FTM_KEY },
      body: JSON.stringify(body) }));
    return { status: r.status, body: await r.json() };
  };
  const row = async id => (await s.q(`select * from wr_requests where payload->'ftm'->>'request_id' = $1`, [id]))[0];
  const food = async () => { const v = (await s.q(`select value from app_state where key = 'wr_food_purchase'`))[0]; return v ? v.value : null; };
  return { ...s, ftm, drive, row, food, failOnce: n => { failNext = n; } };
}

let seq = 0;
// A reimbursement FTM's approver approved (食材 $40 by default). E8 is a crew of S1; E2 (GM) approves in FTM.
export function reimb(s, over = {}) {
  return { op: 'expense_approved', request_id: 'RQ-' + (++seq), version: 1, kind: 'reimburse', emp_id: 'E8', store_id: 'S1', used_on: s.today,
    amount_cents: 4000, category_id: 'food', vendor: 'Market A', purpose: '刺身用の魚', approver_emp_id: 'E2', approved_at: new Date().toISOString(),
    files: over.files ? [] : [file(jpg('receipt-' + (++seq)))], ...over };
}
export const gas = (s, over = {}) => ({ op: 'expense_approved', request_id: 'GS-' + (++seq), version: 1, kind: 'gas', emp_id: 'E8', store_id: 'S1', used_on: s.today,
  one_way_miles: 10, round_trip: true, mileage_purpose: '買い出し', origin: 'Store One', destination: 'Market A', approver_emp_id: 'E2', approved_at: new Date().toISOString(), ...over });
export const ym = s => s.today.slice(0, 7);
