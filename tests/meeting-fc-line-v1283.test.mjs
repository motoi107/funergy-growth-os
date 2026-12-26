// v1283 原価率の線を 1 つに（Moto さん 12/25 14:36 HST「揃えてください」）：会議タブ・KPI設定・中間レビュー・Head Chef Dashboard とも
//   目標以下＝達成／+1.5pt 未満＝注意／+1.5pt 以上＝未達。画面に出ている 0.1 刻みの数どうしの差で決める。ほかの KPI の線は前のまま。合成データだけ。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const SRC = fs.readFileSync(process.env.FUNERGY_INDEX || new URL('../index.html', import.meta.url), 'utf8');
const cut = (a, b) => { const i = SRC.indexOf(a), j = SRC.indexOf(b, i); assert.ok(i >= 0 && j > i, a); return SRC.slice(i, j); };
const BLOCK = cut('var MEET_KPI_DEF=[', '/* ============================================================\n   v903: 差分分解');   // 線・差の文字・しきい値の設定（本物）
const TILE = cut('function _meetKpiTile(', '/* v902: 人件費率のL/D内訳。');
const HC = cut('/* FUNERGY_HC start', '/* FUNERGY_HC end');
const HCL = [/^  function hiPt\(\)\{.*$/m, /^  function gapOf\(.*$/m, /^  function judge\(.*$/m, /^  function r1\(.*$/m].map(x => { const m = HC.match(x); assert.ok(m, String(x)); return m[0]; }).join('\n');

function scene(lang = 'ja') {
  const c = { STORE: new Map(), DOM: {}, TOASTS: [], MODAL: '', CLOSED: 0, RENDERS: 0, LANG: lang };
  vm.createContext(c);
  vm.runInContext(`
    function t(ja, en){ return LANG === 'en' && en != null ? en : ja; }
    function escapeHtml(s){ return String(s); } function fmtK(v){ return '$' + v; } function fmtUSD2(v){ return '$' + v; } function _meetInputBlock(){ return ''; }
    function ls(k, d){ return STORE.has(k) ? JSON.parse(STORE.get(k)) : d; } function lsSet(k, v){ STORE.set(k, JSON.stringify(v)); return true; }
    function openModal(h){ MODAL = h; } function closeModalDirect(){ CLOSED++; } function showToast(m, k){ TOASTS.push([m, k]); } function renderPage(){ RENDERS++; } function budPage(){ return 'budget'; }
    var document = { getElementById:function(id){ return Object.prototype.hasOwnProperty.call(DOM, id) ? DOM[id] : null; } };
    ${BLOCK}\n${TILE}
    function num(v){ return typeof v === 'number' && isFinite(v) ? v : null; }
    var HCX = (function(){ ${HCL}\n return { judge:judge, gapOf:gapOf, hiPt:hiPt }; })();
  `, c);
  return c;
}
const run = (c, x) => vm.runInContext(x, c);
const st = (c, k, a, g, l) => run(c, `_meetStatus(${JSON.stringify(k)}, ${a}, ${g}, ${l})`);
const set = (c, v) => c.STORE.set('meeting_kpi_thresholds', JSON.stringify(v));
const get = c => JSON.parse(c.STORE.get('meeting_kpi_thresholds') || 'null');
const openForm = c => { run(c, 'openMeetThresholdModal()'); c.DOM = {}; for (const m of c.MODAL.matchAll(/<input id="(mth-[a-z]-[a-z]+)"[^>]*? value="([^"]*)"/g)) c.DOM[m[1]] = { value: m[2] }; return c.MODAL; };

test('food cost: at or below target = met, under +1.5 pt = watch, +1.5 pt or more = miss; the old 1.08 × line is gone', () => {
  const c = scene(), f = (a, g) => st(c, 'fc', a, g, true);
  assert.deepEqual([f(31.9, 32), f(32, 32), f(32.04, 32), f(32.1, 32), f(33.4, 32), f(33.44, 32), f(33.46, 32), f(33.5, 32), f(34, 32)], ['ok', 'ok', 'ok', 'warn', 'warn', 'warn', 'miss', 'miss', 'miss']);
  assert.deepEqual([f(25.5, 24), f(25.4, 24)], ['miss', 'warn'], 'the same 1.5 points for a store with a low target (1.08 × would allow 25.9)');
  assert.deepEqual([f(0, 32), f('null', 32), f(33, 0), f(33, 'null')], ['none', 'none', 'none', 'none'], 'no figure or no target is still not judged');
});

test('the meeting tab and the Head Chef Dashboard never disagree (every 0.01 from 4 pt under to 5 pt over, eight targets)', () => {
  const c = scene();
  const bad = run(c, `(function(){ var bad = []; [24, 25, 29.5, 30.05, 31.25, 31.96, 32, 33.33].forEach(function(g){ for (var i = -400; i <= 500; i++){ var a = Math.round((g + i / 100) * 100) / 100, m = _meetStatus('fc', a, g, true), h = HCX.judge(a, g); if (m !== h) bad.push([a, g, m, h]); } }); return JSON.stringify(bad.slice(0, 5)); })()`);
  assert.equal(bad, '[]');
});

test('the difference shown is the one that is judged: never “+1.5pt” with 注意', () => {
  const c = scene(), d = (a, g) => run(c, `_meetDiffStr('fc', ${a}, ${g}, true, '%', false)`);
  assert.deepEqual([d(33.46, 32), d(33.44, 31.96), st(c, 'fc', 33.44, 31.96, true)], ['+1.5pt', '+1.4pt', 'warn']);
  assert.deepEqual([d(31.2, 32), d(32.04, 32)], ['−0.8pt', '+0pt']);
  const bad = run(c, `(function(){ var bad = []; [24, 29.5, 31.96, 32].forEach(function(g){ for (var i = 0; i <= 400; i++){ var a = Math.round((g + i / 100) * 100) / 100, n = parseFloat(_meetDiffStr('fc', a, g, true, '%', false)), s = _meetStatus('fc', a, g, true); if ((n >= 1.5) !== (s === 'miss') || (n <= 0) !== (s === 'ok')) bad.push([a, g, n, s]); } }); return JSON.stringify(bad.slice(0, 5)); })()`);
  assert.equal(bad, '[]');
  const h = run(c, `_meetKpiTile('F01', '2026-11', 'fc', 33.5, 32, { unit:'%' })`);
  assert.ok(h.includes('data-meet-st="miss"') && h.includes('>+1.5pt<') && h.includes('>未達<'));
});

test('the other KPIs keep their lines and their difference', () => {
  const c = scene();
  assert.deepEqual([st(c, 'labor', 32, 30, true), st(c, 'labor', 32.4, 30, true), st(c, 'labor', 32.5, 30, true)], ['warn', 'warn', 'miss'], 'labor: up to 1.08 × the target');
  assert.deepEqual([st(c, 'sales', 100, 100, false), st(c, 'sales', 95, 100, false), st(c, 'sales', 94, 100, false)], ['ok', 'warn', 'miss']);
  assert.deepEqual([st(c, 'repeat', 31.5, 35, false), st(c, 'google', 4.1, 4.4, false)], ['warn', 'miss']);
  assert.equal(run(c, `_meetDiffStr('labor', 33.44, 31.96, true, '%', false)`), '+1.5pt', 'as before (the raw difference)');
  assert.deepEqual(JSON.parse(run(c, `JSON.stringify(getMeetThreshold('labor'))`)), { green: 100, yellow: 108 });
});

test('the setting: points for food cost, one value for both screens; a % saved by an older version is neither read nor lost', () => {
  const c = scene(); set(c, { fc: { green: 100, yellow: 108 }, labor: { green: 100, yellow: 105 } });
  assert.deepEqual(JSON.parse(run(c, `JSON.stringify(getMeetThreshold('fc'))`)), { green: 0, yellow: 1.5, pt: true });
  assert.equal(st(c, 'fc', 33.5, 32, true), 'miss');
  const h = openForm(c);
  assert.ok(!h.includes('mth-g-fc') && h.includes('目標以下') && h.includes('Head Chef Dashboard も同じ線')); assert.equal(c.DOM['mth-y-fc'].value, '1.5'); assert.equal(c.DOM['mth-y-labor'].value, '105');
  c.DOM['mth-y-fc'].value = '2'; run(c, 'saveMeetThresholds()');
  assert.deepEqual([get(c).fc_pt, get(c).fc, get(c).labor, get(c).sales], [{ yellow: 2 }, { green: 100, yellow: 108 }, { green: 100, yellow: 105 }, { green: 100, yellow: 95 }]);
  assert.deepEqual([st(c, 'fc', 33.9, 32, true), st(c, 'fc', 34, 32, true), run(c, 'HCX.judge(33.9, 32)'), run(c, 'HCX.judge(34, 32)')], ['warn', 'miss', 'warn', 'miss']);
  assert.deepEqual([c.CLOSED, c.RENDERS, c.TOASTS.at(-1)[1]], [1, 1, 'success']);
});

test('a value that cannot be a line is not saved, nothing else is saved with it, and the form stays open', () => {
  for (const v of ['', '0', '-1', '108', '1.5pt', 'x']) {
    const c = scene(); openForm(c); c.DOM['mth-y-fc'].value = v; c.DOM['mth-y-labor'].value = '105'; run(c, 'saveMeetThresholds()');
    assert.deepEqual([get(c), c.CLOSED, c.TOASTS.at(-1)[1]], [null, 0, 'error'], JSON.stringify(v));
  }
  const c = scene(); for (const y of [108, 0, -1, 'x', null]) { set(c, { fc_pt: { yellow: y } }); assert.equal(run(c, `getMeetThreshold('fc').yellow`), 1.5, 'a broken saved value falls back'); }
});

test('the words under the tables say the line, in Japanese and English', () => {
  assert.ok(SRC.includes(`緑=達成/黄=注意/赤=未達（原価率は目標 +'+getMeetThreshold('fc').yellow.toFixed(1)+'pt 以上で未達）`));
  assert.ok(SRC.includes(`原価率は目標以下なら達成・+'+getMeetThreshold('fc').yellow.toFixed(1)+'pt 以上で未達、人件費率は目標を上限に`));
  const c = scene('en'), h = openForm(c); assert.ok(h.includes('≤ target') && h.includes('The Head Chef Dashboard uses the same line')); assert.ok(!/[ぁ-んァ-ン一-龥]/.test(h));
});
