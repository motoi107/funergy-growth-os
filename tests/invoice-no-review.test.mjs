// 確認なしの反映（Moto 2026-12-26 02:31 HST・UI案125）: the rules (invoice/settle.mjs), and the real worker with the real SQL on synthetic invoices:
// everything that waits is posted, set aside as a duplicate or set aside as not counted, without a person; the store is the folder's.
import test from 'node:test';
import assert from 'node:assert/strict';
import { money, settleTotal, settleVendor, settleDate, settleNumber, pagesTotal, guessKind, planFor, identify, EXCLUDE, DUPLICATE } from '../invoice/settle.mjs';
import { setup, pdf, doc, docsOf, U } from './invoice-harness.mjs';

const L = (...a) => a.map(([qty, unit_price, amount]) => ({ qty, unit_price, amount }));

test('money: a cents column apart from the dollars, print filler, no point', () => {
  const c = t => { const m = money(t); return m && [m.cents, m.point]; };
  assert.deepEqual(c('$512 40'), [51240, true]); assert.deepEqual(c('1,512 40'), [151240, true]); assert.deepEqual(c('*$33.10'), [3310, true]);
  assert.deepEqual(c('#45.07'), [4507, true]); assert.deepEqual(c('51240'), [5124000, false]); assert.deepEqual(c('-$6.10'), [-610, true]);
  assert.deepEqual(c('$20.10-'), [-2010, true]); assert.deepEqual(c('.45'), [45, true]); assert.deepEqual(c('6.30 T'), [630, true]);
  assert.equal(money(null), null); assert.equal(money('n/a'), null); assert.equal(money(''), null);
});

test('the total: printed, unless the original itself says it was misread', () => {
  const t = (x, hist) => { const r = settleTotal({ lines: [], ...x }, hist); return [r.cents, r.how]; };
  const hist = { n: 40, max: 210000 };
  assert.deepEqual(t({ total: '$301.50', tax: '1.50', lines: L(['1', '300.00', '300.00']) }, hist), [30150, 'printed']);
  // Lines that do not add up do not change a printed total (a line is misread more often than the total).
  assert.deepEqual(t({ total: '$301.50', lines: L(['1', '300.00', '250.00']) }, hist), [30150, 'printed']);
  assert.deepEqual(t({ total: '$301 50', lines: L(['1', '300', '30000']) }, hist), [30150, 'printed']);
  assert.deepEqual(t({ total: '30150', lines: L(['1', '300.00', '300.00']) }, hist), [30150, 'point']);
  assert.deepEqual(t({ total: '30150', lines: L([null, null, null]) }, hist), [30150, 'printed'].map((v, i) => (i ? 'point' : v)));
  // "$" read as a digit in front.
  assert.deepEqual(t({ total: '8301.50', lines: L([null, null, null]) }, hist), [30150, 'first_digit']);
  assert.deepEqual(t({ total: '930.15', tax: '.15', lines: L(['1', '30.00', '30.00']) }, hist), [3015, 'first_digit']);
  // One digit differs from lines + tax.
  assert.deepEqual(t({ total: '$381.50', tax: '1.50', lines: L(['1', '300.00', '300.00']) }, hist), [30150, 'digit']);
  // … but only when quantity × price gives every amount: a line misread is not a reason to change the printed total.
  assert.deepEqual(t({ total: '$381.50', tax: '1.50', lines: L(['1', '380.00', '300.00']) }, hist), [38150, 'printed']);
  // No total: the lines; half of them; nothing.
  assert.deepEqual(t({ total: null, tax: '1.50', lines: L(['2', '150.00', null]) }, hist), [30150, 'sum']);
  assert.deepEqual(t({ total: null, lines: L(['1', '20.00', '20.00'], [null, null, null]) }, hist), [2000, 'part']);
  assert.deepEqual(t({ total: null, lines: L(['1', '20.00', '20.00'], [null, null, null], [null, null, null]) }, hist), [null, 'none']);
  assert.deepEqual(t({ total: null }, hist), [null, 'none']); assert.deepEqual(t({ total: '0.00' }, hist), [null, 'none']);
  // FOOD / NON-FOOD / Sales Tax are parts of the total, not charges on top of it.
  assert.deepEqual(t({ total: null, tax: '1.50', other_charges: [{ label: 'FOOD', amount: '301.50' }], lines: L(['1', '300.00', '300.00']) }, hist), [30150, 'sum']);
  assert.deepEqual(t({ total: null, other_charges: [{ label: 'Fuel surcharge', amount: '5.00' }], lines: L(['1', '300.00', '300.00']) }, hist), [30500, 'sum']);
  assert.deepEqual(t({ total: '-$12.30' }, hist), [-1230, 'printed']);
  // Without a point anywhere and far beyond what the vendor ever billed; a new vendor's round amount stays.
  assert.deepEqual(t({ total: '$4500', lines: L(['1', '4500', '4500']) }, { n: 1, max: 4000 }), [4500, 'point']);
  assert.deepEqual(t({ total: '$4500', lines: L(['1', '4500', '4500']) }, { n: 0, max: 0 }), [450000, 'printed']);
});

