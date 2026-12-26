// v1284（確認なしの反映）: the screen side. The real Invoice intake module from index.html runs in a VM; synthetic data only. What was decided
// automatically is said on the invoice (what was printed → what was taken, and why), every text escaped, in both languages; every reason and
// way the rules can give has its words; the switch asks first; the purchases name what was posted automatically.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { EXCLUDE, DUPLICATE } from '../invoice/settle.mjs';

const html = fs.readFileSync(new URL(process.env.FUNERGY_INDEX || '../index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const MOD = html.slice(html.indexOf('/* FUNERGY_INVOICE_INTAKE_BEGIN */'), html.indexOf('/* FUNERGY_INVOICE_INTAKE_END */'));
const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const text = h => String(h).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
function app(lang = 'ja', role = 'gm') {
  const c = { curLang: lang, curRole: role, curPage: 'acct_center', t: (ja, en) => (c.curLang === 'en' ? en : ja), escapeHtml: esc, STORES: [{ id: 'F06', name: 'StoreA', color: '#777' }], getStoresAll: () => c.STORES, getIngredients: () => [],
    showToast: () => {}, openModal: h => { c.modal = h; }, closeModalDirect: () => {}, renderPage: () => {}, lsSet: () => true, botTime: v => String(v || ''), window: {}, setTimeout: () => {}, document: { getElementById: () => null, querySelectorAll: () => [] } };
  vm.createContext(c); vm.runInContext(MOD, c); c.fn = n => vm.runInContext(n, c); return c;
}

test('what was decided automatically: printed → taken and why, escaped, in Japanese and English; nothing without it', () => {
  const c = app();
  c.d = { auto_result: { action: 'post', notes: [{ code: 'vendor', how: 'name', from: 'A<b>C</b>ME', to: 'ACME' }, { code: 'total', how: 'point', from: 3015000, to: 30150 }, { code: 'invoice_date', how: 'year', from: '2025-10-02', to: '2026-10-02' }, { code: 'total', how: 'odd', from: null, to: 1 }, { code: 'constructor', how: 'x' }] } };
  const h = c.fn('invInAutoHtml(d)'); assert.ok(!h.includes('<b>C</b>'));
  assert.match(text(h), /^自動で反映しました（人の確認は要りません） 業者 A&lt;b&gt;C&lt;\/b&gt;ME → ACME 印字の名前に近い登録の業者 合計 \$30,150\.00 → \$301\.50 小数点の抜けを直した 請求日 2025-10-02 → 2026-10-02 年の読み違いを直した 合計 （読めない） → \$0\.01$/);
  c.curLang = 'en'; assert.match(text(c.fn('invInAutoHtml(d)')), /^Posted automatically \(no check needed\) Vendor .* the registered vendor nearest to the printed name Total .* a lost decimal point put back Invoice date .* the year corrected/);
  c.curLang = 'ja';
  c.d = { auto_result: { action: 'duplicate', why: 'page' } }; assert.equal(text(c.fn('invInAutoHtml(d)')), '自動で重複にしました：同じ invoice の別のページ');
  c.d = { auto_result: { action: 'exclude', why: '<img>' } }; assert.equal(text(c.fn('invInAutoHtml(d)')), '自動で対象外にしました：');
  for (const d of ['{}', 'null', '{auto_result:null}', '{auto_result:"x"}', '{auto_result:{}}']) assert.equal(c.fn(`invInAutoHtml(${d})`), '');
});

test('every reason and way the rules can give has its words, the same as in the history', () => {
  const c = app(), src = fs.readFileSync(new URL('../invoice/settle.mjs', import.meta.url), 'utf8');
  for (const [k, w] of Object.entries({ ...EXCLUDE, ...DUPLICATE })) assert.deepEqual([...c.fn(`INVIN_AUTO_WHY[${JSON.stringify(k)}]`)], w, k);
  const how = (from, to) => [...src.slice(src.indexOf(from), src.indexOf(to)).matchAll(/how: (?:date \? )?'(\w+)'(?: : '(\w+)')?/g)].flatMap(m => [m[1], m[2]].filter(Boolean));
  for (const k of new Set(how('export function settleTotal', '// ---'))) if (k !== 'none') assert.ok(c.fn(`INVIN_AUTO_HOW.total[${JSON.stringify(k)}]`), k);
  for (const k of new Set(how('export function settleVendor', '// Food or not'))) assert.ok(c.fn(`INVIN_AUTO_HOW.vendor[${JSON.stringify(k)}]`), k);
  for (const k of new Set(how('export function settleDate', '// ---------------------------------------------------------------- the decision'.slice(0, 20)))) assert.ok(k);
  for (const k of ['printed', 'year', 'upload', 'missing']) assert.ok(c.fn(`INVIN_AUTO_HOW.date[${JSON.stringify(k)}]`), k);
});

test('the list says why one was set aside automatically; the switch asks first and saves only itself', () => {
  const c = app();
  c.r = { status: 'rejected', auto_result: { action: 'exclude', why: 'statement' } }; assert.match(text(c.fn('invInProcChip(r)')), /対象外 自動：Statement/);
  c.r = { status: 'rejected' }; assert.equal(text(c.fn('invInProcChip(r)')), '対象外');
  c.saved = []; c.fn('invInSaveSetting = function(k, v){ saved.push([k, v]); }');
  c.fn("invInSetting('mode','no_review',true)"); assert.equal(c.saved.length, 0); assert.match(text(c.modal), /確認なしの反映を ON にする/); assert.ok(c.modal.includes("invInSaveSetting('mode',{no_review:true,auto_confirmed:true})"));
  c.fn("invInSetting('mode','no_review',false)"); assert.equal(JSON.stringify(c.saved), '[["mode",{"no_review":false}]]');
  const crew = app('ja', 'office_crew'); crew.saved = []; crew.fn('invInSaveSetting = function(k, v){ saved.push([k, v]); }'); crew.fn("invInSetting('mode','no_review',true)"); assert.equal(crew.saved.length, 0); assert.equal(crew.modal, undefined);
  assert.ok(html.includes("posted_auto:['自動で反映した（人の確認は要らない）','Posted automatically (no check needed)']") && html.includes("_ipsHas(A.by, 'posted_auto') && A.by.posted_auto.n"));
});
