// deploy/ftm-reimburse-v1264（段階 3・FTM の立替・ガソリン代）：写し・1 つにまとめた関数が今のソースのもの・手順の順・確認の SQL（読むだけ）・
// 2 回流しても同じ・戻す SQL（前の中身に戻る・届いていれば止まる）。本物の SQL は PGlite・合成データ。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { world, reimb, M } from './ftm-reimburse-world.mjs';

const rd = f => fs.readFileSync(new URL('../' + f, import.meta.url));
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const D = 'deploy/ftm-reimburse-v1264/';
const MIG = 'supabase/migrations/20261230090000_ftm_reimburse.sql';
const ROLLBACK = rd('db/ftm-reimburse-rollback.sql').toString();
const CHECK = rd(D + '2_確認のSQL_読むだけ.sql').toString();
const STUB = `create or replace function public.invoice_setting(k text) returns jsonb language sql stable as $f$ select value from public.invoice_settings where key = k $f$;`;
// （s.q は終わると service_role に戻すので、ここでは役割を変えずに読む）
const src = async (s, sig) => (await s.pg.query(`select prosrc from pg_proc where oid = $1::regprocedure`, [sig])).rows[0]?.prosrc ?? null;
const fns = async s => (await s.pg.query(`select p.proname, pg_get_function_identity_arguments(p.oid) a, md5(p.prosrc) h, p.proacl::text acl from pg_proc p
  where p.pronamespace = 'public'::regnamespace and (p.proname like 'wr\\_%' or p.proname like 'ss\\_%') order by 1, 2`)).rows;

