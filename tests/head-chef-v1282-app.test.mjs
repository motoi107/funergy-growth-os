// v1282 Head Chef Dashboard（UI案123「案2 を直した版」：Moto さん 12/24 23:49・12/25 09:02「1.5％以上の乖離で高い」・09:03 HST）。
// The app’s real functions of index.html in a VM, synthetic numbers only (no production data):
//  the marks (at or below target / under +1.5 pt / +1.5 pt or more, decided on the figures shown), one month at a time from the bar above,
//  confirmed months = the accounting PL, estimates = purchases ÷ sales, money only for estimates, no figure is never shown as 0% or good,
//  the store’s row (bars, purchases that moved, trend, last visit, next check), one record form, one open check per store, drafts, who may write,
//  the review with the same marks, Japanese and English.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const SRC = fs.readFileSync(process.env.FUNERGY_INDEX || new URL('../index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
function fnSrc(name) {
  const m = new RegExp('^(async )?function ' + name.replace(/\$/g, '\\$') + '\\(', 'm').exec(SRC);
  if (!m) throw new Error('function not found: ' + name);
  let i = SRC.indexOf('{', m.index), depth = 0, q = null, tpl = [];
  for (; i < SRC.length; i++) {
    const ch = SRC[i], nx = SRC[i + 1];
    if (q) { if (ch === '\\') { i++; continue; } if (q === '`' && ch === '$' && nx === '{') { tpl.push(depth); depth++; q = null; i++; continue; } if (ch === q) q = null; continue; }
    if (ch === '/' && nx === '/') { i = SRC.indexOf('\n', i); continue; }
    if (ch === '/' && nx === '*') { i = SRC.indexOf('*/', i) + 1; continue; }
    if (ch === "'" || ch === '"' || ch === '`') { q = ch; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (tpl.length && depth === tpl[tpl.length - 1]) { tpl.pop(); q = '`'; continue; } if (depth === 0) return SRC.slice(m.index, i + 1); }
  }
  throw new Error('unterminated: ' + name);
}
const between = (a, b) => { const i = SRC.indexOf(a), j = SRC.indexOf(b, i); assert.ok(i >= 0 && j > i, a); return SRC.slice(i, j + b.length); };
const run = (c, code) => vm.runInContext(code, c);
const plain = v => JSON.parse(JSON.stringify(v));
const J = v => JSON.stringify(v);
const REAL = ['_mdFcInvByDay', 'mdFcDayMap', '_mdFcIso', '_mdFcUsd', 'isoLocalDate', 'isoOf', 'parseJaDate', '_invDate', '_invStoreIds', 'fcCostPurposes', '_fcInCost',
  'k2On', 'k2DefaultOn', 'k2ExplicitTarget', 'k2Resolved', 'k2TgtField', 'k2YmAdd', 'k2Period', '_k2Num', 'getStoreKpiOverride', 'getKpiManual', '_kpiManualRaw', 'kpiManualKey',
  'monthInvoiceCostYm', 'monthPurchaseCostYm', 'monthTransferNetYm', 'dateInYm', 'getPurchases', 'getIngTransfers', 'foodCostOf', 'daysOfYm',
  '_meetKpiDef', 'getMeetThreshold', '_meetHasAct', '_meetPtGap', '_meetStatus', '_meetPlKpi', '_meetPlProv'];

