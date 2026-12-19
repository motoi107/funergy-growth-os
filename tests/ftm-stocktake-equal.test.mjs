// 受け入れ ⑧：FTM で数えて FTM から確定したものが、今の画面（本物の index.html の setInvSplit・invComputeTotals・saveInventory を VM で）で
// 同じ数を手で入れて確定したものと同じか（数・品目の金額・業者別・区分別・総額・明細の形・原価の月の行）。合成データだけ。
import test from 'node:test';
import assert from 'node:assert/strict';
import { world, line, ITEMS, CATS, STORE } from './ftm-stocktake-world.mjs';
import { loadApp } from './ftm-stocktake-app.mjs';

const YM = '2026-12';
const STORES = [{ id: 'F04-K', brand: 'Totoya', liquorLicense: false }, { id: 'F04-P', brand: 'Totoya' }];
// 店で数えた数（冷凍・冷蔵。null は入れていない）
const COUNTS = {
  400001: [2, 0.5], 400002: [0.3, 0.1], 400003: [4, null], 400004: [1.5, 0], 400005: [0, 48], 400006: [1250.5, 0],
  400007: [3.5, 0], 400008: [2, null], 400009: [3, 0], 400010: [0, 1], 400011: [2, 0], 400012: [1, 1],
};
const PRICE = { 400003: { p: 12.9, _at: 1765000000000, by: 'Lia Lead' } };   // その月の手入力の仕入価格（Totoya）
// FTM の商品 → Funergy＋ の品（換算）。400010〜400012 は今の画面で手で入れる。400006（仕込品）は FTM の「棚卸し専用」から直接
const FTM = [
  ['910001', 400001, 'Sea Co', 'Herring Roe', 'pack', 1], ['910002', 400002, 'JFC', 'Ikura', 'pack', 1], ['910003', 400003, 'JFC', 'Soy Sauce', 'bottle', 1],
  ['910004', 400004, 'JFC', 'Cooking Sake', 'bottle', 1], ['910005', 400005, 'Costco', 'Cola', 'case', 24], ['910007', 400007, 'Sea Co', 'Tobiko', 'pack', 1],
  ['910008', 400008, 'Costco', 'Napkin', 'case', 1], ['910009', 400009, 'Local Farm', 'Free Herb', 'bunch', 1],
];
const MANUAL = [400010, 400011, 400012];
const plain = v => JSON.parse(JSON.stringify(v));
const values = raw => Object.fromEntries(Object.entries(raw || {}).filter(([k]) => k !== '_at'));

// 今の画面で全部を手で入れて確定する
function appPath(extra = {}) {
  const app = loadApp({ m_ingredients: ITEMS, m_categories: CATS, store_ingredients: { TOTOYA: ITEMS.map(i => i.code) }, ['inv_price_' + STORE + '_' + YM]: PRICE, ...extra },
    { stores: STORES });
  for (const [code, [f, r]] of Object.entries(COUNTS)) {
    if (f != null) app.ctx.setInvSplit(STORE, Number(code), 'f', String(f), YM);
    if (r != null) app.ctx.setInvSplit(STORE, Number(code), 'r', String(r), YM);
  }
  const totals = plain(app.ctx.invComputeTotals(STORE, YM));
  const draft = plain(app.st.ls['inv_count_' + STORE + '_' + YM]);
  app.ctx.saveInventory(STORE, YM);
  assert.deepEqual(app.st.alerts, [], 'the app confirmed without an alert');
  return { app, totals, draft, snap: plain(app.st.ls['inv_hist_' + STORE].at(-1)), fc: plain(app.st.ls['fc_monthly_' + STORE + '_' + YM]) };
}

