// v1259（UI案112・Moto さん 12/6 の答え 1〜5 と「Marujuu でも」）：メニュー › 注文の傾向の集計と料理のまとめ方。
// index.html の本物のコード（v1259 MT の区切りの中と、メニューの画面の部品）を VM で動かす。合成データだけ・通信なし・保存なし。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync(process.env.MT_INDEX_PATH || new URL('../index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const J = (x) => JSON.parse(JSON.stringify(x));   // VM の配列は別の realm なので、比べる前に普通の値に
const deq = (a, b, m) => assert.deepEqual(J(a), b, m);
function between(a, b) { const i = src.indexOf(a), j = src.indexOf(b, i + 1); assert.ok(i > 0 && j > i, a); return src.slice(i, j + b.length); }
const MENU = between('\nvar MN_COLORS = ', '\n/* ===== v1259 MT begin');
const MT = between('/* ===== v1259 MT begin', '/* ===== v1259 MT end ===== */');
const VT = between('\nvar VISIT_TYPE_GROUPS = ', '\n/* 月の出数：来店区分のレシピの数は読むときに外す');

function ctx(extra) {
  const c = vm.createContext(Object.assign({
    console, Math, JSON, Date, Number, String, Object, Array, isFinite, encodeURIComponent, Promise, setTimeout, clearTimeout,
    t: (ja) => ja, curLang: 'ja', escapeHtml: s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    getVisibleStores: () => STORES, curStore: 'F04-K', bizToday: () => TODAY, showToast() { }, openModal() { }, closeModalDirect() { },
    window: {}, document: { getElementById: () => null }, ls: (k, d) => (k in LS ? JSON.parse(JSON.stringify(LS[k])) : d),
  }, extra || {}));
  vm.runInContext(VT + '\n' + MENU + '\n' + MT, c);
  return c;
}
let LS = {};
const TODAY = '2026-12-06';   // 日曜日。昨日＝12/5（土）。今の週＝11/30〜12/6（途中）
const STORES = [
  { id: 'F04-K', name: 'Kaimuki', brand: 'Totoya', toastGuid: 'gK' },
  { id: 'F05', name: 'Marujuu', brand: 'Marujuu', toastGuid: 'gM' },
  { id: 'F02', name: 'Tenkichi', brand: 'Tenkichi', toastGuid: 'gT' },
];
const M = (guid, name, category, active) => ({ guid, name, category, active: active !== false });
const TOTOYA_MENU = [
  M('ume', 'Ume', 'Bowls'), M('ume-to', 'Ume (Takeout)', 'Bowls'), M('take', 'Take', 'Bowls'), M('take-to', 'Take (Takeout)', 'Bowls'),
  M('matsu', 'Matsu', 'Bowls'), M('matsu-to', 'Matsu (Takeout)', 'Bowls'), M('tokujo', 'Tokujo', 'Bowls'), M('tokujo-to', 'Tokujo (Takeout)', 'Bowls'),
  M('spicy', 'Spicy Negitoro Bowl', 'Bowls'), M('salmon', 'Salmon  Bowl', 'Bowls'), M('miyabi', ' Miyabi', 'Bowls'),
  M('ft', 'FT', 'Customers'), M('neg50', 'Negitoro 50g', 'A la carte'),
];
const MARUJUU_MENU = [
  M('h-only', 'Hamburg Only', 'Hamburg 200g'), M('h-chk', 'Hamburg Chicken', 'Hamburg 200g'), M('h-oys', 'Hamburg Oyster', 'Hamburg 200g'),
  M('h-rib', 'Hamburg Ribeye', 'Hamburg 200g'), M('h-sau', 'Hamburg Sausage', 'Hamburg 200g'), M('h-mlc', 'Meat Lover Combo', 'Hamburg 200g'),
  M('b-che', 'Cheese Hamberger', 'Hamberger'), M('b-ter', 'Teriyaki Hamberger', 'Hamberger'), M('b-was', 'Wasabi mayo Hamberger', 'Hamberger'),
  M('rib', 'Ribeye Steak', 'Ribeye Steak'),
  M('to-only', 'Hamburg 200g only', 'Takeout'), M('to-oys', 'Hamburg & Oysters', 'Takeout'), M('to-rib', 'Hamburg & Ribeye', 'Takeout'), M('to-sau', 'Hamburg & Sausage', 'Takeout'),
  M('nikomi', 'Nikomi Hamburg 100g KEIKI', 'Braised Hamburg'), M('coke', 'Coke', 'Soft Drink'),
];

