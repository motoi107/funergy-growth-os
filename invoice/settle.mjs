// 確認なしの反映（Moto 2026-12-26 02:31 HST「確認作業自体を無くしてください」「アップロードされたフォルダを正として反映」・UI案125）.
// What a person used to decide on the 要確認 screen is decided here by rule, from the reading of the original (raw), what the vendor's
// invoices are usually like and the invoices with the same number. Nothing here talks to the database or Drive: planFor() returns what to
// do (post / duplicate / exclude) and every value it chose with the reason, and invoice_auto_decide records and applies it.
// The rules were tried on the invoices people had decided before (how: docs/INVOICE_NO_REVIEW_JA.md).
import { aliasKey } from './dedupe.mjs';
import { validYmd } from './dates.mjs';

export const SETTLE_VERSION = 1;
const near = (a, b, tol = 1) => a !== null && b !== null && Math.abs(a - b) <= tol;

// A printed amount in cents. "708 48" is 708.48 (the cents column stands apart from the dollars on some forms); a leading * or # is
// print filler. point: the cents were printed apart from the dollars, so the amount is not a number that lost its decimal point.
export function money(text) {
  if (text === null || text === undefined) return null;
  let s = String(text).normalize('NFKC').replace(/^sales\s*tax\s*/i, '').replace(/^[\s$*#]+|[\s*#]+$/g, '').replace(/\s+T$/, '').trim();
  if (!s) return null;
  const neg = /^\(.*\)$|^-|-$/.test(s);
  s = s.replace(/[()\-]/g, '').replace(/^[\s$]+/, '').trim();
  const out = (whole, part, point) => ({ cents: (neg ? -1 : 1) * Number((whole.replace(/,/g, '') || '0') + part.padEnd(2, '0')), point });
  let m = /^([\d,]+) (\d\d)$/.exec(s); if (m) return out(m[1], m[2], true);
  m = /^([\d,]*)\.\s?(\d{1,2})$/.exec(s); if (m) return out(m[1], m[2], true);
  m = /^[\d,]+$/.exec(s); if (m) return out(s, '00', false);
  return null;
}
const plain = t => { const m = /^\$?\s*(\d[\d,]*\.?\d*|\.\d+)/.exec(String(t ?? '').trim()); return m ? Number(m[1].replace(/,/g, '')) : null; };

const linesHold = ext => (ext.lines || []).length > 0 && ext.lines.every(l => {
  const a = money(l.amount), q = plain(l.qty), p = plain(l.unit_price);
  return !!a && a.point && q !== null && p !== null && Math.abs(q * p * 100 - a.cents) <= 1;
});

// The sum of the lines when every line has an amount (printed, or quantity × price); a second one when some lines lost the point.
const lineAmounts = ext => (ext.lines || []).map(l => {
  const a = money(l.amount); if (a) return a;
  const q = plain(l.qty), p = plain(l.unit_price);
  return q !== null && p !== null ? { cents: Math.round(q * p * 100), point: true } : null;
});
function lineSums(ext) {
  const ls = lineAmounts(ext);
  if (!ls.length || !ls.every(Boolean)) return [];
  const all = ls.reduce((a, l) => a + l.cents, 0);
  const fixed = ls.reduce((a, l) => a + (l.point || l.cents < 10000 ? l.cents : Math.round(l.cents / 100)), 0);
  return [...new Set([all, fixed])].filter(v => v > 0);
}

// The invoice total. hist: { n, max } of the vendor's posted invoices (cents). The printed total stands unless the original itself says it
// was misread: the point was lost, the "$" was read as a digit, or one digit differs from lines + tax. Without a printed total the lines
// are added up. Returns { cents, how }: how = printed | point | first_digit | digit | sum | part | none.
const BREAKDOWN = /food|tax|total/i;   // FOOD / NON-FOOD / Sales Tax: parts of the same total, not charges on top of it
export function settleTotal(ext, hist) {
  const read = money(ext.total), T = read ? read.cents : null, sub = money(ext.subtotal);
  const taxRead = /%/.test(ext.tax || '') ? null : money(ext.tax);
  const tax = taxRead ? [taxRead.point ? taxRead.cents : taxRead.cents / 100] : [];
  const fixed = (money(ext.shipping)?.cents ?? 0) - Math.abs(money(ext.discount_total)?.cents ?? 0);
  const charges = (ext.other_charges || []).filter(o => !BREAKDOWN.test(o.label || '')).reduce((a, o) => a + (money(o.amount)?.cents ?? 0), 0) + fixed;
  const lines = lineSums(ext);
  const bases = [...lines, ...(sub ? [sub.cents, ...(!sub.point && sub.cents >= 100000 ? [Math.round(sub.cents / 100)] : [])] : [])].filter(v => v > 0);
  // Hawaii: the general excise tax is 0.5 % for resale, 4.712 % otherwise.
  const loose = [], strict = [];
  for (const e of new Set([charges, fixed, 0])) for (const b of bases) {
    for (const t of [...tax, 0]) loose.push(b + t + e);
    loose.push(Math.round(b * 1.005) + e, Math.round(b * 1.04712) + e);
    for (const t of tax) strict.push(b + t + e);
    strict.push(Math.round(b * 1.005) + e);
  }
  const fits = v => loose.some(x => near(v, x, 2)), exact = v => strict.some(x => near(v, x, 1));
  const dollar = /\$/.test(ext.total || ''), known = !!hist && hist.n >= 3;
  const limit = known ? Math.max(hist.max * (dollar ? 4 : 1.25), hist.max + 20000) : 500000, big = v => v > limit;
  if (T !== null && T < 0) return { cents: T, how: 'printed' };
  if (T !== null && T > 0) {
    // "$5400" for 54.00: no point anywhere on the form and far beyond what this vendor ever billed.
    if (!read.point && T >= 100000 && hist && hist.n && T > hist.max * 20 && !(sub && sub.point) && !(tax.length && taxRead.point && tax[0] > T * 0.02)) return { cents: T / 100, how: 'point' };
    if (!read.point && T >= 100000 && !fits(T) && (fits(T / 100) || big(T))) return { cents: T / 100, how: 'point' };
    if (fits(T)) return { cents: T, how: 'printed' };
    const s = String(T), cut = s.length >= 4 ? Number(s.slice(1)) : 0, L = lines[0] ?? null;
    if (cut > 0 && (exact(cut) || (!dollar && ((big(T) && !big(cut)) || (L && Math.abs(cut - L) <= cut * 0.15 && Math.abs(T - L) > T * 0.3))))) return { cents: cut, how: 'first_digit' };
    // One digit read differently from lines + tax: the lines are believed only when quantity × price gives every amount (otherwise it is a line
    // that was misread, and the printed total stands).
    if (linesHold(ext)) for (let i = 0; i < s.length - 3; i++) for (let k = 0; k < 10; k++) if (String(k) !== s[i] && (i || k)) {
      const v = Number(s.slice(0, i) + k + s.slice(i + 1)); if (exact(v)) return { cents: v, how: 'digit' };
    }
    if (big(T) && known) { const v = loose.find(x => !big(x)); return v ? { cents: v, how: 'sum' } : { cents: null, how: 'none' }; }
    return { cents: T, how: 'printed' };
  }
  const base = lines[0] ?? (sub && sub.cents > 0 ? sub.cents : null);
  if (base !== null) { const v = base + (tax[0] ?? 0) + charges; if (v > 0 && !big(v)) return { cents: v, how: 'sum' }; }
  // Some lines cannot be read either: the ones that can (at least half), rather than nothing.
  const ls = lineAmounts(ext), can = ls.filter(l => l && l.cents > 0);
  if (can.length && can.length * 2 >= ls.length) { const v = can.reduce((a, l) => a + (l.point || l.cents < 10000 ? l.cents : Math.round(l.cents / 100)), 0); if (!big(v)) return { cents: v, how: 'part' }; }
  return { cents: null, how: 'none' };
}

// ------------------------------------------------------------------ vendor
const nameKey = t => aliasKey(t)?.replace(/[’'`.,&()/\-]/g, ' ').replace(/\b(the|co|ltd|inc|llc|corp|company|usa|of|and)\b/g, ' ').replace(/\s+/g, ' ').trim() || '';
function distance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) { const cur = [i]; for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; }
  return prev[b.length];
}
// A printed name that is a registered vendor's with letters lost or misread ("RTH HARBOR TRADING" is NORTH HARBOR TRADING). Only when one
// vendor is clearly the nearest. byNumber: the only vendor whose invoice numbers look like this one, used when the name says nothing.
export function settleVendor(printed, vendors, byNumber = null, uses = null) {
  const act = (vendors || []).filter(v => !v.merged_into), p = nameKey(printed), pj = p.replace(/ /g, '');
  const score = v => Math.max(0, ...[v.display_name, ...(v.aliases || [])].map(n => {
    const k = nameKey(n), kj = k.replace(/ /g, ''); if (!kj || !pj) return 0;
    if (kj === pj) return 1;
    const short = Math.min(kj.length, pj.length), long = Math.max(kj.length, pj.length);
    // Whole words of the shorter name at the start or the end of the longer one ("Sunny" / "Sunny Farm").
    if (short >= 4 && (` ${p} `.includes(` ${k} `) || ` ${k} `.includes(` ${p} `))) return 0.9;
    if (short >= 8 && (pj.endsWith(kj) || kj.endsWith(pj) || pj.startsWith(kj) || kj.startsWith(pj))) return 0.85;
    return short >= 6 ? 1 - distance(kj, pj) / long : 0;
  }));
  const rank = pj ? act.map(v => ({ v, s: score(v) })).filter(x => x.s >= 0.7).sort((a, b) => b.s - a.s) : [];
  // Two vendors with the same name in the master: the one the invoices were posted with.
  const top = rank.filter(x => rank[0].s - x.s < 0.05).sort((a, b) => (uses?.[b.v.vendor_key] || 0) - (uses?.[a.v.vendor_key] || 0));
  if (top.length === 1 || (top.length && (uses?.[top[0].v.vendor_key] || 0) > (uses?.[top[1].v.vendor_key] || 0))) return { vendor: top[0].v, how: 'name' };
  const n = byNumber && act.find(v => v.vendor_key === byNumber);
  return n ? { vendor: n, how: 'number' } : { vendor: null, how: 'new' };
}

// Food or not for a vendor the master does not say (the lines a product decides are not touched by it): by its name.
export const guessKind = name => (/food|fish|produce|meat|poultry|seafood|noodle|bakery|rice|egg|sake|liquor|wine|beer|spirits|coffee|\btea\b|market|grocer|farm|dairy|beverage|import|trading|tofu|kitchen|水産|食|酒|青果|精肉/i.test(String(name || '')) ? 'food' : 'nonfood');

// ------------------------------------------------------------------ number and pages
// Some forms print a long number over the barcode: the invoice number and the order number run together ("3001234" + "5550678"). len: how
// long this vendor's posted invoice numbers usually are.
export function settleNumber(norm, len) {
  return norm && /^\d+$/.test(norm) && len >= 5 && len <= 9 && norm.length >= len * 2 - 1 && norm.length <= len * 2 ? norm.slice(0, len) : norm;
}
export const pageOf = marked => { const m = /(\d+)/.exec(String((marked || [])[0] ?? '')); return m ? Number(m[1]) : null; };

// ------------------------------------------------------------------ dates
const DAY = 86400000;
const days = (a, b) => Math.round((Date.parse(a) - Date.parse(b)) / DAY);
// up: the Hawaii day the original was put in Drive. A date far from it whose month and day are near it in another year had its year
// misread; any other impossible one gives way to the upload day. closed: the last closed month (YYYY-MM); it is never added to.
export function settleDate(date, up, closed) {
  const ok = d => { const n = days(d, up); return n <= 14 && n >= -120 && !(closed && d.slice(0, 7) <= closed); };
  if (date && validYmd(date)) {
    if (ok(date)) return { date, how: 'printed' };
    for (const y of [0, -1, 1]) { const d = `${Number(up.slice(0, 4)) + y}${date.slice(4)}`; if (d !== date && validYmd(d) && Math.abs(days(d, up)) <= 45 && ok(d)) return { date: d, how: 'year' }; }
  }
  return { date: up, how: date ? 'upload' : 'missing' };
}

// ------------------------------------------------------------------ the decision
export const EXCLUDE = {   // why an original is not counted (ja, en)
  unreadable: ['読み取れない', 'Not legible'],
  statement: ['Statement（請求の一覧・仕入ではない）', 'Statement (not a purchase)'],
  receipt: ['レシート（会社カード・立替の流れで処理）', 'Receipt (handled with card and reimbursement receipts)'],
  credit_memo: ['Credit memo（返金の書類）', 'Credit memo'],
  not_invoice: ['Invoice ではない書類', 'Not an invoice'],
  currency: ['USD 以外の通貨', 'Not in USD'],
  no_amount: ['金額が読めない', 'No legible amount'],
  app: ['アプリで登録済み', 'Already registered in the app'],
  replaced: ['差し替える前の版', 'An earlier version of the file'],
};
export const DUPLICATE = {   // why one of two is not counted (ja, en)
  same: ['同じ番号・同じ金額の invoice を反映済み', 'The same number and amount is already posted'],
  page: ['同じ invoice の別のページ', 'Another page of the same invoice'],
  reading: ['同じ番号の invoice を反映済み（読み取りの差）', 'The same number is already posted (read differently)'],
  other_store: ['同じ invoice をほかの店舗で反映済み', 'The same invoice is already posted for another store'],
  day: ['同じ業者・同じ日・同じ金額の invoice を反映済み', 'The same vendor, day and amount is already posted'],
};
const CLOSE_DAYS = 31;
const sameAmount = (a, b) => Math.abs(a - b) <= Math.max(2, Math.round(Math.max(Math.abs(a), Math.abs(b)) * 0.02));
function oneDigit(a, b) {
  const x = String(a), y = String(b);
  if (x.length === y.length) return [...x].filter((c, i) => c !== y[i]).length === 1;
  return x.length + 1 === y.length ? y.endsWith(x) : y.length + 1 === x.length ? x.endsWith(y) : false;
}

// What the document is before the other invoices are looked at: the vendor and the dates.
//   x = { doc, raw, up, source }: the stored document, its reading (raw.documents[doc_index], with a person's corrections put in),
//   the Hawaii day of the upload and where it came from ('drive' | 'ftm').
export function identify(x, vendors, closed = null, uses = null, lens = null) {
  const d = x.doc, notes = [];
  let vendor = null, add = null;
  if (d.vendor_key) vendor = (vendors || []).find(v => v.vendor_key === d.vendor_key) || { vendor_key: d.vendor_key, display_name: d.vendor_name };
  else {
    const v = settleVendor(x.raw && x.raw.vendor_name, vendors, x.by_number || null, uses);
    if (v.vendor) { vendor = v.vendor; notes.push({ code: 'vendor', how: v.how, from: d.vendor_raw || null, to: v.vendor.display_name }); }
    else {
      const name = String(d.vendor_raw || '').replace(/\s+/g, ' ').trim().slice(0, 200) || '業者名なし';
      add = { display_name: name, food_kind: d.food_kind || guessKind(name) };
      notes.push({ code: 'vendor', how: 'new', from: d.vendor_raw || null, to: name });
    }
  }
  const no = settleNumber(d.invoice_no_norm || null, vendor && lens ? lens[vendor.vendor_key] : null);
  if (no !== (d.invoice_no_norm || null)) notes.push({ code: 'number', how: 'barcode', from: d.invoice_no_norm, to: no });
  const dl = d.delivery_date ? settleDate(d.delivery_date, x.up, closed) : null;
  const inv = settleDate(d.invoice_date || (dl && dl.how !== 'upload' ? dl.date : null), x.up, closed);
  const delivery = dl && dl.how !== 'upload' ? dl.date : null;
  if (inv.date !== d.invoice_date) notes.push({ code: 'invoice_date', how: inv.how, from: d.invoice_date || null, to: inv.date });
  if (delivery !== (d.delivery_date || null)) notes.push({ code: 'delivery_date', how: dl.how, from: d.delivery_date || null, to: delivery });
  const food_kind = d.food_kind || (vendor && vendor.food_kind) || (add ? add.food_kind : guessKind(vendor.display_name));
  return { vendor, add, food_kind, invoice_no_norm: no, invoice_date: inv.date, delivery_date: delivery, effective_date: delivery || inv.date, effective_basis: delivery ? 'delivery' : 'invoice', notes };
}

//   scope = { hist: { n, max }, same: [posted invoices of this vendor with this number], day: [posted ones of this vendor, store and
//   invoice date], near: [posted ones of this vendor and store within two days whose number is as long] }; each { id, store_id, total_cents,
//   lines_cents, invoice_date, invoice_no_norm, packing, estimated, page, created_at, parts }.
// Two pages of one invoice. first: page 1 has no total, only lines; total: the total read on the last page. A total
// below the lines of page 1 had a digit misread: the nearest one that fits.
// own: the lines of the last page itself; when they make up its total, it is a whole invoice and its total was read right.
export function pagesTotal(total, first, own) {
  const lines = first + own;
  if (own >= total * 0.9 || total >= lines * 0.97) return { cents: total, how: 'printed' };
  const s = String(total); let best = null;
  for (let i = 0; i < Math.min(2, s.length); i++) for (let k = i ? 0 : 1; k < 10; k++) { const v = Number(s.slice(0, i) + k + s.slice(i + 1)); if (v !== total && Math.abs(v - lines) <= lines * 0.08 && (!best || Math.abs(v - lines) < Math.abs(best - lines))) best = v; }
  return best ? { cents: best, how: 'pages' } : { cents: total, how: 'printed' };
}
export function planFor(x, who, scope) {
  const d = x.doc, raw = x.raw, notes = [...who.notes];
  const out = (action, more) => ({ v: SETTLE_VERSION, action, notes, ...more });
  if (x.stale) return out('exclude', { why: 'replaced' });
  if (!raw) return out('exclude', { why: 'unreadable' });
  const packing = (d.reasons || []).some(r => r.code === 'packing_list');
  if (d.doc_type === 'statement') return out('exclude', { why: 'statement' });
  if (d.doc_type === 'receipt' && x.source !== 'ftm') return out('exclude', { why: 'receipt' });
  if (d.doc_type === 'credit_memo') return out('exclude', { why: 'credit_memo' });
  // A work order or a delivery slip of a vendor in the master, with its own number and a printed total, is that vendor's bill.
  const bill = d.doc_type === 'other' && who.vendor && d.invoice_no_norm && (raw.lines || []).length && (money(raw.total)?.cents ?? 0) > 0;
  if (d.doc_type !== 'invoice' && d.doc_type !== 'receipt' && !bill) return out('exclude', { why: 'not_invoice' });
  if (d.currency && d.currency !== 'USD' && !/^(US|USA|USDOLLARS?|DOLLARS?)$/.test(d.currency)) return out('exclude', { why: 'currency' });

  if ((d.reasons || []).some(r => r.code === 'app_duplicate_candidate')) return out('exclude', { why: 'app' });
  // An invoice a person put together from several originals has the total they saw.
  const t = x.parts && d.total_cents ? { cents: d.total_cents, how: 'printed' } : settleTotal(raw, scope.hist);
  const no = who.invoice_no_norm, page = pageOf(raw.pages_marked);
  // The other page of the same invoice when one digit of the number was misread on one of them: same vendor, store and day, page 1 without a
  // total and a later page with one.
  const other = s => s.id !== d.id && no && s.invoice_no_norm && oneDigit(s.invoice_no_norm, no) && (t.how === 'sum' || t.how === 'part' || t.cents === null ? page === 1 && s.page > 1 && !s.estimated : page > 1 && s.page === 1 && s.estimated);
  const same = (scope.same || []).filter(s => s.id !== d.id), pair = same.length ? [] : (scope.near || []).filter(other);
  if (pair.length === 1) same.push(pair[0]);
  const here = same.filter(s => s.store_id === d.store_id);
  if (t.cents === null) return here.length ? out('duplicate', { of: here[0].id, why: 'page' }) : out('exclude', { why: 'no_amount' });
  const guess = t.how === 'sum' || t.how === 'part', gap = s => (s.invoice_date ? Math.abs(days(s.invoice_date, who.invoice_date)) : 0);
  const replace = [];
  let cents = t.cents, how = t.how, estimated = guess;
  for (const s of same) {
    const eq = sameAmount(s.total_cents, t.cents), mine = s.store_id === d.store_id, newer = String(x.doc.created_at) > String(s.created_at);
    if (!mine) {
      // The same paper in two stores' folders: the folder it was put in last is the store.
      if (eq && gap(s) <= CLOSE_DAYS) { if (newer && !s.parts) replace.push({ id: s.id, why: 'moved' }); else return out('duplicate', { of: s.id, why: 'other_store' }); }
      continue;
    }
    if (s.estimated && !guess && !s.parts) {   // its first page, counted from the lines until now
      const p = pagesTotal(t.cents, s.total_cents, lineSums(raw)[0] ?? 0); cents = p.cents; if (p.how === 'pages') how = 'pages';
      replace.push({ id: s.id, why: 'page' }); continue;
    }
    if (guess && !s.estimated && !s.parts) {   // page 1 came after the last page: its lines show whether that total was read right
      const p = pagesTotal(s.total_cents, t.cents, Number(s.lines_cents) || 0);
      if (p.how === 'pages') { cents = p.cents; how = 'pages'; estimated = false; replace.push({ id: s.id, why: 'page' }); continue; }
      return out('duplicate', { of: s.id, why: 'page' });
    }
    if (eq) return out('duplicate', { of: s.id, why: 'same' });
    if (gap(s) > CLOSE_DAYS) continue;                                                              // a number misread as another invoice's
    if (oneDigit(s.total_cents, t.cents) || s.parts || !newer) return out('duplicate', { of: s.id, why: 'reading' });
    replace.push({ id: s.id, why: 'revised' });
  }
  if (!replace.length) {
    const twin = (scope.day || []).find(s => s.id !== d.id && s.store_id === d.store_id && s.total_cents === t.cents && (!no || !s.invoice_no_norm || packing || s.packing));
    if (twin) return out('duplicate', { of: twin.id, why: 'day' });
  }
  if (cents !== d.total_cents) notes.push({ code: 'total', how, from: d.total_cents ?? null, to: cents });
  return out('post', { total_cents: cents, how, estimated, replace });
}

// The reading with what a person corrected in it (invoice_docs.overrides): a value a person typed is never worked out again.
export function withCorrections(raw, doc) {
  const o = doc.overrides || {}; if (!raw || !Object.keys(o).length) return raw;
  const usd = c => (c === null || c === undefined ? null : (Number(c) / 100).toFixed(2)), r = { ...raw };
  for (const [k, f] of [['total_cents', 'total'], ['subtotal_cents', 'subtotal'], ['tax_cents', 'tax'], ['shipping_cents', 'shipping'], ['discount_cents', 'discount_total']]) if (k in o) r[f] = usd(doc[k]);
  return r;
}

// What invoice_auto_decide is given for a plan: the words of the history and, to post, the values.
export function decision(x, who, plan) {
  const text = plan.action === 'exclude' ? EXCLUDE[plan.why]?.[0] : plan.action === 'duplicate' ? DUPLICATE[plan.why]?.[0] : null;
  const header = plan.action !== 'post' ? null : { ...(who.vendor ? { vendor_key: who.vendor.vendor_key } : { vendor: who.add }), food_kind: who.food_kind, total_cents: plan.total_cents,
    invoice_no_norm: who.invoice_no_norm, invoice_date: who.invoice_date, delivery_date: who.delivery_date, effective_date: who.effective_date, effective_basis: who.effective_basis };
  return { doc_id: x.doc.id, version: x.doc.version, plan: { ...plan, ...(text ? { text } : {}) }, ...(header ? { header } : {}) };
}
