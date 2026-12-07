// v1257（Moto さん 12/6）：① 予実 › Daily の日の詳細は日を選んだときだけ ② LaLa オープン準備のタブを外す
// ③ 退職手続き中の人を「復職」「休職」に ④ 経理センターの月次締めチェックリストを外す。合成データ・本物の関数の写し（VM）だけ。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const SRC = fs.readFileSync(process.env.FUNERGY_INDEX || new URL('../index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
function fnSrc(name) {
  const m = new RegExp('^(async )?function ' + name + '\\(', 'm').exec(SRC);
  if (!m) throw new Error('not found: ' + name);
  return SRC.slice(m.index, SRC.indexOf('\n}\n', m.index) + 2);
}
const plain = x => JSON.parse(JSON.stringify(x));

/* ---------------------------------------------------------------- ① 日の詳細 */
test('① 日を選ぶ前は日の詳細（案内カード・空き列）を出さない。選んだ日だけ出し、× で閉じる', () => {
  const c = { t: (ja) => ja, escapeHtml: s => String(s == null ? '' : s), fmtUSD2: n => '$' + Number(n).toFixed(2), weatherIcon: w => '[' + w + ']',
    budDayMark: k => (k ? '<mk ' + k + '>' : ''), _budDayPick: '', renderPage: p => { c.drawn.push(p); }, drawn: [] };
  vm.createContext(c);
  vm.runInContext([fnSrc('budDayWhy'), fnSrc('budDayPanel'), fnSrc('budPickDay'), fnSrc('budDayClose')].join('\n'), c);
  assert.equal(c.budDayPanel({ kinds: {} }, null), '', 'no day picked: nothing at all (the list keeps the full width)');
  const x = { date: '2026-12-03', dow: '水', label: '12月3日（水）', bud: 3000, act: 2700, hasAct: true, rate: 90, cumRate: 95, gv: { total: 120 }, guestLabel: '客数',
    tipRate: 18.25, laborH: 85, laborCost: 1234.5, laborRate: 45.7, weather: 'sun', hol: '', memo: 'メモ X', manBy: '', evCount: 0, evSales: 0, evLabel: '',
    isAgg: false, canEdit: true, storeId: 'F01' };
  const h = c.budDayPanel({ kinds: { '2026-12-03': 'miss' } }, x);
  assert.match(h, /class="bud-day-side" data-bud-day="2026-12-03"/);
  assert.match(h, /onclick="budDayClose\(\)"/, 'close button');
  assert.match(h, /12月3日（水）/); assert.match(h, /\$3000\.00/); assert.match(h, /\$2700\.00/); assert.match(h, /90%/); assert.match(h, /95%/);
  assert.match(h, />120</); assert.match(h, /\$22\.50/, 'avg check = actual ÷ guests'); assert.match(h, /18\.3%/); assert.match(h, /45\.7%/);
  assert.match(h, /90% 未満/, 'the reason of the flagged day');
  assert.match(h, /openDailyActualModal\('F01','2026-12-03','水'\)/, 'edit this day from the panel');
  assert.match(h, /openDayMemo\('F01','2026-12-03','水'\)/);
  assert.doesNotMatch(h, /日を押すと、理由と確かめることを出します/);
  const ro = c.budDayPanel({ kinds: {} }, Object.assign({}, x, { canEdit: false, hasAct: false, rate: null }));
  assert.doesNotMatch(ro, /openDailyActualModal/, 'no edit without the right');
  assert.match(ro, /確かめることはありません/);
  // pick / close
  vm.runInContext("budPickDay('2026-12-03')", c); assert.equal(c._budDayPick, '2026-12-03');
  vm.runInContext("budPickDay('2026-12-03')", c); assert.equal(c._budDayPick, '', 'pressing the same day again closes it');
  vm.runInContext("budPickDay('2026-12-04'); budDayClose()", c); assert.equal(c._budDayPick, '');
  assert.deepEqual(c.drawn, ['budget', 'budget', 'budget', 'budget']);
});
test('① 一覧は日を選んだときだけ詳細を足す（月・店を変えて選んだ日が無ければ閉じる）。スマホは下から出す', () => {
  const r = fnSrc('renderBudgetDaily');
  assert.match(r, /if \(_budDayPick===d\.date\) _dayInfo = \{/);
  assert.match(r, /if \(_budDayPick && !_dayInfo\) _budDayPick = '';/);
  assert.match(r, /budDayPanel\(_budScan, _dayInfo\)/);
  assert.doesNotMatch(SRC, /日を押すと、理由と確かめることを出します/);
  const css = SRC.slice(SRC.indexOf('.bud-day-split{'), SRC.indexOf('.bud-day-split{') + 3000);
  assert.match(css, /@media \(max-width:900px\)\{ \.bud-day-split\{display:block\} \.bud-day-side\{position:fixed;/);
});

/* ---------------------------------------------------------------- ② LaLa オープン準備 */
test('② LaLa オープン準備のタブ・メニュー・ページ設定から外し、古い行き先は開ける画面へ（データ lala_tasks は残す）', () => {
  assert.doesNotMatch(SRC, /\{id:'lala',/);
  assert.doesNotMatch(SRC, /children:\[[^\]]*'lala'/);
  assert.doesNotMatch(SRC.slice(SRC.indexOf('var ACCT_NEW = ['), SRC.indexOf('var ACCT_NEW = [') + 400), /'lala'/);
  assert.match(SRC, /'lala_tasks','office_close'/, 'the records are still synced');
  const c = { budgetTab: 'daily', workTab: 'wr', window: {}, allowed: { tasks: true }, home: 'mypage' };
  c.navPageAllowed = p => !!c.allowed[p]; c.navHomePage = () => c.home; c.navGuardPage = p => p; c.navGuardAllows = () => true;
  vm.createContext(c);
  vm.runInContext(SRC.match(/^var NAV_RETIRED = [^\n]*$/m)[0] + '\n' + fnSrc('navResolvePage'), c);
  assert.equal(c.navResolvePage('lala'), 'tasks', 'an old link / notification / favourite goes to the work center');
  c.allowed = {};
  assert.equal(c.navResolvePage('lala'), 'mypage', 'a role that cannot open the work center goes to its home');
});

/* ---------------------------------------------------------------- ④ 月次締めチェックリスト */
test('④ 経理センターから月次締めチェックリスト（カード・未完了の件数・自動チェック）を外し、記録は残す', () => {
  assert.doesNotMatch(SRC, /var OFFICE_CLOSE_ITEMS|function renderOfficeCloseCard\(|function toggleOfficeClose\(|function shiftOfficeCloseMonth\(|function ecDetClose\(/);
  assert.doesNotMatch(SRC, /月次締めチェックリスト'/);
  const d = fnSrc('renderOfficeDash');
  assert.doesNotMatch(d, /renderOfficeCloseCard|締め・出力/);
  assert.match(d, /setOfficeMgrTab\(\\'export\\'\)/, 'export center is still reachable');
  assert.match(d, /invInGoIntake\(\)/);
  assert.match(d, /officeClockCard\(\)/, 'attendance is still there');
  assert.match(SRC, /var EC_DETECTORS=\[ecDetCashTip, ecDetClock, ecDetOverwork, ecDetEmpMaster, ecDetOnboard, ecDetInventory\];/);
});

/* ---------------------------------------------------------------- ③ 復職・休職 */
const OB_FNS = ['offboardCanResolve', '_obResolveOpen', '_obResolvePending', '_obResolveLabel', '_obResolveWhen', 'offboardResolutionLine', '_obResolveForget', 'offboardResolve', 'offboardResolveListsHtml'];
function obApp(opt = {}) {
  const cloud = { offboardings: JSON.parse(JSON.stringify(opt.obs || [])), emps: JSON.parse(JSON.stringify(opt.emps || [])) };
  const c = {
    curRole: opt.role || 'gm', curUserName: opt.user || 'Yui Yano', console, Date, JSON, Object, Promise, String, Number, Array, isNaN,
    t: ja => ja, escapeHtml: s => String(s == null ? '' : s), fmtJP: d => d.toISOString().slice(0, 10),
    myAmStores: () => opt.amStores || [], STORES: [{ id: 'F01', name: 'S1' }, { id: 'F02', name: 'S2' }],
    local: JSON.parse(JSON.stringify(opt.obs || [])), toasts: [], drawn: [], restores: [], states: [], withdrawn: [], notifs: [], logins: 0,
    fail: Object.assign({ pull: false, push: 0, restore: '', restoreReal: false, state: 0, auth: false }, opt.fail || {}),
  };
  c.getOffboardings = () => JSON.parse(JSON.stringify(c.local));
  c.setOffboardings = a => { c.local = JSON.parse(JSON.stringify(a)); return true; };
  c.offboardById = id => c.getOffboardings().find(o => o.id === id) || null;
  c.offboardPullNow = async () => { if (c.fail.pull) return false; const by = {}; cloud.offboardings.forEach(o => { by[o.id] = o; }); c.local = c.local.map(o => (by[o.id] && ({ '取消': 3, '完了': 2 }[by[o.id].status] || 0) > ({ '取消': 3, '完了': 2 }[o.status] || 0)) ? Object.assign({}, o, { status: by[o.id].status }) : o); return true; };
  c.offboardPushNow = async () => { if (c.fail.push > 0) { c.fail.push--; return false; } cloud.offboardings = JSON.parse(JSON.stringify(c.local)); return true; };
  c.getEmployees = () => JSON.parse(JSON.stringify(cloud.emps));
  c.empBlocked = e => !!(e && (e.status === '退職' || e.osDisabled === true));
  c._empFetchByIds = async ids => { const o = {}; ids.forEach(id => { const e = cloud.emps.find(x => x.id === id); if (e) o[id] = JSON.parse(JSON.stringify(e)); }); return o; };
  c.secAuthEnsure = async () => (c.fail.auth ? null : { access_token: 'x' });
  c.secAuthLoginModal = () => { c.logins++; };
  c.empRestoreServer = async (id) => {
    c.restores.push(id);
    if (c.fail.restore && !c.fail.restoreReal) return { ok: false, reason: c.fail.restore };
    const e = cloud.emps.find(x => x.id === id); Object.assign(e, { status: '在籍', resignDate: '', osDisabled: false });
    cloud.offboardings.forEach(o => { if (o.empId === id && o.status !== '取消') o.status = '取消'; });
    return c.fail.restoreReal ? { ok: false, reason: 'network' } : { ok: true, j: {} };
  };
  c.empSetStateNow = async (id, fn, want) => {
    const e = cloud.emps.find(x => x.id === id); const f = fn(JSON.parse(JSON.stringify(e))); c.states.push({ id, f, want });
    if (c.fail.state > 0) { c.fail.state--; return { ok: false, reason: 'injected' }; }
    Object.assign(e, f); return { ok: true };
  };
  c.apWithdrawByRef = (type, ref) => { c.withdrawn.push(type + ':' + ref); return 0; };
  c.opMergePush = async () => true; c._lsRaw = () => null;
  c.addNotif = n => c.notifs.push(n); c.showToast = (m, k) => c.toasts.push([m, k]);
  c.renderPage = p => c.drawn.push(p); c.closeModalDirect = () => {}; c.curPage = 'staff_master';
  c.document = { getElementById: () => null, querySelector: () => null };
  vm.createContext(c);
  vm.runInContext(OB_FNS.map(fnSrc).join('\n') + '\nvar _obResolving={}; function _obResolveBusy(){}', c);
  c.cloud = cloud;
  return c;
}
const run = (c, code) => vm.runInContext(code, c);
const OB = (id, empId, status, extra) => Object.assign({ id, empId, empName: 'Emp ' + empId, store: 'F01', role: 'crew', status, reason: '自己都合', lastWorkDate: '2026-12-20', checklist: [{ label: 'x', done: true }] }, extra || {});
const EMP = (id, status, extra) => Object.assign({ id, name: 'Emp ' + id, store: 'F01', role: 'crew', status, resignDate: status === '退職' ? '2026-12-20' : '' }, extra || {});

test('③ 承認待ち（在籍のまま）→ 休職：記録は取消＋誰が・いつ・何に、承認待ちは取り下げ、サーバーの「在籍に戻す」は使わない', async () => {
  const c = obApp({ obs: [OB('ob1', 'e1', '申請中')], emps: [EMP('e1', '在籍')] });
  await run(c, "offboardResolve('ob1', '休職')");
  const o = c.local.find(x => x.id === 'ob1');
  assert.equal(o.status, '取消');
  assert.equal(o.resolution.to, '休職'); assert.equal(o.resolution.from, '申請中'); assert.equal(o.resolution.state, 'done');
  assert.equal(o.resolution.by, 'Yui Yano'); assert.ok(o.resolution.at && o.resolution.doneAt);
  assert.deepEqual(o.checklist, [{ label: 'x', done: true }], 'the procedure history is kept');
  assert.equal(c.cloud.emps[0].status, '休職'); assert.equal(c.restores.length, 0);
  assert.equal(c.states[0].want, 'open');
  assert.ok(c.withdrawn.includes('退職:ob1'), 'the pending request is withdrawn');
  assert.equal(c.cloud.offboardings[0].status, '取消', 'sent to the cloud');
  assert.match(c.toasts.at(-1)[0], /「休職」にしました/);
});
test('③ 退職・停止まで進んだ人 → 復職：サーバーで在籍に戻す（記録もサーバーが取消）・退職予定日は消える', async () => {
  const c = obApp({ obs: [OB('ob2', 'e2', '進行中')], emps: [EMP('e2', '退職', { osDisabled: true })] });
  await run(c, "offboardResolve('ob2', '復職')");
  assert.deepEqual(c.restores, ['e2']);
  const e = c.cloud.emps[0]; assert.equal(e.status, '在籍'); assert.equal(e.resignDate, ''); assert.equal(e.osDisabled, false);
  const o = c.local[0]; assert.equal(o.status, '取消'); assert.equal(o.resolution.to, '復職'); assert.equal(o.resolution.from, '進行中'); assert.equal(o.resolution.state, 'done');
});
test('③ 退職まで進んだ人 → 休職：在籍に戻したあと休職に。休職にできなければ「途中」（在籍・取消）で一覧と従業員マスターは食い違わず、続ければ済む', async () => {
  const c = obApp({ obs: [OB('ob3', 'e3', '進行中')], emps: [EMP('e3', '退職')], fail: { state: 1 } });
  await run(c, "offboardResolve('ob3', '休職')");
  let o = c.local[0];
  assert.equal(o.status, '取消', 'out of the in-progress list'); assert.equal(o.resolution.state, 'pending');
  assert.equal(c.cloud.emps[0].status, '在籍', 'the master says 在籍 (in service), the list no longer shows the person');
  assert.equal(c.toasts.at(-1)[1], 'danger'); assert.match(c.toasts.at(-1)[0], /変更が途中の人/);
  assert.match(run(c, 'offboardResolveListsHtml()'), /data-ob-rs-pending[\s\S]*Emp e3[\s\S]*続ける/);
  await run(c, "offboardResolve('ob3', '復職')");
  assert.match(c.toasts.at(-1)[0], /同じものを選んで続けて/, 'the unfinished target cannot be swapped');
  await run(c, "offboardResolve('ob3', '休職')");
  o = c.local[0];
  assert.equal(o.resolution.state, 'done'); assert.equal(c.cloud.emps[0].status, '休職');
  assert.equal(c.restores.length, 1, 'restored only once');
  assert.match(run(c, 'offboardResolveListsHtml()'), /data-ob-rs-history[\s\S]*退職手続き → 休職（取消）/);
});
test('③ 保存の失敗：記録を送れない・在籍に戻せないときは何も変えない（一覧と従業員マスターは前のまま）', async () => {
  const c = obApp({ obs: [OB('ob4', 'e4', '申請中')], emps: [EMP('e4', '在籍')], fail: { push: 1 } });
  await run(c, "offboardResolve('ob4', '休職')");
  assert.equal(c.local[0].status, '申請中'); assert.equal(c.local[0].resolution, undefined);
  assert.equal(c.cloud.emps[0].status, '在籍'); assert.equal(c.states.length, 0);
  assert.match(c.toasts.at(-1)[0], /何も変えていません/);
  const d = obApp({ obs: [OB('ob5', 'e5', '進行中')], emps: [EMP('e5', '退職')], fail: { restore: 'forbidden' } });
  await run(d, "offboardResolve('ob5', '復職')");
  assert.equal(d.local[0].status, '進行中'); assert.equal(d.local[0].resolution, undefined, 'the mark is removed');
  assert.equal(d.cloud.emps[0].status, '退職'); assert.equal(d.states.length, 0);
  assert.match(d.toasts.at(-1)[0], /在籍に戻せませんでした/);
  // the answer was lost but the server did restore: read again and finish
  const e = obApp({ obs: [OB('ob6', 'e6', '進行中')], emps: [EMP('e6', '退職')], fail: { restore: 'network', restoreReal: true } });
  await run(e, "offboardResolve('ob6', '休職')");
  assert.equal(e.local[0].resolution.state, 'done'); assert.equal(e.cloud.emps[0].status, '休職');
  // email sign-in needed first: nothing is written before it
  const f = obApp({ obs: [OB('ob7', 'e7', '進行中')], emps: [EMP('e7', '退職')], fail: { auth: true } });
  await run(f, "offboardResolve('ob7', '復職')");
  assert.equal(f.logins, 1); assert.equal(f.local[0].resolution, undefined); assert.equal(f.restores.length, 0);
});
test('③ ほかの端末で完了・取消になっていたら変えない。権限：AM は担当の店だけ、GM・CEO の人は GM・CEO だけ、店の役職は不可', async () => {
  const c = obApp({ obs: [OB('ob8', 'e8', '進行中')], emps: [EMP('e8', '退職')] });
  c.cloud.offboardings[0].status = '完了';
  await run(c, "offboardResolve('ob8', '復職')");
  assert.equal(c.restores.length, 0); assert.match(c.toasts.at(-1)[0], /「完了」になっています/);
  const am = obApp({ role: 'am', amStores: ['F02'], obs: [OB('ob9', 'e9', '進行中')], emps: [EMP('e9', '退職')] });
  assert.equal(run(am, "offboardCanResolve(offboardById('ob9'))"), false);
  am.myAmStores = () => ['F01']; assert.equal(run(am, "offboardCanResolve(offboardById('ob9'))"), true);
  const of = obApp({ role: 'office', obs: [OB('obA', 'eA', '進行中', { role: 'gm' })], emps: [EMP('eA', '退職', { role: 'gm' })] });
  assert.equal(run(of, "offboardCanResolve(offboardById('obA'))"), false);
  await run(of, "offboardResolve('obA', '復職')"); assert.equal(of.restores.length, 0);
  for (const role of ['sl', 'crew', 'office_crew', 'chef']) {
    const x = obApp({ role, obs: [OB('obB', 'eB', '申請中')], emps: [EMP('eB', '在籍')] });
    assert.equal(run(x, "offboardCanResolve(offboardById('obB'))"), false, role);
  }
});
test('③ 承認：退職の記録が「申請中」でなければ（復職・休職で取消）、承認しても退職にしない・承認センターは取り下げ', () => {
  const a = fnSrc('approveItem');
  assert.match(a, /if \(a\.type==='退職' && a\.ref\) \{\n    try\{ if\(typeof offboardPullNow==='function'\) await offboardPullNow\(\); \}catch\(e\)\{\}/);
  assert.match(a, /if \(_obg && _obg\.status!=='申請中'\) \{\n      _apMarkDecided\(a, 'withdrawn'\);/);
  assert.match(a, /if\(_ob && _ob\.status==='申請中'\)\{   \/\* v1257/);
  assert.ok(a.indexOf("_obg.status!=='申請中'") < a.indexOf('_apMarkDecided(a, status, reason'), 'checked before the decision is written');
  // 退職の完了・ログインの停止は、取消の記録では進まない（前から）
  assert.match(fnSrc('completeOffboarding'), /if\(o\.status==='取消'\)\{ fail\(/);
  assert.match(fnSrc('offboardCanEdit'), /o\.status==='進行中'/);
});
