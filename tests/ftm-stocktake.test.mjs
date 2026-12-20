// FTM の棚卸し（F04-K）：窓口・認証・権限・受け入れ ①〜⑦⑨⑩・送り直し・同時の更新・取り消し。本物の SQL（PGlite）と本物の関数 ftm-stocktake、合成データだけ。
// ⑧（今の画面で手で入れて確定したのと同じ）は tests/ftm-stocktake-equal.test.mjs。
import test from 'node:test';
import assert from 'node:assert/strict';
import { world, line, FTM_KEY, STORE } from './ftm-stocktake-world.mjs';

const YM = '2026-12', DRAFT = 'inv_count_' + STORE + '_' + YM;
const vals = o => Object.fromEntries(Object.entries(o || {}).filter(([k]) => k !== '_at'));
const HR = (loc, qty, rev = 1, over = {}) => line('910001', loc, qty, rev, over);   // FTM の Herring Roe（Sea Co・pack）

// 置き場（A＝冷凍・B＝冷蔵・T＝外）と、Herring Roe の紐づけ（換算 1）を承認してセッションを開く
async function ready(w, { layout = { '910001': ['A', 'B'] }, map = true } = {}) {
  await w.ok('C1', 'open', { sessionId: 'sess-main-0001', layout });
  await w.ok('L1', 'locations', { eventId: w.eid(), buckets: { A: 'f', B: 'r', T: 'none' }, expectVersion: 0 });
  if (map) await w.ok('L1', 'mapping', { eventId: w.eid(), items: [{ itemId: '910001', kind: 'link', plusCode: 400001, ftmVendor: 'Sea Co', ftmName: 'Herring Roe', ftmUnit: 'pack', factor: 1, expectVersion: 0 }] });
  return w.cv();
}
const apply = async (w, who, entries, rest = {}) => w.ftm(who, 'apply', { sessionId: 'sess-main-0001', eventId: rest.eventId || w.eid(), catalogVersion: rest.cv || await w.cv(), entries, ...rest });

test('entrance: only FTM\'s server with the current key; the key is checked before anything else; off when either switch is off', async () => {
  const w = await world();
  const body = { op: 'catalog', store: STORE, source: 'ftm_stocktake', actor: { employeeId: 'L1' } };
  assert.equal((await w.send(body, { key: 'x'.repeat(40) })).status, 401);
  w.db.calls.length = 0;
  assert.equal((await w.send(body, { key: 'wrong-key-0123456789abcdefghijklmnopqrstuv' })).status, 401);
  assert.deepEqual(w.db.calls, ['ftm_stocktake_key'], 'a wrong key reads nothing else');
  assert.equal((await w.send(body, { headers: { origin: 'https://funergy-plus.com' } })).status, 403, 'a browser (Origin) is refused');
  const get = await w.handler(new Request('https://fn.test/ftm-stocktake', { method: 'GET', headers: { authorization: 'Bearer ' + FTM_KEY } }));
  assert.equal(get.status, 405);
  assert.equal((await w.send('{not json')).status, 400);
  assert.equal((await w.send({ ...body, op: 'drop' })).status, 400);
  assert.equal((await w.send(body)).status, 200);
  await w.q('update ftm_stocktake.settings set enabled = false');
  let r = await w.send(body); assert.deepEqual([r.status, r.body.error], [503, 'off'], 'the stocktake switch is off');
  await w.q('update ftm_stocktake.settings set enabled = true');
  await w.q(`update invoice_settings set value = value || '{"enabled":false}' where key = 'ftm'`);
  r = await w.send(body); assert.deepEqual([r.status, r.body.error], [503, 'off'], 'FTM\'s common reception is off');
  await w.q(`update invoice_settings set value = value || '{"enabled":true}' where key = 'ftm'`);
  r = await w.send({ ...body, store: 'F04-P' }); assert.deepEqual([r.status, r.body.error], [403, 'store_not_enabled'], 'only Kaimuki first');
  assert.ok(w.logs.every(l => !l.includes(FTM_KEY) && !/Lia|Cai|Gus/.test(l)), 'no key or names in the logs');
});

test('test-origin, samples and a dryRun flag are refused; preview never writes', async () => {
  const w = await world();
  const cv = await ready(w);
  for (const [extra, code] of [[{ source: 'ftm_test' }, 'bad_source'], [{ test: true }, 'test_origin'], [{ env: 'review' }, 'test_origin'],
    [{ sessionId: 'test-session-1' }, 'test_origin'], [{ eventId: 'demo-000001' }, 'test_origin'], [{ dryRun: true }, 'bad_value'], [{ dryRun: false }, 'bad_value']]) {
    const r = await w.send({ op: 'apply', store: STORE, source: 'ftm_stocktake', actor: { employeeId: 'C1' }, sessionId: 'sess-main-0001', eventId: w.eid(), catalogVersion: cv, entries: [HR('A', 1)], ...extra });
    assert.equal(r.body.error, code, JSON.stringify(extra));
  }
  assert.equal(await w.kv(DRAFT), undefined, 'nothing written by refused requests');
  const pv = await w.ok('C1', 'preview', { sessionId: 'sess-main-0001', catalogVersion: cv, entries: [HR('A', 1), HR('B', 2)] });
  assert.equal(pv.dryRun, true); assert.equal(pv.wouldWrite, 2); assert.equal(pv.written, 0);
  assert.equal(await w.kv(DRAFT), undefined, 'preview wrote nothing (not even an empty draft)');
  assert.equal((await w.q('select count(*)::int n from ftm_stocktake.counts'))[0].n, 0, 'preview saved no counts');
});

