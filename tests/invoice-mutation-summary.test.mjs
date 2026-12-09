// scripts/invoice-mutation-summary.mjs (the CI job that puts the 16 shards together) fails when the shards do not add up to the whole
// list: a shard missing, a shard run with a filter, a case in no shard or in two, a case without a result, or one not noticed by an assertion.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CASES } from './invoice-mutation-cases.mjs';
import { shardOf } from './invoice-mutation-lib.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const N = 16;
function reports(change = () => {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mut-sum-'));
  const { at } = shardOf(CASES, N);
  for (let k = 1; k <= N; k++) {
    const mine = CASES.filter((c, i) => at.get(i) === k);
    const r = { shard: `${k}/${N}`, only: null, total: CASES.length, planned: mine.map(c => c[0]), baseline: {},
      cases: mine.map(c => ({ name: c[0], file: c[1], verdict: 'noticed', ms: 1000, failed: ['assertion: x'] })) };
    change(r, k);
    if (r.drop) continue;
    fs.writeFileSync(path.join(dir, `report-${k}.json`), JSON.stringify(r));
  }
  return dir;
}
const run = dir => { const r = spawnSync(process.execPath, [path.join(root, 'scripts/invoice-mutation-summary.mjs'), dir, String(N)], { encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: '' } }); fs.rmSync(dir, { recursive: true, force: true }); return r; };

test('the whole list, planned once, run and noticed: passes and says so', () => {
  const r = run(reports());
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`cases ${CASES.length} · planned ${CASES.length} · ran ${CASES.length} · noticed by an assertion ${CASES.length} · shards ${N}/${N}`));
});

test('anything that does not add up fails', () => {
  const cases = [
    ['a shard that wrote no report', (r, k) => { if (k === 3) r.drop = true; }, /reports: 15 of 16/],
    ['a shard run with a filter', (r, k) => { if (k === 2) r.only = 'B-3'; }, /ran with INVOICE_MUTATION_ONLY=B-3/],
    ['a shard made from another list', (r, k) => { if (k === 4) r.total = CASES.length - 1; }, /was made from/],
    ['a case in no shard', (r, k) => { if (k === 5) { r.planned.pop(); r.cases.pop(); } }, /case\(s\) in no shard/],
    ['a case in two shards', (r, k) => { if (k === 6) { r.planned.push(CASES[0][0]); } }, /case\(s\) in two shards/],
    ['a planned case without a result', (r, k) => { if (k === 7) r.cases.pop(); }, /planned case\(s\) without a result/],
    ['a case that only crashed', (r, k) => { if (k === 8) r.cases[0].verdict = 'crash_only'; }, /^crash_only: /m],
    ['a case nobody noticed', (r, k) => { if (k === 9) r.cases[0].verdict = 'not_noticed'; }, /^not_noticed: /m],
    ['a name not in the list (a renamed case)', (r, k) => { if (k === 10) { r.planned[0] += ' (old name)'; r.cases[0].name += ' (old name)'; } }, /not in the list/],
    // Codex 2026-12-09 (#272): the first of two results no longer decides — noticed then not noticed, and not noticed then noticed.
    ['a case noticed, then not noticed', (r, k) => { if (k === 11) r.cases.push({ ...r.cases[0], verdict: 'not_noticed' }); }, /more than one result/],
    ['a case not noticed, then noticed', (r, k) => { if (k === 12) r.cases.unshift({ ...r.cases[0], verdict: 'not_noticed' }); }, /more than one result/],
    ['a case reported by two shards', (r, k) => { if (k === 13) { const other = CASES.find(c => !r.planned.includes(c[0])); r.cases.push({ name: other[0], file: other[1], verdict: 'noticed', ms: 1, failed: ['assertion: x'] }); } }, /more than one result|no shard planned/],
  ];
  for (const [what, change, msg] of cases) {
    const r = run(reports(change));
    assert.equal(r.status, 1, what);
    assert.match(r.stderr, msg, what);
  }
});
