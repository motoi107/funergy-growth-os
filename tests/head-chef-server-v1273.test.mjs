// v1273 Head Chef Dashboard と Head Chef レビュー: the server side on synthetic data — the real SQL (all mid-review migrations,
// then 20270108090000) on PGlite and the real handler. The PIN sign-in's mark is a stand-in verifier (the real one is in the
// private 1-file function). Fictional people; store ids like the store master. "Today" is fixed (mr_today) so dates do not drift.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createHandler, hcMissing, normHcPatrol, normHcBody, normHcSnap } from '../supabase/functions/mid-review/handler.mjs';

const { PGlite } = await import(process.env.BOT_PGLITE_MODULE || './runtime/node_modules/@electric-sql/pglite/dist/index.js');
const MIG = ['20261012090000_mid_review.sql', '20261013090000_mid_review_fixes.sql', '20261015090000_mid_review_v2.sql', '20261016090000_mid_review_v2_versions.sql',
  '20261017090000_mid_review_stores_save_fix.sql', '20261018090000_mid_review_scope_gm.sql', '20261102090000_mid_review_live.sql'];
const mig = f => fs.readFileSync(new URL('../supabase/migrations/' + f, import.meta.url), 'utf8');
const HC = fs.readFileSync(process.env.HC_SQL || new URL('../supabase/migrations/20270108090000_mr_head_chef.sql', import.meta.url), 'utf8');
const TODAY = '2026-12-18';
const U = { ceo: '00000000-0000-4000-8000-0000000000c1', gm: '00000000-0000-4000-8000-0000000000c2' };
const EMPLOYEES = [['E1', 'CEO Test', 'ceo', 'CEO'], ['E2', 'GM Test', 'gm', 'General Manager'], ['E5', 'AM Test', 'am', 'Area Manager'],
  ['E10', 'Chef Test', 'chef', 'Head Chef'], ['E11', 'Corp Chef', 'chef', 'Corporate Chef'], ['E12', 'Server Lead', 'g3', 'Server Leader'],
  ['E13', 'Store Mgr', 'g4', 'Store Manager'], ['E14', 'G4 Head Chef', 'g4', 'Head Chef'], ['E17', 'Crew Kid', 'crew', 'Server'], ['E18', 'Gone Chef', 'chef', 'Head Chef', '退職']];

async function setup({ apply = true, chefs = ['E10', 'E11'] } = {}) {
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
  for (const [id, name, role, title, status = '在籍'] of EMPLOYEES)
    await pg.query('insert into employees(id, name, role, title, status) values($1,$2,$3,$4,$5)', [id, name, role, title, status]);
  for (const [k, r, e] of [['ceo', 'ceo', 'E1'], ['gm', 'gm', 'E2']]) await pg.query('insert into manager_auth(user_id, role, emp_id) values($1,$2,$3)', [U[k], r, e]);
  for (const f of MIG) await pg.exec(mig(f));
  await pg.exec(`create or replace function public.mr_today(p_env text) returns date language sql stable as $$ select date '${TODAY}' $$;`);
  if (apply) await pg.exec(HC);
  await pg.exec('set role service_role');
  const db = { async rpc(name, p) { const r = await pg.query(`select public.${name}($1::jsonb) as v`, [JSON.stringify(p ?? {})]); return r.rows[0].v; } };
  const fetch = async () => { throw new Error('no network'); };
  const env = k => ({ SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'service', SUPABASE_ANON_KEY: 'anon-key' })[k];
  const verifyPin = async tok => { const m = /^pin-(E\d+)$/.exec(tok); return m ? { emp_id: m[1] } : null; };
  const h = createHandler({ env, fetch, db, verifyPin });
  const call = async (emp, body) => {
    const r = await h(new Request('https://fn.test', { method: 'POST', headers: { authorization: 'Bearer anon-key' }, body: JSON.stringify({ ...body, pin_session: 'pin-' + emp }) }));
    return { status: r.status, body: await r.json() };
  };
  const ok = async (emp, body) => { const r = await call(emp, body); assert.equal(r.status, 200, emp + ' ' + body.action + ' ' + JSON.stringify(r.body)); return r.body; };
  const q = async (sql, p = []) => { await pg.exec('reset role'); try { return (await pg.query(sql, p)).rows; } finally { await pg.exec('set role service_role'); } };
  // The GM chooses the Head Chefs in 担当・閲覧設定 (the mid-review's own way)
  for (const e of chefs) await ok('E2', { action: 'chef_save', emp_id: e, on: true });
  // the mark of the records and settings the screen read (hc_data); a submission carries it
  const stamp = async (emp = 'E10') => (await ok(emp, { action: 'hc_data' })).stamp;
  return { pg, h, call, ok, q, stamp };
}
const patrol = (o = {}) => ({ client_id: randomUUID(), store_id: 'F04-K', day: '2026-12-15', decision: 'change',
  summary: '盛り付け前に計量へ変更', facts: '標準 80g・10 食の平均 86g', done: '計量台を盛り付け台の横に移した', next_date: '2026-12-22',
  next_what: 'ランチとディナーで 5 食ずつ量る', next_how: '平均 80g±3g', ...o });
const snap = (o = {}) => ({ v: 1, ym: '2026-12', at: '2026-12-18T20:00:00Z', mode: 'flash', period: { from: '2026-12-01', to: '2026-12-17', days: 17 },
  company: { act: 31.2, tgt: 31.0, diff: 0.2 }, stores: [{ id: 'F04-K', act: 33.6, tgt: 32.0, diff: 1.6 }], score: { total: 25, max: 100 }, ...o });

test('the migration: needs the mid-review SQL first, runs twice the same, and the new tables and functions are for service_role only', async () => {
  const bare = new PGlite();
  await assert.rejects(bare.exec(HC), /先に 20261102090000/);
  const { pg, q } = await setup();
  await pg.exec('reset role'); await pg.exec(HC); await pg.exec('set role service_role');   // twice
  const rls = await q(`select relname, relrowsecurity from pg_class where relname like 'mr_hc_%' and relkind = 'r' order by 1`);
  assert.equal(rls.length, 6); assert.ok(rls.every(r => r.relrowsecurity));
  for (const role of ['anon', 'authenticated']) {
    await pg.exec('reset role'); await pg.exec('set role ' + role);
    await assert.rejects(pg.query('select * from public.mr_hc_patrols'), /permission denied/);
    await assert.rejects(pg.query(`select public.mr_hc_data('{}'::jsonb)`), /permission denied/);
  }
  await pg.exec('reset role'); await pg.exec('set role service_role');
});

