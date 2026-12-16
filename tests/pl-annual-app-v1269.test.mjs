// v1269（UI案117）：年間業績推移（PL）の画面の計算。本物の index.html の関数を VM で（合成データだけ・金額は架空）。仕様：docs/PL_ANNUAL_UI117_JA.md
// 予算：計画の until まで KGI・そのあと Funergy＋ の承認済み（F）／未承認は会議タブと同じ計算（M）。確定：確定の印 → ファイルの暫定の印。計上なし＝実績 0。
// 実績はセントで足し、予算は元の精度。全店の率は分子・分母を足してから。分解の和＝利益の差。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(new URL('./runtime/', import.meta.url));
const XLSX = require('xlsx');
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const J = x => JSON.parse(JSON.stringify(x));   // VM の中の配列・オブジェクトを比べられる形に
function fnSrc(name) {
  let i = html.indexOf('\nfunction ' + name + '(');
  if (i < 0) { i = html.indexOf('\nasync function ' + name + '('); if (i >= 0) i += 6; }
  assert.ok(i >= 0, name);
  let d = 0, k = html.indexOf('{', i);
  for (; k < html.length; k++) { if (html[k] === '{') d++; else if (html[k] === '}') { d--; if (!d) break; } }
  return html.slice(i + 1, k + 1);
}
const BLOCK = html.slice(html.indexOf('/* ============================================================\n   v1269（UI案117'), html.indexOf('/* セキュアページの中身（タブ: 成長カルテ｜簡易PL） */'));
assert.ok(BLOCK.length > 10000, 'the v1269 block');

