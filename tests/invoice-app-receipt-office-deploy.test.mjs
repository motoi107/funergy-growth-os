// deploy/invoice-app-receipt-office（OFFICE と店舗の指定なしのレシートも QuickBooks へ・Moto 2026-12-19「オフィスのレシートもお願いします」）:
// the copy is the migration; it stops (changing nothing) before 20261231110000 or on a version of the two functions it does not know; it
// runs twice the same; the check SQL only reads and says what goes; the rollback puts the 20261231110000 versions back. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const { PGlite } = await import(process.env.BOT_PGLITE_MODULE || './runtime/node_modules/@electric-sql/pglite/dist/index.js');
const rd = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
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

test('deploy/invoice-app-receipt-office: the files, the copy, the steps in order', () => {
  assert.deepEqual(fs.readdirSync(new URL('../' + D, import.meta.url)).sort(), ['1_SQL_OFFICEと店舗の指定なし.sql', '2_確認_読むだけ.sql', '手順.md'].sort());
  assert.equal(rd(D + '1_SQL_OFFICEと店舗の指定なし.sql'), rd('supabase/migrations/' + MIG));
  assert.deepEqual(files.slice(files.indexOf(PREV)), [PREV, MIG], 'right after アプリのレシート → QuickBooks');
  const steps = rd(D + '手順.md');
  const at = k => { const i = steps.indexOf(k); assert.ok(i >= 0, k); return i; };
  const order = ['1. **Supabase → SQL Editor** で `2_確認_読むだけ.sql`', '2. **Supabase → SQL Editor** で `1_SQL_OFFICEと店舗の指定なし.sql`', '3. `2_確認_読むだけ.sql` をもう一度', '4. 確かめる'];
  for (let i = 1; i < order.length; i++) assert.ok(at(order[i - 1]) < at(order[i]), order[i]);
  for (const k of ['db/invoice-app-receipt-office-rollback.sql', '関数（invoice-intake）とアプリは変えません', '試しのレシートを作って本番の QuickBooks に送ることはしないでください'])
    assert.ok(steps.includes(k), k);
});

test('the SQL: stops before 20261231110000 or on an unknown version; twice the same; the check says what goes; the rollback puts the old two back', async () => {
  const CHECK = rd(D + '2_確認_読むだけ.sql'), M = rd('supabase/migrations/' + MIG), BACK = rd('db/invoice-app-receipt-office-rollback.sql');
  assert.ok(!/^\s*(insert|update|delete|create|drop|alter|grant|revoke|do)\s/im.test(CHECK.replace(/--.*$/gm, '')), 'the check SQL only reads');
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
    assert.deepEqual([c['1'], c['2'], c['3'], c['5']], ['false', 'true', 'false', '0']);
    assert.equal(c['4'], '（店舗の指定なし） 1/0・F06 1/1・OFFICE 1/0', 'what goes once it is in (the check says so before too)');
    await pg.exec(M); await pg.exec(M);
    c = await check();
    assert.deepEqual([c['1'], c['2'], c['3'], c['4']], ['true', 'true', 'false', '（店舗の指定なし） 1/0・F06 1/1・OFFICE 1/0']);
    const after = await fns(pg);
    assert.deepEqual(after.map(f => f.proname), before.map(f => f.proname), 'no function added or taken away');
    assert.deepEqual(after.filter((f, i) => f.src !== before[i].src).map(f => f.proname), ['invoice_app_receipt_put', 'invoice_app_receipt_sent_notice']);
    assert.deepEqual(after.map(f => f.acl), before.map(f => f.acl), 'the same grants');
    assert.equal(await md5Of(pg, 'public.invoice_app_receipt_put(jsonb)'), 'f203779ed6f4554d5c961dde0cbf1dca');
    // The rollback: the 20261231110000 versions back, exactly; then the file again puts this one back.
    await pg.exec(BACK);
    assert.deepEqual(await fns(pg), before);
    assert.equal((await check())['1'], 'false');
    await pg.exec(BACK);
    assert.deepEqual(await fns(pg), before, 'the rollback twice is the same');
    await pg.exec(M);
    assert.deepEqual(await fns(pg), after);
  } finally { await pg.close(); await early.close(); await odd.close(); }
});
