// v1246：2026 Q4 の正式フロー（本人評価 → 担当管理者 → GM か CEO の 1 人が承認）とキャリア設定（本部＝CEO・GM 専用）。
// 本物の SQL（20261214090000 と 20261222090000 を PGlite に）と本物の handler（関数 secure-state）。合成データだけ（本番には接続しない）。
// 確かめること（依頼 12/1 と追補 12/1 09:01 の完了確認）：
//  1. キャリア設定：CEO・GM だけが読み書き（AM・G4・S3・経理・事務Crew・本人は一覧・1 人・保存・写しのどれも 403）。重なる期間は断る・未来の日付・終了日なし・
//     直す（版の確かめ）・消す・変えた人と前後の記録・保存のあと Q4 の評価表（csq4_assign）を合わせる（評価中で違う人は変えない＝busy）・
//     グレード履歴は Q4 から効く記録だけ作り直す（Q3 以前の記録はそのまま）・今の記録から写す（2 回目は 0 件・開始日の分からない人だけ確認の印）
//  2. 本人評価：本人だけが始める・保存・提出（ほかの人の行は not_found）。全項目そろわないと提出できない（入っていない項目を返す）。提出のあとは直せない。
//     G1・Prep は本人評価が無い（not_target）。管理者の「承認を依頼」と承認は本人の提出のあとだけ（self_missing）。本人の回答は提出のあとだけ管理者に見える。
//     GM 単独・CEO 単独の承認・同時に押しても確定は 1 回・本人へ／管理者への差し戻しと再提出・すでに承認待ちだった行は本人の提出で管理者に戻る・
//     確定済みの行は変えない
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler, careerMigrateRows, careerGhEntry, careerCleanItem } from '../supabase/functions/secure-state/handler.mjs';
import { CSQ4, CSQ4_MASTER } from '../supabase/functions/secure-state/csq4.gen.mjs';
import { createCsq4Db } from './perf/csq4-db.mjs';
import { makeWorld, URL0, ANON, SERVICE, JWT } from './lib/secure-state-world.mjs';

const ids = sys => CSQ4.csq4System(CSQ4_MASTER, sys).items.map(i => i.id);
const all = (sys, score) => Object.fromEntries(ids(sys).map(id => [id, { status: 'SCORED', score }]));
const U = n => 'cccccccc-0000-0000-0000-00000000000' + n;
const E = (id, name, store, role, title, status = '', data = {}) => ({ id, name, store, role, title, status, data: { name, store, ...data } });
const EMPS = [
  E('E-CEO', 'Cal E', 'ALL', 'ceo', ''), E('E-GM', 'Gina M', 'OFFICE', 'gm', 'General Manager'), E('E-AM', 'Amy Area', 'S1', 'am', 'Area Manager'),
  E('E-4', 'Leo Four', 'S1', 'g4', 'Store Manager'), E('E-3', 'Kit Three', 'S1', 'sl', 'Kitchen Leader', '', { hireDate: '2024-04-01' }),
  E('E-2', 'Lea Two', 'S1', 'crew', 'Crew Leader', '', { hireDate: '2025-02-01' }), E('E-2B', 'Bo Two', 'S1', 'crew', 'Crew Leader'),
  E('E-1', 'Kai One', 'S1', 'crew', 'Crew'), E('E-P', 'Pat Prep', 'S1', 'crew', 'Prep'), E('E-CH', 'Chef Hana', 'S1', 'chef', 'Head Chef'),
  E('E-OF', 'Ofelia', 'ALL', 'office', 'Accountant'), E('E-OC', 'Oscar Crew', 'ALL', 'office_crew', 'Office Crew'),
];
const PIN = (emp, role, grade, stores = [], extra = {}) => ({ emp, role, grade, stores, am_stores: [], name: (EMPS.find(e => e.id === emp) || {}).name || '', confirmed: true, ...extra });