function device(o = {}) {
  const c = vm.createContext({ console, Math, Date, JSON, Number, String, Array, Object, isFinite, isNaN, parseInt, parseFloat, RegExp, Promise, setTimeout, clearTimeout });
  run(c, `var window = this; var STORE = {}; var TODAY = ${J(o.today || '2026-12-20')};
    var ACTS = {}, EVENTS = {}, CLOSED = {}, IPS = {}, IPS_WHY = {}, FC = {}, TOASTS = [], RENDERED = [], CONFIRMS = [], CONFIRM_ANSWER = true, DOM = {};
    var curLang = ${J(o.lang || 'ja')}, curRole = ${J(o.role || 'chef')}, curStoreLogin = false, curPage = 'hc_dash';
    function t(ja, en){ return curLang === 'en' ? en : ja; }
    function ls(k, d){ return Object.prototype.hasOwnProperty.call(STORE, k) ? JSON.parse(JSON.stringify(STORE[k])) : d; }
    function lsSplitRO(k){ return ls(k, []); }
    function v1136Moved(){ return true; }
    function bizToday(){ return TODAY; } function curYm(){ return TODAY.slice(0, 7); }
    function _mdMemo(ns, key, make){ return make(); }
    function getDailyActuals(sid){ return ACTS[sid] || {}; }
    function dayEventsFor(sid, dt){ return (EVENTS[sid] && EVENTS[sid][dt]) || []; }
    function dayClosureMode(sid, dt, dow){ return (CLOSED[sid] && CLOSED[sid][dt]) || null; }
    function ipsLink(sid, ym){
      if (ym < '2026-10') return null;
      if (IPS_WHY[sid + '|' + ym]) return { ok:false, why:IPS_WHY[sid + '|' + ym] };
      var d = IPS[ym]; if (!d || !d.stores[sid]) return { ok:false, why:'not_intake' };
      var a = 0; d.stores[sid].docs.forEach(function(x){ if (x.cat === 'A') a += x.cost; });
      return { ok:true, confirmed:a/100, manual:monthInvoiceCostYm(sid, ym, { noDrive:true }), closed:false };
    }
    function ipsMonth(ym){ return IPS[ym] || null; }
    function _ipsHas(o, k){ return !!o && Object.prototype.hasOwnProperty.call(o, k); }
    function wrFoodBuy(sid, ym){ return { total:0, days:{} }; }
    function getFcMonthly(sid, ym){ return FC[sid + '|' + ym] || {}; }
    function isDrinkRateStore(){ return false; } function isTotoyaStore(){ return false; }
    var STORES_ALL = [{ id:'F01', name:'ToriTon', active:true }, { id:'F02', name:'Tenkichi', active:true }, { id:'F04-K', name:'Totoya Kaimuki', active:true },
      { id:'F05', name:'Marujuu', active:true }, { id:'F06', name:'LaLa', active:true, openDate:'2026-09-19' }];
    function activeStores(){ return STORES_ALL.filter(function(s){ return s.active; }); }
    function getStoresAll(){ return STORES_ALL; }
    function showToast(m, k){ TOASTS.push(String(m)); }
    function renderPage(p){ RENDERED.push(p); }
    function go(p){ curPage = p; }
    function mrAuthKey(){ return 'pin|p:E10'; } function mrAuthNow(){ return { via:'pin', key:'p:E10', tok:'x' }; } function mrPinExpired(){ return false; }
    var CALLS = []; function mrAPI(p){ return new Promise(function(res, rej){ CALLS.push({ p:JSON.parse(JSON.stringify(p)), res:res, rej:rej }); }); }
    function ERR(code){ return Object.assign(new Error(code), { code:code }); }
    function ccCanSeePlan(){ return curRole === 'gm' || curRole === 'ceo' || curRole === 'chef'; }
    var document = { head:null, getElementById:function(id){ return DOM[id] || null; } };
    window.confirm = function(m){ CONFIRMS.push(String(m)); return CONFIRM_ANSWER; };`);
  run(c, SRC.match(/^function escapeHtml\(s\)\{[^\n]*\}$/m)[0]);
  run(c, SRC.match(/^var MEET_KPI_DEF=\[[\s\S]*?\n\];$/m)[0] + '\n' + SRC.match(/^var MEET_ZERO_OK = .*$/m)[0]);
  run(c, REAL.map(fnSrc).join('\n'));
  run(c, between('/* FUNERGY_HC start */', '/* FUNERGY_HC end */'));
  return c;
}
const set = (c, k, v) => run(c, `STORE[${J(k)}] = ${J(v)};`);
const pl = (c, ym, rows) => { const all = run(c, `ls('pl_public', {})`) || {}; all[ym] = Object.assign(all[ym] || {}, rows); set(c, 'pl_public', all); };
const target = (c, sid, v) => { const o = run(c, `ls('m_store_kpi', {})`) || {}; o[sid] = Object.assign(o[sid] || {}, { foodCost: v }); set(c, 'm_store_kpi', o); };
// sales and purchases the same every day of a month (through opt.until)
function month(c, sid, ym, sales, purch, opt = {}) {
  const days = run(c, `daysOfYm(${J(ym)}).map(function(d){ return d.date; })`);
  const acts = run(c, `ACTS[${J(sid)}] || {}`), docs = [];
  for (const d of days) { if (opt.until && d > opt.until) continue; if (sales != null) acts[d] = { actual: sales }; if (purch) docs.push({ d, cost: Math.round(purch * 100), cat: 'A' }); }
  run(c, `ACTS[${J(sid)}] = ${J(acts)};`);
  run(c, `IPS[${J(ym)}] = IPS[${J(ym)}] || { stores:{} }; IPS[${J(ym)}].stores[${J(sid)}] = { docs: ${J(docs)} };`);
}
// PL rate × 1% of sales = cogs (all synthetic)
const RATES = { F01: [23.0, 22.5, 23.5, 22.8, 22.0], F02: [33.0, 32.5, 34.0, 36.0, 32.0], 'F04-K': [31.0, 30.0, 33.5, 35.0, 33.0], F05: [24.0, 24.5, 26.0, 25.0, 27.0], F06: [null, null, 30.0, 29.0, 28.0] };
const SALES = { F01: 50000, F02: 40000, 'F04-K': 30000, F05: 20000, F06: 10000 };
const MONTHS = ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11'];
let seq = 0;
const uid = () => '00000000-0000-4000-8000-' + String(++seq).padStart(12, '0');
const P = (sid, day, decision, o = {}) => ({ id: uid(), store_id: sid, day, decision, summary: o.summary || decision + ' ' + sid, facts: o.facts || '', done: o.done || '', next_date: o.next_date || null, next_what: o.next_what || '',
  next_how: o.next_how || '', follow: o.follow || [], extra: o.extra || {}, author_name: 'Chef Test', version: 1, mine: true, created_at: day + 'T20:00:00Z' });
// an action of v1275–1281 (the board is gone; what was written stays readable)
const A = (sid, status, o = {}) => Object.assign({ id: uid(), store_id: sid, kind: o.kind || 'measure', note: o.note == null ? '' : o.note, due: o.due || '2026-12-27', status, result: o.result || null, result_note: o.result_note || '',
  day: o.day || '2026-12-01', started_on: o.started_on || null, done_on: o.done_on || null, dropped_on: null, author_name: 'Chef Test', updated_by: 'Chef Test', version: o.version || 1 }, o.extra || {});
function scene(o = {}) {
  const c = device(o);
  for (const [sid, rs] of Object.entries(RATES)) rs.forEach((r, i) => { if (r != null) pl(c, MONTHS[i], { [sid]: { sales: SALES[sid], cogs: Math.round(SALES[sid] * r) / 100 } }); });
  target(c, 'F01', 24); target(c, 'F02', 29.5); target(c, 'F04-K', 32); target(c, 'F05', 25); target(c, 'F06', 25);
  // December to yesterday (12/19): $2,000 a day, purchases 24% / 30% / 33% / 26% / 25%
  month(c, 'F01', '2026-12', 2000, 480); month(c, 'F02', '2026-12', 2000, 600); month(c, 'F04-K', '2026-12', 2000, 660); month(c, 'F05', '2026-12', 2000, 520); month(c, 'F06', '2026-12', 2000, 500);
  return c;
}
const PATROLS = () => [P('F02', '2026-12-08', 'change', { summary: '天ぷらの衣が厚い日がある', facts: '揚げ油の交換が早い' }), P('F04-K', '2026-12-15', 'check', { summary: '盛り付けの量を確かめる', next_date: '2026-12-22', next_what: '5 食ずつ量る', next_how: '平均 80g±3g' }),
  P('F05', '2026-12-10', 'keep', { summary: '今のまま' }), P('F01', '2026-11-20', 'keep', { summary: '先月の記録' })];
