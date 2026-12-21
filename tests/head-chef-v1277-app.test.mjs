// v1277 Head Chef Dashboard を店ごとのカードに（UI案120 の答え：Moto さん 12/20 22:53 HST「推奨案で実装してください」＝決めること 1〜12 すべて A）。
// The app’s real functions of index.html in a VM, synthetic numbers only (no production data):
//  6A one “見る項目” switch at the top (food cost first; quality · waste · training · hygiene are “coming” with how they will be counted),
//  1A bars from 0 on one scale for every card with the target dashed, 2A the month table behind “表で見る”, 3A cards most worrying first,
//  4A the not-acting reason inside each card (the action’s name and date), 5A the company card first in the same shape.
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

// ---------------------------------------------------------------- v1277（UI案120）
const names = h => [...h.matchAll(/<h3 class="hc-kn">([^<]+)<\/h3>/g)].map(m => m[1]);
const cardOf = (h, name) => h.split('<article class="hc-k ').find(k => k.includes('<h3 class="hc-kn">' + name + '</h3>'));
const kanji = /[ぁ-んァ-ヶ一-龯々〜]/;

test('6A: five items to show, food cost first; the four others say “coming” with how they will be counted and when they start (no example numbers, no cards); switching keeps nothing of the last filter; English too', () => {
  const c = scene(); data(c);
  let h = run(c, `FHC.render()`);
  const tabs = [...h.matchAll(/<button type="button" role="tab" id="hc-mt-(\w+)"[^>]*aria-selected="(true|false)"[^>]*>([\s\S]*?)<\/button>/g)].map(m => [m[1], m[2], m[3].replace(/<[^>]+>/g, '|')]);
  assert.deepEqual(tabs.map(t => t[0]), ['fc', 'q', 'loss', 'hr', 'hy'], 'the order Moto asked for');
  assert.deepEqual(tabs.map(t => t[1]), ['true', 'false', 'false', 'false', 'false'], 'food cost is the default');
  assert.deepEqual(tabs.map(t => t[2].split('|').filter(Boolean)), [['原価率'], ['クオリティ', '準備中'], ['ロス率', '準備中'], ['人材育成', '準備中'], ['衛生管理', '準備中']]);
  assert.ok(h.includes('role="tabpanel" aria-labelledby="hc-mt-fc"') && h.includes('<h2 class="hc-ksh2">店ごとの原価率と取り組み</h2>'));
  const PREP = { q: ['クオリティは準備中です', '段階 3', '売れ筋 5 品', '±5%', '○ の数 ÷ 確かめた数 × 100', '10 か所より少ない月は「未確認」'],
    loss: ['ロス率は準備中です', '段階 4', '廃棄額 ÷ 売上 × 100', '8 割より少ない月は「記録不足」', 'FTM で廃棄の記録'],
    hr: ['人材育成は準備中です', '段階 2', 'Lv2「一人でできる」以上', '4 ÷ 6 ＝ 67%', '新しく入れるものはありません'],
    hy: ['衛生管理は準備中です', '段階 3', '41°F 以下', '135°F 以上', '次に緑になるまで ✕'] };
  for (const [k, words] of Object.entries(PREP)) {
    run(c, `FHC.cf('bad'); FHC.met(${J(k)})`);
    assert.equal(run(c, `FHC._.S().cf`), 'all', k + ': the filter starts over');
    h = run(c, `FHC.render()`);
    for (const w of words) assert.ok(h.includes(w), k + ': ' + w);
    assert.ok(h.includes('本番に入れるのは Moto さんの OK のあとです。') && h.includes('線と目標は例です') && h.includes("FHC.met('fc')"), k + ': goes live only after the OK; a way back');
    assert.ok(!h.includes('<article') && !h.includes('hc-ktiles') && !h.includes('hc-kfl'), k + ': no cards, no tiles, no filters');
    for (const n of ['ToriTon', 'Tenkichi', 'LaLa', '%</span>']) assert.ok(!h.includes(n), k + ': no store numbers (' + n + ')');
    assert.ok(new RegExp('id="hc-mt-' + k + '" class="hc-mtab on" aria-selected="true"').test(h), k + ': the tab is selected');
  }
  run(c, `FHC.met('nope')`); assert.equal(run(c, `FHC._.S().met`), 'hy', 'an unknown item is ignored');
  run(c, `FHC.met('fc')`); assert.equal(names(run(c, `FHC.render()`)).length, 6, 'back to the cards');
  // English: every word of the panels is translated
  const e = scene({ lang: 'en' }); data(e);
  for (const k of ['q', 'loss', 'hr', 'hy']) {
    run(e, `FHC.met(${J(k)})`);
    const panel = run(e, `FHC.render()`).split('role="tabpanel"')[1];
    assert.ok(!kanji.test(panel), k + ' en: ' + (panel.match(new RegExp('.{0,30}' + kanji.source + '.{0,30}')) || [''])[0]);
    assert.ok(panel.includes(' is coming') && panel.includes('Stage ') && panel.includes('It goes live only after Moto’s OK.'), k + ' en');
  }
  run(e, `FHC.met('fc')`);
  const en = run(e, `FHC.render()`);
  assert.ok(['Food cost', 'Quality', 'Waste', 'Training', 'Hygiene', 'Coming', 'Show'].every(w => en.includes(w)));
  for (const w of ['取り組めていない', '良し悪しなし', '見る項目', '店を開く', '月ごとの原価率', '今月の巡回', '準備中', '全社', '目標']) assert.ok(!en.includes(w), 'en: no ' + w);
});

