// FTM の棚卸し（F04-K）：#293 の Codex のレビュー（7881183496・7881524833・#294 の 16 件）の直しと、同じ種類の問題の見直し。
// 本物の SQL（PGlite）と本物の関数 ftm-stocktake、合成データだけ。
//  P1-1 計画から外れたセル（区分・紐づけ先・発注専用・棚卸しの外・ほかのセッション・古い写し・人が直した値）
//  P1-2 開き直しは同じ構成だけ・構成は責任者の layout（版）・確定済みの月・構成の未計数は確定を止める
//  P1-3 確定の見た値・紐づけと置き場の版は必須（NULL の比べで通さない）・型の違う値は 400（送り直しの 503 にしない）
//  P1-4 status の結果は本人の操作・今の権限の欄だけ
//  P1-5 同じ品の 2 つの商品は区分をまたいでも保留・行ごとの単位・業者・名前
//  P2   事務Crew（従業員マスターだけでも）・数える月が変わったセッション・分ける前の合計（手入力）
//  P3   ちょうど 6 時間前・確定のあとの close
import test from 'node:test';
import assert from 'node:assert/strict';
import { world, line, ITEMS, STORE } from './ftm-stocktake-world.mjs';

const YM = '2026-12', DRAFT = 'inv_count_' + STORE + '_' + YM, HIST = 'spl_inv_hist_' + STORE + '_' + YM, FC = 'fc_monthly_' + STORE + '_' + YM;
const SESS = 'sess-review-0001';
const vals = o => Object.fromEntries(Object.entries(o || {}).filter(([k]) => k !== '_at'));
const pick = (...codes) => ITEMS.filter(i => codes.includes(i.code));
const I1 = 400001, I6 = 400006, I7 = 400007;   // Herring Roe（Sea Co・pack）・Prep Tare（g）・Tobiko（Sea Co・pack）
const HR = (loc, qty, rev = 1, over = {}) => line('910001', loc, qty, rev, over);
const LINK = (itemId, plusCode, over = {}) => ({ itemId, kind: 'link', plusCode, ftmVendor: 'Sea Co', ftmName: 'Herring Roe', ftmUnit: 'pack', factor: 1, expectVersion: 0, ...over });
const AMOUNT_KEYS = /"(grand|grandCents|amount|unitVal|unitPrice|endInv|perVendor|perClass)"\s*:/;

async function setup({ items = pick(I1), layout = { '910001': ['A'] }, buckets = { A: 'f', B: 'r', C: 'f', T: 'none' }, links = [LINK('910001', I1)], now } = {}) {
  const w = await world({ items, ...(now ? { now } : {}) });
  await w.ok('L1', 'locations', { eventId: w.eid(), buckets, expectVersion: 0 });
  if (links.length) await w.ok('L1', 'mapping', { eventId: w.eid(), items: links });
  await w.ok('C1', 'open', { sessionId: SESS, layout });
  const apply = async (who, entries, rest = {}) => w.ftm(who, 'apply', { sessionId: rest.sessionId || SESS, eventId: rest.eventId || w.eid(), catalogVersion: await w.cv(), entries, ...rest });
  const summary = (sessionId = SESS) => w.ok('L1', 'summary', { sessionId });
  const finalize = async (edit = c => c, { eventId = w.eid(), sessionId = SESS } = {}) => {
    const sm = await summary(sessionId);
    const confirm = edit({ grandCents: sm.grandCents, draftRevision: sm.draftRevision, catalogVersion: sm.catalogVersion, noPriceAck: sm.noPrice });
    return w.ftm('L1', 'finalize', { sessionId, eventId, catalogVersion: sm.catalogVersion, confirm });
  };
  const cell = (r, k) => ((r.body?.cells || r.cells) || []).find(c => c.cell === k);   // 無ければ undefined（失敗は assert で出す）
  return { w, apply, summary, finalize, cell };
}

test('P1-1 an area that moves from freezer to fridge takes FTM\'s old cell out: no double count, and the finalize waits until it is out', async () => {
  const { w, apply, summary, cell } = await setup();
  await apply('C1', [HR('A', 2)]);
  assert.deepEqual(vals(await w.kv(DRAFT)), { '400001:f': 2 });
  await w.ok('L1', 'locations', { eventId: w.eid(), buckets: { A: 'r', B: 'r', T: 'none' }, expectVersion: 1 });
  let sm = await summary();
  assert.equal(sm.ready, false);
  const b = (sm.blocking || []).find(x => x.cell === '400001:f');
  assert.deepEqual([b?.status, b?.orphan], ['pending_withdraw', true], 'the old cell is waiting to be taken out');
  const r = await apply('C1', []);
  assert.deepEqual([cell(r, '400001:f')?.status, cell(r, '400001:r')?.status], ['withdrawn', 'applied']);
  assert.deepEqual(vals(await w.kv(DRAFT)), { '400001:f': null, '400001:r': 2 }, 'one count, in the new cell only');
  sm = await summary();
  assert.deepEqual([sm.ready, sm.lines?.[0]?.qty], [true, 2]);
  const log = await w.q(`select kind, cell from ftm_stocktake.log where kind in ('apply', 'withdraw') order by id`);
  assert.deepEqual(log.map(l => l.kind + ' ' + l.cell).sort(), ['apply 400001:f', 'apply 400001:r', 'withdraw 400001:f'], 'both steps are logged');
});

