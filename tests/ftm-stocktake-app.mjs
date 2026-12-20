// 本物の index.html の棚卸しの関数（入力・金額・確定・原価の月の行）を VM で動かす。FTM の確定が「今の画面で手で入れて確定したのと同じ」かを比べるため。
// ls／lsSet はメモリの表（同期・画面の描き直しはしない）。合成データだけ（tests/ftm-stocktake-equal.test.mjs）。手元の本番の照合（リポジトリの外）もこれを使う。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(process.env.INDEX || new URL('../index.html', import.meta.url), 'utf8');
function fnSrc(name) {
  let i = html.indexOf('\nfunction ' + name + '(');
  assert.ok(i >= 0, name); i++;
  let d = 0, k = html.indexOf('{', i);
  for (; k < html.length; k++) { if (html[k] === '{') d++; else if (html[k] === '}') { d--; if (!d) break; } }
  return html.slice(i, k + 1);
}
// var X = [...] / {...};（かっこを数えて最後まで）
function varSrc(name) {
  let i = html.indexOf('\nvar ' + name + ' = ');
  assert.ok(i >= 0, name); i++;
  const open = html.indexOf('=', i) + 1;
  let k = open; while (html[k] === ' ') k++;
  const o = html[k], c = o === '[' ? ']' : o === '{' ? '}' : null;
  if (!c) return html.slice(i, html.indexOf(';', k) + 1);
  let d = 0;
  for (; k < html.length; k++) { if (html[k] === o) d++; else if (html[k] === c) { d--; if (!d) break; } }
  return html.slice(i, k + 1) + ';';
}

export const APP_FUNCS = ['_vendorDedupeFix', 'getIngredients', 'ingUnitCost', 'getCategories', 'catClass', 'storeLiquorLicense', 'storeCostClass', 'storeIngredientClass',
  'isTotoyaStore', 'recipeOwnerKey', 'getStoreIngredients', 'getInvCountsRaw', 'getInvCounts', 'invSplitOn', 'invSplitVal', 'invHasSplit', 'setInvSplit', 'setInvCount',
  'invPriceOverrides', 'invPriceOf', 'invBasePrice', 'invUnitValue', '_invNoPrice', 'invComputeTotals', 'saveInventory', 'setInvHist', '_invHistYm', '_stampListBy', '_mutBare',
  'getFcMonthly', 'setFcMonthly', 'fcKey', 'ymShift', 'ymOf', 'fmtJP', 'nowJP', 'myName', 'invIsYm', 'invFmtMoney'];

// store：最初の ls の中身。who：確定した人の名前（ROLE_CONFIG の名前）
export function loadApp(store, { who = 'Lia Lead', stores = [] } = {}) {
  const st = { ls: JSON.parse(JSON.stringify(store || {})), alerts: [], confirms: [] };
  const ctx = {
    console, JSON, Math, Object, Array, String, Number, Date, isNaN, parseFloat, parseInt,
    window: {}, document: { getElementById: () => null },
    ls: (k, d) => Object.prototype.hasOwnProperty.call(st.ls, k) ? JSON.parse(JSON.stringify(st.ls[k])) : d,
    lsSet: (k, v) => { st.ls[k] = JSON.parse(JSON.stringify(v)); return true; },
    DEFAULT_INGREDIENTS: [], DEFAULT_CATEGORIES: [], STORES: stores, curRole: 'sl', curUserName: '', ROLE_CONFIG: { sl: { name: who } },
    invWriteYm: (s, ym) => ym, invYm: () => '2026-12', invPvBlocks: () => 0, invSelNote: () => {}, invAutosaveShow: () => {}, invRefreshInputSection: () => {},
    renderInvToppageInner: () => '', renderPage: () => {}, showToast: () => {}, invConfirmMonthText: ym => ym, curYm: () => '2026-12', parseJaDate: () => null,
    alert: m => { st.alerts.push(String(m)); }, confirm: m => { st.confirms.push(String(m)); return true; },
  };
  vm.createContext(ctx);
  for (const v of ['CAT_MERGE', 'TOTOYA_STORE_IDS', 'INV_SPLIT_PARTS']) vm.runInContext(varSrc(v), ctx);
  for (const n of APP_FUNCS) vm.runInContext(fnSrc(n), ctx);
  return { ctx, st };
}
