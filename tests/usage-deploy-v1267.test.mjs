// v1267（UI案116 の段階①）：入れる一式（deploy/usage-v1267）が migration・関数と同じか。①③ が読むべきものを読むか・スイッチ・戻す。
// 合成の DB（PGlite）だけ。本番にはつながない。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { world, seg, hst, MIG } from './usage-world-v1267.mjs';

const D = new URL('../deploy/usage-v1267/', import.meta.url);
const read = f => fs.readFileSync(new URL(f, D), 'utf8');
const HANDLER = fs.readFileSync(new URL('../supabase/functions/usage-beat/handler.mjs', import.meta.url), 'utf8');
const INDEX = fs.readFileSync(new URL('../supabase/functions/usage-beat/index.ts', import.meta.url), 'utf8');
const FILES = ['1_最初に確認_読むだけ.sql', '2_SQL_使われ方の記録.sql', '3_確認_読むだけ.sql', '4_関数_usage-beat_index.ts', '5_夜中の集計_cron.sql',
  '6_記録を始める_スイッチON.sql', '止める_スイッチOFF.sql', '戻す.sql', '手順.md'];

test('② は migration と同じ・④ は今の handler と serve の行だけ・鍵やメールは無い・手順が言うこと', () => {
  assert.equal(read('2_SQL_使われ方の記録.sql'), MIG);
  const fn = read('4_関数_usage-beat_index.ts');
  const lines = fn.split('\n');
  assert.equal(lines[0], '// @ts-nocheck'); assert.equal(lines[3], '');
  assert.equal(lines.slice(4).join('\n'), HANDLER + '\nDeno.serve(createHandler({ env: (key) => Deno.env.get(key) }));\n');
  assert.match(INDEX, /Deno\.serve\(createHandler\(\{ env: \(key: string\) => Deno\.env\.get\(key\) \}\)\);/);
  assert.doesNotMatch(fn, /^import /m);
  for (const f of FILES) {
    const t = read(f);
    assert.ok(!/eyJ[A-Za-z0-9_-]{10,}|sk_live|service_role_key\s*=|@funergy/i.test(t), f + '：鍵・メールが無い');
  }
  assert.match(read('5_夜中の集計_cron.sql'), /cron\.unschedule\(jobid\) from cron\.job where jobname = 'usage-nightly'/);
  assert.match(read('5_夜中の集計_cron.sql'), /cron\.schedule\('usage-nightly', '7 13 \* \* \*', \$cron\$ select usage_private\.nightly\(\); \$cron\$\)/);
  const h = read('手順.md');
  for (const w of ['Verify JWT は OFF', 'usage-beat', '1267', 'スイッチは OFF で入る', '{off:true}', '6 時間', '6_記録を始める_スイッチON.sql', 'Moto さんの OK のあと', '止める_スイッチOFF.sql', '戻す.sql',
    '3 人未満', '店 × 区分', '7 日'])
    assert.ok(h.includes(w), w);
});

test('①：前提があれば STOP なし（入れる前は「まだ」）・② を 2 回 → ③ は 1〜5 OK・OFF・⑥ で ON・止める で OFF・戻す で消える・② で戻る', async () => {
  const w = await world({ migrate: false });
  const q = async t => { const r = await w.pg.exec(t); return r.at(-1).rows; };
  let r1 = await q(read('1_最初に確認_読むだけ.sql'));
  assert.deepEqual(r1.filter(x => x.result === 'STOP'), []);
  assert.equal(r1.find(x => x.no === 5).result, 'まだ');
  await w.pg.exec(read('2_SQL_使われ方の記録.sql'));
  await w.pg.exec(read('2_SQL_使われ方の記録.sql'));
  r1 = await q(read('1_最初に確認_読むだけ.sql'));
  assert.match(r1.find(x => x.no === 5).result, /もう入っています/);
  let r3 = await q(read('3_確認_読むだけ.sql'));
  assert.deepEqual(r3.filter(x => (x.no <= 5 || x.no === 9 || x.no === 10) && x.result !== 'OK'), [], JSON.stringify(r3));
  assert.equal(r3.find(x => x.no === 6).result, 'OFF（記録しない）');
  await q(read('6_記録を始める_スイッチON.sql'));
  r3 = await q(read('3_確認_読むだけ.sql'));
  assert.equal(r3.find(x => x.no === 6).result, 'ON（記録している）');
  const at = new Date(hst('2027-01-06 23:00')).toISOString();
  assert.deepEqual(await w.beat('E8', [seg({ s: '2027-01-06 09:00', e: '2027-01-06 09:10' })], at), { saved: 1, dropped: 0 });
  r3 = await q(read('3_確認_読むだけ.sql'));
  assert.match(r3.find(x => x.no === 7).detail, /明細 1・乱数 1/);
  assert.equal(r3.find(x => x.no === 8).detail, '2027-01-06');
  await q(read('止める_スイッチOFF.sql'));
  assert.deepEqual(await w.beat('E8', [seg({ s: '2027-01-06 10:00', e: '2027-01-06 10:10' })], at), { off: true });
  const g = await q(read('戻す.sql'));
  assert.deepEqual(g, [{ schema_gone: true, function_gone: true }]);
  r1 = await q(read('1_最初に確認_読むだけ.sql'));
  assert.equal(r1.find(x => x.no === 5).result, 'まだ');
  await w.pg.exec(read('2_SQL_使われ方の記録.sql'));
  r3 = await q(read('3_確認_読むだけ.sql'));
  assert.deepEqual(r3.filter(x => x.no <= 5 && x.result !== 'OK'), []);
});

test('③ はわざと緩めた権限を NG にする', async () => {
  const w = await world();
  await w.pg.exec('grant usage on schema usage_private to anon; grant select on usage_private.daily to anon');
  const r3 = (await w.pg.exec(read('3_確認_読むだけ.sql'))).at(-1).rows;
  assert.equal(r3.find(x => x.no === 3).result, 'NG');
  const w2 = await world();
  await w2.pg.exec('grant select on usage_private.daily to service_role');
  assert.equal((await w2.pg.exec(read('3_確認_読むだけ.sql'))).at(-1).rows.find(x => x.no === 5).result, 'NG');
  const w3 = await world();
  await w3.pg.exec('grant execute on function public.usage_beat(jsonb) to authenticated');
  assert.equal((await w3.pg.exec(read('3_確認_読むだけ.sql'))).at(-1).rows.find(x => x.no === 4).result, 'NG');
  // 10：不確かさの列が無い・人数を確かに使った時間で数えない古い集計なら NG
  const w4 = await world();
  await w4.pg.exec('alter table usage_private.segs drop column u');
  assert.equal((await w4.pg.exec(read('3_確認_読むだけ.sql'))).at(-1).rows.find(x => x.no === 10).result, 'NG');
  const w5 = await world();
  await w5.pg.exec(`drop function usage_private.facts(date, date); create function usage_private.facts(d_from date, d_to date) returns table(wk text, secs double precision) language sql as $$ select ''::text, 0::double precision $$`);
  assert.equal((await w5.pg.exec(read('3_確認_読むだけ.sql'))).at(-1).rows.find(x => x.no === 10).result, 'NG');
});