// 合成の予算（店 ID × 月 → [額, 状態]）
function load({ budgets = {}, stores = [], store = {}, ss = null } = {}) {
  const toasts = [], calls = [];
  const ctx = {
    console, JSON, Math, Object, Array, String, Number, RegExp, Date, Promise, isFinite, parseInt, parseFloat, XLSX,
    t: ja => ja, escapeHtml: s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    ls: (k, d) => (k in store ? JSON.parse(JSON.stringify(store[k])) : d), lsSet: (k, v) => { store[k] = JSON.parse(JSON.stringify(v)); },
    curYm: () => '2026-12', showToast: (m, k) => toasts.push([k, m]), confirm: () => true, _secRerender() {}, openModal() {}, closeModalDirect() {},
    getStoresAll: () => stores, STORES: stores, _plStoreLabel: k => (stores.find(s => s.id === k) || {}).name || k,
    monthSalesBudget: (id, ym) => (budgets[id + '|' + ym] || [0])[0],
    getBudgets: () => stores.map(s => ({ storeId: s.id })),
    budStatusFor: (b, ym) => (budgets[b.storeId + '|' + ym] || [0, '下書き'])[1],
    bq27On: ym => ym >= '2027-01',
    ssCall: async p => { calls.push(p); return ss ? ss(p) : { legacy: true }; },
    renderSimplePL: () => '<PL分析>', renderHqBudget: () => '<本部予算>', _ssGen: 0, window: {},
    PL_DET_KEY: { inc: 'detailInc', cogs: 'detailCogs', pay: 'detailPay', exp: 'detail', oinc: 'detailOthInc', oexp: 'detailOth' },
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(BLOCK + '\nthis.__ok=1;', ctx);
  return Object.assign(ctx, { toasts, calls, store });
}
const run = (c, code) => vm.runInContext(code, c);
// 1 店 × 月の rec（ドルでセントまで・本物の取り込みと同じ形）。hq＝本部費の行
const REC = (sales, o = {}) => {
  const cogs = o.cogs ?? Math.round(sales * 0.3 * 100) / 100, pay = o.pay ?? Math.round(sales * 0.3 * 100) / 100, opex = o.opex ?? 1000, hq = o.hq ?? 500, dep = o.dep ?? 100;
  const netop = Math.round((sales - cogs - pay - opex) * 100) / 100, netinc = Math.round((netop - hq - dep) * 100) / 100;
  return { c: { sales, cogs, gp: Math.round((sales - cogs) * 100) / 100, payroll: pay, exp: pay + opex, opex, netop, othInc: 0, othExp: hq + dep, netOther: -(hq + dep), netinc },
    ln: [['inc', '40100', 'Sales - Food', '', sales, 8, 0], ['oexp', '85000', 'Depreciation Expense', '', dep, 60, 0], ['oexp', '', 'Head Office Expenses', '', hq, 61, 0]] };
};
const ZERO = { c: { sales: 0, cogs: 0, gp: 0, payroll: 0, exp: 0, opex: 0, netop: 0, othInc: 0, othExp: 0, netOther: 0, netinc: 0 }, zero: true };
const STORES = [{ id: 'F01', name: 'Store A', active: true }, { id: 'F03', name: 'Poke', active: false }, { id: 'F03-G', name: 'Shack', active: false }, { id: 'F06', name: 'New', active: true }];
const ym = m => '2026-' + String(m).padStart(2, '0');
// 計画：A は 1〜12 月 KGI（小数あり）、Waikiki（F03+F03-G）は合同目標、F06 は 9 月開店（1〜8 月 0）。率は A・Waikiki だけ（F06 は目標なし）
const PLAN = { until: '2026-06', stores: {
  F01: { name: 'A', kgi: [100000.5, 100000.25, 1e5, 1e5, 1e5, 1e5, 9e4, 9e4, 9e4, 9e4, 9e4, 9e4], annual: 1140000.75, fc: Array(12).fill(0.3), lab: Array(12).fill(0.25) },
  'F03+F03-G': { name: 'Waikiki', kgi: Array(12).fill(5e4), annual: 6e5, fc: Array(12).fill(0.35), lab: Array(12).fill(0.3) },
  F06: { name: 'Lala', kgi: [0, 0, 0, 0, 0, 0, 0, 0, 3e4, 3e4, 3e4, 3e4], annual: 12e4, fc: Array(12).fill(null), lab: Array(12).fill(null) } }, total: { h1: 900000.75, annual: 1860000.75 } };
function serverData() {
  const months = [];
  for (let m = 1; m <= 11; m++) months.push({ store: 'F01', ym: ym(m), rec: REC(100000 + m * 1000.01), prov: m === 11, ver: 1, file: 'PL.xlsx', at: '2026-12-10T17:36:22Z', by: 'GM' });
  for (let m = 1; m <= 9; m++) months.push({ store: 'F03+F03-G', ym: ym(m), rec: REC(m === 9 ? 20000 : 52000), prov: false, ver: 1, file: 'PL.xlsx', at: '2026-12-10T17:36:22Z', by: 'GM' });
  months.push({ store: 'F03+F03-G', ym: ym(10), rec: ZERO, prov: false, ver: 1, file: 'PL.xlsx', at: '2026-12-10T17:36:22Z' });
  months.push({ store: 'F03+F03-G', ym: ym(11), rec: REC(0, { cogs: 0, pay: 0, opex: -33.2, hq: 0, dep: 0 }), prov: true, ver: 1, file: 'PL.xlsx', at: '2026-12-10T17:36:22Z' });
  for (let m = 1; m <= 8; m++) months.push({ store: 'F06', ym: ym(m), rec: ZERO, prov: false, ver: 1, file: 'PL.xlsx', at: '2026-12-10T17:36:22Z' });
  for (let m = 9; m <= 11; m++) months.push({ store: 'F06', ym: ym(m), rec: REC(25000), prov: m === 11, ver: 1, file: 'PL.xlsx', at: '2026-12-10T17:36:22Z' });
  // Moto さん 12/16 の 1：11 月は確定（確定の印）。F06 の 11 月だけ印を付けない＝暫定のまま
  const confirms = [{ store: 'F01', ym: '2026-11', final: true, note: '1〜11 月を確定' }, { store: 'F03+F03-G', ym: '2026-11', final: true, note: '1〜11 月を確定' }];
  return { ok: true, year: 2026, months, confirms, plan: { data: PLAN, ver: 1, file: 'plan.xlsx', at: '2026-12-16T12:00:00Z', by: 'GM' }, imports: [], years: [2026] };
}
// 下期の Funergy＋ の予算：A は承認済み、Poke 7 月は承認待ち・8 月承認済み・9〜12 月は下書き、Shack は 7・8 月承認済み・9〜12 月下書き、F06 は 9〜12 月承認済み（7・8 月は 0）
const BUD = {};
for (let m = 7; m <= 12; m++) BUD['F01|' + ym(m)] = [95000 + m * 0.25, '承認済み'];
BUD['F03|2026-07'] = [20000, 'GM承認待ち']; BUD['F03|2026-08'] = [20500, '承認済み'];
for (let m = 9; m <= 12; m++) BUD['F03|' + ym(m)] = [19000, '下書き'];
BUD['F03-G|2026-07'] = [30000, '承認済み']; BUD['F03-G|2026-08'] = [31000, '承認済み'];
for (let m = 9; m <= 12; m++) BUD['F03-G|' + ym(m)] = [29000, '下書き'];
for (let m = 9; m <= 12; m++) BUD['F06|' + ym(m)] = [28000, '承認済み'];
async function ready(o = {}) {
  const c = load({ budgets: BUD, stores: STORES, store: o.store || {}, ss: p => (p.action === 'pl_year' ? { ok: true, j: serverData() } : { ok: true, j: { ok: true, counts: {} } }) });
  run(c, 'plaLoad(true)');
  await new Promise(r => setImmediate(r));
  assert.equal(run(c, '_plaSrv.st'), 'ok');
  return c;
}

test('release markers are 1269 and aligned; the secure page shows one PL tab and old tab values open the right inner tab', () => {
  assert.match(html, /const APP_VERSION = '1269';/);
  assert.match(sw, /const SW_BUILD = '1269';/);
  const body = fnSrc('renderSecureBody');
  assert.ok(body.includes("secTab(\\'pla\\')") && !body.includes("secTab(\\'pl\\')") && !body.includes("secTab(\\'hq\\')"), 'one tab');
  assert.ok(/_secTab==='pl'\)\{ window\._secTab='pla'; _plaSub='table'; \}/.test(body) && /_secTab==='hq'\)\{ window\._secTab='pla'; _plaSub='budget'; \}/.test(body));
  assert.ok(fnSrc('ssCall').includes("j.plfn!==1 && typeof payload.action==='string' && payload.action.indexOf('pl_')===0"), 'old server: pl_* is legacy');
  assert.ok(fnSrc('ssOnLogout').includes('plaOnLogout()'));
});

