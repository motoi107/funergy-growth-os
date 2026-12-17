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
function load({ budgets = {}, stores = [], store = {}, ss = null, extra = {} } = {}) {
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
  if (!('document' in extra)) ctx.document = { getElementById: () => null };
  if (!('closeModalDirect' in extra)) ctx.closeModalDirect = () => {};
  Object.assign(ctx, extra);
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(PRE + '\n' + BLOCK + '\nthis.__ok=1;', ctx);   // pl_public の合流・取り込みの保存（v1269 の外）も本物を
  return Object.assign(ctx, { toasts, calls, store });
}
const run = (c, code) => vm.runInContext(code, c);
// v1269 の外にある本物の関数（共有の値 pl_public の合流・取り込みの保存）
var PRE = 'var PL_YM_RE=/^[0-9]{4}-[0-9]{2}$/;\n' + ['_cjson', '_mapPick', '_plIsObj', '_plIsNumPos', '_plRecRank', '_plAt', '_plSv', '_plRecPick', '_plMergeMonth', 'mergePlPublic', '_coversPlPublic', '_plKeepsFinal', 'plImportSave'].map(n => fnSrc(n)).join('\n');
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

test('release markers are 1269 or later and aligned; the secure page shows one PL tab and old tab values open the right inner tab', () => {
  // main の v1270 のあとにマージするので 1271（12/16 HST）。版は 1269 以上で、アプリと SW が同じ
  const av = Number((html.match(/const APP_VERSION = '(\d+)';/) || [])[1]);
  const sb = Number((sw.match(/const SW_BUILD = '(\d+)';/) || [])[1]);
  assert.ok(av >= 1269 && av === sb, 'APP_VERSION ' + av + ' / SW_BUILD ' + sb);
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

// Codex #287（P1-3）：サーバーにある店月はサーバーが勝つ（端末の取り込みの時刻が新しくても）。計上なしも 0 で入れる。送れていない取り込み（pend）だけ残す
test('hydrate: the server PL replaces this device for the months it has (zero months too, a later device import time does not win); only rows not yet sent (pend) stay', async () => {
  const store = { pl_actual: {
    '2026-02': { F01: { sales: 1, imp: Date.parse('2027-01-01T00:00:00Z'), prov: false } },
    '2026-10': { 'F03+F03-G': { sales: 100, cogs: 30, payroll: 30, opex: 10, netop: 30, netinc: 20, c: { sales: 100 }, prov: false } },
    '2026-03': { F01: { sales: 7, c: { sales: 7 }, prov: false, pend: 'iA', bver: 1 } } } };
  const c = await ready({ store });
  const act = c.store.pl_actual;
  assert.equal(act['2026-01'].F01.c.sales, 101000.01);
  assert.equal(act['2026-01'].F01.detailOth['Head Office Expenses'], 500, 'line details rebuilt for the PL tables');
  assert.equal(act['2026-01'].F01.sver, 1, 'the server version is kept with the row');
  assert.equal(act['2026-02'].F01.sales, 102000, 'the server wins over an older copy with a later import time');
  assert.equal(act['2026-03'].F01.sales, 7, 'an import not yet sent to the server stays');
  assert.equal(act['2026-11'].F01.prov, false, 'confirmed on the server');
  assert.equal(act['2026-11'].F06.prov, true);
  const z = act['2026-10']['F03+F03-G'];
  assert.equal(z.zero, true); assert.equal(z.sales, 0); assert.equal(z.cogs, 0); assert.equal(z.netinc, 0, 'a confirmed zero month replaces the old 100 on this device');
  assert.ok(String(act._src['2026-01']).includes('サーバーの PL'));
  // 2 回目は変えない（同じ版・同じ時刻）
  const before = JSON.stringify(act); run(c, 'plaHydrate(_plaSrv.data)'); assert.equal(JSON.stringify(c.store.pl_actual), before);
});

test('confirming on the screen sends pl_confirm2 (CEO/GM) with the versions it read; the meeting tab’s shared values come from the server state it reloads (sv), not from this device', async () => {
  const store = { pl_public: { '2026-11': { F06: { sales: 25000, cogs: 1, payroll: 1, prov: 1, _at: 5 } }, _at: 5 } };
  let conf = false;
  const c = srvWorld({ store, data: () => { const d = serverData(); d.confirms = d.confirms.filter(x => !(x.store === 'F06' && x.ym === '2026-11')); if (conf) d.confirms.push({ store: 'F06', ym: '2026-11', final: true, ver: 1, at: '2026-12-16T20:00:00Z' }); return d; },
    confirm: () => { conf = true; return { ok: true, j: { ok: true, rows: [] } }; } });
  run(c, 'plaLoad(true)'); await tick();
  const p0 = c.store.pl_public['2026-11'].F06;
  assert.equal(p0.prov, 1, 'before: provisional on the server'); assert.equal(p0.sv, 1000000, 'version 1, no mark');
  await run(c, "plaConfirmOne('F06', '2026-11', true)"); await tick(); await tick();
  const p = c.calls.find(x => x.action === 'pl_confirm2');
  assert.deepEqual(J(p.items), [{ store: 'F06', ym: '2026-11', final: true, mver: 1, cver: 0 }]);
  const e = c.store.pl_public['2026-11'].F06;
  assert.equal(e.prov, undefined, 'final after the reload'); assert.equal(e.sv, 1000001); assert.equal(e.sales, serverData().months.find(m => m.store === 'F06' && m.ym === '2026-11').rec.c.sales);
  assert.equal(e.dc, undefined, 'no device-made decision time');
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
  assert.equal(r.data.until, '2026-06', 'the KGI is the budget only for the first half of 2026');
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

// ===================== Codex #287（head 8793541）の直し =====================
const SD = () => serverData();
function srvWorld({ data = SD, confirm = null, put = null, budgets = BUD, store = {}, extra = {} } = {}) {
  return load({ budgets, stores: STORES, store, extra, ss: p => (p.action === 'pl_year' ? { ok: true, j: data() } : p.action === 'pl_confirm2' ? (confirm ? confirm(p) : { ok: true, j: { ok: true, rows: [] } }) : p.action === 'pl_put2' ? (put ? put(p) : { ok: true, j: { ok: true, counts: {}, rows: [] } }) : { ok: true, j: {} }) });
}
const tick = () => new Promise(r => setImmediate(r));

test('Codex P1-1 (app): a confirmation carries the PL version and the mark version the screen read; a changed row (409) changes nothing here and reloads; an old server is not asked; no server row = no request', async () => {
  const d = () => { const x = serverData(); x.months.find(m => m.store === 'F01' && m.ym === '2026-10').ver = 3; x.confirms.push({ store: 'F01', ym: '2026-10', final: true, ver: 2 }); return x; };
  let c = srvWorld({ data: d, store: { pl_public: { '2026-10': { F01: { sales: 1, cogs: 1, payroll: 1, _at: 9 } }, _at: 9 } } });
  run(c, 'plaLoad(true)'); await tick();
  await run(c, "plaConfirmOne('F01', '2026-10', false)"); await tick();
  assert.deepEqual(J(c.calls.filter(x => x.action === 'pl_confirm2')[0].items), [{ store: 'F01', ym: '2026-10', final: false, mver: 3, cver: 2 }]);
  // 409（ほかの人が変えた）：pl_public は変えず、読み直す
  c = srvWorld({ data: d, confirm: () => ({ ok: false, status: 409, error: 'conflict' }), store: { pl_public: { '2026-10': { F01: { sales: 1, cogs: 1, payroll: 1, _at: 9 } }, _at: 9 } } });
  run(c, 'plaLoad(true)'); await tick();
  const pub0 = J(c.store.pl_public['2026-10'].F01);
  const n0 = c.calls.filter(x => x.action === 'pl_year').length;
  await run(c, "plaConfirmOne('F01', '2026-10', false)"); await tick();
  assert.deepEqual(J(c.store.pl_public['2026-10'].F01), pub0, 'the shared value is not changed by the refused confirmation');
  assert.equal(c.calls.filter(x => x.action === 'pl_year').length, n0 + 1, 'reloaded');
  assert.ok(c.toasts.some(([k, m]) => k === 'error' && m.includes('ほかの人')));
  // 前の版の関数（plfn2 なし）
  c = srvWorld({ data: d, confirm: () => ({ legacy: true, plOld: true }), store: { pl_public: { '2026-10': { F01: { sales: 1, cogs: 1, payroll: 1, _at: 9 } }, _at: 9 } } });
  run(c, 'plaLoad(true)'); await tick();
  await run(c, "plaConfirmOne('F01', '2026-10', false)"); await tick();
  assert.equal(c.store.pl_public['2026-10'].F01.prov, undefined);
  assert.ok(c.toasts.some(([k, m]) => k === 'error' && m.includes('関数を新しく')));
  // サーバーに PL の無い店月・読めていないとき
  c = srvWorld({ data: d }); run(c, 'plaLoad(true)'); await tick();
  run(c, "plaConfirmOne('F01', '2026-12', true)"); await tick();
  assert.equal(c.calls.filter(x => x.action === 'pl_confirm2').length, 0);
  // 本物の ssCall：plfn2 の無い答えでは確定・保存を頼まない（読むのは今までどおり）
  const ssc = fnSrc('ssCall');
  assert.ok(ssc.includes("if(j.plfn2!==1 && (payload.action==='pl_confirm2' || payload.action==='pl_put2' || payload.action==='pl_plan_put2')) return { legacy:true, plOld:true };"));
  assert.ok(!/action:'pl_(put|confirm|plan_put)'/.test(html), 'the app never sends the old write names (the old function would write them)');
});

test('Codex P1-3 (app): “send this device’s PL” sends only months the server lacks (base 0) and rows not yet sent (base = the version seen); never a month the server has, zero months included', async () => {
  const store = { pl_actual: {
    '2026-10': { 'F03+F03-G': { sales: 100, cogs: 30, payroll: 30, opex: 10, netop: 30, netinc: 20, c: { sales: 100, cogs: 30, gp: 70, payroll: 30, opex: 10, netop: 30, netinc: 20 }, ln: [], prov: false } },
    '2026-12': { F01: { sales: 9, c: { sales: 9, cogs: 1, gp: 8, payroll: 1, opex: 1, netop: 6, netinc: 6 }, ln: [], prov: true } },
    '2025-05': { F01: { sales: 5, c: { sales: 5, cogs: 1, gp: 4, payroll: 1, opex: 1, netop: 2, netinc: 2 }, ln: [], prov: false } } } };
  let sent = null;
  const c = srvWorld({ store, put: p => { sent = p; return { ok: true, j: { ok: true, counts: { new: 2 }, rows: p.rows.map(r => ({ store: r.store, ym: r.ym, kind: 'new' })) } }; } });
  run(c, 'plaLoad(true)'); await tick();
  // 読み直しのあと、端末の 10 月の Waikiki（100）はサーバーの計上なしに置き換わっている
  assert.equal(c.store.pl_actual['2026-10']['F03+F03-G'].zero, true);
  // 取り込みで送れなかった行（pend・見ていた版 4）を 1 つ足す
  const a = c.store.pl_actual; a['2026-09'].F01 = { ...a['2026-09'].F01, sales: 1, pend: 'iA', bver: 4 }; delete a['2026-09'].F01.sver;
  run(c, 'plaUploadDevice()'); await tick(); await tick();
  assert.ok(sent, 'sent');
  assert.deepEqual(J(sent.rows).map(r => [r.store, r.ym, r.base]).sort(), [['F01', '2025-05', 0], ['F01', '2026-09', 4], ['F01', '2026-12', 0]], 'server months (Oct Waikiki and the rest) are not sent');
  assert.equal(c.store.pl_actual['2026-09'].F01.pend, undefined, 'the sent row is no longer pending');
});

test('Codex P1-3 (app): an import marks rows pending until the server has them; a failed save keeps them so a reload does not replace them', async () => {
  const block = (a, b) => { const i = html.indexOf(a), j = html.indexOf(b, i); assert.ok(i >= 0 && j > i); return html.slice(i, j); };
  for (const ok of [true, false]) {
    const c = srvWorld({ put: p => (ok ? { ok: true, j: { ok: true, counts: { finChg: 1 }, rows: p.rows.map(r => ({ store: r.store, ym: r.ym, kind: 'finChg' })) } } : { ok: false, status: 500, error: 'server' }) });
    run(c, 'plaLoad(true)'); await tick();
    run(c, "todayJP = () => '12/16'");
    c._plImport = { file: 'PL.xlsx', sha: '', cloudPub: {}, zero: [], rows: [{ ok: true, storeKey: 'F01', ym: '2026-04', prov: false, v: { sales: 555, cogs: 1, payroll: 1, opex: 1, netop: 552, netinc: 552 }, c: { sales: 555, cogs: 1, gp: 554, payroll: 1, opex: 1, netop: 552, netinc: 552 }, lines: [], sheet: 'S', col: 'B' }] };
    run(c, 'plImportSave()'); await tick(); await tick(); await tick();
    const r = c.store.pl_actual['2026-04'].F01;
    const put = c.calls.find(x => x.action === 'pl_put2');
    assert.equal(put.rows.length, 1); assert.equal(put.rows[0].base, undefined, 'an import is a deliberate save from a file (no base)');
    if (ok) { assert.equal(r.pend, undefined, 'saved: no longer pending'); assert.equal(r.sver, 1, 'reloaded from the server'); }
    else { assert.match(String(r.pend), /^i[0-9a-z]+$/, 'the import id'); assert.equal(r.bver, 1, 'the server version it replaced'); assert.equal(r.sales, 555, 'kept after a reload');
      run(c, 'plaLoad(true)'); await tick(); assert.equal(c.store.pl_actual['2026-04'].F01.sales, 555); }
  }
});

test('Codex (app, 2d5fec6 P1): the shared values merge by the server version (sv) in any order; old final 100 → back to provisional 100 → newer provisional 200 gives 200 in all 6 orders; without sv the old rule stays', () => {
  const ctx = {}; vm.createContext(ctx); vm.runInContext(PRE, ctx);
  const M = (a, b) => J(ctx.mergePlPublic(J(a), J(b)));
  const one = e => ({ '2026-11': { F01: e }, _at: e._at });
  const oldFinal = one({ sales: 100, cogs: 30, payroll: 30, _at: 900 });                       // 前の版のアプリ・時刻は新しい
  const revert = one({ sales: 100, cogs: 30, payroll: 30, prov: 1, _at: 200, sv: 1000002 });   // サーバー：版 1・暫定に戻した印 2
  const newer = one({ sales: 200, cogs: 30, payroll: 30, prov: 1, _at: 300, sv: 2000000 });   // サーバー：版 2（暫定のファイル）
  const perms = a => (a.length <= 1 ? [a] : a.flatMap((x, i) => perms([...a.slice(0, i), ...a.slice(i + 1)]).map(r => [x, ...r])));
  const outs = new Set(perms([oldFinal, revert, newer]).map(o => JSON.stringify(o.reduce((x, y) => M(x, y))['2026-11'].F01)));
  assert.equal(outs.size, 1, [...outs].join(' | '));
  assert.equal(JSON.parse([...outs][0]).sales, 200);
  assert.equal(M(oldFinal, revert)['2026-11'].F01.prov, 1, 'the server state beats a device copy without sv');
  assert.equal(ctx._coversPlPublic(J(oldFinal), J(revert)), false, 'the cloud still has the old value');
  assert.equal(ctx._coversPlPublic(J(newer), J(revert)), true, 'a newer server state covers an older one');
  // 5 つの記録・120 通り（sv あり・なし混ぜて）
  const all = [oldFinal, revert, newer, one({ sales: 100, cogs: 30, payroll: 30, prov: 1, _at: 9999 }), one({ sales: 300, cogs: 30, payroll: 30, _at: 50, sv: 2000001 })];
  const o5 = new Set(perms(all).map(o => JSON.stringify(o.reduce((x, y) => M(x, y))['2026-11'].F01)));
  assert.equal(o5.size, 1); assert.equal(JSON.parse([...o5][0]).sales, 300);
  // sv の無い記録どうしは今までどおり（確定が暫定に勝つ）
  const prov = one({ sales: 100, cogs: 30, payroll: 30, prov: 1, _at: 5000 });
  assert.equal(M(oldFinal, prov)['2026-11'].F01.prov, undefined); assert.equal(M(prov, oldFinal)['2026-11'].F01.prov, undefined);
});

test('Codex (app, 2d5fec6 P1): after confirming 200 on a device that still holds the old shared 100, the meeting tab gets 200 from the server state, in any merge order with the other device', async () => {
  // この端末の pl_public には古い 100（確定・時刻は大きい）。サーバーは版 2（200）を確定
  const store = { pl_public: { '2026-11': { F01: { sales: 100, cogs: 1, payroll: 1, _at: 99999999999999 } }, _at: 99999999999999 } };
  const d = () => { const x = serverData(); const m = x.months.find(m => m.store === 'F01' && m.ym === '2026-11'); m.ver = 2; m.rec.v = { sales: 200, cogs: 60, payroll: 60 }; m.rec.c.sales = 200; x.confirms.find(c => c.store === 'F01' && c.ym === '2026-11').ver = 3; return x; };
  const c = srvWorld({ store, data: d }); run(c, 'plaLoad(true)'); await tick();
  const mine = c.store.pl_public;
  assert.equal(mine['2026-11'].F01.sales, 200); assert.equal(mine['2026-11'].F01.sv, 2000003);
  const other = { '2026-11': { F01: { sales: 200, cogs: 60, payroll: 60, _at: 5, sv: 2000003 } }, _at: 5 };
  const old = { '2026-11': { F01: { sales: 100, cogs: 1, payroll: 1, _at: 99999999999999 } }, _at: 99999999999999 };
  for (const [a, b] of [[mine, other], [other, mine], [old, mine], [mine, old]]) assert.equal(J(c.mergePlPublic(J(a), J(b)))['2026-11'].F01.sales, 200);
});

test('Codex P2-4 (app): the plan import sets until only for 2026 (the first half); a 2027 plan uses only submitted budgets', () => {
  const c = load({ stores: STORES });
  const { wb } = planBook();
  const ws = wb.Sheets['2026数値及びKGI（結果）']; const name = '2027数値及びKGI（結果）';
  wb.SheetNames[wb.SheetNames.indexOf('2026数値及びKGI（結果）')] = name; wb.Sheets[name] = ws; delete wb.Sheets['2026数値及びKGI（結果）'];
  const r = J(run(c, 'parsePlanWorkbook')(wb, { fileName: 'plan2027.xlsx' }));
  assert.equal(r.year, 2027); assert.equal(r.data.until, null);
  const h = run(c, 'planPreviewHtml')(r);
  assert.ok(!h.includes('plan-until') && h.includes('2027 年からは提出した予算だけ'), 'no KGI-month choice from 2027');
  const h26 = run(c, 'planPreviewHtml')({ ...r, year: 2026, data: { ...r.data, until: '2026-06' } });
  assert.ok(h26.includes('plan-until'));
  // 2027 の計画で until が無い：予算は KGI ではない
  const plan27 = J(PLAN); plan27.until = null;
  const c2 = load({ budgets: {}, stores: STORES, ss: p => (p.action === 'pl_year' ? { ok: true, j: { ...serverData(), year: 2027, months: [], confirms: [], plan: { data: plan27, ver: 1 } } } : { ok: true, j: {} }) });
  run(c2, '_plaYear=2027; plaLoad(true)');
  return tick().then(() => { const M = run(c2, 'plaModel(2027)'); assert.ok(M.rows.find(x => x.key === 'F01').cells.every(x => x.code !== 'K'), 'no KGI budget in 2027'); });
});

test('Codex (app): 2027+ budgets count only for submitted months (a daily override alone is not a budget); submitted but not approved = M; approved = F', () => {
  const months = { '2027-01': { status: '下書き' }, '2027-02': { status: 'GM承認待ち' }, '2027-03': { status: '承認済み' }, '2027-04': { sub: true, status: '差し戻し' } };
  const bud = { 'F01|2027-01': [60, '下書き'], 'F01|2027-02': [70, 'GM承認待ち'], 'F01|2027-03': [80, '承認済み'], 'F01|2027-04': [90, '差し戻し'], 'F01|2026-12': [50, '承認済み'] };
  const c = load({ budgets: bud, stores: STORES, extra: { getBudgets: () => [{ storeId: 'F01', months }], bq27IsSub: m => !!(m && (m.sub || ['GM承認待ち', '承認済み', '差し戻し', '再提出済み'].indexOf(m.status) >= 0)) } });
  const f = ym => J(run(c, `plaF2Budget('F01', '${ym}')`));
  assert.equal(f('2027-01'), null, 'unsubmitted: the daily override (60) is not a budget');
  assert.deepEqual([f('2027-02').code, f('2027-02').v], ['M', 70]);
  assert.deepEqual([f('2027-03').code, f('2027-03').v], ['F', 80]);
  assert.equal(f('2027-04').code, 'M');
  assert.equal(f('2027-05'), null, 'no month record');
  assert.equal(f('2026-12').code, 'F', '2026 unchanged');
});

test('Codex (app): Waikiki (two stores in one row) is not approved when one part has no budget; the drill and the missing-budget table say so', async () => {
  const b = { ...BUD }; delete b['F03-G|2026-08'];
  const c = srvWorld({ budgets: b }); run(c, 'plaLoad(true)'); await tick();
  const w = run(c, 'plaModel(2026)').rows.find(x => x.key === 'F03+F03-G').cells[7];
  assert.equal(w.code, 'M'); assert.equal(w.part, true); assert.equal(w.bud, 20500, 'the sum of the stores with a budget');
  run(c, "plaPick('F03+F03-G','m7')");
  assert.ok(run(c, 'renderPlaTrend(2026)').includes('一部の店に予算が無い'));
  run(c, "window._secTab='pla'; _plaSub='budget'");
  assert.ok(run(c, 'renderPlAnnualTab()').includes('F03-G：なし'));
  // 両方あれば今までどおり F
  const c2 = srvWorld(); run(c2, 'plaLoad(true)'); await tick();
  const w2 = run(c2, 'plaModel(2026)').rows.find(x => x.key === 'F03+F03-G').cells[7];
  assert.equal(w2.code, 'F'); assert.equal(w2.part, false);
});

test('Codex (app): all-store rates include store-months with sales 0 (COGS 300/1000 + 100/0 = 40%, not 30%)', () => {
  const c = load({ stores: STORES });
  const cell = (sales, cogs) => ({ st: 'f', code: 'F', bud: 1000, fr: 0.3, lr: 0.3, a: { sales, cogs, labor: 0 } });
  const r = J(run(c, 'plaRate')([cell(100000, 30000), cell(0, 10000)], 'cogs', 'fp'));
  assert.ok(Math.abs(r.ar - 0.4) < 1e-12, String(r.ar)); assert.equal(r.n, 2);
  assert.equal(run(c, 'plaRate')([cell(0, 10000)], 'cogs', 'fp'), null, 'a 0 denominator after summing gives no rate');
});

test('Codex (app): a month without a budget shows “—” and the actual in the chosen measure (not the sales amount for a rate)', async () => {
  const b = { ...BUD }; delete b['F01|2026-07'];
  const c = srvWorld({ budgets: b }); run(c, 'plaLoad(true)'); await tick();
  const row = run(c, 'plaModel(2026)').rows.find(x => x.key === 'F01');
  assert.equal(row.cells[6].code, 'U');
  const v = m => J(run(c, `(function(){ _plaMeas='${m}'; return plaCellView(plaModel(2026).rows.find(function(x){ return x.key==='F01'; }).cells, { ms:[6], mode:'fp' }, true); })()`));
  for (const m of ['sales', 'fl', 'cr', 'lr']) { const x = v(m); assert.equal(x.text, '—', m); assert.ok(x.sub.startsWith('予算なし'), m); }
  assert.ok(v('cr').sub.includes('30.0%') || v('cr').sub.includes('30%'), v('cr').sub);
  assert.ok(!v('cr').sub.includes('k') && !v('cr').sub.includes('$'), 'not the sales amount');
  assert.ok(/[0-9]/.test(v('sales').sub));
});

test('Codex (app): the gross-profit budget line is dashed in months where a store has a sales budget but no food-cost target', async () => {
  // Waikiki の 9〜12 月も承認済みにして、9〜12 月の「一部だけ」は F06（原価率目標なし）だけにする
  const b = { ...BUD }; for (let m = 9; m <= 12; m++) { b['F03|' + ym(m)] = [19000, '承認済み']; b['F03-G|' + ym(m)] = [29000, '承認済み']; }
  const c = srvWorld({ budgets: b }); run(c, 'plaLoad(true)'); await tick();
  run(c, "_plaChart='gross'");
  const M = run(c, 'plaModel(2026)');
  const svg = run(c, 'plaChartHtml')(M, M.rows);
  // F06 は 9〜12 月に承認済みの売上予算があり、原価率目標が無い → 9 月の点は白（一部だけの予算）
  const pts = [...svg.matchAll(/<circle cx="([0-9.]+)" cy="[0-9.]+" r="3.2" fill="([^"]+)"/g)].map(m => [Math.round((Number(m[1]) - 81) / 57.5), m[2]]);
  assert.deepEqual(pts.filter(([i]) => i >= 8).map(x => x[1]), ['#fff', '#fff', '#fff', '#fff']);
  assert.equal(pts.find(([i]) => i === 7)[1], '#c2410c', 'August: every store with a sales budget has a target (F06 is pre-open)');
  assert.ok(run(c, '(function(){ var M=plaModel(2026); return M.rows.filter(function(r){ return r.cells[8].code==="M" || r.cells[8].code==="U"; }).length; })()') === 0, 'September has no unapproved or missing budget');
  run(c, "_plaChart='sales'");
  const s2 = run(c, 'plaChartHtml')(M, M.rows);
  const p2 = [...s2.matchAll(/<circle cx="([0-9.]+)" cy="[0-9.]+" r="3.2" fill="([^"]+)"/g)].map(m => [Math.round((Number(m[1]) - 81) / 57.5), m[2]]);
  assert.equal(p2.find(([i]) => i === 0)[1], '#c2410c', 'a full sales budget stays solid');
});

test('Codex (app): loading uses only the latest answer; after an error the screen does not reload on every render (only on ↻)', async () => {
  const pend = [];
  const c = load({ budgets: BUD, stores: STORES, ss: p => new Promise(r => pend.push(r)) });
  run(c, 'plaLoad(true)'); run(c, 'plaLoad(true)');
  assert.equal(pend.length, 2);
  pend[1]({ ok: true, j: serverData() }); await tick();
  assert.equal(run(c, '_plaSrv.st'), 'ok');
  pend[0]({ ok: false, status: 500, error: 'old' }); await tick();
  assert.equal(run(c, '_plaSrv.st'), 'ok', 'the older answer is ignored');
  const c2 = load({ budgets: BUD, stores: STORES, ss: () => ({ ok: false, status: 500, error: 'server' }) });
  run(c2, 'plaLoad()'); await tick();
  assert.equal(run(c2, '_plaSrv.st'), 'err');
  for (let i = 0; i < 6; i++) { run(c2, 'plaLoad()'); await tick(); }
  assert.equal(c2.calls.filter(x => x.action === 'pl_year').length, 1, 'no reload on each render after an error');
  run(c2, 'plaLoad(true)'); await tick();
  assert.equal(c2.calls.filter(x => x.action === 'pl_year').length, 2, 'the reload button still reads again');
});

// ===================== Codex #287（head 2d5fec6）の直し =====================
const IMP = (c, rows, zero = []) => { run(c, "todayJP = () => '12/16'"); c._plImport = { file: 'PL.xlsx', sha: '', cloudPub: {}, zero, rows }; run(c, 'plImportSave()'); };
const ROW = (store, ym, sales) => ({ ok: true, storeKey: store, ym, prov: false, v: { sales, cogs: 1, payroll: 1, opex: 1, netop: sales - 3, netinc: sales - 3 }, c: { sales, cogs: 1, gp: sales - 1, payroll: 1, opex: 1, netop: sales - 3, netinc: sales - 3 }, lines: [], sheet: 'S', col: 'B' });
const settle = async () => { for (let i = 0; i < 12; i++) await tick(); };

test('Codex 2d5fec6 P1 (app): imports of the same store-month are sent one after another; a later failed import stays pending (its own id) with the version the earlier one wrote, survives a reload and is sent with that base', async () => {
  let n = 0; const verOf = {}; const sent = []; const ev = [];
  // 答えは遅れて着く（1 回目は 2 回目より遅い）。サーバーが受け取る順＝送った順になるよう、前の答えを待ってから次を送る
  const c = srvWorld({ put: p => { const i = ++n; sent.push(J(p.rows)); ev.push('send' + i);
    const ans = i === 2 ? { ok: false, status: 500, error: 'server' }
      : { ok: true, j: { ok: true, counts: {}, rows: p.rows.map(r => { const k = r.store + '|' + r.ym; verOf[k] = (verOf[k] || 1) + 1; return { store: r.store, ym: r.ym, kind: 'finChg', ver: verOf[k] }; }) } };
    return new Promise(res => setTimeout(() => { ev.push('answer' + i); res(ans); }, i === 1 ? 30 : 1)); } });
  run(c, 'plaLoad(true)'); await tick();
  IMP(c, [ROW('F01', '2026-04', 100)]); IMP(c, [ROW('F01', '2026-04', 200)]);   // 続けて 2 回（1 回目の答えを待たずに）
  await new Promise(r => setTimeout(r, 80)); await settle();
  assert.deepEqual(sent.map(x => x[0].rec.c.sales), [100, 200], 'sent in order');
  assert.deepEqual(ev, ['send1', 'answer1', 'send2', 'answer2'], 'the second waits for the first answer');
  const r = c.store.pl_actual['2026-04'].F01;
  assert.equal(r.sales, 200, 'the later import stays on this device'); assert.match(String(r.pend), /^i/); assert.equal(r.after, undefined);
  assert.equal(r.bver, 2, 'it replaces the version the first import wrote');
  run(c, 'plaLoad(true)'); await tick(); assert.equal(c.store.pl_actual['2026-04'].F01.sales, 200, 'a reload does not replace it');
  run(c, 'plaUploadDevice()'); await new Promise(r => setTimeout(r, 30)); await settle();
  assert.deepEqual(sent[2].map(x => [x.store, x.ym, x.base, x.rec.c.sales]), [['F01', '2026-04', 2, 200]]);
  assert.equal(c.store.pl_actual['2026-04'].F01.pend, undefined, 'cleared by its own send');
});

test('Codex 2d5fec6 P1 (app): a send’s answer clears only the rows it sent (same import id), never a newer import of the same store-month', () => {
  const c = load({ stores: STORES, store: { pl_actual: { '2026-04': { F01: { sales: 200, pend: 'iB', after: 'iA', bver: 1 } } } } });
  run(c, 'plaSettle')({ ok: true, rows: [{ store: 'F01', ym: '2026-04', kind: 'finChg', ver: 2 }] }, 'iA', [{ store: 'F01', ym: '2026-04' }]);
  assert.deepEqual(J(c.store.pl_actual['2026-04'].F01), { sales: 200, pend: 'iB', bver: 2 }, 'iA’s success moves iB’s base, keeps iB pending');
  run(c, 'plaSettle')({ fail: true }, 'iB', [{ store: 'F01', ym: '2026-04' }]);
  assert.equal(c.store.pl_actual['2026-04'].F01.pend, 'iB', 'a failed send keeps it pending');
  run(c, 'plaSettle')({ ok: true, rows: [{ store: 'F01', ym: '2026-04', kind: 'finChg', ver: 3 }] }, 'iA', [{ store: 'F01', ym: '2026-04' }]);
  assert.equal(c.store.pl_actual['2026-04'].F01.pend, 'iB', 'a late answer for iA does not clear iB');
  // 失敗した前の取り込みを待っていた行：書いていないので版はそのまま
  const c2 = load({ stores: STORES, store: { pl_actual: { '2026-04': { F01: { sales: 200, pend: 'iB', after: 'iA', bver: 1 } } } } });
  run(c2, 'plaSettle')({ fail: true }, 'iA', [{ store: 'F01', ym: '2026-04' }]);
  assert.deepEqual(J(c2.store.pl_actual['2026-04'].F01), { sales: 200, pend: 'iB', bver: 1 });
});

test('Codex 2d5fec6 P1 (app): an import with amounts and zero months that fails keeps both on this device (zero as 0, pending); after a restart “send this device’s PL” sends both', async () => {
  const c = srvWorld({ put: () => ({ ok: false, status: 500, error: 'server' }) });
  run(c, 'plaLoad(true)'); await tick();
  IMP(c, [ROW('F01', '2026-04', 500)], [{ storeKey: 'F02', ym: '2026-04', prov: false, sheet: 'S', col: 'C' }]);
  await settle();
  const z = c.store.pl_actual['2026-04'].F02;
  assert.equal(z.zero, true); assert.equal(z.sales, 0); assert.match(String(z.pend), /^i/);
  assert.equal(c.store.pl_actual['2026-04'].F01.pend, z.pend, 'the same import id');
  assert.equal(c.store.pl_public['2026-04'].F02, undefined, 'zero months are not shared (as before)');
  // 再起動：同じ端末の保存から新しい画面
  let sent = null;
  const c2 = srvWorld({ store: J(c.store), put: p => { sent = J(p.rows); return { ok: true, j: { ok: true, counts: {}, rows: p.rows.map(r => ({ store: r.store, ym: r.ym, kind: 'new', ver: 1 })) } }; } });
  run(c2, 'plaLoad(true)'); await tick();
  assert.equal(c2.store.pl_actual['2026-04'].F02.zero, true, 'kept after the restart and reload');
  run(c2, 'plaUploadDevice()'); await settle();
  const zr = sent.find(x => x.store === 'F02');
  assert.ok(zr && zr.rec.zero === true && zr.rec.c.sales === 0, 'the zero month is sent'); assert.ok(sent.find(x => x.store === 'F01' && x.rec.c.sales === 500));
  assert.equal(c2.store.pl_actual['2026-04'].F02.pend, undefined); assert.equal(c2.store.pl_actual['2026-04'].F01.pend, undefined);
});

test('Codex 2d5fec6 P2 (app): stores with a monthly budget stay in the list, so importing one store’s PL does not lower the all-store budget (2027 Jan, no plan: 100 + 300 = 400)', async () => {
  const months = { '2027-01': { status: '承認済み' } };
  const extra = { getBudgets: () => [{ storeId: 'F01', months }, { storeId: 'F02', months }], bq27IsSub: m => !!(m && m.status === '承認済み') };
  const budgets = { 'F01|2027-01': [100, '承認済み'], 'F02|2027-01': [300, '承認済み'] };
  const tot = c => run(c, '(function(){ var M = plaModel(2027); return M.rows.reduce(function(s, r){ return s + ((r.cells[0].code==="F"||r.cells[0].code==="M") ? r.cells[0].bud : 0); }, 0); })()');
  const none = load({ budgets, stores: STORES, extra, ss: p => (p.action === 'pl_year' ? { ok: true, j: { year: 2027, months: [], confirms: [], plan: null, v: 2 } } : { ok: true, j: {} }) });
  run(none, '_plaYear=2027; plaLoad(true)'); await tick();
  assert.equal(tot(none), 400);
  const one = load({ budgets, stores: STORES, extra, ss: p => (p.action === 'pl_year' ? { ok: true, j: { year: 2027, months: [{ store: 'F01', ym: '2027-01', rec: { c: { sales: 90, cogs: 1, gp: 89, payroll: 1, opex: 1, netop: 87, netinc: 87 }, ln: [] }, prov: false, ver: 1, at: '2027-02-01T00:00:00Z' }], confirms: [], plan: null, v: 2 } } : { ok: true, j: {} }) });
  run(one, '_plaYear=2027; plaLoad(true)'); await tick();
  assert.equal(tot(one), 400, 'F02 stays');
  assert.ok(run(one, 'plaModel(2027)').rows.some(r => r.key === 'F02'));
});

test('Codex 2d5fec6 P2 (app): from 2027 a saved plan’s until is not used (submitted budgets stay); the plan save forces until null', async () => {
  const months = { '2027-01': { status: '承認済み' } };
  const extra = { getBudgets: () => [{ storeId: 'F01', months }], bq27IsSub: m => !!(m && m.status === '承認済み') };
  const plan = { until: '2027-06', stores: { F01: { kgi: Array(12).fill(100), fc: Array(12).fill(0.3), lab: Array(12).fill(0.3) } } };
  let saved = null;
  const c = load({ budgets: { 'F01|2027-01': [150, '承認済み'] }, stores: STORES, extra, ss: p => (p.action === 'pl_year' ? { ok: true, j: { year: 2027, months: [], confirms: [], plan: { data: plan, ver: 4 }, v: 2 } } : p.action === 'pl_plan_put2' ? (saved = J(p), { ok: true, j: { ok: true, ver: 5 } }) : { ok: true, j: {} }) });
  run(c, '_plaYear=2027; plaLoad(true)'); await tick();
  const cell = run(c, 'plaModel(2027)').rows.find(r => r.key === 'F01').cells[0];
  assert.deepEqual([cell.code, cell.bud], ['F', 150], 'the submitted budget, not the KGI 100');
  c._planImport = { year: 2027, file: 'p.xlsx', sha: '', data: J(plan) };
  run(c, 'planImportSave()'); await settle();
  assert.equal(saved.data.until, null); assert.equal(saved.base, 4, 'the version the screen showed');
});

test('Codex 2d5fec6 P2 (app): a plan save carries the shown version; a 409 reloads and says so; a year not on screen is read first and asks before replacing', async () => {
  const plan = v => ({ until: '2026-06', stores: { F01: { kgi: Array(12).fill(v) } } });
  let n409 = 0;
  const c = load({ budgets: BUD, stores: STORES, ss: p => (p.action === 'pl_year' ? { ok: true, j: { ...serverData(), plan: { data: plan(100), ver: 1 } } } : p.action === 'pl_plan_put2' ? (n409++, { ok: false, status: 409, error: 'conflict' }) : { ok: true, j: {} }) });
  run(c, 'plaLoad(true)'); await tick();
  c._planImport = { year: 2026, file: 'p.xlsx', sha: '', data: plan(150) };
  const n0 = c.calls.filter(x => x.action === 'pl_year').length;
  run(c, 'planImportSave()'); await settle();
  assert.equal(c.calls.find(x => x.action === 'pl_plan_put2').base, 1);
  assert.ok(c.toasts.some(([k, m]) => k === 'error' && m.includes('ほかの人が先に')));
  assert.equal(c.calls.filter(x => x.action === 'pl_year').length, n0 + 1, 'reloaded');
  // 表示していない年：読んでから、置き換えてよいかを聞く（いいえ＝送らない）
  const asked = [];
  const c2 = load({ budgets: BUD, stores: STORES, extra: { confirm: m => { asked.push(m); return false; } }, ss: p => (p.action === 'pl_year' ? { ok: true, j: { ...serverData(), year: p.year, plan: p.year === 2025 ? { data: plan(1), ver: 7 } : null } } : { ok: true, j: { ok: true } }) });
  run(c2, 'plaLoad(true)'); await tick();
  c2._planImport = { year: 2025, file: 'p.xlsx', sha: '', data: plan(2) };
  run(c2, 'planImportSave()'); await settle();
  assert.ok(asked.some(m => m.includes('版 7'))); assert.equal(c2.calls.filter(x => x.action === 'pl_plan_put2').length, 0);
});

test('Codex 2d5fec6 P2 (app): with negative sales (returns) the three parts still add up to the profit gap (−100 sales, 30 cost, 20 labor, budget 100 at 30%/20% → −200)', () => {
  const c = load({ stores: STORES });
  const cell = (sales, cogs, labor) => ({ st: 'f', code: 'F', bud: 100, fr: 0.3, lr: 0.2, a: { sales: sales * 100, cogs: cogs * 100, labor: labor * 100 } });
  for (const [sa, ca, la] of [[-100, 30, 20], [0, 30, 20], [250, 70, 40], [-0.01, 0, 0]]) {
    const e = J(run(c, 'plaEffects')([cell(sa, ca, la)], 'fp'));
    const gap = sa - ca - la - 100 * (1 - 0.3 - 0.2);
    assert.ok(Math.abs(e.vol + e.cogs + e.labor - gap) < 1e-9, `${sa}: ${e.vol + e.cogs + e.labor} vs ${gap}`);
  }
  const e = J(run(c, 'plaEffects')([cell(-100, 30, 20)], 'fp'));
  assert.ok(Math.abs(e.vol + e.cogs + e.labor + 200) < 1e-9);
});
