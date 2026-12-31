// deploy/invoice-app-receipt-qb-v1266（アプリのレシート → QuickBooks）: the copy is the migration, the one-file function is the bundle of
// today's sources, the check SQL only reads, the ON SQL stops unless Funergy＋'s Gmail sends and keeps the first start, and the migration
// stops (changing nothing) without 段階 2 or on a send check it does not know; the rollback puts the send check back.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';

const { PGlite } = await import(process.env.BOT_PGLITE_MODULE || './runtime/node_modules/@electric-sql/pglite/dist/index.js');
const rd = f => fs.readFileSync(new URL('../' + f, import.meta.url));
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const D = 'deploy/invoice-app-receipt-qb-v1266/';
const MIG = '20261231110000_invoice_app_receipt_qb.sql';
const dir = new URL('../supabase/migrations/', import.meta.url);
const files = fs.readdirSync(dir).filter(f => /^\d{14}_invoice_.*\.sql$/.test(f)).sort();
const prior = files.slice(0, files.indexOf(MIG));
const base = `create role anon; create role authenticated; create role service_role bypassrls;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
  create table public.manager_auth(user_id uuid primary key, role text, emp_id text); create table public.app_state(key text primary key, value json, updated_at timestamptz);
  create table public.stores(id text primary key, name text);`;
const fns = async pg => (await pg.query(`select p.proname, pg_get_function_identity_arguments(p.oid) args, p.prosrc, p.proacl::text acl
  from pg_proc p where p.pronamespace='public'::regnamespace and p.proname like 'invoice\\_%' order by 1, 2`)).rows;

