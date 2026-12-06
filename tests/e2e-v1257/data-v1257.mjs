// v1257 の画面の試験の合成データ：前の合成データ（gen-data.mjs）に、退職手続き中の試験の人 5 人と、承認待ちの退職の申請を 1 つ足す。
//   node tests/e2e-v1257/data-v1257.mjs /tmp/gk/data.json /tmp/v1257/data.json
// 本番の人・記録は使わない（名前は「Test …」）。
import fs from 'node:fs';
const [, , SRC_FILE, OUT_FILE] = process.argv;
const d = JSON.parse(fs.readFileSync(SRC_FILE, 'utf8'));
const T = d.tables;
const emp = (id, name, store, status, extra) => {
  const data = Object.assign({ id, name, role: 'crew', store, support: [], emp: 'パート', step: 0, status, perms: 'staff', coef: 1, title: 'Crew', isSL: false,
    firstWorkDate: '2026-03-01', startDate: '2026-03-01', lang: 'ja', resignDate: status === '退職' ? '2026-12-20' : '', _stV: 1 }, extra || {});
  return { id, name, role: 'crew', data };
};
const PEOPLE = [
  emp('e9001', 'Test Return A', 'F01', '退職'),
  emp('e9002', 'Test Leave B', 'F01', '退職', { osDisabled: true }),
  emp('e9003', 'Test Request C', 'F02', '在籍'),
  emp('e9004', 'Test Retry D', 'F01', '退職'),
  emp('e9005', 'Test Nochange E', 'F01', '退職'),
];
T.employees.push(...PEOPLE);
const ob = (id, e, status, extra) => Object.assign({ id, empId: e.id, empName: e.name, store: e.data.store, role: 'crew', title: 'Crew', status, reason: '自己都合', reasonNote: '',
  lastWorkDate: '2026-12-20', initiatedBy: 'Yui Yano', initiatedAt: '2026-12-01T19:00:00.000Z', approvedBy: '', approvedAt: '', approvalId: '',
  checklist: [{ key: 'c1', label: '制服の返却', done: true, doneBy: 'Yui Yano', doneAt: '2026-12-02T19:00:00.000Z' }, { key: 'c2', label: '鍵の返却', done: false }],
  settlement: { pay: true, tip: false, advance: false, deposit: false, note: '' }, accountDisabled: !!e.data.osDisabled, accountBy: e.data.osDisabled ? 'Yui Yano' : '', accountAt: '',
  completedBy: '', completedAt: '', _mut: 1764615600000, _stAt: '2026-12-01T19:00:00.000Z', _stBy: 'Yui Yano' }, extra || {});
const OBS = [
  ob('obT1', PEOPLE[0], '進行中'), ob('obT2', PEOPLE[1], '進行中'),
  ob('obT3', PEOPLE[2], '申請中', { initiatedBy: 'Uma Doi' }), ob('obT4', PEOPLE[3], '進行中'), ob('obT5', PEOPLE[4], '進行中'),
];
T.app_state.push({ key: 'spl_offboardings__', value: OBS, updated_at: '2026-12-02T19:00:00.000000+00:00' });
const ap = T.app_state.find(r => r.key === 'approvals');
ap.value.push({ id: 'ap1764615600001', title: 'Test Request C 退職申請（自己都合・最終 2026-12-20）', type: '退職', from: 'Uma Doi', store: 'F02', ref: 'obT3', status: 'pending', date: '2026/12/01', _mut: 1764615600001 });
// ② ④ の「記録は残す」を確かめる印（LaLa の準備の記録・前の月締めの記録）
T.app_state.push({ key: 'lala_tasks', value: { lt_test: { id: 'lt_test', title: 'Test 準備タスク', is_completed: false, _at: 1764615600000 } }, updated_at: '2026-12-01T19:00:00.000000+00:00' });
T.app_state.push({ key: 'office_close', value: { '2026-11': { inv: true, card: true } }, updated_at: '2026-12-01T19:00:00.000000+00:00' });
fs.writeFileSync(OUT_FILE, JSON.stringify(d));
console.log('people', PEOPLE.length, 'offboardings', OBS.length);
