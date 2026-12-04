// Full pull of app_state the way the app does it today (one request, limit 1000) vs keyset pages, idle and while 4 devices sync.
import pg from 'pg';
import { seedLab } from './gen-data.mjs';
import { syncOnce } from './bench.mjs';
const CONN = { host: '127.0.0.1', port: 55432, user: 'postgres', database: 'lab' };
const now = () => Number(process.hrtime.bigint() / 1000n) / 1000;
const FILTER = "key not like 'invoice\\_purchase\\_%' and key not like 'lunch\\_photo\\_%'";
async function asAnon(c, sql, args) {
  await c.query('begin'); await c.query('set local role anon'); await c.query(`set local statement_timeout = '3s'`);
  try { const r = await c.query(sql, args); await c.query('commit'); return r; } catch (e) { await c.query('rollback'); throw e; }
}
// PostgREST builds json in the database: select coalesce(json_agg(t), '[]')::text from (...) t
async function fullOne(c) {
  const t0 = now();
  try { const r = await asAnon(c, `select coalesce(json_agg(t), '[]')::text as body from (select key, value, updated_at from public.app_state where ${FILTER} order by key limit 1000 offset 0) t`);
    return { ok: true, ms: now() - t0, bytes: r.rows[0].body.length, pages: 1 }; }
  catch (e) { return { ok: false, ms: now() - t0, code: e.code }; }
}
async function fullPaged(c, page) {
  const t0 = now(); let last = '', bytes = 0, pages = 0, worst = 0;
  try {
    for (;;) {
      const p0 = now();
      const r = await asAnon(c, `select coalesce(json_agg(t), '[]')::text as body, count(*)::int n, max(key) last from (select key, value, updated_at from public.app_state where ${FILTER} and key > $1 order by key limit ${page}) t`, [last]);
      pages++; worst = Math.max(worst, now() - p0); bytes += r.rows[0].body.length;
      if (r.rows[0].n < page) break; last = r.rows[0].last;
    }
    return { ok: true, ms: now() - t0, bytes, pages, worst_page_ms: +worst.toFixed(0) };
  } catch (e) { return { ok: false, ms: now() - t0, code: e.code, pages }; }
}
const st = a => { const s = a.filter(x => x.ok).map(x => x.ms).sort((x, y) => x - y); return { n: a.length, ok: s.length, p50: s.length ? +s[Math.floor(s.length / 2)].toFixed(0) : null, max: s.length ? +s[s.length - 1].toFixed(0) : null, fail: a.length - s.length, worst_page_ms: Math.max(0, ...a.map(x => x.worst_page_ms || 0)) }; };
const admin = new pg.Client(CONN); await admin.connect(); await seedLab(admin); await admin.query('vacuum analyze public.app_state');
const cs = []; for (let i = 0; i < 12; i++) { const c = new pg.Client(CONN); await c.connect(); cs.push(c); }
const out = { label: process.argv[2] || 'before' };
const idleOne = [], idlePaged = [];
for (let i = 0; i < 5; i++) { idleOne.push(await fullOne(cs[0])); idlePaged.push(await fullPaged(cs[0], Number(process.env.PAGE || 100))); }
out.idle = { one: st(idleOne), paged: st(idlePaged), bytes: idleOne[0].bytes };
// under load: 4 devices syncing continuously while one device does full pulls
let stop = false; const syncs = [];
const loaders = [0, 1, 2, 3].map(async i => { while (!stop) syncs.push(await syncOnce(cs[3 + i * 2], cs[4 + i * 2])); });
const loadOne = [], loadPaged = [];
for (let i = 0; i < 5; i++) { loadOne.push(await fullOne(cs[0])); loadPaged.push(await fullPaged(cs[1], Number(process.env.PAGE || 100))); }
stop = true; await Promise.all(loaders);
out.load = { one: st(loadOne), paged: st(loadPaged), syncs: syncs.length, sync_fail: syncs.filter(x => !x.ok).length };
console.log(JSON.stringify(out));
for (const c of cs) await c.end(); await admin.end();
