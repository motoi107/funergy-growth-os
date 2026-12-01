// v1245（UI案107・Moto さん 11/30「1A 2A 3A 4A 5A」）：2027 年の月別予算と、Q ごとの重点項目（Qコミット）の提出。
// 本物の index.html の関数を VM で動かす（合成データだけ）。画面の操作は tests/e2e-budget27/budget27-v1245.mjs（本物の Chromium）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(process.env.INDEX || new URL('../index.html', import.meta.url), 'utf8');
const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
function fnSrc(name) {
  let i = html.indexOf('\nfunction ' + name + '(');
  assert.ok(i >= 0, name); i++;
  let d = 0, k = html.indexOf('{', i);
  for (; k < html.length; k++) { if (html[k] === '{') d++; else if (html[k] === '}') { d--; if (!d) break; } }
  return html.slice(i, k + 1);
}
const block = html.slice(html.indexOf("var BQ27_FROM = '2027-01';"), html.indexOf('\nfunction getBudgetForMonth(storeId, ym){'));
const focusItems = html.slice(html.indexOf('var QB_FOCUS_ITEMS=['), html.indexOf('];', html.indexOf('var QB_FOCUS_ITEMS=[')) + 2);
const dowOf = k => ({ lunch: Array.from({ length: 7 }, (_, i) => ({ guests: 40 + i + k, spend: 24, orders: 0 })), dinner: Array.from({ length: 7 }, () => ({ guests: 90 + k, spend: 30, orders: 0 })), takeout: Array.from({ length: 7 }, () => ({ guests: 0, spend: 25, orders: 10 })) });

function load(opts = {}) {
  const st = { budgets: opts.budgets || [], app: opts.app || [], q: opts.q || {}, toasts: [], saved: 0 };
  const ctx = {
    console, JSON, Math, Object, Array, String, Number, RegExp, Date, Promise, Set, Map,
    curLang: 'ja', curRole: opts.role || 'sl', curRealRole: opts.role || 'sl', curStoreLogin: false,
    t: ja => ja, escapeHtml: s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    tStatus: s => s, STORES: [{ id: 'F01', name: 'Store A' }, { id: 'F02', name: 'Store B' }],
    myName: () => opts.me || 'Uma Doi', nowJP: () => '2026/12/01 10:00', todayJP: () => '2026/12/01',
    showToast: (m, k) => st.toasts.push([k, m]), window: {},
    getBudgets: () => JSON.parse(JSON.stringify(st.budgets)),
    saveBudgets: b => { st.budgets = JSON.parse(JSON.stringify(b)); st.saved++; return true; },
    ls: (k, d) => k === 'approvals' ? JSON.parse(JSON.stringify(st.app)) : k === 'q_budgets' ? JSON.parse(JSON.stringify(st.q)) : k === 'budgets_v2' ? JSON.parse(JSON.stringify(st.budgets)) : d,
    lsSet: (k, v) => { if (k === 'approvals') st.app = JSON.parse(JSON.stringify(v)); if (k === 'q_budgets') st.q = JSON.parse(JSON.stringify(v)); return true; },
    addApproval: o => { st.app.push(Object.assign({ id: 'ap' + Date.now(), status: 'pending' }, o)); },
    qbCanEdit: () => ['ceo','gm','office','am','sl','g4'].includes(ctx.curRole),
    mrCanSee: () => !!opts.mrSee, mrAuthKey: () => 'p:1', mrArr: v => Array.isArray(v) ? v : [], mrObj: v => (v && typeof v === 'object' && !Array.isArray(v)) ? v : {},
    mrAPI: async () => ({ submissions: [] }), renderPage: () => {}, curPage: 'meeting',
    daysOfYm: ym => { const [y, m] = ym.split('-').map(Number), n = new Date(y, m, 0).getDate(); return Array.from({ length: n }, (_, i) => { const d = ym + '-' + String(i + 1).padStart(2, '0'); return { date: d, dow: ['日','月','火','水','木','金','土'][new Date(y, m - 1, i + 1).getDay()] }; }); },
    getDailyActuals: () => ({}),
    dayBudgetFor: (b, date) => { if (b.days && b.days[date] != null && b.days[date] !== '') return Number(b.days[date]); const dw = new Date(date + 'T00:00:00').getDay(), i = (dw + 6) % 7, c = s => ((b.dow && b.dow[s] && b.dow[s][i]) || {}); return (c('lunch').guests || 0) * (c('lunch').spend || 0) + (c('dinner').guests || 0) * (c('dinner').spend || 0) + (c('takeout').orders || 0) * (c('takeout').spend || 0); },
    weekdayCountsForMonth: (y, m) => { const c = [0,0,0,0,0,0,0], n = new Date(y, m, 0).getDate(); for (let d = 1; d <= n; d++) { const j = new Date(y, m - 1, d).getDay(); c[j === 0 ? 6 : j - 1]++; } return c; },
    bizNow: () => new Date((opts.now || '2026-11-30') + 'T12:00:00'),
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  const names = ['_quarterMonths','budMon','_ymFromStamp','_budLegacyYm','_budGuessStatusYm','budStatusFor','budSetStatus','canEditBudget','budgetAuthorLabel','emptyDow',
    'verifyBudgetSaved','getQBudget','setQBudgetObj','_recAt','mergeMapByTime','_budTs','_dowHasReal','_monHasReal','_mergeBudMonths','budgetYM','budgetMonthOptions','_ymToOffset'];
  vm.runInContext(focusItems + '\nvar DOW=["月","火","水","木","金","土","日"];\nvar dailyMonthOffset=0;\n' + names.map(fnSrc).join('\n') + '\n' + block, ctx);
  return { ctx, st };
}
const run = (c, code) => vm.runInContext(code, c.ctx);

test('release markers are 1245 or later and aligned', () => {
  const av = (html.match(/const APP_VERSION = '(\d+)';/) || [])[1];
  assert.ok(Number(av) >= 1245, av);
  assert.match(sw, new RegExp("const SW_BUILD = '" + av + "';"));
});

test('27: the month selector offers this year and next year (2027-01..12); on the 30th a +3 offset is February, not March', () => {
  const c = load({ now: '2026-11-30' });
  const opts = run(c, 'budgetMonthOptions()').match(/<option[^>]*>[^<]*/g);
  assert.equal(opts.length, 24);
  assert.match(opts[12], /value="2".*2027年1月/); assert.match(opts[23], /value="13".*2027年12月/);
  run(c, 'dailyMonthOffset=3'); assert.deepEqual({ ...run(c, 'budgetYM()') }, { y: 2027, m: 2 });
  run(c, 'dailyMonthOffset=-9'); assert.deepEqual({ ...run(c, 'budgetYM()') }, { y: 2026, m: 2 });
  for (const [name, re] of [['budgetGuestsMonthly', /new Date\(d\.getFullYear\(\), d\.getMonth\(\)\+\(offset\|\|0\), 1\)/], ['budgetTakeoutMonthly', /, 1\)/], ['safeMonthStats', /, 1\)/], ['periodForOffset', /, 1\)/]])
    assert.match(fnSrc(name), re, name + ' uses day 1');
});