test('permissions: every call re-checks the person, the store and the role; prices only for the responsible people', async () => {
  const w = await world();
  await ready(w);
  for (const [who, code] of [['C2', 'not_allowed'], ['R1', 'employee_not_active'], ['O1', 'not_allowed'], ['NOPE', 'employee_not_active'], ['', 'employee_unknown']]) {
    const r = await w.ftm(who, 'catalog'); assert.deepEqual([r.status, r.body.error], [403, code], who);
  }
  const crew = await w.ok('C1', 'catalog');
  assert.equal(crew.permissions.lead, false); assert.ok(crew.items.every(i => !('unitVal' in i)), 'no prices for a counter');
  const g3 = await w.ok('S1', 'catalog');
  assert.equal(g3.permissions.lead, false, 'a G3 the GM has not confirmed only counts');
  for (const who of ['L1', 'A1', 'G1']) { const c = await w.ok(who, 'catalog'); assert.equal(c.permissions.lead, true, who); assert.ok(c.items.every(i => 'unitVal' in i)); }
  for (const op of ['mapping', 'locations', 'summary', 'finalize', 'close']) {
    const r = await w.ftm('C1', op, { sessionId: 'sess-main-0001', eventId: w.eid(), items: [], buckets: {}, expectVersion: 0, confirm: {} });
    assert.deepEqual([r.status, r.body.error], [403, 'not_allowed'], op);
  }
  // 退職にした人はその場で断られる（前に開いたセッションでも）
  await w.q(`update employees set status = '退職' where id = 'C1'`);
  const r = await apply(w, 'C1', [HR('A', 1)]);
  assert.deepEqual([r.status, r.body.error], [403, 'employee_not_active']);
});

test('the sample: Ikura (JFC, EA) → the one exact match 400002, held until the conversion and the area are approved, 0 writes', async () => {
  const w = await world();
  await w.ok('C1', 'open', { sessionId: 'sess-main-0001', layout: { '910003': ['A'] } });
  const pv = await w.ok('C1', 'preview', { sessionId: 'sess-main-0001', catalogVersion: await w.cv(),
    entries: [line('910003', 'A', 2, 1, { vendor: 'JFC', name: 'Ikura', stockUnit: 'EA' })] });
  const it = pv.items.find(i => i.itemId === '910003');
  assert.deepEqual(it.candidates, [400002]); assert.equal(it.code, 400002); assert.equal(it.status, 'needs_check');
  assert.deepEqual(it.reasons, ['factor_unapproved']);
  assert.deepEqual(pv.entries[0].reasons, ['factor_unapproved', 'bucket_unset']);
  assert.equal(pv.wouldWrite, 0); assert.equal(await w.kv(DRAFT), undefined);
  const m = await w.ok('L1', 'match', { items: [{ itemId: '910003', vendor: 'JFC', name: 'ikura ', unit: 'EA' }, { itemId: '910011', vendor: 'JFC', name: 'Dashi' },
    { itemId: '910010', vendor: 'Sea Co', name: 'Nori' }, { itemId: '910099', vendor: 'X', name: 'Unknown' }] });
  assert.deepEqual(m.items.map(i => i.state), ['exact', 'several', 'vendor_mismatch', 'none'], 'normalized exact / several / other vendor only / none');
});

test('① uses the actual stock (5), never the target 12, the pack 24 or the order 1; ⑨ order quantities and order-only items never change stock', async () => {
  const w = await world();
  const cv = await ready(w, { layout: { '910001': ['A'], '910050': ['A'] } });
  await w.ok('L1', 'mapping', { eventId: w.eid(), items: [{ itemId: '910050', kind: 'order_only', expectVersion: 0 }] });
  const r = await apply(w, 'C1', [HR('A', 5, 1, { targetQty: 12, packSize: 24, orderQty: 1, fixedOrderQty: 3, memo: '24入', amount: 120 }),
    line('910050', 'A', 7, 1, { vendor: 'Sea Co', name: 'Ice', stockUnit: 'bag' })]);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  let draft = await w.kv(DRAFT);
  assert.deepEqual(vals(draft), { '400001:f': 5 });
  assert.equal(r.body.items.find(i => i.itemId === '910050').status, 'order_only');
  // 発注の行（countKind が実測でない）・発注数だけの行は在庫にしない
  const r2 = await apply(w, 'C1', [HR('A', 9, 2, { countKind: 'order', orderQty: 9 })]);
  assert.equal(r2.body.lines[0].status, 'not_physical');
  const r3 = await apply(w, 'C1', [line('910001', 'B', null, 1, { orderQty: 4 })]);
  assert.equal(r3.body.lines[0].status, 'new');
  draft = await w.kv(DRAFT);
  assert.deepEqual(vals(draft), { '400001:f': 5 }, 'the order lines changed nothing');
  const sm = await w.ok('L1', 'summary', { sessionId: 'sess-main-0001' });
  assert.ok(!sm.blocking.some(b => b.itemId === '910050'), 'an order-only item never blocks the finalize');
});

