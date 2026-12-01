// v1246（棚卸しの任意順・キャリア設定）の確かめ用の合成データ。tests/perf/gen-data.mjs の合成データ（today は 2026-12-01）から作る。
// 名前・金額・品目・等級はすべて作りもの（本番のデータは使わない）。
//   node tests/perf/gen-data.mjs /tmp/v1246/base.json 2026-12-01
//   node tests/e2e-v1246/data-v1246.mjs /tmp/v1246/base.json /tmp/v1246/data.json
// ・F02（G3 の Uma Doi の店）：3 つの業者に 9 品目。F01：別の 4 品目（F02 の並びを変えても F01 は変わらないことの確かめ）。
// ・キャリア設定の確かめ用の従業員と、前の制度のグレード履歴（grade_hist）・2026 Q4 の評価表の割り当て（csq4_assign の写し）は
//   tests/e2e-v1246/career-v1246.mjs が模擬サーバーの SQL 側に入れる（ここでは app_state だけ）。
import fs from 'node:fs';
const [IN, OUT] = process.argv.slice(2);
if (!IN || !OUT) { console.error('usage: node data-v1246.mjs <in> <out>'); process.exit(1); }
const D = JSON.parse(fs.readFileSync(IN, 'utf8'));
const put = (key, value, at) => {
  const rows = D.tables.app_state, r = rows.find(x => x.key === key), u = at || '2026-11-20T00:00:00Z';
  if (r) { r.value = value; r.updated_at = u; } else rows.push({ key, value, updated_at: u });
};
const drop = re => { D.tables.app_state = D.tables.app_state.filter(r => !re.test(r.key)); };

// ---- 棚卸し：品目（業者と単価を決めた値に） ----
const ING = [
  // code, name, vendor, price
  [10001, 'Beef chuck', 'Vendor A', 12.5],
  [10002, 'Cheese block', 'Vendor A', 8],
  [10003, 'Pork belly', 'Vendor A', 9.25],
  [10004, 'Eggs (dozen)', 'Vendor B', 4],
  [10005, 'Tofu', 'Vendor B', 2.5],
  [10006, 'Cabbage', 'Vendor B', 1.75],
  [10007, 'Soy sauce', 'Vendor C', 6],
  [10008, 'Mirin', 'Vendor C', 7.5],
  [10009, 'Rice 50lb', 'Vendor C', 40],
  // F01 だけ
  [10011, 'Salmon', 'Vendor A', 15],
  [10012, 'Nori', 'Vendor C', 3],
  [10013, 'Miso', 'Vendor B', 5],
  [10014, 'Sake', 'Vendor C', 11]
];
for (const [code, name, vendor, price] of ING) {
  const r = D.tables.ingredients.find(x => x.code === code);
  const data = Object.assign({}, r ? r.data : {}, { code, name, vendor, price, qty: 0, uc: price, unit: 'ea', cat: '10000', stores: ['F01', 'F02'], spec: '', legacyCode: 'T' + code });
  if (r) r.data = data; else D.tables.ingredients.push({ code, data });
}
put('store_ingredients', { F02: [10001, 10002, 10003, 10004, 10005, 10006, 10007, 10008, 10009], F01: [10011, 10012, 10013, 10014] });
// 今月（2026-12）の棚卸しは、まだ何も入っていない・確定もしていない
drop(/^(inv_count_|inv_top_|inv_order_|inv_price_)(F01|F02)_/);
drop(/^(inv_hist_|spl_inv_hist_)(F01|F02)(_|$)/);

// ---- キャリア設定・Q4 の正式フロー（本人評価 → 担当管理者 → GM か CEO）----
// ・店長（Uma Doi・F02）を GM・CEO が確かめた G3（自分の店の G2 を採点する）。CEO・GM の manager_auth（関数がこれで本部を決める）。
// ・F02 の 2 人を Crew Leader（G2）に：本人評価をする人（g2a）と、期中に G3 に上がる人（g2b）。
const T = D.tables, L = D.login, emp = T.employees;
const sl = emp.find(e => String(e.id) === L.slId);
T.wr_people = (T.wr_people || []).filter(r => String(r.emp_id) !== L.slId);
T.wr_people.push({ emp_id: L.slId, name: sl.name, role: 'staff', grade: 3, stores: [L.slStore], chef: false, confirmed_by: 'e2e', confirmed_at: '2026-11-20T00:00:00Z' });
T.manager_auth = (T.manager_auth || []).filter(r => ![L.ceoId, L.gmId].includes(String(r.emp_id)));
for (const [k, r] of [[L.ceoId, 'ceo'], [L.gmId, 'gm']]) T.manager_auth.push({ id: 'ma-' + k, emp_id: k, role: r, email: k + '@example.invalid', name: emp.find(e => String(e.id) === k).name });
const f02 = emp.filter(e => e.data && e.data.store === 'F02' && String(e.id) !== L.slId && e.data.status !== '退職' && e.data.role === 'crew');
if (f02.length < 2) throw new Error('need two crew in F02');
const pick = (e, title) => { e.data.title = title; e.title = title; return e; };
const a = pick(f02[0], 'Crew Leader'), b = pick(f02[1], 'Crew Leader');
L.g2a = a.name; L.g2aId = String(a.id); L.g2b = b.name; L.g2bId = String(b.id);
// 前の制度のグレード履歴（Q3 以前の記録。キャリア設定で直しても変えない）
put('grade_hist', { [L.g2bId]: { recs: [{ id: 'q3rec', d: '2026-06-30', g: 'G2', from: 'G1', start: false, src: 'promo', by: 'e2e', at: '2026-06-30T00:00:00Z', note: 'Q3 の昇格' }], name: b.name, _at: 1 } });

fs.writeFileSync(OUT, JSON.stringify(D));
console.log('ok', OUT);
