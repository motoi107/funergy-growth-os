// v1269（UI案117）：関数 secure-state の会計 PL の頼み（pl_year・pl_put・pl_confirm・pl_plan_put）。本物の handler を合成のクラウド（tests/lib/secure-state-world.mjs）で、
// pl_* の SQL は PGlite（20270103090000_pl_vault＋直し 20270104090000）で動かす。CEO・GM だけ・だれは関数が付ける・SQL が無いときは not_installed・答えに plfn:1・plfn2:1。
// 確定・暫定は画面が読んだ版（mver・cver）と照らし、古ければ 409 conflict（ids に店|月）・何も書かない。合成データだけ。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler } from '../supabase/functions/secure-state/handler.mjs';
import { makeWorld, URL0, ANON, SERVICE, JWT } from './lib/secure-state-world.mjs';
import { plWorld, rec } from './pl-vault-world-v1269.mjs';

const EMPS = [
  { id: 'E-GM', name: 'Gina M', store: 'HQ', role: 'gm', title: 'General Manager' },
  { id: 'E-CEO', name: 'Cal E', store: 'HQ', role: 'ceo', title: '' },
  { id: 'E-OF', name: 'Ofelia', store: 'HQ', role: 'office', title: 'Accountant' },
  { id: 'E-AM', name: 'Amy Area', store: 'S1', role: 'am', title: 'Area Manager' },
];
const U = n => 'aaaaaaaa-0000-0000-0000-00000000000' + n;
const MGR = { [U(1)]: { role: 'gm', emp_id: 'E-GM' }, [U(5)]: { role: 'ceo', emp_id: 'E-CEO' }, [U(2)]: { role: 'office', emp_id: 'E-OF' } };
const USERS = { gm: U(1), ceo: U(5), of: U(2) };
const ME = {
  gm: { emp: 'E-GM', role: 'gm', grade: 6, stores: [], am_stores: [], name: 'Gina M' },
  ceo: { emp: 'E-CEO', role: 'ceo', grade: 7, stores: [], am_stores: [], name: 'Cal E' },
  of: { emp: 'E-OF', role: 'office', grade: 4, stores: [], am_stores: [], name: 'Ofelia' },
  am: { emp: 'E-AM', role: 'am', grade: 5, stores: ['S1'], am_stores: ['S1'], name: 'Amy Area', confirmed: true },
};
async function setup({ sql = true } = {}) {
  const P = sql ? await plWorld() : null;
  const W = makeWorld({ emps: EMPS.map(e => ({ ...e })), mgr: MGR, users: USERS, wrPeople: [], stores: [{ id: 'S1', name: 'Store A' }],
    pins: Object.fromEntries(Object.entries(ME).map(([k, v]) => ['t' + k, v])) });
  const calls = [];
  const base = W.fetch;
  // PostgREST の rpc の代わり：名前つきの引数で service_role として呼ぶ（SQL が無いときは本物と同じ 404）
  W.fetch = async (u, opt = {}) => {
    const p = new URL(u).pathname;
    const m = /^\/rest\/v1\/rpc\/(pl_[a-z_]+)$/.exec(p);
    if (!m) return base(u, opt);
    const h = Object.fromEntries(Object.entries(opt.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
    assert.equal(h.authorization, 'Bearer ' + SERVICE, 'the server key');
    const args = JSON.parse(opt.body);
    calls.push([m[1], args]);
    if (!P) return new Response(JSON.stringify({ code: 'PGRST202', message: 'Could not find the function' }), { status: 404 });
    const names = Object.keys(args);
    const params = names.map(k => (args[k] !== null && typeof args[k] === 'object') ? JSON.stringify(args[k]) : args[k]);
    const sqlArgs = names.map((k, i) => `${k} => $${i + 1}` + ((args[k] !== null && typeof args[k] === 'object') ? '::jsonb' : (typeof args[k] === 'number' ? '::integer' : '::text'))).join(', ');
    try {
      const r = await P.call(`select public.${m[1]}(${sqlArgs}) r`, params);
      return new Response(JSON.stringify(r), { status: 200, headers: { 'content-type': 'application/json' } });
    } catch (e) {
      return new Response(JSON.stringify({ code: e.code, message: e.message }), { status: e.code === '22023' ? 400 : 500 });
    }
  };
  const env = k => ({ SUPABASE_URL: URL0, SUPABASE_SERVICE_ROLE_KEY: SERVICE, SUPABASE_ANON_KEY: ANON }[k]);
  const handle = createHandler({ env, fetch: W.fetch, now: () => Date.UTC(2026, 11, 16, 12) });
  const call = async (body, hdr = {}) => {
    const r = await handle(new Request('https://fn.test/secure-state', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + ANON, ...hdr }, body: JSON.stringify(body) }));
    let j = null; try { j = await r.json(); } catch { j = null; }
    return { status: r.status, j };
  };
  return { P, W, call, calls, pin: who => ({ pin_session: 't' + who }), email: who => ({ authorization: 'Bearer ' + JWT(who) }) };
}
const ROWS = [{ store: 'S1', ym: '2026-01', prov: false, rec: rec(1000000) }, { store: 'S1+S9', ym: '2026-01', prov: false, rec: rec(500000) }];