test('budgets: KGI through June (full precision), then approved Funergy＋ budgets; unapproved ones use the meeting-tab value as M; a closed store keeps its original budget; pre-open months are Z', async () => {
  const c = await ready();
  const M = J(run(c, 'plaModel(2026)'));
  const row = k => M.rows.find(r => r.key === k);
  assert.deepEqual(M.rows.map(r => r.key), ['F01', 'F03+F03-G', 'F06']);
  const A = row('F01'), W = row('F03+F03-G'), L = row('F06');
  assert.deepEqual(A.cells.slice(0, 6).map(x => [x.code, x.bud]), [['K', 100000.5], ['K', 100000.25], ['K', 1e5], ['K', 1e5], ['K', 1e5], ['K', 1e5]]);
  assert.deepEqual(A.cells.slice(6).map(x => [x.code, x.bud]), [7, 8, 9, 10, 11, 12].map(m => ['F', 95000 + m * 0.25]), 'H2 from Funergy＋ (not the KGI 90,000)');
  assert.deepEqual([W.cells[6].code, W.cells[6].bud], ['M', 50000], 'July: Poke pending + Shack approved = unapproved total');
  assert.deepEqual(W.cells[6].parts.map(p => [p.id, p.b.status, p.b.v]), [['F03', 'GM承認待ち', 20000], ['F03-G', '承認済み', 30000]]);
  assert.deepEqual([W.cells[7].code, W.cells[7].bud], ['F', 51500]);
  assert.deepEqual(W.cells.slice(8).map(x => [x.code, x.bud]), [['M', 48000], ['M', 48000], ['M', 48000], ['M', 48000]], 'the closed store keeps its original (unapproved) budget');
  assert.equal(W.closed, true); assert.equal(A.closed, false);
  assert.deepEqual(L.cells.slice(0, 8).map(x => x.code), Array(8).fill('Z'), 'pre-open: KGI 0 and no amounts');
  assert.deepEqual(L.cells.slice(8).map(x => [x.code, x.bud]), [['F', 28000], ['F', 28000], ['F', 28000], ['F', 28000]]);
  assert.equal(L.cells[8].fr, null, 'no target rate for the new store (未設定)');
});

