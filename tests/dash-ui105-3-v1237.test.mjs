// v1237（UI案105 ③・Moto さん 11/28「1 Management Dashboard と取得時刻で１行・2 はい・3 はい・4 今のまま・5 今のまま・6 はい」）。
// index.html の本物の関数を VM で動かす（合成の値だけ）。確かめること：
//  ③-1 見出しは「Management Dashboard」の 1 行に取得時刻（今と同じ部品）。上の「Management Console」と画面の上の取得時刻の帯は出さない
//  ③-2 最初の 4 枚に行き先（開ける画面だけ）
//  ③-3 要注意の店：今の判定で未達の店だけ、売上の差の小さい順（新しい計算なし）
//  ③-6 エラーセンター：種類ごとにまとめる（件数・店の数・いちばん重い札）
//  ③-4・③-5：店のカードと「予算を登録する」の文は変えない／今週は作らない（W1「今週は廃止」）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const fn = name => { const i = src.indexOf('\nfunction ' + name + '('); assert.ok(i >= 0, name); return src.slice(i + 1, src.indexOf('\n}', i + 1) + 2); };
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

test('③-1: one line — Management Dashboard, who, scope, the fetch times (same chips) and the last sales sync; no Management Console heading on the page; no second strip on top', () => {
  const c = { console, mdState: { period: 'month' }, curUserName: 'Ren Ito', escapeHtml: esc, t: ja => ja,
    mdLastSalesDate: () => '2026-11-27', mdRoleLabel: () => 'GM', mdScopeLabel: () => '全社 9店', mdStorePickHtml: () => '',
    fstChipsHtml: () => '<span id="fst-chips">売上 06:59 取得</span>' };
  vm.createContext(c); vm.runInContext(fn('mdHeaderHtml'), c);
  const h = c.mdHeaderHtml(['S1']);
  const row = h.slice(h.indexOf('<div class="md-hdr">'), h.indexOf('<div class="phase-tabs"'));
  for (const s of ['Management Dashboard', 'Ren Ito（GM）', '全社 9店', '<span id="fst-chips">売上 06:59 取得</span>', '売上最終同期：2026-11-27']) assert.ok(row.includes(s), s);
  assert.ok(row.indexOf('Management Dashboard') < row.indexOf('fst-chips'), 'times on the same line, after the title');
  assert.doesNotMatch(h, /今週/, 'W1：今週は廃止（タブを作らない）');
  assert.match(h, /tab\('month'|mdSetPeriod\('month'\)\">今月/);
  const dash = fn('renderMgmtDash');
  assert.match(dash, /var h = '';/, 'the page starts with the dashboard (no Management Console heading)');
  assert.match(dash, /return head \+ '<div class="card" style="text-align:center;padding:32px">'/, 'the no-access card keeps its heading');
  const strip = fn('pageSyncStrip');
  const run = present => { const d = { console, fstChipsHtml: () => '<span id="fst-chips"></span>', document: { getElementById: id => (present && id === 'fst-chips' ? {} : null) } }; vm.createContext(d); vm.runInContext(strip, d); return d; };
  assert.equal(run(true).pageSyncStrip('dash'), '', 'the dashboard already shows the times: no strip on top');
  assert.match(run(false).pageSyncStrip('dash'), /fst-strip/, 'other dash pages (store operations) keep the strip');
  assert.match(run(true).pageSyncStrip('budget'), /fst-strip/, 'budget pages keep it');
});

function strip(allowed) {
  const c = { console, mdState: { period: 'month' }, navChildAllowed: p => allowed.includes(p),
    mdScopeTotals: () => ({ gap: 100, fcGap: 50, paceRate: 104.8, actToToday: 1000, budToToday: 900, forecast: 1200, budMonth: 1100 }),
    mdStateMeta: s => ({ icon: 'ti-x', color: s === 'ok' ? 'g' : 'r' }), mdMoney: n => '$' + n, mdSigned: n => (n > 0 ? '+' : '') + n, mdBar: () => '' };
  vm.createContext(c); vm.runInContext(fn('mdSummaryStripHtml'), c);
  return c.mdSummaryStripHtml(['S1'], '2026-11', null, { approvals: 2, errors: { total: 5, high: 1 }, missDays: 0 });
}
test('③-2: the four tiles have where-to-go links (only pages the person can open); values and wording stay', () => {
  const h = strip(['budget']);
  assert.equal((h.match(/onclick="go\('budget'\)">予実管理で見る →/g) || []).length, 3, 'progress, forecast, data');
  assert.match(h, /onclick="renderPage\('approval'\)">承認待ち →/); assert.match(h, /onclick="renderPage\('error_center'\)">エラーセンター →/);
  assert.match(h, /売上の進捗（前日まで）/); assert.match(h, /売上の未入力はありません/);
  assert.doesNotMatch(strip([]), /予実管理で見る/, 'no budget page, no link');
});

test('③-3: watch list — only stores the current verdict calls 未達, the biggest sales shortfall first, numbers from the same verdicts, opens like the card', () => {
  const V = {
    A: { state: 'miss', misses: [{ label: '売上' }], sales: { state: 'miss', rate: 96.4, diff: -4542 }, lab: { state: 'ok', actual: 26, target: 28 }, fc: { state: 'unknown', actual: null, ref: 29.5, target: null } },
    B: { state: 'ok', misses: [], sales: { state: 'ok', rate: 144, diff: 49000 } },
    F: { state: 'miss', misses: [{ label: '売上' }, { label: '原価率' }], sales: { state: 'miss', rate: 73.4, diff: -38617 }, lab: { state: 'ok', actual: 27.1, target: 28 }, fc: { state: 'miss', actual: 33.8, target: 30 } },
    G: { state: 'miss', misses: [{ label: '人件費率' }], sales: { state: 'ok', rate: 101, diff: 900 }, lab: { state: 'miss', actual: 31, target: 28 }, fc: { state: 'ok', actual: 29, target: 30 } },
  };
  const c = { console, escapeHtml: esc, mcStoreLabel: id => 'Store ' + id,
    mdStoreVerdict: id => ({ state: V[id].state, misses: V[id].misses }),
    mdVerdict: (id, code) => (code === 'sales' ? V[id].sales : code === 'labor_rate' ? V[id].lab : V[id].fc),
    mdFmt: (v, u) => v + (u === 'pct' ? '%' : ''), mdSigned: (n, u) => (n > 0 ? '+' : '−') + '$' + Math.abs(n) };
  vm.createContext(c); vm.runInContext(fn('mdWatchHtml'), c);
  const h = c.mdWatchHtml(['A', 'B', 'F', 'G'], '2026-11');
  const order = ['Store F', 'Store A', 'Store G'].map(n => h.indexOf('<b>' + n + '</b>'));
  assert.ok(order.every(i => i > 0) && order[0] < order[1] && order[1] < order[2], 'F (−38,617) → A (−4,542) → G (+900)');
  assert.doesNotMatch(h, /Store B/, 'not 未達: not listed');
  assert.match(h, /未達：売上・原価率/); assert.match(h, /29\.5%（参考）/, 'a reference value is shown as reference, not as a verdict');
  assert.match(h, /onclick="mdOpenStore\('F'\)"/); assert.match(h, /ほかの 1 店は未達なし/);
  assert.match(c.mdWatchHtml(['B'], '2026-11'), /未達の店はありません/);
});

test('③-6: the error center is grouped by kind — name, stores, count and the heaviest tag; the total count stays', () => {
  const c = { console };
  vm.createContext(c); vm.runInContext(fn('mdErrorGroups'), c);
  const L = [];
  for (const [st, who, dt] of [['S1', 'Taro Goto', '11-21'], ['S2', 'Cora Wada', '11-23'], ['S2', 'Kai Wada', '11-21'], ['S3', 'Jun Endo', '11-24']])
    L.push({ key: 'overlap|' + st + '|' + dt + '|' + who, sev: 'mid', cat: '勤怠', store: st, title: 'Store ' + st + '：2026-' + dt + ' ' + who + ' 打刻の時間が重なっています' });
  L.push({ key: 'clock|S1|11-25|Ann', sev: 'high', cat: '勤怠', store: 'S1', title: 'Store S1：2026-11-25 Ann 退勤打刻漏れ' });
  L.push({ key: 'x|売上|Store S4：売上が 0', sev: 'mid', cat: '売上', store: 'S4', title: 'Store S4：売上が 0' });
  for (const [who, st] of [['Wes Endo', 'S1'], ['Emi Ueda', 'S2'], ['Ann Ito', 'S2']]) {
    L.push({ key: 'emp|email|' + who, sev: 'mid', cat: '従業員', store: st, title: who + '：Email未登録' });
    L.push({ key: 'emp|dob|' + who, sev: 'mid', cat: '従業員', store: st, title: who + '：生年月日 未登録' });
  }
  const g = JSON.parse(JSON.stringify(c.mdErrorGroups(L)));
  assert.deepEqual(g.map(o => [o.label, o.storeN, o.items.length, o.sev]), [
    ['Store S1：2026-11-25 Ann 退勤打刻漏れ', 1, 1, 'high'],
    ['勤怠：打刻の時間が重なっています', 3, 4, 'mid'],
    ['従業員：Email未登録', 2, 3, 'mid'],
    ['従業員：生年月日 未登録', 2, 3, 'mid'],
    ['Store S4：売上が 0', 1, 1, 'mid'],
  ], 'heaviest first, then the biggest group; the same content repeated → one group per content; all different → the common ending');
  const rail = fn('mdRailHtml');
  assert.match(rail, /counts\.errorList\.length \+ ' 件・' \+ groups\.length \+ ' 種類/);
});

test('static: store cards and the 予算を登録する texts are unchanged (③-4・③-5); no week view (W1)', () => {
  assert.doesNotMatch(src, /mdWeekNow|mdWeekStripHtml|tab\('week'/);
  assert.match(fn('renderMgmtDash'), /mdWatchHtml\(stores, ym\) \+ mdStoreCardsHtml\(stores, ym\)/);
  assert.match(fn('mdStoreCardHtml'), /var sv = mdStoreVerdict\(storeId, ym\);/);
});
