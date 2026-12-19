// v1269 の直し（Codex #287）の入れる一式（deploy/pl-vault-fix-v1269/）：SQL は migrations と同じ・1 ファイルの secure-state は今の部品から作ったもの（plfn2:1・409 conflict）・
// 確認の SQL は読むだけ・入れる前は 1〜3 が false・入れたあと 1〜5 が true（関数の本体の md5 はファイルから計算した値と同じ）・前からの行と確定の印はそのまま（版 1）・
// 戻す SQL で関数が外れて表は残る・手順に順番・あいだの動き・戻し方。合成データだけ（金額は架空）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { build, OUT, syntaxCheck } from '../scripts/build-secure-state-one.mjs';
import { PGlite, MIG, FIX, plWorld, rec } from './pl-vault-world-v1269.mjs';

const rd = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const D = 'deploy/pl-vault-fix-v1269/';
const CHECK = rd(D + '3_確認_読むだけ.sql'), COUNTS = rd(D + '0_数_読むだけ.sql');
const stmts = sql => sql.replace(/--[^\n]*/g, '').split(/;\s*\n/).map(x => x.trim()).filter(Boolean);
async function runCounts(pg) { return (await pg.query(stmts(COUNTS)[0])).rows; }
async function runCheck(pg) { const out = {}; for (const st of stmts(CHECK)) { const k = (st.match(/'([0-9] [^']*)'/) || [])[1]; let r; try { r = (await pg.query(st)).rows; } catch (e) { out[k] = 'error: ' + e.message; continue; } if (r[0] && 'ok' in r[0]) out[r[0].chk] = r[0].ok; else out[k] = r; } return out; }
const base = async () => { const pg = new PGlite(); await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls; grant usage on schema public to service_role, anon, authenticated;`); await pg.exec(MIG); return pg; };
const bySv = (pg, sql) => pg.query(sql);

test('the fix deploy folder: the SQL is the migration; the one-file function is built from the current parts with the version checks and plfn2', () => {
  assert.deepEqual(fs.readdirSync(new URL('../' + D, import.meta.url)).sort(), ['0_数_読むだけ.sql', '1_SQL_20270104090000_pl_vault_fixes.sql', '2_関数_secure-state_index.ts', '3_確認_読むだけ.sql', '手順.md']);
  assert.equal(rd(D + '1_SQL_20270104090000_pl_vault_fixes.sql'), FIX);
  assert.equal(OUT, D + '2_関数_secure-state_index.ts');
  const one = rd(OUT);
  assert.equal(one, build(), 'the one file is up to date (node scripts/build-secure-state-one.mjs)');
  syntaxCheck(one);
  for (const a of ['pl_year: plYear', 'pl_put2: plPut', 'pl_confirm2: plConfirm', 'pl_plan_put2: plPlanPut', "cs4Rpc(a, 'pl_put2'", "cs4Rpc(a, 'pl_confirm2'", "cs4Rpc(a, 'pl_plan_put2'", 'plfn: 1', 'plfn2: 1', "err('conflict', 409)", 'invul: 1', "INV_UNLOCK_ROLES = ['gm']"]) assert.ok(one.includes(a), a);
  assert.ok(!/verifyPin/.test(one), 'no PIN check source in the public file');
  assert.ok(!one.includes('pl_put: plPut') && !one.includes('pl_confirm: plConfirm') && !one.includes('pl_plan_put: plPlanPut'), 'the old write names are gone');
  assert.ok(!/SUPABASE_SERVICE_ROLE_KEY\s*=\s*['"]/.test(one), 'no key in the file');
});

test('the read-only check: only reads; on the v1269 SQL (production now) 1-3 are false; after the fix 1-5 are true and the function bodies match the file; the data and marks are unchanged', async () => {
  for (const f of [CHECK, COUNTS]) assert.ok(!/\b(insert|update|delete|create|drop|alter|grant|revoke|truncate|set_config|perform)\b/i.test(f.replace(/--[^\n]*/g, '').replace(/'[^']*'/g, "''")), 'the check only reads');
  const pg = await base();
  // 本番に今あるもの（v1269 の SQL）に合成の 3 店月・確定の印 2・計画
  await pg.exec(`insert into public.pl_months (store, ym, rec, prov, ver, file, at) values
      ('S1', '2026-10', '${JSON.stringify(rec(100))}', false, 1, 'PL.xlsx', now()),
      ('S1', '2026-11', '${JSON.stringify(rec(200))}', true, 1, 'PL.xlsx', now()),
      ('S2', '2026-10', '{"c":{"sales":0,"cogs":0,"gp":0,"payroll":0,"exp":0,"opex":0,"netop":0,"othInc":0,"othExp":0,"netOther":0,"netinc":0},"zero":true}', false, 1, 'PL.xlsx', now());
    insert into public.pl_confirms (store, ym, final, note, at, by_name, by_role) values ('S1', '2026-10', true, 'x', now(), 'GM', 'gm'), ('S1', '2026-11', true, 'x', now(), 'GM', 'gm');`).catch(async e => { throw new Error('seed: ' + e.message); });
  const before = await runCheck(pg);
  assert.equal(before['1 確定の印の版'], false); assert.equal(before['2 関数の中身'], false); assert.equal(before['3 関数の権限'], false);
  assert.equal(before['4 表の権限'], true);
  assert.match(String(before['5 今の行の形']), /error: .*pl_rec_ok/, '5 needs the fix SQL');
  const six0 = JSON.stringify(await runCounts(pg));   // 入れる前でも流せる（Codex 2d5fec6 の配布の補足）
  await pg.exec(FIX);
  const after = await runCheck(pg);
  for (const k of ['1 確定の印の版', '2 関数の中身', '3 関数の権限', '4 表の権限', '5 今の行の形']) assert.equal(after[k], true, k);
  assert.equal(JSON.stringify(await runCounts(pg)), six0, 'the counts are the same before and after');
  assert.deepEqual((await bySv(pg, `select store, ym, ver from public.pl_confirms order by 1, 2`)).rows, [{ store: 'S1', ym: '2026-10', ver: 1 }, { store: 'S1', ym: '2026-11', ver: 1 }], 'existing marks get version 1');
  // md5 の値は migrations のファイルから（関数の中身を変えたら、確認の SQL も直す）
  const md5 = await bySv(pg, `select p.proname, md5(p.prosrc) m from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'pl\\_%' order by 1`);
  assert.equal(md5.rows.length, 10);
  for (const r of md5.rows) assert.ok(CHECK.includes(`('${r.proname}',`) && CHECK.includes(`'${r.m}'`), r.proname + ' md5 in the check');
  // 形の合わない行があれば 5 が false
  await pg.exec(`insert into public.pl_months (store, ym, rec, prov, ver, file, at) values ('S3', '2026-10', '{}', false, 1, 'x', now())`);
  assert.equal((await runCheck(pg))['5 今の行の形'], false);
  // 中身を 1 文字変えた関数は 2 が false
  await pg.exec(`create or replace function public.pl_rec_ok(r jsonb) returns boolean language sql immutable set search_path = public, pg_temp as $$ select true $$;`);
  assert.equal((await runCheck(pg))['2 関数の中身'], false);
});

test('the fix on top of the v1269 SQL: a confirmation the old function would send (no versions) changes nothing; the rollback removes the functions and keeps the rows', async () => {
  const w = await plWorld();
  await w.put([{ store: 'S1', ym: '2026-10', prov: true, rec: rec(100) }]);
  await assert.rejects(w.call('select public.pl_confirm($1::jsonb, $2, $3, $4, $5) r', [JSON.stringify([{ store: 'S1', ym: '2026-10', final: true }]), '', 'E1', 'Cora CEO', 'ceo']), /pl_old_protocol/, 'what v22 calls: refused, nothing written');
  await assert.rejects(w.call('select public.pl_put($1::jsonb, $2, $3, $4, $5, $6) r', [JSON.stringify([{ store: 'S1', ym: '2026-10', prov: false, rec: rec(300) }]), 'x', '', 'E2', 'Gabe GM', 'gm']), /pl_old_protocol/);
  assert.equal((await w.q('select count(*)::int n from public.pl_confirms'))[0].n, 0);
  await w.pg.exec(rd('db/pl-vault-rollback.sql'));
  assert.equal((await w.q(`select count(*)::int n from pg_proc where proname like 'pl\\_%'`))[0].n, 0, 'functions removed (pl_rec_ok and the *2 functions too)');
  assert.equal((await w.q('select count(*)::int n from public.pl_months'))[0].n, 1, 'rows kept');
});

test('going back to the v1269 SQL: running it again restores the old functions over the fix and keeps the rows', async () => {
  const w = await plWorld();
  await w.put([{ store: 'S1', ym: '2026-10', prov: false, rec: rec(100) }]);
  const back = rd(D + '手順.md').match(/`(drop function if exists public\.pl_rec_ok[^`]+)`/)[1];
  await w.pg.exec(MIG); await w.pg.exec(back);
  assert.equal((await w.q('select count(*)::int n from public.pl_months'))[0].n, 1);
  assert.equal((await w.q(`select count(*)::int n from pg_proc where proname like 'pl\\_%'`))[0].n, 6);
});

test('the steps: order, what happens between the steps, the check, the way back, no amounts', () => {
  const h = rd(D + '手順.md');
  assert.match(h, /① SQL → ② 関数 → ③ 確認 → アプリ/);
  assert.match(h, /Moto さんが「入れてよい」と言ってから/);
  assert.match(h, /2 分以内/);
  assert.match(h, /plfn2:1/);
  assert.match(h, /SQL が断る（400 bad_value・何も書かない）/, 'between ① and ②'); assert.match(h, /0_数_読むだけ.sql/);
  assert.match(h, /deploy\/pl-annual-v1269\/2_関数_secure-state_index\.ts/); assert.match(h, /deploy\/pl-annual-v1269\/1_SQL_20270103090000_pl_vault\.sql/);
  assert.match(h, /db\/pl-vault-rollback\.sql/);
  assert.ok(!/\$[0-9]{1,3}(,[0-9]{3})+/.test(h), 'no dollar amounts in the steps');
});