test('the vendor: a misread name is its vendor, the number helps when there is no name, two alike go by use', () => {
  const vs = [{ vendor_key: 'a', display_name: 'NORTH HARBOR TRADING INC', aliases: [] }, { vendor_key: 'b', display_name: 'Sunny', aliases: ['SUNNY FARM CO., LTD.'] },
    { vendor_key: 'c', display_name: 'Old Sunny', merged_into: 'b' }, { vendor_key: 'd', display_name: 'Lee', aliases: [] }];
  const f = (n, by, uses, list = vs) => { const r = settleVendor(n, list, by, uses); return [r.vendor && r.vendor.vendor_key, r.how]; };
  assert.deepEqual(f('RTH HARBOR TRADING INC'), ['a', 'name']); assert.deepEqual(f('N0RTH HARBOR TRADlNG'), ['a', 'name']);
  assert.deepEqual(f('Sunny Farm'), ['b', 'name']); assert.deepEqual(f('SUNNY FARM CO LTD'), ['b', 'name']);
  assert.deepEqual(f('Brand New Shop'), [null, 'new']); assert.deepEqual(f(null), [null, 'new']); assert.deepEqual(f(null, 'a'), ['a', 'number']);
  const twin = [...vs, { vendor_key: 'a2', display_name: 'NORTH HARBOR TRADING, INC.', aliases: [] }];
  assert.deepEqual(f('NORTH HARBOR TRADING INC', null, { a: 3, a2: 90 }, twin), ['a2', 'name']);
  assert.deepEqual(f('NORTH HARBOR TRADING INC', null, {}, twin), [null, 'new']);
  assert.equal(guessKind('Kona Fish Market'), 'food'); assert.equal(guessKind('ABC Air Conditioning'), 'nonfood');
});

test('the number over the barcode is the invoice number and the order number; the total of the last page is checked against page 1', () => {
  assert.equal(settleNumber('30012345550678', 7), '3001234'); assert.equal(settleNumber('3001234555067', 7), '3001234'); assert.equal(settleNumber('3001234', 7), '3001234');
  assert.equal(settleNumber('30012345', 7), '30012345'); assert.equal(settleNumber('AB012345550678', 7), 'AB012345550678'); assert.equal(settleNumber('30012345550678', null), '30012345550678'); assert.equal(settleNumber(null, 7), null);
  assert.deepEqual(pagesTotal(30510, 78000, 1500), { cents: 80510, how: 'pages' });       // $805.10 read as $305.10
  assert.deepEqual(pagesTotal(80510, 78000, 1500), { cents: 80510, how: 'printed' });
  assert.deepEqual(pagesTotal(30150, 30000, 30000), { cents: 30150, how: 'printed' });    // the "last page" is the whole invoice
  assert.deepEqual(pagesTotal(5000, 78000, 0), { cents: 5000, how: 'printed' });          // nothing near: as printed
});

test('dates: the year misread, impossible dates and closed months go by the day it was uploaded', () => {
  const f = (d, up = '2026-10-06', closed = '2026-08') => { const r = settleDate(d, up, closed); return [r.date, r.how]; };
  assert.deepEqual(f('2026-10-02'), ['2026-10-02', 'printed']); assert.deepEqual(f('2025-10-02'), ['2026-10-02', 'year']); assert.deepEqual(f('2028-10-02'), ['2026-10-02', 'year']);
  assert.deepEqual(f('2026-08-20'), ['2026-10-06', 'upload']); assert.deepEqual(f('2026-12-30'), ['2026-10-06', 'upload']); assert.deepEqual(f(null), ['2026-10-06', 'missing']);
  assert.deepEqual(f('2025-12-30', '2026-01-03', '2025-11'), ['2025-12-30', 'printed']); assert.deepEqual(f('2026-12-30', '2026-01-03', '2025-11'), ['2025-12-30', 'year']);
});