test('filters and order (3A・4A): counts match the cards; “not acting” shows only those stores; ✕ △ ◎; “not judged” only when there is one; the company card only under “All”; unknown filters are ignored', () => {
  const c = scene(); data(c);
  let h = run(c, `FHC.render()`);
  const btns = [...h.matchAll(/<button type="button" class="hc-kf( on)?" aria-pressed="(true|false)" onclick="FHC\.cf\('(\w+)'\)">([^<]+)<\/button>/g)].map(m => [m[3], m[4], m[2]]);
  assert.deepEqual(btns, [['all', 'すべて 5 店', 'true'], ['bad', '取り組めていない 3', 'false'], ['miss', '✕ 高い 2', 'false'], ['warn', '△ 少し高い 2', 'false'], ['ok', '◎ 目標内 1', 'false']], 'no “not judged” button with none');
  const see = k => { run(c, `FHC.cf(${J(k)})`); return names(run(c, `FHC.render()`)); };
  assert.deepEqual(see('bad'), ['LaLa', 'Tenkichi', 'Totoya Kaimuki'], 'not acting: ✕ first, then △, no company card');
  assert.deepEqual(see('miss'), ['LaLa', 'Tenkichi']);
  assert.deepEqual(see('warn'), ['Totoya Kaimuki', 'Marujuu'], 'not acting first among △');
  assert.deepEqual(see('ok'), ['ToriTon']);
  assert.deepEqual(see('few'), ['全社（5 店）', 'LaLa', 'Tenkichi', 'Totoya Kaimuki', 'Marujuu', 'ToriTon'], '“not judged” with none falls back to all');
  run(c, `FHC.cf('ok'); FHC.cf('<b>')`); assert.equal(run(c, `FHC._.S().cf`), 'ok', 'an unknown filter is ignored');
  // the tile’s button shows the not-acting stores
  run(c, `FHC.cf('all')`); h = run(c, `FHC.render()`);
  assert.ok(/<div class="hc-ktl">取り組めていない<\/div><div class="hc-ktv">3<span class="hc-tmax"> 店<\/span><\/div><div class="hc-kts"><span class="hc-pc">LaLa・Tenkichi・Totoya Kaimuki<\/span>/.test(h) && h.includes(`onclick="FHC.cf('bad')">この 3 店だけ見る</button>`));
  assert.equal((h.match(/<div class="hc-kbad">/g) || []).length, 3, 'three red boxes, one per not-acting store');
  assert.ok(cardOf(h, 'Totoya Kaimuki').includes('<b>取り組めていない</b>　やることがありません。') && cardOf(h, 'LaLa').includes('今月まだ巡回していません。'), 'the reason in words');
  // a store without a target is “not judged”: its own button, after △ and before ◎
  run(c, `STORES_ALL.push({ id:'F07', name:'Store Z', active:true })`); pl(c, '2026-11', { F07: { sales: 10000, cogs: 3000 } }); month(c, 'F07', '2026-12', 1000, 300);
  h = run(c, `FHC.render()`);
  assert.ok(h.includes(`onclick="FHC.cf('few')">良し悪しなし 1</button>`) && h.includes('良し悪しなし 1 店'));
  assert.deepEqual(names(h).slice(1), ['LaLa', 'Tenkichi', 'Totoya Kaimuki', 'Marujuu', 'Store Z', 'ToriTon'], 'not acting → ✕ → △ → not judged → ◎');
  assert.deepEqual(see('few'), ['Store Z']);
  const z = cardOf(run(c, `FHC.render()`), 'Store Z');
  assert.ok(z.includes('30.0%') && z.includes('hc-kc-few">目標なし') && z.includes('目標が未設定です（KPI設定）') && !/hc-kc-(ok|warn|miss)/.test(z.split('hc-kch')[0]), 'no target: the figure, not judged, why');
  // a store excluded in the KPI settings
  const key = run(c, `kpiManualKey(k2Period('2026-11'))`); set(c, key, { F05: { off_foodCost: true } });
  run(c, `FHC.cf('all')`);
  const m = cardOf(run(c, `FHC.render()`), 'Marujuu');
  assert.ok(m.includes('hc-kc-few">対象外') && m.includes('原価率は KPI設定で対象外') && !m.includes('取り組めていない'), 'excluded: not judged, never “not acting”');
});

