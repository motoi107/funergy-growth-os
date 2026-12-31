// File names for posted originals (Moto 2026-10-12): 日付_業者名_invoice番号.ext, e.g. 2026-10-07_Marujuu-Produce_12345.pdf.
// Only checked values are used: the date the posting used, the vendor name from the vendor master, the invoice number
// as printed (corrected by a person if needed).
import { validYmd } from './dates.mjs';

const MAX_TOTAL = 120;

// Characters Drive and common desktop sync tools reject or treat specially.
export function safePart(text, max = 40) {
  let s = String(text ?? '').normalize('NFKC');
  s = s.replace(/[\u0000-\u001f\u007f-\u009f]/g, '');
  s = s.replace(/[\\/:*?"<>|#%{}~&]/g, '-');
  s = s.replace(/[\s_]+/g, '-');          // "_" separates fields
  s = s.replace(/-+/g, '-').replace(/^[-.]+|[-.]+$/g, '');
  if (s.length > max) s = s.slice(0, max).replace(/[-.]+$/, '');
  return s;
}

// Invoice numbers keep leading zeros and letters; unsafe characters become "-".
export function safeNumber(no) {
  const s = String(no ?? '').normalize('NFKC').trim();
  if (!s) return '';
  return safePart(s, 32);
}

export function extensionFor(originalName, mimeType) {
  const m = /\.([A-Za-z0-9]{1,5})$/.exec(String(originalName ?? ''));
  const byMime = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/heic': 'heic', 'image/heif': 'heif' }[String(mimeType ?? '').toLowerCase()];
  if (m) {
    const e = m[1].toLowerCase();
    // Keep the original extension unless it contradicts the actual content type.
    const family = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', pdf: 'application/pdf', heic: 'image/heic', heif: 'image/heif' }[e];
    if (!byMime || !family || family === String(mimeType).toLowerCase()) return e;
  }
  return byMime || 'bin';
}

// The name a posted original gets: date, vendor, number. A credit memo's number starts with "CM-" (it is not a purchase
// invoice) unless the printed number already starts with CM; with no printed number the app's internal number is used
// ("INT-…"). version > 1: the file was overwritten in Drive with new content and the new version was posted ("_v2").
// part: one page of an invoice of several originals (Moto 2026-10-14・UI案50 5): "_p1", "_p2" … after the number.
export function postedName({ invoiceDate, vendor, docType = 'invoice', invoiceNo, internalNo, ext, version, part }) {
  const v = safePart(vendor, 40), num = safeNumber(invoiceNo), internal = safePart(internalNo, 16);
  if (!v || !validYmd(invoiceDate) || !ext || (!num && !internal)) return null;
  let id = num || 'INT-' + internal;
  if (docType === 'credit_memo' && !/^CM[-0-9]/i.test(id)) id = 'CM-' + id;
  let base = `${invoiceDate}_${v}_${id}`;
  if (Number(part) >= 1) base += '_p' + Math.floor(Number(part));
  if (Number(version) > 1) base += '_v' + Math.floor(Number(version));
  const extPart = '.' + String(ext).toLowerCase().replace(/[^a-z0-9]/g, '');
  if (extPart === '.') return null;
  if (base.length + extPart.length > MAX_TOTAL) base = base.slice(0, MAX_TOTAL - extPart.length);
  return base + extPart;
}

// Moto 2026-12-08 (UI案114 1)「不明の場合は何が不明かわかるファイル名」: while an original waits for a person, its name says what
// is not known or must be checked first. Short words, most important first (store, vendor, date, amount, number, then the rest).
// Reasons for reference (products, unit prices) and, with mode.complete_known, a vendor in review mode and a ship-to that does not
// match never hold an invoice: they are not named. A reason not listed here is named 確認 (never left out silently).
export const EXCEPTION_LABELS = [
  ['store_mismatch', '店舗違い'], ['multi_store', '複数店舗'], ['ship_to_unrecognized', '宛先不明'], ['store_assigned', '店舗確認'], ['mode_review_store', '店舗確認'],
  ['vendor_unknown', '業者不明'], ['vendor_kind_unset', '食材区分不明'], ['mode_review_vendor', '業者確認'],
  ['date_missing', '日付不明'], ['date_unreadable', '日付不明'], ['date_disagree', '日付不一致'], ['delivery_date_invalid', '納品日不明'], ['closed_month', '締め済み月'],
  ['total_missing', '合計不明'], ['total_mismatch', '合計不一致'], ['line_amount_missing', '明細金額不明'], ['line_value_missing', '明細金額不明'], ['no_lines', '明細なし'],
  ['currency', '通貨不明'], ['invoice_no_missing', '番号不明'],
  ['ftm_amount_differs', '申告額と違う'],
  ['duplicate_certain', '重複'], ['same_number_different', '番号重複'], ['duplicate_candidate', '重複の疑い'], ['app_duplicate_candidate', '重複の疑い'], ['original_replaced', '差し替え'],
  ['doc_type_unknown', '種類不明'], ['receipt_route', 'レシート'], ['statement', 'Statement'], ['credit_memo', 'クレジットメモ'], ['packing_list', '納品書'],
  ['multiple_documents', '複数書類'], ['missing_pages', 'ページ不足'], ['unreadable', '読めない'], ['ai_failed', '読取失敗'], ['ai_truncated', '読取途中'],
];
const LABEL_OF = new Map(EXCEPTION_LABELS);
const LABEL_RANK = new Map(EXCEPTION_LABELS.map(([c], i) => [c, i]));

// The words for an original's reasons, in order and once each. ok: codes that do not hold it (they are not named).
export function exceptionLabels(reasons, ok = []) {
  const skip = new Set(ok), seen = new Set(), out = [];
  const codes = [...new Set((reasons || []).map(r => (r && typeof r === 'object' ? r.code : r)).filter(c => typeof c === 'string' && c && !skip.has(c)))];
  codes.sort((a, b) => (LABEL_RANK.has(a) ? LABEL_RANK.get(a) : 999) - (LABEL_RANK.has(b) ? LABEL_RANK.get(b) : 999));
  for (const c of codes) { const w = LABEL_OF.get(c) || '確認'; if (!seen.has(w)) { seen.add(w); out.push(w); } }
  return out;
}

// 要確認_<words>_<date>_<vendor>_<number>.ext: what is known as it is, what is not as 不明. Three words at most (then 他N).
// The vendor is the master's name, else the name printed on the original; the number is the one printed.
export function exceptionName({ labels, invoiceDate, vendor, invoiceNo, ext }) {
  const words = (labels || []).map(w => safePart(w, 12)).filter(Boolean);
  const extPart = '.' + String(ext || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!words.length || extPart === '.') return null;
  const what = words.slice(0, 3).join('・') + (words.length > 3 ? '・他' + (words.length - 3) : '');
  const v = safePart(vendor, 40), num = safeNumber(invoiceNo);
  let base = ['要確認', what, validYmd(invoiceDate) ? invoiceDate : '不明', v || '不明', num || '不明'].join('_');
  if (base.length + extPart.length > MAX_TOTAL) base = base.slice(0, MAX_TOTAL - extPart.length);
  return base + extPart;
}

// QuickBooks へ全件（Moto 2026-12-24）: an original goes to QuickBooks before a person looked at it, so its attachment is named with what
// was read: 日付_業者名_番号 without what is not known (never a guess, never 要確認_…). Nothing known: the name it was put in Drive with.
// A receipt without a number says レシート; correction: the same Drive original went before with other content (訂正_, as the app's receipts).
export function forwardName({ invoiceDate, vendor, invoiceNo, docType, originalName, mimeType, correction }) {
  const ext = String(extensionFor(originalName, mimeType)).toLowerCase().replace(/[^a-z0-9]/g, '') || 'bin';
  const v = safePart(vendor, 40), num = safeNumber(invoiceNo), day = validYmd(invoiceDate) ? invoiceDate : '';
  let base;
  if (day || v) base = [day, v, num || (docType === 'receipt' ? 'レシート' : '')].filter(Boolean).join('_');
  else base = safePart(String(originalName ?? '').replace(/\.[A-Za-z0-9]{1,5}$/, '').replace(/^要確認_/, ''), 80) || (num ? safeNumber(num) : 'original');
  if (correction) base = '訂正_' + base;
  if (base.length + ext.length + 1 > MAX_TOTAL) base = base.slice(0, MAX_TOTAL - ext.length - 1);
  return base + '.' + ext;
}

// Receipts (Moto 2026-12-26「ファイル名を今までと同じ 担当者、日付、該当店舗、内容の順に…統一されてる事が重要」): one an employee sent through FTM is named
// as the app has always named its receipts: 担当者_日付_店舗_内容_金額.ext (Taro_Test_2026-12-23_Kaimuki_備品・消耗品_12.34.jpg). The date is the day it was
// registered (Hawaii), as in the app. The amount is left out while it is not known; nothing is guessed.
const appPart = (v, max = 60) => cutText(String(v ?? '').normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim()
  .replace(/[\/\\:*?"<>|]+/g, '_').replace(/\s+/g, '_').replace(/_{2,}/g, '_'), max);   // the app's safeFileName, with a limit
const cutText = (s, max) => Array.from(s).slice(0, max).join('').replace(/[._、。，．,・\s-]+$/, '');
// 内容: the app's own words for the categories FTM has too; for the others what the person wrote (what stands in 【】 first), short.
const RECEIPT_CONTENT = { food: '仕入れ・仕込み', supply: '備品・消耗品', repair: '修繕・設備' };
export function receiptContent({ category, purpose } = {}) {
  if (Object.hasOwn(RECEIPT_CONTENT, String(category))) return RECEIPT_CONTENT[category];
  const text = String(purpose ?? '').trim(), head = /^【([^】]+)】/.exec(text);
  return appPart(head ? head[1] : text.replace(/[【】]/g, ''), 20) || (category === 'mixed' ? '複数費目' : 'その他');
}
// What the database gives for one (invoice_receipt_parts) as receiptName takes it.
export const receiptFields = r => ({ person: r.person, date: r.date, store: r.store, category: r.category, purpose: r.purpose, amountCents: r.amount_cents });
export function receiptName({ person, date, store, category, purpose, amountCents, ext, part, version, correction }) {
  const e = String(ext || '').toLowerCase().replace(/[^a-z0-9]/g, ''), s = appPart(store, 24), n = Number(amountCents);
  if (!e || !s || !validYmd(date)) return null;
  let base = [appPart(person, 40) || '未割当', date, s, receiptContent({ category, purpose }),
    amountCents != null && Number.isFinite(n) && n > 0 ? (n / 100).toFixed(2) : ''].filter(Boolean).join('_');
  if (Number(part) > 0) base += '_p' + Math.floor(Number(part));
  if (Number(version) >= 2) base += '_v' + Math.floor(Number(version));
  return (correction ? '訂正_' : '') + base + '.' + e;
}

// Avoids a name clash in the destination folder without overwriting anything.
export function uniqueName(name, taken) {
  const set = new Set(taken || []);
  if (!set.has(name)) return name;
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : '';
  for (let i = 2; i < 1000; i++) { const n = `${stem}_${i}${ext}`; if (!set.has(n)) return n; }
  throw new Error('name_space_exhausted');
}

export function monthFolders(invoiceDate) {
  if (!validYmd(invoiceDate)) return null;
  return { year: invoiceDate.slice(0, 4), month: invoiceDate.slice(5, 7) };
}
export const FOLDER = { upload: '00_Upload', unreconciled: '未照合', reconciled: '照合済み' };

// Moto 2026-10-14 (UI案50 1A・4A): a reconciled original goes to {store folder}/照合済み/YYYY-MM, the month of its invoice date.
export function reconciledFolders(invoiceDate) {
  if (!validYmd(invoiceDate)) return null;
  return { root: FOLDER.reconciled, month: invoiceDate.slice(0, 7) };
}