test('status: confirmation marks win (Nov confirmed), unconfirmed provisional stays P, zero months are 計上なし (z, actual 0), December is 未取込 (n)', async () => {
  const c = await ready();
  const M = run(c, 'plaModel(2026)');
  const st = k => M.rows.find(r => r.key === k).cells.map(x => x.st).join('');
  assert.equal(st('F01'), 'fffffffffffn');
  assert.equal(st('F03+F03-G'), 'fffffffffzfn', 'Waikiki: Oct 計上なし, Nov confirmed (sales 0 with a fee refund), Dec none');
  assert.equal(st('F06'), 'zzzzzzzzffpn');
  const w11 = M.rows[1].cells[10].a;
  assert.equal(w11.sales, 0); assert.equal(w11.ni, 3320, 'net income +$33.20 in cents (fee refund)');
  assert.equal(M.rows[1].cells[9].a.sales, 0, 'zero is an actual 0, not missing');
});

test('totals: actuals in cents, budgets at full precision; like-for-like uses only store-months with both; KGI progress keeps confirmed and provisional apart', async () => {
  const c = await ready();
  const K = run(c, 'plaKpis(plaModel(2026), plaModel(2026).rows)');
  const M = run(c, 'plaModel(2026)');
  // 手で：確定（f と z）で予算（K・F・M）のある店月
  let a = 0; const b = [];
  for (const r of M.rows) for (const x of r.cells) if ((x.st === 'f' || x.st === 'z') && ['K', 'F', 'M'].includes(x.code) && x.bud != null) { a += x.a.sales; b.push(x.bud); }
  assert.equal(K.lfl.a, a / 100);
  assert.equal(K.lfl.b, b.reduce((s, v) => s + v, 0));
  assert.equal(K.lfl.n, b.length);
  assert.equal(K.kgi, 1140000.75 + 6e5 + 12e4, 'annual KGI at full precision');
  const prov = M.rows[2].cells[10].a.sales;   // F06 11 月だけ暫定
  assert.equal(Math.round((K.withP.a - K.fin.a) * 100), prov, 'only the unconfirmed November of F06 is provisional');
  assert.equal(K.nM, 5, 'store-months with unapproved budgets (Waikiki Jul, Sep–Dec)');
  // 閉じた店を除く
  const K2 = run(c, 'plaKpis(plaModel(2026), plaModel(2026).rows.filter(function(r){ return !r.closed; }))');
  assert.equal(K2.kgi, 1140000.75 + 12e4); assert.equal(K2.nM, 0);
});

test('rates: all-store rates are summed numerator / summed denominator; gaps in points; the gap split adds up to the profit gap exactly', async () => {
  const c = await ready();
  const r = run(c, '(function(){ var M=plaModel(2026); var cells=plaCells(M.rows,[3]); return { rate: plaRate(cells,"cogs","fp"), fl: plaGap(cells,"fl","fp"), eff: plaEffects(cells,"fp"), sum: plaSum(cells,"cogs","fp") }; })()');
  const M = run(c, 'plaModel(2026)');
  const cells = M.rows.map(x => x.cells[3]).filter(x => x.st === 'f' && x.fr != null && x.bud != null && x.a.sales);
  const an = cells.reduce((s, x) => s + x.a.cogs, 0), ad = cells.reduce((s, x) => s + x.a.sales, 0);
  const bn = cells.reduce((s, x) => s + x.bud * x.fr, 0), bd = cells.reduce((s, x) => s + x.bud, 0);
  assert.ok(Math.abs(r.rate.ar - an / ad) < 1e-12); assert.ok(Math.abs(r.rate.br - bn / bd) < 1e-12);
  assert.ok(Math.abs(r.rate.pt - (an / ad - bn / bd) * 100) < 1e-9);
  assert.ok(Math.abs((r.eff.vol + r.eff.cogs + r.eff.labor) - r.fl.gap) < 1e-6, 'split = gap');
  // 売上 0 の月：金額は残り、率は出さない
  const z = run(c, '(function(){ var M=plaModel(2026); var w=M.rows[1].cells; return { s: plaSum([w[9]],"ni","fp"), r: plaRate([w[9]],"cogs","fp"), v: plaCellView(w,{ms:[9],mode:"fp"},true), gap: plaGap([w[9]],"sales","fp") }; })()');
  assert.equal(z.s.a, 0); assert.equal(z.s.rate, null); assert.equal(z.r, null);
  assert.equal(z.v.text, '—'); assert.equal(z.v.sub, '計上なし');
  assert.equal(z.gap.gap, -48000, 'a closed month with a budget counts as a 0 actual (shortfall)');
});

