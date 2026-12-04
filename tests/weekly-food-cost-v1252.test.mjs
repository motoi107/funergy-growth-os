// v1252（Moto さん 12/4 の依頼「ダッシュボードの店舗別・週次KPIカード『原価率』」）：
//   前のカードは「週ごとの達成率」の原価率の行に 目標÷実績×100 を単位なしで出していた（530 など）。
//   週ごとに「仕入れ ÷ 実績売上 × 100」・KPI設定の目標・差（pt）・判定（KPI のしきい値）を出す段に変えた。
//   完了条件 1・2（依頼の「完了条件」）と、欠けているときの区別（算出不可・未集計・判定保留）を本物の関数（index.html）で確かめる。
// 合成データだけ。本番にはつながない。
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

const REAL = ['_mdFcInvByDay', 'mdFcDayMap', 'mdWeekFcTarget', 'mdWeekFcJudge', 'mdWeekFoodCost', 'mdWeekFcHtml', 'mdFcWeekPick',
  '_mdFcIso', '_mdFcUsd', '_mdFcMd', '_mdFcMdw', '_mdFcPct', '_mdFcDomId',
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
    function isDrinkRateStore(){ return false; } function isTotoyaStore(){ return false; }
    function fcKey(sid, ym){ return 'fc_monthly_' + sid + '_' + ym; }
    var document = { els:{}, getElementById:function(id){ return this.els[id] || null; } };
  `);
  // escapeHtml は正規表現の中に引用符があり fnSrc で切り出せないので、本物の 1 行をそのまま読む
  run(c, SRC.match(/^function escapeHtml\(s\)\{[^\n]*\}$/m)[0]);
  run(c, between('var MEET_KPI_DEF=[', '];'));
  run(c, between('var MD_FCW_DOW = ', ';'));
  run(c, between('var MD_FCW_ST = {', '};'));
  run(c, 'var _mdFcSel = {};');
  run(c, REAL.map(fnSrc).join('\n'));
  return c;
}
const set = (c, k, v) => run(c, `STORE[${JSON.stringify(k)}] = ${JSON.stringify(v)};`);
const acts = (c, sid, days) => run(c, `ACTS[${JSON.stringify(sid)}] = ${JSON.stringify(days)};`);
const ips = (c, ym, stores, closed) => run(c, `IPS[${JSON.stringify(ym)}] = { closed: ${!!closed}, stores: ${JSON.stringify(stores)} };`);
const doc = (d, dollars, cat = 'A') => ({ d, cost: Math.round(dollars * 100), cat });
const target = (c, sid, per, v) => { const k = 'kpi_man_' + per; const all = run(c, `ls(${JSON.stringify(k)}, {})`) || {}; all[sid] = Object.assign(all[sid] || {}, { tgt_foodCost: v }); set(c, k, all); };
const weeks = (c, sid, ym) => plain(run(c, `mdWeekFoodCost(${JSON.stringify(sid)}, ${JSON.stringify(ym)})`));
const html = (c, sid, ym) => run(c, `mdWeekFcHtml(${JSON.stringify(sid)}, ${JSON.stringify(ym)})`);
const text = h => h.replace(/<br>/g, '\n').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&');

// 12/10（木）が今日：12 月の 2 本目の週は 12/6（日）〜12/12（土）で、前日まで＝12/6〜12/9 の 4 日
const DEC_WEEK2 = { '2026-12-06': { actual: 500 }, '2026-12-07': { actual: 300 }, '2026-12-08': { actual: 700 }, '2026-12-09': { actual: 500 } };   // 計 $2,000（日ごとに違う）

function base(purchases) {
  const c = device();
  acts(c, 'F02', Object.assign({ '2026-12-01': { actual: 1000 }, '2026-12-02': { actual: 1000 }, '2026-12-03': { actual: 1000 }, '2026-12-04': { actual: 1000 }, '2026-12-05': { actual: 1000 } }, DEC_WEEK2));
  target(c, 'F02', '2026.12', 30);
  ips(c, '2026-12', { F02: { docs: purchases } });
  return c;
}

test('完了条件 1：売上 $2,000・目標 30% で 仕入れ $530 → 26.5%・3.5pt 低い・達成', () => {
  const c = base([doc('2026-12-07', 330), doc('2026-12-08', 200)]);
  const w = weeks(c, 'F02', '2026-12');
  assert.equal(w.length, 2, 'W1（12/1〜12/5）と W2（12/6〜・前日まで）だけ。これからの週は出さない');
  const s = w[1];
  assert.equal(s.salesAll, 2000); assert.equal(s.purch, 530); assert.equal(s.rate, 26.5); assert.equal(s.target, 30);
  assert.equal(s.state, 'ok'); assert.equal(Math.round(s.diff * 10) / 10, -3.5);
  const t = text(html(c, 'F02', '2026-12'));
  assert.match(t, /原価率26\.5%［達成］/);
  assert.match(t, /目標 30\.0% ｜ 目標より 3\.5pt 低い/);
  assert.match(t, /今週の仕入れ \$530 ／ 今週の売上 \$2,000/);
  assert.doesNotMatch(t, /530%|\b530\b(?! ／)/, 'the purchase amount is never shown as a rate');
});

test('完了条件 1：$600 → 30.0%・差 0.0pt・達成（ちょうど目標は達成）', () => {
  const c = base([doc('2026-12-06', 100), doc('2026-12-09', 500)]);
  const s = weeks(c, 'F02', '2026-12')[1];
  assert.equal(s.rate, 30, '600 × 100 ÷ 2,000 is exactly 30 (no float residue)');
  assert.equal(s.state, 'ok');
  const t = text(html(c, 'F02', '2026-12'));
  assert.match(t, /原価率30\.0%［達成］/);
  assert.match(t, /目標 30\.0% ｜ 目標との差 0\.0pt/);
  assert.match(t, /今週の仕入れ \$600 ／ 今週の売上 \$2,000/);
});

test('完了条件 1：$650 → 32.5%・2.5pt 高い・目標超過', () => {
  const c = base([doc('2026-12-07', 650)]);
  const s = weeks(c, 'F02', '2026-12')[1];
  assert.equal(s.rate, 32.5); assert.equal(s.state, 'over');
  const t = text(html(c, 'F02', '2026-12'));
  assert.match(t, /原価率32\.5%［目標超過］/);
  assert.match(t, /目標 30\.0% ｜ 目標より 2\.5pt 高い/);
  assert.match(t, /今週の仕入れ \$650 ／ 今週の売上 \$2,000/);
});

test('判定の幅は KPI のしきい値（会議・KPI設定と同じ）：108% までは「注意」。独自の幅は作らない', () => {
  const c = base([doc('2026-12-07', 620)]);   // 31.0% ÷ 30% = 103.3%
  assert.equal(weeks(c, 'F02', '2026-12')[1].state, 'warn');
  assert.match(text(html(c, 'F02', '2026-12')), /原価率31\.0%［注意］/);
  const c2 = base([doc('2026-12-07', 648)]);  // 32.4% ÷ 30% = 108%（ちょうど）
  assert.equal(weeks(c2, 'F02', '2026-12')[1].state, 'warn', 'the boundary 108% is still 注意 (no float residue)');
  // しきい値を変えた端末は、その値で判定する（会議の「KPIしきい値設定」と同じ保存先）
  const c3 = base([doc('2026-12-07', 620)]);
  set(c3, 'meeting_kpi_thresholds', { fc: { green: 100, yellow: 102 } });
  assert.equal(weeks(c3, 'F02', '2026-12')[1].state, 'over');
  assert.doesNotMatch(fnSrc('mdWeekFcJudge'), /\b10[0-9]\.?\d*\s*[<>]=?|[<>]=?\s*10[0-9]/, 'no threshold literal other than the fallback default');
});

test('比較は丸める前の値：30.04% は表示 30.0% でも目標 30% を超えている（注意）。差は小数 2 桁で出す', () => {
  const c = base([doc('2026-12-07', 600.8)]);
  const s = weeks(c, 'F02', '2026-12')[1];
  assert.ok(Math.abs(s.rate - 30.04) < 1e-9);
  assert.equal(s.state, 'warn');
  const t = text(html(c, 'F02', '2026-12'));
  assert.match(t, /原価率30\.0%［注意］/);
  assert.match(t, /目標より 0\.04pt 高い/);
  assert.match(t, /今週の仕入れ \$600\.80/);
});

test('完了条件 2：売上の違う複数日の週は「週の仕入れ合計 ÷ 週の売上合計」（日別の率の平均ではない）', () => {
  // 12/6 $500 に $50（10%）・12/7 $300 に $150（50%）・12/8 $700 に $70（10%）・12/9 $500 に $230（46%）
  const c = base([doc('2026-12-06', 50), doc('2026-12-07', 150), doc('2026-12-08', 70), doc('2026-12-09', 230)]);
  const s = weeks(c, 'F02', '2026-12')[1];
  const hand = (50 + 150 + 70 + 230) * 100 / (500 + 300 + 700 + 500);
  assert.equal(s.rate, hand); assert.equal(hand, 25);
  const avgOfDays = (10 + 50 + 10 + 46) / 4;
  assert.notEqual(s.rate, avgOfDays, 'the simple average of the daily rates (29%) is not used');
  assert.match(text(html(c, 'F02', '2026-12')), /原価率25\.0%［達成］/);
});

test('仕入れは予実の「仕入」と同じもの（invoice＋買い出し＋食材移動・原価対象の用途だけ）を日付で週に分ける。売上の無い定休日の仕入れも入る', () => {
  const c = base([doc('2026-12-07', 300), doc('2026-12-08', 99, 'D')]);
  set(c, 'purchases_F02', [
    { date: '2026/12/08', amount: 150, purpose: '仕入れ・仕込み' },
    { date: '2026/12/08', amount: 999, purpose: '備品・消耗品' },     // 原価の外
    { date: '2026/12/10', amount: 777, purpose: '仕入れ・仕込み' },   // 今日（前日までの外）
  ]);
  set(c, 'ingredient_transfers', [{ date: '2026-12-09', from: 'F01', to: 'F02', amount: 40 }, { date: '2026-12-09', from: 'F02', to: 'F05', amount: 10 }]);
  // 12/5（土）は定休日で売上の記録なし。その日の invoice は W1 に入る
  run(c, `delete ACTS.F02['2026-12-05']; CLOSED.F02 = { '2026-12-05': 'closed' };`);
  ips(c, '2026-12', { F02: { docs: [doc('2026-12-05', 400), doc('2026-12-07', 300), doc('2026-12-08', 99, 'D')] } });
  const w = weeks(c, 'F02', '2026-12');
  assert.equal(w[1].inv, 300); assert.equal(w[1].buy, 150); assert.equal(w[1].tr, 30); assert.equal(w[1].purch, 480);
  assert.equal(w[1].rate, 24);
  assert.equal(w[0].state, 'ok', 'a closed day without sales is not "missing"');
  assert.equal(w[0].purch, 400, 'the invoice on the closed day counts (the old card dropped it)');
  assert.equal(w[0].salesAll, 4000);
  assert.match(text(html(c, 'F02', '2026-12')), /内訳：invoice \$300・買い出し \$150・食材移動 \$30/);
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
  assert.ok(w.every(s => s.target === 32 && !s.current), 'November weeks use November\'s target; none is "this week"');
  assert.match(text(html(c, 'F04-K', '2026-11')), /この週の仕入れ/);
  // 2026 年 10 月より前（集計の前）は今までの数え方（Drive の写しも数える）
  const c2 = device({ today: '2026-12-10' });
  const sep = {}; for (let d = 1; d <= 30; d++) sep['2026-09-' + String(d).padStart(2, '0')] = { actual: 900 };
  acts(c2, 'F01', sep); target(c2, 'F01', '2026.9', 24);
  set(c2, 'invoices', [{ docType: 'Invoice', storeId: 'F01', date: '2026/09/03', total: 70, src: 'drive-intake' }, { docType: 'Invoice', storeId: 'F01', date: '2026/09/04', docDate: '2026/09/20', total: 30 }]);
  const w2 = weeks(c2, 'F01', '2026-09');
  assert.equal(w2.reduce((a, s) => a + s.purch, 0), run(c2, `monthInvoiceCostYm('F01','2026-09')`));
  assert.equal(w2.find(s => s.from <= '2026-09-20' && s.to >= '2026-09-20').inv, 30, 'an invoice is dated by its document date (docDate) like the month');
});

test('完了条件 2：別の店・前の週に切り替えても値が混ざらない（目標・実績・判定が一緒に変わる）', () => {
  const c = base([doc('2026-12-02', 1500), doc('2026-12-07', 330), doc('2026-12-08', 200)]);
  acts(c, 'F05', { '2026-12-06': { actual: 1000 }, '2026-12-07': { actual: 1000 }, '2026-12-08': { actual: 1000 }, '2026-12-09': { actual: 1000 } });
  target(c, 'F05', '2026.12', 25);
  ips(c, '2026-12', { F02: { docs: [doc('2026-12-02', 1500), doc('2026-12-07', 330), doc('2026-12-08', 200)] }, F05: { docs: [doc('2026-12-08', 1100)] } });
  const a = weeks(c, 'F02', '2026-12'), b = weeks(c, 'F05', '2026-12');
  assert.equal(a[1].rate, 26.5); assert.equal(a[0].rate, 30, 'W1 of F02: $1,500 ÷ $5,000');
  assert.equal(b[1].rate, 27.5); assert.equal(b[1].target, 25); assert.equal(b[1].state, 'over', '27.5 ÷ 25 = 110% (over the 108% watch band)');
  // W1（前の週）に切り替え：この店の段だけ描き直す
  const id = run(c, `_mdFcDomId('F02','2026-12')`);
  run(c, `document.els[${JSON.stringify(id)}] = { outerHTML: '' };`);
  run(c, `mdFcWeekPick('F02','2026-12',0,{ stopPropagation:function(){ STOPPED = true; } })`);
  assert.equal(run(c, 'STOPPED'), true, 'the card (which opens the store) does not get the click');
  const t = text(run(c, `document.els[${JSON.stringify(id)}].outerHTML`));
  assert.match(t, /原価率30\.0%［達成］/); assert.match(t, /この週の仕入れ \$1,500 ／ この週の売上 \$5,000/);
  assert.match(t, /12\/1（火）〜12\/5（土）・月の初めの週はこの月の日だけ/);
  const t5 = text(html(c, 'F05', '2026-12'));
  assert.match(t5, /原価率27\.5%［目標超過］/); assert.match(t5, /目標 25\.0% ｜ 目標より 2\.5pt 高い/);
  assert.match(t5, /今週の仕入れ \$1,100 ／ 今週の売上 \$4,000/);
  assert.equal(run(c, `mdFcWeekPick('F02\\');alert(1);//','2026-12',0)`), undefined, 'a malformed store id is ignored');
});