test('periods: weeks start on Monday, the last one holds yesterday and is marked current', () => {
  const c = ctx();
  const P = c.mtPeriods('w', 12, TODAY);
  assert.equal(P.list.length, 12); assert.equal(P.y, '2026-12-05');
  assert.equal(P.list[11].from, '2026-11-30'); assert.equal(P.list[11].to, '2026-12-06'); assert.equal(P.list[11].cur, true);
  assert.equal(P.list[10].from, '2026-11-23'); assert.equal(P.list[10].cur, false);
  assert.ok(P.list.every(p => new Date(p.from + 'T00:00:00Z').getUTCDay() === 1), 'every week starts on a Monday');
  const Pm = c.mtPeriods('m', 6, TODAY);
  deq(Pm.list.map(p => p.from), ['2026-07-01', '2026-08-01', '2026-09-01', '2026-10-01', '2026-11-01', '2026-12-01']);
  assert.equal(Pm.list[4].n, 30); assert.equal(Pm.list[5].cur, true);
  const P2 = c.mtPeriods('w', 12, '2026-12-07');   // 月曜日に開くと、先週はそろっている
  assert.equal(P2.list[11].from, '2026-11-30'); assert.equal(P2.list[11].cur, false);
});

test('Totoya: Bowls, (Takeout) merged, 4-tier bowl group with Ume/Take/Matsu/Tokujo types and the miso split', () => {
  const c = ctx();
  const cfg = c.mtCfgFor(STORES[0], TOTOYA_MENU), D = c.mtDishes(cfg, TOTOYA_MENU, c.isVisitTypeCategory);
  const g = D.list[0];
  assert.equal(g.name, '4 段の丼'); assert.equal(g.isGroup, true); assert.equal(g.tname, '段');
  deq(g.types.map(x => x.name), ['Ume', 'Take', 'Matsu', 'Tokujo']);
  deq(g.types[1].items, ['take', 'take-to'], 'Take = Take + Take (Takeout)');
  assert.equal(g.items.length, 8);
  deq(g.sets.map(s => [s.id, s.src, s.types.map(x => x.keys[0]).join(',')]), [['miso', 'upg', 'aosa,today,crab,udon,chazuke']]);
  deq(D.list.slice(1).map(d => d.name), ['Spicy Negitoro Bowl', 'Salmon Bowl', 'Miyabi'], 'spaces are tidied; visit types (FT) and other categories stay out');
  assert.ok(!D.list.some(d => d.items.includes('ft') || d.items.includes('neg50')));
});

test('Marujuu: hamburg (Hamburg 200g + takeout names joined), hamburger (patty and combo modifiers), ribeye steak', () => {
  const c = ctx();
  const cfg = c.mtCfgFor(STORES[1], MARUJUU_MENU), D = c.mtDishes(cfg, MARUJUU_MENU, c.isVisitTypeCategory);
  deq(D.list.map(d => d.name), ['ハンバーグ', 'ハンバーガー', 'リブアイステーキ']);
  const hb = D.list[0], bg = D.list[1], rb = D.list[2];
  deq(hb.types.map(x => x.name), ['Hamburg Only', 'Hamburg Chicken', 'Hamburg Oyster', 'Hamburg Ribeye', 'Hamburg Sausage', 'Meat Lover Combo']);
  deq(hb.types[0].items, ['h-only', 'to-only'], 'Hamburg 200g only (takeout) joins Hamburg Only');
  deq(hb.types[2].items, ['h-oys', 'to-oys']); deq(hb.types[3].items, ['h-rib', 'to-rib']); deq(hb.types[4].items, ['h-sau', 'to-sau']);
  deq(bg.types.map(x => x.name), ['Cheese Hamberger', 'Teriyaki Hamberger', 'Wasabi mayo Hamberger']);
  deq(bg.sets.map(s => [s.name, s.src, s.types.map(x => x.keys[0]).join(','), s.rest]), [['パティ', 'mod', 'single,double', '未選択'], ['コンボ', 'mod', 'combo', 'なし']]);
  deq(rb.items, ['rib']); assert.equal(rb.isGroup, false);
  assert.ok(!D.list.some(d => d.items.includes('nikomi') || d.items.includes('coke')), 'braised hamburg and drinks are not in the starting setup');
});

