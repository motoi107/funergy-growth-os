// v1275 Head Chef Dashboard の「やること」: the server side on synthetic data — the real SQL (the mid-review migrations, v1273, then
// 20270109090000) on PGlite and the real handler. The PIN mark is a stand-in verifier (the real one is in the private 1-file function).
// Fictional people. "Today" is fixed (mr_today) so dates do not drift.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createHandler, normHcAction, normHcSnap } from '../supabase/functions/mid-review/handler.mjs';

const { PGlite } = await import(process.env.BOT_PGLITE_MODULE || './runtime/node_modules/@electric-sql/pglite/dist/index.js');
const MIG = ['20261012090000_mid_review.sql', '20261013090000_mid_review_fixes.sql', '20261015090000_mid_review_v2.sql', '20261016090000_mid_review_v2_versions.sql',
  '20261017090000_mid_review_stores_save_fix.sql', '20261018090000_mid_review_scope_gm.sql', '20261102090000_mid_review_live.sql'];
const mig = f => fs.readFileSync(new URL('../supabase/migrations/' + f, import.meta.url), 'utf8');
const HC = mig('20270108090000_mr_head_chef.sql');
const ACT = fs.readFileSync(process.env.HC_ACT_SQL || new URL('../supabase/migrations/20270109090000_mr_head_chef_actions.sql', import.meta.url), 'utf8');
const RB = fs.readFileSync(new URL('../db/mr-head-chef-actions-rollback.sql', import.meta.url), 'utf8');
const TODAY = '2026-12-18';
const U = { ceo: '00000000-0000-4000-8000-0000000000c1', gm: '00000000-0000-4000-8000-0000000000c2' };
const EMPLOYEES = [['E1', 'CEO Test', 'ceo', 'CEO'], ['E2', 'GM Test', 'gm', 'General Manager'], ['E5', 'AM Test', 'am', 'Area Manager'],
  ['E10', 'Chef Test', 'chef', 'Head Chef'], ['E11', 'Corp Chef', 'chef', 'Corporate Chef'], ['E13', 'Store Mgr', 'g4', 'Store Manager'], ['E17', 'Crew Kid', 'crew', 'Server']];