test('P1-1 the same for a new link target, an order-only item and an area outside the stocktake', async () => {
  for (const [name, change, expect] of [
    ['a new link target', w => w.ok('L1', 'mapping', { eventId: w.eid(), items: [LINK('910001', I7, { expectVersion: 1 })] }), { '400001:f': null, '400007:f': 2 }],
    ['order-only', w => w.ok('L1', 'mapping', { eventId: w.eid(), items: [{ itemId: '910001', kind: 'order_only', expectVersion: 1 }] }), { '400001:f': null }],
    ['outside the stocktake', w => w.ok('L1', 'locations', { eventId: w.eid(), buckets: { A: 'none', B: 'r' }, expectVersion: 1 }), { '400001:f': null }],
  ]) {
    const { w, apply, summary } = await setup({ items: pick(I1, I7) });
    await w.setKv(DRAFT, { ...(await w.kv(DRAFT)), '400007:r': 1, _at: { '400007:r': 1790000000000 } });   // 400007 の冷蔵は手で入れた（ほかの品の数は触らない）
    await apply('C1', [HR('A', 2)]);
    await change(w);
    const r = await apply('C1', []);
    assert.equal(r.status, 200, name + ' ' + JSON.stringify(r.body).slice(0, 300));
    const d = vals(await w.kv(DRAFT));
    for (const [k, v] of Object.entries(expect)) assert.equal(d[k], v, name + ' ' + k);
    assert.equal(d['400007:r'], 1, name + ': a value typed by hand for another item is untouched');
    if (name === 'order-only') assert.equal((r.body.items || []).find(i => i.itemId === '910001')?.status, 'order_only');
    if (name === 'outside the stocktake') {
      const pv = await w.ok('C1', 'preview', { sessionId: SESS, catalogVersion: await w.cv(), entries: [HR('A', 2, 2)] });
      assert.equal(pv.entries?.[0]?.status, 'excluded');
    }
    const sm = await summary();
    assert.ok(!(sm.blocking || []).some(x => x.cell === '400001:f'), name + ': nothing left to take out');
  }
});

test('P1-1 a person\'s later value in the old cell is a conflict (never overwritten); a lead who saw it can take it out', async () => {
  const { w, apply, summary, cell } = await setup();
  await apply('C1', [HR('A', 2)]);
  const d = await w.kv(DRAFT);
  await w.setKv(DRAFT, { ...d, '400001:f': 3, _at: { ...d._at, '400001:f': d._at['400001:f'] + 60000 } });   // 今の画面で直した
  await w.ok('L1', 'locations', { eventId: w.eid(), buckets: { A: 'r', B: 'r' }, expectVersion: 1 });
  let r = await apply('C1', []);
  const old = cell(r, '400001:f');
  assert.deepEqual([old?.status, old?.current, old?.proposed, old?.orphan], ['conflict', 3, null, true]);
  assert.equal((await w.kv(DRAFT))['400001:f'], 3, 'the person\'s 3 stays');
  assert.equal((await summary()).ready, false);
  r = await apply('C1', [], { resolve: [{ cell: '400001:f', expect: 3 }] });
  assert.deepEqual([r.status, r.body.error], [403, 'not_allowed'], 'only a lead resolves');
  r = await apply('L1', [], { resolve: [{ cell: '400001:f', expect: 2 }] });
  assert.equal(cell(r, '400001:f')?.status, 'conflict', 'a stale view changes nothing');
  for (const expect of ['3', 'x', null]) {
   r = await apply('L1', [], { resolve: [{ cell: '400001:f', expect }] });
   assert.deepEqual([r.status, cell(r, '400001:f')?.status], [200, 'conflict'], 'a text is not the value: ' + expect);
  }
  r = await apply('L1', [], { resolve: [{ cell: '400001:f', expect: 3 }] });
  assert.equal(cell(r, '400001:f')?.status, 'withdrawn');
  assert.deepEqual(vals(await w.kv(DRAFT)), { '400001:f': null, '400001:r': 2 });
  assert.equal((await summary()).ready, true);
});

