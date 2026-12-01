// App v1095 (Moto 2026-10-19, UI案57 Q1〜Q5: 1〜4 A, 5「80%,90%,100%で表示」): a Tip Rate change has a start date (適用開始日, the Hawaii day
// it counts from, that day included). The tip split uses, for each work day, the rate in force on that day; the change goes on until the
// next change; the newer decision replaces an older one from its start date; the dates allowed are from the first day of the current pay
// period; before saving, the person sees the change and an estimate of what it changes; the history shows before → after, the start date,
// who and when. Days before TIP_RATE_WEIGHT_START keep the employee master coefficient (Q1 A); their label shows the coefficient as %.
// Runs the real functions from index.html in a VM with synthetic data. No network, no storage, no production data.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const SRC = fs.readFileSync(process.env.FUNERGY_INDEX || new URL('../index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

function fnSrc(name) {
  const m = new RegExp('^(async )?function ' + name.replace(/\$/g, '\\$') + '\\(', 'm').exec(SRC);
  if (!m) throw new Error('function not found: ' + name);
  let i = SRC.indexOf('{', m.index), depth = 0, q = null, tpl = [];
  for (; i < SRC.length; i++) {
    const ch = SRC[i], nx = SRC[i + 1];
    if (q) {
      if (ch === '\\') { i++; continue; }
      if (q === '`' && ch === '$' && nx === '{') { tpl.push(depth); depth++; q = null; i++; continue; }
      if (ch === q) q = null;
      continue;
    }
    if (ch === '/' && nx === '/') { i = SRC.indexOf('\n', i); continue; }
    if (ch === '/' && nx === '*') { i = SRC.indexOf('*/', i) + 1; continue; }
    if (ch === "'" || ch === '"' || ch === '`') { q = ch; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (tpl.length && depth === tpl[tpl.length - 1]) { tpl.pop(); q = '`'; continue; }
      if (depth === 0) return SRC.slice(m.index, i + 1);
    }
  }
  throw new Error('unterminated: ' + name);
}
const plain = v => JSON.parse(JSON.stringify(v));
const run = (c, code) => vm.runInContext(code, c);
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, msg + ': ' + a + ' vs ' + b);
const START = (/var TIP_RATE_WEIGHT_START = '(\d{4}-\d{2}-\d{2})';/.exec(SRC) || [])[1];
const AHEAD = (/var TIP_DEC_DAY_AHEAD = (\d+)/.exec(SRC) || [])[1], CLOCK = (/TIP_DEC_CLOCK_DAYS = (\d+);/.exec(SRC) || [])[1];
const HST = (y, m, d, h = 9, mi = 0) => Date.UTC(y, m - 1, d, h + 10, mi);   // a Hawaii time as an instant

const FNS = ['calcTipDistribution', 'tipWeightByRate', '_tipDecDay', '_tipDecDayRaw', '_tipFromOk', '_tipDecDayExact', '_tipDayOk', 'tipRateOn', '_tipLatestApproved',
  '_tipDecT', 'firstWorkDate', 'isThreeMonths', 'effectiveTipRate', 'isTipEligibleRole', 'tipBaseRole', 'isTipExcludedTitle', 'getTipLeaderSplit',
  'tipPeriodRates', 'tipPeriodRateLabel', 'tipRateLabel', 'tipPeriodRateFrom', '_tipUsedRate', 'tipPeriodMatrix', 'isoOf', '_tipHstDay',
  'tipFromRange', 'tipFromCheck', 'tipPeriodStartOf', 'tipFromGuard', 'tipFromSet', '_tipNotFuture', '_tipLiveRateSig', 'tipDayLabel', 'tipChangePreview', 'tipPreviewText', 'tipReplacedBy', 'renderTipRate',
  'approveTip', 'applyTipRaise', 'tipRaisePreview', 'openTipRaiseModal', 'tipStampLegacy', 'tipDecStamp', 'tipDecDayStamp', 'tipDecClockAhead', 'tipDecClockMsg',
  '_tipDecided', '_tipReqT', '_tipDecSeen', 'todayJP', 'fmtJP',
  'tipPrevPeriodStart', 'tipBackInfo', 'tipBackConfirm', 'tipBackPull', 'tipBackRecheck', '_tipBackdated', 'tipConfirmKey', 'getTipConfirm',   // v1129
  'setTipConfirm', '_lrStamp', '_lrObj', '_lrAt',
  'isFloorG1G2', 'gradeOf', 'gradeNum', 'empGrade'];   // v1169：G1・G2 には変更履歴を出さない（ここは GM の画面）   // v1136：確定の記録はクラウドの年ごとの入れ物（tip_cf_<店>_<年> = { 初日: 記録 }）