async function ftmPath(a, extra = {}, { viaFtm = true } = {}) {
  const w = await world();
  await w.setKv('inv_price_' + STORE + '_' + YM, PRICE);
  for (const [k, v] of Object.entries(extra)) await w.setKv(k, v);
  // 今の画面で入れた分（同じ形・同じ時刻の印）
  const manual = viaFtm ? MANUAL : Object.keys(COUNTS).map(Number);
  const draft = { _at: {} };
  for (const code of manual) for (const part of ['f', 'r']) { const k = code + ':' + part; if (k in a.draft) { draft[k] = a.draft[k]; draft._at[k] = a.draft._at[k]; } }
  await w.setKv('inv_count_' + STORE + '_' + YM, draft);
  const layout = {};
  if (viaFtm) {
    for (const [id, code] of FTM) layout[id] = COUNTS[code][1] == null ? ['A'] : ['A', 'B'];
    layout['plus:400006'] = ['A', 'B'];
  }
  await w.ok('C1', 'open', { sessionId: 'sess-equal-1', layout });
  if (viaFtm) {
    await w.ok('L1', 'locations', { eventId: w.eid(), buckets: { A: 'f', B: 'r' }, expectVersion: 0 });
    const m = await w.ok('L1', 'mapping', { eventId: w.eid(), items: [
      ...FTM.map(([id, code, vendor, name, unit, factor]) => ({ itemId: id, kind: 'link', plusCode: code, ftmVendor: vendor, ftmName: name, ftmUnit: unit, factor, expectVersion: 0 })),
      { itemId: 'plus:400006', kind: 'plus_direct', expectVersion: 0 }] });
    assert.ok(m.items.every(i => i.status === 'saved'), JSON.stringify(m.items));
    const entries = [];
    for (const [id, code, vendor, name, unit, factor] of FTM) {
      const [f, r] = COUNTS[code];
      entries.push(line(id, 'A', f / factor, 1, { vendor, name, stockUnit: unit }));
      if (r != null) entries.push(line(id, 'B', r / factor, 1, { vendor, name, stockUnit: unit }));
    }
    entries.push(line(null, 'A', 1250.5, 1, { sourceItemId: undefined, plusCode: '400006', vendor: '', name: 'Prep Tare', stockUnit: 'g' }));
    entries.push(line(null, 'B', 0, 1, { sourceItemId: undefined, plusCode: '400006', vendor: '', name: 'Prep Tare', stockUnit: 'g' }));
    const ap = await w.ok('C1', 'apply', { sessionId: 'sess-equal-1', eventId: w.eid(), catalogVersion: await w.cv(), entries });
    assert.equal(ap.counts.applied, 16, JSON.stringify(ap.counts));
  }
  const sm = await w.ok('L1', 'summary', { sessionId: 'sess-equal-1' });
  assert.equal(sm.ready, true, JSON.stringify({ blocking: sm.blocking, missing: sm.missing }));
  const fin = await w.ok('L1', 'finalize', { sessionId: 'sess-equal-1', eventId: w.eid(), catalogVersion: sm.catalogVersion,
    confirm: { grandCents: sm.grandCents, draftRevision: sm.draftRevision, catalogVersion: sm.catalogVersion, noPriceAck: sm.noPrice } });
  assert.equal(fin.finalized, true);
  const hist = await w.kv('spl_inv_hist_' + STORE + '_' + YM);
  return { w, sm, fin, raw: await w.kv('inv_count_' + STORE + '_' + YM), snap: hist[0], fc: await w.kv('fc_monthly_' + STORE + '_' + YM) };
}

function sameSnap(s, a) {
  assert.deepEqual(s.lines, a.snap.lines, 'every line (quantity, freezer/fridge, unit value, amount, class, vendor, flags) in the same order');
  assert.equal(s.grand, a.snap.grand, 'the same grand total, to the last digit');
  assert.deepEqual(s.perVendor, a.snap.perVendor, 'the same vendor totals');
  assert.deepEqual(s.perClass, a.snap.perClass, 'the same class totals');
  for (const k of ['ym', 'by', 'mode']) assert.equal(s[k], a.snap[k], k);
  assert.match(s.date, /^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}$/, 'the same date format as the app');
  assert.equal(s.via, 'FTM'); assert.equal(typeof s._mut, 'number');
}
function sameFc(fc, a) {
  for (const k of ['beginInv', 'endInv', 'invMonth', 'sales', '_by']) assert.deepEqual(fc[k], a.fc[k], 'fc ' + k);
  assert.equal('beginAuto' in fc, 'beginAuto' in a.fc, 'beginAuto is there only when the app writes it');
  assert.deepEqual(fc.beginAuto, a.fc.beginAuto, 'fc beginAuto');
  assert.equal(fc.history.length, a.fc.history.length, 'the same history length');
  const [x, y] = [fc.history.at(-1), a.fc.history.at(-1)];
  for (const k of ['endInv', 'by', 'redo']) assert.deepEqual(x[k], y[k], 'history ' + k);
  for (let i = 0; i < fc.history.length - 1; i++) assert.deepEqual(fc.history[i], a.fc.history[i], 'earlier history kept');
  assert.equal(typeof fc._at, 'number');
  assert.deepEqual(Object.keys(fc).sort(), Object.keys(a.fc).sort(), 'the same keys (the app keeps only these)');
}

