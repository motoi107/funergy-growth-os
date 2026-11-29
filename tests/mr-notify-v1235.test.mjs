// v1235（UI案105 ⑦・D4）：中間レビューの返信を保存したら、相手にアプリ内の知らせ（app_state の notifications）を作る SQL の試験。
// 本物の SQL（中間レビューの migration 一式＋20261102090000＋20261220090000）を PGlite で、本物の handler（mid-review）で動かす。
// 合成の店と人だけ（本番に接続しない）。PIN の確かめは代わりのもの（本物は非公開の 1 ファイル）。確かめること：
//  1. 管理側の返信 → その月の入力担当に 1 件（本文なし・項目・店・月・行き先）。送り直し（同じ client_id）でも 1 件
//  2. 入力担当の補足 → そのスレッドに返信した管理側の人だけ（自分・ほかの項目の返信者には作らない）
//  3. 実行完了 → 書いた人の相手側。だれもいなければ作らない
//  4. 前からある知らせは残す・500 件に切る・JSON の文字で書かれた行も読む・同じ id は足さない
//  5. 知らせを作れなくても返信は保存される（app_state が無い）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { createHandler, normBody } from '../supabase/functions/mid-review/handler.mjs';

const { PGlite } = await import(process.env.BOT_PGLITE_MODULE || './runtime/node_modules/@electric-sql/pglite/dist/index.js');
const MIG = ['20261012090000_mid_review.sql', '20261013090000_mid_review_fixes.sql', '20261015090000_mid_review_v2.sql', '20261016090000_mid_review_v2_versions.sql',
  '20261017090000_mid_review_stores_save_fix.sql', '20261018090000_mid_review_scope_gm.sql', '20261102090000_mid_review_live.sql'];
const mig = f => fs.readFileSync(new URL('../supabase/migrations/' + f, import.meta.url), 'utf8');
const NOTIFY = mig('20261220090000_mid_review_notify.sql');
const U = { ceo: '00000000-0000-4000-8000-0000000000c1', gm: '00000000-0000-4000-8000-0000000000c2' };
const EMPLOYEES = [['E1', 'CEO Test', 'ceo', 'CEO'], ['E2', 'GM Test', 'gm', 'General Manager'], ['E5', 'Yuki', 'am', 'Area Manager'], ['E6', 'AM Two', 'am', 'Area Manager'],
  ['E12', 'Server Lead', 'g3', 'Server Leader'], ['E13', 'Store Mgr', 'g4', 'Store Manager']];
const YM = '2026-10';
const md8 = s => crypto.createHash('md5').update(s).digest('hex').slice(0, 8);

