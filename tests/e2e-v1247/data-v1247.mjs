// v1247（PR #250 のルーティンのレビューの直し）の確かめ用の合成データ。v1246 の合成データ（tests/e2e-v1246/data-v1246.mjs の出力）に足す。
// 名前・等級・日付はすべて作りもの（本番のデータは使わない）。
//   node tests/perf/gen-data.mjs /tmp/v1247/base.json 2026-12-01
//   node tests/e2e-v1246/data-v1246.mjs /tmp/v1247/base.json /tmp/v1247/d1246.json
//   node tests/e2e-v1247/data-v1247.mjs /tmp/v1247/d1246.json /tmp/v1247/data.json
// F02 の crew を役に（v1246 の g2a・g2b は使わない）：
//  ・pq・pq2：肩書 Kitchen Leader（G3）。グレード履歴に Q3 の G2 と、Q4 の 2026-11-14 に特例で G3（理由つき）。まだ写していない（P2-2）
//  ・em・em2：Crew Leader（G2）。従業員マスターで G3 の肩書にする（P2-3）
//  ・pr1：Crew（G1）・pr2：Crew Leader（G2）＝昇格申請の承認（P2-3）。st：Crew Leader（G2）＝Leader 昇格（P2-3）
import fs from 'node:fs';
const [IN, OUT] = process.argv.slice(2);
if (!IN || !OUT) { console.error('usage: node data-v1247.mjs <in> <out>'); process.exit(1); }
const D = JSON.parse(fs.readFileSync(IN, 'utf8'));
const T = D.tables, L = D.login, emp = T.employees;
const get = key => { const r = T.app_state.find(x => x.key === key); return r ? r.value : undefined; };
const put = (key, value, at) => {
  const rows = T.app_state, r = rows.find(x => x.key === key), u = at || '2026-11-20T00:00:00Z';
  if (r) { r.value = value; r.updated_at = u; } else rows.push({ key, value, updated_at: u });
};
const f02 = emp.filter(e => e.data && e.data.store === 'F02' && String(e.id) !== L.slId && e.data.status !== '退職' && e.data.role === 'crew'
  && ![L.g2aId, L.g2bId].includes(String(e.id)));
if (f02.length < 8) throw new Error('need eight more crew in F02 (have ' + f02.length + ')');
const set = (e, title, role) => { e.data.title = title; e.title = title; if (role) { e.data.role = role; e.role = role; } return e; };
const R = {};
R.pq = set(f02[0], 'Kitchen Leader', 'sl'); R.pq2 = set(f02[1], 'Kitchen Leader', 'sl');
R.em = set(f02[2], 'Crew Leader'); R.em2 = set(f02[3], 'Crew Leader');
R.pr1 = set(f02[4], 'Crew'); R.pr2 = set(f02[5], 'Crew Leader');
R.st = set(f02[6], 'Crew Leader');
for (const [k, e] of Object.entries(R)) { L[k] = e.name; L[k + 'Id'] = String(e.id); }
// グレード履歴（前の制度の記録と、Q4 に特例で付けた記録）
const gh = Object.assign({}, get('grade_hist') || {});
for (const k of ['pq', 'pq2']) {
  const e = R[k];
  gh[String(e.id)] = { name: e.name, _at: 1, recs: [
    { id: k + '-q3', d: '2026-06-30', g: 'G2', from: 'G1', start: false, src: 'promo', by: 'e2e', at: '2026-06-30T00:00:00Z', note: 'Q3 の昇格' },
    { id: k + '-q4', d: '2026-11-14', g: 'G3', from: 'G2', start: false, src: 'title', by: 'e2e GM', at: '2026-11-14T20:00:00Z', note: '', mode: 'special', reason: '店長代行のため', spBy: 'e2e GM', spAt: '2026-11-14T20:00:00Z' }] };
}
put('grade_hist', gh);
// 昇格申請（申請中）と育成ステージ 5 は、e2e の中で GM のログインのあとにアプリの関数（addLssRequest・setDevData＝ふつうに申請・育成を記録したときと同じ保存）で入れる
fs.writeFileSync(OUT, JSON.stringify(D));
console.log('ok', OUT, JSON.stringify(Object.fromEntries(Object.keys(R).map(k => [k, L[k]]))));
