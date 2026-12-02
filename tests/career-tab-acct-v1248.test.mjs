// v1248（UI案110 の答え：1 B・2 A・3 A・4 A・5 A・6 B・7 B・8 A。docs/CAREER_TAB_ACCT_V1248_JA.md）。合成データだけ（本番には接続しない）。
//  1. 関数 secure-state：Career Score のタブの対象区分（cs_tab_cfg）を書けるのは GM・CEO だけ・形（23 区分と変更の記録）・答えに cstab:1
//  2. SQL（PGlite の本物の PostgreSQL）：v1192 の SQL のあとに流すと、公開の鍵は読めるが書けない・前からある守られていない行は消す・
//     2 回流しても GM・CEO の決めた値を変えない・v1192 の SQL が無ければ止まる・戻す SQL
//  3. アプリ（VM）：タブの出し方（管理者は今のまま・G1 は出さない・オフの区分は出さない・Crew のメニューは「育成・評価」）
//  4. アプリ（VM）：本部勤怠の合流（直した日・承認した日は時刻が新しくなり、古い写しで戻らない・消した印で消した日が戻らない）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { PGlite } from './runtime/node_modules/@electric-sql/pglite/dist/index.js';
import { createHandler, swIsKey, swShapeOk, SW_WRITE, CT_KEYS, SW2_KEYS, LV_KEYS, CS_TAB_CATS, csTabEntryOk, secretKey, tpIsKey } from '../supabase/functions/secure-state/handler.mjs';
import { makeWorld, URL0, ANON, SERVICE, JWT } from './lib/secure-state-world.mjs';

const rd = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const SRC = rd('index.html');
const MIG41 = rd('supabase/migrations/20261110090000_secure_settings_write.sql');
const MIG43 = rd('supabase/migrations/20261112090000_secure_settings_more.sql');
const MIG45 = rd('supabase/migrations/20261114090000_secure_grade_hist.sql');
const MIG46 = rd('supabase/migrations/20261115090000_secure_tip_prep.sql');
const MIG92 = rd('supabase/migrations/20261210090000_md_all_viewers_gm.sql');
const MIG = rd('supabase/migrations/20261223090000_cs_tab_cfg.sql');
const BACK = rd('db/cs-tab-cfg-rollback.sql');
const CHECK = rd('deploy/career-tab-acct-v1248/3_確認_読むだけ.sql');
const KEY = 'cs_tab_cfg';

