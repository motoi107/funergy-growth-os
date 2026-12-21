// v1273 Head Chef Dashboard と Head Chef レビュー: the app's own sums and screens, run on the real functions of index.html in a VM.
// Synthetic numbers only (no production data). The acceptance cases of the request (8): Kaimuki 32.0/33.6 → +1.6pt 変える,
// Tenkichi 31.0/31.8 → +0.8 確認する, ToriTon 30.0/29.6 → −0.4 続ける; stores with different sales; the same period last month;
// the 1st of the month; a target not set; no patrol; sales $0; closing inventory or not; the score still open; the 3 filters.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { normHcSnap, hcMissing } from '../supabase/functions/mid-review/handler.mjs';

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
const REAL = ['_mdFcInvByDay', 'mdFcDayMap', '_mdFcIso', '_mdFcUsd', 'isoLocalDate', 'isoOf', 'parseJaDate', '_invDate', '_invStoreIds', 'fcCostPurposes', '_fcInCost',
  'k2On', 'k2DefaultOn', 'k2ExplicitTarget', 'k2Resolved', 'k2TgtField', 'k2YmAdd', 'k2Period', '_k2Num', 'getStoreKpiOverride', 'getKpiManual', '_kpiManualRaw', 'kpiManualKey',
  'monthInvoiceCostYm', 'monthPurchaseCostYm', 'monthTransferNetYm', 'dateInYm', 'getPurchases', 'getIngTransfers', 'foodCostOf', 'daysOfYm',
  '_meetKpiDef', 'getMeetThreshold', '_meetHasAct', '_meetStatus', '_meetPlKpi', '_meetPlProv'];   // v1275: closed months = accounting PL, the meeting tab's line

function device(o = {}) {
  const c = vm.createContext({ console, Math, Date, JSON, Number, String, Array, Object, isFinite, isNaN, parseInt, parseFloat, RegExp, Promise, setTimeout, clearTimeout });
  run(c, `var window = this; var STORE = {}; var TODAY = ${JSON.stringify(o.today || '2026-12-18')};
    var ACTS = {}, EVENTS = {}, CLOSED = {}, IPS = {}, IPS_WHY = {}, FC = {}, TOASTS = [], RENDERED = [];
    var curLang = ${JSON.stringify(o.lang || 'ja')}, curRole = ${JSON.stringify(o.role || 'chef')}, curStoreLogin = false, curPage = 'hc_dash';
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
    var STORES_ALL = [{ id:'F01', name:'ToriTon', active:true }, { id:'F02', name:'Tenkichi', active:true }, { id:'F04-K', name:'Totoya Kaimuki', active:true }, { id:'F05', name:'Marujuu', active:true }];
    function activeStores(){ return STORES_ALL.filter(function(s){ return s.active; }); }
    function showToast(m){ TOASTS.push(String(m)); }
    function renderPage(p){ RENDERED.push(p); }
    function go(p){ curPage = p; }
    function mrAuthKey(){ return 'pin|p:E10'; } function mrAuthNow(){ return { via:'pin', key:'p:E10', tok:'x' }; } function mrPinExpired(){ return false; }
    var API = []; function mrAPI(p){ API.push(p); return new Promise(function(){}); }
    function ccCanSeePlan(){ return curRole === 'gm' || curRole === 'ceo' || curRole === 'chef'; }
    var document = { head:null, getElementById:function(){ return null; } };`);
  run(c, SRC.match(/^function escapeHtml\(s\)\{[^\n]*\}$/m)[0]);
  run(c, SRC.match(/^var MEET_KPI_DEF=\[[\s\S]*?\n\];$/m)[0] + '\n' + SRC.match(/^var MEET_ZERO_OK = .*$/m)[0]);
  run(c, REAL.map(fnSrc).join('\n'));
  run(c, between('/* FUNERGY_HC start */', '/* FUNERGY_HC end */'));
  return c;
}
const set = (c, k, v) => run(c, `STORE[${JSON.stringify(k)}] = ${JSON.stringify(v)};`);
const J = v => JSON.stringify(v);
// sales and purchases the same every day (so the rate does not depend on which day is "yesterday")
function month(c, sid, ym, sales, purch, opt = {}) {
  const days = run(c, `daysOfYm(${J(ym)}).map(function(d){ return d.date; })`);
  const acts = run(c, `ACTS[${J(sid)}] || {}`);
  const docs = [];
  for (const d of days) {
    if (opt.until && d > opt.until) continue;
    if (sales != null) acts[d] = { actual: sales };
    if (purch) docs.push({ d, cost: Math.round(purch * 100), cat: 'A' });
  }
  run(c, `ACTS[${J(sid)}] = ${J(acts)};`);
  run(c, `IPS[${J(ym)}] = IPS[${J(ym)}] || { stores:{} }; IPS[${J(ym)}].stores[${J(sid)}] = { docs: ${J(docs)} };`);
}
// v1275: the accounting PL of a closed month (pl_public: sales and cogs, as the meeting tab reads it)
const pl = (c, ym, rows) => { const all = run(c, `ls('pl_public', {})`) || {}; all[ym] = Object.assign(all[ym] || {}, rows); set(c, 'pl_public', all); };
const target = (c, sid, ym, v) => { const per = (+ym.slice(0, 4)) + '.' + (+ym.slice(5, 7)), k = 'kpi_man_' + per; const all = run(c, `ls(${J(k)}, {})`) || {}; all[sid] = Object.assign(all[sid] || {}, { tgt_foodCost: v }); set(c, k, all); };
let seq = 0;
const P = (sid, day, decision, o = {}) => ({ id: '00000000-0000-4000-8000-' + String(++seq).padStart(12, '0'), store_id: sid, day, decision, summary: o.summary || decision + ' ' + sid, facts: o.facts || '', done: o.done || '',
  next_date: o.next_date || null, next_what: o.next_what || '', next_how: o.next_how || '', follow: o.follow || [], extra: o.extra || {}, author_name: 'Chef Test', version: 1, mine: true,
  created_at: '2026-12-01T00:00:' + String(seq % 60).padStart(2, '0') + 'Z' });
function scene(o = {}) {
  const c = device(o);
  // Dec 1–17 (today 12/18): Kaimuki $1,000/day × 33.6%, Tenkichi $2,000/day × 31.8%, ToriTon $1,500/day × 29.6%; Marujuu $800/day × 35% with no target
  month(c, 'F04-K', '2026-12', 1000, 336); month(c, 'F02', '2026-12', 2000, 636); month(c, 'F01', '2026-12', 1500, 444); month(c, 'F05', '2026-12', 800, 280);
  // November: Kaimuki 32.0% on the 1st–17th, different after (must not count); Tenkichi 31.0; ToriTon 30.2
  month(c, 'F04-K', '2026-11', 1000, 320, { until: '2026-11-17' });
  run(c, `(function(){ var a = ACTS['F04-K']; ['2026-11-18','2026-11-19','2026-11-20','2026-11-21','2026-11-22','2026-11-23','2026-11-24','2026-11-25','2026-11-26','2026-11-27','2026-11-28','2026-11-29','2026-11-30'].forEach(function(d){ a[d] = { actual:5000 }; IPS['2026-11'].stores['F04-K'].docs.push({ d:d, cost:100000, cat:'A' }); }); })();`);
  month(c, 'F02', '2026-11', 2000, 620); month(c, 'F01', '2026-11', 1500, 453); month(c, 'F05', '2026-11', 800, 280);
  target(c, 'F04-K', '2026-12', 32.0); target(c, 'F02', '2026-12', 31.0); target(c, 'F01', '2026-12', 30.0);
  return c;
}
const patrols = () => [
  P('F04-K', '2026-12-15', 'change', { summary: '基準量は変えず、盛り付け前の計量に変える', facts: '標準 80g・10 食の平均 86g', next_date: '2026-12-22', next_what: 'ランチとディナーで 5 食ずつ量る', next_how: '平均 80g±3g',
    extra: { recipe: [{ dish: 'Take', std: '80g', measured: '86g', ok: false }, { dish: 'Ume', std: '60g', measured: '60g', ok: true }] } }),
  P('F02', '2026-12-10', 'check', { summary: '海老のまとめ買い：量は変えず在庫と売上を確かめる', next_date: '2026-12-20', next_what: '海老の在庫と売上', next_how: '在庫 3 日分以内' }),
  P('F01', '2026-12-08', 'keep', { summary: '今のやり方を続ける' })
];
const data = (c, extra = {}) => run(c, `FHC._.setData(${J(Object.assign({ me: { role: 'chef', user: 'u-chef', name: 'Chef Test' }, perms: { patrol: true, review: true, settings: false, reply: false },
  today: '2026-12-18', stores: [], patrols: patrols(), chefs: [], settings: { score: { value: {}, version: 0 }, split: { value: {}, version: 0 } } }, extra))});`);

test('acceptance: Kaimuki +1.6pt 変える, Tenkichi +0.8 確認する, ToriTon −0.4 続ける; the company is Σcost ÷ Σsales, not the average of the rates', () => {
  const c = scene(); data(c);
  const R = plain(run(c, `FHC._.rowsOf('2026-12')`));
  assert.deepEqual([R.per.from, R.per.to, R.per.days.length, R.per.full], ['2026-12-01', '2026-12-17', 17, false], 'through yesterday (Hawaii)');
  const by = Object.fromEntries(R.rows.map(r => [r.id, r]));
  assert.equal(by['F04-K'].rate.toFixed(1), '33.6'); assert.equal(by['F04-K'].tgt, 32); assert.equal(by['F04-K'].diff.toFixed(1), '1.6');
  assert.equal(by.F02.diff.toFixed(1), '0.8'); assert.equal(by.F01.diff.toFixed(1), '-0.4');
  // stores with different sales: (336 + 636 + 444) ÷ (1000 + 2000 + 1500) — the store without a target is outside the gap but inside the company rate
  const co = R.co;
  assert.equal(co.n, 4); assert.equal(co.act.toFixed(4), ((336 + 636 + 444 + 280) * 100 / (1000 + 2000 + 1500 + 800)).toFixed(4));
  assert.equal(co.actT.toFixed(4), ((336 + 636 + 444) * 100 / 4500).toFixed(4));
  assert.notEqual(co.actT.toFixed(2), ((33.6 + 31.8 + 29.6) / 3).toFixed(2), 'not the simple average of store rates');
  assert.equal(co.tgt.toFixed(4), ((32 * 1000 + 31 * 2000 + 30 * 1500) / 4500).toFixed(4), 'targets weighted by the same sales');
  assert.equal(co.tgtN, 3); assert.equal(co.noTgt, 1, 'Marujuu has no target');
  assert.equal(co.diff.toFixed(4), (co.actT - co.tgt).toFixed(4));
  assert.equal(co.mode, 'flash');
  // decisions come from the Head Chef’s records, never from the numbers
  const st = run(c, `(function(){ var R = FHC._.rowsOf('2026-12'); return R.rows.map(function(r){ var s = FHC._.storeState(r.id, '2026-12', R.per); return [r.id, s.decision, s.thisMonth, s.open.length]; }); })()`);
  assert.deepEqual(plain(st), [['F01', 'keep', true, 0], ['F02', 'check', true, 1], ['F04-K', 'change', true, 1], ['F05', 'none', false, 0]]);
  const cnt = plain(run(c, `(function(){ var R = FHC._.rowsOf('2026-12'); return FHC._.counts(R.rows.map(function(r){ return FHC._.storeState(r.id, '2026-12', R.per); })); })()`));
  assert.deepEqual([cnt.all, cnt.change, cnt.check, cnt.keep, cnt.none, cnt.unpatrolled], [4, 1, 1, 1, 1, 1], 'the 3 filters and the store without a record (in すべて only)');
});