test('P1-1 another (stopped) session\'s cell for an item this session counts in another area is taken out; other items stay', async () => {
  const { w, apply, summary } = await setup({ items: pick(I1, I7), layout: { '910001': ['A'], '910007': ['A'] },
    links: [LINK('910001', I1), LINK('910007', I7, { ftmName: 'Tobiko' })] });
  await apply('C1', [HR('A', 2), line('910007', 'A', 1, 1, { name: 'Tobiko' })]);
  assert.deepEqual(vals(await w.kv(DRAFT)), { '400001:f': 2, '400007:f': 1 });
  assert.equal((await w.ftm('L1', 'close', { sessionId: SESS, eventId: w.eid(), note: 'recount' })).status, 200, 'stopped before the finalize');
  await w.ok('L1', 'locations', { eventId: w.eid(), buckets: { A: 'r', B: 'r' }, expectVersion: 1 });
  await w.ok('C1', 'open', { sessionId: 'sess-review-0002', layout: { '910001': ['A'] } });
  const r = await apply('C1', [HR('A', 2)], { sessionId: 'sess-review-0002' });
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  assert.deepEqual(vals(await w.kv(DRAFT)), { '400001:f': null, '400001:r': 2, '400007:f': 1 }, 'only the moved item\'s old cell is out');
  assert.equal(((await summary('sess-review-0002')).lines || []).find(l => l.code === I1)?.qty, 2);
});

test('P1-1 an old copy that brings back a value FTM took out is taken out again (not counted twice)', async () => {
  const { w, apply, summary } = await setup();
  await apply('C1', [HR('A', 2)]);
  const first = await w.kv(DRAFT);
  await w.ok('L1', 'locations', { eventId: w.eid(), buckets: { A: 'r', B: 'r' }, expectVersion: 1 });
  await apply('C1', []);
  const now = await w.kv(DRAFT);
  await w.setKv(DRAFT, { ...now, '400001:f': 2, _at: { ...now._at, '400001:f': first._at['400001:f'] } });   // ほかの端末の古い写し
  const st = await w.ok('C1', 'status', { sessionId: SESS });
  assert.equal((st.cells || []).find(c => c.cell === '400001:f')?.status, 'pending_withdraw');
  await apply('C1', []);
  assert.deepEqual(vals(await w.kv(DRAFT)), { '400001:f': null, '400001:r': 2 });
  assert.equal((await summary()).ready, true);
});

test('P1-2 opening again keeps the layout (same layout in any order only); a lead changes it with a version, logged', async () => {
  const { w, apply, summary } = await setup({ layout: { '910001': ['A', 'B'] } });
  await apply('C1', [HR('A', 2)]);
  assert.equal((await summary()).ready, false, 'the fridge is not counted yet');
  assert.equal((await w.ok('C1', 'open', { sessionId: SESS, layout: { '910001': ['B', 'A', 'A'] } })).opened, false, 'the same layout in another order');
  assert.equal((await w.ok('C1', 'open', { sessionId: SESS })).opened, false, 'no layout = no change');
  let r = await w.ftm('C1', 'open', { sessionId: SESS, layout: { '910001': ['A'] } });
  assert.deepEqual([r.status, r.body.error, r.body.layout, r.body.layoutVersion], [409, 'layout_changed', { '910001': ['A', 'B'] }, 1]);
  r = await w.ftm('C1', 'layout', { sessionId: SESS, eventId: w.eid(), layout: { '910001': ['A'] }, expectVersion: 1 });
  assert.deepEqual([r.status, r.body.error], [403, 'not_allowed'], 'a counter cannot change it');
  for (const bad of [{ expectVersion: '1' }, { layout: { '910001': 'A' }, expectVersion: 1 }, {}]) {
    r = await w.ftm('L1', 'layout', { sessionId: SESS, eventId: w.eid(), layout: { '910001': ['A'] }, ...bad });
    assert.deepEqual([r.status, r.body.error], [400, 'bad_value'], JSON.stringify(bad));
  }
  r = await w.ftm('L1', 'layout', { sessionId: SESS, eventId: w.eid(), layout: { '910001': ['A'] }, expectVersion: 0 });
  assert.deepEqual([r.status, r.body.error, r.body.layoutVersion], [409, 'version_conflict', 1]);
  const ev = w.eid();
  r = await w.ftm('L1', 'layout', { sessionId: SESS, eventId: ev, layout: { '910001': ['A'] }, expectVersion: 1 });
  assert.deepEqual([r.status, r.body.layoutVersion, r.body.layout], [200, 2, { '910001': ['A'] }]);
  assert.equal((await w.ftm('L1', 'layout', { sessionId: SESS, eventId: ev, layout: { '910001': ['A'] }, expectVersion: 1 })).body.replay, true);
  const cat = await w.ok('L1', 'catalog');
  assert.deepEqual([cat.session.layout, cat.session.layoutVersion], [{ '910001': ['A'] }, 2]);
  const log = (await w.q(`select before, after, by_name from ftm_stocktake.log where kind = 'layout'`))[0];
  assert.deepEqual([log.before.layout, log.after.layout, log.by_name], [{ '910001': ['A', 'B'] }, { '910001': ['A'] }, 'Lia Lead']);
  assert.equal((await summary()).ready, true, 'the lead took the fridge out of this count');
});

