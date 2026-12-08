// Invoice・レシートの 2 つの経路 段階 1（UI案114・Moto さんの答え 2026-12-08 の 1）: the words of a waiting original's name and the
// reasons complete_known lets pass, the same in the worker and in the database. The worker and database flows are in
// tests/invoice-intake.test.mjs ('UI案114 1: …').
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { REASONS, INFO_REASONS, COMPLETE_KNOWN_REASONS, completesKnown, blocksPosting } from '../invoice/rules.mjs';
import { exceptionLabels, exceptionName, EXCEPTION_LABELS } from '../invoice/naming.mjs';

const { PGlite } = await import(process.env.BOT_PGLITE_MODULE || './runtime/node_modules/@electric-sql/pglite/dist/index.js');
const SQL = fs.readFileSync(new URL('../db/invoice-intake.sql', import.meta.url), 'utf8');
const MIG = fs.readFileSync(new URL('../supabase/migrations/20261228090000_invoice_complete_known.sql', import.meta.url), 'utf8');

test('complete_known lets pass the reasons for reference, a vendor in review mode and a ship-to that does not match; nothing else', () => {
  assert.deepEqual(COMPLETE_KNOWN_REASONS, [...INFO_REASONS, 'mode_review_vendor', 'ship_to_unrecognized']);
  const r = (...c) => c.map(code => ({ code }));
  assert.equal(completesKnown(r('mode_review_vendor', 'ship_to_unrecognized', 'unmapped', 'price_jump')), true);
  assert.equal(blocksPosting(r('mode_review_vendor')), true, 'without complete_known it still holds');
  for (const c of ['mode_review_store', 'store_assigned', 'total_mismatch', 'line_amount_missing', 'vendor_unknown', 'vendor_kind_unset', 'date_missing',
    'closed_month', 'duplicate_candidate', 'app_duplicate_candidate', 'same_number_different', 'invoice_no_missing', 'currency', 'receipt_route',
    'statement', 'credit_memo', 'packing_list', 'multi_store', 'store_mismatch', 'intake_not_started', 'original_replaced', 'missing_pages'])
    assert.equal(completesKnown(r('mode_review_vendor', c)), false, c);
});

test('the database has the same two lists (invoice_auto_codes) as the worker', async () => {
  const pg = new PGlite();
  try {
    for (const src of [SQL, MIG]) {
      const m = /create (?:or replace )?function public\.invoice_auto_codes\(p_known boolean\)[\s\S]*?\n\$\$;\n/.exec(src);
      assert.ok(m);
      await pg.exec(m[0].replace('create function', 'create or replace function'));
      const q = async k => (await pg.query(`select public.invoice_auto_codes($1) v`, [k])).rows[0].v;
      assert.deepEqual(await q(true), COMPLETE_KNOWN_REASONS);
      assert.deepEqual(await q(false), INFO_REASONS);
    }
  } finally { await pg.close(); }
  // invoice_post uses invoice_auto_codes(true) only with complete_known; its own info list stays the reference list.
  const post = SQL.slice(SQL.indexOf('create function public.invoice_post('));
  assert.ok(post.includes("  known := coalesce((m->>'complete_known')::boolean,false);\n  if known then info := public.invoice_auto_codes(true); end if;"));
});

test('every reason that can hold an invoice has a word for the name (a new reason must get one)', () => {
  const named = new Set(EXCEPTION_LABELS.map(([c]) => c));
  for (const code of Object.keys(REASONS)) {
    if (INFO_REASONS.includes(code) || code === 'intake_not_started') continue;
    assert.ok(named.has(code), code);
  }
  for (const [, w] of EXCEPTION_LABELS) assert.ok(w.length <= 12 && !/[_\s/\\]/.test(w), w);
});

