// v1274 の入れる一式（deploy/ftm-work-center-v1274/）を PGlite で確かめる。合成データだけ。
//   ・2_SQL の関数は deploy/ftm-benefits/work-center.sql の同じ関数と 1 文字も違わない
//   ・前の版（v1268）にだけ入る・2 回流しても同じ・ほかの版・put が違う・表が無いときは何も変えずに STOP
//   ・戻す.sql で前の版（本体の md5 が本番の v1268 と同じ）に戻る
//   ・1_確認 は読むだけ・版と権限を正しく出す・6〜9 の数が関数の数（GM・経理）と同じ
//   ・手順.md に書いた sha256 がファイルと合う
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
const { PGlite } = await import('./runtime/node_modules/@electric-sql/pglite/dist/index.js');
const file = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const DIR = '../deploy/ftm-work-center-v1274/';
const SQL2 = file(DIR + '2_SQL_wr_ftm_notices.sql'), BACK = file(DIR + '戻す.sql'), CHECK = file(DIR + '1_確認_読むだけ.sql'), STEPS = file(DIR + '手順.md');
const WC = file('../deploy/ftm-benefits/work-center.sql');
const OLD = '34d322c72f5a350f56c8b7f5825ce9d6', NEW = '8e8381a5cee699b113c80ea18f80127a', PUT = '53305e1a8066c4d02ff8ac2826f3418f';
const fnBlock = s => { const a = s.indexOf('create or replace function public.wr_ftm_notices(p jsonb)'); assert.ok(a >= 0); const b = s.indexOf('end $$;', a); return s.slice(a, b + 7); };

async function world() {
  const db = new PGlite();
  await db.exec(file('fixtures/ftm-benefits-schema.sql'));
  await db.exec(file('../supabase/migrations/20261227110000_ftm_benefits.sql'));
  await db.exec(`alter role service_role bypassrls;
    create table wr_ftm(ftm_id text, wr_id uuid);
    create function wr_actor(p jsonb) returns jsonb language sql stable as $$select jsonb_build_object('role',p->>'emp_id')$$;
    grant select on employees, wr_ftm to service_role;`);
  await db.exec(WC);
  return db;
}
const md5s = async db => Object.fromEntries((await db.query(`select p.proname, md5(p.prosrc) m from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname in ('wr_ftm_notices','wr_ftm_notices_put')`)).rows.map(r => [r.proname, r.m]));
const check = async db => Object.fromEntries((await db.query(CHECK)).rows.map(r => [r.item.split(' ')[0], r.value]));

test('2_SQL holds exactly the work-center.sql function; the fingerprints in the kit match the SQL', async () => {
  assert.equal(fnBlock(SQL2), fnBlock(WC), 'the deploy function and the source function are the same text');
  const db = await world();
  try {
    const m = await md5s(db);
    assert.equal(m.wr_ftm_notices, NEW); assert.equal(m.wr_ftm_notices_put, PUT);
    for (const s of [SQL2, BACK, CHECK]) { assert.ok(s.includes(NEW) && s.includes(OLD), 'every file names both versions'); }
    assert.ok(SQL2.includes(PUT) && BACK.includes(PUT) && CHECK.includes(PUT));
  } finally { await db.close(); }
});

test('back to v1268, forward to v1274 (twice is the same); another version, another put or no table: STOP and nothing changes', async () => {
  const db = await world();
  try {
    await db.exec(BACK);
    assert.equal((await md5s(db)).wr_ftm_notices, OLD, 'the rollback gives the v1268 body that production has');
    assert.equal((await check(db))['1'], 'v1268（入れる前）');
    await db.exec(SQL2);
    assert.equal((await md5s(db)).wr_ftm_notices, NEW);
    await db.exec(SQL2);
    assert.equal((await md5s(db)).wr_ftm_notices, NEW, 'running it twice is the same');
    assert.equal((await check(db))['1'], 'v1274（入れたあと）');
    // privileges stay as the source SQL sets them
    const c = await check(db);
    for (const k of ['2', '3', '4', '5']) assert.equal(c[k], 'true', k);
    // another version of the notices function
    await db.exec(`create or replace function public.wr_ftm_notices(p jsonb) returns jsonb language sql stable as $$select '{}'::jsonb$$`);
    const other = (await md5s(db)).wr_ftm_notices;
    // a STOP inside begin … commit leaves nothing (the SQL editor ends the failed transaction; here: rollback)
    await assert.rejects(db.exec(SQL2), /STOP: wr_ftm_notices is neither/);
    await db.exec('rollback');
    await assert.rejects(db.exec(BACK), /STOP: wr_ftm_notices is neither/);
    await db.exec('rollback');
    assert.equal((await md5s(db)).wr_ftm_notices, other, 'nothing changed');
    assert.match((await check(db))['1'], /^ほかの版 /);
  } finally { await db.close(); }
  const db2 = await world();
  try {
    await db2.exec(`create or replace function public.wr_ftm_notices_put(body jsonb) returns jsonb language sql as $$select '{}'::jsonb$$`);
    await assert.rejects(db2.exec(SQL2), /STOP: wr_ftm_notices_put is another version/);
    await db2.exec('rollback');
    assert.equal((await md5s(db2)).wr_ftm_notices, NEW);
  } finally { await db2.close(); }
  const db3 = new PGlite();
  try {
    await db3.exec(`create role anon; create role authenticated; create role service_role;`);
    await assert.rejects(db3.exec(SQL2), /STOP: the work center SQL/);
  } finally { await db3.close(); }
});

