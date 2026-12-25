// v1280（UI案122・Moto さん 2026-12-24）：店と期間の切り替えを 1 か所に（FUNERGY_SW）。index.html の本物の部品を VM で動かす（合成の値だけ・通信なし）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const SW = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const block = src.slice(src.indexOf('/* ==== FUNERGY_SW start'), src.indexOf('/* ==== FUNERGY_SW end ==== */'));
const fn = n => { const i = src.indexOf('\nfunction ' + n + '('); assert.ok(i >= 0, n); const e = src.indexOf('\n', i + 1), one = src.slice(i + 1, e); if (one.trimEnd().endsWith('}') && (one.match(/\{/g) || []).length === (one.match(/\}/g) || []).length) return one; return src.slice(i + 1, src.indexOf('\n}', i + 1) + 2); };
const STORES = [{ id: 'F01', name: 'Store A', color: '#111' }, { id: 'F02', name: 'Store <b>B</b>', color: '#222' }, { id: 'F05', name: 'Store C', color: '#333' }];

function world(o = {}) {
  const el = id => ({ id, innerHTML: '', classList: { s: new Set(), add(x) { this.s.add(x); }, remove(x) { this.s.delete(x); }, toggle(x, y) { y ? this.s.add(x) : this.s.delete(x); } }, querySelector: () => null, firstChild: null });
  const E = { 'sw-bar': el('sw-bar'), 'app-shell': el('app-shell') }, calls = [], warns = [];
  const c = { console: { ...console, warn: (...a) => warns.push(a.join(' ')) }, Date, Math, String, Number, Object, JSON, E, calls, curLang: o.lang || 'ja', curRole: 'role' in o ? o.role : 'gm', curStore: o.store || 'ALL', curStoreLogin: false, curPage: 'dashboard', NOWYM: '2026-12',
    t: (a, b) => (c.curLang === 'en' ? b : a), escapeHtml: s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    document: { getElementById: i => E[i] || null, addEventListener() {}, createElement: () => el(''), body: { appendChild() {} } }, setTimeout: f => { c.later.push(f); return 1; }, clearTimeout() {}, later: [],
    curYm: () => c.NOWYM, _ymToOffset: ym => { const [a, b] = c.NOWYM.split('-').map(Number), [y, m] = ym.split('-').map(Number); return (y - a) * 12 + (m - b); },
    activeStores: () => STORES, sortByLoginOrder: x => x, ROLE_CONFIG: { gm: { allStores: true }, ceo: { allStores: true }, office: { allStores: true }, sl: {}, crew: {} }, myAmStores: () => ['F02'], _bStoreAbbr: s => s.id, soloStoreId: k => (c._soloSel[k] || (c.curStore !== 'ALL' && c.curStore !== 'OFFICE' ? c.curStore : 'F01')), _soloSel: {},
    renderPage: p => { calls.push(['render', p]); c.FUNERGY_SW.before(p); }, loadMonthAndRerender: (y, p) => calls.push(['load', y, p]), switchStore: id => { c.curStore = id; calls.push(['store', id]); },
    mdCanOpen: () => true, mdState: { period: 'month', ym: null, mode: 'm' }, budgetTab: 'daily', _budgetStore: 'ALL', dailyMonthOffset: 0, attMonthOffset: 0, _qbY: null, _qbQ: null, _apY: null, _qEnsure() { if (c._qbY == null) { c._qbY = 2026; c._qbQ = 4; } }, _apEnsureY() { if (c._apY == null) c._apY = 2026; }, AP_YEAR_MIN: 2026, _apYearMax: () => 2027,
    _pdMonthOff: 0, _pdOpen: {}, laborDetailWeek: '', tipPeriodMonth: 0, acctExportMonth: 0, msPeriod: 'month', msOffset: 0, _anaY: null, _anaQ: null, _anaEnsure() { if (c._anaY == null) { c._anaY = 2026; c._anaQ = 4; } }, invYm: () => c.INV, INV: '2026-11', invSetYm: y => { c.INV = y; calls.push(['inv', y]); },
    k2SysYmOptions: () => Array.from({ length: 14 }, (_, i) => { const d = new Date(Date.UTC(2026, 11 - i, 1)); return d.toISOString().slice(0, 7); }), k2SysYmSel: () => c._k2SysYm, _hrYear: 2026, _lc: {}, _acSub: 'dash', _initStore: '', _initSel: '', mnState: () => (c._mn = c._mn || {}), recipeOwnerKey: x => x };
  c.window = c; c.globalThis = c; c.addEventListener = () => {}; vm.createContext(c); vm.runInContext(block, c);
  const go = p => { c.curPage = p; c.renderPage(p); };
  return { c, warns, S: c.FUNERGY_SW, go, bar: () => { c.FUNERGY_SW.draw(); return E['sw-bar'].innerHTML; }, off: () => E['app-shell'].classList.s.has('sw-off'), calls };
}
const text = h => h.replace(/<span class="sw-s">[^<]*<\/span>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

test('版 1280 以上（アプリと SW が同じ）', () => { const v = /const APP_VERSION = '(\d+)'/.exec(src)[1]; assert.ok(+v >= 1280); assert.equal(/const SW_BUILD = '(\d+)'/.exec(SW)[1], v); });

test('one bar: stores on the left, 月別・クオーター・年 and ‹ › on the right; names are text, not HTML', () => {
  const w = world(); w.go('dashboard'); const h = w.bar();
  assert.match(text(h), /^全店 Store A Store &lt;b&gt;B&lt;\/b&gt; Store C 本部 .*‹ 2026年12月 › 月別 クオーター 年$/); assert.ok(!h.includes('<b>B</b>'));
  assert.match(h, /disabled class="" aria-pressed="false" onclick="FUNERGY_SW\.mode\('y'\)"/, 'the dashboard has no year view: shown, not pressable');
});

test('a page keeps its own way of counting months: the bar only sets it before the page is drawn', () => {
  const w = world(); w.go('dashboard'); w.S.step(-1);
  assert.equal(w.c.mdState.ym, '2026-11'); assert.equal(w.c.mdState.period, 'prev');
  w.go('labor'); assert.equal(w.c.attMonthOffset, -1); w.go('tip'); assert.equal(w.c.tipPeriodMonth, -1); w.go('budget'); assert.equal(w.c.dailyMonthOffset, -1); w.go('monthly'); assert.equal(w.c.msOffset, -1); assert.equal(w.c.msPeriod, 'month');
  assert.deepEqual(w.calls.filter(x => x[0] === 'load'), [['load', '2026-11', 'dashboard']], 'only the pressed change loads a month');
});

test('quarter: kept across pages; a page without it opens the month and says why; back to a page with it, still the quarter', () => {
  const w = world(); w.go('dashboard'); w.S.mode('q'); assert.equal(w.c.mdState.mode, 'q'); assert.match(text(w.bar()), /2026年 Q4（10〜12月）/);
  w.go('labor'); assert.equal(w.c.attMonthOffset, 0); assert.match(text(w.bar()), /勤怠は月ごとに見ます ‹ 2026年12月/);
  w.go('budget'); assert.equal(w.c.budgetTab, 'quarter'); assert.deepEqual([w.c._qbY, w.c._qbQ], [2026, 4]); w.S.step(-1); assert.deepEqual([w.c._qbY, w.c._qbQ], [2026, 3]);
  w.S.mode('y'); assert.equal(w.c.budgetTab, 'annual'); assert.equal(w.c._apY, 2026); w.go('dashboard'); assert.equal(w.c.mdState.mode, 'm', 'no year on the dashboard: a month');
});

test('the bar and the page never differ at the limits: next year on 予実 only, the oldest month of a page, and the month comes back', () => {
  const w = world(); w.go('budget'); w.S.pick('2027-12'); assert.equal(w.c.dailyMonthOffset, 12); assert.match(w.bar(), /aria-label="次へ" disabled/); w.S.pick('2028-01'); assert.equal(w.c.dailyMonthOffset, 12, 'not past next December');
  w.go('purchase'); assert.equal(w.c.dailyMonthOffset, 0); assert.match(text(w.bar()), /‹ 2026年12月 ›/); w.go('budget'); assert.equal(w.c.dailyMonthOffset, 12, 'what was picked is not lost by passing another page');
  w.S.mode('y'); w.S.step(-1); assert.equal(w.c._apY, 2026); assert.match(w.bar(), /aria-label="前へ" disabled/); w.S.step(-1); assert.equal(w.c._apY, 2026);
  const k = world(); k.go('kpi_master'); k.c._kpiTab = 'manual'; k.S.toMonth('2026-08'); assert.equal(k.c._kpiManualOffset, -1); assert.match(text(k.bar()), /‹ 2026年11月 ›/, 'the manual tab has this month and last month only: the bar says so');
});

test('a page opened on a month from another page (a link) keeps that month', () => {
  const w = world(); w.go('budget'); w.go('dashboard'); w.c.budgetTab = 'setup'; w.c.dailyMonthOffset = -4; w.go('budget');
  assert.equal(w.c.dailyMonthOffset, -4); assert.match(text(w.bar()), /予算は月ごとに入れます ‹ 2026年8月 ›/);
});

test('棚卸し keeps its own month (last month until the 25th); the bar moves it without touching the others', () => {
  const w = world(); w.go('dashboard'); w.go('inventory'); assert.match(text(w.bar()), /‹ 2026年11月 ›/); w.S.step(-1); assert.deepEqual(w.calls.at(-1), ['inv', '2026-10']); w.go('dashboard'); assert.equal(w.c.mdState.ym, '2026-12'); assert.deepEqual(w.warns, [], 'never pushed a month it does not take');
});

test('stores: the same rule as before for each person; one store at a time pages; the old in-page pickers are gone', () => {
  assert.match(text(world({ role: 'am' }).bar()), /^全店 Store &lt;b&gt;B/); const sl = world({ role: 'sl', store: 'F01' }); sl.go('mypage'); assert.ok(sl.off(), 'one store and no period: no bar'); sl.go('labor'); assert.ok(!sl.off()); assert.ok(!sl.bar().includes("store('F02')"));
  const w = world(); w.go('tip'); assert.match(w.bar(), /class="sw-st" disabled title="この画面は 1 店ずつです"[^>]*onclick="FUNERGY_SW\.store\('ALL'\)"/); w.S.store('F05'); assert.equal(w.c._soloSel.tip, 'F05'); assert.equal(w.c.curStore, 'ALL', 'from 全店 only this page changes');
  w.go('dashboard'); w.S.store('F02'); assert.equal(w.c.curStore, 'F02');
  for (const f of ['bStoreChips', 'pageStoreTabs', 'soloStoreBar', 'soloStoreHint']) assert.match(fn(f), /FUNERGY_SW\.on\(\)\) return ''/, f);
});

