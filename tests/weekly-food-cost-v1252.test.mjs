// v1252（Moto さん 12/4 の依頼「ダッシュボードの店舗別・週次KPIカード『原価率』」・12/4 11:15 HST の答え）：
//   前のヒートマップの原価率の行は 目標÷実績×100 を単位なしで出していた（530 など）。
//   「ヒートマップの週ごとの原価率の数字の表示だけ変えたい。その週の売上に対して何％仕入れているのかだけが知りたい」
//   → カードの作りはそのまま、ダッシュボードの原価率の行の数字を「その週の仕入れ ÷ 売上」の％に。色は前と同じ決まり。
//   本物の関数（index.html）で確かめる。合成データだけ。本番にはつながない。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const SRC = fs.readFileSync(process.env.FUNERGY_INDEX || new URL('../index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const SW = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');

function fnSrc(name) {
  const m = new RegExp('^(async )?function ' + name.replace(/\$/g, '\\$') + '\\(', 'm').exec(SRC);
  if (!m) throw new Error('function not found: ' + name);
  let i = SRC.indexOf('{', m.index), depth = 0, q = null, tpl = [];
  for (; i < SRC.length; i++) {
    const ch = SRC[i], nx = SRC[i + 1];
    if (q) {
      if (ch === '\\') { i++; continue; }
      if (q === '`' && ch === '$' && nx === '{') { tpl.push(depth); depth++; q = null; i++; continue; }
      if (ch === q) q = null;
      continue;
    }
    if (ch === '/' && nx === '/') { i = SRC.indexOf('\n', i); continue; }
    if (ch === '/' && nx === '*') { i = SRC.indexOf('*/', i) + 1; continue; }
    if (ch === "'" || ch === '"' || ch === '`') { q = ch; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (tpl.length && depth === tpl[tpl.length - 1]) { tpl.pop(); q = '`'; continue; }
      if (depth === 0) return SRC.slice(m.index, i + 1);
    }
  }
  throw new Error('unterminated: ' + name);
}
const between = (a, b) => { const i = SRC.indexOf(a), j = SRC.indexOf(b, i); assert.ok(i >= 0 && j > i, a); return SRC.slice(i, j + b.length); };
const run = (c, code) => vm.runInContext(code, c);
const plain = v => JSON.parse(JSON.stringify(v));

const REAL = ['_mdFcInvByDay', 'mdFcDayMap', 'mdWeekFoodCost', 'mdWeekFcCellHtml', 'mdWeekHeatHtml',
  '_mdFcIso', '_mdFcUsd', '_mdFcMd', '_mdFcPct',
  'laborMonthWeeks', 'laborWeekDays', 'laborWeekRange', 'isoLocalDate', 'isoOf', 'parseJaDate', '_invDate', '_invStoreIds',
  'fcCostPurposes', '_fcInCost', 'getMeetThreshold', '_meetKpiDef',
  'k2On', 'k2DefaultOn', 'k2ExplicitTarget', 'k2Resolved', 'k2TgtField', 'k2YmAdd', 'k2Period', '_k2Num', 'getStoreKpiOverride',
  'getKpiManual', '_kpiManualRaw', 'kpiManualKey',
  'monthInvoiceCostYm', 'monthPurchaseCostYm', 'monthTransferNetYm', 'dateInYm', 'getPurchases', 'getIngTransfers'];