test('2A: a 2027 month is read only when submitted; drafts, unsubmitted entries and the store template are not read', () => {
  const c = load();
  const b = { storeId: 'F02', dow: dowOf(5), approvedBy: 'GM', months: {
    '2027-01': { dow: dowOf(1), days: { '2027-01-01': 0 }, status: 'GM承認待ち', sub: { ts: 5 }, submittedBy: 'Uma Doi', draft: { dow: dowOf(9), ts: 9 } },
    '2027-02': { dow: dowOf(2), status: '下書き' },
    '2027-03': { draft: { dow: dowOf(3), ts: 1 } },
    '2027-04': { dow: dowOf(4), status: '承認済み', approvedBy: 'GM' } } };
  c.ctx.__b = b;
  const v1 = run(c, "_bq27BudgetView(__b, 'F02', '2027-01')");
  assert.equal(v1.dow.lunch[0].guests, 41); assert.equal(v1.days['2027-01-01'], 0); assert.equal(v1._q27none, undefined);
  for (const ym of ['2027-02', '2027-03', '2027-05']) {
    const v = run(c, `_bq27BudgetView(__b, 'F02', '${ym}')`);
    assert.equal(v._q27none, true, ym); assert.equal(v.dow, null, ym); assert.equal(v.segments, null, ym); assert.equal(run(c, `budgetAuthorLabel(_bq27BudgetView(__b,'F02','${ym}'))`), '', ym);
  }
  assert.equal(run(c, "_bq27BudgetView(__b, 'F02', '2027-04')").dow.lunch[0].guests, 44, 'approved through the old flow before v1245 counts as submitted');
  assert.equal(run(c, "bq27On('2026-12')"), false); assert.equal(run(c, "bq27On('2027-01')"), true);
  // getBudgetForMonth sends 2027 to the view; 2026 keeps the old path
  const g = fnSrc('getBudgetForMonth');
  assert.ok(g.indexOf('_bq27BudgetView') > g.indexOf('BUDGET_MONTHLY[ym]') && g.indexOf('_bq27BudgetView') < g.indexOf('_b.months[ym]'));
});

