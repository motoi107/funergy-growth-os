// v1269（UI案117）：利益の入った会計 PL の置き場所（SQL 20270103090000_pl_vault＋直し 20270104090000_pl_vault_fixes）を PGlite で。合成データだけ（金額は架空）。本番にはつながない。
// 仕様：docs/PL_ANNUAL_UI117_JA.md の 12・14
import test from 'node:test';
import assert from 'node:assert/strict';

import { plWorld, rec } from './pl-vault-world-v1269.mjs';

const row = (store, ym, sales, prov = false, ni) => ({ store, ym, prov, rec: rec(sales, ni) });
const SHA = 'a'.repeat(64);
const C0 = { new: 0, same: 0, kept: 0, stale: 0, p2f: 0, finChg: 0, provChg: 0 };
const cnt = o => ({ ...C0, ...o });
// 確定・暫定の切り替え：画面が読んだ版（PL の版・確定の印の版）を付ける
async function seen(w, store, ym) { const y = await w.year(Number(ym.slice(0, 4)));
  const m = y.months.find(x => x.store === store && x.ym === ym), c = y.confirms.find(x => x.store === store && x.ym === ym);
  return { mver: m ? m.ver : 0, cver: c ? c.ver : 0 }; }
async function mark(w, store, ym, final, extra = {}, reason = '') { return w.confirm([{ store, ym, final, ...(await seen(w, store, ym)), ...extra }], reason); }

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
  assert.equal(r1.ok, true); assert.deepEqual(r1.counts, cnt({ new: 3 }));
  const r2 = await w.put(rows, 'PL Jan.xlsx', SHA);
  assert.deepEqual(r2.counts, cnt({ same: 3 }));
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
  assert.deepEqual(r3.counts, cnt({ same: 3 }), 'only the import time / file name / cell differ: same');
  assert.equal((await w.q('select count(*)::int n from public.pl_month_hist'))[0].n, 0, 'no history row for a re-import with the same amounts');
  const r4 = await w.put([{ ...again[0], rec: { ...again[0].rec, c: { ...again[0].rec.c, sales: again[0].rec.c.sales + 1 } } }], 'PL Jan v2.xlsx', SHA);
  assert.deepEqual(r4.counts, cnt({ finChg: 1 }), 'a changed amount is still a change');
});