// 端末を 1 つ作る。today はハワイの営業日（bizToday）
function device(o = {}) {
  const c = vm.createContext({ console, Math, Date, JSON, Number, String, Array, Object, isFinite, isNaN, parseInt, parseFloat, RegExp });
  run(c, `
    var STORE = {}; var TODAY = ${JSON.stringify(o.today || '2026-12-10')};
    var ACTS = {}, EVENTS = {}, CLOSED = {}, IPS = {}, IPS_WHY = {}, K2ACT = {};
    function ls(k, d){ return Object.prototype.hasOwnProperty.call(STORE, k) ? JSON.parse(JSON.stringify(STORE[k])) : d; }
    function lsSplitRO(k){ return ls(k, []); }
    function v1136Moved(){ return true; }
    function bizToday(){ return TODAY; }
    function _mdMemo(ns, key, make){ return make(); }
    function getDailyActuals(sid){ return ACTS[sid] || {}; }
    function dayEventsFor(sid, dt){ return (EVENTS[sid] && EVENTS[sid][dt]) || []; }
    function dayClosureMode(sid, dt, dow){ return (CLOSED[sid] && CLOSED[sid][dt]) || null; }
    function ipsLink(sid, ym){
      if (ym < '2026-10') return null;
      if (IPS_WHY[sid + '|' + ym]) return { ok:false, why:IPS_WHY[sid + '|' + ym] };
      var d = IPS[ym]; if (!d || !d.stores[sid]) return { ok:false, why:'not_intake' };
      var a = 0; d.stores[sid].docs.forEach(function(x){ if (x.cat === 'A') a += x.cost; });
      return { ok:true, confirmed:a/100, manual:monthInvoiceCostYm(sid, ym, { noDrive:true }), closed:d.closed === true };
    }
    function ipsMonth(ym){ return IPS[ym] || null; }
    function _ipsHas(o, k){ return !!o && Object.prototype.hasOwnProperty.call(o, k); }
    function k2Actuals(sid, ym){ var v = K2ACT[sid + '|' + ym]; return v == null ? null : { rows:[{ key:'foodCost', tgt:v }] }; }
    var FT = {};   /* getStoreKpiTargets の原価率（前の行と同じ目標） */
    function getStoreKpiTargets(sid, off, ym){ return { foodCost: FT[sid] == null ? 30 : FT[sid] }; }
    var RATES = null;   /* mdWeekRates の代わり（その月の週・ほかの行は 100） */
    function mdWeekRates(sid, ym, meeting){ return (RATES || laborMonthWeeks(ym)).map(function(w){ return { sun:w.sun, sales:100, guests:100, ppa:100, labor_rate:100, cost_rate:530 }; }); }
    function isDrinkRateStore(){ return false; } function isTotoyaStore(){ return false; }
    function fcKey(sid, ym){ return 'fc_monthly_' + sid + '_' + ym; }
    var document = { els:{}, getElementById:function(id){ return this.els[id] || null; } };
  `);
  // escapeHtml は正規表現の中に引用符があり fnSrc で切り出せないので、本物の 1 行をそのまま読む
  run(c, SRC.match(/^function escapeHtml\(s\)\{[^\n]*\}$/m)[0]);
  run(c, between('var MEET_KPI_DEF=[', '];'));
  run(c, between('var MD_FCW_DOW = ', ';'));
  run(c, between('var MD_HM_ROWS = ', ';'));
  run(c, REAL.map(fnSrc).join('\n'));
  return c;
}
const set = (c, k, v) => run(c, `STORE[${JSON.stringify(k)}] = ${JSON.stringify(v)};`);
const acts = (c, sid, days) => run(c, `ACTS[${JSON.stringify(sid)}] = ${JSON.stringify(days)};`);
const ips = (c, ym, stores, closed) => run(c, `IPS[${JSON.stringify(ym)}] = { closed: ${!!closed}, stores: ${JSON.stringify(stores)} };`);
const doc = (d, dollars, cat = 'A') => ({ d, cost: Math.round(dollars * 100), cat });
const target = (c, sid, per, v) => { const k = 'kpi_man_' + per; const all = run(c, `ls(${JSON.stringify(k)}, {})`) || {}; all[sid] = Object.assign(all[sid] || {}, { tgt_foodCost: v }); set(c, k, all); };
const weeks = (c, sid, ym) => plain(run(c, `mdWeekFoodCost(${JSON.stringify(sid)}, ${JSON.stringify(ym)})`));
// ダッシュボードのヒートマップの原価率の行（W1〜）のマスの文字と色
const heat = (c, sid, ym, meeting) => run(c, `mdWeekHeatHtml(${JSON.stringify(sid)}, ${JSON.stringify(ym)}${meeting ? ', true' : ''})`);
const fcRow = (c, sid, ym) => {
  const h = heat(c, sid, ym);
  const i = h.indexOf('<div class="rl">原価率</div>'); assert.ok(i >= 0, 'cost row');
  return [...h.slice(i).matchAll(/<div class="cel( na)?"(?: style="background:([^"]+)")?(?: title="([^"]*)")?>([^<]*)<\/div>/g)]
    .map(m => ({ na: !!m[1], bg: m[2] || '', tip: (m[3] || '').replace(/&amp;/g, '&'), text: m[4] }));
};
const text = h => h.replace(/<br>/g, '\n').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&');


