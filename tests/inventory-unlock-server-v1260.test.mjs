// v1260（UI案113）：棚卸しの前倒し（inv_unlock）。関数 secure-state の本物の handler を、合成のクラウド（tests/lib/secure-state-world.mjs）で動かす。
// GM だけ（UI案113 の 1＝A・CEO もできない）・だれ／いつは関数が書く・今月の 25 日より前だけ・店 × 月だけ・元に戻せる・記録が残る・put ではだれも書けない・公開の鍵で書けない（SQL・PGlite）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from './runtime/node_modules/@electric-sql/pglite/dist/index.js';
import { createHandler, swIsKey, SW_WRITE, IU_KEY, INV_UNLOCK_ROLES, iuNext, iuHstYmd, IU_LOG_MAX } from '../supabase/functions/secure-state/handler.mjs';
import { makeWorld, URL0, ANON, SERVICE, JWT } from './lib/secure-state-world.mjs';

const rd = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const EMPS = [
  { id: 'E-GM', name: 'Gina M', store: 'HQ', role: 'gm', title: 'General Manager' },
  { id: 'E-CEO', name: 'Cal E', store: 'HQ', role: 'ceo', title: '' },
  { id: 'E-OF', name: 'Ofelia', store: 'HQ', role: 'office', title: 'Accountant' },
  { id: 'E-AM', name: 'Amy Area', store: 'S1', role: 'am', title: 'Area Manager' },
  { id: 'E-SL', name: 'Sam Lead', store: 'S1', role: 'sl', title: 'Shift Leader' },
];
const U = n => 'aaaaaaaa-0000-0000-0000-00000000000' + n;
const MGR = { [U(1)]: { role: 'gm', emp_id: 'E-GM' }, [U(5)]: { role: 'ceo', emp_id: 'E-CEO' }, [U(2)]: { role: 'office', emp_id: 'E-OF' } };
const USERS = { gm: U(1), ceo: U(5), of: U(2) };
const ME = {
  gm: { emp: 'E-GM', role: 'gm', grade: 6, stores: [], am_stores: [], name: 'Gina M' },
  ceo: { emp: 'E-CEO', role: 'ceo', grade: 7, stores: [], am_stores: [], name: 'Cal E' },
  of: { emp: 'E-OF', role: 'office', grade: 4, stores: [], am_stores: [], name: 'Ofelia' },
  am: { emp: 'E-AM', role: 'am', grade: 5, stores: ['S1'], am_stores: ['S1'], name: 'Amy Area', confirmed: true },
  sl: { emp: 'E-SL', role: 'staff', grade: 3, stores: ['S1'], am_stores: [], name: 'Sam Lead' },
};
const HST = (y, m, d, h = 12) => Date.UTC(y, m - 1, d, h + 10, 0, 0);   // ハワイ時間の y/m/d h:00
function setup(nowMs) {
  let t = nowMs;
  const W = makeWorld({ emps: EMPS.map(e => ({ ...e })), mgr: MGR, users: USERS, wrPeople: [], stores: [{ id: 'S1', name: 'Store A' }, { id: 'S2', name: 'Store B' }],
    pins: Object.fromEntries(Object.entries(ME).map(([k, v]) => ['t' + k, v])) });
  const env = k => ({ SUPABASE_URL: URL0, SUPABASE_SERVICE_ROLE_KEY: SERVICE, SUPABASE_ANON_KEY: ANON }[k]);
  const handle = createHandler({ env, fetch: W.fetch, now: () => t });
  const call = async (body, hdr = {}) => {
    const r = await handle(new Request('https://fn.test/secure-state', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + ANON, ...hdr }, body: JSON.stringify(body) }));
    let j = null; try { j = await r.json(); } catch { j = null; }
    return { status: r.status, j };
  };
  return { W, call, pin: who => ({ pin_session: 't' + who }), email: who => ({ authorization: 'Bearer ' + JWT(who) }), at: ms => { t = ms; } };
}
const UL = (store, ym, on, extra) => ({ action: 'inv_unlock', store, ym, on, ...(extra || {}) });

test('the key and roles: inv_unlock is a guarded key nobody writes with put; only the GM can open early (UI案113 の 1＝A)', () => {
  assert.equal(IU_KEY, 'inv_unlock');
  assert.ok(swIsKey(IU_KEY));
  assert.deepEqual(SW_WRITE[IU_KEY], []);
  assert.deepEqual(INV_UNLOCK_ROLES, ['gm']);
  assert.equal(iuHstYmd(HST(2027, 1, 1, 0) + 1000), '2027-01-01');
  assert.equal(iuHstYmd(HST(2026, 12, 31, 23)), '2026-12-31', '23:00 on Dec 31 in Hawaii is still Dec 31 (it is Jan 1 in UTC)');
});