async function setup({ appState = true, notify = true } = {}) {
  const pg = new PGlite();
  await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on functions to anon, authenticated;
    create table public.manager_auth(user_id uuid primary key, role text, emp_id text);
    create table public.employees(id text primary key, name text, emp_code text, role text, perms jsonb, title text, store text, support jsonb, status text, emp_type text, data jsonb);
    create table public.stores(id text primary key, name text, am text, active boolean, data jsonb);
    grant select on public.manager_auth, public.employees, public.stores to service_role;
    insert into public.stores(id, name, am, active) values ('F01','ToriTon','Yuki',true),('F05','Marujuu','AM Two',true);`);
  if (appState) await pg.exec(`create table public.app_state(key text primary key, value jsonb, updated_at timestamptz default now()); grant all on public.app_state to service_role;`);
  for (const [id, name, role, title] of EMPLOYEES) await pg.query(`insert into employees(id, name, role, title, status) values($1,$2,$3,$4,'在籍')`, [id, name, role, title]);
  for (const [k, r, e] of [['ceo', 'ceo', 'E1'], ['gm', 'gm', 'E2']]) await pg.query('insert into manager_auth(user_id, role, emp_id) values($1,$2,$3)', [U[k], r, e]);
  for (const f of MIG) await pg.exec(mig(f));
  if (appState && notify) await pg.exec(NOTIFY);
  await pg.exec('set role service_role');
  const db = { async rpc(name, p) { const r = await pg.query(`select public.${name}($1::jsonb) as v`, [JSON.stringify(p ?? {})]); return r.rows[0].v; } };
  const env = k => ({ SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'service', SUPABASE_ANON_KEY: 'anon-key' })[k];
  const verifyPin = async tok => { const m = /^pin-(E\d+)$/.exec(tok); return m ? { emp_id: m[1] } : null; };
  const h = createHandler({ env, fetch: async () => { throw new Error('no network'); }, db, verifyPin });
  const call = async (emp, body) => { const r = await h(new Request('https://fn.test', { method: 'POST', headers: { authorization: 'Bearer anon-key' }, body: JSON.stringify({ ...body, pin_session: 'pin-' + emp }) })); return { status: r.status, body: await r.json() }; };
  const ok = async (emp, body) => { const r = await call(emp, body); assert.equal(r.status, 200, emp + ' ' + body.action + ' ' + JSON.stringify(r.body)); return r.body; };
  const q = async (sql, p = []) => { await pg.exec('reset role'); try { return (await pg.query(sql, p)).rows; } finally { await pg.exec('set role service_role'); } };
  return { pg, call, ok, q };
}
// F01：入力担当 Server Lead（E12）・管轄 Yuki（E5）。提出版 1 まで進める
async function submitted(S) {
  const am = (await S.q(`select user_id::text u from mr_members where emp_id = 'E5' and enabled`))[0].u;
  await S.ok('E2', { action: 'stores_save', stores: [{ store_id: 'F01', name: 'ToriTon', am_user: am, sort: 1, expect_version: 0 }] });
  const A = await S.ok('E2', { action: 'access_get', ym: YM });
  const v = Object.fromEntries(A.stores.map(x => [x.store_id, x.version]));
  await S.ok('E2', { action: 'access_save', stores: [{ store_id: 'F01', input_emp: 'E12', viewer_emps: [], expect_version: v.F01 }] });
  const g = await S.ok('E12', { action: 'get', env: 'live', ym: YM, store_id: 'F01' });
  const s1 = await S.ok('E12', { action: 'save', env: 'live', ym: YM, store_id: 'F01', expect_version: g.review ? g.review.version : 0, body: normBody({ v: 2, prev: { sales: { eval: 3, comment: 'ok' } }, consult: 'none' }) });
  const snap = { v: 2, period: { from: YM + '-01', to: YM + '-17' }, prev: { ym: '2026-09', state: 'final', rows: {} }, cur: { rows: {}, fc_ref: null }, focus: { y: 2026, q: 4, keys: [], rows: {} } };
  await S.ok('E12', { action: 'submit', env: 'live', ym: YM, store_id: 'F01', expect_version: s1.version, snapshot: snap });
}
const post = (S, emp, kind, target, text, client_id = crypto.randomUUID()) => S.call(emp, { action: 'post', env: 'live', ym: YM, store_id: 'F01', kind, target, text, client_id });
const notes = async S => { const r = await S.q(`select value from app_state where key = 'notifications'`); return r.length ? (typeof r[0].value === 'string' ? JSON.parse(r[0].value) : r[0].value) : []; };

test('a manager reply makes one notice for the input person: no body, the item, the store and month, where to go; a retry stays one', async () => {
  const S = await setup();
  await submitted(S);
  const cid = crypto.randomUUID();
  const r = await post(S, 'E5', 'reply', 'cur:labor', '来週のシフトでランチの人数を見直してください', cid);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  let list = await notes(S);
  assert.equal(list.length, 1);
  const n = list[0];
  assert.equal(n.id, 'mrr_' + r.body.id + '_' + md8('Server Lead'));
  assert.equal(n.type, 'mr_reply'); assert.equal(n.toUser, 'Server Lead'); assert.equal(n.by, 'Yuki'); assert.equal(n.page, 'mid_review');
  assert.equal(n.title, 'AM が返信しました：人件費率');
  assert.equal(n.text, 'ToriTon ・ 2026年10月');
  assert.deepEqual(n.mr, { env: 'live', store_id: 'F01', ym: YM, target: 'cur:labor', reply_id: r.body.id, sub_no: 1, kind: 'reply', role: 'am' });
  assert.deepEqual([n.readBy, n.ackBy], [[], []]);
  assert.ok(!JSON.stringify(n).includes('ランチ'), 'the reply text is never in the notice');
  assert.match(n.at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  // the same client_id again (a retry): the reply is the same row and no second notice
  const again = await post(S, 'E5', 'reply', 'cur:labor', '来週のシフトでランチの人数を見直してください', cid);
  assert.equal(again.status, 200); assert.equal(again.body.existing, true);
  assert.equal((await notes(S)).length, 1);
  // the GM replies on another item: the input person again (not the AM)
  const g = await post(S, 'E2', 'reply', 'prev:sales', 'ありがとう');
  list = await notes(S);
  assert.equal(list.length, 2);
  assert.deepEqual([list[1].toUser, list[1].title, list[1].mr.role], ['Server Lead', 'GM が返信しました：前月の売上', 'gm']);
  assert.equal(list[1].id, 'mrr_' + g.body.id + '_' + md8('Server Lead'));
});

test("the input person's note goes to the managers who replied in that thread only; never to the writer; done goes to the other side", async () => {
  const S = await setup();
  await submitted(S);
  await post(S, 'E5', 'reply', 'cur:labor', 'a');
  await post(S, 'E2', 'reply', 'cur:sales', 'b');
  const before = (await notes(S)).length;
  const nt = await post(S, 'E12', 'note', 'cur:labor', '曜日ごとの人数を付けました');
  assert.equal(nt.status, 200, JSON.stringify(nt.body));
  let list = await notes(S);
  const fresh = list.slice(before);
  assert.deepEqual(fresh.map(x => [x.toUser, x.title, x.by]), [['Yuki', '入力担当が補足しました：人件費率', 'Server Lead']], 'only Yuki replied on cur:labor; the GM replied elsewhere');
  // a note on an item nobody replied to: no notice
  const n0 = list.length;
  assert.equal((await post(S, 'E12', 'note', 'review', '全体の補足')).status, 200);
  assert.equal((await notes(S)).length, n0);
  // done by the input person → the managers of that thread; done by a manager → the input person
  await post(S, 'E12', 'done', 'cur:labor', '実施しました');
  list = await notes(S);
  assert.deepEqual([list.at(-1).toUser, list.at(-1).title], ['Yuki', '入力担当が実行完了を書きました：人件費率']);
  await post(S, 'E5', 'done', 'cur:labor', '確認しました');
  list = await notes(S);
  assert.deepEqual([list.at(-1).toUser, list.at(-1).title], ['Server Lead', 'AM が実行完了を書きました：人件費率']);
  // nobody ever gets their own entry
  for (const n of list) assert.notEqual(n.toUser, n.by, JSON.stringify(n));
});

test('existing notices are kept, the list is cut to the newest 500, a row written as JSON text is read, and an id is never added twice', async () => {
  const S = await setup();
  await submitted(S);
  const old = Array.from({ length: 500 }, (_, i) => ({ id: 'ntf' + i, title: 'old ' + i, at: '2026-10-01T00:00:' + String(i % 60).padStart(2, '0') + '.000Z', readBy: [], ackBy: [] }));
  await S.q(`insert into app_state(key, value, updated_at) values ('notifications', to_jsonb($1::text), '2026-10-01T00:00:00Z')`, [JSON.stringify(old)]);
  const r = await post(S, 'E5', 'reply', 'review', 'x');
  assert.equal(r.status, 200);
  const list = await notes(S);
  assert.equal(list.length, 500, 'cut to 500');
  assert.equal(list[0].id, 'ntf1', 'the oldest one went');
  assert.equal(list.at(-1).toUser, 'Server Lead');
  const up = (await S.q(`select updated_at from app_state where key = 'notifications'`))[0].updated_at;
  assert.ok(new Date(up) > new Date('2026-10-01T00:00:00Z'), 'updated_at moves on (secure-state and the app read again and merge)');
  // the same id already there (written before): not added again, the one there is kept
  const rid = crypto.randomUUID(), id = 'mrr_' + rid + '_' + md8('Server Lead');
  await S.q(`update app_state set value = value || jsonb_build_array(jsonb_build_object('id', $1::text, 'title', 'pre')) where key = 'notifications'`, [id]);
  const rv = (await S.q(`select review_id::text r, sub_no from mr_replies limit 1`))[0];
  await S.q(`insert into mr_replies(id, review_id, target, author_name, author_role, data, state, sub_no, kind, text, client_id, sent_at)
    values($1, $2, 'review', 'Yuki', 'am', '{}', 'sent', $3, 'reply', 'y', gen_random_uuid(), now())`, [rid, rv.r, rv.sub_no]);
  const same = (await notes(S)).filter(x => x.id === id);
  assert.deepEqual(same.map(x => x.title), ['pre']);
  // an old-style draft row (state draft) makes nothing
  const n1 = (await notes(S)).length;
  await S.q(`insert into mr_replies(review_id, target, author_name, author_role, data, state, sub_no, kind, text, client_id)
    values($1, 'cur:sales', 'Yuki', 'am', '{}', 'draft', $2, 'reply', 'd', gen_random_uuid())`, [rv.r, rv.sub_no]);
  assert.equal((await notes(S)).length, n1);
});

test('a reply is saved even when the notice cannot be made; nothing is made without the migration; the browser roles cannot run the functions', async () => {
  const S = await setup();
  await submitted(S);
  await S.q(`alter table app_state rename to app_state_gone`);
  const r = await post(S, 'E5', 'reply', 'review', 'still saved');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await S.q(`select count(*)::int n from mr_replies where text = 'still saved'`))[0].n, 1);
  await S.q(`alter table app_state_gone rename to app_state`);
  for (const f of ['mr_notify_reply()', 'mr_notify_label(text)'])
    assert.deepEqual((await S.q(`select has_function_privilege('anon', 'public.${f}', 'execute') a, has_function_privilege('authenticated', 'public.${f}', 'execute') b`))[0], { a: false, b: false }, f);
  // twice is the same (one trigger)
  await S.pg.exec('reset role'); await S.pg.exec(NOTIFY); await S.pg.exec('set role service_role');
  assert.equal((await S.q(`select count(*)::int n from pg_trigger where tgname = 'mr_replies_notify'`))[0].n, 1);
  // without the migration: no notices (the app shows nothing new)
  const B = await setup({ notify: false });
  await submitted(B);
  assert.equal((await post(B, 'E5', 'reply', 'review', 'x')).status, 200);
  assert.deepEqual(await notes(B), []);
  // the migration needs the mid-review SQL first
  const bare = new PGlite();
  await bare.exec('create table public.app_state(key text primary key, value jsonb, updated_at timestamptz)');
  await assert.rejects(bare.exec(NOTIFY), /先に 20261102090000/);
});

test('the deploy folder: ② is the migration; ① before and ③ after are read-only and OK; 戻す removes it and replies still save', async () => {
  const D = f => fs.readFileSync(new URL('../deploy/ui105-notify-v1235/' + f, import.meta.url), 'utf8');
  assert.equal(D('2_SQL_中間レビューの返信の知らせ.sql'), NOTIFY);
  for (const f of ['1_最初に確認_読むだけ.sql', '3_確認_読むだけ.sql']) assert.doesNotMatch(D(f), /\b(insert|update|delete|drop|alter|create|grant|revoke)\b/i, f);
  const S = await setup({ notify: false });
  const pre = await S.q(D('1_最初に確認_読むだけ.sql'));
  assert.deepEqual(pre.map(r => r.結果.slice(0, 2)), ['OK', '参考', 'いい', '0']);
  await S.pg.exec('reset role'); await S.pg.exec(D('2_SQL_中間レビューの返信の知らせ.sql')); await S.pg.exec('set role service_role');
  const post1 = await S.q(D('3_確認_読むだけ.sql'));
  assert.deepEqual(post1.map(r => r.結果), ['OK', 'OK', 'OK', 'OK', 'OK', '0']);
  await submitted(S);
  await post(S, 'E5', 'reply', 'review', 'x');
  assert.equal((await S.q(D('3_確認_読むだけ.sql')))[5].結果, '1');
  await S.pg.exec('reset role'); await S.pg.exec(D('戻す_SQL.sql')); await S.pg.exec('set role service_role');
  assert.equal((await S.q(`select count(*)::int n from pg_trigger where tgname = 'mr_replies_notify'`))[0].n, 0);
  assert.equal((await post(S, 'E5', 'reply', 'review', 'y')).status, 200, 'replies still save');
  assert.equal((await notes(S)).length, 1, 'the notice made before stays; no new one');
});
