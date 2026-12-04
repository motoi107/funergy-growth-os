// Lab benchmark: financial saves and shared-data sync against the lab copy of the production schema (synthetic data only).
// node bench.mjs <scenario> [label]   scenario: fin | sync | both | same | stress | all
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { seedLab } from './gen-data.mjs';
import { CONN, assertLab } from './lab-guard.mjs';
const STORES = ['F01','F02','F03','F03-G','F04-A','F04-K','F04-P','F05','F06'];
const SECURE_CALLS = Number(process.env.SECURE_CALLS || 2);   // secure-state: 2 index calls per pull today (the second returns 0 rows)
const sleep = ms => new Promise(r => setTimeout(r, ms));
const canon = v => Array.isArray(v) ? '[' + v.map(canon).join(',') + ']' : v && typeof v === 'object' ? '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}' : JSON.stringify(v);
export const same = (a, b) => canon(a) === canon(b);
const now = () => Number(process.hrtime.bigint() / 1000n) / 1000;

async function withRole(c, role, timeout, fn) {
  await c.query('begin');
  try {
    await c.query(`set local role ${role}`);
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ role })]);
    await c.query(`set local statement_timeout = '${timeout}'`);
    const out = await fn();
    await c.query('commit');
    return out;
  } catch (e) { try { await c.query('rollback'); } catch {} throw e; }
}
// Read the current rows the way the app does before a save (anon, select key,value,updated_at).
async function readFin(c, keys) {
  const r = await withRole(c, 'anon', '3s', () => c.query("select key, value::text as v, to_json(updated_at)#>>'{}' as at from public.app_state where key = any($1)", [keys]));
  return Object.fromEntries(r.rows.map(x => [x.key, { value: JSON.parse(x.v), updated_at: x.at }]));
}
function modify(key, value, tag) {
  const v = structuredClone(value);
  if (key.startsWith('daily_actuals_')) { const days = Object.keys(v).sort(); const d = days[days.length - 1]; v[d] = { ...v[d], memo: 'bench ' + tag, sales: { ...v[d].sales, lunch: (v[d].sales.lunch || 0) + 1 } }; }
  else { v[0] = { ...v[0], _ts: Date.now(), note: 'bench ' + tag }; }
  return v;
}
// One save = what the web guard sends: full expected rows + full new rows (PostgREST turns the JSON body into jsonb arguments).
export async function finSave(c, store, action = 'daily-actual.save', opts = {}) {
  const keys = action === 'daily-actual.save' ? ['daily_actuals_' + store, 'spl_budgets_v2_' + store] : action === 'daily-memo.save' ? ['daily_actuals_' + store] : ['spl_budgets_v2_' + store];
  const cur = opts.expected || await readFin(c, keys);
  const expected = {}, writes = {};
  for (const k of keys) { expected[k] = cur[k] ? { value: cur[k].value, updated_at: cur[k].updated_at } : null; writes[k] = modify(k, cur[k].value, opts.tag || randomUUID().slice(0, 8)); }
  const id = opts.requestId || randomUUID();
  const body = JSON.stringify({ p_request_id: id, p_action: action, p_store: store, p_expected: expected, p_writes: writes });
  const t0 = now();
  try {
    const r = await withRole(c, 'anon', opts.timeout || '3s', () => c.query(
      "select public.financial_web_commit(b.p_request_id, b.p_action, b.p_store, b.p_expected, b.p_writes) as ack from json_to_record($1::json) as b(p_request_id uuid, p_action text, p_store text, p_expected jsonb, p_writes jsonb)", [body]));
    return { ok: true, ms: now() - t0, ack: r.rows[0].ack, id, bytes: body.length, expected, writes };
  } catch (e) { return { ok: false, ms: now() - t0, code: e.code, msg: e.message, id, bytes: body.length, expected, writes }; }
}
export async function receipt(c, id) {
  return withRole(c, 'anon', '3s', () => c.query('select public.financial_web_receipt($1::uuid) as r', [id])).then(r => r.rows[0].r);
}
async function indexCall(c, role, skip, offset = 0) {
  const t0 = now();
  try {
    const r = await withRole(c, role, role === 'anon' ? '3s' : '8s', () => c.query('select * from public.app_state_index($1::text[]) order by key limit 1000 offset $2', [skip, offset]));
    return { ok: true, ms: now() - t0, n: r.rowCount };
  } catch (e) { return { ok: false, ms: now() - t0, code: e.code }; }
}
// One device sync, in the app's order (index.html _kvPullRows, v1251). Codex pre-review 12/3, item 2.
//   1. secure-state's pull starts first and runs alongside (the function's index: pages until an empty page = 2 calls today; service_role,
//      which in production has no timeout of its own and runs under the authenticator's 8 s)
//   2. the app's index (rpc/app_state_index, pages of 1000)
//   3. if the index failed: the key,updated_at list (supaFetchAll) → not exact
//   4. wait for secure-state
//   5. exact → only the changed rows (here the 9 daily_actuals rows, _kvFetchKeys)
//      not exact, or that fetch failed → the whole app_state again (supaFetchAll: key,value,updated_at, order key, pages of 1000)
// Counted separately: the index failed / the fallback full pull worked / the sync ended with no rows (the only case where the app has nothing to apply) /
// secure-state failed (the app still applies the rows it got and reports this on its own).
const SKIP = ['invoice_purchase_', 'lunch_photo_'];
const NOT_SKIP = "key not like 'invoice\\_purchase\\_%' and key not like 'lunch\\_photo\\_%'";
async function timed(c, role, sql, args = []) {
  const t = now();
  try { const r = await withRole(c, role, role === 'anon' ? '3s' : '8s', () => c.query(sql, args)); return { ok: true, ms: now() - t, n: r.rowCount }; }
  catch (e) { return { ok: false, ms: now() - t, code: e.code }; }
}
export async function syncOnce(c1, c2) {
  const t0 = now();
  const sec = (async () => { const out = []; let off = 0; for (let i = 0; i < SECURE_CALLS; i++) { const r = await indexCall(c2, 'service_role', [...SKIP, 'spl_lss_history_'], off); out.push(r); if (!r.ok || r.n < 1000 && SECURE_CALLS === 1) break; off += r.n || 0; } return out; })();
  const index = await indexCall(c1, 'anon', SKIP);
  const keys = index.ok ? null : await timed(c1, 'anon', `select coalesce(json_agg(t), '[]')::text from (select key, updated_at from public.app_state where ${NOT_SKIP} order by key limit 1000) t`);
  const secure = await sec;
  const fetch = index.ok ? await timed(c1, 'anon', "select coalesce(json_agg(t), '[]')::text from (select key, value, updated_at from public.app_state where key = any($1)) t", [STORES.map(s => 'daily_actuals_' + s)]) : null;
  const full = (!index.ok || !fetch.ok) ? await timed(c1, 'anon', `select coalesce(json_agg(t), '[]')::text from (select key, value, updated_at from public.app_state where ${NOT_SKIP} order by key limit 1000) t`) : null;
  const rows_ok = !!((fetch && fetch.ok) || (full && full.ok));
  const secure_ok = secure.every(x => x.ok);
  return { ms: now() - t0, index, keys, secure, fetch, full, rows_ok, secure_ok, ok: rows_ok && secure_ok };
}
const pct = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return +s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + .5))].toFixed(0); };
const stat = a => ({ n: a.length, p50: pct(a, .5), p90: pct(a, .9), max: a.length ? +Math.max(...a).toFixed(0) : null });