test('⑧ FTM counts + manual entries finalized from FTM = the same numbers entered by hand and confirmed in the existing screen', async () => {
  const prev = { ['fc_monthly_' + STORE + '_2026-11']: { beginInv: 4100, endInv: 5000, invMonth: '2026-11', sales: 80000, history: [], _at: 1 } };
  const a = appPath(prev);
  const f = await ftmPath(a, prev);
  // 下書き：セルの値が同じ（時刻の印は別）
  assert.deepEqual(values(f.raw), values(a.draft), 'the draft holds the same cells and values');
  // 確定の前に見る金額＝画面の invComputeTotals
  assert.equal(f.sm.grand, a.totals.grand); assert.deepEqual(f.sm.perVendor, a.totals.perVendor); assert.deepEqual(f.sm.perClass, a.totals.perClass);
  for (const l of f.sm.lines) assert.equal(l.amount, a.totals.perItem[l.code], 'item amount ' + l.code);
  assert.deepEqual(f.sm.noPrice, [400009], 'the no-price item is listed (warned, never a silent $0)');
  sameSnap(f.snap, a);
  sameFc(f.fc, a);
  assert.equal(f.fc.beginAuto, true, 'beginning inventory follows the previous month (virtual month)');
  assert.equal(f.fin.endInv, a.fc.endInv);
  assert.ok(f.snap.lines.find(l => l.code === 400003).manual === 1 && f.snap.lines.find(l => l.code === 400009).noPrice === 1);
  assert.equal(f.snap.lines.find(l => l.code === 400004).cls, 'liquor', 'the line keeps the master class');
  assert.equal(f.snap.perClass.liquor, 0, 'liquor is costed as food in an unlicensed store');
  assert.deepEqual([f.snap.lines.find(l => l.code === 400003).frz, f.snap.lines.find(l => l.code === 400003).rfg], [4, null], 'a blank fridge stays null');
});

for (const [name, extra, expect] of [
  ['an existing month follows a newer previous month (beginAuto true)', {
    ['fc_monthly_' + STORE + '_2026-11']: { endInv: 5000, invMonth: '2026-11', _at: 1 },
    ['fc_monthly_' + STORE + '_2026-12']: { beginInv: 4000, endInv: 0, sales: 12345.6, history: [{ date: '2026/12/01', endInv: 0, by: 'x', redo: false }], extraKey: 'dropped', _at: 1 } }, fc => fc.beginAuto === true],
  ['an existing month with no previous month keeps its beginning and has no beginAuto', {
    ['fc_monthly_' + STORE + '_2026-12']: { beginInv: 4500, sales: '321.5', _at: 1 } }, fc => !('beginAuto' in fc) && fc.beginInv === 4500 && fc.sales === 321.5],
  ['an existing month starting at 0 gets beginAuto false', {
    ['fc_monthly_' + STORE + '_2026-12']: { beginInv: 0, _at: 1 } }, fc => fc.beginAuto === false],
]) {
  test('⑧ food cost month row: ' + name, async () => {
    const a = appPath(extra);
    const f = await ftmPath(a, extra, { viaFtm: false });
    sameSnap(f.snap, a);
    sameFc(f.fc, a);
    assert.ok(expect(f.fc), JSON.stringify(f.fc));
  });
}
