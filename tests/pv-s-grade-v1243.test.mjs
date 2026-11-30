// v1243（UI案102 の 3 A・5 A・Moto さん 11/30「全部Aで」）：「画面の表示」の S の等級の列（so1〜so6・sc1〜sc6）。合成データだけ（本番には接続しない）。確かめること：
//  1. 中身の形（pvCheck）：S の列は中タブ（p:）とカード（c:）。G1 の大タブ（g1:）・知らない列（so7）は断る
//  2. pv_get の scol：評価表（csq4_assign）が S Office で役割が経理・事務Crew → soN・S Chef で Head Chef → scN。
//     役割が合わない・G・Prep・評価表が無い・表が無い（SQL の前）・読めない → null（今の列のまま）。期間はハワイの今日で始まっている期間
//  3. pv_full の sok:1 と sasg（S の列に当たる人だけ）・pv_save で S の列を書ける（本物の SQL・PGlite）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from './runtime/node_modules/@electric-sql/pglite/dist/index.js';
import { createHandler, pvCheck, pvSCol, PV_COLS, PV_S_COLS } from '../supabase/functions/secure-state/handler.mjs';
import { makeWorld, URL0, ANON, SERVICE, JWT } from './lib/secure-state-world.mjs';

const MIG = fs.readFileSync(new URL('../supabase/migrations/20261211090000_pv_doc.sql', import.meta.url), 'utf8');

test('pvCheck and pvSCol: S columns take screens and cards; the column follows the assignment and the role', () => {
  assert.deepEqual(PV_S_COLS, ['so1', 'so2', 'so3', 'so4', 'so5', 'so6', 'sc1', 'sc2', 'sc3', 'sc4', 'sc5', 'sc6']);
  for (const c of PV_S_COLS) assert.ok(PV_COLS.includes(c), c);
  const doc = { v: 1, cols: { so3: { 'p:budget': 's', 'c:times': 'h' }, sc1: { 'p:menu': 'h' } } };
  assert.deepEqual(pvCheck(doc), { ...doc, off: false, people: {}, only: {} });
  assert.equal(pvCheck({ v: 1, cols: { so3: { 'g1:g_tip': 'h' } } }), null, 'no G1 groups');
  assert.equal(pvCheck({ v: 1, cols: { so7: { 'p:budget': 's' } } }), null, 'unknown column');
  assert.equal(pvCheck({ v: 1, cols: { so3: { 'p:ar_settings': 's' } } }), null, 'fixed screens stay out');
  assert.equal(pvSCol('office_crew', 'S_OFFICE', 'S3'), 'so3');
  assert.equal(pvSCol('office', 'S_OFFICE', 'S6'), 'so6');
  assert.equal(pvSCol('chef', 'S_CHEF', 'S2'), 'sc2');
  assert.equal(pvSCol('chef', 'S_OFFICE', 'S3'), null, 'a Head Chef with an S Office sheet keeps the chef column');
  assert.equal(pvSCol('crew', 'S_CHEF', 'S1'), null, 'a store crew with an S Chef sheet keeps their column');
  assert.equal(pvSCol('office_crew', 'G', 'G2'), null);
  assert.equal(pvSCol('office_crew', 'PREP', null), null);
  assert.equal(pvSCol('office_crew', 'S_OFFICE', 'G3'), null);
});