test('the annual trend renders the four cards, the KGI/budget line, the chart, the store × month table and the drill-down without NaN or undefined; the closed-store switch works', async () => {
  const c = await ready();
  let h = run(c, 'renderPlaTrend(2026)');
  for (const k of ['確定累計の売上 予実', '年間KGIへの進捗', '本部費の前', '月別予算の合計', '全店の月別推移', '店 × 月', 'Waikiki を除いて比べる', '<svg', '未承認', '計上なし', '開店前']) assert.ok(h.includes(k), k);
  assert.ok(!/NaN|undefined|Infinity/.test(h));
  run(c, "plaPick('F01','m3')");
  h = run(c, 'renderPlaTrend(2026)');
  for (const k of ['A · 4月'.replace('A', 'Store A'), '原価・人件費を引いた利益の予算差', '売上の量', '原価率', '人件費率', '目標率から', 'PL表（勘定科目）で見る']) assert.ok(h.includes(k), k);
  run(c, "plaPick('ALL','ytd'); _plaMeas='cr'; _plaGran='q';");
  h = run(c, 'renderPlaTrend(2026)');
  assert.ok(h.includes('全店 · 年初来（確定）') && h.includes('Q4') && !/NaN|undefined/.test(h));
  run(c, '_plaExClosed=true;');
  h = run(c, 'renderPlaTrend(2026)');
  assert.ok(h.includes('閉じた店を除いています') && !h.includes('>Waikiki<'), 'Waikiki rows are gone when excluded');
  // 中のタブ
  run(c, "window._secTab='pla'; _plaSub='table'"); assert.ok(run(c, 'renderPlAnnualTab()').includes('<PL分析>'));
  run(c, "_plaSub='budget'"); h = run(c, 'renderPlAnnualTab()'); assert.ok(h.includes('<本部予算>') && h.includes('承認済みの予算が無い店月') && h.includes('GM承認待ち'));
  run(c, "_plaSub='import'"); h = run(c, 'renderPlAnnualTab()'); assert.ok(h.includes('確定の状態') && h.includes('取り込みと確定の履歴') && !/NaN|undefined/.test(h));
});

test('hydrate: server PL fills this device for the existing PL screens (not zero months; a confirmed November is not provisional; a newer device record is kept)', async () => {
  const store = { pl_actual: { '2026-02': { F01: { sales: 1, imp: Date.parse('2027-01-01T00:00:00Z'), prov: false } } } };
  const c = await ready({ store });
  const act = c.store.pl_actual;
  assert.equal(act['2026-01'].F01.c.sales, 101000.01);
  assert.equal(act['2026-01'].F01.detailOth['Head Office Expenses'], 500, 'line details rebuilt for the PL tables');
  assert.equal(act['2026-02'].F01.sales, 1, 'newer device record kept');
  assert.equal(act['2026-11'].F01.prov, false, 'confirmed on the server');
  assert.equal(act['2026-11'].F06.prov, true);
  assert.equal(act['2026-10']['F03+F03-G'], undefined, 'zero months are not put into the device PL');
  assert.ok(String(act._src['2026-01']).includes('サーバーの PL'));
});

