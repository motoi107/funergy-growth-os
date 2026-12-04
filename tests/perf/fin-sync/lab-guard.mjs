// The lab database only (Codex pre-review 12/3, item 4): every script that deletes or rewrites rows checks this first.
//   - the server is on this machine (127.0.0.1 / localhost / ::1)
//   - the database has the lab marker table fin_lab.marker, and its token equals the token that setup-lab.mjs wrote to the token file
// Anything else stops BEFORE a delete. The token file is outside the repository (default ~/.fin-lab-token, or FIN_LAB_TOKEN_FILE).
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
export const TOKEN_FILE = process.env.FIN_LAB_TOKEN_FILE || path.join(os.homedir(), '.fin-lab-token');
const LOCAL = new Set(['127.0.0.1', 'localhost', '::1']);
export const CONN = { host: process.env.PGHOST || '127.0.0.1', port: Number(process.env.PGPORT || 55432), user: 'postgres', database: process.env.DB || 'lab' };
export function assertLocal(conn = CONN) {
  if (!LOCAL.has(String(conn.host))) throw new Error(`fin-lab: refusing a non-local database host (${conn.host})`);
}
export function readToken() {
  try { const t = fs.readFileSync(TOKEN_FILE, 'utf8').trim(); if (/^fin-lab-[0-9a-f-]{36}$/.test(t)) return t; } catch {}
  throw new Error(`fin-lab: no lab token (${TOKEN_FILE}). Create the lab with setup-lab.mjs first.`);
}
export async function assertLab(client, conn = CONN) {
  assertLocal(conn);
  const want = readToken();
  const r = await client.query("select to_regclass('fin_lab.marker') is not null as has").catch(() => ({ rows: [{ has: false }] }));
  if (!r.rows[0].has) throw new Error('fin-lab: this database has no lab marker (fin_lab.marker). Stopped before changing anything.');
  const t = (await client.query('select token from fin_lab.marker')).rows.map(x => x.token);
  if (t.length !== 1 || t[0] !== want) throw new Error('fin-lab: the lab marker does not match the token file. Stopped before changing anything.');
  return true;
}
// Every lab script imports this file, so a non-local host stops here, before any connection is made.
assertLocal(CONN);