function app(now) {
  const c = { console, STORE: {}, EMPS: [], LABOR: {}, TIPS: {}, TOASTS: [], RENDERS: [], CONFIRMS: [], NOTIFS: [], answer: true, EL: {}, CLOUD: {}, CLOUD_READS: [], cloudDown: false, MOVED: true };
  vm.createContext(c);
  vm.runInContext(FNS.map(fnSrc).join('\n') + '\n' + ['_tipRateSlotUsed'].map(n => { try { return fnSrc(n); } catch (e) { return ''; } }).join('\n') + `
    Date.now = function(){ return ${now}; };
    /* 端末の時計は 1 つ：引数なしの new Date() も同じ時刻に（前は本物の今の時刻のままで、isThreeMonths が初回勤務から 3 か月を本物の今日で見ていた。
       2026-12-01 UTC を過ぎると、2026-09-01 に初めて働いた人が 3 か月を過ぎたことになり 100% で落ちていた） */
    Date = (function (R) { function D() { if (!(this instanceof D)) return new R(D.now()).toString(); return arguments.length ? new (Function.prototype.bind.apply(R, [null].concat([].slice.call(arguments))))() : new R(D.now()); }
      D.prototype = R.prototype; D.now = R.now; D.UTC = R.UTC; D.parse = R.parse; return D; })(Date);
    var TIP_RATE_WEIGHT_START = ${JSON.stringify(START || '2026-10-16')};
    var TIP_SL_SPLIT_END = '2026-08-01';
    var TIP_DEC_DAY_AHEAD = ${AHEAD || 31}, TIP_DEC_CLOCK_DAYS = ${CLOCK || 400};
    var TIP_EXCLUDED_TITLES = ['Store Manager','Area Manager','General Manager','CEO','Office Crew','Accountant'];
    var TIP_OPTIONS = [80, 90, 100];
    var _tipFromSel = {};
    var ROLE_ALIAS = { g2: 'sl', g4: 'am' };
    var curStoreLogin = false, curRealRole = null;   // v1169
    ${(() => { const i = SRC.indexOf('var GRADE_TITLES = {'); return SRC.slice(i, SRC.indexOf('\n};', i) + 3); })()}
    var STORES = [{ id: 'F01', name: 'Store One' }, { id: 'F02', name: 'Store Two' }];
    var ROLE_CONFIG = { gm: { name: 'Moto', canApprove: true }, crew: { name: 'Crew' } }, curRole = 'gm', curLang = 'ja', curStore = 'ALL', curUserName = 'Moto', curPage = 'tiprate';
    function t(ja){ return ja; }
    function getEmployees(){ return EMPS; }
    function ls(k, d){ return Object.prototype.hasOwnProperty.call(STORE, k) ? JSON.parse(JSON.stringify(STORE[k])) : d; }
    function lsSet(k, v){ STORE[k] = JSON.parse(JSON.stringify(v)); return true; }
    function getTipLabor(s, d){ return LABOR[s + '|' + d] || null; }
    function tipForDay(s, d){ var x = TIPS[s + '|' + d] || { l: 0, d: 0 }; return { lunchTotal: x.l, dinnerTotal: x.d, total: x.l + x.d }; }
    function isTipExcluded(){ return false; }
    function isOrderOnlyAccount(){ return false; }
    function workedShiftCount(){ return 99; }
    function noTipShifts(){ return 3; }
    function showToast(m, k){ TOASTS.push([m, k]); } function renderPage(p){ RENDERS.push(p); }
    function confirm(m){ CONFIRMS.push(m); return answer; }
    function escapeHtml(x){ return String(x == null ? '' : x).replace(/&/g, '&amp;').replace(/</g, '&lt;'); }
    function getTipPolicy(){ return 'policy'; } function tipRateColor(){ return '#000'; } function langDateLocale(){ return 'ja'; }
    function myName(){ return curUserName; } function checkLevelUpEligibility(){ return null; } function skillScoreStore(){ return { total: 0, lv3: 0 }; }
    function addNotif(n){ NOTIFS.push(n); } function closeModalDirect(){} var MODAL = ''; function openModal(h){ MODAL = h; }
    function alert(){}
    function v1136Moved(){ return MOVED; }   /* v1136：この端末の前の名前（tip_confirm_）の記録を移し終えたか */
    function nowJP(){ return '2026/11/02 10:00'; }
    /* クラウドの app_state の行（ほかの端末が書いたもの）。読めないときは undefined（本物の _fetchOpValue と同じ） */
    function _fetchOpValue(k, table, strict){ CLOUD_READS.push(k); return Promise.resolve(cloudDown ? undefined : (Object.prototype.hasOwnProperty.call(CLOUD, k) ? JSON.parse(JSON.stringify(CLOUD[k])) : null)); }
    var document = { getElementById: function(id){ return Object.prototype.hasOwnProperty.call(EL, id) ? EL[id] : null; } };`, c);
  return c;
}
const EMP = o => Object.assign({ store: 'F01', role: 'crew', status: '在籍', title: 'Crew', coef: 1 }, o);
function days(from, to) { const out = []; const d = new Date(from + 'T00:00:00Z'); const e = new Date(to + 'T00:00:00Z');
  for (; d <= e; d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10)); return out; }
const work = (c, list, who = ['X', 'Y'], tip = 180) => { for (const d of list) { c.LABOR['F01|' + d] = Object.fromEntries(who.map(n => [n, { lunch: 5, dinner: 0 }])); c.TIPS['F01|' + d] = { l: tip, d: 0 }; } };
const totals = (c, d, reqs) => Object.fromEntries(plain(run(c, `calcTipDistribution('F01', '${d}'${reqs ? ', ' + JSON.stringify(reqs) : ''})`)).list.map(r => [r.name, +r.total.toFixed(2)]));

test('a change counts from its start date (that day included), goes on into the next month, and the days before keep the old rate', () => {
  const c = app(HST(2026, 10, 19));
  c.EMPS = [EMP({ name: 'X', firstWork: '2026-09-01' }), EMP({ name: 'Y', firstWork: '2026-09-01' })];
  c.STORE.tip_requests = [{ id: 'r1', name: 'X', rate: 100, status: '承認', fromDay: '2026-10-20', decAt: HST(2026, 10, 19), decDay: '2026-10-19', decHst: '2026-10-19' }];
  assert.equal(run(c, "tipRateOn('X', '2026-10-19')"), 80, 'the day before');
  assert.equal(run(c, "tipRateOn('X', '2026-10-20')"), 100, 'the start date');
  assert.equal(run(c, "tipRateOn('X', '2026-11-05')"), 100, 'the next month: not back to the old rate');
  // the split of a period with the change in the middle: day by day (not the new rate for the whole period)
  work(c, days('2026-10-16', '2026-10-31'));
  assert.deepEqual(totals(c, '2026-10-19'), { X: 90, Y: 90 });
  assert.deepEqual(totals(c, '2026-10-20'), { X: 100, Y: 80 });
});

test('the rate now leaves out a start date that has not come yet; the decision day is still used by the clock checks (a future start date is not a clock error)', () => {
  const c = app(HST(2026, 10, 19));
  c.EMPS = [EMP({ name: 'X', firstWork: '2026-09-01' })];
  c.STORE.tip_requests = [{ id: 'r1', name: 'X', rate: 100, status: '承認', fromDay: '2026-10-25', decAt: HST(2026, 10, 19), decDay: '2026-10-19', decHst: '2026-10-19' }];
  assert.equal(run(c, "effectiveTipRate('X')"), 80, 'not yet');
  assert.equal(run(c, "tipDecClockAhead(ls('tip_requests', []), null, 'X')"), null, 'no "this device’s clock is behind" question');
  const later = app(HST(2026, 10, 25)); later.EMPS = c.EMPS; later.STORE = c.STORE;
  assert.equal(run(later, "effectiveTipRate('X')"), 100, 'from that day');
});

test('the newer decision replaces an older one from its start date (same start date, or an earlier one); the history marks the older one as replaced', () => {
  const c = app(HST(2026, 10, 19, 15));
  c.EMPS = [EMP({ name: 'X', firstWork: '2026-09-01' })];
  c.STORE.tip_requests = [
    { id: 'a', name: 'X', rate: 90, status: '承認', fromDay: '2026-10-20', decAt: HST(2026, 10, 19, 11), decDay: '2026-10-19', decHst: '2026-10-19', approver: 'Yuki', basis: 'manual', prevRate: 80 },
    { id: 'b', name: 'X', rate: 100, status: '承認', fromDay: '2026-10-20', decAt: HST(2026, 10, 19, 15), decDay: '2026-10-19', decHst: '2026-10-19', approver: 'Moto', basis: 'manual', prevRate: 80 },
    { id: 'c', name: 'X', rate: 90, status: '承認', fromDay: '2026-10-28', decAt: HST(2026, 10, 19, 12), decDay: '2026-10-19', decHst: '2026-10-19', approver: 'Yuki', basis: 'manual', prevRate: 90 },
  ];
  assert.equal(run(c, "tipRateOn('X', '2026-10-20')"), 100, 'same start date: the later decision');
  assert.equal(run(c, "tipRateOn('X', '2026-10-29')"), 100, 'a later decision from an earlier date also covers the earlier-decided future change');
  const L = run(c, "ls('tip_requests', [])");
  assert.equal(run(c, 'tipReplacedBy')(L[0], L).id, 'b');
  assert.equal(run(c, 'tipReplacedBy')(L[2], L).id, 'b');
  assert.equal(run(c, 'tipReplacedBy')(L[1], L), null);
  const html = run(c, 'renderTipRate()');
  assert.match(html, /X · 80% → 100%<\/div>/);
  assert.match(html, /10\/20（火）から · 10\/19 15:00（ハワイ）/, 'start date, and the time it was changed in Hawaii time');
  assert.equal((html.match(/置き換え/g) || []).length >= 2, true);
});