test('who may use it: the Head Chefs chosen in the settings write; CEO, GM and AM look; a G4 with the Head Chef title who was not chosen, a store manager and a crew cannot', async () => {
  const { call, ok, q } = await setup();
  const d = await ok('E10', { action: 'hc_data' });
  assert.equal(d.me.role, 'chef'); assert.equal(d.perms.patrol, true); assert.equal(d.perms.settings, false);
  assert.deepEqual(d.stores.map(s => s.id), ['F01', 'F02', 'F04-K']);   // the closed store is not listed
  for (const e of ['E1', 'E2', 'E5']) {
    const x = await ok(e, { action: 'hc_data' });
    assert.equal(x.perms.patrol, false, e);
    assert.equal((await call(e, { action: 'hc_patrol_save', patrol: patrol() })).status, 403, e + ' cannot write a patrol record');
  }
  assert.equal((await ok('E2', { action: 'hc_data' })).perms.settings, true);
  assert.equal((await ok('E5', { action: 'hc_data' })).perms.settings, false);
  for (const e of ['E14', 'E13', 'E12', 'E17']) assert.equal((await call(e, { action: 'hc_data' })).status, 403, e + ' is not a member of the review');
  // a Head Chef taken out by the GM, or who resigned, is out at once
  await ok('E2', { action: 'chef_save', emp_id: 'E11', on: false });
  assert.equal((await call('E11', { action: 'hc_data' })).status, 403);
  await q(`update employees set status='退職' where id='E10'`);
  assert.equal((await call('E10', { action: 'hc_data' })).status, 403);
});

test('a patrol record: the rules for 変える・確認する・続ける, a date not in the future, a store in the master, one row for a double tap', async () => {
  const { call, ok, q } = await setup();
  const bad = async o => (await call('E10', { action: 'hc_patrol_save', patrol: patrol(o) })).status;
  assert.equal(await bad({ next_date: '' }), 400, '変える needs the next check');
  assert.equal(await bad({ decision: 'check', next_how: '' }), 400, '確認する needs how to judge');
  assert.equal(await bad({ day: '2026-12-19' }), 400, 'not a future day');
  assert.equal(await bad({ store_id: 'F09' }), 400, 'a closed store');
  assert.equal(await bad({ store_id: 'X99' }), 400);
  assert.equal(await bad({ summary: 'あ'.repeat(121) }), 400, 'too long is refused, not cut');
  assert.equal(await bad({ next_date: '2026-12-10' }), 400, 'the next check is not before the patrol');
  assert.equal(await bad({ extra: { recipe: [{ dish: 'x'.repeat(61) }] } }), 400);
  // 続ける may have no next check; with a date it needs what to check
  const keep = await ok('E10', { action: 'hc_patrol_save', patrol: patrol({ store_id: 'F01', decision: 'keep', summary: '今のやり方を続ける', next_date: '', next_what: '', next_how: '' }) });
  assert.equal(keep.next_date, null);
  assert.equal(await bad({ store_id: 'F01', decision: 'keep', next_what: '' }), 400);
  // the same client_id twice (a double tap or a resend) makes one row
  const p = patrol({ extra: { recipe: [{ dish: 'Take', std: '80g', measured: '86g', ok: false }, { dish: '', std: '', measured: '', ok: null }], notes: ' ' } });
  const a = await ok('E10', { action: 'hc_patrol_save', patrol: p });
  const b = await ok('E10', { action: 'hc_patrol_save', patrol: p });
  assert.equal(a.id, b.id); assert.equal(b.existing, true);
  assert.deepEqual(a.extra, { recipe: [{ dish: 'Take', std: '80g', measured: '86g', ok: false }] }, 'empty rows and blank notes are dropped');
  assert.equal((await q(`select count(*)::int n from mr_hc_patrols where client_id = $1`, [p.client_id]))[0].n, 1);
});

test('editing: only the person who wrote it, only on the version read, the store does not change', async () => {
  const { call, ok } = await setup();
  const a = await ok('E10', { action: 'hc_patrol_save', patrol: patrol() });
  const edit = o => ({ action: 'hc_patrol_save', patrol: { ...patrol(), client_id: undefined, id: a.id, expect_version: 1, ...o } });
  assert.equal((await call('E11', edit())).status, 403, 'another Head Chef cannot change it');
  const e1 = await ok('E10', edit({ summary: '盛り付け前に計量（直した）' }));
  assert.equal(e1.version, 2);
  assert.equal((await call('E10', edit({ summary: '古い画面から' }))).status, 409, 'the version read is old → conflict, nothing written');
  assert.equal((await call('E10', edit({ expect_version: 2, store_id: 'F02' }))).status, 400);
  const d = await ok('E5', { action: 'hc_data' });
  assert.equal(d.patrols.find(x => x.id === a.id).summary, '盛り付け前に計量（直した）');
  assert.equal(d.patrols.find(x => x.id === a.id).mine, false, 'the AM did not write it');
});

test('what to check next carries over months until it is improved; another record does not close it; a closed item cannot be followed again', async () => {
  const { call, ok } = await setup();
  const nov = await ok('E10', { action: 'hc_patrol_save', patrol: patrol({ day: '2026-11-20', next_date: '2026-11-27' }) });
  const other = await ok('E10', { action: 'hc_patrol_save', patrol: patrol({ day: '2026-12-01', decision: 'check', summary: '別の件：揚げ油の交換', next_date: '2026-12-08', next_what: '油の色', next_how: '色見本 3 以下' }) });
  // a December record that continues November's item (still open, the next date moves)
  const cont = await ok('E10', { action: 'hc_patrol_save', patrol: patrol({ day: '2026-12-05', decision: 'keep', summary: '計量は続いている', next_date: '', next_what: '', next_how: '',
    follow: [{ of: nov.id, state: 'continue', result: 'ランチ 84g・ディナー 82g', next_date: '2026-12-15' }] }) });
  assert.equal(cont.follow[0].next_date, '2026-12-15');
  // following the same item twice in one record, another store's item, or a record written later is refused
  assert.equal((await call('E10', { action: 'hc_patrol_save', patrol: patrol({ follow: [{ of: nov.id, state: 'improved', result: 'x' }, { of: nov.id, state: 'improved', result: 'y' }] }) })).status, 400);
  const f01 = await ok('E10', { action: 'hc_patrol_save', patrol: patrol({ store_id: 'F01', day: '2026-12-02' }) });
  assert.equal((await call('E10', { action: 'hc_patrol_save', patrol: patrol({ follow: [{ of: f01.id, state: 'improved', result: 'x' }] }) })).status, 400);
  assert.equal((await call('E10', { action: 'hc_patrol_save', patrol: patrol({ day: '2026-11-25', follow: [{ of: other.id, state: 'improved', result: 'x' }] }) })).status, 400, 'an item from a later day');
  // improved closes it; following it again is 409 closed; the other item stays open
  const done = await ok('E10', { action: 'hc_patrol_save', patrol: patrol({ day: '2026-12-16', decision: 'keep', summary: '平均 80g に戻った', next_date: '', next_what: '', next_how: '',
    follow: [{ of: nov.id, state: 'improved', result: '10 食の平均 80.4g' }] }) });
  const again = await call('E10', { action: 'hc_patrol_save', patrol: patrol({ follow: [{ of: nov.id, state: 'continue', result: 'x', next_date: '2026-12-20' }] }) });
  assert.equal(again.status, 409); assert.equal(again.body.error, 'closed');
  // the item cannot be deleted while a later record follows it; deleting the closing record opens it again
  const del = await call('E10', { action: 'hc_patrol_delete', id: nov.id, expect_version: 1 });
  assert.equal(del.status, 409); assert.equal(del.body.error, 'referenced');
  await ok('E10', { action: 'hc_patrol_delete', id: done.id, expect_version: 1 });
  await ok('E10', { action: 'hc_patrol_save', patrol: patrol({ day: '2026-12-17', decision: 'keep', summary: 'もう一度', next_date: '', next_what: '', next_how: '',
    follow: [{ of: nov.id, state: 'improved', result: '平均 80.1g' }] }) });
  assert.ok(!(await ok('E5', { action: 'hc_data' })).patrols.some(x => x.id === done.id), 'a deleted record is not listed');
  // the Corporate Chef cannot delete what the Head Chef wrote
  assert.equal((await call('E11', { action: 'hc_patrol_delete', id: other.id, expect_version: 1 })).status, 403);
});