test('GM (email or PIN) and CEO can save and read; the server writes who; the answer has plfn:1', async () => {
  const S = await setup();
  const r = await S.call({ action: 'pl_put', rows: ROWS, file: 'PL Jan.xlsx', sha: 'b'.repeat(64), by: 'Someone', role: 'crew' }, S.email('gm'));
  assert.equal(r.status, 200); assert.equal(r.j.plfn, 1); assert.equal(r.j.plfn2, 1); assert.equal(r.j.ok, true);
  assert.deepEqual(r.j.counts, { new: 2, same: 0, kept: 0, stale: 0, p2f: 0, finChg: 0, provChg: 0 });
  const y = await S.call({ action: 'pl_year', year: 2026, ...S.pin('ceo') });
  assert.equal(y.status, 200); assert.equal(y.j.months.length, 2);
  assert.equal(y.j.months[0].by, 'Gina M'); assert.equal(y.j.months[0].role, 'gm', 'who comes from the login, not from the request');
  assert.equal(y.j.imports[0].file, 'PL Jan.xlsx');
  const c = await S.call({ action: 'pl_confirm', items: [{ store: 'S1', ym: '2026-01', final: true, mver: 1, cver: 0, note: 'ok' }], reason: '1〜11 月を確定', ...S.pin('gm') });
  assert.equal(c.status, 200); assert.equal(c.j.rows[0].final, true); assert.equal(c.j.rows[0].cver, 1);
  assert.deepEqual(S.calls.find(x => x[0] === 'pl_confirm')[1].p_items, [{ store: 'S1', ym: '2026-01', final: true, mver: 1, cver: 0, note: 'ok' }], 'the versions reach SQL');
  const p = await S.call({ action: 'pl_plan_put', year: 2026, data: { until: '2026-06', stores: { S1: { kgi: Array(12).fill(100.5), annual: 1206 } } }, file: 'plan.xlsx' }, S.email('ceo'));
  assert.equal(p.status, 200); assert.equal(p.j.ver, 1);
  assert.equal((await S.call({ action: 'pl_year', year: 2026 }, S.email('gm'))).j.plan.data.stores.S1.kgi[0], 100.5);
});

test('accounting, AM, the public key and a device claiming gm cannot read or write; nothing reaches the database', async () => {
  const S = await setup();
  for (const [who, how] of [['of', 'email'], ['of', 'pin'], ['am', 'pin']]) {
    for (const body of [{ action: 'pl_year', year: 2026 }, { action: 'pl_put', rows: ROWS }, { action: 'pl_confirm', items: [{ store: 'S1', ym: '2026-01', final: true, mver: 1, cver: 0 }] },
      { action: 'pl_plan_put', year: 2026, data: { stores: { S1: {} } } }]) {
      const r = await S.call({ ...body, ...(how === 'pin' ? S.pin(who) : {}) }, how === 'email' ? S.email(who) : {});
      assert.equal(r.status, 403, who + ' ' + how + ' ' + body.action); assert.equal(r.j.error, 'forbidden');
    }
  }
  assert.equal((await S.call({ action: 'pl_year', year: 2026 })).status, 401, 'public key alone');
  assert.equal((await S.call({ action: 'pl_year', year: 2026, role: 'gm', ...S.pin('am') })).status, 403, 'the device cannot claim gm');
  assert.equal(S.calls.length, 0);
});