const NO = async (E, on = true) => { await E.pg.exec('reset role'); await E.q(`update invoice_settings set value=value||$1::jsonb where key='mode'`, [JSON.stringify({ no_review: on, auto_confirmed: true })]); await E.pg.exec('set role service_role'); };
const L1 = [['06263', 'SHIRO MISO 12/500G', '2', '60.00', '120.00', 'CS', '12/500G']];
const put = (E, tag, documents, folder = 'U6', opts) => { E.fixtures.set(tag, { readable: true, documents }); return E.drive.file(tag + '.pdf', pdf(tag), folder, opts); };
const one = async (E, id) => (await docsOf(E, id))[0];
const settle = async E => { for (let i = 0; i < 4; i++) { const r = await E.worker(); assert.equal(r.body.ok, true, JSON.stringify(r.body)); } };

test('the switch off: nothing changes; on: what waits is decided without a person, by the folder it is in', async t => {
  const E = await setup();
  const ids = {
    vendorReview: put(E, 'NR-01', [doc('5001', '2026-10-05', L1, { vendor: 'VendorB' })]),
    shipTo: put(E, 'NR-02', [doc('5002', '2026-10-05', L1, { ship: 'Somewhere Else, 9 Unknown Rd' })]),
    otherStore: put(E, 'NR-03', [doc('5003', '2026-10-05', L1, { ship: 'Totoya Kaimuki, 200 Sample Ave' })]),
    mismatch: put(E, 'NR-04', [doc('5004', '2026-10-05', L1, { total: '125.00' })]),
    noLineAmount: put(E, 'NR-05', [{ ...doc('5005', '2026-10-05', L1, { total: '$120.00' }), subtotal: null, lines: [{ ...doc('x', '2026-10-05', L1).lines[0], amount: null }] }]),
    noTotal: put(E, 'NR-06', [{ ...doc('5006', '2026-10-05', L1), total: null }]),
    misspelt: put(E, 'NR-07', [doc('5007', '2026-10-05', L1, { vendor: 'ENDOR A INC' })]),
    unknown: put(E, 'NR-08', [doc('5008', '2026-10-05', L1, { vendor: 'Brand New Fish Market' })]),
    wrongYear: put(E, 'NR-09', [doc('5009', '2025-10-05', L1)]),
    noDate: put(E, 'NR-10', [doc('5010', null, L1)]),
    noNumber: put(E, 'NR-11', [doc(null, '2026-10-04', [['06263', 'SHIRO MISO 12/500G', '1', '61.00', '61.00', 'CS', '12/500G']])]),
    packing: put(E, 'NR-12', [doc('5012', '2026-10-05', [['06263', 'SHIRO MISO 12/500G', '3', '60.00', '180.00', 'CS', '12/500G']], { type: 'packing_list' })]),
    twoInOne: put(E, 'NR-13', [doc('5013', '2026-10-05', L1), doc('5014', '2026-10-05', L1)]),
    statement: put(E, 'NR-14', [doc('5015', '2026-10-05', L1, { type: 'statement' })]),
    receipt: put(E, 'NR-15', [doc('5016', '2026-10-05', L1, { type: 'receipt' })]),
    credit: put(E, 'NR-16', [doc('5017', '2026-10-05', L1, { type: 'credit_memo' })]),
    nothing: put(E, 'NR-17', [{ ...doc('5018', '2026-10-05', L1), subtotal: null, total: null, lines: [{ page: 1, description: 'x' }] }]),
    workOrder: put(E, 'NR-18', [doc('5019', '2026-10-05', L1, { type: 'other' })]),
  };
  const blank = E.drive.file('blank.pdf', pdf('NOTHING-HERE'), 'U6');
  await t.test('off: they wait, and the setting is only read', async () => {
    await settle(E); await settle(E);
    for (const [k, id] of Object.entries(ids)) if (k !== 'x') assert.equal((await one(E, id)).status, 'review', k);
    assert.equal((await one(E, blank)).status, 'review');
    assert.deepEqual((await E.db.rpc('invoice_auto_waiting', {})).items, []);
    const d = await one(E, ids.mismatch);
    await assert.rejects(E.db.rpc('invoice_auto_decide', { doc_id: d.id, version: d.version, plan: { action: 'exclude', why: 'statement' } }), /auto_off/);
  });
  await t.test('on: posted with the values chosen, each kept with what was printed', async () => {
    await NO(E); await settle(E);
    assert.equal((await E.q(`select count(*)::int n from invoice_docs where status='review'`))[0].n, 0, JSON.stringify(await E.q(`select invoice_no, status, reasons, auto_result from invoice_docs where status='review'`)));
    const want = { vendorReview: 12000, shipTo: 12000, otherStore: 12000, mismatch: 12500, noLineAmount: 12000, noTotal: 12000, misspelt: 12000, unknown: 12000, wrongYear: 12000, noDate: 12000,
      noNumber: 6100, packing: 18000, workOrder: 12000 };
    for (const [k, cents] of Object.entries(want)) {
      const d = await one(E, ids[k]);
      assert.equal(d.status, 'posted', k + JSON.stringify(d.auto_result)); assert.equal(d.posted_mode, 'auto', k); assert.equal(Number(d.total_cents), cents, k); assert.equal(d.store_id, 'F06', k);
      assert.equal(d.auto_result.action, 'post', k);
    }
    const y = await one(E, ids.wrongYear);
    assert.equal(y.effective_date.toISOString().slice(0, 10), '2026-10-05'); assert.deepEqual(y.auto_result.notes, [{ code: 'invoice_date', how: 'year', from: '2025-10-05', to: '2026-10-05' }]);
    assert.equal((await one(E, ids.noDate)).invoice_date.toISOString().slice(0, 10), '2026-10-06');         // the Hawaii day of the upload
    assert.equal((await one(E, ids.misspelt)).vendor_key, 'v1');
    const u = await one(E, ids.unknown); assert.match(u.vendor_key, /^auto-/); assert.equal(u.vendor_name, 'Brand New Fish Market'); assert.equal(u.food_kind, 'food');
    const s = await one(E, ids.noTotal); assert.equal(s.auto_result.estimated, true); assert.deepEqual(s.auto_result.notes[0], { code: 'total', how: 'sum', from: null, to: 12000 });
    for (const d of await docsOf(E, ids.twoInOne)) assert.equal(d.status, 'posted');
  });
  await t.test('on: what is not a purchase is set aside with the reason, and can be brought back', async () => {
    for (const [k, why] of [['statement', 'statement'], ['receipt', 'receipt'], ['credit', 'credit_memo'], ['nothing', 'no_amount']]) {
      const d = await one(E, ids[k]); assert.equal(d.status, 'rejected', k); assert.equal(d.auto_result.why, why, k);
      const [e] = await E.q(`select actor, data from invoice_events where doc_id=$1 and kind='marked_reject'`, [d.id]);
      assert.equal(e.actor, 'auto'); assert.equal(e.data.reason, '自動：' + EXCLUDE[why][0]);
    }
    assert.equal((await one(E, blank)).auto_result.why, 'unreadable');
    // A person's word is the last one: brought back, it waits for them and is never decided again.
    const d = await one(E, ids.credit);
    assert.equal((await E.api('tok-gm', { action: 'mark', doc_id: d.id, version: d.version, mark: 'reopen', reason: '戻す' })).status, 200, 'reopen');
    await settle(E); assert.equal((await one(E, ids.credit)).status, 'review');
  });
  await t.test('the purchases count what was posted automatically as confirmed; nothing waits', async () => {
    const ym = await E.db.rpc('invoice_purchase_publish', { yms: ['2026-10'], force: true }).catch(e => e);
    const [m] = await E.q(`select value from app_state where key='invoice_purchase_2026-10'`);
    assert.ok(m, String(ym)); const tot = m.value.stores.F06.tot;
    const n = (await E.q(`select count(*)::int n, sum(total_cents)::int c from invoice_docs where status='posted' and store_id='F06'`))[0];
    assert.ok(tot.A && tot.A.by.posted_auto, 'counted'); assert.equal(tot.A.n, n.n); assert.equal(tot.A.c, n.c); assert.equal(tot.A.by.posted_auto.n, n.n);
    assert.equal((tot.C && tot.C.n) || 0, 1);          // the one a person brought back
    assert.equal(tot.E, undefined);
    // Without mode.auto_confirmed it waits to be reconciled, as before (Moto 2026-10-29).
    const set = async v => { await E.pg.exec('reset role'); await E.q(`update invoice_settings set value=value||$1::jsonb where key='mode'`, [JSON.stringify({ auto_confirmed: v })]); await E.pg.exec('set role service_role'); };
    await set(false); const w = (await E.db.rpc('invoice_purchase_publish', { yms: ['2026-10'], force: true }), (await E.q(`select value from app_state where key='invoice_purchase_2026-10'`))[0].value.stores.F06.tot);
    assert.equal(w.A, undefined); assert.equal(w.C.by.unreconciled.n, n.n); await set(true);
  });
  await t.test('running again changes nothing', async () => {
    const before = await E.q(`select id, version, status from invoice_docs order by id`); await settle(E);
    assert.deepEqual(await E.q(`select id, version, status from invoice_docs order by id`), before);
  });
});