test('deploy/ftm-reimburse-v1264：写し・今のソースの 1 ファイル・手順の順', { skip: process.env.INVOICE_MUTATION_RUN ? 'a mutation run checks behaviour only' : false }, () => {
  assert.deepEqual(fs.readdirSync(new URL('../' + D, import.meta.url)).sort(),
    ['1_追加のSQL_立替とガソリン代.sql', '2_確認のSQL_読むだけ.sql', '3_関数_ftm-expense_index.ts', 'source.json', '手順.md'].sort());
  assert.ok(rd(D + '1_追加のSQL_立替とガソリン代.sql').equals(rd(MIG)));
  const s = JSON.parse(rd(D + 'source.json'));
  assert.equal(s.migration, MIG);
  assert.equal(sha(rd(D + '3_関数_ftm-expense_index.ts')), s.ftm_expense.bundle_sha256);
  assert.deepEqual(Object.keys(s.ftm_expense.sources).sort(), ['supabase/functions/ftm-expense/index.ts', 'supabase/functions/ftm-expense/handler.mjs',
    'invoice/dates.mjs', 'invoice/decimal.mjs', 'invoice/dedupe.mjs', 'invoice/drive.mjs', 'invoice/rules.mjs', 'invoice/units.mjs'].sort());
  // ソースはレシートの名前（deploy/receipt-names・今のソースから作る）で先へ進んだ。このフォルダは、それまでの本番 v3 と同じ中身＝戻すときの関数
  assert.equal(s.ftm_expense.bundle_sha256, '27dabea04134845c6504274d77687ae3f76710ed2b45882022d3f13dd85d074b');
  const b = rd(D + '3_関数_ftm-expense_index.ts').toString();
  assert.deepEqual(b.match(/^\s*import\s.*$/gm) || [], [], 'ftm-expense imports nothing');
  assert.ok(/Deno\.serve\(createHandler/.test(b));
  for (const k of ['expense_approved', 'expense_withdraw', 'wr_ftm_begin', 'wr_ftm_done', 'wr_ftm_fail', 'wr_ftm_status', 'wr_ftm_config', 'request_ids',
    'qb: "excluded"', 'reimburse_folder_not_ready', 'invoice_ftm_receipt_begin', 'FTM Receipts']) assert.ok(b.includes(k), k);
  const steps = rd(D + '手順.md').toString();
  const at = k => { const i = steps.indexOf(k); assert.ok(i >= 0, k); return i; };
  assert.ok(at('1. **Supabase → SQL Editor**') < at('2. `2_確認のSQL') && at('2. `2_確認のSQL') < at('3. **Edge Functions → ftm-expense**')
    && at('3. **Edge Functions → ftm-expense**') < at('4. アプリ v1264') && at('4. アプリ v1264') < at('6. **受付を入れる**') && at('6. **受付を入れる**') < at('7. 確かめる'));
  for (const k of ['Verify JWT は OFF のまま', '1〜6 がすべて true', "key = 'ftm_reimburse'", 'deploy/invoice-ftm-receipts-v1262/4_関数_ftm-expense_index.ts',
    'db/ftm-reimburse-rollback.sql', 'approver_not_allowed', '経理の答え待ち']) at(k);
});

test('確認の SQL（読むだけ）：入れる前は止まる・入れたあと 1〜6 が true・受付とフォルダは OFF のまま・数は 0', async () => {
  const s = await world({ mig: false });
  await s.pg.exec('reset role'); await s.pg.exec(STUB);
  await assert.rejects(s.pg.query(CHECK));   // 入っていない（関数・表が無い）
  await s.pg.exec(rd(MIG).toString());
  const before = JSON.stringify(await s.pg.query(`select key, value from invoice_settings order by key`));
  const r = (await s.pg.query(CHECK)).rows[0];
  for (const k of ['1_関数がある', '2_表がある', '3_申請の表の守りと買い出し', '4_ボタンの決まり', '5_ブラウザから読めない', '6_買い出しの行は公開の鍵で書けない']) assert.equal(r[k], true, k);
  assert.deepEqual([r['7_受付_ON'], r['8_フォルダが入っている'], r['9_FTM_の鍵_ON']], [false, false, true]);
  for (const k of ['11_届いた申請', '12_保存の途中', '13_経理の確認待ち', '14_食材の立替の買い出しの行']) assert.equal(Number(r[k]), 0, k);
  assert.equal(r['15_12月9日と10日の直し'], true, '12/9・12/10 の直しが入っている');
  // 15 はこの版の 4 関数の md5 と同じときだけ true（Codex 2026-12-10T18:18Z P2）。書いてある md5 は今の migration の中身そのもの。
  const want = [...CHECK.slice(CHECK.indexOf('15_') - 1200).matchAll(/'([0-9a-f]{32})'/g)].map(m => m[1]).sort();
  const have = (await s.pg.query(`select md5(prosrc) m from pg_proc where proname in ('wr_ftm_begin','wr_ftm_state','wr_ftm_refused','wr_ftm_pin') order by 1`)).rows.map(x => x.m).sort();
  assert.deepEqual(want, have);
  // 古い版（12/10 07:17 HST に本番に入れた wr_ftm_begin ＝ v_ver < f.version を含むが保存中の同じ版の続きが無い）や前の版では false
  await s.pg.exec(rd('db/ftm-reimburse-fixes-1210-rollback.sql').toString());
  assert.equal((await s.pg.query(CHECK)).rows[0]['15_12月9日と10日の直し'], false, '前の版では false');
  await s.pg.exec(rd(MIG).toString());
  assert.equal((await s.pg.query(CHECK)).rows[0]['15_12月9日と10日の直し'], true);
  assert.equal(JSON.stringify(await s.pg.query(`select key, value from invoice_settings order by key`)), before, '読むだけ');
});

test('2 回流しても同じ・戻す SQL は前の中身に戻す（届いていれば止まる）', async () => {
  const s = await world({ mig: false });
  const v1260 = M('20261227090000_inv_unlock_guard');
  await s.pg.exec('reset role');
  const waBefore = await src(s, 'public.wr_actions(jsonb,public.wr_requests)');
  await s.pg.exec(rd(MIG).toString());
  const once = await fns(s);
  await s.pg.exec(rd(MIG).toString());
  assert.deepEqual(await fns(s), once, '2 回目は同じ');
  assert.equal((await s.pg.query(`select count(*)::int n from invoice_settings where key = 'ftm_reimburse'`)).rows[0].n, 1);
  // 戻す：wr_actions は 20261213 の中身・ss_guard_key は v1260 の中身・表と関数と行は無くなる
  await s.pg.exec(ROLLBACK);
  assert.equal(await src(s, 'public.wr_actions(jsonb,public.wr_requests)'), waBefore);
  const ssg = v1260.slice(v1260.indexOf('create or replace function public.ss_guard_key'));
  assert.ok(ssg.includes((await src(s, 'public.ss_guard_key(text)')).trim()), 'v1260 の ss_guard_key');
  assert.equal((await s.pg.query(`select public.ss_guard_key('wr_food_purchase') g`)).rows[0].g, false);
  assert.equal((await s.pg.query(`select to_regclass('public.wr_ftm') t`)).rows[0].t, null);
  assert.equal((await s.pg.query(`select count(*)::int n from pg_proc where proname like 'wr\\_ftm\\_%'`)).rows[0].n, 0);
  assert.equal((await s.pg.query(`select count(*)::int n from pg_trigger where tgname in ('wr_ftm_guard_trg','wr_ftm_food')`)).rows[0].n, 0);
  assert.equal((await s.pg.query(`select count(*)::int n from invoice_settings where key = 'ftm_reimburse'`)).rows[0].n, 0);
  // もう一度入れられる
  await s.pg.exec(rd(MIG).toString());
  assert.deepEqual(await fns(s), once);
  // 届いていれば止まる（何も変えない）
  const t = await world();
  const a = reimb(t);
  assert.equal((await t.ftm(a)).status, 200);
  await t.pg.exec('reset role');
  const keep = await fns(t);
  await assert.rejects(t.pg.exec(ROLLBACK), /STOP/);
  assert.deepEqual(await fns(t), keep);
  assert.equal((await t.pg.query(`select count(*)::int n from wr_ftm`)).rows[0].n, 1);
});

// Codex の再レビュー（2026-12-10T17:16Z・P1-2）：db/ftm-reimburse-rollback.sql は段階 3 全体を外す（受付の設定・記録・関数が消え、切替の前の v2 の
// 受付も 500 になる）。今回の切替だけを戻すのは db/ftm-reimburse-fixes-1210-rollback.sql：wr_ftm_begin・wr_ftm_state を切替の前（v2 が使っていた
// 中身・本番で 12/10 07:17 HST の前に md5 2278da3f… と bfd69254… だった）に戻すだけ。受付の設定・記録は残り、受付も照会もそのまま動く。
// 保存の途中の立替があれば止まる（新しい関数が始めた保存を前の関数で続けない）。
const SWITCH_BACK = rd('db/ftm-reimburse-fixes-1210-rollback.sql').toString();
test('今回の切替だけを戻す SQL：begin と state が切替の前の中身・受付の設定と記録は残る・受付と照会は動く・保存の途中があれば止まる・2 回流しても同じ', async () => {
  // 最初に wr_ftm を押さえる（確かめてから置き換え終わるまで新しい保存が始まらない・SQL エディタで 1 回で流すと 1 つの取引）。順番は SQL → 関数 v2（コミットで固定）。
  assert.match(SWITCH_BACK, /do \$\$ begin\n lock table public\.wr_ftm in share row exclusive mode;\n(?: --[^\n]*\n)* if exists/);
  assert.ok(SWITCH_BACK.includes('⓪ FTM の送る側で新しい送信・再送を止めてもらう'), '送る側を止めてから切り替える');
  assert.ok(SWITCH_BACK.includes('3c5898bc:deploy/ftm-reimburse-v1264/3_関数_ftm-expense_index.ts'));
  const s = await world();
  const ok = await s.ftm(reimb(s));
  assert.equal(ok.status, 200);
  await s.pg.exec('reset role');
  const settings = JSON.stringify(await s.pg.query(`select key, value from invoice_settings order by key`));
  await s.pg.exec(SWITCH_BACK); await s.pg.exec(SWITCH_BACK);
  const md5 = async sig => (await s.pg.query(`select md5(prosrc) m from pg_proc where oid = $1::regprocedure`, [sig])).rows[0].m;
  assert.equal(await md5('public.wr_ftm_begin(jsonb)'), '2278da3f236c123f963790e574f86382', '切替の前の wr_ftm_begin');
  assert.equal(await md5('public.wr_ftm_state(public.wr_ftm)'), 'bfd69254b4127e57ec33daf88cef592c', '切替の前の wr_ftm_state');
  assert.equal(JSON.stringify(await s.pg.query(`select key, value from invoice_settings order by key`)), settings, '受付の設定はそのまま');
  assert.equal((await s.pg.query(`select count(*)::int n from wr_ftm`)).rows[0].n, 1, '記録はそのまま');
  const acl = (await s.pg.query(`select bool_or(has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')) x
    from pg_proc p where p.proname in ('wr_ftm_begin','wr_ftm_state')`)).rows[0].x;
  assert.equal(acl, false, 'ブラウザの鍵で呼べないまま');
  await s.pg.exec('set role service_role');
  const b = reimb(s);
  assert.equal((await s.ftm(b)).status, 200, '戻したあとも受け取る');
  assert.equal((await s.ftm({ op: 'status', request_ids: [b.request_id] })).body.expenses[0].state, 'accounting', '照会も動く');
  // 保存の途中（一時障害で止まった版）があれば止まって何も変えない
  const t = await world();
  t.drive.failUpload = 1;
  assert.equal((await t.ftm(reimb(t))).status, 503);
  await t.pg.exec('reset role');
  const before = (await t.pg.query(`select md5(prosrc) m from pg_proc where proname = 'wr_ftm_begin'`)).rows[0].m;
  await assert.rejects(t.pg.exec(SWITCH_BACK), /保存の途中の立替があります/);
  assert.equal((await t.pg.query(`select md5(prosrc) m from pg_proc where proname = 'wr_ftm_begin'`)).rows[0].m, before);
  // Codex 2026-12-10T18:18Z P1：記録の段で一時的に失敗した版（リースなし・record: で始まるが業務の理由でない）も途中として止まる。
  // 正式に断った版（業務の理由）だけは途中ではないので戻せる。
  const row = async (err) => t.pg.query(`update wr_ftm set lease_token = null, last_error = $1 where state = 'saving'`, [err]);
  for (const err of ['record:connection terminated unexpectedly', 'record:error', 'record:', 'drive_unavailable']) {
    await row(err);
    await assert.rejects(t.pg.exec(SWITCH_BACK), /保存の途中の立替があります/, err);
    assert.equal((await t.pg.query(`select md5(prosrc) m from pg_proc where proname = 'wr_ftm_begin'`)).rows[0].m, before, err);
  }
  await row('record:category_not_usable');
  await t.pg.exec(SWITCH_BACK);
  assert.equal((await t.pg.query(`select md5(prosrc) m from pg_proc where proname = 'wr_ftm_begin'`)).rows[0].m, '2278da3f236c123f963790e574f86382', '正式に断った版だけなら戻せる');
});
