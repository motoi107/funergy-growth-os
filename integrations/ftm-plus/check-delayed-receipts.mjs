// Characterization of FTM main a1fd9727. A reproduced defect is not an approval.
// Node 24, FTM checkout as the only argument. No server, credentials or real users.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash, randomBytes } from 'node:crypto';
import { test } from 'node:test';

if (!process.argv[2]) throw Error('Pass the root of the offline FTM checkout');
globalThis.fetch = () => { throw Error('No network in this test'); };
const root = resolve(process.argv[2]);
const load = file => import(pathToFileURL(join(root, 'server', file)));
const { bridge, reportCase } = await load('support.mjs');
const { deliverCaseDigests, caseRoutingApi } = await load('case-routing.mjs');
const { messagePage } = await load('talk-delivery.mjs');
const start = Date.parse('2026-12-02T17:59:00Z');
const slot = start + 60000;
const day = 86400000;
const store = 'store-marujuu', hq = 'store-headquarters', trial = 'fixture-group';
const actor = 'fixture-owner', peer = 'fixture-peer', bot = 'funergy-support-bot';
const iso = ms => new Date(ms).toISOString();
const make = (id, v = 1, kind = 'case') => ({
  kind, id, key: 'case:' + id + ':' + v, time: iso(start + v * 1000),
  storeRoom: store, lane: 'labor', caseType: 'labor', code: 'fixture-' + id, title: 'synthetic'
});
const receipt = (r, result = 'done') => ({
  kind: 'receipt', id: r.id, lane: 'labor', key: 'receipt:' + r.key, reportKey: r.key, result, time: iso(slot)
});

async function fixture(t, destination = trial) {
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  const dir = join(root, 'drizzle');
  for (const f of readdirSync(dir).filter(x => x.endsWith('.sql')).sort()) sql.exec(readFileSync(join(dir, f), 'utf8'));
  function prepare(s) {
    const stmt = sql.prepare(s);
    const bind = (...v) => ({
      first: () => stmt.get(...v) ?? null,
      all: () => ({ results: stmt.all(...v) }),
      run: () => { const r = stmt.run(...v); return { meta: { changes: r.changes, last_row_id: r.lastInsertRowid } }; }
    });
    return { bind, ...bind() };
  }
  const DB = { prepare, batch(ops) {
    sql.exec('BEGIN');
    try { const out = ops.map(o => o.run()); sql.exec('COMMIT'); return out; }
    catch (e) { sql.exec('ROLLBACK'); throw e; }
  } };
  const q = (s, ...a) => prepare(s).bind(...a);
  const one = (s, ...a) => q(s, ...a).first();
  const rows = (s, ...a) => q(s, ...a).all().results;
  const run = (s, ...a) => q(s, ...a).run();
  const json = x => x;
  const check = (ok, message, status = 400) => { if (!ok) throw Object.assign(Error(message), {status}); };
  const temporary = randomBytes(36).toString('base64url');
  const env = { DB, FTM_OWNER_EMAIL: actor + '@example.invalid', FTM_CASE_SYNC_ENABLED: 'true',
    FTM_BOT_BRIDGE_HASH: createHash('sha256').update(temporary).digest('hex') };
  for (const p of [actor, peer, bot]) {
    run('INSERT INTO people(id,name,joined) VALUES(?,?,0)', p, p);
    if (p !== bot) run('INSERT INTO crew_accounts(email,person,password) VALUES(?,?,?)', p+'@example.invalid', p, crypto.randomUUID());
  }
  const add = (r, p) => run('INSERT OR IGNORE INTO members(room,person) VALUES(?,?)', r, p);
  for (const r of [store, hq, trial]) {
    run('INSERT INTO rooms(id,kind,title,created) VALUES(?,?,?,0)', r, r === trial ? 'group' : 'store', r);
    add(r, actor);
  }
  add(trial, bot);
  run('INSERT INTO case_integration(id,enabled) VALUES(1,1)');
  const origin = 'https://fixture.invalid';
  const wire = events => bridge(new Request(origin + '/api/support/bridge', {
    method: 'POST', headers: { authorization: 'Bearer ' + temporary }, body: JSON.stringify({events})
  }), env, undefined, check, json, 'bridge');
  const fire = at => deliverCaseDigests(env, undefined, origin, at, () => {});
  const send = (id, user = actor, text = 'fixture') => reportCase({
    d: {id, text}, db: DB, q, one, user, room: destination, now: slot, json, check
  });
  const page = (room = destination, user = actor) => messagePage(rows, user, room, Number.MAX_SAFE_INTEGER);
  const count = room => one('SELECT count(*) n FROM messages WHERE room=?', room).n;
  const state = id => one('SELECT * FROM bot_cases WHERE id=?', id);
  const route = (room, type = 'labor', revision = 0, now = start) => caseRoutingApi({
    verb: 'PUT', url: new URL(origin + '/api/case-routing?store=' + store), owner: true, user: actor,
    q, one, rows, now, json, requireValue: check,
    data: () => ({type, room, revision, enabled: true, weekdays: [0,1,2,3,4,5,6], monthdays: [], clock:'08:00', ids:[actor]})
  });
  if (destination) await route(destination);
  const pending = async id => {
    await wire([make(id)]); await fire(slot); await send(id);
    return (await wire([])).reports.find(x => x.id === id);
  };
  return { wire, fire, send, count, state, pending, page, add, run, route, env, rows };
}

