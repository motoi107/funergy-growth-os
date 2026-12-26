// deploy/invoice-qb-all（要確認を待たずに QuickBooks へ・Moto 2026-12-24）: the copy is the migration; it stops before 20270106090000; it is off after
// it, twice the same; the check only reads (before, after, on); ON queues what waited for a person, OFF takes it back and ON again puts it back;
// the one-file function is today's sources; the rollback puts the functions back. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';

const { PGlite } = await import(process.env.BOT_PGLITE_MODULE || './runtime/node_modules/@electric-sql/pglite/dist/index.js');
const rd = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const sha = f => crypto.createHash('sha256').update(fs.readFileSync(new URL('../' + f, import.meta.url))).digest('hex');
const D = 'deploy/invoice-qb-all/', MIG = '20270111090000_invoice_qb_all.sql', PREV = '20270106090000_invoice_app_receipt_office.sql';
const dir = new URL('../supabase/migrations/', import.meta.url);
const files = fs.readdirSync(dir).filter(f => /^\d{14}_invoice_.*\.sql$/.test(f)).sort(), prior = files.slice(0, files.indexOf(MIG));
const base = `create role anon; create role authenticated; create role service_role bypassrls;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
  create table public.manager_auth(user_id uuid primary key, role text, emp_id text); create table public.app_state(key text primary key, value json, updated_at timestamptz);
  create table public.stores(id text primary key, name text);`;
const fns = async pg => (await pg.query(`select p.proname, pg_get_function_identity_arguments(p.oid) args, md5(p.prosrc) src, p.proacl::text acl
  from pg_proc p where p.pronamespace='public'::regnamespace and p.proname like 'invoice\\_%' order by 1, 2`)).rows;
const onlyReads = s => !/^\s*(insert|update|delete|create|drop|alter|grant|revoke|do|truncate)\s/im.test(s.replace(/--.*$/gm, ''));

