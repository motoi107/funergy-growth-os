// Run a SQL file inside an open transaction (not committed) and see what other sessions can still do meanwhile.
// node lockprobe.mjs <file.sql> [label]   — the transaction is rolled back at the end (probe only)
import pg from 'pg'; import fs from 'node:fs';
import { CONN, assertLab } from './lab-guard.mjs';
import { probeSql, probeKey, checkWrite } from './write-probe.mjs';
const file = process.argv[2], label = process.argv[3] || file;
const sql = fs.readFileSync(file, 'utf8').replace(/^\s*(begin|commit)\s*;\s*$/gim, '');
const a = new pg.Client(CONN), b = new pg.Client(CONN); await a.connect(); await b.connect();
await assertLab(a);   // only the lab database
// Even a zero-row UPDATE can wait on a table lock; validate the fixture before a holds it.
checkWrite(await b.query('select key from public.app_state where key = $1', [probeKey]));
const t0 = Date.now();
await a.query('begin'); await a.query(sql);
const ms = Date.now() - t0;
const locks = (await a.query(`select c.relname, l.mode from pg_locks l join pg_class c on c.oid = l.relation
  where l.pid = pg_backend_pid() and c.relname in ('app_state','digest') order by 1, 2`)).rows.map(r => r.relname + ':' + r.mode);
async function probe(name, q, check) {
  try { await b.query('begin'); await b.query("set local lock_timeout = '300ms'"); await b.query('set local role anon');
    const result = await b.query(q); if (check) check(result);
    await b.query('rollback'); return [name, 'ok']; }
  catch (e) { try { await b.query('rollback'); } catch {}
    if (e.code === '55P03') return [name, 'BLOCKED'];
    process.exitCode = 1; return [name, 'error: ' + (e.code || e.message)]; }
}
const res = [
  await probe('read app_state', 'select count(*) from public.app_state'),
  await probe('read one row', "select value from public.app_state where key = 'daily_actuals_F01'"),
  await probe('list (app_state_index)', "select count(*) from public.app_state_index(array['invoice_purchase_','lunch_photo_'])"),
  await probe('write app_state', probeSql, checkWrite),
];
await a.query('rollback');
console.log(JSON.stringify({ label, ran_ms: ms, held_locks: locks, others: Object.fromEntries(res) }));
await a.end(); await b.end();
