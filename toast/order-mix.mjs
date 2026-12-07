// v1259（UI案112 の段階 2・Moto さん 12/6 19:31 HST「3 はい」）：Toast の 1 日分の注文から、1 注文 1 行の「注文の傾向」の行を作る。
// hyper-worker（非公開の関数）がこの中身をそのまま写して使う（ここは試験のための公開の写し。Toast の鍵・URL は無い）。
//
// 1 行：{ ref, opened_at, meal:'L'|'D', takeout, guests, items:[{ g:商品ID, q:数 }] }
//   ・取り消した注文・会計・品は入れない。ギフトカード・来店区分（FT・RP・SR）の品は ctx.skipItem で外す（toast_sales の数え方と同じ）。
//   ・同じ注文の同じ商品は足す（会計を分けた 0.5・0.5 も 1 になる）。数は 1e-6 で丸める。品の無い注文も行にする（人数の分母に入る）。
//   ・人数は Toast の numberOfGuests（0 のまま。0 の注文を何人と数えるかは集計の関数が決める）。
//   ・ref は Toast の注文 ID。保存の前に orderKeyOf で元に戻せない印にして、ref は捨てる（注文の番号・会計の番号・席の番号・名前・金額は持たない）。
export const ORDER_MIX_VER = 'v1259';

const r6 = (x) => Math.round((Number(x) || 0) * 1e6) / 1e6;

export function orderMixRows(orders, ctx) {
  const out = [];
  if (!Array.isArray(orders)) return out;
  const isTakeout = (ctx && ctx.isTakeout) || (() => false);
  const isLunch = (ctx && ctx.isLunch) || (() => false);
  const skipItem = (ctx && ctx.skipItem) || (() => false);
  for (const o of orders) {
    if (!o || o.voided || o.deleted) continue;
    const per = new Map();
    for (const c of (Array.isArray(o.checks) ? o.checks : [])) {
      if (!c || c.voided || c.deleted) continue;
      for (const s of (Array.isArray(c.selections) ? c.selections : [])) {
        if (!s || s.voided) continue;
        const ig = (s.item && s.item.guid) || (s.itemGroup && s.itemGroup.guid);
        if (!ig) continue;
        let skip = false; try { skip = !!skipItem(String(ig), s); } catch (_e) { skip = true; }
        if (skip) continue;
        const q = Number(s.quantity == null ? 1 : s.quantity);
        if (!isFinite(q) || q <= 0) continue;
        per.set(String(ig), r6((per.get(String(ig)) || 0) + q));
      }
    }
    const items = [];
    for (const [g, q] of per) if (q > 0) items.push({ g, q });
    items.sort((a, b) => (a.g < b.g ? -1 : a.g > b.g ? 1 : 0));
    const guests = Number(o.numberOfGuests);
    out.push({
      ref: o.guid ? String(o.guid) : null,
      opened_at: o.openedDate || null,
      meal: isLunch(o) ? 'L' : 'D',
      takeout: !!isTakeout(o),
      guests: isFinite(guests) && guests > 0 ? r6(guests) : 0,
      items,
    });
  }
  return out;
}

// 注文の印：店の Toast ID と注文 ID をつないだ文字の sha-256（16 進の先頭 32 文字）。注文 ID が無い行は並びの番号で作る。
export async function orderKeyOf(restaurantGuid, ref, index) {
  const src = String(restaurantGuid || '') + '|' + (ref ? 'o:' + ref : 'n:' + String(index));
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(src));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

// 保存する行（ref を外して印を付ける）。同じ印が 2 つになったら（同じ注文 ID が 2 回来たとき）あとのほうに #2… を付ける。
export async function orderMixDbRows(restaurantGuid, businessDateIso, rows, hwVersion) {
  const seen = new Set(), out = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    let k = await orderKeyOf(restaurantGuid, r.ref, i);
    if (seen.has(k)) { let n = 2; while (seen.has(k + '#' + n)) n++; k = k + '#' + n; }
    seen.add(k);
    out.push({ restaurant_guid: restaurantGuid, business_date: businessDateIso, order_key: k, opened_at: r.opened_at, meal: r.meal, takeout: r.takeout, guests: r.guests, items: r.items, hw_version: hwVersion || ORDER_MIX_VER });
  }
  return out;
}

// その日の印（取り込んだ日）：注文の数と人数（0 のまま足す）
export function orderMixDay(restaurantGuid, businessDateIso, rows, hwVersion) {
  let g = 0; for (const r of rows) g += Number(r.guests) || 0;
  return { restaurant_guid: restaurantGuid, business_date: businessDateIso, orders: rows.length, guests: r6(g), hw_version: hwVersion || ORDER_MIX_VER };
}
