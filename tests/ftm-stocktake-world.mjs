// FTM の棚卸し（F04-K）の試験の世界：本物の SQL（申請の決まり＋20270107090000・PGlite）と本物の関数 ftm-stocktake、合成データだけ。
// 名前・業者・数・金額はすべて作り物（本番の品目・人は使わない）。tests/ftm-stocktake.test.mjs・tests/ftm-stocktake-equal.test.mjs が使う。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { M, MIGS } from './approval-rules-world.mjs';
// わざと壊す試験（tests/ftm-stocktake-mutations.mjs）だけが別の handler・SQL を渡す
const { createHandler } = await import(process.env.FTM_STOCKTAKE_HANDLER_MUT ? pathToFileURL(process.env.FTM_STOCKTAKE_HANDLER_MUT).href : '../supabase/functions/ftm-stocktake/handler.mjs');

const { PGlite } = await import(process.env.BOT_PGLITE_MODULE || './runtime/node_modules/@electric-sql/pglite/dist/index.js');
export const MIG = process.env.FTM_STOCKTAKE_MUT_FILE ? fs.readFileSync(process.env.FTM_STOCKTAKE_MUT_FILE, 'utf8') : M('20270107090000_ftm_stocktake');
export const FTM_KEY = 'synthetic-ftm-key-0123456789abcdefghijklmnop';
export const sha = b => crypto.createHash('sha256').update(b).digest('hex');
export const STORE = 'F04-K';

// [id, 名前, 役割, 肩書き, 店, manager_auth, 状態]
export const PEOPLE = [
  ['G1', 'Gus Gm', 'gm', 'General Manager', 'OFFICE', 'gm', '在籍'],
  ['L1', 'Lia Lead', 'sl', 'Store Manager', 'F04-K', null, '在籍'],
  ['C1', 'Cai Crew', 'crew', 'Crew', 'F04-K', null, '在籍'],
  ['C2', 'Cora Crew', 'crew', 'Crew', 'F04-P', null, '在籍'],
  ['A1', 'Ada Area', 'am', 'Area Manager', 'OFFICE', null, '在籍'],
  ['O1', 'Oli Office', 'office_crew', 'Office Crew', 'OFFICE', 'office_crew', '在籍'],
  ['R1', 'Rex Retired', 'crew', 'Crew', 'F04-K', null, '退職'],
  ['S1', 'Sid Leader', 'sl', 'Server Leader', 'F04-K', null, '在籍'],   // G3・GM がまだ確かめていない＝数えるだけ
];
export const NAME = Object.fromEntries(PEOPLE.map(p => [p[0], p[1]]));

// 合成の品目（data は画面の食材マスターと同じ形）。並びが店の対象品の並び。
export const CATS = [
  { code: 6000, name: '海産物', cls: 'food' }, { code: 7000, name: '調味料', cls: 'food' }, { code: 8000, name: '飲料', cls: 'beverage' },
  { code: 9000, name: '消耗品', cls: 'supply' }, { code: 9500, name: '酒', cls: 'liquor' }, { code: 6100, name: '統合元', cls: 'beverage' },
];
export const ITEMS = [
  { code: 400001, name: 'Herring Roe', vendor: 'Sea Co', unit: 'pack', price: 24, cat: 6000 },
  { code: 400002, name: 'Ikura', vendor: 'JFC', unit: 'pack', price: 30.25, cat: 6100 },          // 統合元のカテゴリー（6100 → 6000）
  { code: 400003, name: 'Soy Sauce', vendor: 'JFC', unit: 'bottle', price: 12.4, cat: 7000 },
  { code: 400004, name: 'Cooking Sake', vendor: 'JFC', unit: 'bottle', price: 8.1, cat: 7000, cls: 'liquor' },   // 免許なしの店では食材に
  { code: 400005, name: 'Cola', vendor: 'Costco', unit: 'can', price: 0.53, cat: 8000 },
  { code: 400006, name: 'Prep Tare', vendor: '', unit: 'g', price: 3.5, qty: 1000, cat: 7000 },     // 仕込品（業者なし＝未設定）
  { code: 400007, name: 'Tobiko', vendor: 'Sea Co', unit: 'pack', price: 23.5, qty: 500, cat: 6000 },
  { code: 400008, name: 'Napkin', vendor: 'Costco', unit: 'case', price: 10, cat: 9000 },
  { code: 400009, name: 'Free Herb', vendor: 'Local Farm', unit: 'bunch', price: 0, noPrice: true, cat: 7000 },
  { code: 400010, name: 'Nori', vendor: 'Other Co', unit: 'pack', price: 7.7, cat: 7000 },
  { code: 400011, name: 'Dashi', vendor: 'JFC', unit: 'bag', price: 5, cat: 7000 },
  { code: 400012, name: 'Dashi', vendor: 'JFC', unit: 'bag', price: 5.5, cat: 7000 },
];
export const CODES = ITEMS.map(i => i.code);

