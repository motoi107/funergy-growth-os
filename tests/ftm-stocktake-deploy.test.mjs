// FTM の棚卸し（F04-K）の入れる一式：SQL と関数の写しが同じ・2 回流しても同じ・確認の SQL・止める／消す。PGlite・合成データだけ。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { world, MIG } from './ftm-stocktake-world.mjs';

const D = f => fs.readFileSync(new URL('../deploy/ftm-stocktake-k/' + f, import.meta.url), 'utf8');
const SRC = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');

test('the deploy copies are the migration and the handler as they are', () => {
  assert.equal(D('1_SQL_20270107090000_ftm_stocktake.sql'), SRC('supabase/migrations/20270107090000_ftm_stocktake.sql'), 'the SQL to paste = the migration');
  assert.equal(D('3_関数_ftm-stocktake_index.ts'), SRC('supabase/functions/ftm-stocktake/handler.mjs') + "\nDeno.serve(createHandler({ env: (key: string) => Deno.env.get(key) }));\n",
    'the function to paste = handler.mjs + the serve line (no other file)');
  assert.doesNotMatch(SRC('supabase/functions/ftm-stocktake/handler.mjs'), /^import /m, 'the handler imports nothing');
  assert.equal((MIG.match(/^create or replace function/gm) || []).length, 50);
  // source.json の sha256 が今のファイルと同じ（Supabase の画面で貼ったものを確かめる値）
  const sj = JSON.parse(D('source.json'));
  const h = s => crypto.createHash('sha256').update(s).digest('hex');
  assert.equal(sj.sql_sha256, h(D('1_SQL_20270107090000_ftm_stocktake.sql')), 'source.json: the SQL');
  assert.equal(sj.function_sha256, h(D('3_関数_ftm-stocktake_index.ts')), 'source.json: the function');
  for (const [f, v] of Object.entries(sj.sources)) assert.equal(v, h(SRC(f)), 'source.json: ' + f);
});

test('installing twice is the same; the check SQL is all true with the switches off; stop and remove', async () => {
  const w = await world({ mig: false });
  await w.pg.exec('reset role');
  await w.pg.exec(D('1_SQL_20270107090000_ftm_stocktake.sql'));
  await w.pg.exec(`update ftm_stocktake.settings set enabled = true where id = 1`);
  await w.pg.exec(D('1_SQL_20270107090000_ftm_stocktake.sql'));
  const check = async () => Object.fromEntries((await w.pg.query(D('2_確認_読むだけ.sql'))).rows.map(r => [r.item, r.ok]));
  let c = await check();
  assert.equal(c['7 switches (enabled / finalize_on)'], 'true / false', 'installing again keeps the switch as it was');
  await w.pg.exec(D('9_止める.sql'));
  c = await check();
  for (const [k, v] of Object.entries(c)) {
    if (k.startsWith('7 ')) assert.equal(v, 'false / false');
    else if (k.startsWith('11 ')) assert.equal(v, '0 / 0');
    else assert.equal(v, 'true', k);
  }
  // 使ったあとは消せない（STOP）・使っていなければ消える
  await w.pg.exec(`insert into ftm_stocktake.store_cfg(store_id, buckets, version) values ('F04-K', '{"A":"f"}', 1)`);
  await assert.rejects(w.pg.exec(D('戻す_一度も使っていないときだけ.sql')), /STOP/);
  await w.pg.exec(`delete from ftm_stocktake.store_cfg`);
  await w.pg.exec(D('戻す_一度も使っていないときだけ.sql'));
  assert.equal((await w.pg.query(`select count(*)::int n from pg_namespace where nspname = 'ftm_stocktake'`)).rows[0].n, 0);
  assert.equal((await w.pg.query(`select count(*)::int n from pg_proc where proname like 'ftm_stocktake%'`)).rows[0].n, 0);
  assert.ok((await w.pg.query(`select 1 from app_state where key = 'spl_store_ingredients_TOTOYA'`)).rows.length, 'the app rows are untouched');
});

test('the switch and undo templates name the person and nothing else', () => {
  for (const f of ['4_窓口を開く.sql', '5_確定を開く.sql', '6_取り消し.sql']) assert.match(D(f), /<あなたの名前>/, f);
  for (const f of ['1_SQL_20270107090000_ftm_stocktake.sql', '2_確認_読むだけ.sql', '9_止める.sql', '戻す_一度も使っていないときだけ.sql'])
    assert.doesNotMatch(D(f), /[0-9a-f]{64}|Bearer |sk_|eyJ/, f + ' has no key');
});