const EMPS = [
  { id: 'E-GM', name: 'Gina M', store: 'HQ', role: 'gm', title: 'General Manager' },
  { id: 'E-OC', name: 'Oscar', store: 'OFFICE', role: 'office_crew', title: 'Office Crew' },
  { id: 'E-AL', name: 'Ada Lead', store: 'OFFICE', role: 'office', title: 'Accounting Leader' },
  { id: 'E-HC', name: 'Hal Head', store: 'S1', role: 'chef', title: 'Head Chef' },
  { id: 'E-1', name: 'Kai One', store: 'S1', role: 'crew', title: 'Crew' },
];
const U1 = 'bbbbbbbb-0000-0000-0000-000000000001';
const ME = {
  oc: { emp: 'E-OC', role: 'office_crew', grade: 1, stores: [], am_stores: [], name: 'Oscar', confirmed: true },
  hc: { emp: 'E-HC', role: 'chef', grade: 4, stores: ['S1'], am_stores: [], name: 'Hal Head', confirmed: true },
  c1: { emp: 'E-1', role: 'staff', grade: 1, stores: ['S1'], am_stores: [], name: 'Kai One', confirmed: true },
};
async function setup(o = {}) {
  const db = new PGlite();
  await db.exec(`create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;`);
  await db.exec(MIG);
  const W = makeWorld({ emps: EMPS.map(e => ({ ...e })), mgr: { [U1]: { role: 'gm', emp_id: 'E-GM' } }, users: { gm: U1 }, wrPeople: [],
    pins: Object.fromEntries(Object.entries(ME).map(([k, v]) => ['t' + k, v])) });
  const base = W.fetch;
  const J = (v, s = 200) => new Response(JSON.stringify(v), { status: s, headers: { 'content-type': 'application/json' } });
  const asg = o.asg || [];
  const periods = o.periods || [{ period: '2026-Q4', starts: '2026-10-01' }];
  const seen = [];
  W.fetch = async (u, opt = {}) => {
    const url = new URL(u), p = url.pathname, q = url.searchParams;
    if (p === '/rest/v1/csq4_periods' || p === '/rest/v1/csq4_assign') {
      seen.push(p + '?' + url.search);
      if (o.noCsq4) return J({ code: 'PGRST205' }, 404);
      if (o.csq4Fail) return J({ message: 'boom' }, 500);
      if (p === '/rest/v1/csq4_periods') {
        const d = String(q.get('starts') || '').replace(/^lte\./, '');
        return J(periods.filter(x => x.starts <= d).sort((a, b) => b.starts.localeCompare(a.starts)).slice(0, 1).map(x => ({ period: x.period })));
      }
      const per = String(q.get('period') || '').replace(/^eq\./, ''), emp = q.get('emp_id');
      let r = asg.filter(x => x.period === per);
      if (emp) r = r.filter(x => x.emp_id === emp.replace(/^eq\./, ''));
      if (q.get('system')) r = r.filter(x => ['S_OFFICE', 'S_CHEF'].includes(x.system));
      return J(r.map(x => ({ emp_id: x.emp_id, system: x.system, grade: x.grade })));
    }
    if (p === '/rest/v1/employees' && String(q.get('select') || '') === 'id,role') {
      const ids = String(q.get('id') || '').replace(/^in\.\(|\)$/g, '').split(',').map(s => s.replace(/"/g, ''));
      return J(EMPS.filter(e => ids.includes(e.id)).map(e => ({ id: e.id, role: e.role })));
    }
    if (!p.startsWith('/rest/v1/pv_') && p !== '/rest/v1/rpc/pv_save') return base(u, opt);
    if (p === '/rest/v1/rpc/pv_save') {
      const b = JSON.parse(opt.body);
      await db.exec('set role service_role');
      try {
        const r = await db.query('select public.pv_save($1::jsonb, $2, $3, $4::jsonb, $5, $6, $7) r', [JSON.stringify(b.p_doc), b.p_expect, b.p_reason, JSON.stringify(b.p_summary), b.p_by_emp, b.p_by_name, b.p_by_role]);
        return J(r.rows[0].r);
      } finally { await db.exec('reset role'); }
    }
    if (p === '/rest/v1/pv_doc') {
      const r = await db.query('select doc, ver, updated_at, by_name, by_role from public.pv_doc where id = 1');
      return J(r.rows.map(x => ({ ...x, updated_at: new Date(x.updated_at).toISOString() })));
    }
    throw new Error('unexpected ' + u);
  };
  const env = k => ({ SUPABASE_URL: URL0, SUPABASE_SERVICE_ROLE_KEY: SERVICE, SUPABASE_ANON_KEY: ANON }[k]);
  const now = o.now || (() => Date.UTC(2026, 10, 30, 20, 0, 0));
  const handle = createHandler({ env, fetch: W.fetch, now });
  const call = async (body, hdr = {}) => {
    const r = await handle(new Request('https://fn.test/secure-state', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + ANON, ...hdr }, body: JSON.stringify(body) }));
    let j = null; try { j = await r.json(); } catch { j = null; }
    return { status: r.status, j };
  };
  return { db, seen, pin: (who, body) => call({ ...body, pin_session: 't' + who }), email: body => call(body, { authorization: 'Bearer ' + JWT('gm') }) };
}
const ASG = [
  { emp_id: 'E-OC', period: '2026-Q4', system: 'S_OFFICE', grade: 'S3' },
  { emp_id: 'E-AL', period: '2026-Q4', system: 'S_OFFICE', grade: 'S5' },
  { emp_id: 'E-HC', period: '2026-Q4', system: 'S_CHEF', grade: 'S4' },
  { emp_id: 'E-1', period: '2026-Q4', system: 'S_CHEF', grade: 'S1' },   // 店の Crew（役割が Head Chef でない）→ S の列にならない
];
const DOC = { v: 1, cols: { acct: { 'p:budget': 's' }, so3: { 'p:dashboard': 's', 'p:budget': 's' }, sc4: { 'p:monthly': 's' } } };