test('deploy/invoice-qb-all: the files, the copy, the one-file function, the steps in order', { skip: process.env.INVOICE_MUTATION_RUN ? 'a mutation run checks behaviour only' : false }, () => {
  assert.deepEqual(fs.readdirSync(new URL('../' + D, import.meta.url)).sort(), ['1_SQL_全件.sql', '2_確認_読むだけ.sql', '3_関数_invoice-intake_index.ts', '4_ONにする.sql', '9_OFFにする.sql', 'source.json', '手順.md'].sort());
  assert.equal(rd(D + '1_SQL_全件.sql'), rd('supabase/migrations/' + MIG));
  const src = JSON.parse(rd(D + 'source.json')), prev = JSON.parse(rd('deploy/invoice-app-receipt-office/source.json'));
  assert.equal(src.migration, 'supabase/migrations/' + MIG); assert.equal(sha(D + '3_関数_invoice-intake_index.ts'), src.intake.bundle_sha256);
  assert.deepEqual(Object.keys(src.intake.sources).sort(), ['supabase/functions/invoice-intake/index.ts', 'supabase/functions/invoice-intake/handler.mjs',
    ...fs.readdirSync(new URL('../invoice/', import.meta.url)).filter(f => f.endsWith('.mjs') && f !== 'settle.mjs').map(f => 'invoice/' + f)].sort());
  // The sources moved on with 確認なしの反映 (deploy/invoice-no-review is built from the current ones): this folder is production's v33 until then,
  // the function to go back to.
  assert.equal(src.intake.bundle_sha256, '2b076fd4689b8a60947fee9a1b236aa0bb1bcbcd4e5a2dc5cd6f296c6f55b853');
  assert.deepEqual(Object.keys(src.intake.sources).filter(f => src.intake.sources[f] !== prev.intake.sources[f]).sort(), ['invoice/gmail.mjs', 'invoice/naming.mjs', 'invoice/notices.mjs', 'supabase/functions/invoice-intake/handler.mjs']);
  const b = rd(D + '3_関数_invoice-intake_index.ts');
  assert.deepEqual((b.match(/^\s*import\s.*$/gm) || []).map(s => s.trim()), ['import { PDFDocument } from "npm:pdf-lib@1.17.1";']);
  assert.ok(/Deno\.serve\(createHandler/.test(b));
  for (const k of ['invoice_qb_unknown_requeue', 'qb_pick', 'qb_ack', 'keepForQb', 'invoice_qb_replies_put']) assert.ok(b.includes(k), k);
  const steps = rd(D + '手順.md'); let at = -1;
  for (const k of ['0. `2_確認', '1. **Supabase → SQL Editor** で `1_SQL_全件.sql`', '2. **Edge Functions → invoice-intake**', '3. `2_確認', '4. Moto さんの OK のあと `4_ONにする.sql`', '5. 1〜2 時間後', '6. 確かめる']) {
    const i = steps.indexOf(k); assert.ok(i > at, k); at = i; }
  for (const k of ['db/invoice-qb-all-rollback.sql', 'deploy/invoice-app-receipt-office/3_関数_invoice-intake_index.ts', 'Verify JWT は OFF', '件数・店の名前・原本の ID は、リポジトリ・PR・記録には書かず']) assert.ok(steps.includes(k), k);
});

test('the SQL: stops before 20270106090000; off after it; twice the same; the check only reads; ON, OFF and ON again; the rollback', async () => {
  const M = rd('supabase/migrations/' + MIG), CHECK = rd(D + '2_確認_読むだけ.sql'), ON = rd(D + '4_ONにする.sql'), OFF = rd(D + '9_OFFにする.sql'), BACK = rd('db/invoice-qb-all-rollback.sql');
  assert.ok(onlyReads(CHECK));
  const pg = new PGlite(), early = new PGlite();
  try {
    await early.exec(base); for (const f of prior.filter(f => f !== PREV)) await early.exec(fs.readFileSync(new URL(f, dir), 'utf8'));
    const e0 = await fns(early); await assert.rejects(early.exec(M), /先に 20270106090000_invoice_app_receipt_office\.sql/); assert.deepEqual(await fns(early), e0);
    await pg.exec(base); for (const f of prior) await pg.exec(fs.readFileSync(new URL(f, dir), 'utf8'));
    const before = await fns(pg);
    await pg.exec(`insert into public.invoice_stores(store_id,label,root_folder_id,upload_folder_id,active,auto_post,aliases) values ('F06','LaLa','R6','U6',true,true,'{}');
      insert into public.app_state(key, value, updated_at) values ('invoice_purchase_prices_alerts', '{}', now()), ('invoice_purchase_prices', '{"v":1}', now());
      update public.invoice_settings set value = value || '{"route":"invoice-intake","enabled":true,"to":"qb@example.test","since":"2026-10-13"}' where key = 'qb';`);
    const orig = async (n, status, doc, extra = {}) => {
      const f = (await pg.query(`insert into public.invoice_files(drive_file_id, store_id, source, original_name, current_name, current_sha256, intake_status, drive_created_at, ingested_at)
        values ('DRV' || $1, 'F06', $3, 'a.pdf', 'a.pdf', md5($1) || md5($1), $2, '2026-12-01', now() - interval '2 hours') returning id`, [String(n), status, extra.source || 'drive'])).rows[0].id;
      if (doc) await pg.query(`insert into public.invoice_docs(source_key, file_id, sha256, internal_no, store_id, doc_type, posting_kind, vendor_key, vendor_name, invoice_no, invoice_date, status)
        values ('k' || $1, $2, md5($1) || md5($1), 'N' || $1, 'F06', $4, $5, 'v', 'V', 'INV-' || $1, '2026-12-01', $3)`, [String(n), f, doc, extra.type || 'invoice', extra.kind || 'purchase']);
      return f;
    };
    await orig(1, 'review', 'review'); await orig(2, 'review', 'review', { source: 'ftm', type: 'receipt', kind: 'none' }); await orig(3, 'archived', 'rejected'); await orig(4, 'review', 'review', { type: 'statement', kind: 'none' });
    const check = async () => Object.fromEntries((await pg.query(CHECK)).rows.map(x => [x.check_name.split(' ')[0], x.result]));
    let c = await check(); assert.deepEqual([c[1], c[2], c[3], c[4], c[5], c[7]], ['false', 'false', 'なし', 'true', 'なし', '（まだ）']); assert.equal(c[8], '3');
    await pg.exec(M); const after = await fns(pg);
    c = await check(); assert.deepEqual([c[1], c[2], c[3], c[4], c[5], c[6], c[8]], ['true', 'true', 'false', 'true', 'なし', '0／0／0', '2']);
    assert.deepEqual(JSON.parse(c[7].replace(/&quot;/g, '"')), { drive: { total: 3, waiting: 1, rejected: 1, not_voucher: 1 }, ftm: { total: 1, waiting: 1 } }, 'what it will do, before it is on');
    assert.deepEqual((await pg.query(`select key from public.app_state order by key`)).rows.map(r => r.key), ['invoice_purchase_prices'], 'the 価格変動アラート row is gone; the prices stay');
    const cand = async () => (await pg.query(`select public.invoice_qb_candidates('{"limit":20}') v`)).rows[0].v.length;
    assert.equal(await cand(), 0, 'off: as before, nothing that waits for a person');
    await pg.exec(M); assert.deepEqual(await fns(pg), after, 'twice the same');
    await pg.exec(ON); await pg.exec(ON);
    assert.equal((await pg.query(`select count(*)::int n from public.invoice_events where kind = 'qb_all_on'`)).rows[0].n, 1, 'ON twice is once');
    assert.equal(await cand(), 2);
    const enq = async () => { for (const x of (await pg.query(`select public.invoice_qb_candidates('{"limit":20}') v`)).rows[0].v) await pg.query(`select public.invoice_qb_enqueue($1::jsonb)`, [JSON.stringify({ file_id: x.file_id })]); };
    await enq(); c = await check(); assert.deepEqual([c[3], c[5], c[8]], ['true', 'pending 2', '0']);
    await pg.exec(OFF); c = await check(); assert.deepEqual([c[3], c[5]], ['false', 'cancelled 2']); assert.equal(await cand(), 0);
    await pg.exec(ON); await enq(); assert.equal((await pg.query(`select count(*)::int n from public.invoice_qb_outbox where state = 'pending'`)).rows[0].n, 2, 'ON again puts them back');
    await pg.exec(M); assert.equal((await check())[3], 'true', 'the file again leaves the switch as it is');
    await pg.exec(`update public.invoice_settings set value = value || '{"route":"external"}' where key = 'qb'; update public.invoice_settings set value = '{"enabled":false}' where key = 'qb_all'`);
    await assert.rejects(pg.exec(ON), /送る担当が Funergy＋ の Gmail ではありません/); assert.equal((await check())[3], 'false');
    await pg.exec(BACK); const back = await fns(pg), was = new Set(before.map(f => f.proname));
    assert.deepEqual(back.filter(f => was.has(f.proname)).map(f => [f.proname, f.src]), before.map(f => [f.proname, f.src]), 'the functions as they were');
    await pg.exec(BACK); assert.deepEqual(await fns(pg), back);
  } finally { await pg.close(); await early.close(); }
});
