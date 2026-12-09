// Runs in seconds on every pull request: every case of tests/invoice-mutations.test.mjs still points at code that exists exactly once,
// changes it, and copies what it needs. Before this check (2026-12-08) 29 cases pointed at code that had moved (an index.html saved
// with other line ends on 2026-10-29, functions that were rewritten), and nothing failed because the whole suite was not run.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FILES, CASES, E2E, UNIT, AD } from './invoice-mutation-cases.mjs';
import { applyMutation, shardOf } from './invoice-mutation-lib.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const copied = f => FILES.some(x => f === x || f.startsWith(x + '/'));
const read = new Map();
const src = f => { if (!read.has(f)) read.set(f, fs.readFileSync(path.join(root, f), 'utf8')); return read.get(f); };

test('every mutation anchor is in the code exactly once and changes it; every file it needs is copied', () => {
  const bad = [];
  const names = new Set();
  for (const [name, file, muts, opt] of CASES) {
    if (names.has(name)) bad.push(`two cases are called "${name}"`);
    names.add(name);
    if (!fs.existsSync(path.join(root, file))) bad.push(`${name}: the test file does not exist: ${file}`);
    if (!copied(file)) bad.push(`${name}: the test file is not in FILES: ${file}`);
    if (!Array.isArray(muts) || !muts.length) bad.push(`${name}: no mutation`);
    if (opt !== undefined && !(opt && opt.expect instanceof RegExp)) bad.push(`${name}: the 4th element must be { expect: RegExp }`);
    // several mutations of one case may touch the same file: apply them in order, as the run does
    const now = new Map();
    for (const [f, ...m] of muts || []) {
      if (!copied(f)) { bad.push(`${name}: the mutated file is not in FILES: ${f}`); continue; }
      try { now.set(f, applyMutation(f, now.has(f) ? now.get(f) : src(f), m)); }
      catch (e) { bad.push(`${name}: ${e.message}`); }
    }
  }
  for (const f of [E2E, UNIT, AD]) if (!copied(f)) bad.push(`the base test file is not in FILES: ${f}`);
  assert.deepEqual(bad, [], bad.length + ' problem(s):\n' + bad.join('\n'));
});

test('every file the suite copies exists, and the tests it runs read nothing from the repository that is not copied', () => {
  const missing = FILES.filter(f => !fs.existsSync(path.join(root, f)));
  assert.deepEqual(missing, []);
  // Paths a test file names relative to itself ('../x', new URL('../x', import.meta.url)). Computed paths are not seen here; the
  // shards still run every used test file unchanged on the copy first, which fails on anything else that is missing.
  const used = [...new Set([E2E, UNIT, AD, ...CASES.map(c => c[1])])];
  const problems = [];
  for (const t of used) {
    const s = src(t);
    for (const m of s.matchAll(/['"`]\.\.\/((?:[\w.@-]+\/)*[\w.@-]+\.(?:sql|mjs|js|html|json|ts))['"`]/g)) {
      const f = m[1];
      if (f.startsWith('tests/runtime/')) continue;
      if (fs.existsSync(path.join(root, f)) && !copied(f)) problems.push(`${t} reads ${f}, which is not in FILES`);
    }
  }
  assert.deepEqual(problems, [], problems.join('\n'));
});

test('the shards share every case out exactly once and none is empty', () => {
  for (const n of [1, 8, 16]) {
    const { at, load } = shardOf(CASES, n);
    assert.equal(at.size, CASES.length);
    for (let k = 1; k <= n; k++) assert.ok([...at.values()].includes(k), `shard ${k}/${n} has no case`);
    assert.ok(Math.max(...load) - Math.min(...load) <= 81, `shards ${n}: uneven ${load}`);
  }
});
