// v1269 の入れる一式（deploy/pl-annual-v1269/）：SQL は migrations と同じ・1 ファイルの secure-state は今の部品から作ったもの（pl_* と plfn:1）・
// 確認の SQL は読むだけで、入れたあと 1〜5 が true（関数の本体の md5 はファイルから計算した値と同じ）・入れる前は false・戻す SQL で関数が外れて表は残る・
// 手順に順番と、前の版のあいだの動き・データの入れ方（金額はリポジトリに無い）・戻し方。合成データだけ
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { syntaxCheck } from '../scripts/build-secure-state-one.mjs';
import { PGlite, plWorld } from './pl-vault-world-v1269.mjs';

const rd = p => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const D = 'deploy/pl-annual-v1269/';
const CHECK = rd(D + '3_確認_読むだけ.sql');
const stmts = sql => sql.replace(/--[^\n]*/g, '').split(/;\s*\n/).map(x => x.trim()).filter(Boolean);
async function runCheck(pg) { const out = {}; for (const st of stmts(CHECK)) { let r; try { r = (await pg.query(st)).rows; } catch (e) { out[(st.match(/'([0-9] [^']*)'/) || [])[1]] = 'error: ' + e.message; continue; } if (r[0] && 'ok' in r[0]) out[r[0].chk] = r[0].ok; else if (r[0]) out[r[0].chk] = r; } return out; }

test('the v1269 deploy folder: the SQL is the migration, the one-file function (put in production as v22 on 12/16) is kept as built, with the PL actions', () => {
  assert.deepEqual(fs.readdirSync(new URL('../' + D, import.meta.url)).sort(), ['1_SQL_20270103090000_pl_vault.sql', '2_関数_secure-state_index.ts', '3_確認_読むだけ.sql', '手順.md']);
  assert.equal(rd(D + '1_SQL_20270103090000_pl_vault.sql'), rd('supabase/migrations/20270103090000_pl_vault.sql'));
  // 直し（deploy/pl-vault-fix-v1269/）から build() はそちらに書く。v1269 の 1 ファイルは本番 v22 に入れたまま（sha256 で固定・戻すときに使う）
  const one = rd(D + '2_関数_secure-state_index.ts');
  assert.equal(crypto.createHash('sha256').update(one).digest('hex'), '292e9470855d65ccd8e1268a27a8de2cc3238a1fd9a3144b1ed825c2e76eaf84', 'the v1269 one file is as deployed (v22)');
  syntaxCheck(one);
  for (const a of ['pl_year: plYear', 'pl_put: plPut', 'pl_confirm: plConfirm', 'pl_plan_put: plPlanPut', 'plfn: 1', 'invul: 1', "INV_UNLOCK_ROLES = ['gm']"]) assert.ok(one.includes(a), a);
  assert.ok(!/verifyPin/.test(one), 'no PIN check source in the public file');
  assert.ok(!/SUPABASE_SERVICE_ROLE_KEY\s*=\s*['"]/.test(one), 'no key in the file');
});

test('the read-only check: only reads; before the SQL 1-4 are false; after the SQL 1-5 are true and the function bodies match the file', async () => {
  assert.ok(!/\b(insert|update|delete|create|drop|alter|grant|revoke|truncate|set_config|perform)\b/i.test(CHECK.replace(/--[^\n]*/g, '').replace(/'[^']*'/g, "''")), 'the check only reads (words inside quotes are privilege names)');
  const base = async () => { const pg = new PGlite(); await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls; grant usage on schema public to service_role, anon, authenticated;
    create table public.app_settings (key text primary key, value jsonb, updated_at timestamptz default now()); insert into public.app_settings values ('pl_public', '{"2026-11":{"S1":{"sales":10,"prov":1}},"_at":1}');
    create function public.t_keep() returns trigger language plpgsql as $$ begin return new; end $$; create trigger fp_pl_public_keep_final before update on public.app_settings for each row execute function public.t_keep();`); return pg; };
  const pg0 = await base();
  const before = await runCheck(pg0);
  assert.equal(before['1 表と RLS'], false); assert.equal(before['3 関数の中身'], false); assert.equal(before['4 関数の権限'], false);
  assert.match(String(before['6 数']), /does not exist/, '6 needs the SQL (run ③ after ①)');
  const pg = await base();
  await pg.exec(rd(D + '1_SQL_20270103090000_pl_vault.sql'));
  const after = await runCheck(pg);
  for (const k of ['1 表と RLS', '2 表の権限', '3 関数の中身', '4 関数の権限', '5 pl_public']) assert.equal(after[k], true, k);
  assert.deepEqual(after['7 pl_public の暫定'].map(r => [r.ym, r.stores]), [['2026-11', 'S1']]);
  // md5 の値は migrations のファイルから（関数の中身を変えたら、確認の SQL も直す）
  const md5 = await pg.query(`select p.proname, md5(p.prosrc) m from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'pl\\_%' order by 1`);
  assert.equal(md5.rows.length, 6);
  for (const r of md5.rows) assert.ok(CHECK.includes(`('${r.proname}',`) && CHECK.includes(`'${r.m}'`), r.proname + ' md5 in the check');
  // 中身を 1 文字変えた関数は 3 が false
  await pg.exec(`create or replace function public.pl_amounts(r jsonb) returns jsonb language sql immutable set search_path = public, pg_temp as $$ select r - 'imp' - 'file' $$;`);
  assert.equal((await runCheck(pg))['3 関数の中身'], false);
});

test('6: counts only (no amounts); rollback drops the functions and keeps the tables and rows', async () => {
  const w = await plWorld({ fix: false });   // v1269 の SQL だけ（直しは deploy/pl-vault-fix-v1269 の試験で）
  await w.pg.exec(`create table public.app_settings (key text primary key, value jsonb, updated_at timestamptz default now()); insert into public.app_settings values ('pl_public', '{}')`);
  const rec = (s, zero) => ({ c: { sales: s, cogs: 1, gp: 1, payroll: 1, opex: 1, netop: 1, netinc: 1 }, ...(zero ? { zero: true } : {}) });
  await w.put([{ store: 'S1', ym: '2026-10', prov: false, rec: rec(100) }, { store: 'S1', ym: '2026-11', prov: true, rec: rec(200) }, { store: 'S2', ym: '2026-10', prov: false, rec: rec(0, true) }]);
  await w.confirm([{ store: 'S1', ym: '2026-11', final: true }]);
  const six = stmts(CHECK).find(s => s.includes("'6 数'"));
  const r = (await w.pg.query(six)).rows;
  assert.equal(r.length, 1);
  assert.deepEqual({ y: r[0].year, n: Number(r[0].store_months), p: Number(r[0].prov_in_file), z: Number(r[0].zero_months), c: Number(r[0].confirmed_marks) }, { y: '2026', n: 3, p: 1, z: 1, c: 1 });
  assert.ok(!Object.keys(r[0]).some(k => /sales|amount|net/i.test(k)), 'no amounts in the check');
  await w.pg.exec(rd('db/pl-vault-rollback.sql'));
  assert.equal((await w.q(`select count(*)::int n from pg_proc where proname like 'pl\\_%'`))[0].n, 0, 'functions removed');
  assert.equal((await w.q('select count(*)::int n from public.pl_months'))[0].n, 3, 'rows kept');
});

test('the steps: order, what the app does while the server is older, how the 2026 data goes in (no amounts in the repo), the way back', () => {
  const h = rd(D + '手順.md');
  assert.match(h, /① SQL → ② 関数 → ③ 確認 → アプリ/);
  assert.match(h, /この端末の PL/, 'what the app shows before the SQL / function');
  assert.match(h, /計画書を取り込む/); assert.match(h, /PLブックを取り込む/); assert.match(h, /1〜11 月/);
  assert.match(h, /金額はリポジトリに書かない/);
  assert.match(h, /db\/pl-vault-rollback\.sql/); assert.match(h, /deploy\/inventory-month-v1260\/2_関数_secure-state_index\.ts/);
  assert.ok(fs.existsSync(new URL('../db/pl-vault-rollback.sql', import.meta.url)));
  assert.ok(!/\$[0-9]{1,3}(,[0-9]{3})+/.test(h), 'no dollar amounts in the steps');
});