test('before saving: the person, before → after from the start date, and an estimate per pay period (only days with hours); coefficient days and future days do not change', () => {
  const c = app(HST(2026, 10, 19));
  c.EMPS = [EMP({ name: 'X', firstWork: '2026-09-01' }), EMP({ name: 'Y', firstWork: '2026-09-01' })];
  c.STORE.tip_requests = [];
  work(c, days('2026-10-16', '2026-10-18'));
  const pv = plain(run(c, "tipChangePreview('X', 100, '2026-10-16')"));
  assert.equal(pv.before, 80); assert.equal(pv.after, 100);
  assert.equal(pv.periods.length, 1);
  assert.equal(pv.periods[0].first, '2026-10-16'); assert.equal(pv.periods[0].last, '2026-10-18');
  near(pv.periods[0].delta, 3 * (100 - 90), 'X goes from $90 to $100 on each of 3 days');
  const txt = run(c, "tipPreviewText('X', 100, '2026-10-16', tipChangePreview('X', 100, '2026-10-16'))");
  assert.match(txt, /10\/16（金）の勤務から 80% → 100%/);
  assert.match(txt, /2026\/10 後期：この人 \+\$30\.00（試算・勤怠の入っている 10\/16〜10\/18 の分/);
  // nothing was saved by the estimate
  assert.deepEqual(c.STORE.tip_requests, []);
  // a start date before TIP_RATE_WEIGHT_START: those days keep the coefficient
  const c2 = app(HST(2026, 10, 10)); c2.EMPS = c.EMPS; c2.STORE.tip_requests = []; c2.LABOR = c.LABOR; c2.TIPS = c.TIPS;
  assert.equal(plain(run(c2, "tipChangePreview('X', 100, '2026-10-05')")).coefDays, true);
  assert.match(run(c2, "tipPreviewText('X', 100, '2026-10-05', tipChangePreview('X', 100, '2026-10-05'))"), /10\/16 より前は評価係数の期間なので/);
  // a future start date
  assert.match(run(c, "tipPreviewText('X', 100, '2026-10-25', tipChangePreview('X', 100, '2026-10-25'))"), /まだその日が来ていないので/);
});

test('dates allowed: from the first day of the current pay period (Hawaii date, also when the device is ahead in UTC/Japan) up to a year ahead', () => {
  const c = app(Date.UTC(2026, 9, 16, 8));   // 10/16 08:00 UTC = 10/15 22:00 in Hawaii = 10/16 17:00 in Japan
  assert.deepEqual(plain(run(c, 'tipFromRange()')).min, '2026-10-01');
  assert.equal(run(c, 'tipFromRange()').today, '2026-10-15');
  const d = app(HST(2026, 10, 16, 0, 5));
  assert.equal(run(d, 'tipFromRange()').min, '2026-10-16');
  assert.match(run(d, "tipFromCheck('2026-10-15')"), /10\/16（1 つ前の期間の初日）から選べます/);   // v1129：1 つ前の期間から（10/16 より前は選べない）
  assert.equal(run(d, "tipFromCheck('2026-10-16')"), '');
  assert.equal(run(d, "tipFromCheck('2026-11-30')"), '');
  assert.match(run(d, "tipFromCheck('2027-12-01')"), /先すぎます/);
  assert.match(run(d, "tipFromCheck('2026-10-99')"), /選んでください/);
  const e = app(HST(2026, 10, 31, 23)); assert.equal(run(e, 'tipFromRange()').min, '2026-10-16');
  const f = app(HST(2026, 11, 1, 0, 1)); assert.equal(run(f, 'tipFromRange()').min, '2026-10-16', 'v1129: the previous period (10/16) can be chosen on 11/1');
  const g = app(HST(2026, 11, 16, 0, 1)); assert.equal(run(g, 'tipFromRange()').min, '2026-11-01');
});

test('approving: the start date from the row (today by default), the change and the estimate are shown first; cancel or a date before the period saves nothing', async () => {
  const c = app(HST(2026, 10, 19, 10));
  c.EMPS = [EMP({ name: 'X', firstWork: '2026-09-01' }), EMP({ name: 'Y', firstWork: '2026-09-01' })];
  c.STORE.tip_requests = [{ id: 'p', name: 'X', rate: 90, status: '申請中', date: '2026/10/18', store: 'F01' }];
  // the pending row shows the start date field, today by default, and the request day button
  const html = run(c, 'renderTipRate()');
  assert.match(html, /id="tipfrom-p" value="2026-10-19" min="2026-10-16"/);
  assert.match(html, /申請した日（10\/18）/);
  c.EL['tipfrom-p'] = { value: '2026-10-15' };
  await run(c, "approveTip('p', '承認')");
  assert.equal(plain(c.STORE.tip_requests)[0].status, '申請中', 'before the period: not approved');
  assert.ok(c.TOASTS.some(([m]) => /1 つ前の期間の初日/.test(m)));
  c.EL['tipfrom-p'] = { value: '2026-10-18' }; c.answer = false;
  await run(c, "approveTip('p', '承認')");
  assert.equal(plain(c.STORE.tip_requests)[0].status, '申請中', 'cancelled');
  assert.match(c.CONFIRMS[c.CONFIRMS.length - 1], /10\/18（日）の勤務から 80% → 90%/);
  c.answer = true;
  await run(c, "approveTip('p', '承認')");
  const r = plain(c.STORE.tip_requests)[0];
  assert.equal(r.status, '承認'); assert.equal(r.fromDay, '2026-10-18'); assert.equal(r.prevRate, 80); assert.equal(r.decDay, '2026-10-19', 'the decision day is still kept');
  assert.equal(run(c, "tipRateOn('X', '2026-10-17')"), 80); assert.equal(run(c, "tipRateOn('X', '2026-10-18')"), 90);
  const h = plain(c.STORE.tip_history)[0]; assert.equal(h.fromDay, '2026-10-18'); assert.equal(h.prevRate, 80); assert.ok(h.at > 0);
});

