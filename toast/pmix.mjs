// 出数分析（全商品・モディファイヤー）の 1 日分（Moto 2026-12-24）: hyper-worker が写して使う中身。Toast の注文（ordersBulk）から、
// 売れたときの名前・単価のまま、商品とモディファイヤーを別々に数える。お客さんの名前・注文の番号・自由入力の文字は持たない。
//
// Toast の決まり（公式の Orders API の説明）:
//  ・check.selections[].price / preDiscountPrice は「モディファイヤーの追加料金を含む・数量を掛けた」額（price＝値引きの後・preDiscountPrice＝前）。
//    receiptLinePrice は商品そのものの単価（追加料金・数量を含まない）。
//  ・modifiers は何段でも入れ子になる。modifier の quantity は親の数量と同じ（親 2 個に 1 つずつなら 2）。
// だから：売上は一番上の商品だけを足す（モディファイヤーの額は「うち追加料金」で、足さない）。取消は数に入れず別に数える。返金は数を減らさず額を別に出す。
export const PMIX_VER = 'v1279';
const R6 = x => Math.round((Number(x) || 0) * 1e6) / 1e6, C = x => Math.round((Number(x) || 0) * 100);
const guidOf = s => (s && ((s.item && s.item.guid) || (s.itemGroup && s.itemGroup.guid))) || null;
const clean = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, 120);
const qtyOf = s => { const q = Number(s && s.quantity == null ? 1 : s.quantity); return isFinite(q) ? q : 0; };
const typeOf = s => String((s && s.selectionType) || '').toUpperCase();
const refundOf = s => C(s && s.refundDetails && s.refundDetails.refundAmount);
// What a line is called: the name at the sale. A typed one (an open item, a special request) is never kept as it was typed.
function nameOf(s) {
  const t = typeOf(s);
  if (/SPECIAL_REQUEST/.test(t)) return { k: 's', n: 'Special request' };
  if (/OPEN_ITEM/.test(t) || !guidOf(s)) return { k: 'o', n: 'Open item' };
  return { k: 'i', n: clean(s.displayName || s.name) || '(no name)' };
}

// ctx.giftOf(s): cents of a gift card sale (left out of the items and the sales, as toast_sales does); ctx.skipItem(guid, s): the visit-type items (FT・RP・SR).
export function pmixDay(orders, ctx = {}) {
  const giftOf = ctx.giftOf || (() => 0), isGift = ctx.isGift || (() => false);
  const items = new Map(), mods = new Map();
  const T = { orders: 0, checks: 0, gross: 0, net: 0, refund: 0, gift: 0, check_net: 0, service: 0, void_orders: 0, void_checks: 0, lines: 0, mod_lines: 0 };
  const addItem = (s, voided) => {
    const g = guidOf(s), nm = nameOf(s), u = C(s.receiptLinePrice), q = qtyOf(s);
    const key = [nm.k, g || '', nm.n, u].join('\u0000');
    const r = items.get(key) || { k: nm.k, g: nm.k === 'i' ? g : null, gr: (s.itemGroup && s.itemGroup.guid) || null, n: nm.n, u, q: 0, a: 0, d: 0, x: 0, r: 0, vq: 0 };
    if (voided) r.vq = R6(r.vq + q);
    else {
      const gross = C(s.preDiscountPrice != null ? s.preDiscountPrice : s.price), net = C(s.price);
      r.q = R6(r.q + q); r.a += net; r.d += gross - net; r.x += gross - Math.round(u * q); r.r += refundOf(s);
      T.gross += gross; T.net += net; T.refund += refundOf(s); T.lines++;
    }
    items.set(key, r);
  };
  const addMods = (list, top, path, depth) => {
    for (const m of (Array.isArray(list) ? list : [])) {
      if (!m || m.voided) continue;
      const nm = nameOf(m), g = guidOf(m), u = C(m.receiptLinePrice != null ? m.receiptLinePrice : m.price), q = qtyOf(m);
      const og = (m.optionGroup && m.optionGroup.guid) || null;
      if (q > 0) {
        const key = [top.g || '', top.n, path, nm.k, g || '', nm.n, u].join('\u0000');
        const r = mods.get(key) || { p: top.g, pn: top.n, path, k: nm.k, g: nm.k === 'i' ? g : null, n: nm.n, u, og, q: 0, a: 0 };
        r.q = R6(r.q + q); r.a += Math.round(u * q); mods.set(key, r); T.mod_lines++;
      }
      if (depth < 12) addMods(m.modifiers, top, path ? path + ' › ' + nm.n : nm.n, depth + 1);
    }
  };
  for (const o of (Array.isArray(orders) ? orders : [])) {
    if (!o) continue;
    if (o.voided || o.deleted) { T.void_orders++; continue; }
    T.orders++;
    for (const c of (Array.isArray(o.checks) ? o.checks : [])) {
      if (!c) continue;
      if (c.voided || c.deleted) { T.void_checks++; continue; }
      T.checks++; T.check_net += C(c.amount);
      for (const sc of (Array.isArray(c.appliedServiceCharges) ? c.appliedServiceCharges : [])) T.service += C(sc && (sc.chargeAmount != null ? sc.chargeAmount : sc.amount));
      for (const s of (Array.isArray(c.selections) ? c.selections : [])) {
        if (!s) continue;
        if (isGift(s)) { if (!s.voided) T.gift += giftOf(s); continue; }
        if (s.voided) { addItem(s, true); continue; }
        addItem(s, false);
        const nm = nameOf(s);
        addMods(s.modifiers, { g: nm.k === 'i' ? guidOf(s) : null, n: nm.n }, '', 1);
      }
    }
  }
  const by = (a, b) => b.q - a.q || (a.n < b.n ? -1 : a.n > b.n ? 1 : 0) || a.u - b.u;
  return { totals: T, items: [...items.values()].sort(by), mods: [...mods.values()].sort(by) };
}
export function pmixDbRow(restaurantGuid, iso, day, ver = PMIX_VER) {
  return { restaurant_guid: String(restaurantGuid).toLowerCase(), business_date: iso, items: day.items, mods: day.mods, totals: day.totals, hw_version: ver, synced_at: new Date().toISOString() };
}