test('1A: one scale for every card (0–40%, or the next 10% above the highest figure up to 100%), bars from 0, the target dashed in each month; a broken figure above 100% does not stretch it', () => {
  const c = scene(); data(c);
  assert.equal(run(c, `FHC._.scaleOf(FHC._.gridOf())`), 40);
  let h = run(c, `FHC.render()`);
  assert.equal((h.match(/棒は 0〜40%（どの店も同じ目盛り）/g) || []).length, 6, 'every card says the scale');
  const ten = cardOf(h, 'Tenkichi');
  const bars = [...ten.matchAll(/class="hc-kb hc-kb-(\w+)" style="height:([\d.]+)%"/g)].map(m => [m[1], +m[2]]);
  assert.deepEqual(bars, [['miss', 82.5], ['miss', 81.3], ['miss', 85], ['miss', 90], ['miss', 80], ['gray', 75]], 'each rate ÷ 40 (from 0), this month grey');
  assert.equal((ten.match(/class="hc-kt2" style="bottom:73.8%"/g) || []).length, 6, 'the target 29.5 dashed in each of the 6 months');
  // LaLa: no bar and no target line before it opened
  const lala = cardOf(h, 'LaLa');
  assert.equal((lala.match(/class="hc-kb /g) || []).length, 4) ; assert.equal((lala.match(/hc-kc-pre">開店前/g) || []).length, 2);
  // a higher figure moves every card to the same next step
  pl(c, '2026-10', { F06: { sales: 10000, cogs: 4500 } });
  assert.equal(run(c, `FHC._.scaleOf(FHC._.gridOf())`), 50);
  h = run(c, `FHC.render()`);
  assert.equal((h.match(/棒は 0〜50%（どの店も同じ目盛り）/g) || []).length, 6);
  assert.ok(cardOf(h, 'Tenkichi').includes('class="hc-kb hc-kb-miss" style="height:64.0%"'), '32 ÷ 50');
  // a figure over 100% (broken data) keeps the scale and the bar stops at the top
  pl(c, '2026-10', { F06: { sales: 1000, cogs: 4500 } });
  assert.equal(run(c, `FHC._.scaleOf(FHC._.gridOf())`), 40);
  assert.ok(cardOf(run(c, `FHC.render()`), 'LaLa').includes('style="height:100.0%"'));
});