test('raising: the dialog has the start date and shows the change before saving; the record keeps the start date and the rate before', async () => {
  const c = app(HST(2026, 10, 19, 10));
  c.EMPS = [EMP({ name: 'X', firstWork: '2026-09-01' }), EMP({ name: 'Y', firstWork: '2026-09-01' })];
  c.STORE.tip_requests = [];
  work(c, days('2026-10-16', '2026-10-18'));
  run(c, 'openTipRaiseModal()');
  assert.match(run(c, 'MODAL'), /id="tipraise-from" value="2026-10-19" min="2026-10-16"/);
  c.EL['tipraise-name'] = { value: 'X' }; c.EL['tipraise-rate'] = { value: '100' }; c.EL['tipraise-from'] = { value: '2026-10-16' }; c.EL['tipraise-preview'] = { textContent: '' };
  run(c, 'tipRaisePreview()');
  assert.match(c.EL['tipraise-preview'].textContent, /保存する前に確かめてください[\s\S]*10\/16（金）の勤務から 80% → 100%[\s\S]*\+\$30\.00/);
  await run(c, 'applyTipRaise()');
  const r = plain(c.STORE.tip_requests)[0];
  assert.equal(r.fromDay, '2026-10-16'); assert.equal(r.prevRate, 80); assert.equal(r.status, '承認');
  assert.deepEqual(totals(c, '2026-10-16'), { X: 100, Y: 80 }, 'the second half pays the new rate from 10/16 (the reported problem)');
  // a date before the period is refused
  c.EL['tipraise-from'] = { value: '2026-10-10' };
  await run(c, 'applyTipRaise()');
  assert.equal(plain(c.STORE.tip_requests).length, 1);
  // a date too far ahead, or not a date, is refused too
  for (const bad of ['2027-12-01', '2026-10-99']) { c.EL['tipraise-from'] = { value: bad }; await run(c, 'applyTipRaise()'); }
  assert.equal(plain(c.STORE.tip_requests).length, 1);
  assert.ok(c.TOASTS.some(([m]) => /先すぎます/.test(m)) && c.TOASTS.some(([m]) => /選んでください/.test(m)));
});

test('Q1 A and Q5: days before the switch keep the employee master coefficient; the period label shows the coefficient as % and, when the rate changes in a period, the day it changed', () => {
  const c = app(HST(2026, 10, 25));
  c.EMPS = [EMP({ name: 'X', firstWork: '2026-09-01', coef: 0.8 }), EMP({ name: 'Y', firstWork: '2026-09-01', coef: 1 })];
  c.STORE.tip_requests = [{ id: 'r', name: 'X', rate: 100, status: '承認', fromDay: '2026-10-16', decAt: HST(2026, 10, 19), decDay: '2026-10-19', decHst: '2026-10-19' }];
  work(c, days('2026-10-01', '2026-10-31'));
  const first = plain(run(c, "tipPeriodMatrix('F01', { dates: " + JSON.stringify(days('2026-10-01', '2026-10-15')) + ' })'));
  assert.deepEqual(first.rates, { X: [80], Y: [100] }, 'the coefficients 0.8 and 1.0, as %');
  assert.deepEqual(totals(c, '2026-10-10'), { Y: 100, X: 80 }, 'the first half is unchanged (coefficients), whatever the start date of the change');
  const second = plain(run(c, "tipPeriodMatrix('F01', { dates: " + JSON.stringify(days('2026-10-16', '2026-10-31')) + ' })'));
  assert.deepEqual(second.rates.X, [100]);
  c.STORE.tip_requests[0].fromDay = '2026-10-20';
  const mid = plain(run(c, "tipPeriodMatrix('F01', { dates: " + JSON.stringify(days('2026-10-16', '2026-10-31')) + ' })'));
  assert.deepEqual(mid.rates.X, [80, 100]); assert.equal(mid.rateFrom.X, '2026-10-20'); assert.equal(mid.rateFrom.Y, undefined);
});

test('records from before v1095 (no start date) keep their day: the decision day, else the device date, else every day', () => {
  const c = app(HST(2026, 10, 25));
  c.EMPS = [EMP({ name: 'A', firstWork: '2026-09-01' }), EMP({ name: 'B', firstWork: '2026-09-01' }), EMP({ name: 'C', firstWork: '2026-09-01' })];
  c.STORE.tip_requests = [
    { id: 'a', name: 'A', rate: 90, status: '承認', approvedDate: '2026/10/18', decAt: HST(2026, 10, 18), decDay: '2026-10-18' },
    { id: 'b', name: 'B', rate: 90, status: '承認', approvedDate: '2026/10/20', decAt: HST(2026, 10, 20) },
    { id: 'c', name: 'C', rate: 100, status: '承認' },
  ];
  assert.equal(run(c, "tipRateOn('A', '2026-10-17')"), 80); assert.equal(run(c, "tipRateOn('A', '2026-10-18')"), 90);
  assert.equal(run(c, "tipRateOn('B', '2026-10-19')"), 80); assert.equal(run(c, "tipRateOn('B', '2026-10-20')"), 90);
  assert.equal(run(c, "tipRateOn('C', '2026-10-01')"), 100);
});

test('guards: a broken start date falls back to the decision day; a future start date does not move the next decision day; the estimate uses the rules and starts at the switch; the history lists the newest decision first', () => {
  const c = app(HST(2026, 10, 19, 16));
  c.EMPS = [EMP({ name: 'X', firstWork: '2026-09-01' }), EMP({ name: 'Y', firstWork: '2026-09-01' }), EMP({ name: 'W', store: 'F03', firstWork: '2026-09-01' })];
  c.STORE.tip_requests = [{ id: 'bad', name: 'Y', rate: 100, status: '承認', fromDay: '2026-13-40', decAt: HST(2026, 10, 19), decDay: '2026-10-19', decHst: '2026-10-19' }];
  assert.equal(run(c, "tipRateOn('Y', '2026-10-18')"), 80); assert.equal(run(c, "tipRateOn('Y', '2026-10-19')"), 100, 'not the broken date');
  // X has a change from a future day; the next decision for X is still made today
  c.STORE.tip_requests.push({ id: 'fut', name: 'X', rate: 90, status: '承認', fromDay: '2026-10-25', decAt: HST(2026, 10, 19, 9), decDay: '2026-10-19', decHst: '2026-10-19' });
  assert.equal(run(c, "tipDecDayStamp(ls('tip_requests', []), 'X')"), '2026-10-19');
  // the estimate shows the rate the rules give (Waikiki is always 100%)
  assert.equal(plain(run(c, "tipChangePreview('W', 90, '2026-10-19')")).after, 100);
  assert.match(run(c, "tipPreviewText('W', 90, '2026-10-19', tipChangePreview('W', 90, '2026-10-19'))"), /決まりで 100% です/);
  // a start date in the coefficient period: the estimate counts from the switch only
  work(c, days('2026-10-01', '2026-10-18'));
  const pv = plain(run(c, "tipChangePreview('X', 100, '2026-10-05')"));
  assert.deepEqual(pv.periods.map(p => p.key), ['2026-10-2']); assert.equal(pv.periods[0].first, '2026-10-16');
  // history: newest decision first, whatever the order in the list
  c.STORE.tip_requests = [
    { id: 'h1', name: 'X', rate: 90, prevRate: 80, status: '承認', fromDay: '2026-10-16', decAt: HST(2026, 10, 16, 9), decDay: '2026-10-16', decHst: '2026-10-16', basis: 'manual' },
    { id: 'h3', name: 'Y', rate: 100, prevRate: 90, status: '承認', fromDay: '2026-10-19', decAt: HST(2026, 10, 19, 9), decDay: '2026-10-19', decHst: '2026-10-19', basis: 'manual' },
    { id: 'h2', name: 'X', rate: 100, prevRate: 90, status: '承認', fromDay: '2026-10-18', decAt: HST(2026, 10, 18, 9), decDay: '2026-10-18', decHst: '2026-10-18', basis: 'manual' },
  ];
  const html = run(c, 'renderTipRate()');
  const at = s => html.indexOf(s);
  assert.ok(at('Y · 90% → 100%') >= 0 && at('Y · 90% → 100%') < at('X · 90% → 100%') && at('X · 90% → 100%') < at('X · 80% → 90%'));
});