test('28: completeness = budget (weekday or daily, 0 counts) + rationale ① ②; focus basis required; rejected/locked months block submit', () => {
  const c = load({ role: 'sl' });
  c.ctx.__b = { storeId: 'F02', months: {
    '2027-01': { draft: { dow: null, days: { '2027-01-01': 0 }, rationale: { basis: 'a', focus: 'b' }, ts: 1 } },
    '2027-02': { draft: { dow: dowOf(0), days: null, rationale: { basis: 'a', focus: '' }, ts: 1 } } } };
  let p = run(c, "bq27Plan(__b, 'F02', 2027, 1, null)");
  assert.deepEqual(JSON.parse(JSON.stringify(p.miss)), [{ ym: '2027-02', what: 'focus' }, { ym: '2027-03', what: 'budget' }, { ym: '2027-03', what: 'basis' }, { ym: '2027-03', what: 'focus' }, { ym: null, what: 'fbasis' }]);
  assert.deepEqual([...p.send], ['2027-01'], 'a month with only daily 0 entered is complete');
  c.ctx.__b.months['2027-02'].draft.rationale.focus = 'x';
  c.ctx.__b.months['2027-03'] = { dow: dowOf(0), status: '差し戻し', sub: { ts: 1 } };
  p = run(c, "bq27Plan(__b, 'F02', 2027, 1, { draft: { basis: 'axis', focusItems: [] } })");
  assert.deepEqual(JSON.parse(JSON.stringify(p.miss)), [{ ym: '2027-03', what: 'rejected' }]);
  c.ctx.__b.months['2027-03'] = { dow: dowOf(0), status: 'GM承認待ち', sub: { ts: 1 }, draft: { dow: dowOf(1), rationale: { basis: 'a', focus: 'b' }, ts: 2 } };
  p = run(c, "bq27Plan(__b, 'F02', 2027, 1, { draft: { basis: 'axis' } })");
  assert.deepEqual(JSON.parse(JSON.stringify(p.miss)), [{ ym: '2027-03', what: 'locked' }]);
  c.ctx.__b.months['2027-03'] = { dow: dowOf(0), status: '承認済み', sub: { ts: 1 } };
  p = run(c, "bq27Plan(__b, 'F02', 2027, 1, { status: 'committed', basis: 'axis', focusItems: ['repeat'] })");
  assert.equal(p.miss.length, 0); assert.deepEqual([...p.send], ['2027-01','2027-02']); assert.deepEqual([...p.keep], ['2027-03']); assert.equal(p.fNeed, false);
});

test('3A / 30: submitting copies the saved drafts, sets GM承認待ち, one approval per month with distinct ids; pressing again adds nothing', () => {
  const w = { dow: dowOf(0), days: { '2027-01-01': 0, '2027-01-02': 7000 }, rationale: { basis: 'B', focus: 'F' }, at: '2026/12/01 09:00', by: 'Uma Doi', ts: 3 };
  const c = load({ role: 'sl', budgets: [{ storeId: 'F02', dow: dowOf(7), months: { '2027-01': { draft: w }, '2027-02': { draft: { ...w, days: null } }, '2027-03': { dow: dowOf(3), rationale: { basis: 'x', focus: 'y' }, status: '下書き' } } }],
    app: [{ id: 'old', type: '予算', ref: 'F02', status: 'pending', ym: '2027-03' }], q: { F02_2027Q1: { draft: { focusItems: ['repeat'], basis: 'axis', focus: '', ts: 2 }, q27: 1 } } });
  assert.equal(run(c, "bq27SubmitMonths('F02', 2027, 1)"), true);
  const m = c.st.budgets[0].months;
  for (const ym of ['2027-01','2027-02','2027-03']) { assert.equal(m[ym].status, 'GM承認待ち', ym); assert.equal(m[ym].draft, undefined, ym); assert.equal(m[ym].sub.q, '2027Q1'); }
  assert.deepEqual(m['2027-01'].days, { '2027-01-01': 0, '2027-01-02': 7000 }); assert.equal(m['2027-02'].days, null);
  assert.equal(JSON.stringify(c.st.budgets[0].dow), JSON.stringify(dowOf(7)), 'the store template is not touched');
  const ap = c.st.app.filter(a => a.type === '予算' && a.ref === 'F02');
  assert.equal(ap.length, 3, 'the pending March request is updated, not duplicated');
  assert.equal(new Set(ap.map(a => a.id)).size, 3);
  assert.deepEqual(ap.map(a => a.ym).sort(), ['2027-01','2027-02','2027-03']);
  const saved = c.st.saved;
  assert.equal(run(c, "bq27SubmitMonths('F02', 2027, 1)"), true);
  assert.equal(c.st.saved, saved, 'nothing left to send: no write'); assert.equal(c.st.app.length, 3);
  c.ctx.curRole = 'crew';
  c.st.budgets[0].months['2027-04'] = { draft: w };
  assert.equal(run(c, "bq27SubmitMonths('F02', 2027, 2)"), false, 'crew cannot submit');
});

