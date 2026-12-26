// deploy/invoice-receipt-flow-v1261（Invoice・レシートの 2 つの経路 段階 1・UI案114 の 1）: the copies are the repository files, the
// one-file function is the bundle of today's sources, the check SQL tells before from after, and the rollback SQL puts back exactly what
// the migration replaced (and refuses while an original still has a 要確認 name).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';

const { PGlite } = await import(process.env.BOT_PGLITE_MODULE || './runtime/node_modules/@electric-sql/pglite/dist/index.js');
const rd = f => fs.readFileSync(new URL('../' + f, import.meta.url));
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const D = 'deploy/invoice-receipt-flow-v1261/';
const MIG = '20261228090000_invoice_complete_known.sql';
const dir = new URL('../supabase/migrations/', import.meta.url);
const files = fs.readdirSync(dir).filter(f => /^\d{14}_invoice_.*\.sql$/.test(f)).sort();
// The migrations production had before this one (FTM の通常レシート, 20261229090000, came after it).
const prior = files.slice(0, files.indexOf(MIG));
const base = `create role anon; create role authenticated; create role service_role bypassrls;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
  create table public.manager_auth(user_id uuid primary key, role text, emp_id text); create table public.app_state(key text primary key, value json, updated_at timestamptz);`;
const fns = async pg => (await pg.query(`select p.proname, pg_get_function_identity_arguments(p.oid) args, p.prosrc, p.proacl::text acl, p.provolatile
  from pg_proc p where p.pronamespace='public'::regnamespace and p.proname like 'invoice\\_%' order by 1, 2`)).rows;

