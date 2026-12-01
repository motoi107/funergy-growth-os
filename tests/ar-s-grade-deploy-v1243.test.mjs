// v1243 の入れる一式（deploy/s-grade-perm-v1243/）：SQL の写しが元と同じ・1 ファイルの secure-state が今の部品から作ったもの・
// 確かめの SQL が通る・戻す SQL で 20261209090000 の形に戻る（S の枠が残っていれば止まる）。本物の SQL（PGlite）と合成データだけ。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { setup, M, STAGE, G } from './approval-rules-world.mjs';
import { OUT } from '../scripts/build-secure-state-one.mjs';

const rd = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const D = 'deploy/s-grade-perm-v1243/';
const CSQ4 = `create table if not exists public.csq4_periods (period text primary key, starts date not null, ends date not null, version text not null);
  create table if not exists public.csq4_assign (emp_id text not null, period text not null references public.csq4_periods(period), system text not null, grade text, type text,
    ver integer not null default 1, updated_at timestamptz not null default now(), by_emp text, by_name text, by_role text, primary key (emp_id, period));
  grant select on public.csq4_periods to service_role; grant select, insert, update on public.csq4_assign to service_role;   -- 20261214090000 と同じ権限
  insert into public.csq4_periods values ('2026-Q4', '2026-10-01', '2027-01-01', 'CAREER_2026_Q4_V1') on conflict do nothing;
  insert into public.csq4_assign(emp_id, period, system, grade) values ('E4', '2026-Q4', 'S_OFFICE', 'S3');`;

test('the deploy folder: copies equal their sources; the one-file function is up to date; the steps name every file in order', () => {
  // v1246 から build() は deploy/career-q4-v1246/ に書く。v1243 の 1 ファイルは渡したときのまま（sha256 で固定）
  assert.notEqual(OUT, D + '3_関数_secure-state_index.ts');
  assert.equal(rd(D + '1_最初に確認_読むだけ.sql'), rd('db/ar-s-grade-precheck.sql'));
  assert.equal(rd(D + '2_SQL_S の等級の役割.sql'), rd('supabase/migrations/20261221090000_ar_s_grade_roles.sql'));
  assert.equal(rd(D + '4_確認_読むだけ.sql'), rd('db/ar-s-grade-postcheck.sql'));
  assert.equal(rd(D + '戻す_SQL.sql'), rd('db/ar-s-grade-rollback.sql'));
  const one = rd(D + '3_関数_secure-state_index.ts');
  assert.equal(crypto.createHash('sha256').update(one).digest('hex'), 'cc2307359fbcc8ef7a1273e67c59f7d0d35e840fb04a90553b628cbeb348fc27', 'the v1243 one file is as handed over');
  assert.match(one, /scol/); assert.match(one, /sok: 1/); assert.ok(!/verifyPin/.test(one));
  const h = rd(D + '手順.md');
  const order = ['1_最初に確認_読むだけ.sql', '2_SQL_S の等級の役割.sql', '3_関数_secure-state_index.ts', '4_確認_読むだけ.sql'].map(f => h.indexOf(f));
  assert.ok(order.every((x, i) => x > 0 && (i === 0 || x > order[i - 1])), 'the steps are in order');
});

test('the checks pass after the SQL; the rollback stops while an S slot is in a rule, then restores the old functions', async () => {
  const W = await setup();
  const q = async sql => { await W.pg.exec('reset role'); try { return (await W.pg.query(sql)).rows; } finally { await W.pg.exec('set role service_role'); } };
  await W.pg.exec('reset role'); await W.pg.exec(CSQ4);
  const pre = (await W.pg.query(rd('db/ar-s-grade-precheck.sql'))).rows;
  assert.equal(pre[0].result, 'OK'); assert.equal(pre[1].result, 'OK'); assert.equal(pre[4].result, 'いいえ');
  await W.pg.exec(M('20261221090000_ar_s_grade_roles')); await W.pg.exec(M('20261221090000_ar_s_grade_roles'));   // 2 回流しても同じ
  await W.pg.exec('set role service_role');
  const post = await q(rd('db/ar-s-grade-postcheck.sql'));
  for (const r of post.slice(0, 4)) assert.equal(r.result, 'OK', r.check);
  assert.equal(post[4].result, '1');
  await W.activate(); await W.live();
  await W.setRule('reimburse', { default: { stages: [STAGE({ t: 'role', role: 'so3+', scope: 'all' })] } });
  await W.pg.exec('reset role');
  await assert.rejects(W.pg.exec(rd('db/ar-s-grade-rollback.sql')), /STOP: S の等級の枠が残っている/);
  assert.ok((await W.pg.query(`select to_regprocedure('public.ar_s_role_rows()') as f`)).rows[0].f, 'nothing changed');
  await W.pg.exec('set role service_role');
  await W.setRule('reimburse', { default: { stages: [STAGE(G)] } });
  await W.pg.exec('reset role');
  await W.pg.exec(rd('db/ar-s-grade-rollback.sql'));
  assert.equal((await W.pg.query(`select to_regprocedure('public.ar_s_role_rows()') as f`)).rows[0].f, null);
  assert.equal((await W.pg.query(`select public.ar_role_label('so3+') as l`)).rows[0].l, 'so3+', 'old label function');
  assert.ok((await W.pg.query(`select cardinality(public.ar_slot_errors('{"t":"role","role":"so3+","scope":"all"}'::jsonb, false)) as n`)).rows[0].n > 0, 'S roles refused again');
  assert.equal((await W.pg.query(`select has_function_privilege('anon', 'public.ar_role_rows()', 'execute') as x`)).rows[0].x, false);
});