// ---------- 1. 関数 ----------
const EMPS = [
  { id: 'E-GM', name: 'Gina M', store: 'HQ', role: 'gm', title: 'General Manager' },
  { id: 'E-CEO', name: 'Cal E', store: 'HQ', role: 'ceo', title: '' },
  { id: 'E-OF', name: 'Ofelia', store: 'HQ', role: 'office', title: 'Accountant' },
  { id: 'E-OC', name: 'Oscar', store: 'HQ', role: 'office_crew', title: 'Office Crew' },
  { id: 'E-AM', name: 'Amy Area', store: 'S1', role: 'am', title: 'Area Manager' },
  { id: 'E-1', name: 'Kai One', store: 'S1', role: 'crew', title: 'Crew' },
];
const U = n => 'aaaaaaaa-0000-0000-0000-00000000000' + n;
const MGR = { [U(1)]: { role: 'gm', emp_id: 'E-GM' }, [U(5)]: { role: 'ceo', emp_id: 'E-CEO' }, [U(2)]: { role: 'office', emp_id: 'E-OF' } };
const USERS = { gm: U(1), ceo: U(5), of: U(2) };
const ME = {
  gm: { emp: 'E-GM', role: 'gm', grade: 6, stores: [], am_stores: [], name: 'Gina M' },
  ceo: { emp: 'E-CEO', role: 'ceo', grade: 7, stores: [], am_stores: [], name: 'Cal E' },
  of: { emp: 'E-OF', role: 'office', grade: 4, stores: [], am_stores: [], name: 'Ofelia' },
  oc: { emp: 'E-OC', role: 'office_crew', grade: 1, stores: [], am_stores: [], name: 'Oscar' },
  am: { emp: 'E-AM', role: 'am', grade: 5, stores: ['S1'], am_stores: ['S1'], name: 'Amy Area', confirmed: true },
  g1: { emp: 'E-1', role: 'staff', grade: 1, stores: ['S1'], am_stores: [], name: 'Kai One' },
};
const T0 = '2026-12-01T09:00:00.000000+00:00';
const V0 = { 'G:G2': { show: true, _at: 5, by: 'Gina M', at: '2026/12/01 08:00', reason: 'start' } };
const off = (cat, at) => ({ ...V0, [cat]: { show: false, _at: at || 9, by: 'Gina M', at: '2026/12/01 09:00', reason: 'e2e' }, ['log:' + (at || 9) + '-a']: { changes: [{ cat, show: false }], by: 'Gina M', at: '2026/12/01 09:00', reason: 'e2e', _at: at || 9 } });
function setup() {
  const W = makeWorld({ emps: EMPS.map(e => ({ ...e })), mgr: MGR, users: USERS, wrPeople: [], pins: Object.fromEntries(Object.entries(ME).map(([k, v]) => ['t' + k, v])) });
  const env = k => ({ SUPABASE_URL: URL0, SUPABASE_SERVICE_ROLE_KEY: SERVICE, SUPABASE_ANON_KEY: ANON }[k]);
  const handle = createHandler({ env, fetch: W.fetch, now: () => Date.UTC(2026, 11, 1, 10, 0, 0) });
  const call = async (body, hdr = {}) => {
    const r = await handle(new Request('https://fn.test/secure-state', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + ANON, ...hdr }, body: JSON.stringify(body) }));
    let j = null; try { j = await r.json(); } catch { j = null; }
    return { status: r.status, j };
  };
  W.set(KEY, V0, T0);
  return { W, call, pin: who => ({ pin_session: 't' + who }), email: who => ({ authorization: 'Bearer ' + JWT(who) }) };
}
const writes = W => W.log.filter(x => x[0] === 'write' && x[2] === KEY).map(x => x[1]);

test('the key: its own group (not the eight v1143 settings), GM and CEO only, not secret; the 23 groups (no G1)', () => {
  assert.deepEqual(CT_KEYS, [KEY]);
  assert.ok(!SW2_KEYS.includes(KEY) && !LV_KEYS.includes(KEY));
  assert.deepEqual(SW_WRITE[KEY], ['ceo', 'gm']);
  assert.ok(swIsKey(KEY) && !secretKey(KEY) && !tpIsKey(KEY));
  assert.equal(CS_TAB_CATS.length, 23);
  assert.ok(!CS_TAB_CATS.includes('G:G1'));
  assert.deepEqual(CS_TAB_CATS.filter(c => c.startsWith('G:')), ['G:G2', 'G:G3', 'G:G4', 'G:G5', 'G:G6']);
  for (const p of ['S_CHEF', 'S_OFFICE']) assert.deepEqual(CS_TAB_CATS.filter(c => c.startsWith(p + ':')), [1, 2, 3, 4, 5, 6].map(n => p + ':S' + n));
  assert.deepEqual(CS_TAB_CATS.filter(c => c.startsWith('PREP:')), [1, 2, 3, 4, 5, 6].map(n => 'PREP:P' + n));
});

test('the shape: the 23 groups (show true/false, time, who, reason) and the change record; G1, other keys and odd records are refused unless already in the cloud', () => {
  assert.ok(swShapeOk(KEY, V0)); assert.ok(swShapeOk(KEY, {})); assert.ok(swShapeOk(KEY, off('PREP:P2')));
  assert.ok(csTabEntryOk('S_CHEF:S2', { show: false })); assert.ok(csTabEntryOk('S_CHEF:S2', null));
  for (const [k, v] of [['G:G1', { show: false }], ['G:G7', { show: true }], ['S_CHEF:S2', { show: 'no' }], ['S_CHEF:S2', {}], ['S_CHEF:S2', { show: true, reason: 'x'.repeat(501) }],
    ['S_CHEF:S2', { show: true, _at: -1 }], ['x', {}], ['log:', {}], ['log:a b', {}], ['log:1', { big: 'x'.repeat(7000) }]]) assert.ok(!csTabEntryOk(k, v), k + ' ' + JSON.stringify(v).slice(0, 40));
  assert.ok(!swShapeOk(KEY, { 'G:G1': { show: false } }), 'G1 cannot be written');
  assert.ok(swShapeOk(KEY, { 'G:G1': { show: false } }, { 'G:G1': { show: false } }), 'an odd record already in the cloud does not stop the GM');
  for (const v of [null, [], 'x', 5, { __st: 1 }]) assert.ok(!swShapeOk(KEY, v), JSON.stringify(v));
});

