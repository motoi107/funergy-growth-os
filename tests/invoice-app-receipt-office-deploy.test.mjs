// deploy/invoice-app-receipt-office（OFFICE と店舗の指定なしのレシートも QuickBooks へ・Moto 2026-12-19「オフィスのレシートもお願いします」）:
// the copy is the migration; it stops (changing nothing) before 20261231110000 or on a version of the two functions it does not know; it
// runs twice the same (the receipts told "not sent" before it are held once, Codex 2026-12-19 #292 P1); the check SQL and the list only read;
// the one-file function differs from production's v31 only by the notices' words; the rollback puts the 20261231110000 versions back and
// stops what only the new rules sent (Codex 2026-12-19 #292 P2). Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';

const { PGlite } = await import(process.env.BOT_PGLITE_MODULE || './runtime/node_modules/@electric-sql/pglite/dist/index.js');
const rd = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const sha = f => crypto.createHash('sha256').update(fs.readFileSync(new URL('../' + f, import.meta.url))).digest('hex');
const D = 'deploy/invoice-app-receipt-office/';
const MIG = '20270106090000_invoice_app_receipt_office.sql', PREV = '20261231110000_invoice_app_receipt_qb.sql';
const dir = new URL('../supabase/migrations/', import.meta.url);
const files = fs.readdirSync(dir).filter(f => /^\d{14}_invoice_.*\.sql$/.test(f)).sort();
const prior = files.slice(0, files.indexOf(MIG));
const base = `create role anon; create role authenticated; create role service_role bypassrls;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
  create table public.manager_auth(user_id uuid primary key, role text, emp_id text); create table public.app_state(key text primary key, value json, updated_at timestamptz);
  create table public.stores(id text primary key, name text);`;
const fns = async pg => (await pg.query(`select p.proname, pg_get_function_identity_arguments(p.oid) args, md5(p.prosrc) src, p.proacl::text acl
  from pg_proc p where p.pronamespace='public'::regnamespace and p.proname like 'invoice\\_%' order by 1, 2`)).rows;
const md5Of = async (pg, sig) => (await pg.query(`select md5(prosrc) m from pg_proc where oid = to_regprocedure($1)`, [sig])).rows[0]?.m;
const onlyReads = s => !/^\s*(insert|update|delete|create|drop|alter|grant|revoke|do|truncate)\s/im.test(s.replace(/--.*$/gm, ''));