test('confirming on the screen sends pl_confirm (CEO/GM) and removes the shared provisional mark for the meeting tab', async () => {
  const store = { pl_public: { '2026-11': { F06: { sales: 25000, cogs: 1, payroll: 1, prov: 1, _at: 5 } }, _at: 5 } };
  const c = await ready({ store });
  await run(c, "plaConfirm([{ store:'F06', ym:'2026-11', final:true }], 'test')");
  const p = c.calls.find(x => x.action === 'pl_confirm');
  assert.deepEqual(J(p.items), [{ store: 'F06', ym: '2026-11', final: true }]);
  assert.equal(c.store.pl_public['2026-11'].F06.prov, undefined);
  assert.ok(c.store.pl_public['2026-11'].F06._at > 5);
});

test('before the v1269 server: the trend uses this device’s PL and says so; nothing is sent', async () => {
  const store = { pl_actual: { '2026-03': { F01: { sales: 123, cogs: 40, payroll: 30, opex: 10, netop: 43, netinc: 30, c: { sales: 123.45, cogs: 40, payroll: 30, opex: 10, netop: 43.45, netinc: 30 }, prov: false } } } };
  const c = load({ budgets: BUD, stores: STORES, store, ss: () => ({ legacy: true }) });
  run(c, 'plaLoad(true)'); await new Promise(r => setImmediate(r));
  assert.equal(run(c, '_plaSrv.st'), 'device');
  const M = run(c, 'plaModel(2026)');
  assert.equal(M.src, 'device'); assert.equal(M.rows.find(r => r.key === 'F01').cells[2].a.sales, 12345);
  assert.ok(run(c, 'renderPlAnnualTab()').includes('この端末の PL'));
});