const data = (c, o = {}) => run(c, `FHC._.setData(${J(Object.assign({ ym: '2026-12', me: { role: 'chef', user: 'u-chef', name: 'Chef Test' }, perms: { patrol: true, review: true, settings: false, reply: false, action: true },
  today: '2026-12-20', stores: [], patrols: PATROLS(), actions: [], chefs: [], settings: { score: { value: {}, version: 0 }, split: { value: {}, version: 0 } }, stamp: 'a'.repeat(32) }, o))}); FHC._.S().at = 0;`);
const tick = () => new Promise(r => setImmediate(r));
const settle = async () => { for (let i = 0; i < 8; i++) await tick(); };
const calls = c => plain(run(c, `CALLS.map(function(x){ return x.p; })`));
const last = (c, action) => { const a = calls(c).map((p, i) => [p, i]).filter(([p]) => p.action === action); return a.length ? a[a.length - 1] : [null, -1]; };
const answer = async (c, i, v) => { run(c, `CALLS[${i}].res(${J(v)})`); await settle(); };
const refuse = async (c, i, code) => { run(c, `CALLS[${i}].rej(ERR(${J(code)}))`); await settle(); };
const model = (c, ym) => plain(run(c, `(function(){ var M = FHC._.modelOf(${J(ym)}); return { ym:M.ym, now:M.now, co:M.co, pre:M.pre, rows:M.rows.map(function(r){ return { id:r.id, k:r.k, gap:r.gap, pgap:r.pgap, rate:r.rate, money:r.money, late:r.late, dec:r.dec, vis:r.vis.length, mode:r.n.mode, state:r.n.state }; }) }; })()`));
const row = (M, sid) => M.rows.find(r => r.id === sid);

test('the marks: at or below the target / under +1.5 pt / +1.5 pt or more, decided on the figures shown (0.1 steps); one line shared with the meeting tab (v1283)', () => {
  const c = scene(); data(c);
  const j = (r, t) => run(c, `FHC._.judge(${r}, ${t})`), g = (r, t) => run(c, `FHC._.gapOf(${r}, ${t})`);
  assert.deepEqual([j(32, 32), j(31.9, 32), j(32.1, 32), j(33.4, 32), j(33.5, 32), j(40, 32)], ['ok', 'ok', 'warn', 'warn', 'miss', 'miss']);
  assert.deepEqual([j(33.46, 32), g(33.46, 32)], ['miss', 1.5], 'shown as 33.5% and +1.5pt → high (never “+1.5pt” and “a little high”)');
  assert.deepEqual([j(33.44, 32), g(33.44, 32)], ['warn', 1.4]);
  assert.deepEqual([j(32.04, 32), g(32.04, 32)], ['ok', 0], 'shown as 32.0% → on target');
  assert.deepEqual([j('null', 32), j(32, 'null')], ['none', 'none']);
  assert.equal(run(c, `_meetStatus('fc', 33.5, 32, true)`), 'miss', 'v1283: the meeting tab says the same');
  set(c, 'meeting_kpi_thresholds', { fc: { green: 100, yellow: 101 } });
  assert.deepEqual([j(33.4, 32), j(33.5, 32)], ['warn', 'miss'], 'a % saved by an older version is not read as points');
  set(c, 'meeting_kpi_thresholds', { fc_pt: { yellow: 2 } });
  assert.deepEqual([j(33.9, 32), j(34, 32), run(c, `_meetStatus('fc', 33.9, 32, true)`), run(c, `_meetStatus('fc', 34, 32, true)`)], ['warn', 'miss', 'warn', 'miss'], 'the meeting tab’s setting moves both');
  assert.ok(run(c, `FHC.render()`).includes('+2.0pt 以上＝高い'));
});

test('a confirmed month: every store on the accounting PL with its mark, the group on Σ cogs ÷ Σ sales against the sales-weighted target; rate only, no money; a store not open yet is not listed', () => {
  const c = scene(); data(c, { ym: '2026-11' });
  const M = model(c, '2026-11');
  assert.deepEqual(['F01', 'F02', 'F04-K', 'F05', 'F06'].map(s => [row(M, s).k, row(M, s).gap, row(M, s).mode]), [['ok', -2, 'final'], ['miss', 2.5, 'final'], ['warn', 1, 'final'], ['miss', 2, 'final'], ['miss', 3, 'final']]);
  for (const r of M.rows) assert.equal(r.money, null);
  const cogs = 11000 + 12800 + 9900 + 5400 + 2800, sales = 150000, tgt = (24 * 50000 + 29.5 * 40000 + 32 * 30000 + 25 * 20000 + 25 * 10000) / sales, r1 = v => Math.round(v * 10) / 10;
  assert.deepEqual([M.co.mode, M.co.v, M.co.k, M.co.money], ['final', r1(cogs * 100 / sales), 'warn', null]); assert.equal(M.co.t.toFixed(4), tgt.toFixed(4)); assert.equal(M.co.gap, r1(r1(cogs * 100 / sales) - r1(tgt)));
  assert.deepEqual(['F01', 'F02', 'F05'].map(s => row(M, s).pgap), [-0.8, -4, 2], 'against October’s PL');
  const A8 = model(c, '2026-08');
  assert.deepEqual([A8.pre, A8.rows.length, A8.co.mode], [['LaLa'], 4, 'final'], 'LaLa opened in September: not a missing store in August');
  run(c, `FHC.setYm('2026-11')`); const h = run(c, `FHC.render()`);
  assert.ok(h.includes('確定（会計PL）') && h.includes('全店の会計PLの合計') && !h.includes('多い'), 'no amounts on a confirmed month');
});