test('P1-2 a finalized month changes nothing on open (nor the layout); an area in the layout without a count blocks the finalize even with an old value', async () => {
  const { w } = await setup();
  await w.setKv(HIST, [{ ym: YM, date: '2026/12/26 09:00', grand: 1, lines: [] }]);   // 今の画面で確定
  let r = await w.ftm('C1', 'open', { sessionId: SESS, layout: {} });
  assert.deepEqual([r.status, r.body.error], [409, 'finalized']);
  r = await w.ftm('L1', 'layout', { sessionId: SESS, eventId: w.eid(), layout: {}, expectVersion: 1 });
  assert.deepEqual([r.status, r.body.error], [409, 'finalized']);
  assert.deepEqual((await w.q(`select layout, layout_version from ftm_stocktake.sessions`))[0], { layout: { '910001': ['A'] }, layout_version: 1 });
  // 構成にある冷蔵（B）の値は前から下書きにある（今の画面で入れた）。FTM で数えるまで確定しない
  const s2 = await setup({ layout: { '910001': ['A', 'B'] } });
  await s2.w.setKv(DRAFT, { '400001:r': 1, _at: { '400001:r': 1790000000000 } });
  await s2.apply('C1', [HR('A', 2)]);
  let sm = await s2.summary();
  assert.equal(sm.ready, false);
  assert.deepEqual((sm.blocking || []).map(b => [b.cell, b.status]), [['400001:r', 'not_counted']], 'the old value alone is not a count of this layout');
  assert.equal((await s2.finalize()).body.error, 'not_ready');
  await s2.apply('C1', [HR('B', 1)]);
  sm = await s2.summary();
  assert.equal(sm.ready, true, 'counted the same 1 → same');
});

test('P1-3 the finalize needs every value the person saw, with the right type; a missing or zero total never finalizes', async () => {
  const { w, apply, finalize } = await setup();
  await apply('C1', [HR('A', 2)]);
  for (const [name, edit, code] of [
    ['no total', c => { delete c.grandCents; return c; }, 'bad_value'],
    ['null total', c => ({ ...c, grandCents: null }), 'bad_value'],
    ['text total', c => ({ ...c, grandCents: String(c.grandCents) }), 'bad_value'],
    ['fraction', c => ({ ...c, grandCents: c.grandCents + 0.5 }), 'bad_value'],
    ['zero', c => ({ ...c, grandCents: 0 }), 'amount_changed'],
    ['no draft version', c => { delete c.draftRevision; return c; }, 'bad_value'],
    ['catalog version as a number', c => ({ ...c, catalogVersion: 1 }), 'bad_value'],
    ['acknowledgement not a list', c => ({ ...c, noPriceAck: '400009' }), 'bad_value'],
  ]) {
    const r = await finalize(edit);
    assert.deepEqual([r.status >= 400, r.body.error], [true, code], name);
  }
  assert.equal(await w.kv(HIST), undefined, 'no history');
  assert.equal(await w.kv(FC), undefined, 'no food-cost row');
  assert.equal((await w.q(`select count(*)::int n from ftm_stocktake.events where op = 'finalize'`))[0].n, 0, 'refusals are not recorded');
  const r = await w.ftm('L1', 'finalize', { sessionId: SESS, eventId: w.eid(), catalogVersion: await w.cv() });
  assert.deepEqual([r.status, r.body.error], [400, 'bad_value'], 'no confirm at all');
  assert.equal((await finalize()).body.finalized, true);
});

