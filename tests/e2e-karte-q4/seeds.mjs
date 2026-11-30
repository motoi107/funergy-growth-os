// v1239：確かめの評価（新しい Career Score・2026 Q4）の明細。本物の計算（careerscore/q4-core.mjs）で、それぞれの場合の総合点になることを確かめてから使う。
// 合成データだけ（項目はマスター careerscore/cs-q4-v1.json の ID）。
import fs from 'node:fs';
import { csq4Score, csq4Prep } from '../../careerscore/q4-core.mjs';
const M = JSON.parse(fs.readFileSync(new URL('../../careerscore/cs-q4-v1.json', import.meta.url), 'utf8'));
function build(sys, threes, extra) {
  const S = M.systems[sys], e = {};
  const cats = Array.isArray(S.categories) ? S.categories.map(c => c.key) : [...new Set(S.items.map(i => i.cat))];   // Prep は項目のカテゴリーから
  for (const ck of cats) S.items.filter(i => i.cat === ck).forEach((it, n) => { e[it.id] = { status: 'SCORED', score: n < ((threes || {})[ck] || 0) ? 3 : 2 }; });
  if (extra) extra(e, S);
  return e;
}
const G = 'Kitchen中心';
export const SEEDS = {
  // G3 の基準点 75 の境目：丸める前 74.976…（表示 75.0）／ちょうど 75／75.05…
  below: { system: 'G', grade: 'G3', type: G, entries: build('G', { PHILO: 5, BASIC: 6, SERVICE: 6, KITCHEN: 0, MARKETING: 1, MGMT: 10, NUMBERS: 11, DEVELOP: 1 }),
    feedback: { good: '段取りが良い（合成）', improve: '在庫の確認（合成）', next: '発注の見直し（合成）' } },
  exact: { system: 'G', grade: 'G3', type: G, entries: build('G', { KITCHEN: 16, NUMBERS: 3 }) },
  above: { system: 'G', grade: 'G3', type: G, entries: build('G', { PHILO: 1, BASIC: 5, SERVICE: 3, KITCHEN: 2, MARKETING: 7, MGMT: 16, NUMBERS: 6, DEVELOP: 3 }) },
  // 総合点は基準点以上・最低条件（基本業務の平均 2 以上）は未達
  minNot: { system: 'G', grade: 'G3', type: G, entries: build('G', { KITCHEN: 20 }, (e, S) => { S.items.filter(i => i.cat === 'BASIC').slice(0, 3).forEach(i => { e[i.id] = { status: 'SCORED', score: 1 }; }); }) },
  // 入力中（未評価が 5 項目）＝確定しない
  wip: { system: 'G', grade: 'G3', type: G, entries: build('G', { KITCHEN: 10 }, (e, S) => { S.items.filter(i => i.cat === 'MGMT').slice(0, 5).forEach(i => { delete e[i.id]; }); }), keepDraft: true },
  // マーケティングが全部「完全非該当（役割に無い）」＝対象配点から外す／未担当 2 項目（0 点で数える）
  na: { system: 'G', grade: 'G3', type: G, entries: build('G', { KITCHEN: 12 }, (e, S) => {
    S.items.filter(i => i.cat === 'MARKETING').forEach(i => { e[i.id] = { status: 'NOT_APPLICABLE', naReasonType: 'ROLE_NOT_APPLICABLE', naReason: 'この店にマーケティングの役割が無い（合成）' }; });
    S.items.filter(i => i.cat === 'SERVICE').slice(0, 2).forEach(i => { e[i.id] = { status: 'UNASSIGNED', score: 0, unassignedReason: '任されていない（合成）' }; }); }) },
  // S Chef S2・S Office（経理）S2
  chef: { system: 'S_CHEF', grade: 'S2', type: null, entries: build('S_CHEF', { PHILO: 4, TECH: 2, HYGIENE: 1 }) },
  sOffice: { system: 'S_OFFICE', grade: 'S2', type: null, entries: build('S_OFFICE', { PHILO: 3, TECH: 4 }) },
  // Prep（行動確認 11 項目・品質の確認 Q1〜Q3）。e62 は評価表だけ（評価なし）
  prepG2: { system: 'PREP', grade: null, type: null, entries: build('PREP', {}), prep: { quality: { Q1: 'clear', Q2: 'clear', Q3: 'clear' } } },
  prep: { system: 'PREP', grade: null, type: null, assignOnly: true },
};
export function check() {
  const out = {};
  for (const [k, s] of Object.entries(SEEDS)) {
    if (s.assignOnly) { out[k] = 'assign only'; continue; }
    const r = s.system === 'PREP' ? csq4Prep(M, { entries: s.entries, quality: s.prep.quality }) : csq4Score(M, { system: s.system, grade: s.grade, type: s.type, entries: s.entries });
    out[k] = s.system === 'PREP' ? { state: r.state, score: r.score && r.score.display } : { state: r.state, exact: r.total && r.total.exact, display: r.total && r.total.display, base: r.base, baseMet: r.baseMet, min: r.minimum.overall, target: r.targetWeight, errs: Object.keys(r.entryErrors).length };
  }
  return out;
}
if (process.argv[1] && process.argv[1].endsWith('seeds.mjs')) console.log(JSON.stringify(check(), null, 1));
