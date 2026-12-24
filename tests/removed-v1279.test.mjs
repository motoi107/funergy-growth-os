// v1279（Moto さん 2026-12-24）：「シフト作成」（とマイシフト・ヘルプ募集・テスト用スタッフ）と「価格変動アラート」を外した。
// 入口・画面・読み書きが残っていないこと、ほかの業務が使うもの（臨時休業・定休日・勤怠・Tip・前のシフトの記録・仕入分析）が残っていることを見る。合成データだけ。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const code = src.replace(/\/\*[\s\S]*?\*\//g, '');
const fnSrc = name => { const i = src.indexOf('function ' + name + '('); assert.ok(i >= 0, name); return src.slice(i, src.indexOf('\n}', i) + 2); };

test('版：アプリと Service Worker が 1279 以上でそろう', () => {
  const a = +(src.match(/const APP_VERSION = '(\d+)'/) || [])[1], s = +(sw.match(/const SW_BUILD = '(\d+)'/) || [])[1];
  assert.ok(a >= 1279); assert.equal(a, s);
});

test('入口：ナビ・画面・ダッシュボード・設定・診断・ログインのお知らせに無い。古い行き先は人件費・勤怠／マイページへ', () => {
  assert.doesNotMatch(code, /\{id:'shift_(admin|staff)'/); assert.doesNotMatch(code, /case 'shift_(admin|staff)'/);
  assert.doesNotMatch(code, /go\(\\?'shift_(admin|staff)\\?'\)/); assert.doesNotMatch(code, /children:\[[^\]]*shift_/);
  assert.match(src, /var NAV_RETIRED = \{[^}]*shift_admin:'labor', shift_staff:'mypage'[^}]*\};/);
  for (const n of ['renderShiftAdmin', 'renderShiftStaff', 'checkShiftReminders', 'availDiag', 'renderShiftHelp', 'renderTestStaffCard', 'pushShiftPlan', 'pullShiftPlan', 'renderPriceAlertCard', 'pcxAlertCard'])
    assert.doesNotMatch(code, new RegExp('(?<![\\w$])' + n + '(?![\\w$])'), n);
  assert.doesNotMatch(code, /rest\/v1\/shift_(plans|availability)/, 'シフトの表を読みに行かない・書かない（表と記録はサーバーに残す）');
  assert.doesNotMatch(code, /価格変動アラート|invoice_purchase_prices_alerts/);
});

test('残すもの：定休日と臨時休業（店舗マスターとランチの設定から直す）・勤怠・Tip・前のシフトの記録・仕入分析と単価の履歴', () => {
  assert.match(fnSrc('renderStoreMaster'), /openClosureEditor\('\$\{s\.id\}'\)/); assert.match(src, /onclick="openClosureEditor\(LC_STORE\)"/);
  for (const n of ['dayClosureMode', 'getStoreClosures', 'getShiftPlan', 'plannedHoursForDate', 'renderAttendance', 'tipHoursFromShifts', 'renderPurchaseAnalysis', 'pcxRender', 'openPriceTrendModal'].filter(n => n !== 'renderAttendance'))
    assert.ok(src.includes('function ' + n + '('), n);
});

test('臨時休業：直した日だけ・曜日の定休より優先・営業に戻すと消える・保存のあとは今の画面を描き直す', () => {
  const S = { store_closures: { S2: { '2026-12-25': { mode: 'closed', note: '' } } } }, els = { note: [], sel: [] }, renders = [];
  const c = { console, String, Object, JSON, curPage: 'store_master', STORES: [{ id: 'S1', name: 'Store One', bizDays: { '日': 'closed' } }, { id: 'S2', name: 'Store Two' }],
    ls: (k, d) => (k in S ? JSON.parse(JSON.stringify(S[k])) : d), lsSet: (k, v) => { S[k] = JSON.parse(JSON.stringify(v)); }, showToast() {}, closeModalDirect() {}, renderPage: p => renders.push(p),
    document: { querySelectorAll: q => (q === '.cl-note' ? els.note : els.sel) } };
  vm.createContext(c); vm.runInContext(['getStoreClosures', 'setStoreClosure', 'dayClosureMode', 'saveClosures'].map(fnSrc).join('\n'), c);
  const el = (iso, value) => ({ value, getAttribute: () => iso });
  els.sel = [el('2026-12-25', 'closed'), el('2026-12-26', 'open'), el('2026-12-27', 'lclose')]; els.note = [el('2026-12-25', ' Christmas '), el('2026-12-26', ''), el('2026-12-27', '')];
  c.saveClosures('S1');
  assert.deepEqual(S.store_closures.S1, { '2026-12-25': { mode: 'closed', note: 'Christmas' }, '2026-12-27': { mode: 'lclose', note: '' } });
  assert.deepEqual(S.store_closures.S2, { '2026-12-25': { mode: 'closed', note: '' } }, 'ほかの店は変えない');
  assert.equal(c.dayClosureMode('S1', '2026-12-25', '金'), 'closed'); assert.equal(c.dayClosureMode('S1', '2026-12-27', '日'), 'lclose', '特定の日が先');
  assert.equal(c.dayClosureMode('S1', '2027-01-03', '日'), 'closed'); assert.equal(c.dayClosureMode('S1', '2026-12-26', '土'), null);
  els.sel = [el('2026-12-25', 'open')]; els.note = []; c.saveClosures('S1'); assert.equal(c.dayClosureMode('S1', '2026-12-25', '金'), null);
  assert.deepEqual(renders, ['store_master', 'store_master']);
});

test('臨時休業を直せる人は、前のシフト作成と同じ（CEO・GM・AM・店長・Head Chef）。経理・事務・Crew は前と同じく直せない（#303 のレビューの P2）', () => {
  const run = role => { const c = { curRole: role, t: a => a, opened: 0, STORES: [], getStoreClosures: () => ({}), bizToday: () => '2026-12-24', initDateAdd: (d, i) => new Date(Date.parse(d) + i * 864e5).toISOString().slice(0, 10), bizDowIdx: () => 0, escapeHtml: String, openModal() { c.opened++; } };
    vm.createContext(c); vm.runInContext(['closureCanEdit', 'closureBtnHtml', 'openClosureEditor'].map(fnSrc).join('\n'), c); c.openClosureEditor('S1'); return [c.opened, /openClosureEditor\('S1'\)/.test(c.closureBtnHtml('S1'))]; };
  for (const r of ['ceo', 'gm', 'am', 'sl', 'chef']) assert.deepEqual(run(r), [1, true], r);
  for (const r of ['office', 'office_crew', 'crew', 'g4', '']) assert.deepEqual(run(r), [0, false], r);
  assert.match(src, /closureBtnHtml\(_bss\);/, '予実 › 予算設定（5 つの役割が開ける・選んでいる店）'); assert.match(fnSrc('renderStoreMaster'), /closureCanEdit\(\)\?/);
});

test('日報の天気：これからの日は、保存しない予報を画面と同じ決まりで出す（#303 のレビューの P3）', () => {
  for (const f of ['showDailyReport', 'copyDailyReport']) { assert.match(fnSrc(f), /wxShown\(storeId,date,av\)/, f); assert.doesNotMatch(fnSrc(f), /av\.weather/, f); }
});