test('the same period last month: 1st–17th of November, the rest of November does not count; a longer month than the last one holds the comparison', () => {
  const c = scene(); data(c);
  const k = plain(run(c, `FHC._.rowsOf('2026-12').rows.filter(function(r){ return r.id === 'F04-K'; })[0]`));
  assert.equal(k.prevRate.toFixed(1), '32.0'); assert.equal(k.prevDiff.toFixed(1), '1.6');
  // 31 days through yesterday vs a 30-day month → 比較保留 (days)
  const c2 = device({ today: '2027-01-01' }); month(c2, 'F01', '2026-12', 1500, 444); month(c2, 'F01', '2026-11', 1500, 453);
  const r2 = plain(run(c2, `FHC._.rowsOf('2026-12').rows.filter(function(r){ return r.id === 'F01'; })[0]`));
  assert.equal(r2.n.mode, 'flash', 'December is over but no accounting PL yet → the app’s purchases ÷ sales'); assert.equal(r2.n.noPl, true);
  assert.equal(r2.prevRate.toFixed(1), '30.2', 'a full month compares with the full previous month');
  const c3 = device({ today: '2026-03-31' }); month(c3, 'F01', '2026-03', 1000, 300); month(c3, 'F01', '2026-02', 1000, 300);
  const r3 = plain(run(c3, `FHC._.rowsOf('2026-03').rows.filter(function(r){ return r.id === 'F01'; })[0]`));
  assert.equal(r3.prevHold, 'days', 'Mar 1–30 has no same days in February');
});

test('month crossing: on the 1st nothing is counted yet (not 0%), and last month is complete', () => {
  const c = scene({ today: '2026-12-01' }); data(c);
  const R = plain(run(c, `FHC._.rowsOf('2026-12')`));
  assert.equal(R.per.state, 'empty'); assert.ok(R.rows.every(r => r.n.state === 'no_period' && r.rate === null));
  assert.equal(R.co.act, null, 'no company number made of nothing');
  const N = plain(run(c, `FHC._.rowsOf('2026-11')`));
  assert.equal(N.per.full, true); assert.equal(N.per.to, '2026-11-30');
  assert.ok(N.co.act > 0);
});

test('target unset / excluded, sales $0, purchases not fetched: each is its own state and stays out of the company total with the reason', () => {
  const c = scene(); data(c);
  run(c, `ACTS['F05'] = {}; IPS_WHY['F02|2026-12'] = 'not_loaded';`);
  set(c, 'kpi_man_2026.12', Object.assign(run(c, `ls('kpi_man_2026.12', {})`), { F01: { tgt_foodCost: 30, off_foodCost: true } }));
  const R = plain(run(c, `FHC._.rowsOf('2026-12')`));
  const by = Object.fromEntries(R.rows.map(r => [r.id, r]));
  assert.equal(by.F05.n.state, 'sales_missing'); assert.equal(by.F05.rate, null); assert.ok(by.F05.n.miss.length > 0, 'business days without sales are counted, not made 0');
  assert.equal(by.F02.n.state, 'not_loaded');
  assert.equal(by.F01.tg.state, 'off');
  assert.deepEqual(R.co.out.map(o => o.id + ':' + o.why).sort(), ['F01:off', 'F02:not_loaded', 'F05:sales_missing']);
  assert.equal(R.co.n, 1); assert.ok(R.co.n < R.co.of, 'a partial total is shown with its scope, never as the company total');
  // sales entered as $0 on every business day: its own state
  run(c, `daysOfYm('2026-12').forEach(function(d){ ACTS['F05'][d.date] = { actual:0 }; });`);
  assert.equal(plain(run(c, `FHC._.rowsOf('2026-12')`)).rows.find(r => r.id === 'F05').n.state, 'sales_zero');
});

test('v1275 (1A): a closed month is final only where the accounting PL has it (not the inventory method); a mix stays on purchases for the company (no mixing of bases)', () => {
  const c = scene({ today: '2026-12-18' }); data(c);
  // closing inventory no longer makes a month final (it disagreed with the accounting PL on 12/20)
  run(c, `FC['F04-K|2026-11'] = { beginInv: 2000, endInv: 2500 }; FC['F02|2026-11'] = { beginInv: 1000, endInv: 900 };`);
  assert.equal(run(c, `FHC._.rowsOf('2026-11').rows.filter(function(r){ return r.id === 'F04-K'; })[0].n.mode`), 'flash');
  pl(c, '2026-11', { 'F04-K': { sales: 80000, cogs: 28000 }, F02: { sales: 60000, cogs: 19000 } });
  const R = plain(run(c, `FHC._.rowsOf('2026-11')`));
  const by = Object.fromEntries(R.rows.map(r => [r.id, r]));
  assert.deepEqual([by['F04-K'].n.mode, by['F04-K'].n.cost, by['F04-K'].n.fsales, by['F04-K'].rate], ['final', 28000, 80000, 35], 'the PL’s cogs ÷ sales, rounded like the meeting tab');
  assert.equal(by.F02.rate, 31.7);
  assert.equal(by.F01.n.mode, 'flash'); assert.equal(by.F01.n.noPl, true);
  assert.equal(R.co.mode, 'flash'); assert.equal(R.co.finalN, 2);
  const purchK = 320 * 17 + 1000 * 13, salesK = 1000 * 17 + 5000 * 13;
  assert.equal(R.co.act.toFixed(4), ((purchK + 620 * 30 + 453 * 30 + 280 * 30) * 100 / (salesK + 2000 * 30 + 1500 * 30 + 800 * 30)).toFixed(4), 'the company uses the app’s purchases ÷ sales for every store (one basis)');
  pl(c, '2026-11', { F01: { sales: 45000, cogs: 13000 }, F05: { sales: 24000, cogs: 8000 } });
  const F = plain(run(c, `FHC._.rowsOf('2026-11').co`));
  assert.equal(F.mode, 'final', 'all on the PL → the company is final');
  assert.equal(F.act.toFixed(4), ((28000 + 19000 + 13000 + 8000) * 100 / (80000 + 60000 + 45000 + 24000)).toFixed(4), 'Σ PL cogs ÷ Σ PL sales');
});

test('the score: computable points only, the rest open; no points for choosing 変える; nothing filled to full', () => {
  const c = scene(); data(c);
  const s = plain(run(c, `FHC._.scoreOf('2026-12', FHC._.rowsOf('2026-12'))`));
  const by = Object.fromEntries(s.rows.map(r => [r.k, r]));
  const R = plain(run(c, `FHC._.rowsOf('2026-12')`));
  assert.equal(by.cost.state, 'ok'); assert.equal(by.cost.pts.toFixed(4), (10 * (2 - R.co.diff) / 2).toFixed(4), 'initial rule: 0pt full, +2.0pt zero (provisional)');
  assert.equal(by.recipe.state, 'ok'); assert.equal(by.recipe.pts, 7.5, '1 met of 2 checked × 15');
  assert.equal(by.purchase.state, 'nodata'); assert.equal(by.loss.state, 'unconnected'); assert.equal(by.quality.state, 'unconnected');
  assert.equal(by.dev.state, 'nodata'); assert.equal(by.review.state, 'nodata');
  assert.equal(s.max, 100); assert.equal(s.open, 15 + 10 + 20 + 20 + 10);
  assert.equal(s.total.toFixed(4), (by.cost.pts + 7.5).toFixed(4)); assert.equal(s.hi.toFixed(4), (s.total + s.open).toFixed(4));
  assert.equal(s.confirmed, false, 'provisional until GM/CEO confirm');
  // the same numbers with every store recorded as 変える: the score does not move
  const c2 = scene(); data(c2, { patrols: patrols().map(p => Object.assign(p, { decision: 'change', next_date: p.next_date || '2026-12-22', next_what: p.next_what || 'x', next_how: p.next_how || 'y' })) });
  assert.equal(run(c2, `FHC._.scoreOf('2026-12', FHC._.rowsOf('2026-12')).total`).toFixed(6), s.total.toFixed(6));
  // amount / count rules need their full value: 未設定 → no points; 0 recorded → 実績 0
  assert.deepEqual(plain(run(c, `FHC._.itemPts({}, { alloc:20, rule:{ type:'count', full:null } }, 2)`)), { state: 'unset', pts: null });
  assert.deepEqual(plain(run(c, `FHC._.itemPts({}, { alloc:20, rule:{ type:'count', full:4 } }, 0)`)), { state: 'zero', pts: 0 });
  assert.deepEqual(plain(run(c, `FHC._.itemPts({}, { alloc:20, rule:{ type:'count', full:4 } }, 2)`)), { state: 'ok', pts: 10 });
  assert.deepEqual(plain(run(c, `FHC._.itemPts({}, { alloc:0, rule:{ type:'ratio' } }, { n:2, ok:2 })`)), { state: 'na', pts: null });
  // one person independent in two processes counts once (rows with a person, a process and the day certified)
  const c3 = scene(); data(c3, { patrols: [P('F01', '2026-12-05', 'keep', { extra: { process: [{ person: 'Ken', process: '揚げ場', day: '2026-12-05' }, { person: 'ken ', process: '焼き場', day: '2026-12-04' }, { person: 'Mia', process: '揚げ場', day: '2026-12-01' }] } })] });
  assert.equal(run(c3, `FHC._.monthFacts('2026-12').dev.n`), 2);
});