async function setup({ apply = true } = {}) {
  const pg = new PGlite();
  await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on sequences to anon, authenticated;
    alter default privileges in schema public grant all on functions to anon, authenticated;
    create table public.manager_auth(user_id uuid primary key, role text, emp_id text);
    create table public.employees(id text primary key, name text, emp_code text, role text, perms jsonb, title text, store text, support jsonb, status text, emp_type text, data jsonb);
    create table public.stores(id text primary key, name text, am text, active boolean, data jsonb);
    grant select on public.manager_auth, public.employees, public.stores to service_role;
    insert into public.stores(id, name, am, active) values ('F01','ToriTon','AM Test',true),('F02','Tenkichi','AM Test',true),('F04-K','Totoya Kaimuki','AM Test',true),('F09','Closed',null,false);`);
  for (const [id, name, role, title] of EMPLOYEES) await pg.query('insert into employees(id, name, role, title, status) values($1,$2,$3,$4,$5)', [id, name, role, title, '在籍']);
  for (const [k, r, e] of [['ceo', 'ceo', 'E1'], ['gm', 'gm', 'E2']]) await pg.query('insert into manager_auth(user_id, role, emp_id) values($1,$2,$3)', [U[k], r, e]);
  for (const f of MIG) await pg.exec(mig(f));
  await pg.exec(`create or replace function public.mr_today(p_env text) returns date language sql stable as $$ select date '${TODAY}' $$;`);
  await pg.exec(HC);
  if (apply) await pg.exec(ACT);
  await pg.exec('set role service_role');
  const db = { async rpc(name, p) { const r = await pg.query(`select public.${name}($1::jsonb) as v`, [JSON.stringify(p ?? {})]); return r.rows[0].v; } };
  const env = k => ({ SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'service', SUPABASE_ANON_KEY: 'anon-key' })[k];
  const verifyPin = async tok => { const m = /^pin-(E\d+)$/.exec(tok); return m ? { emp_id: m[1] } : null; };
  const h = createHandler({ env, fetch: async () => { throw new Error('no network'); }, db, verifyPin });
  const call = async (emp, body) => {
    const r = await h(new Request('https://fn.test', { method: 'POST', headers: { authorization: 'Bearer anon-key' }, body: JSON.stringify({ ...body, pin_session: 'pin-' + emp }) }));
    return { status: r.status, body: await r.json() };
  };
  const ok = async (emp, body) => { const r = await call(emp, body); assert.equal(r.status, 200, emp + ' ' + body.action + ' ' + JSON.stringify(r.body)); return r.body; };
  const q = async (sql, p = []) => { await pg.exec('reset role'); try { return (await pg.query(sql, p)).rows; } finally { await pg.exec('set role service_role'); } };
  for (const e of ['E10', 'E11']) await ok('E2', { action: 'chef_save', emp_id: e, on: true });
  return { pg, call, ok, q };
}
const add = (o = {}) => ({ action: 'hc_action', op: 'add', client_id: randomUUID(), store_id: 'F02', kind: 'measure', note: '天ぷらの衣の量を量る', due: '2026-12-25', start: 'later', ...o });
const prosrc = async (q, sig) => (await q(`select p.prosrc from pg_proc p where p.oid = $1::regprocedure`, ['public.' + sig]))[0]?.prosrc;
// the body text of one function in a migration file (between the first $$ after its header and the closing $$;)
const bodyOf = (sqlText, name) => { const a = sqlText.indexOf('create or replace function public.' + name + '('); const s = sqlText.indexOf('$$', a) + 2; return sqlText.slice(s, sqlText.indexOf('$$;', s)); };

test('the migration: needs v1273 first, runs twice the same; the table and the functions are for service_role only; the 3 changed functions are v1273 plus the added lines only', async () => {
  const bare = new PGlite();
  await assert.rejects(bare.exec(ACT), /先に 20270108090000/);
  const { pg, q } = await setup();
  await pg.exec('reset role'); await pg.exec(ACT); await pg.exec('set role service_role');   // twice
  assert.deepEqual(await q(`select relrowsecurity from pg_class where relname = 'mr_hc_actions'`), [{ relrowsecurity: true }]);
  for (const role of ['anon', 'authenticated']) {
    await pg.exec('reset role'); await pg.exec('set role ' + role);
    await assert.rejects(pg.query('select * from public.mr_hc_actions'), /permission denied/);
    await assert.rejects(pg.query(`select public.mr_hc_action('{}'::jsonb)`), /permission denied/);
    await assert.rejects(pg.query(`select public.mr_hc_data('{}'::jsonb)`), /permission denied/);
  }
  await pg.exec('reset role'); await pg.exec('set role service_role');
  // v1273 bodies + only the v1275 lines: take them out of the v1275 body and it is the v1273 body, byte for byte
  const cut = (s, from, to) => { const i = s.indexOf(from); assert.ok(i >= 0, from); const j = s.indexOf(to, i); assert.ok(j > i, to); return s.slice(0, i) + s.slice(j + to.length); };
  const once = (s, a, b) => { assert.equal(s.split(a).length, 2, a); return s.replace(a, b); };
  const back = {
    mr_hc_stamp: s => once(cut(s, "\n  -- v1275", "from public.mr_hc_actions a), '')"), "''))", "''))"),
    mr_hc_data: s => once(cut(s, "\n  -- v1275", "(a.status = 'dropped' and a.dropped_on >= v_today - 31)),"), ", 'action', m.role = 'chef'", ''),
    mr_hc_review_submit: s => once(cut(s, "\n     -- v1275", "to_char(a.dropped_on, 'YYYY-MM') = v_ym),"), " - 'certs' - 'actions'", " - 'certs'")
  };
  for (const [name, sig] of [['mr_hc_stamp', 'mr_hc_stamp()'], ['mr_hc_data', 'mr_hc_data(jsonb)'], ['mr_hc_review_submit', 'mr_hc_review_submit(jsonb)']]) {
    const now = await prosrc(q, sig);
    assert.equal(now, bodyOf(ACT, name), name + ' is the migration’s body');
    assert.ok(now.includes('mr_hc_actions'), name + ' reads the actions');
    assert.equal(back[name](now), bodyOf(HC, name), name + ': only the v1275 lines differ from v1273');
  }
});

test('who may write: the Head Chefs only; GM, CEO and AM look (the same list), a store manager and a crew cannot even look', async () => {
  const { call, ok } = await setup();
  for (const e of ['E2', 'E1', 'E5']) {
    const r = await call(e, add());
    assert.deepEqual([r.status, r.body.error], [403, 'forbidden'], e + ' cannot write');
  }
  const a = await ok('E10', add());
  for (const e of ['E10', 'E11', 'E2', 'E1', 'E5']) {
    const d = await ok(e, { action: 'hc_data' });
    assert.equal(d.actions.length, 1, e + ' sees the action'); assert.equal(d.actions[0].note, '天ぷらの衣の量を量る');
    assert.equal(d.perms.action, ['E10', 'E11'].includes(e), e + ' perms.action');
  }
  for (const e of ['E13', 'E17']) assert.equal((await call(e, { action: 'hc_data' })).status === 200, false, e + ' cannot look');
  assert.deepEqual([a.status, a.started_on, a.day, a.version, a.author_name], ['todo', null, TODAY, 1, 'Chef Test']);
  // another Head Chef can move it along (the store’s work); the last one who changed it is kept
  const s = await ok('E11', { action: 'hc_action', op: 'start', id: a.id, expect_version: 1 });
  assert.deepEqual([s.status, s.started_on, s.version, s.updated_by, s.author_name], ['doing', TODAY, 2, 'Corp Chef', 'Chef Test']);
});

test('adding: the store in the master, a kind of the 6, a check date from today to 120 days, today or later; one row for a double tap; another person’s id is refused', async () => {
  const { call, ok, q } = await setup();
  for (const [o, why] of [[{ store_id: 'F09' }, 'a closed store'], [{ store_id: 'F99' }, 'not in the master'], [{ kind: 'cook' }, 'a kind not offered'], [{ due: '2026-12-17' }, 'yesterday'],
    [{ due: '2027-04-18' }, '121 days'], [{ due: '2026-02-30' }, 'not a date'], [{ start: 'soon' }, 'start'], [{ note: 'x'.repeat(121) }, 'a note too long'], [{ client_id: 'abc' }, 'not a uuid']]) {
    const r = await call('E10', add(o));
    assert.equal(r.status, 400, why);
  }
  assert.equal((await ok('E10', add({ due: '2027-04-17' }))).due, '2027-04-17', '120 days is fine');
  assert.equal((await ok('E10', add({ due: TODAY, start: 'now' }))).status, 'doing', 'today, started today');
  const cid = randomUUID();
  const a1 = await ok('E10', add({ client_id: cid }));
  const a2 = await ok('E10', add({ client_id: cid, note: '押し直し' }));
  assert.deepEqual([a2.id, a2.existing, a2.note], [a1.id, true, a1.note], 'the second tap returns the first');
  assert.equal((await call('E11', add({ client_id: cid }))).status, 409, 'another Head Chef cannot use that id');
  assert.equal((await q(`select count(*)::int as n from mr_hc_actions where client_id = $1`, [cid]))[0].n, 1);
  // the SQL refuses the same things when called without the handler
  await assert.rejects(q(`select public.mr_hc_action($1::jsonb)`, [JSON.stringify({ actor: (await q(`select user_id from mr_members where emp_id = 'E10'`))[0].user_id, op: 'add', client_id: randomUUID(),
    store_id: 'F02', kind: 'measure', note: 1, due: '2026-12-25', start: 'later' })]), /bad_value/, 'a note that is not text');
  const me = (await q(`select user_id from mr_members where emp_id = 'E10'`))[0].user_id;
  for (const [o, why] of [[{ note: 'x'.repeat(121) }, 'a note too long is refused, not cut'], [{ kind: 'cook' }, 'a kind not offered'], [{ start: 'soon' }, 'start']]) {
    const b = Object.assign({ actor: me, op: 'add', client_id: randomUUID(), store_id: 'F02', kind: 'measure', note: '', due: '2026-12-25', start: 'later' }, o);
    await assert.rejects(q(`select public.mr_hc_action($1::jsonb)`, [JSON.stringify(b)]), /bad_value/, why);
  }
  assert.equal((await q(`select count(*)::int as n from mr_hc_actions where length(note) >= 120`))[0].n, 0, 'nothing was written cut');
});

test('the states: not started → doing → done (+ result, back to doing); drop from not started or doing; other moves are refused; an old version writes nothing', async () => {
  const { call, ok, q } = await setup();
  const a = await ok('E10', add());
  const st = (op, ver, o = {}) => call('E10', { action: 'hc_action', op, id: a.id, expect_version: ver, ...o });
  assert.deepEqual([(await st('reopen', 1)).status, (await st('reopen', 1)).body.error], [409, 'bad_state'], 'not done yet');
  assert.equal((await st('result', 1, { result: 'better' })).body.error, 'bad_state', 'a result only when done');
  assert.equal((await st('start', 0)).body.error, 'conflict', 'an old version');
  assert.equal((await q(`select status, version from mr_hc_actions where id = $1`, [a.id]))[0].status, 'todo', 'nothing written');
  let r = (await st('start', 1)).body; assert.deepEqual([r.status, r.version], ['doing', 2]);
  assert.equal((await st('start', 2)).body.error, 'bad_state', 'already doing');
  r = (await st('done', 2)).body; assert.deepEqual([r.status, r.done_on, r.version], ['done', TODAY, 3]);
  assert.equal((await st('drop', 3)).body.error, 'bad_state', 'done is not dropped');
  assert.equal((await st('result', 3, { result: 'maybe' })).status, 400);
  assert.equal((await st('result', 3, { result: 'better', result_note: 'y'.repeat(201) })).status, 400);
  r = (await st('result', 3, { result: 'better', result_note: '1 割安くなった' })).body; assert.deepEqual([r.result, r.result_note, r.version], ['better', '1 割安くなった', 4]);
  r = (await st('result', 4, { result: 'better', result_note: '1 割安くなった' })).body; assert.deepEqual([r.unchanged, r.version], [true, 4], 'the same result again: unchanged');
  r = (await st('reopen', 4)).body; assert.deepEqual([r.status, r.done_on, r.result, r.result_note, r.version], ['doing', null, null, '', 5]);
  r = (await st('drop', 5)).body; assert.deepEqual([r.status, r.dropped_on], ['dropped', TODAY]);
  assert.equal((await st('start', 6)).body.error, 'bad_state', 'a dropped action stays dropped');
  assert.equal((await call('E10', { action: 'hc_action', op: 'start', id: randomUUID(), expect_version: 1 })).status, 404);
  const ev = await q(`select kind from mr_hc_events where data->>'id' = $1 order by id`, [a.id]);
  assert.deepEqual(ev.map(x => x.kind), ['action_add', 'action_start', 'action_done', 'action_result', 'action_reopen', 'action_drop'], 'who did what is kept (not the unchanged one)');
  // the table refuses an impossible row even from the service role
  await assert.rejects(q(`update mr_hc_actions set status = 'done' where id = $1`, [a.id]), /mr_hc_actions_done|check/);
});

test('the dashboard data: open ones, done within 200 days, dropped within 31 days; the stamp changes with an action, so a review made before it is stale_data', async () => {
  const { call, ok, q } = await setup();
  const a = await ok('E10', add()), b = await ok('E10', add({ start: 'now' })), c = await ok('E10', add()), d = await ok('E10', add());
  await ok('E10', { action: 'hc_action', op: 'done', id: b.id, expect_version: 1 });
  await ok('E10', { action: 'hc_action', op: 'drop', id: c.id, expect_version: 1 });
  await q(`update mr_hc_actions set status = 'done', day = date '2026-05-01', due = date '2026-05-08', started_on = date '2026-05-01', done_on = date '2026-05-10' where id = $1`, [d.id]);   // added and done in May (222 days ago)
  let ids = (await ok('E10', { action: 'hc_data' })).actions.map(x => x.id).sort();
  assert.deepEqual(ids, [a.id, b.id, c.id].sort(), 'the old done one is not sent');
  await q(`update mr_hc_actions set dropped_on = date '2026-11-10' where id = $1`, [c.id]);   // 38 days ago
  ids = (await ok('E10', { action: 'hc_data' })).actions.map(x => x.id).sort();
  assert.deepEqual(ids, [a.id, b.id].sort(), 'the old dropped one is not sent');
  // the stamp: an action changed after the numbers were read → the submission is refused, nothing written
  const s0 = (await ok('E10', { action: 'hc_data' })).stamp;
  await ok('E10', { action: 'hc_review_save', ym: '2026-12', expect_version: 0, body: { summary: '所見', consult: 'none' } });
  await ok('E10', { action: 'hc_action', op: 'start', id: a.id, expect_version: 1 });
  const s1 = (await ok('E10', { action: 'hc_data' })).stamp;
  assert.notEqual(s1, s0);
  const snap = { v: 1, ym: '2026-12', at: '2026-12-18T20:00:00Z', mode: 'flash', period: { from: '2026-12-01', to: '2026-12-17', days: 17 }, company: { act: 30 }, stores: [], score: { total: 10, max: 100 } };
  assert.equal((await call('E10', { action: 'hc_review_submit', ym: '2026-12', expect_version: 1, stamp: s0, snapshot: snap })).body.error, 'stale_data');
  assert.equal((await q(`select count(*)::int as n from mr_hc_submissions`))[0].n, 0);
  // with the stamp read now: the version carries the actions (open now, and those added, done or dropped in the month); the screen cannot send its own
  const sub = await ok('E10', { action: 'hc_review_submit', ym: '2026-12', expect_version: 1, stamp: s1, snapshot: { ...snap, actions: [{ id: 'fake' }] } });
  assert.equal(sub.submitted_no, 1);
  const kept = (await q(`select snapshot from mr_hc_submissions where no = 1`))[0].snapshot;
  assert.deepEqual(kept.actions.map(x => x.id).sort(), [a.id, b.id, c.id].sort(), 'open, done this month, dropped this month (the old done one is not)');
  assert.ok(!kept.actions.some(x => x.id === 'fake'));
  // later changes do not change the version
  await ok('E10', { action: 'hc_action', op: 'done', id: a.id, expect_version: 2 });
  const again = (await q(`select snapshot from mr_hc_submissions where no = 1`))[0].snapshot;
  assert.equal(again.actions.find(x => x.id === a.id).status, 'doing');
  // the manager sees it on the version (hc_review_get) as it was
  const g = await ok('E2', { action: 'hc_review_get', ym: '2026-12', author: (await q(`select user_id from mr_members where emp_id = 'E10'`))[0].user_id });
  assert.ok(Array.isArray(g.submissions[0].snapshot.actions));
});

test('the rollback: stops while there is an action (nothing changes); with none, it puts v1273 back exactly and removes only what v1275 added', async () => {
  const { pg, ok, q } = await setup();
  const a = await ok('E10', add());
  await pg.exec('reset role');
  await assert.rejects(pg.exec(RB), /やることがあるので止めました/);
  await pg.exec('set role service_role');
  assert.equal((await q(`select count(*)::int as n from mr_hc_actions`))[0].n, 1, 'nothing removed');
  assert.ok((await prosrc(q, 'mr_hc_data(jsonb)')).includes('mr_hc_actions'), 'still v1275');
  await q(`delete from mr_hc_actions where id = $1`, [a.id]);
  await pg.exec('reset role'); await pg.exec(RB); await pg.exec(RB); await pg.exec('set role service_role');   // twice
  assert.equal((await q(`select to_regclass('public.mr_hc_actions') as t`))[0].t, null);
  assert.equal((await q(`select to_regprocedure('public.mr_hc_action(jsonb)') as f`))[0].f, null);
  for (const [name, sig] of [['mr_hc_stamp', 'mr_hc_stamp()'], ['mr_hc_data', 'mr_hc_data(jsonb)'], ['mr_hc_review_submit', 'mr_hc_review_submit(jsonb)']])
    assert.equal(await prosrc(q, sig), bodyOf(HC, name), name + ' is the v1273 body again');
  const d = await ok('E10', { action: 'hc_data' });
  assert.deepEqual([d.actions, d.perms.action], [undefined, undefined], 'v1273 again');
  for (const role of ['anon', 'authenticated']) {
    await pg.exec('reset role'); await pg.exec('set role ' + role);
    await assert.rejects(pg.query(`select public.mr_hc_data('{}'::jsonb)`), /permission denied/, 'the restored functions keep their rights');
  }
  await pg.exec('reset role'); await pg.exec(ACT); await pg.exec('set role service_role');   // and in again
  assert.equal((await ok('E10', add())).status, 'todo');
});

test('the handler shapes: only the 6 kinds and the ops, ids are UUIDs, a version is a number, text too long is refused (not cut), unknown keys dropped; the snapshot never carries actions from the screen', () => {
  const cid = randomUUID(), id = randomUUID();
  assert.deepEqual(normHcAction({ op: 'add', client_id: cid.toUpperCase(), store_id: 'F02', kind: 'vendor', note: '値段を聞く', due: '2026-12-25', start: 'now', extra: 1 }),
    { op: 'add', client_id: cid, store_id: 'F02', kind: 'vendor', note: '値段を聞く', due: '2026-12-25', start: 'now' });
  assert.deepEqual(normHcAction({ op: 'result', id, expect_version: 3, result: 'same', result_note: 'ok', note: 'dropped' }), { op: 'result', id, expect_version: 3, result: 'same', result_note: 'ok' });
  assert.deepEqual(normHcAction({ op: 'start', id, expect_version: 1, result: 'better' }), { op: 'start', id, expect_version: 1 });
  for (const b of [{ op: 'delete', id, expect_version: 1 }, { op: 'start', id: 'x', expect_version: 1 }, { op: 'start', id, expect_version: '1' }, { op: 'add', client_id: cid, store_id: 'F 2', kind: 'measure', due: '2026-12-25', start: 'now' },
    { op: 'add', client_id: cid, store_id: 'F02', kind: 'measure', due: '2026-12-25', start: 'now', note: 'x'.repeat(121) }, { op: 'result', id, expect_version: 1, result: 'good' },
    { op: 'add', client_id: cid, store_id: 'F02', kind: 'cook', due: '2026-12-25', start: 'now' }, { op: 'add', client_id: cid, store_id: 'F02', kind: 'measure', due: '2026-12-25', start: 'soon' },
    { op: 'result', id, expect_version: 1, result: 'better', result_note: 'x'.repeat(201) }])
    assert.throws(() => normHcAction(b), /bad_value/, JSON.stringify(b).slice(0, 60));
  const s = normHcSnap({ v: 1, ym: '2026-12', mode: 'flash', period: {}, company: {}, stores: [], score: { total: 1, max: 100 }, actions: [{ id: 'x' }] }, '2026-12');
  assert.equal(s.actions, undefined);
});