test('bad requests are refused before the database (400); bad shapes found by SQL also 400 and write nothing', async () => {
  const S = await setup();
  for (const body of [{ action: 'pl_year', year: '2026' }, { action: 'pl_year', year: 2019 }, { action: 'pl_put', rows: [] }, { action: 'pl_put', rows: [{ store: 'S 1', ym: '2026-01', prov: false, rec: {} }] },
    { action: 'pl_put', rows: ROWS, sha: 'xyz' }, { action: 'pl_put', rows: ROWS, file: 'x'.repeat(201) }, { action: 'pl_put', rows: [{ ...ROWS[0], prov: 'no' }] },
    { action: 'pl_confirm', items: [{ store: 'S1', ym: '2026-01', final: 1, mver: 1, cver: 0 }] }, { action: 'pl_confirm', items: [{ store: 'S1', ym: '2026-01', final: true, mver: 1, cver: 0 }], reason: 'x'.repeat(301) },
    { action: 'pl_confirm', items: [{ store: 'S1', ym: '2026-01', final: true }] }, { action: 'pl_confirm', items: [{ store: 'S1', ym: '2026-01', final: true, mver: 0, cver: 0 }] },
    { action: 'pl_confirm', items: [{ store: 'S1', ym: '2026-01', final: true, mver: '1', cver: 0 }] }, { action: 'pl_confirm', items: [{ store: 'S1', ym: '2026-01', final: true, mver: 1, cver: -1 }] },
    { action: 'pl_put', rows: [{ ...ROWS[0], base: -1 }] }, { action: 'pl_put', rows: [{ ...ROWS[0], base: '0' }] }, { action: 'pl_put', rows: [{ ...ROWS[0], base: 1.5 }] },
    { action: 'pl_plan_put', year: 2026, data: [] }, { action: 'pl_plan_put', year: 2026, data: { stores: [] } }]) {
    const r = await S.call(body, S.email('gm'));
    assert.equal(r.status, 400, JSON.stringify(body).slice(0, 80)); assert.equal(r.j.error, 'bad_value');
  }
  assert.equal(S.calls.length, 0, 'none of these reached the database');
  const r = await S.call({ action: 'pl_put', rows: [{ store: 'S1', ym: '2026-01', prov: false, rec: { c: { sales: 'x' } } }] }, S.email('gm'));
  assert.equal(r.status, 400); assert.equal(r.j.error, 'bad_value');
  const r2 = await S.call({ action: 'pl_put', rows: [ROWS[0], { store: 'S2', ym: '2026-01', prov: false, rec: {} }] }, S.email('gm'));
  assert.equal(r2.status, 400, 'Codex P1-2: a row without sales is refused (and the good row is not written either)');
  assert.equal((await S.P.q('select count(*)::int n from pl_months'))[0].n, 0);
});

test('Codex P1-1 through the function: a stale confirmation is 409 conflict with the store|month, and nothing is written; base rows come back stale', async () => {
  const S = await setup();
  await S.call({ action: 'pl_put', rows: [{ store: 'S1', ym: '2026-11', prov: true, rec: rec(100) }] }, S.email('gm'));
  await S.call({ action: 'pl_put', rows: [{ store: 'S1', ym: '2026-11', prov: true, rec: rec(200) }] }, S.email('ceo'));
  const c = await S.call({ action: 'pl_confirm', items: [{ store: 'S1', ym: '2026-11', final: true, mver: 1, cver: 0 }] }, S.email('gm'));
  assert.equal(c.status, 409); assert.equal(c.j.error, 'conflict'); assert.deepEqual(c.j.ids, ['S1|2026-11']); assert.equal(c.j.plfn2, 1);
  assert.equal((await S.P.q('select count(*)::int n from pl_confirms'))[0].n, 0);
  const ok = await S.call({ action: 'pl_confirm', items: [{ store: 'S1', ym: '2026-11', final: true, mver: 2, cver: 0 }] }, S.email('gm'));
  assert.equal(ok.status, 200);
  const up = await S.call({ action: 'pl_put', rows: [{ store: 'S1', ym: '2026-11', prov: false, rec: rec(100), base: 0 }] }, S.email('gm'));
  assert.equal(up.status, 200); assert.deepEqual(up.j.rows, [{ store: 'S1', ym: '2026-11', kind: 'stale' }]);
  assert.equal(S.calls.filter(x => x[0] === 'pl_put').pop()[1].p_rows[0].base, 0, 'base reaches SQL');
});

test('before the SQL is installed: not_installed (503) and the app keeps the PL on the device as today', async () => {
  const S = await setup({ sql: false });
  const r = await S.call({ action: 'pl_year', year: 2026 }, S.email('gm'));
  assert.equal(r.status, 503); assert.equal(r.j.error, 'not_installed'); assert.equal(r.j.plfn, 1);
});