test('what to check carries over months until improved; another record does not close it; overdue by today', () => {
  const c = scene(); const nov = P('F04-K', '2026-11-20', 'change', { next_date: '2026-11-27', next_what: '計量', next_how: '80g' });
  const other = P('F04-K', '2026-12-01', 'check', { next_date: '2026-12-08', next_what: '油', next_how: '色見本 3' });
  const cont = P('F04-K', '2026-12-05', 'keep', { follow: [{ of: nov.id, state: 'continue', result: '84g', next_date: '2026-12-15' }] });
  data(c, { patrols: [nov, other, cont] });
  let s = plain(run(c, `(function(){ var R = FHC._.rowsOf('2026-12'); return FHC._.storeState('F04-K', '2026-12', R.per); })()`));
  assert.deepEqual(s.open.map(x => [x.id === nov.id ? 'nov' : 'other', x.next]), [['other', '2026-12-08'], ['nov', '2026-12-15']]);
  assert.equal(s.overdue.length, 2, 'both dates are before today (12/18)');
  assert.equal(s.decision, 'keep', 'the latest record decides');
  const done = P('F04-K', '2026-12-16', 'keep', { follow: [{ of: nov.id, state: 'improved', result: '80.4g' }] });
  data(c, { patrols: [nov, other, cont, done] });
  s = plain(run(c, `(function(){ var R = FHC._.rowsOf('2026-12'); return FHC._.storeState('F04-K', '2026-12', R.per); })()`));
  assert.deepEqual(s.open.map(x => x.id), [other.id], 'improved closes it; the other item stays');
  // looking at November: as of the end of November the item was open and overdue
  s = plain(run(c, `(function(){ var R = FHC._.rowsOf('2026-11'); return FHC._.storeState('F04-K', '2026-11', R.per); })()`));
  assert.deepEqual([s.decision, s.open.length, s.overdue.length], ['change', 1, 1]);
});

test('the patrol form: 変える・確認する need the next check; 続ける may skip it; follow-ups need a result and a date to continue; new uses client_id, edit uses the version', () => {
  const c = scene(); data(c);
  const miss = f => plain(run(c, `FHC._.formMissing(${J(f)})`));
  const base = plain(run(c, `FHC._.blankForm('F04-K')`));
  assert.deepEqual(miss(base), ['decision', 'summary']);
  assert.deepEqual(miss({ ...base, decision: 'change', summary: 'x' }), ['next_date', 'next_what', 'next_how']);
  assert.deepEqual(miss({ ...base, decision: 'keep', summary: 'x' }), []);
  assert.deepEqual(miss({ ...base, decision: 'keep', summary: 'x', next_date: '2026-12-20' }), ['next_what']);
  assert.deepEqual(miss({ ...base, decision: 'check', summary: 'x', day: '2026-12-19', next_date: '2026-12-20', next_what: 'a', next_how: 'b' }), ['day'], 'not a future day');
  const fol = { ...base, decision: 'keep', summary: 'x', follow: { 'id-1': { on: true, result: '', state: 'continue', next_date: '' } } };
  assert.deepEqual(miss(fol), ['follow:id-1:result', 'follow:id-1:next']);
  const p = plain(run(c, `FHC._.payload(${J({ ...base, decision: 'keep', summary: 'x', extra: { ...base.extra, recipe: [{ dish: '', std: '', measured: '', ok: null }, { dish: 'Take', std: '80g', measured: '86g', ok: false }], notes: '  ' } })})`));
  assert.ok(p.client_id && !p.id); assert.equal(p.next_date, '');
  assert.deepEqual(p.extra, { recipe: [{ dish: 'Take', std: '80g', measured: '86g', ok: false }] }, 'empty rows and blank notes are not sent');
  const e = plain(run(c, `FHC._.payload(Object.assign(FHC._.blankForm('F02'), { id:'00000000-0000-4000-8000-000000000001', ver:3, decision:'keep', summary:'x' }))`));
  assert.equal(e.id, '00000000-0000-4000-8000-000000000001'); assert.equal(e.expect_version, 3); assert.ok(!('client_id' in e));
  assert.deepEqual(plain(run(c, `FHC._.hcMissingClient({ consult:'yes' })`)), hcMissing({ consult: 'yes' }), 'the screen and the server use the same missing rule');
});

test('the review snapshot: the shape the server accepts; the numbers are the same as on the dashboard; nothing rounded before saving', () => {
  const c = scene(); data(c);
  const sn = plain(run(c, `FHC._.makeSnap('2026-12')`));
  const n = normHcSnap(sn, '2026-12');
  assert.equal(n.mode, 'flash'); assert.equal(n.stores.length, 4); assert.equal(n.period.days, 17);
  const k = n.stores.find(s => s.id === 'F04-K');
  assert.equal(k.decision, 'change'); assert.equal(k.next.date, '2026-12-22'); assert.equal(k.act, plain(run(c, `FHC._.rowsOf('2026-12')`)).rows.find(r => r.id === 'F04-K').rate);
  assert.equal(n.counts.none, 1); assert.equal(n.score.rows.length, 7);
  assert.ok(JSON.stringify(n).length < 60000);
});

test('the screens (v1275): all stores now, a store, the patrol form; English too; no NaN or undefined; no flash / pt / prev-month / held / total score words for the Head Chef', () => {
  for (const lang of ['ja', 'en']) {
    const c = scene({ lang }); data(c);
    pl(c, '2026-11', { 'F04-K': { sales: 80000, cogs: 28000 }, F02: { sales: 60000, cogs: 19000 }, F01: { sales: 45000, cogs: 13000 }, F05: { sales: 24000, cogs: 8000 } });
    target(c, 'F04-K', '2026-11', 32.0); target(c, 'F02', '2026-11', 31.0); target(c, 'F01', '2026-11', 30.0);
    const h = run(c, `FHC.render()`);
    // v1277（UI案120）：ホームは店ごとのカード（見る項目・上の数字 4 つ・絞り込み・全社のカード・店のカード）
    for (const s of lang === 'ja' ? ['原価管理', '巡回記録', '中間レビュー', '見る項目', '11月の結果（確定・会計 PL・', '全社（', '◎ 目標内', '△ 少し高い', '✕ 高い', '12月（途中）', '今月の巡回', '取り組めていない', '店ごとの原価率と取り組み', '月ごとの原価率', '線は会議タブと同じ']
      : ['Food cost', 'Patrols', 'Mid-month review', 'Show', 'result (closed, accounting PL', 'Company (', 'On target', 'A little high', 'High', '(to date)', 'Visited this month', 'Not acting', 'Food cost and work by store', 'Food cost by month', 'The lines are the meeting tab’s'])
      assert.ok(h.includes(s), lang + ': ' + s);
    for (const s of lang === 'ja' ? ['速報', 'pt', '前月同期間比', '比較保留', '総合点'] : ['Flash', 'pt', 'prev. month', 'Held', 'Total score']) assert.ok(!h.includes(s), lang + ': not ' + s);
    assert.ok(!/NaN|undefined|\[object Object\]/.test(h), lang + ': no broken values');
    run(c, `FHC.pick('F04-K')`);
    const d = run(c, `FHC.render()`);
    for (const s of lang === 'ja' ? ['Totoya Kaimuki', '35.0%', '✕ 高い', '目標 32.0%・目標より 3.0 高い', '12月（途中）', '巡回の記録', '次の確認（巡回の記録から）', '平均 80g±3g', '巡回を記録', '記録の履歴', 'KPI設定']
      : ['Totoya Kaimuki', '35.0%', 'High', '3.0 above target', '(in progress)', 'Patrols', 'Next check (from patrols)', '平均 80g±3g', 'Record a patrol', 'History'])
      assert.ok(d.includes(s), lang + ' store: ' + s);
    assert.ok(!/NaN|undefined|\[object Object\]|速報|前月同期間比|比較保留/.test(d), lang + ' store: no broken values or old words');
    run(c, `FHC.go('score')`); assert.ok(!run(c, `FHC.render()`).includes(lang === 'ja' ? '総合点の内訳' : 'Total score (7 items)'), 'the Head Chef has no score view (6A)');
    run(c, `FHC.go('patrols')`); assert.ok(!/NaN|undefined/.test(run(c, `FHC.render()`)), lang + ' patrols');
    run(c, `FHC.newPatrol('F04-K')`); const f = run(c, `FHC.render()`);
    assert.ok(f.includes(lang === 'ja' ? '前回の対策と確認の予定' : 'Last action and check plan')); assert.ok(f.includes('ランチとディナーで 5 食ずつ量る'), 'the open item of the store is above the form');
  }
});

test('the nav entry follows the real role: CEO, GM, AM, Head Chef and a G4 titled Head Chef; never a store manager (a G4 is am only by alias), a shift leader, crew or the store tablet', () => {
  const c = vm.createContext({});
  run(c, fnSrc('hcCanSee'));
  const see = (real, role, title, store = false) => run(c, `var curStoreLogin = ${store}; var curRealRole = ${JSON.stringify(real)}; var curRole = ${JSON.stringify(role)};
    function mcMe(){ return ${JSON.stringify(title)} == null ? null : { title: ${JSON.stringify(title)} }; } hcCanSee()`);
  for (const r of ['ceo', 'gm', 'am', 'chef']) assert.equal(see(r, r, null), true, r);
  assert.equal(see('g4', 'am', 'Store Manager'), false, 'a store manager is am only by ROLE_ALIAS');
  assert.equal(see('g4', 'am', ''), false);
  assert.equal(see('g4', 'am', null), false, 'no employee record: not opened');
  assert.equal(see('g4', 'am', 'Head Chef'), true, 'a G4 Head Chef (the server opens it only when chosen)');
  assert.equal(see('sl', 'sl', null), false);
  assert.equal(see('g2', 'sl', null), false);
  assert.equal(see('crew', 'crew', null), false);
  assert.equal(see('am', 'am', null, true), false, 'the store tablet');
  assert.ok(fnSrc('_navChildAllowedToday').includes("if (pid==='hc_dash') return (typeof hcCanSee==='function') ? hcCanSee() : false;"), 'the nav uses it');
  assert.ok(fnSrc('navGuardAllows').includes("if (pid === 'hc_dash' && typeof hcCanSee === 'function' && !hcCanSee()) return false;"), 'a direct link uses it too');
});

test('who sees what on the screen: AM has no past plans and no record button; the old plan writers are stopped; the old “open plan” goes to the read-only archive', () => {
  const c = scene({ role: 'am' }); data(c, { me: { role: 'am', user: 'u-am', name: 'AM' }, perms: { patrol: false, review: false, settings: false, reply: true } });
  const h = run(c, `FHC.render()`);
  assert.ok(!h.includes('過去の月間行動計画'), 'AM never saw the old plans → not now either');
  assert.ok(!h.includes('FHC.newPatrol'), 'no patrol button for AM');
  run(c, `FHC.go('arch')`); assert.notEqual(run(c, `FHC._.S().view`), 'arch');
  const g = scene({ role: 'gm' }); data(g, { me: { role: 'gm', user: 'u-gm', name: 'GM' }, perms: { patrol: false, settings: true, reply: true } });
  run(g, `function ccSavePlan(){ return true; } var CC_SAVED = 0; function _ccPutAction(){ CC_SAVED++; return true; }`);
  run(g, `FHC.render()`);
  assert.equal(run(g, `ccSavePlan('2026-12', { status:'提出済' })`), false, 'the old plan writer is stopped (no new plan, submit or approval)');
  assert.equal(run(g, `_ccPutAction({}) === false && CC_SAVED === 0`), true);
  assert.ok(run(g, `FHC.render()`).includes('過去の月間行動計画'));
  run(g, `ccOpenYm('2026-08')`);
  assert.equal(run(g, `FHC._.S().view + '|' + FHC._.S().arch + '|' + curPage`), 'arch|2026-08|hc_dash');
});

