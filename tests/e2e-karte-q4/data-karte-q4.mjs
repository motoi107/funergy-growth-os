// v1239（成長カルテ × 2026 Q4）の確かめ用の合成データ。tests/perf/gen-data.mjs の合成データ（today は 2026 Q4 の日）から作る。
// 名前・金額はすべて作りもの。本番のデータは使わない。
//   node tests/e2e-karte-q4/data-karte-q4.mjs <合成データ> <書き出す先>
// ・出てくる人（ほかの人は 2026-06-30 に退職＝査定の対象から外し、一覧を短くする）：
//   e1 CEO・e2 GM（G6）・e3 AM（G5）・e7 Chef（G4 の役職 → 2026 Q4 は S Chef S2）・e16〜e21 リーダー（G3：境目・最低条件・入力中・非該当）・
//   e32（G2 → 2026 Q4 は S Office S2）・e33（G2 → 2026 Q4 は Prep。役職は G2 のまま＝今の役職では選ばない）・e62（肩書き Prep Specialist → Prep）・e69（ログインの見本のスタッフ）
// ・前の制度（Career Score・420 点満点）の記録：Uma Doi は 2026/09/20（Q3 の評価）、Lea Yano は 2026/10/10（2026 Q4 に前の制度で入った記録）。
// ・新しい Career Score（csq4_*）の評価表・評価は、確かめの中で GM が関数 secure-state に頼んで作る（このファイルでは作らない）。
import fs from 'node:fs';
import vm from 'node:vm';

const [IN, OUT] = process.argv.slice(2);
if (!IN || !OUT) { console.error('usage: node data-karte-q4.mjs <in> <out>'); process.exit(1); }
const D = JSON.parse(fs.readFileSync(IN, 'utf8'));
const src = fs.readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
const i = src.indexOf('\nconst LSS_CATEGORIES = ['), j = src.indexOf('\n];', i);
const ctx = {}; vm.createContext(ctx);
vm.runInContext('var LSS_CATEGORIES = ' + src.slice(i + '\nconst LSS_CATEGORIES = '.length, j + 3), ctx);
const CATS = ctx.LSS_CATEGORIES;

const CAST = new Set(['e1', 'e2', 'e3', 'e7', 'e16', 'e17', 'e18', 'e19', 'e20', 'e21', 'e32', 'e33', 'e62', 'e69']);
for (const e of D.tables.employees) {
  const d = e.data || (e.data = {});
  if (!CAST.has(String(e.id))) { d.status = '退職'; d.resignDate = '2026-06-30'; e.status = '退職'; }
  if (e.id === 'e62') d.title = 'Prep Specialist';
}
const nameOf = id => (D.tables.employees.find(e => e.id === id) || {}).name;
// 前の制度の採点（全部 2 点・決まった数だけ 3 点）
function oldScores(threes) {
  const sc = {}; let k = 0;
  for (const c of CATS) c.items.forEach((_, n) => { sc[c.key + n] = (k++ < threes) ? 3 : 2; });
  return sc;
}
const put = (key, value) => {
  const rows = D.tables.app_state, at = '2026-11-01T00:00:00Z', r = rows.find(x => x.key === key);
  if (r) { r.value = value; r.updated_at = at; } else rows.push({ key, value, updated_at: at });
};
put('lss_emp_' + nameOf('e16'), { evaluator: nameOf('e2'), date: '2026/09/20', scores: oldScores(40), status: '確定', _at: 1 });
put('lss_emp_' + nameOf('e17'), { evaluator: nameOf('e2'), date: '2026/10/10', scores: oldScores(90), status: '確定', _at: 2 });
D.cast = { ceo: 'e1', gm: 'e2', am: 'e3', chef: 'e7', below: 'e16', exact: 'e17', above: 'e18', minNot: 'e19', wip: 'e20', na: 'e21', sOffice: 'e32', prepG2: 'e33', prep: 'e62', crew: 'e69' };
D.names = Object.fromEntries(Object.entries(D.cast).map(([k, id]) => [k, nameOf(id)]));
fs.writeFileSync(OUT, JSON.stringify(D));
console.log('ok', OUT, D.names);