test('the same invoice counts once: rescans, pages, revisions, two stores, a number read twice', async t => {
  const E = await setup(); await NO(E);
  const n = async no => E.q(`select d.id, d.store_id, d.status, d.total_cents::int c, d.auto_result r, d.duplicate_of, d.invoice_no_norm from invoice_docs d where d.invoice_no=$1 order by d.created_at, d.id`, [no]);
  await t.test('photographed again with a line read differently', async () => {
    put(E, 'SM-A1', [doc('6001', '2026-10-05', L1)]); await settle(E);
    put(E, 'SM-A2', [doc('6001', '2026-10-05', [['06263', 'SHIR0 MIS0', '2', '60.00', '120.00', 'CS']])]); await settle(E);
    const [a, b] = await n('6001'); assert.deepEqual([a.status, b.status, b.duplicate_of], ['posted', 'duplicate', a.id]); assert.equal(b.r.why, 'same');
  });
  await t.test('page 1 (no total) is counted from its lines until page 2 with the total comes; the other way round too', async () => {
    const p1 = no => ({ ...doc(no, '2026-10-05', L1), subtotal: null, total: null }), p2 = no => ({ ...doc(no, '2026-10-05', [['01111', 'SAKE', '1', '30.00', '30.00', 'CS', '6/1.8L']]), subtotal: null, total: '$150.75' });
    put(E, 'PG-A1', [p1('6002')]); await settle(E);
    let r = await n('6002'); assert.deepEqual([r[0].status, r[0].c], ['posted', 12000]);
    put(E, 'PG-A2', [p2('6002')]); await settle(E);
    r = await n('6002'); assert.deepEqual(r.map(x => [x.status, x.c]), [['superseded', 12000], ['posted', 15075]]);
    put(E, 'PG-B2', [p2('6003')]); await settle(E); put(E, 'PG-B1', [p1('6003')]); await settle(E);
    r = await n('6003'); assert.deepEqual(r.map(x => [x.status, x.r.why || null]), [['posted', null], ['duplicate', 'page']]);
  });
  await t.test('two pages with one digit of the number misread, the long number over the barcode and the total misread: one invoice', async () => {
    for (let i = 0; i < 10; i++) put(E, 'LN-' + i, [doc('70011' + (10 + i), '2026-10-01', [['06263', 'SHIRO MISO 12/500G', String(i + 1), '61.00', ((i + 1) * 61).toFixed(2), 'CS', '12/500G']])]); await settle(E);
    const p1 = no => ({ ...doc(no, '2026-10-05', [['06263', 'SHIRO MISO 12/500G', '10', '78.00', '780.00', 'CS', '12/500G']]), subtotal: null, total: null, pages_marked: ['PAGE 1'] });
    const p2 = (no, total) => ({ ...doc(no, '2026-10-05', [['01111', 'SAKE', '1', '15.00', '15.00', 'CS', '6/1.8L']]), subtotal: null, total, pages_marked: ['PAGE 2'] });
    put(E, 'TP-B', [p2('7002234', '$305.10')]); await settle(E); put(E, 'TP-A', [p1('70022385550678')]); await settle(E);
    let a = await n('7002234'), b = await n('70022385550678');
    assert.deepEqual([a[0].status, b[0].status, b[0].c, b[0].invoice_no_norm, b[0].r.how], ['superseded', 'posted', 80510, '7002238', 'pages']);
    put(E, 'TP-C', [p1('7003234')]); await settle(E); put(E, 'TP-D', [p2('7003238', '$805.10')]); await settle(E);
    a = await n('7003234'); b = await n('7003238'); assert.deepEqual([a[0].status, b[0].status, b[0].c], ['superseded', 'posted', 80510]);
    // Two whole invoices of one day whose numbers differ by one digit stay two.
    put(E, 'TP-E', [doc('7004234', '2026-10-05', L1)]); put(E, 'TP-F', [doc('7004235', '2026-10-05', L1)]); await settle(E);
    assert.deepEqual([(await n('7004234'))[0].status, (await n('7004235'))[0].status], ['posted', 'posted']);
  });
  await t.test('a revised invoice takes the place of the earlier one; one digit read differently does not', async () => {
    put(E, 'RV-1', [doc('6004', '2026-10-05', L1)]); await settle(E);
    put(E, 'RV-2', [doc('6004', '2026-10-05', [['06263', 'SHIRO MISO 12/500G', '1', '60.00', '60.00', 'CS', '12/500G']])]); await settle(E);
    assert.deepEqual((await n('6004')).map(x => [x.status, x.c]), [['superseded', 12000], ['posted', 6000]]);
    put(E, 'RV-3', [doc('6005', '2026-10-05', L1)]); await settle(E);
    put(E, 'RV-4', [{ ...doc('6005', '2026-10-05', L1, { total: '$180.00' }), subtotal: null, lines: [{ page: 1, description: 'x' }] }]); await settle(E);
    assert.deepEqual((await n('6005')).map(x => [x.status, x.r.why || null]), [['posted', null], ['duplicate', 'reading']]);
  });
  await t.test('put in another store’s folder: the folder it was put in last is the store', async () => {
    put(E, 'ST-1', [doc('6006', '2026-10-05', L1)], 'UK'); await settle(E);
    put(E, 'ST-2', [doc('6006', '2026-10-05', L1, { marks: ['1/1'] })], 'U6'); await settle(E);
    assert.deepEqual((await n('6006')).map(x => [x.store_id, x.status]), [['F04-K', 'superseded'], ['F06', 'posted']]);
    // Different amounts are two invoices.
    put(E, 'ST-3', [doc('6007', '2026-10-05', L1)], 'UK'); put(E, 'ST-4', [doc('6007', '2026-10-05', [['06263', 'SHIRO MISO 12/500G', '5', '60.00', '300.00', 'CS', '12/500G']])], 'U6'); await settle(E);
    assert.deepEqual((await n('6007')).map(x => x.status), ['posted', 'posted']);
  });
  await t.test('two invoices of one day with the same amount and different numbers both count; a packing list of one of them does not', async () => {
    put(E, 'TW-1', [doc('6008', '2026-10-03', L1)]); put(E, 'TW-2', [doc('6009', '2026-10-03', L1)]); await settle(E);
    assert.equal((await n('6008'))[0].status, 'posted'); assert.equal((await n('6009'))[0].status, 'posted');
    put(E, 'TW-3', [doc('ORDER-77', '2026-10-03', L1, { type: 'packing_list' })]); await settle(E);
    const [p] = await n('ORDER-77'); assert.deepEqual([p.status, p.r.why], ['duplicate', 'day']);
  });
  await t.test('a number misread as an old invoice’s: both count', async () => {
    put(E, 'OL-1', [doc('6010', '2026-09-02', L1)], 'U6', { created: '2026-10-06T19:00:00Z' }); await settle(E);
    put(E, 'OL-2', [doc('6010', '2026-10-05', [['06263', 'SHIRO MISO 12/500G', '4', '60.00', '240.00', 'CS', '12/500G']])]); await settle(E);
    const r = await n('6010'); assert.deepEqual(r.map(x => x.status), ['posted', 'posted']); assert.match(r[1].invoice_no_norm, /^6010~/);
  });
  for (const w of Object.keys(DUPLICATE)) assert.equal(DUPLICATE[w].length, 2);
});