async function clients(n) { const out = []; for (let i = 0; i < n; i++) { const c = new pg.Client(CONN); await c.connect(); out.push(c); } return out; }
// Statistics without resetting anything (Codex re-review 12/3, item 2): take a snapshot of this database's counters before a scenario
// and report the difference after it. Other databases on the same server are never touched.
async function snapStats(c) {
  const st = await c.query(`select userid::text || ':' || queryid::text || ':' || toplevel::text as k, calls::float8 as calls, total_exec_time::float8 as t,
    left(regexp_replace(query, '\\s+', ' ', 'g'), 110) as q, toplevel
    from pg_stat_statements where dbid = (select oid from pg_database where datname = current_database())`);
  const fn = await c.query(`select funcid::text as k, schemaname||'.'||funcname as f, calls::float8 as calls, total_time::float8 as t, self_time::float8 as s from pg_stat_user_functions`);
  return { st: new Map(st.rows.map(r => [r.k, r])), fn: new Map(fn.rows.map(r => [r.k, r])) };
}
async function breakdown(c, before, limit = 14) {
  // pg_stat_statements counts at once; pg_stat_user_functions is sent by each connection when it has been idle (up to 10 s in PostgreSQL 15+).
  // Wait so that every connection of the scenario has sent its counts, and the next scenario's "before" starts clean.
  await sleep(11000);
  const after = await snapStats(c);
  const st = [...after.st.values()].map(r => { const b = before.st.get(r.k); return { calls: r.calls - (b ? b.calls : 0), t: r.t - (b ? b.t : 0), toplevel: r.toplevel, q: r.q }; })
    .filter(r => r.calls > 0 && !/pg_stat|pg_database/i.test(r.q) && !/^set /i.test(r.q) && !['begin', 'commit', 'rollback'].includes(r.q.trim().toLowerCase()))
    .sort((a, b) => b.t - a.t).slice(0, limit)
    .map(r => ({ calls: String(r.calls), total_ms: Math.round(r.t), mean_ms: +(r.t / r.calls).toFixed(1), toplevel: r.toplevel, q: r.q }));
  const fn = [...after.fn.values()].map(r => { const b = before.fn.get(r.k); return { f: r.f, calls: r.calls - (b ? b.calls : 0), total_ms: Math.round(r.t - (b ? b.t : 0)), self_ms: Math.round(r.s - (b ? b.s : 0)) }; })
    .filter(r => r.calls > 0).sort((a, b) => b.self_ms - a.self_ms).slice(0, 12).map(r => ({ ...r, calls: String(r.calls) }));
  return { statements: st, functions: fn, counted: 'difference of this database only (no reset)' };
}

