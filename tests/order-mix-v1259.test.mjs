// v1259（UI案112 の段階 2）：toast/order-mix.mjs（hyper-worker v1259 が写して使う中身）を合成の Toast の注文で確かめる。
//   ・取り消した注文・会計・品、ギフトカード・来店区分（skipItem）は入れない／同じ注文の同じ商品は足す（会計を分けた 0.5＋0.5＝1）
//   ・品の無い注文も行にする（人数の分母）・人数 0 はそのまま 0・L/D と店内／持ち帰りは渡した決まりで
//   ・印は sha-256 の先頭 32 文字（元の注文 ID は入らない）・同じ注文 ID が 2 回来ても印が重ならない
//   ・保存する行に名前・注文の番号・会計の番号・席・金額が無い
import test from 'node:test';
import assert from 'node:assert/strict';
import { orderMixRows, orderKeyOf, orderMixDbRows, orderMixDay, ORDER_MIX_VER } from '../toast/order-mix.mjs';

const sel = (g, q, extra) => Object.assign({ item: { guid: g }, quantity: q, displayName: 'Item ' + g, seatNumber: 3, price: 12.5 }, extra || {});
const orders = [
  { guid: 'o1', numberOfGuests: 2, openedDate: '2026-11-24T21:00:00Z', displayNumber: '101', diningOption: { guid: 'dine' },
    checks: [{ guid: 'c1', displayNumber: '1', selections: [sel('take', 1), sel('take', 0.5), sel('ft', 1), sel('gift', 1)] }, { guid: 'c2', selections: [sel('take', 0.5), sel('miso', 1, { voided: true })] }] },
  { guid: 'o2', numberOfGuests: 0, openedDate: '2026-11-24T23:30:00Z', diningOption: { guid: 'togo' }, checks: [{ guid: 'c3', selections: [] }] },
  { guid: 'o3', voided: true, numberOfGuests: 4, checks: [{ selections: [sel('take', 3)] }] },
  { guid: 'o4', numberOfGuests: 3, diningOption: { guid: 'dine' }, checks: [{ voided: true, selections: [sel('ume', 1)] }, { selections: [sel('ume', 2), { itemGroup: { guid: 'grp' }, quantity: 1 }] }] },
  { guid: 'o1', numberOfGuests: 1, checks: [{ selections: [sel('ume', 1)] }] },
];
const ctx = { isTakeout: o => o.diningOption && o.diningOption.guid === 'togo', isLunch: o => /T2[01]:/.test(o.openedDate || ''), skipItem: (g, s) => g === 'ft' || g === 'gift' };

test('one row per order; voided and skipped items left out; split shares add up', () => {
  const r = orderMixRows(orders, ctx);
  assert.equal(r.length, 4, 'the voided order o3 is left out');
  assert.deepEqual(r[0].items, [{ g: 'take', q: 2 }], '1 + 0.5 + 0.5 across two checks; FT, gift card and the voided miso are out');
  assert.equal(r[0].meal, 'L'); assert.equal(r[0].takeout, false); assert.equal(r[0].guests, 2);
  assert.deepEqual(r[1].items, [], 'an order with no items is still a row (it has guests)');
  assert.equal(r[1].guests, 0); assert.equal(r[1].takeout, true); assert.equal(r[1].meal, 'D');
  assert.deepEqual(r[2].items, [{ g: 'grp', q: 1 }, { g: 'ume', q: 2 }], 'voided check left out; itemGroup guid used when there is no item guid; sorted');
  assert.ok(r.every(x => !('displayNumber' in x) && !('seat' in x) && !('amount' in x)));
});

test('keys are one-way hashes and unique within the day', async () => {
  const k1 = await orderKeyOf('rest-g', 'o1', 0), k2 = await orderKeyOf('rest-g', 'o1', 5), k3 = await orderKeyOf('other-g', 'o1', 0);
  assert.match(k1, /^[0-9a-f]{32}$/); assert.equal(k1, k2, 'same order, same key'); assert.notEqual(k1, k3, 'depends on the store');
  const rows = orderMixRows(orders, ctx), db = await orderMixDbRows('rest-g', '2026-11-24', rows, 'v1259');
  assert.equal(db.length, 4); assert.equal(new Set(db.map(x => x.order_key)).size, 4, 'the repeated order id gets #2');
  assert.ok(db.some(x => x.order_key.endsWith('#2')));
  db.forEach(x => { assert.ok(!JSON.stringify(x).includes('"o1"'), 'the Toast order id is not stored'); assert.deepEqual(Object.keys(x), ['restaurant_guid', 'business_date', 'order_key', 'opened_at', 'meal', 'takeout', 'guests', 'items', 'hw_version']); });
  const day = orderMixDay('rest-g', '2026-11-24', rows);
  assert.deepEqual(day, { restaurant_guid: 'rest-g', business_date: '2026-11-24', orders: 4, guests: 6, hw_version: ORDER_MIX_VER });
});

test('a throwing skip rule leaves the item out instead of failing the day', () => {
  const r = orderMixRows([{ guid: 'x', numberOfGuests: 1, checks: [{ selections: [sel('a', 1), sel('b', 1)] }] }], { skipItem: g => { if (g === 'a') throw new Error('x'); return false; } });
  assert.deepEqual(r[0].items, [{ g: 'b', q: 1 }]);
  assert.deepEqual(orderMixRows(null), []);
});