test('GM and CEO write it through the function (PIN or email); the answer has cstab:1 and who wrote', async () => {
  const S = setup();
  let i = 0;
  for (const [how, who] of [['pin', 'gm'], ['pin', 'ceo'], ['email', 'gm'], ['email', 'ceo']]) {
    const v = off(['S_CHEF:S2', 'PREP:P2', 'G:G3', 'S_OFFICE:S1'][i], 10 + ++i);
    const r = await S.call({ action: 'put', key: KEY, value: v, ...(how === 'pin' ? S.pin(who) : {}) }, how === 'email' ? S.email(who) : {});
    assert.equal(r.status, 200, how + ' ' + who); assert.equal(r.j.ok, true); assert.equal(r.j.cstab, 1); assert.equal(r.j.by, who);
    assert.deepEqual(S.W.get(KEY), v);
  }
  assert.deepEqual(writes(S.W), ['service', 'service', 'service', 'service']);
});

test('everyone else is refused (403) and nothing is written — accounting, office crew, AM, crew; the device cannot claim a role; the public key alone is 401', async () => {
  const S = setup();
  for (const who of ['of', 'oc', 'am', 'g1']) {
    const r = await S.call({ action: 'put', key: KEY, value: off('S_CHEF:S2'), ...S.pin(who) });
    assert.equal(r.status, 403, who); assert.equal(r.j.error, 'forbidden'); assert.equal(r.j.cstab, 1);
  }
  assert.equal((await S.call({ action: 'put', key: KEY, value: off('S_CHEF:S2') }, S.email('of'))).status, 403, 'accounting by email');
  assert.equal((await S.call({ action: 'put', key: KEY, value: off('S_CHEF:S2'), role: 'gm', ...S.pin('g1') })).status, 403, 'the device says gm');
  assert.equal((await S.call({ action: 'put', key: KEY, value: off('S_CHEF:S2') })).status, 401);
  assert.deepEqual(S.W.get(KEY), V0);
  assert.deepEqual(writes(S.W), []);
});

test('the same value passes without writing; a bad shape is 400 even for the CEO; a stale read is 409', async () => {
  const S = setup();
  const same = await S.call({ action: 'put', key: KEY, value: V0, ...S.pin('g1') });
  assert.equal(same.status, 200); assert.equal(same.j.same, true);
  assert.equal((await S.call({ action: 'put', key: KEY, value: { 'G:G1': { show: false } }, ...S.pin('ceo') })).status, 400);
  assert.equal((await S.call({ action: 'put', key: KEY, value: { 'S_CHEF:S2': { show: 'off' } }, ...S.pin('gm') })).status, 400);
  const stale = await S.call({ action: 'put', key: KEY, value: off('S_CHEF:S2'), expect: { exists: true, updated_at: '2026-11-01T00:00:00.000000+00:00' }, ...S.pin('gm') });
  assert.equal(stale.status, 409);
  assert.deepEqual(writes(S.W), []);
  const ok = await S.call({ action: 'put', key: KEY, value: off('S_CHEF:S2'), expect: { exists: true, updated_at: T0 }, ...S.pin('gm') });
  assert.equal(ok.status, 200);
});