test('GM on Jan 10 opens Store A January early: the server writes who and when; Store B January and Store A February stay locked; the answer has invul:1', async () => {
  const S = setup(HST(2027, 1, 10, 14));
  const r = await S.call(UL('S1', '2027-01', true, { reason: 'before the holiday', by: 'Someone Else', role: 'crew', _at: 1 }), S.email('gm'));
  assert.equal(r.status, 200); assert.equal(r.j.ok, true); assert.equal(r.j.invul, 1);
  const v = S.W.get('inv_unlock');
  const e = v['S1|2027-01'];
  assert.equal(e.on, true); assert.equal(e.by, 'Gina M'); assert.equal(e.role, 'gm'); assert.equal(e.emp, 'E-GM'); assert.equal(e.reason, 'before the holiday');
  assert.equal(e._at, HST(2027, 1, 10, 14), 'the server time, not the device'); assert.equal(e.at, new Date(HST(2027, 1, 10, 14)).toISOString());
  assert.equal(v['S2|2027-01'], undefined, 'Store B January is not opened');
  assert.equal(v['S1|2027-02'], undefined, 'Store A February is not opened');
  const logs = Object.keys(v).filter(k => k.startsWith('log:'));
  assert.equal(logs.length, 1); assert.deepEqual({ ...v[logs[0]], at: 0 }, { k: 'S1|2027-01', on: true, at: 0, by: 'Gina M', emp: 'E-GM', role: 'gm', reason: 'before the holiday' });
  assert.deepEqual(r.j.value, v, 'the answer is the saved value (the device puts it as it is)');
  // 同じことをもう一度：書かない
  const n = S.W.calls.patch + S.W.calls.post;
  const r2 = await S.call(UL('S1', '2027-01', true), S.email('gm'));
  assert.equal(r2.j.same, true); assert.equal(S.W.calls.patch + S.W.calls.post, n);
});

test('GM with a PIN too; CEO (UI案113 の 1＝A), accounting, AM, SL and the public key cannot, and nothing is written', async () => {
  const S = setup(HST(2027, 1, 10, 9));
  for (const [who, how] of [['ceo', 'email'], ['ceo', 'pin'], ['of', 'email'], ['of', 'pin'], ['am', 'pin'], ['sl', 'pin']]) {
    const r = await S.call(UL('S1', '2027-01', true, how === 'pin' ? S.pin(who) : {}), how === 'email' ? S.email(who) : {});
    assert.equal(r.status, 403, who + ' ' + how); assert.equal(r.j.error, 'forbidden');
  }
  assert.equal((await S.call(UL('S1', '2027-01', true, { role: 'gm', ...S.pin('sl') }))).status, 403, 'the device cannot claim gm');
  assert.equal((await S.call(UL('S1', '2027-01', true))).status, 401, 'public key alone');
  assert.equal(S.W.get('inv_unlock'), undefined);
  const r = await S.call(UL('S2', '2027-01', true, S.pin('gm')));
  assert.equal(r.status, 200); assert.equal(S.W.get('inv_unlock')['S2|2027-01'].role, 'gm');
  // put ではだれも書けない（GM でも）。クラウドと同じ値の送り直しだけ通る
  const cur = S.W.get('inv_unlock');
  const p1 = await S.call({ action: 'put', key: 'inv_unlock', value: { ...cur, 'S1|2027-01': { on: true, _at: 1 } } }, S.email('gm'));
  assert.equal(p1.status, 403);
  const p2 = await S.call({ action: 'put', key: 'inv_unlock', value: cur }, S.email('gm'));
  assert.equal(p2.status, 200); assert.equal(p2.j.same, true);
});

test('only the current month before the 25th can be opened early; past, started and future months are refused; locking again works any time and is logged', async () => {
  const S = setup(HST(2027, 1, 10, 9));
  for (const ym of ['2026-12', '2027-02', '2027-03']) assert.equal((await S.call(UL('S1', ym, true), S.email('gm'))).j.error, 'state', ym);
  S.at(HST(2027, 1, 25, 0) + 1000);
  assert.equal((await S.call(UL('S1', '2027-01', true), S.email('gm'))).j.error, 'state', 'January is already open on the 25th');
  S.at(HST(2027, 1, 24, 23));
  assert.equal((await S.call(UL('S1', '2027-01', true), S.email('gm'))).status, 200, 'still before the 25th at 23:00 on the 24th');
  S.at(HST(2027, 1, 24, 23) + 60000);
  const off = await S.call(UL('S1', '2027-01', false, { reason: 'count after the 25th' }), S.email('gm'));
  assert.equal(off.status, 200);
  const v = S.W.get('inv_unlock');
  assert.equal(v['S1|2027-01'].on, false);
  const logs = Object.keys(v).filter(k => k.startsWith('log:')).map(k => v[k]).sort((a, b) => a.at.localeCompare(b.at));
  assert.deepEqual(logs.map(l => [l.on, l.reason]), [[true, ''], [false, 'count after the 25th']]);
  // おかしな頼み
  for (const b of [UL('S9', '2027-01', true), UL('S1|x', '2027-01', true), UL('S1', '2027-13', true), UL('S1', '2027-01', 'yes'), UL('S1', '2027-01', true, { reason: 'x'.repeat(201) })]) {
    S.at(HST(2027, 1, 10, 9));
    const r = await S.call(b, S.email('gm'));
    assert.ok(r.status === 400 || r.status === 404, JSON.stringify(b).slice(0, 80) + ' ' + r.status);
  }
});