test('a store without a preset starts empty; saved setups win over the preset', () => {
  LS = { menu_trend_cfg: { 'F04-K': { cfg: { cats: ['Bowls'], merge: false, groups: [], sets: {} }, _at: 5, by: 'x' } } };
  try {
  const c = ctx();
  assert.equal(c.mtDishes(c.mtCfgFor(STORES[2], []), []).list.length, 0);
  const D = c.mtDishes(c.mtCfgFor(STORES[0], TOTOYA_MENU), TOTOYA_MENU, c.isVisitTypeCategory);
  assert.ok(D.list.some(d => d.name === 'Take (Takeout)'), 'merge off keeps takeout items apart');
  assert.ok(!D.list.some(d => d.isGroup));
  assert.equal(D.list.filter(d => d.name === 'Take').length, 1, 'no two dishes with the same name');
  } finally { LS = {}; }
});

/* 合成の 2 週：11/23〜11/29（12/1 の週の前）。来店客 200 人・ネギトロ丼 60 品の例（UI案112 の依頼の例）を 1 週で作る */
function week(c, opts) {
  const o = Object.assign({ missDay: '', closedDay: '' }, opts);
  const items = [], sales = [];
  for (let i = 0; i < 7; i++) {
    const d = c.mnAdd('2026-11-23', i);
    if (d === o.closedDay) { sales.push({ business_date: d, guest_count: 0, net_sales: 0 }); continue; }
    sales.push({ business_date: d, guest_count: d === o.missDay ? 40 : 30, net_sales: 1000 });
    if (d === o.missDay) continue;   // 売上はあるのに出数の行が無い日（取り込みの欠け）
    items.push({ business_date: d, item_guid: 'take', qty: 4 }, { business_date: d, item_guid: 'ume', qty: 6 }, { business_date: d, item_guid: 'salmon', qty: 0 });
  }
  return { items, sales };
}

test('A: items per 100 guests on usable days only; missing day excluded from both sides; closed day is not missing', () => {
  const c = ctx();
  const P = c.mtPeriods('w', 12, TODAY);
  const cfg = c.mtCfgFor(STORES[0], TOTOYA_MENU), D = c.mtDishes(cfg, TOTOYA_MENU, c.isVisitTypeCategory);
  const w = week(c, { missDay: '2026-11-25', closedDay: '2026-11-29' });
  const R = c.mtModel({ P, dishes: D.list, items: w.items, sales: w.sales, first: '2026-11-23' });
  const g4 = R.dishes.find(x => x.d.id === 'g:g4').a, i = 10;
  assert.equal(g4[i].st, 'ok'); assert.equal(g4[i].qty, 50); assert.equal(g4[i].guests, 150, '5 usable days × 30; the missing day (40 guests) is out');
  assert.equal(Math.round(g4[i].v * 10) / 10, 33.3);
  assert.equal(g4[i].partial, true); assert.equal(g4[i].cov, 6, '5 usable + 1 closed of 7');
  assert.equal(R.cov[i].miss, 1); assert.equal(R.cov[i].closed, 1);
  for (let k = 0; k < 10; k++) assert.equal(g4[k].st, 'none', 'weeks before the first data day are "no data", not 0');
  assert.equal(g4[11].st, 'none', 'no rows yet this week');
  const salmon = R.dishes.find(x => x.d.name === 'Salmon Bowl').a[i];
  assert.equal(salmon.st, 'ok'); assert.equal(salmon.v, 0, 'sold nothing on usable days = 0 (drawn as 0)');
  const h = c.mtHeadIdx(g4); assert.equal(h.last, 10); assert.equal(h.prev, -1);
});

