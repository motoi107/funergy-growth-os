// v1269（UI案117）：利益の入った会計 PL の置き場所（SQL 20270103090000_pl_vault）を PGlite で。合成データだけ（金額は架空）。本番にはつながない。
// 仕様：docs/PL_ANNUAL_UI117_JA.md の 10
import test from 'node:test';
import assert from 'node:assert/strict';

import { plWorld, rec } from './pl-vault-world-v1269.mjs';

const row = (store, ym, sales, prov = false, ni) => ({ store, ym, prov, rec: rec(sales, ni) });
const SHA = 'a'.repeat(64);

test('the tables are hidden from the browser keys (anon, authenticated) and only service_role runs the functions', async () => {
  const w = await plWorld();
  for (const role of ['anon', 'authenticated']) {
    await w.pg.exec('set role ' + role);
    for (const t of ['pl_months', 'pl_month_hist', 'pl_imports', 'pl_confirms', 'pl_plans', 'pl_plan_hist']) {
      await assert.rejects(w.pg.query(`select * from public.${t}`), /permission denied/, role + ' ' + t);
    }
    await assert.rejects(w.pg.query(`select public.pl_year(2026)`), /permission denied/, role);
    await assert.rejects(w.pg.query(`select public.pl_put('[]'::jsonb, '', '', null, null, null)`), /permission denied/, role);
    await assert.rejects(w.pg.query(`select public.pl_confirm('[]'::jsonb, '', null, null, null)`), /permission denied/, role);
    await assert.rejects(w.pg.query(`select public.pl_plan_put(2026, '{}'::jsonb, '', '', null, null, null)`), /permission denied/, role);
    await w.pg.exec('reset role');
  }
  const rls = await w.q(`select relname, relrowsecurity from pg_class where relname like 'pl\\_%' and relkind = 'r' order by 1`);
  assert.equal(rls.length, 6); assert.ok(rls.every(r => r.relrowsecurity), 'RLS on every table');
});

test('import: new rows, then the same file again changes nothing (no double count) and is recorded as an import with same counts', async () => {
  const w = await plWorld();
  const rows = [row('S1', '2026-01', 1000000), row('S2', '2026-01', 2000000), row('S1+S9', '2026-01', 500000)];
  const r1 = await w.put(rows, 'PL Jan.xlsx', SHA);
  assert.equal(r1.ok, true); assert.deepEqual(r1.counts, { new: 3, same: 0, kept: 0, p2f: 0, finChg: 0, provChg: 0 });
  const r2 = await w.put(rows, 'PL Jan.xlsx', SHA);
  assert.deepEqual(r2.counts, { new: 0, same: 3, kept: 0, p2f: 0, finChg: 0, provChg: 0 });
  const y = await w.year(2026);
  assert.equal(y.months.length, 3, 'one row per store and month, not two');
  assert.equal(y.months.reduce((a, m) => a + m.rec.c.sales, 0), 3500000, 'the total is the same after the second import');
  assert.equal(y.imports.length, 2); assert.equal(y.imports[0].summary.counts.same, 3); assert.equal(y.imports[1].summary.counts.new, 3);
  assert.equal(y.imports[0].file, 'PL Jan.xlsx'); assert.equal(y.imports[0].sha, SHA); assert.equal(y.imports[0].by, 'Gabe GM');
  assert.ok(y.months.every(m => m.ver === 1));
  assert.deepEqual(y.years, [2026]);
  // アプリは取り込むたびに rec に時刻（imp）・ファイル名・セルの場所を入れる。金額が同じなら「同じ」（版を進めない・履歴に入れない）
  const again = rows.map(x => ({ ...x, rec: { ...x.rec, imp: 1797000000000, file: 'PL Jan (copy).xlsx', at: 'Tori Ton!C7' } }));
  const r3 = await w.put(again, 'PL Jan (copy).xlsx', SHA);
  assert.deepEqual(r3.counts, { new: 0, same: 3, kept: 0, p2f: 0, finChg: 0, provChg: 0 }, 'only the import time / file name / cell differ: same');
  assert.equal((await w.q('select count(*)::int n from public.pl_month_hist'))[0].n, 0, 'no history row for a re-import with the same amounts');
  const r4 = await w.put([{ ...again[0], rec: { ...again[0].rec, c: { ...again[0].rec.c, sales: again[0].rec.c.sales + 1 } } }], 'PL Jan v2.xlsx', SHA);
  assert.deepEqual(r4.counts, { new: 0, same: 0, kept: 0, p2f: 0, finChg: 1, provChg: 0 }, 'a changed amount is still a change');
});

