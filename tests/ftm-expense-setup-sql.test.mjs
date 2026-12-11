// FTM → Funergy＋ の経費の受け取り：本番の設定の SQL（deploy/ftm-expense-setup/）を、本番と同じ形の行で試す（PGlite・合成データ）。
// 鍵とフォルダの登録は受付を OFF のまま、受付 ON は別の操作、どれも 2 つの行のほかの項目を残す。値は架空。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const { PGlite } = await import(process.env.BOT_PGLITE_MODULE || './runtime/node_modules/@electric-sql/pglite/dist/index.js');
const F = name => fs.readFileSync(new URL('../deploy/ftm-expense-setup/' + name, import.meta.url), 'utf8');
const HASH = 'ab'.repeat(32), FOLDER = 'SyntheticReimbFolder_123';
const fill = (sql, from, to) => { assert.ok(sql.includes(from), from); return sql.replace(from, to); };

async function db() {
  const pg = new PGlite();
  await pg.exec(`create table public.invoice_settings(key text primary key, value jsonb not null, updated_at timestamptz not null default now(), updated_by text);
    create table public.invoice_stores(store_id text primary key, root_folder_id text, active boolean not null default true);
    create table public.invoice_folders(id text primary key, role text);
    create table public.invoice_ftm_receipts(evidence_id text primary key);
    create table public.wr_ftm(ftm_id text primary key);
    insert into public.invoice_settings(key, value) values ('ftm', '{"sha256": null, "enabled": false}'), ('ftm_reimburse', '{"enabled": false, "folder_id": null}'),
      ('mode', '{"intake": true}');
    insert into public.invoice_stores values ('S1', 'ROOT_FOLDER_S1', true), ('S2', 'ROOT_FOLDER_S2', true);
    insert into public.invoice_folders values ('MONTH_FOLDER_S1', 'month');`);
  const val = async k => (await pg.query(`select value from public.invoice_settings where key = $1`, [k])).rows[0].value;
  const fails = async (sql, re) => { await assert.rejects(pg.exec(sql), re); };
  return { pg, val, fails };
}

test('登録は受付 OFF のまま・置き換え忘れと受付 ON 中は断る・ほかの項目を残す', async () => {
  const { pg, val, fails } = await db();
  await fails(F('1_鍵の登録_受付OFF.sql'), /本番用の SHA-256/);
  await fails(F('2_立替フォルダの登録_受付OFF.sql'), /フォルダ ID/);
  await fails(fill(F('1_鍵の登録_受付OFF.sql'), 'PUT_PROD_SHA256_HERE', HASH.toUpperCase()), /本番用の SHA-256/);
  await fails(fill(F('2_立替フォルダの登録_受付OFF.sql'), 'PUT_FOLDER_ID_HERE', 'ROOT_FOLDER_S1'), /店のフォルダ/);
  await fails(fill(F('2_立替フォルダの登録_受付OFF.sql'), 'PUT_FOLDER_ID_HERE', 'MONTH_FOLDER_S1'), /店のフォルダ/);
  await pg.exec(fill(F('1_鍵の登録_受付OFF.sql'), 'PUT_PROD_SHA256_HERE', HASH));
  await pg.exec(fill(F('1_鍵の登録_受付OFF.sql'), 'PUT_PROD_SHA256_HERE', HASH));   // 2 回流しても同じ
  await pg.exec(fill(F('2_立替フォルダの登録_受付OFF.sql'), 'PUT_FOLDER_ID_HERE', FOLDER));
  assert.deepEqual(await val('ftm'), { sha256: HASH, enabled: false });
  assert.deepEqual(await val('ftm_reimburse'), { enabled: false, folder_id: FOLDER });
  assert.deepEqual(await val('mode'), { intake: true });
  const chk = (await pg.query(F('5_確認_読むだけ.sql'))).rows[0];
  assert.deepEqual([chk['1_鍵の登録'], chk['2_共通受付_ON'], chk['3_立替フォルダ'], chk['4_立替の受付_ON']], [true, false, true, false]);
  assert.ok(!JSON.stringify(chk).includes(HASH), '確認の SQL は鍵の値を出さない');
});

test('受付 ON は別の操作・順番（鍵 → 共通 → 立替）・OFF に戻しても鍵とフォルダは残る', async () => {
  const { pg, val, fails } = await db();
  await fails(F('3_共通受付ON_通常レシート.sql'), /先に 1_/);
  await pg.exec(fill(F('1_鍵の登録_受付OFF.sql'), 'PUT_PROD_SHA256_HERE', HASH));
  await fails(F('4_立替の受付ON.sql'), /先に 3_/);
  await pg.exec(F('3_共通受付ON_通常レシート.sql'));
  assert.deepEqual(await val('ftm'), { sha256: HASH, enabled: true });
  assert.equal((await val('ftm_reimburse')).enabled, false, '立替は共通受付だけでは始まらない');
  await fails(F('4_立替の受付ON.sql'), /先に 2_/);
  await fails(fill(F('1_鍵の登録_受付OFF.sql'), 'PUT_PROD_SHA256_HERE', 'cd'.repeat(32)), /共通受付が ON/);
  await pg.exec(fill(F('2_立替フォルダの登録_受付OFF.sql'), 'PUT_FOLDER_ID_HERE', FOLDER));
  await pg.exec(F('4_立替の受付ON.sql'));
  assert.deepEqual(await val('ftm_reimburse'), { enabled: true, folder_id: FOLDER });
  await fails(fill(F('2_立替フォルダの登録_受付OFF.sql'), 'PUT_FOLDER_ID_HERE', 'OtherFolder_4567'), /立替の受付が ON/);
  await pg.exec(F('9_立替の受付OFF.sql'));
  assert.deepEqual([await val('ftm'), await val('ftm_reimburse')], [{ sha256: HASH, enabled: true }, { enabled: false, folder_id: FOLDER }]);
  await pg.exec(F('9_全部の受付OFF.sql'));
  assert.deepEqual([await val('ftm'), await val('ftm_reimburse')], [{ sha256: HASH, enabled: false }, { enabled: false, folder_id: FOLDER }]);
  assert.deepEqual(await val('mode'), { intake: true });
});
