// Create the lab database from a private copy of the production objects (FIN_LAB_SCHEMA=/path/prod-schema.sql; "\i file" lines are read next to it).
// The copy is not in this public repository: export it read-only from production (README_JA.md) and keep it on your own machine.
// Safety (Codex pre-review 12/3, item 4):
//   - only a server on this machine (lab-guard.mjs: 127.0.0.1 / localhost / ::1)
//   - an existing "lab" database is dropped only when its marker fin_lab.marker matches the token file; otherwise this stops
//   - the new database gets the marker; every script that deletes rows checks it (lab-guard.mjs)
import pg from 'pg'; import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto';
import { CONN, TOKEN_FILE, assertLocal, assertLab } from './lab-guard.mjs';
const file = process.env.FIN_LAB_SCHEMA; if (!file) { console.error('FIN_LAB_SCHEMA=/path/to/prod-schema.sql'); process.exit(2); }
assertLocal(CONN);
if (!/^[a-z][a-z0-9_]*$/.test(CONN.database) || ['postgres', 'template0', 'template1'].includes(CONN.database)) throw new Error(`fin-lab: not a lab database name (${CONN.database})`);
const sql = fs.readFileSync(file, 'utf8').replace(/^\\i\s+(\S+)\s*$/mg, (_, f) => fs.readFileSync(path.join(path.dirname(file), f), 'utf8'));
const a = new pg.Client({ ...CONN, database: 'postgres' }); await a.connect();
const exists = (await a.query('select 1 from pg_database where datname = $1', [CONN.database])).rowCount > 0;
if (exists) {
  const old = new pg.Client(CONN); await old.connect();
  try { await assertLab(old); } finally { await old.end(); }   // throws before the drop when the marker is missing or different
  await a.query(`drop database ${CONN.database}`);
}
await a.query(`create database ${CONN.database}`); await a.end();
let token; try { token = fs.readFileSync(TOKEN_FILE, 'utf8').trim(); } catch {}
if (!/^fin-lab-[0-9a-f-]{36}$/.test(token || '')) { token = 'fin-lab-' + crypto.randomUUID(); fs.writeFileSync(TOKEN_FILE, token + '\n', { mode: 0o600 }); }
const c = new pg.Client(CONN); await c.connect();
await c.query('create schema fin_lab; create table fin_lab.marker (token text primary key, made_at timestamptz not null default now())');
await c.query('insert into fin_lab.marker (token) values ($1)', [token]);
await c.query(sql); await c.end();
console.log(`lab ready (${CONN.host}:${CONN.port}/${CONN.database}, marker ${TOKEN_FILE})`);