test('review f1d567a P2-1: a device whose clock is behind cannot put a change into an earlier period (other decisions show the real period); the clock question names the start date', async () => {
  // real date 11/20 (Hawaii); this device thinks it is 11/10; another person's decision was made on 11/20 by a correct device
  const c = app(HST(2026, 11, 10, 9));
  c.EMPS = [EMP({ name: 'X', firstWork: '2026-10-01' }), EMP({ name: 'Y', firstWork: '2026-10-01' })];
  c.STORE.tip_requests = [
    { id: 'o', name: 'Y', rate: 90, status: '承認', decAt: HST(2026, 11, 20, 8), decDay: '2026-11-20', decHst: '2026-11-20', approvedDate: '2026/11/20' },
    { id: 'p', name: 'X', rate: 100, status: '申請中', date: '2026/11/09' }];
  c.EL['tipfrom-p'] = { value: run(c, 'tipFromRange().today') };
  assert.equal(c.EL['tipfrom-p'].value, '2026-11-10');
  await run(c, "approveTip('p', '承認')");
  assert.equal(plain(c.STORE.tip_requests).find(x => x.id === 'p').status, '申請中', 'not saved into 11/1–15');
  assert.ok(c.TOASTS.some(([m]) => /2026\/11\/16 から選べます/.test(m)));
  // choosing a day in the real period: the clock question is asked and names that day
  c.EL['tipfrom-p'] = { value: '2026-11-16' }; c.CONFIRMS.length = 0;
  await run(c, "approveTip('p', '承認')");
  assert.ok(c.CONFIRMS.some(m => /2026\/11\/16 から効きます/.test(m)), c.CONFIRMS.join('\n'));
  const r = plain(c.STORE.tip_requests).find(x => x.id === 'p');
  assert.equal(r.status, '承認'); assert.equal(r.fromDay, '2026-11-16');
  // the raise has the same guard
  const d = app(HST(2026, 11, 10, 9)); d.EMPS = c.EMPS;
  d.STORE.tip_requests = [{ id: 'o', name: 'Y', rate: 90, status: '承認', decAt: HST(2026, 11, 20, 8), decDay: '2026-11-20', decHst: '2026-11-20', approvedDate: '2026/11/20' }];
  d.EL['tipraise-name'] = { value: 'X' }; d.EL['tipraise-rate'] = { value: '100' }; d.EL['tipraise-from'] = { value: '2026-11-10' };
  await run(d, 'applyTipRaise()');
  assert.equal(plain(d.STORE.tip_requests).length, 1, 'not raised into 11/1–15');
  assert.ok(d.TOASTS.some(([m]) => /2026\/11\/16 から選べます/.test(m)));
  // with no other decision ahead, nothing changes (today's period)
  assert.equal(run(d, "tipFromGuard('2026-11-10', '2026-11-10')"), '');
});

test('review f1d567a P2-2: the start date chosen on a pending row is kept when the page is drawn again, and is the one saved', async () => {
  const c = app(HST(2026, 10, 19, 10));
  c.EMPS = [EMP({ name: 'X', firstWork: '2026-09-01' }), EMP({ name: 'Y', firstWork: '2026-09-01' })];
  c.STORE.tip_requests = [{ id: 'p', name: 'X', rate: 90, status: '申請中', date: '2026/10/18', store: 'F01' }, { id: 'q', name: 'Y', rate: 90, status: '申請中', date: '2026/10/18', store: 'F01' }];
  assert.match(run(c, 'renderTipRate()'), /id="tipfrom-p" value="2026-10-19"/);
  run(c, "tipFromSet('p', '2026-10-16')");   // the person picks 10/16 for X
  await run(c, "approveTip('q', '承認')");   // approving Y draws the page again
  const html = run(c, 'renderTipRate()');
  assert.match(html, /id="tipfrom-p" value="2026-10-16"/, 'still 10/16 after the page is drawn again');
  assert.match(html, /onchange="tipFromSet\('p',this.value\)"/);
  await run(c, "approveTip('p', '承認')");   // no input element in this test: the chosen value is used
  assert.equal(plain(c.STORE.tip_requests).find(x => x.id === 'p').fromDay, '2026-10-16');
  assert.equal(run(c, "_tipFromSel['p']"), undefined, 'forgotten after the decision');
  // the buttons set the value too
  run(c, "tipFromSet('z', '2026-10-18', true)"); assert.equal(run(c, "_tipFromSel['z']"), '2026-10-18');
});

test('review f1d567a P3-5: screens that show the current rate leave out a change whose start date has not come', () => {
  const c = app(HST(2026, 10, 19, 10));
  c.EMPS = [EMP({ name: 'X', firstWork: '2026-09-01' })];
  c.STORE.tip_requests = [
    { id: 'a', name: 'X', rate: 90, status: '承認', fromDay: '2026-10-16', decAt: HST(2026, 10, 16), decDay: '2026-10-16' },
    { id: 'b', name: 'X', rate: 100, status: '承認', fromDay: '2026-10-25', decAt: HST(2026, 10, 19), decDay: '2026-10-19' }];
  assert.equal(run(c, "_tipLatestApproved('X', null, _tipNotFuture).id"), 'a');
  assert.equal(run(c, "_tipLiveRateSig('X')"), 'a|90');
  assert.match(SRC, /_tipLatestApproved\(e\.name, null, \(typeof _tipNotFuture==='function'\)\?_tipNotFuture:null\)/);
  assert.match(SRC, /_tipLatestApproved\(empName, null, \(typeof _tipNotFuture==='function'\)\?_tipNotFuture:null\)/);
});

