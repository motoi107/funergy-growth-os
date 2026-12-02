// v1248（Career Score のタブの対象区分・経理出力・本部勤怠の保存）の確かめ用の合成データ。v1247 の合成データに足す。
// 名前・金額・時刻・等級はすべて作りもの（本番のデータは使わない）。
//   node tests/perf/gen-data.mjs /tmp/v1248/base.json 2026-12-01
//   node tests/e2e-v1246/data-v1246.mjs /tmp/v1248/base.json /tmp/v1248/d1246.json
//   node tests/e2e-v1247/data-v1247.mjs /tmp/v1248/d1246.json /tmp/v1248/d1247.json
//   node tests/e2e-v1248/data-v1248.mjs /tmp/v1248/d1247.json /tmp/v1248/data.json
// 入れるもの（2026 年 11 月・ハワイ時間）：
//  ・本部勤怠（office_attend_<名前>）：経理 A（本部・店舗の兼務）＝11/14・11/15（承認）・11/16（記録済・18:00 退勤）・11/17（退勤なし）／
//    経理 B（本部だけ）＝11/03・11/04・11/05・11/20（記録済）／事務Crew＝11/10。
//  ・兼務：経理 A の F02 の Toast の勤務（11/16 19:00〜21:00）。
//  ・シフトリーダー：F04-K の G1 の 11/03 ディナー・11/16 ランチ（Toast の Job）・F04-A の G2 の 11/09（対象外）・F04-P の G1 の 11/03（手入力）。
//  ・店舗勤怠の打刻欠け：F02 の 11/20 に退勤の打刻が無い勤務（openShifts）。
//  ・Career Score の区分（キャリア設定）は e2e の中で GM が関数（cs_set_save）で入れる（キャリア設定の画面と同じ保存）。
import fs from 'node:fs';
const [IN, OUT] = process.argv.slice(2);
if (!IN || !OUT) { console.error('usage: node data-v1248.mjs <in> <out>'); process.exit(1); }
const D = JSON.parse(fs.readFileSync(IN, 'utf8'));
const T = D.tables, L = D.login, E = T.employees;
const put = (key, value, at) => {
  const rows = T.app_state, r = rows.find(x => x.key === key), u = at || '2026-11-20T00:00:00Z';
  if (r) { r.value = value; r.updated_at = u; } else rows.push({ key, value, updated_at: u });
};
const byRole = (role, store) => E.filter(e => e.data && e.data.role === role && e.data.status !== '退職' && (!store || e.data.store === store));
const guid = {}; T.stores.forEach(s => { const g = (s.data || {}).toastGuid; if (g) guid[s.id] = g; });
const row = (sid, d) => T.tip_labor.find(r => r.restaurant_guid === guid[sid] && r.business_date === d);
const z = (d, hm, add) => { const [h, m] = hm.split(':').map(Number); const t = Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10), h + 10, m) + (add || 0); return new Date(t).toISOString(); };   // ハワイ（UTC−10）→ UTC

// ---- 本部の人 ----
const of = byRole('office'), oc = byRole('office_crew');
if (of.length < 2 || !oc.length) throw new Error('need two office and one office crew');
const A = of[0], B = of[1], C = oc[0];
L.ofA = A.name; L.ofAId = String(A.id); L.ofB = B.name; L.ofBId = String(B.id); L.oc = C.name; L.ocId = String(C.id);
const TS = n => Date.UTC(2026, 10, n, 20, 0);
const rec = (date, inn, out, extra) => Object.assign({ date, in: inn, out, breakMin: 30, status: '記録済', log: [{ at: date + ' ' + inn, by: 'e2e', action: '出勤 ' + inn }], _ts: TS(+date.slice(8)) }, extra || {});
put('office_attend_' + A.name, [
  rec('2026-11-14', '09:00', '17:30', { status: '承認' }),
  rec('2026-11-15', '09:00', '17:30', { status: '承認' }),
  rec('2026-11-16', '09:00', '18:00'),
  Object.assign(rec('2026-11-17', '08:45', ''), { status: '勤務中', breakMin: 0 })
].map(r => Object.assign(r, { hours: r.out ? (r.date === '2026-11-16' ? 8.5 : 8) : 0 })));
put('office_attend_' + B.name, ['2026-11-03', '2026-11-04', '2026-11-05', '2026-11-20'].map(d => Object.assign(rec(d, '09:00', '17:30'), { hours: 8 })));
put('office_attend_' + C.name, [Object.assign(rec('2026-11-10', '10:00', '15:00', { breakMin: 0 }), { hours: 5 })]);