test('the score settings: GM and CEO only, on the version read, confirmed with who and when; bad values refused; the split of the food cost target', async () => {
  const { call, ok } = await setup();
  const score = { items: { cost: { alloc: 10, rule: { type: 'diff', full: 0, zero: 2 } }, recipe: { alloc: 15, rule: { type: 'ratio' } }, dev: { alloc: 20, rule: { type: 'count', full: null } } }, confirmed: false, note: '初期設定' };
  for (const e of ['E5', 'E10']) assert.equal((await call(e, { action: 'hc_settings_save', key: 'score', value: score, expect_version: 0 })).status, 403, e);
  const s1 = await ok('E2', { action: 'hc_settings_save', key: 'score', value: score, expect_version: 0 });
  assert.equal(s1.version, 1);
  assert.equal((await call('E1', { action: 'hc_settings_save', key: 'score', value: score, expect_version: 0 })).status, 409, 'an old version');
  const s2 = await ok('E1', { action: 'hc_settings_save', key: 'score', value: { ...score, confirmed: true }, expect_version: 1 });
  assert.equal(s2.value.confirmed_by, 'CEO Test'); assert.ok(s2.value.confirmed_at);
  const same = await ok('E2', { action: 'hc_settings_save', key: 'score', value: { ...score, confirmed: true }, expect_version: 2 });
  assert.equal(same.unchanged, true); assert.equal(same.value.confirmed_by, 'CEO Test', 'saving the same confirmed rule keeps who confirmed it');
  assert.equal((await call('E2', { action: 'hc_settings_save', key: 'score', value: { items: { cost: { alloc: 101, rule: { type: 'diff' } } } }, expect_version: 2 })).status, 400);
  assert.equal((await call('E2', { action: 'hc_settings_save', key: 'score', value: { items: { bonus: { alloc: 5, rule: { type: 'diff' } } } }, expect_version: 2 })).status, 400);
  const sp = await ok('E2', { action: 'hc_settings_save', key: 'split', value: { stores: { 'F04-K': { food: 25, bev: 7 }, F01: { food: null, bev: null } } }, expect_version: 0 });
  assert.deepEqual(sp.value, { stores: { 'F04-K': { food: 25, bev: 7 } } }, 'an empty split is dropped (nothing guessed)');
  assert.equal((await call('E2', { action: 'hc_settings_save', key: 'split', value: { stores: { F01: { food: 120 } } }, expect_version: 1 })).status, 400);
  const d = await ok('E10', { action: 'hc_data' });
  assert.equal(d.settings.score.version, 2); assert.equal(d.settings.split.value.stores['F04-K'].food, 25);
});

