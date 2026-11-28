// v1233（UI案105 D2・Moto さん 11/27「はい」）：マネージメントダッシュボードの「今日」「今週」。
// index.html の本物の関数を VM で動かす（通信なし・合成の値だけ）。確かめること：
//  1. 押せない「今日 準備中」「今週 準備中」を出さない。今月・前月は今までどおり押せる
//  2. 最初のタイルの名前：今月は「売上の進捗（前日まで）」・前月は「売上の進捗（月末まで）」
//  3. 今日の売上（速報）は店のカードより上（スマホは並びの順・PC 2 列は grid の順）。前月ではカードを出さない（速報を取らないため）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
function fn(name) {
  const start = source.indexOf('\nfunction ' + name + '(');
  assert.ok(start >= 0, name);
  const end = source.indexOf('\n}', start + 1);
  return source.slice(start + 1, end + 2);
}

function header(period) {
  const c = { mdState: { period }, curUserName: 'Ren Ito', console };
  vm.createContext(c);
  vm.runInContext(`
    function mdLastSalesDate(){ return '2026-11-26'; }
    function escapeHtml(s){ return String(s); }
    function mdRoleLabel(){ return 'GM'; }
    function mdScopeLabel(){ return '全社 9店'; }
    function mdStorePickHtml(){ return ''; }
    ${fn('mdHeaderHtml')}`, c);
  return vm.runInContext('mdHeaderHtml(["S1"])', c);
}

test('the disabled "today" and "this week" tabs are gone; this month and last month still switch', () => {
  for (const p of ['month', 'prev']) {
    const h = header(p);
    assert.doesNotMatch(h, /準備中/, 'no "coming soon" tab');
    assert.doesNotMatch(h, />今日 </, 'no today tab');
    assert.doesNotMatch(h, />今週 </, 'no this-week tab');
    assert.match(h, /onclick="mdSetPeriod\('month'\)">今月</);
    assert.match(h, /onclick="mdSetPeriod\('prev'\)">前月</);
    assert.match(h, new RegExp('phase-tab active" onclick="mdSetPeriod\\(\'' + p + '\'\\)'), 'the picked period is active');
  }
});

test('the first tile says how far the numbers run (yesterday for this month, the month end for last month)', () => {
  const strip = fn('mdSummaryStripHtml');
  assert.match(strip, /tile\(\(mdState\.period === 'prev' \? '売上の進捗（月末まで）' : '売上の進捗（前日まで）'\)/, 'this month runs to yesterday; last month is the whole month');
  assert.doesNotMatch(strip, /tile\('本日時点の進捗'/);
});

test("today's sales card sits above the store cards and is only shown for this month", () => {
  const dash = fn('renderMgmtDash');
  const mid = dash.indexOf('<div class="md-col-mid">'), main = dash.indexOf('<div class="md-col-main">');
  assert.ok(mid > 0 && main > 0 && mid < main, 'the today card comes first in the page order (phones stack in this order)');
  assert.match(dash, /if \(mdState\.period === 'month'\) h \+= '<div class="md-col-mid">' \+ mdFunergyNowHtml\(\) \+ '<\/div>';/);
  const areas = [...source.matchAll(/grid-template-areas:([^;]+);/g)].map(m => m[1]).filter(a => /hdr/.test(a));
  assert.match(areas[0], /"hdr hdr"\s+"strip strip"\s+"mid side"\s+"main side"/, 'PC two columns: today above the store cards');
  assert.match(areas[1], /"main mid side"/, 'PC three columns: unchanged (today is its own column)');
});