test('③ 0, 0.3 and blank are different; blank after a number takes this session\'s number back out', async () => {
  const w = await world();
  const cv = await ready(w, { layout: { '910001': ['A', 'B'] } });
  let r = await apply(w, 'C1', [HR('A', 0), HR('B', '0.3')]);
  assert.deepEqual(vals(await w.kv(DRAFT)), { '400001:f': 0, '400001:r': 0.3 });
  r = await apply(w, 'C1', [HR('B', '', 2)]);
  const cell = r.body.cells.find(c => c.cell === '400001:r');
  assert.equal(cell.status, 'withdrawn');
  assert.deepEqual(vals(await w.kv(DRAFT)), { '400001:f': 0, '400001:r': null }, 'blank = not counted (the app\'s deleted mark), not 0');
  for (const bad of [-1, '1e3', 'abc', 0.12345, '1,5']) {
    const x = await apply(w, 'C1', [HR('A', bad, 9)]);
    assert.deepEqual([x.status, x.body.error], [400, 'bad_qty'], String(bad));
  }
});

test('④ freezer 2 + fridge 0.5 = 2.5, and still 2.5 after a resend (same event, or the same lines again)', async () => {
  const w = await world();
  const cv = await ready(w);
  const ev = w.eid();
  const a = await apply(w, 'C1', [HR('A', 2), HR('B', 0.5)], { eventId: ev });
  const before = await w.kv(DRAFT);
  const b = await apply(w, 'C1', [HR('A', 2), HR('B', 0.5)], { eventId: ev });
  assert.equal(b.body.replay, true); assert.deepEqual(b.body.cells, a.body.cells);
  const c = await apply(w, 'C1', [HR('A', 2), HR('B', 0.5)]);
  assert.deepEqual(c.body.lines.map(l => l.status), ['same_line', 'same_line']);
  assert.deepEqual(await w.kv(DRAFT), before, 'nothing written again (the same values and times)');
  const cat = await w.ok('L1', 'catalog');
  assert.equal(cat.items.find(i => i.code === 400001).draft.total, 2.5, 'the app sums freezer and fridge: 2.5');
  assert.equal((await w.q(`select count(*)::int n from ftm_stocktake.log where kind = 'apply'`))[0].n, 2, 'two cells written once');
});

test('⑤ prep items (grams) are counted from FTM\'s stocktake-only list, in the Funergy＋ unit only', async () => {
  const w = await world();
  await ready(w, { layout: { 'plus:400006': ['A'] } });
  await w.ok('L1', 'mapping', { eventId: w.eid(), items: [{ itemId: 'plus:400006', kind: 'plus_direct', expectVersion: 0 }] });
  const prep = (qty, rev, unit = 'g') => ({ plusCode: '400006', locationId: 'A', lineRevision: rev, countKind: 'physical', stockQty: qty, stockUnit: unit, vendor: '', name: 'Prep Tare' });
  let r = await apply(w, 'C1', [prep(1250.5, 1)]);
  assert.deepEqual(vals(await w.kv(DRAFT)), { '400006:f': 1250.5 });
  r = await apply(w, 'C1', [prep(2, 2, 'kg')]);
  assert.deepEqual(r.body.items.find(i => i.itemId === 'plus:400006').reasons, ['unit_mismatch'], 'another unit is held (no guessing)');
  assert.deepEqual(vals(await w.kv(DRAFT)), { '400006:f': null }, 'and the earlier number from this session is taken out until fixed');
});

