// v1275 Head Chef Dashboard の確かめ用の合成データ。data-hc.mjs の書き出し（today＝実行日）に、締めた月の会計 PL（pl_public）と 6 か月分の目標を足す。
// 名前・金額はすべて作りもの。会計 PL は「売上 × 率」の原価だけ（会議タブの _meetPlKpi が読む形：pl_public[年月][店] = { sales, cogs }）。
//   node tests/e2e-hc/data-hc75.mjs <data-hc.mjs の書き出し> <書き出す先>
// 前の 5 か月の PL の率（今月は PL なし＝途中）：
//   F04-K 31.0 31.5 33.0 34.9 35.2（目標 32.0 → 最後の 2 か月 ✕ が続く）・F02 30.0 30.5 30.0 31.5 32.5（目標 31.0 → 2 か月 △）
//   F01 29.0…29.0（目標 30.0 → ◎）・F04-P 30.0（目標なし）・F04-A 30.5（目標 31.0 → ◎）・F05 31.0（目標 32.0 → ◎）
//   F06（LaLa・開店 9/19）33.5 33.2 34.0（目標 33.0 → △）・Waikiki（F03＋F03-G）は 2 店で 1 つの PL（'F03+F03-G'）30.0
import fs from 'node:fs';
const [IN, OUT] = process.argv.slice(2);
if (!IN || !OUT) { console.error('usage: node data-hc75.mjs <in> <out>'); process.exit(1); }
const D = JSON.parse(fs.readFileSync(IN, 'utf8'));
const HC = D.hc, PLAN = HC.plan;
const addYm = (ym, n) => { let y = +ym.slice(0, 4), m = +ym.slice(5, 7) + n; while (m < 1) { m += 12; y--; } while (m > 12) { m -= 12; y++; } return y + '-' + String(m).padStart(2, '0'); };
const days = ym => new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7), 0)).getUTCDate();
const months = [5, 4, 3, 2, 1].map(i => addYm(HC.ym, -i));   // 前の 5 か月（古い順）
const RATE = {
  'F04-K': [31.0, 31.5, 33.0, 34.9, 35.2], F02: [30.0, 30.5, 30.0, 31.5, 32.5], F01: [29.0, 29.5, 28.8, 29.2, 29.0],
  'F04-P': [30.0, 30.0, 30.0, 30.0, 30.0], 'F04-A': [30.0, 30.2, 30.4, 30.1, 30.5], F05: [31.0, 31.5, 31.2, 30.8, 31.0],
  F06: [null, null, 33.5, 33.2, 34.0], 'F03+F03-G': [30.0, 30.0, 30.0, 30.0, 30.0]
};
const OPEN = { F06: addYm(HC.ym, -3) + '-19' };   // LaLa は 3 か月前の 19 日に開店（その前の月は「開店前」）
const pl = {}, exp = {};
months.forEach((ym, i) => {
  pl[ym] = {};
  for (const [k, rs] of Object.entries(RATE)) {
    if (rs[i] == null) continue;
    const perDay = k === 'F03+F03-G' ? PLAN.F03[0] + PLAN['F03-G'][0] : PLAN[k][0];
    const sales = perDay * days(ym), cogs = Math.round(sales * rs[i]) / 100;
    pl[ym][k] = { sales, cogs };
  }
  exp[ym] = pl[ym];
});
const sets = D.tables.app_settings;
const r = sets.find(x => x.key === 'pl_public');
if (r) r.value = pl; else sets.push({ key: 'pl_public', value: pl, category: 'master' });
// 目標（予実 ＞ KPI設定）：前の 5 か月にも今月と同じ値（data-hc.mjs は今月と前の月だけ）
const st = D.tables.app_state;
const put = (key, value) => { const x = st.find(y => y.key === key); const u = new Date().toISOString(); if (x) { x.value = value; x.updated_at = u; } else st.push({ key, value, updated_at: u }); };
const per = m => (+m.slice(0, 4)) + '.' + (+m.slice(5, 7));
for (const m of months) { const o = {}; for (const sid of Object.keys(PLAN)) if (PLAN[sid][3] != null) o[sid] = { tgt_foodCost: PLAN[sid][3], _ft: { tgt_foodCost: 1 } }; put('kpi_man_' + per(m), o); }
// LaLa の開店日（店舗マスター）
for (const s of D.tables.stores) { const d = s.data || s; if (OPEN[d.id]) d.openDate = OPEN[d.id]; }
HC.v1275 = { months, rate: RATE, pl: exp, open: OPEN };
fs.writeFileSync(OUT, JSON.stringify(D));
console.log('ok', OUT, 'months', months.join(','));