/* ---------- v1129（Moto さん 11/01「10/16 開始の期間も選べるように」）：1 つ前の期間 ---------- */
test('v1129: on 11/1 (Hawaii) the previous period 10/16–10/31 can be chosen; the raise saves, applies to that period, survives a reload, and keeps the later 11/1 setting', async () => {
  const c = app(HST(2026, 11, 2, 10));
  c.EMPS = [EMP({ name: 'X', firstWork: '2026-09-01' }), EMP({ name: 'Y', firstWork: '2026-09-01' })];
  // an existing setting decided on 10/30 that counts from 11/1 (the current period)
  c.STORE.tip_requests = [{ id: 'n1', name: 'X', rate: 100, status: '承認', fromDay: '2026-11-01', decAt: HST(2026, 10, 30), decDay: '2026-10-30', decHst: '2026-10-30' }];
  work(c, days('2026-10-16', '2026-11-02'));
  run(c, 'openTipRaiseModal()');
  assert.match(run(c, 'MODAL'), /id="tipraise-from" value="2026-11-02" min="2026-10-16"/, 'the date field allows 10/16');
  assert.match(run(c, 'MODAL'), /1 つ前の期間の初日（10\/16）/);
  assert.equal(run(c, "tipFromCheck('2026-10-16')"), '');
  assert.match(run(c, "tipFromCheck('2026-10-15')"), /10\/16（1 つ前の期間の初日）から/, 'before 10/16 is refused');
  assert.deepEqual(totals(c, '2026-10-20'), { X: 90, Y: 90 }, 'before: both 80%');
  c.EL['tipraise-name'] = { value: 'X' }; c.EL['tipraise-rate'] = { value: '90' }; c.EL['tipraise-from'] = { value: '2026-10-16' }; c.EL['tipraise-preview'] = { textContent: '' };
  c.answer = false; await run(c, 'applyTipRaise()');
  assert.equal(plain(c.STORE.tip_requests).length, 1, 'cancelled at the previous-period question: nothing saved');
  assert.match(c.CONFIRMS.at(-1), /前の期間（2026\/10\/16〜2026\/10\/31）から効かせます[\s\S]*あとから効く設定[\s\S]*そのまま残ります/);
  c.answer = true; await run(c, 'applyTipRaise()');
  const r = plain(c.STORE.tip_requests).find(x => x.id !== 'n1');
  assert.equal(r.fromDay, '2026-10-16'); assert.equal(r.decDay, '2026-11-02'); assert.equal(r.rate, 90); assert.equal(r.prevRate, 80);
  assert.equal(plain(c.STORE.tip_history).at(-1).fromDay, '2026-10-16', 'the history shows the start date');
  const check = x => {
    assert.equal(run(x, "tipRateOn('X', '2026-10-15')"), 80, 'the day before keeps the old rate');
    assert.equal(run(x, "tipRateOn('X', '2026-10-16')"), 90);
    assert.equal(run(x, "tipRateOn('X', '2026-10-31')"), 90);
    assert.equal(run(x, "tipRateOn('X', '2026-11-01')"), 100, 'the 11/1 setting is not overwritten by the later decision');
    assert.equal(run(x, "tipRateOn('X', '2026-11-02')"), 100);
    assert.equal(run(x, "effectiveTipRate('X')"), 100, 'the rate now stays 100%');
    assert.deepEqual(totals(x, '2026-10-20'), { X: 95.29, Y: 84.71 }, 'the 10/16–10/31 split uses 90% for X (Y 80%): 180 × 90/170');
    assert.deepEqual(totals(x, '2026-11-02'), { X: 100, Y: 80 });
  };
  check(c);
  // a reload / a new login reads the saved records again (same storage, new app)
  const d = app(HST(2026, 11, 3, 8)); d.EMPS = c.EMPS; d.STORE = JSON.parse(JSON.stringify(c.STORE)); d.LABOR = c.LABOR; d.TIPS = c.TIPS;
  check(d);
});

test('v1129: without a later setting the previous-period setting goes on; a later decision with a later start still wins from its day; settings inside the period are not hidden before their day', () => {
  const c = app(HST(2026, 11, 2, 10));
  c.EMPS = [EMP({ name: 'X', firstWork: '2026-09-01' })];
  c.STORE.tip_requests = [
    { id: 'a', name: 'X', rate: 100, status: '承認', fromDay: '2026-10-25', decAt: HST(2026, 10, 25), decDay: '2026-10-25', decHst: '2026-10-25' },   // decided inside the old period
    { id: 'b', name: 'X', rate: 90, status: '承認', fromDay: '2026-10-16', decAt: HST(2026, 11, 2), decDay: '2026-11-02', decHst: '2026-11-02' },    // backdated, decided later
  ];
  assert.equal(run(c, "tipRateOn('X', '2026-10-20')"), 90, 'the backdated setting before the 10/25 one');
  assert.equal(run(c, "tipRateOn('X', '2026-10-25')"), 100, 'the 10/25 setting from its day');
  assert.equal(run(c, "tipRateOn('X', '2026-11-05')"), 100);
  c.STORE.tip_requests = [c.STORE.tip_requests[1]];
  assert.equal(run(c, "tipRateOn('X', '2026-11-20')"), 90, 'alone it goes on after the period');
  c.STORE.tip_requests.push({ id: 'c', name: 'X', rate: 100, status: '承認', fromDay: '2026-11-03', decAt: HST(2026, 11, 3), decDay: '2026-11-03', decHst: '2026-11-03' });
  assert.equal(run(c, "tipRateOn('X', '2026-11-02')"), 90); assert.equal(run(c, "tipRateOn('X', '2026-11-03')"), 100);
  // a setting chosen inside the current period still replaces older ones from its start (v1095 Q4 A, unchanged)
  c.STORE.tip_requests = [
    { id: 'p', name: 'X', rate: 100, status: '承認', fromDay: '2026-11-05', decAt: HST(2026, 11, 2), decDay: '2026-11-02', decHst: '2026-11-02' },
    { id: 'q', name: 'X', rate: 90, status: '承認', fromDay: '2026-11-01', decAt: HST(2026, 11, 3), decDay: '2026-11-03', decHst: '2026-11-03' },
  ];
  assert.equal(run(c, "tipRateOn('X', '2026-11-06')"), 90, 'not backdated: the newer decision wins as before');
});

test('v1129: a period finalized on this device for the person’s store (or support store) cannot be chosen; the finalized record is not changed', async () => {
  const c = app(HST(2026, 11, 2, 10));
  c.EMPS = [EMP({ name: 'X', firstWork: '2026-09-01', support: ['F02'] }), EMP({ name: 'Y', firstWork: '2026-09-01' })];
  c.STORE.tip_requests = [];
  const fin = { status: '確定済み', from: '2026-10-16', to: '2026-10-31', rows: [{ name: 'X', final: 123 }], totalFinal: 123 };
  c.STORE['tip_cf_F02_2026'] = { '2026-10-16': fin };   // v1136：年ごとの入れ物
  c.EL['tipraise-name'] = { value: 'X' }; c.EL['tipraise-rate'] = { value: '90' }; c.EL['tipraise-from'] = { value: '2026-10-16' }; c.EL['tipraise-preview'] = { textContent: '' };
  await run(c, 'applyTipRaise()');
  assert.equal(plain(c.STORE.tip_requests).length, 0, 'refused');
  assert.match(c.TOASTS.at(-1)[0], /Store Two で確定済みです[\s\S]*確定を解除してから/);
  assert.deepEqual(plain(c.STORE['tip_cf_F02_2026']), { '2026-10-16': fin }, 'the finalized record stays');
  // the current period is not affected by the lock of the previous one
  c.EL['tipraise-from'] = { value: '2026-11-02' }; await run(c, 'applyTipRaise()');
  assert.equal(plain(c.STORE.tip_requests).length, 1);
  // approving a request with a previous-period start: the same lock
  c.STORE.tip_requests.push({ id: 'p', name: 'X', rate: 100, status: '申請中', date: '2026/11/01', store: 'F01' });
  c.EL['tipfrom-p'] = { value: '2026-10-20' };
  await run(c, "approveTip('p', '承認')");
  assert.equal(plain(c.STORE.tip_requests).find(x => x.id === 'p').status, '申請中');
});