test('the Head Chef review: draft on the version read, the missing items, submit, records copied into the version, resubmit makes a new version, the old one is kept', async () => {
  const { call, ok, stamp } = await setup();
  const YM = '2026-12';
  const p1 = await ok('E10', { action: 'hc_patrol_save', patrol: patrol() });
  const body = { summary: '', consult: '', stores: { 'F04-K': { note: '計量を始めた' } } };
  const s1 = await ok('E10', { action: 'hc_review_save', ym: YM, expect_version: 0, body });
  assert.equal(s1.version, 1);
  assert.equal((await call('E10', { action: 'hc_review_save', ym: YM, expect_version: 0, body })).status, 409, 'another tab saved first');
  const miss = await call('E10', { action: 'hc_review_submit', ym: YM, expect_version: 1, stamp: await stamp(), snapshot: snap() });
  assert.equal(miss.status, 422); assert.deepEqual(miss.body.missing, ['summary', 'consult']);
  assert.deepEqual(hcMissing({ summary: '', consult: '' }), ['summary', 'consult'], 'the handler (and the screen) use the same rule');
  await ok('E10', { action: 'hc_review_save', ym: YM, expect_version: 1, body: { ...body, summary: '全社は目標に近い。Kaimuki は量の超過', consult: 'yes', consult_text: '' } });
  assert.deepEqual((await call('E10', { action: 'hc_review_submit', ym: YM, expect_version: 2, stamp: await stamp(), snapshot: snap() })).body.missing, ['consult:text']);
  await ok('E10', { action: 'hc_review_save', ym: YM, expect_version: 2, body: { ...body, summary: '全社は目標に近い。Kaimuki は量の超過', consult: 'none' } });
  assert.equal((await call('E10', { action: 'hc_review_submit', ym: YM, expect_version: 3, stamp: await stamp(), snapshot: snap({ ym: '2026-11' }) })).status, 400, 'the numbers of another month');
  assert.equal((await call('E10', { action: 'hc_review_submit', ym: YM, expect_version: 3, snapshot: snap() })).status, 400, 'no stamp: the screen must say which records it read');
  const sub = await ok('E10', { action: 'hc_review_submit', ym: YM, expect_version: 3, stamp: await stamp(), snapshot: snap() });
  assert.equal(sub.submitted_no, 1);
  // a double tap / the same content again: no new version
  const dup = await call('E10', { action: 'hc_review_submit', ym: YM, expect_version: 3, stamp: await stamp(), snapshot: snap({ at: '2026-12-18T20:00:05Z' }) });
  assert.equal(dup.status, 409); assert.equal(dup.body.error, 'unchanged');
  // the record is edited later: version 1 keeps what it was
  await ok('E10', { action: 'hc_patrol_save', patrol: { ...patrol(), client_id: undefined, id: p1.id, expect_version: 1, summary: 'あとで直した' } });
  const g1 = await ok('E5', { action: 'hc_review_get', ym: YM, author: (await ok('E10', { action: 'hc_data' })).me.user });
  assert.equal(g1.submissions.length, 1);
  assert.equal(g1.submissions[0].snapshot.records[0].summary, '盛り付け前に計量へ変更', 'the submitted version does not change');
  assert.equal(g1.submissions[0].snapshot.latest['F04-K'].decision, 'change');
  assert.equal(g1.body.summary, '全社は目標に近い。Kaimuki は量の超過', 'a viewer sees the submitted body');
  // a change after submitting: the viewer still sees version 1 until it is submitted again
  await ok('E10', { action: 'hc_review_save', ym: YM, expect_version: 3, body: { ...body, summary: '書き直した所見', consult: 'none' } });
  assert.equal((await ok('E2', { action: 'hc_review_get', ym: YM, author: g1.review.author })).body.summary, '全社は目標に近い。Kaimuki は量の超過');
  assert.equal((await ok('E10', { action: 'hc_review_get', ym: YM })).review.edited, true);
  const sub2 = await ok('E10', { action: 'hc_review_submit', ym: YM, expect_version: 4, stamp: await stamp(), snapshot: snap({ company: { act: 31.0, tgt: 31.0, diff: 0 } }) });
  assert.equal(sub2.submitted_no, 2);
  const g2 = await ok('E2', { action: 'hc_review_get', ym: YM, author: g1.review.author });
  assert.deepEqual(g2.submissions.map(s => s.no), [2, 1]);
  assert.equal(g2.submissions[1].body.summary, '全社は目標に近い。Kaimuki は量の超過');
  assert.equal(g2.submissions[0].snapshot.records[0].summary, 'あとで直した');
  // nobody else writes the body: the GM cannot save, the other Head Chef saves only into their own report
  assert.equal((await call('E2', { action: 'hc_review_save', ym: YM, expect_version: 0, body })).status, 403);
  await ok('E11', { action: 'hc_review_save', ym: YM, expect_version: 0, body: { summary: '別の人の下書き' } });
  assert.equal((await ok('E10', { action: 'hc_review_get', ym: YM })).body.summary, '書き直した所見');
  const list = await ok('E5', { action: 'hc_review_list', ym: YM });
  assert.deepEqual(list.reviews.map(r => [r.author_name, r.status, r.submitted_no]).sort(), [['Chef Test', 'submitted', 2], ['Corp Chef', 'draft', 0]]);
});

test('replies, done and confirm: the managers reply, the Head Chef adds notes, both mark done, AM/GM/CEO confirm on the version they saw, GM/CEO take it back', async () => {
  const { call, ok, stamp } = await setup();
  const YM = '2026-12', me = (await ok('E10', { action: 'hc_data' })).me.user;
  const post = (emp, o) => call(emp, { action: 'hc_post', ym: YM, author: me, kind: 'reply', target: 'store:F04-K', text: '確認しました', client_id: randomUUID(), sub_no: 1, ...o });
  await ok('E10', { action: 'hc_review_save', ym: YM, expect_version: 0, body: { summary: '所見', consult: 'none' } });
  assert.equal((await post('E5')).status, 409, 'nothing submitted yet');
  await ok('E10', { action: 'hc_review_submit', ym: YM, expect_version: 1, stamp: await stamp(), snapshot: snap() });
  const cid = randomUUID();
  const r1 = await post('E5', { client_id: cid, decision: 'followup', due: '2026-12-22' });
  assert.equal(r1.status, 200); assert.equal(r1.body.role, 'am'); assert.equal(r1.body.sub_no, 1);
  assert.equal((await post('E5', { client_id: cid })).body.existing, true, 'the same client_id is one reply');
  assert.equal((await post('E10')).status, 403, 'the Head Chef does not reply to their own report');
  assert.equal((await post('E10', { kind: 'note', text: '補足：来週もう一度量る' })).status, 200);
  assert.equal((await post('E5', { kind: 'note' })).status, 403);
  assert.equal((await post('E10', { kind: 'done', text: '計量台を移した' })).status, 200);
  assert.equal((await post('E2', { kind: 'done', text: '本部で確認' })).status, 200);
  assert.equal((await post('E5', { kind: 'note', decision: 'modify' })).status, 403);
  assert.equal((await post('E5', { sub_no: 2 })).status, 400, 'a version that does not exist');
  assert.equal((await post('E5', { sub_no: undefined })).status, 400, 'the version on the screen is always sent');
  assert.equal((await post('E5', { sub_no: 0 })).status, 400);
  assert.equal((await post('E5', { target: 'store:F04-K<' })).status, 400);
  // confirm on the version seen; a newer one arrived → new_version
  await ok('E10', { action: 'hc_review_save', ym: YM, expect_version: 1, body: { summary: '所見 2', consult: 'none' } });
  const s2 = await ok('E10', { action: 'hc_review_submit', ym: YM, expect_version: 2, stamp: await stamp(), snapshot: snap() });
  assert.equal(s2.state_ver, 2);
  const c1 = await call('E5', { action: 'hc_confirm', ym: YM, author: me, expect_no: 1, expect_state: 1 });
  assert.equal(c1.status, 409); assert.equal(c1.body.error, 'new_version');
  assert.equal((await call('E5', { action: 'hc_confirm', ym: YM, author: me, expect_no: 2 })).status, 400, 'the state read is always sent');
  assert.equal((await call('E10', { action: 'hc_confirm', ym: YM, author: me, expect_no: 2, expect_state: 2 })).status, 403, 'the Head Chef does not confirm');
  const c2 = await ok('E5', { action: 'hc_confirm', ym: YM, author: me, expect_no: 2, expect_state: 2 });
  assert.equal(c2.status, 'confirmed'); assert.equal(c2.confirmed_by, 'AM Test'); assert.equal(c2.confirmed_no, 2);
  assert.equal((await ok('E5', { action: 'hc_confirm', ym: YM, author: me, expect_no: 2, expect_state: 2 })).unchanged, true, 'a double tap changes nothing');
  assert.equal((await call('E10', { action: 'hc_review_save', ym: YM, expect_version: 2, body: { summary: 'x', consult: 'none' } })).status, 409, 'locked after confirm');
  assert.equal((await call('E5', { action: 'hc_unconfirm', ym: YM, author: me, expect_no: 2, expect_state: c2.state_ver })).status, 403);
  assert.equal((await call('E1', { action: 'hc_unconfirm', ym: YM, author: me })).status, 400, 'the confirmed version and the state read are always sent');
  assert.equal((await ok('E1', { action: 'hc_unconfirm', ym: YM, author: me, expect_no: 2, expect_state: c2.state_ver })).status, 'submitted');
  const g = await ok('E2', { action: 'hc_review_get', ym: YM, author: me });
  assert.equal(g.replies.length, 4); assert.ok(g.replies.every(x => x.sub_no === 1), 'the replies stay with the version they answered');
  assert.equal(g.perms.reply, true); assert.equal(g.perms.edit, false);
  assert.deepEqual([g.review.confirmed_no, g.review.state_ver], [null, 4]);
});