test('4A: focus items are submitted as versions; the previous version is kept; nothing new without a draft', () => {
  const c = load({ q: { F02_2027Q1: { q27: 1, draft: { focusItems: ['repeat','ppa','nope'], basis: 'axis 1', focus: '', ts: 1 } } } });
  let r = run(c, "bq27WriteFocus('F02', 2027, 1)");
  assert.equal(r.ok, true); assert.equal(r.no, 1);
  let q = c.st.q.F02_2027Q1;
  assert.equal(q.status, 'committed'); assert.deepEqual(q.focusItems, ['repeat','ppa']); assert.equal(q.draft, undefined);
  r = run(c, "bq27WriteFocus('F02', 2027, 1)"); assert.equal(r.same, true); assert.equal(c.st.q.F02_2027Q1.sub.no, 1);
  c.st.q.F02_2027Q1.draft = { focusItems: ['review'], basis: 'axis 2', focus: '', ts: 99 };
  r = run(c, "bq27WriteFocus('F02', 2027, 1)");
  q = c.st.q.F02_2027Q1;
  assert.equal(q.sub.no, 2); assert.equal(q.basis, 'axis 2'); assert.deepEqual(q.subHist.map(s => s.no), [1]); assert.equal(q.subHist[0].basis, 'axis 1');
  // a commit made with the old Quarterly before v1245 counts as version 1
  const c2 = load({ q: { F02_2027Q1: { status: 'committed', focusItems: ['lunch'], basis: 'old', committedAt: '2026/11/01', draft: { focusItems: ['dinner'], basis: 'new', ts: 5 } } } });
  assert.equal(run(c2, "bq27WriteFocus('F02', 2027, 1)").no, 2);
  assert.equal(c2.st.q.F02_2027Q1.subHist[0].basis, 'old');
});

test('2A / 31: readers (meeting, mid-review, Quarterly, dashboard) see only the submitted Q commit from 2027; 2026 unchanged', () => {
  const c = load({ q: { F02_2026Q4: { status: 'draft', focusItems: ['repeat'], basis: 'x' }, F02_2027Q1: { q27: 1, status: 'committed', focusItems: ['ppa'], basis: 'v1', sub: { no: 1 }, draft: { focusItems: ['review'], basis: 'v2', ts: 9 }, focusNotes: { staff: [{ text: 'n' }] } }, F02_2027Q2: { status: 'draft', focusItems: ['lunch'], basis: 'legacy draft' } } });
  assert.deepEqual(run(c, "getQBudgetView('F02', 2026, 4)").focusItems, ['repeat'], '2026 is read as before');
  const v1 = run(c, "getQBudgetView('F02', 2027, 1)"); assert.deepEqual(v1.focusItems, ['ppa']); assert.equal(v1.basis, 'v1');
  const v2 = run(c, "getQBudgetView('F02', 2027, 2)"); assert.equal(v2.focusItems, undefined); assert.equal(v2._unsub, true);
  assert.equal(run(c, "bq27QState('F02', 2027, 2)"), 'draft'); assert.equal(run(c, "bq27QState('F02', 2027, 3)"), 'none');
  for (const name of ['qcFocusRows', 'renderQcFocus', 'mrLiveSnap', 'qcCommitStatusCard']) assert.match(fnSrc(name), /getQBudgetView/, name);
  assert.match(fnSrc('renderQcPromise'), /_bq27QuarterlyPromise/);
  assert.match(fnSrc('mrLiveSnap'), /q = Math\.ceil\(\+ym\.slice\(5,7\) \/ 3\)/, 'months 1–3 → Q1, April → Q2');
});