// ① financial saves only: 3 devices, each saving stores in turn. Their store lists overlap (device 0: F01..F05, 1: F03-G.., 2: F04-P..),
// so two devices can save the same store at the same time; the later one gets 40001 (the version check working, not a timeout).
async function scenFin(cs, rounds = 8) {
  const res = [];
  await Promise.all(cs.slice(0, 3).map(async (c, i) => { for (let r = 0; r < rounds; r++) { const store = STORES[(i * 3 + r) % STORES.length]; res.push(await finSave(c, store)); } }));
  return res;
}
// ② sync only: 4 devices, each syncing repeatedly
async function scenSync(cs, rounds = 6) {
  const res = [];
  await Promise.all([0, 1, 2, 3].map(async i => { for (let r = 0; r < rounds; r++) { res.push(await syncOnce(cs[3 + i * 2], cs[4 + i * 2])); await sleep(50); } }));
  return res;
}
async function report(label, fin, sync, extra = {}) {
  const out = { label };
  if (fin) { const ok = fin.filter(x => x.ok); out.fin = { ...stat(ok.map(x => x.ms)), fail: fin.length - ok.length, codes: [...new Set(fin.filter(x => !x.ok).map(x => x.code))] }; }
  if (sync) {
    const done = sync.filter(x => x.rows_ok), idxFail = sync.filter(x => !x.index.ok), fb = sync.filter(x => x.full);
    out.sync = {
      n: sync.length,
      index_fail: idxFail.length,                                    // 一覧失敗（アプリの一覧）
      keys_list: { n: sync.filter(x => x.keys).length, fail: sync.filter(x => x.keys && !x.keys.ok).length },
      fallback_full: { n: fb.length, ok: fb.filter(x => x.full.ok).length, fail: fb.filter(x => !x.full.ok).length },   // 代替取得（全部の取り込み）
      final_fail: sync.length - done.length,                          // 最終的な同期失敗（取り込む行が無い）
      secure_fail: sync.filter(x => !x.secure_ok).length,             // secure-state の失敗（行は取り込む・別に知らせる）
      all_ok: sync.filter(x => x.ok).length,
      ms_done: stat(done.map(x => x.ms)),                             // 行を取れた同期の時間（全部の取り込みを含む）
      ms_exact: stat(done.filter(x => x.index.ok && x.fetch && x.fetch.ok).map(x => x.ms)),
      ms_fallback: stat(done.filter(x => x.full && x.full.ok).map(x => x.ms)),
      index_anon: stat(sync.filter(x => x.index.ok).map(x => x.index.ms)),
      index_secure: stat(sync.flatMap(x => x.secure).filter(x => x.ok).map(x => x.ms)),
      full_ms: stat(fb.filter(x => x.full.ok).map(x => x.full.ms)),
      codes: [...new Set(sync.flatMap(x => [x.index, x.keys, ...x.secure, x.fetch, x.full]).filter(x => x && !x.ok).map(x => x.code))],
    };
  }
  Object.assign(out, extra);
  return out;
}

