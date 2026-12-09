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

// v1263（Moto さん 12/8 18:48 HST「3 はい」）: an FTM receipt with nothing to check is ticked and posted with the invoices.
// A receipt a person put in Drive, an FTM receipt whose total differs from the amount entered or that may be a duplicate,
// a statement and a packing list are still opened one by one.
function listApp() {
  const c = {
    calls: [], toasts: [], modals: [], curLang: 'ja', curRole: 'office_crew', curPage: 'acct_center', _acCat: 'drive', _acSub: 'dreview',
    t: (ja, en) => (c.curLang === 'en' ? en : ja), escapeHtml: esc, STORES: [{ id: 'F06', name: 'StoreA', color: '#777' }], getStoresAll: () => c.STORES, getIngredients: () => [],
    showToast: (m, k) => c.toasts.push([m, k]), openModal: h => c.modals.push(h), closeModalDirect: () => {}, renderPage: () => {}, acSetSub: () => {}, go: () => {}, lsSet: () => true,
    SUPABASE_URL: 'https://example.invalid', SUPABASE_ANON: 'anon', _botSession: { access_token: 'tok', refresh_token: 'ref' }, botResetShared: () => {}, botTime: v => String(v || ''),
    window: {}, setTimeout: () => {}, document: { getElementById: () => null, querySelectorAll: () => [] },
    fetch: async (url, init) => { c.calls.push(JSON.parse(init.body)); return { ok: true, status: 200, json: async () => ({ ok: true }) }; },
  };
  vm.createContext(c);
  vm.runInContext(MOD + '\nthis.M = { _invIn };', c);
  c.fn = n => vm.runInContext(n, c);
  return c;
}
const uid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const R = (n, o) => ({ id: uid(n), version: n, status: 'review', vendor_name: 'Vendor ' + n, total_cents: 1000 * n, store_id: 'F06', invoice_date: '2026-10-06', ...o });
const LIST = () => [
  R(1, { doc_type: 'invoice', source: 'drive', invoice_no: '1001', reasons: [{ code: 'mode_review_store' }, { code: 'unmapped', line_no: 1 }] }),
  R(2, { doc_type: 'receipt', source: 'ftm', reasons: [{ code: 'mode_review_vendor' }, { code: 'no_price_ref', line_no: 2 }] }),
  R(3, { doc_type: 'receipt', source: 'ftm', reasons: [] }),
  R(4, { doc_type: 'receipt', source: 'drive', reasons: [{ code: 'receipt_route' }] }),
  R(5, { doc_type: 'receipt', source: 'drive', reasons: [] }),
  R(6, { doc_type: 'receipt', source: 'ftm', reasons: [{ code: 'ftm_amount_differs', detail: 'ftm 4000 vs 5000' }] }),
  R(7, { doc_type: 'receipt', source: 'ftm', reasons: [{ code: 'duplicate_candidate' }, { code: 'mode_review_vendor' }] }),
  R(8, { doc_type: 'statement', source: 'drive', reasons: [{ code: 'statement' }] }),
  R(9, { doc_type: 'receipt', source: 'ftm', status: 'posted', reasons: [] }),
  R(10, { doc_type: 'receipt', source: 'app', reasons: [] }),
];

