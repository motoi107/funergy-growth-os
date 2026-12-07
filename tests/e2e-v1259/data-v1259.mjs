// v1259 の画面の試験の合成データ：gen-data.mjs の合成データに、Totoya（F04-K）と Marujuu（F05）の
// メニュー・日ごとの出数と客数・Marujuu のモディファイヤー・Totoya の味噌汁・注文ごとの取り込み（段階 2）を足す。数は作りもの。
//   node tests/perf/gen-data.mjs /tmp/v1259/e2e/base.json 2026-12-06 && node tests/e2e-v1259/data-v1259.mjs /tmp/v1259/e2e/base.json /tmp/v1259/e2e/data.json 2026-12-06
// 決まり：
//   ・出数と客数は 2026-06-01〜昨日。10/14・10/15 は売上の行だけ（出数の取り込みの欠け＝未取得）、11/27 は休業（売上 0・客 0・出数なし）
//   ・Marujuu のモディファイヤーは 8/14 から、Totoya の味噌汁は 10/16 から（本番と同じ始まり）
//   ・注文ごとの取り込み（toast_order_mix）は 11/2 から。その日の出数と客数は注文から足す（同じ数になる）
import fs from 'node:fs';
const [, , SRC, OUT, TODAY] = process.argv;
const d = JSON.parse(fs.readFileSync(SRC, 'utf8'));
const T = d.tables;
let seed = 1259; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const ri = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const hex = n => Array.from({ length: n }, () => ri(0, 15).toString(16)).join('');
const add = (ymd, n) => { const x = new Date(ymd + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const Y = add(TODAY, -1), START = '2026-06-01', MOD_START = '2026-08-14', UPG_START = '2026-10-16', MIX_START = '2026-11-02';
const MISS = new Set(['2026-10-14', '2026-10-15']), CLOSED = new Set(['2026-11-27']);
const store = id => T.stores.map(s => s.data || s).find(s => s.id === id);
const K = store('F04-K'), M = store('F05');
M.brand = 'Marujuu'; M.name = 'Marujuu (synthetic)';
K.name = 'Totoya Kaimuki (synthetic)';
const GK = K.toastGuid, GM = M.toastGuid;
T.toast_item_sales = T.toast_item_sales.filter(r => r.restaurant_guid !== GK && r.restaurant_guid !== GM);
T.toast_sales = T.toast_sales.filter(r => r.restaurant_guid !== GK && r.restaurant_guid !== GM);
T.toast_menu_items = T.toast_menu_items || [];
let mid = 900000, iid = 9000000;
const menu = (g, rows) => rows.map(([name, category, price]) => { const r = { id: mid++, restaurant_guid: g, guid: 'm-' + hex(8) + '-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), name, category, price, active: true }; T.toast_menu_items.push(r); return r; });
const KM = menu(GK, [
  ['Ume', 'Bowls', 18], ['Ume (Takeout)', 'Bowls', 18], ['Take', 'Bowls', 24], ['Take (Takeout)', 'Bowls', 24], ['Matsu', 'Bowls', 32], ['Matsu (Takeout)', 'Bowls', 32],
  ['Tokujo', 'Bowls', 45], ['Tokujo (Takeout)', 'Bowls', 45], ['Spicy Negitoro Bowl', 'Bowls', 22], ['Salmon  Bowl', 'Bowls', 21],
  ['FT', 'Customers', 0], ['Negitoro 50g', 'A la carte', 9], ['Green Tea', 'Drinks', 3]]);
const MM = menu(GM, [
  ['Hamburg Only', 'Hamburg 200g', 22], ['Hamburg Chicken', 'Hamburg 200g', 27], ['Hamburg Oyster', 'Hamburg 200g', 30], ['Hamburg Ribeye', 'Hamburg 200g', 38], ['Hamburg Sausage', 'Hamburg 200g', 28], ['Meat Lover Combo', 'Hamburg 200g', 45],
  ['Cheese Hamberger', 'Hamberger', 19], ['Teriyaki Hamberger', 'Hamberger', 19], ['Wasabi mayo Hamberger', 'Hamberger', 20], ['Ribeye Steak', 'Ribeye Steak', 42],
  ['Hamburg 200g only', 'Takeout', 22], ['Hamburg & Oysters', 'Takeout', 30], ['Hamburg & Ribeye', 'Takeout', 38], ['Hamburg & Sausage', 'Takeout', 28],
  ['Nikomi Hamburg 100g KEIKI', 'Braised Hamburg', 12], ['Coke', 'Soft Drink', 3]]);
const byName = (L, n) => L.find(r => r.name === n).guid;
/* 来店客 1 人あたりの注文の重み（日がたつと Take が少し増える＝線が動く） */
function kPlan(t) {   // t：0〜1（6/1〜昨日）
  return [['Ume', 0.12], ['Take', 0.08 + 0.06 * t], ['Matsu', 0.07], ['Tokujo', 0.035 - 0.01 * t], ['Spicy Negitoro Bowl', 0.05], ['Salmon  Bowl', 0.04], ['Negitoro 50g', 0.1], ['Green Tea', 0.3]];
}
function mPlan(t) {
  return [['Hamburg Only', 0.12], ['Hamburg Chicken', 0.05], ['Hamburg Oyster', 0.04 + 0.02 * t], ['Hamburg Ribeye', 0.05], ['Hamburg Sausage', 0.035], ['Meat Lover Combo', 0.02],
    ['Cheese Hamberger', 0.09 - 0.02 * t], ['Teriyaki Hamberger', 0.05], ['Wasabi mayo Hamberger', 0.03 + 0.02 * t], ['Ribeye Steak', 0.06], ['Nikomi Hamburg 100g KEIKI', 0.02], ['Coke', 0.25]];
}
const TO = { Ume: 'Ume (Takeout)', Take: 'Take (Takeout)', Matsu: 'Matsu (Takeout)', Tokujo: 'Tokujo (Takeout)', 'Hamburg Only': 'Hamburg 200g only', 'Hamburg Oyster': 'Hamburg & Oysters', 'Hamburg Ribeye': 'Hamburg & Ribeye', 'Hamburg Sausage': 'Hamburg & Sausage' };
const span = (new Date(Y) - new Date(START)) / 864e5;
T.toast_item_modifier_sales = []; T.toast_upgrade_lines = []; T.toast_upgrade_days = []; T.toast_order_mix = []; T.toast_order_mix_days = [];
const burgers = ['Cheese Hamberger', 'Teriyaki Hamberger', 'Wasabi mayo Hamberger'].map(n => byName(MM, n));
const bowls4 = ['Ume', 'Take', 'Matsu', 'Tokujo'].flatMap(n => [byName(KM, n), byName(KM, n + ' (Takeout)')]);
const KINDS = ['aosa', 'today', 'crab', 'udon', 'chazuke'];
let stats = { orders: 0, days: 0 };
for (const [S, L, plan] of [[K, KM, kPlan], [M, MM, mPlan]]) {
  const G = S.toastGuid;
  for (let day = START; day <= Y; day = add(day, 1)) {
    const t = ((new Date(day) - new Date(START)) / 864e5) / span;
    const dow = new Date(day + 'T12:00:00Z').getUTCDay(), wk = dow === 5 || dow === 6 ? 1.3 : 1;
    if (CLOSED.has(day)) {
      T.toast_sales.push({ restaurant_guid: G, business_date: day, net_sales: 0, guest_count: 0, updated_at: new Date().toISOString() });
      if (day >= MIX_START) T.toast_order_mix_days.push({ restaurant_guid: G, business_date: day, orders: 0, guests: 0, hw_version: 'v1259', synced_at: new Date().toISOString() });   // 取り込んだが注文 0 の日
      continue;
    }
    const qty = {}; let guests = 0;
    if (day >= MIX_START) {
      /* 注文を作る → その日の出数と客数は注文から */
      const n = Math.round(ri(55, 75) * wk); let tg = 0, orders = 0;
      for (let o = 0; o < n; o++) {
        const meal = o < n * 0.4 ? 'L' : 'D', takeout = rnd() < 0.15, g = takeout ? (rnd() < 0.5 ? 0 : 1) : ri(1, 4);
        const items = {};
        const people = Math.max(1, g);
        for (let p = 0; p < people; p++) for (const [nm, w] of plan(t)) if (rnd() < w) { const name = takeout && TO[nm] ? TO[nm] : nm; const gid = byName(L, name); items[gid] = (items[gid] || 0) + 1; }
        if (takeout && rnd() < 0.3) { const nm = plan(t)[0][0], gid = byName(L, TO[nm] || nm); items[gid] = (items[gid] || 0) + 1; }   // 1 人で 2 つ持ち帰り
        const arr = Object.keys(items).sort().map(k => ({ g: k, q: items[k] }));
        T.toast_order_mix.push({ restaurant_guid: G, business_date: day, order_key: hex(32), opened_at: day + 'T' + (meal === 'L' ? '21' : '04') + ':00:00Z', meal, takeout, guests: g, items: arr, hw_version: 'v1259', synced_at: new Date().toISOString() });
        for (const x of arr) qty[x.g] = (qty[x.g] || 0) + x.q;
        tg += g; orders++;
      }
      guests = tg;
      T.toast_order_mix_days.push({ restaurant_guid: G, business_date: day, orders, guests: tg, hw_version: 'v1259', synced_at: new Date().toISOString() });
      stats.orders += orders; stats.days++;
    } else {
      guests = Math.round(ri(110, 170) * wk);
      for (const [nm, w] of plan(t)) qty[byName(L, nm)] = Math.round(guests * w * (0.85 + rnd() * 0.3));
      for (const [nm, to] of Object.entries(TO)) { const a = L.find(r => r.name === nm), b = L.find(r => r.name === to); if (a && b && qty[a.guid]) { const k = Math.round(qty[a.guid] * 0.12); qty[b.guid] = k; } }
    }
    T.toast_sales.push({ restaurant_guid: G, business_date: day, net_sales: guests * 31.5, guest_count: guests, updated_at: new Date().toISOString() });
    if (MISS.has(day)) continue;   // 売上はあるのに出数の行が無い
    for (const [g, q] of Object.entries(qty)) if (q > 0) T.toast_item_sales.push({ id: iid++, restaurant_guid: G, business_month: day.slice(0, 7), business_date: day, item_guid: g, item_name: (L.find(r => r.guid === g) || {}).name, qty: q, net_sales: q * 10 });
    if (S === M && day >= MOD_START) for (const b of burgers) {
      const n = qty[b] || 0, dbl = Math.round(n * (0.18 + 0.1 * t)), sgl = Math.max(0, n - dbl - (n > 3 ? 1 : 0)), cmb = Math.round(n * 0.55);
      T.toast_item_modifier_sales.push({ restaurant_guid: G, business_date: day, item_guid: b, modifier_name: 'single', qty: sgl, item_qty: n }, { restaurant_guid: G, business_date: day, item_guid: b, modifier_name: 'double', qty: dbl, item_qty: n }, { restaurant_guid: G, business_date: day, item_guid: b, modifier_name: 'combo', qty: cmb, item_qty: n });
    }
    if (S === K && day >= UPG_START) {
      T.toast_upgrade_days.push({ restaurant_guid: G, business_date: day });
      for (const b of bowls4) { const n = qty[b] || 0; if (!n) continue; const split = [0.55, 0.15, 0.12, 0.1, 0.08]; KINDS.forEach((k, j) => { const q = Math.round(n * split[j]); if (q) T.toast_upgrade_lines.push({ restaurant_guid: G, business_date: day, bowl_guid: b, kind: k, qty: q, counted: true }); }); }
    }
  }
}
fs.writeFileSync(OUT, JSON.stringify(d));
console.log(JSON.stringify({ GK, GM, menu: T.toast_menu_items.length, items: T.toast_item_sales.length, mods: T.toast_item_modifier_sales.length, upg: T.toast_upgrade_lines.length, mix: stats }));