test('an old screen: a reply stays with the version shown, it cannot confirm a newer version, and it cannot take back a confirmation made later on another device', async () => {
  const { call, ok, stamp } = await setup();
  const YM = '2026-12', me = (await ok('E10', { action: 'hc_data' })).me.user;
  const save = async (ver, summary) => ok('E10', { action: 'hc_review_save', ym: YM, expect_version: ver, body: { summary, consult: 'none' } });
  const submit = async ver => ok('E10', { action: 'hc_review_submit', ym: YM, expect_version: ver, stamp: await stamp(), snapshot: snap() });
  await save(0, '第 1 版の所見'); await submit(1);
  // the AM opens version 1; the GM confirms it; the CEO opens the confirmed version 1 (an old screen kept open)
  const am = await ok('E5', { action: 'hc_review_get', ym: YM, author: me });
  assert.deepEqual([am.review.submitted_no, am.review.state_ver, am.perms.confirm], [1, 1, true]);
  const c = await ok('E2', { action: 'hc_confirm', ym: YM, author: me, expect_no: 1, expect_state: 1 });
  const ceo = await ok('E1', { action: 'hc_review_get', ym: YM, author: me });
  assert.deepEqual([ceo.review.status, ceo.review.confirmed_no, ceo.review.state_ver], ['confirmed', 1, c.state_ver]);
  // the GM takes it back, the Head Chef writes version 2, the GM confirms version 2 on another device
  await ok('E2', { action: 'hc_unconfirm', ym: YM, author: me, expect_no: 1, expect_state: c.state_ver });
  await save(1, '第 2 版の所見'); const v2 = await submit(2);
  assert.equal(v2.submitted_no, 2);
  // the AM's old screen still shows version 1: its reply goes to version 1, its confirm is refused (version 2 was not read)
  const r = await ok('E5', { action: 'hc_post', ym: YM, author: me, kind: 'reply', target: 'review', text: '第 1 版について', client_id: randomUUID(), sub_no: am.review.submitted_no });
  assert.equal(r.sub_no, 1);
  const c1 = await call('E5', { action: 'hc_confirm', ym: YM, author: me, expect_no: am.review.submitted_no, expect_state: am.review.state_ver });
  assert.deepEqual([c1.status, c1.body.error], [409, 'new_version']);
  const gm = await ok('E2', { action: 'hc_review_get', ym: YM, author: me });
  const c2 = await ok('E2', { action: 'hc_confirm', ym: YM, author: me, expect_no: 2, expect_state: gm.review.state_ver });
  assert.equal(c2.confirmed_no, 2);
  // the CEO's old screen (version 1 confirmed) cannot take back the confirmation of version 2
  const u1 = await call('E1', { action: 'hc_unconfirm', ym: YM, author: me, expect_no: ceo.review.confirmed_no, expect_state: ceo.review.state_ver });
  assert.deepEqual([u1.status, u1.body.error], [409, 'stale']);
  const now = await ok('E1', { action: 'hc_review_get', ym: YM, author: me });
  assert.deepEqual([now.review.status, now.review.confirmed_no], ['confirmed', 2], 'version 2 stays confirmed');
  // a confirm from a screen read before someone else confirmed and took it back is refused too
  const before = now.review.state_ver;
  await ok('E1', { action: 'hc_unconfirm', ym: YM, author: me, expect_no: 2, expect_state: before });
  const late = await call('E5', { action: 'hc_confirm', ym: YM, author: me, expect_no: 2, expect_state: gm.review.state_ver });
  assert.deepEqual([late.status, late.body.error], [409, 'stale'], 'the GM took it back after the AM read it');
});

test('a submission carries the mark of the records and settings it was made from: a patrol saved, edited or deleted, or a setting saved in between → stale_data, nothing written', async () => {
  const { call, ok, stamp } = await setup();
  const YM = '2026-12';
  await ok('E10', { action: 'hc_review_save', ym: YM, expect_version: 0, body: { summary: '所見', consult: 'none' } });
  const s0 = await stamp();
  assert.match(s0, /^[0-9a-f]{32}$/); assert.equal(await stamp('E5'), s0, 'the same mark for every viewer');
  const p = await ok('E10', { action: 'hc_patrol_save', patrol: patrol() });
  const s1 = await stamp();
  assert.notEqual(s1, s0, 'a new record');
  const old = await call('E10', { action: 'hc_review_submit', ym: YM, expect_version: 1, stamp: s0, snapshot: snap() });
  assert.deepEqual([old.status, old.body.error], [409, 'stale_data']);
  assert.equal((await ok('E10', { action: 'hc_review_get', ym: YM })).review.submitted_no, 0, 'nothing submitted');
  await ok('E10', { action: 'hc_patrol_save', patrol: { ...patrol(), client_id: undefined, id: p.id, expect_version: 1, summary: '直した' } });
  const s2 = await stamp(); assert.notEqual(s2, s1, 'an edit');
  await ok('E2', { action: 'hc_settings_save', key: 'split', value: { stores: { F01: { food: 25, bev: 6 } } }, expect_version: 0 });
  const s3 = await stamp(); assert.notEqual(s3, s2, 'a setting');
  await ok('E10', { action: 'hc_patrol_delete', id: p.id, expect_version: 2 });
  const s4 = await stamp(); assert.notEqual(s4, s3, 'a deletion');
  assert.equal((await call('E10', { action: 'hc_review_submit', ym: YM, expect_version: 1, stamp: s3, snapshot: snap() })).body.error, 'stale_data');
  assert.equal((await ok('E10', { action: 'hc_review_submit', ym: YM, expect_version: 1, stamp: s4, snapshot: snap() })).submitted_no, 1);
  // the deadline of the month is not part of the numbers: it does not change the mark
  await ok('E2', { action: 'hc_deadline_save', ym: YM, deadlines: { submit: '2026-12-20', reply: '' }, expect_version: 0 });
  assert.equal(await stamp(), s4);
});

