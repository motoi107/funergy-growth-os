// v1246：棚卸しの入力順（任意順・業者順・品名順）。本物の index.html の関数を VM で動かす（合成データだけ）。
// 画面の操作は tests/e2e-v1246/inv-order-v1246.mjs（本物の Chromium）。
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
const ITEMS = [
  { code: 1, name: 'Beef', vendor: 'A' }, { code: 2, name: 'Cheese', vendor: 'A' }, { code: 3, name: 'Eggs', vendor: 'B' },
  { code: 4, name: 'Apple', vendor: 'B' }, { code: 5, name: 'Mirin', vendor: 'C' }, { code: 6, name: 'Daikon' }];
function load(store) {
  const st = { ls: Object.assign({}, store || {}), writes: [], blocked: 0, renders: 0 };
  const ctx = {
    console, JSON, Math, Object, Array, String, Number,
    ls: (k, d) => Object.prototype.hasOwnProperty.call(st.ls, k) ? JSON.parse(JSON.stringify(st.ls[k])) : d,
    lsSet: (k, v) => { if (st.blocked) return false; st.ls[k] = JSON.parse(JSON.stringify(v)); st.writes.push(k); return true; },
    invPvBlocks: () => st.blocked, myName: () => 'Uma Doi', nowJP: () => '2026/12/01 10:00', curLang: 'ja', showToast: () => {}, renderPage: () => { st.renders++; },
    _invVendorList: () => ['A', 'B', 'C', '未設定'], document: { getElementById: () => null },
  };
  vm.createContext(ctx);
  for (const n of ['invSortMode', 'invSetSort', 'invOrderRaw', '_invVendorOrder', 'invOrderedItems', '_invNameOrder', 'invOrdSave']) vm.runInContext(fnSrc(n), ctx);
  vm.runInContext('var _invSortSel = {};', ctx);
  return { ctx, st };
}
const codes = a => Array.from(a, i => i.code);

test('version 1246 and the merge rule for the per-store order', () => {
  // v1247 から：版は 1246 以上（上げたあとも落ちないように）・アプリと SW は同じ
  const av = Number((html.match(/const APP_VERSION = '(\d+)'/) || [])[1]), sb = Number((sw.match(/const SW_BUILD = '(\d+)'/) || [])[1]);
  assert.ok(av >= 1246, 'APP_VERSION ' + av); assert.equal(sb, av, 'SW_BUILD matches');
  assert.match(html, /'inv_order_':\s*\{ merge: mergeByTime, covers: _coversByTime \}/);
});

test('custom order: an unset store starts in vendor order; the saved order crosses vendors; new items go last; removed items are skipped', () => {
  const { ctx } = load();
  assert.equal(ctx.invSortMode('F02'), 'custom', 'custom order is the default');
  assert.deepEqual(codes(ctx.invOrderedItems('F02', ITEMS)), [1, 2, 3, 4, 5, 6], 'vendor order (unassigned last)');
  const { ctx: c2 } = load({ inv_order_F02: { order: [1, 3, 2, 5, 99], by: 'x', at: 'y', _at: 1 } });
  assert.deepEqual(codes(c2.invOrderedItems('F02', ITEMS)), [1, 3, 2, 5, 4, 6], 'saved order across vendors, unknown 99 skipped, new 4 and 6 appended in vendor order');
  assert.deepEqual(codes(c2.invOrderedItems('F01', ITEMS)), [1, 2, 3, 4, 5, 6], 'another store keeps its own (vendor) order');
});

test('temporary sorts do not change the saved order; going back to custom restores it', () => {
  const { ctx, st } = load({ inv_order_F02: { order: [5, 4, 3, 2, 1, 6], _at: 1 } });
  ctx.invSetSort('F02', 'name');
  assert.equal(ctx.invSortMode('F02'), 'name');
  assert.deepEqual(codes(ctx._invNameOrder(ITEMS)), [4, 1, 2, 6, 3, 5]);
  ctx.invSetSort('F02', 'vendor');
  assert.equal(ctx.invSortMode('F02'), 'vendor');
  assert.equal(ctx.invSortMode('F01'), 'custom', 'the choice is per store');
  ctx.invSetSort('F02', 'custom');
  assert.deepEqual(codes(ctx.invOrderedItems('F02', ITEMS)), [5, 4, 3, 2, 1, 6]);
  assert.deepEqual(st.writes, [], 'switching sorts writes nothing');
});

test('saving the order: who and when; a view-only screen does not save', () => {
  const { ctx, st } = load();
  assert.equal(ctx.invOrdSave('F02', [3, 1, 2]), true);
  assert.deepEqual(Array.from(st.ls.inv_order_F02.order), [3, 1, 2]);
  assert.equal(st.ls.inv_order_F02.by, 'Uma Doi');
  assert.ok(st.ls.inv_order_F02._at > 0);
  st.blocked = 1;
  assert.equal(ctx.invOrdSave('F02', [1, 2, 3]), false, 'not saved on a view-only screen');
  assert.deepEqual(Array.from(st.ls.inv_order_F02.order), [3, 1, 2]);
});

test('the counts, subtotals and reports stay by item and by vendor (the screen only reorders rows)', () => {
  const src = fnSrc('renderInventory');
  assert.match(src, /invComputeTotals\(storeId(, _ym)?\)/, 'the totals are the same computation');   // v1260：開いている月（_ym）を渡す
  assert.match(fnSrc('_invFlatHtml'), /id="inv-vsub-'\+idx\+'"/, 'the vendor subtotals keep the ids that recalculation updates');
  assert.match(fnSrc('_invItemRowHtml'), /setInvCount\('\$\{storeId\}',\$\{i\.code\},this\.value(,'\$\{_ym\}')?\)/, 'counts are saved by item code');   // v1260：入力欄に月を埋める
});