test('QuickBooks: what the system set aside still goes; what a person set aside, a statement or the same invoice twice does not', async () => {
  const E = await setup(); await NO(E);
  await E.pg.exec('reset role'); await E.q(`update invoice_settings set value=value||'{"enabled":true}' where key='qb_all'`); await E.q(`update invoice_settings set value=value||'{"since":"2026-10-01"}' where key='qb'`); await E.pg.exec('set role service_role');
  const ids = { page: 0 };
  put(E, 'QB-1', [{ ...doc('7001', '2026-10-05', L1), total: '$150.75', subtotal: null }]); await settle(E);
  ids.page = put(E, 'QB-2', [{ ...doc('7001', '2026-10-05', L1), subtotal: null, total: null }]);
  ids.nothing = put(E, 'QB-3', [{ ...doc('7002', '2026-10-05', L1), subtotal: null, total: null, lines: [{ page: 1, description: 'x' }] }]);
  ids.statement = put(E, 'QB-4', [doc('7003', '2026-10-05', L1, { type: 'statement' })]);
  ids.receipt = put(E, 'QB-5', [doc('7004', '2026-10-05', L1, { type: 'receipt' })]);
  ids.again = put(E, 'QB-6', [doc('7001', '2026-10-05', [['06263', 'M1SO', '2', '75.00', '150.00', 'CS']], { total: '$150.75' })]);
  await settle(E);
  const ready = async id => { const [f] = await E.q(`select id from invoice_files where drive_file_id=$1`, [id]); const r = (await E.q(`select public.invoice_qb_ready_all($1) v`, [f.id]))[0].v; return r.why || 'goes'; };
  assert.deepEqual([await ready(ids.page), await ready(ids.nothing), await ready(ids.receipt), await ready(ids.statement), await ready(ids.again)], ['goes', 'goes', 'goes', 'not_voucher', 'duplicate']);
  const d = await one(E, ids.nothing);
  let r = await E.api('tok-gm', { action: 'mark', doc_id: d.id, version: d.version, mark: 'reopen', reason: 'x' }); assert.equal(r.status, 200, JSON.stringify(r.body));
  r = await E.api('tok-gm', { action: 'mark', doc_id: d.id, version: r.body.version, mark: 'reject', reason: '不要' }); assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(await ready(ids.nothing), 'rejected');
});

