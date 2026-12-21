// v1275 Head Chef Dashboard（UI案119 の答え：Moto さん 12/20 17:05 HST 「1A 2A 3A 4A（GM・CEO にも見える） 5A 6A 7B 8A」）。
// The app’s real functions of index.html in a VM, synthetic numbers only (no production data):
//  1A closed months = the accounting PL (pl_public, the meeting tab’s _meetPlKpi), 2A judged on the meeting tab’s line (_meetStatus 'fc'),
//  3A this month and months still waiting for the PL in grey without a judgment, 4A the action board (not started / doing / done + result),
//  GM・CEO see it read-only, 5A “not acting” per store, 6A the total score only for GM・CEO, 7B no reminders, 8A Japanese first (English too).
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
  '_meetKpiDef', 'getMeetThreshold', '_meetHasAct', '_meetStatus', '_meetPlKpi', '_meetPlProv'];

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
const P = (sid, day, decision, o = {}) => ({ id: uid(), store_id: sid, day, decision, summary: o.summary || decision + ' ' + sid, facts: o.facts || '', done: '', next_date: o.next_date || null, next_what: o.next_what || '',
  next_how: o.next_how || '', follow: [], extra: {}, author_name: 'Chef Test', version: 1, mine: true, created_at: day + 'T20:00:00Z' });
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
const ACTIONS = () => [
  A('F02', 'todo', { note: 'ランチの小鉢の量を見直す', kind: 'measure', day: '2026-11-28', due: '2026-12-15' }),
  A('F02', 'doing', { note: '天ぷらの衣の量を量る', kind: 'measure', day: '2026-12-08', started_on: '2026-12-08', due: '2026-12-22' }),
  A('F02', 'done', { note: 'エビの仕入れ先を 2 社で比べた', kind: 'vendor', day: '2026-09-01', started_on: '2026-09-01', done_on: '2026-09-10', result: 'better', result_note: '1 割安くなった' }),
  A('F02', 'done', { note: '', kind: 'recipe', day: '2026-11-01', started_on: '2026-11-02', done_on: '2026-11-05' }),
  A('F06', 'todo', { note: '仕込みの量を決める', kind: 'prep', day: '2026-12-18', due: '2026-12-30' }),
  A('F05', 'doing', { note: '', kind: 'teach', day: '2026-12-10', started_on: '2026-12-10', due: '2026-12-24' }),
  A('F01', 'dropped', { note: 'やめたもの', kind: 'other', day: '2026-12-02' })
];
const PATROLS = () => [P('F02', '2026-12-08', 'change', { summary: '天ぷらの衣が厚い日がある', facts: '揚げ油の交換が早い' }), P('F04-K', '2026-12-15', 'check', { summary: '盛り付けの量を確かめる', next_date: '2026-12-22', next_what: '5 食ずつ量る', next_how: '平均 80g±3g' }),
  P('F05', '2026-12-10', 'keep', { summary: '今のまま' }), P('F01', '2026-11-20', 'keep', { summary: '先月の記録' })];
const data = (c, o = {}) => run(c, `FHC._.setData(${J(Object.assign({ ym: '2026-12', me: { role: 'chef', user: 'u-chef', name: 'Chef Test' }, perms: { patrol: true, review: true, settings: false, reply: false, action: true },
  today: '2026-12-20', stores: [], patrols: PATROLS(), actions: ACTIONS(), chefs: [], settings: { score: { value: {}, version: 0 }, split: { value: {}, version: 0 } }, stamp: 'a'.repeat(32) }, o))}); FHC._.S().at = 0;`);
const tick = () => new Promise(r => setImmediate(r));
const settle = async () => { for (let i = 0; i < 8; i++) await tick(); };
const calls = c => plain(run(c, `CALLS.map(function(x){ return x.p; })`));
const last = (c, action) => { const a = calls(c).map((p, i) => [p, i]).filter(([p]) => p.action === action); return a.length ? a[a.length - 1] : [null, -1]; };
const answer = async (c, i, v) => { run(c, `CALLS[${i}].res(${J(v)})`); await settle(); };
const refuse = async (c, i, code) => { run(c, `CALLS[${i}].rej(ERR(${J(code)}))`); await settle(); };
const grid = c => plain(run(c, `FHC._.gridOf()`));
const row = (G, sid) => G.rows.find(r => r.id === sid);