test('the score rules: each item has the conversions its number can use (a count for the recipe would make NaN) — refused by the handler and by the SQL; a total that is not a number is never submitted', async () => {
  const { call, ok, pg, stamp } = await setup();
  const bad = async (k, type) => (await call('E2', { action: 'hc_settings_save', key: 'score', value: { items: { [k]: { alloc: 10, rule: { type, full: 4 } } } }, expect_version: 0 })).status;
  assert.equal(await bad('recipe', 'count'), 400, 'recipe = met ÷ checked, not a count');
  assert.equal(await bad('quality', 'amount'), 400);
  assert.equal(await bad('cost', 'ratio'), 400);
  assert.equal(await bad('dev', 'diff'), 400);
  assert.equal(await bad('loss', 'amount'), 400, 'food loss is not connected yet');
  for (const [k, type] of [['recipe', 'ratio'], ['recipe', 'none'], ['dev', 'count'], ['review', 'count'], ['purchase', 'amount'], ['cost', 'diff'], ['loss', 'none']])
    assert.equal((await pg.query(`select public.mr_hc_score_ok($1::jsonb) as v`, [JSON.stringify({ items: { [k]: { alloc: 10, rule: { type, full: 4, zero: null } } } })])).rows[0].v, true, k + ' ' + type);
  assert.equal((await pg.query(`select public.mr_hc_score_ok($1::jsonb) as v`, [JSON.stringify({ items: { recipe: { alloc: 15, rule: { type: 'count', full: 4 } } } })])).rows[0].v, false, 'the SQL refuses it too (a call that skips the handler)');
  await ok('E10', { action: 'hc_review_save', ym: '2026-12', expect_version: 0, body: { summary: '所見', consult: 'none' } });
  const sub = async sn => (await call('E10', { action: 'hc_review_submit', ym: '2026-12', expect_version: 1, stamp: await stamp(), snapshot: sn })).status;
  assert.equal(await sub(snap({ score: { total: null, max: 100 } })), 400, 'NaN arrives as null: refused');
  assert.equal(await sub(snap({ score: { total: '25', max: 100 } })), 400);
  assert.equal(await sub(snap({ score: { total: 25, max: 100, rows: [{ k: 'recipe', pts: 'x' }] } })), 400);
  assert.equal(await sub(snap({ company: { act: '31.2' } })), 400);
  assert.equal((await pg.query(`select public.mr_hc_snap_ok($1::jsonb, '2026-12') as v`, [JSON.stringify(snap({ score: { total: null, max: 100 } }))])).rows[0].v, false, 'the SQL refuses it too');
  assert.equal(await sub(snap({ score: { total: 25, max: 100, rows: [{ k: 'recipe', pts: null, state: 'nodata' }, { k: 'cost', pts: 7.5, state: 'ok' }] } })), 200);
});

test('a record that later records follow: its next check stays (not emptied, not moved after them); the follow-up can still be corrected after the item was closed', async () => {
  const { call, ok } = await setup();
  const parent = await ok('E10', { action: 'hc_patrol_save', patrol: patrol({ day: '2026-12-01', next_date: '2026-12-08' }) });
  const kid = await ok('E10', { action: 'hc_patrol_save', patrol: patrol({ day: '2026-12-05', decision: 'keep', summary: '続いている', next_date: '', next_what: '', next_how: '',
    follow: [{ of: parent.id, state: 'continue', result: '84g', next_date: '2026-12-12' }] }) });
  const edit = (x, o) => call('E10', { action: 'hc_patrol_save', patrol: { ...patrol(), client_id: undefined, id: x.id, expect_version: x.version, day: x.day, decision: x.decision,
    summary: x.summary, next_date: x.next_date || '', next_what: x.next_what, next_how: x.next_how, follow: x.follow, ...o } });
  const r1 = await edit(parent, { decision: 'keep', next_date: '', next_what: '', next_how: '' });
  assert.deepEqual([r1.status, r1.body.error], [409, 'referenced'], 'emptying the next check would drop the item from the list');
  const r2 = await edit(parent, { day: '2026-12-06', next_date: '2026-12-09' });
  assert.deepEqual([r2.status, r2.body.error], [409, 'referenced'], 'not after the record that follows it');
  const r3 = await edit(parent, { next_date: '2026-12-10', summary: '日を直した' });
  assert.equal(r3.status, 200, 'another date is fine');
  // the item is closed by a third record; the follow-up record can still be corrected (summary only)
  await ok('E10', { action: 'hc_patrol_save', patrol: patrol({ day: '2026-12-16', decision: 'keep', summary: '戻った', next_date: '', next_what: '', next_how: '',
    follow: [{ of: parent.id, state: 'improved', result: '80.2g' }] }) });
  const r4 = await edit(kid, { summary: '続いている（要約だけ直した）' });
  assert.equal(r4.status, 200, JSON.stringify(r4.body));
  assert.equal(r4.body.follow[0].of, parent.id);
  // a new record still cannot follow the closed item
  const r5 = await call('E10', { action: 'hc_patrol_save', patrol: patrol({ follow: [{ of: parent.id, state: 'continue', result: 'x', next_date: '2026-12-20' }] }) });
  assert.deepEqual([r5.status, r5.body.error], [409, 'closed']);
});

