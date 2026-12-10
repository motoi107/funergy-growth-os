// v1265：2027 年からの予算の提出（v1245・bq27SubmitMonths）がワークセンターに出なかった（Moto さん 2026-12-09 20:20 HST）。
// 前の承認の番号が「ap<時刻>_<年月>」（同じ時刻で 3 か月を出すため）で、work-requests・wr_s2_norm・wr_s3_import が ap＋数字だけを受け付けていた。
// 本物の SQL（1 段目〜段階 3＋20261231100000・PGlite）と本物の handler、合成データだけ。PIN の確かめは代わり（'pin-E6' は社員 E6）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHandler, AP_ID } from '../supabase/functions/work-requests/handler.mjs';

const { PGlite } = await import(process.env.BOT_PGLITE_MODULE || './runtime/node_modules/@electric-sql/pglite/dist/index.js');
const R = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const M = f => R('supabase/migrations/' + f + '.sql');
const MIGS = ['20261104090000_work_requests', '20261105090000_work_requests_eval', '20261106090000_work_requests_apply_claim', '20261107090000_work_requests_ui68',
  '20261120090000_work_requests_stage2', '20261123090000_work_requests_stage3'];
const FIX = M('20261231100000_wr_ap_id_2027');
const ROLLBACK = R('db/wr-ap-id-2027-rollback.sql');
const PEOPLE = [
  ['E1', 'Cora CEO', 'ceo', 'CEO', 'OFFICE', 'ceo'], ['E2', 'Gabe GM', 'gm', 'General Manager', 'OFFICE', 'gm'], ['E3', 'Ann Acct', 'office', 'Accountant', 'OFFICE', 'office'],
  ['E5', 'Ami Area', 'am', 'Area Manager', 'S1', null], ['E6', 'Sam Store', 'sl', 'Store Manager', 'S1', null], ['E8', 'Cam Crew', 'crew', 'Crew', 'S1', null],
];
const NAME = Object.fromEntries(PEOPLE.map(p => [p[0], p[1]]));
// 2027 年の提出が作る番号（bq27SubmitMonths と同じ作り方）：'ap' + 時刻 + '_' + 年月（- を取る）
const TS = Date.parse('2026-12-04T22:11:41.549Z');
const AP27 = ym => 'ap' + TS + '_' + ym.replace('-', '');