test("Moto's example: 200 guests, 60 negitoro bowls → 30 per 100 guests; Take 24 of 60 → 40%", () => {
  const c = ctx();
  const P = c.mtPeriods('w', 12, TODAY);
  const cfg = c.mtCfgFor(STORES[0], TOTOYA_MENU), D = c.mtDishes(cfg, TOTOYA_MENU, c.isVisitTypeCategory);
  const items = [{ business_date: '2026-11-24', item_guid: 'ume', qty: 10 }, { business_date: '2026-11-24', item_guid: 'take', qty: 20 }, { business_date: '2026-11-24', item_guid: 'take-to', qty: 4 },
    { business_date: '2026-11-24', item_guid: 'matsu', qty: 16 }, { business_date: '2026-11-24', item_guid: 'tokujo', qty: 10 }];
  const sales = [{ business_date: '2026-11-24', guest_count: 200, net_sales: 5000 }];
  const R = c.mtModel({ P, dishes: D.list, items, sales, first: '2026-11-01' });
  const g = R.dishes.find(x => x.d.id === 'g:g4');
  assert.equal(g.a[10].v, 30);
  const B = c.mtBFor(g.d, c.mtSetsOf(g.d)[0], P, R.cov, R.maps, {});
  assert.equal(B[10].den, 60); deq(Array.from(B[10].cs), [10, 24, 16, 10]); assert.equal(B[10].cs[1] / B[10].den * 100, 40);
  assert.equal(B[10].low, false);
  const one = c.mtBFor(g.d, c.mtSetsOf(g.d)[0], P, R.cov, R.maps, {});
  assert.equal(one[9].st, 'none');
});

test('B by modifier (Marujuu patty / combo): denominator = burgers with a record; "未選択"/"なし" is the rest; before tracking = not tracked', () => {
  const c = ctx();
  const P = c.mtPeriods('m', 6, TODAY);
  const cfg = c.mtCfgFor(STORES[1], MARUJUU_MENU), D = c.mtDishes(cfg, MARUJUU_MENU, c.isVisitTypeCategory), bg = D.list[1];
  const items = [], sales = [], mods = [];
  for (let i = 1; i <= 30; i++) {
    const d = '2026-11-' + String(i).padStart(2, '0');
    sales.push({ business_date: d, guest_count: 100, net_sales: 3000 });
    items.push({ business_date: d, item_guid: 'b-che', qty: 9 });
    const s = i <= 15 ? 7 : 6, dd = 2, cb = 6;   // 30 日で 9×30＝270・single 195・double 60・combo 180
    mods.push({ business_date: d, item_guid: 'b-che', modifier_name: 'single', qty: s, item_qty: 9 }, { business_date: d, item_guid: 'b-che', modifier_name: 'Double', qty: dd, item_qty: 9 }, { business_date: d, item_guid: 'b-che', modifier_name: 'combo', qty: cb, item_qty: 9 });
  }
  items.push({ business_date: '2026-08-10', item_guid: 'b-che', qty: 5 }); sales.push({ business_date: '2026-08-10', guest_count: 50, net_sales: 1 });
  items.push({ business_date: '2026-08-20', item_guid: 'b-ter', qty: 4 }); sales.push({ business_date: '2026-08-20', guest_count: 40, net_sales: 1 });
  mods.push({ business_date: '2026-08-20', item_guid: 'b-ter', modifier_name: 'double', qty: 1, item_qty: 4 }, { business_date: '2026-08-20', item_guid: 'rib', modifier_name: 'single', qty: 3, item_qty: 3 });
  const R = c.mtModel({ P, dishes: D.list, items, sales, first: '2026-07-01' });
  const sets = c.mtSetsOf(bg);
  deq(sets.map(s => s.id), ['item', 'patty', 'combo']);
  const patty = c.mtBFor(bg, sets[1], P, R.cov, R.maps, { mods: { rows: mods }, modStart: '2026-08-14' });
  const nov = patty[4];
  assert.equal(nov.den, 270); deq(Array.from(nov.cs), [195, 60]); assert.equal(nov.rest, 15, '未選択 = 270 − 195 − 60');
  assert.equal(patty[0].st, 'none'); assert.equal(patty[0].before, true, 'July: before modifiers were recorded');
  assert.equal(patty[1].st, 'ok'); assert.equal(patty[1].den, 4, 'ribeye rows are not burgers'); assert.equal(patty[1].from, '2026-08-14', 'August counts from the first recorded day'); assert.equal(patty[1].partial, true); assert.equal(patty[1].low, true);
  const combo = c.mtBFor(bg, sets[2], P, R.cov, R.maps, { mods: { rows: mods }, modStart: '2026-08-14' })[4];
  deq(Array.from(combo.cs), [180]); assert.equal(combo.rest, 90);
  const gap = c.mtBFor(bg, sets[1], P, R.cov, R.maps, { mods: { rows: [] }, modStart: '2026-08-14' })[4];
  assert.equal(gap.st, 'none'); assert.equal(gap.gap, true, 'burgers sold but no modifier record = no data, not 0');
});

