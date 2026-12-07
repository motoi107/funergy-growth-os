// v1259（UI案112 の段階 2）：supabase/migrations/20261226100000_toast_order_mix.sql を本物の PostgreSQL（PGlite）に流して確かめる（合成データだけ）。
//   ・2 回流しても同じ・公開の鍵（anon）は表を読めない／書けない・関数は呼べる
//   ・menu_trend_people：下限＝その品が入った注文の数・上限＝注文ごとに min(品の数, 人数)・人数 0 の注文は 1 人
//     UI案112 の「数え方の例」（A 2 人 Take 2／B 1 人 Take・Matsu／C 3 人 Ume 1／D 2 人なし）＝下限 3・上限 4・来店客 8
//   ・menu_trend_seg：期間 × L/D × 店内／持ち帰りの人数と品の数・取り込んだ日の数（注文 0 の日も数える）。週は月曜はじまり・月は 1 日
//   ・おかしな引数は何も返さない
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from './runtime/node_modules/@electric-sql/pglite/dist/index.js';

const MIG = fs.readFileSync(new URL('../supabase/migrations/20261226100000_toast_order_mix.sql', import.meta.url), 'utf8');
const G = 'store-g';
const it = (...xs) => JSON.stringify(xs.map(([g, q]) => ({ g, q })));

async function db() {
  const pg = new PGlite();
  await pg.exec(`create role anon; create role authenticated; create role service_role;`);
  await pg.exec(MIG); await pg.exec(MIG);   // 2 回流しても同じ
  return pg;
}
async function put(pg, rows, days) {
  for (const r of rows) await pg.query(`insert into public.toast_order_mix(restaurant_guid,business_date,order_key,meal,takeout,guests,items) values ($1,$2,$3,$4,$5,$6,$7::jsonb)`, [G, r.d, r.k, r.meal || 'D', !!r.to, r.g, r.items]);
  for (const d of days) await pg.query(`insert into public.toast_order_mix_days(restaurant_guid,business_date,orders,guests) values ($1,$2,0,0) on conflict do nothing`, [G, d]);
}

test('people range: the UI案112 worked example (3〜4 of 8 guests)', async () => {
  const pg = await db();
  await put(pg, [
    { d: '2026-11-24', k: 'A', g: 2, items: it(['take', 2]) },
    { d: '2026-11-24', k: 'B', g: 1, items: it(['take', 1], ['matsu', 1]) },
    { d: '2026-11-25', k: 'C', g: 3, items: it(['ume', 1], ['salmon', 1]) },
    { d: '2026-11-25', k: 'D', g: 2, items: it(['salmon', 2]) },
  ], ['2026-11-24', '2026-11-25']);
  const r = (await pg.query(`select * from public.menu_trend_people($1,'2026-11-24','2026-11-30','w',array['ume','take','matsu','tokujo'])`, [G])).rows;
  const sum = k => r.reduce((a, x) => a + Number(x[k]), 0);
  const day = x => (x instanceof Date ? x.toISOString() : String(x)).slice(0, 10);
  assert.ok(r.every(x => day(x.period) === '2026-11-23'), 'week starts on Monday (11/24/2026 is a Tuesday)');
  assert.equal(sum('with_orders'), 3, 'low: orders with the dish (B ordered 2 bowls, still 1)');
  assert.equal(sum('upper_people'), 4, 'high: A = min(2 bowls, 2 guests) = 2, B = min(2,1) = 1, C = 1');
  assert.equal(sum('guests_eff'), 8);
  assert.equal(sum('qty'), 5);
  assert.equal(sum('orders'), 4);
});

test('people range: party size 0 counts as 1 and fractional split checks round up', async () => {
  const pg = await db();
  await put(pg, [
    { d: '2026-12-01', k: 'z', g: 0, to: true, meal: 'L', items: it(['bg', 0.5]) },
    { d: '2026-12-01', k: 'y', g: 4, meal: 'D', items: it(['bg', 3]) },
  ], ['2026-12-01']);
  const r = (await pg.query(`select * from public.menu_trend_people($1,'2026-12-01','2026-12-31','m',array['bg']) order by meal`, [G])).rows;
  const L = r.find(x => x.meal === 'L'), D = r.find(x => x.meal === 'D');
  assert.equal(Number(L.guests_eff), 1); assert.equal(Number(L.guests), 0); assert.equal(L.zero_guest_orders, 1);
  assert.equal(L.with_orders, 1); assert.equal(Number(L.upper_people), 1, 'a 0.5 share still means at least one person');
  assert.equal(L.takeout, true);
  assert.equal(Number(D.upper_people), 3);
});

