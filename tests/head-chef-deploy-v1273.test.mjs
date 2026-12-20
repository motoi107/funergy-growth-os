// v1273 Head Chef: the deploy kit (deploy/head-chef-v1273/) and the read-only check / rollback SQL, on PGlite with the real
// mid-review migrations (synthetic data only — the tables start empty, one synthetic patrol row is added and removed).
// 1) the kit's SQL files are copies of the sources and the kit holds no function file (the PIN check is private)
// 2) the check SQL runs before and after the migration (never stops) and says OK only when the tables / functions are there
//    and closed to the browser keys
// 3) the rollback stops (and drops nothing) while a record is there, drops only the v1273 objects when empty, and can run twice
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const { PGlite } = await import(process.env.BOT_PGLITE_MODULE || './runtime/node_modules/@electric-sql/pglite/dist/index.js');
const read = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const KIT = 'deploy/head-chef-v1273/';
const MIG = ['20261012090000_mid_review.sql', '20261013090000_mid_review_fixes.sql', '20261015090000_mid_review_v2.sql', '20261016090000_mid_review_v2_versions.sql',
  '20261017090000_mid_review_stores_save_fix.sql', '20261018090000_mid_review_scope_gm.sql', '20261102090000_mid_review_live.sql'];
const HC = read('supabase/migrations/20270108090000_mr_head_chef.sql');
const CHECK = read('db/mr-head-chef-check.sql');
const ROLLBACK = read('db/mr-head-chef-rollback.sql');