test('what the database refuses waits for a person once; a person’s correction is kept', async () => {
  const E = await setup();
  const a = put(E, 'HD-1', [doc('8001', '2026-10-05', L1, { total: '131.00' })]); await settle(E);
  let d = await one(E, a);
  const r = await E.api('tok-gm', { action: 'edit', doc_id: d.id, version: d.version, header: { total_cents: 13900 }, lines: [], reason: '原本どおり' }); assert.equal(r.status, 200, JSON.stringify(r.body));
  await NO(E); await settle(E);
  d = await one(E, a); assert.deepEqual([d.status, Number(d.total_cents)], ['posted', 13900]);
  // A plan the database does not accept: set aside for a person, not tried in every run.
  const x = { doc: { id: d.id, version: d.version } };
  await assert.rejects(E.db.rpc('invoice_auto_decide', { doc_id: x.doc.id, version: x.doc.version, plan: { action: 'post' }, header: {} }), /invalid_state/);
  const b = put(E, 'HD-2', [doc('8002', '2026-10-05', L1)]);
  const real = E.db.rpc; E.db.rpc = async (n, p) => { if (n === 'invoice_auto_scope') { const e = new Error('synthetic_rule'); e.code = 'P0001'; throw e; } return real(n, p); };
  await settle(E); E.db.rpc = real;
  let h = await one(E, b); assert.deepEqual([h.status, h.auto_result && h.auto_result.action, h.auto_result && h.auto_result.why], ['review', 'hold', 'synthetic_rule']);
  await settle(E); assert.equal((await one(E, b)).status, 'review');
  // No answer from the database: decided in the next run.
  const c = put(E, 'HD-3', [doc('8003', '2026-10-05', L1)]);
  E.db.rpc = async (n, p) => { if (n === 'invoice_auto_scope') throw new Error('fetch failed'); return real(n, p); };
  await settle(E); assert.deepEqual([(await one(E, c)).status, (await one(E, c)).auto_result], ['review', null]);
  E.db.rpc = real; await settle(E); assert.equal((await one(E, c)).status, 'posted');
  // Browser roles reach none of it.
  await E.pg.exec('reset role');
  for (const f of ['invoice_auto_waiting(jsonb)', 'invoice_auto_scope(jsonb)', 'invoice_auto_decide(jsonb)', 'invoice_no_review_on()']) for (const role of ['anon', 'authenticated'])
    assert.equal((await E.q(`select has_function_privilege($1, 'public.' || $2, 'execute') v`, [role, f]))[0].v, false, role + f);
});