test('batch: FTM receipts with nothing to check are ticked and posted with the invoices; the rest are opened one by one', async () => {
  const c = listApp();
  const able = LIST().map(r => c.fn('invInBatchable')(r));
  assert.deepEqual(able, [true, true, true, false, false, false, false, false, false, false]);
  c.M._invIn.review = { rows: LIST().filter(r => r.status === 'review'), total: 9 };
  const h = c.fn('invInQueueHtml')('review');
  assert.match(h, /選んだ 3 件を反映する/);
  // The FTM rows carry the FTM mark; the checkbox of a row that cannot be batched is disabled.
  const row = n => h.split('<tr class="ivx-row"').find(x => x.includes("invInOpen('" + uid(n) + "'")) || '';
  // Codex 2026-12-09 (#273): they have no number, which is not asked for: three items (the number is 対象外).
  for (const n of [2, 3]) { assert.match(row(n), /FTM/); assert.match(row(n), /aria-label="反映する" checked onchange/); assert.match(row(n), /3 項目とも問題なし（番号は対象外）/); }
  for (const n of [4, 5, 6, 7, 8]) assert.match(row(n), /aria-label="反映する" disabled onchange/, 'row ' + n);
  assert.match(row(6), /FTM で入れた金額とレシートの合計が違う|レシートを見て合計を確かめる/);
  // Posting together sends the invoice and the two FTM receipts, each with its version and the accounting reason, nothing else.
  c.fn('invInBatchAsk')();
  assert.match(c.modals.at(-1), /<b>3 件<\/b>・合計 <b>\$60\.00<\/b>/);
  await c.fn('invInBatchPost')(true);
  const posts = c.calls.filter(b => b.action === 'post');
  assert.deepEqual(posts.map(b => [b.doc_id, b.version, b.reason]), [1, 2, 3].map(n => [uid(n), n, n === 1 ? '経理の確認（業者・invoice番号・金額・店舗）' : '経理の確認（業者・金額・店舗。番号は対象外）']));
  assert.match(c.toasts.at(-1)[0], /反映しました：3 件/);
});

// Codex 2026-12-09（#273）: an FTM receipt without a number is not asked for one (it is not made required): the list says 対象外 for
// the number, three items OK, and posting it together records only what was checked (no invoice number); an invoice keeps the four.
test('an FTM receipt without a number: 対象外, three items, and a history without the invoice number (Japanese and English)', async () => {
  for (const lang of ['ja', 'en']) {
    const c = listApp(); c.curLang = lang;
    const rows = [R(1, { doc_type: 'invoice', source: 'drive', invoice_no: '1001', reasons: [] }),
      R(2, { doc_type: 'receipt', source: 'ftm', reasons: [] }), R(3, { doc_type: 'receipt', source: 'ftm', invoice_no: 'R-77', reasons: [] })];
    c.M._invIn.review = { rows, total: 3 };
    const h = c.fn('invInQueueHtml')('review');
    const row = n => h.split('<tr class="ivx-row"').find(x => x.includes("invInOpen('" + uid(n) + "'")) || '';
    const na = lang === 'ja' ? '対象外' : 'N/A', three = lang === 'ja' ? '3 項目とも問題なし（番号は対象外）' : 'Three items OK (no number on the receipt)';
    const four = lang === 'ja' ? '4 項目とも問題なし' : 'Four items OK';
    assert.ok(row(2).includes(na) && row(2).includes(three) && !row(2).includes(four), lang + ': the receipt without a number');
    assert.doesNotMatch(row(2), /title="(読めない・決まっていない|Missing)">\?/, lang + ': no ? for the number');
    for (const n of [1, 3]) assert.ok(row(n).includes(four) && !row(n).includes(three), lang + ': row ' + n + ' keeps the four items');
    assert.ok(row(3).includes('R-77'));
    c.fn('invInBatchAsk')();
    const ask = c.modals.at(-1);
    assert.ok(ask.includes(lang === 'ja' ? '経理の確認（業者・金額・店舗。番号は対象外）' : 'Accounting check (vendor, amount, store; no number on the receipt)'), lang + ': the question names both');
    await c.fn('invInBatchPost')(true);
    const by = Object.fromEntries(c.calls.filter(b => b.action === 'post').map(b => [b.doc_id, b.reason]));
    const withNo = lang === 'ja' ? '経理の確認（業者・invoice番号・金額・店舗）' : 'Accounting check (vendor, invoice no., amount, store)';
    const without = lang === 'ja' ? '経理の確認（業者・金額・店舗。番号は対象外）' : 'Accounting check (vendor, amount, store; no number on the receipt)';
    assert.deepEqual(by, { [uid(1)]: withNo, [uid(2)]: without, [uid(3)]: withNo }, lang);
  }
});
