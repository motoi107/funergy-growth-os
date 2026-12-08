// v1262（UI案114 段階 2・FTM の通常レシート）: the screen side. The real Invoice intake module from index.html runs in a VM.
// Synthetic data only. A receipt FTM sent is marked FTM in the lists and on its page, with who sent it, the category, the purpose,
// the amount they entered and the evidence ID (all escaped); the reason ftm_amount_differs has its words, field and hint in both languages.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(new URL(process.env.FUNERGY_INDEX || '../index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const MOD = html.slice(html.indexOf('/* FUNERGY_INVOICE_INTAKE_BEGIN */'), html.indexOf('/* FUNERGY_INVOICE_INTAKE_END */'));
assert.ok(MOD.length > 10000);
const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const text = h => String(h).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ');

function app(lang = 'ja') {
  const c = {
    curLang: lang, curRole: 'office_crew', curPage: 'acct_center', t: (ja, en) => (c.curLang === 'en' ? en : ja), escapeHtml: esc,
    STORES: [{ id: 'F06', name: 'StoreA', color: '#777' }], getStoresAll: () => c.STORES, getIngredients: () => [],
    showToast: () => {}, openModal: () => {}, closeModalDirect: () => {}, renderPage: () => {}, lsSet: () => true, botTime: v => String(v || ''),
    window: {}, setTimeout: () => {}, document: { getElementById: () => null, querySelectorAll: () => [] },
  };
  vm.createContext(c);
  vm.runInContext(MOD, c);
  c.fn = n => vm.runInContext(n, c);
  return c;
}
const META = { evidence_id: 'EV-0001', emp_id: '101', emp_name: 'Crew <b>A</b>', category_id: 'food', category: '食材', category_en: 'Food',
  kind: 'food', purpose: 'Rice & eggs', amount_cents: 4000 };

test('the FTM mark only on what FTM sent', () => {
  const c = app();
  assert.match(c.fn("invInFtmChip({ source: 'ftm' })"), /FTM/);
  for (const s of ['drive', 'app', 'backfill', null]) assert.equal(c.fn(`invInFtmChip({ source: ${JSON.stringify(s)} })`), '');
  assert.equal(c.fn('invInFtmChip(null)'), '');
});

test('the FTM line: who, category, purpose, the amount entered and the evidence ID, escaped; nothing for any other original', () => {
  const c = app();
  c.G = { ftm: META };
  const ja = c.fn('invInFtmLine(G)');
  assert.ok(!ja.includes('<b>A</b>') && ja.includes('Crew &lt;b&gt;A&lt;/b&gt;'), 'the name is escaped');
  assert.equal(text(ja).trim(), 'FTM から：Crew &lt;b&gt;A&lt;/b&gt; · 食材 · Rice &amp; eggs · 入れた金額 $40.00 EV-0001');
  c.curLang = 'en';
  assert.equal(text(c.fn('invInFtmLine(G)')).trim(), 'From FTM: Crew &lt;b&gt;A&lt;/b&gt; · Food · Rice &amp; eggs · Entered $40.00 EV-0001');
  c.G = { ftm: { ...META, purpose: null, amount_cents: null, emp_name: null } };
  assert.equal(text(c.fn('invInFtmLine(G)')).trim(), 'From FTM: Food EV-0001', 'what was not entered is left out');
  c.G = { ftm: null }; assert.equal(c.fn('invInFtmLine(G)'), '');
  c.G = {}; assert.equal(c.fn('invInFtmLine(G)'), '');
});

test('ftm_amount_differs: its words, the field it points at and the hint, in Japanese and English', () => {
  const c = app();
  const src = MOD;
  for (const k of ["ftm_amount_differs:['FTM で入れた金額とレシートの合計が違う','The total differs from the amount entered in FTM']",
    "ftm_amount_differs:['amount','!']"]) assert.ok(src.includes(k), k);
  const hint = src.slice(src.lastIndexOf('ftm_amount_differs:['), src.indexOf('\n', src.lastIndexOf('ftm_amount_differs:[')));
  assert.match(hint, /レシートを見て合計を確かめる/); assert.match(hint, /check the receipt/);
  assert.ok(c.fn('typeof invInFtmLine') === 'function');
});