test('1A・2A: a closed month is the accounting PL (the meeting tab’s rounded rate), judged on the meeting tab’s line; 108% is still △, above is ✕; the line follows the meeting tab’s setting', () => {
  const c = scene(); data(c);
  const G = grid(c);
  assert.deepEqual(G.months, ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
  assert.equal(G.res, '2026-11', 'the newest closed month with a PL');
  const f02 = row(G, 'F02').cells['2026-11'];
  assert.deepEqual([f02.kind, f02.rate, f02.st, f02.diff], ['final', 32, 'miss', 2.5], 'Tenkichi 32.0% vs 29.5% → 108.5% → ✕, 2.5 above');
  assert.deepEqual([row(G, 'F01').cells['2026-11'].st, row(G, 'F04-K').cells['2026-11'].st], ['ok', 'warn']);
  const f05 = row(G, 'F05').cells['2026-11'];
  assert.deepEqual([f05.rate, f05.st], [27, 'warn'], 'exactly 108% of the target is △ (the meeting tab: r ≤ 108)');
  // the same line as the meeting tab: a stricter setting there makes it ✕ here too
  set(c, 'meeting_kpi_thresholds', { fc: { green: 100, yellow: 107 } });
  assert.equal(row(grid(c), 'F05').cells['2026-11'].st, 'miss');
  // the same numbers as the meeting tab: _meetPlKpi’s rate (0.1 rounding), _meetStatus’s judgment
  set(c, 'meeting_kpi_thresholds', {});
  for (const sid of Object.keys(RATES)) for (const ym of MONTHS) {
    const k = plain(run(c, `_meetPlKpi(${J(sid)}, ${J(ym)})`)), cell = row(grid(c), sid).cells[ym];
    if (!k) { assert.notEqual(cell.kind, 'final', sid + ' ' + ym); continue; }
    assert.equal(cell.rate, k.fcRate, sid + ' ' + ym + ' rate');
    assert.equal(cell.st, run(c, `_meetStatus('fc', ${k.fcRate}, k2ExplicitTarget(${J(sid)}, ${J(ym)}, 'foodCost'), true)`), sid + ' ' + ym + ' judgment');
  }
});

test('1A: the company is Σ PL cogs ÷ Σ PL sales against the sales-weighted target; final only when every store has its PL (else grey, “some stores”); a preliminary PL says so', () => {
  const c = scene(); data(c);
  const co = grid(c).co['2026-11'];
  const cogs = 11000 + 12800 + 9900 + 5400 + 2800, sales = 150000, tgt = (24 * 50000 + 29.5 * 40000 + 32 * 30000 + 25 * 20000 + 25 * 10000) / sales;
  assert.deepEqual([co.kind, co.rate, co.st, co.n], ['final', Math.round(cogs * 1000 / sales) / 10, 'warn', 5]);
  assert.equal(co.tgt.toFixed(4), tgt.toFixed(4)); assert.equal(co.diff, Math.round((27.9 - tgt) * 10) / 10);
  // LaLa opened in September: July and August are “before opening”, not missing
  const lala = row(grid(c), 'F06');
  assert.deepEqual([lala.cells['2026-07'].kind, lala.cells['2026-08'].kind, lala.cells['2026-09'].kind], ['pre', 'pre', 'final']);
  assert.equal(grid(c).co['2026-08'].kind, 'final', 'a store before its opening does not hold the company');
  // one store without its PL: the month waits (grey) with the stores that are counted, never a judgment
  const p = run(c, `ls('pl_public', {})`); delete p['2026-10']['F05']; set(c, 'pl_public', p);
  for (const sid of Object.keys(RATES)) month(c, sid, '2026-10', 1000, 300);
  const w = grid(c).co['2026-10'];
  assert.deepEqual([w.kind, w.st, w.n, w.of, w.finN, w.rate.toFixed(1)], ['wait', undefined, 5, 5, 4, '30.0'], 'grey, on the app’s purchases ÷ sales for every store (one basis)');
  assert.ok(run(c, `FHC._.homeHtml()`).includes('会計待ち'));
  // a preliminary PL is used (as the meeting tab does) and marked
  pl(c, '2026-11', { F01: { sales: 50000, cogs: 11000, prov: true } });
  assert.deepEqual([grid(c).co['2026-11'].prov, row(grid(c), 'F01').cells['2026-11'].prov], [true, true]);
  assert.ok(run(c, `FHC._.homeHtml()`).includes('暫定'));
});

test('3A: this month is the app’s purchases ÷ sales to yesterday, grey and not judged; a closed month still waiting for its PL is grey too; no figure says why', () => {
  const c = scene(); data(c);
  const G = grid(c), cur = row(G, 'F01').cells['2026-12'];
  assert.deepEqual([cur.kind, cur.rate.toFixed(1), cur.st, cur.per.to], ['part', '24.0', undefined, '2026-12-19']);
  assert.deepEqual([G.co['2026-12'].kind, G.co['2026-12'].rate.toFixed(4)], ['part', ((480 + 600 + 660 + 520 + 500) * 100 / 10000).toFixed(4)]);
  // early January: December has no PL yet → 会計待ち (grey), November stays the result
  const j = scene({ today: '2027-01-05' }); data(j, { ym: '2027-01', today: '2027-01-05' });
  const J1 = grid(j);
  assert.deepEqual([J1.res, row(J1, 'F02').cells['2026-12'].kind, row(J1, 'F02').cells['2026-12'].st], ['2026-11', 'wait', undefined]);
  // a business day without sales: no grey figure, the reason instead
  run(c, `delete ACTS['F02']['2026-12-03'];`);
  const m = row(grid(c), 'F02').cells['2026-12'];
  assert.deepEqual([m.rate, m.n.state], [null, 'sales_missing']);
  run(c, `FHC.pick('F02')`);
  assert.ok(run(c, `FHC.render()`).includes('売上が未入力の営業日がある（集計できない）'));
  // no judgment on this month anywhere: the table (behind “表で見る”, v1277), each card’s December cell and “to date” box, and the store’s big grey number
  run(c, `FHC.tbl()`);
  const H = run(c, `FHC._.homeHtml()`);
  const rows = H.split('<tr class="hc-mrow"').slice(1).map(x => x.split('</tr>')[0]);
  assert.equal(rows.length, 5);
  for (const r of rows) { const td = r.split('<td>'); assert.ok(td[7] && !/hc-j-(ok|warn|miss)/.test(td[7]), 'December cell: ' + td[7]); }
  const cards = H.split('<article class="hc-k ').slice(1);
  assert.equal(cards.length, 6, 'the company card and five stores');
  for (const k of cards) {
    const dec = k.split('<span class="hc-kmm">').slice(1)[5].split('</div>')[0];
    assert.ok(dec.startsWith('12月') && !/hc-kc-(ok|warn|miss)|[◎△✕]/.test(dec), 'card, December: ' + dec);
    const part = k.split('hc-kx hc-kx-part">')[1].split('</div>')[0];
    assert.ok(!/hc-kc-(ok|warn|miss)|[◎△✕]/.test(part) && (part.includes('良し悪しなし') || part.includes('売上が未入力の営業日がある')), 'card, to date: ' + part);
  }
  run(c, `FHC.tbl()`);
  for (const sid of ['F01', 'F02', 'F04-K', 'F05', 'F06']) {
    const big = run(c, `FHC._.storeHtml(${J(sid)})`).split('hc-big hc-big-gray')[1].split('</div></div>')[0];
    assert.ok(!/hc-j-(ok|warn|miss)/.test(big), sid + ' big December: ' + big);
  }
});

test('streak: ✕ counts the ✕ months in a row; △ counts the months above the target in a row (△ or ✕); it stops at a month without a PL', () => {
  const c = scene(); data(c);
  const G = grid(c);
  assert.equal(row(G, 'F02').streak, 5, 'Tenkichi ✕ July to November');
  assert.equal(row(G, 'F04-K').streak, 3, 'Kaimuki △ in November after ✕ October, △ September; August was on target');
  assert.equal(row(G, 'F06').streak, 3, 'LaLa ✕ since it opened');
  assert.equal(row(G, 'F01').streak, 0, 'on target');
  // ✕ counts only the ✕ months: Kaimuki ✕ in November and October after △ in September → 2, not 3
  pl(c, '2026-11', { 'F04-K': { sales: 30000, cogs: 10500 } });
  assert.deepEqual([row(grid(c), 'F04-K').res.st, row(grid(c), 'F04-K').streak], ['miss', 2]);
  pl(c, '2026-11', { 'F04-K': { sales: 30000, cogs: 9900 } });
  const p = run(c, `ls('pl_public', {})`); delete p['2026-09']['F02']; set(c, 'pl_public', p);
  assert.equal(row(grid(c), 'F02').streak, 2, 'stops at September without a PL');
  assert.ok(run(c, `FHC._.homeHtml()`).includes('2 か月続けて ✕ 高い'));
});

test('5A: not acting = last result △ or ✕ and (no action · past its check date · not started · not visited this month); acting = doing or done this or last month', () => {
  const c = scene(); data(c);
  const why = sid => plain(run(c, `(function(){ var G = FHC._.gridOf(), r = G.rows.filter(function(x){ return x.id === ${J(sid)}; })[0]; return FHC._.whyOf(r, FHC._.workOf(${J(sid)})); })()`));
  assert.deepEqual(why('F02'), ['over', 'todo'], 'Tenkichi: an action past its date, one not started (it is visited and has one going)');
  assert.deepEqual(why('F04-K'), ['none'], 'Kaimuki △: visited but no action');
  assert.deepEqual(why('F06'), ['todo', 'nopat'], 'LaLa ✕: an action not started yet, not visited');
  assert.deepEqual(why('F05'), [], 'Marujuu △: doing, visited');
  assert.deepEqual(why('F01'), [], 'ToriTon ◎ is never listed');
  const w = plain(run(c, `FHC._.workOf('F02')`));
  assert.deepEqual([w.todo.length, w.doing.length, w.done.length, w.over.length, w.recent.length, w.active, w.none, w.patrolled], [1, 1, 2, 1, 1, true, false, true]);
  assert.equal(plain(run(c, `FHC._.workOf('F01')`)).todo.length, 0, 'a dropped action is not counted');
  // v1277（UI案120 の 4A）：上の一覧はやめて、理由はそれぞれの店のカードの中に、やることの名前と日付で
  const h = run(c, `FHC._.homeHtml()`);
  const cardOf = name => h.split('<article class="hc-k ').find(k => k.includes('<h3 class="hc-kn">' + name + '</h3>'));
  assert.ok(cardOf('Tenkichi').includes('5 か月続けて ✕ 高い') && cardOf('Tenkichi').includes('<b>取り組めていない</b>　「ランチの小鉢の量を見直す」が期限（12/15）を過ぎ、まだ始めていません。'));
  assert.ok(cardOf('Totoya Kaimuki').includes('3 か月続けて目標より高い') && cardOf('Totoya Kaimuki').includes('<b>取り組めていない</b>　やることがありません。') && cardOf('Totoya Kaimuki').includes("FHC.actNew('F04-K')"));
  assert.ok(cardOf('LaLa').includes('<b>取り組めていない</b>　まだ始めていないやることがあります（「仕込みの量を決める」）。今月まだ巡回していません。'));
  assert.ok(cardOf('Tenkichi').includes('<b>取り組めている</b>　「天ぷらの衣の量を量る」（12/8 から）') && cardOf('Marujuu').includes('<b>取り組めている</b>　「教える」（12/10 から）'), 'acting: Tenkichi and Marujuu (doing)');
  assert.ok(cardOf('Tenkichi').includes('<b>できた</b>　「レシピを直す」（11/5）（12月が締まったら、そのあとの原価率が出ます）'), 'done last month, its result after the next close');
  assert.ok(!cardOf('Marujuu').includes('<b>取り組めていない</b>') && !cardOf('ToriTon').includes('<b>取り組めていない</b>') && cardOf('ToriTon').includes('巡回がまだでも「取り組めていない」には入れません'));
  assert.ok(h.includes('今月の巡回') && h.includes('3<span class="hc-tmax"> / 5'), '3 of 5 stores visited this month');
  assert.ok(h.includes('できた 1・やっている 2・まだ 2') && h.includes('期限切れ 1'), 'done this or last month 1, doing 2, not started 2, overdue 1');
  assert.ok(/取り組めていない<\/div><div class="hc-ktv">3</.test(h) && h.includes("FHC.cf('bad')"), 'three stores not acting, and a button to see only them');
});

test('an older server (no actions yet): the board says it waits for the update, nothing is counted as missing, and only the visit is judged', () => {
  const c = scene(); data(c, { actions: undefined, perms: { patrol: true, review: true } });
  let h; assert.doesNotThrow(() => { h = run(c, `FHC._.homeHtml()`); }, 'the home screen draws without actions');
  assert.ok(h.includes('やることは、サーバーの更新のあとに使えます'));
  assert.ok(!h.includes('やることがありません'), 'no “no action” while the server cannot tell');
  run(c, `FHC.pick('F06')`);
  let d; assert.doesNotThrow(() => { d = run(c, `FHC.render()`); }, 'the store screen draws without actions');
  assert.ok(d.includes('サーバーの更新のあとに使えます')); assert.ok(!d.includes('FHC.actNew'));
});

test('4A・6A: the Head Chef writes on the board; GM and CEO see the same board read-only (and the score card); AM sees the board, no score', () => {
  const c = scene(); data(c);
  run(c, `FHC.pick('F02')`);
  const h = run(c, `FHC.render()`);
  for (const s of ['ランチの小鉢の量を見直す', '期限を 5 日過ぎています', '始めた', 'やめる', '天ぷらの衣の量を量る', '12/8 から・12/22 に確かめる', '終わった', 'エビの仕入れ先を 2 社で比べた', '9/10 にできた',
    'その後の原価率：10月 36.0%・11月 32.0%（前の月 8月 32.5%）', '11/5 にできた', '12月が締まったら、ここに出ます（前の月 10月 36.0%）', 'よくなった', '変わらない', '1 割安くなった', 'やることを足す'])
    assert.ok(h.includes(s), 'chef: ' + s);
  assert.ok(!/総合点/.test(run(c, `FHC.back(); FHC.render()`)), 'no total score for the Head Chef');
  for (const r of ['gm', 'ceo']) {
    const g = scene({ role: r }); data(g, { me: { role: r, user: 'u-' + r, name: r.toUpperCase() }, perms: { patrol: false, review: false, settings: true, reply: true, action: false } });
    const home = run(g, `FHC.render()`);
    assert.ok(home.includes('総合点（12月・GM・CEO だけ）'), r + ': the score card');
    run(g, `FHC.pick('F02')`);
    const d = run(g, `FHC.render()`);
    assert.ok(d.includes('ランチの小鉢の量を見直す') && d.includes('天ぷらの衣の量を量る') && d.includes('1 割安くなった'), r + ': sees what the Head Chef entered');
    assert.ok(d.includes('見るだけです（書くのは Head Chef）'));
    assert.ok(!/FHC\.act\(|FHC\.actResult|FHC\.actNew|FHC\.newPatrol/.test(d), r + ': no buttons that write');
    run(g, `FHC.actNew('F02'); FHC.act(${J(plain(run(g, `FHC._.S().data.actions[0].id`)))}, 'start')`);
    assert.equal(calls(g).length, 0, r + ': nothing is sent');
    run(g, `FHC.go('score')`); assert.ok(run(g, `FHC.render()`).includes('総合点の内訳（7 項目）'), r + ': the 7 items');
  }
  const a = scene({ role: 'am' }); data(a, { me: { role: 'am', user: 'u-am', name: 'AM' }, perms: { patrol: false, review: false, settings: false, reply: true, action: false } });
  assert.ok(!run(a, `FHC.render()`).includes('総合点'), 'AM: no score card (6A: GM・CEO)');
  run(a, `FHC.go('score')`); assert.equal(run(a, `FHC._.S().view`), 'cost');
});

test('adding an action: three choices (what · when to check · start today or later), a word optional; missing choices are framed and nothing is sent; one id for retries', async () => {
  const c = scene(); data(c);
  run(c, `FHC.pick('F04-K'); FHC.actNew('F04-K')`);
  let h = run(c, `FHC.render()`);
  for (const s of ['やることを足す', '量を量る', 'レシピを直す', '仕入れ先・値段', '仕込みの量・ロス', '教える', 'その他', '1 週間後', '12/27', '2 週間後', '1/3', '来月のはじめ', '1/4', '今日から始める', 'あとで始める', 'キーボードのマイク'])
    assert.ok(h.includes(s), s);
  assert.deepEqual(plain(run(c, `FHC._.dueOpts().map(function(o){ return o.d; })`)), ['2026-12-27', '2027-01-03', '2027-01-04'], 'early next month = the first Monday');
  run(c, `FHC.addSave()`);
  assert.equal(calls(c).length, 0); assert.deepEqual(plain(run(c, `FHC._.S().add.miss`)), ['kind', 'due', 'start']);
  assert.ok(run(c, `FHC.render()`).includes('hc-q hc-miss'));
  run(c, `FHC.addV('kind', 'vendor'); FHC.addV('due', '2027-01-03'); FHC.addV('note', 'エビの値段を 2 社で聞く'); FHC.addV('start', 'now')`);
  assert.equal(run(c, `FHC.unsaved()`), true, 'choices made: asked before leaving');
  run(c, `FHC.addV('due', '2027-02-01')`); assert.equal(run(c, `FHC._.S().add.due`), '2027-01-03', 'only the offered dates');
  run(c, `FHC.addSave()`);
  const [q, i] = last(c, 'hc_action');
  assert.deepEqual([q.op, q.store_id, q.kind, q.note, q.due, q.start], ['add', 'F04-K', 'vendor', 'エビの値段を 2 社で聞く', '2027-01-03', 'now']);
  assert.match(q.client_id, /^[0-9a-f-]{36}$/i);
  await refuse(c, i, 'network');
  assert.equal(run(c, `FHC._.S().view`), 'add', 'stays on the form after a failure');
  run(c, `FHC.addSave()`);
  const [q2, i2] = last(c, 'hc_action');
  assert.equal(q2.client_id, q.client_id, 'the retry uses the same id (no second action)');
  await answer(c, i2, A('F04-K', 'doing', { kind: 'vendor', note: 'エビの値段を 2 社で聞く', due: '2027-01-03', day: '2026-12-20', started_on: '2026-12-20' }));
  assert.deepEqual([run(c, `FHC._.S().view`), run(c, `FHC._.S().sel`)], ['store', 'F04-K']);
  assert.ok(run(c, `FHC.render()`).includes('エビの値段を 2 社で聞く'), 'on the board right away');
  assert.equal(last(c, 'hc_data')[0].ym, '2026-12', 'read again');
});

test('changing an action: the version read goes along; a refusal (changed elsewhere) reloads; drop asks first; the result keeps a word; a login change drops the answer', async () => {
  const c = scene(); data(c);
  const ids = plain(run(c, `FHC._.S().data.actions.map(function(a){ return a.id; })`));
  run(c, `FHC.pick('F02'); FHC.act(${J(ids[0])}, 'start')`);
  let [q, i] = last(c, 'hc_action');
  assert.deepEqual([q.op, q.id, q.expect_version], ['start', ids[0], 1]);
  run(c, `FHC.act(${J(ids[1])}, 'done')`); assert.equal(calls(c).filter(p => p.action === 'hc_action').length, 1, 'one change at a time');
  await refuse(c, i, 'conflict');
  assert.ok(run(c, `TOASTS.join('|')`).includes('ほかの画面で先に変わりました'));
  assert.equal(last(c, 'hc_data')[0].ym, '2026-12', 'reloaded after the refusal');
  run(c, `CONFIRM_ANSWER = false; FHC.act(${J(ids[1])}, 'drop')`);
  assert.equal(calls(c).filter(p => p.action === 'hc_action').length, 1, 'drop asks first; no → nothing sent');
  run(c, `DOM['hc-arn-${ids[2]}'] = { value: '値段が下がった' }; FHC.actResult(${J(ids[2])}, 'same')`);
  [q, i] = last(c, 'hc_action');
  assert.deepEqual([q.op, q.result, q.result_note, q.expect_version], ['result', 'same', '値段が下がった', 1]);
  run(c, `FHC.onLogout()`);
  await answer(c, i, Object.assign(plain(run(c, `null`)) || {}, { id: ids[2], status: 'done', version: 2 }));
  assert.equal(run(c, `FHC._.S().data`), null, 'nothing of the previous login comes back');
});

test('the screens (v1277 cards): the company card first, then the stores most worrying first; bars from 0% on one scale with the target line and words; the table folded; English; no NaN or undefined; no flash / pt / prev-month / held words', () => {
  for (const lang of ['ja', 'en']) {
    const c = scene({ lang }); data(c);
    const h = run(c, `FHC.render()`);
    assert.ok(!/NaN|undefined|\[object Object\]/.test(h), lang);
    for (const s of lang === 'ja' ? ['速報', 'pt', '前月同期間比', '比較保留'] : ['Flash', 'pt', 'prev. month', 'Held']) assert.ok(!h.includes(s), lang + ' not ' + s);
    assert.ok(!h.includes('<table') && h.includes('aria-expanded="false" onclick="FHC.tbl()"'), lang + ': the table starts folded (2A)');
    const names = [...h.matchAll(/<h3 class="hc-kn">([^<]+)<\/h3>/g)].map(m => m[1]);
    assert.deepEqual(names, [lang === 'ja' ? '全社（5 店）' : 'Company (5 stores)', 'LaLa', 'Tenkichi', 'Totoya Kaimuki', 'Marujuu', 'ToriTon'], lang + ': company first, then not acting ✕, not acting △, △, ◎ (3A)');
    assert.ok(h.includes(lang === 'ja' ? '△ 目標の 108% まで' : 'Up to 108% of target'), 'the line, in words');
    assert.ok(h.includes(lang === 'ja' ? '棒は 0〜40%（どの店も同じ目盛り）' : 'Bars 0–40% (same scale for every store)'), 'one scale from 0 (1A)');
    const ten = h.split('<article class="hc-k ').find(k => k.includes('>Tenkichi</h3>'));
    assert.ok(ten.includes('class="hc-kb hc-kb-miss" style="height:80.0%"') && ten.includes('class="hc-kt2" style="bottom:73.8%"') && ten.includes('class="hc-kb hc-kb-gray"'), 'November ✕ 32/40 from 0, the target 29.5 dashed, this month grey');
    assert.ok(ten.includes(lang === 'ja' ? 'Tenkichi 12月：30.0%（途中・良し悪しなし）・目標 29.5%' : 'Tenkichi 2026-12: 30.0% (to date, not judged) · target 29.5%'), 'the hover text');
    run(c, `FHC.tbl()`);
    assert.ok(run(c, `FHC.render()`).includes('<table class="hc-tbl hc-mtbl">'), 'the table opens');
    run(c, `FHC.pick('F02')`);
    const d = run(c, `FHC.render()`);
    assert.ok(!/NaN|undefined|\[object Object\]/.test(d), lang + ' store');
    assert.ok(d.includes('class="hc-svg hc-pc"') && d.includes('hc-hbars hc-sp'), 'bars for PC and phone');
    assert.ok(/<path d="M[^"]+" class="hc-bar hc-b-miss"/.test(d) && d.includes('hc-b-gray') && d.includes('class="hc-tgt"'), 'status bars, the grey month, the target line');
    assert.ok(d.includes(lang === 'ja' ? '>0%</text>' : '>0%</text>'), 'the axis starts at 0%');
    assert.ok(d.includes(lang === 'ja' ? '12月 30.0%（途中）・目標 29.5%' : 'to date'), 'the hover text');
    run(c, `FHC.actNew('F02')`); assert.ok(!/NaN|undefined/.test(run(c, `FHC.render()`)), lang + ' add');
  }
});

// ---------------------------------------------------------------- stage 3: the Head Chef review (中間レビュー) shows the dashboard’s numbers and the work
const ME = '00000000-0000-4000-8000-0000000000e1';
const review = (o = {}) => Object.assign({ ym: '2026-12', author: ME, author_name: 'Chef Test', status: 'draft', version: 3, submitted_no: 0, state_ver: 0, confirmed_no: null, deadlines: {}, overdue: {} }, o);
async function openReview(c, get) {
  run(c, `FHC.mode(true); FHC.reviewHtml()`);
  let [, i] = last(c, 'hc_review_list');
  await answer(c, i, { ym: '2026-12', role: 'chef', me: ME, deadlines: {}, reviews: [review(get.review || {})] });
  run(c, `FHC.reviewHtml()`);
  [, i] = last(c, 'hc_review_get');
  await answer(c, i, Object.assign({ review: review(), body: { v: 1, summary: '', consult: '' }, submissions: [], replies: [], perms: { edit: true, submit: true } }, get));
  return run(c, `FHC.reviewHtml()`);
}

test('stage 3: the live review shows the closed month on the PL with its judgment, this month in grey, and the work (not acting / acting); no flash or prev-month words; the version carries them', async () => {
  const c = scene(); data(c);
  const h = await openReview(c, {});
  for (const s of ['数字（自動・ダッシュボードと同じ）', '11月の結果（会計 PL）', '27.9%', '△ 少し高い', '目標 27.3%・目標より 0.6 高い', '◎ 目標内 1（ToriTon）', '✕ 高い 2（Tenkichi・LaLa）', '12月（途中）',
    '取り組み（自動・今）', '期限を過ぎた 1', '取り組めていない', 'Totoya Kaimuki', 'やることがありません', '取り組めている', '総合点'])
    assert.ok(h.includes(s), s);
  assert.ok(!/速報|前月同期間比|比較保留/.test(h), 'no old words in the live review');
  assert.ok(!/NaN|undefined|\[object Object\]/.test(h));
  const sn = plain(run(c, `FHC._.makeSnap('2026-12')`));
  assert.deepEqual([sn.company.res.ym, sn.company.res.act, sn.company.res.st, sn.company.res.miss, sn.company.cur.kind], ['2026-11', 27.9, 'warn', ['F02', 'F06'], 'part']);
  assert.deepEqual(sn.company.work.bad.map(b => b.id), ['F02', 'F04-K', 'F06']);
  const t2 = sn.stores.find(s => s.id === 'F02').auto;
  assert.deepEqual([t2.res.act, t2.res.st, t2.streak, t2.work.why], [32, 'miss', 5, ['over', 'todo']]);
  // the server keeps company and stores whole (the handler’s shape), so these go into the version as they are
  const { normHcSnap } = await import('../supabase/functions/mid-review/handler.mjs');
  const kept = normHcSnap(sn, '2026-12');
  assert.deepEqual([kept.company.res.act, kept.stores.find(s => s.id === 'F02').auto.work.why], [27.9, ['over', 'todo']]);
});

test('stage 3: a submitted version shows the actions the server copied (as they were), and an older v1273 version keeps its own numbers', async () => {
  const c = scene(); data(c);
  const sn = plain(run(c, `FHC._.makeSnap('2026-12')`));
  sn.actions = [{ id: 'a1', store_id: 'F02', kind: 'measure', note: '天ぷらの衣の量を量る', status: 'doing', due: '2026-12-22' }, { id: 'a2', store_id: 'F02', kind: 'vendor', note: '', status: 'done', result: 'better', due: '2026-12-01' }];
  const sub = { no: 1, at: '2026-12-15T20:00:00Z', by: 'Chef Test', body: { v: 1, summary: '所見', consult: 'none' }, snapshot: sn };
  let h = await openReview(c, { review: review({ status: 'submitted', submitted_no: 1 }), submissions: [sub], perms: { edit: true, submit: true } });
  run(c, `FHC.rvNo(1); FHC.rvFold('F02', true)`); h = run(c, `FHC.reviewHtml()`);
  assert.ok(h.includes('取り組み（自動・提出したとき）'));
  assert.ok(h.includes('やること（提出時）') && h.includes('やっている：天ぷらの衣の量を量る') && h.includes('できた：仕入れ先・値段 （よくなった）'), 'the copied actions, as submitted');
  // a v1273 version (no auto fields) keeps the numbers it was made with
  const c2 = scene(); data(c2);
  const old = { no: 1, at: '2026-12-10T20:00:00Z', by: 'Chef Test', body: { v: 1, summary: '前の版', consult: 'none' },
    snapshot: { v: 1, ym: '2026-12', mode: 'flash', period: { from: '2026-12-01', to: '2026-12-09' }, company: { act: 30.1, tgt: 29.0, diff: 1.1, n: 5, of: 5, prev_hold: 'no_days' }, stores: [{ id: 'F02', name: 'Tenkichi', act: 31, tgt: 29.5, diff: 1.5, decision: 'check' }], counts: {}, score: { total: 10, max: 100, rows: [] } } };
  await openReview(c2, { review: review({ status: 'submitted', submitted_no: 1 }), submissions: [old], perms: { edit: false, submit: false } });
  run(c2, `FHC.rvNo(1)`);
  const h2 = run(c2, `FHC.reviewHtml()`);
  assert.ok(h2.includes('全社の数字（自動）') && h2.includes('30.1%'), 'the v1273 version as it was');
  assert.ok(!/NaN|undefined|\[object Object\]/.test(h2));
});

test('Waikiki (F03・F03-G): the accounting PL is one sheet for both stores, so each store is “combined” (grey, no judgment, like the meeting tab) and the company counts the combined PL once', () => {
  const c = scene(); data(c);
  run(c, `STORES_ALL.push({ id:'F03', name:'Five Star Poke', active:true }, { id:'F03-G', name:'Garlic Shack', active:true });`);
  target(c, 'F03', 30); target(c, 'F03-G', 28);
  month(c, 'F03', '2026-11', 1000, 310); month(c, 'F03-G', '2026-11', 500, 140);
  month(c, 'F03', '2026-12', 1000, 300); month(c, 'F03-G', '2026-12', 500, 150);
  // no combined sheet yet: the month waits for the PL, and the company waits too
  let G = grid(c);
  assert.deepEqual([row(G, 'F03').cells['2026-11'].kind, G.co['2026-11'].kind], ['wait', 'wait']);
  // the combined sheet arrives (the PL import keeps Waikiki under 'F03+F03-G'), as the meeting tab reads it
  pl(c, '2026-11', { 'F03+F03-G': { sales: 45000, cogs: 13050 } });
  assert.deepEqual([run(c, `_meetPlKpi('F03', '2026-11')`), run(c, `_meetPlKpi('F03-G', '2026-11')`)], [null, null], 'the meeting tab has no per-store figure either');
  G = grid(c);
  const f3 = row(G, 'F03').cells['2026-11'], f3g = row(G, 'F03-G').cells['2026-11'];
  assert.deepEqual([f3.kind, f3.rate, f3.st, f3g.kind, f3g.rate.toFixed(1)], ['comb', 31, undefined, 'comb', '28.0'], 'grey on the app’s purchases ÷ sales, not judged');
  const co = G.co['2026-11'];
  const cogs = 11000 + 12800 + 9900 + 5400 + 2800 + 13050, sales = 150000 + 45000;
  const tgt = (24 * 50000 + 29.5 * 40000 + 32 * 30000 + 25 * 20000 + 25 * 10000 + 29 * 45000) / sales;
  assert.deepEqual([co.kind, co.rate, co.n, co.comb], ['final', Math.round(cogs * 1000 / sales) / 10, 7, ['F03', 'F03-G']], 'the combined PL once (not twice), the company is final');
  assert.equal(co.tgt.toFixed(4), tgt.toFixed(4), 'the two stores’ targets averaged, weighted by the combined sales');
  // not judged, no streak, not “not acting” (nothing to judge), not counted in ◎ △ ✕
  const r3 = row(G, 'F03');
  assert.deepEqual([r3.streak, plain(run(c, `FHC._.whyOf(FHC._.gridOf().rows.filter(function(r){ return r.id === 'F03'; })[0], FHC._.workOf('F03'))`))], [0, []]);
  const h = run(c, `FHC._.homeHtml()`);
  assert.ok(h.includes('合算') && h.includes('Waikiki の会計 PL は 2 店で 1 つ') && h.includes('Waikiki は 2 店合算の PL を 1 回だけ'));
  assert.ok(!/Five Star Poke（|・Five Star Poke/.test(h.split('月ごとの原価率')[0].replace(/まだ：[^<]*/g, '')), 'not among ◎ △ ✕');
  const s = run(c, `FHC._.storeHtml('F03')`);
  assert.ok(s.includes('合算') && s.includes('店ごとの良し悪しは付けません') && !/会計 PL がまだありません/.test(s));
  assert.ok(!/NaN|undefined/.test(h + s));
  // English
  run(c, `curLang = 'en'`);
  const he = run(c, `FHC._.homeHtml()`);
  assert.ok(he.includes('Combined') && he.includes('counted once for the company') && !/合算/.test(he));
  // the closed month is also what the review keeps for Waikiki: no result line (not judged), this month in grey
  run(c, `curLang = 'ja'`);
  const au = plain(run(c, `FHC._.makeSnap('2026-12')`)).stores.find(x => x.id === 'F03').auto;
  assert.deepEqual([au.res, au.cur.kind], [null, 'part']);
});