test('two GMs at the same time: the second write re-reads and keeps both (compare-and-write)', async () => {
  const S = setup(HST(2027, 1, 10, 9));
  let once = true;
  S.W.afterGet = url => {
    if (!once || !String(url.search).includes('inv_unlock')) return false;
    once = false;
    S.W.set('inv_unlock', { 'S2|2027-01': { on: true, _at: 5, at: '2027-01-10T19:00:00.000Z', by: 'Cal E', emp: 'E-CEO', role: 'ceo', reason: '' } }, '2027-01-10T19:00:01.000000+00:00');
    return true;
  };
  const r = await S.call(UL('S1', '2027-01', true), S.email('gm'));
  assert.equal(r.status, 200);
  const v = S.W.get('inv_unlock');
  assert.equal(v['S1|2027-01'].on, true); assert.equal(v['S2|2027-01'].on, true, 'the other store opened meanwhile is kept');
});

test('the log keeps the newest entries only (no unbounded growth)', () => {
  let v = {};
  for (let i = 0; i < IU_LOG_MAX + 30; i++) v = iuNext(v, 'S1', '2027-01', i % 2 === 0, { name: 'Gina M', emp: 'E-GM', role: 'gm' }, 1000 + i, '', 't' + i);
  const logs = Object.keys(v).filter(k => k.startsWith('log:'));
  assert.equal(logs.length, IU_LOG_MAX);
  assert.ok(!logs.includes('log:1000:t0') && logs.includes('log:' + (1000 + IU_LOG_MAX + 29) + ':t' + (IU_LOG_MAX + 29)));
  assert.equal(iuNext(v, 'S1', '2027-01', v['S1|2027-01'].on, { role: 'gm' }, 5, '', 'x'), null, 'same state: nothing to write');
});

test('SQL: the public key cannot write inv_unlock after the migration; the earlier guarded keys stay; an unguarded row is removed; the rollback undoes only this key', async () => {
  const db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create role service_role;
    create table public.app_state (key text primary key, value jsonb, updated_at timestamptz default now());`);
  await db.exec(rd('supabase/migrations/20261223090000_cs_tab_cfg.sql').replace(/do \$\$[\s\S]*?end \$\$;/, ''));   // v1248 の守り（前提）
  await db.exec(`insert into public.app_state(key, value) values ('inv_unlock', '{"S1|2027-01":{"on":true}}')`);
  await db.exec(rd('supabase/migrations/20261227090000_inv_unlock_guard.sql'));
  const g = async k => (await db.query('select public.ss_guard_key($1) as g', [k])).rows[0].g;
  assert.equal(await g('inv_unlock'), true);
  for (const k of ['cs_tab_cfg', 'md_all_viewers_gm', 'grade_hist', 'prep_certs', 'spl_tip_requests_x']) assert.equal(await g(k), true, k);
  for (const k of ['inv_count_F01_2026-12', 'inv_hist_F01', 'inv_unlock_x', 'menu_trend_cfg']) assert.equal(await g(k), false, k);
  assert.equal((await db.query(`select count(*)::int n from public.app_state where key='inv_unlock'`)).rows[0].n, 0, 'the unguarded row written before is removed');
  await db.exec(`insert into public.app_state(key, value) values ('inv_unlock', '{}')`);
  await db.exec(rd('supabase/migrations/20261227090000_inv_unlock_guard.sql'));
  assert.equal((await db.query(`select count(*)::int n from public.app_state where key='inv_unlock'`)).rows[0].n, 1, 'running it again keeps the guarded row');
  await db.exec(rd('db/inv-unlock-guard-rollback.sql'));
  assert.equal(await g('inv_unlock'), false); assert.equal(await g('cs_tab_cfg'), true);
  // 前提が無いと止まる（何も変えない）
  const db2 = new PGlite();
  await db2.exec(`create role anon; create role authenticated; create role service_role; create table public.app_state (key text primary key, value jsonb, updated_at timestamptz);`);
  await assert.rejects(db2.exec(rd('supabase/migrations/20261227090000_inv_unlock_guard.sql')), /STOP/);
});
