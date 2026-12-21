// v1275 Head Chef「やること」: the deploy kit (deploy/head-chef-v1275/) and the read-only check / rollback SQL, on PGlite with the real
// mid-review and v1273 migrations (synthetic data only — the tables start empty, synthetic actions are added and removed).
// 1) the kit's SQL files are copies of the sources, the kit holds no function file (the PIN check is private), the steps are in order
// 2) the check SQL runs before v1273, before v1275 and after it (never stops) and says OK only when the table and functions are there,
//    the three v1273 functions read the actions, and everything is closed to the browser keys; it writes nothing
// 3) the rollback stops (and changes nothing) while an action is there, puts the v1273 bodies back when empty, can run twice,
//    and the v1273 rollback can follow it
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const { PGlite } = await import(process.env.BOT_PGLITE_MODULE || './runtime/node_modules/@electric-sql/pglite/dist/index.js');
const read = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const KIT = 'deploy/head-chef-v1275/';
const MIG = ['20261012090000_mid_review.sql', '20261013090000_mid_review_fixes.sql', '20261015090000_mid_review_v2.sql', '20261016090000_mid_review_v2_versions.sql',
  '20261017090000_mid_review_stores_save_fix.sql', '20261018090000_mid_review_scope_gm.sql', '20261102090000_mid_review_live.sql'];
const HC = read('supabase/migrations/20270108090000_mr_head_chef.sql');
const ACT = read('supabase/migrations/20270109090000_mr_head_chef_actions.sql');
const CHECK = read('db/mr-head-chef-actions-check.sql');
const ROLLBACK = read('db/mr-head-chef-actions-rollback.sql');
const ROLLBACK73 = read('db/mr-head-chef-rollback.sql');

