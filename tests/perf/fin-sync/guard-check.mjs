// Checks the lab guard (Codex pre-review 12/3, item 4) against the local lab server. Needs the lab server only; no production.
// Makes a scratch database with a new name for this run (labguard_<random>) and one app_state row, runs the guarded scripts at it,
// and confirms the row is still there. Codex re-review 12/3, item 2: it never drops a database it did not create in this run —
// if the name is already taken it stops before doing anything, and at the end it drops only the database it made.
import pg from 'pg'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import crypto from 'node:crypto'; import { execFileSync } from 'node:child_process';
const base = { host: '127.0.0.1', port: Number(process.env.PGPORT || 55432), user: 'postgres' };
const NAME = 'labguard_' + crypto.randomBytes(6).toString('hex');
const a = new pg.Client({ ...base, database: 'postgres' }); await a.connect();
const dbs = async () => (await a.query('select datname from pg_database order by 1')).rows.map(r => r.datname).join(',');
const dbsBefore = await dbs();
if ((await a.query('select 1 from pg_database where datname = $1', [NAME])).rowCount) { await a.end(); throw new Error(`guard-check: ${NAME} already exists; stopped without touching it`); }
await a.query(`create database ${NAME}`);
let made = true;
const results = []; const ok = (name, pass, note = '') => { results.push({ name, pass, note }); console.log(pass ? 'OK ' : 'NG ', name, note); };
const x = new pg.Client({ ...base, database: NAME }); await x.connect();
try {
await x.query("create table public.app_state (key text primary key, value jsonb, updated_at timestamptz default now()); insert into public.app_state values ('keep', '{}'::jsonb, now())");
const run = (args, env) => { try { execFileSync('node', args, { env: { ...process.env, ...env }, stdio: 'pipe' }); return { code: 0, err: '' }; } catch (e) { return { code: e.status, err: String(e.stderr) }; } };
const left = async () => Number((await x.query('select count(*)::int n from public.app_state')).rows[0].n);
// 1) no marker in the database
let r = run(['gen-data.mjs', NAME], {});
ok('seed: database without the marker stops', r.code !== 0 && /no lab marker/.test(r.err) && await left() === 1, ((r.err.match(/Error: (fin-lab: [^\n]*)/) || [])[1] || ''));
r = run(['apply.mjs', '/dev/null'], { DB: NAME });
ok('apply: database without the marker stops', r.code !== 0 && /no lab marker/.test(r.err) && await left() === 1);
// 2) a marker with a different token
await x.query('create schema fin_lab; create table fin_lab.marker (token text primary key, made_at timestamptz default now())');
await x.query("insert into fin_lab.marker (token) values ('fin-lab-00000000-0000-0000-0000-000000000000')");
r = run(['gen-data.mjs', NAME], {});
ok('seed: a different marker stops', r.code !== 0 && /does not match/.test(r.err) && await left() === 1);
// 3) the token file is missing
const missing = path.join(os.tmpdir(), 'no-such-fin-lab-token');
r = run(['gen-data.mjs'], { FIN_LAB_TOKEN_FILE: missing });
ok('seed: no token file stops (even on the real lab)', r.code !== 0 && /no lab token/.test(r.err));
// 4) a non-local host
r = run(['gen-data.mjs'], { PGHOST: 'db.example.supabase.co' });
ok('seed: a non-local host stops before connecting', r.code !== 0 && /non-local/.test(r.err));
r = run(['setup-lab.mjs'], { PGHOST: 'db.example.supabase.co', FIN_LAB_SCHEMA: '/dev/null' });
ok('setup: a non-local host stops', r.code !== 0 && /non-local/.test(r.err));
// 5) setup-lab will not drop an existing database whose marker does not match
r = run(['setup-lab.mjs'], { DB: NAME, FIN_LAB_SCHEMA: '/dev/null' });
const still = (await a.query('select 1 from pg_database where datname = $1', [NAME])).rowCount === 1;
ok('setup: an existing database with a different marker is not dropped', r.code !== 0 && /does not match/.test(r.err) && still && await left() === 1);
// 6) setup-lab refuses postgres / template names
r = run(['setup-lab.mjs'], { DB: 'postgres', FIN_LAB_SCHEMA: '/dev/null' });
ok('setup: refuses the postgres database', r.code !== 0 && /not a lab database name/.test(r.err));
// 7) the real lab still passes
const lab = new pg.Client({ ...base, database: process.env.DB || 'lab' }); await lab.connect();
const { assertLab } = await import('./lab-guard.mjs');
ok('the marked lab passes', await assertLab(lab).then(() => true, () => false));
await lab.end();
} finally {
  await x.end().catch(() => {});
  if (made) await a.query(`drop database if exists ${NAME}`);   // only the database this run created
}
ok('every other database on the server is still there (only this run\'s scratch database was made and dropped)', (await dbs()) === dbsBefore, dbsBefore);
await a.end();
fs.mkdirSync('results', { recursive: true }); fs.writeFileSync('results/guard-check.json', JSON.stringify(results, null, 1));
process.exit(results.every(t => t.pass) ? 0 : 1);