test('P1-3 approvals need the version: a mapping or the areas without it (or with a text) are refused and nothing changes', async () => {
  const { w } = await setup();
  const before = [await w.q('select item_id, version, factor from ftm_stocktake.mappings'), await w.q('select buckets, version from ftm_stocktake.store_cfg')];
  const { expectVersion, ...noVer } = LINK('910001', I1, { factor: 2 });
  for (const [op, body] of [
    ['mapping', { items: [noVer] }], ['mapping', { items: [{ ...noVer, expectVersion: '1' }] }], ['mapping', { items: [{ ...noVer, expectVersion: 1.5 }] }],
    ['mapping', { items: [{ ...noVer, expectVersion: null }] }], ['mapping', {}], ['mapping', { items: [] }],
    ['locations', { buckets: { A: 'r' } }], ['locations', { buckets: { A: 'r' }, expectVersion: '1' }], ['locations', { expectVersion: 1 }],
  ]) {
    const r = await w.ftm('L1', op, { eventId: w.eid(), ...body });
    assert.deepEqual([r.status, r.body.error], [400, 'bad_value'], op + ' ' + JSON.stringify(body));
  }
  assert.deepEqual([await w.q('select item_id, version, factor from ftm_stocktake.mappings'), await w.q('select buckets, version from ftm_stocktake.store_cfg')], before);
  assert.equal((await w.q(`select count(*)::int n from ftm_stocktake.events where op in ('mapping', 'locations')`))[0].n, 2, 'only the two setup approvals are recorded');
});

test('P1-3 a value of the wrong type is a 400 bad_value (never a 503 to retry), and nothing is written', async () => {
  const { w, apply } = await setup();
  await apply('C1', [HR('A', 2)]);
  const cv = await w.cv();
  const state = async () => JSON.stringify([await w.kv(DRAFT), await w.q(`select count(*)::int n from ftm_stocktake.log`),
    await w.q(`select to_jsonb(s) j from ftm_stocktake.sessions s order by session_id`), await w.q(`select item_id, kind, plus_code, factor, buckets, version from ftm_stocktake.mappings order by item_id`),
    await w.q(`select buckets, version from ftm_stocktake.store_cfg`)]);
  const before = await state();
  const S = { sessionId: SESS, catalogVersion: cv };
  for (const [who, op, body] of [
    ['C1', 'match', { items: 'x' }], ['C1', 'match', { items: { a: 1 } }],
    ['C1', 'apply', { ...S, entries: 'x' }], ['C1', 'apply', { ...S, entries: { a: 1 } }], ['C1', 'apply', { ...S, entries: [HR('A', 3, '2')] }],
    ['C1', 'preview', { ...S, entries: 7 }],
    ['L1', 'apply', { ...S, entries: [], resolve: 'x' }], ['L1', 'apply', { ...S, entries: [], resolve: { cell: '400001:f', expect: 2 } }],
    ['C1', 'status', { sessionId: SESS, eventIds: 'x' }], ['C1', 'status', { sessionId: SESS, eventIds: { a: 'b' } }],
    ['L1', 'mapping', { items: 'x' }], ['L1', 'mapping', { items: { a: 1 } }],
    ['L1', 'mapping', { items: [LINK('910001', I1, { factor: '2', expectVersion: 1 })] }],
    ['L1', 'mapping', { items: [LINK('910001', I1, { buckets: ['f'], expectVersion: 1 })] }],
    ['L1', 'locations', { buckets: ['f'], expectVersion: 1 }], ['L1', 'locations', { buckets: 'x', expectVersion: 1 }],
    ['L1', 'layout', { sessionId: SESS, layout: ['A'], expectVersion: 1 }], ['L1', 'layout', { sessionId: SESS, layout: { '910001': 'A' }, expectVersion: 1 }],
    ['L1', 'layout', { sessionId: SESS, layout: { '910001': [1] }, expectVersion: 1 }], ['L1', 'layout', { sessionId: SESS, layout: 'x', expectVersion: 1 }],
    ['L1', 'finalize', { ...S, confirm: 'x' }], ['L1', 'finalize', { ...S, confirm: ['x'] }],
  ]) {
    const r = await w.ftm(who, op, { eventId: w.eid(), ...body });
    assert.deepEqual([r.status, r.body?.error, r.body?.retry], [400, 'bad_value', undefined], op + ' ' + JSON.stringify(body).slice(0, 160));
  }
  assert.equal(await state(), before, 'nothing changed');
});