async function setup({ fix = true, approvals = [] } = {}) {
  const pg = new PGlite();
  await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on functions to anon, authenticated;
    create table public.manager_auth(user_id uuid primary key default gen_random_uuid(), role text, emp_id text);
    create table public.employees(id text primary key, name text, role text, title text, store text, support jsonb, status text, data jsonb);
    create table public.stores(id text primary key, name text, am text, active boolean);
    create table public.app_state(key text primary key, value jsonb, updated_at timestamptz default now());
    grant select on public.manager_auth, public.employees, public.stores to service_role; grant select, insert, update on public.app_state to service_role;
    insert into public.stores values ('S1','Store One','Ami Area',true),('S2','Store Two',null,true);`);
  for (const [id, name, role, title, store, ma] of PEOPLE) {
    await pg.query(`insert into employees values($1,$2,$3,$4,$5,'[]','在籍',$6)`, [id, name, role, title, store, JSON.stringify({ name })]);
    if (ma) await pg.query('insert into manager_auth(role, emp_id) values($1,$2)', [ma, id]);
  }
  for (const f of MIGS) await pg.exec(M(f));
  if (fix) await pg.exec(FIX);
  await pg.query(`insert into public.app_state(key, value) values ('approvals', $1::jsonb)`, [JSON.stringify(approvals)]);
  await pg.exec('update public.wr_settings set live = true; set role service_role');
  const db = { async rpc(name, p) { const r = await pg.query(`select public.${name}($1::jsonb) as v`, [JSON.stringify(p ?? {})]); return r.rows[0].v; } };
  const gm = { emp_id: 'E2', name: NAME.E2 }; const d = await db.rpc('wr_people_diff', gm); await db.rpc('wr_people_sync', { ...gm, digest: d.digest });
  const handler = createHandler({ env: k => ({ SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'service' })[k], db,
    verifyPin: async tok => { const m = /^pin-(E\d+)$/.exec(tok); return m ? { emp_id: m[1], name: NAME[m[1]] } : null; } });
  let seq = 0;
  const key = () => 'k-' + (++seq).toString().padStart(6, '0') + '-27';
  const call = async (who, body) => { const r = await handler(new Request('https://fn.test/work-requests', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pin_session: 'pin-' + who, ...body }) })); return { status: r.status, body: await r.json() }; };
  const w = (await call('E2', { action: 'whoami' })).body;
  assert.equal((await call('E2', { action: 's2_save', s2: true, expect_rev: w.settings_rev })).status, 200);
  const days = (ym, total) => ({ [ym + '-01']: Math.floor(total / 2), [ym + '-02']: total - Math.floor(total / 2) });
  const budget = (who, ym, ap, total = 9000000) => call(who, { action: 'submit', kind: 'budget', store_id: 'S1', client_key: key(),
    payload: { ap_id: ap, title: '予算承認依頼 — Store One（' + ym + '）', from_name: NAME[who], store_name: 'Store One', ym, total_cents: total, days: days(ym, total), basis: '前年の同じ月', focus: '新メニュー' } });
  const item = (a, total = 9000000) => ({ ap_id: a.id, kind: 'budget', store_id: 'S1',
    payload: { ap_id: a.id, title: a.title, from_name: a.from, store_name: 'Store One', ym: a.ym, total_cents: total, days: days(a.ym, total) } });
  const list = async who => (await call(who, { action: 'list', scope: 'team', state: 'all', limit: 500 })).body.rows;
  return { pg, call, budget, item, list };
}

test('the id the 2027 submit makes matches the server rule; other shapes are still refused', () => {
  for (const ym of ['2027-01', '2027-02', '2027-03', '2027-12']) assert.ok(AP_ID.test(AP27(ym)), AP27(ym));
  assert.ok(AP_ID.test('ap' + TS), 'the usual number (ap + time) as before');
  for (const bad of ['ap' + TS + '_202713', 'ap' + TS + '_202700', 'ap' + TS + '_2027011', 'ap' + TS + '_20271', 'ap' + TS + '__202701', 'ap' + TS + '_202701_202702',
    'ap' + TS + '_abc', 'ap' + TS + '-202701', 'ap12345_202701', 'xp' + TS + '_202701', 'ap' + TS + '_202701 ']) assert.ok(!AP_ID.test(bad), bad);
});

test('the app makes the id this way, and its own import filter accepts it (the same rule as the server)', () => {
  const html = R('index.html');
  assert.ok(html.includes("addApproval({ id:'ap' + ts + '_' + ym.replace('-', ''),"), 'bq27SubmitMonths still makes ap<time>_<YYYYMM>');
  const m = /!\/(\^ap\\d\{6,20\}[^/]*\$)\/\.test\(String\(a\.id \|\| ''\)\)\) return false;/.exec(html);
  assert.ok(m, 's3Cands filter found');
  const re = new RegExp(m[1]);
  assert.equal(re.source, AP_ID.source, 'the same rule as the server');
  assert.ok(re.test(AP27('2027-01')));
  assert.match(html, /const APP_VERSION = '(\d+)'/);
  assert.ok(Number(/const APP_VERSION = '(\d+)'/.exec(html)[1]) >= 1265);
  assert.equal(/const SW_BUILD = '(\d+)'/.exec(R('sw.js'))[1], /const APP_VERSION = '(\d+)'/.exec(html)[1]);
});

test('before the fix: the 2027 budget submit is refused (400) and nothing reaches the work center — what happened on 12/4', async () => {
  const { budget, pg } = await setup({ fix: false });
  const r = await budget('E6', '2027-01', AP27('2027-01'));
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal((await pg.query(`select count(*)::int n from public.wr_requests`)).rows[0].n, 0);
});

test('after the fix: the three months of a 2027 quarter each become one budget request for the GM (one number per store and month)', async () => {
  const { budget, list, pg, call } = await setup();
  const out = [];
  for (const ym of ['2027-01', '2027-02', '2027-03']) {
    const r = await budget('E6', ym, AP27(ym));
    assert.equal(r.status, 200, ym + ' ' + JSON.stringify(r.body));
    assert.equal(r.body.status, 'pending'); assert.deepEqual(r.body.steps, ['gm']); assert.equal(r.body.amount_cents, 9000000);
    out.push(r.body);
  }
  assert.equal(new Set(out.map(x => x.code)).size, 3, 'three requests');
  const rows = (await list('E2')).filter(x => x.kind === 'budget');
  assert.deepEqual(rows.map(x => x.payload.ap_id).sort(), ['2027-01', '2027-02', '2027-03'].map(AP27));
  assert.deepEqual((await call('E2', { action: 'get', id: out[0].id })).body.can, ['approve', 'return', 'reject'], 'the GM can decide it in the work center');
  // 押し直し（同じ番号）：同じ申請のまま
  const again = await budget('E6', '2027-01', AP27('2027-01'), 9100000);
  assert.equal(again.status, 200); assert.equal(again.body.id, out[0].id);
  assert.equal((await pg.query(`select count(*)::int n from public.wr_requests where kind = 'budget'`)).rows[0].n, 3);
  // ほかの形は今までどおり断る（サーバーの関数がもう一度確かめる）
  assert.equal((await budget('E6', '2027-04', 'ap' + TS + '_202713')).status, 400);
  assert.equal((await pg.query(`select count(*)::int n from public.wr_requests where kind = 'budget'`)).rows[0].n, 3);
});

test('the database refuses a wrong shape even when the function is skipped (wr_s2_norm)', async () => {
  const { pg } = await setup();
  const norm = ap => pg.query(`select public.wr_s2_norm('budget', $1::jsonb) v`, [JSON.stringify({ ap_id: ap, title: 'x', ym: '2027-01', total_cents: 100 })]);
  assert.equal((await norm(AP27('2027-01'))).rows[0].v.amount_cents, 100);
  for (const bad of ['ap' + TS + '_202713', 'ap' + TS + '_x', 'ap' + TS + '_202701_1']) await assert.rejects(norm(bad), /bad_value/, bad);
});

test('the pending 2027 budgets left in the old approvals (12/4) are taken into the work center when the GM opens it (s3_import)', async () => {
  const aps = ['2027-01', '2027-02', '2027-03'].map(ym => ({ id: AP27(ym), type: '予算', title: '予算承認依頼 — Store One（' + ym + '）', store: 'Store One', ref: 'S1', ym,
    from: NAME.E6, status: 'pending', date: '2026/12/04', _mut: TS }));
  const before = await setup({ fix: false, approvals: aps });
  assert.equal((await before.call('E2', { action: 's3_import', items: aps.map(a => before.item(a)) })).status, 400, 'refused before the fix');
  const { call, item, list } = await setup({ approvals: aps });
  const r = await call('E2', { action: 's3_import', items: aps.map(a => item(a)) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.items.map(x => x.result), ['pending', 'pending', 'pending']);
  const rows = (await list('E2')).filter(x => x.kind === 'budget');
  assert.equal(rows.length, 3); assert.ok(rows.every(x => x.status === 'pending' && x.payload.ap_id && x.requester_name === NAME.E6), JSON.stringify(rows.map(x => [x.status, x.requester_name])));
  // もう一度（次に開いたとき）：増えない
  const r2 = await call('E2', { action: 's3_import', items: aps.map(a => item(a)) });
  assert.deepEqual(r2.body.items.map(x => x.result), ['known', 'known', 'known']);
  assert.equal((await list('E2')).filter(x => x.kind === 'budget').length, 3);
});

test('the SQL: stops on a body it does not know, runs twice, the browser key still cannot call it; the rollback restores the old rule', async () => {
  const { pg } = await setup();
  await pg.exec('reset role');
  await pg.exec(FIX);   // 二度目
  const n = (await pg.query(`select count(*)::int n from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname in ('wr_s2_norm','wr_s3_import')
    and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))`)).rows[0].n;
  assert.equal(n, 0, 'the browser key cannot call them');
  await pg.exec(ROLLBACK);
  await assert.rejects(pg.query(`select public.wr_s2_norm('budget', $1::jsonb)`, [JSON.stringify({ ap_id: AP27('2027-01'), title: 'x', ym: '2027-01', total_cents: 1 })]), /bad_value/);
  await pg.exec(FIX);   // 戻したあとに入れ直せる
  await pg.exec(`create or replace function public.wr_s2_norm(p_kind text, p jsonb) returns jsonb language sql as $$ select p $$`);
  await assert.rejects(pg.exec(FIX), /wr_s2_norm が想定と違う/, 'stops on a body it does not know');
});