test('a: 14 days pending, same and different members cannot replace the first report', async t => {
  const f = await fixture(t);
  f.add(trial, peer);
  const r = await f.pending('a');
  t.mock.method(Date, 'now', () => slot + 14 * day);
  for (const user of [actor, peer]) assert.equal((await f.send('a', user, 'second')).state, 'pending');
  assert.deepEqual((await f.wire([])).reports, [r]);
  assert.equal(f.count(trial), 2);
  assert.equal((await f.page())[0].botMeta.cases[0].state, 'pending');
});
for (const reason of ['left', 'disabled']) test('a: clears on next bridge after ' + reason, async t => {
  const f = await fixture(t);
  await f.pending('a');
  if (reason === 'left') f.run('DELETE FROM members WHERE person=? AND room=?', actor, trial);
  else f.run('UPDATE crew_accounts SET disabled=1 WHERE person=?', actor);
  assert.equal((await f.wire([])).reports.length, 0);
  assert.equal(f.state('a').state, 'open');
  assert.equal(f.state('a').report_key, null);
  assert.equal(f.count(trial), 2);
});
test('b: 41 cases reported in reverse order, row 41 starves until a slot opens', async t => {
  const f = await fixture(t);
  const ids = Array.from({length: 41}, (_, i) => 'entry-' + i);
  await f.wire(ids.map(id => make(id)));
  await f.fire(slot);
  for (const id of [...ids].reverse()) await f.send(id);
  const r = (await f.wire([])).reports;
  assert.deepEqual(r.map(x => x.id), ids.slice(0,40));
  for (let i=0;i<3;i++) assert.deepEqual((await f.wire([])).reports, r);
  assert.deepEqual((await f.wire([receipt(r[0])])).reports.map(x=>x.id), ids.slice(1));
});
test('c: scoped updates keep pending and never post again while pending', async t => {
  const f = await fixture(t);
  const r = await f.pending('c');
  const event = {...make('c', 2), title: 'revised'};
  assert.deepEqual((await f.wire([event, event])).reports, [r]);
  await f.fire(slot + day);
  assert.equal(f.state('c').title, 'revised');
  assert.equal(f.state('c').state, 'pending');
  assert.equal(f.count(trial), 2);
  for (const room of [store, hq, 'support-labor']) assert.equal(f.count(room), 0);
});
for (const ackFirst of [true,false]) test('d: final done, acknowledgement first = ' + ackFirst, async t => {
  const f = await fixture(t);
  const r = await f.pending('d'), ack = receipt(r), end = make('d', 2, 'done');
  const batch = ackFirst ? [ack, end] : [end, ack];
  for (let i=0;i<2;i++) assert.equal((await f.wire(batch)).reports.length, 0);
  assert.equal(f.state('d').state, 'done');
  assert.equal(f.state('d').report_key, null);
  const page = await f.page();
  assert.equal(page.length, 3);
  assert.equal(page[2].reply, page[1].seq);
  assert.equal(page[0].botMeta.cases[0].state, 'done');
  assert.equal(f.count('support-labor'), 0);
});
test('d: done alone still exports the report, then a late invalid reopens a closed case', async t => {
  const f = await fixture(t);
  const r = await f.pending('d');
  assert.deepEqual((await f.wire([make('d',2,'done')])).reports,[r]);
  assert.equal(f.state('d').state, 'done');
  await f.wire([receipt(r,'invalid')]);
  assert.equal(f.state('d').state, 'open');
});
test('e: invalid replies in the origin chat and restores the digest action with a fresh report key', async t => {
  const f = await fixture(t);
  const r = await f.pending('e');
  const ack = receipt(r,'invalid');
  await f.wire([ack]);
  const page = await f.page();
  assert.match(page[2].body, /案件を照合できませんでした/);
  assert.equal(page[2].reply, page[1].seq);
  assert.equal(page[2].caseState, null);
  assert.equal(page[0].botMeta.cases[0].state, 'open');
  await f.send('e');
  const [next] = (await f.wire([ack])).reports;
  assert.notEqual(next.key, r.key);
});
test('trial: owner-only human group for all three types, same type also takes unrelated open cases', async t => {
  const f = await fixture(t);
  await f.route(trial,'unpaid'); await f.route(trial,'void');
  const batch = [make('trial'), make('outside'), ...['unpaid','void'].map(caseType => ({...make(caseType),caseType,lane:'finance'}))];
  assert.equal((await f.wire(batch)).accepted.length, 4);
  assert.equal(f.count(trial), 0);
  await f.fire(slot);
  assert.equal(f.count(trial), 3);
  const page = await f.page();
  assert.equal(page.flatMap(m=>m.botMeta.cases).length, 4);
  for (const room of [store,hq,'support-labor','support-finance']) assert.equal(f.count(room), 0);
  await f.route(store,'labor',1,slot+1);
  await f.fire(slot+day);
  assert.equal(f.count(store), 1);
});
for (const dest of [store,hq]) test('risk: existing ' + dest + ' route publishes; assignee is not an ACL', async t => {
  const f = await fixture(t,dest);
  f.add(dest, peer);
  await f.wire([make('route')]);
  await f.fire(slot);
  assert.equal((await f.page(dest,peer)).length,1);
  assert.equal((await f.send('route',peer)).state,'pending');
});
test('trial: no route yields no post; unscoped legacy event does post', async t => {
  const f = await fixture(t,null);
  await f.wire([make('scoped')]); await f.fire(slot);
  assert.equal(f.count('support-labor'),0);
  const {caseType,storeRoom,...legacy} = make('legacy');
  await f.wire([legacy]);
  assert.equal(f.count('support-labor'),1);
});
test('standby: either switch off yields the exact 503 after local authentication', async t => {
  const f = await fixture(t);
  for (const [worker, db] of [['false',1],['true',0]]) {
    f.env.FTM_CASE_SYNC_ENABLED = worker;
    f.run('UPDATE case_integration SET enabled=?',db);
    await assert.rejects(f.wire([]), e => e.status === 503 && e.message === '案件連携の開始待ちです。');
  }
});