test('5A: the company card first, the same parts as a store: Σ PL cost ÷ Σ sales against the sales-weighted target, the gap and the month before, the streak, this month in grey; actions are the stores’ sum; visits n / N', () => {
  const c = scene(); data(c);
  const h = run(c, `FHC.render()`);
  assert.equal(names(h)[0], '全社（5 店）');
  const co = cardOf(h, '全社（5 店）'), G = grid(c), nov = G.co['2026-11'], oct = G.co['2026-10'];
  assert.deepEqual([nov.kind, nov.rate, nov.st, oct.rate], ['final', 27.9, 'warn', 29.5]);
  assert.ok(co.includes('<span class="hc-krn">27.9%</span><span class="hc-kc hc-kc-warn">△ 少し高い</span>') && co.includes('目標 <b>' + nov.tgt.toFixed(1) + '%</b>'));
  assert.ok(co.includes('目標より ' + nov.diff.toFixed(1) + ' 高い・10月より 1.6 下がった（良くなった）'), 'the gap and the month before, in words');
  const streak = run(c, `(function(){ var G = FHC._.gridOf(), r = { cells:G.co }; return FHC._.streakOf(r, G.months, G.res); })()`);
  assert.equal(streak, 3); assert.ok(co.includes('<div class="hc-krk">3 か月続けて目標より高い</div>'));
  assert.ok(co.includes('hc-kx hc-kx-part"><span class="hc-kxl">12月（途中）</span><span class="hc-kxv">' + run(c, `(function(){ return FHC._.gridOf().co['2026-12'].rate.toFixed(1); })()`) + '%</span>'));
  assert.ok(co.includes('<span class="hc-kxv">5 件</span><span class="hc-kxs">できた 1</span><span class="hc-kxs">やっている 2</span><span class="hc-kxs">まだ 2</span><span class="hc-kxs"><b class="hc-bad">期限切れ 1</b>'), 'the sum of the store cards');
  assert.ok(co.includes('<span class="hc-kxv">3<small> / 5 店</small></span><span class="hc-kxs">まだ 2 店</span>'));
  assert.ok(!co.includes('onclick="FHC.pick') && !co.includes('取り組めていない'), 'the company card opens nothing and has no reason box');
  // the store cards add up to the company card
  const sumA = ['LaLa', 'Tenkichi', 'Totoya Kaimuki', 'Marujuu', 'ToriTon'].map(n => { const k = cardOf(h, n); const m = k.match(/<span class="hc-kxl">やること<\/span><span class="hc-kxv">(\d+) 件/); return m ? +m[1] : 0; }).reduce((a, b) => a + b, 0);
  assert.equal(sumA, 5);
});

test('the result box: the month before in words (better · worse · same); a preliminary PL is marked; combined, awaiting PL and no PL say why without a judgment', () => {
  const c = scene(); data(c);
  let h = run(c, `FHC.render()`);
  assert.ok(cardOf(h, 'Tenkichi').includes('目標より 2.5 高い・10月より 4.0 下がった（良くなった）'));
  assert.ok(cardOf(h, 'Marujuu').includes('目標より 2.0 高い・10月より 2.0 上がった（悪くなった）'));
  assert.ok(cardOf(h, 'ToriTon').includes('目標より 2.0 低い・10月より 0.8 下がった（良くなった）'));
  pl(c, '2026-11', { F01: { sales: 50000, cogs: 11400, prov: true } });
  h = run(c, `FHC.render()`);
  assert.ok(cardOf(h, 'ToriTon').includes('・10月と同じ') && cardOf(h, 'ToriTon').includes('hc-c-prov'), 'same as October; preliminary marked');
  // early January: December waits for its PL; November is still the result, and December’s cell says “awaiting”
  const j = scene({ today: '2027-01-05' }); data(j, { ym: '2027-01', today: '2027-01-05' });
  const hj = run(j, `FHC.render()`), t = cardOf(hj, 'Tenkichi');
  assert.ok(t.includes('11月の原価率（確定・会計 PL）') && t.includes('hc-kmk hc-kc-few">会計<wbr>待ち') && t.includes('Tenkichi 12月：30.0%（会計待ち・アプリの数字）'));
  // no PL at all: the tile and every card say so, nothing is judged, nothing is “not acting”
  const n = scene(); data(n); set(n, 'pl_public', {});
  const hn = run(n, `FHC.render()`);
  assert.ok(hn.includes('締めた月の結果') && hn.includes('会計 PL がまだありません（会議タブの PL の取り込みのあとに出ます）'));
  assert.ok(!/hc-kc-(ok|warn|miss)/.test(hn) && !hn.includes('<div class="hc-kbad">') && !/NaN|undefined/.test(hn));
});