async function setup() {
  process.env.CS_SET_DB = '1';
  const dbp = await createCsq4Db();
  const W = makeWorld({
    emps: EMPS.map(e => ({ ...e, data: { ...e.data } })),
    mgr: { [U(1)]: { emp_id: 'E-GM', role: 'gm' }, [U(2)]: { emp_id: 'E-OF', role: 'office' }, [U(3)]: { emp_id: 'E-CEO', role: 'ceo' }, [U(5)]: { emp_id: 'E-OC', role: 'office_crew' } },
    users: { gm: U(1), of: U(2), ceo: U(3), oc: U(5) },
    wrPeople: [{ emp_id: 'E-AM', name: 'Amy Area', role: 'am', grade: 5, stores: ['S1'], am_stores: ['S1'] },
               { emp_id: 'E-3', name: 'Kit Three', role: 'staff', grade: 3, stores: ['S1'] },
               { emp_id: 'E-4', name: 'Leo Four', role: 'staff', grade: 4, stores: ['S1'] },
               { emp_id: 'E-CH', name: 'Chef Hana', role: 'staff', grade: 4, stores: ['S1'], chef: true }],
    pins: { tceo: PIN('E-CEO', 'ceo', 7), tgm: PIN('E-GM', 'gm', 6), tam: PIN('E-AM', 'am', 5, ['S1'], { am_stores: ['S1'] }), tg4: PIN('E-4', 'staff', 4, ['S1']),
            tg3: PIN('E-3', 'staff', 3, ['S1']), tg2: PIN('E-2', 'staff', 2, ['S1'], { confirmed: false }), tg2b: PIN('E-2B', 'staff', 2, ['S1'], { confirmed: false }),
            tg1: PIN('E-1', 'staff', 1, ['S1'], { confirmed: false }), tp: PIN('E-P', 'staff', 1, ['S1'], { confirmed: false }), tch: PIN('E-CH', 'staff', 4, ['S1']) },
  });
  // 前の制度のグレード履歴（Q3 以前の記録・入社の記録・Q4 の中の昇格）
  W.set('grade_hist', {
    'E-3': { recs: [{ id: 'g-a', d: '2025-06-30', g: 'G3', from: 'G2', start: false, src: 'promo', mode: 'special', reason: 'Q3 の特例' }], name: 'Kit Three', _at: 1 },
    'E-2': { recs: [{ id: 'g-b', d: '2025-02-01', g: 'G2', start: true, src: 'hire' }], name: 'Lea Two', _at: 1 },
  });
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
const fail = (r, status, error, what) => { assert.equal(r.status, status, what + ' ' + JSON.stringify(r.j)); if (error) assert.equal(r.j.error, error, what); return r.j; };

test('career settings: only the CEO and GM read and write; overlaps refused; future dates; edits with versions; the log; Q4 form follows', async () => {
  const T = await setup();
  // 本部だけ（AM・G4・G3・Head Chef・経理・事務Crew・本人は一覧も 1 人も保存も写しもできない）
  for (const [who, f] of [['am', 'pin'], ['g4', 'pin'], ['g3', 'pin'], ['ch', 'pin'], ['g2', 'pin'], ['of', 'email'], ['oc', 'email']]) {
    for (const body of [{ action: 'cs_set_list' }, { action: 'cs_set_get', emp: 'E-2' }, { action: 'cs_set_migrate' },
                        { action: 'cs_set_save', items: [{ op: 'add', emp: 'E-2', starts: '2026-10-01', system: 'G', grade: 'G2', axis: 'Kitchen中心' }] }]) {
      fail(await T[f](who, body), 403, 'forbidden', who + ' ' + body.action);
    }
  }
  assert.equal((await T.q('select count(*)::int n from public.career_settings'))[0].n, 0, 'nothing written by refused calls');
  // GM：期中の変更（11/15 まで G2 Kitchen中心・11/16 から G3 両部門育成）
  const s1 = okj(await T.email('gm', { action: 'cs_set_save', reason: '昇格', items: [
    { op: 'add', emp: 'E-2', starts: '2026-10-01', ends: '2026-11-15', system: 'G', grade: 'G2', axis: 'Kitchen中心' },
    { op: 'add', emp: 'E-2', starts: '2026-11-16', system: 'G', grade: 'G3', axis: '両部門育成' }] }), 'gm save');
  assert.deepEqual(s1.emps, ['E-2']);
  assert.equal(s1.sync['2026-Q4'][0].state, 'set', 'the Q4 form follows the setting on the last day');
  assert.deepEqual((await T.q("select system, grade, type from public.csq4_assign where emp_id = 'E-2'"))[0], { system: 'G', grade: 'G3', type: '両部門育成' });
  // グレード履歴：Q3 以前の記録はそのまま・11/16 からの G3 は 11/15 の確定の記録
  const gh = T.W.get('grade_hist');
  assert.deepEqual(gh['E-3'].recs[0].mode, 'special', 'other people are not touched');
  assert.equal(gh['E-2'].recs.length, 2);
  assert.deepEqual(gh['E-2'].recs[0], { id: 'g-b', d: '2025-02-01', g: 'G2', start: true, src: 'hire' }, 'the old record stays as it was');
  assert.equal(gh['E-2'].recs[1].d, '2026-11-15'); assert.equal(gh['E-2'].recs[1].g, 'G3'); assert.equal(gh['E-2'].recs[1].src, 'career');
  // 重なる期間は断る（何も変えない）
  const ov = fail(await T.email('gm', { action: 'cs_set_save', items: [{ op: 'add', emp: 'E-2', starts: '2026-11-10', ends: '2026-11-20', system: 'G', grade: 'G2', axis: 'Server中心' }] }), 409, 'overlap', 'overlap');
  assert.ok(Array.isArray(ov.overlap) && ov.overlap.length >= 1);
  assert.equal((await T.q("select count(*)::int n from public.career_settings where emp_id = 'E-2'"))[0].n, 2);
  // 形の誤り（G の担当軸は Grade ごと・S と Prep に担当軸は無い・終わりが始まりより前）
  for (const it of [{ op: 'add', emp: 'E-2B', starts: '2026-10-01', system: 'G', grade: 'G2', axis: '店長' }, { op: 'add', emp: 'E-2B', starts: '2026-10-01', system: 'S_CHEF', grade: 'S2', axis: 'Kitchen中心' },
                    { op: 'add', emp: 'E-2B', starts: '2026-10-05', ends: '2026-10-01', system: 'G', grade: 'G2', axis: 'Kitchen中心' }, { op: 'add', emp: 'E-2B', starts: '2026-10-01', system: 'PREP', grade: 'G1' }])
    fail(await T.email('gm', { action: 'cs_set_save', items: [it] }), 400, 'bad_value', JSON.stringify(it));
  // CEO：未来の日付・終了日なし・S Chef・S Office・Prep
  okj(await T.email('ceo', { action: 'cs_set_save', items: [
    { op: 'add', emp: 'E-CH', starts: '2026-10-01', system: 'S_CHEF', grade: 'S2' },
    { op: 'add', emp: 'E-OC', starts: '2026-10-01', system: 'S_OFFICE', grade: 'S2' },
    { op: 'add', emp: 'E-P', starts: '2026-10-01', system: 'PREP', grade: 'P3' },
    { op: 'add', emp: 'E-1', starts: '2026-10-01', ends: '2027-01-14', system: 'G', grade: 'G1', axis: 'Server中心' },
    { op: 'add', emp: 'E-1', starts: '2027-01-15', system: 'G', grade: 'G2', axis: 'Server中心' }] }), 'ceo save');
  const asg = Object.fromEntries((await T.q('select emp_id, system, grade, type from public.csq4_assign')).map(r => [r.emp_id, r]));
  assert.deepEqual(asg['E-CH'], { emp_id: 'E-CH', system: 'S_CHEF', grade: 'S2', type: null });
  assert.deepEqual(asg['E-OC'], { emp_id: 'E-OC', system: 'S_OFFICE', grade: 'S2', type: null });
  assert.deepEqual(asg['E-P'], { emp_id: 'E-P', system: 'PREP', grade: null, type: null });
  assert.deepEqual(asg['E-1'], { emp_id: 'E-1', system: 'G', grade: 'G1', type: 'Server中心' }, 'a change in January is not the Q4 form');
  // 一覧・1 人（記録：だれが・いつ・前と後）
  const L = okj(await T.email('gm', { action: 'cs_set_list' }), 'list');
  assert.ok(L.people.some(p => p.id === 'E-2B') && !L.rows.some(r => r.emp_id === 'E-2B'), 'a person without a setting is listed (shown as 未設定)');
  const G = okj(await T.email('ceo', { action: 'cs_set_get', emp: 'E-2' }), 'get');
  const row1 = G.rows.find(r => r.grade === 'G2');
  // 直す：版が違えば conflict（何も変えない）・同じなら直す。記録に前と後
  fail(await T.email('gm', { action: 'cs_set_save', items: [{ op: 'edit', id: row1.id, expect: row1.ver + 1, starts: '2026-10-01', ends: '2026-11-15', system: 'G', grade: 'G2', axis: 'Server中心' }] }), 409, 'conflict', 'stale edit');
  okj(await T.email('gm', { action: 'cs_set_save', reason: '担当軸の訂正', items: [{ op: 'edit', id: row1.id, expect: row1.ver, starts: '2026-10-01', ends: '2026-11-15', system: 'G', grade: 'G2', axis: 'Server中心' }] }), 'edit');
  const G2 = okj(await T.email('gm', { action: 'cs_set_get', emp: 'E-2' }), 'get2');
  const lg = G2.log.find(l => l.action === 'edit');
  assert.equal(lg.by_name, 'Gina M'); assert.equal(lg.before.axis, 'Kitchen中心'); assert.equal(lg.after.axis, 'Server中心'); assert.equal(lg.reason, '担当軸の訂正');
  // 消す（行は残す・記録）
  const r2 = G2.rows.find(r => r.grade === 'G3');
  okj(await T.email('gm', { action: 'cs_set_save', items: [{ op: 'delete', id: r2.id, expect: r2.ver }] }), 'delete');
  assert.equal((await T.q('select status from public.career_settings where id = $1', [r2.id]))[0].status, 'deleted');
  // 評価中で評価表が違う人は Q4 の評価表を変えない（busy）
  okj(await T.email('gm', { action: 'cs_set_save', items: [{ op: 'add', emp: 'E-2', starts: '2026-11-16', system: 'G', grade: 'G3', axis: '両部門育成' }] }), 'back to G3');
  okj(await T.pin('g2', { action: 'cs4_self_start' }), 'self start');
  const busy = okj(await T.email('gm', { action: 'cs_set_save', items: [{ op: 'add', emp: 'E-2', starts: '2026-12-20', system: 'G', grade: 'G4', axis: '店長' },
    { op: 'edit', ...(await (async () => { const x = (await T.q("select id, ver, starts::text s from public.career_settings where emp_id = 'E-2' and status = 'active' and grade = 'G3'"))[0]; return { id: Number(x.id), expect: x.ver, starts: x.s, ends: '2026-12-19', system: 'G', grade: 'G3', axis: '両部門育成' }; })()) }] }), 'busy');
  assert.equal(busy.sync['2026-Q4'][0].state, 'busy', 'an open evaluation keeps its form');
  assert.equal((await T.q("select grade from public.csq4_assign where emp_id = 'E-2'"))[0].grade, 'G3');
});

test('migration from the current records: once per person, only unknown start dates need a check', async () => {
  const T = await setup();
  await T.q("insert into public.csq4_assign (emp_id, period, system, grade, type) values ('E-3', '2026-Q4', 'G', 'G3', 'Kitchen中心'), ('E-CH', '2026-Q4', 'S_CHEF', 'S4', null), ('E-P', '2026-Q4', 'PREP', null, null)");
  const m1 = okj(await T.email('gm', { action: 'cs_set_migrate' }), 'migrate');
  assert.ok(m1.added > 0);
  const rows = await T.q("select emp_id, starts::text s, ends::text e, system, grade, axis, needs_check, check_note from public.career_settings order by emp_id, starts");
  const by = id => rows.filter(r => r.emp_id === id);
  // E-3：グレード履歴（2025-06-30 確定の G3・その前は G2）と入社日 → 2024-04-01〜2025-06-30 G2・2025-07-01〜2026-09-30 G3・2026-10-01〜 G3 Kitchen中心（確認なし）
  assert.deepEqual(by('E-3').map(r => [r.s, r.e, r.system, r.grade, r.axis, r.needs_check]), [
    ['2024-04-01', '2025-06-30', 'G', 'G2', null, false], ['2025-07-01', '2026-09-30', 'G', 'G3', null, false], ['2026-10-01', null, 'G', 'G3', 'Kitchen中心', false]]);
  // E-CH：履歴なし・入社日なし → 開始日が分からない（確認の印）・Q4 は S Chef（Head Chef の数字 4 → S4）
  assert.ok(by('E-CH').every(r => r.needs_check));
  assert.ok(by('E-CH').some(r => r.system === 'S_CHEF' && r.grade === 'S4'));
  // Prep：段（P1〜P6）は本部が確かめる
  assert.ok(by('E-P').some(r => r.system === 'PREP' && r.grade === null && r.needs_check && /Prep の段/.test(r.check_note)));
  // E-2：入社の記録（start）から → 確認なし
  assert.ok(by('E-2').length && by('E-2').every(r => !r.needs_check || /担当軸/.test(r.check_note)));
  // 2 回目は写さない
  const m2 = okj(await T.email('ceo', { action: 'cs_set_migrate' }), 'migrate twice');
  assert.equal(m2.added, 0);
  assert.equal((await T.q('select count(*)::int n from public.career_settings'))[0].n, rows.length);
  // 写したあとの Q4 の評価表は変わらない（同じ）
  assert.deepEqual((await T.q("select grade, type from public.csq4_assign where emp_id = 'E-3'"))[0], { grade: 'G3', type: 'Kitchen中心' });
  // 確認の印は、等級・担当軸を入れて「確認した」で外れる
  const ch = (await T.q("select id, ver, needs_check from public.career_settings where emp_id = 'E-P' and grade is null"))[0];
  fail(await T.email('gm', { action: 'cs_set_save', items: [{ op: 'check', id: Number(ch.id), expect: ch.ver }] }), 400, 'bad_value', 'cannot check without the step');
  const ex = (await T.q("select starts::text s from public.career_settings where id = $1", [ch.id]))[0];
  okj(await T.email('gm', { action: 'cs_set_save', items: [{ op: 'edit', id: Number(ch.id), expect: ch.ver, starts: ex.s, system: 'PREP', grade: 'P2' }] }), 'fill the step');
  assert.equal((await T.q('select needs_check from public.career_settings where id = $1', [ch.id]))[0].needs_check, false);
});

async function scoreAll(T, who, evId, sys, score, emp = 'E-2') {
  const g = okj(await T.pin(who, { action: 'cs4_get', emp }), 'get');
  const ev = g.evals.find(x => x.id === evId);
  return okj(await T.pin(who, { action: 'cs4_save', id: evId, expect: ev.ver, entries: all(sys, score) }), 'score all');
}
test('the Q4 flow: self draft, resume, submit, manager (G3), GM approves; CEO alone too; returns and resubmits; steps cannot be skipped', async () => {
  const T = await setup();
  okj(await T.email('gm', { action: 'cs_set_save', items: [
    { op: 'add', emp: 'E-2', starts: '2026-10-01', system: 'G', grade: 'G2', axis: 'Kitchen中心' },
    { op: 'add', emp: 'E-2B', starts: '2026-10-01', system: 'G', grade: 'G2', axis: 'Server中心' },
    { op: 'add', emp: 'E-1', starts: '2026-10-01', system: 'G', grade: 'G1', axis: 'Server中心' },
    { op: 'add', emp: 'E-P', starts: '2026-10-01', system: 'PREP', grade: 'P2' }] }), 'settings');
  // G1・Prep は本人評価が無い
  fail(await T.pin('g1', { action: 'cs4_self_start' }), 409, 'not_target', 'G1');
  fail(await T.pin('p', { action: 'cs4_self_start' }), 409, 'not_target', 'Prep');
  assert.equal(okj(await T.pin('g1', { action: 'cs4_me' }), 'me g1').self.need, false);
  // 本人：始める（何度押しても同じ行）
  const me0 = okj(await T.pin('g2', { action: 'cs4_me' }), 'me');
  assert.equal(me0.self.need, true); assert.equal(me0.stage, 'none');
  const st = okj(await T.pin('g2', { action: 'cs4_self_start' }), 'start');
  assert.equal(okj(await T.pin('g2', { action: 'cs4_self_start' }), 'again').id, st.id);
  // 下書き → 再開（読み直し）→ 足りないまま提出は not_complete と項目
  const G = ids('G');
  const sv1 = okj(await T.pin('g2', { action: 'cs4_self_save', id: st.id, expect: 0, entries: { [G[0]]: { status: 'SCORED', score: 2, evidence: '忙しい日も声をかけた' }, [G[1]]: { status: 'UNASSIGNED', unassignedReason: '今期は任されていない' } } }), 'save');
  assert.equal(sv1.self_ver, 1); assert.equal(sv1.missing.length, G.length - 2);
  const me1 = okj(await T.pin('g2', { action: 'cs4_me' }), 'me1');
  assert.equal(me1.stage, 'self'); assert.equal(me1.self.open.entries[G[0]].score, 2); assert.equal(me1.self.open.state, 'draft');
  const nc = fail(await T.pin('g2', { action: 'cs4_self_submit', id: st.id, expect: 1 }), 409, 'not_complete', 'incomplete');
  assert.equal(nc.ids[0], G[2]);
  // 古い版の保存は conflict・管理者の欄は書けない
  fail(await T.pin('g2', { action: 'cs4_self_save', id: st.id, expect: 0, entries: { [G[2]]: { status: 'SCORED', score: 1 } } }), 409, 'conflict', 'stale');
  fail(await T.pin('g2', { action: 'cs4_self_save', id: st.id, expect: 1, entries: { [G[2]]: { status: 'SCORED', score: 1, feedbackComment: 'x' } } }), 400, 'bad_value', 'manager field');
  // ほかの人は本人の行を書けない（管理者も）
  fail(await T.pin('g2b', { action: 'cs4_self_save', id: st.id, expect: 1, entries: { [G[2]]: { status: 'SCORED', score: 1 } } }), 404, 'not_found', 'other person');
  fail(await T.pin('g3', { action: 'cs4_self_submit', id: st.id, expect: 1 }), 404, 'not_found', 'manager cannot submit for the person');
  // 管理者（G3）：本人の提出前は、本人の下書きは見えない・承認を依頼できない（下書きは保存できる）
  const g0 = okj(await T.pin('g3', { action: 'cs4_get', emp: 'E-2' }), 'g3 get');
  assert.deepEqual(g0.evals[0].self_entries, {}, 'a self draft is private'); assert.equal(g0.evals[0].stage, 'self');
  assert.equal(okj(await T.pin('g3', { action: 'cs4_start', emp: 'E-2' }), 'g3 start').id, st.id, 'the manager continues the same evaluation');
  await scoreAll(T, 'g3', st.id, 'G', 2);
  const ev1 = (await T.q('select ver from public.csq4_evals where id = $1', [st.id]))[0];
  fail(await T.pin('g3', { action: 'cs4_act', id: st.id, expect: ev1.ver, act: 'submit' }), 409, 'self_missing', 'manager before self');
  // 本人：全部入れて提出 → 直せない
  const rest = Object.fromEntries(G.slice(2).map(id => [id, { status: 'SCORED', score: 1 }]));
  okj(await T.pin('g2', { action: 'cs4_self_save', id: st.id, expect: 1, entries: rest }), 'save rest');
  const sub = okj(await T.pin('g2', { action: 'cs4_self_submit', id: st.id, expect: 2 }), 'submit');
  assert.equal(sub.status, 'draft');
  fail(await T.pin('g2', { action: 'cs4_self_save', id: st.id, expect: 3, entries: { [G[0]]: { status: 'SCORED', score: 3 } } }), 409, 'self_done', 'no edit after submit');
  // 管理者：本人の回答（原回答）が見える → 承認を依頼
  const g1 = okj(await T.pin('g3', { action: 'cs4_get', emp: 'E-2' }), 'g3 get after');
  const e1 = g1.evals.find(x => x.id === st.id);
  assert.equal(e1.self_entries[G[0]].score, 2); assert.equal(e1.self_entries[G[0]].evidence, '忙しい日も声をかけた'); assert.equal(e1.stage, 'manager');
  assert.equal(e1.entries[G[0]].score, 2, 'the manager entry is separate');
  // 管理者の提出前は承認できない
  fail(await T.email('gm', { action: 'cs4_act', id: st.id, expect: e1.ver, act: 'confirm' }), 409, 'state', 'approve before the manager');
  okj(await T.pin('g3', { action: 'cs4_act', id: st.id, expect: e1.ver, act: 'submit' }), 'manager submit');
  const r1 = okj(await T.pin('g3', { action: 'cs4_roster' }), 'roster');
  assert.equal(r1.rows.find(x => x.emp === 'E-2').open.stage, 'approval');
  // G3 は承認できない・S3 の数字を見る権限があっても採点できない（Head Chef は G の調理以外を採点しない）
  const v2 = (await T.q('select ver from public.csq4_evals where id = $1', [st.id]))[0].ver;
  fail(await T.pin('g3', { action: 'cs4_act', id: st.id, expect: v2, act: 'confirm' }), 403, 'forbidden', 'G3 cannot approve');
  // GM と CEO が同時に承認 → 確定は 1 回
  const [a, b] = await Promise.all([T.email('gm', { action: 'cs4_act', id: st.id, expect: v2, act: 'confirm' }), T.email('ceo', { action: 'cs4_act', id: st.id, expect: v2, act: 'confirm' })]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  const pub = (await T.q("select status, confirmed_by_name, self_state from public.csq4_evals where id = $1", [st.id]))[0];
  assert.equal(pub.status, 'published'); assert.equal(pub.self_state, 'submitted');
  assert.equal((await T.q("select count(*)::int n from public.csq4_log where eval_id = $1 and action = 'confirm'", [st.id]))[0].n, 1, 'confirmed once');
  // 確定のあと本人は書けない（当時の版のまま）
  fail(await T.pin('g2', { action: 'cs4_self_start' }), 409, 'published', 'no new self evaluation after confirmation');
  const me2 = okj(await T.pin('g2', { action: 'cs4_me' }), 'me2');
  assert.equal(me2.stage, 'published'); assert.equal(me2.self.published.entries[G[0]].score, 2);

  // 2 人目（E-2B）：CEO 単独で承認・本人へ差し戻し → 直して再提出 → 管理者へ差し戻し → 再提出 → 承認
  const s2 = okj(await T.pin('g2b', { action: 'cs4_self_start' }), 'start 2');
  okj(await T.pin('g2b', { action: 'cs4_self_save', id: s2.id, expect: 0, entries: all('G', 2) }), 'save 2');
  okj(await T.pin('g2b', { action: 'cs4_self_submit', id: s2.id, expect: 1 }), 'submit 2');
  await scoreAll(T, 'g3', s2.id, 'G', 3, 'E-2B');
  let v = (await T.q('select ver from public.csq4_evals where id = $1', [s2.id]))[0].ver;
  okj(await T.pin('g3', { action: 'cs4_act', id: s2.id, expect: v, act: 'submit' }), 'submit m2');
  v = (await T.q('select ver from public.csq4_evals where id = $1', [s2.id]))[0].ver;
  fail(await T.email('ceo', { action: 'cs4_act', id: s2.id, expect: v, act: 'return_self' }), 400, 'bad_value', 'a reason is required');
  okj(await T.email('ceo', { action: 'cs4_act', id: s2.id, expect: v, act: 'return_self', note: 'コメントを具体的に' }), 'return to self');
  const me3 = okj(await T.pin('g2b', { action: 'cs4_me' }), 'me3');
  assert.equal(me3.stage, 'returned_self'); assert.equal(me3.self.open.returned.note, 'コメントを具体的に'); assert.equal(me3.self.open.entries[G[0]].score, 2, 'the answers are kept');
  v = (await T.q('select ver from public.csq4_evals where id = $1', [s2.id]))[0].ver;
  fail(await T.pin('g3', { action: 'cs4_act', id: s2.id, expect: v, act: 'submit' }), 409, 'self_missing', 'manager waits for the self resubmission');
  okj(await T.pin('g2b', { action: 'cs4_self_save', id: s2.id, expect: me3.self.open.self_ver, entries: { [G[0]]: { status: 'SCORED', score: 2, evidence: '具体的な場面' } } }), 'fix');
  okj(await T.pin('g2b', { action: 'cs4_self_submit', id: s2.id, expect: me3.self.open.self_ver + 1 }), 'resubmit');
  v = (await T.q('select ver from public.csq4_evals where id = $1', [s2.id]))[0].ver;
  okj(await T.pin('g3', { action: 'cs4_act', id: s2.id, expect: v, act: 'submit' }), 'submit again');
  v = (await T.q('select ver from public.csq4_evals where id = $1', [s2.id]))[0].ver;
  okj(await T.email('ceo', { action: 'cs4_act', id: s2.id, expect: v, act: 'return', note: '根拠を足して' }), 'return to manager');
  assert.equal(okj(await T.pin('g3', { action: 'cs4_get', emp: 'E-2B' }), 'g').evals.find(x => x.id === s2.id).stage, 'returned');
  v = (await T.q('select ver from public.csq4_evals where id = $1', [s2.id]))[0].ver;
  okj(await T.pin('g3', { action: 'cs4_act', id: s2.id, expect: v, act: 'submit' }), 'submit third');
  v = (await T.q('select ver from public.csq4_evals where id = $1', [s2.id]))[0].ver;
  okj(await T.email('ceo', { action: 'cs4_act', id: s2.id, expect: v, act: 'confirm' }), 'CEO alone');
  const p2 = (await T.q('select status, confirmed_by_role, result from public.csq4_evals where id = $1', [s2.id]))[0];
  assert.equal(p2.status, 'published'); assert.equal(p2.confirmed_by_role, 'ceo');
  assert.equal(p2.result.total.display, '100.0', 'the official score is from the manager points (3s), not averaged with the self points (2s)');
});

test('an older manager draft waiting for approval without a self-review: the person resumes in the same row; submitting sends it back to the manager', async () => {
  const T = await setup();
  okj(await T.email('gm', { action: 'cs_set_save', items: [{ op: 'add', emp: 'E-2', starts: '2026-10-01', system: 'G', grade: 'G2', axis: 'Kitchen中心' }] }), 'setting');
  // 前の流れ（本人評価の前）：管理者が下書き → 承認待ち（SQL で本人の欄なしの行を作る＝v1246 の前に作られた行と同じ）
  const s = okj(await T.pin('g3', { action: 'cs4_start', emp: 'E-2' }), 'old start');
  await scoreAll(T, 'g3', s.id, 'G', 2);
  await T.q("update public.csq4_evals set status = 'submitted', submitted_at = now(), submitted_by_name = 'Kit Three', ver = ver + 1 where id = $1", [s.id]);
  const before = (await T.q('select entries, ver from public.csq4_evals where id = $1', [s.id]))[0];
  fail(await T.email('gm', { action: 'cs4_act', id: s.id, expect: before.ver, act: 'confirm' }), 409, 'self_missing', 'no approval without the self-review');
  const me = okj(await T.pin('g2', { action: 'cs4_me' }), 'me');
  assert.equal(me.stage, 'self'); assert.equal(me.self.open.id, s.id);
  assert.equal(okj(await T.pin('g2', { action: 'cs4_self_start' }), 'resume').id, s.id, 'the same row');
  okj(await T.pin('g2', { action: 'cs4_self_save', id: s.id, expect: 0, entries: all('G', 1) }), 'self');
  const sub = okj(await T.pin('g2', { action: 'cs4_self_submit', id: s.id, expect: 1 }), 'self submit');
  assert.equal(sub.status, 'draft', 'back to the manager to check and submit again');
  const after = (await T.q('select entries, status, self_state from public.csq4_evals where id = $1', [s.id]))[0];
  assert.deepEqual(after.entries, before.entries, 'the manager draft is kept');
  assert.equal(after.self_state, 'submitted');
  assert.equal((await T.q("select count(*)::int n from public.csq4_log where eval_id = $1 and action = 'self_submit' and (detail->>'reopened')::boolean", [s.id]))[0].n, 1);
});

test('pure helpers: migration rows, grade history rebuild keeps Q3 records, clean items', () => {
  const rows = careerMigrateRows({ id: 'X', name: 'X', gS: 2, hire: null }, [{ d: '2026-11-15', g: 'G3', from: 'G2' }], { system: 'G', grade: 'G3', type: '両部門育成' });
  assert.deepEqual(rows.map(r => [r.starts, r.ends, r.grade, r.axis, r.needs_check]), [
    ['2026-10-01', '2026-11-15', 'G2', null, true], ['2026-11-16', null, 'G3', '両部門育成', false]]);
  const cur = { recs: [{ id: 'q3', d: '2026-08-31', g: 'G2', from: 'G1', mode: 'special' }, { id: 'old-q4', d: '2026-11-20', g: 'G4' }], name: 'X' };
  const nx = careerGhEntry(cur, [{ id: 7, starts: '2026-11-16', grade: 'G3' }, { id: 6, starts: '2026-10-01', grade: 'G2' }], 'X', 'GM', '2026-12-01T00:00:00Z');
  assert.deepEqual(nx.recs[0], cur.recs[0], 'Q3 record unchanged');
  assert.equal(nx.recs.length, 2); assert.equal(nx.recs[1].d, '2026-11-15'); assert.equal(nx.recs[1].g, 'G3');
  assert.equal(careerCleanItem({ op: 'add', emp: 'E', starts: '2026-02-30', system: 'G', grade: 'G2', axis: 'Kitchen中心' }), null, 'impossible date');
  assert.ok(careerCleanItem({ op: 'add', emp: 'E', starts: '2026-01-01', ends: '2026-09-30', system: 'G', grade: 'G2' }), 'before Q4 no axis needed');
  assert.equal(careerCleanItem({ op: 'add', emp: 'E', starts: '2026-01-01', system: 'G', grade: 'G2' }), null, 'from Q4 the axis is needed');
});