// ---- 兼務：経理 A の F02 の Toast の勤務（11/16 19:00〜21:00） ----
// gen-data は本部の人の名前も店の勤怠に入れるので、本部の人（経理・事務Crew・Chef）は店の勤怠から外してから、経理 A の 1 回だけを足す（本部だけの人を作る）
const HQN = new Set(E.filter(e => ['office', 'office_crew', 'chef'].includes(e.data && e.data.role)).map(e => e.name));
T.tip_labor.forEach(r => { r.data = (r.data || []).filter(x => !HQN.has(x.name)); });
const f02 = row('F02', '2026-11-16'); if (!f02) throw new Error('no F02 11/16 labor');
f02.data.push({ name: A.name, guid: 'e2e-' + A.id, jobTitle: 'Server', shifts: [{ inDate: z('2026-11-16', '19:00'), outDate: z('2026-11-16', '21:00') }], regularHours: 2, overtimeHours: 0, tips: 0 });

// ---- シフトリーダー ----
const name = e => e && e.name;
const g1In = (r, store) => r.data.find(x => { const e = E.find(y => y.name === x.name); return e && e.data.role === 'crew' && Array.isArray(x.shifts) && x.shifts.length; });   // ほかの店の G1 の応援でもよい（手当は店で数える）
const k3 = row('F04-K', '2026-11-03'), k16 = row('F04-K', '2026-11-16'), a9 = row('F04-A', '2026-11-09');
const s1 = g1In(k3, 'F04-K'), s2 = g1In(k16, 'F04-K');
if (!s1 || !s2) throw new Error('no G1 in F04-K labor');
s1.shifts = [{ inDate: z('2026-11-03', '17:00'), outDate: z('2026-11-03', '22:10'), jobTitle: 'Shift Leader' }];
s2.shifts = [{ inDate: z('2026-11-16', '10:00'), outDate: z('2026-11-16', '15:30'), jobTitle: 'Shift Leader' }];
const g2 = a9.data.find(x => { const e = E.find(y => y.name === x.name); return e && e.data.role === 'g2'; });
if (!g2) throw new Error('no G2 in F04-A labor');
g2.shifts = [{ inDate: z('2026-11-09', '16:30'), outDate: z('2026-11-09', '22:00'), jobTitle: 'Shift Leader' }];
L.sl1 = s1.name; L.sl2 = s2.name; L.slg2 = g2.name;
const fp = byRole('crew', 'F04-P')[0]; if (!fp) throw new Error('no crew in F04-P');
L.slm = fp.name;
put('sl_manual_F04-P', { '2026-11-03': { [fp.name]: { L: { at: '2026/11/03 15:00', by: 'e2e SM' } }, _at: 5 } });

// ---- 店舗勤怠の打刻欠け（退勤の打刻なし） ----
const f20 = row('F02', '2026-11-20'); if (!f20) throw new Error('no F02 11/20 labor');
const om = f20.data.find(x => { const e = E.find(y => y.name === x.name); return e && e.data.role === 'crew'; });
om.openShifts = [{ inDate: z('2026-11-20', '17:00') }];
L.open = om.name;

// ---- Career Score の区分を入れる人（キャリア設定は e2e の中で） ----
const pick = (store, n) => byRole('crew', store).filter(e => ![L.crewId, L.g2aId, L.g2bId].includes(String(e.id)) && e.name !== L.open && e.name !== L.slm && e.name !== s1.name && e.name !== s2.name)[n || 0];
const g1p = E.find(e => String(e.id) === L.crewId), sc = pick('F03'), pp = pick('F05');
L.csG1 = g1p.name; L.csG1Id = String(g1p.id);
L.csG2 = L.g2a; L.csG2Id = L.g2aId;
L.csSC = sc.name; L.csSCId = String(sc.id);
L.csSO = C.name; L.csSOId = String(C.id);
L.csPP = pp.name; L.csPPId = String(pp.id);
fs.writeFileSync(OUT, JSON.stringify(D));
console.log('ok', OUT, JSON.stringify({ ofA: L.ofA, ofB: L.ofB, oc: L.oc, sl1: L.sl1, sl2: L.sl2, slg2: L.slg2, slm: L.slm, open: L.open, csG1: L.csG1, csG2: L.csG2, csSC: L.csSC, csSO: L.csSO, csPP: L.csPP }));
void name;
