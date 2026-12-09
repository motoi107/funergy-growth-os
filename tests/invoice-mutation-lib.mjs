// Shared by tests/invoice-mutations.test.mjs (runs the cases) and tests/invoice-mutation-anchors.test.mjs (checks them in seconds).
// What counts as "the test noticed": the test file, run on a copy with the one protection removed, ends with at least one test that
// fails by an assertion (AssertionError / ERR_ASSERTION). A crash (a syntax error, a module that does not load, a TypeError, a time-out)
// is reported apart and is not counted as noticing.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const eolOf = s => (s.includes('\r\n') ? '\r\n' : '\n');
const toEol = (x, eol) => x.replace(/\r\n/g, '\n').replace(/\n/g, eol);

// Where `from` may be looked for: the whole file, or the block from `within` (found exactly once) to `until` after it.
export function scopeOf(file, s, opt = {}) {
  if (!opt.within) return { start: 0, end: s.length };
  const eol = eolOf(s), w = toEol(opt.within, eol);
  const n = s.split(w).length - 1;
  if (n !== 1) throw new Error(`within must occur once in ${file} (found ${n}): ${opt.within.slice(0, 80)}`);
  const start = s.indexOf(w);
  const until = toEol(opt.until || (file.endsWith('.sql') ? '\n$$;' : ''), eol);
  if (!until) throw new Error(`until is needed outside .sql files: ${file}`);
  const end = s.indexOf(until, start + w.length);
  if (end < 0) throw new Error(`until not found after within in ${file}: ${opt.until || '$$;'}`);
  return { start, end: end + until.length };
}

// Returns the new content, or throws when the anchor is not exactly once (in its scope) or the change would change nothing.
export function applyMutation(file, s, [from, to, opt = {}]) {
  if (typeof from !== 'string' || typeof to !== 'string' || !from) throw new Error(`bad mutation in ${file}`);
  const eol = eolOf(s), f = toEol(from, eol), t = toEol(to, eol);
  if (f === t) throw new Error(`the mutation changes nothing in ${file}: ${from.slice(0, 80)}`);
  const { start, end } = scopeOf(file, s, opt);
  const block = s.slice(start, end), n = block.split(f).length - 1;
  if (n !== 1) throw new Error(`mutation anchor must exist once in ${file}${opt.within ? ' within ' + opt.within.slice(0, 50) : ''} (found ${n}): ${from.slice(0, 80)}`);
  const out = s.slice(0, start) + block.replace(f, () => t) + s.slice(end);
  if (out === s) throw new Error(`the mutation changes nothing in ${file}: ${from.slice(0, 80)}`);
  return out;
}

// node --test --test-reporter=tap output → the failing tests (leaves) and how they failed.
export function parseTap(text) {
  const lines = text.split('\n'), failures = [];
  let total = null, pass = null, fail = null, cancelled = null, skipped = null, todo = null;
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)not ok \d+ - (.*)$/.exec(lines[i]);
    if (m) {
      const ind = m[1].length, y = {};
      for (let j = i + 1; j < lines.length; j++) {
        const l = lines[j];
        if (l.trim() === '...' && l.length - l.trimStart().length === ind + 2) break;
        const k = /^\s*(failureType|code|name|error):\s*(.*)$/.exec(l);
        if (k && l.length - l.trimStart().length === ind + 2 && !(k[1] in y)) y[k[1]] = k[2].replace(/^'(.*)'$/, '$1').replace(/^"(.*)"$/, '$1');
      }
      if (y.failureType !== 'subtestsFailed') {
        const assertion = y.code === 'ERR_ASSERTION' || y.name === 'AssertionError';
        failures.push({ test: m[2].replace(/\s+#\s*(SKIP|TODO).*$/, ''), kind: assertion ? 'assertion' : 'error', error: (y.name || '') + (y.error ? ': ' + y.error.slice(0, 160) : '') });
      }
    }
    const c = /^# (tests|pass|fail|cancelled|skipped|todo) (\d+)$/.exec(lines[i]);
    if (c) ({ tests: () => (total = +c[2]), pass: () => (pass = +c[2]), fail: () => (fail = +c[2]), cancelled: () => (cancelled = +c[2]), skipped: () => (skipped = +c[2]), todo: () => (todo = +c[2]) })[c[1]]();
  }
  return { total, pass, fail, cancelled, skipped, todo, failures };
}

// Copies FILES into a new temporary folder, applies the mutations, runs the one test file there, removes the folder.
export async function runCase({ root, files, mutations = [], testFile, env = {}, timeoutMs = 300000 }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inv-mut-'));
  const t0 = Date.now();
  try {
    for (const f of files) fs.cpSync(path.join(root, f), path.join(dir, f), { recursive: true });
    for (const [file, ...m] of mutations) {
      const p = path.join(dir, file);
      if (!fs.existsSync(p)) throw new Error(`the mutated file is not copied (add it to FILES): ${file}`);
      fs.writeFileSync(p, applyMutation(file, fs.readFileSync(p, 'utf8'), m));
    }
    if (!fs.existsSync(path.join(dir, testFile))) throw new Error(`the test file is not copied (add it to FILES): ${testFile}`);
    // NODE_TEST_CONTEXT would make the child report to this runner instead of setting its exit code.
    const { NODE_TEST_CONTEXT, ...rest } = process.env;
    const child = spawn(process.execPath, ['--test', '--test-reporter=tap', path.join(dir, testFile)], { env: { ...rest, ...env }, cwd: dir });
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { out += d; });
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    const [code, signal] = await new Promise(res => child.on('close', (c, s) => res([c, s])));
    clearTimeout(timer);
    const tap = parseTap(out);
    return { status: code, signal, ms: Date.now() - t0, ...tap, tail: out.slice(-1500) };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// How long one run of each test file takes (seconds, measured 2026-12-08 on 2 CPUs): used only to share the cases out evenly.
export const COST = { 'tests/invoice-intake.test.mjs': 81, 'tests/invoice-qb-gmail.test.mjs': 43, 'tests/invoice-purchase-summary.test.mjs': 22,
  'tests/invoice-vendor-register.test.mjs': 15 };
const cost = f => COST[f] || 8;

// Case i of n shards (1-based), longest first onto the lightest shard; the same answer on every machine (by the order of CASES).
export function shardOf(cases, n) {
  const load = Array(n).fill(0), at = new Map();
  const order = cases.map((c, i) => [i, cost(c[1])]).sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  for (const [i, w] of order) { let k = 0; for (let j = 1; j < n; j++) if (load[j] < load[k]) k = j; load[k] += w; at.set(i, k + 1); }
  return { at, load };
}

// Runs async jobs with at most `limit` at once, keeping the order of the answers.
export async function pool(items, limit, fn) {
  const out = new Array(items.length); let next = 0;
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}
