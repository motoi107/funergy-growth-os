// v1246 の入れる一式（deploy/career-q4-v1246/）：SQL の写しが元と同じ・1 ファイルの secure-state が今の部品から作ったもの・手順の順・
// 確かめの SQL が通る（前：1 が OK／あと：1〜5 が OK）・2 回流しても同じ・戻す SQL は関数だけ外して表と記録は残す。本物の SQL（PGlite）と合成データだけ。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';

const rd = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const D = 'deploy/career-q4-v1246/';
const MIG = 'supabase/migrations/20261222090000_career_q4_flow.sql';

test('the deploy folder: copies equal their sources; the one-file function is up to date; the steps name every file in order', () => {
  assert.equal(rd(D + '1_最初に確認_読むだけ.sql'), rd('db/career-q4-precheck.sql'));
  assert.equal(rd(D + '2_SQL_キャリア設定とQ4の本人評価.sql'), rd(MIG));
  assert.equal(rd(D + '4_確認_読むだけ.sql'), rd('db/career-q4-postcheck.sql'));
  assert.equal(rd(D + '戻す_SQL.sql'), rd('db/career-q4-rollback.sql'));
  // v1247 から build() は deploy/career-fixes-v1247/ に書く。v1246 の 1 ファイルは渡したときのまま（sha256 で固定・Moto さん 12/1 に入れた）
  const one = rd(D + '3_関数_secure-state_index.ts');
  assert.equal(crypto.createHash('sha256').update(one).digest('hex'), '5bdf30206b520367d9f830b0ece598e4d70c2d9c3b31e15b4caac6400a641f40', 'the v1246 one file is as handed over');
  for (const a of ['cs4_self_start', 'cs4_self_save', 'cs4_self_submit', 'cs_set_list', 'cs_set_get', 'cs_set_save', 'cs_set_migrate', 'cs4self: 1', 'csset: 1']) assert.ok(one.includes(a), a);
  assert.ok(!/verifyPin/.test(one), 'no PIN check source in the public file');
  assert.ok(!/SUPABASE_SERVICE_ROLE_KEY\s*=\s*['"]/.test(one), 'no key in the file');
  const h = rd(D + '手順.md');
  const order = ['1_最初に確認_読むだけ.sql', '2_SQL_キャリア設定とQ4の本人評価.sql', '3_関数_secure-state_index.ts', '4_確認_読むだけ.sql'].map(f => h.indexOf(f));
  assert.ok(order.every((x, i) => x > 0 && (i === 0 || x > order[i - 1])), 'the steps are in order');
  assert.match(h, /deploy\/s-grade-perm-v1243\/3_関数_secure-state_index\.ts/, 'the rollback names the previous one file');
});

test('precheck → SQL (twice) → postcheck; the rollback removes the functions only and keeps tables and answers', async () => {
  const { PGlite } = await import('./runtime/node_modules/@electric-sql/pglite/dist/index.js');
  const db = new PGlite();
  await db.exec(`create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create table public.employees(id text primary key, name text, store text, status text, data jsonb);
    create table public.wr_people(emp_id text primary key, name text not null, role text, grade integer);
    create table public.app_state(key text primary key, value jsonb, updated_at timestamptz not null default now());`);
  // 前の SQL がまだ：1 が NG
  let pre = (await db.query(rd('db/career-q4-precheck.sql'))).rows;
  assert.match(pre[0].result, /^NG/); assert.equal(pre[2].result, '—', 'no error while the table is missing');
  let post0 = (await db.query(rd('db/career-q4-postcheck.sql'))).rows;   // 入れる前に流しても止まらない
  assert.deepEqual(post0.map(r => r.result), ['NG', 'NG', 'NG', 'NG', 'NG', '—', '—']);
  await db.exec(rd('supabase/migrations/20261214090000_csq4.sql'));
  pre = (await db.query(rd('db/career-q4-precheck.sql'))).rows;
  assert.equal(pre[0].result, 'OK'); assert.equal(pre[1].result, 'いいえ'); assert.equal(pre[2].result, '0');
  await db.exec(rd(MIG)); await db.exec(rd(MIG));   // 2 回流しても同じ
  const post = (await db.query(rd('db/career-q4-postcheck.sql'))).rows;
  for (const r of post.slice(0, 5)) assert.equal(r.result, 'OK', r.check);
  assert.equal(post[5].result, '0'); assert.equal(post[6].result, '0');
  pre = (await db.query(rd('db/career-q4-precheck.sql'))).rows;
  assert.equal(pre[1].result, 'はい', 'the precheck sees it was installed');
  // 戻す：関数だけ外す（表・列は残る）
  await db.exec(rd('db/career-q4-rollback.sql'));
  const fn = async s => (await db.query(`select to_regprocedure($1) is not null as x`, [s])).rows[0].x;
  assert.equal(await fn('public.csq4_self_submit(bigint,integer,boolean,text,text)'), false);
  assert.equal(await fn('public.career_settings_save(jsonb,text,text,text,text)'), false);
  assert.ok((await db.query(`select to_regclass('public.career_settings') is not null as x`)).rows[0].x, 'the table stays');
  assert.ok((await db.query(`select count(*)::int n from information_schema.columns where table_name = 'csq4_evals' and column_name = 'self_entries'`)).rows[0].n === 1, 'the column stays');
  const after = (await db.query(rd('db/career-q4-postcheck.sql'))).rows;
  assert.equal(after[0].result, 'NG'); assert.equal(after[1].result, 'NG');
  // もう一度入れると元どおり
  await db.exec(rd(MIG));
  for (const r of (await db.query(rd('db/career-q4-postcheck.sql'))).rows.slice(0, 5)) assert.equal(r.result, 'OK', r.check);
  await db.close();
});