// ---- 経営数値計画書（合成のブック）
function planBook({ rateText = true, wrongPiikoi = false } = {}) {
  const months = ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'];
  const k = [[], [], [], [], ['', '', '', '', '', 9999999], [], [], [], [], [], [], ['数字は全て税抜き']];
  const add = (name, kgi) => { k.push([name, null, ...months, '合計']); k.push(['売上目標', null, ...kgi, kgi.reduce((a, v) => a + v, 0)]); k.push(['結果', null, ...kgi.map(v => v * 0.9), 1]); k.push(['達成率', null, ...kgi.map(() => 0.9), 0.5]); };
  const A = [104000, 98000, 106500, 101200, 103300, 109900, 105100, 110200, 102400, 106600, 99300, 105500];
  const P = [100010.6295, 96000, 98000, 94000, 97500, 101000, 102500, 103000, 102000, 96500, 90500, 101000];
  const W = [88790, 80260, 95620, 92300, 93795, 90350, 98840, 101050, 82600, 79675, 71900, 102870];
  add('とりとん', A); add('ととや Alamoana', P); add('Waikiki', W);
  const tot = A.map((v, i) => v + P[i] + W[i]);
  k.push(['総合計', '(目標売上）', ...tot, tot.reduce((a, v) => a + v, 0)]);
  k.push(['総合計', '（結果）', ...tot.map(v => v * 0.9), 1]);
  // pre：Total の前に Dinner などの売上目標の行がある店（天きち・まるじゅうの形）。label：その店の Total の行の名前
  const store = (title, sales, fcRow, labRow, pre = [], label = '売上目標 Monthly') => XLSX.utils.aoa_to_sheet([[], [], [], [], ['', '', '', '', '', 999], [], [], [title], ['前年度売上'], ['営業予定日数'], ...pre, [label, null, ...sales],
    ['結果', null, ...sales.map(v => v * 0.9)], ['食材、ドリンク原価', null, ...sales.map(v => v * 0.27)], fcRow, ['食材原価結果', null, ...sales.map(() => 0.27)], labRow, ['人件費結果 ⇒', null, ...sales.map(() => 0.3)],
    ['Food and drink cost', null, ...sales.map(v => v * 0.25)]]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(k), '2026数値及びKGI（結果）');
  XLSX.utils.book_append_sheet(wb, store('とりとん', A, ['食材原価目標 ⇒', null, ...Array(12).fill(0.26)], ['人件費率目標 ⇒', null, ...Array(12).fill(0.305)],
    [['売上目標 Daily (Dinner)', null, ...A.map(v => v * 0.8)], ['売上目標  (Lunch)', null, ...A.map(v => v * 0.2)]], '売上目標 Monthly（Total)'), 'Tori Ton');
  XLSX.utils.book_append_sheet(wb, store('とと家', P.map((v, i) => (wrongPiikoi && i === 2 ? v + 10 : v)), ['食材原価目標 Food Cost Target', null, ...Array(12).fill(rateText ? '37.0％' : 0.37)], ['人件費率目標 Laber rate Target', null, ...Array(12).fill(rateText ? '23.5％' : 0.235)], [], 'Sales Goal Monthly'), 'Totoya Piikoi');
  XLSX.utils.book_append_sheet(wb, store('Waikiki', W, ['食材原価目標', null, ...Array(12).fill(0.33)], ['人件費率目標', null, ...Array(12).fill(0.27)]), 'Waikiki');
  XLSX.utils.book_append_sheet(wb, store('Waikiki revised', W.map(v => v + 1), ['食材原価目標', null, ...Array(12).fill(0.1)], ['人件費率目標', null, ...Array(12).fill(0.1)]), 'Waikiki(改訂）');
  XLSX.utils.book_append_sheet(wb, store('WGS', Array(12).fill(0), ['食材原価目標', null, ...Array(12).fill(0.1)], ['人件費率目標', null, ...Array(12).fill(0.1)]), 'WGS');
  const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
  return { wb: XLSX.read(new Uint8Array(buf), { type: 'array' }), A, P, W };
}
test('plan workbook: KGI rows by store name (Alamoana = Piikoi), annual from column O, target rows only (not 結果 or amounts), 23.5％ as text, revised/WGS sheets not added, F5 kept apart', () => {
  const c = load({ stores: STORES });
  const { wb, A, P, W } = planBook();
  const r = J(run(c, 'parsePlanWorkbook')(wb, { fileName: 'plan.xlsx' }));
  assert.equal(r.year, 2026);
  assert.deepEqual(Object.keys(r.data.stores).sort(), ['F01', 'F03+F03-G', 'F04-P']);
  assert.deepEqual(r.data.stores.F01.kgi, A); assert.deepEqual(r.data.stores['F04-P'].kgi, P); assert.deepEqual(r.data.stores['F03+F03-G'].kgi, W, 'the joint target, not the revised sheet');
  assert.equal(r.data.stores['F04-P'].kgi[0], 100010.6295, 'full precision');
  assert.equal(r.data.stores.F01.annual, A.reduce((a, v) => a + v, 0));
  assert.deepEqual(r.data.stores['F04-P'].fc, Array(12).fill(0.37)); assert.deepEqual(r.data.stores['F04-P'].lab, Array(12).fill(0.235), 'text 23.5％ read as 0.235');
  assert.deepEqual(r.data.stores.F01.fc, Array(12).fill(0.26)); assert.deepEqual(r.data.stores['F03+F03-G'].lab, Array(12).fill(0.27), 'not the revised sheet rates');
  assert.deepEqual(r.checks.sheetDiff, { F01: [], 'F04-P': [], 'F03+F03-G': [] }, 'the Total row is compared, not the Dinner row; Sales Goal Monthly is read');
  const w = J(run(c, 'parsePlanWorkbook')(planBook({ wrongPiikoi: true }).wb, { fileName: 'plan.xlsx' }));
  assert.deepEqual(w.checks.sheetDiff['F04-P'], [3], 'a store sheet that disagrees with the KGI sheet is shown (month 3)');
  assert.deepEqual(w.data.stores['F04-P'].kgi, P, 'the KGI sheet stays the source');
  assert.equal(r.data.ref.f5, 9999999, 'F5 kept as a reference only');
  assert.equal(r.data.until, '2026-06');
  const h1 = [A, P, W].reduce((s, x) => s + x.slice(0, 6).reduce((a, v) => a + v, 0), 0);
  assert.ok(Math.abs(r.data.total.h1 - h1) < 1e-6);
  assert.deepEqual(r.issues, []);
  assert.ok(run(c, 'planPreviewHtml')(r).includes('一致'));
});