// 12/10（木）が今日：12 月の週は 11/29（12/1〜12/5）・12/6（12/6〜12/12・前日まで＝12/6〜12/9）・12/13 …
const DEC_WEEK2 = { '2026-12-06': { actual: 500 }, '2026-12-07': { actual: 300 }, '2026-12-08': { actual: 700 }, '2026-12-09': { actual: 500 } };   // 計 $2,000（日ごとに違う）
function base(purchases) {
  const c = device();
  acts(c, 'F02', Object.assign({ '2026-12-01': { actual: 1000 }, '2026-12-02': { actual: 1000 }, '2026-12-03': { actual: 1000 }, '2026-12-04': { actual: 1000 }, '2026-12-05': { actual: 1000 } }, DEC_WEEK2));
  ips(c, '2026-12', { F02: { docs: purchases } });
  return c;
}

test('完了条件 1：売上 $2,000 で 仕入れ $530 → ヒートマップの原価率は「26.5%」（530 ではない）', () => {
  const c = base([doc('2026-12-07', 330), doc('2026-12-08', 200)]);
  const w = weeks(c, 'F02', '2026-12');
  assert.equal(w.length, 2, 'W1 と W2（前日までの日がある週）だけ。これからの週は出さない');
  assert.equal(w[1].salesAll, 2000); assert.equal(w[1].purch, 530); assert.equal(w[1].rate, 26.5);
  const row = fcRow(c, 'F02', '2026-12');
  assert.equal(row.length, 5, 'W1〜W5 のマス（列は今までどおり）');
  assert.equal(row[1].text, '26.5%');
  assert.equal(row[1].bg, 'var(--green)', '色は前と同じ決まり：目標 30 ÷ 26.5 ＝ 113% → 緑');
  assert.match(row[1].tip, /12\/6〜12\/12（12\/9 まで）：仕入れ \$530 ÷ 売上 \$2,000 ＝ 26\.5%（目標 30%）/);
  assert.deepEqual(row.slice(2).map(x => x.text), ['—', '—', '—'], 'これからの週は「—」');
  assert.ok(row.every(x => !/^\d+$/.test(x.text)), 'no unitless index in the dashboard row');
});

test('完了条件 1：$600 → 30.0%（目標ちょうど＝緑）・$650 → 32.5%（目標÷実績 92% → 赤）', () => {
  const c = base([doc('2026-12-06', 100), doc('2026-12-09', 500)]);
  assert.equal(weeks(c, 'F02', '2026-12')[1].rate, 30, '600 × 100 ÷ 2,000 is exactly 30 (no float residue)');
  let r = fcRow(c, 'F02', '2026-12')[1];
  assert.equal(r.text, '30.0%'); assert.equal(r.bg, 'var(--green)');
  const c2 = base([doc('2026-12-07', 650)]);
  r = fcRow(c2, 'F02', '2026-12')[1];
  assert.equal(r.text, '32.5%'); assert.equal(r.bg, 'var(--red)');
  const c3 = base([doc('2026-12-07', 620)]);   // 30 ÷ 31 ＝ 96.8% → 黄（前の「95%↑」と同じ）
  r = fcRow(c3, 'F02', '2026-12')[1];
  assert.equal(r.text, '31.0%'); assert.equal(r.bg, 'var(--amber)');
});

test('完了条件 2：売上の違う複数日の週は「週の仕入れ合計 ÷ 週の売上合計」（日別の率の平均ではない）', () => {
  // 12/6 $500 に $50（10%）・12/7 $300 に $150（50%）・12/8 $700 に $70（10%）・12/9 $500 に $230（46%）
  const c = base([doc('2026-12-06', 50), doc('2026-12-07', 150), doc('2026-12-08', 70), doc('2026-12-09', 230)]);
  const hand = (50 + 150 + 70 + 230) * 100 / (500 + 300 + 700 + 500);
  assert.equal(weeks(c, 'F02', '2026-12')[1].rate, hand); assert.equal(hand, 25);
  assert.notEqual(hand, (10 + 50 + 10 + 46) / 4, 'the simple average of the daily rates (29%) is not used');
  assert.equal(fcRow(c, 'F02', '2026-12')[1].text, '25.0%');
});

