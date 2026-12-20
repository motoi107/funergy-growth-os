// v1273 Head Chef Dashboard の確かめ用の合成データ。tests/perf/gen-data.mjs の合成データ（today＝実行日）から作る。名前・金額はすべて作りもの。
//   node tests/e2e-hc/data-hc.mjs <合成データ> <書き出す先> <今日（ハワイ）YYYY-MM-DD>
// 今月は 1 日〜前日、前の月は全部の日。店ごとに毎日同じ売上と仕入れ（どの日が「前日」でも率が同じ）。
//   F04-K（Totoya Kaimuki）：$1,000 × 33.6%・目標 32.0 → +1.6pt（前の月 32.0%）
//   F02（Tenkichi）：$2,000 × 31.8%・目標 31.0 → +0.8pt
//   F01（ToriTon）：$1,500 × 29.6%・目標 30.0 → −0.4pt
//   F04-P：目標なし（目標未設定）・F03-G：売上 0（毎日 $0）・ほかの店は目標どおり前後
// 前の月間行動計画（読むだけの確かめ）：2026-08 のロック済みの計画と行動（作りもの）。
import fs from 'node:fs';
const [IN, OUT, TODAY] = process.argv.slice(2);
if (!IN || !OUT || !/^\d{4}-\d{2}-(0[3-9]|[12]\d|3[01])$/.test(TODAY || '')) { console.error('usage: node data-hc.mjs <in> <out> <today YYYY-MM-DD, the 3rd or later>'); process.exit(1); }
const D = JSON.parse(fs.readFileSync(IN, 'utf8'));
const st = D.tables.app_state;
const put = (key, value) => { const r = st.find(x => x.key === key); const u = new Date().toISOString(); if (r) { r.value = value; r.updated_at = u; } else st.push({ key, value, updated_at: u }); };
const get = key => (st.find(x => x.key === key) || {}).value;
const pad = n => String(n).padStart(2, '0');
const ym = TODAY.slice(0, 7);
const prevYm = (() => { const y = +ym.slice(0, 4), m = +ym.slice(5, 7); return m === 1 ? (y - 1) + '-12' : y + '-' + pad(m - 1); })();
const daysOf = (m, until) => { const o = []; const n = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).getUTCDate(); for (let d = 1; d <= n; d++) { const iso = m + '-' + pad(d); if (!until || iso < until) o.push(iso); } return o; };
const CUR = daysOf(ym, TODAY), PREV = daysOf(prevYm);
// 店：[売上/日, 今月の仕入れ/日, 前の月の仕入れ/日, 目標]
const PLAN = {
  'F04-K': [1000, 336, 320, 32.0], F02: [2000, 636, 620, 31.0], F01: [1500, 444, 453, 30.0],
  F03: [1200, 360, 366, 30.0], 'F04-P': [900, 270, 279, null], 'F04-A': [800, 256, 248, 31.0], F05: [1100, 352, 341, 32.0], F06: [700, 238, 231, 33.0], 'F03-G': [0, 0, 0, 30.0]
};
const NAMES = { F01: 'ToriTon', F02: 'Tenkichi', 'F04-K': 'Totoya Kaimuki' };
for (const s of D.tables.stores || []) { const d = s.data || s; if (NAMES[d.id]) d.name = NAMES[d.id]; }
{ const v = get('stores'); if (Array.isArray(v)) v.forEach(s => { if (s && NAMES[s.id]) s.name = NAMES[s.id]; }); }
const SIDS = Object.keys(PLAN);
const recent = d => String(d || '').slice(0, 7) === ym || String(d || '').slice(0, 7) === prevYm;
// この確かめの店の 2 か月分の記録は、下で入れるものだけ（合成の invoice・買い出し・食材移動が混ざらないように）
for (const k of st.map(r => r.key)) {
  if (/^spl_invoices_/.test(k) || k === 'invoices') { const v = get(k); if (Array.isArray(v)) put(k, v.filter(x => !(x && recent(x.date) && (SIDS.includes(x.storeId) || (x.splitStores || []).some(s => SIDS.includes(s)))))); }
}
for (const sid of SIDS) { const v = get('purchases_' + sid); if (Array.isArray(v)) put('purchases_' + sid, v.filter(p => !recent(p.date))); }
{ const v = get('ingredient_transfers'); if (Array.isArray(v)) put('ingredient_transfers', v.filter(t => !recent(t.date))); }
for (const k of st.map(r => r.key)) if (/^fc_monthly_/.test(k) && (k.endsWith(ym) || k.endsWith(prevYm))) put(k, {});
// 日次実績（売上 0 の店は毎日 $0 を入れた記録。記録の無い営業日は「売上が未入力の営業日」になり、その店を外す・v1273 の Codex 2026-12-20 #2）
for (const sid of SIDS) {
  const da = get('daily_actuals_' + sid) || {};
  for (const k of Object.keys(da)) if (recent(k)) delete da[k];
  for (const d of PREV.concat(CUR)) da[d] = { actual: PLAN[sid][0], guests: PLAN[sid][0] > 0 ? 50 : 0, toastSrc: true };
  put('daily_actuals_' + sid, da);
}
// ログインのあと Toast の売上（toast_sales）が今月の日次実績に入るので、そちらも同じ値にする
{
  const stores = (D.tables.stores || []).map(r => r.data || r);
  for (const sid of SIDS) {
    const s = stores.find(x => x.id === sid); if (!s || !s.toastGuid) continue;
    for (const r of D.tables.toast_sales || []) {
      if (r.restaurant_guid !== s.toastGuid || !recent(r.business_date)) continue;
      const v = PLAN[sid][0];
      Object.assign(r, { net_sales: v, lunch_sales: v / 2, dinner_sales: v / 2, to_lunch_sales: 0, to_dinner_sales: 0 });
    }
  }
}
// 確認済みの仕入れの集計（Invoice取込）。cost はセント
const A = (sid, d, dollars) => ({ id: 'hc-' + sid + '-' + d, d, cat: 'A', cost: Math.round(dollars * 100), vn: 'Vendor X' });
const tot = docs => ({ A: { c: 0, n: docs.length, cost: docs.reduce((a, x) => a + x.cost, 0), by: {} } });
const now = new Date().toISOString();
const month = (m, days, col) => { const stores = {}; for (const sid of SIDS) { const docs = PLAN[sid][col] > 0 ? days.map(d => A(sid, d, PLAN[sid][col])) : []; stores[sid] = { docs, tot: tot(docs) }; } return { v: 1, ym: m, closed: false, generated_at: now, stores }; };
put('invoice_purchase_' + ym, month(ym, CUR, 1));
put('invoice_purchase_' + prevYm, month(prevYm, PREV, 2));
put('invoice_purchase_status', { v: 1, off: false, checked_at: now, months: { [ym]: { at: now, closed: false }, [prevYm]: { at: now, closed: false } } });
// 目標（予実 ＞ KPI設定）。今月だけに入れる（前の月は前の月の値を引き継ぐので、前の月にも同じ値）
const per = m => (+m.slice(0, 4)) + '.' + (+m.slice(5, 7));
for (const m of [ym, prevYm]) { const o = {}; for (const sid of SIDS) if (PLAN[sid][3] != null) o[sid] = { tgt_foodCost: PLAN[sid][3], _ft: { tgt_foodCost: 1 } }; put('kpi_man_' + per(m), o); }
// 前の月間行動計画（2026-08・ロック済み）
put('cc_plans', { '2026-08': { ym: '2026-08', status: 'ロック', focus: ['盛り付けの前に量る', '仕込み量を曜日で変える', ''], submittedBy: 'Chef Fictional', submittedAt: '2026/08/03', approvedBy: 'GM Fictional', approvedAt: '2026/08/04', lockedBy: 'GM Fictional', lockedAt: '2026/09/01', review: { done: '計量台を置いた', reason: '週末の仕込みが多い', next: '週末の量を見直す' } } });
put('cc_actions', [{ id: 'cca-hc-1', ym: '2026-08', cat: 'recipe', what: '刺身の基準量を掲示', storeId: 'F04-K', status: '完了', result: '掲示した' }, { id: 'cca-hc-2', ym: '2026-08', cat: 'purchase', what: '海老の発注を週 2 回に', storeId: 'F02', status: '未着手' }]);
// Head Chef の役職（中間レビューの担当にできる人）
for (const e of D.tables.employees || []) { if (e.role === 'chef') { e.data.title = 'Head Chef'; } }
const pick = role => (D.tables.employees.find(e => e.role === role) || {});
D.login.am = pick('am').name; D.login.amId = pick('am').id; D.login.chef = pick('chef').name; D.login.chefId = pick('chef').id;
const g4 = D.tables.employees.find(e => e.role === 'g4'); D.login.g4 = g4.name; D.login.g4Id = g4.id; D.login.g4Store = g4.data.store;
D.hc = { ym, prevYm, plan: PLAN, curDays: CUR.length };
fs.writeFileSync(OUT, JSON.stringify(D));
console.log('ok', OUT, 'today', TODAY, 'month', ym, 'days counted', CUR.length);