test('B by miso (Totoya upgrade lines): kinds counted only on recorded days, only for bowls in the group', () => {
  const c = ctx();
  const P = c.mtPeriods('w', 12, TODAY);
  const D = c.mtDishes(c.mtCfgFor(STORES[0], TOTOYA_MENU), TOTOYA_MENU, c.isVisitTypeCategory), g = D.list[0];
  const items = [{ business_date: '2026-11-24', item_guid: 'take', qty: 10 }], sales = [{ business_date: '2026-11-24', guest_count: 50, net_sales: 9 }];
  const upg = [{ business_date: '2026-11-24', bowl_guid: 'take', kind: 'aosa', qty: 7 }, { business_date: '2026-11-24', bowl_guid: 'take-to', kind: 'crab', qty: 2 }, { business_date: '2026-11-24', bowl_guid: 'take', kind: 'udon', qty: 2 }, { business_date: '2026-11-24', bowl_guid: 'salmon', kind: 'aosa', qty: 5 }];
  const R = c.mtModel({ P, dishes: D.list, items, sales, first: '2026-11-01' });
  const B = c.mtBFor(g, c.mtSetsOf(g)[1], P, R.cov, R.maps, { upg: { rows: upg }, upgDays: { rows: [{ business_date: '2026-11-24' }] } });
  assert.equal(B[10].den, 11); deq(Array.from(B[10].cs), [7, 0, 2, 2, 0], 'aosa, today, crab, udon, chazuke; the salmon bowl is not in the group');
  assert.equal(B[9].st, 'none', 'no upgrade record that week');
});

