// v1247：PR #250 のルーティンのレビューの指摘を直したことの確かめ（関数 secure-state）。
// 本物の SQL（20261214090000 と 20261222090000 を PGlite に）と本物の handler。合成データだけ（本番には接続しない）。
//  P2-1：本人の下書きの点は、提出の前も後も評価する人（G3・GM・CEO）の記録（cs4_get の log）に出ない（版と項目の数だけ）。
//  P2-2（Moto さん 12/1「A」）：キャリア設定の保存で外れるグレード履歴の Q4 の記録（特例の理由・前の期間の評価つき）は、保存の前に cs_set_preview で見え、
//    保存すると replaced（置き換えた記録）に残る（区間には使わない）。キャリア設定から作った記録は残さない。入社の記録は開始日が同じなら残す。
//    1 人だけ写す（cs_set_migrate の emp）・確かめは本部（CEO・GM）だけ。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler, cs4LogOut, careerGhEntry, careerGhPlan, careerApplyItems } from '../supabase/functions/secure-state/handler.mjs';
import { CSQ4, CSQ4_MASTER } from '../supabase/functions/secure-state/csq4.gen.mjs';
import { createCsq4Db } from './perf/csq4-db.mjs';
import { makeWorld, URL0, ANON, SERVICE, JWT } from './lib/secure-state-world.mjs';

const ids = sys => CSQ4.csq4System(CSQ4_MASTER, sys).items.map(i => i.id);
const U = n => 'cccccccc-0000-0000-0000-00000000000' + n;
const E = (id, name, store, role, title, data = {}) => ({ id, name, store, role, title, status: '', data: { name, store, ...data } });
const EMPS = [
  E('E-CEO', 'Cal E', 'ALL', 'ceo', ''), E('E-GM', 'Gina M', 'OFFICE', 'gm', 'General Manager'),
  E('E-3', 'Kit Three', 'S1', 'sl', 'Kitchen Leader', { hireDate: '2024-04-01' }), E('E-2', 'Lea Two', 'S1', 'crew', 'Crew Leader', { hireDate: '2025-02-01' }),
];
const PIN = (emp, role, grade, stores = [], extra = {}) => ({ emp, role, grade, stores, am_stores: [], name: (EMPS.find(e => e.id === emp) || {}).name || '', confirmed: true, ...extra });

async function setup(opts = {}) {
  process.env.CS_SET_DB = '1';
  const dbp = await createCsq4Db();
  const W = makeWorld({
    emps: EMPS.map(e => ({ ...e, data: { ...e.data } })),
    mgr: { [U(1)]: { emp_id: 'E-GM', role: 'gm' }, [U(3)]: { emp_id: 'E-CEO', role: 'ceo' } },
    users: { gm: U(1), ceo: U(3) },
    wrPeople: [{ emp_id: 'E-3', name: 'Kit Three', role: 'staff', grade: 3, stores: ['S1'] }],
    pins: { tg3: PIN('E-3', 'staff', 3, ['S1']), tg2: PIN('E-2', 'staff', 2, ['S1'], { confirmed: false }) },
  });
  if (opts.gh) W.set('grade_hist', opts.gh);
  const db = await dbp;
  const base = W.fetch;
  W.fetch = async (u, opt = {}) => {
    const url = new URL(u), p = url.pathname;
    if (!/^\/rest\/v1\/(rpc\/)?(csq4|career)_/.test(p)) return base(u, opt);
    const h = Object.fromEntries(Object.entries(opt.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
    assert.equal(h.apikey, SERVICE, 'only with the server key');
    const r = await db.handle((opt.method || 'GET').toUpperCase(), url, opt.body || '');
    return new Response(r.body, { status: r.status, headers: r.headers });
  };
  const env = k => ({ SUPABASE_URL: URL0, SUPABASE_SERVICE_ROLE_KEY: SERVICE, SUPABASE_ANON_KEY: ANON }[k]);
  const handle = createHandler({ env, fetch: W.fetch, now: () => Date.UTC(2026, 11, 1, 20, 0, 0) });
  const call = async (body, hdr = {}) => {
    const r = await handle(new Request('https://fn.test/secure-state', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + ANON, ...hdr }, body: JSON.stringify(body) }));
    let j = null; try { j = await r.json(); } catch { j = null; }
    return { status: r.status, j };
  };
  const pin = (who, body) => call({ ...body, pin_session: 't' + who });
  const email = (who, body) => call(body, { authorization: 'Bearer ' + JWT(who) });
  const q = async (sql, params) => (await db.db.query(sql, params || [])).rows;
  return { W, call, pin, email, q };
}
const okj = (r, what) => { assert.equal(r.status, 200, what + ' ' + JSON.stringify(r.j)); assert.equal(r.j.error, undefined, what); return r.j; };

