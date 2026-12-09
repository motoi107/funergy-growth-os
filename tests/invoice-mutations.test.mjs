// Proves the invoice tests would catch a regression: each protection is removed in a temporary copy and the named test must then
// fail by one of its own checks (an assertion). Nothing in the repository is changed. The cases: tests/invoice-mutation-cases.mjs.
//
// Each case counts as noticed only when the run with the protection removed ends with at least one test failing by an assertion
// (and, when the case names one, a failing test whose name matches its `expect`). A run that only crashes (a syntax error, a module
// that does not load, a TypeError, a time-out) is not counted: such a case fails here with what happened.
//
// Environment:
//   INVOICE_MUTATION_ONLY=<regex>   only the cases whose name matches (it must match at least one)
//   INVOICE_MUTATION_SHARD=<i>/<n>  only shard i of n (the cases are shared out by tests/invoice-mutation-lib.mjs shardOf)
//   INVOICE_MUTATION_JOBS=<k>       runs k copies at once (default 1)
//   INVOICE_MUTATION_REPORT=<file>  writes what was planned, run and noticed, case by case (JSON), for scripts/invoice-mutation-summary.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { FILES, CASES, E2E, UNIT, AD } from './invoice-mutation-cases.mjs';
import { runCase, shardOf, pool } from './invoice-mutation-lib.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = {
  BOT_PGLITE_MODULE: path.join(root, 'tests/runtime/node_modules/@electric-sql/pglite/dist/index.js'),
  INVOICE_PDFLIB_MODULE: path.join(root, 'tests/runtime/node_modules/pdf-lib/cjs/index.js'),
  // the deploy-folder checks (hashes of the sources) are skipped, so that only behaviour can notice a change
  INVOICE_MUTATION_RUN: '1',
};
const hashOf = f => { const p = path.join(root, f); return fs.statSync(p).isDirectory() ? null : crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); };

test('every protection is covered by a failing test when removed', async (t) => {
  const only = process.env.INVOICE_MUTATION_ONLY ? new RegExp(process.env.INVOICE_MUTATION_ONLY) : null;
  const shard = process.env.INVOICE_MUTATION_SHARD ? process.env.INVOICE_MUTATION_SHARD.split('/').map(Number) : null;
  if (shard) assert.ok(shard.length === 2 && shard[0] >= 1 && shard[0] <= shard[1], 'INVOICE_MUTATION_SHARD must be i/n');
  const jobs = Math.max(1, Number(process.env.INVOICE_MUTATION_JOBS) || 1);
  const at = shard ? shardOf(CASES, shard[1]).at : null;
  const picked = CASES.map((c, i) => [i, c]).filter(([i, [name]]) => (!only || only.test(name)) && (!at || at.get(i) === shard[0]));
  // A filter that matches nothing is an error, not a pass (a renamed case would otherwise be dropped without anyone noticing).
  if (only) assert.ok(picked.length > 0, `INVOICE_MUTATION_ONLY matches no case: ${process.env.INVOICE_MUTATION_ONLY}`);
  const report = { shard: process.env.INVOICE_MUTATION_SHARD || null, only: process.env.INVOICE_MUTATION_ONLY || null, total: CASES.length,
    planned: picked.map(([, [name]]) => name), baseline: {}, cases: [] };
  const before = new Map(FILES.map(f => [f, hashOf(f)]));
  // The report is written however the run ends (a shard that stops early still says what it planned and what it found).
  const save = () => { if (process.env.INVOICE_MUTATION_REPORT) fs.writeFileSync(process.env.INVOICE_MUTATION_REPORT, JSON.stringify(report, null, 1)); };
  save();

  // Every test file the picked cases use is run first without any change and must pass (and the three main ones always).
  const files = [...new Set([E2E, UNIT, AD, ...picked.map(([, [, f]]) => f)])];
  const base = await pool(files, jobs, f => runCase({ root, files: FILES, testFile: f, env }));
  files.forEach((f, i) => { report.baseline[f] = { status: base[i].status, tests: base[i].total, fail: base[i].fail, skipped: base[i].skipped, ms: base[i].ms }; });
  save();
  for (const [i, f] of files.entries())
    assert.equal(base[i].status, 0, `the unmodified test must pass before its protections are removed: ${f}\n${base[i].tail}`);

  const results = await pool(picked, jobs, async ([, [name, file, muts, opt = {}]]) => {
    let r;
    try { r = await runCase({ root, files: FILES, mutations: muts, testFile: file, env }); }
    catch (e) { r = { setupError: String(e.message || e) }; }
    const failed = r.failures || [];
    const asserted = failed.filter(x => x.kind === 'assertion');
    const expected = opt.expect ? asserted.filter(x => opt.expect.test(x.test)) : asserted;
    const verdict = r.setupError ? 'setup_error' : r.status === 0 ? 'not_noticed' : r.signal ? 'timeout' : expected.length ? 'noticed'
      : asserted.length ? 'other_test' : 'crash_only';
    const row = { name, file, verdict, status: r.status ?? null, ms: r.ms ?? null, tests: r.total ?? null, fail: r.fail ?? null,
      failed: failed.slice(0, 12).map(x => `${x.kind}: ${x.test}${x.kind === 'error' ? ' — ' + x.error : ''}`), expect: opt.expect ? String(opt.expect) : null,
      error: r.setupError || null };
    report.cases.push(row);
    save();
    return { row, tail: r.tail };
  });

  for (const { row, tail } of results) {
    await t.test(row.name, () => {
      assert.equal(row.verdict, 'noticed', `${row.name}: ${row.verdict}${row.error ? ' — ' + row.error : ''}\n${row.failed.join('\n')}\n${tail || ''}`);
    });
  }
  // The repository itself is untouched (each case worked on its own copy, which is gone).
  for (const [f, h] of before) assert.equal(hashOf(f), h, `the repository file changed during the run: ${f}`);
});
