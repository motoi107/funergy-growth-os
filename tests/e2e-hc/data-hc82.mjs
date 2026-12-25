// v1282 Head Chef Dashboard の確かめ用の合成データ。data-hc75.mjs の書き出しに、良し悪しの線（目標 +1.5pt）の両側の店と、仕入れ先ごとの仕入れを足す。
// 名前・金額はすべて作りもの。
//   node tests/e2e-hc/data-hc82.mjs <data-hc75.mjs の書き出し> <書き出す先> <今日（ハワイ）YYYY-MM-DD>
// 今月（前日まで）の率：F04-K 34.8（目標 32.0・+2.8 高い）・F04-A 32.5（31.0・+1.5 ちょうど＝高い）・F02 32.4（31.0・+1.4 少し高い）・F05 32.0（32.0。確認待ちの請求書を入れると 34 台＝高い → 集計中）
//   F01 29.6（30.0・目標内）・F03 30.0（30.0・目標内）・F04-P 30.0（目標なし）・F06 は売上の入っていない営業日が 1 日（実績待ち）・F03-G は売上 $0（実績待ち）
import fs from 'node:fs';
const [IN, OUT, TODAY] = process.argv.slice(2);
if (!IN || !OUT || !/^\d{4}-\d{2}-(0[3-9]|[12]\d|3[01])$/.test(TODAY || '')) { console.error('usage: node data-hc82.mjs <in> <out> <today>'); process.exit(1); }
const D = JSON.parse(fs.readFileSync(IN, 'utf8')), H = D.hc, st = D.tables.app_state, ym = H.ym, py = H.prevYm;
const row = k => st.find(x => x.key === k), v0 = k => { const r = row(k); return r && (typeof r.value === 'string' ? JSON.parse(r.value) : r.value); };
const PER = { 'F04-K': [348, 320], 'F04-A': [260, 248], F02: [648, 620], F05: [352, 341] };   // 1 日の仕入れ [今月, 前の月]
const SHARE = { cur: { 'Fish Fictional Co.': 0.5, 'Veg Fictional LLC': 0.3, 'Dry Goods Fictional': 0.2 }, prev: { 'Fish Fictional Co.': 0.42, 'Veg Fictional LLC': 0.33, 'Dry Goods Fictional': 0.25 } };
const month = (m, i) => {
  const r = row('invoice_purchase_' + m), v = v0('invoice_purchase_' + m), sh = i ? SHARE.prev : SHARE.cur;
  for (const [sid, s] of Object.entries(v.stores)) {
    const days = s.docs.map(x => x.d), docs = [];
    for (const d of days) { const c = Math.round((PER[sid] ? PER[sid][i] : H.plan[sid][i ? 2 : 1]) * 100); let left = c; const ks = Object.keys(sh); ks.forEach((n, j) => { const c1 = j === ks.length - 1 ? left : Math.round(c * sh[n]); left -= c1; docs.push({ id: 'hc82-' + sid + '-' + d + '-' + j, d, cat: 'A', cost: c1, vn: n }); }); }
    if (sid === 'F04-K' && !i) docs.push({ id: 'hc82-wait', d: days[days.length - 1], cat: 'C', cost: 25000, vn: 'Fish Fictional Co.' });   // 確認待ち（入れない）
    if (sid === 'F05' && !i) docs.push({ id: 'hc82-wait5', d: days[2], cat: 'C', cost: Math.round(days.length * 1100 * 0.023) * 100, vn: 'Fish Fictional Co.' }, { id: 'hc82-wait6', d: days[1], cat: 'C', cost: null, vn: 'Veg Fictional LLC' });
    s.docs = docs; const A = docs.filter(x => x.cat === 'A'); s.tot = { A: { c: 0, n: A.length, cost: A.reduce((a, x) => a + x.cost, 0), by: {} } };
  }
  r.value = v;
};
month(ym, 0); month(py, 1);
// F06（LaLa）：3 日の売上がまだ（今月）
const miss = ym + '-02', da = v0('daily_actuals_F06'); delete da[miss]; row('daily_actuals_F06').value = da;
const s6 = (D.tables.stores || []).map(r => r.data || r).find(x => x.id === 'F06');
if (s6 && s6.toastGuid) D.tables.toast_sales = (D.tables.toast_sales || []).filter(r => !(r.restaurant_guid === s6.toastGuid && r.business_date === miss));
H.v1282 = { per: PER, miss, share: SHARE };
fs.writeFileSync(OUT, JSON.stringify(D));
console.log('ok', OUT);