test('provisional then final: p2f with history; a later provisional file does not overwrite a final month (kept); a final re-import with new amounts is finChg with history', async () => {
  const w = await plWorld();
  await w.put([row('S1', '2026-11', 1000000, true), row('S1', '2026-10', 900000, false)], 'PL Nov 暫定.xlsx');
  const a = await w.put([row('S1', '2026-11', 1010000, false)], 'PL Nov.xlsx');
  assert.deepEqual(a.rows, [{ store: 'S1', ym: '2026-11', kind: 'p2f' }]);
  const b = await w.put([row('S1', '2026-11', 1, true), row('S1', '2026-10', 1, true)], 'PL Dec 暫定.xlsx');
  assert.deepEqual(b.rows.map(x => x.kind), ['kept', 'kept'], 'final months are not overwritten by provisional ones');
  const c = await w.put([row('S1', '2026-10', 905000, false)], 'PL Oct revised.xlsx');
  assert.equal(c.rows[0].kind, 'finChg');
  const y = await w.year(2026);
  const m = Object.fromEntries(y.months.map(x => [x.ym, x]));
  assert.equal(m['2026-11'].rec.c.sales, 1010000); assert.equal(m['2026-11'].prov, false); assert.equal(m['2026-11'].ver, 2);
  assert.equal(m['2026-10'].rec.c.sales, 905000); assert.equal(m['2026-10'].ver, 2);
  const h = await w.q(`select store, ym, ver, prov, (rec->'c'->>'sales')::bigint s, replaced_by from pl_month_hist order by id`);
  assert.deepEqual(h.map(x => [x.ym, x.ver, x.prov, Number(x.s)]), [['2026-11', 1, true, 1000000], ['2026-10', 1, false, 900000]]);
});

test('confirmations: a provisional month confirmed by CEO/GM is not overwritten by another provisional file; un-confirming lets it change again; the log keeps before/after', async () => {
  const w = await plWorld();
  await w.put([row('S1', '2026-11', 1000000, true)]);
  const c = await w.confirm([{ store: 'S1', ym: '2026-11', final: true, note: 'Moto さん 12/16 の決定' }], '1〜11 月を確定');
  assert.equal(c.ok, true); assert.deepEqual(c.rows, [{ store: 'S1', ym: '2026-11', final: true, before: null }]);
  assert.equal((await w.put([row('S1', '2026-11', 7, true)])).rows[0].kind, 'kept');
  assert.equal((await w.confirm([{ store: 'S1', ym: '2026-11', final: true, note: 'Moto さん 12/16 の決定' }])).same, 1, 'the same confirmation is not written twice');
  await w.confirm([{ store: 'S1', ym: '2026-11', final: false, note: 'やり直し' }]);
  assert.equal((await w.put([row('S1', '2026-11', 8, true)])).rows[0].kind, 'provChg');
  const y = await w.year(2026);
  assert.deepEqual(y.confirms.map(x => [x.store, x.ym, x.final, x.note, x.by]), [['S1', '2026-11', false, 'やり直し', 'Cora CEO']]);
  const log = y.imports.filter(i => i.kind === 'confirm');
  assert.equal(log.length, 3);
  assert.deepEqual(log[0].summary.rows, [{ store: 'S1', ym: '2026-11', final: false, before: true }]);
});