test('deploy/invoice-app-receipt-qb-v1266: the copy, the bundle of today\'s sources, the steps in order',
  { skip: process.env.INVOICE_MUTATION_RUN ? 'a mutation run checks behaviour only' : false }, () => {
  assert.deepEqual(fs.readdirSync(new URL('../' + D, import.meta.url)).sort(),
    ['1_追加のSQL_アプリのレシート.sql', '2_確認のSQL_読むだけ.sql', '3_関数_invoice-intake_index.ts', '4_ONにする_いまから.sql', '5_要確認の一覧_読むだけ.sql', '9_OFFにする.sql', 'source.json', '手順.md'].sort());
  assert.ok(rd(D + '1_追加のSQL_アプリのレシート.sql').equals(rd('supabase/migrations/' + MIG)));
  assert.deepEqual(files.slice(files.indexOf(MIG)), [MIG, '20270106090000_invoice_app_receipt_office.sql', '20270111090000_invoice_qb_all.sql', '20270113090000_invoice_qb_receipts_from.sql', '20270114090000_invoice_no_review.sql', '20270115090000_invoice_receipt_names.sql'], 'what came after it (OFFICE と店舗の指定なし, deploy/invoice-app-receipt-office)');
  const src = JSON.parse(rd(D + 'source.json'));
  assert.equal(src.migration, 'supabase/migrations/' + MIG);
  assert.equal(sha(rd(D + '3_関数_invoice-intake_index.ts')), src.intake.bundle_sha256);
  assert.deepEqual(Object.keys(src.intake.sources).sort(), ['supabase/functions/invoice-intake/index.ts', 'supabase/functions/invoice-intake/handler.mjs',
    ...fs.readdirSync(new URL('../invoice/', import.meta.url)).filter(f => f.endsWith('.mjs') && f !== 'settle.mjs').sort().map(f => 'invoice/' + f)].sort());
  // Frozen: this one file is what production runs as invoice-intake v31 (2026-12-19 00:45 HST) and what to go back to; the sources have
  // moved on since (the notices' words, deploy/invoice-app-receipt-office, whose test watches today's sources).
  assert.equal(src.intake.bundle_sha256, '07fc369bdf3b8f1fc5fc5b8556094ce94cd64ebb48af9ed46aa225231e46037e');
  const b = rd(D + '3_関数_invoice-intake_index.ts').toString();
  assert.deepEqual((b.match(/^\s*import\s.*$/gm) || []).map(s => s.trim()), ['import { PDFDocument } from "npm:pdf-lib@1.17.1";'], 'pdf-lib is the only import');
  for (const k of ['invoice_app_receipt_due', 'invoice_app_receipt_put', 'invoice_app_receipt_set_aside', 'APP_RECEIPT_TYPES', 'APP_SET_ASIDE', '/storage/v1/object/', 'invoice_ftm_meta', 'complete_known', 'invoice_qb_doc_states'])
    assert.ok(b.includes(k), k);
  assert.ok(/Deno\.serve\(createHandler/.test(b));
  const steps = rd(D + '手順.md').toString();
  const at = k => { const i = steps.indexOf(k); assert.ok(i >= 0, k); return i; };
  const order = ['1. **Supabase → SQL Editor**', '2. `2_確認のSQL', '3. **Edge Functions → invoice-intake**', '4. **ON にする**', '5. 確かめる'];
  for (let i = 1; i < order.length; i++) assert.ok(at(order[i - 1]) < at(order[i]), order[i]);
  for (const k of ['deploy/invoice-ftm-receipts-v1262/3_関数_invoice-intake_index.ts', 'db/invoice-app-receipt-qb-rollback.sql', 'Verify JWT は OFF',
    '9_OFFにする.sql', '試しのレシートを作って本番の QuickBooks に送ることはしないでください']) assert.ok(steps.includes(k), k);
});

test('the SQL: stops without 段階 2 or on an unknown send check; twice the same; check, ON and OFF; the rollback puts the send check back', async () => {
  const CHECK = rd(D + '2_確認のSQL_読むだけ.sql').toString(), ON = rd(D + '4_ONにする_いまから.sql').toString(), OFF = rd(D + '9_OFFにする.sql').toString();
  const BACK = rd('db/invoice-app-receipt-qb-rollback.sql').toString(), M = rd('supabase/migrations/' + MIG).toString();
  assert.ok(!/^\s*(insert|update|delete|create|drop|alter|grant|revoke|do)\s/im.test(CHECK.replace(/--.*$/gm, '')), 'the check SQL only reads');
  const LIST = rd(D + '5_要確認の一覧_読むだけ.sql').toString();
  assert.ok(!/^\s*(insert|update|delete|create|drop|alter|grant|revoke|do)\s/im.test(LIST.replace(/--.*$/gm, '')), 'the list only reads');
  const pg = new PGlite(), early = new PGlite(), odd = new PGlite();
  try {
    await early.exec(base);
    for (const f of prior.filter(f => f !== '20261229090000_invoice_ftm_receipts.sql')) await early.exec(fs.readFileSync(new URL(f, dir), 'utf8'));
    const e0 = await fns(early);
    await assert.rejects(early.exec(M), /先に 20261229090000_invoice_ftm_receipts\.sql を流してください/);
    assert.deepEqual(await fns(early), e0);

    await odd.exec(base);
    for (const f of prior) await odd.exec(fs.readFileSync(new URL(f, dir), 'utf8'));
    await odd.exec(`create or replace function public.invoice_qb_send_context(p jsonb) returns jsonb language sql stable as $$ select '{}'::jsonb $$`);
    const o0 = await fns(odd);
    await assert.rejects(odd.exec(M), /invoice_qb_send_context が想定と違う/);
    assert.deepEqual(await fns(odd), o0, 'nothing changed');

    await pg.exec(base);
    for (const f of prior) await pg.exec(fs.readFileSync(new URL(f, dir), 'utf8'));
    const before = await fns(pg);
    const check = async () => Object.fromEntries((await pg.query(CHECK)).rows.map(r => [r.check_name.split(' ')[0], r.result]));
    await pg.exec(M); await pg.exec(M);
    assert.deepEqual((await pg.query(LIST)).rows, [], 'the list runs and is empty');
    let c = await check();
    assert.deepEqual([c['1'], c['2'], c['3'], c['4'], c['6'], c['7'], c['8'], c['9'], c['10']], ['true', 'true', 'false', 'まだ', 'false', '0', '0', '0', 'false']);
    assert.match(c['5'], /^2027-01-01 00:00$/);
    await assert.rejects(pg.exec(ON), /送る担当が Funergy＋ の Gmail ではありません/, 'ON stops while the old forwarder sends');
    assert.equal((await check())['3'], 'false');
    await pg.exec(`update invoice_settings set value=value||'{"route":"invoice-intake","enabled":true}' where key='qb'`);
    await pg.exec(ON);
    c = await check();
    assert.equal(c['3'], 'true'); assert.match(c['4'], /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    const since = (await pg.query(`select value->>'since' s from invoice_settings where key='app_receipt_qb'`)).rows[0].s;
    await pg.exec(OFF); await pg.exec(ON);
    assert.equal((await pg.query(`select value->>'since' s from invoice_settings where key='app_receipt_qb'`)).rows[0].s, since, 'ON again keeps the first start');
    await pg.exec(OFF);
    assert.equal((await check())['3'], 'false');
    // The rollback: the switch off and the send check as before (the two new functions and the table stay: the records are kept).
    await pg.exec(BACK);
    const after = await fns(pg);
    const sc = rows => rows.find(r => r.proname === 'invoice_qb_send_context');
    assert.deepEqual(sc(after), sc(before));
    assert.equal((await check())['1'], 'false');
  } finally { await pg.close(); await early.close(); await odd.close(); }
});