test('仕入れは予実の「仕入」と同じもの（invoice＋買い出し＋食材移動・原価対象の用途だけ）を日付で週に分ける。定休日の仕入れも入る・今日は入らない', () => {
  const c = base([]);
  set(c, 'purchases_F02', [
    { date: '2026/12/08', amount: 150, purpose: '仕入れ・仕込み' },
    { date: '2026/12/08', amount: 999, purpose: '備品・消耗品' },     // 原価の外
    { date: '2026/12/10', amount: 777, purpose: '仕入れ・仕込み' },   // 今日（前日までの外）
  ]);
  set(c, 'ingredient_transfers', [{ date: '2026-12-09', from: 'F01', to: 'F02', amount: 40 }, { date: '2026-12-09', from: 'F02', to: 'F05', amount: 10 }]);
  run(c, `delete ACTS.F02['2026-12-05']; CLOSED.F02 = { '2026-12-05': 'closed' };`);   // 12/5（土）は定休日で売上の記録なし
  ips(c, '2026-12', { F02: { docs: [doc('2026-12-05', 400), doc('2026-12-07', 300), doc('2026-12-08', 99, 'D')] } });
  const w = weeks(c, 'F02', '2026-12');
  assert.equal(w[1].inv, 300); assert.equal(w[1].buy, 150); assert.equal(w[1].tr, 30); assert.equal(w[1].purch, 480); assert.equal(w[1].rate, 24);
  assert.equal(w[0].purch, 400, 'the invoice on the closed day counts (the old row dropped it)');
  assert.deepEqual(w[0].missing, [], 'a closed day without sales is not "missing"');
  assert.deepEqual(fcRow(c, 'F02', '2026-12').slice(0, 2).map(x => x.text), ['10.0%', '24.0%']);
});
test('Σ（週の仕入れ）＝その月の予実の「仕入」（月が終わったとき・foodCostOf と同じ部品）', () => {
  const c = device({ today: '2026-12-10' });
  const nov = {}; for (let d = 1; d <= 30; d++) nov['2026-11-' + String(d).padStart(2, '0')] = { actual: 1000 + d * 10 };
  acts(c, 'F04-K', nov); target(c, 'F04-K', '2026.11', 32);
  ips(c, '2026-11', { 'F04-K': { docs: [doc('2026-11-01', 210), doc('2026-11-14', 333.33), doc('2026-11-29', 120), doc('2026-11-30', 80.5), doc('2026-11-20', 55, 'D')] } });
  set(c, 'invoices', [
    { docType: 'Invoice', storeId: 'F04-K', date: '2026/11/10', total: 90, purpose: '仕入れ・仕込み' },                     // アプリで登録（Drive の外）
    { docType: 'Invoice', storeId: 'F04-K', date: '2026/11/11', total: 70, src: 'drive-intake' },                           // 確認済みの集計に置き換わる写し
    { docType: 'Invoice', splitStores: ['F04-K', 'F04-P'], date: '2026/11/12', total: 100 },                                // 2 店で按分
    { docType: 'Receipt', storeId: 'F04-K', date: '2026/11/12', total: 500 },
    { docType: 'Invoice', storeId: 'F04-K', date: '2026/11/13', total: 60, purpose: '修繕・設備' },
  ]);
  set(c, 'purchases_F04-K', [{ date: '2026/11/03', amount: 25, purpose: '仕入れ・仕込み' }, { date: '2026/11/03', amount: 5 }]);
  set(c, 'ingredient_transfers', [{ date: '2026-11-21', from: 'F04-K', to: 'F04-A', amount: 12 }]);
  const w = weeks(c, 'F04-K', '2026-11');
  assert.equal(w.length, 5, '11/1・11/8・11/15・11/22・11/29（11/29〜11/30 だけ）');
  const sum = w.reduce((a, s) => a + s.purch, 0);
  const link = plain(run(c, `ipsLink('F04-K','2026-11')`));
  const month = link.confirmed + link.manual + run(c, `monthPurchaseCostYm('F04-K','2026-11')`) + run(c, `monthTransferNetYm('F04-K','2026-11').net`);
  assert.ok(Math.abs(sum - month) < 1e-9, sum + ' vs ' + month);
  // 2026 年 10 月より前（集計の前）は今までの数え方（Drive の写しも数える）
  const c2 = device({ today: '2026-12-10' });
  const sep = {}; for (let d = 1; d <= 30; d++) sep['2026-09-' + String(d).padStart(2, '0')] = { actual: 900 };
  acts(c2, 'F01', sep); target(c2, 'F01', '2026.9', 24);
  set(c2, 'invoices', [{ docType: 'Invoice', storeId: 'F01', date: '2026/09/03', total: 70, src: 'drive-intake' }, { docType: 'Invoice', storeId: 'F01', date: '2026/09/04', docDate: '2026/09/20', total: 30 }]);
  const w2 = weeks(c2, 'F01', '2026-09');
  assert.equal(w2.reduce((a, s) => a + s.purch, 0), run(c2, `monthInvoiceCostYm('F01','2026-09')`));
  assert.equal(w2.find(s => s.from <= '2026-09-20' && s.to >= '2026-09-20').inv, 30, 'an invoice is dated by its document date (docDate) like the month');
});