test('⑥ another store, outside the period, a finalized month, wrong month, conflicts and duplicate candidates are blocked', async () => {
  const w = await world({ now: '2026-12-20T09:00:00-10:00' });
  // 12/20：決まりの月は 11 月。11 月が確定済み・12 月の前倒しなし → 開けない
  await w.setKv('spl_inv_hist_' + STORE + '_2026-11', [{ ym: '2026-11', date: '2026/11/30 18:00', grand: 1, lines: [] }]);
  let r = await w.ftm('C1', 'open', { sessionId: 'sess-main-0001' });
  assert.deepEqual([r.status, r.body.error, r.body.month], [409, 'finalized', '2026-11']);
  // GM が 12 月を前倒し → 12 月が開く（月はサーバーが決める）
  await w.setKv('inv_unlock', { [STORE + '|2026-12']: { on: true, by: 'Gus Gm' } });
  r = await w.ftm('C1', 'open', { sessionId: 'sess-main-0001', month: '2026-11' });
  assert.deepEqual([r.body.error, r.body.month], ['wrong_month', '2026-12'], 'the client cannot choose the month');
  const o = await w.ok('C1', 'open', { sessionId: 'sess-main-0001', startedAt: '2020-01-01T00:00:00Z', layout: { '910001': ['A'], '910011': ['A'], '910010': ['A'], '910020': ['A'], '910021': ['A'] } });
  assert.equal(o.month, '2026-12'); assert.equal(o.lock.by, 'gm');
  const s = (await w.q(`select as_of from ftm_stocktake.sessions`))[0];
  assert.equal(new Date(s.as_of).toISOString(), '2026-12-20T19:00:00.000Z', 'the reference time is the server\'s, not FTM\'s');
  await w.ok('L1', 'locations', { eventId: w.eid(), buckets: { A: 'f' }, expectVersion: 0 });
  await w.ok('L1', 'mapping', { eventId: w.eid(), items: [
    { itemId: '910001', kind: 'link', plusCode: 400001, ftmVendor: 'Sea Co', ftmName: 'Herring Roe', ftmUnit: 'pack', factor: 1, expectVersion: 0 },
    { itemId: '910020', kind: 'link', plusCode: 400007, ftmVendor: 'Sea Co', ftmName: 'Tobiko A', ftmUnit: 'pack', factor: 1, expectVersion: 0 },
    { itemId: '910021', kind: 'link', plusCode: 400007, ftmVendor: 'Sea Co', ftmName: 'Tobiko B', ftmUnit: 'pack', factor: 1, expectVersion: 0 }] });
  // 手で入れた値（今の画面）と FTM の値が違う → 競合（上書きしない）
  await w.setKv(DRAFT, { '400001:f': 4, _at: { '400001:f': 1797000000000 } });
  r = await apply(w, 'C1', [HR('A', 6), line('910011', 'A', 1, 1, { vendor: 'JFC', name: 'Dashi', stockUnit: 'bag' }),
    line('910010', 'A', 1, 1, { vendor: 'Sea Co', name: 'Nori', stockUnit: 'pack' }),
    line('910020', 'A', 1, 1, { name: 'Tobiko A' }), line('910021', 'A', 2, 1, { name: 'Tobiko B' })]);
  const by = id => r.body.items.find(i => i.itemId === id);
  assert.equal(by('910001').status, 'conflict');
  assert.deepEqual([r.body.cells.find(c => c.cell === '400001:f').current, r.body.cells.find(c => c.cell === '400001:f').proposed], [4, 6], 'old and new are reported');
  assert.deepEqual([by('910011').reasons, by('910011').candidates], [['several_candidates'], [400011, 400012]]);
  assert.deepEqual([by('910010').reasons, by('910010').candidates], [['vendor_mismatch'], [400010]], 'another vendor is never linked automatically');
  assert.equal(r.body.cells.find(c => c.cell === '400007:f').status, 'multi_source', 'two FTM rows on one item are held');
  assert.deepEqual(vals(await w.kv(DRAFT)), { '400001:f': 4 }, 'only the target cells, and none of these were written');
  // 責任者が見た値（4）のままなら FTM の値にできる。見た値が古ければ何もしない。数える人はできない
  r = await apply(w, 'C1', [], { resolve: [{ cell: '400001:f', expect: 4 }] });
  assert.equal(r.body.error, 'not_allowed');
  r = await apply(w, 'L1', [], { resolve: [{ cell: '400001:f', expect: 3 }] });
  assert.equal(r.body.cells.find(c => c.cell === '400001:f').status, 'conflict');
  r = await apply(w, 'L1', [], { resolve: [{ cell: '400001:f', expect: 4 }] });
  assert.equal(r.body.cells.find(c => c.cell === '400001:f').status, 'applied');
  assert.equal((await w.kv(DRAFT))['400001:f'], 6);
  // 確定済みの月には書かない
  await w.setKv('spl_inv_hist_' + STORE + '_2026-12', [{ ym: '2026-12', date: '2026/12/20 10:00', grand: 1, lines: [] }]);
  r = await apply(w, 'C1', [HR('A', 7, 2)]);
  assert.deepEqual([r.status, r.body.error], [409, 'finalized']);
  assert.equal((await w.kv(DRAFT))['400001:f'], 6);
});