test('seg: guests and item qty per period × meal × takeout, captured days include days with no orders', async () => {
  const pg = await db();
  await put(pg, [
    { d: '2026-11-02', k: 'a', g: 2, meal: 'L', items: it(['x', 1]) },
    { d: '2026-11-03', k: 'b', g: 3, meal: 'D', to: true, items: it(['x', 2], ['y', 1]) },
  ], ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-10']);
  const r = (await pg.query(`select * from public.menu_trend_seg($1,'2026-11-01','2026-11-16','w',array['x'])`, [G])).rows;
  const day = x => (x instanceof Date ? x.toISOString() : String(x)).slice(0, 10);
  const tot = r.filter(x => x.item_guid == null);
  const w1 = tot.filter(x => day(x.period) === '2026-10-27'), w2 = tot.filter(x => day(x.period) === '2026-11-02'), w3 = tot.filter(x => day(x.period) === '2026-11-09');
  assert.equal(w1.length, 0, '11/1 is a Sunday; no rows that week');
  assert.equal(w2.reduce((a, x) => a + Number(x.guests), 0), 5);
  assert.ok(w2.every(x => x.days === 3), 'three captured days in the week of 11/2');
  assert.equal(w3.length, 1); assert.equal(w3[0].days, 1); assert.equal(w3[0].orders, 0, 'captured day with no orders still counts as a day');
  const items = r.filter(x => x.item_guid != null);
  assert.deepEqual(items.map(x => [x.item_guid, x.meal, x.takeout, Number(x.qty)]), [['x', 'D', true, 2], ['x', 'L', false, 1]]);
  assert.ok(!items.some(x => x.item_guid === 'y'), 'only the asked items');
});

test('bad arguments return nothing; anon cannot read or write the tables but can call the functions', async () => {
  const pg = await db();
  await put(pg, [{ d: '2026-11-24', k: 'A', g: 2, items: it(['take', 2]) }], ['2026-11-24']);
  for (const q of [
    `select * from public.menu_trend_people(null,'2026-11-01','2026-11-30','w',array['take'])`,
    `select * from public.menu_trend_people('${G}','2026-11-30','2026-11-01','w',array['take'])`,
    `select * from public.menu_trend_people('${G}','2025-01-01','2026-11-30','w',array['take'])`,
    `select * from public.menu_trend_people('${G}','2026-11-01','2026-11-30','x',array['take'])`,
    `select * from public.menu_trend_people('${G}','2026-11-01','2026-11-30','w',array[]::text[])`,
  ]) assert.equal((await pg.query(q)).rows.length, 0, q);
  await pg.exec(`set role anon`);
  await assert.rejects(pg.query(`select * from public.toast_order_mix`), /permission denied/);
  await assert.rejects(pg.query(`insert into public.toast_order_mix_days(restaurant_guid,business_date) values ('x','2026-11-01')`), /permission denied/);
  const r = (await pg.query(`select * from public.menu_trend_people('${G}','2026-11-24','2026-11-30','w',array['take'])`)).rows;
  assert.equal(r.length, 1); assert.equal(r[0].with_orders, 1);
  await pg.exec(`reset role`);
  const sec = (await pg.query(`select proname, prosecdef from pg_proc where proname in ('menu_trend_people','menu_trend_seg') order by 1`)).rows;
  assert.deepEqual(sec.map(x => x.prosecdef), [true, true], 'security definer (anon has no table access)');
  const cols = (await pg.query(`select column_name from information_schema.columns where table_name='toast_order_mix' order by ordinal_position`)).rows.map(x => x.column_name);
  assert.deepEqual(cols, ['restaurant_guid', 'business_date', 'order_key', 'opened_at', 'meal', 'takeout', 'guests', 'items', 'hw_version', 'synced_at'], 'no customer, order number, seat or amount column');
});