test('cards for each role (4A・6A): only the Head Chef gets “add an action”, and only on a not-acting card without actions; GM and CEO also see the score card; AM reads only; an older server waits; text from people is escaped', () => {
  for (const [role, perms] of [['chef', { patrol: true, review: true, action: true }], ['gm', { settings: true, reply: true }], ['ceo', { settings: true, reply: true }], ['am', {}]]) {
    const c = scene({ role }); data(c, { me: { role, user: 'u-' + role, name: role }, perms });
    const h = run(c, `FHC.render()`);
    const adds = [...h.matchAll(/FHC\.actNew\('([\w-]+)'\)/g)].map(m => m[1]);
    assert.deepEqual(adds, role === 'chef' ? ['F04-K'] : [], role + ': add buttons');
    assert.equal(h.includes('総合点（'), role === 'gm' || role === 'ceo', role + ': score card');
    assert.equal(names(h).length, 6, role + ': the same cards');
    assert.ok(!/NaN|undefined|\[object Object\]/.test(h), role);
  }
  // the card opens the store; its add button does not
  const c = scene(); data(c);
  const k = cardOf(run(c, `FHC.render()`), 'Totoya Kaimuki');
  assert.ok(k.startsWith(`hc-k-warn hc-k-bad" onclick="FHC.pick('F04-K')">`) && k.includes(`onclick="event.stopPropagation();FHC.pick('F04-K')">店を開く ›</button>`) && k.includes(`onclick="event.stopPropagation();FHC.actNew('F04-K')"`));
  run(c, `FHC.cf('bad'); FHC.pick('F04-K')`);
  assert.deepEqual([run(c, `FHC._.S().view`), run(c, `FHC._.S().sel`)], ['store', 'F04-K']);
  run(c, `FHC.back()`);
  assert.deepEqual([run(c, `FHC._.S().view`), run(c, `FHC._.S().cf`), run(c, `FHC._.S().met`)], ['cost', 'bad', 'fc'], 'back to the same filter');
  // an older server: no actions yet → the boxes wait, only the visit counts
  const o = scene(); data(o, { actions: undefined, perms: { patrol: true, review: true } });
  const ho = run(o, `FHC.render()`);
  assert.ok(ho.includes('サーバーの更新待ち') && ho.includes('やることは、サーバーの更新のあとに使えます') && !ho.includes('FHC.actNew') && !ho.includes('やることがありません'));
  // people’s words are escaped (action notes)
  const x = scene(); data(x, { actions: [A('F02', 'todo', { note: '<img src=x onerror=alert(1)>', day: '2026-11-28', due: '2026-12-15' }), A('F05', 'doing', { note: '"><script>alert(2)</script>', started_on: '2026-12-10' })] });
  const hx = run(x, `FHC.render()`);
  assert.ok(!hx.includes('<img src=x') && !hx.includes('<script>alert') && hx.includes('&lt;img src=x onerror=alert(1)&gt;'));
  // a login change starts over: food cost, all stores, the table folded
  run(c, `FHC.met('hr'); FHC.tbl(); FHC._.reset()`);
  assert.deepEqual([run(c, `FHC._.S().met`), run(c, `FHC._.S().cf`), run(c, `FHC._.S().tbl`)], ['fc', 'all', false]);
});

test('2A: “表で見る” opens the month table with the same numbers as the cards, and closes it; the phone keeps it scrollable', () => {
  const c = scene(); data(c);
  assert.ok(!run(c, `FHC.render()`).includes('<table'));
  run(c, `FHC.tbl()`);
  const h = run(c, `FHC.render()`);
  assert.ok(h.includes('aria-expanded="true"') && h.includes('表をたたむ') && h.includes('<div class="hc-tblw"><table class="hc-tbl hc-mtbl">'));
  const rows = h.split('<tr class="hc-mrow"').slice(1).map(x => x.split('</tr>')[0]);
  assert.equal(rows.length, 5);
  const ten = rows.find(r => r.includes('<b>Tenkichi</b>')), tc = cardOf(h, 'Tenkichi');
  assert.ok(ten.includes('32.0%') && tc.includes('<span class="hc-kmm">11月</span><span class="hc-kmv">32.0</span>'), 'the same November');
  run(c, `FHC.tbl()`);
  assert.ok(!run(c, `FHC.render()`).includes('<table'));
});