test('this month: purchases ÷ sales through yesterday, marked and labelled 速報, with the money for the same sales; the group adds only stores with a figure and a target and names the rest', () => {
  const c = scene(); data(c);
  const M = model(c, '2026-12');
  assert.deepEqual(['F01', 'F02', 'F04-K', 'F05'].map(s => [row(M, s).k, row(M, s).gap]), [['ok', 0], ['warn', 0.5], ['warn', 1], ['warn', 1]]);
  const m = row(M, 'F04-K').money;   // 19 days × $2,000 × (33% − 32%)
  assert.deepEqual([m.s, m.a, Math.round(m.t), Math.round(m.d)], [38000, 12540, 12160, 380]);
  assert.equal(Math.round(M.co.money.d), Math.round(M.rows.reduce((a, r) => a + r.money.d, 0)));
  // no target · a business day without sales · purchases not fetched: no mark, no gap, never 0% and never “on target”
  const n = scene(); data(n); run(n, `delete STORE['m_store_kpi']['F01']; delete ACTS['F02']['2026-12-03']; IPS_WHY['F05|2026-12'] = 'not_loaded';`);
  const N = model(n, '2026-12');
  assert.deepEqual(['F01', 'F02', 'F05'].map(s => [row(N, s).k, row(N, s).rate == null, row(N, s).gap, row(N, s).money]), [['notgt', false, null, null], ['wait', true, null, null], ['wait', true, null, null]]);
  assert.deepEqual([N.co.n, N.co.out], [2, [{ id: 'F01', why: 'notgt' }, { id: 'F02', why: 'sales_missing' }, { id: 'F05', why: 'not_loaded' }]]);
  const h = run(n, `FHC.render()`);
  for (const s of ['目標がまだ無いので、良し悪しは出せない', '実績はまだ（売上が未入力の営業日がある）', '実績はまだ（仕入れの集計を取得中・未取得）', '差は出せない', 'ToriTon（目標が未設定）']) assert.ok(h.includes(s), s);
  assert.ok(!/>0\.0%</.test(h) && !/NaN|undefined|Infinity/.test(h));
  // a closed month whose PL is not in yet: the whole month on purchases, still an estimate
  const w = scene({ today: '2027-01-05' }); data(w, { ym: '2026-12', today: '2027-01-05' });
  const W2 = model(w, '2026-12'); assert.deepEqual([W2.co.mode, row(W2, 'F04-K').k, row(W2, 'F04-K').mode], ['flash', 'warn', 'flash']);
  run(w, `FHC.setYm('2026-12')`); assert.ok(run(w, `FHC.render()`).includes('会計PLを待っています'));
});

test('invoices still under review: a store whose mark would change with them is 集計中, never 目標内; the same for the group and its points; a mark that would not change stays', () => {
  const c = scene(); const wait = (sid, dollars, n = 1) => run(c, `for (var i = 0; i < ${n}; i++) IPS['2026-12'].stores[${J(sid)}].docs.push({ d:'2026-12-10', cat:'C', cost:${dollars === null ? 'null' : dollars * 100}, vn:'Late Co' })`);
  wait('F01', 1900); wait('F01', null); wait('F04-K', 380); wait('F06', 100);   // F01: 24.0 → 29.0 (+5.0) · F04-K: 33.0 → 34.0 (+2.0) · F06: 25.0 → 25.3
  data(c);
  const M = plain(run(c, `(function(){ var M = FHC._.modelOf('2026-12'); return { co:M.co, rows:M.rows.map(function(r){ return { id:r.id, k:r.k, kp:r.kp, gap:r.gap, vp:r.vp, pgap:r.pgap, money:r.money }; }) }; })()`));
  assert.deepEqual(['F01', 'F04-K', 'F06', 'F02'].map(s => { const r = row(M, s); return [r.k, r.kp || null, r.gap, r.vp == null ? null : Math.round(r.vp * 10) / 10]; }), [['pend', 'miss', null, 29], ['pend', 'miss', null, 34], ['pend', 'warn', null, 25.3], ['warn', null, 0.5, null]]);
  assert.deepEqual([row(M, 'F01').money, row(M, 'F01').pgap], [null, null]);
  // last month’s same days were 26.0%: 24.0% would read “down”, but with the waiting invoices it is 29.0% (up), so no direction is shown
  const u = scene(); month(u, 'F01', '2026-11', 2000, 520); data(u); assert.equal(row(model(u, '2026-12'), 'F01').pgap, -2);
  run(u, `IPS['2026-12'].stores['F01'].docs.push({ d:'2026-12-10', cat:'C', cost:190000, vn:'Late Co' })`); assert.equal(row(model(u, '2026-12'), 'F01').pgap, null);
  assert.deepEqual(plain(run(c, `FHC._.sortRows(FHC._.modelOf('2026-12')).map(function(r){ return r.id; })`)).slice(0, 3), ['F01', 'F04-K', 'F05'], 'would-be 高い first');
  let h = run(c, `FHC.render()`);
  assert.ok(/ToriTon<\/b><b class="hc-wd">集計中/.test(h) && h.includes('確認待ちを入れると <b>29.0%</b>（高い）') && h.includes('確認待ち 2 件'));
  assert.ok(new RegExp(`FHC\\.flt\\('ok'\\)"><span class="hc-tlr">.*?<b class="n">0</b>`).test(h));
  run(c, `FHC.tog('F01')`); h = run(c, `FHC.render()`);
  assert.ok(h.includes('登録の済んだ仕入れは $9,120、確認待ちの請求書 2 件（$1,900）を入れると $11,020 で <b>$1,900 多い</b>') && h.includes('うち 1 件は金額がまだ分からない'));
  assert.deepEqual(plain(run(c, `FHC._.trendOf('F01', '2026-12')[5].k`)), 'pend', 'the trend’s last point says the same');
  const sn = plain(run(c, `FHC._.makeSnap('2026-12')`)).stores.find(s => s.id === 'F01'); assert.deepEqual([sn.k, Math.round(sn.act_p)], ['pend', 29], 'and the submitted version keeps it');
  // the group: only when the total’s mark would change; then no points either
  const g = scene(); target(g, 'F02', 30); target(g, 'F04-K', 33); target(g, 'F05', 26); run(g, `IPS['2026-12'].stores['F02'].docs.push({ d:'2026-12-10', cat:'C', cost:760000, vn:'Late Co' })`); data(g);
  assert.deepEqual([model(g, '2026-12').co.k, model(g, '2026-12').co.kp, model(g, '2026-12').co.gap], ['pend', 'miss', null]);
  const cost = plain(run(g, `FHC._.scoreOf('2026-12', FHC._.rowsOf('2026-12'))`)).rows.find(r => r.k === 'cost'); assert.deepEqual([cost.state, cost.pts], ['nodata', null]); assert.ok(cost.basis.ja.includes('集計中'));
});