test('the accounting center uses the rule of the screen shown inside it', () => {
  const w = world(); w.c._acSub = 'purchase'; w.go('acct_center'); w.S.step(-1); assert.equal(w.c._pdMonthOff, -1); w.c._acSub = 'tip'; w.go('acct_center'); assert.equal(w.c.tipPeriodMonth, -1);
  w.c._acSub = 'qb'; w.go('acct_center'); w.S.mode('q'); assert.deepEqual([...w.S.months()], ['2026-10', '2026-11', '2026-12']); w.c._acSub = 'all'; w.go('acct_center'); assert.match(text(w.bar()), /この画面は期間で変わりません/);
});

test('English, a new month at midnight, and signing out', () => {
  const w = world({ lang: 'en' }); w.go('dashboard'); assert.match(text(w.bar()), /^All .* HQ .*‹ Dec 2026 › Month Quarter Year$/);
  w.c.NOWYM = '2027-01'; w.go('labor'); w.go('dashboard'); assert.equal(w.c.mdState.ym, '2027-01', 'who was on “this month” is on the new month');
  w.S.mode('q'); w.S.reset(); assert.equal(w.S._t.S().mode, 'm'); assert.equal((src.match(/FUNERGY_SW\.reset\(\); if\(window\.FUNERGY_NAV\) FUNERGY_NAV\.closeSheet\(\)/g) || []).length, 1, 'signing out (one copy from v1281)');
  w.c.curRole = ''; assert.equal(w.bar(), ''); assert.ok(w.off());
});

