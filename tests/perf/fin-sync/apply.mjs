// Run SQL files on the lab database only. The migration, rollback and cleanup carry their own begin/commit; other files are wrapped in one.
import pg from 'pg'; import fs from 'node:fs';
import { CONN, assertLab } from './lab-guard.mjs';
const c = new pg.Client(CONN); await c.connect();
await assertLab(c);   // only the lab database
for (const f of process.argv.slice(2)) {
  const sql = fs.readFileSync(f, 'utf8'); const own = /^\s*begin\s*;\s*$/im.test(sql) && /^\s*commit\s*;\s*$/im.test(sql);
  const t = Date.now();
  try { if (own) await c.query(sql); else { await c.query('begin'); await c.query(sql); await c.query('commit'); } }
  catch (e) { try { await c.query('rollback'); } catch {} console.error('failed', f, e.message); process.exitCode = 1; break; }
  console.log('applied', f, Date.now() - t, 'ms');
}
await c.end();