// ---------------------------------------------------------------- Codex pre-review of c16210d (PR #295): the fixes, on the real functions
const tick = () => new Promise(r => setImmediate(r));
const settle = async () => { for (let i = 0; i < 8; i++) await tick(); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
// a server that answers when the test says so (CALLS[i].res / .rej)
function controlled(c) {
  run(c, `var CALLS = []; function mrAPI(p){ return new Promise(function(res, rej){ CALLS.push({ p:JSON.parse(JSON.stringify(p)), res:res, rej:rej }); }); }
    function ERR(code){ return Object.assign(new Error(code), { code:code }); }`);
}
const calls = c => plain(run(c, `CALLS.map(function(x){ return x.p; })`));
const last = (c, action) => { const a = calls(c).map((p, i) => [p, i]).filter(([p]) => p.action === action); return a.length ? a[a.length - 1] : [null, -1]; };
const answer = async (c, i, v) => { run(c, `CALLS[${i}].res(${J(v)})`); await settle(); };
const refuse = async (c, i, code) => { run(c, `CALLS[${i}].rej(ERR(${J(code)}))`); await settle(); };
const STAMP = 'a'.repeat(32);
const ME = '00000000-0000-4000-8000-0000000000e1';
const review = (o = {}) => Object.assign({ ym: '2026-12', author: ME, author_name: 'Chef Test', status: 'draft', version: 3, submitted_no: 0, state_ver: 0, confirmed_no: null, deadlines: {}, overdue: {} }, o);
// the Head Chef's own review open with a draft (version 3 on the server)
async function chefReview(o = {}) {
  const c = scene(o); controlled(c); data(c, { stamp: STAMP });
  run(c, `FHC.mode(true); FHC.reviewHtml()`);
  let [, i] = last(c, 'hc_review_list');
  await answer(c, i, { ym: '2026-12', role: 'chef', me: ME, deadlines: {}, reviews: [review()] });
  run(c, `FHC.reviewHtml()`);
  [, i] = last(c, 'hc_review_get');
  await answer(c, i, { review: review(), body: { v: 1, summary: '', consult: '' }, submissions: [], replies: [], perms: { edit: true, submit: true } });
  assert.ok(run(c, `FHC.reviewHtml()`).includes('FHC.rvSubmit()'), 'the live draft with the submit button');
  return c;
}

test('Codex #1: submitting while the autosave is still on its way waits for it, saves what was added meanwhile, then submits that version — nothing is lost', async () => {
  const c = await chefReview();
  run(c, `FHC.edV('consult', 'none'); FHC.edV('summary', '全社は目標どおり')`);
  await sleep(1300);   // the autosave starts (and the server is slow to answer)
  let [save1, i1] = last(c, 'hc_review_save');
  assert.deepEqual([save1.expect_version, save1.body.summary], [3, '全社は目標どおり']);
  run(c, `FHC.edV('summary', '全社は目標どおり。Kaimuki は量の超過')`);   // typed while the save is on its way
  run(c, `FHC.rvSubmit()`);
  assert.equal(last(c, 'hc_review_submit')[1], -1, 'nothing is submitted while a save is in flight');
  assert.ok(run(c, `FHC.reviewHtml()`).includes('readonly'), 'the fields are read only while submitting');
  run(c, `FHC.edV('summary', '提出中に書いた')`); assert.equal(run(c, `FHC._.S().rv.ed.body.summary`), '全社は目標どおり。Kaimuki は量の超過', 'no edits during the submission');
  await answer(c, i1, { version: 4 });
  const [save2, i2] = last(c, 'hc_review_save');
  assert.notEqual(i2, i1); assert.deepEqual([save2.expect_version, save2.body.summary], [4, '全社は目標どおり。Kaimuki は量の超過'], 'the addition is saved on the new version');
  assert.equal(last(c, 'hc_review_submit')[1], -1);
  await answer(c, i2, { version: 5 });
  const [sub] = last(c, 'hc_review_submit');
  assert.deepEqual([sub.expect_version, sub.stamp, sub.snapshot.ym], [5, STAMP, '2026-12'], 'the version that holds the last addition, with the mark of the records it was made from');
  assert.equal(typeof sub.snapshot.score.total, 'number');
});

test('Codex #1: a failed save stops the submission and keeps the text; nothing is sent with an old version', async () => {
  const c = await chefReview();
  run(c, `FHC.edV('consult', 'none'); FHC.edV('summary', '最後の所見')`);
  run(c, `FHC.rvSubmit()`);
  const [save, i] = last(c, 'hc_review_save');
  assert.equal(save.body.summary, '最後の所見', 'the submission saves first (no 1.2 s wait)');
  await refuse(c, i, 'network');
  assert.equal(last(c, 'hc_review_submit')[1], -1, 'not submitted');
  const S = run(c, `FHC._.S().rv`);
  assert.deepEqual([S.busy, S.ed.dirty, S.ed.body.summary], ['', true, '最後の所見'], 'the text stays, ready to try again');
});

test('Codex #1: switching the month right after typing saves the draft to its own month first; if that fails the month does not change and the text is kept', async () => {
  const c = await chefReview();
  run(c, `FHC.edV('summary', '12 月の所見')`);
  run(c, `var LEFT = null; FHC.leaveOk().then(function(ok){ LEFT = ok; })`);
  const [save, i] = last(c, 'hc_review_save');
  assert.deepEqual([save.ym, save.body.summary], ['2026-12', '12 月の所見'], 'saved at once (not after 1.2 s), to December');
  await answer(c, i, { version: 4 });
  assert.equal(run(c, `LEFT`), true);
  // the same with a failure: the month must not change
  run(c, `FHC.edV('summary', '12 月の所見（追記）'); LEFT = null; FHC.leaveOk().then(function(ok){ LEFT = ok; })`);
  const [, j] = last(c, 'hc_review_save');
  await refuse(c, j, 'network');
  assert.equal(run(c, `LEFT`), false);
  assert.equal(run(c, `FHC._.S().rv.ed.body.summary`), '12 月の所見（追記）');
  // another way the month changed (not through the month menu): the draft is still saved to December, and kept for December if that fails
  run(c, `var MRYM = '2026-11'; function mrYm(){ return MRYM; }`);
  run(c, `FHC.reviewHtml()`);
  const saves = calls(c).filter(p => p.action === 'hc_review_save');
  assert.equal(saves.length, 3, 'the draft is saved at once when the month changed');
  assert.equal(saves[saves.length - 1].ym, '2026-12', 'never saved into November');
  await refuse(c, calls(c).map(p => p.action).lastIndexOf('hc_review_save'), 'network');
  run(c, `MRYM = '2026-12'`);
  run(c, `FHC.reviewHtml()`);
  assert.equal(run(c, `FHC._.S().rv.ed.body.summary`), '12 月の所見（追記）', 'back in December the unsaved text is there');
});

test('the mid-review screen: 更新 also refreshes the Head Chef review, and the month menu waits for the draft to be saved', () => {
  const r = fnSrc('mrRefresh'), m = fnSrc('mrSetYm');
  assert.ok(r.indexOf('FHC.onRefresh()') > 0 && r.indexOf('FHC.onRefresh()') < r.lastIndexOf('mrRerender()'), 'mrRefresh calls FHC.onRefresh before drawing');
  assert.ok(m.includes('FHC.leaveOk().then(function(ok){ if (ok) _mr.ym = ym; mrRerender(); })'), 'mrSetYm moves only after the draft is saved');
  assert.ok(m.includes('_mr.ym = ym; mrRerender();'), 'the store reviews move at once as before');
});

test('Codex #3: 更新 (the mid-review refresh) fetches the Head Chef list, the review and the patrol data again, and keeps the handwritten draft', async () => {
  const c = await chefReview();
  run(c, `FHC.edV('summary', '書きかけ')`);
  const before = calls(c).length;
  run(c, `FHC.onRefresh(); FHC.reviewHtml()`);
  const asked = calls(c).slice(before).map(p => p.action);
  assert.ok(asked.includes('hc_data') && asked.includes('hc_review_list'), asked.join(','));
  await answer(c, last(c, 'hc_data')[1], { me: { role: 'chef', user: ME, name: 'Chef Test' }, perms: { patrol: true }, today: '2026-12-18', stores: [], patrols: [], chefs: [],
    settings: { score: { value: {}, version: 0 }, split: { value: {}, version: 0 } }, stamp: 'b'.repeat(32) });
  await answer(c, last(c, 'hc_review_list')[1], { ym: '2026-12', role: 'chef', me: ME, deadlines: {}, reviews: [review()] });
  run(c, `FHC.reviewHtml()`);
  await answer(c, last(c, 'hc_review_get')[1], { review: review({ version: 3 }), body: { v: 1, summary: 'サーバーの本文', consult: '' }, submissions: [], replies: [], perms: { edit: true, submit: true } });
  assert.equal(run(c, `FHC._.S().rv.ed.body.summary`), '書きかけ', 'the draft is kept');
  assert.equal(run(c, `FHC._.S().rv.ed.ver`), 3, 'on the version it was written on (a change elsewhere comes back as a conflict, not overwritten)');
  assert.equal(run(c, `FHC._.S().data.stamp`), 'b'.repeat(32), 'the new records and their mark');
});

test('Codex #3: records or settings that changed after the numbers were loaded → the server refuses (stale_data); the screen reloads them and keeps the draft', async () => {
  const c = await chefReview();
  run(c, `FHC.edV('consult', 'none'); FHC.edV('summary', '所見')`);
  run(c, `FHC.rvSubmit()`);
  await answer(c, last(c, 'hc_review_save')[1], { version: 4 });
  const [, i] = last(c, 'hc_review_submit');
  const n = calls(c).length;
  await refuse(c, i, 'stale_data');
  assert.equal(run(c, `FHC._.S().data`), null, 'the records and settings are loaded again');
  assert.ok(String(run(c, `FHC._.S().rv.ed.err`)).includes('巡回の記録か配点の設定'));
  assert.equal(run(c, `FHC._.S().rv.ed.body.summary`), '所見');
  run(c, `FHC.reviewHtml()`); assert.ok(calls(c).slice(n).some(p => p.action === 'hc_data'));
  // while the numbers are loading nothing is submitted
  run(c, `FHC._.S().rv.ed.err = ''; FHC.rvSubmit()`); await settle();
  assert.equal(calls(c).filter(p => p.action === 'hc_review_submit').length, 1, 'no second submission made of no records');
  assert.ok(String(run(c, `FHC._.S().rv.ed.err`)).includes('読み込み直しています'));
});

async function managerReview(role, rv, perms) {
  const c = scene({ role }); controlled(c); data(c, { me: { role, user: 'u-' + role, name: role }, perms: { patrol: false, settings: role !== 'am', reply: true }, stamp: STAMP });
  run(c, `FHC.mode(true); FHC.reviewHtml()`);
  await answer(c, last(c, 'hc_review_list')[1], { ym: '2026-12', role, me: 'u-' + role, deadlines: {}, reviews: [review(rv)] });
  run(c, `FHC.rvOpen(${J(ME)}); FHC.reviewHtml()`);
  const sn = plain(run(c, `FHC._.makeSnap('2026-12')`));
  await answer(c, last(c, 'hc_review_get')[1], { review: review(rv), body: { v: 1, summary: '第 2 版の所見', consult: 'none' },
    submissions: [{ no: 2, at: '2026-12-18T01:00:00Z', by: 'Chef Test', body: { summary: '第 2 版の所見', consult: 'none' }, snapshot: sn },
      { no: 1, at: '2026-12-17T01:00:00Z', by: 'Chef Test', body: { summary: '第 1 版の所見', consult: 'none' }, snapshot: sn }], replies: [], perms });
  return c;
}

test('Codex #2: a reply goes to the version on the screen; confirm only on the latest version shown, with the state read', async () => {
  const c = await managerReview('am', { status: 'submitted', submitted_no: 2, state_ver: 2 }, { reply: true, done: true, confirm: true });
  run(c, `FHC.rvNo(1)`);
  let h = run(c, `FHC.reviewHtml()`);
  assert.ok(h.includes('第 1 版の所見')); assert.ok(!h.includes('FHC.rvConfirm()'), 'no confirm button while version 1 is shown');
  assert.ok(h.includes('最新の第2版を表示しているときだけ'));
  run(c, `FHC.rvConfirm()`); assert.equal(last(c, 'hc_confirm')[1], -1, 'not sent either');
  run(c, `FHC.repOpen('review')`); h = run(c, `FHC.reviewHtml()`);
  assert.ok(h.includes('第1版へ（いま表示している版）'));
  run(c, `FHC.repV('review', 'text', '第 1 版の数字について'); FHC.repSend('review')`);
  const [post] = last(c, 'hc_post');
  assert.equal(post.sub_no, 1, 'the reply is tied to version 1, the one read');
  run(c, `FHC.rvNo(2)`); h = run(c, `FHC.reviewHtml()`);
  assert.ok(h.includes('FHC.rvConfirm()'));
  run(c, `FHC.rvConfirm()`);
  const [conf] = last(c, 'hc_confirm');
  assert.deepEqual([conf.expect_no, conf.expect_state], [2, 2]);
  await refuse(c, last(c, 'hc_confirm')[1], 'stale');
  assert.ok(run(c, `TOASTS.join('|')`).includes('ほかの画面で確認・取り消し・出し直し'));
  assert.equal(run(c, `FHC._.S().rv.get`), null, 'reloads to show what changed');
});

test('Codex #2: taking back a confirmation only on the confirmed version shown, with the state read', async () => {
  const c = await managerReview('gm', { status: 'confirmed', submitted_no: 2, state_ver: 3, confirmed_no: 2, confirmed_by: 'AM Test' }, { reply: true, done: true, unconfirm: true });
  run(c, `FHC.rvNo(1)`);
  let h = run(c, `FHC.reviewHtml()`);
  assert.ok(!h.includes('FHC.rvUnconfirm()')); assert.ok(h.includes('確認完了の第2版を表示しているときだけ'));
  run(c, `FHC.rvUnconfirm()`); assert.equal(last(c, 'hc_unconfirm')[1], -1);
  run(c, `FHC.rvNo(2)`); h = run(c, `FHC.reviewHtml()`);
  assert.ok(h.includes('確認完了を取り消す（第2版）'));
  run(c, `FHC.rvUnconfirm()`);
  const [u] = last(c, 'hc_unconfirm');
  assert.deepEqual([u.expect_no, u.expect_state], [2, 3]);
  for (const lang of ['ja', 'en']) { run(c, `curLang = ${J(lang)}`); assert.ok(!/NaN|undefined/.test(run(c, `FHC.reviewHtml()`)), lang); }
});

test('Codex #4: event sales count once whether or not the day has regular sales (a closed day with a pop-up: $300 ÷ ($1,000 + $500) = 20%)', () => {
  const c = device({ today: '2026-12-18' });
  run(c, `ACTS['F01'] = { '2026-12-02': { actual:1000 }, '2026-12-03': { events:[{ sales:500 }] } }; EVENTS['F01'] = { '2026-12-03': [{ sales:500 }] }; CLOSED['F01'] = { '2026-12-03':'closed' };`);
  run(c, `IPS['2026-12'] = { stores:{ F01:{ docs:[{ d:'2026-12-02', cost:30000, cat:'A' }] } } };`);
  const n = plain(run(c, `FHC._.nums('F01', '2026-12', ['2026-12-02', '2026-12-03'], false)`));
  assert.deepEqual([n.sales, n.ev, n.purch], [1500, 500, 300]);
  assert.equal(n.rate.toFixed(4), '20.0000');
  // a day with regular sales and an event: the event is added once (not twice)
  run(c, `ACTS['F01']['2026-12-04'] = { actual:1000 }; EVENTS['F01']['2026-12-04'] = [{ sales:200 }];`);
  assert.equal(run(c, `FHC._.nums('F01', '2026-12', ['2026-12-02', '2026-12-03', '2026-12-04'], false).sales`), 2700);
});

test('Codex #4: the previous month is compared on the same stores and the same basis (20% and 20% is ±0, not −20pt); a store without last month holds it', () => {
  const c = device({ today: '2026-12-18' });
  // two stores, the same 20% flash in October and November; Kaimuki has closing inventory (final), Tenkichi does not
  for (const ym of ['2026-10', '2026-11']) { month(c, 'F04-K', ym, 1000, 200); month(c, 'F02', ym, 1000, 200); }
  pl(c, '2026-11', { 'F04-K': { sales: 30000, cogs: 6000 } }); pl(c, '2026-10', { 'F04-K': { sales: 31000, cogs: 6200 } });
  run(c, `STORES_ALL = STORES_ALL.filter(function(s){ return s.id === 'F04-K' || s.id === 'F02'; });`);
  const R = plain(run(c, `FHC._.rowsOf('2026-11')`));
  assert.equal(R.co.mode, 'flash'); assert.equal(R.co.act.toFixed(1), '20.0');
  assert.equal(R.co.prev.toFixed(1), '20.0'); assert.equal(R.co.prevDiff.toFixed(1), '0.0', 'same stores, same basis');
  assert.equal(R.co.prevN, 2);
  // a store with no sales last month: held for the company (not compared on fewer stores), with the store and the reason
  run(c, `Object.keys(ACTS['F02']).forEach(function(d){ if (d.slice(0, 7) === '2026-10') delete ACTS['F02'][d]; });`);
  const H = plain(run(c, `FHC._.rowsOf('2026-11')`));
  assert.equal(H.co.prevDiff, null); assert.equal(H.co.prevHold, 'stores');
  assert.deepEqual(H.co.prevMiss, [{ id: 'F02', why: 'sales_missing' }], 'last month’s business days without sales: not compared');
  // v1275: the Head Chef’s screens no longer show the comparison; the review’s version still keeps it with the reason
  const sn = plain(run(c, `FHC._.makeSnap('2026-11')`));
  assert.deepEqual([sn.company.prev_hold, sn.company.prev_miss], ['stores', [{ id: 'F02', why: 'sales_missing' }]]);
});

test('Codex #4: a company total with a store missing is "some stores · flash", never "final", even when every store that is there is final', () => {
  const c = device({ today: '2026-12-18' });
  for (const s of ['F01', 'F02', 'F04-K', 'F05']) month(c, s, '2026-11', 1000, 300);
  pl(c, '2026-11', { F01: { sales: 30000, cogs: 9000 }, F02: { sales: 30000, cogs: 9000 }, 'F04-K': { sales: 30000, cogs: 9000 } }); run(c, `IPS_WHY['F05|2026-11'] = 'not_loaded';`);
  const R = plain(run(c, `FHC._.rowsOf('2026-11')`));
  assert.equal(R.co.n, 3); assert.equal(R.co.partial, true);
  assert.equal(R.co.mode, 'flash', 'not final with a store missing');
  run(c, `FHC._.setData({ ym:'2026-12', me:{ role:'gm' }, perms:{}, patrols:[], settings:{ score:{ value:{}, version:0 }, split:{ value:{}, version:0 } } });`);
  const h = run(c, `FHC.render()`);
  // v1275: November’s company waits for every store’s PL (grey, not judged), and says “some stores”
  const co = plain(run(c, `FHC._.gridOf().co['2026-11']`));
  assert.deepEqual([co.kind, co.out], ['wait', [{ id: 'F05', why: 'not_loaded' }]]);
  assert.ok(h.includes('一部の店')); assert.ok(h.includes('会計待ち'));
  const sn = plain(run(c, `FHC._.makeSnap('2026-11')`));
  assert.deepEqual([sn.mode, sn.partial, sn.company.partial], ['flash', true, true]);
  const cost = sn.score.rows.find(r => r.k === 'cost');
  assert.deepEqual([cost.state, cost.pts], ['nodata', null], 'a partial company gap gives no points');
  // the store comes back: all final → final
  run(c, `delete IPS_WHY['F05|2026-11'];`); pl(c, '2026-11', { F05: { sales: 30000, cogs: 9000 } });
  assert.deepEqual(plain(run(c, `(function(){ var co = FHC._.rowsOf('2026-11').co; return [co.mode, co.partial]; })()`)), ['final', false]);
});

test('Codex #5: each item offers only the conversions its number can use; a stored "recipe = count, full 4" makes no NaN — the item is not counted, with the reason', () => {
  const c = scene({ role: 'gm' }); controlled(c);
  data(c, { me: { role: 'gm', user: 'u-gm', name: 'GM' }, perms: { settings: true }, stamp: STAMP,
    settings: { score: { value: { items: { recipe: { alloc: 15, rule: { type: 'count', full: 4 } } } }, version: 1 }, split: { value: {}, version: 0 } } });
  const s = plain(run(c, `FHC._.scoreOf('2026-12', FHC._.rowsOf('2026-12'))`));
  const rec = s.rows.find(r => r.k === 'recipe');
  assert.deepEqual([rec.state, rec.pts], ['badrule', null]);
  assert.ok(Number.isFinite(s.total), 'the total is a number'); assert.ok(s.open >= 15);
  assert.equal(normHcSnap(plain(run(c, `FHC._.makeSnap('2026-12')`)), '2026-12').score.total, s.total, 'the server accepts the snapshot');
  // a wrong input shape never becomes NaN
  assert.deepEqual(plain(run(c, `FHC._.itemPts({ k:'dev' }, { alloc:20, rule:{ type:'count', full:4 } }, { n:2, ok:1 })`)), { state: 'badinput', pts: null });
  assert.deepEqual(plain(run(c, `FHC._.itemPts({ k:'recipe' }, { alloc:15, rule:{ type:'ratio' } }, 3)`)), { state: 'badinput', pts: null });
  // the settings screen: only the allowed conversions; choosing another one by hand is ignored
  run(c, `FHC.go('score'); FHC.setOpen()`);
  const h = run(c, `FHC.render()`);
  const setPart = h.slice(h.indexOf('配点・換算の設定（GM・CEO・下書き）'));
  const recipeRow = setPart.slice(setPart.indexOf('③ '), setPart.indexOf('④ '));
  assert.ok(recipeRow.includes('value="ratio"') && recipeRow.includes('value="none"') && !recipeRow.includes('value="count"') && !recipeRow.includes('value="diff"'), recipeRow);
  assert.ok(recipeRow.includes('（使えない換算）'), 'the stored rule that does not fit is shown as such');
  run(c, `FHC.setV('recipe', 'type', 'count')`);
  assert.equal(run(c, `FHC._.S().set.cfg.items.recipe.rule.type`), 'count', 'the stored value stays until a valid one is chosen');
  run(c, `FHC.setV('recipe', 'type', 'ratio')`);
  assert.equal(run(c, `FHC._.S().set.cfg.items.recipe.rule.type`), 'ratio');
  run(c, `FHC.setV('recipe', 'type', 'amount')`);
  assert.equal(run(c, `FHC._.S().set.cfg.items.recipe.rule.type`), 'ratio', 'not allowed for the recipe');
  assert.ok(!/NaN/.test(run(c, `FHC.render()`)));
});

test('patrol form: changing the store clears the old store’s follow-ups; a date before an item drops it; an edit still shows the item it already followed after it was closed', () => {
  const c = scene(); controlled(c);
  const item = P('F04-K', '2026-12-10', 'change', { next_date: '2026-12-15', next_what: '計量', next_how: '80g' });
  const kid = P('F04-K', '2026-12-12', 'keep', { follow: [{ of: item.id, state: 'continue', result: '84g', next_date: '2026-12-16' }] });
  const close = P('F04-K', '2026-12-16', 'keep', { follow: [{ of: item.id, state: 'improved', result: '80g' }] });
  data(c, { patrols: [item, kid, close], stamp: STAMP });
  // a new record cannot follow the closed item; open a fresh item to follow
  const open = P('F04-K', '2026-12-14', 'check', { next_date: '2026-12-20', next_what: '油', next_how: '色見本' });
  data(c, { patrols: [item, kid, close, open], stamp: STAMP });
  run(c, `FHC.newPatrol('F04-K')`);
  let h = run(c, `FHC.render()`);
  assert.ok(h.includes(`FHC.ff('${open.id}'`) && !h.includes(`FHC.ff('${item.id}'`), 'only the open item');
  run(c, `FHC.ff(${J(open.id)}, 'on', true, 1); FHC.ff(${J(open.id)}, 'result', 'ok'); FHC.ff(${J(open.id)}, 'state', 'improved')`);
  run(c, `FHC.fi('day', '2026-12-13', 1)`);
  assert.deepEqual(Object.keys(plain(run(c, `FHC._.S().form.follow`))), [], 'the item is from 12/14: a 12/13 record cannot follow it');
  assert.ok(run(c, `TOASTS.join('|')`).includes('その日より後'));
  run(c, `FHC.fi('day', '2026-12-18', 1); FHC.ff(${J(open.id)}, 'on', true, 1); FHC.fi('store_id', 'F02', 1)`);
  assert.deepEqual(plain(run(c, `FHC._.S().form.follow`)), {}, 'another store: the previous store’s items are cleared');
  assert.ok(run(c, `TOASTS.join('|')`).includes('前の店'));
  assert.equal(plain(run(c, `FHC._.payload(FHC._.S().form)`)).follow.length, 0);
  // editing the record that continued the (now closed) item: it is shown and sent as it was
  run(c, `FHC.cancel(); FHC.edit(${J(kid.id)})`);
  h = run(c, `FHC.render()`);
  assert.ok(h.includes(`FHC.ff('${item.id}'`), 'the item this record already followed is shown');
  assert.equal(plain(run(c, `FHC._.payload(FHC._.S().form)`)).follow[0].of, item.id);
});

test('a patrol save answered after a login change (or after a refresh) is not put into the next person’s screen', async () => {
  const c = scene(); controlled(c); data(c, { stamp: STAMP });
  run(c, `FHC.render(); FHC.newPatrol('F01'); FHC.render(); FHC.fi('decision', 'keep'); FHC.fi('summary', '続ける'); FHC.save()`);
  const [, i] = last(c, 'hc_patrol_save');
  run(c, `mrAuthKey = function(){ return 'pin|p:E99'; }; FHC.render()`);   // another person logs in: their own data is asked for
  await answer(c, last(c, 'hc_data')[1], { me: { role: 'chef', user: 'u-other', name: 'Other Chef' }, perms: { patrol: true }, patrols: [], settings: { score: { value: {}, version: 0 }, split: { value: {}, version: 0 } }, stamp: 'e'.repeat(32) });
  const n = calls(c).length;
  await answer(c, i, P('F01', '2026-12-18', 'keep', { summary: '続ける' }));
  assert.equal(run(c, `FHC._.S().data.patrols.length`), 0, 'the previous person’s record is not put into this screen');
  assert.equal(run(c, `FHC._.S().data.me.name`), 'Other Chef');
  assert.deepEqual(calls(c).slice(n).map(p => p.action), [], 'and no refetch is made for them');
  // same person: a refetch that arrives after a newer one is dropped
  const d = scene(); controlled(d); data(d, { stamp: STAMP });
  run(d, `FHC.render(); FHC.newPatrol('F01'); FHC.render(); FHC.fi('decision', 'keep'); FHC.fi('summary', '続ける'); FHC.save()`);
  await answer(d, last(d, 'hc_patrol_save')[1], P('F01', '2026-12-18', 'keep', { summary: '続ける' }));
  const [, r1] = last(d, 'hc_data');
  run(d, `FHC.refresh(); FHC.render()`);
  const [, r2] = last(d, 'hc_data');
  assert.notEqual(r1, r2);
  await answer(d, r2, { me: { role: 'chef', user: 'u-chef' }, perms: {}, patrols: [], settings: { score: { value: {}, version: 0 }, split: { value: {}, version: 0 } }, stamp: 'c'.repeat(32) });
  await answer(d, r1, { me: { role: 'chef', user: 'u-chef' }, perms: {}, patrols: [], settings: { score: { value: {}, version: 0 }, split: { value: {}, version: 0 } }, stamp: 'd'.repeat(32) });
  assert.equal(run(d, `FHC._.S().data.stamp`), 'c'.repeat(32), 'the older answer does not overwrite the newer');
});

test('the archive also lists months that only have the old store targets/results (cc_scores) or weekly updates (cc_logs), and shows them (CEO・GM・Head Chef as before)', () => {
  const c = scene({ role: 'gm' }); data(c, { me: { role: 'gm', user: 'u-gm', name: 'GM' }, perms: { settings: true } });
  run(c, [fnSrc('ccScores'), fnSrc('ccLogs'), fnSrc('_ccWeekLabel')].join('\n'));
  run(c, `function ccPlan(ym){ return { status:'' }; } function ccGoals(){ return []; } function ccActions(ym){ return ym === '2026-07' ? [{ id:'a1', what:'仕込みの順番を変える', storeId:'F01', status:'完了' }] : []; }
    function ccMetrics(){ return [{ id:'m_cost', label:'原価率', unit:'%' }]; } function ccScoreView(ym, sid, mid){ return ccScores(ym).filter(function(s){ return s.storeId === sid && s.metricId === mid; })[0] || null; }
    function ccActualOf(mt, sc){ return sc ? sc.actual : ''; }`);
  set(c, 'cc_scores', [{ id: '2026-07|F01|m_cost', ym: '2026-07', storeId: 'F01', metricId: 'm_cost', target: 30, actual: 31.5, note: '海老' }]);
  set(c, 'cc_logs', [{ id: '2026-06|a9|2026-06-08', ym: '2026-06', actionId: 'a9', week: '2026-06-08', did: '在庫を数えた', issue: '', next: '発注を見直す', ask: '', by: 'Chef Test', at: '2026/06/10' },
    { id: '2026-07|a1|2026-07-06', ym: '2026-07', actionId: 'a1', week: '2026-07-06', did: '順番を変えた', by: 'Chef Test', at: '2026/07/08' }]);
  run(c, `FHC.go('arch')`);
  let h = run(c, `FHC.render()`);
  assert.ok(h.includes(`FHC.arch('2026-07')`) && h.includes(`FHC.arch('2026-06')`), 'months with only scores or only logs are listed');
  run(c, `FHC.arch('2026-07')`); h = run(c, `FHC.render()`);
  for (const s of ['店舗別の目標・実績', 'ToriTon', '原価率', '31.5', '30', '海老', '週次の更新', '仕込みの順番を変える', '7/6の週', '順番を変えた']) assert.ok(h.includes(s), s);
  run(c, `FHC.arch('2026-06')`); h = run(c, `FHC.render()`);
  assert.ok(h.includes('在庫を数えた') && h.includes('発注を見直す'));
  assert.ok(!h.includes('記録はありません'));
  // the AM never saw the old plans: not now either
  const a = scene({ role: 'am' }); data(a, { me: { role: 'am', user: 'u-am' }, perms: {} });
  run(a, `FHC.go('arch')`); assert.notEqual(run(a, `FHC._.S().view`), 'arch');
});

// ---------------------------------------------------------------- Codex re-review of 3955030 (PR #295, 2026-12-20): the fixes, on the real functions
test('Codex 2026-12-20 #2 (v1275): one business day without sales keeps the store out of a month counted from the app — never 全社・確定, no points, no comparison; the accounting PL of a closed month does not depend on the app’s days; days before the store opened are not missing', () => {
  const c = scene(); data(c, { ym: '2026-11' });
  run(c, `function getStoresAll(){ return STORES_ALL; }`);
  pl(c, '2026-11', { F01: { sales: 45000, cogs: 13000 }, F02: { sales: 60000, cogs: 19000 }, 'F04-K': { sales: 80000, cogs: 28000 }, F05: { sales: 24000, cogs: 8000 } });
  let R = plain(run(c, `FHC._.rowsOf('2026-11')`));
  assert.deepEqual([R.co.mode, R.co.partial], ['final', false], 'every store on the PL');
  run(c, `delete ACTS['F02']['2026-11-12'];`);
  R = plain(run(c, `FHC._.rowsOf('2026-11')`));
  assert.deepEqual([R.co.mode, R.co.partial, R.rows.find(r => r.id === 'F02').rate], ['final', false, 31.7], 'the PL is the figure: a day missing in the app does not matter');
  // without F02’s PL, November is counted from the app for F02: the missing day keeps it out
  run(c, `(function(){ var p = ls('pl_public', {}); delete p['2026-11']['F02']; STORE['pl_public'] = p; })()`);
  R = plain(run(c, `FHC._.rowsOf('2026-11')`));
  const f02 = R.rows.find(r => r.id === 'F02');
  assert.deepEqual([f02.n.state, f02.rate, f02.n.miss], ['sales_missing', null, ['2026-11-12']]);
  assert.deepEqual([R.co.mode, R.co.partial, R.co.out], ['flash', true, [{ id: 'F02', why: 'sales_missing' }]], 'not 全社・確定 on the other stores');
  const sn = plain(run(c, `FHC._.makeSnap('2026-11')`));
  const s2 = sn.stores.find(s => s.id === 'F02');
  assert.deepEqual([sn.mode, sn.partial, s2.state, s2.miss, s2.act], ['flash', true, 'sales_missing', 1, null], 'the version says so');
  const cost = sn.score.rows.find(r => r.k === 'cost');
  assert.deepEqual([cost.state, cost.pts], ['nodata', null], 'no points from a company total with a gap');
  // December is compared with November’s same days: F02’s November has a gap → held for the company, with the reason
  const D = plain(run(c, `FHC._.rowsOf('2026-12')`));
  assert.equal(D.co.prevDiff, null); assert.deepEqual(D.co.prevMiss, [{ id: 'F02', why: 'sales_missing' }]);
  assert.equal(D.rows.find(r => r.id === 'F02').prevHold, 'sales_missing');
  run(c, `FHC._.setData({ ym:'2026-12', me:{ role:'chef' }, perms:{ patrol:true }, patrols:[], settings:{ score:{ value:{}, version:0 }, split:{ value:{}, version:0 } } });`);
  const h = run(c, `FHC.render()`);
  assert.ok(h.includes('売上が未入力の営業日がある（集計できない）'), 'the month table shows the reason in Tenkichi’s November');
  // a store that opened on 11/15: the days before are not missing
  run(c, `STORES_ALL.forEach(function(s){ if (s.id === 'F02') s.openDate = '2026-11-15'; }); for (var d = 1; d <= 14; d++) delete ACTS['F02']['2026-11-' + (d < 10 ? '0' + d : d)];`);
  const O = plain(run(c, `FHC._.rowsOf('2026-11')`)).rows.find(r => r.id === 'F02');
  assert.deepEqual([O.n.state, O.n.miss], ['ok', []]);
});

test('Codex 2026-12-20 #1: one month’s set — changing the month loads that month (hc_data with ym) instead of drawing from another month; a submission waits for its own month’s set', async () => {
  const c = scene(); controlled(c); data(c, { stamp: STAMP, me: { role: 'gm', user: 'u-gm' } });
  assert.ok(!run(c, `FHC.render()`).includes('読み込み中'), 'December’s set is there');
  run(c, `FHC.go('score'); FHC.setYm('2026-11')`);   // v1275: only the GM・CEO score view picks a month
  const h = run(c, `FHC.render()`);
  assert.ok(h.includes('読み込み中'), 'not drawn from December’s set');
  const [q1, i1] = last(c, 'hc_data'); assert.equal(q1.ym, '2026-11');
  await answer(c, i1, { ym: '2026-11', me: { role: 'chef', user: ME }, perms: { patrol: true }, today: '2026-12-18', stores: [], patrols: [P('F04-K', '2026-11-20', 'change', { next_date: '2026-11-27', next_what: '計量', next_how: '80g' })],
    chefs: [], settings: { score: { value: {}, version: 0 }, split: { value: {}, version: 0 } }, stamp: 'c'.repeat(32) });
  const st = plain(run(c, `(function(){ var R = FHC._.rowsOf('2026-11'); return FHC._.storeState('F04-K', '2026-11', R.per); })()`));
  assert.deepEqual([st.decision, st.thisMonth], ['change', true], 'November’s patrol from November’s set');
  // the review: the draft is for December but the loaded set is November’s → no submission; December’s set is asked for
  const r = await chefReview();
  run(r, `FHC.edV('consult', 'none'); FHC.edV('summary', '所見'); FHC._.S().data.ym = '2026-11'`);
  run(r, `FHC.rvSubmit()`);
  await answer(r, last(r, 'hc_review_save')[1], { version: 4 });
  assert.equal(last(r, 'hc_review_submit')[1], -1, 'not submitted from another month’s set');
  assert.ok(String(run(r, `FHC._.S().rv.ed.err`)).includes('読み込み直しています'));
  assert.equal(last(r, 'hc_data')[0].ym, '2026-12', 'December’s set is loaded');
});

test('Codex 2026-12-20 #1 (follow-up): another month’s failed reading never holds up this month’s submission, and a re-reading that stopped another month’s reading never leaves “loading” behind', async () => {
  // the review of December is open on December’s set; the dashboard’s reading of November failed
  const r = await chefReview();
  run(r, `(function(){ var S = FHC._.S(); S.load = 'err'; S.loadYm = '2026-11'; S.err = 'x'; })()`);
  run(r, `FHC.edV('consult', 'none'); FHC.edV('summary', '所見'); FHC.rvSubmit()`);
  await answer(r, last(r, 'hc_review_save')[1], { version: 4 });
  const [sub] = last(r, 'hc_review_submit');
  assert.ok(sub, 'submitted: the failure was November’s');
  assert.deepEqual([sub.ym, sub.stamp, sub.expect_version], ['2026-12', STAMP, 4]);
  // November’s reading is on its way when a December record is deleted; re-reading December stops it, and that re-reading fails
  const d = await chefReview();
  const id = run(d, `FHC._.S().data.patrols.filter(function(p){ return p.mine; })[0].id`);
  run(d, `(function(){ var S = FHC._.S(); S.load = 'loading'; S.loadYm = '2026-11'; })()`);
  run(d, `FHC.del(${J(id)})`);
  await answer(d, last(d, 'hc_patrol_delete')[1], { ok: true });
  const [rq, ri] = last(d, 'hc_data'); assert.equal(rq.ym, '2026-12', 'December is read again after the delete');
  await refuse(d, ri, 'network');
  assert.notEqual(run(d, `FHC._.S().load`), 'loading', 'nothing is left waiting for the reading that was stopped');
  run(d, `FHC.edV('consult', 'none'); FHC.edV('summary', '所見'); FHC.rvSubmit()`);
  await answer(d, last(d, 'hc_review_save')[1], { version: 4 });
  assert.ok(last(d, 'hc_review_submit')[0], 'the submission goes (the server still checks the stamp)');
  // November is asked for again when its page is shown (v1275: the GM・CEO score view)
  run(d, `FHC.mode(false); FHC._.S().data.me.role = 'gm'; FHC.go('score'); FHC.setYm('2026-11'); FHC.render()`);
  assert.equal(last(d, 'hc_data')[0].ym, '2026-11');
});

test('Codex 2026-12-20 #1/#6: an item is open at a month’s end by the day the server says it closed (shut_on), even when the closing record is not loaded', () => {
  const c = scene();
  const feb = Object.assign(P('F04-K', '2026-11-05', 'check', { next_date: '2026-11-12', next_what: '油', next_how: '色見本 3' }), { shut_on: '2026-12-03' });
  data(c, { ym: '2026-11', patrols: [feb] });   // the 12/3 record that closed it is not in November’s set
  const nov = plain(run(c, `(function(){ var R = FHC._.rowsOf('2026-11'); return FHC._.storeState('F04-K', '2026-11', R.per); })()`));
  assert.deepEqual([nov.open.length, nov.overdue.length], [1, 1], 'open (and overdue) at the end of November');
  const dec = plain(run(c, `(function(){ var R = FHC._.rowsOf('2026-12'); return FHC._.storeState('F04-K', '2026-12', R.per); })()`));
  assert.equal(dec.open.length, 0, 'closed by 12/3');
  assert.equal(plain(run(c, `FHC._.itemsOf(FHC._.S().data.patrols)`))[0].closed, true, 'the list of open items (today)');
});

test('Codex 2026-12-20 #4: development counts by the day certified (not the patrol day), complete rows only, a person and a process once; incomplete rows are shown, and a date after the patrol is refused in the form', () => {
  const c = scene();
  data(c, { patrols: [
    P('F01', '2026-12-02', 'keep', { extra: { process: [{ person: 'Ken', process: '揚げ場', day: '2026-11-30' }, { person: 'Mia', process: '焼き場', day: '2026-12-01' }, { person: 'Ann', process: '', day: '2026-12-01' }, { person: 'Bo', process: '仕込み', day: '' }] } }),
    P('F02', '2026-11-20', 'keep', { extra: { process: [{ person: 'ken', process: '揚げ場', day: '2026-11-20' }] } })] });
  const dec = plain(run(c, `FHC._.monthFacts('2026-12').dev`)), nov = plain(run(c, `FHC._.monthFacts('2026-11').dev`));
  assert.deepEqual([dec.rows, dec.n, dec.procs, dec.incomplete], [1, 1, 1, 2], 'December: Mia only; Ann (no process) and Bo (no day) are not counted');
  assert.deepEqual([nov.rows, nov.n, nov.procs], [2, 1, 1], 'November: the 11/30 certification recorded on 12/2 counts in November; Ken 揚げ場 once');
  const sf = plain(run(c, `FHC._.makeSnap('2026-12')`)).stores.find(s => s.id === 'F01').dev;
  assert.deepEqual([sf.people, sf.procs, sf.incomplete], [1, 1, 2]);
  const b = plain(run(c, `FHC._.scoreOf('2026-12', FHC._.rowsOf('2026-12'))`)).rows.find(r => r.k === 'dev').basis;
  assert.ok(b.ja.includes('認定日がこの月の独り立ち 1 人') && b.ja.includes('そろっていない 2 行は数えない'), b.ja);
  assert.ok(b.en.includes('1 people certified this month') && b.en.includes('2 incomplete rows'), b.en);
  // the form: the day certified is up to the patrol day (the server refuses later days)
  run(c, `FHC.newPatrol('F01'); FHC.fi('day', '2026-12-10'); FHC.fxAdd('process'); FHC.fx('process', 0, 'person', 'Ken'); FHC.fx('process', 0, 'process', '揚げ場'); FHC.fx('process', 0, 'day', '2026-12-11')`);
  assert.ok(plain(run(c, `FHC._.formMissing(FHC._.S().form)`)).includes('process:0'));
  run(c, `FHC.fx('process', 0, 'day', '2026-12-10')`);
  assert.ok(!plain(run(c, `FHC._.formMissing(FHC._.S().form)`)).includes('process:0'));
  const fh = run(c, `FHC.render()`);
  assert.ok(fh.includes('max="2026-12-10"') && fh.includes('認定日の月に数えます'));
});

test('Codex 2026-12-20 #3a: a reading asked before a save and answered after it never rolls the draft back; it is asked again once', async () => {
  const c = await chefReview();
  run(c, `FHC.onRefresh(); FHC.reviewHtml()`);
  await answer(c, last(c, 'hc_review_list')[1], { ym: '2026-12', role: 'chef', me: ME, deadlines: {}, reviews: [review()] });
  run(c, `FHC.reviewHtml()`);
  const [, gi] = last(c, 'hc_review_get');   // asked while the draft is on version 3
  run(c, `FHC.edV('summary', '保存した所見')`);
  await sleep(1300);
  const [save, si] = last(c, 'hc_review_save');
  assert.equal(save.expect_version, 3);
  await answer(c, si, { version: 4 });
  await answer(c, gi, { review: review({ version: 3 }), body: { v: 1, summary: '古い本文', consult: '' }, submissions: [], replies: [], perms: { edit: true, submit: true } });
  assert.deepEqual([run(c, `FHC._.S().rv.ed.ver`), run(c, `FHC._.S().rv.ed.body.summary`)], [4, '保存した所見'], 'not rolled back to version 3');
  run(c, `FHC.reviewHtml()`);
  const [, gj] = last(c, 'hc_review_get');
  assert.notEqual(gj, gi, 'asked again');
  await answer(c, gj, { review: review({ version: 4 }), body: { v: 1, summary: '保存した所見', consult: '' }, submissions: [], replies: [], perms: { edit: true, submit: true } });
  assert.deepEqual([run(c, `FHC._.S().rv.ed.ver`), run(c, `FHC._.S().rv.ed.body.summary`)], [4, '保存した所見']);
  // a later save, then the old answer again: still not rolled back
  run(c, `FHC.edV('summary', '保存した所見・追記')`); await sleep(1300);
  await answer(c, last(c, 'hc_review_save')[1], { version: 5 });
  run(c, `FHC.onRefresh(); FHC.reviewHtml()`);
  await answer(c, last(c, 'hc_review_list')[1], { ym: '2026-12', role: 'chef', me: ME, deadlines: {}, reviews: [review()] });
  run(c, `FHC.reviewHtml()`);
  await answer(c, last(c, 'hc_review_get')[1], { review: review({ version: 4 }), body: { v: 1, summary: '保存した所見', consult: '' }, submissions: [], replies: [], perms: { edit: true, submit: true } });
  run(c, `FHC.reviewHtml()`);
  await answer(c, last(c, 'hc_review_get')[1], { review: review({ version: 4 }), body: { v: 1, summary: '保存した所見', consult: '' }, submissions: [], replies: [], perms: { edit: true, submit: true } });
  assert.deepEqual([run(c, `FHC._.S().rv.ed.ver`), run(c, `FHC._.S().rv.ed.body.summary`)], [5, '保存した所見・追記'], 'two old answers in a row: the draft stays');
});

test('Codex 2026-12-20 #3b: a reply draft stays with the version and the item it was started on; it is sent only while that version is shown, with the same id; only a draft never sent can be moved to the version shown', async () => {
  const c = await managerReview('am', { status: 'submitted', submitted_no: 2, state_ver: 2 }, { reply: true, done: true, confirm: true });
  run(c, `FHC.rvNo(1); FHC.reviewHtml(); FHC.repOpen('review'); FHC.repV('review', 'text', '第 1 版の数字について')`);
  const cid1 = run(c, `FHC._.S().rv.rep.review.cid`);
  run(c, `FHC.rvNo(2)`);
  let h = run(c, `FHC.reviewHtml()`);
  assert.ok(h.includes('この書きかけは第1版への返信です（いま表示しているのは第2版）'), 'not moved silently to version 2');
  run(c, `FHC.repSend('review')`);
  assert.equal(last(c, 'hc_post')[1], -1, 'not sent while version 2 is shown');
  run(c, `FHC.rvNo(1); FHC.repSend('review')`);
  const [p1, pi] = last(c, 'hc_post');
  assert.deepEqual([p1.sub_no, p1.client_id, p1.target], [1, cid1, 'review']);
  await refuse(c, pi, 'network');   // the result is unknown: the draft stays bound
  run(c, `FHC.rvNo(2)`); h = run(c, `FHC.reviewHtml()`);
  assert.ok(!h.includes(`FHC.repBind('review')`), 'a draft that was sent cannot be moved');
  run(c, `FHC.repBind('review')`);
  assert.deepEqual([run(c, `FHC._.S().rv.rep.review.no`), run(c, `FHC._.S().rv.rep.review.cid`)], [1, cid1]);
  run(c, `FHC.rvNo(1); FHC.repSend('review')`);
  const [p2] = last(c, 'hc_post');
  assert.deepEqual([p2.sub_no, p2.client_id], [1, cid1], 'sent again with the same version and id (one reply at most)');
  // a draft never sent may be moved to the version shown (with a new id)
  run(c, `FHC.rvNo(1); FHC.reviewHtml(); FHC.repOpen('company'); FHC.repV('company', 'text', '全社について'); FHC.rvNo(2); FHC.reviewHtml()`);
  const cidC = run(c, `FHC._.S().rv.rep.company.cid`);
  assert.ok(run(c, `FHC.reviewHtml()`).includes(`FHC.repBind('company')`));
  run(c, `FHC.repBind('company'); FHC.repSend('company')`);
  const [p3] = last(c, 'hc_post');
  assert.equal(p3.sub_no, 2); assert.notEqual(p3.client_id, cidC);
});

test('Codex 2026-12-20 #5: English — the history of a submitted version shows the decision in English, and the score basis made in Japanese is shown in English', async () => {
  const c = await managerReview('gm', { status: 'submitted', submitted_no: 2, state_ver: 2 }, { reply: true });
  const sub = run(c, `FHC._.S().rv.get.submissions[0]`);
  assert.equal(typeof plain(sub.snapshot.score.rows[0].basis), 'object', 'the basis keeps both languages');
  run(c, `var g = FHC._.S().rv.get; g.submissions.forEach(function(s){ s.snapshot.records = [{ id:'r1', store_id:'F04-K', day:'2026-12-15', decision:'change', summary:'計量に変える' }]; }); FHC._.S().rv.open = { 'F04-K': true }; curLang = 'en';`);
  const h = run(c, `FHC.reviewHtml()`);
  assert.ok(h.includes('12/15 Change: 計量に変える'), 'Change, not 変える');
  assert.ok(!h.includes('変える：'));
  assert.ok(h.includes('Company ') && !h.includes('全社 '), 'the basis in English');
  // an old version whose basis is plain text is shown as it was
  assert.equal(run(c, `FHC._.bl('前の文')`), '前の文');
});

test('Codex 2026-12-20 #5: the dashboard’s 中間レビュー opens the Head Chef review, not the store page or the settings left open (asking first when they have unsaved input)', () => {
  const c = scene(); data(c);
  run(c, `var VIEW = { id:'F01' }, ASKED = 0, LEAVE = true; function mrViewOpen(){ return !!VIEW; } function mrCloseView(){ VIEW = null; } function mrLeaveOk(){ ASKED++; return LEAVE; }`);
  run(c, `LEAVE = false; FHC.go('review')`);
  assert.deepEqual([run(c, `VIEW && VIEW.id`), run(c, `curPage`), run(c, `ASKED`)], ['F01', 'hc_dash', 1], 'unsaved input there: asked, and nothing moved');
  run(c, `LEAVE = true; FHC.go('review')`);
  assert.deepEqual([run(c, `VIEW`), run(c, `curPage`), run(c, `FHC.isMode()`)], [null, 'mid_review', true]);
  const close = fnSrc('mrCloseView');
  for (const f of ['mrEdStop()', 'mrClearRec()', '_mr.view = null', 'mrDropList()', 'mrAccDrop()']) assert.ok(close.includes(f), f);
  assert.ok(fnSrc('mrViewOpen').includes('_mr.view'));
});

test('Codex 2026-12-20 #5: log out — unsaved Head Chef drafts, reply drafts and patrol forms are asked about; the autosave timer is stopped and nothing of the previous person is saved under the next login', async () => {
  const c = await chefReview();
  assert.equal(run(c, `FHC.unsaved()`), false);
  run(c, `FHC.edV('summary', '書きかけ')`);
  assert.equal(run(c, `FHC.unsaved()`), true, 'a draft not saved yet');
  const n = calls(c).length;
  run(c, `FHC.onLogout()`);   // what doLogout does after asking
  await sleep(1400);
  assert.equal(calls(c).slice(n).filter(p => p.action === 'hc_review_save').length, 0, 'the 1.2 s autosave does not run after logging out');
  assert.equal(run(c, `FHC.unsaved()`), false);
  // the login changed without a logout (another person on the device): the scheduled save is not made under the new login
  const d = await chefReview();
  run(d, `var KEY = 'pin|p:E10'; function mrAuthKey(){ return KEY; } FHC.reviewHtml(); FHC.edV('summary', 'E10 の書きかけ'); KEY = 'pin|p:E11';`);
  const m = calls(d).length;
  await sleep(1400);
  assert.equal(calls(d).slice(m).filter(p => p.action === 'hc_review_save').length, 0, 'not saved under E11’s login');
  // reply drafts and the patrol form count too
  const e = await managerReview('am', { status: 'submitted', submitted_no: 2, state_ver: 2 }, { reply: true });
  run(e, `FHC.reviewHtml(); FHC.repOpen('review')`); assert.equal(run(e, `FHC.unsaved()`), false, 'an empty reply box');
  run(e, `FHC.repV('review', 'text', '送っていない返信')`); assert.equal(run(e, `FHC.unsaved()`), true);
  const f = scene(); data(f);
  run(f, `FHC.newPatrol('F01')`); assert.equal(run(f, `FHC.unsaved()`), false, 'a form just opened');
  run(f, `FHC.fi('summary', '書いた')`); assert.equal(run(f, `FHC.unsaved()`), true);
  run(f, `FHC.cancel()`); assert.equal(run(f, `FHC.unsaved()`), false);
  // doLogout asks about them and stops them, in both copies of the function
  const lo0 = SRC.indexOf('function doLogout() {'), lo = SRC.slice(lo0, SRC.indexOf('}).apply(this,arguments);\n}', lo0));
  assert.equal(lo.split('FHC.unsaved && FHC.unsaved()').length - 1, 2);
  assert.equal(lo.split('FHC.onLogout()').length - 1, 2);
});