test('people range and scoped A from the per-order data (step 2)', () => {
  const c = ctx();
  const P = c.mtPeriods('w', 12, TODAY);
  const D = c.mtDishes(c.mtCfgFor(STORES[0], TOTOYA_MENU), TOTOYA_MENU, c.isVisitTypeCategory), g = D.list[0];
  const seg = { rows: [
    { period: '2026-11-23', meal: 'L', takeout: false, item_guid: null, orders: 40, guests: 100, guests_eff: 100, days: 7 },
    { period: '2026-11-23', meal: 'D', takeout: false, item_guid: null, orders: 50, guests: 150, guests_eff: 150, days: 7 },
    { period: '2026-11-23', meal: 'D', takeout: true, item_guid: null, orders: 20, guests: 10, guests_eff: 20, days: 7 },
    { period: '2026-11-23', meal: 'L', takeout: false, item_guid: 'take', qty: 30 },
    { period: '2026-11-23', meal: 'D', takeout: false, item_guid: 'take', qty: 45 },
    { period: '2026-11-23', meal: 'D', takeout: true, item_guid: 'take-to', qty: 8 },
    { period: '2026-11-30', meal: null, takeout: null, item_guid: null, orders: 0, guests: 0, guests_eff: 0, days: 6 },
  ] };
  const items = [{ business_date: '2026-11-24', item_guid: 'take', qty: 83 }], sales = [{ business_date: '2026-11-24', guest_count: 260, net_sales: 9 }];
  const R = c.mtModel({ P, dishes: D.list, items, sales, first: '2026-11-01', seg, scope: { to: 'in', meal: 'all' } });
  const a = R.dishes[0].a[10];
  assert.equal(R.scopeAll, false); assert.equal(a.qty, 75); assert.equal(a.guests, 250, 'dine-in only, both sides'); assert.equal(a.v, 30);
  const RL = c.mtModel({ P, dishes: D.list, items, sales, first: '2026-11-01', seg, scope: { to: 'all', meal: 'L' } });
  assert.equal(RL.dishes[0].a[10].v, 30);
  const R0 = c.mtModel({ P, dishes: D.list, items, sales, first: '2026-11-01', seg: { nofn: true }, scope: { to: 'in', meal: 'all' } });
  assert.equal(R0.scopeLost, true); assert.equal(R0.dishes[0].a[10].guests, 260, 'without per-order data the screen falls back to all orders and says so');
  const people = { rows: [
    { period: '2026-11-23', meal: 'L', takeout: false, orders: 40, guests: 100, guests_eff: 100, zero_guest_orders: 0, with_orders: 25, upper_people: 30, qty: 30 },
    { period: '2026-11-23', meal: 'D', takeout: true, orders: 20, guests: 10, guests_eff: 20, zero_guest_orders: 10, with_orders: 8, upper_people: 8, qty: 8 },
  ] };
  const pAll = c.mtPeopleFor(P, people, R.segIdx, { to: 'all', meal: 'all' });
  assert.equal(pAll[10].st, 'ok'); assert.equal(pAll[10].nlo, 33); assert.equal(pAll[10].nhi, 38); assert.equal(pAll[10].den, 120); assert.equal(pAll[10].zero, 10);
  assert.equal(pAll[11].st, 'none', 'captured days but no guests yet');
  assert.equal(pAll[9].st, 'none', 'no per-order data that week');
  const pIn = c.mtPeopleFor(P, people, R.segIdx, { to: 'in', meal: 'all' });
  assert.equal(pIn[10].den, 100); assert.equal(pIn[10].lo, 25); assert.equal(pIn[10].hi, 30);
});

test('saved setup is cleaned (ids, sizes, unknown sources) and saving writes only when the store was not changed since opening', async () => {
  const c = ctx();
  const clean = c.mtCfgClean({ cats: ['Bowls', ''], groups: [{ id: "g'1<x>", name: ' A  B ', members: ['Take', 'take'] }, { id: '', name: 'no id' }],
    sets: { 'g:g1': [{ id: "x'y", name: 'M', src: 'mod', types: [{ id: "q'", keys: ['Single', 'single'] }], rest: 'none' }, { src: 'evil', types: [{ keys: ['a'] }] }] } });
  deq(clean.cats, ['Bowls']);
  deq(clean.groups.map(g => [g.id, g.name, g.members.join(',')]), [['g1x', 'A B', 'take']]);
  deq(clean.sets['g:g1'].map(s => [s.id, s.src, s.types[0].id, s.types[0].keys.join(',')]), [['xy', 'mod', 'q', 'single']]);
  // 保存：クラウドの行（_fetchOpRow）と比べて、開いたときの _at と同じときだけ書く
  let cloud = { 'F04-K': { cfg: { cats: ['Bowls'] }, _at: 100, by: 'A' }, F05: { cfg: { cats: ['Hamberger'] }, _at: 7 } }, writes = [];
  const c2 = ctx({
    _opMergeDef: () => ({ merge: (a, b) => Object.assign({}, b || {}, a || {}) }),
    _fetchOpRow: async () => ({ exists: true, value: JSON.parse(JSON.stringify(cloud)), updatedAt: 't' + writes.length }),
    _opCasWrite: async (k, v) => { writes.push([k, v]); cloud = v; return 'ok'; },
    _opWriteBack() { }, plClsWho: () => 'Sato',
  });
  assert.equal(await c2.mtCfgCasSave('F04-K', { cats: ['Bowls', 'A la carte'] }, 99), 'conflict', 'someone saved after this was opened');
  assert.equal(writes.length, 0);
  assert.equal(await c2.mtCfgCasSave('F04-K', { cats: ['Bowls', 'A la carte'] }, 100), 'ok');
  assert.equal(writes.length, 1); assert.equal(writes[0][0], 'menu_trend_cfg');
  deq(Array.from(cloud['F04-K'].cfg.cats), ['Bowls', 'A la carte']); assert.equal(cloud['F04-K'].by, 'Sato'); assert.ok(cloud['F04-K']._at > 100);
  deq(cloud.F05, { cfg: { cats: ['Hamberger'] }, _at: 7 }, 'other stores are kept as they are');
  assert.equal(await c2.mtCfgCasSave('F05', { cats: [] }, 0), 'conflict', 'a store saved before cannot be overwritten from "never saved"');
});

