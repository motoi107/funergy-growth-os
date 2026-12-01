// v1245（UI案107）の確かめ用の合成データ。tests/perf/gen-data.mjs の合成データ（today は 2026-11-30）から作る。名前・金額はすべて作りもの。
//   node tests/e2e-budget27/data-budget27.mjs <合成データ> <書き出す先>
// ・F02（G3 の Uma Doi の店）と F01：2026 年 10〜12 月は今の流れで承認済みの予算（曜日設定）と 2026 Q4 の Qコミット（提出済み・メモあり）。
// ・F02 の 2027-03 には v1245 の前に入れた予算（下書き・提出の印なし）＝「2027 年の既入力を引き継ぐ」の確かめ。
// ・F02 の 2027 Q2 には前の Quarterly で入れた重点項目の下書き（読む側には出さない）。
import fs from 'node:fs';
const [IN, OUT] = process.argv.slice(2);
if (!IN || !OUT) { console.error('usage: node data-budget27.mjs <in> <out>'); process.exit(1); }
const D = JSON.parse(fs.readFileSync(IN, 'utf8'));
const put = (key, value, at) => {
  const rows = D.tables.app_state, r = rows.find(x => x.key === key), u = at || '2026-11-20T00:00:00Z';
  if (r) { r.value = value; r.updated_at = u; } else rows.push({ key, value, updated_at: u });
};
const cell = (g, s) => ({ guests: g, spend: s, orders: 0 });
const tcell = (o, s) => ({ guests: 0, spend: s, orders: o });
const dow = (k) => ({
  lunch: [40, 40, 42, 44, 50, 65, 60].map(g => cell(g + k, 24)),
  dinner: [90, 92, 94, 96, 120, 130, 100].map(g => cell(g + k, 30)),
  takeout: [14, 14, 14, 14, 13, 9, 15].map(o => tcell(o, 25))
});
const approved = (k, ym) => ({ dow: dow(k), status: '承認済み', submittedBy: 'Uma Doi', submittedAt: ym.replace('-', '/') + '/01 09:00', approvedBy: 'Yui Yano', approvedAt: ym.replace('-', '/') + '/02 10:00',
  rationale: { basis: '前年同月 ×103%（' + ym + '）', focus: 'イベントなし（' + ym + '）', by: 'Uma Doi', at: ym.replace('-', '/') + '/01 09:00' }, _ts: 1764000000000 });
for (const [sid, k] of [['F02', 0], ['F01', 10]]) {
  const months = { '2026-10': approved(k, '2026-10'), '2026-11': approved(k + 1, '2026-11'), '2026-12': approved(k + 2, '2026-12') };
  if (sid === 'F02') months['2027-03'] = { dow: dow(30), status: '下書き', _ts: 1764100000000 };   // v1245 の前に入れた 2027 年の予算（提出の印なし）
  put('spl_budgets_v2_' + sid, [{ storeId: sid, period: '2026.12', status: '承認済み', actual: 0, segments: null, bases: [], dow: dow(k + 5),
    submittedBy: 'Uma Doi', submittedAt: '2026/12/01 09:00', approvedBy: 'Yui Yano', approvedAt: '2026/12/02 10:00', _statusYm: '2026-12', months, _ts: 1764100000000 }]);
}
const qb = {
  F02_2026Q4: { status: 'committed', focusItems: ['repeat', 'ppa', 'staff'], basis: '常連カードの声かけを全員で', focus: 'ディナーのセット提案', by: 'Uma Doi', savedAt: '2026/10/01 09:00',
    committedAt: '2026/10/01 09:00', committedBy: 'Uma Doi', focusNotes: { staff: [{ ym: '2026-11', text: '新人 2 人の OJT を週 2 回', by: 'Uma Doi', at: '2026/11/10 10:00' }] }, _at: 1764000000000 },
  F01_2026Q4: { status: 'committed', focusItems: ['lunch'], basis: 'ランチの回転', focus: '', by: 'Yui Yano', savedAt: '2026/10/01 09:00', committedAt: '2026/10/01 09:00', committedBy: 'Yui Yano', _at: 1764000000000 },
  F02_2027Q2: { status: 'draft', focusItems: ['lunch'], basis: '前の Quarterly で入れた下書き', focus: '', by: 'Uma Doi', savedAt: '2026/11/15 09:00', _at: 1764100000000 }
};
put('q_budgets', qb);
// 予算の承認依頼の残り（ほかの店・ほかの月）。この店・2027 年のものは無い
const ap = D.tables.app_state.find(r => r.key === 'approvals');
if (ap && Array.isArray(ap.value)) ap.value = ap.value.slice(0, 300);
fs.writeFileSync(OUT, JSON.stringify(D));
console.log('ok', OUT);