test('deploy/invoice-receipt-flow-v1261: copies of the repository files; the one-file function is the bundle of today\'s sources; the steps in order',
  { skip: process.env.INVOICE_MUTATION_RUN ? 'a mutation run checks behaviour only' : false }, () => {
  assert.deepEqual(fs.readdirSync(new URL('../' + D, import.meta.url)).sort(),
    ['1_追加のSQL_分かれば完了と要確認の名前.sql', '2_確認のSQL_読むだけ.sql', '3_関数_invoice-intake_index.ts', 'source.json', '手順.md'].sort());
  assert.ok(rd(D + '1_追加のSQL_分かれば完了と要確認の名前.sql').equals(rd('supabase/migrations/' + MIG)));
  assert.deepEqual(files.slice(files.indexOf(MIG)), [MIG, '20261229090000_invoice_ftm_receipts.sql', '20261231110000_invoice_app_receipt_qb.sql', '20270106090000_invoice_app_receipt_office.sql', '20270111090000_invoice_qb_all.sql', '20270113090000_invoice_qb_receipts_from.sql', '20270114090000_invoice_no_review.sql', '20270115090000_invoice_receipt_names.sql'], 'what came after it');
  // The sources moved on with FTM の通常レシート (deploy/invoice-ftm-receipts-v1262 is built from the current ones): this folder is
  // 段階 1 as PR #270 has it after the fixes of 2026-12-09 (Codex's re-review; v28 of 2026-12-08 was efe2c63d…), the function to go back
  // to from v1262.
  const src = JSON.parse(rd(D + 'source.json'));
  assert.equal(sha(rd(D + '3_関数_invoice-intake_index.ts')), src.bundle_sha256);
  assert.equal(src.bundle_sha256, 'a1d21a26191fc781768676f09e6e0d4e817f20c148338cb7ed213fe8c0081294');
  const want = ['supabase/functions/invoice-intake/index.ts', 'supabase/functions/invoice-intake/handler.mjs',
    ...fs.readdirSync(new URL('../invoice/', import.meta.url)).filter(f => f.endsWith('.mjs') && f !== 'settle.mjs').sort().map(f => 'invoice/' + f)];
  assert.deepEqual(Object.keys(src.sources).sort(), want.sort());
  const bundle = rd(D + '3_関数_invoice-intake_index.ts').toString();
  const imports = bundle.match(/^\s*import\s.*$/gm) || [];
  assert.deepEqual(imports.map(s => s.trim()), ['import { PDFDocument } from "npm:pdf-lib@1.17.1";'], 'pdf-lib is the only import');
  assert.ok(/Deno\.serve\(createHandler/.test(bundle) && /waitUntil/.test(bundle));
  for (const k of ['invoice_auto_due', 'invoice_exc_name_due', 'complete_known', 'exc_name', 'exceptionName', 'COMPLETE_KNOWN_REASONS', 'invoice_qb_doc_states', 'FPQB-ATTEMPT-'])
    assert.ok(bundle.includes(k), k);
  const steps = rd(D + '手順.md').toString();
  const at = k => { const i = steps.indexOf(k); assert.ok(i >= 0, k); return i; };
  assert.ok(at('1. **Supabase → SQL Editor**') < at('2. `2_確認のSQL') && at('2. `2_確認のSQL') < at('3. **Edge Functions')
    && at('3. **Edge Functions') < at('4. アプリ v1261 をマージ') && at('4. アプリ v1261 をマージ') < at('5. **ON にする**') && at('5. **ON にする**') < at('6. 確かめる'));
  for (const k of ['1_追加のSQL_分かれば完了と要確認の名前.sql', '2_確認のSQL_読むだけ.sql', '3_関数_invoice-intake_index.ts', '20261216090000', 'npm:pdf-lib@1.17.1',
    'deploy/invoice-qb-reconcile-v1210/3_関数_invoice-intake_index.ts', 'db/invoice-complete-known-rollback.sql', 'Verify JWT は OFF のまま',
    '試しの invoice を作って本番の QuickBooks に送ることはしないでください', 'ChatGPT 側の定期タスクは変えません', '1〜5 がすべて true'])
    assert.ok(steps.includes(k), k);
});

test('the check SQL: 1-5 true after the SQL, the switches as set; the migration stops without B-3; the rollback puts back what was there', async () => {
  const CHECK = rd(D + '2_確認のSQL_読むだけ.sql').toString();
  const BACK = rd('db/invoice-complete-known-rollback.sql').toString();
  assert.ok(!/^\s*(insert|update|delete|create|drop|alter|grant|revoke)\s/im.test(CHECK.replace(/--.*$/gm, '')), 'the check SQL only reads');
  const pg = new PGlite(), early = new PGlite();
  try {
    // Without 20261216090000 it stops and changes nothing.
    await early.exec(base);
    for (const f of prior.filter(f => f !== '20261216090000_invoice_qb_reconcile.sql')) await early.exec(fs.readFileSync(new URL(f, dir), 'utf8'));
    const before0 = await fns(early);
    await assert.rejects(early.exec(fs.readFileSync(new URL(MIG, dir), 'utf8')), /先に 20261216090000_invoice_qb_reconcile\.sql を流してください/);
    assert.deepEqual(await fns(early), before0);
    // A database like production's (everything before it), then the migration.
    await pg.exec(base);
    for (const f of prior) await pg.exec(fs.readFileSync(new URL(f, dir), 'utf8'));
    const before = await fns(pg);
    await pg.exec(fs.readFileSync(new URL(MIG, dir), 'utf8'));
    let c = (await pg.query(CHECK)).rows[0];
    assert.deepEqual([c['1_関数がある'], c['2_分かれば完了の理由'], c['3_反映の関数'], c['4_反映したら今の名前'], c['5_ブラウザから呼べない'], c['6_分かれば完了_ON'], c['7_要確認の名前_ON']],
      [true, true, true, true, true, false, false]);
    assert.deepEqual([c['8_要確認の書類'], c['9_分かれば完了で反映される数'], c['10_要確認の名前になる原本'], c['11_今_要確認の名前の原本'], c['12_名前の変更に失敗中']].map(Number), [0, 0, 0, 0, 0]);
    await pg.exec(`update invoice_settings set value=value||'{"complete_known":true,"exc_name":true}' where key='mode'`);
    c = (await pg.query(CHECK)).rows[0];
    assert.deepEqual([c['6_分かれば完了_ON'], c['7_要確認の名前_ON']], [true, true]);
    // The rollback refuses while an original has a 要確認 name, then puts back the functions as they were (and removes the four).
    await pg.exec(`update invoice_settings set value=value-'complete_known'-'exc_name' where key='mode';
      insert into invoice_stores(store_id, label) values('F06', 'LaLa');
      insert into invoice_files(drive_file_id, store_id, source, original_name, current_name, rename_key) values('f1', 'F06', 'drive', 'a.pdf', '要確認_合計不明_不明_不明_不明.pdf', 'exc:x');`);
    await assert.rejects(pg.exec(BACK), /要確認_ の名前の原本が残っています/);
    await pg.exec(`update invoice_files set rename_key='orig:f1', current_name='a.pdf'`);
    await pg.exec(BACK);
    assert.deepEqual(await fns(pg), before, 'the functions are as before the migration (bodies and grants)');
    await pg.exec(BACK);
    assert.deepEqual(await fns(pg), before, 'twice the same');
  } finally { await pg.close(); await early.close(); }
});