test('P1-4 status tells a counter that their own apply was accepted (eventId and op), never amounts or other people\'s results', async () => {
  const { w, apply, finalize } = await setup();
  const evA = w.eid(), evF = w.eid();
  assert.equal((await apply('C1', [HR('A', 2)], { eventId: evA })).status, 200);
  assert.equal((await finalize(undefined, { eventId: evF })).body.finalized, true);
  let st = await w.ok('C1', 'status', { sessionId: SESS, eventIds: [evA, evF, 'ev-unknown'] });
  assert.deepEqual(st.events.map(e => [e.eventId, e.op, e.accepted]), [[evA, 'apply', true], [evF, 'finalize', true]]);
  const mine = st.events[0].result;
  assert.ok(mine && mine.cells && mine.counts, 'the counter sees their own apply');
  assert.ok(Object.keys(mine).every(k => ['eventId', 'sessionId', 'store', 'month', 'written', 'counts', 'items', 'cells', 'lines', 'draftRevision'].includes(k)), Object.keys(mine).join());
  assert.equal(st.events[1].result, undefined, 'not the lead\'s finalize');
  assert.doesNotMatch(JSON.stringify(st), AMOUNT_KEYS);
  st = await w.ok('L1', 'status', { sessionId: SESS, eventIds: [evA, evF] });
  assert.equal(st.events[0].result, undefined, 'a lead sees the counter\'s apply as accepted, not its result');
  assert.equal(typeof st.events[1].result.grand, 'number', 'the lead sees their own finalize');
  // 責任者でなくなった人には自分の確定の金額も返さない（今の権限）
  await w.q(`update employees set title = 'Crew', role = 'crew' where id = 'L1'`);
  st = await w.ok('L1', 'status', { sessionId: SESS, eventIds: [evF] });
  assert.deepEqual([st.events[0].eventId, st.events[0].result], [evF, undefined]);
  assert.doesNotMatch(JSON.stringify(st.events), AMOUNT_KEYS);
  const r = await w.ftm('C1', 'status', { sessionId: SESS, eventIds: Array.from({ length: 101 }, (_, i) => 'ev-' + i) });
  assert.deepEqual([r.status, r.body.error], [400, 'bad_value']);
});

test('P1-5 every line is checked: another unit, vendor or name in any area holds the item (no mixed total)', async () => {
  let s = await setup({ layout: { '910001': ['A', 'B'] } });
  let r = await s.apply('C1', [HR('A', 2), HR('B', 0.5, 1, { stockUnit: 'case' })]);
  let it = (r.body.items || []).find(i => i.itemId === '910001');
  assert.deepEqual([it?.status, it?.reasons], ['needs_check', ['ftm_changed', 'factor_unit_changed']]);
  assert.equal(await s.w.kv(DRAFT), undefined, 'nothing written');
  assert.equal((await s.summary()).ready, false);
  // 代表の行（新しい版）でない行だけが違う
  s = await setup({ layout: { '910001': ['A', 'B'] } });
  await s.apply('C1', [HR('A', 2), HR('B', 0.5)]);
  assert.deepEqual(vals(await s.w.kv(DRAFT)), { '400001:f': 2, '400001:r': 0.5 });
  r = await s.apply('C1', [HR('A', 2, 2), HR('B', 0.5, 2, { vendor: 'Other Co' })]);
  it = (r.body.items || []).find(i => i.itemId === '910001');
  assert.deepEqual(it?.reasons, ['ftm_changed']);
  assert.deepEqual(vals(await s.w.kv(DRAFT)), { '400001:f': null, '400001:r': null }, 'this session\'s values are taken out until it is fixed');
  // 棚卸し専用（Funergy＋ の単位）
  s = await setup({ items: pick(I1, I6), layout: { 'plus:400006': ['A', 'B'] }, links: [] });
  const prep = (loc, qty, unit) => ({ plusCode: '400006', locationId: loc, lineRevision: 1, countKind: 'physical', stockQty: qty, stockUnit: unit, vendor: '', name: 'Prep Tare' });
  r = await s.apply('C1', [prep('A', 500, 'g'), prep('B', 1, 'kg')]);
  assert.deepEqual(r.body.items[0].reasons, ['unit_mismatch']);
  assert.equal(await s.w.kv(DRAFT), undefined);
});

test('P1-5 two FTM items on one Funergy＋ item are held across freezer and fridge; a value already written by this session is taken out', async () => {
  const L2 = LINK('910002', I1, { ftmName: 'Herring Roe B' });
  let s = await setup({ layout: { '910001': ['A'], '910002': ['B'] }, links: [LINK('910001', I1), L2] });
  let r = await s.apply('C1', [HR('A', 2), line('910002', 'B', 1, 1, { name: 'Herring Roe B' })]);
  assert.deepEqual([s.cell(r, '400001:f')?.status, s.cell(r, '400001:r')?.status], ['multi_source', 'multi_source']);
  assert.equal(await s.w.kv(DRAFT), undefined);
  assert.equal((await s.summary()).ready, false);
  // 先に 1 つ目だけ書いたあとで 2 つ目が来た
  s = await setup({ layout: { '910001': ['A'] }, links: [LINK('910001', I1), L2] });
  await s.apply('C1', [HR('A', 2)]);
  assert.deepEqual(vals(await s.w.kv(DRAFT)), { '400001:f': 2 });
  r = await s.apply('C1', [line('910002', 'B', 1, 1, { name: 'Herring Roe B' })]);
  assert.deepEqual([s.cell(r, '400001:f')?.status, s.cell(r, '400001:r')?.status], ['withdrawn', 'multi_source']);
  assert.deepEqual(vals(await s.w.kv(DRAFT)), { '400001:f': null });
  // 棚卸し専用と紐づけが同じ品
  s = await setup({ layout: { '910001': ['A'], 'plus:400001': ['B'] } });
  r = await s.apply('C1', [HR('A', 2), { plusCode: '400001', locationId: 'B', lineRevision: 1, countKind: 'physical', stockQty: 1, stockUnit: 'pack', vendor: 'Sea Co', name: 'Herring Roe' }]);
  assert.deepEqual([s.cell(r, '400001:f')?.status, s.cell(r, '400001:r')?.status], ['multi_source', 'multi_source']);
});