test('欠けているときの区別：算出不可（売上 $0）・未集計（売上が届いていない日／集計が届いていない／確認待ち）・判定保留（目標なし・対象外）', () => {
  // 売上 $0
  const z = base([doc('2026-12-07', 0)]);
  acts(z, 'F02', { '2026-12-06': { actual: 0 }, '2026-12-07': { actual: 0 }, '2026-12-08': { actual: 0 }, '2026-12-09': { actual: 0 } });
  let s = weeks(z, 'F02', '2026-12').pop();
  assert.equal(s.state, 'nocalc'); assert.equal(s.rate, null);
  assert.match(text(html(z, 'F02', '2026-12')), /原価率算出不可[\s\S]*今週の売上が \$0 のため計算できません/);
  // 売上が届いていない営業日
  const m = base([doc('2026-12-07', 530)]);
  run(m, `delete ACTS.F02['2026-12-09'];`);
  s = weeks(m, 'F02', '2026-12').pop();
  assert.equal(s.state, 'pending'); assert.deepEqual(s.missing, ['2026-12-09']); assert.equal(s.rate, null);
  assert.match(text(html(m, 'F02', '2026-12')), /原価率未集計[\s\S]*売上がまだ届いていない日：12\/9/);
  // 仕入れの集計（Invoice取込）がまだこの端末に無い
  const n = base([doc('2026-12-07', 530)]);
  run(n, `IPS_WHY['F02|2026-12'] = 'not_loaded';`);
  s = weeks(n, 'F02', '2026-12').pop();
  assert.equal(s.state, 'pending'); assert.match(text(html(n, 'F02', '2026-12')), /仕入れの集計（Invoice取込）がまだこの端末に届いていません/);
  // 経理の確認待ち（集計の C）がある週：確認済みだけの小さい率で「達成」と言わない
  const p = base([doc('2026-12-07', 113.2), doc('2026-12-08', 1720, 'C'), doc('2026-12-09', 300, 'C')]);
  s = weeks(p, 'F02', '2026-12').pop();
  assert.equal(s.state, 'pending'); assert.equal(s.pendN, 2); assert.equal(s.pend, 2020);
  const tp = text(html(p, 'F02', '2026-12'));
  assert.match(tp, /原価率未集計/); assert.match(tp, /今週の仕入れ（確認済み） \$113\.20 ／ 今週の売上 \$2,000/);
  assert.match(tp, /経理の確認待ちの invoice 2 件 \$2,020（確認が済むと入ります）/);
  // 目標なし：実績だけ・判定は保留
  const h = base([doc('2026-12-07', 530)]);
  set(h, 'kpi_man_2026.12', {});
  s = weeks(h, 'F02', '2026-12').pop();
  assert.equal(s.state, 'hold'); assert.equal(s.rate, 26.5); assert.equal(s.target, null);
  const th = text(html(h, 'F02', '2026-12'));
  assert.match(th, /原価率26\.5%［判定保留］/); assert.match(th, /目標 未設定（予実 ＞ KPI設定）・判定は保留/);
  // KPI設定で原価率を対象外
  const f = base([doc('2026-12-07', 530)]);
  target(f, 'F02', '2026.12', 30); run(f, `STORE['kpi_man_2026.12'].F02.off_foodCost = true;`);
  s = weeks(f, 'F02', '2026-12').pop();
  assert.equal(s.state, 'hold'); assert.match(text(html(f, 'F02', '2026-12')), /目標 なし（予実 ＞ KPI設定で原価率は対象外）/);
  // 売上があって仕入れの記録が 1 件も無い週：締めていない月は「取り込み前かもしれない」ので未集計（$0 と読まない）
  const o = base([]);
  s = weeks(o, 'F02', '2026-12').pop();
  assert.equal(s.state, 'pending'); assert.equal(s.noRec, true); assert.equal(s.rate, null);
  assert.match(text(html(o, 'F02', '2026-12')), /原価率未集計[\s\S]*今週の仕入れの記録がまだ 1 件もありません/);
  // 仕入れが確認済みで $0：締めた月（集計の締め）なら 0.0%（達成）
  const oc = base([]); ips(oc, '2026-12', { F02: { docs: [] } }, true);
  s = weeks(oc, 'F02', '2026-12').pop();
  assert.equal(s.rate, 0); assert.equal(s.state, 'ok');
  assert.match(text(html(oc, 'F02', '2026-12')), /原価率0\.0%［達成］[\s\S]*今週の仕入れ \$0 ／ 今週の売上 \$2,000/);
  // 期末棚卸を入れた月（予実の確定）も同じ
  const oe = base([]); set(oe, 'fc_monthly_F02_2026-12', { endInv: 1234 });
  assert.equal(weeks(oe, 'F02', '2026-12').pop().rate, 0);
  // $0 の記録が 1 件ある週（確認済みで $0）も 0.0%
  const o0 = base([doc('2026-12-07', 0)]);
  s = weeks(o0, 'F02', '2026-12').pop();
  assert.equal(s.rate, 0); assert.equal(s.state, 'ok');
  // 集計保留（E）は止めないが、入っていないことを書く
  const e = base([doc('2026-12-07', 530), doc('2026-12-08', 75, 'E')]);
  s = weeks(e, 'F02', '2026-12').pop();
  assert.equal(s.state, 'ok'); assert.match(text(html(e, 'F02', '2026-12')), /集計保留の invoice 1 件 \$75 は入っていません/);
  // 月の 1 日（前日までの日が無い）
  const d1 = device({ today: '2026-12-01' });
  assert.match(text(html(d1, 'F02', '2026-12')), /まだ前日までの日がありません/);
});

