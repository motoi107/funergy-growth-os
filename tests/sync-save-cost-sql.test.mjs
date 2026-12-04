// 2026-12-03（財務の保存・同期のタイムアウト）：supabase/migrations/20261225090000_sync_save_cost.sql を本物の PostgreSQL（PGlite）で確かめる。合成データだけ。
//   ・2 回流しても同じ・確かめの SQL が OK（財務の保存の関数はこの試験の DB に無いので 10 だけ 0/0）
//   ・一覧（app_state_index）の答えが v1098（その場で md5）と同じ：anon・authenticated・service_role、挿入・更新・削除・null・キーの変更のあと
//   ・印が無い行・見張りを止めて updated_at ごと変えた行は、その場で計算する。updated_at を変えずに中身だけ変えた行は確かめの SQL が NG にし、作り直しで直る
//   ・anon は app_state で見られる行の印だけ読め、書けない
//   ・fp_parts の答えが v1151 と同じ（見本と乱数の組 600）
//   ・戻す SQL（2 回）で v1098 の一覧・v1151 の fp_parts に戻り、行は変わらない
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const { PGlite } = await import(process.env.BOT_PGLITE_MODULE || './runtime/node_modules/@electric-sql/pglite/dist/index.js');
const rd = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const INDEX_V1098 = rd('supabase/migrations/20261027090000_app_state_index.sql');
const SECURE = rd('supabase/migrations/20261117090000_secure_grade_bonus_read.sql');
const SIGNAL = rd('supabase/migrations/20261118090000_change_signal.sql');
const MIG = process.env.FUNERGY_SYNC_COST_MIG ? fs.readFileSync(process.env.FUNERGY_SYNC_COST_MIG, 'utf8') : rd('supabase/migrations/20261225090000_sync_save_cost.sql');   // env: a broken copy, to see the test fail
const CHECK = rd('db/sync-save-cost-check.sql');
const ROLLBACK = rd('db/sync-save-cost-rollback.sql');
const CLEANUP = rd('db/sync-save-cost-cleanup.sql');
const REBUILD = rd('db/app-state-digest-rebuild.sql');
// the versions in production before this change, under other names (to compare answers)
const OLD_INDEX = INDEX_V1098.replaceAll('public.app_state_index(', 'public.app_state_index_v1098(');
const OLD_PARTS = (() => {
  const m = /create or replace function public\.fp_parts\(ov jsonb, nv jsonb\)[\s\S]*?\nend \$\$;/.exec(SIGNAL);
  assert.ok(m, 'v1151 fp_parts found in the change-signal migration');
  return m[0].replace('public.fp_parts(', 'public.fp_parts_v1151(');
})();