test('v1129: records decided before v1129 are never treated as backdated (same results as v1128 for any mix of them)', () => {
  const old = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');   // reference: the v1128 selection, rebuilt from its rule
  const c = app(HST(2026, 11, 2, 10));
  c.EMPS = [EMP({ name: 'X', firstWork: '2026-09-01' })];
  const oldPick = (list, day) => {   // v1128 _tipLatestApproved + tipRateOn: the newest decision among those in force
    let best = null, bestT = -Infinity, floor = 0;
    for (const r of list) { const t = Number(r.decAt) > 0 ? Number(r.decAt) : 0, eff = t > 0 ? t : floor; if (t > floor) floor = t;
      if (r.status !== '承認') continue; const dd = r.fromDay || r.decDay || ''; if (dd && dd > day) continue; if (eff >= bestT) { best = r; bestT = eff; } }
    return best ? best.rate : 80;
  };
  let seed = 7; const rnd = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const day0 = Date.UTC(2026, 9, 16);
  for (let k = 0; k < 300; k++) {
    const list = [];
    for (let i = 0; i < 1 + rnd(4); i++) {
      const dec = day0 + rnd(30) * 86400000, decDay = new Date(dec).toISOString().slice(0, 10);
      const ps = decDay.slice(0, 8) + (Number(decDay.slice(8)) <= 15 ? '01' : '16');
      const from = new Date(Date.parse(ps + 'T00:00:00Z') + rnd(25) * 86400000).toISOString().slice(0, 10);   // on or after the period start (v1128 rule)
      list.push({ id: 'r' + i, name: 'X', rate: [80, 90, 100][rnd(3)], status: rnd(5) ? '承認' : '却下', fromDay: rnd(4) ? from : undefined, decAt: dec + rnd(3600000), decDay, decHst: decDay });
    }
    c.STORE.tip_requests = list;
    for (const d of ['2026-10-16', '2026-10-20', '2026-10-31', '2026-11-01', '2026-11-10', '2026-11-20']) assert.equal(run(c, `tipRateOn('X', '${d}')`), oldPick(list, d), JSON.stringify(list) + ' ' + d);
  }
  assert.ok(old.length > 0);
});

test('v1129: approving a request with a start date in the previous period asks first, then saves; the later setting stays', async () => {
  const c = app(HST(2026, 11, 2, 10));
  c.EMPS = [EMP({ name: 'X', firstWork: '2026-09-01' }), EMP({ name: 'Y', firstWork: '2026-09-01' })];
  c.STORE.tip_requests = [
    { id: 'n1', name: 'X', rate: 100, status: '承認', fromDay: '2026-11-01', decAt: HST(2026, 10, 30), decDay: '2026-10-30', decHst: '2026-10-30' },
    { id: 'p', name: 'X', rate: 90, status: '申請中', date: '2026/10/29', store: 'F01' }];
  c.EL['tipfrom-p'] = { value: '2026-10-20' };
  c.answer = false; await run(c, "approveTip('p', '承認')");
  assert.equal(plain(c.STORE.tip_requests).find(x => x.id === 'p').status, '申請中', 'cancelled: nothing saved');
  assert.ok(c.CONFIRMS.some(m => /前の期間（2026\/10\/16〜2026\/10\/31）/.test(m)), c.CONFIRMS.join('\n'));
  c.answer = true; await run(c, "approveTip('p', '承認')");
  const r = plain(c.STORE.tip_requests).find(x => x.id === 'p');
  assert.equal(r.status, '承認'); assert.equal(r.fromDay, '2026-10-20');
  assert.equal(run(c, "tipRateOn('X', '2026-10-19')"), 80);
  assert.equal(run(c, "tipRateOn('X', '2026-10-20')"), 90);
  assert.equal(run(c, "tipRateOn('X', '2026-11-01')"), 100, 'the 11/1 setting stays');
  assert.equal(run(c, "effectiveTipRate('X')"), 100);
  // a start before the previous period is still refused
  c.STORE.tip_requests.push({ id: 'q', name: 'X', rate: 90, status: '申請中', date: '2026/10/29', store: 'F01' });
  c.EL['tipfrom-q'] = { value: '2026-10-15' };
  await run(c, "approveTip('q', '承認')");
  assert.equal(plain(c.STORE.tip_requests).find(x => x.id === 'q').status, '申請中');
  assert.ok(c.TOASTS.some(([m]) => /2026\/10\/16（1 つ前の期間の初日）から/.test(m)));
});

test('v1129（Codex PR #120 の 1）：ほかの端末で確定した前の期間は、この端末にまだ届いていなくても選べない（クラウドを読み直す）・読めなければ止める', async () => {
  const c = app(HST(2026, 11, 2, 10));
  c.EMPS = [EMP({ name: 'X', firstWork: '2026-09-01', support: ['F02'] }), EMP({ name: 'Y', firstWork: '2026-09-01' })];
  c.STORE.tip_requests = [];
  const fin = { status: '確定済み', from: '2026-10-16', to: '2026-10-31', rows: [{ name: 'X', final: 123 }], totalFinal: 123 };
  c.CLOUD['tip_cf_F02_2026'] = { '2026-10-16': fin };   // 端末 A が確定した。この端末（B）の写しには無い（v1136：年ごとの入れ物）
  assert.equal(c.STORE['tip_cf_F02_2026'], undefined);
  c.EL['tipraise-name'] = { value: 'X' }; c.EL['tipraise-rate'] = { value: '90' }; c.EL['tipraise-from'] = { value: '2026-10-16' }; c.EL['tipraise-preview'] = { textContent: '' };
  await run(c, 'applyTipRaise()');
  assert.equal(plain(c.STORE.tip_requests).length, 0, 'refused');
  assert.match(c.TOASTS.at(-1)[0], /Store Two で確定済みです/);
  assert.equal(c.CONFIRMS.length, 0, 'no question before refusing');
  assert.deepEqual(plain(c.CLOUD_READS).sort(), ['tip_cf_F01_2026', 'tip_cf_F02_2026'], 'the person’s store and support store');
  // 承認でも同じ
  c.STORE.tip_requests.push({ id: 'p', name: 'X', rate: 100, status: '申請中', date: '2026/11/01', store: 'F01' });
  c.EL['tipfrom-p'] = { value: '2026-10-20' };
  await run(c, "approveTip('p', '承認')");
  assert.equal(plain(c.STORE.tip_requests).find(x => x.id === 'p').status, '申請中');
  assert.match(c.TOASTS.at(-1)[0], /確定済みです/);
  // クラウドを読めない：止める（何も変えない）
  c.CLOUD = {}; c.cloudDown = true; c.TOASTS.length = 0;
  await run(c, 'applyTipRaise()');
  assert.equal(plain(c.STORE.tip_requests).length, 1);
  assert.match(c.TOASTS.at(-1)[0], /読めませんでした[\s\S]*何も変えていません/);
  await run(c, "approveTip('p', '承認')");
  assert.equal(plain(c.STORE.tip_requests).find(x => x.id === 'p').status, '申請中');
  // 確定を解除した（クラウドは null）：確かめて保存する
  c.cloudDown = false; c.CLOUD['tip_cf_F02_2026'] = { '2026-10-16': { _deleted: true, by: 'Moto', at: '2026/11/02 09:00', _at: 5 } };   // v1136：解除は取り消しの印
  await run(c, 'applyTipRaise()');
  assert.equal(plain(c.STORE.tip_requests).length, 2);
  assert.match(c.CONFIRMS.at(-1), /前の期間（2026\/10\/16〜2026\/10\/31）から効かせます/);
  // いまの期間を選んだときはクラウドを読まない（前と同じ）
  const n = c.CLOUD_READS.length;
  c.EL['tipraise-from'] = { value: '2026-11-02' };
  await run(c, 'applyTipRaise()');
  assert.equal(c.CLOUD_READS.length, n);
  assert.equal(plain(c.STORE.tip_requests).length, 3);
});

