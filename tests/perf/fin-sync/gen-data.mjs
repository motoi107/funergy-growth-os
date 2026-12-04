// Synthetic app_state with the production size profile of 2026-12-03 (958 rows, ~28 MB as text, ~5.9 MB stored).
// No real data: every value is generated from a fixed seed.
import pg from 'pg';
import { assertLab, CONN as LAB_CONN } from './lab-guard.mjs';
const STORES = ['F01','F02','F03','F03-G','F04-A','F04-K','F04-P','F05','F06'];
const DA_BYTES = { F01:228617, F02:246709, F03:155206, 'F03-G':154884, 'F04-A':246243, 'F04-K':241693, 'F04-P':230739, F05:233088, F06:72722 };
const BUD_BYTES = { F01:20166, F02:18290, F03:5503, 'F03-G':4318, 'F04-A':14533, 'F04-K':31646, 'F04-P':20663, F05:14400, F06:13225, F07:107 };
const TEXT_FACTOR = 0.74;   // jsonb::text adds spaces: JSON.stringify sizes x 0.74 ~ the production text sizes
let seed = 1234567;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
const ri = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const word = () => ['ランチ','ディナー','団体','予約','雨','晴れ','イベント','清掃','仕込み','note','memo','check','sales','staff'][ri(0, 13)];
function day(d) {
  return { sales: { lunch: ri(300, 4000) + rnd(), dinner: ri(800, 9000) + rnd(), to: ri(0, 900) }, guests: { lunch: ri(10, 120), dinner: ri(20, 220) },
    labor: { hours: ri(20, 140) + rnd(), cost: ri(400, 3600) }, weather: { hi: ri(70, 90), lo: ri(60, 75), w: word() },
    toast: { checks: ri(20, 260), voids: ri(0, 6), tips: ri(50, 900), at: d + 'T23:5' + ri(0, 9) + ':00Z' },
    memo: Array.from({ length: ri(0, 6) }, word).join(' '), by: 'emp' + ri(1, 80), at: d + 'T0' + ri(1, 9) + ':1' + ri(0, 9) + ':00Z' };
}
function dailyActuals(target) {
  target *= 0.86; const o = {}; let t = Date.UTC(2025, 0, 1); let size = 2;
  while (size < target) { const d = new Date(t).toISOString().slice(0, 10); const v = day(d); o[d] = v; size += JSON.stringify(v).length + d.length + 4; t += 86400000; }
  return o;
}
function budget(store, target) {
  target *= TEXT_FACTOR; const months = {}; let m = 0; let size = 60;
  while (size < target) { const ym = (2025 + Math.floor(m / 12)) + '-' + String(1 + (m % 12)).padStart(2, '0');
    const v = { sales: ri(80000, 260000), guests: ri(2000, 9000), dow: Array.from({ length: 7 }, () => ({ l: ri(0, 80), d: ri(10, 200), avg: ri(15, 60) })), note: word() };
    months[ym] = v; size += JSON.stringify(v).length + 12; m++; if (m > 200) break; }
  return [{ storeId: store, months, _ts: Date.now() }];
}
function arrayOf(target, mk) { target *= TEXT_FACTOR; const a = []; let size = 2; let i = 0; while (size < target) { const v = mk(i++); a.push(v); size += JSON.stringify(v).length + 1; } return a; }
const invoice = i => ({ id: 'inv-' + i + '-' + ri(1000, 9999), vendor: 'vendor' + ri(1, 40), date: '2026-' + String(ri(1, 12)).padStart(2, '0') + '-' + String(ri(1, 28)).padStart(2, '0'),
  lines: Array.from({ length: ri(2, 9) }, () => ({ code: 'c' + ri(1, 900), qty: ri(1, 40), price: ri(1, 400) + rnd(), name: word() + ' ' + word() })), total: ri(20, 4000) + rnd(), status: word(), file: 'drive-' + ri(1e5, 9e5) });
const task = i => ({ id: 't' + i, title: word() + ' ' + word() + ' ' + word(), store: STORES[ri(0, 8)], due: '2026-12-' + String(ri(1, 28)).padStart(2, '0'), done: rnd() > .5, by: 'emp' + ri(1, 80), notes: Array.from({ length: ri(0, 4) }, word).join(' ') });
const misc = i => ({ id: 'm' + i, k: word(), v: ri(0, 1e6), s: word() + ' ' + word(), at: '2026-11-' + String(ri(1, 30)).padStart(2, '0') });

export async function seedLab(client, { scale = 1 } = {}) {
  await assertLab(client);   // only the lab database (stops before the delete below)
  seed = 1234567;
  const rows = [];
  for (const s of STORES) rows.push(['daily_actuals_' + s, dailyActuals(DA_BYTES[s] * scale)]);
  for (const s of Object.keys(BUD_BYTES)) rows.push(['spl_budgets_v2_' + s, BUD_BYTES[s] < 200 ? [{ storeId: s, months: {} }] : budget(s, BUD_BYTES[s])]);
  rows.push(['ec_log', arrayOf(4194824, misc)]);
  rows.push(['tasks_all', arrayOf(3088199, task)]);
  rows.push(['m_ingredients_all', arrayOf(1912804, i => ({ code: 'c' + i, name: word() + ' ' + word(), unit: word(), price: ri(1, 400) + rnd(), vendor: 'vendor' + ri(1, 40), cat: word() }))]);
  [1370596, 963331, 864809, 850603, 823051, 747982].forEach((b, j) => rows.push(['spl_invoices_' + STORES[j], arrayOf(b, invoice)]));
  rows.push(['ec_' + 'misc', arrayOf(887907, misc)]);
  rows.push(['invoice_purchase_2026_11', arrayOf(603221, invoice)]);
  [587874, 545674, 531145, 527149].forEach((b, j) => rows.push(['spl_tasks_all_' + STORES[j], arrayOf(b, task)]));
  for (let j = 0; j < 19; j++) rows.push(['mid_large_' + j, arrayOf(110000 + ri(0, 140000), misc)]);
  rows.push(['notifications', arrayOf(60000, misc)]);
  rows.push(['lala_tasks', arrayOf(40000, task)]);
  let i = 0;
  while (rows.length < 958) { const target = Math.max(80, Math.round(Math.exp(7.6 + rnd() * 2.2))); rows.push(['k_' + (i++) + '_' + word(), arrayOf(target, misc)]); }
  await client.query('begin');
  await client.query("set local session_replication_role = replica");   // seed without the triggers (the lab state is the starting point)
  await client.query('delete from public.app_state');
  for (const [k, v] of rows) await client.query('insert into public.app_state(key,value,updated_at) values ($1,$2::jsonb,clock_timestamp())', [k, JSON.stringify(v)]);
  await client.query('commit');
  // after the 2026-12-03 migration: the seed bypassed the triggers, so rebuild the digest the way the migration does
  if ((await client.query("select to_regclass('app_state_private.digest') is not null as on")).rows[0].on) {
    await client.query('delete from app_state_private.digest');
    await client.query('insert into app_state_private.digest (key, at, h, n) select key, updated_at, md5(value::text), octet_length(value::text) from public.app_state');
    await client.query('vacuum analyze app_state_private.digest');
  }
  const r = await client.query("select count(*)::int n, sum(octet_length(value::text))::bigint text_bytes, sum(pg_column_size(value))::bigint stored from public.app_state");
  return r.rows[0];
}
if (import.meta.url === 'file://' + process.argv[1]) {
  const c = new pg.Client({ ...LAB_CONN, database: process.argv[2] || LAB_CONN.database });
  await c.connect(); console.log(await seedLab(c)); await c.end();
}
