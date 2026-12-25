// UI案103 step ①：予実のタブ名と、statusFromPct のしきい値（100 / 90）が変わっていないこと。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const SRC = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const SW = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');

function fnSrc(name) {
  const m = new RegExp('function ' + name + '\\(').exec(SRC);
  if (!m) throw new Error('function not found: ' + name);
  let i = SRC.indexOf('{', m.index), depth = 0, q = null;
  for (; i < SRC.length; i++) {
    const ch = SRC[i], nx = SRC[i + 1];
    if (q) { if (ch === '\\') { i++; continue; } if (ch === q) q = null; continue; }
    if (ch === '/' && nx === '/') { i = SRC.indexOf('\n', i); continue; }
    if (ch === '/' && nx === '*') { i = SRC.indexOf('*/', i) + 1; continue; }
    if (ch === "'" || ch === '"' || ch === '`') { q = ch; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth === 0) return SRC.slice(m.index, i + 1); }
  }
  throw new Error('unterminated: ' + name);
}

test('アプリとサービスワーカーの版が一致する（1223 以上）', () => {
  const app = SRC.match(/const APP_VERSION = '(\d+)'/);
  const sw = SW.match(/const SW_BUILD = '(\d+)'/);
  assert.ok(app && sw && app[1] === sw[1] && Number(app[1]) >= 1223);
});

test('予実のタブは 予算と実績・予算設定・施策分析（v1280・UI案122：月別／クオーター／年は上の帯）', () => {
  const at = SRC.indexOf('class="phase-tabs bud-tabs"'), tabs = SRC.slice(at, at + 1200);
  for (const x of ["'予算と実績','Budget vs actual'", "'予算設定','Budget setup'", "'施策分析','Initiatives'"]) assert.ok(tabs.includes(x), x);
  assert.doesNotMatch(tabs.slice(0, tabs.indexOf('</div>')), /Daily\/Monthly|'Quarterly'|'Annual'/);
});

test('statusFromPct のしきい値は 100 と 90 のまま', () => {
  const src = fnSrc('statusFromPct');
  assert.match(src, /goodAt=goodAt\|\|100/);
  assert.match(src, /warnAt=warnAt\|\|90/);
  assert.match(src, /return p>=goodAt\?'good':p>=warnAt\?'warn':'danger'/);
  const statusFromPct = new Function('return ' + src)();
  assert.equal(statusFromPct(100), 'good');
  assert.equal(statusFromPct(99.9), 'warn');
  assert.equal(statusFromPct(90), 'warn');
  assert.equal(statusFromPct(89.9), 'danger');
  assert.equal(statusFromPct(0), 'danger');
});

test('期間の途中は「未達」と言わず、終わったあとの 90〜99% は ▼ 未達', () => {
  const mark = new Function('t', 'return ' + fnSrc('budStatusMark'))(ja => ja);
  assert.match(mark('good', false), /✓ 順調/);
  assert.match(mark('warn', false), /! ペース不足/);
  assert.match(mark('danger', false), /! 遅れ/);
  assert.doesNotMatch(mark('warn', false), /未達/);
  assert.doesNotMatch(mark('danger', false), /未達/);
  assert.match(mark('good', true), /✓ 達成/);
  assert.match(mark('warn', true), /▼ 未達/);
  assert.match(mark('warn', true), /bud-st warn/);
  assert.match(mark('danger', true), /▼ 未達/);
  assert.match(mark('danger', true), /bud-st danger/);
  assert.match(mark('none', false), /判定なし/);
});

test('Quarterly の客数の言葉だけ変わり、計算は need/ppa/days のまま', () => {
  const fill = fnSrc('qcFillWays');
  assert.match(fill, /byGuest = ppa>0 \? \(need\/ppa\/days\) : null/);
  assert.match(SRC, /客数だけで埋めるなら1日/);
  assert.match(SRC, /人（今の客単価）/);
  assert.match(SRC, /R\.pacePct>=1\.0/);
  assert.match(SRC, /R\.pacePct>=0\.95/);
});

test('客数の月全体の計画は keyKpiStats に残る（前日までの割合は Daily の比較だけ）', () => {
  assert.match(SRC, /guestBudget: hasGuestBud&&guestBud>0\?guestBud:null/);
  assert.match(SRC, /function budGuestPacePlan\(/);
});