test('完了条件 2：別の店・別の週の値が混ざらない', () => {
  const c = base([doc('2026-12-02', 1500), doc('2026-12-07', 330), doc('2026-12-08', 200)]);
  acts(c, 'F05', { '2026-12-06': { actual: 1000 }, '2026-12-07': { actual: 1000 }, '2026-12-08': { actual: 1000 }, '2026-12-09': { actual: 1000 } });
  ips(c, '2026-12', { F02: { docs: [doc('2026-12-02', 1500), doc('2026-12-07', 330), doc('2026-12-08', 200)] }, F05: { docs: [doc('2026-12-08', 1100)] } });
  run(c, `FT.F05 = 25;`);
  assert.deepEqual(fcRow(c, 'F02', '2026-12').slice(0, 2).map(x => x.text), ['30.0%', '26.5%']);
  const f5 = fcRow(c, 'F05', '2026-12');
  assert.deepEqual(f5.slice(0, 2).map(x => x.text), ['—', '27.5%'], 'F05 has no sales in W1');
  assert.equal(f5[1].bg, 'var(--red)', 'F05 target 25: 25 ÷ 27.5 = 91%');
  assert.match(f5[1].tip, /仕入れ \$1,100 ÷ 売上 \$4,000 ＝ 27\.5%（目標 25%）/);
});

test('数字の無いとき：売上 $0 は「—」・仕入れの記録 0 件は 0.0%（色なし）・目標なしは％だけ（色なし）・確認待ちは入らない（集計の進み具合のまま）', () => {
  const z = base([doc('2026-12-07', 50)]);
  acts(z, 'F02', { '2026-12-06': { actual: 0 }, '2026-12-07': { actual: 0 }, '2026-12-08': { actual: 0 }, '2026-12-09': { actual: 0 } });
  assert.equal(weeks(z, 'F02', '2026-12').pop().rate, null);
  let r = fcRow(z, 'F02', '2026-12')[1];
  assert.equal(r.text, '—'); assert.equal(r.na, true);
  const o = base([]);
  r = fcRow(o, 'F02', '2026-12')[1];
  assert.equal(r.text, '0.0%'); assert.equal(r.na, true); assert.match(r.tip, /仕入れの記録はまだありません/);
  const n = base([doc('2026-12-07', 530)]); run(n, `FT.F02 = 0;`);
  r = fcRow(n, 'F02', '2026-12')[1];
  assert.equal(r.text, '26.5%'); assert.equal(r.na, true); assert.doesNotMatch(r.tip, /目標/);
  const p = base([doc('2026-12-07', 113.2), doc('2026-12-08', 1720, 'C'), doc('2026-12-09', 300, 'C'), doc('2026-12-09', 75, 'E')]);
  r = fcRow(p, 'F02', '2026-12')[1];
  assert.equal(r.text, '5.7%', 'only what is confirmed so far ($113.20 ÷ $2,000)');
  assert.match(r.tip, /経理の確認待ち 2 件 \$2,020 は入っていません・集計保留 1 件 \$75 は入っていません/);
  const m = base([doc('2026-12-07', 530)]); run(m, `delete ACTS.F02['2026-12-09'];`);
  r = fcRow(m, 'F02', '2026-12')[1];
  assert.equal(r.text, '35.3%', '$530 ÷ $1,500 (the days that have sales)');
  assert.match(r.tip, /売上がまだ無い日 12\/9/);
  const q = base([doc('2026-12-07', 530)]); run(q, `IPS_WHY['F02|2026-12'] = 'not_loaded';`);
  assert.match(fcRow(q, 'F02', '2026-12')[1].tip, /仕入れの集計がまだこの端末に届いていません/);
});