test('pv_get: scol from the Career Score sheet and the role; pv_full: sok and the S people; pv_save writes S columns', async () => {
  const S = await setup({ asg: ASG });
  const f0 = await S.email({ action: 'pv_full' });
  assert.equal(f0.status, 200); assert.equal(f0.j.sok, 1);
  assert.deepEqual(f0.j.sasg, { 'E-OC': 'so3', 'E-AL': 'so5', 'E-HC': 'sc4' }, 'the store crew with an S Chef sheet is not an S column');
  const s1 = await S.email({ action: 'pv_save', doc: DOC, expect: 0, reason: 'S の列' });
  assert.equal(s1.status, 200, JSON.stringify(s1.j));
  const oc = await S.pin('oc', { action: 'pv_get' });
  assert.equal(oc.status, 200); assert.equal(oc.j.sfn, 1);
  assert.equal(oc.j.pv.scol, 'so3'); assert.deepEqual(oc.j.pv.cols.so3, DOC.cols.so3);
  assert.equal((await S.pin('hc', { action: 'pv_get' })).j.pv.scol, 'sc4');
  assert.equal((await S.pin('c1', { action: 'pv_get' })).j.pv.scol, null, 'a crew keeps the G1 column');
  assert.ok(S.seen.some(x => x.includes('2026-Q4')), 'reads the current period');
});

test('pv_get: no sheet, before the period, tables missing or failing → scol null and the answer still works', async () => {
  const A = await setup({ asg: [] });
  await A.email({ action: 'pv_save', doc: DOC, expect: 0, reason: 'x' });
  assert.equal((await A.pin('oc', { action: 'pv_get' })).j.pv.scol, null);
  const B = await setup({ asg: ASG, now: () => Date.UTC(2026, 8, 30, 20, 0, 0) });   // 2026-09-30：2026 Q4 はまだ
  await B.email({ action: 'pv_save', doc: DOC, expect: 0, reason: 'x' });
  assert.equal((await B.pin('oc', { action: 'pv_get' })).j.pv.scol, null);
  for (const o of [{ noCsq4: true }, { csq4Fail: true }]) {
    const C = await setup({ asg: ASG, ...o });
    await C.email({ action: 'pv_save', doc: DOC, expect: 0, reason: 'x' });
    const g = await C.pin('oc', { action: 'pv_get' });
    assert.equal(g.status, 200); assert.equal(g.j.pv.scol, null);
    const f = await C.email({ action: 'pv_full' });
    assert.equal(f.status, 200); assert.deepEqual(f.j.sasg, {});
  }
});