test('bad input writes nothing: shape, keys, duplicates, sizes, sha, who', async () => {
  const w = await plWorld();
  const bad = [
    [[]], [[{ store: 'S1', ym: '2026-13', prov: false, rec: rec(1) }]], [[{ store: 'S 1', ym: '2026-01', prov: false, rec: rec(1) }]],
    [[{ store: 'S1', ym: '2026-01', prov: 'no', rec: rec(1) }]], [[{ store: 'S1', ym: '2026-01', prov: false, rec: { c: { sales: '1' } } }]],
    [[row('S1', '2026-01', 1), row('S1', '2026-01', 2)]], [[{ store: 'S1', ym: '2026-01', prov: false, rec: { ...rec(1), big: 'x'.repeat(300001) } }]],
    [[row('S1', '2026-01', 1)], 'f', 'not-a-sha'], [[row('S1', '2026-01', 1)], 'x'.repeat(201)],
    [[row('S1', '2026-01', 1)], 'f', '', ['E2', 'x'.repeat(121), 'gm']], [Array.from({ length: 401 }, (_, i) => row('S' + i, '2026-01', 1))],
  ];
  for (const [rows, file = 'f', sha = '', by] of bad) await assert.rejects(w.put(rows, file, sha, by), /pl_/, JSON.stringify(rows).slice(0, 80));
  assert.equal((await w.q('select count(*)::int n from pl_months'))[0].n, 0);
  assert.equal((await w.q('select count(*)::int n from pl_imports'))[0].n, 0, 'no import row either');
  await assert.rejects(w.confirm([{ store: 'S1', ym: '2026-01', final: 'yes' }]), /pl_bad_item/);
  await assert.rejects(w.confirm([{ store: 'S1', ym: '2026-01', final: true }, { store: 'S1', ym: '2026-01', final: false }]), /pl_dup_key/);
  await assert.rejects(w.year(1999), /pl_bad_year/);
});

test('plan: kept at full precision (no rounding), the same plan again is "same", a new version keeps the old one in history; shape checks', async () => {
  const w = await plWorld();
  const kgi = [710190.5295, 695104.6, 794672.5, 784833, 796961.9017, 846377.5, 1, 2, 3, 4, 5, 6];
  const data = { until: '2026-06', stores: { S1: { name: 'Store One', kgi, annual: 1234567.891, fc: Array(12).fill(0.37), lab: Array(12).fill(0.235) },
    'S1+S9': { name: 'Joint', kgi: Array(12).fill(1000.5), annual: null, fc: Array(12).fill(null), lab: Array(12).fill(null) } }, total: { h1: 4321098.7654, annual: 8765432.109 } };
  const r1 = await w.planPut(2026, data, 'plan.xlsx', SHA);
  assert.equal(r1.ok, true); assert.equal(r1.ver, 1);
  const y = await w.year(2026);
  assert.deepEqual(y.plan.data.stores.S1.kgi, kgi, 'full precision');
  assert.equal(y.plan.data.stores.S1.annual, 1234567.891); assert.equal(y.plan.data.total.h1, 4321098.7654);
  assert.deepEqual(y.years, [2026]);
  assert.equal((await w.planPut(2026, data)).same, true);
  const d2 = JSON.parse(JSON.stringify(data)); d2.stores.S1.kgi[5] = 846377.6;
  assert.equal((await w.planPut(2026, d2)).ver, 2);
  assert.deepEqual((await w.q('select year, ver, (data->\'stores\'->\'S1\'->\'kgi\'->>5)::numeric v from pl_plan_hist')).map(r => [r.year, r.ver, Number(r.v)]), [[2026, 1, 846377.5]]);
  for (const bad of [{}, { stores: [] }, { stores: { S1: { kgi: [1, 2] } } }, { stores: { S1: { kgi: Array(12).fill('1') } } }, { stores: { S1: { fc: Array(12).fill(1.5) } } },
    { stores: { S1: { kgi: Array(12).fill(-1) } } }, { until: '2025-06', stores: { S1: {} } }, { stores: { 'S 1': {} } }]) {
    await assert.rejects(w.planPut(2026, bad), /pl_/, JSON.stringify(bad));
  }
  await assert.rejects(w.planPut(2019, data), /pl_bad_year/);
});

test('reads: only that year; imports newest first (50 at most)', async () => {
  const w = await plWorld();
  await w.put([row('S1', '2026-12', 1), row('S1', '2027-01', 2)]);
  for (let i = 0; i < 52; i++) await w.put([row('S2', '2026-0' + (1 + (i % 9)), 1000 + i)]);
  const y6 = await w.year(2026), y7 = await w.year(2027);
  assert.deepEqual(y7.months.map(m => m.ym), ['2027-01']);
  assert.ok(y6.months.every(m => m.ym.startsWith('2026-')));
  assert.equal(y6.imports.length, 50); assert.ok(y6.imports[0].id > y6.imports[49].id);
  assert.deepEqual(y6.years, [2026, 2027]);
});