// ---------- 2. SQL ----------
async function mkdb(o = {}) {
  const db = new PGlite();
  await db.exec(`create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
    create table public.app_state(key text primary key, value jsonb not null, updated_at timestamptz default now());
    grant select, insert, update, delete on public.app_state to anon, authenticated, service_role;`);
  await db.query(`insert into public.app_state(key, value) values ('tasks_all', '{"v":1}'), ('grade_hist', '{}')`);
  if (o.row !== undefined) await db.query(`insert into public.app_state(key, value) values ($1, $2)`, [KEY, JSON.stringify(o.row)]);
  if (o.v1146 !== false) { await db.exec(MIG41); await db.exec(MIG43); await db.exec(MIG45); await db.exec(MIG46); }
  if (o.v1192 !== false && o.v1146 !== false) await db.exec(MIG92);
  return db;
}
const as = async (db, role, sql, p) => { await db.exec(`set role ${role}`); try { return await db.query(sql, p); } finally { await db.exec('reset role'); } };
const fails = async (db, role, sql, p) => { await db.exec(`set role ${role}`); try { await db.query(sql, p); return false; } catch { return true; } finally { await db.exec('reset role'); } };
const rowOf = async db => { const r = await db.query(`select value::text v from public.app_state where key = $1`, [KEY]); return r.rows[0] ? JSON.parse(r.rows[0].v) : undefined; };
const guard = async (db, k) => (await db.query('select public.ss_guard_key($1) g', [k])).rows[0].g;

test('the SQL stops (changes nothing) without the v1192 SQL; after it, the public keys read the row but cannot add, change, delete or rename into it', async () => {
  const d0 = await mkdb({ v1146: false });
  await assert.rejects(d0.exec(MIG), /STOP/);
  await d0.close();
  const d1 = await mkdb({ v1192: false });
  await assert.rejects(d1.exec(MIG), /STOP/, 'the v1146 rule alone is not enough');
  assert.equal(await guard(d1, KEY), false);
  await d1.close();
  const db = await mkdb();
  await db.exec(MIG);
  assert.equal(await guard(db, KEY), true);
  for (const k of ['md_all_viewers_gm', 'cs_guide', 'grade_hist', 'prep_certs', 'spl_tip_requests_Kai']) assert.equal(await guard(db, k), true, k + ' stays guarded');
  for (const k of ['tasks_all', 'cs_tab_cfg ', 'Cs_tab_cfg', 'cs_tab']) assert.equal(await guard(db, k), false, JSON.stringify(k));
  for (const role of ['anon', 'authenticated']) {
    assert.equal(await fails(db, role, `insert into public.app_state(key, value) values ($1, '{"S_CHEF:S2":{"show":false}}')`, [KEY]), true, role + ' insert');
    assert.equal(await rowOf(db), undefined);
  }
  await as(db, 'service_role', `insert into public.app_state(key, value) values ($1, $2)`, [KEY, JSON.stringify(V0)]);
  for (const role of ['anon', 'authenticated']) {
    assert.equal((await as(db, role, `select key from public.app_state where key = $1`, [KEY])).rows.length, 1, role + ' reads it');
    await as(db, role, `update public.app_state set value = '{"G:G2":{"show":false}}' where key = $1`, [KEY]).catch(() => null);
    await as(db, role, `delete from public.app_state where key = $1`, [KEY]).catch(() => null);
    assert.deepEqual(await rowOf(db), V0, role + ' cannot change or delete it');
    assert.equal(await fails(db, role, `update public.app_state set key = $1 where key = 'tasks_all'`, [KEY]), true, role + ' cannot rename a row into it');
    assert.equal(await fails(db, role, `update public.app_state set value = '{"v":2}' where key = 'tasks_all'`), false, role + ' still writes other rows');
  }
  await db.exec(MIG); await db.exec(MIG);
  assert.deepEqual(await rowOf(db), V0, 'running it again keeps the GM/CEO decision');
  const chk = (await db.query(CHECK)).rows;
  assert.deepEqual(chk.map(r => r.ok), ['OK', 'OK', 'OK', 'あり（保存した区分 1）'], JSON.stringify(chk));
  // 戻す：守りを外す（行は残す）・ほかのキーは v1192 のまま
  await db.exec(BACK);
  assert.equal(await guard(db, KEY), false);
  assert.equal(await guard(db, 'md_all_viewers_gm'), true);
  assert.deepEqual(await rowOf(db), V0, 'the row is kept');
  await db.close();
});