async function base() {
  const pg = new PGlite();
  // Supabase gives the browser roles everything by default; the migration must take it back
  await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on sequences to anon, authenticated;
    alter default privileges in schema public grant all on functions to anon, authenticated;
    create table public.manager_auth(user_id uuid primary key, role text, emp_id text);
    create table public.employees(id text primary key, name text, emp_code text, role text, perms jsonb, title text, store text, support jsonb, status text, emp_type text, data jsonb);
    create table public.stores(id text primary key, name text, am text, active boolean, data jsonb);
    grant select on public.manager_auth, public.employees, public.stores to service_role;`);
  for (const f of MIG) await pg.exec(read('supabase/migrations/' + f));
  return pg;
}
const check = async pg => Object.fromEntries((await pg.query(CHECK)).rows.map(r => [r.n, [r['結果'], r['中身']]]));
const hcObjects = async pg => (await pg.query(`select (select count(*) from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname like 'mr_hc%')::int t,
  (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'mr_hc%')::int f,
  (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'mr\\_%' and p.proname not like 'mr_hc%')::int mr`)).rows[0];

test('the kit: the SQL files are copies of the sources, no function file, and the steps are in order', () => {
  const files = fs.readdirSync(new URL('../' + KIT, import.meta.url)).sort();
  assert.deepEqual(files, ['1_SQL_20270108090000_mr_head_chef.sql', '2_確認_読むだけ.sql', '戻す.sql', '手順.md'].sort());
  assert.equal(read(KIT + '1_SQL_20270108090000_mr_head_chef.sql'), HC);
  assert.equal(read(KIT + '2_確認_読むだけ.sql'), CHECK);
  assert.equal(read(KIT + '戻す.sql'), ROLLBACK);
  assert.equal(files.some(f => /\.(ts|js|mjs)$/.test(f)), false, 'the function with the PIN check is never published');
  const howto = read(KIT + '手順.md');
  for (const s of ['2_確認_読むだけ.sql', '1_SQL_20270108090000_mr_head_chef.sql', '戻す.sql', 'mid-review', 'Verify JWT', '1273', 'Moto さんの OK'])
    assert.ok(howto.includes(s), s);
  const at = s => howto.indexOf(s);
  assert.ok(at('| 0 |') > 0 && at('| 0 |') < at('| 1 |') && at('| 1 |') < at('| 2 |') && at('| 2 |') < at('| 3 |') && at('| 3 |') < at('| 4 |') && at('| 4 |') < at('| 5 |'));
});

test('the check SQL: runs before the migration (1 and 4 NG, 6 OK) and after it (1–6 OK, empty counts); it writes nothing', async () => {
  const pg = await base();
  let c = await check(pg);
  assert.deepEqual([c[1][0], c[2][0], c[3][0], c[4][0], c[5][0], c[6][0], c[7][1]], ['NG', 'NG', 'NG', 'NG', 'NG', 'OK', '-']);
  await pg.exec(HC);
  c = await check(pg);
  for (const n of [1, 2, 3, 4, 5, 6]) assert.equal(c[n][0], 'OK', n + ' ' + c[n][1]);
  assert.equal(c[7][1], '0 / 0 / 0 / 0 / 0 / 0');
  // a function opened to the browser by hand is found
  await pg.exec(`grant execute on function public.mr_hc_data(jsonb) to anon`);
  c = await check(pg);
  assert.deepEqual([c[5][0], c[5][1]], ['NG', 'mr_hc_data(jsonb)']);
  await pg.exec(`revoke execute on function public.mr_hc_data(jsonb) from anon`);
  // a table opened to the browser by hand is found
  await pg.exec(`grant select on public.mr_hc_patrols to authenticated`);
  c = await check(pg);
  assert.deepEqual([c[3][0], c[3][1]], ['NG', 'mr_hc_patrols']);
});

test('the rollback: stops with a record and drops nothing; drops only the v1273 objects when empty; runs twice; the migration goes back on', async () => {
  const pg = await base();
  const before = await hcObjects(pg);
  assert.deepEqual([before.t, before.f], [0, 0]);
  await pg.exec(HC);
  const on = await hcObjects(pg);
  assert.ok(on.t >= 6 && on.f === 31, JSON.stringify(on));
  await pg.query(`insert into public.mr_hc_patrols(store_id, day, decision, summary, author, client_id)
    values ('F04-K', date '2026-12-15', 'keep', 'synthetic', '00000000-0000-4000-8000-0000000000aa', '00000000-0000-4000-8000-0000000000ab')`);
  await assert.rejects(pg.exec(ROLLBACK), /巡回の記録があるので止めました/);
  assert.deepEqual(await hcObjects(pg), on, 'nothing was dropped');
  await pg.exec(`delete from public.mr_hc_patrols`);
  await pg.exec(ROLLBACK);
  const off = await hcObjects(pg);
  assert.deepEqual([off.t, off.f, off.mr], [0, 0, before.mr], 'only the v1273 objects are gone; the mid-review functions stay');
  await pg.exec(ROLLBACK);
  const c = await check(pg);
  assert.deepEqual([c[1][0], c[4][0], c[6][0]], ['NG', 'NG', 'OK']);
  await pg.exec(HC);
  const again = await check(pg);
  for (const n of [1, 2, 3, 4, 5, 6]) assert.equal(again[n][0], 'OK', n);
});

test('the rollback: a setting saved before any record (and its history) also stops it — the GM’s settings and the audit trail are not dropped', async () => {
  const pg = await base();
  await pg.exec(HC);
  const on = await hcObjects(pg);
  // the GM saved the score rule first: one settings row and one event, no patrol or review yet
  await pg.exec(`insert into public.mr_hc_settings(key, value, version, updated_by) values ('score', '{"items":{},"confirmed":false,"note":""}', 1, 'GM Test')`);
  await pg.exec(`insert into public.mr_hc_events(actor, kind, data) values ('00000000-0000-4000-8000-0000000000c2', 'settings', '{"key":"score","version":1}')`);
  await assert.rejects(pg.exec(ROLLBACK), /設定（配点・内訳・期限）があるので止めました/);
  assert.deepEqual(await hcObjects(pg), on, 'nothing was dropped');
  assert.equal((await pg.query(`select count(*)::int n from public.mr_hc_settings`)).rows[0].n, 1);
  // the setting alone was taken out by hand: the history still stops it
  await pg.exec(`delete from public.mr_hc_settings`);
  await assert.rejects(pg.exec(ROLLBACK), /操作の記録があるので止めました/);
  assert.equal((await pg.query(`select count(*)::int n from public.mr_hc_events`)).rows[0].n, 1, 'the audit trail stays');
  await pg.exec(`delete from public.mr_hc_events`);
  await pg.exec(ROLLBACK);
  assert.deepEqual([(await hcObjects(pg)).t, (await hcObjects(pg)).f], [0, 0]);
});