test('how far last month’s estimate was from its P&L is shown next to this month’s estimate (group and store), only when they differ', () => {
  const c = scene(); for (const [s, v] of [['F01', 22], ['F02', 26], ['F04-K', 28], ['F05', 27], ['F06', 28]]) month(c, s, '2026-11', 1000, v * 10);
  data(c); let h = run(c, `FHC.render()`);
  assert.ok(/同じ数え方で、11月は 速報 26\.2% → 確定 27\.9%（\+1\.7pt）/.test(h), 'group');
  run(c, `FHC.tog('F02')`); h = run(c, `FHC.render()`); assert.ok(h.includes('この店の速報のくせ：11月は 速報 26.0% → 確定 32.0%（+6.0pt）'));
  run(c, `FHC.tog('F01')`); assert.ok(!run(c, `FHC.render()`).includes('この店の速報のくせ'), 'the same figure: nothing to say');
  run(c, `FHC._.S().data.ym = '2026-11'; FHC.setYm('2026-11')`); assert.ok(!run(c, `FHC.render()`).includes('同じ数え方で'), 'not on a confirmed month');
});

test('Waikiki (F03・F03-G): one accounting PL for both, so a confirmed month gives each store no mark and the group counts it once', () => {
  const c = scene(); data(c, { ym: '2026-11' });
  run(c, `STORES_ALL.push({ id:'F03', name:'FSP', active:true }, { id:'F03-G', name:'WGS', active:true });`);
  target(c, 'F03', 30); target(c, 'F03-G', 30); month(c, 'F03', '2026-11', 1000, 400); month(c, 'F03-G', '2026-11', 1000, 200);
  pl(c, '2026-11', { 'F03+F03-G': { sales: 60000, cogs: 18000 } });
  const M = model(c, '2026-11'), r1 = v => Math.round(v * 10) / 10;
  assert.deepEqual([row(M, 'F03').k, row(M, 'F03').gap, row(M, 'F03-G').k, M.co.mode, M.co.comb], ['comb', null, 'comb', 'final', true]);
  assert.equal(M.co.v, r1((41900 + 18000) * 100 / 210000));
  run(c, `FHC.setYm('2026-11')`); assert.ok(run(c, `FHC.render()`).includes('会計PLは 2 店で 1 つ'));
});