test('P2-1: the self draft scores stay out of the log that managers read (before and after the submission)', async () => {
  const T = await setup();
  okj(await T.email('gm', { action: 'cs_set_save', items: [
    { op: 'add', emp: 'E-3', starts: '2026-10-01', system: 'G', grade: 'G3', axis: 'Kitchen中心' },
    { op: 'add', emp: 'E-2', starts: '2026-10-01', system: 'G', grade: 'G2', axis: 'Kitchen中心' }] }), 'settings');
  const G = ids('G');
  const st = okj(await T.pin('g2', { action: 'cs4_self_start' }), 'start');
  okj(await T.pin('g2', { action: 'cs4_self_save', id: st.id, expect: 0, entries: {
    [G[0]]: { status: 'SCORED', score: 3, evidence: 'ひみつの下書きの文' }, [G[1]]: { status: 'UNASSIGNED', unassignedReason: '下書きの理由' } } }), 'draft');
  // DB の記録には点が残っている（直したのは読み出し）
  const raw = (await T.q("select detail from public.csq4_log where action = 'self_save'"))[0].detail;
  assert.equal(raw.items[G[0]], 3, 'the stored log keeps the change (read side is filtered)');
  const looks = log => {
    const s = log.filter(l => l.action === 'self_save');
    assert.ok(s.length >= 1, 'the self save is still listed');
    for (const l of s) {
      assert.deepEqual(Object.keys(l.detail).sort(), ['n', 'rev']);
      assert.equal(typeof l.detail.n, 'number');
    }
    const txt = JSON.stringify(log);
    for (const bad of ['ひみつの下書きの文', '下書きの理由', '"score"', '"items"']) assert.ok(!txt.includes(bad), 'no draft content: ' + bad);
    return s;
  };
  // 提出の前：G3（担当の管理者）・GM・CEO
  for (const [f, who] of [['pin', 'g3'], ['email', 'gm'], ['email', 'ceo']]) {
    const g = okj(await T[f](who, { action: 'cs4_get', emp: 'E-2' }), who + ' get');
    const s = looks(g.log);
    assert.deepEqual(s[0].detail, { rev: 1, n: 2 });
    assert.deepEqual(g.evals[0].self_entries, {}, 'the draft rows stay private too (v1246)');
  }
  // 全部入れて提出したあとも、下書きの途中の点は記録に出ない（提出した回答は self_entries で見える）
  const rest = Object.fromEntries(G.slice(2).map(id => [id, { status: 'SCORED', score: 1 }]));
  okj(await T.pin('g2', { action: 'cs4_self_save', id: st.id, expect: 1, entries: rest }), 'rest');
  okj(await T.pin('g2', { action: 'cs4_self_submit', id: st.id, expect: 2 }), 'submit');
  const g = okj(await T.pin('g3', { action: 'cs4_get', emp: 'E-2' }), 'after');
  const s = looks(g.log);
  assert.equal(s.length, 2);
  assert.deepEqual(s.map(l => l.detail.n).sort((a, b) => a - b), [2, G.length - 2].sort((a, b) => a - b));
  assert.equal(g.evals.find(x => x.id === st.id).self_entries[G[0]].evidence, 'ひみつの下書きの文', 'the submitted answer is visible as before');
  assert.ok(g.log.some(l => l.action === 'self_submit'));
});

test('P2-1: cs4LogOut leaves other log lines as they are', () => {
  const save = { id: 1, action: 'save', detail: { rev: 2, changes: { a: { before: null, after: { score: 1 } } } } };
  assert.equal(cs4LogOut(save), save);
  assert.equal(cs4LogOut(null), null);
  assert.deepEqual(cs4LogOut({ id: 2, action: 'self_save', detail: { rev: 3, items: { x: { score: 2 }, y: {} } } }).detail, { rev: 3, n: 2 });
  assert.deepEqual(cs4LogOut({ id: 3, action: 'self_save', detail: null }).detail, { rev: null, n: 0 });
  assert.deepEqual(cs4LogOut({ id: 4, action: 'self_save', detail: { rev: '1', items: [1, 2] } }).detail, { rev: null, n: 0 });
});

