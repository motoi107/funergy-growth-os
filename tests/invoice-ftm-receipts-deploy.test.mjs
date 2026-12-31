// deploy/invoice-ftm-receipts-v1262（Invoice・レシートの 2 つの経路 段階 2・FTM の通常レシート）: the copy is the migration, the two
// one-file functions are the bundles of today's sources, the check SQL tells before from after without showing the key, and the rollback
// SQL puts back exactly what the migration replaced (and refuses once FTM has sent a receipt).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';

const { PGlite } = await import(process.env.BOT_PGLITE_MODULE || './runtime/node_modules/@electric-sql/pglite/dist/index.js');
const rd = f => fs.readFileSync(new URL('../' + f, import.meta.url));
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const D = 'deploy/invoice-ftm-receipts-v1262/';
const MIG = '20261229090000_invoice_ftm_receipts.sql';
const INTAKE_V1262_BUNDLE = '07205da2369c95c226605939beb5fcf576238cb51b353c54a7561ce99e837b46';   // deploy/invoice-ftm-receipts-v1262 の invoice-intake（本番 v30・2026-12-09。アプリのレシートの前）
const FTM_V1262_BUNDLE = '5f1a4f018c69f387d5d465ffb3ae1723c25ab16ba22466b2b45db0f8e4bb38bb';   // deploy/invoice-ftm-receipts-v1262 の ftm-expense（段階 2 だけ）
const dir = new URL('../supabase/migrations/', import.meta.url);
const files = fs.readdirSync(dir).filter(f => /^\d{14}_invoice_.*\.sql$/.test(f)).sort();
const prior = files.slice(0, files.indexOf(MIG));
const base = `create role anon; create role authenticated; create role service_role bypassrls;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
  create table public.manager_auth(user_id uuid primary key, role text, emp_id text); create table public.app_state(key text primary key, value json, updated_at timestamptz);`;
const fns = async pg => (await pg.query(`select p.proname, pg_get_function_identity_arguments(p.oid) args, p.prosrc, p.proacl::text acl, p.provolatile
  from pg_proc p where p.pronamespace='public'::regnamespace and p.proname like 'invoice\\_%' order by 1, 2`)).rows;

