// v1252（ヒートマップの原価率の行）の確かめ用の合成データ。tests/perf/gen-data.mjs の合成データ（today＝実行日）から作る。名前・金額はすべて作りもの。
//   node tests/e2e-fcw/data-fcw.mjs <合成データ> <書き出す先> <今日（ハワイ）YYYY-MM-DD>
// 今日が 12/4（金）なら、12 月の W1 は 12/1（火）〜12/5（土）で、前日まで＝12/1〜12/3。
//   F02  ：売上 $600＋$700＋$700＝$2,000・確認済みの仕入れ $330＋$200＝$530 → 26.5%（目標 30%）
//   F01  ：売上 $2,000・仕入れ $650 → 32.5%（目標超過）
//   F04-K：売上 $2,000・仕入れ $600 → 30.0%（差 0.0pt・達成）
//   F05  ：売上 $2,000・確認済み $113.20・確認待ち $1,720 → 5.7%（確認待ちは入らない。前の表示なら 30 ÷ 5.66 × 100 ＝ 530）
//   F02 の 11 月：週ごとに売上の違う日（手計算と合わせる）
import fs from 'node:fs';
const [IN, OUT, TODAY] = process.argv.slice(2);
if (!IN || !OUT || !/^\d{4}-\d{2}-\d{2}$/.test(TODAY || '')) { console.error('usage: node data-fcw.mjs <in> <out> <today YYYY-MM-DD>'); process.exit(1); }
const D = JSON.parse(fs.readFileSync(IN, 'utf8'));
const st = D.tables.app_state;
const put = (key, value) => { const r = st.find(x => x.key === key); const u = new Date().toISOString(); if (r) { r.value = value; r.updated_at = u; } else st.push({ key, value, updated_at: u }); };
const get = key => (st.find(x => x.key === key) || {}).value;
const recent = d => /^2026[\/-](11|12)/.test(String(d || ''));
const SIDS = ['F01', 'F02', 'F04-K', 'F05'];
// この確かめの店の 11・12 月の記録は、下で入れるものだけにする（ほかの合成の invoice・買い出し・食材移動が混ざらないように）
for (const k of st.map(r => r.key)) {
  if (/^spl_invoices_/.test(k) || k === 'invoices') { const v = get(k); if (Array.isArray(v)) put(k, v.filter(x => !(x && recent(x.date) && (SIDS.includes(x.storeId) || (x.splitStores || []).some(s => SIDS.includes(s)))))); }
}
for (const sid of SIDS) { const v = get('purchases_' + sid); if (Array.isArray(v)) put('purchases_' + sid, v.filter(p => !recent(p.date))); }
{ const v = get('ingredient_transfers'); if (Array.isArray(v)) put('ingredient_transfers', v.filter(t => !recent(t.date))); }
// 日次実績
const day = (actual) => ({ actual, guests: 50, toastSrc: true });
const days = (from, to, f) => { const o = {}; for (let d = new Date(from + 'T12:00:00Z'); d.toISOString().slice(0, 10) <= to; d.setUTCDate(d.getUTCDate() + 1)) { const iso = d.toISOString().slice(0, 10); o[iso] = day(f(iso)); } return o; };
const yest = (() => { const d = new Date(TODAY + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); })();
const dec = (vals) => { const o = {}; const ks = ['2026-12-01', '2026-12-02', '2026-12-03']; ks.forEach((k, i) => { if (k <= yest) o[k] = day(vals[i]); }); return o; };
for (const sid of SIDS) {
  const da = get('daily_actuals_' + sid) || {};
  for (const k of Object.keys(da)) if (/^2026-1[12]/.test(k)) delete da[k];
  // 11 月：日によって違う売上（週の合計で割る確かめ）
  Object.assign(da, days('2026-11-01', '2026-11-30', iso => 800 + (Number(iso.slice(8)) % 7) * 150));
  Object.assign(da, dec([600, 700, 700]));
  put('daily_actuals_' + sid, da);
}
// ログインのあと Toast の売上（toast_sales）が今月の日次実績に入るので、そちらも同じ値にする
{
  const stores = (D.tables.stores || []).map(r => r.data || r);
  const plan = { '2026-12-01': 600, '2026-12-02': 700, '2026-12-03': 700 };
  for (const sid of SIDS) {
    const s = stores.find(x => x.id === sid); if (!s || !s.toastGuid) continue;
    for (const r of D.tables.toast_sales || []) {
      if (r.restaurant_guid !== s.toastGuid || plan[r.business_date] == null) continue;
      Object.assign(r, { net_sales: plan[r.business_date], lunch_sales: plan[r.business_date] / 2, dinner_sales: plan[r.business_date] / 2, to_lunch_sales: 0, to_dinner_sales: 0 });
    }
  }
}
// 確認済みの仕入れ集計（Invoice取込）。cost はセント
const A = (d, dollars) => ({ id: 'x' + d + dollars, d, cat: 'A', cost: Math.round(dollars * 100), vn: 'Vendor X' });
const C = (d, dollars) => ({ id: 'c' + d + dollars, d, cat: 'C', cost: Math.round(dollars * 100), vn: 'Vendor Y' });
const tot = docs => ({ A: { c: 0, n: docs.filter(x => x.cat === 'A').length, cost: docs.filter(x => x.cat === 'A').reduce((a, x) => a + x.cost, 0), by: {} } });
// 11 月の仕入れは店ごとに違う（F01 は F02 の 2 倍）。混ざらないことを確かめる
const NOV_K = { F01: 2 };
const novDocs = sid => [A('2026-11-02', 900), A('2026-11-05', 610.5), A('2026-11-10', 1500), A('2026-11-18', 1234.56), A('2026-11-24', 2100), A('2026-11-30', 444)].map(x => Object.assign({}, x, { id: x.id + sid, cost: x.cost * (NOV_K[sid] || 1) }));
const decDocs = {
  F02: [A('2026-12-01', 330), A('2026-12-02', 200)],
  F01: [A('2026-12-01', 650)],
  'F04-K': [A('2026-12-02', 600)],
  F05: [A('2026-12-01', 113.2), C('2026-12-02', 1720)]
};
const now = new Date().toISOString();
const month = (ym, f) => { const stores = {}; for (const sid of SIDS) { const docs = f(sid); stores[sid] = { docs, tot: tot(docs) }; } return { v: 1, ym, closed: false, generated_at: now, stores }; };
put('invoice_purchase_2026-11', month('2026-11', novDocs));
put('invoice_purchase_2026-12', month('2026-12', sid => decDocs[sid] || []));
put('invoice_purchase_status', { v: 1, off: false, checked_at: now, months: { '2026-11': { at: now, closed: false }, '2026-12': { at: now, closed: false } } });
// 目標（予実 ＞ KPI設定）：12 月は F01・F02・F04-K が 30%、11 月の F02 は 28%
put('kpi_man_2026.12', { F01: { tgt_foodCost: 30, _ft: { tgt_foodCost: 1 } }, F02: { tgt_foodCost: 30, _ft: { tgt_foodCost: 1 } }, 'F04-K': { tgt_foodCost: 30, _ft: { tgt_foodCost: 1 } } });
put('kpi_man_2026.11', { F02: { tgt_foodCost: 28, _ft: { tgt_foodCost: 1 } } });
fs.writeFileSync(OUT, JSON.stringify(D));
console.log('ok', OUT, 'today', TODAY, 'counted Dec days through', yest);