export async function world({ enabled = true, finalizeOn = true, now = '2026-12-26T10:00:00-10:00', items = ITEMS, mig = true } = {}) {
  const pg = new PGlite();
  await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on functions to anon, authenticated;
    create table public.manager_auth(user_id uuid primary key default gen_random_uuid(), role text, emp_id text);
    create table public.employees(id text primary key, name text, role text, title text, store text, support jsonb, status text, data jsonb not null default '{}');
    create table public.stores(id text primary key, name text, brand text, am text, active boolean default true, data jsonb not null default '{}');
    create table public.app_state(key text primary key, value jsonb, updated_at timestamptz not null default now());
    create table public.ingredients(code bigint primary key, name text not null, cat bigint, unit text, vendor text, price numeric, qty numeric, yield numeric, uc numeric, data jsonb not null default '{}');
    create table public.categories(code bigint primary key, name text not null, cls text, data jsonb not null default '{}');
    create table public.invoice_settings(key text primary key, value jsonb not null, updated_at timestamptz not null default now(), updated_by text);
    grant select on public.manager_auth, public.employees, public.stores, public.ingredients, public.categories, public.invoice_settings to service_role;
    grant select, insert, update on public.app_state to service_role;
    insert into public.stores(id, name, brand, am, data) values
     ('F04-K', 'Totoya Kaimuki', 'Totoya', 'Ada Area', '{"id":"F04-K","brand":"Totoya","liquorLicense":false}'),
     ('F04-P', 'Totoya Piikoi', 'Totoya', null, '{"id":"F04-P","brand":"Totoya"}');`);
  for (const [id, name, role, title, store, ma, status] of PEOPLE) {
    await pg.query(`insert into employees values($1,$2,$3,$4,$5,'[]',$6,$7)`, [id, name, role, title, store, status, JSON.stringify({ name, status })]);
    if (ma) await pg.query('insert into manager_auth(role, emp_id) values($1,$2)', [ma, id]);
  }
  for (const f of MIGS) await pg.exec(M(f));
  await pg.exec(M('20261217090000_wr_actor_crew_grant'));
  // GM が確かめた写し（S1 は確かめない＝G3 でも責任者にならない）
  await pg.exec('set role service_role');
  const rpc = async (name, p) => (await pg.query(`select public.${name}($1::jsonb) as v`, [JSON.stringify(p ?? {})])).rows[0].v;
  const d = await rpc('wr_people_diff', { emp_id: 'G1' });
  await rpc('wr_people_sync', { emp_id: 'G1', digest: d.digest, emps: ['L1', 'C1', 'C2', 'A1'] });
  await pg.exec('reset role');
  for (const c of CATS) await pg.query('insert into categories values($1,$2,$3,$4)', [c.code, c.name, c.cls ?? null, JSON.stringify(c)]);
  for (const i of items) await pg.query('insert into ingredients(code, name, cat, unit, vendor, price, qty, data) values($1,$2,$3,$4,$5,$6,$7,$8)',
    [i.code, i.name, i.cat ?? null, i.unit ?? null, i.vendor ?? null, i.price ?? null, i.qty ?? null, JSON.stringify(i)]);
  await pg.query(`insert into app_state(key, value) values ('spl_store_ingredients_TOTOYA', $1)`, [JSON.stringify({ v: items.map(i => i.code) })]);
  await pg.query(`insert into invoice_settings(key, value) values ('ftm', jsonb_build_object('sha256', $1::text, 'enabled', true))`, [sha(FTM_KEY)]);
  if (mig) {
    await pg.exec(MIG);
    await pg.query('update ftm_stocktake.settings set enabled = $1, finalize_on = $2', [enabled, finalizeOn]);
  }
  await pg.exec(`set ftm_stocktake.test_now = '${now}'`);
  await pg.exec('set role service_role');
  const db = { calls: [], async rpc(name, p) { this.calls.push(name); const r = await pg.query(`select public.${name}($1::jsonb) as v`, [JSON.stringify(p ?? {})]); return r.rows[0].v; } };
  const logs = [];
  const handler = createHandler({ env: k => ({ SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'service' })[k], db, log: (...a) => logs.push(a.join(' ')) });
  const send = async (body, { key = FTM_KEY, headers = {} } = {}) => {
    const r = await handler(new Request('https://fn.test/ftm-stocktake', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key, ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body) }));
    return { status: r.status, body: await r.json() };
  };
  let ev = 0;
  const eid = () => 'ev-' + String(++ev).padStart(6, '0');
  // FTM のサーバーが送る形（actor は FTM が確かめた社員 ID）
  const ftm = (who, op, rest = {}) => send({ op, store: STORE, source: 'ftm_stocktake', actor: { employeeId: who }, ...rest });
  const ok = async (who, op, rest = {}) => { const r = await ftm(who, op, rest); assert.equal(r.status, 200, op + ' ' + JSON.stringify(r.body).slice(0, 600)); return r.body; };
  const q = async (sql, args = []) => { await pg.exec('reset role'); try { return (await pg.query(sql, args)).rows; } finally { await pg.exec('set role service_role'); } };
  const kv = async key => ((await q('select value from app_state where key = $1', [key]))[0] || {}).value;
  const setKv = async (key, value) => q(`insert into app_state(key, value) values ($1, $2) on conflict (key) do update set value = excluded.value, updated_at = now()`, [key, JSON.stringify(value)]);
  const clock = async t => { await pg.exec(`set ftm_stocktake.test_now = '${t}'`); };
  const cv = async (who = 'L1') => (await ok(who, 'catalog')).catalogVersion;
  return { pg, db, handler, send, ftm, ok, q, kv, setKv, clock, cv, eid, logs };
}

// FTM の 1 行（実在庫）
export const line = (itemId, loc, qty, rev = 1, over = {}) => ({ sourceItemId: itemId, locationId: loc, lineRevision: rev, countKind: 'physical',
  stockQty: qty, stockUnit: 'pack', vendor: 'Sea Co', name: 'Herring Roe', ...over });