// P2-2 の合成データ：E-3 は Q3 に G2・Q4 の 11/14 に特例で G3（理由つき）・まだ写していない。E-2 は 11/01 入社（入社の記録）
const GH = () => ({
  'E-3': { recs: [{ id: 'g-a', d: '2025-06-30', g: 'G2', from: 'G1', start: false, src: 'promo' },
                  { id: 'g-q4', d: '2026-11-14', g: 'G3', from: 'G2', start: false, src: 'title', mode: 'special', reason: '店長代行のため', by: 'Gina M', prevEval: { g: 'G2', score: 71 } }], name: 'Kit Three', _at: 1 },
  'E-2': { recs: [{ id: 'h-2', d: '2026-11-01', g: 'G2', start: true, src: 'hire' }], name: 'Lea Two', _at: 1 },
});

test('P2-2: preview shows the Q4 records that would be replaced; saving keeps them in replaced (not in the timeline)', async () => {
  const T = await setup({ gh: GH() });
  const add = [{ op: 'add', emp: 'E-3', starts: '2026-12-01', system: 'G', grade: 'G3', axis: 'Kitchen中心' }];
  // 本部だけ
  for (const who of ['g3', 'g2']) assert.equal((await T.pin(who, { action: 'cs_set_preview', items: add })).status, 403, who);
  const pv = okj(await T.email('gm', { action: 'cs_set_preview', items: add }), 'preview');
  assert.equal(pv.people.length, 1);
  const p = pv.people[0];
  assert.equal(p.emp, 'E-3'); assert.equal(p.migrated, false); assert.equal(p.rows, 0);
  assert.deepEqual(p.gone.map(r => [r.id, r.d, r.g, r.mode, r.reason, r.prevEval]), [['g-q4', '2026-11-14', 'G3', 'special', '店長代行のため', true]]);
  assert.deepEqual(p.made.map(r => [r.d, r.g, r.from]), [['2026-11-30', 'G3', 'G2']]);
  // 確かめは書かない
  assert.equal(T.W.get('grade_hist')['E-3'].recs.length, 2);
  assert.equal((await T.q('select count(*)::int n from public.career_settings'))[0].n, 0);
  // 保存：外れた記録は replaced に（理由・評価・した人はそのまま）・区間はキャリア設定から
  const sv = okj(await T.email('gm', { action: 'cs_set_save', items: add }), 'save');
  assert.deepEqual(sv.gh.changed, ['E-3']);
  const e3 = T.W.get('grade_hist')['E-3'];
  assert.deepEqual(e3.recs.map(r => [r.d, r.g, r.src]), [['2025-06-30', 'G2', 'promo'], ['2026-11-30', 'G3', 'career']]);
  assert.equal(e3.replaced.length, 1);
  assert.equal(e3.replaced[0].id, 'g-q4'); assert.equal(e3.replaced[0].reason, '店長代行のため'); assert.equal(e3.replaced[0].prevEval.score, 71);
  assert.equal(e3.replaced[0].replacedBy, 'Gina M'); assert.ok(e3.replaced[0].replacedAt);
  // 次の変更：キャリア設定から作った記録は replaced に足さない（設定の記録から作り直せる）
  const row = (await T.q("select id, ver from public.career_settings where emp_id = 'E-3'"))[0];
  const ed = [{ op: 'edit', id: Number(row.id), expect: row.ver, starts: '2026-12-02', system: 'G', grade: 'G3', axis: 'Kitchen中心' }];
  assert.deepEqual(okj(await T.email('ceo', { action: 'cs_set_preview', items: ed }), 'preview 2').people, []);
  okj(await T.email('ceo', { action: 'cs_set_save', items: ed }), 'save 2');
  const e3b = T.W.get('grade_hist')['E-3'];
  assert.deepEqual(e3b.recs.map(r => [r.d, r.g]), [['2025-06-30', 'G2'], ['2026-12-01', 'G3']]);
  assert.equal(e3b.replaced.length, 1, 'only the record that could not be rebuilt');
});