// ---- PL ブックの計上なしの月（合成）
test('PL import: months with a column but no amounts are recorded as zero (for the server only); the device PL is unchanged', () => {
  const block = (a, b) => { const i = html.indexOf(a), j = html.indexOf(b, i); assert.ok(i >= 0 && j > i); return html.slice(i, j); };
  const c = load({ stores: STORES });
  vm.runInContext(block('var PL_SHEET_MAP = {', '/* SheetJS は取り込みのときだけ読む'), c);
  const M3 = ['Jan 2026', 'Feb 2026', 'Mar 2026'];
  const head = ['', ...M3.flatMap(m => [m, '']), 'Total', ''], sub = ['', ...M3.flatMap(() => ['CURRENT', '% of Income']), 'Jan - Mar', '% of Income'];
  const v3 = (a, b, x) => [a, '', b, '', x, '', (a || 0) + (b || 0) + (x || 0), ''];
  const sheet = (inc, cogs, pay, opex, hq) => {
    const tot = (r) => r; const gp = inc.map((v, i) => v - cogs[i]); const exp = pay.map((v, i) => v + opex[i]); const noi = gp.map((v, i) => v - exp[i]); const ni = noi.map((v, i) => v - hq[i]);
    const L = (lab, arr) => [lab, ...v3(arr[0], arr[1], arr[2])];
    const Z = arr => arr.map(v => (v === 0 ? null : v));
    return XLSX.utils.aoa_to_sheet([['S - PL'], ['Funergy Group Inc.'], ['January-March, 2026'], [], head, sub, ['Income'], L('40100 Sales - Food', Z(inc)), L('Total for Income', inc), ['Cost of Goods Sold'], L('50100 COGS - Food', Z(cogs)), L('Total for Cost of Goods Sold', cogs), L('Gross Profit', gp),
      ['Expenses'], ['60000 1.Payroll expenses'], L('60300 Salaries - Employees', Z(pay)), L('Total for 60000 1.Payroll expenses', pay), ['70000 2. Operating Expenses'], L('70100 Rent - Store', Z(opex)), L('Total for 70000 2. Operating Expenses', opex),
      L('Total for Expenses', exp), L('Net Operating Income', noi), ['Other Expenses'], L('Head Office Expenses', Z(hq)), L('Total for Other Expenses', hq), L('Net Other Income', hq.map(v => -v)), L('Net Income', ni)]);
  };
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheet([1000, 1100, 1200], [300, 330, 360], [250, 260, 270], [100, 100, 100], [50, 50, 50]), 'Tori Ton');
  XLSX.utils.book_append_sheet(wb, sheet([900, 800, 0], [270, 240, 0], [200, 200, 0], [90, 90, 0], [40, 40, 0]), 'Waikiki');
  const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
  const r0 = run(c, 'parsePLWorkbook')(XLSX.read(new Uint8Array(buf), { type: 'array' }), { fileName: 'PL Mar26 暫定.xlsx' });
  const r = J(r0);
  assert.deepEqual(r.rows.filter(x => x.ok).map(x => x.storeKey + '|' + x.ym + '|' + x.prov).sort(), ['F01|2026-01|false', 'F01|2026-02|false', 'F01|2026-03|true', 'F03+F03-G|2026-01|false', 'F03+F03-G|2026-02|false']);
  assert.deepEqual(r.zero.map(z => z.storeKey + '|' + z.ym + '|' + z.prov), ['F03+F03-G|2026-03|true'], 'Waikiki March has a column but no amounts');
  const rows = J(run(c, 'plaServerRows')(r0, r0.rows.filter(x => x.ok)));
  const z = rows.find(x => x.ym === '2026-03' && x.store === 'F03+F03-G');
  assert.equal(z.rec.zero, true); assert.equal(z.rec.c.sales, 0); assert.equal(z.prov, true);
  const f1 = rows.find(x => x.ym === '2026-01' && x.store === 'F01');
  assert.equal(f1.rec.c.sales, 1000); assert.ok(f1.rec.ln.some(l => l[0] === 'oexp' && l[2] === 'Head Office Expenses' && l[4] === 50));
  assert.equal(run(c, 'plaAmt')(f1.rec).hq, 5000, 'HQ cost read from the line, in cents');
});
