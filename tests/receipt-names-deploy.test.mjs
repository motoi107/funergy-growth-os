// deploy/receipt-names（レシートの名前・Moto 2026-12-26 11:54 HST）: the copy is the migration; the two one-file functions are today's sources; the function before the
// SQL works as before; the check only reads; twice the same; the rollback puts the functions back and renames nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';

const { PGlite } = await import(process.env.BOT_PGLITE_MODULE || './runtime/node_modules/@electric-sql/pglite/dist/index.js');
const rd = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8'), sha = f => crypto.createHash('sha256').update(fs.readFileSync(new URL('../' + f, import.meta.url))).digest('hex');
const D = 'deploy/receipt-names/', MIG = '20270115090000_invoice_receipt_names.sql', dir = new URL('../supabase/migrations/', import.meta.url);
const files = fs.readdirSync(dir).filter(f => /^\d{14}_invoice_.*\.sql$/.test(f)).sort(), prior = files.slice(0, files.indexOf(MIG));
const base = `create role anon; create role authenticated; create role service_role bypassrls;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
  create table public.manager_auth(user_id uuid primary key, role text, emp_id text); create table public.app_state(key text primary key, value json, updated_at timestamptz);`;
const fns = async pg => (await pg.query(`select p.proname, md5(p.prosrc) src, p.proacl::text acl from pg_proc p where p.pronamespace='public'::regnamespace and p.proname like 'invoice\\_%' order by 1, 2`)).rows;
const onlyReads = s => !/^\s*(insert|update|delete|create|drop|alter|grant|revoke|do|truncate)\s/im.test(s.replace(/--.*$/gm, ''));

test('the files, the copy, the one-file functions, the steps in order', { skip: process.env.INVOICE_MUTATION_RUN ? 'a mutation run checks behaviour only' : false }, () => {
  assert.deepEqual(fs.readdirSync(new URL('../' + D, import.meta.url)).sort(), ['1_関数_invoice-intake_index.ts', '2_SQL_レシートの名前.sql', '3_確認_読むだけ.sql', '4_関数_ftm-expense_index.ts', '5_アプリのレシートの店名を直す.sql', 'source.json', '手順.md'].sort());
  assert.equal(rd(D + '2_SQL_レシートの名前.sql'), rd('supabase/migrations/' + MIG)); assert.ok(onlyReads(rd(D + '3_確認_読むだけ.sql')));
  const src = JSON.parse(rd(D + 'source.json')), prev = JSON.parse(rd('deploy/invoice-no-review/source.json')).intake, prevF = JSON.parse(rd('deploy/ftm-reimburse-v1264/source.json')).ftm_expense;
  assert.equal(src.migration, 'supabase/migrations/' + MIG); assert.equal(sha(D + '1_関数_invoice-intake_index.ts'), src.intake.bundle_sha256); assert.equal(sha(D + '4_関数_ftm-expense_index.ts'), src.ftm_expense.bundle_sha256);
  for (const k of ['intake', 'ftm_expense']) for (const [f, h] of Object.entries(src[k].sources)) assert.equal(sha(f), h, f + ': rebuild the one-file functions');
  assert.deepEqual(Object.keys(src.intake.sources).filter(f => src.intake.sources[f] !== prev.sources[f]).sort(), ['invoice/naming.mjs', 'supabase/functions/invoice-intake/handler.mjs'], 'only these differ from v34');
  assert.deepEqual(Object.keys(src.ftm_expense.sources).filter(f => src.ftm_expense.sources[f] !== prevF.sources[f]).sort(), ['invoice/naming.mjs', 'supabase/functions/ftm-expense/handler.mjs'], 'only these differ from v3');
  const a = rd(D + '1_関数_invoice-intake_index.ts'), b = rd(D + '4_関数_ftm-expense_index.ts');
  assert.deepEqual((a.match(/^\s*import\s.*$/gm) || []).map(s => s.trim()), ['import { PDFDocument } from "npm:pdf-lib@1.17.1";']); assert.deepEqual(b.match(/^\s*import\s.*$/gm) || [], []);
  for (const x of [a, b]) { assert.ok(/Deno\.serve\(createHandler/.test(x)); assert.ok(x.includes('function receiptName(')); }
  const steps = rd(D + '手順.md'); let at = -1;
  for (const k of ['本番に入れる前に Moto さんの OK', '1. **Edge Functions → invoice-intake**', '2. `2_SQL_', '3. `3_確認', '4. **Edge Functions → ftm-expense**', '5. `5_アプリ', '6. アプリ 1285']) { const i = steps.indexOf(k); assert.ok(i > at, k); at = i; }
});

test('stops before the last one; twice the same; closed to the browser; the rollback puts the functions back', async () => {
  const M = rd('supabase/migrations/' + MIG), CHECK = rd(D + '3_確認_読むだけ.sql'), FIVE = rd(D + '5_アプリのレシートの店名を直す.sql'), pg = new PGlite(), early = new PGlite();
  try {
    await early.exec(base); for (const f of prior.slice(0, -1)) await early.exec(fs.readFileSync(new URL(f, dir), 'utf8'));
    await assert.rejects(early.exec(M), /先に 20270114090000_invoice_no_review\.sql/); await early.exec('rollback').catch(() => {}); assert.equal((await early.query(`select to_regprocedure('public.invoice_receipt_parts(uuid)') v`)).rows[0].v, null);
    await pg.exec(base); for (const f of prior) await pg.exec(fs.readFileSync(new URL(f, dir), 'utf8'));
    const before = await fns(pg), check = async () => Object.fromEntries((await pg.query(CHECK)).rows.map(x => [x.check_name.split(' ')[0], x.result]));
    assert.equal((await check())[1], 'false'); await assert.rejects(pg.exec(FIVE), /先に 2_SQL_/); await pg.exec('rollback').catch(() => {});
    await pg.exec(M); const once = await fns(pg); await pg.exec(M); assert.deepEqual(await fns(pg), once); await pg.exec(FIVE);
    assert.deepEqual(await check(), { 1: 'true', 2: '0・0・0', 3: '0・0', 4: '0', 5: '0', 6: 'true' });
    assert.deepEqual(once.filter(x => !before.some(y => y.proname === x.proname && y.src === x.src)).map(x => x.proname).sort(), ['invoice_ftm_receipt_begin', 'invoice_qb_send_context', 'invoice_receipt_named', 'invoice_receipt_parts', 'invoice_rename_due', 'invoice_rename_waiting', 'invoice_rename_waiting_all']);
    await pg.exec(rd('db/receipt-names-rollback.sql')); assert.deepEqual(await fns(pg), before); await pg.exec(M); assert.deepEqual(await fns(pg), once, 'and in again');
  } finally { await pg.close(); await early.close(); }
});