test('the list: marks by shape and word as well as colour, tiles that filter, highest cost first or most overdue first; the target line sits at the same place in every row', () => {
  const c = scene(); data(c, { patrols: PATROLS().concat([P('F01', '2026-12-01', 'check', { next_date: '2026-12-10', next_what: '在庫', next_how: '3 日分' })]) });
  const order = () => plain(run(c, `FHC._.sortRows(FHC._.modelOf('2026-12')).map(function(r){ return r.id; })`));
  assert.deepEqual(order(), ['F04-K', 'F05', 'F02', 'F01', 'F06']);
  run(c, `FHC.by('late')`); assert.equal(order()[0], 'F01', 'ten days past its check date');
  run(c, `FHC.by('high')`);
  let h = run(c, `FHC.render()`);
  assert.equal((h.match(/class="hc-rw /g) || []).length, 5);
  assert.equal(new Set([...h.matchAll(/class="hc-ml" style="left:([\d.]+)%/g)].map(x => x[1])).size, 1, 'one place for the target line');
  for (const s of ['aria-label="Totoya Kaimuki 目標原価 32.0%・実績原価 33.0%・少し高い"', '+1.0pt', '$380 多い', '確認 12/10・10 日過ぎ', '次の確認 ', '今月は未巡回', '原価が高い順', '対応が遅い順']) assert.ok(h.includes(s), s);
  const tile = (f, n) => new RegExp(`FHC\\.flt\\('${f}'\\)"><span class="hc-tlr">.*?<b class="n">${n}</b>`);
  assert.ok(tile('warn', 3).test(h) && tile('ok', 2).test(h) && tile('miss', 0).test(h) && tile('late', 1).test(h) && tile('novisit', 1).test(h));
  run(c, `FHC.flt('late')`); h = run(c, `FHC.render()`);
  assert.equal((h.match(/class="hc-rw /g) || []).length, 1); assert.ok(h.includes('「確認の期限過ぎ」の 1 店だけ'));
  run(c, `FHC.tog('F01'); FHC.flt('warn')`); assert.equal(run(c, `FHC._.S().sel`), '', 'another filter closes the store that was open');
  run(c, `FHC.flt('')`); assert.equal((run(c, `FHC.render()`).match(/class="hc-rw /g) || []).length, 5);
});

test('a store opened in its row: target and actual side by side, the purchases that moved (adding up to the change), the trend with each month’s own mark, the last visit and the next check', () => {
  const c = scene(); 
  for (const [ym, f] of [['2026-11', [0.5, 0.5]], ['2026-12', [0.7, 0.3]]]) {
    month(c, 'F04-K', ym, 2000, ym === '2026-11' ? 620 : 660);
    run(c, `(function(){ var s = IPS[${J(ym)}].stores['F04-K'], o = []; s.docs.forEach(function(d){ o.push({ d:d.d, cat:'A', vn:'Fish Co', cost:Math.round(d.cost * ${f[0]}) }, { d:d.d, cat:'A', vn:'Veg Co', cost:Math.round(d.cost * ${f[1]}) }); }); s.docs = o; })()`);
  }
  data(c);
  const cause = plain(run(c, `(function(){ var M = FHC._.modelOf('2026-12'); return FHC._.causeOf(M, M.rows.filter(function(r){ return r.id === 'F04-K'; })[0]); })()`));
  assert.deepEqual(cause.top.map(x => [x.n, Math.round(x.d * 10) / 10]), [['Fish Co', 7.6], ['Veg Co', -5.6]]);
  assert.ok(Math.abs(cause.top.reduce((a, x) => a + x.d, cause.rest) - 2) < 0.01, 'the parts add up to 33.0 − 31.0');
  run(c, `FHC.render(); FHC.tog('F04-K')`);
  let h = run(c, `FHC.render()`);
  for (const s of ['売上 $38,000 なら、原価は $12,160 まで。実績は $12,540 で <b>$380 多い</b>', 'どの仕入れが動いたか', 'Fish Co', '+7.6pt', '前回の対応', '12/15 の巡回', '次の確認 12/22（2 日後）', '平均 80g±3g', '巡回を記録', '確定した月で 3 か月続けて目標より高い']) assert.ok(h.includes(s), s);
  const T1 = plain(run(c, `FHC._.trendOf('F04-K', '2026-12')`));
  assert.deepEqual(T1.map(x => [x.ym.slice(5), x.kind, x.v, x.k]), [['07', 'final', 31, 'ok'], ['08', 'final', 30, 'ok'], ['09', 'final', 33.5, 'miss'], ['10', 'final', 35, 'miss'], ['11', 'final', 33, 'warn'], ['12', 'part', 33, 'warn']]);
  // purchases that cannot be split to the same total are not shown as a cause
  run(c, `(function(){ var f = mdFcDayMap; mdFcDayMap = function(s, y){ var o = f(s, y); if (y === '2026-12') o.inv['2026-12-01'] += 50; return o; }; })()`);
  assert.equal(run(c, `(function(){ var M = FHC._.modelOf('2026-12'); return FHC._.causeOf(M, M.rows.filter(function(r){ return r.id === 'F04-K'; })[0]); })()`), null);
});

test('the bar above: choosing a store opens its row and keeps the others in sight, 全店 closes it; the month comes from the bar and closing or changing keeps a draft', () => {
  const c = scene(); run(c, `var curStore = 'ALL';`); data(c);
  run(c, `FHC.render()`); assert.equal(run(c, `FHC._.S().sel`), '');
  run(c, `curStore = 'F05'`); let h = run(c, `FHC.render()`);
  assert.equal(run(c, `FHC._.S().sel`), 'F05'); assert.equal((h.match(/class="hc-rw /g) || []).length, 5);
  run(c, `FHC.tog('F05')`); run(c, `FHC.render()`); assert.equal(run(c, `FHC._.S().sel`), '', 'closed by hand stays closed');
  run(c, `FHC.rec('F05'); FHC.fi('facts', '書きかけ'); FHC.swYm('2026-11')`);
  assert.equal(run(c, `FHC._.S().form`), null); assert.equal(run(c, `FHC._.S().drafts['F05'].facts`), '書きかけ');
  run(c, `FHC.swYm('2026-12')`); assert.ok(run(c, `FHC.render()`).includes('書きかけの続き'), 'the row is still open, with the draft to continue');
  run(c, `FHC.rec('F05')`); assert.equal(run(c, `FHC._.S().form.facts`), '書きかけ');
  run(c, `curStore = 'ALL'; FHC.render()`); assert.equal(run(c, `FHC._.S().sel`), '');
  const sw = between('    hc_dash:{ p:', "\n"); assert.ok(sw.includes("p:'m'") && sw.includes('min:12') && sw.includes('FHC.swYm(y)') && !sw.includes('load:1'), 'the bar holds the month; no extra loading');
});

test('recording a visit: five answers on one screen; the check of last time is carried over; a result outside the standard keeps one open check (the new one), inside closes it', async () => {
  const c = scene(), k = P('F04-K', '2026-12-15', 'change', { facts: '平均 86g', done: '盛る前に量る', next_date: '2026-12-22', next_what: '10 食を実測する', next_how: '平均 80g±3g' });
  data(c, { patrols: [k] });
  run(c, `FHC.render(); FHC.rec('F04-K')`);
  let h = run(c, `FHC.render()`);
  for (const s of ['前回の対応の結果', '確認した事実', '今回したこと', '次の確認', 'あなたの判断', '1 週間後 12/27', '来月のはじめ 1/4', '解決した（次は無し）', 'value="10 食を実測する"', 'value="平均 80g±3g"']) assert.ok(h.includes(s), s);
  run(c, `FHC.save()`); assert.equal(last(c, 'hc_patrol_save')[1], -1, 'nothing is sent while answers are missing');
  h = run(c, `FHC.render()`); for (const s of ['結果を 1 つ選んでください', '分かったことを一言書いてください', '判断を 1 つ選んでください', '足りないところが 3 つあります']) assert.ok(h.includes(s), s);
  run(c, `FHC.res(${J(k.id)}, 'out'); FHC.fi('facts', '10 食の平均 84g'); FHC.fi('done', 'はかりを台の横に置いた'); FHC.fi('decision', 'change', 1); FHC.solved()`);
  run(c, `FHC.save()`); assert.equal(last(c, 'hc_patrol_save')[1], -1); assert.ok(run(c, `FHC.render()`).includes('次の確認の日を選んでください'), 'outside the standard cannot end without a next check');
  run(c, `FHC.nd('2026-12-27'); FHC.fi('decision', 'keep', 1); FHC.solved(); FHC.save()`); assert.equal(last(c, 'hc_patrol_save')[1], -1, 'not with 続ける either');
  run(c, `FHC.solved(); FHC.fi('decision', 'change', 1); FHC.nd('2026-12-27'); FHC.save()`);
  const [p, i] = last(c, 'hc_patrol_save');
  assert.deepEqual([p.patrol.summary, p.patrol.facts, p.patrol.done, p.patrol.decision, p.patrol.next_date, p.patrol.next_what, p.patrol.next_how], ['はかりを台の横に置いた', '10 食の平均 84g', 'はかりを台の横に置いた', 'change', '2026-12-27', '10 食を実測する', '平均 80g±3g']);
  assert.deepEqual(p.patrol.follow, [{ of: k.id, state: 'continue', result: '基準の外：10 食の平均 84g', next_date: '2026-12-27' }]);
  const saved = Object.assign(P('F04-K', '2026-12-20', 'change'), p.patrol, { id: uid(), follow: p.patrol.follow });
  await answer(c, i, saved);
  h = run(c, `FHC.render()`);
  assert.ok(h.includes('保存しました。次の確認は 12/27。12月の中間レビューにも入りました。'));
  const open = () => plain(run(c, `FHC._.modelOf('2026-12').rows.filter(function(r){ return r.id === 'F04-K'; })[0].s.open.map(function(x){ return [x.id, x.next]; })`));
  assert.deepEqual(open(), [[saved.id, '2026-12-27']], 'one open check, not two');
  // the next visit: only the newest is asked, and 基準内 closes everything
  run(c, `FHC.rec('F04-K')`); h = run(c, `FHC.render()`); assert.ok(h.includes(`FHC.res('${saved.id}'`) && !h.includes(`FHC.res('${k.id}'`));
  run(c, `FHC.res(${J(saved.id)}, 'in'); FHC.fi('facts', '平均 80.5g'); FHC.fi('decision', 'keep', 1); FHC.solved(); FHC.save()`);
  const [q, n] = last(c, 'hc_patrol_save');
  assert.deepEqual([q.patrol.next_date, q.patrol.follow], ['', [{ of: saved.id, state: 'improved', result: '基準内：平均 80.5g', next_date: '' }]]);
  await answer(c, n, Object.assign(P('F04-K', '2026-12-20', 'keep'), q.patrol, { id: uid(), created_at: '2026-12-20T21:00:00Z' }));
  assert.deepEqual(open(), []); assert.ok(run(c, `FHC.render()`).includes('解決（次は無し）'));
  // the result reads in the viewer’s language
  run(c, `curLang = 'en'; FHC.more()`); assert.ok(run(c, `FHC.render()`).includes('Outside standard'));
});

test('two separate open checks stay two; the second is closed only when tapped; a failed save keeps the text and the same id', async () => {
  const c = scene(), a = P('F02', '2026-12-02', 'check', { next_date: '2026-12-12', next_what: '油', next_how: '色見本' }), b = P('F02', '2026-12-05', 'check', { next_date: '2026-12-19', next_what: '在庫', next_how: '3 日分' });
  data(c, { patrols: [a, b] });
  run(c, `FHC.render(); FHC.rec('F02')`); assert.ok(run(c, `FHC.render()`).includes('ほかに開いている確認'));
  run(c, `FHC.res(${J(a.id)}, 'no'); FHC.fi('facts', '休み'); FHC.fi('decision', 'check', 1)`);
  assert.deepEqual(plain(run(c, `FHC._.payload(FHC._.S().form)`)).follow.map(x => [x.of, x.state]), [[a.id, 'continue']], '在庫 is left as it is');
  run(c, `FHC.res(${J(b.id)}, 'in'); FHC.save()`);
  const [p, i] = last(c, 'hc_patrol_save'); assert.deepEqual(p.patrol.follow.map(x => [x.of, x.state]), [[a.id, 'continue'], [b.id, 'improved']]);
  await refuse(c, i, 'network');
  assert.equal(run(c, `FHC._.S().form.facts`), '休み'); run(c, `FHC.save()`);
  assert.equal(last(c, 'hc_patrol_save')[0].patrol.client_id, p.patrol.client_id, 'sent again with the same id: never two records');
});

test('editing: the answers come back as they were, the version read goes along, and a one-line summary written on the old screen is kept', () => {
  const c = scene(), k = P('F05', '2026-12-04', 'check', { next_date: '2026-12-11', next_what: '計量', next_how: '30g' });
  const e = P('F05', '2026-12-11', 'keep', { summary: '前の画面で書いた一行', facts: '平均 30g', done: '続けた', follow: [{ of: k.id, state: 'improved', result: '基準内：平均 30g', next_date: '' }] }); e.version = 4;
  data(c, { patrols: [k, e] });
  run(c, `FHC.render(); FHC.edit(${J(e.id)})`);
  const f = plain(run(c, `FHC._.S().form`)), p = plain(run(c, `FHC._.payload(FHC._.S().form)`));
  assert.deepEqual([f.res[k.id], f.solved, f.sum], ['in', true, '前の画面で書いた一行']);
  assert.deepEqual([p.id, p.expect_version, p.summary, p.facts, p.follow], [e.id, 4, '前の画面で書いた一行', '平均 30g', [{ of: k.id, state: 'improved', result: '基準内：平均 30g', next_date: '' }]]);
  assert.equal(run(c, `FHC.unsaved()`), false, 'opening it to read is not a change');
  const o = scene(); data(o, { patrols: [k, { ...e, mine: false }] }); run(o, `FHC.render(); FHC.tog('F05'); FHC.edit(${J(e.id)})`);
  assert.equal(run(o, `FHC._.S().form`), null, 'only one’s own record'); assert.ok(!run(o, `FHC.render()`).includes(`FHC.edit('${e.id}')`));
});

test('who may write: GM, CEO and AM see the same list and records without a record, edit or delete button; the Head Chef records only on this month’s screen', () => {
  for (const role of ['gm', 'ceo', 'am']) {
    const c = scene({ role }); data(c, { me: { role, user: 'u-' + role, name: role }, perms: { patrol: false, review: false, settings: role !== 'am', reply: true, action: false }, patrols: PATROLS().map(p => ({ ...p, mine: false })) });
    run(c, `FHC.render(); FHC.tog('F04-K')`); const h = run(c, `FHC.render()`);
    assert.ok(h.includes('見るだけ（記録は Head Chef）') && h.includes('盛り付けの量を確かめる'), role);
    assert.ok(!/FHC\.(rec|edit|del)\(/.test(h), role + ': no way to write');
    run(c, `FHC.rec('F04-K')`); assert.equal(run(c, `FHC._.S().form`), null, role);
    assert.equal(h.includes('7 項目の内訳と設定'), role !== 'am', role + ': the score only for GM and CEO');
  }
  const c = scene(); data(c, { ym: '2026-11' }); run(c, `FHC.setYm('2026-11'); FHC.render(); FHC.tog('F04-K')`);
  assert.ok(run(c, `FHC.render()`).includes('新しい記録は今月の画面で')); run(c, `FHC.rec('F04-K')`); assert.equal(run(c, `FHC._.S().form`), null);
});

test('actions written before v1282 stay readable in the store’s row, and the Head Chef can still finish or drop the open ones', async () => {
  const c = scene(), t = A('F02', 'todo', { note: '衣の量を量る', due: '2026-12-15' });
  data(c, { actions: [t, A('F02', 'done', { note: '仕入れ先を比べた', done_on: '2026-12-05', result: 'better' }), A('F02', 'dropped', { note: 'やめたもの' })] });
  run(c, `FHC.render(); FHC.tog('F02')`); let h = run(c, `FHC.render()`);
  for (const s of ['前の「やること」', '衣の量を量る', '仕入れ先を比べた', 'よくなった', '期限過ぎ']) assert.ok(h.includes(s), s);
  assert.ok(!h.includes('やめたもの') && !h.includes('やることを足す'));
  run(c, `FHC.act(${J(t.id)}, 'start')`); const [p, i] = last(c, 'hc_action'); assert.deepEqual([p.op, p.id, p.expect_version], ['start', t.id, 1]);
  await answer(c, i, { ...t, status: 'doing', version: 2 }); assert.ok(run(c, `FHC.render()`).includes('終わった'));
  run(c, `CONFIRM_ANSWER = false; FHC.act(${J(t.id)}, 'drop')`); assert.equal(last(c, 'hc_action')[0].op, 'start', 'asked first');
});

test('the review: the numbers of the submitted version carry the marks and the group view; the live screen lists every store with the visit’s facts and what was done', async () => {
  const c = scene(); run(c, `function mrYm(){ return '2026-12'; }`);
  data(c, { patrols: [P('F04-K', '2026-12-15', 'check', { facts: '平均 86g', done: '盛る前に量る', next_date: '2026-12-22', next_what: '10 食', next_how: '80g' })] });
  const sn = plain(run(c, `FHC._.makeSnap('2026-12')`));
  assert.deepEqual([sn.v, sn.company.view.k, sn.company.view.hi_pt, sn.stores.find(s => s.id === 'F04-K').k, sn.stores.find(s => s.id === 'F04-K').gap], [1, 'warn', 1.5, 'warn', 1]);
  run(c, `FHC.go('review'); FHC.render()`);
  await answer(c, last(c, 'hc_review_list')[1], { role: 'chef', me: 'u-chef', ym: '2026-12', deadlines: {}, reviews: [{ author: 'u-chef', author_name: 'Chef Test', status: 'none', submitted_no: 0, deadlines: {}, overdue: {} }] });
  run(c, `FHC.render()`);
  await answer(c, last(c, 'hc_review_get')[1], { review: { author: 'u-chef', author_name: 'Chef Test', status: 'none', version: 0, submitted_no: 0, deadlines: {}, overdue: {} }, body: {}, submissions: [], replies: [], perms: { edit: true, submit: true } });
  let h = run(c, `FHC.render()`);
  for (const s of ['店ごと（巡回の記録から自動）', '5 店のうち 1 店に記録あり', '平均 86g → 盛る前に量る', 'この月の巡回の記録がありません。', 'いま記録する', '全体の所見（ここだけ書く）', '全 5 店分を提出', '総合点（仮）', '次の確認 12/22']) assert.ok(h.includes(s), s);
  assert.ok(!/NaN|undefined|\[object Object\]/.test(h));
  run(c, `FHC.gorec('F05')`); assert.deepEqual([run(c, `FHC._.S().view`), run(c, `FHC._.S().form.store_id`)], ['cost', 'F05']);
  // a version submitted before v1282 (no marks kept): the marks come from its own figures
  run(c, `var g = FHC._.S().rv.get; g.perms = {}; FHC._.S().rv.ed = null; g.review.submitted_no = 1; g.submissions = [{ no:1, at:'2026-12-18T20:00:00Z', by:'Chef Test', body:{ summary:'前の所見', consult:'none' }, snapshot:{ v:1, ym:'2026-12', mode:'flash', period:{ from:'2026-12-01', to:'2026-12-17' }, company:{ act:33, act_t:33.6, tgt:32 }, stores:[{ id:'F05', name:'Marujuu', act:31, tgt:32, tgt_state:'set', state:'ok', decision:'none' }], counts:{}, score:{ total:0, max:100, open:100, rows:[] }, records:[] } }]; FHC.go('review')`);
  h = run(c, `FHC.render()`); assert.ok(h.includes('全社 目標原価 32.0%・実績原価 33.6%・高い') && h.includes('Marujuu 目標原価 32.0%・実績原価 31.0%・目標内') && h.includes('前の所見'));
});

test('a reply being written is kept for its month when the bar changes the month', () => {
  const c = scene(); data(c); run(c, `FHC.go('review'); FHC.render(); var rv = FHC._.S().rv; rv.author = 'u-x'; rv.rep = { review:{ kind:'reply', text:'書きかけ', no:1, open:true } }; rv.no = 1;`);
  run(c, `FHC.swYm('2026-11'); FHC.render()`); assert.equal(run(c, `FHC._.S().rv.ym`), '2026-11'); assert.equal(run(c, `FHC.unsaved()`), true);
  run(c, `FHC.swYm('2026-12'); FHC.render()`); assert.deepEqual([run(c, `FHC._.S().rv.rep.review.text`), run(c, `FHC._.S().rv.author`), run(c, `FHC._.S().rv.no`)], ['書きかけ', 'u-x', 1]);
});

test('Japanese and English: every part of the list, a store, the form and the review has both; nothing broken', () => {
  for (const lang of ['ja', 'en']) {
    const c = scene({ lang }); data(c, { patrols: PATROLS() });
    run(c, `FHC.render(); FHC.tog('F04-K')`); const a = run(c, `FHC.render()`); run(c, `FHC.rec('F04-K'); FHC.fo('recipe'); FHC.fo('process'); FHC.fo('notes')`); const b = run(c, `FHC.render()`);
    for (const h of [a, b]) assert.ok(!/NaN|undefined|\[object Object\]/.test(h), lang);
    if (lang === 'en') { const strip = h => h.replace(/title="[^"]*"/g, '').replace(/盛り付けの量を確かめる|5 食ずつ量る|平均 80g±3g|天ぷらの衣が厚い日がある|揚げ油の交換が早い|今のまま|先月の記録/g, '');
      for (const h of [a, b]) assert.deepEqual(strip(h).match(/[ぁ-んァ-ヶ一-龠]+/g), null, 'no Japanese left in the English screen'); }
  }
});