test('v1129（Codex PR #120 の 1）：クラウドを読み直しているあいだにほかの端末で決まった申請は、決め直さない', async () => {
  const c = app(HST(2026, 11, 2, 10));
  c.EMPS = [EMP({ name: 'X', firstWork: '2026-09-01' })];
  c.STORE.tip_requests = [{ id: 'p', name: 'X', rate: 100, status: '申請中', date: '2026/11/01', store: 'F01' }];
  c.EL['tipfrom-p'] = { value: '2026-10-20' };
  run(c, `var _orig = _fetchOpValue; _fetchOpValue = function(k, a, b){ STORE.tip_requests = [{ id: 'p', name: 'X', rate: 100, status: '却下', date: '2026/11/01', store: 'F01', decAt: 5 }]; return _orig(k, a, b); };`);
  await run(c, "approveTip('p', '承認')");
  assert.equal(plain(c.STORE.tip_requests)[0].status, '却下', 'the other device’s decision stays');
  assert.match(c.TOASTS.at(-1)[0], /ほかの端末でもう決まっていました/);
});

test('v1129（Codex PR #120 の再レビュー）：確かめの画面を開いているあいだにほかの端末で確定されたら、OK のあとで止める', async () => {
  const c = app(HST(2026, 11, 2, 10));
  c.EMPS = [EMP({ name: 'X', firstWork: '2026-09-01' })];
  c.STORE.tip_requests = [];
  c.EL['tipraise-name'] = { value: 'X' }; c.EL['tipraise-rate'] = { value: '90' }; c.EL['tipraise-from'] = { value: '2026-10-16' }; c.EL['tipraise-preview'] = { textContent: '' };
  const fin = { status: '確定済み', from: '2026-10-16', to: '2026-10-31', rows: [], totalFinal: 0 };
  // 画面を開いているあいだに端末 A が確定する
  run(c, `confirm = function(m){ CONFIRMS.push(m); if (/前の期間/.test(m)) CLOUD['tip_cf_F01_2026'] = { '2026-10-16': ${JSON.stringify(fin)} }; return answer; };`);
  await run(c, 'applyTipRaise()');
  assert.ok(c.CONFIRMS.some(m => /前の期間/.test(m)), 'the question was shown');
  assert.equal(plain(c.STORE.tip_requests).length, 0, 'nothing saved');
  assert.match(c.TOASTS.at(-1)[0], /確定済みです/);
  // 承認も同じ
  c.CLOUD = {}; c.STORE.tip_requests = [{ id: 'p', name: 'X', rate: 100, status: '申請中', date: '2026/11/01', store: 'F01' }];
  c.EL['tipfrom-p'] = { value: '2026-10-20' };
  await run(c, "approveTip('p', '承認')");
  assert.equal(plain(c.STORE.tip_requests)[0].status, '申請中');
  assert.match(c.TOASTS.at(-1)[0], /確定済みです/);
  // 2 回目に読めない：止める
  c.CLOUD = {}; let reads = 0;
  run(c, `var _o2 = _fetchOpValue; _fetchOpValue = function(k, a, b){ return (++__n > 1) ? Promise.resolve(undefined) : _o2(k, a, b); }; var __n = 0; confirm = function(m){ CONFIRMS.push(m); return true; };`);
  await run(c, "__n = 0; approveTip('p', '承認')");
  assert.equal(plain(c.STORE.tip_requests)[0].status, '申請中');
  assert.match(c.TOASTS.at(-1)[0], /読めませんでした/);
  // 読み直しのあいだにこの端末の記録が変わった（ほかの端末の決定が届いた）：古い写しで書かない
  run(c, `_fetchOpValue = function(k){ STORE.tip_requests = STORE.tip_requests.concat([{ id: 'q', name: 'X', rate: 80, status: '承認', date: '2026/11/02', decAt: 9 }]); return Promise.resolve(null); };`);
  run(c, `var __m = 0; var _o3 = _fetchOpValue; _fetchOpValue = function(k){ if (++__m > 1) return _o3(k); return Promise.resolve(null); };`);
  await run(c, "approveTip('p', '承認')");
  assert.equal(plain(c.STORE.tip_requests).find(x => x.id === 'p').status, '申請中');
  assert.match(c.TOASTS.at(-1)[0], /ほかの端末で変わりました/);
  assert.ok(plain(c.STORE.tip_requests).some(x => x.id === 'q'), 'the other device’s record stays');
  // 何も起きなければ保存する
  run(c, `_fetchOpValue = function(){ return Promise.resolve(null); };`);
  await run(c, "approveTip('p', '承認')");
  assert.equal(plain(c.STORE.tip_requests).find(x => x.id === 'p').status, '承認');
});

test('v1136：確定・解除はクラウドへ送る年ごとの入れ物に書く（解除は取り消しの印）・前の名前の記録は移し替えが済むまで見る', async () => {
  const c = app(HST(2026, 11, 2, 10));
  c.EMPS = [EMP({ name: 'X', firstWork: '2026-09-01' })];
  c.STORE.tip_requests = [];
  const fin = { status: '確定済み', from: '2026-10-16', to: '2026-10-31', rows: [], totalFinal: 0, at: '2026/11/01 09:00' };
  run(c, `setTipConfirm('F01', { from: '2026-10-16' }, ${JSON.stringify(fin)})`);
  const box = plain(c.STORE['tip_cf_F01_2026']);
  assert.equal(box['2026-10-16'].status, '確定済み');
  assert.equal(box['2026-10-16']._at, HST(2026, 11, 2, 10), 'stamped with the save time');
  assert.equal(run(c, `getTipConfirm('F01', { from: '2026-10-16' }).status`), '確定済み');
  run(c, `setTipConfirm('F01', { from: '2026-10-16' }, null)`);
  const del = plain(c.STORE['tip_cf_F01_2026'])['2026-10-16'];
  assert.equal(del._deleted, true); assert.ok(del._at > box['2026-10-16']._at, 'the undo is newer than the confirmation');
  assert.equal(run(c, `getTipConfirm('F01', { from: '2026-10-16' })`), null);
  // 前の名前の記録（この端末だけ）：移し替えが済むまでは見る・済んだら見ない
  c.STORE['tip_confirm_F02_2026-10-16'] = fin;
  c.MOVED = false; assert.equal(run(c, `getTipConfirm('F02', { from: '2026-10-16' }).status`), '確定済み');
  c.MOVED = true; assert.equal(run(c, `getTipConfirm('F02', { from: '2026-10-16' })`), null);
  // 新しい名前の取り消しの印は、前の名前の記録より先に見る
  c.MOVED = false; assert.equal(run(c, `getTipConfirm('F01', { from: '2026-10-16' })`), null);
});