test('目標は 予実 ＞ KPI設定 でその店・その月に効いている値（前の月から引き継ぐ・店舗の上書き・予算の率）。全店共通の初期値は使わない', () => {
  const c = base([doc('2026-12-07', 530)]);
  set(c, 'kpi_man_2026.12', {});
  target(c, 'F02', '2026.10', 28);                                          // 10 月に決めた値が 12 月にも効く
  assert.equal(weeks(c, 'F02', '2026-12').pop().target, 28);
  target(c, 'F02', '2026.12', 30.25);
  assert.equal(weeks(c, 'F02', '2026-12').pop().target, 30.3, 'rounded to 0.1 like the KPI settings table');
  const c2 = base([doc('2026-12-07', 530)]);
  set(c2, 'kpi_man_2026.12', {}); set(c2, 'm_store_kpi', { F02: { foodCost: 29.5 } });
  assert.equal(weeks(c2, 'F02', '2026-12').pop().target, 29.5, 'store override (KPI settings shows it as the store target)');
  const c3 = base([doc('2026-12-07', 530)]);
  set(c3, 'kpi_man_2026.12', {}); set(c3, 'm_format_kpi', { dining: { foodCost: 30 } });
  assert.equal(weeks(c3, 'F02', '2026-12').pop().target, null, 'the format default is not used');
  run(c3, `K2ACT['F02|2026-12'] = 31.2;`);
  assert.equal(weeks(c3, 'F02', '2026-12').pop().target, 31.2, 'no target set by a person: the budget rate KPI settings shows');
  // 月をまたぐ週：12 月のカードの W1 は 12 月の目標、11 月のカードの最後の週は 11 月の目標
  const c4 = base([doc('2026-12-01', 300)]);
  target(c4, 'F02', '2026.11', 27);
  acts(c4, 'F02', Object.assign(run(c4, 'ACTS.F02'), { '2026-11-29': { actual: 800 }, '2026-11-30': { actual: 1200 } }));
  ips(c4, '2026-11', { F02: { docs: [doc('2026-11-30', 560)] } });
  const nov = weeks(c4, 'F02', '2026-11').pop(), dec = weeks(c4, 'F02', '2026-12')[0];
  assert.equal(nov.from, '2026-11-29'); assert.equal(nov.to, '2026-11-30'); assert.equal(nov.target, 27); assert.equal(nov.rate, 28);
  assert.equal(dec.from, '2026-12-01'); assert.equal(dec.to, '2026-12-05'); assert.equal(dec.target, 30); assert.equal(dec.purch, 300);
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

test('「週ごとの達成率」の原価率の行は今までのまま（Moto さん 12/4：集計の進み具合の指標）。店舗カードにはその下に「週の原価率」の段', () => {
  const c = vm.createContext({});
  run(c, between('var MD_HM_ROWS = ', ';') + '\n' + fnSrc('mdWeekHeatHtml') + `
    function mdWeekRates(){ return [{ sun:'2026-12-01', sales:100, guests:100, ppa:100, labor_rate:100, cost_rate:530 }]; }`);
  const dash = run(c, `mdWeekHeatHtml('F02','2026-12')`), meet = run(c, `mdWeekHeatHtml('F02','2026-12',true)`);
  assert.match(dash, /原価率/); assert.match(dash, />530</, 'the dashboard heatmap keeps the index row as before');
  assert.match(meet, /原価率/);
  const card = fnSrc('mdStoreCardHtml');
  assert.match(card, /h \+= mdWeekHeatHtml\(storeId, ym\);\n\s*h \+= mdWeekFcHtml\(storeId, ym\);/);
  assert.match(fnSrc('mdStoreCardsHtml'), /人件費率・原価率は「目標÷実績」で反転/);
  assert.match(fnSrc('mdStoreCardsHtml'), /原価率の実績（％）は下の「週の原価率」/);
  // 月の原価（棚卸・確定）の計算はこの版で変えない
  const code = (fnSrc('mdWeekFoodCost') + fnSrc('mdFcDayMap') + fnSrc('_mdFcInvByDay')).replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(code, /foodCostOf\(|setFcMonthly\(|lsSet\(/);
});

test('版：APP_VERSION と SW_BUILD は 1252', () => {
  assert.match(SRC, /const APP_VERSION = '1252';/);
  assert.match(SW, /const SW_BUILD = '1252';/);
});
