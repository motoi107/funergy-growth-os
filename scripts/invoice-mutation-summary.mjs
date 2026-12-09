#!/usr/bin/env node
// Puts the reports of the invoice mutation shards together (INVOICE_MUTATION_REPORT of tests/invoice-mutations.test.mjs) and checks
// them against the list of cases: every case was planned in exactly one shard, every planned case ran, and every case that ran was
// noticed by an assertion of its test. Prints the three counts and the cases that are not right; exits 1 if any.
//   node scripts/invoice-mutation-summary.mjs <dir with report-*.json> [expected number of shards]
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dir = process.argv[2];
const shards = Number(process.argv[3] || 0);
if (!dir) { console.error('usage: invoice-mutation-summary.mjs <dir> [shards]'); process.exit(2); }
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const { CASES } = await import(pathToFileURL(path.join(root, 'tests/invoice-mutation-cases.mjs')).href);

const files = fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).map(String).filter(f => /report-[\w-]+\.json$/.test(f)) : [];
const reports = files.map(f => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
const problems = [];
if (shards && reports.length !== shards) problems.push(`reports: ${reports.length} of ${shards} shards (a shard did not finish or did not write its report)`);
const planned = new Map(), ran = new Map();
for (const r of reports) {
  if (r.total !== CASES.length) problems.push(`shard ${r.shard} was made from ${r.total} cases, the list has ${CASES.length}`);
  if (r.only) problems.push(`shard ${r.shard} ran with INVOICE_MUTATION_ONLY=${r.only}: the whole list is required here`);
  for (const n of r.planned) planned.set(n, (planned.get(n) || 0) + 1);
  for (const c of r.cases) ran.set(c.name, [...(ran.get(c.name) || []), c]);
}
const names = CASES.map(c => c[0]);
const missingPlan = names.filter(n => !planned.has(n));
const twice = [...planned].filter(([, k]) => k > 1).map(([n]) => n);
const unknown = [...planned.keys()].filter(n => !names.includes(n));
const notRun = names.filter(n => planned.has(n) && !ran.has(n));
// Codex 2026-12-09 (#272): a case with two results (two reports, or one report twice) is never decided by the first of them.
const twiceRun = [...ran].filter(([, x]) => x.length > 1).map(([n, x]) => `${n} (${x.map(c => c.verdict).join(', ')})`);
const ranUnplanned = [...ran.keys()].filter(n => !planned.has(n));
const rows = [...ran.values()].map(x => x[0]);
const noticed = rows.filter(c => c.verdict === 'noticed');
const bad = rows.filter(c => c.verdict !== 'noticed');
if (missingPlan.length) problems.push(`${missingPlan.length} case(s) in no shard: ${missingPlan.slice(0, 10).join(' | ')}`);
if (twice.length) problems.push(`${twice.length} case(s) in two shards: ${twice.slice(0, 10).join(' | ')}`);
if (unknown.length) problems.push(`${unknown.length} planned name(s) not in the list: ${unknown.slice(0, 10).join(' | ')}`);
if (notRun.length) problems.push(`${notRun.length} planned case(s) without a result: ${notRun.slice(0, 10).join(' | ')}`);
if (twiceRun.length) problems.push(`${twiceRun.length} case(s) with more than one result: ${twiceRun.slice(0, 10).join(' | ')}`);
if (ranUnplanned.length) problems.push(`${ranUnplanned.length} result(s) for a case no shard planned: ${ranUnplanned.slice(0, 10).join(' | ')}`);
for (const c of bad) problems.push(`${c.verdict}: ${c.name}${c.error ? ' — ' + c.error : ''}${c.failed && c.failed.length ? '\n      ' + c.failed.slice(0, 3).join('\n      ') : ''}`);
const byVerdict = rows.reduce((a, c) => ({ ...a, [c.verdict]: (a[c.verdict] || 0) + 1 }), {});
const minutes = Math.round(rows.reduce((a, c) => a + (c.ms || 0), 0) / 60000);
console.log(`invoice mutations: cases ${CASES.length} · planned ${planned.size} · ran ${ran.size} · noticed by an assertion ${noticed.length} · shards ${reports.length}${shards ? '/' + shards : ''} · case run time ${minutes} min`);
console.log('verdicts: ' + JSON.stringify(byVerdict));
if (process.env.GITHUB_STEP_SUMMARY) {
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Invoice mutations\n\n| cases | planned | ran | noticed | shards |\n|---|---|---|---|---|\n| ${CASES.length} | ${planned.size} | ${ran.size} | ${noticed.length} | ${reports.length}${shards ? '/' + shards : ''} |\n\n`
    + (problems.length ? '```\n' + problems.join('\n') + '\n```\n' : 'Every case was planned once, ran, and was noticed by an assertion.\n'));
}
if (problems.length || noticed.length !== CASES.length) { console.error(problems.join('\n')); process.exit(1); }