test('merge: submitted version by number, newest draft unless older than the last submission, notes from both, _at max', () => {
  const c = load();
  const a = { q27: 1, status: 'committed', sub: { no: 2, ts: 20, basis: 'v2', focusItems: ['ppa'] }, subHist: [{ no: 1, ts: 10 }], draft: { ts: 15 }, focusNotes: { staff: [{ ym: '2027-01', text: 'a', at: '2027/01/10' }] }, _at: 20 };
  const b = { q27: 1, status: 'committed', sub: { no: 1, ts: 10, basis: 'v1' }, draft: { ts: 25, basis: 'later' }, focusNotes: { staff: [{ ym: '2027-02', text: 'b', at: '2027/02/10' }] }, _at: 25 };
  c.ctx.__a = a; c.ctx.__b2 = b;
  const m = run(c, "mergeMapByTime({ k: __a }, { k: __b2 }).k");
  assert.equal(m.sub.no, 2); assert.equal(m.basis, 'v2'); assert.deepEqual(JSON.parse(JSON.stringify(m.subHist.map(s => s.no))), [1]);
  assert.equal(m.draft.ts, 25); assert.deepEqual(JSON.parse(JSON.stringify(m.focusNotes.staff.map(x => x.text))), ['a', 'b']); assert.equal(m._at, 25);
  c.ctx.__b2.draft = { ts: 12 };   // a stale device still holding a draft from before the last submission
  assert.equal(run(c, "mergeMapByTime({ k: __a }, { k: __b2 }).k").draft, undefined);
  // budgets: a month's draft survives the content-wins rule; a draft older than the submission is dropped
  const live = { dow: dowOf(0), status: '下書き', _ts: 1 }, dr = { draft: { ts: 50, dow: dowOf(2) }, _ts: 50 };
  c.ctx.__c = { '2027-03': live }; c.ctx.__l = { '2027-03': dr };
  const mm = run(c, "_mergeBudMonths(__c, __l)['2027-03']");
  assert.equal(mm.status, '下書き'); assert.equal(mm.draft.ts, 50);
  c.ctx.__c = { '2027-01': { dow: dowOf(0), status: 'GM承認待ち', sub: { ts: 60 }, _ts: 60 } }; c.ctx.__l = { '2027-01': { dow: dowOf(0), draft: { ts: 50 }, _ts: 50 } };
  assert.equal(run(c, "_mergeBudMonths(__c, __l)['2027-01']").draft, undefined);
});

test('5A: the meeting shows mid-review records only to people who can see mid-month reviews, and only reads (get)', async () => {
  const c = load({ mrSee: false });
  assert.match(run(c, "bq27MrFooterHtml('F02', '2027-02', ['repeat'])"), /中間レビューを見られる人にだけ出ます/);
  assert.equal(run(c, "bq27MrItemHtml('F02', '2027-02', 'repeat')"), '');
  const calls = [];
  const c2 = load({ mrSee: true });
  c2.ctx.mrAPI = async p => { calls.push(p); return { submissions: [{ no: 1, body: { focus: { repeat: { status: 'late' } } } }, { no: 2, at: 'x', by: 'Uma', body: { focus: { repeat: { status: 'ok', done: 'D', remaining: 'R', next: 'N', owner: 'O' } } } }] }; };
  c2.ctx.MR_FST = [['ok','順調','On track','ok'],['late','遅延','Late','warn'],['done','完了','Done','ok'],['help','支援必要','Needs help','miss']];
  run(c2, "bq27MrGet('F02', '2027-02')"); await new Promise(r => setTimeout(r, 20));
  const h = run(c2, "bq27MrItemHtml('F02', '2027-02', 'repeat')");
  assert.match(h, /順調/); assert.match(h, /2 月 の中間レビュー（提出版 2）/); assert.match(h, /実施：D／課題：R／次：N／担当：O/);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [{ action: 'get', env: 'live', ym: '2027-02', store_id: 'F02' }]);
});

test('guarded save: the Q submit is a v1101 writer and is wrapped for view-only pages; drafts go through bbSave', () => {
  const W = html.slice(html.indexOf('const WRITERS = ['), html.indexOf('];', html.indexOf('const WRITERS = [')));
  assert.match(W, /'bq27SubmitMonths'/);
  const R = html.slice(html.indexOf('var RO_WRAP = ['), html.indexOf('];', html.indexOf('var RO_WRAP = [')));
  assert.match(R, /'bq27SubmitMonths'/);
  const s = fnSrc('bbSave');
  assert.ok(s.indexOf('_bq27SaveDraftIn') < s.indexOf('budPinLegacyMonth(b, _ymStr)'), 'a 2027 month never touches the template or pins');
  const d = fnSrc('_bq27SaveDraftIn');
  assert.doesNotMatch(d, /b\.dow\s*=/); assert.doesNotMatch(d, /addApproval|addNotif|budSetStatus/);
});