test('P2 office crew never count: an office account, the employee master alone (any store), or a confirmed PIN office crew; accounts keep their role', async () => {
  const w = await world();
  const catalog = async who => (await w.ftm(who, 'catalog')).status;
  assert.equal(await catalog('O1'), 403);
  await w.q(`delete from manager_auth where emp_id = 'O1'`);
  await w.q(`update employees set store = $1 where id = 'O1'`, [STORE]);
  assert.equal(await catalog('O1'), 403, 'the master says office crew');
  await w.q(`insert into wr_exp_grants(emp_id, crew) values ('O1', true)`);
  assert.equal(await catalog('O1'), 403, 'a confirmed office crew (PIN) is still office crew');
  await w.q(`update employees set title = 'Office Staff' where id = 'C1'`);
  assert.equal(await catalog('C1'), 403, 'a title of Office Staff is office crew even in the store');
  await w.q(`update employees set title = 'Crew' where id = 'C1'`);
  assert.equal(await catalog('C1'), 200);
  // 経理のアカウント（manager_auth の office）は責任者のまま（従業員マスターの肩書きが Office Staff でも）
  await w.q(`insert into employees values ('K1', 'Kim Keep', 'office', 'Office Staff', 'OFFICE', '[]', '在籍', '{}')`);
  await w.q(`insert into manager_auth(role, emp_id) values ('office', 'K1')`);
  const k = await w.ok('K1', 'catalog');
  assert.equal(k.permissions.lead, true);
});

test('P2 a session of an earlier month never writes after the month changes (25th of the next month); reading and stopping still work', async () => {
  const { w, apply, finalize } = await setup();
  await apply('C1', [HR('A', 2)]);
  await w.clock('2027-01-10T10:00:00-10:00');   // 1〜24 日は前の月（12 月）のまま
  assert.equal((await apply('C1', [HR('A', 3, 2)])).status, 200);
  await w.clock('2027-01-26T10:00:00-10:00');
  const before = await w.kv(DRAFT);
  for (const [op, body] of [['apply', { entries: [HR('A', 4, 3)] }], ['preview', { entries: [HR('A', 4, 3)] }],
    ['layout', { layout: { '910001': ['A', 'B'] }, expectVersion: 1 }]]) {
    const r = await w.ftm(op === 'layout' ? 'L1' : 'C1', op, { sessionId: SESS, eventId: w.eid(), catalogVersion: await w.cv(), ...body });
    assert.deepEqual([r.status, r.body.error, r.body.month, r.body.sessionMonth], [409, 'wrong_month', '2027-01', '2026-12'], op);
  }
  let r = await finalize();
  assert.deepEqual([r.status, r.body.error], [409, 'wrong_month']);
  r = await w.ftm('C1', 'open', { sessionId: SESS, layout: { '910001': ['A'] } });
  assert.deepEqual([r.status, r.body.error], [409, 'wrong_month']);
  assert.deepEqual(await w.kv(DRAFT), before, 'nothing written to December');
  assert.equal(await w.kv('inv_count_' + STORE + '_2027-01'), undefined, 'nor to January');
  const st = await w.ok('C1', 'status', { sessionId: SESS });
  assert.deepEqual([st.month, st.state], ['2026-12', 'open']);
  assert.equal((await w.ftm('L1', 'close', { sessionId: SESS, eventId: w.eid() })).status, 200, 'the old session can be stopped');
  const o = await w.ok('C1', 'open', { sessionId: 'sess-review-jan1', layout: { '910001': ['A'] } });
  assert.equal(o.month, '2027-01');
});