test('d: invalid before a terminal event leaves done; reverse delivery was tested above', async t => {
  const f = await fixture(t);
  const r = await f.pending('pair');
  await f.wire([receipt(r,'invalid'),make('pair',2,'done')]);
  assert.equal(f.state('pair').state,'done');
  assert.equal(f.state('pair').report_key,null);
});
test('older done receipt can overwrite a newer reopen while the report key matches', async t => {
  const f = await fixture(t);
  const r = await f.pending('reopened');
  await f.wire([make('reopened',2,'done'),make('reopened',3)]);
  assert.equal(f.state('reopened').state,'open');
  await f.wire([receipt(r,'done')]);
  assert.equal(f.state('reopened').state,'done');
});
test('received is unsupported on this revision and unlocks reporting', async t => {
  const f = await fixture(t);
  const r = await f.pending('future');
  await f.wire([receipt(r,'received')]);
  assert.equal(f.state('future').state,'open');
  assert.equal(f.state('future').report_key,null);
  assert.match((await f.page())[2].body, /完了報告を反映できませんでした/);
});
test('trial: adding a viewer after saving the rule still lets them see the next digest', async t => {
  const f = await fixture(t);
  await f.wire([make('trial')]);
  f.add(trial, peer);
  await f.fire(slot);
  const page = await f.page(trial,peer);
  assert.equal(page.length,1);
  assert.deepEqual(page[0].botMeta.names,[actor]);
  assert.equal((await f.send('trial',peer)).state,'pending');
});
