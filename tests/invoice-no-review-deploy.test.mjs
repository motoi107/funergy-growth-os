// deploy/invoice-no-review（確認なしの反映・Moto 2026-12-26 02:31 HST）: the copy is the migration; the one-file function is today's sources; put in, nothing
// changes until the switch is on; ON and OFF; the check only reads; the rollback.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';

const { PGlite } = await import(process.env.BOT_PGLITE_MODULE || './runtime/node_modules/@electric-sql/pglite/dist/index.js');
const rd = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8'), sha = f => crypto.createHash('sha256').update(fs.readFileSync(new URL('../' + f, import.meta.url))).digest('hex');
const D = 'deploy/invoice-no-review/', MIG = '20270114090000_invoice_no_review.sql', PREV = '20270113090000_invoice_qb_receipts_from.sql';
const dir = new URL('../supabase/migrations/', import.meta.url);
const files = fs.readdirSync(dir).filter(f => /^\d{14}_invoice_.*\.sql$/.test(f)).sort(), prior = files.slice(0, files.indexOf(MIG));
const base = `create role anon; create role authenticated; create role service_role bypassrls;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
  create table public.manager_auth(user_id uuid primary key, role text, emp_id text); create table public.app_state(key text primary key, value json, updated_at timestamptz);`;
const fns = async pg => (await pg.query(`select p.proname, md5(p.prosrc) src, p.proacl::text acl from pg_proc p where p.pronamespace='public'::regnamespace and p.proname like 'invoice\\_%' order by 1, 2`)).rows;
const onlyReads = s => !/^\s*(insert|update|delete|create|drop|alter|grant|revoke|do|truncate)\s/im.test(s.replace(/--.*$/gm, ''));

test('the files, the copy, the one-file function, the steps in order', { skip: process.env.INVOICE_MUTATION_RUN ? 'a mutation run checks behaviour only' : false }, () => {
  assert.deepEqual(fs.readdirSync(new URL('../' + D, import.meta.url)).sort(), ['1_SQL_確認なしの反映.sql', '2_確認_読むだけ.sql', '3_関数_invoice-intake_index.ts', '4_ONにする.sql', '9_OFFにする.sql', 'source.json', '手順.md'].sort());
  assert.equal(rd(D + '1_SQL_確認なしの反映.sql'), rd('supabase/migrations/' + MIG)); assert.ok(onlyReads(rd(D + '2_確認_読むだけ.sql')));
  const src = JSON.parse(rd(D + 'source.json')), prev = JSON.parse(rd('deploy/invoice-qb-all/source.json'));
  assert.equal(src.migration, 'supabase/migrations/' + MIG); assert.equal(sha(D + '3_関数_invoice-intake_index.ts'), src.intake.bundle_sha256);
  assert.deepEqual(Object.keys(src.intake.sources).sort(), ['supabase/functions/invoice-intake/index.ts', 'supabase/functions/invoice-intake/handler.mjs',
    ...fs.readdirSync(new URL('../invoice/', import.meta.url)).filter(f => f.endsWith('.mjs')).map(f => 'invoice/' + f)].sort());
  // The sources moved on with レシートの名前 (deploy/receipt-names is built from the current ones): this folder is production's v34 until then, the
  // function to go back to.
  assert.equal(src.intake.bundle_sha256, '1374c38a1cb62926de15dfd75aa6b51caf3c1ccc8090fc5d81b24b37e77cf197');
  assert.deepEqual(Object.keys(src.intake.sources).filter(f => src.intake.sources[f] !== prev.intake.sources[f]).sort(), ['invoice/settle.mjs', 'supabase/functions/invoice-intake/handler.mjs'], 'only these differ from v33');
  const b = rd(D + '3_関数_invoice-intake_index.ts');
  assert.deepEqual((b.match(/^\s*import\s.*$/gm) || []).map(s => s.trim()), ['import { PDFDocument } from "npm:pdf-lib@1.17.1";']); assert.ok(/Deno\.serve\(createHandler/.test(b));
  for (const k of ['invoice_auto_waiting', 'invoice_auto_scope', 'invoice_auto_decide']) assert.ok(b.includes(k), k);
  const steps = rd(D + '手順.md'); let at = -1;
  for (const k of ['本番に入れる前に Moto さんの OK', '1. `2_確認', '2. `1_SQL_', '3. **Edge Functions → invoice-intake**', '4. `2_確認', '5. `4_ONにする.sql`', '6. 30 分後', '7. アプリ 1284']) { const i = steps.indexOf(k); assert.ok(i > at, k); at = i; }
});

test('stops before the last one; off after it, twice the same; ON and OFF once each; the rollback puts the functions back', async () => {
  const M = rd('supabase/migrations/' + MIG), CHECK = rd(D + '2_確認_読むだけ.sql'), ON = rd(D + '4_ONにする.sql'), OFF = rd(D + '9_OFFにする.sql');
  const pg = new PGlite(), early = new PGlite();
  try {
    await early.exec(base); for (const f of prior.filter(f => f !== PREV)) await early.exec(fs.readFileSync(new URL(f, dir), 'utf8'));
    const e0 = await fns(early); await assert.rejects(early.exec(M), /先に 20270113090000_invoice_qb_receipts_from\.sql/); assert.deepEqual(await fns(early), e0);
    await pg.exec(base); for (const f of prior) await pg.exec(fs.readFileSync(new URL(f, dir), 'utf8'));
    const before = await fns(pg), check = async () => Object.fromEntries((await pg.query(CHECK)).rows.map(x => [x.check_name.split(' ')[0], x.result]));
    const mode = async () => (await pg.query(`select value - 'key' v from public.invoice_settings where key='mode'`)).rows[0].v, m0 = await mode();
    assert.equal((await check())[1], 'false'); await assert.rejects(pg.exec(ON), /先に 1_SQL_確認なしの反映\.sql/);
    await pg.exec(M); const once = await fns(pg); await pg.exec(M); assert.deepEqual(await fns(pg), once); assert.deepEqual(await mode(), m0, 'no switch is touched');
    let c = await check(); assert.deepEqual([c[1], c[4], c[6]], ['true', 'なし', 'true']);
    await assert.rejects(pg.exec(ON), /OFF です/);
    await pg.exec(`update public.invoice_settings set value = value || '{"intake":true,"auto_post":true,"start_at":"2026-10-01T00:00:00Z"}' where key='mode'`);
    const on = async () => (await pg.query('select public.invoice_no_review_on() v')).rows[0].v;
    assert.equal(await on(), false); await pg.exec(ON); await pg.exec(ON); assert.equal(await on(), true); assert.equal((await check())[2], 'true・true・true・true');
    assert.equal((await pg.query(`select count(*)::int n from public.invoice_events where kind='settings_mode'`)).rows[0].n, 1);
    await pg.exec(OFF); await pg.exec(OFF); assert.equal(await on(), false); assert.equal((await mode()).auto_confirmed, true, 'what was posted stays confirmed'); assert.equal((await pg.query(`select count(*)::int n from public.invoice_events where kind='settings_mode'`)).rows[0].n, 2);
    await pg.exec(ON); await pg.exec(rd('db/invoice-no-review-rollback.sql')); assert.deepEqual(await fns(pg), before); assert.deepEqual([(await mode()).no_review, 'auto_confirmed' in (await mode())], [false, false]);
    await pg.exec(M); assert.deepEqual(await fns(pg), once, 'and in again');
  } finally { await pg.close(); await early.close(); }
});
