// v1243（UI案102・Moto さん 11/30「全部Aで」）：アプリの側。index.html の本物のコードを VM で動かす（合成データだけ・本番につながない）。
//   1. 承認・閲覧設定 › ルール：S の等級の役割を選んで足し、保存・有効にし、その等級の人が承認する（本物の handler と本物の SQL＝PGlite・20261221090000 も）
//   2. 画面の表示（FUNERGY_PV）：関数が sok:1 のときだけ S の列（S Office／S Chef を切り替えて 6 列）。初めの値（S1・S2 は今の列・S3〜S6 は数字の画面）。
//      保存していない S の列は今の列のまま。ログインした人は pv_get の scol の列（中身にその列があり、元の列が合うときだけ）
//   3. 従業員マスターの Career Score 2026 Q4 の欄（FUNERGY_CS4.eb）：GM・CEO だけ・肩書の候補は出すだけ・保存は cs4_assign（版）・評価中は変えない
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { setup, M, STAGE } from './approval-rules-world.mjs';
import { pvCheck } from '../supabase/functions/secure-state/handler.mjs';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const cut = (b, e) => { const i = html.indexOf(b), j = html.indexOf(e, i); assert.ok(i > 0 && j > i, 'module markers ' + b); return html.slice(i, j); };
const J = x => JSON.parse(JSON.stringify(x));
const settle = async (n = 40) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };

/* ---------------------------------------------------------------- 1. 承認のルート */
const WR = cut('/* ==== FUNERGY_WR（v1131', '/* ==== FUNERGY_WR end ==== */');
const AR = cut('/* ==== FUNERGY_AR（v1190', '/* ==== FUNERGY_AR end ==== */');
function fakeDom() {
  const els = {};
  const parse = h => { const re = /<(input|select|textarea|div)\b([^>]*)\bid="([^"]+)"([^>]*)>/g; let m; while ((m = re.exec(h))) { if (!els[m[3]]) els[m[3]] = mkEl(m[3]); } };
  function mkEl(id) { let ih = ''; return { id, value: '', checked: false, get innerHTML() { return ih; }, set innerHTML(v) { ih = v; parse(v); } }; }
  return { els, parse };
}
async function arApp(W, emp, lang = 'ja') {
  const dom = fakeDom(), toasts = [];
  const ctx = {
    console, Promise, Date, Math, JSON, Object, Array, String, Number, Uint8Array, setTimeout: f => { f(); return 0; }, encodeURI,
    crypto: webcrypto, SUPABASE_URL: 'https://db.test', SUPABASE_ANON: 'anon-key', _hwSession: 'pin-' + emp,
    curPage: 'ar_settings', workTab: 'wr', curRole: emp === 'E2' ? 'gm' : 'sl', curRealRole: '', curLang: lang,
    STORES: [{ id: 'S1', name: 'Store One' }, { id: 'S2', name: 'Store Two' }, { id: 'S3', name: 'Store Three' }],
    t: (ja, en) => lang === 'en' ? en : ja, bizNow: () => new Date(W.today + 'T10:00:00'), kpi: (l, v) => `[${l}:${v}]`, mrAuthKey: () => 'p|' + emp,
    renderPage: () => {}, go: () => {}, showToast: (m, k) => toasts.push([k, m]), addNotif: () => {}, getNotifs: () => [],
    openModal: h => dom.parse(h), closeModalDirect: () => {}, closeModal: () => {},
    confirm: () => true, prompt: (_m, d) => d, groupsForRole: () => [{ children: ['dashboard', 'tasks'] }], getEmployees: () => [], empBlocked: () => false,
    ls: (k, d) => d, localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    fetch: async (url, init) => {
      const b = JSON.parse(init.body); const who = String(b.pin_session).replace(/^pin-/, ''); delete b.pin_session;
      const r = await W.call(who, b);
      return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
    },
    document: { getElementById: id => dom.els[id] || null },
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(WR, ctx);
  vm.runInContext(AR, ctx);
  const root = () => dom.els['ar-root'] ? dom.els['ar-root'].innerHTML : '';
  const page0 = async () => { dom.els['ar-root'] = null; const h = ctx.FUNERGY_AR.render(); dom.parse(h); dom.els['ar-root'].innerHTML = h.slice(h.indexOf('<div id="ar-root">') + 18); await settle(); return root(); };
  return { ctx, toasts, page0, root, h: ctx.FUNERGY_AR.h, F: ctx.FUNERGY_AR };
}
const CSQ4_SQL = `create table if not exists public.csq4_periods (period text primary key, starts date not null, ends date not null, version text not null);
  create table if not exists public.csq4_assign (emp_id text not null, period text not null references public.csq4_periods(period), system text not null, grade text, type text,
    ver integer not null default 1, updated_at timestamptz not null default now(), by_emp text, by_name text, by_role text, primary key (emp_id, period));
  grant select on public.csq4_periods to service_role; grant select, insert, update on public.csq4_assign to service_role;   -- 20261214090000 と同じ権限
  insert into public.csq4_periods values ('2026-Q4', '2026-10-01', '2027-01-01', 'CAREER_2026_Q4_V1') on conflict do nothing;
  insert into public.csq4_assign(emp_id, period, system, grade) values ('E4', '2026-Q4', 'S_OFFICE', 'S3'), ('E11', '2026-Q4', 'S_CHEF', 'S4');`;

test('rules screen: S grades are offered as "以上" and "だけ", are company-wide, save and activate; the S3 person approves', async () => {
  const W = await setup();
  await W.pg.exec('reset role'); await W.pg.exec(CSQ4_SQL); await W.pg.exec(M('20261221090000_ar_s_grade_roles')); await W.pg.exec('set role service_role');
  await W.activate(); await W.live();
  const F0 = (await arApp(W, 'E2')).F;
  assert.equal(F0._S_ROLES.length, 24);
  assert.equal(F0._slotL({ t: 'role', role: 'so3+', scope: 'mine' }), 'S Office S3 以上', 'no store words for S grades');
  assert.equal(F0._slotL({ t: 'role', role: 'sc2', scope: 'all' }), 'S Chef S2 だけ');
  assert.equal(F0._slotErr({ t: 'role', role: 'so6+', scope: 'all' }, false), '');
  assert.notEqual(F0._slotErr({ t: 'role', role: 'so7+', scope: 'all' }, false), '', 'S7 does not exist');
  const en = (await arApp(W, 'E2', 'en')).F;
  assert.equal(en._slotL({ t: 'role', role: 'so3+', scope: 'all' }), 'S Office S3 or above');

  const gm = await arApp(W, 'E2');
  await gm.page0();
  gm.h.kind('reimburse'); await settle();
  gm.h.sAdd('d'); gm.h.pk('role', 'so3+');
  let h = gm.root();
  assert.match(h, /<optgroup label="S の等級/);
  assert.match(h, /S Office S3 以上/); assert.match(h, /S Chef S6 だけ/);
  assert.match(h, /全社（S の等級に店の受け持ちはありません）/);
  gm.h.pk('scope', 'mine');
  assert.deepEqual(J(gm.F._pickSlot()), { t: 'role', role: 'so3+', scope: 'all' }, 'S grades are always company-wide');
  gm.h.pkOk();
  gm.h.save(); await settle();
  gm.h.note('S3 以上を足した'); gm.h.activate(); await settle();
  const k = (await W.state()).kinds.find(x => x.kind === 'reimburse');
  assert.ok(k.active, JSON.stringify(gm.toasts));
  const st = k.active.def.default.stages;
  assert.deepEqual(st[st.length - 1], STAGE({ t: 'role', role: 'so3+', scope: 'all' }));
  // 申請して、前の段を通したあと、S Office S3 の人（E4）が承認する
  let r = await W.subOk('E6', 'reimburse', 'S1');
  for (let i = 0; i < st.length - 1; i++) { const a = await W.approve('E2', r); assert.equal(a.status, 200, JSON.stringify(a.body)); r = a.body; }
  const last = await W.fresh(r);
  assert.ok(last.route.stages[st.length - 1].slots[0].names.includes('Oli Office'));
  const done = await W.approve('E4', last); assert.equal(done.status, 200, JSON.stringify(done.body)); assert.equal(done.body.status, 'approved');
  // 役割の人の一覧：S の「だけ」の行（人がいるときだけ）・「以上」の行は出さない
  gm.h.tab('roles'); await settle();
  h = gm.root();
  assert.match(h, /S Office S3 だけ/); assert.match(h, /S Chef S4 だけ/);
  assert.doesNotMatch(h, /以上<\/b>/);
});

/* ---------------------------------------------------------------- 2. 画面の表示 */
function between(a, b) { const i = html.indexOf(a), j = html.indexOf(b, i); assert.ok(i >= 0 && j > i, a); return html.slice(i, j); }
function fnFrom(name) { const s = html.indexOf('\nfunction ' + name + '('); assert.ok(s >= 0, name); return html.slice(s + 1, html.indexOf('\n}', s + 1) + 2); }
const NAV_BLOCK = between('\nconst NAV_ITEMS = [', '\nvar curGroup = null;');
const ROLE_BLOCK = between('\nconst ROLE_CONFIG = {', '\nconst NAV_ITEMS = [');
const PV_BLOCK = between('/* ==== FUNERGY_PV（v1193', '/* ==== FUNERGY_PV end ==== */');
const EMPS = [{ id: 'e11', name: 'General M', role: 'gm', title: 'G6' }, { id: 'eoc', name: 'Oscar', role: 'office_crew', title: 'Office Crew', store: 'OFFICE' },
  { id: 'ehc', name: 'Hal Head', role: 'chef', title: 'Head Chef', store: 'F01' }, { id: 'e3', name: 'G3 Leader', role: 'sl', title: 'G3', store: 'F01' }];
function pvApp(o = {}) {
  const c = {
    curRole: o.role || 'gm', curRealRole: o.role || 'gm', curStore: 'OFFICE', curStoreLogin: false, curUserName: o.user || 'General M', curLang: 'ja', curPage: '',
    TOASTS: [], CALLS: [], SS: o.ss || null, EMPS, Date, JSON, Math, Object, Array, String, Number, Promise,
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {}, console,
  };
  vm.createContext(c);
  vm.runInContext(`
    var window = this;
    var localStorage = { _m: new Map(), getItem(k){ return this._m.has(k) ? this._m.get(k) : null; }, setItem(k, v){ this._m.set(k, String(v)); }, removeItem(k){ this._m.delete(k); } };
    var document = { visibilityState:'visible', addEventListener(){}, getElementById(){ return null; }, createElement(){ return {}; } };
    var MASTER_ADMINS = [];
    var SUPABASE_URL = 'https://db.example.test', SUPABASE_ANON = 'anon-key', SS_FN = '/functions/v1/secure-state';
    function AbortController(){ this.signal = {}; this.abort = function(){}; }
    async function fetch(){ throw new Error('offline'); }
    function t(ja, en){ return curLang === 'en' ? en : ja; }
    function showToast(m){ TOASTS.push(m); }
    function ls(k, d){ return d; }
    function lsSet(){}
    function getRoleHide(){ return []; }
    function getEmployees(){ return EMPS; }
    function getVisibleStores(){ return []; }
    function activeStores(){ return []; }
    function escapeHtml(s){ return String(s==null?'':s); }
    function gradeOf(title){ var m = /^G(\\d)/.exec(String(title||'')); return m ? 'G' + m[1] : ''; }
    function gradeNum(g){ return g ? (parseInt(String(g).replace('G',''))||0) : 0; }
    function myGradeNum(){ return parseInt(String(myGradeKey()).slice(1), 10) || 1; }
    function isOpSyncKey(k){ return /^(m_|spl_)/.test(k); }
    var _SPLIT_KEYS = {}, SUPA_MASTER_MAP = {}, SUPA_SETTING_KEYS = [], SUPA_SETTING_PREFIX = [];
    async function ssCall(p){ CALLS.push(p); return SS ? SS(p) : { status:400, error:'unknown_action' }; }
    ${ROLE_BLOCK}
    ${NAV_BLOCK}
    ${between('\nfunction isPageHiddenForMe(', '\nvar curSLName')}
    ${fnFrom('canAccessStaffMaster')}
    ${fnFrom('canAccessKpiMaster')}
    ${fnFrom('isKpiSM')}
    ${fnFrom('canSeeDashboard')}
    ${PV_BLOCK}
  `, c);
  return c;
}
const run = (c, code) => vm.runInContext(code, c);
const full = (extra, doc) => p => p.action === 'pv_full' ? { ok: true, j: Object.assign({ pvfn: 1, ver: doc ? 2 : 0, tabok: 1, pv: doc ? { ver: 2, at: '2026-11-30T00:00:00Z', by_name: 'General M', doc } : null }, extra) }
  : p.action === 'pv_save' ? { ok: true, j: { ok: true, ver: doc ? 3 : 1 } } : { status: 400, error: 'unknown_action' };

test('screen visibility editor: S columns only with sok; S Office / S Chef switch shows 6 columns; starting values; not saved until saved', async () => {
  const old = pvApp({ ss: full({}) });
  run(old, 'FUNERGY_PV.editorHtml()'); await settle(8);
  assert.ok(!J(run(old, 'FUNERGY_PV._editCols()')).some(c => /^s[oc]\d$/.test(c)), 'an older function: no S columns');
  assert.ok(!Object.keys(J(run(old, 'FUNERGY_PV._E().draft')).cols).some(c => /^s[oc]\d$/.test(c)));

  const c = pvApp({ ss: full({ sok: 1, sasg: { eoc: 'so3', ehc: 'sc4' } }) });
  run(c, 'FUNERGY_PV.editorHtml()'); await settle(8);
  const cols = J(run(c, 'FUNERGY_PV._editCols()'));
  assert.deepEqual(cols.filter(x => /^s[oc]\d$/.test(x)), ['so1', 'so2', 'so3', 'so4', 'so5', 'so6']);
  run(c, "FUNERGY_PV.h.sfam('sc')");
  assert.deepEqual(J(run(c, 'FUNERGY_PV._editCols()')).filter(x => /^s[oc]\d$/.test(x)), ['sc1', 'sc2', 'sc3', 'sc4', 'sc5', 'sc6']);
  const d = J(run(c, 'FUNERGY_PV._E().draft'));
  assert.ok(pvCheck(d), 'the server takes the first document');
  assert.deepEqual(d.cols.so1, d.cols.acct, 'S Office S1 starts as today\'s accounting/office column');
  assert.deepEqual(d.cols.sc2, d.cols.chef, 'S Chef S2 starts as today\'s Head Chef column');
  const S_VIEW = J(run(c, 'FUNERGY_PV.S_VIEW'));
  for (const p of S_VIEW) if (d.cols.so3['p:' + p] !== undefined || d.cols.acct['p:' + p] !== undefined) assert.equal(d.cols.so3['p:' + p], 's', 'so3 ' + p);
  assert.equal(d.cols.so3['p:dashboard'], 's');
  const h = run(c, 'FUNERGY_PV.editorHtml()');
  assert.match(h, /S の列：/); assert.match(h, /S Chef S4/);
  // 人の数は関数が決めた S の列で数える
  const staff = J(run(c, 'FUNERGY_PV._E()')).sasg;
  assert.deepEqual(staff, { eoc: 'so3', ehc: 'sc4' });
  assert.equal(run(c, "FUNERGY_PV._pvColOf(getEmployees()[1], FUNERGY_PV._E().sasg)"), 'so3');
  assert.equal(run(c, "FUNERGY_PV._pvColOf(getEmployees()[2], FUNERGY_PV._E().sasg)"), 'sc4');
  assert.equal(run(c, "FUNERGY_PV._pvColOf(getEmployees()[3], FUNERGY_PV._E().sasg)"), 'g3');
  assert.equal(run(c, "FUNERGY_PV._pvColOf({ id:'eoc', role:'office_crew' }, { eoc:'sc2' })"), 'acct', 'a mismatched family keeps today\'s column');

  // 保存してある中身に S の列が無い：下書きにだけ初めの値（変えた印・お知らせ）・保存すると入る
  const saved = [];
  const DOC0 = { v: 1, off: false, cols: { acct: { 'p:budget': 's' }, chef: { 'p:menu': 's' } }, people: {}, only: {} };
  const e = pvApp({ ss: p => { if (p.action === 'pv_save') saved.push(p); return full({ sok: 1, sasg: {} }, DOC0)(p); } });
  run(e, 'FUNERGY_PV.editorHtml()'); await settle(8);
  assert.equal(J(run(e, 'FUNERGY_PV._E().sseed')).length, 12);
  assert.equal(J(run(e, 'FUNERGY_PV._E().base')).cols.so1, undefined, 'the saved document is unchanged');
  assert.deepEqual(J(run(e, 'FUNERGY_PV._E().draft')).cols.so1, DOC0.cols.acct);
  assert.match(run(e, 'FUNERGY_PV.editorHtml()'), /S の列はまだ保存されていません/);
  run(e, "FUNERGY_PV.h.reason('S の列を入れる'); FUNERGY_PV.h.save()"); await settle(8);
  assert.equal(saved.length, 1); assert.ok(saved[0].doc.cols.so6 && saved[0].doc.cols.sc1); assert.ok(pvCheck(saved[0].doc));
  assert.equal(J(run(e, 'FUNERGY_PV._E().sseed')).length, 0);
});

test('signed-in S people: pv_get scol picks the S column only when the document has it and the family matches', async () => {
  const ans = (scol, cols) => p => p.action === 'pv_get' ? { ok: true, j: { pvfn: 1, sfn: 1, pv: { ver: 4, at: '', cols, mine: {}, only: {}, scol } } } : { status: 400 };
  const cols = { acct: { 'p:dashboard': 'h' }, so3: { 'p:dashboard': 's' }, chef: {}, sc4: { 'p:monthly': 's' } };
  const oc = pvApp({ role: 'office_crew', user: 'Oscar', ss: ans('so3', cols) });
  run(oc, 'FUNERGY_PV.afterLogin()'); await settle(8);
  assert.equal(run(oc, 'FUNERGY_PV._myCol()'), 'so3');
  const hc = pvApp({ role: 'chef', user: 'Hal Head', ss: ans('sc4', cols) });
  run(hc, 'FUNERGY_PV.afterLogin()'); await settle(8);
  assert.equal(run(hc, 'FUNERGY_PV._myCol()'), 'sc4');
  // 中身にまだ S の列が無い → 今の列
  const no = pvApp({ role: 'office_crew', user: 'Oscar', ss: ans('so5', cols) });
  run(no, 'FUNERGY_PV.afterLogin()'); await settle(8);
  assert.equal(run(no, 'FUNERGY_PV._myCol()'), 'acct');
  // 前の版の関数（scol なし）・家族が合わない → 今の列
  const pre = pvApp({ role: 'office_crew', user: 'Oscar', ss: ans(undefined, cols) });
  run(pre, 'FUNERGY_PV.afterLogin()'); await settle(8);
  assert.equal(run(pre, 'FUNERGY_PV._myCol()'), 'acct');
  const mis = pvApp({ role: 'chef', user: 'Hal Head', ss: ans('so3', cols) });
  run(mis, 'FUNERGY_PV.afterLogin()'); await settle(8);
  assert.equal(run(mis, 'FUNERGY_PV._myCol()'), 'chef');
  // GM は列なし（今まで）
  const gm = pvApp({ ss: ans('so3', cols) });
  run(gm, 'FUNERGY_PV.afterLogin()'); await settle(8);
  assert.equal(run(gm, 'FUNERGY_PV._myCol()'), null);
});

/* ---------------------------------------------------------------- 3. 従業員マスターの Q4 の欄 */
const CSQ4 = cut('/* ==== FUNERGY_CSQ4 gen begin ==== */', '/* ==== FUNERGY_CSQ4 gen end ==== */');
const CS4 = cut('/* ==== FUNERGY_CS4 begin ==== */', '/* ==== FUNERGY_CS4 end ==== */');
function csApp(o = {}) {
  const calls = [], toasts = [], els = {};
  const el = id => els[id] || (els[id] = { id, innerHTML: '', value: '' });
  const c = {
    curUserName: o.user || 'Gina Manager', curRole: o.role || 'gm', curRealRole: o.role || 'gm', curStoreLogin: null, curPage: 'staff_master',
    _ssGen: 1, console, Intl, Date, JSON, Math, Promise, Object, Array, String, Number, BigInt, RegExp, Error, isFinite,
  };
  c.window = c;
  c.bizToday = () => '2026-11-30';
  c.t = ja => ja;
  c.showToast = (m, k) => toasts.push([m, k]);
  c.setTimeout = () => 0; c.clearTimeout = () => {};
  c.matchMedia = () => ({ matches: false });
  c.addEventListener = () => {};
  c.document = { getElementById: id => (id === 'e-cs4-box' || id === 'e-role') ? el(id) : null, addEventListener: () => {}, activeElement: null, visibilityState: 'visible' };
  c.renderPage = () => {};
  c.getEmployees = () => [{ id: 'E-AL', name: 'Ada Lead', role: 'office', title: 'Accounting Leader' }, { id: 'E-1', name: 'Kai One', role: 'crew', title: 'Crew' }];
  c.gradeOf = t => ({ 'Accounting Leader': 'G3', 'Office Manager': 'G4', 'Crew Leader': 'G2', 'Head Chef': 'G4', 'Store Manager': 'G4', Crew: 'G1' })[t] || '';
  c.gradeNum = g => g ? (parseInt(String(g).replace('G', '')) || 0) : 0;
  c.SPECIALIST_TITLE_DEPT = { 'Accounting Leader': '経理', 'Office Manager': '経理', 'Head Chef': '調理' };
  c.ghQRange = () => ({ q: '2026-Q4', qs: '2026-10-01', qe: '2026-12-31', n: 92 });
  c.ghRecs = emp => emp === 'E-1' ? [{ d: '2026-11-15', g: 'G2', from: 'G1', src: 'promo' }] : [];
  c.GH_SRC = { promo: '自動：昇格申請の承認' };
  c.ssCall = async p => { calls.push(J(p)); return c._reply ? c._reply(p) : { legacy: true }; };
  vm.createContext(c);
  vm.runInContext(CSQ4, c);
  vm.runInContext(CS4, c);
  return { c, calls, toasts, box: () => el('e-cs4-box').innerHTML, el };
}
const ROW = (emp, name, o = {}) => Object.assign({ emp, name, store: 'OFFICE', title: '', role: 'office', grade: 'G3', out: false, suggest: null, assign: null, open: null, published: null, reqs: 0, can: { assign: true } }, o);

test('employee master Q4 box: shows today and the title suggestion; nothing changes until pressed; saves with the version; refuses while open', async () => {
  const S = csApp();
  let rows = [ROW('E-AL', 'Ada Lead', { suggest: { system: 'S_OFFICE', grade: 'S3', type: null, from: 'dept' } }),
    ROW('E-1', 'Kai One', { assign: { system: 'G', grade: 'G2', type: 'Server中心', ver: 4, at: '2026-11-20T00:00:00Z', by_name: 'Gina Manager' }, role: 'crew' })];
  S.c._reply = p => {
    if (p.action === 'cs4_roster') return { ok: true, j: { period: '2026-Q4', rows } };
    if (p.action === 'cs4_assign') {
      const it = p.items[0];
      rows = rows.map(r => r.emp === it.emp ? Object.assign({}, r, { assign: { system: it.system, grade: it.grade, type: it.type, ver: (r.assign ? r.assign.ver : 0) + 1, at: '2026-11-30T00:00:00Z', by_name: 'Gina Manager' } }) : r);
      return { ok: true, j: { ok: true, rows: [] } };
    }
    if (p.action === 'cs4_me') return { ok: true, j: { state: 'none' } };
    return { status: 400, error: 'unknown_action' };
  };
  const F = S.c.FUNERGY_CS4;
  assert.ok(F.eb, 'the box API exists');
  same(F._titleSuggest('Accounting Leader', ''), { system: 'S_OFFICE', grade: 'S3', type: null });
  same(F._titleSuggest('Head Chef', ''), { system: 'S_CHEF', grade: 'S4', type: null });
  same(F._titleSuggest('Prep', ''), { system: 'PREP', grade: null, type: null });
  same(F._titleSuggest('Store Manager', ''), { system: 'G', grade: 'G4', type: '店長' });

  await F.eb.open('E-AL', 'Accounting Leader', '経理'); await settle(8);
  let h = S.box();
  assert.match(h, /Career Score 2026 Q4/); assert.match(h, /今：<b>未設定<\/b>/);
  assert.match(h, /肩書「Accounting Leader」の候補/);
  assert.match(h, /承認のルートでは「S Office S3 だけ」と「S Office S1〜S3 以上」/, 'permission preview from the suggestion');
  F.eb.save(); await settle(8);
  assert.deepEqual(S.calls.filter(x => x.action === 'cs4_assign').map(x => x.items), [[{ emp: 'E-AL', system: 'S_OFFICE', grade: 'S3', type: null, expect: 0 }]]);
  h = S.box();
  assert.match(h, /今：S Office・経理・人事 · S3/);

  // 肩書を変えても系統は変わらない（候補だけ）。押すと欄だけ変わる（保存はまだ）
  const n0 = S.calls.length;
  F.eb.title('Office Manager', '経理');
  h = S.box();
  assert.match(h, /肩書「Office Manager」の候補：<b>S Office・経理・人事 · S4<\/b>/);
  assert.match(h, /S Office・経理・人事 S4 にする/);
  assert.equal(S.calls.length, n0, 'no call by a title change');
  F.eb.useSug();
  assert.match(S.box(), /<option value="S4" selected>/);
  F.eb.save(); await settle(8);
  assert.deepEqual(S.calls.filter(x => x.action === 'cs4_assign').at(-1).items, [{ emp: 'E-AL', system: 'S_OFFICE', grade: 'S4', type: null, expect: 1 }], 'the version from the row');

  // G の人：担当型が要る・グレード履歴（Q4）が見える
  await F.eb.open('E-1', 'Crew', ''); await settle(8);
  h = S.box();
  assert.match(h, /今：G（店舗） · G2 · Server中心/);
  assert.match(h, /2026-11-15/); assert.match(h, /G1 → G2/);
  F.eb.set('grade', 'G3'); F.eb.set('type', ''); h = S.box();
  assert.match(h, /等級と担当型を選んでください/);
  // 評価中は変えない
  rows = rows.map(r => r.emp === 'E-1' ? Object.assign({}, r, { open: { status: 'draft' } }) : r);
  F.eb.reload(); await settle(8);
  h = S.box();
  assert.match(h, /評価中（入力中）なので変えられません/);
  assert.doesNotMatch(h, /Q4 の評価表を保存/);
  // 関数が open で断ったとき
  rows = rows.map(r => r.emp === 'E-1' ? Object.assign({}, r, { open: null }) : r);
  S.c._reply = (p => { const f = S.c._reply; return q => q.action === 'cs4_assign' ? { status: 409, error: 'open' } : f(q); })();
  F.eb.reload(); await settle(8);
  F.eb.set('type', 'Kitchen中心'); F.eb.save(); await settle(8);
  assert.ok(S.toasts.some(t => /評価中のため変えられません/.test(t[0])), JSON.stringify(S.toasts));
});

test('employee master Q4 box: only the GM and CEO; read-only rows say so', async () => {
  const A = csApp({ role: 'am', user: 'Ami Area' });
  A.c._reply = () => ({ ok: true, j: { rows: [] } });
  await A.c.FUNERGY_CS4.eb.open('E-AL', 'Accounting Leader', ''); await settle(8);
  assert.equal(A.box(), '', 'an AM gets no box');
  assert.equal(A.calls.length, 0);
  const G = csApp();
  G.c._reply = p => p.action === 'cs4_roster' ? { ok: true, j: { rows: [ROW('E-AL', 'Ada Lead', { can: {} })] } } : { status: 400 };
  await G.c.FUNERGY_CS4.eb.open('E-AL', 'Accounting Leader', ''); await settle(8);
  assert.match(G.box(), /見るだけ（変えられるのは GM・CEO）/);
  assert.doesNotMatch(G.box(), /Q4 の評価表を保存/);
});

test('the page wires the box into the employee master and the Career Score list points there', () => {
  assert.match(html, /id="e-cs4-box"/);
  assert.match(html, /FUNERGY_CS4\.eb\.open\(e\.id, e\.title\|\|'', e\.career\|\|''\)/);
  assert.match(html, /FUNERGY_CS4\.eb\.title\(title,/);
  assert.match(CS4, /（従業員マスター）<\/button>/);
  assert.doesNotMatch(CS4, /提案のまま評価表を決める（' \+ bulk\.length/);
  const av = (html.match(/\nconst APP_VERSION = '(\d+)';/) || [])[1];
  const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  assert.ok(Number(av) >= 1243, av); assert.equal((sw.match(/\nconst SW_BUILD = '(\d+)';/) || [])[1], av);
});
function same(a, b, m) { assert.deepEqual(J(a), b, m); }