test('⑦ no-price items are listed and must be acknowledged; they are never a silent $0', async () => {
  const w = await world();
  await w.ok('L1', 'open', { sessionId: 'sess-main-0001' });
  const all = {}; for (const c of [400001, 400002, 400003, 400004, 400005, 400006, 400007, 400008, 400009, 400010, 400011, 400012]) { all[c + ':f'] = 1; }
  await w.setKv(DRAFT, { ...all, _at: {} });
  const sm = await w.ok('L1', 'summary', { sessionId: 'sess-main-0001' });
  assert.deepEqual(sm.noPrice, [400009]); assert.equal(sm.lines.find(l => l.code === 400009).noPrice, true);
  const conf = { grandCents: sm.grandCents, draftRevision: sm.draftRevision, catalogVersion: sm.catalogVersion };
  let r = await w.ftm('L1', 'finalize', { sessionId: 'sess-main-0001', eventId: w.eid(), catalogVersion: sm.catalogVersion, confirm: conf });
  assert.deepEqual([r.status, r.body.error, r.body.noPrice], [409, 'no_price_unacknowledged', [400009]]);
  r = await w.ftm('L1', 'finalize', { sessionId: 'sess-main-0001', eventId: w.eid(), catalogVersion: sm.catalogVersion, confirm: { ...conf, grandCents: sm.grandCents + 1, noPriceAck: ['400009'] } });
  assert.deepEqual([r.body.error, r.body.grandCents], ['amount_changed', sm.grandCents], 'the amount the person saw must be the amount finalized');
  r = await w.ftm('L1', 'finalize', { sessionId: 'sess-main-0001', eventId: w.eid(), catalogVersion: sm.catalogVersion, confirm: { ...conf, noPriceAck: ['400009'] } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const line9 = (await w.kv('spl_inv_hist_' + STORE + '_' + YM))[0].lines.find(l => l.code === 400009);
  assert.deepEqual([line9.noPrice, line9.value], [1, 0]);
});

test('⑩ a lost answer, the same event with other content, an old copy from another device, double finalize and resume', async () => {
  const w = await world();
  let cv = await ready(w);
  const ev = w.eid();
  await apply(w, 'C1', [HR('A', 2), HR('B', 1)], { eventId: ev });
  // 同じ eventId で中身が違う → 断る（何も書かない）
  let r = await apply(w, 'C1', [HR('A', 9, 5)], { eventId: ev });
  assert.deepEqual([r.status, r.body.error], [409, 'event_conflict']);
  assert.deepEqual(vals(await w.kv(DRAFT)), { '400001:f': 2, '400001:r': 1 });
  // 前の版の行・同じ版で違う数
  r = await apply(w, 'C1', [HR('A', 3, 2)]);
  r = await apply(w, 'C1', [HR('A', 1, 1)]);
  assert.equal(r.body.lines[0].status, 'stale_line');
  r = await apply(w, 'C1', [HR('A', 4, 2)]);
  assert.equal(r.body.lines[0].status, 'line_conflict');
  assert.equal((await w.kv(DRAFT))['400001:f'], 3);
  // ほかの端末の古い写し（前の時刻）が戻した → 状態は「再送待ち」→ 空の apply で書き直す
  const now = await w.kv(DRAFT);
  await w.setKv(DRAFT, { '400001:f': 2, '400001:r': 1, _at: { '400001:f': now._at['400001:f'] - 5000, '400001:r': now._at['400001:r'] } });
  const st = await w.ok('C1', 'status', { sessionId: 'sess-main-0001' });
  assert.equal(st.items.find(i => i.itemId === '910001').status, 'resend_wait');
  r = await apply(w, 'C1', []);
  assert.equal(r.body.cells.find(c => c.cell === '400001:f').status, 'applied');
  assert.equal((await w.kv(DRAFT))['400001:f'], 3);
  // 手で直した（新しい時刻）値は競合のまま
  const n2 = await w.kv(DRAFT);
  await w.setKv(DRAFT, { ...n2, '400001:r': 7, _at: { ...n2._at, '400001:r': n2._at['400001:r'] + 1000 } });
  r = await apply(w, 'C1', [HR('B', 1.5, 2)]);
  assert.equal(r.body.cells.find(c => c.cell === '400001:r').status, 'conflict');
  assert.equal((await w.kv(DRAFT))['400001:r'], 7);
  // 版の古い品目表 → 読み直してもらう
  await w.ok('L1', 'locations', { eventId: w.eid(), buckets: { A: 'f', B: 'r', T: 'none', K: 'r' }, expectVersion: 1 });
  r = await apply(w, 'C1', [HR('A', 3, 3)], { cv });
  assert.equal(r.body.error, 'stale_catalog');
  // 開き直し（同じ ID）は今のセッションを返す
  const re = await w.ok('C1', 'open', { sessionId: 'sess-main-0001' });
  assert.equal(re.opened, false); assert.equal(re.session.sessionId, 'sess-main-0001');
  r = await w.ftm('C1', 'open', { sessionId: 'sess-main-0002' });
  assert.deepEqual([r.body.error, r.body.sessionId], ['session_open', 'sess-main-0001']);
  // 確定：競合が残っていれば止める → 解決して確定 → 2 回目は断る・同じ eventId は前の答え
  const fill = await w.kv(DRAFT); for (const c of [400002, 400003, 400004, 400005, 400006, 400007, 400008, 400009, 400010, 400011, 400012]) fill[c + ':f'] = 1;
  await w.setKv(DRAFT, fill);
  let sm = await w.ok('L1', 'summary', { sessionId: 'sess-main-0001' });
  assert.equal(sm.ready, false); assert.ok(sm.blocking.some(b => b.cell === '400001:r' && b.status === 'conflict'));
  const fin = conf => w.ftm('L1', 'finalize', { sessionId: 'sess-main-0001', eventId: conf.ev, catalogVersion: sm.catalogVersion,
    confirm: { grandCents: sm.grandCents, draftRevision: sm.draftRevision, catalogVersion: sm.catalogVersion, noPriceAck: [400009], ...conf.over } });
  r = await fin({ ev: w.eid() });
  assert.equal(r.body.error, 'not_ready');
  await apply(w, 'L1', [], { resolve: [{ cell: '400001:r', expect: 7 }] });
  r = await fin({ ev: w.eid() });
  assert.equal(r.body.error, 'stale_draft', 'the draft changed after the summary');
  sm = await w.ok('L1', 'summary', { sessionId: 'sess-main-0001' });
  assert.equal(sm.ready, true, JSON.stringify(sm.blocking));
  await w.q('update ftm_stocktake.settings set finalize_on = false');
  r = await fin({ ev: w.eid() }); assert.equal(r.body.error, 'finalize_off');
  await w.q('update ftm_stocktake.settings set finalize_on = true');
  const fev = w.eid();
  const f1 = await fin({ ev: fev }); assert.equal(f1.status, 200, JSON.stringify(f1.body));
  const f2 = await fin({ ev: fev }); assert.equal(f2.body.replay, true, 'the same finalize again is the same answer');
  const f3 = await fin({ ev: w.eid() }); assert.equal(f3.body.error, 'session_finalized', 'a second finalize is refused');
  assert.equal((await w.kv('spl_inv_hist_' + STORE + '_' + YM)).length, 1, 'one history entry');
  assert.equal((await w.kv('fc_monthly_' + STORE + '_' + YM)).history.length, 1, 'one food-cost record');
  const after = await w.ftm('C1', 'apply', { sessionId: 'sess-main-0001', eventId: w.eid(), catalogVersion: sm.catalogVersion, entries: [HR('A', 1, 9)] });
  assert.equal(after.body.error, 'session_finalized');
  assert.equal((await w.ok('C1', 'status', { sessionId: 'sess-main-0001' })).state, 'finalized', 'status still reads a finalized session');
});

test('partial and changed items: an uncounted area holds the finalize; a changed master or FTM item takes this session\'s value back out', async () => {
  const w = await world();
  await ready(w, { layout: { '910001': ['A', 'B'] } });
  let r = await apply(w, 'C1', [HR('A', 2)]);
  const rcell = r.body.cells.find(c => c.cell === '400001:r');
  assert.deepEqual([rcell.status, rcell.gap], ['partial', true], 'the fridge of a counted item is missing');
  assert.equal(r.body.items[0].status, 'not_counted');
  // 規格変更（内容量）→ 保留・このセッションの値は外す
  await w.q(`update ingredients set data = data || '{"qty":12}' where code = 400001`);
  r = await apply(w, 'C1', [], { cv: await w.cv() });
  assert.deepEqual(r.body.items[0].reasons, ['plus_changed']);
  assert.equal(r.body.cells.find(c => c.cell === '400001:f').status, 'withdrawn');
  assert.deepEqual(vals(await w.kv(DRAFT)), { '400001:f': null });
  // 承認し直すと戻る。FTM の商品の名前が変わったら保留
  await w.ok('L1', 'mapping', { eventId: w.eid(), items: [{ itemId: '910001', kind: 'link', plusCode: 400001, ftmVendor: 'Sea Co', ftmName: 'Herring Roe', ftmUnit: 'pack', factor: 1, expectVersion: 1 }] });
  r = await apply(w, 'C1', [HR('B', 0)]);
  assert.deepEqual(vals(await w.kv(DRAFT)), { '400001:f': 2, '400001:r': 0 });
  r = await apply(w, 'C1', [HR('A', 2, 2, { name: 'Herring Roe 1kg' })]);
  assert.deepEqual(r.body.items[0].reasons, ['ftm_changed']);
  // 廃番（店の対象品から外れた）
  await w.setKv('spl_store_ingredients_TOTOYA', { v: [400002, 400003] });
  r = await apply(w, 'C1', [], { cv: await w.cv() });
  assert.ok(r.body.items[0].reasons.includes('plus_removed'));
});

test('approvals are kept separately with who and the version; an old version is refused', async () => {
  const w = await world();
  await w.ok('C1', 'open', { sessionId: 'sess-main-0001' });
  let r = await w.ftm('L1', 'locations', { eventId: w.eid(), buckets: { A: 'f' }, expectVersion: 3 });
  assert.deepEqual([r.status, r.body.error], [409, 'version_conflict']);
  await w.ok('L1', 'locations', { eventId: w.eid(), buckets: { A: 'f' }, expectVersion: 0 });
  await w.ok('L1', 'mapping', { eventId: w.eid(), items: [{ itemId: '910001', kind: 'link', plusCode: 400001, ftmVendor: 'Sea Co', ftmName: 'Herring Roe', ftmUnit: 'pack', expectVersion: 0 }] });
  await w.ok('A1', 'mapping', { eventId: w.eid(), items: [{ itemId: '910001', kind: 'link', plusCode: 400001, ftmVendor: 'Sea Co', ftmName: 'Herring Roe', ftmUnit: 'pack', factor: 1, buckets: { '*': 'r' }, expectVersion: 1 }] });
  const m = (await w.q(`select * from ftm_stocktake.mappings where item_id = '910001'`))[0];
  assert.deepEqual([m.link_by_name, m.factor_by_name, m.buckets_by_name, m.version], ['Ada Area', 'Ada Area', 'Ada Area', 2]);
  const again = await w.ftm('L1', 'mapping', { eventId: w.eid(), items: [{ itemId: '910001', kind: 'order_only', expectVersion: 1 }] });
  assert.equal(again.body.items[0].status, 'version_conflict');
  // 品を変えたら前の換算の承認は外れる
  await w.ok('L1', 'mapping', { eventId: w.eid(), items: [{ itemId: '910001', kind: 'link', plusCode: 400002, ftmVendor: 'Sea Co', ftmName: 'Herring Roe', ftmUnit: 'pack', expectVersion: 2 }] });
  const m2 = (await w.q(`select factor, factor_at from ftm_stocktake.mappings where item_id = '910001'`))[0];
  assert.deepEqual([m2.factor, m2.factor_at], [null, null]);
  assert.equal((await w.q('select count(*)::int n from ftm_stocktake.mapping_log'))[0].n, 3, 'every saved approval is logged (not the refused ones)');
  const bad = await w.ftm('L1', 'mapping', { eventId: w.eid(), items: [{ itemId: '910009', kind: 'link', plusCode: 499999, ftmVendor: 'X', ftmName: 'Y', ftmUnit: 'Z', expectVersion: 0 }] });
  assert.equal(bad.body.items[0].status, 'plus_not_in_store', 'never creates a Funergy＋ item');
});

test('counts from before the session, a future time and malformed lines are not applied', async () => {
  const w = await world();
  await ready(w);
  let r = await apply(w, 'C1', [HR('A', 2, 1, { countedAt: '2026-12-25T21:00:00-10:00' })]);
  assert.equal(r.body.lines[0].status, 'before_session');
  r = await apply(w, 'C1', [HR('A', 2, 1, { countedAt: '2026-12-27T10:00:00-10:00' })]);
  assert.equal(r.body.error, 'bad_value');
  for (const bad of [{ locationId: 'A B' }, { lineRevision: 0 }, { lineRevision: '1' }, { sourceItemId: undefined }, { bucket: 'x' }]) {
    r = await apply(w, 'C1', [HR('A', 2, 1, bad)]); assert.equal(r.body.error, 'bad_value', JSON.stringify(bad));
  }
  r = await apply(w, 'C1', [HR('A', 2), HR('A', 3)]);
  assert.equal(r.body.error, 'bad_value', 'one line per item and area in a request');
  assert.equal(await w.kv(DRAFT), undefined);
});

test('undo puts back only what is still FTM\'s; a person\'s later change stays', async () => {
  const w = await world();
  await ready(w);
  await w.setKv(DRAFT, { '400001:f': 1, _at: { '400001:f': 1790000000000 } });
  const ev1 = w.eid();
  let r = await apply(w, 'L1', [HR('A', 2), HR('B', 3)], { eventId: ev1 });
  assert.equal(r.body.cells.find(c => c.cell === '400001:f').status, 'conflict', 'the earlier manual 1 is kept');
  r = await apply(w, 'L1', [], { resolve: [{ cell: '400001:f', expect: 1 }] });
  const ev2 = r.body.eventId;
  const d = await w.kv(DRAFT);
  await w.setKv(DRAFT, { ...d, '400001:r': 8, _at: { ...d._at, '400001:r': d._at['400001:r'] + 10 } });   // 冷蔵は人が直した
  await w.pg.exec('reset role');   // 取り消しは手順から（SQL Editor・postgres）。FTM の鍵では呼べない
  const u = (await w.pg.query(`select ftm_stocktake.undo_event($1, 'ops') as r`, [ev2])).rows[0].r;
  const u1 = (await w.pg.query(`select ftm_stocktake.undo_event($1, 'ops') as r`, [ev1])).rows[0].r;
  await w.pg.exec('set role service_role');
  assert.deepEqual([u.undone, u1.undone, u1.kept], [1, 0, ['400001:r']]);
  assert.deepEqual(vals(await w.kv(DRAFT)), { '400001:f': 1, '400001:r': 8 }, 'the manual 1 is back; the person\'s 8 stays');
});

test('the browser keys cannot reach the stocktake tables or functions', async () => {
  const w = await world();
  await w.q('reset role');
  for (const role of ['anon', 'authenticated']) {
    await w.pg.exec('set role ' + role);
    for (const sql of [`select public.ftm_stocktake_rpc('{}'::jsonb)`, `select public.ftm_stocktake_key('{}'::jsonb)`, 'select * from ftm_stocktake.settings',
      `select ftm_stocktake.set_enabled(true, 'x')`]) {
      await assert.rejects(w.pg.query(sql), /permission denied/, role + ' ' + sql);
    }
    await w.pg.exec('reset role');
  }
});

test('a value typed by hand that equals FTM\'s is "same" (not rewritten); writing a part marks an old undivided total deleted (like the app)', async () => {
  const w = await world();
  await ready(w);
  await w.setKv(DRAFT, { '400001': 3, '400001:f': 2, _at: { '400001': 1790000000000, '400001:f': 1790000000001 } });
  let r = await apply(w, 'C1', [HR('A', 2)]);
  assert.equal(r.body.cells.find(c => c.cell === '400001:f').status, 'same');
  assert.equal(r.body.items[0].status, 'not_counted', 'the fridge area is still to count');
  let d = await w.kv(DRAFT);
  assert.deepEqual([d['400001'], d._at['400001:f']], [3, 1790000000001], 'nothing rewritten');
  r = await apply(w, 'C1', [HR('B', 1.25)]);
  d = await w.kv(DRAFT);
  assert.deepEqual(vals(d), { '400001': null, '400001:f': 2, '400001:r': 1.25 }, 'the undivided total is now the deleted mark');
  assert.ok(d._at['400001'] > 1790000000000 && d._at['400001:r'] > 1790000000000);
  assert.equal(r.body.items[0].status, 'applied');
});

test('finalize stops on data the app would read differently: two spellings of a vendor, a class that cannot be decided, an unmigrated old food-cost row', async () => {
  const w = await world();
  await w.ok('L1', 'open', { sessionId: 'sess-main-0001' });
  const all = { _at: {} }; for (const c of [400001, 400002, 400003, 400004, 400005, 400006, 400007, 400008, 400009, 400010, 400011, 400012]) all[c + ':f'] = 1;
  await w.setKv(DRAFT, all);
  const tryFin = async () => {
    const sm = await w.ok('L1', 'summary', { sessionId: 'sess-main-0001' });
    const r = await w.ftm('L1', 'finalize', { sessionId: 'sess-main-0001', eventId: w.eid(), catalogVersion: sm.catalogVersion,
      confirm: { grandCents: sm.grandCents, draftRevision: sm.draftRevision, catalogVersion: sm.catalogVersion, noPriceAck: sm.noPrice } });
    return { sm, r };
  };
  // ほかの品の業者名が「sea co 」（画面は端末でそろえる＝どちらに寄るか店の外の並びで決まる）
  await w.q(`insert into ingredients(code, name, vendor, data) values (499001, 'Other Item', 'sea co ', '{"code":499001,"name":"Other Item","vendor":"sea co "}')`);
  let { sm, r } = await tryFin();
  assert.deepEqual([sm.vendorVariants, sm.ready, r.body.error], [['sea co'], false, 'vendor_variants']);
  await w.q(`delete from ingredients where code = 499001`);
  // 区分の無いカテゴリーの品
  await w.q(`insert into categories(code, name, data) values (100, 'No class', '{"code":100,"name":"No class"}')`);
  await w.q(`update ingredients set data = data - 'cls' || '{"cat":100}' where code = 400003`);
  ({ sm, r } = await tryFin());
  assert.deepEqual([sm.classUnknown, r.body.error], [[400003], 'class_unknown']);
  await w.q(`update ingredients set data = data || '{"cat":7000}' where code = 400003`);
  // 前の 1 行の原価の記録（移していない）
  await w.setKv('fc_monthly_' + STORE, { invMonth: '2026-06', endInv: 1 });
  ({ r } = await tryFin());
  assert.equal(r.body.error, 'legacy_fc');
  await w.setKv('fc_monthly_' + STORE, { invMonth: '2026-06', endInv: 1, _migrated: true });
  ({ r } = await tryFin());
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(await w.kv('inv_unlock'), undefined, 'the GM\'s early opening, prices and the master are only read');
});

test('a person who typed the same number again (newer time) owns it: a new FTM count is a conflict and clearing the FTM line leaves it', async () => {
  const w = await world();
  await ready(w, { layout: { '910001': ['A'] } });
  await apply(w, 'C1', [HR('A', 2)]);
  const d = await w.kv(DRAFT);
  await w.setKv(DRAFT, { ...d, _at: { ...d._at, '400001:f': d._at['400001:f'] + 60000 } });   // 今の画面で同じ 2 を打ち直した
  let r = await apply(w, 'C1', [HR('A', 3, 2)]);
  assert.equal(r.body.cells.find(c => c.cell === '400001:f').status, 'conflict');
  r = await apply(w, 'C1', [HR('A', null, 3)]);
  assert.equal(r.body.cells.find(c => c.cell === '400001:f').status, 'not_counted', 'not taken out (it is the person\'s now)');
  assert.equal((await w.kv(DRAFT))['400001:f'], 2);
});