test('a row written with the public key before this SQL is thrown away (all 23 groups shown again; assessments are elsewhere)', async () => {
  const db = await mkdb({ row: { 'G:G2': { show: false, _at: 1 } } });
  await db.exec(MIG);
  assert.equal(await rowOf(db), undefined);
  assert.equal(await guard(db, KEY), true);
  await db.close();
});

// ---------- 3. アプリ：タブの出し方 ----------
function between(a, b) { const i = SRC.indexOf(a), j = SRC.indexOf(b, i); assert.ok(i >= 0 && j > i, a); return SRC.slice(i, j + b.length); }
const CSTAB = between('/* ==== FUNERGY_CSTAB begin ==== */', '/* ==== FUNERGY_CSTAB end ==== */');
function cstab({ role, real, cat = '', cfg = {}, grant = false, store = false }) {
  const c = { console, window: null, curRole: role, curRealRole: real || role, curStoreLogin: store, curPage: '', t: (ja) => ja, escapeHtml: s => String(s), ls: (k, d) => (k === 'cs_tab_cfg' ? JSON.parse(JSON.stringify(cfg)) : d),
    cgCsGrantForMe: () => grant, FUNERGY_CS4: { myCat: () => cat } };
  c.window = c; vm.createContext(c); vm.runInContext(CSTAB, c);
  return c.FUNERGY_CSTAB;
}
const CREW = [{ id:'g_mypage', label:'マイページ', children:['mypage'] }, { id:'g_skill', label:'スキル', children:['career','skill','totoya_docs'] }, { id:'g_chat', label:'チャット', children:['chat'] }];
const ACCT = [{ id:'ga_home', label:'本部', children:['acct_center','notifications','tasks','biz_guide','career'] }, { id:'ga_my', label:'マイページ', children:['mypage'] }];
const MGRG = [{ id:'g_growth', label:'育成・評価', children:['career','skill','leadership','growthhub'] }];

test('managers keep the tab as now (CEO, GM, AM, G4, store manager, Head Chef, a role granted by the career × grade rules, the store tablet); only their own section follows the setting', () => {
  for (const [role, real] of [['ceo'], ['gm'], ['am'], ['am', 'g4'], ['sl'], ['chef']]) {
    const F = cstab({ role, real, cat: 'S_CHEF:S2', cfg: { 'S_CHEF:S2': { show: false } } });
    assert.equal(F.navDecide(), null, role + '/' + real);
    assert.equal(F.isMgr(), true);
    assert.deepEqual(F.applyGroups(MGRG), MGRG, 'the tree is unchanged');
    assert.equal(F.selfShown(), false, 'their own section follows the setting');
  }
  assert.equal(cstab({ role: 'crew', grant: true, cat: 'G:G2' }).navDecide(), null, 'a granted role');
  assert.equal(cstab({ role: 'sl', store: true, cat: '' }).navDecide(), null, 'the store tablet');
});

test('everyone else: shown only when their own group (from the career settings) is on; G1, no group and a group turned off are not; unsaved groups count as shown', () => {
  const F = o => cstab(Object.assign({ role: 'crew' }, o));
  assert.equal(F({ cat: 'G:G2' }).navDecide(), true);
  assert.equal(F({ cat: 'G:G1' }).navDecide(), false, 'G1');
  assert.equal(F({ cat: 'G:G1', cfg: { 'G:G1': { show: true } } }).navDecide(), false, 'G1 even if a row says shown');
  assert.equal(F({ cat: '' }).navDecide(), false, 'no group');
  assert.equal(F({ cat: 'PREP:P2' }).navDecide(), true);
  assert.equal(F({ cat: 'S_CHEF:S2', cfg: { 'S_CHEF:S2': { show: false } } }).navDecide(), false);
  assert.equal(F({ cat: 'S_OFFICE:S2', cfg: { 'S_CHEF:S2': { show: false } } }).navDecide(), true, 'the same S2 in another track');
  assert.equal(F({ cat: 'S_CHEF:S2', cfg: { 'S_CHEF:S2': { show: false, _deleted: true } } }).navDecide(), true, 'a deleted row counts as unsaved (shown)');
  for (const role of ['office', 'office_crew', 'g2']) assert.equal(cstab({ role, real: role, cat: 'S_OFFICE:S1' }).navDecide(), true, role);
});