async function base({ hc = true } = {}) {
  const pg = new PGlite();
  await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on sequences to anon, authenticated;
    alter default privileges in schema public grant all on functions to anon, authenticated;
    create table public.manager_auth(user_id uuid primary key, role text, emp_id text);
    create table public.employees(id text primary key, name text, emp_code text, role text, perms jsonb, title text, store text, support jsonb, status text, emp_type text, data jsonb);
    create table public.stores(id text primary key, name text, am text, active boolean, data jsonb);
    grant select on public.manager_auth, public.employees, public.stores to service_role;`);
  for (const f of MIG) await pg.exec(read('supabase/migrations/' + f));
  if (hc) await pg.exec(HC);
  return pg;
}
const check = async pg => Object.fromEntries((await pg.query(CHECK)).rows.map(r => [r.n, [r['結果'], r['中身']]]));
const bodies = async pg => Object.fromEntries((await pg.query(`select p.proname, md5(p.prosrc) h from pg_proc p
  where p.pronamespace = 'public'::regnamespace and p.proname in ('mr_hc_stamp','mr_hc_data','mr_hc_review_submit') order by 1`)).rows.map(r => [r.proname, r.h]));
const objects = async pg => (await pg.query(`select (select count(*) from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname = 'mr_hc_actions')::int t,
  (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('mr_hc_action','mr_hc_action_json'))::int f,
  (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'mr_hc%')::int hc`)).rows[0];
let seq = 0;
const action = async (pg, status = 'todo') => {
  seq++;
  const id = `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`;
  await pg.query(`insert into public.mr_hc_actions(store_id, kind, note, day, due, status, started_on, done_on, dropped_on, author, author_name, client_id)
    values ('F04-K', 'measure', 'synthetic', date '2026-12-15', date '2026-12-22', $1,
      case when $1 in ('doing','done') then date '2026-12-15' end, case when $1 = 'done' then date '2026-12-16' end, case when $1 = 'dropped' then date '2026-12-16' end,
      '00000000-0000-4000-8000-0000000000aa', 'Chef Test', $2::uuid)`, [status, id]);
};

test('the kit: the SQL files are copies of the sources, no function file, and the steps are in order', () => {
  const files = fs.readdirSync(new URL('../' + KIT, import.meta.url)).sort();
  assert.deepEqual(files, ['1_SQL_20270109090000_mr_head_chef_actions.sql', '2_確認_読むだけ.sql', '戻す.sql', '手順.md'].sort());
  assert.equal(read(KIT + '1_SQL_20270109090000_mr_head_chef_actions.sql'), ACT);
  assert.equal(read(KIT + '2_確認_読むだけ.sql'), CHECK);
  assert.equal(read(KIT + '戻す.sql'), ROLLBACK);
  assert.equal(files.some(f => /\.(ts|js|mjs)$/.test(f)), false, 'the function with the PIN check is never published');
  const howto = read(KIT + '手順.md');
  for (const s of ['2_確認_読むだけ.sql', '1_SQL_20270109090000_mr_head_chef_actions.sql', '戻す.sql', 'mid-review', 'handler.mjs', 'Verify JWT', '1275', 'Moto さんの OK', 'e13e1396', 'head-chef-v1273/戻す.sql'])
    assert.ok(howto.includes(s), s);
  const at = s => howto.indexOf(s);
  assert.ok(at('| 0 |') > 0 && at('| 0 |') < at('| 1 |') && at('| 1 |') < at('| 2 |') && at('| 2 |') < at('| 3 |') && at('| 3 |') < at('| 4 |') && at('| 4 |') < at('| 5 |'));
  // the check SQL only reads (no statement that changes anything outside comments)
  const code = CHECK.split('\n').map(l => l.replace(/--.*$/, '')).join('\n');
  assert.equal(/\b(insert|update|delete|create|drop|alter|grant|revoke|truncate|comment)\b/i.test(code.replace(/'[^']*'/g, "''")), false);
});

test('the check SQL: runs before v1273 (all NG), before v1275 (1 OK, 2–6 NG) and after it (1–6 OK, empty counts); counts and opened grants show', async () => {
  const pre = await base({ hc: false });
  let c = await check(pre);
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(n => c[n][0]), ['NG', 'NG', 'NG', 'NG', 'NG', 'NG']);
  assert.equal(c[7][1], '-');
  const pg = await base();
  c = await check(pg);
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(n => c[n][0]), ['OK', 'NG', 'NG', 'NG', 'NG', 'NG']);
  assert.match(c[5][1], /^3 \/ 5 missing or open: mr_hc_action\(jsonb\), mr_hc_action_json/);
  assert.equal(c[6][1], '0 / 3', 'the v1273 bodies do not read the actions');
  await pg.exec(ACT);
  c = await check(pg);
  for (const n of [1, 2, 3, 4, 5, 6]) assert.equal(c[n][0], 'OK', n + ' ' + c[n][1]);
  assert.equal(c[7][1], '0 / 0 / 0 / 0');
  await action(pg, 'todo'); await action(pg, 'doing'); await action(pg, 'doing'); await action(pg, 'done'); await action(pg, 'dropped');
  assert.equal((await check(pg))[7][1], '1 / 2 / 1 / 1');
  // a function opened to the browser by hand is found
  await pg.exec(`grant execute on function public.mr_hc_action(jsonb) to anon`);
  c = await check(pg);
  assert.deepEqual([c[5][0], c[5][1]], ['NG', '5 / 5 missing or open: mr_hc_action(jsonb)']);
  await pg.exec(`revoke execute on function public.mr_hc_action(jsonb) from anon`);
  // the table opened to the browser by hand is found; row level security switched off is found
  await pg.exec(`grant select on public.mr_hc_actions to authenticated`);
  assert.equal((await check(pg))[4][0], 'NG');
  await pg.exec(`revoke select on public.mr_hc_actions from authenticated; alter table public.mr_hc_actions disable row level security`);
  assert.equal((await check(pg))[3][0], 'NG');
  await pg.exec(`alter table public.mr_hc_actions enable row level security`);
  c = await check(pg);
  for (const n of [1, 2, 3, 4, 5, 6]) assert.equal(c[n][0], 'OK', 'back to OK ' + n);
});

test('the rollback: stops with an action and changes nothing; with none it puts the v1273 bodies back exactly, runs twice, the migration goes back on, and the v1273 rollback can follow', async () => {
  const pg = await base();
  const v1273 = await bodies(pg);
  const before = await objects(pg);
  assert.deepEqual([before.t, before.f], [0, 0]);
  await pg.exec(ACT);
  const on = await objects(pg);
  const v1275 = await bodies(pg);
  assert.deepEqual([on.t, on.f, on.hc], [1, 2, before.hc + 2]);
  for (const k of Object.keys(v1273)) assert.notEqual(v1275[k], v1273[k], k + ' changed in v1275');
  await action(pg, 'dropped');   // even a dropped one stops it: nothing is ever deleted
  await assert.rejects(pg.exec(ROLLBACK), /やることがあるので止めました/);
  assert.deepEqual(await objects(pg), on, 'nothing was dropped');
  assert.deepEqual(await bodies(pg), v1275, 'the bodies were not put back');
  await pg.exec(`delete from public.mr_hc_actions`);
  await pg.exec(ROLLBACK);
  assert.deepEqual(await objects(pg), before, 'only the v1275 objects are gone');
  assert.deepEqual(await bodies(pg), v1273, 'the three functions are the v1273 bodies again, byte for byte');
  const priv = (await pg.query(`select count(*)::int n from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('mr_hc_stamp','mr_hc_data','mr_hc_review_submit')
    and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute') or not has_function_privilege('service_role', p.oid, 'execute'))`)).rows[0].n;
  assert.equal(priv, 0, 'still service_role only');
  await pg.exec(ROLLBACK);   // twice: the same
  assert.deepEqual(await bodies(pg), v1273);
  const c = await check(pg);
  assert.deepEqual([1, 2, 6].map(n => c[n][0]), ['OK', 'NG', 'NG']);
  await pg.exec(ACT);   // back on
  assert.deepEqual(await bodies(pg), v1275);
  for (const [n, [r]] of Object.entries(await check(pg))) if (+n < 7) assert.equal(r, 'OK', n);
  // the v1273 rollback needs this one first; after it, v1273 comes off too
  await pg.exec(ROLLBACK);
  await pg.exec(ROLLBACK73);
  const off = await objects(pg);
  assert.deepEqual([off.t, off.f, off.hc], [0, 0, 0]);
  await assert.rejects(pg.exec(ROLLBACK), /v1273（mr_hc_data）がありません/, 'on a database without v1273 it says so and stops');
});
