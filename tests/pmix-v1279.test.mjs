// 出数分析（全商品・モディファイヤー）：toast/pmix.mjs（hyper-worker v1279 が写して使う中身）と SQL 20270112090000。合成の注文だけ。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pmixDay, pmixDbRow } from '../toast/pmix.mjs';
const { PGlite } = await import(process.env.BOT_PGLITE_MODULE || './runtime/node_modules/@electric-sql/pglite/dist/index.js');
const rd = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const G = 'a0000000-0000-4000-8000-000000000001';

// A selection as Toast gives it: receiptLinePrice = the item alone; preDiscountPrice / price = times the quantity, with its modifiers' charges (after discounts).
const sel = (g, n, q, u, o = {}) => { const up = (o.modifiers || []).reduce(function add(a, m) { return a + (m.voided ? 0 : m.receiptLinePrice * m.quantity) + (m.modifiers || []).reduce(add, 0); }, 0);
  const pre = u * q + up; return { item: g ? { guid: g } : null, displayName: n, quantity: q, receiptLinePrice: u, preDiscountPrice: pre, price: pre - (o.off || 0), modifiers: [], ...o }; };
const order = (sels, o = {}) => ({ numberOfGuests: 2, checks: [{ amount: sels.reduce((a, s) => a + (s.voided ? 0 : s.price), 0) + (o.service || 0), appliedServiceCharges: o.service ? [{ chargeAmount: o.service }] : [], selections: sels, ...(o.check || {}) }], ...o });
const find = (a, n, u) => a.filter(x => x.n === n && (u == null || x.u === u));

test('items and modifiers are counted apart; an item\'s sales hold its upcharges once', () => {
  const d = pmixDay([order([sel('burger', 'Hamburger', 2, 15, { modifiers: [sel('dbl', 'Double', 2, 4, { modifiers: [sel('ched', 'Cheddar', 2, 1)] }), sel('ice', 'No ice', 2, 0)] })])]);
  assert.deepEqual(find(d.items, 'Hamburger').map(x => [x.q, x.u, x.a, x.x]), [[2, 1500, 4000, 1000]], '2 × $15 + 2 × ($4 + $1): the sales are $40, of which $10 upcharges');
  assert.equal(d.items.length, 1, 'a modifier is never an item');
  assert.deepEqual(d.mods.map(m => [m.pn, m.path, m.n, m.q, m.a]).sort(), [['Hamburger', '', 'Double', 2, 800], ['Hamburger', '', 'No ice', 2, 0], ['Hamburger', 'Double', 'Cheddar', 2, 200]], 'free ones and nested ones too, under their parent');
  assert.equal(d.totals.net, 4000); assert.equal(d.totals.net, d.totals.check_net);
});

test('the name and price at the sale: renamed, repriced and another item of the same name stay apart', () => {
  const d = pmixDay([order([sel('a', 'Miso Ramen', 1, 14), sel('a', 'Miso Ramen (New)', 1, 14), sel('a', 'Miso Ramen', 1, 16), sel('b', 'Miso Ramen', 3, 14)])]);
  assert.equal(d.items.length, 4); assert.deepEqual(find(d.items, 'Miso Ramen').map(x => [x.g, x.u, x.q]).sort(), [['a', 1400, 1], ['a', 1600, 1], ['b', 1400, 3]]);
});

test('voids, refunds, discounts, split shares, open items, gift cards', () => {
  const d = pmixDay([
    order([sel('a', 'Soup', 1, 6, { voided: true, voidQuantity: 1 }), sel('a', 'Soup', 2, 6, { off: 3 }), sel('a', 'Soup', 1, 6, { refundDetails: { refundAmount: 6 } })]),
    order([sel('c', 'Shared', 0.5, 10), sel('c', 'Shared', 0.5, 10)]),
    order([sel(null, 'Party for Mr. Somebody', 1, 100, { selectionType: 'OPEN_ITEM' }), sel('gc', 'Gift Card', 1, 50, { gift: true })]),
    order([sel('a', 'Soup', 9, 6)], { voided: true }), order([sel('a', 'Soup', 9, 6)], { check: { voided: true } }),
    order([sel('a', 'Soup', 1, 6, { modifiers: [sel('m', 'Extra', 1, 1, { voided: true }), sel(null, 'allergy: somebody', 1, 0, { selectionType: 'SPECIAL_REQUEST' })] })]),
  ], { isGift: s => !!s.gift, giftOf: s => Math.round(s.price * 100) });
  const s = find(d.items, 'Soup')[0];
  assert.deepEqual([s.q, s.vq, s.a, s.d, s.r], [4, 1, 2100, 300, 600], 'a void is not sold but counted; a refund keeps the quantity and shows its amount; a discount is apart');
  assert.equal(find(d.items, 'Shared')[0].q, 1);
  assert.deepEqual(find(d.items, 'Open item').map(x => [x.g, x.q, x.a]), [[null, 1, 10000]], 'an item without an ID is not lost');
  assert.ok(!JSON.stringify(d).includes('Somebody') && !JSON.stringify(d).includes('allergy'), 'typed words are never kept');
  assert.equal(find(d.items, 'Gift Card').length, 0); assert.equal(d.totals.gift, 5000);
  assert.deepEqual(d.mods.map(m => m.n), ['Special request'], 'a voided modifier is not counted');
  assert.deepEqual([d.totals.void_orders, d.totals.void_checks], [1, 1]);
});