test('provisional then final: p2f with history; a later provisional file does not overwrite a final month (kept); a final re-import with new amounts is finChg with history', async () => {
  const w = await plWorld();
  await w.put([row('S1', '2026-11', 1000000, true), row('S1', '2026-10', 900000, false)], 'PL Nov 暫定.xlsx');
  const a = await w.put([row('S1', '2026-11', 1010000, false)], 'PL Nov.xlsx');
  assert.deepEqual(a.rows, [{ store: 'S1', ym: '2026-11', kind: 'p2f', ver: 2 }], 'the row carries its version after the save');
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

test('confirmations: a provisional month confirmed by CEO/GM is not overwritten by another provisional file; un-confirming lets it change again; the log keeps before/after and versions', async () => {
  const w = await plWorld();
  await w.put([row('S1', '2026-11', 1000000, true)]);
  const c = await mark(w, 'S1', '2026-11', true, { note: 'Moto さん 12/16 の決定' }, '1〜11 月を確定');
  assert.equal(c.ok, true); assert.deepEqual(c.rows, [{ store: 'S1', ym: '2026-11', final: true, before: null, cver: 1 }]);
  assert.equal((await w.put([row('S1', '2026-11', 7, true)])).rows[0].kind, 'kept');
  assert.equal((await mark(w, 'S1', '2026-11', true, { note: 'Moto さん 12/16 の決定' })).same, 1, 'the same confirmation is not written twice');
  await mark(w, 'S1', '2026-11', false, { note: 'やり直し' });
  assert.equal((await w.put([row('S1', '2026-11', 8, true)])).rows[0].kind, 'provChg');
  const y = await w.year(2026);
  assert.deepEqual(y.confirms.map(x => [x.store, x.ym, x.final, x.note, x.by, x.ver]), [['S1', '2026-11', false, 'やり直し', 'Cora CEO', 2]]);
  const log = y.imports.filter(i => i.kind === 'confirm');
  assert.equal(log.length, 3);
  assert.deepEqual(log[0].summary.rows, [{ store: 'S1', ym: '2026-11', final: false, before: true, cver: 2 }]);
});

// Codex #287（8793541）の P1-1：見ていない版を確定できた
test('Codex P1-1: confirming an amount the screen did not see is refused and writes nothing (single and bulk); the next provisional file is still taken', async () => {
  const w = await plWorld();
  await w.put([row('S1', '2026-11', 100, true), row('S2', '2026-11', 50, true)]);
  const a = await seen(w, 'S1', '2026-11'), a2 = await seen(w, 'S2', '2026-11');   // A が暫定 100（v1）を開く
  assert.deepEqual(a, { mver: 1, cver: 0 });
  assert.equal((await w.put([row('S1', '2026-11', 200, true)])).rows[0].kind, 'provChg');   // B が 200（v2）を取り込む
  const before = (await w.q('select count(*)::int n from pl_imports'))[0].n;
  const r = await w.confirm([{ store: 'S1', ym: '2026-11', final: true, ...a }]);   // A が「確定」
  assert.deepEqual(r, { ok: false, error: 'stale', rows: [{ store: 'S1', ym: '2026-11', mver: 2, cver: 0 }] });
  const bulk = await w.confirm([{ store: 'S2', ym: '2026-11', final: true, ...a2 }, { store: 'S1', ym: '2026-11', final: true, ...a }]);   // 一括：1 つ古ければ全部書かない
  assert.equal(bulk.ok, false); assert.deepEqual(bulk.rows.map(x => x.store), ['S1']);
  assert.equal((await w.q('select count(*)::int n from pl_confirms'))[0].n, 0, 'no mark written');
  assert.equal((await w.q('select count(*)::int n from pl_imports'))[0].n, before, 'no import row either');
  assert.equal((await w.put([row('S1', '2026-11', 210, true)])).rows[0].kind, 'provChg', 'the next provisional file is not refused');
  // 読み直して今の版なら確定できる。確定の印が変わったあとの古い cver も断る
  const ok = await mark(w, 'S1', '2026-11', true);
  assert.equal(ok.ok, true);
  const stale2 = await w.confirm([{ store: 'S1', ym: '2026-11', final: false, mver: 3, cver: 0 }]);
  assert.equal(stale2.error, 'stale'); assert.deepEqual(stale2.rows, [{ store: 'S1', ym: '2026-11', mver: 3, cver: 1 }]);
  await assert.rejects(w.confirm([{ store: 'S1', ym: '2026-11', final: true }]), /pl_bad_item/, 'versions are required');
  await assert.rejects(w.confirm([{ store: 'S1', ym: '2026-11', final: true, mver: '3', cver: 1 }]), /pl_bad_item/);
  const none = await w.confirm([{ store: 'S9', ym: '2026-11', final: true, mver: 1, cver: 0 }]);
  assert.equal(none.error, 'stale', 'a month without a PL cannot be confirmed');
});

// Codex #287 の P1-2：売上の欠けた行で確定の PL が空になった
test('Codex P1-2: a row with a missing sales key (rec:{}) is refused; mixed with good rows nothing changes (import, months, history)', async () => {
  const w = await plWorld();
  await w.put([row('S1', '2026-10', 100)]);
  const snap = async () => JSON.stringify(await w.q(`select (select count(*) from pl_imports) i, (select count(*) from pl_month_hist) h, (select json_agg(rec order by store, ym) from pl_months) m`));
  const before = await snap();
  const cases = [{}, { c: {} }, { c: { sales: 100 } }, { c: { ...rec(1).c, sales: null } }, { c: { ...rec(1).c, cogs: '3' } }, { c: { ...rec(1).c, netinc: '3' } }, { ...rec(1), ln: 'x' }, { ...rec(1), zero: 1 }, 'x'];
  for (const bad of cases) {
    await assert.rejects(w.put([{ store: 'S1', ym: '2026-10', prov: false, rec: bad }]), /pl_bad_r/, JSON.stringify(bad));
    await assert.rejects(w.put([row('S2', '2026-10', 5), { store: 'S1', ym: '2026-10', prov: false, rec: bad }]), /pl_bad_r/, 'mixed ' + JSON.stringify(bad));
  }
  await assert.rejects(w.put([{ store: 'S1', ym: '2026-10', rec: rec(1) }]), /pl_bad_row/, 'prov missing');
  assert.equal(await snap(), before, 'nothing changed');
  assert.equal((await w.year(2026)).months[0].rec.c.sales, 100);
  // Net Income の行の無いブック（アプリは netinc: null で送る）・前の形（netinc なし）は受け取る
  const noNi = await w.put([{ store: 'S4', ym: '2026-10', prov: false, rec: { ...rec(7), c: { ...rec(7).c, netinc: null } } }, { store: 'S5', ym: '2026-10', prov: false, rec: (() => { const r = rec(8); const c = { ...r.c }; delete c.netinc; return { ...r, c }; })() }]);
  assert.deepEqual(noNi.rows.map(x => x.kind), ['new', 'new']);
});

// Codex #287 の P1-3：端末の古い金額でサーバーの行を置き換えた
test('Codex P1-3: rows sent with base (the device upload) never replace a newer server row; base 0 only adds missing months', async () => {
  const w = await plWorld();
  await w.put([{ store: 'S3', ym: '2026-10', prov: false, rec: { c: { sales: 0, cogs: 0, gp: 0, payroll: 0, exp: 0, opex: 0, netop: 0, othInc: 0, othExp: 0, netOther: 0, netinc: 0 }, zero: true } }]);
  await mark(w, 'S3', '2026-10', true);
  const r = await w.put([{ ...row('S3', '2026-10', 100), base: 0 }, { ...row('S3', '2026-09', 90), base: 0 }], 'この端末の PL');
  assert.deepEqual(r.rows.map(x => [x.ym, x.kind]), [['2026-10', 'stale'], ['2026-09', 'new']]);
  assert.deepEqual(r.counts, cnt({ new: 1, stale: 1 }));
  const y = await w.year(2026);
  const oct = y.months.find(x => x.ym === '2026-10');
  assert.equal(oct.rec.zero, true); assert.equal(oct.rec.c.sales, 0); assert.equal(oct.ver, 1, 'the confirmed zero stays');
  assert.equal((await w.put([{ ...row('S3', '2026-10', 100, true), base: 1 }])).rows[0].kind, 'kept', 'a matching base still follows the final rule: a provisional row does not replace a confirmed month');
  await assert.rejects(w.put([{ ...row('S3', '2026-08', 1), base: -1 }]), /pl_bad_base/);
  await assert.rejects(w.put([{ ...row('S3', '2026-08', 1), base: '0' }]), /pl_bad_base/);
});

// Codex #287 の P2-4：「暫定に戻す」が取り込みにそろっていなかった
test('Codex P2-4: a month marked provisional on the screen takes a provisional file (provChg); a final file then makes it final and clears the mark; ordinary provisional files still never overwrite final', async () => {
  const w = await plWorld();
  await w.put([row('S1', '2026-09', 100, false), row('S2', '2026-09', 100, false)]);   // 元ファイルで確定 100
  await mark(w, 'S1', '2026-09', false);   // 画面で暫定へ
  const a = await w.put([row('S1', '2026-09', 120, true), row('S2', '2026-09', 120, true)]);   // 暫定 120
  assert.deepEqual(a.rows.map(x => [x.store, x.kind]), [['S1', 'provChg'], ['S2', 'kept']]);
  const b = await w.put([row('S1', '2026-09', 125, false)]);   // 確定のファイル
  assert.deepEqual(b.rows.map(({ ver, ...x }) => x), [{ store: 'S1', ym: '2026-09', kind: 'p2f', cleared: true }]);
  const y = await w.year(2026);
  assert.deepEqual(y.confirms, [], 'the provisional mark is cleared: the file’s final applies');
  assert.deepEqual(y.months.map(x => [x.store, x.rec.c.sales, x.prov]), [['S1', 125, false], ['S2', 100, false]]);
  // 同じ額の確定ファイルをもう一度：same（印は変えない）
  await mark(w, 'S1', '2026-09', false);
  assert.equal((await w.put([row('S1', '2026-09', 125, false)])).rows[0].kind, 'same');
  assert.equal((await w.year(2026)).confirms[0].final, false);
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
  await assert.rejects(w.confirm([{ store: 'S1', ym: '2026-01', final: 'yes', mver: 1, cver: 0 }]), /pl_bad_item/);
  await assert.rejects(w.confirm([{ store: 'S1', ym: '2026-01', final: true, mver: 1, cver: 0 }, { store: 'S1', ym: '2026-01', final: false, mver: 1, cver: 0 }]), /pl_dup_key/);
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
    { stores: { S1: { kgi: Array(12).fill(-1) } } }, { until: '2025-06', stores: { S1: {} } }, { stores: { 'S 1': {} } }, { until: 6, stores: { S1: {} } }, { stores: null }]) {
    await assert.rejects(w.planPut(2026, bad), /pl_/, JSON.stringify(bad));
  }
  await assert.rejects(w.planPut(2019, data), /pl_bad_year/);
  assert.equal((await w.planPut(2027, { until: null, stores: { S1: { kgi: Array(12).fill(1) } } })).ok, true, '2027: no KGI months as budget (until null)');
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

test('Codex 2d5fec6 P1: the old write names refuse (pl_old_protocol) and write nothing; the new names return the row version; a plan save checks the version and refuses an empty plan; 2027 plans take no until', async () => {
  const w = await plWorld();
  await w.put([{ store: 'S1', ym: '2026-10', prov: true, rec: rec(100) }]);
  const snap = async () => JSON.stringify(await w.q(`select (select jsonb_agg(to_jsonb(m)) from pl_months m) a, (select count(*) from pl_imports) i, (select count(*) from pl_month_hist) h, (select count(*) from pl_confirms) c, (select count(*) from pl_plans) p`));
  const before = await snap();
  await assert.rejects(w.call('select public.pl_put($1::jsonb, $2, $3, $4, $5, $6) r', [JSON.stringify([{ store: 'S1', ym: '2026-10', prov: false, rec: rec(300) }]), 'x', '', 'E2', 'Gabe GM', 'gm']), /pl_old_protocol/);
  await assert.rejects(w.call('select public.pl_confirm($1::jsonb, $2, $3, $4, $5) r', [JSON.stringify([{ store: 'S1', ym: '2026-10', final: true }]), '', 'E1', 'Cora CEO', 'ceo']), /pl_old_protocol/);
  await assert.rejects(w.call('select public.pl_plan_put($1, $2::jsonb, $3, $4, $5, $6, $7) r', [2026, JSON.stringify({ stores: { S1: { kgi: Array(12).fill(1) } } }), 'p', '', 'E2', 'Gabe GM', 'gm']), /pl_old_protocol/);
  assert.equal(await snap(), before);
  assert.deepEqual((await w.put([{ store: 'S1', ym: '2026-10', prov: true, rec: rec(200) }])).rows, [{ store: 'S1', ym: '2026-10', kind: 'provChg', ver: 2 }]);
  assert.deepEqual((await w.put([{ store: 'S1', ym: '2026-10', prov: true, rec: rec(200) }])).rows, [{ store: 'S1', ym: '2026-10', kind: 'same', ver: 2 }]);
  const plan = v => ({ until: '2026-06', stores: { S1: { kgi: Array(12).fill(v) } } });
  assert.equal((await w.planPut(2026, plan(100), 'p', '', undefined, 0)).ver, 1);
  assert.equal((await w.planPut(2026, plan(200), 'p', '', undefined, 1)).ver, 2);
  const stale = await w.planPut(2026, plan(150), 'p', '', undefined, 1);
  assert.deepEqual(stale, { ok: false, error: 'stale', ver: 2 });
  assert.equal((await w.year(2026)).plan.data.stores.S1.kgi[0], 200, 'the newer plan stays');
  for (const data of [{ stores: { S1: {} } }, { stores: { S1: { kgi: Array(12).fill(null) } } }, { stores: { S1: { fc: Array(12).fill(0.3) } } }])
    await assert.rejects(w.planPut(2026, data, 'p', '', undefined, 2), /pl_plan_store_empty/);
  await assert.rejects(w.planPut(2027, { until: '2027-06', stores: { S1: { kgi: Array(12).fill(1) } } }, 'p', '', undefined, 0), /pl_bad_until/);
  assert.equal((await w.planPut(2027, { until: null, stores: { S1: { kgi: Array(12).fill(1) } } }, 'p', '', undefined, 0)).ver, 1);
  await assert.rejects(w.call('select public.pl_plan_put2($1, $2::jsonb, $3, $4, $5, $6, $7, $8) r', [2026, JSON.stringify(plan(1)), null, 'p', '', 'E2', 'Gabe GM', 'gm']), /pl_bad_base/);
});