test('2A: the crew menu renames 「スキル」 to 「育成・評価」 and adds Career Score after the skill page; other menus get it next to the career page; turning off removes it', () => {
  const F = cstab({ role: 'crew', cat: 'G:G2' });
  const g = F.applyGroups(CREW);
  const sk = g.find(x => x.id === 'g_skill');
  assert.equal(sk.label, '育成・評価'); assert.deepEqual(sk.children, ['career', 'skill', 'leadership', 'totoya_docs']);
  assert.equal(CREW[1].label, 'スキル', 'the shared tree is not changed');
  const a = cstab({ role: 'office_crew', cat: 'S_OFFICE:S2' }).applyGroups(ACCT);
  assert.deepEqual(a[0].children, ['acct_center', 'notifications', 'tasks', 'biz_guide', 'career', 'leadership']);
  const o = cstab({ role: 'crew', cat: 'S_CHEF:S2', cfg: { 'S_CHEF:S2': { show: false } } }).applyGroups(CREW.concat([{ id: 'x', label: 'x', children: ['leadership'] }]));
  assert.ok(!o.some(x => (x.children || []).includes('leadership')) && !o.some(x => x.id === 'x'), 'off: removed (and an empty group goes)');
  assert.equal(o.find(x => x.id === 'g_skill').label, 'スキル', 'off: the label stays');
  const none = cstab({ role: 'crew', cat: 'G:G2' }).applyGroups([{ id: 'g_mypage', label: 'マイページ', children: ['mypage'] }]);
  assert.deepEqual(JSON.parse(JSON.stringify(none[1])), { id: 'g_cs_tab', label: 'Career Score', icon: 'ti-trending-up', children: ['leadership'] });
});

test('wiring: nav, direct opening and the page view settings follow the decision before the page view table; the settings page is CEO/GM only; the person never sees the bonus exemption', () => {
  assert.match(SRC, /try \{ if \(window\.FUNERGY_CSTAB\) groups = FUNERGY_CSTAB\.applyGroups\(groups\); \} catch\(e\)\{\}/);
  const guard = between('function navGuardAllows(pid){', '\n}');
  assert.ok(guard.indexOf('FUNERGY_CSTAB.navDecide()') < guard.indexOf('FUNERGY_PV.decide(pid)'));
  const child = between('function navChildAllowed(pid){', '\n}');
  assert.ok(child.indexOf('FUNERGY_CSTAB.navDecide()') < child.indexOf('FUNERGY_PV.decide(pid)'));
  assert.match(SRC, /view_settings: {4}\['ceo','gm'\]/);
  assert.match(SRC, /case 'view_settings': el\.innerHTML = \(window\.FUNERGY_CSTAB \? FUNERGY_CSTAB\.render\(\) : ''\); break;/);
  assert.ok(!/賞与：対象外（Prep）/.test(SRC), 'the person\'s growth chart does not say the bonus exemption');
  // 本人の Career Score のタブ（自分の評価だけ）は前の Career Score の見出しを出さない
  assert.match(between('function renderLeadership() {', '// 対象＝リーダー以上'), /!FUNERGY_CSTAB\.isMgr\(\) && FUNERGY_CS4\.on\(\)\) return FUNERGY_CS4\.pageHtml\(\)/);
});

