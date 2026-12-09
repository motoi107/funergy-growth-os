// UI案114 段階 3（v1264）のアプリ：FTM の食材の立替は、経理の確認で店の買い出しに 1 回（原価率・日ごと・内訳）。
// 読むもの（app_state wr_food_purchase）は本物の SQL（PGlite・tests/ftm-reimburse-world.mjs）が作り、index.html の本物の関数を VM で動かす。
// ワークセンターの FTM の印と原本のリンクも。合成データだけ。ネットワーク・ブラウザの保存なし。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { world, reimb, ym } from './ftm-reimburse-world.mjs';

const source = fs.readFileSync(process.env.FUNERGY_INDEX || new URL('../index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
function fn(name, indent = '') {
  const start = source.indexOf('\n' + indent + 'function ' + name + '(');
  assert.ok(start >= 0, name);
  const lineEnd = source.indexOf('\n', start + 1), line = source.slice(start + 1, lineEnd), code = line.replace(/\s*\/\*[^\n]*?\*\/\s*$/, '');
  if (code.trimEnd().endsWith('}') && (code.match(/\{/g) || []).length === (code.match(/\}/g) || []).length) return line;
  return source.slice(start + 1, source.indexOf('\n' + indent + '}', start + 1) + indent.length + 2);
}
const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function app(state, { purchases = {}, fc = {} } = {}) {
  const STORE = JSON.parse(JSON.stringify(state));
  const c = {
    console, t: (ja) => ja, escapeHtml: esc,
    ls: (k, d) => (Object.prototype.hasOwnProperty.call(STORE, k) ? JSON.parse(JSON.stringify(STORE[k])) : d),
    lsSplitRO: () => [], getPurchases: sid => purchases[sid] || [], getFcMonthly: (sid, y) => fc[sid + '|' + y] || {},
    monthTransferNetYm: () => ({ net: 0 }), getIngTransfers: () => [], curYm: () => '2026-12',
    isoLocalDate: d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'),
  };
  vm.createContext(c);
  vm.runInContext(['parseJaDate', '_invDate', '_invStoreIds', 'fcCostPurposes', '_fcInCost', 'dateInYm', 'monthInvoiceCostYm', 'monthPurchaseCostYm', 'wrFoodBuy',
    'foodCostOf', '_mdFcIso', '_mdFcInvByDay', 'mdFcDayMap'].map(n => fn(n)).join('\n'), c);
  return c;
}
const run = (c, code) => JSON.parse(JSON.stringify(vm.runInContext(code, c)));

test('食材の立替 $40（経理が確認）＋買い出し $10：原価の買い出しは $50・日ごとも同じ。確認を戻せば $10 に戻る（本物の SQL が作ったもの）', async () => {
  const s = await world();
  const a = reimb(s);
  assert.equal((await s.ftm(a)).status, 200);
  const r = await s.row(a.request_id);
  const before = await s.food();
  assert.equal(before, null, '確認待ちのあいだは無い');
  assert.equal((await s.act('E3', await s.fresh(r), 'check')).status, 200);
  const v = await s.food();
  const y = ym(s), purchases = { S1: [{ id: 'p1', date: s.today, amount: '10', purpose: '仕入れ・仕込み' }] };
  let c = app({ wr_food_purchase: v }, { purchases });
  assert.deepEqual(run(c, `wrFoodBuy('S1', '${y}')`), { total: 40, days: { [s.today]: 40 }, n: 1 });
  const f = run(c, `foodCostOf('S1', '${y}', 1000)`);
  assert.deepEqual([f.buy, f.reimb, f.purch, f.provisionalRate], [50, 40, 50, 5]);
  assert.deepEqual(run(c, `mdFcDayMap('S1', '${y}').buy`), { [s.today]: 50 });
  assert.equal(run(c, `foodCostOf('S2', '${y}').buy`), 0, 'ほかの店には入らない');
  // 支払っても同じ（1 回）
  assert.equal((await s.act('E3', await s.fresh(r), 'pay', { pay_date: s.today, pay_method: 'Payroll' })).status, 200);
  c = app({ wr_food_purchase: await s.food() }, { purchases });
  assert.equal(run(c, `foodCostOf('S1', '${y}').buy`), 50);
  // 支払と確認を戻す → $10
  assert.equal((await s.act('E3', await s.fresh(r), 'undo', { note: '誤り' })).status, 200);
  assert.equal((await s.act('E3', await s.fresh(r), 'undo', { note: '誤り' })).status, 200);
  c = app({ wr_food_purchase: await s.food() }, { purchases });
  assert.deepEqual([run(c, `foodCostOf('S1', '${y}').buy`), run(c, `foodCostOf('S1', '${y}').reimb`)], [10, 0]);
});

test('読むものが壊れていても数えない（版・月・店・日の形・数でないもの・__proto__）', () => {
  const ok = { v: 1, months: { '2026-12': { S1: { c: 4000, n: 1, d: { '2026-12-03': 4000 } } } } };
  const cases = [
    [null, 0], [{ v: 2, months: ok.months }, 0], [{ v: 1, months: 'x' }, 0],
    [{ v: 1, months: { '2026-12': { S1: { d: { '2026-12-03': 'abc', '2026-11-30': 999, 'x': 5, '2026-12-04': -100 } } } } }, 0],
    [{ v: 1, months: JSON.parse('{"__proto__":{"S1":{"d":{"2026-12-03":4000}}}}') }, 0],
    [{ v: 1, months: { '2026-12': JSON.parse('{"__proto__":{"d":{"2026-12-03":4000}}}') } }, 0],
    [{ v: 1, months: { '2026-12': { S1: { d: { '2026-12-03': '4000' } } } } }, 40],
    [ok, 40],
  ];
  for (const [v, want] of cases) {
    const c = app(v == null ? {} : { wr_food_purchase: v });
    assert.equal(run(c, `wrFoodBuy('S1', '2026-12')`).total, want, JSON.stringify(v));
    assert.equal(run(c, `foodCostOf('S1', '2026-12').buy`), want);
  }
  assert.equal(run(app({ wr_food_purchase: ok }), `wrFoodBuy('S1', '2026-1')`).total, 0);
});

test('ワークセンター：FTM の印と原本のリンク（Drive の ID の形を確かめる）・FTM でする操作の案内', () => {
  const c = { T: (ja) => ja, esc, console };
  vm.createContext(c);
  vm.runInContext(fn('isFtm', '  ') + '\n' + fn('ftmFields', '  '), c);
  const row = (payload, kind = 'reimburse') => ({ kind, payload });
  assert.equal(vm.runInContext('isFtm', c)(row({ src: 'ftm' })), true);
  assert.equal(vm.runInContext('isFtm', c)(row({ src: 'app' })), false);
  const out = [];
  vm.runInContext('ftmFields', c)(row({ src: 'ftm', ftm: { request_id: 'RQ-<b>', version: 2 },
    receipt: { files: [{ drive_file_id: 'abcDEF_123-x' }, { drive_file_id: 'bad"id' }, { drive_file_id: 'second_ok' }] } }), out);
  assert.equal(out.length, 2);
  assert.match(out[0][1], /^FTM · RQ-&lt;b&gt; · 版 2/);
  assert.match(out[0][1], /FTM で/);
  assert.match(out[1][1], /https:\/\/drive\.google\.com\/file\/d\/abcDEF_123-x\/view/);
  assert.match(out[1][1], /second_ok/);
  assert.doesNotMatch(out[1][1], /bad/);
  const one = [];
  vm.runInContext('ftmFields', c)(row({ src: 'ftm', ftm: {}, receipt: { files: [{ drive_file_id: 'only1' }] } }), one);
  assert.equal(one.length, 1, '1 つだけの原本は今の「領収書」の行で開く');
  const gasRow = [];
  vm.runInContext('ftmFields', c)(row({ src: 'ftm', ftm: {}, receipt: { files: [{ drive_file_id: 'map1' }] } }, 'mileage'), gasRow);
  assert.equal(gasRow.length, 2, 'ガソリン代の添付は原本の行で');
  // 一覧の札
  assert.match(source, /\(isFtm\(r\) \? '<span class="tag" style="font-size:8px">FTM<\/span>' : ''\)/);
});
