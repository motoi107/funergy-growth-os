// deploy/invoice-qb-receipts-from（QuickBooks への全件の転送を ON・レシートは 12 月から・Moto 2026-12-24 23:49 HST）: the copy is the migration; it stops
// before 20270111090000; put in, nothing changes until the day is set; ON sets the day for Drive / FTM and the app, once; the check only reads.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const { PGlite } = await import(process.env.BOT_PGLITE_MODULE || './runtime/node_modules/@electric-sql/pglite/dist/index.js');
const rd = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const D = 'deploy/invoice-qb-receipts-from/', MIG = '20270113090000_invoice_qb_receipts_from.sql', PREV = '20270111090000_invoice_qb_all.sql';
const dir = new URL('../supabase/migrations/', import.meta.url);
const files = fs.readdirSync(dir).filter(f => /^\d{14}_invoice_.*\.sql$/.test(f)).sort(), prior = files.slice(0, files.indexOf(MIG));
const base = `create role anon; create role authenticated; create role service_role bypassrls;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
  create table public.manager_auth(user_id uuid primary key, role text, emp_id text); create table public.app_state(key text primary key, value json, updated_at timestamptz);
  create table public.stores(id text primary key, name text);`;
const onlyReads = s => !/^\s*(insert|update|delete|create|drop|alter|grant|revoke|do|truncate)\s/im.test(s.replace(/--.*$/gm, ''));

test('deploy/invoice-qb-receipts-from: the files, the copy, the steps in order', { skip: process.env.INVOICE_MUTATION_RUN ? 'a mutation run checks behaviour only' : false }, () => {
  assert.deepEqual(fs.readdirSync(new URL('../' + D, import.meta.url)).sort(), ['1_SQL_レシートは12月から.sql', '2_確認_読むだけ.sql', '3_ONにする.sql', '手順.md'].sort());
  assert.equal(rd(D + '1_SQL_レシートは12月から.sql'), rd('supabase/migrations/' + MIG)); assert.ok(onlyReads(rd(D + '2_確認_読むだけ.sql')));
});

test('stops before 20270111090000; no change until ON; ON: the day, since 12/1, once; what a person cancelled and older receipts do not go', async () => {
  const M = rd('supabase/migrations/' + MIG), CHECK = rd(D + '2_確認_読むだけ.sql'), ON = rd(D + '3_ONにする.sql'), OFF = rd('deploy/invoice-qb-all/9_OFFにする.sql');
  const pg = new PGlite(), early = new PGlite();
  try {
    await early.exec(base); for (const f of prior.filter(f => f !== PREV)) await early.exec(fs.readFileSync(new URL(f, dir), 'utf8'));
    await assert.rejects(early.exec(M), /先に 20270111090000_invoice_qb_all\.sql/);
    await pg.exec(base); for (const f of prior) await pg.exec(fs.readFileSync(new URL(f, dir), 'utf8'));
    await pg.exec(`insert into public.invoice_stores(store_id,label,root_folder_id,upload_folder_id,active,auto_post,aliases) values ('F06','LaLa','R6','U6',true,true,'{}');
      update public.invoice_settings set value = value || '{"route":"invoice-intake","enabled":true,"to":"qb@example.test","since":"2026-10-13"}' where key = 'qb';
      update public.invoice_settings set value = value || '{"enabled":true,"since":"2026-12-19T10:51:26Z"}' where key = 'app_receipt_qb';`);
    const orig = async (n, source, type, date, status = 'review') => {
      const f = (await pg.query(`insert into public.invoice_files(drive_file_id, store_id, source, original_name, current_name, current_sha256, intake_status, drive_created_at, ingested_at)
        values ('DRV' || $1, 'F06', $2, 'a.pdf', 'a.pdf', md5($1) || md5($1), 'review', '2026-12-02', now() - interval '2 hours') returning id`, [String(n), source])).rows[0].id;
      await pg.query(`insert into public.invoice_docs(source_key, file_id, sha256, internal_no, store_id, doc_type, posting_kind, vendor_key, vendor_name, invoice_no, invoice_date, status)
        values ('k' || $1, $2, md5($1) || md5($1), 'N' || $1, 'F06', $3, 'none', 'v', 'V', 'INV-' || $1, $4, $5)`, [String(n), f, type, date, status]);
    };
    await orig(1, 'drive', 'invoice', '2026-10-20'); await orig(2, 'ftm', 'receipt', '2026-12-01'); await orig(3, 'ftm', 'receipt', '2026-11-30'); await orig(4, 'drive', 'invoice', '2026-12-05', 'rejected');
    const cand = async () => (await pg.query(`select public.invoice_qb_candidates('{"limit":20}') v`)).rows[0].v.length;
    const check = async () => Object.fromEntries((await pg.query(CHECK)).rows.map(x => [x.check_name.split(' ')[0], x.result]));
    await assert.rejects(pg.exec(ON), /先に 1_SQL_レシートは12月から\.sql/); assert.equal((await check())[1], 'false');
    await pg.exec(M); await pg.exec(M);
    let c = await check(); assert.equal(c[1], 'true'); assert.equal(c[2], 'false・日なし／true・日なし・登録 2026-12-19T10:51:26Z'); assert.equal(await cand(), 0, 'still off');
    assert.deepEqual(JSON.parse(c[3]), { drive: { total: 2, waiting: 1, rejected: 1 }, ftm: { total: 2, waiting: 2 } }, 'no day yet: as before');
    await pg.exec(ON); await pg.exec(ON);
    c = await check(); assert.equal(c[2], 'true・2026-12-01／true・2026-12-01・登録 2026-12-01T10:00:00Z');
    assert.deepEqual(JSON.parse(c[3]), { drive: { total: 2, waiting: 1, rejected: 1 }, ftm: { total: 2, waiting: 1, before_since: 1 } });
    assert.equal(await cand(), 2); assert.equal((await pg.query(`select count(*)::int n from public.invoice_events where kind = 'qb_all_on'`)).rows[0].n, 1, 'ON twice is once');
    await pg.exec(OFF); assert.equal(await cand(), 0); await pg.exec(ON); assert.equal(await cand(), 2);
    await pg.exec(`update public.invoice_settings set value = value || '{"route":"external"}' where key = 'qb'; update public.invoice_settings set value = value || '{"enabled":false}' where key = 'qb_all'`);
    await assert.rejects(pg.exec(ON), /送る担当が Funergy＋ の Gmail ではありません/);
  } finally { await pg.close(); await early.close(); }
});