// ---------- 4. アプリ：本部勤怠の合流 ----------
function oa() {
  const fn = name => { const m = new RegExp('^function ' + name + '\\(', 'm').exec(SRC); assert.ok(m, name); let i = SRC.indexOf('{', m.index), d = 0; for (; i < SRC.length; i++) { if (SRC[i] === '{') d++; else if (SRC[i] === '}') { d--; if (!d) break; } } return SRC.slice(m.index, i + 1); };
  const store = {};
  const c = { console, ls: (k, d) => (k in store ? JSON.parse(JSON.stringify(store[k])) : d), lsSet: (k, v) => { store[k] = JSON.parse(JSON.stringify(v)); }, _lsPushP: {}, tsNow: () => '2026-11-16 18:31', myName: () => 'Gina M',
    curRole: 'gm', renderPage: () => {}, showToast: () => {}, Date, Math, JSON };
  vm.createContext(c);
  vm.runInContext(['_oaScore', '_oaArrToMap', 'mergeOfficeAttend', '_coversOfficeAttend', 'officeAttendKey', 'getOfficeAttendRaw', 'getOfficeAttend', 'oaTouch', 'setOfficeAttend', 'officeCalcHours', 'oaEdited', 'oaFieldLabel', 'officeAttendEdit', 'officeAttendApprove'].map(fn).join('\n'), c);
  return { c, store };
}
test('8A: an edit and an approval make the day newer, so a device holding the old copy cannot roll it back; the edit is recorded (before → after, who) and an approved day becomes "edited, awaiting approval"', () => {
  const { c, store } = oa();
  const day = { date: '2026-11-16', in: '09:00', out: '18:00', breakMin: 30, status: '承認', _ts: 1000 };
  store['office_attend_Zen'] = [day];
  const old = JSON.parse(JSON.stringify(store['office_attend_Zen']));   // 古い写しの端末
  c.officeAttendEdit('Zen', '2026-11-16', 'out', '18:30');
  const now = store['office_attend_Zen'];
  assert.equal(now[0].out, '18:30'); assert.ok(now[0]._ts > 1000); assert.equal(now[0].status, '記録済'); assert.ok(now[0].reedit);
  assert.deepEqual(now[0].edits.map(x => x.what), ['退勤 18:00 → 18:30']);
  for (const [a, b] of [[now, old], [old, now]]) assert.equal(c.mergeOfficeAttend(a, b)[0].out, '18:30', 'whichever side is the cloud');
  assert.equal(c._coversOfficeAttend(old, now), false, 'the old copy does not cover the edit');
  // 同じ値なら記録しない
  c.officeAttendEdit('Zen', '2026-11-16', 'out', '18:30');
  assert.equal(store['office_attend_Zen'][0].edits.length, 1);
  // 承認も時刻を新しくする（古い写しの「記録済」で戻らない）
  const before = store['office_attend_Zen'][0]._ts;
  c.officeAttendApprove('Zen', '2026-11');
  const ap = store['office_attend_Zen'][0];
  assert.equal(ap.status, '承認'); assert.ok(ap._ts > before); assert.ok(!ap.reedit);
  assert.equal(c.mergeOfficeAttend([ap], now)[0].status, '承認');
});
test('8A: a deleted day leaves a mark: it is not shown, it stays on the device when other days are saved, and an old copy cannot bring it back', () => {
  const { c, store } = oa();
  store['office_attend_Hiro'] = [{ date: '2026-11-05', in: '09:00', out: '17:30', _ts: 1 }, { date: '2026-11-20', in: '09:00', out: '17:30', _ts: 2 }];
  const old = JSON.parse(JSON.stringify(store['office_attend_Hiro']));
  const tomb = { date: '2026-11-20', _deleted: true, _ts: 3, by: 'Gina M' };
  c.setOfficeAttend('Hiro', c.getOfficeAttend('Hiro').filter(r => r.date !== '2026-11-20').concat([tomb]));
  assert.deepEqual(c.getOfficeAttend('Hiro').map(r => r.date), ['2026-11-05'], 'not shown');
  c.setOfficeAttend('Hiro', c.getOfficeAttend('Hiro'));   // ほかの日を保存しても消した印は残る
  assert.ok(c.getOfficeAttendRaw('Hiro').some(r => r.date === '2026-11-20' && r._deleted));
  const m1 = c.mergeOfficeAttend(store['office_attend_Hiro'], old), m2 = c.mergeOfficeAttend(old, store['office_attend_Hiro']);
  for (const m of [m1, m2]) assert.ok(m.find(r => r.date === '2026-11-20')._deleted, 'the old copy does not bring it back');
  assert.equal(c._coversOfficeAttend(old, store['office_attend_Hiro']), false);
});