test('1_確認 only reads; its counts (6〜9) are the function’s own todo and linked for the GM and accounting', async () => {
  assert.doesNotMatch(CHECK.replace(/--[^\n]*/g, '').replace(/'[^']*'/g, "''"), /\b(insert|update|delete|create|drop|alter|grant|revoke|truncate|perform|execute|copy|call|do|begin|commit|set)\b/i);
  const db = await world();
  try {
    await db.exec('set role service_role');
    const at = Date.now();
    const u = () => crypto.randomUUID(), h = () => crypto.randomBytes(32).toString('hex');
    const it = (kind, state, o = {}) => ({ kind, state, ticket: kind === 'leave' ? h() : u(), employee: 'fixture-b', rev: 1, at: at - 3 * 864e5, ...o });
    const taken = it('gas', 'sending');
    const items = [it('gas', 'pending'), it('gas', 'sending'), it('gas', 'sending'), taken, it('reimburse', 'attention'), it('leave', 'sending'),
      it('receipt', 'attention'), it('receipt', 'received', { at: at - 3600e3 }), it('receipt', 'received', { at: at - 30 * 3600e3 }), it('receipt', 'sending'),
      it('gas', 'returned'), it('reimburse', 'withdrawn'), it('leave', 'approved'), it('gas', 'forwarded')];
    for (let i = 0; i < items.length; i += 8) await db.query('select public.wr_ftm_notices_put($1::jsonb)', [JSON.stringify({ operation: 'workCenter', items: items.slice(i, i + 8) })]);
    await db.exec('reset role');
    await db.query('insert into wr_ftm values ($1, gen_random_uuid())', [taken.ticket]);
    const before = await db.query('select count(*)::int n, md5(string_agg(ticket||state||rev, \',\' order by ticket)) s from ftm_benefits_private.inbox');
    const c = await check(db);
    const after = await db.query('select count(*)::int n, md5(string_agg(ticket||state||rev, \',\' order by ticket)) s from ftm_benefits_private.inbox');
    assert.deepEqual(after.rows, before.rows, 'nothing was written');
    await db.exec('set role service_role');
    const get = async emp_id => (await db.query('select public.wr_ftm_notices($1::jsonb) v', [JSON.stringify({ emp_id, tab: 'todo' })])).rows[0].v;
    const gm = await get('gm'), office = await get('office');
    assert.deepEqual([c['6'], c['7'], c['8'], c['9']], [gm.todo, gm.linked, office.todo, office.linked].map(String));
    assert.deepEqual([gm.todo, gm.linked, office.todo, office.linked], [2, 6, 1, 2],
      'GM: the pending mileage and the flagged reimbursement; links: 2 mileage sends (the taken one is gone), the leave send, 3 receipts. Accounting: the flagged receipt; links: the receipt received an hour ago and the receipt send');
    assert.match(c['10'], /^\d\d-\d\d \d\d:\d\d$/); assert.match(c['11'], /^\d\d-\d\d \d\d:\d\d$/);
  } finally { await db.close(); }
});

test('手順.md: the order, the STOP rule, no production numbers, and the sha256 of each file', () => {
  for (const f of ['1_確認_読むだけ.sql', '2_SQL_wr_ftm_notices.sql', '戻す.sql']) {
    const sha = crypto.createHash('sha256').update(fs.readFileSync(new URL(DIR + f, import.meta.url))).digest('hex');
    assert.ok(STEPS.includes(sha.slice(0, 12)), f + ' sha256 ' + sha.slice(0, 12) + ' is in 手順.md');
  }
  assert.match(STEPS, /①[\s\S]*1_確認_読むだけ\.sql[\s\S]*②[\s\S]*2_SQL_wr_ftm_notices\.sql[\s\S]*③[\s\S]*1_確認_読むだけ\.sql[\s\S]*④[\s\S]*マージ/);
  assert.match(STEPS, /STOP/); assert.match(STEPS, /戻す\.sql/);
  assert.match(STEPS, /会話にだけ/);
});