test('deploy/invoice-app-receipt-office: the files, the copy, the one-file function, the steps in order',
  { skip: process.env.INVOICE_MUTATION_RUN ? 'a mutation run checks behaviour only' : false }, () => {
  assert.deepEqual(fs.readdirSync(new URL('../' + D, import.meta.url)).sort(), ['0_照合の一覧_読むだけ.sql', '1_SQL_OFFICEと店舗の指定なし.sql', '2_確認_読むだけ.sql',
    '3_関数_invoice-intake_index.ts', '4_照合の結果_ひな形.sql', 'source.json', '手順.md'].sort());
  assert.equal(rd(D + '1_SQL_OFFICEと店舗の指定なし.sql'), rd('supabase/migrations/' + MIG));
  assert.deepEqual(files.slice(files.indexOf(PREV)), [PREV, MIG], 'right after アプリのレシート → QuickBooks');
  // The one-file function: today's sources bundled (esbuild 0.28.2, the options in source.json's note); production's v31 differs only by
  // the notices' words (deploy/invoice-app-receipt-qb-v1266 holds v31 and its sources).
  const src = JSON.parse(rd(D + 'source.json')), v31 = JSON.parse(rd('deploy/invoice-app-receipt-qb-v1266/source.json'));
  assert.equal(src.migration, 'supabase/migrations/' + MIG);
  assert.equal(sha(D + '3_関数_invoice-intake_index.ts'), src.intake.bundle_sha256);
  assert.deepEqual(Object.keys(src.intake.sources).sort(), ['supabase/functions/invoice-intake/index.ts', 'supabase/functions/invoice-intake/handler.mjs',
    ...fs.readdirSync(new URL('../invoice/', import.meta.url)).filter(f => f.endsWith('.mjs')).sort().map(f => 'invoice/' + f)].sort());
  for (const [f, h] of Object.entries(src.intake.sources)) assert.equal(sha(f), h, `${f} changed after the bundle was built`);
  assert.deepEqual(Object.keys(src.intake.sources).filter(f => src.intake.sources[f] !== v31.intake.sources[f]), ['invoice/notices.mjs'], 'only the notices differ from v31');
  const b = rd(D + '3_関数_invoice-intake_index.ts');
  assert.deepEqual((b.match(/^\s*import\s.*$/gm) || []).map(s => s.trim()), ['import { PDFDocument } from "npm:pdf-lib@1.17.1";'], 'pdf-lib is the only import');
  assert.ok(/Deno\.serve\(createHandler/.test(b));
  for (const k of ['invoice_app_receipt_due', 'invoice_app_receipt_put', 'Moto \\u3055\\u3093\\u306B\\u4F1D\\u3048\\u3066'])
    assert.ok(b.includes(k), k);
  const steps = rd(D + '手順.md');
  const at = k => { const i = steps.indexOf(k); assert.ok(i >= 0, k); return i; };
  const order = ['0. **入れる前の照合**', '1. **Supabase → SQL Editor** で `2_確認_読むだけ.sql`', '2. **Supabase → SQL Editor** で `1_SQL_OFFICEと店舗の指定なし.sql`',
    '3. **Edge Functions → invoice-intake**', '4. **照合の結果を入れる**', '5. `2_確認_読むだけ.sql` をもう一度', '6. 確かめる'];
  for (let i = 1; i < order.length; i++) assert.ok(at(order[i - 1]) < at(order[i]), order[i]);
  for (const k of ['db/invoice-app-receipt-office-rollback.sql', 'deploy/invoice-app-receipt-qb-v1266/3_関数_invoice-intake_index.ts', 'Verify JWT は OFF',
    'スイッチ（`app_receipt_qb`）とアプリは変えません', '試しのレシートを作って本番の QuickBooks に送ることはしないでください', 'リポジトリ・PR・記録には件数も中身も書かない'])
    assert.ok(steps.includes(k), k);
});

test('the SQL: stops before 20261231110000 or on an unknown version; holds what was told once; twice the same; the check and the list only read; the rollback', async () => {
  const CHECK = rd(D + '2_確認_読むだけ.sql'), LIST = rd(D + '0_照合の一覧_読むだけ.sql'), TEMPLATE = rd(D + '4_照合の結果_ひな形.sql');
  const M = rd('supabase/migrations/' + MIG), BACK = rd('db/invoice-app-receipt-office-rollback.sql');
  assert.ok(onlyReads(CHECK), 'the check SQL only reads');
  assert.ok(onlyReads(LIST), 'the list only reads');
  const pg = new PGlite(), early = new PGlite(), odd = new PGlite();
  try {
    // Before アプリのレシート → QuickBooks: it stops and changes nothing.
    await early.exec(base);
    for (const f of prior.filter(f => f !== PREV)) await early.exec(fs.readFileSync(new URL(f, dir), 'utf8'));
    const e0 = await fns(early);
    await assert.rejects(early.exec(M), /先に 20261231110000_invoice_app_receipt_qb\.sql を流してください/);
    assert.deepEqual(await fns(early), e0);
    // A version of the two it does not know: it stops and changes nothing (the rollback too).
    await odd.exec(base);
    for (const f of prior) await odd.exec(fs.readFileSync(new URL(f, dir), 'utf8'));
    await odd.exec(`create or replace function public.invoice_app_receipt_sent_notice(p_outbox uuid) returns jsonb language plpgsql stable as $$ begin return null; end $$`);
    const o0 = await fns(odd);
    await assert.rejects(odd.exec(M), /invoice_app_receipt_put \/ invoice_app_receipt_sent_notice が想定と違う/);
    await assert.rejects(odd.exec(BACK), /が想定と違う/);
    assert.deepEqual(await fns(odd), o0, 'nothing changed');

    await pg.exec(base);
    for (const f of prior) await pg.exec(fs.readFileSync(new URL(f, dir), 'utf8'));
    const before = await fns(pg);
    // Synthetic receipts of this month, as production has them: OFFICE in OFFICE/, no store in store/, a store in its label's folder and one not.
    const ym = new Date(Date.now() - 10 * 3600e3).toISOString().slice(0, 7);
    const id = 'inv' + Date.now();
    await pg.exec(`insert into public.stores values ('F06', 'LaLa');
      insert into public.invoice_stores(store_id,label,root_folder_id,upload_folder_id,active,auto_post,aliases) values ('F06','LaLa','R6','U6',true,true,'{}'),('OFFICE','Office','R0','U0',true,true,'{}');`);
    const put = (store, list) => pg.query(`insert into public.app_state(key, value, updated_at) values ($1, $2::json, now())`, ['spl_invoices_' + store, JSON.stringify(list)]);
    const r = (store, folder, extra = {}) => ({ id, storeId: store, docType: 'Receipt', imagePath: folder + '/' + ym + '/inv_1.pdf', driveFileId: 'DRV-0000000001', ...extra });
    await put('OFFICE', [r('OFFICE', 'OFFICE')]);
    await put('', [r('', 'store', { splitStores: ['F06'] })]);
    await put('F06', [r('F06', 'LaLa'), r('F06', 'Other')]);
    const check = async () => Object.fromEntries((await pg.query(CHECK)).rows.map(x => [x.check_name.split(' ')[0], x.result]));
    let c = await check();
    assert.deepEqual([c['1'], c['2'], c['3'], c['5'], c['6']], ['false', 'true', 'false', '0', '0']);
    assert.equal(c['4'], '（店舗の指定なし） 1/0・F06 1/1・OFFICE 1/0', 'what goes once it is in (the check says so before too)');
    // As 20261231110000 leaves them: OFFICE held (other_store_upload, told "send it by hand if needed"), one not read for two hours (told the
    // same), one whose notice waits to be made, and one tried again that nobody was told about.
    await pg.exec(`insert into public.invoice_app_receipts(store_id, entry_id, drive_file_id, registered_at, state, why, tries, next_at) values
      ('OFFICE', 'inv1796000000001', 'DRV-0000000101', now(), 'retry', 'other_store_upload', 3, now() + interval '1 hour'),
      ('F06', 'inv1796000000002', 'DRV-0000000102', now(), 'retry', 'drive_no_access', 7, now() + interval '1 hour'),
      ('F06', 'inv1796000000003', 'DRV-0000000103', now(), 'retry', 'drive_unavailable', 6, now() + interval '1 hour'),
      ('F06', 'inv1796000000004', 'DRV-0000000104', now(), 'retry', 'drive_unavailable', 2, now() + interval '10 minutes');
      update public.invoice_app_receipts set notices_due = '[{"kind":"app_receipt_not_sent","key":"app_receipt_not_sent:F06:inv1796000000003:DRV-0000000103:late"}]' where drive_file_id = 'DRV-0000000103';
      insert into public.invoice_qb_alerts(key, kind, data) values
      ('app_receipt_not_sent:OFFICE:inv1796000000001:DRV-0000000101', 'app_receipt_not_sent', '{"held":true}'),
      ('app_receipt_not_sent:F06:inv1796000000002:DRV-0000000102:late', 'app_receipt_not_sent', '{"late":true}');`);
    assert.deepEqual((await pg.query(LIST)).rows.map(x => [x['店（ID）'], x['番号'], x['状態'], x['理由']]), [
      ['F06', 'inv1796000000002', 'retry', 'drive_no_access'], ['F06', 'inv1796000000003', 'retry', 'drive_unavailable'], ['OFFICE', 'inv1796000000001', 'retry', 'other_store_upload']],
      'the list before: what accounting was told is not sent and can still go by itself');
    await pg.exec(M);
    const held = async () => (await pg.query(`select drive_file_id, state, why, next_at is null nx, reconcile->0->>'by' by from public.invoice_app_receipts order by drive_file_id`)).rows
      .map(x => [x.drive_file_id, x.state, x.why, x.nx, x.by]);
    const once = [['DRV-0000000101', 'held', 'other_store_upload', true, '20270106090000'], ['DRV-0000000102', 'held', 'drive_no_access', true, '20270106090000'],
      ['DRV-0000000103', 'held', 'drive_unavailable', true, '20270106090000'], ['DRV-0000000104', 'retry', 'drive_unavailable', false, null]];
    assert.deepEqual(await held(), once, 'held: the ones told (or about to be told) "not sent"; the one nobody was told about goes on');
    assert.equal((await pg.query(`select count(*)::int n from public.invoice_events where kind = 'app_receipt_held'`)).rows[0].n, 3);
    // Run again (what is told after it says not to send by hand what can still go): nothing more is held.
    await pg.exec(`insert into public.invoice_qb_alerts(key, kind, data) values ('app_receipt_not_sent:F06:inv1796000000004:DRV-0000000104:late', 'app_receipt_not_sent', '{"late":true}')`);
    await pg.exec(M);
    assert.deepEqual(await held(), once, 'run again: the same');
    assert.equal((await pg.query(`select count(*)::int n from public.invoice_events where kind = 'app_receipt_held'`)).rows[0].n, 3);
    c = await check();
    assert.deepEqual([c['1'], c['2'], c['3'], c['4']], ['true', 'true', 'false', '（店舗の指定なし） 1/0・F06 1/1・OFFICE 1/0']);
    assert.equal(c['6'], 'drive_no_access 1・drive_unavailable 1・other_store_upload 1');
    // the list after: the held ones, and one not read for two hours (it still goes by itself; it can be stopped before a hand send)
    assert.deepEqual((await pg.query(LIST)).rows.map(x => [x['番号'], x['状態']]), [['inv1796000000002', 'held'], ['inv1796000000003', 'held'], ['inv1796000000004', 'retry'], ['inv1796000000001', 'held']]);
    const after = await fns(pg);
    assert.deepEqual(after.map(f => f.proname).sort(), [...before.map(f => f.proname), 'invoice_app_receipt_reconcile'].sort(), 'one function added: the decision on a held one');
    const was = Object.fromEntries(before.map(f => [f.proname, f]));
    assert.deepEqual(after.filter(f => was[f.proname] && f.src !== was[f.proname].src).map(f => f.proname), ['invoice_app_receipt_put', 'invoice_app_receipt_sent_notice']);
    assert.deepEqual(after.filter(f => was[f.proname]).map(f => f.acl), before.map(f => f.acl), 'the same grants');
    assert.ok(!/(^|[{,])(anon|authenticated)=/.test(after.find(f => f.proname === 'invoice_app_receipt_reconcile').acl || ''), 'the browser keys cannot decide');
    assert.equal(await md5Of(pg, 'public.invoice_app_receipt_put(jsonb)'), 'e6a1297b543bd8fdd263736eba89ab3d');
    assert.equal(await md5Of(pg, 'public.invoice_app_receipt_reconcile(jsonb)'), '6acad76b6f42089d43117bb5b82c1318');
    // The template as it is (the < > not filled in) changes nothing.
    await assert.rejects(pg.exec(TEMPLATE), /bad_value/);
    assert.deepEqual(await held(), once);
    // The rollback: the 20261231110000 versions back, exactly (the decision on a held one stays: held ones never go by themselves); then the
    // file again puts this one back.
    const res = await pg.exec(BACK);
    assert.deepEqual(res[res.length - 1].rows.map(x => [x['番号'], x['台帳']]), [['inv1796000000002', '—'], ['inv1796000000003', '—'], ['inv1796000000001', '—']],
      'the held ones are listed (they stay held)');
    const back = await fns(pg);
    assert.deepEqual(back.filter(f => f.proname !== 'invoice_app_receipt_reconcile'), before);
    assert.equal((await check())['1'], 'false');
    assert.deepEqual(await held(), once, 'held ones stay held');
    await pg.exec(BACK);
    assert.deepEqual(await fns(pg), back, 'the rollback twice is the same');
    // Put in again after the rollback: what was told "not sent" by then is held too (the rollback's words said to send it by hand if needed).
    await pg.exec(M);
    assert.deepEqual(await fns(pg), after);
    assert.deepEqual(await held(), [...once.slice(0, 3), ['DRV-0000000104', 'held', 'drive_unavailable', true, '20270106090000']]);
  } finally { await pg.close(); await early.close(); await odd.close(); }
});