test('the dashboard data is one month’s set (Codex 2026-12-20 #295 の 1): the newest 2,000 plus everything the month needs however old — its records, the latest per store at its end and today, the items open at its end (with the day they closed) and their follow-ups, the certifications dated in it; a stamp per month', async () => {
  const { call, ok, q } = await setup();
  const me = (await ok('E10', { action: 'hc_data' })).me.user;
  const P = o => ok('E10', { action: 'hc_patrol_save', patrol: patrol(o) });
  const keep = o => P({ decision: 'keep', next_date: '', next_what: '', next_how: '', ...o });
  // January: an item still open today (and its follow-up), an item closed within January
  const old = await P({ store_id: 'F02', day: '2026-01-10', next_date: '2026-01-20', summary: '古い確認すること' });
  const oldCont = await keep({ store_id: 'F02', day: '2026-01-20', summary: '古い続き', follow: [{ of: old.id, state: 'continue', result: 'まだ', next_date: '2026-02-01' }] });
  const closed = await P({ store_id: 'F01', day: '2026-01-11', next_date: '2026-01-21', summary: '古い閉じたもの' });
  const closer = await keep({ store_id: 'F01', day: '2026-01-21', summary: '閉じた', follow: [{ of: closed.id, state: 'improved', result: 'ok' }] });
  // a February item: open at the end of March, closed in April
  const feb = await P({ store_id: 'F04-K', day: '2026-02-10', next_date: '2026-02-20', summary: '2 月の確認すること' });
  const apr = await keep({ store_id: 'F04-K', day: '2026-04-05', summary: '4 月に閉じた', follow: [{ of: feb.id, state: 'improved', result: '平均 80g' }] });
  // a certification dated in February, recorded at a March patrol
  const cert = await keep({ store_id: 'F01', day: '2026-03-02', summary: '独り立ちを確かめた', extra: { process: [{ person: 'Cook A', process: '焼き場', day: '2026-02-27' }] } });
  await q(`insert into mr_hc_patrols(store_id, day, decision, summary, author, created_at)
    select 'F04-K', date '2026-12-10', 'keep', 'synthetic ' || g, $1::uuid, now() + g * interval '1 second' from generate_series(1, 2001) g`, [me]);
  const ids = d => new Set(d.patrols.map(x => x.id));
  // December (this month): every December record (more than 2,000), the January item still open and its follow-up, the latest per store
  const dec = await ok('E5', { action: 'hc_data' });
  assert.equal(dec.ym, '2026-12'); assert.equal(dec.more, true);
  const di = ids(dec);
  assert.equal(dec.patrols.filter(x => x.day.startsWith('2026-12')).length, 2001, 'every record of the month, beyond 2,000');
  assert.ok(di.has(old.id) && di.has(oldCont.id), 'the open January item and its follow-up');
  assert.ok(di.has(cert.id) && di.has(oldCont.id), 'the latest record of each store (F01, F02)');
  for (const x of [closed, closer, feb, apr]) assert.ok(!di.has(x.id), 'closed items of other months are not needed: ' + x.summary);
  assert.equal(dec.patrols.length, 2001 + 3);
  // March: the February item was open on 3/31 (closed 4/5): it and its follow-up are there, with the day it closed
  const mar = await ok('E5', { action: 'hc_data', ym: '2026-03' });
  const mi = ids(mar);
  assert.equal(mar.ym, '2026-03');
  assert.ok(mi.has(feb.id) && mi.has(apr.id), 'open at the end of March');
  assert.equal(mar.patrols.find(x => x.id === feb.id).shut_on, '2026-04-05');
  assert.ok(mi.has(cert.id), 'the March record');
  // February: the certification dated 2/27 (recorded on 3/2) is in February’s set
  assert.ok(ids(await ok('E5', { action: 'hc_data', ym: '2026-02' })).has(cert.id), 'a certification counts in the month of its date');
  // May: the February item is no longer needed (closed in April)
  assert.ok(!ids(await ok('E5', { action: 'hc_data', ym: '2026-05' })).has(feb.id));
  // January: the item closed in the month has the day it closed; the one still open has none
  const jan = await ok('E5', { action: 'hc_data', ym: '2026-01' });
  assert.equal(jan.patrols.find(x => x.id === closed.id).shut_on, '2026-01-21');
  assert.equal(jan.patrols.find(x => x.id === old.id).shut_on, null);
  // a stamp per month (the same for everyone); a bad month is refused
  assert.notEqual(dec.stamp, mar.stamp);
  assert.equal(dec.stamp, (await ok('E10', { action: 'hc_data', ym: '2026-12' })).stamp);
  assert.equal((await call('E5', { action: 'hc_data', ym: '2026-13' })).status, 400);
});

test('a submission is made from its own month’s set: another month’s stamp is stale_data; the version carries the certifications dated in the month (complete rows only, by the day certified; the screen’s copy is replaced)', async () => {
  const { call, ok } = await setup();
  const keep = o => ok('E10', { action: 'hc_patrol_save', patrol: patrol({ decision: 'keep', next_date: '', next_what: '', next_how: '', ...o }) });
  await keep({ day: '2026-12-03', summary: '12 月の認定', extra: { process: [{ person: 'Cook A', process: '焼き場', day: '2026-12-02' }, { person: 'Cook B', process: '', day: '2026-12-02' }, { person: 'Cook C', process: '揚げ場', day: '' }] } });
  await keep({ store_id: 'F01', day: '2026-12-01', summary: '11 月末の認定を 12/1 に記録', extra: { process: [{ person: 'Cook D', process: '仕込み', day: '2026-11-30' }] } });
  await ok('E10', { action: 'hc_review_save', ym: '2026-12', expect_version: 0, body: { summary: '所見', consult: 'none' } });
  const nov = await ok('E10', { action: 'hc_data', ym: '2026-11' });
  const r1 = await call('E10', { action: 'hc_review_submit', ym: '2026-12', expect_version: 1, stamp: nov.stamp, snapshot: snap() });
  assert.deepEqual([r1.status, r1.body.error], [409, 'stale_data'], 'numbers counted from November’s set are not December’s');
  const dec = await ok('E10', { action: 'hc_data', ym: '2026-12' });
  await ok('E10', { action: 'hc_review_submit', ym: '2026-12', expect_version: 1, stamp: dec.stamp, snapshot: snap({ certs: [{ person: 'forged' }] }) });
  const g = await ok('E5', { action: 'hc_review_get', ym: '2026-12', author: dec.me.user });
  assert.deepEqual(g.submissions[0].snapshot.certs.map(c => [c.store_id, c.person, c.process, c.day]), [['F04-K', 'Cook A', '焼き場', '2026-12-02']],
    'complete rows dated in December only (the row dated 11/30 recorded on 12/1 belongs to November)');
  // November’s version would carry the 11/30 certification
  await ok('E10', { action: 'hc_review_save', ym: '2026-11', expect_version: 0, body: { summary: '所見', consult: 'none' } });
  await ok('E10', { action: 'hc_review_submit', ym: '2026-11', expect_version: 1, stamp: nov.stamp, snapshot: snap({ ym: '2026-11' }) });
  const gn = await ok('E5', { action: 'hc_review_get', ym: '2026-11', author: dec.me.user });
  assert.deepEqual(gn.submissions[0].snapshot.certs.map(c => [c.person, c.day]), [['Cook D', '2026-11-30']]);
});

test('a certification is dated on or before the patrol that records it, not more than 400 days before: the handler and the SQL refuse others; an empty day is kept (not counted)', async () => {
  const { call, ok, pg } = await setup();
  const p = d => patrol({ decision: 'keep', next_date: '', next_what: '', next_how: '', extra: { process: [{ person: 'Cook A', process: '焼き場', day: d }] } });
  assert.equal((await call('E10', { action: 'hc_patrol_save', patrol: p('2026-12-16') })).status, 400, 'after the patrol day (12/15)');
  assert.equal((await call('E10', { action: 'hc_patrol_save', patrol: p('2025-11-09') })).status, 400, '401 days before');
  assert.equal((await call('E10', { action: 'hc_patrol_save', patrol: p('2025-11-10') })).status, 200, '400 days before');
  assert.equal((await call('E10', { action: 'hc_patrol_save', patrol: p('2026-12-15') })).status, 200, 'the same day');
  assert.equal((await call('E10', { action: 'hc_patrol_save', patrol: p('') })).status, 200, 'no day yet: kept, not counted');
  // the SQL refuses it on its own (not only the handler)
  const me = (await ok('E10', { action: 'hc_data' })).me.user;
  await assert.rejects(pg.query('select public.mr_hc_patrol_save($1::jsonb)', [JSON.stringify({ ...p('2026-12-16'), actor: me })]), /bad_value/);
  await assert.rejects(pg.query('select public.mr_hc_patrol_save($1::jsonb)', [JSON.stringify({ ...p('2025-11-09'), actor: me })]), /bad_value/);
});