test('P2-2: a hire record on the same start date stays; nothing to confirm', async () => {
  const T = await setup({ gh: GH() });
  const add = [{ op: 'add', emp: 'E-2', starts: '2026-11-01', system: 'G', grade: 'G2', axis: 'Kitchen中心' }];
  assert.deepEqual(okj(await T.email('gm', { action: 'cs_set_preview', items: add }), 'preview').people, []);
  okj(await T.email('gm', { action: 'cs_set_save', items: add }), 'save');
  const e2 = T.W.get('grade_hist')['E-2'];
  assert.deepEqual(e2.recs, GH()['E-2'].recs, 'the hire record is kept as it is');
  assert.equal(e2.replaced, undefined);
});

test('P2-2: copy one person first, then the records become periods and nothing is replaced', async () => {
  const T = await setup({ gh: GH() });
  assert.equal((await T.email('gm', { action: 'cs_set_migrate', emp: 'E-NONE' })).status, 404);
  assert.equal((await T.email('gm', { action: 'cs_set_migrate', emp: 7 })).status, 400);
  assert.equal((await T.pin('g3', { action: 'cs_set_migrate', emp: 'E-3' })).status, 403);
  const m = okj(await T.email('gm', { action: 'cs_set_migrate', emp: 'E-3' }), 'migrate one');
  assert.deepEqual(m.emps, ['E-3']);
  const rows = await T.q("select emp_id, starts::text s, ends::text e, grade from public.career_settings order by starts");
  assert.ok(rows.every(r => r.emp_id === 'E-3'), 'only that person');
  assert.deepEqual(rows.filter(r => r.s >= '2026-10-01').map(r => [r.s, r.e, r.grade]), [['2026-10-01', '2026-11-14', 'G2'], ['2026-11-15', null, 'G3']]);
  assert.equal((await T.q('select count(*)::int n from public.career_settings_migrated'))[0].n, 1);
  // 写したあとの確認（担当軸を入れる）では、記録は外れない
  const r3 = (await T.q("select id, ver, starts::text s from public.career_settings where emp_id = 'E-3' and grade = 'G3'"))[0];
  const ed = [{ op: 'edit', id: Number(r3.id), expect: r3.ver, starts: r3.s, system: 'G', grade: 'G3', axis: 'Kitchen中心' }];
  assert.deepEqual(okj(await T.email('gm', { action: 'cs_set_preview', items: ed }), 'preview').people, []);
  okj(await T.email('gm', { action: 'cs_set_save', items: ed }), 'save');
  const e3 = T.W.get('grade_hist')['E-3'];
  assert.ok(e3.recs.some(r => r.id === 'g-q4' && r.reason === '店長代行のため'), 'the special record stays in the timeline');
  assert.equal(e3.replaced, undefined);
});

test('P2-2: plan and apply (pure)', () => {
  const cur = GH()['E-3'];
  const P = careerGhPlan(cur, [{ id: 9, starts: '2026-10-01', grade: 'G2' }, { id: 10, starts: '2026-11-15', grade: 'G3' }], 'x', '2026-12-01T00:00:00Z');
  assert.deepEqual(P.gone, []); assert.deepEqual(P.made, []);
  const P2 = careerGhPlan(cur, [], 'x', 't');
  assert.deepEqual(P2.gone.map(r => r.id), ['g-q4'], 'removing every period also moves the Q4 record aside');
  const e = careerGhEntry({ ...cur, replaced: [{ id: 'g-q4', d: '2026-11-14', g: 'G3' }] }, [], '', 'x', 't');
  assert.equal(e.replaced.length, 1, 'no duplicate by id');
  const after = careerApplyItems([{ id: 1, emp_id: 'E', starts: '2026-10-01', ends: null, system: 'G', grade: 'G2' }, { id: 2, emp_id: 'E', starts: '2025-01-01', ends: '2026-09-30', system: 'G', grade: 'G1' }],
    [{ op: 'edit', id: 1, starts: '2026-10-01', ends: '2026-11-30', system: 'G', grade: 'G2' }, { op: 'add', emp: 'E', starts: '2026-12-01', system: 'G', grade: 'G3' }, { op: 'delete', id: 2 }, { op: 'check', id: 1 }]);
  assert.deepEqual(after.map(r => [r.id, r.starts, r.ends, r.grade]), [[1, '2026-10-01', '2026-11-30', 'G2'], ['new2', '2026-12-01', null, 'G3']]);
});