test('前のカードの原因（再現）：原価率の行は 目標÷実績×100 を単位なしで出していた。確認済みの仕入れが少ない週ほど大きい（530）', () => {
  const c = vm.createContext({ Math, Number, String });
  run(c, fnSrc('mdWeekRates') + `
    function _mdMemo(ns, key, make){ return make(); }
    function getStoreKpiTargets(){ return { laborPct: 28, foodCost: 30 }; }
    function monthGuestBudget(){ return 0; } function mcYmOffset(){ return 0; }
    function mdStoreSeries(){ return { budMonth: 2000, weeks: [{ sun: '2026-12-06', hasAct: true, sales: 2000, bud: 2000, guests: 0, labor: 0, food: 113.2 }] }; }
  `);
  const old = run(c, `mdWeekRates('F02','2026-12')[0].cost_rate`);
  assert.equal(old, 530, 'actual 5.66% against a 30% target → 30 ÷ 5.66 × 100 = 530 shown in the 原価率 row');
  // 前の週の原価は「売上の実績がある日」の dayCostReal だけ（確認済みの invoice・請求日）。買い出し・食材移動・定休日の仕入れは入らない
  const ser = fnSrc('mdStoreSeries');
  assert.match(ser, /if \(ov\.actual != null\) \{[\s\S]*w\.food \+= \(ov\.foodCost != null\) \? \(Number\(ov\.foodCost\)\|\|0\) : dayCostReal\(storeId, dd\.date\);/);
});

test('変えるのはダッシュボードの原価率の行の数字だけ：ほかの行・会議タブの表・カードの作りは今のまま', () => {
  const c = base([doc('2026-12-07', 530)]);
  const dash = heat(c, 'F02', '2026-12'), meet = heat(c, 'F02', '2026-12', true);
  assert.match(dash, /週ごとの達成率（100%＝目標）/);
  assert.match(dash, /<div class="rl">売上<\/div><div class="cel" style="background:var\(--green\)">100<\/div>/, 'the other rows keep the index');
  assert.match(meet, /<div class="rl">原価率<\/div><div class="cel" style="background:var\(--green\)">530<\/div>/, 'the meeting tab keeps its row as before');
  assert.doesNotMatch(dash, />530</);
  const card = fnSrc('mdStoreCardHtml');
  assert.match(card, /h \+= mdWeekHeatHtml\(storeId, ym\);\n\s*\/\* KPI 2×2 \*\//, 'no extra section in the card');
  assert.doesNotMatch(SRC, /mdWeekFcHtml|md-fcw/, 'the separate weekly panel is gone');
  assert.match(fnSrc('mdStoreCardsHtml'), /'原価率の行は、その週の売上に対する仕入れの％（前日まで）です。'\) \+ '色は目標と比べた結果です。/);
  // 月の原価（棚卸・確定）の計算はこの版で変えない
  const code = (fnSrc('mdWeekFoodCost') + fnSrc('mdFcDayMap') + fnSrc('_mdFcInvByDay')).replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(code, /foodCostOf\(|setFcMonthly\(|lsSet\(/);
});

test('版：APP_VERSION と SW_BUILD は 1252 以上でそろっている（#261 のあとに出すので 1254）', () => {
  const a = SRC.match(/const APP_VERSION = '(\d+)';/), s = SW.match(/const SW_BUILD = '(\d+)';/);
  assert.ok(a && s, 'APP_VERSION と SW_BUILD がある');
  assert.equal(a[1], s[1]);
  assert.ok(Number(a[1]) >= 1252, a[1]);
});