export async function run(scen, label) {
  const admin = new pg.Client(CONN); await admin.connect();
  await seedLab(admin);
  await admin.query('vacuum analyze public.app_state');
  const cs = await clients(12);
  const results = {};
  const doFin = async () => { const b0 = await snapStats(admin); const f = await scenFin(cs); results.fin = await report(label + ' ①財務保存だけ', f, null, { breakdown: await breakdown(admin, b0) }); };
  const doSync = async () => { const b0 = await snapStats(admin); const s = await scenSync(cs); results.sync = await report(label + ' ②同期だけ', null, s, { breakdown: await breakdown(admin, b0) }); };
  const doBoth = async () => { const b0 = await snapStats(admin); const [f, s] = await Promise.all([scenFin(cs), scenSync(cs)]); results.both = await report(label + ' ③保存と同期を同時に', f, s, { breakdown: await breakdown(admin, b0) }); };
  const doSame = async () => {
    const b0 = await snapStats(admin);
    const rows = [];
    for (let r = 0; r < 10; r++) {
      const store = STORES[r % STORES.length];
      const keys = ['daily_actuals_' + store, 'spl_budgets_v2_' + store];
      const cur = await readFin(cs[0], keys);              // both devices read the same version
      const ledger0 = (await admin.query('select count(*)::int n from financial_web_private.ledger')).rows[0].n;
      const [a, b] = await Promise.all([finSave(cs[0], store, 'daily-actual.save', { expected: cur, tag: 'A' + r }), finSave(cs[1], store, 'daily-actual.save', { expected: cur, tag: 'B' + r })]);
      const ledger1 = (await admin.query('select count(*)::int n from financial_web_private.ledger')).rows[0].n;
      const now1 = await readFin(cs[2], keys);
      const winner = [a, b].find(x => x.ok);
      const applied = winner ? keys.every(k => same(now1[k].value, winner.writes[k])) : keys.every(k => same(now1[k].value, cur[k].value));
      rows.push({ store, a: a.ok ? 'ok' : a.code, b: b.ok ? 'ok' : b.code, a_ms: +a.ms.toFixed(0), b_ms: +b.ms.toFixed(0), committed: [a, b].filter(x => x.ok).length, ledger_added: ledger1 - ledger0, state_is_one_whole_save: applied });
    }
    results.same = { label: label + ' ④同じ店を2台で同時に', rows, breakdown: await breakdown(admin, b0, 8) };
  };
  // ⑤ stress (production-like saturation): 3 devices saving + 6 devices syncing for STRESS_SEC seconds
  const doStress = async () => {
    const b0 = await snapStats(admin);
    const more = await clients(6); const sec = Number(process.env.STRESS_SEC || 90); const until = Date.now() + sec * 1000;
    const fin = [], sync = [];
    const savers = [0, 1, 2].map(async i => { let r = 0; while (Date.now() < until) { fin.push(await finSave(cs[i], STORES[(i * 3 + r++) % STORES.length])); await sleep(500); } });
    const pairs = [[cs[3], cs[4]], [cs[5], cs[6]], [cs[7], cs[8]], [cs[9], cs[10]], [more[0], more[1]], [more[2], more[3]]];
    const syncers = pairs.map(async ([a, b]) => { while (Date.now() < until) { sync.push(await syncOnce(a, b)); await sleep(1000); } });
    await Promise.all([...savers, ...syncers]);
    for (const c of more) await c.end();
    results.stress = await report(label + ' ⑤混んだとき（' + sec + '秒・保存 3 台・同期 6 台）', fin, sync, { breakdown: await breakdown(admin, b0, 8) });
  };
  if (scen === 'stress') await doStress();
  if (scen === 'fin' || scen === 'all') await doFin();
  if (scen === 'sync' || scen === 'all') await doSync();
  if (scen === 'both' || scen === 'all') await doBoth();
  if (scen === 'same' || scen === 'all') await doSame();
  for (const c of cs) await c.end();
  await admin.end();
  return results;
}
if (import.meta.url === 'file://' + process.argv[1]) {
  const r = await run(process.argv[2] || 'all', process.argv[3] || 'before');
  console.log(JSON.stringify(r, null, 1));
}