test('P2 a total typed by hand before the split is kept until a lead confirms the move to freezer/fridge; then logged and undoable', async () => {
  const { w, apply, summary, cell } = await setup();
  await w.setKv(DRAFT, { '400001': 8, _at: { '400001': 1790000000000 } });
  let r = await apply('C1', [HR('A', 2)]);
  assert.deepEqual([cell(r, '400001:f')?.status, cell(r, '400001:f')?.hold], ['hold', ['unsplit_total']]);
  const tot = cell(r, '400001');
  assert.deepEqual([tot?.status, tot?.current, tot?.unsplit], ['conflict', 8, true]);
  assert.equal(r.body.items?.[0]?.status, 'needs_check');
  assert.deepEqual(vals(await w.kv(DRAFT)), { '400001': 8 }, 'the typed total stays');
  assert.equal((await summary()).ready, false);
  const pv = await w.ok('L1', 'preview', { sessionId: SESS, catalogVersion: await w.cv(), entries: [], resolve: [{ cell: '400001', expect: 8 }] });
  assert.equal((pv.cells || []).find(c => c.cell === '400001:f')?.status, 'will_apply');
  assert.deepEqual(vals(await w.kv(DRAFT)), { '400001': 8 }, 'preview writes nothing');
  r = await apply('C1', [], { resolve: [{ cell: '400001', expect: 8 }] });
  assert.deepEqual([r.status, r.body.error], [403, 'not_allowed']);
  r = await apply('L1', [], { resolve: [{ cell: '400001', expect: 7 }] });
  assert.equal(cell(r, '400001')?.status, 'conflict', 'a stale view changes nothing');
  for (const expect of ['8', 'x', null]) {
   r = await apply('L1', [], { resolve: [{ cell: '400001', expect }] });
   assert.deepEqual([r.status, cell(r, '400001')?.status, cell(r, '400001:f')?.status], [200, 'conflict', 'hold'], 'a text is not the total: ' + expect);
  }
  assert.deepEqual(vals(await w.kv(DRAFT)), { '400001': 8 }, 'still the typed total');
  for (const bad of [[{ cell: '400001' }], [{ cell: 'x', expect: 8 }], ['400001'], { cell: '400001', expect: 8 }]) {
    r = await apply('L1', [], { resolve: bad });
    assert.deepEqual([r.status, r.body.error], [400, 'bad_value'], JSON.stringify(bad));
  }
  const ev = w.eid();
  r = await apply('L1', [], { resolve: [{ cell: '400001', expect: 8 }], eventId: ev });
  assert.equal(cell(r, '400001:f')?.status, 'applied');
  assert.deepEqual(vals(await w.kv(DRAFT)), { '400001': null, '400001:f': 2 }, 'moved to the split (like the app)');
  const log = (await w.q(`select before, after from ftm_stocktake.log where kind = 'withdraw' and cell = '400001'`))[0];
  assert.deepEqual([log.before.value, log.after.value], [8, null], 'the old total is in the log');
  assert.equal((await summary()).ready, true);
  await w.pg.exec('reset role');
  const u = (await w.pg.query(`select ftm_stocktake.undo_event($1, 'ops') as r`, [ev])).rows[0].r;
  await w.pg.exec('set role service_role');
  assert.equal(u.undone, 2);
  assert.deepEqual(vals(await w.kv(DRAFT)), { '400001': 8, '400001:f': null }, 'undo brings the typed total back');
});

test('P3 a count exactly six hours before the session is not used; one second later is', async () => {
  const { w, apply } = await setup();
  let r = await apply('C1', [HR('A', 2, 1, { countedAt: '2026-12-26T14:00:00Z' })]);   // セッションは 20:00Z
  assert.equal(r.body.lines?.[0]?.status, 'before_session');
  assert.equal(await w.kv(DRAFT), undefined);
  r = await apply('C1', [HR('A', 2, 1, { countedAt: '2026-12-26T14:00:01Z' })]);
  assert.equal(r.body.lines?.[0]?.status, 'new');
});

test('P3 the finalize ends the session: close after it is refused and writes nothing; close before it stops the session', async () => {
  let s = await setup();
  await s.apply('C1', [HR('A', 2)]);
  assert.equal((await s.finalize()).body.finalized, true);
  const before = [await s.w.kv(HIST), await s.w.q('select count(*)::int n from ftm_stocktake.events'), await s.w.q('select count(*)::int n from ftm_stocktake.log')];
  const r = await s.w.ftm('L1', 'close', { sessionId: SESS, eventId: s.w.eid() });
  assert.deepEqual([r.status, r.body.error], [409, 'session_finalized']);
  assert.deepEqual([await s.w.kv(HIST), await s.w.q('select count(*)::int n from ftm_stocktake.events'), await s.w.q('select count(*)::int n from ftm_stocktake.log')], before);
  s = await setup();
  assert.equal((await s.w.ftm('L1', 'close', { sessionId: SESS, eventId: s.w.eid() })).body.state, 'closed');
  const a = await s.apply('C1', [HR('A', 2)]);
  assert.deepEqual([a.status, a.body.error], [409, 'session_closed']);
  assert.equal((await s.w.ftm('C1', 'open', { sessionId: SESS })).body.error, 'session_closed');
  assert.equal((await s.w.ok('C1', 'open', { sessionId: 'sess-review-0003' })).opened, true);
});