test('deploy/invoice-ftm-receipts-v1262: the copy, the two bundles of today\'s sources, the steps in order',
  { skip: process.env.INVOICE_MUTATION_RUN ? 'a mutation run checks behaviour only' : false }, () => {
  assert.deepEqual(fs.readdirSync(new URL('../' + D, import.meta.url)).sort(),
    ['1_追加のSQL_FTMのレシート.sql', '2_確認のSQL_読むだけ.sql', '3_関数_invoice-intake_index.ts', '4_関数_ftm-expense_index.ts', 'source.json', '手順.md'].sort());
  assert.ok(rd(D + '1_追加のSQL_FTMのレシート.sql').equals(rd('supabase/migrations/' + MIG)));
  assert.deepEqual(files.slice(files.indexOf(MIG)), [MIG, '20261231110000_invoice_app_receipt_qb.sql', '20270106090000_invoice_app_receipt_office.sql', '20270111090000_invoice_qb_all.sql', '20270113090000_invoice_qb_receipts_from.sql', '20270114090000_invoice_no_review.sql', '20270115090000_invoice_receipt_names.sql'], 'what came after it');
  const src = JSON.parse(rd(D + 'source.json'));
  assert.equal(src.migration, 'supabase/migrations/' + MIG);
  // Any source edited after the bundle was made fails here: build again (esbuild 0.28.2, the options in source.json's note).
  for (const [key, file, want] of [
    ['intake', '3_関数_invoice-intake_index.ts', ['supabase/functions/invoice-intake/index.ts', 'supabase/functions/invoice-intake/handler.mjs',
      ...fs.readdirSync(new URL('../invoice/', import.meta.url)).filter(f => f.endsWith('.mjs') && f !== 'settle.mjs').sort().map(f => 'invoice/' + f)]],
    ['ftm_expense', '4_関数_ftm-expense_index.ts', ['supabase/functions/ftm-expense/index.ts', 'supabase/functions/ftm-expense/handler.mjs',
      'invoice/dates.mjs', 'invoice/decimal.mjs', 'invoice/dedupe.mjs', 'invoice/drive.mjs', 'invoice/rules.mjs', 'invoice/units.mjs']]]) {
    assert.equal(sha(rd(D + file)), src[key].bundle_sha256, file);
    assert.deepEqual(Object.keys(src[key].sources).sort(), want.sort(), key);
    // ftm-expense moved on with 段階 3 (立替・ガソリン代: deploy/ftm-reimburse-v1264 is built from the current sources). This bundle
    // is 段階 2 alone, and the function to go back to from v1264.
    if (key === 'ftm_expense') { assert.equal(src[key].bundle_sha256, FTM_V1262_BUNDLE, 'the 段階 2 bundle'); continue; }
    // invoice-intake moved on with アプリのレシート → QuickBooks (deploy/invoice-app-receipt-qb-v1266, then deploy/invoice-app-receipt-office,
    // which is built from the current sources).
    // This bundle is production's v30 (2026-12-09), the function to go back to from v1266.
    if (key === 'intake') { assert.equal(src[key].bundle_sha256, INTAKE_V1262_BUNDLE, 'production v30'); continue; }
    for (const [f, h] of Object.entries(src[key].sources)) assert.equal(sha(rd(f)), h, `${f} changed after ${file} was built`);
  }
  const intake = rd(D + '3_関数_invoice-intake_index.ts').toString(), ftm = rd(D + '4_関数_ftm-expense_index.ts').toString();
  assert.deepEqual((intake.match(/^\s*import\s.*$/gm) || []).map(s => s.trim()), ['import { PDFDocument } from "npm:pdf-lib@1.17.1";'], 'pdf-lib is the only import');
  assert.deepEqual(ftm.match(/^\s*import\s.*$/gm) || [], [], 'ftm-expense imports nothing');
  for (const k of ['invoice_ftm_meta', 'ftm_amount_differs', 'complete_known', 'exceptionName', 'invoice_qb_doc_states']) assert.ok(intake.includes(k), k);
  for (const k of ['invoice_ftm_key', 'invoice_ftm_receipt_begin', 'invoice_ftm_receipt_done', 'invoice_ftm_status', 'FTM Receipts', 'ftm_evidence',
    'uploadType=multipart', 'drive_unavailable']) assert.ok(ftm.includes(k), k);
  for (const b of [intake, ftm]) assert.ok(/Deno\.serve\(createHandler/.test(b));
  const steps = rd(D + '手順.md').toString();
  const at = k => { const i = steps.indexOf(k); assert.ok(i >= 0, k); return i; };
  const order = ['1. **Supabase → SQL Editor**', '2. `2_確認のSQL', '3. **Edge Functions → invoice-intake**', '4. **Edge Functions → 新しい関数 ftm-expense**',
    '5. アプリ v1262 をマージ', '6. **鍵を入れる**', '7. 確かめる'];
  for (let i = 1; i < order.length; i++) assert.ok(at(order[i - 1]) < at(order[i]), order[i]);
  for (const k of ['1_追加のSQL_FTMのレシート.sql', '20261228090000', '3_関数_invoice-intake_index.ts', '4_関数_ftm-expense_index.ts', 'npm:pdf-lib@1.17.1',
    'deploy/invoice-receipt-flow-v1261/3_関数_invoice-intake_index.ts', 'db/invoice-ftm-receipts-rollback.sql', 'Verify JWT は OFF',
    'SHA-256', '鍵そのものはチャットにもリポジトリにも書きません', '試しの画像', 'ChatGPT 側の定期タスクは変えません', '1〜6 がすべて true', 'docs/FTM_EXPENSE_API_JA.md'])
    assert.ok(steps.includes(k), k);
});

test('the check SQL: 1-6 true after the SQL, the key never shown; the migration stops without 段階 1; the rollback puts back what was there', async () => {
  const CHECK = rd(D + '2_確認のSQL_読むだけ.sql').toString();
  const BACK = rd('db/invoice-ftm-receipts-rollback.sql').toString();
  assert.ok(!/^\s*(insert|update|delete|create|drop|alter|grant|revoke)\s/im.test(CHECK.replace(/--.*$/gm, '')), 'the check SQL only reads');
  const pg = new PGlite(), early = new PGlite();
  try {
    await early.exec(base);
    for (const f of prior.filter(f => f !== '20261228090000_invoice_complete_known.sql')) await early.exec(fs.readFileSync(new URL(f, dir), 'utf8'));
    const before0 = await fns(early);
    await assert.rejects(early.exec(fs.readFileSync(new URL(MIG, dir), 'utf8')), /先に 20261228090000_invoice_complete_known\.sql を流してください/);
    assert.deepEqual(await fns(early), before0);
    assert.equal((await early.query(`select to_regclass('public.invoice_ftm_receipts') t`)).rows[0].t, null, 'nothing made');

    await pg.exec(base);
    for (const f of prior) await pg.exec(fs.readFileSync(new URL(f, dir), 'utf8'));
    const before = await fns(pg);
    await pg.exec(fs.readFileSync(new URL(MIG, dir), 'utf8'));
    await pg.exec(fs.readFileSync(new URL(MIG, dir), 'utf8'));   // twice: the same
    let c = (await pg.query(CHECK)).rows[0];
    assert.deepEqual(['1_関数がある', '2_表がある', '3_原本と置き場', '4_名前と_QuickBooks', '5_ブラウザから読めない', '6_費目', '7_受け付け_ON', '8_鍵が入っている'].map(k => c[k]),
      [true, true, true, true, true, true, false, false]);
    assert.deepEqual(['9_届いたレシート', '10_保存の途中', '11_FTM_Receipts_フォルダ'].map(k => Number(c[k])), [0, 0, 0]);
    assert.ok(!Object.values(c).some(v => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)), 'no hash in the answer');
    const key = sha('synthetic-key-for-the-check-only-000000');
    await pg.query(`update invoice_settings set value = jsonb_build_object('sha256', $1::text, 'enabled', true) where key='ftm'`, [key]);
    c = (await pg.query(CHECK)).rows[0];
    assert.deepEqual([c['7_受け付け_ON'], c['8_鍵が入っている']], [true, true]);
    assert.ok(!JSON.stringify(c).includes(key), 'the key\'s hash is not shown');

    // The rollback refuses once FTM has sent a receipt (then the key is switched off instead), and otherwise puts back the functions.
    await pg.exec(`insert into invoice_stores(store_id, label, root_folder_id) values('F06', 'LaLa', 'root-f06');
      insert into invoice_ftm_receipts(evidence_id, emp_id, store_id, category_id, mime_type, size_bytes, sha256, body_hash)
      values('EV-TEST01', '101', 'F06', 'supply', 'image/png', 10, repeat('a', 64), repeat('b', 64));`);
    await assert.rejects(pg.exec(BACK), /FTM のレシートがあります/);
    assert.equal((await pg.query(`select value->>'enabled' e from invoice_settings where key='ftm'`)).rows[0].e, 'true', 'nothing changed');
    await pg.exec(`delete from invoice_ftm_receipts`);
    await pg.exec(BACK);
    assert.deepEqual(await fns(pg), before, 'the functions are as before the migration (bodies and grants)');
    assert.equal((await pg.query(`select value->>'enabled' e from invoice_settings where key='ftm'`)).rows[0].e, 'false', 'receiving is off');
    await pg.exec(BACK);
    assert.deepEqual(await fns(pg), before, 'twice the same');
  } finally { await pg.close(); await early.close(); }
});
