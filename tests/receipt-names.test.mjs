// レシートの名前（Moto 2026-12-26 11:54 HST「ファイル名を今までと同じ 担当者、日付、該当店舗、内容の順に自動で…既に転送されてるファイル名も…統一されてる事が重要」）.
// Synthetic data only: the real SQL (PGlite), the real ftm-expense and invoice-intake handlers, stand-ins for Drive, the AI and mail; the app's own code
// from index.html in a VM.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { receiptName, receiptContent } from '../invoice/naming.mjs';
import { setup, put, receipt, pdf, jpg } from './ftm-receipt-world.mjs';

const rd = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const html = fs.readFileSync(new URL(process.env.FUNERGY_INDEX || '../index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const APP_NAMES = rd('deploy/receipt-names/5_アプリのレシートの店名を直す.sql'), MIG = rd('supabase/migrations/20270115090000_invoice_receipt_names.sql');
const cut = (a, b) => { const i = html.indexOf(a); assert.ok(i >= 0, a); const j = html.indexOf(b, i + a.length); assert.ok(j > i, b); return html.slice(i, j); };
const names = E => [...E.drive.items.values()].filter(f => !f.mimeType.includes('folder')).map(f => f.name).sort();
const owner = async (E, sql) => { await E.pg.exec('reset role'); await E.pg.exec(sql); await E.pg.exec('set role service_role'); };
const today = async E => (await E.q(`select to_char(now() at time zone 'Pacific/Honolulu', 'YYYY-MM-DD') d`))[0].d;

test('the name: 担当者_日付_店舗_内容_金額, the same as the app gives', () => {
  const base = { person: 'Taro Test', date: '2026-12-23', store: 'Kaimuki', category: 'supply', purpose: 'a note', amountCents: 1234, ext: 'JPG' };
  assert.equal(receiptName(base), 'Taro_Test_2026-12-23_Kaimuki_備品・消耗品_12.34.jpg');
  // the app's own code for the same receipt
  const c = {}; vm.createContext(c); vm.runInContext("var STORES=[{id:'F04-K',name:'Kaimuki'},{id:'F04-P',name:'Piikoi'},{id:'F04-A',name:'Aiea'}];" + cut('function invReceiptStoreName(', '\n\n').split('\nfunction ').slice(0, 2).join('\nfunction ') + ';this.safe=safeFileName;this.st=invReceiptStoreName;', c);
  assert.equal(c.safe('Taro Test') + '_2026-12-23_' + c.st(['F04-K'], 'F04-P') + '_' + c.safe('備品・消耗品') + '_' + (12.34).toFixed(2) + '.jpg', receiptName(base));
  assert.equal(c.st(['F04-P', 'F04-A'], 'F04-K'), 'Piikoi・Aiea'); assert.equal(c.st([], 'F04-K'), 'Kaimuki'); assert.equal(c.st(null, 'OFFICE'), 'OFFICE'); assert.equal(c.st(null, ''), '店舗未設定');
  for (const [i, o] of [[{ category: 'food', purpose: '' }, '仕入れ・仕込み'], [{ category: 'repair' }, '修繕・設備'], [{ category: 'other', purpose: '差し入れ' }, '差し入れ'], [{ category: 'other', purpose: ' ' }, 'その他'], [{}, 'その他'],
    [{ category: 'mixed', purpose: '【食材・備品・消耗品】棚は備品、飲み物は差し入れ' }, '食材・備品・消耗品'], [{ category: 'mixed' }, '複数費目'], [{ category: 'mixed', purpose: '【' }, '複数費目'], [{ category: 'other', purpose: 'A/B: "x" <y>\u0007 z。' }, 'A_B_x_y_z'],
    [{ category: 'other', purpose: 'あ'.repeat(40) }, 'あ'.repeat(20)], [{ category: 'constructor', purpose: 'x' }, 'x']]) assert.equal(receiptContent(i), o, JSON.stringify(i));
  assert.equal(receiptName({ ...base, amountCents: null }), 'Taro_Test_2026-12-23_Kaimuki_備品・消耗品.jpg'); assert.equal(receiptName({ ...base, amountCents: 0 }), 'Taro_Test_2026-12-23_Kaimuki_備品・消耗品.jpg');
  assert.equal(receiptName({ ...base, person: '', part: 2, version: 3, correction: true }), '訂正_未割当_2026-12-23_Kaimuki_備品・消耗品_12.34_p2_v3.jpg');
  for (const x of [{ date: '2026-13-01' }, { date: null }, { store: '' }, { ext: '' }]) assert.equal(receiptName({ ...base, ...x }), null);
});

test('from FTM: named when saved, with the total once read; the same name twice; a corrected total; QuickBooks gets the same name', async () => {
  const E = await setup(); await E.enableKey(); const day = await today(E), T = `Test_Crew_A_${day}_LaLa_`;
  E.fixtures.set('RN-1', { readable: true, documents: [receipt('2026-10-05', [['PAPER TOWEL', '2', '6.50', '13.00']])] });
  E.fixtures.set('RN-2', { readable: true, documents: [receipt('2026-10-04', [['SNACKS', '1', '7.82', '7.82']])] });
  E.fixtures.set('RN-3', { readable: true, documents: [receipt('2026-10-05', [['PAPER TOWELS', '1', '13.00', '13.00']], { vendor: 'Vendor A Inc.' })] });
  assert.equal((await E.ftm(put('EV-RN01', jpg('RN-1'), 'image/jpeg'))).status, 200);
  assert.equal((await E.ftm(put('EV-RN02', pdf('RN-2'), 'application/pdf', { category_id: 'other', purpose: '差し入れ' }))).status, 200);
  assert.deepEqual(names(E), [T + '備品・消耗品.jpg', T + '差し入れ.pdf'].sort(), 'saved with the name, the total not known yet');
  await E.worker(); await E.worker();
  assert.deepEqual(names(E), [T + '備品・消耗品_13.00.jpg', T + '差し入れ_7.82.pdf'].sort());
  assert.deepEqual(E.sent.map(m => m.attachment.name).sort(), names(E), 'the attachment has the name of the original');
  assert.equal((await E.ftm(put('EV-RN03', jpg('RN-3'), 'image/jpeg'))).status, 200); await E.worker(); await E.worker();
  const [d3] = await E.q(`select d.* from invoice_docs d join invoice_ftm_receipts r on r.file_id=d.file_id where r.evidence_id='EV-RN03'`);
  if (d3.status !== 'posted') { const p = await E.api({ action: 'post', doc_id: d3.id, version: d3.version, reason: '別の買い物', ack: ['duplicate_candidate'] }); assert.equal(p.status, 200, JSON.stringify(p.body)); await E.worker(); }
  assert.equal(names(E).filter(n => n.startsWith(T + '備品・消耗品_13.00')).length, 2); assert.ok(names(E).some(n => /_13\.00_2\.jpg$/.test(n)), 'never two of the same name in one folder');
  const n = E.sent.length; await E.worker(); assert.equal(E.sent.length, n, 'nothing is sent again');
});

test('while it waits to be posted QuickBooks gets the same form, with the total read', async () => {
  const E = await setup(); await E.enableKey(); const day = await today(E);
  await owner(E, `insert into invoice_settings(key, value) values ('qb_all', '{"enabled":true}') on conflict (key) do update set value=excluded.value`);
  E.fixtures.set('RN-7', { readable: true, documents: [receipt('2026-10-05', [['PAPER TOWEL', '2', '6.50', '13.00']])] });
  await E.ftm(put('EV-RN07', jpg('RN-7'), 'image/jpeg', { category_id: 'other', purpose: '事務', amount_cents: 1500 })); await E.worker(); await E.worker();
  const [d] = await E.q(`select status from invoice_docs`); assert.equal(d.status, 'review', 'the amount entered differs');
  assert.deepEqual(E.sent.map(m => m.attachment.name), [`Test_Crew_A_${day}_LaLa_事務_13.00.jpg`]);
});

test('the receipts sent before this change are renamed on the next run, and only once', async () => {
  const E = await setup(); await E.enableKey(); const day = await today(E);
  await owner(E, `insert into invoice_expense_categories(id, name_ja, name_en, kind, sort) values ('mixed', '複数費目（内訳確認）', 'Mixed items', 'other', 95)`);   // added in production on 2026-12-16
  E.fixtures.set('RN-9', { readable: true, documents: [receipt('2026-10-05', [['PAPER TOWEL', '2', '6.50', '13.00']])] });
  await E.ftm(put('EV-RN09', jpg('RN-9'), 'image/jpeg', { category_id: 'mixed', purpose: '【食材・備品】棚は備品' })); await E.worker(); await E.worker();
  const [f] = await E.q(`select * from invoice_files where source='ftm'`), done = `Test_Crew_A_${day}_LaLa_食材・備品_13.00.jpg`;
  assert.equal(f.current_name, done); assert.match(f.rename_key, /:rcpt$/); assert.equal(E.sent.length, 1);
  assert.deepEqual((await E.q(`select public.invoice_receipt_parts($1) v`, [f.id]))[0].v, { person: 'Test Crew A', date: day, store: 'LaLa', category: 'mixed', purpose: '【食材・備品】棚は備品', amount_cents: 1300 });
  // As it stood in production: named 日付_業者名_番号 with the key of the form before.
  const old = '2026-10-05_VendorA_INT-0123456789.jpg'; E.drive.items.get(f.drive_file_id).name = old;
  await owner(E, `update invoice_files set current_name='${old}', rename_key=replace(rename_key, ':rcpt', '') where source='ftm'`);
  await owner(E, MIG); const [w] = (await E.q(`select public.invoice_rename_due('{}') v`))[0].v; assert.equal(w.receipt.store, 'LaLa'); assert.equal(w.want, null);
  await E.worker(); assert.equal(E.drive.items.get(f.drive_file_id).name, done); await owner(E, MIG); await E.worker();
  assert.equal(E.sent.length, 1, 'renaming sends nothing'); assert.equal((await E.q(`select count(*)::int n from invoice_events where kind='renamed'`))[0].n, 2);
  assert.deepEqual((await E.q(`select public.invoice_rename_due('{}') v`))[0].v, []);
});

test("the app's receipts: the store the amount goes to, once; a name a person gave stays; nothing is sent, nothing else changes", async () => {
  const E = await setup(); E.drive.folder('CCR', 'Credit Card Receipts', 'INV');
  const N = [['inv1760000000001', 'F06', ['F04-K'], 'A_B_2026-12-20_LaLa_仕入れ・仕込み_10.00.pdf'], ['inv1760000000002', 'F06', ['F04-K'], 'A_B_2026-12-20_LaLa_仕入れ・仕込み_10.00.pdf'], ['inv1760000000003', '', ['F06'], 'A_B_2026-12-03__備品・消耗品_40.75.pdf'], ['inv1760000000004', 'F06', ['F04-K', 'F06'], 'C_D_2026-12-07_LaLa_差し入れ_4.00.pdf'],
    ['inv1760000000005', 'F06', ['F06'], 'A_B_2026-12-08_LaLa_その他_5.00.pdf'], ['inv1760000000006', 'F06', ['F04-K'], 'C_D_2026-12-09_LaLa_その他_6.00.pdf'], ['inv1760000000007', 'OFFICE', ['OFFICE'], 'A_B_2026-12-07_OFFICE_その他_7.00.pdf'], ['inv1760000000008', 'F06', null, 'A_B_2026-12-08_LaLa_その他_8.00.pdf']];
  await E.pg.exec('reset role'); await E.pg.exec(`insert into invoice_stores(store_id,label,active) values ('OFFICE','Office',true) on conflict do nothing`);
  for (const st of ['F06', '', 'OFFICE']) await E.pg.query(`insert into app_state(key,value) values($1,$2) on conflict (key) do update set value=excluded.value`, ['spl_invoices_' + st, JSON.stringify(N.filter(x => x[1] === st).map(x => ({ id: x[0], storeId: st, docType: 'Receipt', ...(x[2] ? { splitStores: x[2] } : {}), driveFileId: 'drv-' + x[0] })))]);
  for (const [id, st, , name] of N) {
    E.drive.file(name, pdf(id), 'CCR', { id: 'drv-' + id });
    const [f] = (await E.pg.query(`insert into invoice_files(drive_file_id, store_id, source, original_name, current_name, mime_type, intake_status, drive_state) values($1, $2, 'app', $3, $3, 'application/pdf', 'archived', 'ok') returning id`, ['drv-' + id, st || 'F06', name])).rows;
    await E.pg.query(`insert into invoice_app_receipts(store_id, entry_id, drive_file_id, image_path, registered_at, state, file_id) values($1, $2, $3, 'x', now(), 'queued', $4)`, [st, id, 'drv-' + id, f.id]);
  }
  const before = await E.q(`select id, store_id, original_name, intake_status from invoice_files order by drive_file_id`);
  await E.pg.exec(APP_NAMES); await E.pg.exec(APP_NAMES); await E.pg.exec('set role service_role');
  assert.equal((await E.q(`select count(*)::int n from invoice_files where rename_key like 'want:%'`))[0].n, 5);
  E.drive.items.get('drv-inv1760000000006').name = '人が付けた名前.pdf';
  await E.worker(); const nm = Object.fromEntries(N.map(x => ['e' + x[0].slice(-1), E.drive.items.get('drv-' + x[0]).name]));
  assert.deepEqual([nm.e1, nm.e2].sort(), ['A_B_2026-12-20_Kaimuki_仕入れ・仕込み_10.00.pdf', 'A_B_2026-12-20_Kaimuki_仕入れ・仕込み_10.00_2.pdf']); delete nm.e1; delete nm.e2;
  assert.deepEqual(nm, { e3: 'A_B_2026-12-03_LaLa_備品・消耗品_40.75.pdf', e4: 'C_D_2026-12-07_Kaimuki・LaLa_差し入れ_4.00.pdf',
    e5: N[4][3], e6: '人が付けた名前.pdf', e7: N[6][3], e8: N[7][3] });
  assert.deepEqual(await E.q(`select id, store_id, original_name, intake_status from invoice_files order by drive_file_id`), before); assert.equal(E.sent.length, 0);
  assert.equal((await E.q(`select count(*)::int n from invoice_files where rename_key like 'named:%' and rename_state='done'`))[0].n, 5);
  await owner(E, APP_NAMES); await E.worker(); assert.equal((await E.q(`select count(*)::int n from invoice_events where kind='renamed'`))[0].n, 5, 'once');
  // Drive not answering: tried again later, never lost.
  await owner(E, `update invoice_files set rename_key='want:x.pdf' where drive_file_id='drv-inv1760000000008'`); const up = E.drive.update; E.drive.update = async () => { throw new Error('drive_update_500'); };
  await E.worker(); E.drive.update = up; const [x] = await E.q(`select rename_state, rename_key, rename_next_at > now() later from invoice_files where drive_file_id='drv-inv1760000000008'`); assert.deepEqual(x, { rename_state: 'error', rename_key: 'want:x.pdf', later: true });
});

test('the app: choosing another store moves the one checked; two stores stay; the address printed on a receipt never changes the store', () => {
  const boxes = ['F04-K', 'F04-P', 'F06'].map(v => ({ value: v, checked: v === 'F04-K' })), c = { window: {}, invoiceDocType: 'Receipt', invInUsesDrive: () => false, invInModalNoteHtml: () => '', invDocTypeButtons: () => '', document: { getElementById: () => null, querySelectorAll: () => boxes } };
  vm.createContext(c); vm.runInContext(cut('function invSetStore(', '\n}\n') + '\n}', c); const on = () => boxes.filter(b => b.checked).map(b => b.value);
  vm.runInContext("invSetStore('F04-P')", c); assert.deepEqual(on(), ['F04-P']); assert.equal(c.window._invoiceStore, 'F04-P');
  boxes[2].checked = true; vm.runInContext("invSetStore('F04-K')", c); assert.deepEqual(on(), ['F04-P', 'F06'], 'two stores were chosen by a person');
  boxes[2].checked = false; vm.runInContext("invSetStore('OTHER')", c); assert.deepEqual(on(), ['F04-P'], 'a store without a box changes nothing');
  c.invoiceDocType = 'Invoice'; vm.runInContext("invSetStore('F06')", c); assert.deepEqual(on(), ['F04-P']);
  const ocr = cut('// 店舗名の自動判定', '}catch(e){}'), run = type => { const w = { invoiceDocType: type, data: { storeName: 'SYNTHETIC SHOP KAIMUKI' }, _invStoreFromText: () => ({ id: 'F04-K', name: 'Kaimuki' }), window: { _invoiceStore: 'F04-P' }, document: { getElementById: () => null }, showToast: () => {} }; vm.createContext(w); vm.runInContext(ocr + '}catch(e){}', w); return w.window._invoiceStore; };
  assert.equal(run('Receipt'), 'F04-P'); assert.equal(run('Invoice'), 'F04-K');
  assert.equal(html.split('invReceiptStoreName(').length - 1, 3, 'saving, sending again, and the function itself');
});
