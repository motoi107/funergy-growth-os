// v1256：会議の Google の口コミの試験用に、tests/perf/gen-data.mjs の合成データへ足す（本番のデータは使わない）。
//   node tests/e2e-gkpi/data-gkpi.mjs <gen-data の出力> <出力>
// 足すもの：
//   ・KPI設定（kpi_man_2026.11）：F01 の Google の目標 4.4・F06 は Google を使わない（off）
//   ・会議の表の手入力（meeting_kgi_edits）：F01 の Google の 10 月 4.3・11 月 4.1（11 月は自動の値が勝つことを確かめる）
// Google の答え（関数 google-reviews）は試験の中で page.route が返す。
import fs from 'node:fs';
const [src, out] = process.argv.slice(2);
if (!src || !out) { console.error('usage: node tests/e2e-gkpi/data-gkpi.mjs <in> <out>'); process.exit(2); }
const d = JSON.parse(fs.readFileSync(src, 'utf8'));
const rows = d.tables.app_state;
const now = new Date().toISOString();
const put = (key, value) => { const i = rows.findIndex(r => r.key === key); const r = { key, value, updated_at: now }; if (i >= 0) rows[i] = r; else rows.push(r); };
const man = (rows.find(r => r.key === 'kpi_man_2026.11') || {}).value || {};
man.F01 = Object.assign({}, man.F01, { tgt_reviewScore: 4.4 });
man.F06 = Object.assign({}, man.F06, { off_reviewScore: true });
put('kpi_man_2026.11', man);
const ed = (rows.find(r => r.key === 'meeting_kgi_edits') || {}).value || {};
ed.F01 = Object.assign({}, ed.F01, { google: Object.assign({}, (ed.F01 || {}).google, { a10: 4.3, a11: 4.1 }) });
put('meeting_kgi_edits', ed);
fs.writeFileSync(out, JSON.stringify(d));
console.log('ok', out);