test('管理者ページの PL：店と年は 1 段・選べない店は押せない・PL表と予算で同じ店', () => {
  const c = { console, t: a => a, escapeHtml: s => String(s).replace(/</g, '&lt;'), _plaSub: 'table', _hqScope: 'ALL', _plTrendScope: 'ALL', activeStores: () => STORES, sortByLoginOrder: x => x, plTrendScopes: () => [{ id: 'F01', label: 'Store A' }, { id: 'F03+F03-G', label: 'Waikiki' }], plaYearNow: () => 2026, _secRerender() {} };
  vm.createContext(c); vm.runInContext("var _plaStore='ALL';\n" + ['plaBarIds', 'plaStoreSync', 'plaStoreSet', 'plaBarHtml'].map(fn).join('\n'), c);
  c.plaStoreSet('F01'); let h = c.plaBarHtml(); assert.equal(c._plTrendScope, 'F01'); assert.match(h, /disabled title="この店の PL はまだありません" data-id="F02"/); assert.match(h, /data-id="F03\+F03-G"[^>]*>Waikiki/);
  c._plaSub = 'budget'; h = c.plaBarHtml(); assert.equal(c._hqScope, 'F01'); c.plaStoreSet('F03+F03-G'); c.plaBarHtml(); assert.equal(c._hqScope, 'ALL', 'no head-office budget of a closed pair: all stores, and the bar shows it');
  c._plaSub = 'trend'; h = c.plaBarHtml(); assert.match(h, /disabled title="この表は全店です" data-id="F01"/); assert.equal((h.match(/plaYearNav\(/g) || []).length, 2);
  assert.doesNotMatch(src, /hqSetYear|hqSetScope|renderPlScopeBar/);
});

test('ワークセンター：帯の店で絞るのは「全件」と「過去ログ」だけ。自分の番・自分の申請は隠さない。1 店の人は絞らない', () => {
  const i = src.indexOf('  function barOn(){ return !!(W.FUNERGY_SW'), body = src.slice(i, src.indexOf('  W.wrStoreFollow =', i)); assert.ok(i > 0 && body.length > 200);
  const f = (view, store, all = true, on = true) => { const c = { W: { FUNERGY_SW: { on: () => on, canAll: () => all } }, S: { view, flt: { store: 'OLD' } }, curStore: store }; vm.createContext(c); return vm.runInContext(body + '\nfltStore()', c); };
  assert.deepEqual([f('todo', 'F01'), f('mine', 'F01'), f('team', 'F01'), f('history', 'F05'), f('team', 'ALL'), f('team', 'OFFICE'), f('team', 'F01', false), f('todo', 'F01', true, false)], ['', '', 'F01', 'F05', '', '---', '', 'OLD']);
});

test('中間レビュー：開いている人にだけ月が出て、書きかけの保存を待つ今までの口（mrSetYm）で動く。6 か月前まで', () => {
  const w = world(); w.go('mid_review'); assert.match(text(w.bar()), /この画面は期間で変わりません/);
  let ym = '2026-12'; Object.assign(w.c, { _mr: { who: { flags: { private: true } }, view: null }, mrYm: () => ym, mrSetYm: y => { ym = y; } }); assert.match(text(w.bar()), /レビューは月ごとです ‹ 2026年12月/); for (let i = 0; i < 9; i++) w.S.step(-1); assert.equal(ym, '2026-07');
  assert.match(w.bar(), /aria-label="前へ" disabled/); w.go('dashboard'); assert.equal(w.c.mdState.ym, '2026-12', 'other pages keep theirs');
});

test('従業員マスターの点検はたたむ。対応のある数は閉じていても出す', () => {
  const c = { console, window: {}, t: a => a }; vm.createContext(c); vm.runInContext(fn('smChkFold'), c);
  const todo = c.smChkFold('<div class="sm-chk"><div class="card" data-clear></div><div class="card" style="x"></div><div class="card"></div></div>'); assert.match(todo, /対応 2/); assert.doesNotMatch(todo, / open/); assert.match(c.smChkFold('<div class="card" data-clear></div>'), /対応なし/); assert.equal(c.smChkFold('<div class="sm-chk"></div>'), '');
});

test('予実の日別は 1 日から並べる（Moto さん 12/24「３ B」）。まだ来ていない日だけ下に 1 行でまとめる・ランチとディナーは最初から', () => {
  const at = src.indexOf("_futRows = _futA.join('');"), after = src.indexOf('<tr class="bud-fold"', at); assert.ok(at > 0 && after > at); assert.match(src.slice(at, after), /^_futRows = _futA\.join\(''\); html \+= _rowsH\.join\(''\);/); assert.doesNotMatch(src, /_rowsH\.reverse|BUD_NEW_FIRST/);
});