test('the words: most important first, once each, what lets it pass left out, an unknown reason is 確認', () => {
  const r = (...c) => c.map(code => ({ code }));
  assert.deepEqual(exceptionLabels(r('total_mismatch', 'date_missing', 'vendor_unknown', 'unmapped'), INFO_REASONS), ['業者不明', '日付不明', '合計不一致']);
  assert.deepEqual(exceptionLabels(r('date_missing', 'date_unreadable', 'line_amount_missing', 'line_value_missing')), ['日付不明', '明細金額不明']);
  assert.deepEqual(exceptionLabels(['mode_review_vendor', 'closed_month'], COMPLETE_KNOWN_REASONS), ['締め済み月']);
  assert.deepEqual(exceptionLabels(['mode_review_vendor', 'closed_month'], INFO_REASONS), ['業者確認', '締め済み月']);
  assert.deepEqual(exceptionLabels(r('something_new')), ['確認']);
  assert.deepEqual(exceptionLabels(r('unmapped', 'price_jump'), INFO_REASONS), []);
  assert.deepEqual(exceptionLabels(null), []);
});

test('the name: 要確認_<words>_<date>_<vendor>_<number>.ext, 不明 for what is not known, never longer than 120', () => {
  assert.equal(exceptionName({ labels: ['合計不一致'], invoiceDate: '2026-12-05', vendor: 'Marujuu Produce', invoiceNo: 'A/12 34', ext: 'pdf' }),
    '要確認_合計不一致_2026-12-05_Marujuu-Produce_A-12-34.pdf');
  assert.equal(exceptionName({ labels: ['業者不明', '日付不明'], invoiceDate: null, vendor: '', invoiceNo: '', ext: 'JPG' }),
    '要確認_業者不明・日付不明_不明_不明_不明.jpg');
  assert.equal(exceptionName({ labels: ['業者不明', '日付不明', '合計不明', '番号不明', '重複の疑い'], invoiceDate: '2026-13-40', vendor: 'V', invoiceNo: null, ext: 'pdf' }),
    '要確認_業者不明・日付不明・合計不明・他2_不明_V_不明.pdf');
  const long = exceptionName({ labels: ['合計不一致'], invoiceDate: '2026-12-05', vendor: 'X'.repeat(200), invoiceNo: '9'.repeat(80), ext: 'pdf' });
  assert.ok(long.length <= 120 && long.endsWith('.pdf') && long.startsWith('要確認_合計不一致_2026-12-05_'), long);
  assert.equal(exceptionName({ labels: [], invoiceDate: '2026-12-05', vendor: 'V', invoiceNo: '1', ext: 'pdf' }), null);
  assert.equal(exceptionName({ labels: ['合計不明'], invoiceDate: '2026-12-05', vendor: 'V', invoiceNo: '1', ext: '' }), null);
  // Characters Drive or sync tools treat specially never reach the name; "_" stays the separator only.
  const odd = exceptionName({ labels: ['合計不明'], invoiceDate: '2026-12-05', vendor: 'A_B:C*D?"E<F>G|H#', invoiceNo: '1_2', ext: 'pdf' });
  assert.equal(odd.split('_').length, 5, odd); assert.ok(!/[\\/:*?"<>|#]/.test(odd), odd);
});

// The two switches on 設定 › 運用 (app v1261): only a GM or CEO turns them on; complete_known asks first; the conditions follow the switch.
import vm from 'node:vm';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const MOD = html.slice(html.indexOf('/* FUNERGY_INVOICE_INTAKE_BEGIN */'), html.indexOf('/* FUNERGY_INVOICE_INTAKE_END */'));
const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function app(role) {
  const c = {
    calls: [], toasts: [], modals: [], curLang: 'ja', curRole: role, curPage: 'acct_center', _acCat: 'drive', _acSub: 'dreview',
    t: (ja, en) => (c.curLang === 'en' ? en : ja), escapeHtml: esc, STORES: [{ id: 'F06', name: 'Store A', color: '#777' }], getStoresAll: () => c.STORES, getIngredients: () => [],
    showToast: (m, k) => c.toasts.push([m, k]), openModal: h => c.modals.push(h), closeModalDirect: () => {}, renderPage: () => {}, acSetSub: () => {}, go: () => {}, lsSet: () => true,
    SUPABASE_URL: 'https://example.invalid', SUPABASE_ANON: 'anon', _botSession: { access_token: 'tok', refresh_token: 'ref' }, botResetShared: () => {}, botTime: v => String(v || ''),
    window: {}, setTimeout: () => {}, document: { getElementById: () => null, querySelectorAll: () => [] },
    fetch: async (url, init) => { c.calls.push(JSON.parse(init.body)); return { ok: true, status: 200, json: async () => ({ ok: true }) }; },
  };
  vm.createContext(c);
  vm.runInContext(MOD + '\nthis.M = { _invIn };', c);
  return c;
}
const conf = mode => ({ vendors: [], stores: [{ store_id: 'F06', label: 'A', active: true, auto_post: true }], maps: [], settings: { mode, rules: {}, qb: {}, qb_external_enabled: false } });

test('app v1261: the two switches, what they do, and the conditions that follow complete_known (ja and en)', async () => {
  const g = app('gm'); g.M._invIn.config = conf({ auto_post: true }); g.M._invIn.health = {};
  let h = vm.runInContext('invInSettings', g)();
  assert.match(h, /<input type="checkbox" onchange="invInSetting\('mode','complete_known',this\.checked\)"> 店舗・業者・日付・合計が分かれば完了する/);
  assert.match(h, /<input type="checkbox" onchange="invInSetting\('mode','exc_name',this\.checked\)"> 要確認の原本の名前に、分からないこと・確かめることを入れる/);
  assert.match(h, /要確認_合計不一致_2026-12-05_Marujuu-Produce_12345\.pdf/);
  assert.match(h, /要確認の名前のまま送ることはありません/);
  assert.match(h, /その業者を「自動」にしてある/); assert.match(h, /宛先が印字されていれば一致/);
  g.M._invIn.config = conf({ auto_post: true, complete_known: true, exc_name: true });
  h = vm.runInContext('invInSettings', g)();
  assert.match(h, /<input type="checkbox" checked onchange="invInSetting\('mode','complete_known'/);
  assert.match(h, /<input type="checkbox" checked onchange="invInSetting\('mode','exc_name'/);
  assert.match(h, /業者の「自動」「確認」は問わない/); assert.match(h, /宛先の住所が登録と一致しなくても止めない/);
  assert.doesNotMatch(h, /その業者を「自動」にしてある/);
  g.curLang = 'en';
  h = vm.runInContext('invInSettings', g)();
  assert.match(h, /Complete when the store, vendor, date and total are known/); assert.match(h, /Name originals that wait for a check after what is not known/);
  assert.match(h, /the vendor’s auto\/review setting does not matter/);
  g.curLang = 'ja';
  // complete_known asks first (it also posts invoices already waiting); exc_name is saved at once; off is saved at once.
  vm.runInContext('invInSetting', g)('mode', 'complete_known', true);
  assert.equal(g.calls.length, 0, 'nothing is saved before the confirmation');
  assert.match(g.modals.at(-1), /今の要確認のうち当てはまるものも、5 分ごとに少しずつ反映し/);
  assert.match(g.modals.at(-1), /invInSaveSetting\(\\?'mode\\?',\{complete_known:true\}\)/);
  await vm.runInContext('invInSaveSetting', g)('mode', { complete_known: true });
  assert.deepEqual(JSON.parse(JSON.stringify(g.calls.at(-1))), { action: 'settings_save', key: 'mode', value: { complete_known: true } });
  vm.runInContext('invInSetting', g)('mode', 'exc_name', true);
  await new Promise(r => setImmediate(r));
  assert.deepEqual(JSON.parse(JSON.stringify(g.calls.at(-1))), { action: 'settings_save', key: 'mode', value: { exc_name: true } });
  vm.runInContext('invInSetting', g)('mode', 'complete_known', false);
  await new Promise(r => setImmediate(r));
  assert.deepEqual(JSON.parse(JSON.stringify(g.calls.at(-1))), { action: 'settings_save', key: 'mode', value: { complete_known: false } });
  // Accounting sees them, cannot change them.
  const o = app('office'); o.M._invIn.config = conf({}); o.M._invIn.health = {};
  h = vm.runInContext('invInSettings', o)();
  assert.match(h, /<input type="checkbox" disabled onchange="invInSetting\('mode','complete_known'/);
  assert.match(h, /<input type="checkbox" disabled onchange="invInSetting\('mode','exc_name'/);
  vm.runInContext('invInSetting', o)('mode', 'complete_known', true);
  vm.runInContext('invInSetting', o)('mode', 'exc_name', true);
  assert.equal(o.modals.length, 0); assert.equal(o.calls.length, 0);
});