test('a big day: every item and modifier is there, however many', () => {
  const o = []; for (let i = 0; i < 700; i++) o.push(order([sel('i' + i, 'Item ' + i, 1, 5, { modifiers: [0, 1, 2].map(k => sel('m' + i + k, 'Mod ' + i + k, 1, 0)) })]));
  const d = pmixDay(o); assert.equal(d.items.length, 700); assert.equal(d.mods.length, 2100);
});

test('the SQL: a store and a period, reconciled with toast_sales; what is not taken in yet is said', async (t) => {
  const pg = new PGlite();
  await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create table public.toast_sales(restaurant_guid text, business_date date, net_sales numeric); create table public.toast_menu_items(restaurant_guid text, guid text, category text, name text, price numeric, active boolean, synced_at timestamptz);`);
  const SQL = rd('supabase/migrations/20270112090000_toast_pmix.sql'); await pg.exec(SQL); await pg.exec(SQL);
  const put = async (day, orders) => { const r = pmixDbRow(G.toUpperCase(), day, pmixDay(orders)); await pg.query(`insert into toast_pmix_days(restaurant_guid,business_date,items,mods,totals,hw_version) values($1,$2,$3,$4,$5,$6)
    on conflict (restaurant_guid,business_date) do update set items=excluded.items, mods=excluded.mods, totals=excluded.totals`, [r.restaurant_guid, day, JSON.stringify(r.items), JSON.stringify(r.mods), JSON.stringify(r.totals), r.hw_version]); };
  const grp = { itemGroup: { guid: 'grp-soup' } };
  await put('2026-12-01', [order([sel('soup', 'Soup', 2, 6, grp), sel('gone', 'Winter Soup', 1, 9, { ...grp, modifiers: [sel('m1', 'Large', 1, 2)] })], { service: 1.5 })]);
  await put('2026-12-02', [order([sel('soup', 'Soup', 1, 6, grp)])]); await put('2026-12-02', [order([sel('soup', 'Soup', 1, 6, grp)])]);
  await pg.exec(`insert into toast_sales values ('${G}','2026-12-01',24.50),('${G}','2026-12-02',7.00),('${G}','2026-12-03',100),('${G}','2026-12-04',0);
    insert into toast_menu_items values ('${G.toUpperCase()}','soup','Soups','Soup of the day',6,true,now());`);
  const q = async (a, b) => (await pg.query(`select menu_pmix($1,$2,$3) v`, [G, a, b])).rows[0].v;
  const v = await q('2026-12-01', '2026-12-31');
  await t.test('items by name and price at the sale, one not on the menu any more in its group\'s category', () => {
    const s = v.items.find(x => x.g === 'soup'), w = v.items.find(x => x.g === 'gone');
    assert.deepEqual([s.n, s.q, s.a, s.c, s.now_name, s.on_menu], ['Soup', 3, 1800, 'Soups', 'Soup of the day', true]);
    assert.deepEqual([w.n, w.q, w.a, w.x, w.c, w.on_menu, w.d1], ['Winter Soup', 1, 1100, 200, 'Soups', false, '2026-12-01']);
    assert.deepEqual(v.mods.map(m => [m.pn, m.n, m.q, m.a]), [['Winter Soup', 'Large', 1, 200]]);
  });
  await t.test('reconciled: the day that does not agree, the day that is not there, a closed day is neither', () => {
    assert.deepEqual(v.days, ['2026-12-01', '2026-12-02']); assert.deepEqual(v.missing, ['2026-12-03']);
    assert.deepEqual(v.diff_days, [{ d: '2026-12-02', sales: 7, items: 6 }]);
    assert.equal(Number(v.totals.net) + Number(v.totals.service), Number(v.totals.check_net));
  });
  await t.test('a browser reads only through the function; a range that is too long is refused', async () => {
    await pg.exec('set role anon'); await assert.rejects(pg.query('select * from toast_pmix_days'), /permission denied/);
    assert.equal((await pg.query(`select menu_pmix($1,'2026-12-01','2026-12-01') v`, [G])).rows[0].v.days.length, 1); await pg.exec('reset role');
    await assert.rejects(q('2025-01-01', '2026-12-31'), /bad_range/); await assert.rejects(q('2026-12-02', '2026-12-01'), /bad_range/);
  });
});

test('the function\'s copy is this code', () => {
  const diff = rd('deploy/pmix-v1279/pmix.diff'), added = diff.split('\n').filter(l => l.startsWith('+')).map(l => l.slice(1)).join('\n');
  const norm = s => s.replace(/_px/g, '').replace(/\b(Guid|Clean|Qty|Type|Refund|Name)\(/g, m => m).replace(/: (any(\[\])?|string|boolean|number|void)\b/g, '').replace(/<string, any>/g, '').replace(/\s+/g, '');
  for (const piece of ["const gross = ", "r.x += gross - Math.round(u * q)", "if (s.voided) { addItem(s, true); continue; }", "if (!m || m.voided) continue;", "path ? path + ' › ' + nm.n : nm.n", "if (depth < 12)"])
    assert.ok(norm(added).includes(norm(piece)), piece);
  assert.ok(added.includes('toast_pmix_days') && added.includes('.update({ active: false })')); assert.ok(diff.includes('-    await supabase.from("toast_menu_items").delete()'), 'the menu list is not deleted any more');
});

test('deploy/pmix-v1279: LaLa joins the nightly schedule, the closed stores leave it; the past is asked for a week at a time until it is all there', async () => {
  const D = 'deploy/pmix-v1279/', pg = new PGlite();
  assert.equal(rd(D + '2_SQL_20270112090000_toast_pmix.sql'), rd('supabase/migrations/20270112090000_toast_pmix.sql'));
  await pg.exec(`create role anon; create role authenticated; create role service_role; create schema cron; create schema net;
    create table cron.job(jobid serial, jobname text unique, schedule text, command text, active boolean default true);
    create function cron.schedule(n text, s text, c text) returns bigint language sql as $$ insert into cron.job(jobname,schedule,command) values(n,s,c) on conflict (jobname) do update set schedule=excluded.schedule, command=excluded.command returning jobid::bigint $$;
    create function cron.unschedule(n text) returns boolean language sql as $$ with d as (delete from cron.job where jobname=n returning 1) select exists(select 1 from d) $$;
    create table net.asked(url text, headers jsonb, body jsonb);
    create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds int default 1000) returns bigint language sql as $$ insert into net.asked values(url, headers, body); select 1::bigint $$;
    create table public.store_config(store_id text, restaurant_guid text, active boolean);
    insert into public.store_config values ('F05','g5',true),('F06','G6',true),('F03','g3',false),('F03-G','g3g',false);
    create table public.toast_sales(restaurant_guid text, business_date date, net_sales numeric); create table public.toast_item_sales(restaurant_guid text, item_guid text, business_date date, qty numeric);
    create table public.toast_menu_items(restaurant_guid text, guid text, category text, name text, price numeric, active boolean, synced_at timestamptz);`);
  const cmd = g => `\r\n  select net.http_post(\r\n    url := 'https://db.test/functions/v1/hyper-worker',\r\n    headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer synthetic'),\r\n    body := jsonb_build_object('mode','cronSync','days',31,'restaurantGuid','${g}')\r\n  );\r\n`;
  for (const [n, g] of [['F05', 'g5'], ['F03', 'g3'], ['F03-G', 'g3g']]) await pg.query('insert into cron.job(jobname,schedule,command) values($1,$2,$3)', ['toast-sync-' + n, '30 15 * * *', cmd(g)]);
  await pg.exec(rd(D + '2_SQL_20270112090000_toast_pmix.sql'));
  const jobs = async () => (await pg.query('select jobname n, command c from cron.job order by 1')).rows;
  await pg.exec(rd(D + '3_夜の取り込み_LaLaを足す.sql'));
  assert.deepEqual((await jobs()).map(x => x.n), ['toast-sync-F05', 'toast-sync-F06']); assert.equal((await jobs())[1].c, cmd('G6'));
  await pg.exec(`insert into toast_sales select g, d::date, 10 from unnest(array['g5','G6','g3']) g, generate_series(current_date - 20, current_date - 1, '1 day') d`);
  const chk = (await pg.query(rd(D + '1_確認_読むだけ.sql'))).rows; assert.ok(chk.some(r => r.store === 'F06' && r.k.startsWith('2') && r.v === '20'));
  await pg.exec(rd(D + '4_過去分_入れる.sql'));
  const job = (await jobs()).find(x => x.n === 'toast-pmix-backfill').c;
  let rounds = 0;
  for (; rounds < 20; rounds++) {
    await pg.exec('delete from net.asked'); await pg.exec(job);
    const asked = (await pg.query('select * from net.asked')).rows; if (!asked.length) break;
    for (const a of asked) { assert.equal(a.url, 'https://db.test/functions/v1/hyper-worker'); assert.equal(a.headers.Authorization, 'Bearer synthetic'); assert.equal(a.body.only, 'items'); assert.ok(['g5', 'G6'].includes(a.body.restaurantGuid));
      await pg.query(`insert into toast_pmix_days(restaurant_guid,business_date) select lower($1), ((now() at time zone 'Pacific/Honolulu')::date - 1 - $2::int - k) from generate_series(0, $3::int - 1) k on conflict do nothing`, [a.body.restaurantGuid, a.body.offsetDays, a.body.days]); }
  }
  assert.ok(rounds >= 3 && rounds < 20, 'stops by itself when all is there: ' + rounds);
  assert.equal((await pg.query(`select count(*)::int n from toast_sales s where restaurant_guid<>'g3' and s.business_date < (now() at time zone 'Pacific/Honolulu')::date and not exists(select 1 from toast_pmix_days p where p.restaurant_guid=lower(s.restaurant_guid) and p.business_date=s.business_date)`)).rows[0].n, 0);
});