test('the menu-trend key is synced, merged per store with compare-and-write, never freed, and has a readable name', () => {
  assert.match(src, /'q_budgets','fv_config','lunch_challenge','funergy_times','menu_trend_cfg'\]/);
  assert.match(src, /menu_trend_cfg:\s+\{ merge: mergeMapByTime, covers: _coversMapByTime, cas: true \}/);
  assert.match(src, /\n  'menu_trend_cfg',\s+\/\* v1259/);
  assert.match(src, /\['menu_trend_cfg','注文の傾向の料理のまとめ方','Order-mix dish groups'\]/);
  assert.match(src, /\['mix', t\('注文の傾向', 'Order mix'\)\]/);
});

test('the screen renders from cached data without NaN/undefined, with both denominators labelled and missing weeks marked', () => {
  const c = ctx({ curPage: 'menu' });
  const w = week(c, { missDay: '2026-11-25' });
  const items = w.items.concat([{ business_date: '2026-11-17', item_guid: 'take', qty: 5 }]), sales = w.sales.concat([{ business_date: '2026-11-17', guest_count: 20, net_sales: 9 }]);
  const P = c.mtPeriods('w', 12, TODAY), G = 'gK', F = P.from, T = P.y;
  c._mtCache['menu|' + G] = { rows: TOTOYA_MENU, at: 1 };
  c._mtCache['items|' + G + '|' + F + '|' + T] = { rows: items, at: 1 };
  c._mtCache['sales|' + G + '|' + F + '|' + T] = { rows: sales, at: 1 };
  c._mtCache['first|' + G] = { rows: [{ business_date: '2026-06-26' }], at: 1 };
  const J = c.mtJobs(c.mtState());
  J.jobs.forEach(j => { if (!c._mtCache[j.k]) c._mtCache[j.k] = /^(seg|people)\|/.test(j.k) ? { rows: [], err: 'HTTP 404', nofn: true, at: 1 } : { rows: [], at: 1 }; });
  const h = c.mtBodyHtml(c.mtState());
  assert.ok(!/NaN|undefined/.test(h), 'no NaN or undefined in the page');
  assert.match(h, /分母：来店客/); assert.match(h, /分母：4 段の丼の出数/); assert.match(h, /品 \/ 100 人/);
  assert.match(h, /未取得/, 'weeks without data say so');
  assert.match(h, /注文ごとの取り込み（段階 2）がまだ入っていません/);
  assert.match(h, /4 段の丼の中の段の割合/);
  assert.match(h, /料理のまとめ方/);
  assert.ok((h.match(/class="mt-line mt-pc"/g) || []).length >= 1 && (h.match(/class="mt-line mt-sp"/g) || []).length >= 1, 'PC and phone charts are both drawn');
});