async function setup({ mig = true } = {}) {
  const pg = new PGlite();
  await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on functions to anon, authenticated;
    create table public.app_state(key text primary key, value jsonb, updated_at timestamptz not null default now());
    create table public.app_settings(key text primary key, value jsonb, category text, updated_at timestamptz default now());
    create table public.stores(id text primary key, name text, active boolean, data jsonb, updated_at timestamptz default now());
    create table public.employees(id text primary key, name text, role text, store text, status text, data jsonb, updated_at timestamptz default now());
    create table public.ingredients(code text primary key, name text, price numeric, data jsonb, updated_at timestamptz default now());
    grant select, insert, update, delete on public.app_state, public.app_settings, public.stores, public.employees, public.ingredients to anon, authenticated, service_role;`);
  try { await pg.exec('create publication supabase_realtime'); } catch { /* PGlite without publications */ }
  await pg.exec(INDEX_V1098); await pg.exec(SECURE); await pg.exec(SIGNAL);
  await pg.exec(OLD_INDEX); await pg.exec(OLD_PARTS);
  await seed(pg);
  if (mig) { await pg.exec(MIG); await pg.exec(MIG); }
  return pg;
}
// synthetic rows: a daily object (like daily_actuals_*), arrays with ids, a secret key (ss_secret_key), a null value, skipped prefixes
async function seed(pg) {
  const days = {}; for (let d = 1; d <= 60; d++) days['2026-10-' + String(d).padStart(2, '0')] = { sales: { lunch: d * 10, dinner: d * 20 }, memo: 'メモ ' + d };
  const rows = [
    ['daily_actuals_F99', days], ['spl_budgets_v2_F99', [{ storeId: 'F99', months: { '2026-12': { sales: 100 } } }]],
    ['spl_invoices_F99', [{ id: 'a', total: 1 }, { id: 'b', total: 2 }]], ['bonus_rules', { secret: true }],
    ['meetings', { F99: { a: 1 } }], ['empty_value', null], ['invoice_purchase_2026_12', { x: 1 }], ['lunch_photo_1', { y: 1 }],
  ];
  for (const [k, v] of rows) await pg.query('insert into public.app_state(key, value, updated_at) values ($1, $2::jsonb, now() - interval \'1 day\')', [k, v === null ? null : JSON.stringify(v)]);
}
async function as(pg, role, f) {
  await pg.exec('set role ' + role);
  try { return await f(); } finally { await pg.exec('reset role'); }
}
const SKIP = `array['invoice_purchase_','lunch_photo_']::text[]`;
const rowsOf = r => r.rows.map(x => [x.key, new Date(x.updated_at).toISOString(), x.h, x.n]).sort((a, b) => a[0] < b[0] ? -1 : 1);
async function sameAsV1098(pg, what) {
  for (const role of ['anon', 'authenticated', 'service_role', 'postgres']) {
    for (const skip of [SKIP, `'{}'::text[]`]) {
      const now = await as(pg, role, () => pg.query(`select * from public.app_state_index(${skip})`));
      const old = await as(pg, role, () => pg.query(`select * from public.app_state_index_v1098(${skip})`));
      assert.deepEqual(rowsOf(now), rowsOf(old), `${what}: ${role} ${skip} gets the same rows and marks as v1098`);
    }
  }
}
const check = async pg => Object.fromEntries((await pg.query(CHECK)).rows.map(r => [r.what.split(' ')[0], r]));

test('the migration runs twice, the check is OK, and the list is the same as v1098 for every role', async () => {
  const pg = await setup();
  const c = await check(pg);
  for (const k of ['1', '2', '3', '4', '5', '6', '7', '8', '9']) assert.equal(c[k].ok, 'OK', c[k].what + ' ' + c[k].value);
  assert.equal(c['10'].value, '0 / 0', 'the financial save functions are not in this test DB (production: 4 / 4)');
  await sameAsV1098(pg, 'after the migration');
  const anon = (await as(pg, 'anon', () => pg.query(`select key from public.app_state_index(${SKIP})`))).rows.map(r => r.key);
  assert.ok(!anon.includes('bonus_rules') && anon.includes('daily_actuals_F99'), 'anon does not get the secret row (as before)');
  assert.equal((await pg.query(`select h, n from public.app_state_index() where key = 'empty_value'`)).rows[0].h, null, 'a null value has a null mark (as before)');
  await pg.close();
});

test('writes of every kind keep the list equal to v1098 (the marks follow the content, not updated_at)', async () => {
  const pg = await setup();
  let seed = 7; const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const keys = ['daily_actuals_F99', 'spl_budgets_v2_F99', 'spl_invoices_F99', 'meetings', 'k_new_1', 'k_new_2', 'bonus_rules', 'empty_value'];
  for (let i = 0; i < 60; i++) {
    const k = keys[Math.floor(rnd() * keys.length)], op = rnd();
    const v = rnd() < 0.1 ? null : { n: i, t: 'テキスト' + i, arr: [i, { id: String(i) }] };
    if (op < 0.45) await pg.query('insert into public.app_state(key, value) values ($1, $2::jsonb) on conflict (key) do update set value = excluded.value, updated_at = now()', [k, v === null ? null : JSON.stringify(v)]);
    else if (op < 0.65) await pg.query('update public.app_state set value = $2::jsonb where key = $1', [k, JSON.stringify(v)]);   // updated_at unchanged
    else if (op < 0.75) await pg.query('update public.app_state set updated_at = now() where key = $1', [k]);
    else if (op < 0.85) await pg.query('delete from public.app_state where key = $1', [k]);
    else await as(pg, 'anon', () => pg.query('insert into public.app_state(key, value) values ($1, $2::jsonb) on conflict (key) do update set value = excluded.value', [k, JSON.stringify(v)])).catch(() => {});   // anon: RLS may refuse
    if (i % 10 === 9) await sameAsV1098(pg, 'after write ' + i);
  }
  await pg.query(`update public.app_state set key = 'meetings_renamed' where key = 'meetings'`);
  await sameAsV1098(pg, 'after a key change');
  const c = await check(pg);
  assert.equal(c['3'].ok, 'OK', 'no missing, wrong or extra digest rows: ' + c['3'].value);
  await pg.close();
});

test('a missing or stale digest row falls back to the live md5; a hidden content-only change is caught by the check and fixed by the rebuild', async () => {
  const pg = await setup();
  await pg.query(`delete from app_state_private.digest where key = 'meetings'`);
  await sameAsV1098(pg, 'digest row missing');
  // a write with the triggers off (as a restore would): content and updated_at change → the list computes it live
  await pg.exec(`set session_replication_role = replica; update public.app_state set value = '{"z":9}', updated_at = now() where key = 'spl_invoices_F99'; set session_replication_role = origin;`);
  await sameAsV1098(pg, 'triggers off, updated_at moved');
  // triggers off and updated_at kept: the digest cannot know. The check says NG; the rebuild fixes it
  await pg.exec(`set session_replication_role = replica; update public.app_state set value = '{"z":10}' where key = 'daily_actuals_F99'; set session_replication_role = origin;`);
  assert.equal((await check(pg))['3'].ok, 'NG', 'the check finds the stale mark');
  await pg.exec(REBUILD);
  assert.equal((await check(pg))['3'].ok, 'OK');
  await sameAsV1098(pg, 'after the rebuild');
  await pg.close();
});

test('anon reads only the marks of rows it can read in app_state, and cannot write marks', async () => {
  const pg = await setup();
  const seen = (await as(pg, 'anon', () => pg.query('select key from app_state_private.digest order by key'))).rows.map(r => r.key);
  const rows = (await as(pg, 'anon', () => pg.query('select key from public.app_state order by key'))).rows.map(r => r.key);
  assert.deepEqual(seen, rows, 'the same keys as app_state under RLS');
  assert.ok(!seen.includes('bonus_rules'));
  for (const sql of [`insert into app_state_private.digest(key, h) values ('x', 'y')`, `update app_state_private.digest set h = 'y'`, `delete from app_state_private.digest`]) {
    await assert.rejects(as(pg, 'anon', () => pg.query(sql)), /permission denied/, sql);
    await assert.rejects(as(pg, 'authenticated', () => pg.query(sql)), /permission denied/, sql);
  }
  await assert.rejects(as(pg, 'anon', () => pg.query('select public.fp_parts(null, null)')), /permission denied/, 'fp_parts stays closed to the app key');
  await pg.close();
});

test('fp_parts gives the same answers as v1151 (examples and 600 random pairs)', async () => {
  const pg = await setup();
  let seed = 11; const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const pick = a => a[Math.floor(rnd() * a.length)];
  const scalar = () => pick([null, 0, 1, 2.5, '', 'a', 'あ', true, false, { x: 1 }, { x: 2 }, [1], [], {}]);
  const obj = () => { const o = {}; const n = Math.floor(rnd() * 70); for (let i = 0; i < n; i++) o[pick(['a', 'b', 'c', 'd', '2026-10-0', 'k', 'z', 'Z', '_', 'é']) + Math.floor(rnd() * 40)] = scalar(); return o; };
  const arr = () => Array.from({ length: Math.floor(rnd() * 12) }, () => rnd() < 0.8 ? { [pick(['id', 'code', 'key', 'aid', 'other'])]: String(Math.floor(rnd() * 8)), v: scalar() } : scalar());
  const mutate = o => { const c = structuredClone(o); for (const k of Object.keys(c)) { const r = rnd(); if (r < 0.15) delete c[k]; else if (r < 0.3) c[k] = scalar(); } if (rnd() < 0.5) c['new' + Math.floor(rnd() * 5)] = scalar(); return c; };
  const pairs = [
    [null, null], [{}, {}], [null, { a: 1 }], [{ a: 1 }, null], [{ a: null }, {}], [{ a: null }, { a: null }], [{ a: 1 }, { a: '1' }],
    [{ __st: '1', v: { a: 1 } }, { __st: '1', v: { a: 2 } }], [{ __st: '1', v: [{ id: '1' }] }, { __st: '1', v: [{ id: '2' }] }], [{ __st: '1' }, { __st: '2' }],
    [[], []], [[1, 2], [2, 1]], [[{ id: 'x' }], [{ code: 'x' }]], [{ a: 1 }, [1]], ['"s"', '"t"'], [1, 2],
    [Object.fromEntries(Array.from({ length: 80 }, (_, i) => ['k' + i, i])), {}],   // more than 51 changes
    [{ big: 'x'.repeat(600000) }, { big: 'y'.repeat(600000) }],                       // over 1MB together → null
  ];
  for (let i = 0; i < 600; i++) { const t = rnd(); if (t < 0.6) { const o = obj(); pairs.push([o, rnd() < 0.9 ? mutate(o) : obj()]); } else if (t < 0.9) { const a = arr(); pairs.push([a, rnd() < 0.5 ? arr() : a.slice().reverse()]); } else pairs.push([scalar(), scalar()]); }
  let n = 0;
  for (const [o, nv] of pairs) {
    const r = (await pg.query('select public.fp_parts($1::jsonb, $2::jsonb) as now, public.fp_parts_v1151($1::jsonb, $2::jsonb) as old',
      [o === null ? null : JSON.stringify(o), nv === null ? null : JSON.stringify(nv)])).rows[0];
    assert.deepEqual(r.now, r.old, `pair ${n}: ${JSON.stringify(o)?.slice(0, 80)} → ${JSON.stringify(nv)?.slice(0, 80)}`);
    n++;
  }
  assert.ok(n > 600);
  await pg.close();
});

test('the change log records the same parts through a real app write (daily object, array)', async () => {
  const pg = await setup();
  await pg.query('delete from public.change_log');   // the seed itself is logged; start from an empty log
  await pg.query(`update public.app_state set value = jsonb_set(value, '{2026-10-05,memo}', '"直した"'), updated_at = now() where key = 'daily_actuals_F99'`);
  await pg.query(`update public.app_state set value = '[{"id":"a","total":1},{"id":"c","total":3}]', updated_at = now() where key = 'spl_invoices_F99'`);
  const l = (await pg.query(`select key, parts from public.change_log where key in ('daily_actuals_F99', 'spl_invoices_F99') order by key`)).rows;
  assert.deepEqual(l.map(r => [r.key, r.parts]), [['daily_actuals_F99', ['2026-10-05']], ['spl_invoices_F99', ['b', 'c']]]);
  await pg.close();
});

test('the rollback (functions only, no lock on app_state) runs twice and gives back the v1098 list and the v1151 fp_parts; the cleanup removes the rest', async () => {
  const pg = await setup();
  const before = (await pg.query('select key, value::text v, updated_at from public.app_state order by key')).rows;
  const marks = rowsOf(await pg.query(`select * from public.app_state_index(${SKIP})`));
  await assert.rejects(pg.exec(CLEANUP), /STOP: (public\.)?app_state_index\(text\[\]\) still reads app_state_private\.digest/, 'the cleanup refuses while the list still reads the digest');
  await pg.exec('rollback');   // the failed transaction ends (a tool that keeps the session needs this too)
  assert.equal((await pg.query(`select count(*)::int n from pg_trigger where tgname = 'app_state_digest'`)).rows[0].n, 1, 'nothing changed by the refused cleanup');
  await pg.exec(ROLLBACK); await pg.exec(ROLLBACK);
  assert.deepEqual((await pg.query('select key, value::text v, updated_at from public.app_state order by key')).rows, before, 'no row touched');
  assert.deepEqual(rowsOf(await pg.query(`select * from public.app_state_index(${SKIP})`)), marks, 'the app gets the same marks after the rollback');
  const body = name => pg.query(`select regexp_replace(prosrc, '\\s+', '', 'g') s from pg_proc where proname = $1`, [name]).then(r => r.rows[0].s);
  assert.equal(await body('fp_parts'), await body('fp_parts_v1151'), 'fp_parts is the v1151 body again');
  assert.equal(await body('app_state_index'), await body('app_state_index_v1098'), 'app_state_index is the v1098 body again');
  assert.equal((await pg.query(`select count(*)::int n from pg_trigger where tgname = 'app_state_digest'`)).rows[0].n, 1, 'the rollback keeps the watcher (no strong lock on app_state)');
  await pg.query(`update public.app_state set value = '{"after":"rollback"}', updated_at = now() where key = 'meetings'`);
  await sameAsV1098(pg, 'after the rollback');
  await pg.exec(MIG);   // put in again on top of the kept table and watcher
  assert.equal((await check(pg))['3'].ok, 'OK', 'the marks written while rolled back are used again');
  await sameAsV1098(pg, 'after putting it in again');
  await pg.exec(ROLLBACK); await pg.exec(CLEANUP); await pg.exec(CLEANUP);
  assert.equal((await pg.query(`select to_regnamespace('app_state_private') is null as gone`)).rows[0].gone, true);
  assert.equal((await pg.query(`select count(*)::int n from pg_trigger where tgname = 'app_state_digest'`)).rows[0].n, 0);
  assert.deepEqual((await pg.query('select key from public.app_state order by key')).rows.map(r => r.key), before.map(r => r.key));
  await assert.rejects(pg.exec(REBUILD), /STOP: app_state_private\.digest does not exist/, 'the rebuild stops when the cleanup removed the table');
  await pg.exec('rollback');
  await pg.exec(MIG);   // and from nothing again
  assert.equal((await check(pg))['3'].ok, 'OK');
  await pg.close();
});

// Codex の事前レビュー（12/3）の 3：入れる・流し直す・戻すときに app_state の読み込みを止める強いロックを取らない
const strip = sql => sql.replace(/^\s*(begin|commit)\s*;\s*$/gim, '');
async function locksOf(pg, sql) {
  await pg.exec('begin'); await pg.exec(strip(sql));
  const r = (await pg.query(`select c.relname, l.mode from pg_locks l join pg_class c on c.oid = l.relation
    where (l.pid = pg_backend_pid() or l.pid is null) and c.relname = 'app_state'`)).rows.map(x => x.mode);   // PGlite: one session, pid is null
  await pg.exec('rollback');
  return r;
}
test('putting it in, putting it in again and rolling back never take a lock that stops reading app_state', async () => {
  const pg = await setup({ mig: false });
  for (const [what, sql] of [['first time', MIG]]) {
    const l = await locksOf(pg, sql);
    assert.ok(!l.includes('AccessExclusiveLock') && !l.includes('ExclusiveLock'), what + ': ' + l.join(','));
    assert.ok(l.includes('ShareRowExclusiveLock'), what + ': writes wait (so no write is missed)');
  }
  await pg.exec(MIG);
  const again = await locksOf(pg, MIG);
  assert.ok(!again.includes('AccessExclusiveLock') && !again.includes('ExclusiveLock'), 'again: ' + again.join(','));
  const back = await locksOf(pg, ROLLBACK);
  assert.deepEqual(back.filter(m => m !== 'AccessShareLock'), [], 'rollback: ' + back.join(','));
  const clean = await locksOf(pg, ROLLBACK + '\n' + CLEANUP);
  assert.ok(clean.includes('AccessExclusiveLock'), 'the cleanup is the only step with the strong lock (documented: a quiet time, 2 s at most)');
  for (const [name, sql] of [['migration', MIG], ['rollback', ROLLBACK], ['cleanup', CLEANUP], ['rebuild', REBUILD]]) {
    assert.match(sql, /^begin;$/m, name + ' is one transaction (begin)');
    assert.match(sql, /^commit;$/m, name + ' is one transaction (commit)');
    if (name !== 'cleanup') assert.doesNotMatch(sql.replace(/--[^\n]*/g, ''), /\bdrop\s+(trigger|policy)\b/i, name + ': no drop trigger / drop policy');
  }
  await pg.close();
});