test('the dashboard data stays fast with 2,000 open items and their follow-ups (closed items are found once, not per record — Codex 2026-12-20 #295 の 6)', async () => {
  const { ok, q } = await setup();
  const me = (await ok('E10', { action: 'hc_data' })).me.user;
  await q(`insert into mr_hc_patrols(store_id, day, decision, summary, author, next_date, next_what, next_how, created_at)
    select (array['F01','F02','F04-K'])[1 + g % 3], date '2026-01-01' + (g % 300), 'check', 'item ' || g, $1::uuid, date '2026-12-31', 'w', 'h', now() + g * interval '1 ms'
    from generate_series(1, 2000) g`, [me]);
  await q(`insert into mr_hc_patrols(store_id, day, decision, summary, author, follow, created_at)
    select y.store_id, y.day + 1, 'keep', 'follow ' || y.summary, $1::uuid, jsonb_build_array(jsonb_build_object('of', y.id::text, 'state', 'continue', 'result', 'r', 'next_date', '2026-12-31')), now()
    from mr_hc_patrols y`, [me]);
  await ok('E5', { action: 'hc_data' });   // warm
  const t = [];
  for (let i = 0; i < 3; i++) { const a = performance.now(); const d = await ok('E5', { action: 'hc_data' }); t.push(performance.now() - a); assert.equal(d.patrols.length, 4000, 'every open item and its follow-up'); }
  t.sort((a, b) => a - b);
  assert.ok(t[1] < Number(process.env.HC_DATA_MS || 1500), 'median ' + Math.round(t[1]) + ' ms (before: several seconds with a check per record)');
});

test('deadlines: the store reviews’ date for the month when the Head Chef review has none; the GM/CEO may set its own; overdue by Hawaii today', async () => {
  const { call, ok, q } = await setup();
  const me = (await ok('E10', { action: 'hc_data' })).me.user;
  await q(`insert into mr_stores(env, store_id, name, sort, active) values ('live','F01','ToriTon',1,true),('live','F02','Tenkichi',2,true) on conflict do nothing`);
  await q(`insert into mr_reviews(env, store_id, ym, deadlines) values ('live','F01','2026-12','{"submit":"2026-12-17"}'),('live','F02','2026-12','{"submit":"2026-12-17","reply":"2026-12-24"}')`);
  const l1 = await ok('E5', { action: 'hc_review_list', ym: '2026-12' });
  assert.equal(l1.deadlines.from, 'store'); assert.equal(l1.deadlines.submit, '2026-12-17');
  assert.equal(l1.reviews.find(r => r.author === me).overdue.submit, true, '12/17 has passed (today 12/18) and nothing was submitted');
  assert.equal((await call('E10', { action: 'hc_deadline_save', ym: '2026-12', deadlines: { submit: '2026-12-20' }, expect_version: 0 })).status, 403);
  assert.equal((await call('E2', { action: 'hc_deadline_save', ym: '2026-12', deadlines: { submit: '2026-12-20', reply: '2026-12-19' }, expect_version: 0 })).status, 400, 'reply before submit');
  const d = await ok('E2', { action: 'hc_deadline_save', ym: '2026-12', deadlines: { submit: '2026-12-20', reply: '' }, expect_version: 0 });
  assert.deepEqual([d.from, d.submit, d.version], ['hc', '2026-12-20', 1]);
  assert.equal((await call('E1', { action: 'hc_deadline_save', ym: '2026-12', deadlines: { submit: '2026-12-21' }, expect_version: 0 })).status, 409);
  assert.equal((await ok('E10', { action: 'hc_review_get', ym: '2026-12' })).review.overdue.submit, false);
  const back = await ok('E2', { action: 'hc_deadline_save', ym: '2026-12', deadlines: { submit: '', reply: '' }, expect_version: 1 });
  assert.equal(back.from, 'store', 'emptied: back to the store reviews’ date');
});

test('the review follows the mid-review switch (off → disabled); the dashboard does not; old mid-review actions are unchanged', async () => {
  const { call, ok, q } = await setup();
  await q(`update mr_settings set value = value || '{"private":false}' where key = 'flags'`);
  assert.equal((await call('E10', { action: 'hc_review_list', ym: '2026-12' })).body.error, 'disabled');
  assert.equal((await ok('E10', { action: 'hc_data' })).me.role, 'chef');
  assert.equal((await ok('E2', { action: 'whoami' })).role, 'gm');
});

test('the handler shapes: too long refused, follow-up ids are UUIDs, the numbers are for the month asked, unknown keys dropped', () => {
  assert.throws(() => normHcPatrol({ ...patrol(), summary: 'x'.repeat(121) }), /bad_value/);
  assert.throws(() => normHcPatrol({ ...patrol(), follow: [{ of: 'nope', state: 'improved', result: 'x' }] }), /bad_value/);
  assert.throws(() => normHcPatrol({ ...patrol(), client_id: undefined }), /bad_value/);
  assert.throws(() => normHcPatrol({ ...patrol(), extra: { purchase: [{ item: 'a', realized: 'many' }] } }), /bad_value/);
  const n = normHcPatrol({ ...patrol(), extra: { purchase: [{ item: '海老', vendor: 'V', realized: 120, expected: 300 }], proposal: [{ what: '価格', kind: 'price', hc: 'ok', extra: 'drop' }] } });
  assert.equal(n.extra.purchase[0].realized, 120); assert.equal(n.extra.purchase[0].expected, 300);
  assert.ok(!('extra' in n.extra.proposal[0]));
  assert.deepEqual(normHcBody({ summary: 's', consult: 'maybe', stores: { F01: { note: '' }, F02: { note: 'n', x: 1 } } }), { v: 1, summary: 's', consult: '', consult_text: '', next: '', stores: { F02: { note: 'n' } } });
  assert.throws(() => normHcBody({ stores: { 'F01<': { note: 'x' } } }), /bad_value/);
  assert.throws(() => normHcSnap(snap(), '2026-11'), /bad_value/);
  assert.throws(() => normHcSnap(snap({ mode: 'guess' }), '2026-12'), /bad_value/);
  assert.ok(!('records' in normHcSnap(snap({ records: [{ fake: true }] }), '2026-12')), 'records come from the server, not the screen');
});
