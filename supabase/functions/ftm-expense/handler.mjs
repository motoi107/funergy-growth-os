// ftm-expense: FTM's server sends Funergy＋ the receipts employees register in FTM (UI案114 段階 2, Moto 2026-12-08 の 2・7).
// Funergy＋ keeps the stores, the expense categories, Drive and QuickBooks; FTM only reads and sends (docs/FTM_EXPENSE_API_JA.md).
//  config       the stores, the categories and (with emp_id) whether that employee can send
//  receipt_put  one receipt: saved in the store's Drive folder (FTM Receipts) and read by the intake like an invoice. The same evidence
//               ID with the same content is the same receipt (a retry after no answer is safe); with other content it is refused.
//  status       where receipts stand (up to 送信済み: Moto 2026-12-08 の 6), and (段階 3) where reimbursements and gas claims stand
//  expense_approved  (段階 3, Moto 2026-12-08 の 3「承認は FTM だけ」) a reimbursement or a gas claim FTM's approver approved: checked by
//               Funergy＋'s rules, its originals saved in Drive (the Reimbursements folder, QuickBooks 対象外) and put in 経理's review
//  expense_withdraw  withdraws one before 経理 checks it
// Only FTM's server calls this (Authorization: Bearer <key>; only the key's SHA-256 is stored, invoice_settings 'ftm'). A browser never
// does: a request with an Origin is refused. The key is checked before anything else is read.
import { createDrive, googleAccessToken } from '../../../invoice/drive.mjs';
import { REASONS } from '../../../invoice/rules.mjs';
import { receiptName, receiptFields } from '../../../invoice/naming.mjs';

export const MAX_FILE_BYTES = 10 * 1048576;
const MAX_BODY_CHARS = 14500000;   // a 10 MB file in base64 and the rest
const EXT = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png' };
export const FOLDER_NAME = 'FTM Receipts';
const EV = /^EV-[A-Za-z0-9_-]{4,60}$/;
const RQ = /^[A-Za-z0-9_-]{4,64}$/;
export const MAX_FILES = 5;
const ERR = { bad_json: 400, bad_value: 400, unknown_op: 400, bad_file: 400, sha_mismatch: 400, too_large: 413, unauthorized: 401, origin: 403,
  evidence_conflict: 409, busy: 409, drive_file_conflict: 409, store_not_ready: 409, category_not_usable: 409, employee_not_active: 409,
  // 段階 3
  not_found: 404, version_conflict: 409, stale_version: 409, in_review: 409, already_checked: 409, closed: 409, reimburse_off: 409,
  reimburse_folder_not_ready: 409, not_allowed: 409, approver_not_allowed: 409, approval_incomplete: 409, amount_differs: 409, no_rate: 409,
  no_route: 409, not_live: 409, store_not_usable: 409, version_gap: 409,
  drive_unavailable: 503 };

export function postgrestDb({ fetch, url, key }) {
  const h = { apikey: key, authorization: 'Bearer ' + key, 'content-type': 'application/json' };
  return {
    async rpc(name, p) {
      if (!/^(invoice|wr_ftm)_[a-z_]+$/.test(name)) throw new Error('bad_rpc');
      const r = await fetch(`${url}/rest/v1/rpc/${name}`, { method: 'POST', headers: h, body: JSON.stringify({ p: p ?? {} }) });
      const t = await r.text();
      if (!r.ok) {
        let error; try { error = JSON.parse(t); } catch { /* not JSON */ }
        const e = new Error(String(error?.message || t).slice(0, 200)); e.code = error?.code; e.status = r.status; throw e;
      }
      return t ? JSON.parse(t) : null;
    },
  };
}

const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
export const sha256Hex = async bytes => hex(await crypto.subtle.digest('SHA-256', bytes));
function sameHex(a, b) {   // constant time over 64 hex characters
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== 64 || b.length !== 64) return false;
  let d = 0; for (let i = 0; i < 64; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
function looksLike(mime, b) {
  if (mime === 'application/pdf') return b.length > 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46;
  if (mime === 'image/jpeg') return b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  if (mime === 'image/png') return b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
  return false;
}
function fromBase64(s) {
  if (typeof s !== 'string' || !s.length || s.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(s)) return null;
  const bin = atob(s), out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
// An approval time (with its zone) as UTC to the second, the way the SQL keeps it; anything else as it came.
export const approvalAt = v => {
  if (typeof v !== 'string' || v.length > 40 || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/.test(v)) return v;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(Math.floor(t / 1000) * 1000).toISOString().replace('.000Z', 'Z') : v;
};
// A part of a Drive name (the legacy screen's safeFileName: no path or reserved characters).
export const safeName = v => String(v == null ? '' : v).replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80) || '_';
const safeErr = e => String((e && (e.code || e.message)) || e || 'error').replace(/(key|token|secret|bearer)[^\s]*/gi, '$1:***').slice(0, 200);
const hstDate = ms => new Date(ms - 10 * 3600000).toISOString().slice(0, 10);

export function createHandler(deps) {
  const env = deps.env;
  const fetch = deps.fetch || globalThis.fetch.bind(globalThis);
  const db = deps.db || postgrestDb({ fetch, url: env('SUPABASE_URL'), key: env('SUPABASE_SERVICE_ROLE_KEY') });
  const now = deps.now || (() => Date.now());
  // Drive: the same connection the intake uses (its own secrets when set, else the one drive-sync saved; service role only).
  async function driveToken() {
    let c = { clientId: env('GOOGLE_OAUTH_CLIENT_ID'), clientSecret: env('GOOGLE_OAUTH_CLIENT_SECRET'), refreshToken: env('GOOGLE_OAUTH_REFRESH_TOKEN') };
    if (!c.clientId || !c.clientSecret || !c.refreshToken) {
      let saved = null; try { saved = await db.rpc('invoice_drive_credentials', {}); } catch { saved = null; }
      c = saved ? { clientId: saved.client_id, clientSecret: saved.client_secret, refreshToken: saved.refresh_token } : {};
    }
    return googleAccessToken({ fetch, ...c });
  }
  const drive = deps.drive || createDrive({ fetch, getToken: driveToken });

  async function keyOk(req) {
    const auth = req.headers.get('authorization') || '';
    if (!auth.startsWith('Bearer ')) return false;
    const given = auth.slice(7);
    if (given.length < 32 || given.length > 512) return false;
    const stored = await db.rpc('invoice_ftm_key', {});
    if (!stored || stored.enabled !== true || !/^[0-9a-f]{64}$/.test(stored.sha256 || '')) return false;
    return sameHex(await sha256Hex(new TextEncoder().encode(given)), stored.sha256);
  }

  // Where a receipt stands for a reason that is not one of a document (Codex 2026-12-09 #272: the original is outside the store's folders).
  const STATE_REASONS = { outside_store_folders: ['原本が店舗のフォルダの外にあります（Funergy＋ で店舗のフォルダに戻すまで止まります）',
    'The original is outside the store folders (held until it is put back in them at Funergy＋)'] };
  const label = code => { const r = REASONS[code] || STATE_REASONS[code]; return { code, ja: r ? r[0] : code, en: r ? r[1] : code }; };
  async function status(ids) {
    const rows = await db.rpc('invoice_ftm_status', { evidence_ids: ids });
    return rows.map(r => (r.reasons ? { ...r, reasons: r.reasons.map(label) } : r));
  }

  // The store's FTM Receipts folder: remembered (and still there, in the store folder), found right in the store folder, or made there.
  // A remembered folder a person removed or moved is replaced, so the receipts do not keep failing (PR #271 review P3-3). The database
  // keeps one folder for the store and returns it (Codex 2026-12-09 #271): two receipts sent at the same time never save into two folders.
  async function folderFor(b) {
    if (b.folder_id) {
      const g = await drive.get(b.folder_id);
      if (g.status >= 500 || g.limited) { const e = new Error('drive_unavailable'); e.retry = true; throw e; }
      const f = g.file;
      if (f && !f.trashed && String(f.mimeType || '').includes('folder') && (f.parents || []).includes(b.root_folder_id)) return b.folder_id;
      // Moved out of the store folder or removed: replaced below. An original a stopped try left in it is found under its Drive ID (receiptPut).
    }
    const found = await drive.findFolders(b.root_folder_id, FOLDER_NAME);
    const id = found.length ? found[0].id : (await drive.createFolder(b.root_folder_id, FOLDER_NAME)).id;
    const r = await db.rpc('invoice_ftm_folder', { store_id: b.store_id, folder_id: id, parent_id: b.root_folder_id, name: FOLDER_NAME, created: !found.length,
      replaces: b.folder_id || null });
    if (!r || typeof r.folder_id !== 'string' || !r.folder_id) throw new Error('folder_not_recorded');
    return r.folder_id;
  }

  // The original under the ID recorded for the receipt: null when it was never made; refused when it is not this receipt's content or a
  // person put it in the bin (a person decides); Drive not answering is a retry.
  async function pinned(driveId, sha) {
    const g = await drive.get(driveId, { appProperties: true });
    if (g.status >= 500 || g.limited) { const e = new Error('drive_unavailable'); e.retry = true; throw e; }
    if (g.status === 404) return null;
    // Moved where this connection cannot see it: a person checks (never a second original).
    if (g.status === 403) throw new Error('drive_file_conflict');
    if (g.status !== 200 || !g.file) { const e = new Error('drive_unavailable'); e.retry = true; throw e; }
    if (g.file.trashed || !g.file.appProperties || g.file.appProperties.ftm_sha256 !== sha) throw new Error('drive_file_conflict');
    return g.file;
  }

  async function receiptPut(body) {
    const id = body.evidence_id, files = body.files;
    if (typeof id !== 'string' || !EV.test(id)) throw new Error('bad_value');
    if (typeof body.emp_id !== 'string' || !body.emp_id || body.emp_id.length > 64) throw new Error('bad_value');
    if (typeof body.store_id !== 'string' || !body.store_id || typeof body.category_id !== 'string' || !body.category_id) throw new Error('bad_value');
    if (body.purpose != null && (typeof body.purpose !== 'string' || body.purpose.length > 200)) throw new Error('bad_value');
    if (body.amount_cents != null && !(Number.isInteger(body.amount_cents) && body.amount_cents >= 0 && body.amount_cents <= 100000000)) throw new Error('bad_value');
    // One original per receipt: a receipt of several pages comes as one PDF.
    if (!Array.isArray(files) || files.length !== 1) throw new Error('bad_file');
    const file = files[0] || {};
    const mime = String(file.mime || '').toLowerCase();
    if (!EXT[mime] || typeof file.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(file.sha256)) throw new Error('bad_file');
    if (typeof file.base64 !== 'string' || file.base64.length > Math.ceil(MAX_FILE_BYTES / 3) * 4) throw new Error('too_large');
    const bytes = fromBase64(file.base64);
    if (!bytes || !bytes.length) throw new Error('bad_file');
    if (bytes.length > MAX_FILE_BYTES) throw new Error('too_large');
    if (!looksLike(mime, bytes)) throw new Error('bad_file');
    const sha = await sha256Hex(bytes);
    if (sha !== file.sha256) throw new Error('sha_mismatch');
    // What makes it the same receipt (the file's name is not part of it).
    const bodyHash = await sha256Hex(new TextEncoder().encode(JSON.stringify([id, body.emp_id, body.store_id, body.category_id,
      body.purpose || '', body.amount_cents ?? null, sha, mime])));
    const b = await db.rpc('invoice_ftm_receipt_begin', { evidence_id: id, emp_id: body.emp_id, store_id: body.store_id, category_id: body.category_id,
      purpose: body.purpose || null, amount_cents: body.amount_cents ?? null, file_name: typeof file.name === 'string' ? file.name.slice(0, 200) : null,
      mime_type: mime, size: bytes.length, sha256: sha, body_hash: bodyHash });
    if (b.state === 'received') return (await status([id]))[0];
    let saved, pin = b.drive_id || null;
    try {
      // Codex 2026-12-09 (#272): the original's Drive ID is made and recorded before it is uploaded. A try after a stop, after its lease
      // ran out or after a person moved the folder finds that one original wherever it is now, and never uploads a second.
      if (pin) saved = await pinned(pin, sha);
      if (!saved) {
        const folder = await folderFor(b);
        // (Before the ID was recorded, a retry looked for the file by its appProperties in the folder. No receipt was ever taken that way:
        // production had none when this changed on 2026-12-09, so every original has its ID recorded before it is uploaded.)
        if (!pin) pin = (await db.rpc('invoice_ftm_receipt_pin', { evidence_id: id, lease: b.lease, drive_id: await drive.generateId(), folder_id: folder })).drive_id;
        try {
          // 担当者_日付_店舗_内容 as the app names its receipts (Moto 2026-12-26); the amount is added once it is read (invoice-intake).
          const name = (b.receipt && receiptName({ ...receiptFields(b.receipt), ext: EXT[mime] })) || `FTM_${hstDate(now())}_${id}.${EXT[mime]}`;
          saved = await drive.upload({ id: pin, parentId: folder, name, mime, bytes,
            appProperties: { ftm_evidence: id, ftm_sha256: sha } });
        } catch (e) {
          // Made all the same (the answer was lost, or a try whose lease ran out made it first under the same ID): that one is used.
          saved = await pinned(pin, sha);
          if (!saved) throw e;
        }
      }
    } catch (e) {
      await db.rpc('invoice_ftm_receipt_fail', { evidence_id: id, lease: b.lease, error: safeErr(e) }).catch(() => null);
      if (e && e.message === 'drive_file_conflict') throw e;
      const x = new Error('drive_unavailable'); x.retry = true; throw x;
    }
    try {
      await db.rpc('invoice_ftm_receipt_done', { evidence_id: id, lease: b.lease, drive_file_id: saved.id, name: saved.name, mime_type: saved.mimeType || mime,
        size: saved.size != null ? Number(saved.size) : bytes.length, created_time: saved.createdTime || null, modified_time: saved.modifiedTime || null,
        md5: saved.md5Checksum || null, parents: saved.parents || [] });
    } catch (e) {
      // Saved in Drive but not recorded: the lease is let go so that the next try (same content) finds the file and records it.
      await db.rpc('invoice_ftm_receipt_fail', { evidence_id: id, lease: b.lease, error: 'record:' + safeErr(e) }).catch(() => null);
      throw e;
    }
    return (await status([id]))[0];
  }

  // ---------------------------------------------------------------- 段階 3：立替・ガソリン代（FTM で承認した版だけ・Moto 2026-12-08 の 3・4）
  // The originals go under the Reimbursements folder set in invoice_settings 'ftm_reimburse', as the earlier screen kept them
  // (<person>/<YYYY-MM>/<person>_<date>_<store>_<amount>_<FTM request ID>), marked qb=excluded. The intake never reads that folder.
  async function saveExpenseFiles(b, id, version, files) {
    const g = await drive.get(b.folder_id);
    if (g.status >= 500 || g.limited) { const e = new Error('drive_unavailable'); e.retry = true; throw e; }
    if (!g.file || g.file.trashed || !String(g.file.mimeType || '').includes('folder')) throw new Error('reimburse_folder_not_ready');
    const person = safeName(b.person);
    const amount = b.amount_cents != null ? (Number(b.amount_cents) / 100).toFixed(2) : null;
    const pins = b.pins && typeof b.pins === 'object' ? b.pins : {};
    let mf = null;
    const monthFolder = async () => {
      if (mf) return mf;
      const pf = (await drive.findFolders(b.folder_id, person))[0] || await drive.createFolder(b.folder_id, person);
      mf = (await drive.findFolders(pf.id, b.ym))[0] || await drive.createFolder(pf.id, b.ym);
      return mf;
    };
    const out = [];
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      // 2026-12-09 (before reimbursements were turned on; the same as receipts, Codex #272): each original's Drive ID is decided and
      // recorded before it is uploaded. A try after a stop, after its lease ran out, or after a person moved the folder finds that one
      // original by its ID and never uploads a second. Another version (after 経理 returned it) has its own originals, even with the
      // same photo (Codex #274 P2). (Before this, a retry looked in the month folder by appProperties; production had taken no
      // reimbursement then, so every original has its ID recorded before it is uploaded.)
      let pin = typeof pins[f.sha256] === 'string' ? pins[f.sha256] : null;
      let d = pin ? await pinned(pin, f.sha256) : null;
      if (!d) {
        const folder = await monthFolder();
        if (!pin) pin = (await db.rpc('wr_ftm_pin', { request_id: id, lease: b.lease, version, sha256: f.sha256, drive_id: await drive.generateId() })).drive_id;
        const name = [person, b.used_on, safeName(b.store_label), ...(amount ? [amount] : []), id].join('_') + (Number(version) > 1 ? '_v' + Number(version) : '')
          + (files.length > 1 ? '_' + (i + 1) : '') + '.' + EXT[f.mime];
        try {
          d = await drive.upload({ id: pin, parentId: folder.id, name, mime: f.mime, bytes: f.bytes,
            appProperties: { ftm_request: id, ftm_version: String(version), ftm_sha256: f.sha256, qb: 'excluded' } });
        } catch (e) {
          // Made all the same (the answer was lost, or a try whose lease ran out made it first under the same ID): that one is used.
          d = await pinned(pin, f.sha256);
          if (!d) throw e;
        }
      }
      out.push({ sha256: f.sha256, drive_file_id: d.id, name: d.name, mime: d.mimeType || f.mime, folder_id: (d.parents && d.parents[0]) || (mf && mf.id) || null });
    }
    return out;
  }

  async function expenseApproved(body) {
    const id = body.request_id;
    if (typeof id !== 'string' || !RQ.test(id)) throw new Error('bad_value');
    const files = [];
    if (body.files !== undefined) {
      if (!Array.isArray(body.files) || body.files.length > MAX_FILES) throw new Error('bad_file');
      let total = 0;
      for (const file of body.files) {
        const mime = String((file && file.mime) || '').toLowerCase();
        if (!EXT[mime] || typeof file.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(file.sha256)) throw new Error('bad_file');
        if (typeof file.base64 !== 'string' || file.base64.length > Math.ceil(MAX_FILE_BYTES / 3) * 4) throw new Error('too_large');
        const bytes = fromBase64(file.base64);
        if (!bytes || !bytes.length) throw new Error('bad_file');
        total += bytes.length;
        if (bytes.length > MAX_FILE_BYTES || total > MAX_FILE_BYTES) throw new Error('too_large');
        if (!looksLike(mime, bytes)) throw new Error('bad_file');
        const digest = await sha256Hex(bytes);
        if (digest !== file.sha256) throw new Error('sha_mismatch');
        files.push({ sha256: digest, mime, size: bytes.length, bytes });
      }
    }
    // What makes it the same version (the files' names are not part of it). One approver may come as approver_emp_id / approved_at.
    // An approval time is the moment to the second: 'Z', '+00:00' or milliseconds written another way is the same version (the SQL
    // keeps it the same way); a time this cannot read goes as it came (the SQL refuses it).
    const ap = body.approvals !== undefined ? body.approvals : [{ emp_id: body.approver_emp_id, at: body.approved_at }];
    const fields = { request_id: id, version: body.version, kind: body.kind, emp_id: body.emp_id, store_id: body.store_id, used_on: body.used_on,
      approvals: Array.isArray(ap) ? ap.map(a => ({ emp_id: a && a.emp_id, at: approvalAt(a && a.at) })) : ap,
      files: files.map(f => ({ sha256: f.sha256, mime: f.mime, size: f.size })) };
    for (const k of ['amount_cents', 'memo', 'category_id', 'vendor', 'purpose', 'one_way_miles', 'round_trip', 'mileage_purpose', 'origin', 'destination']) {
      if (body[k] !== undefined) fields[k] = body[k];
    }
    const bodyHash = await sha256Hex(new TextEncoder().encode(JSON.stringify(fields)));
    // Checked by Funergy＋'s rules first (nothing is kept when they refuse it); the same version again is the same answer.
    const b = await db.rpc('wr_ftm_begin', { ...fields, body_hash: bodyHash });
    if (!b || b.state !== 'save') return b;
    let saved;
    try {
      saved = files.length ? await saveExpenseFiles(b, id, body.version, files) : [];
    } catch (e) {
      await db.rpc('wr_ftm_fail', { request_id: id, lease: b.lease, error: safeErr(e) }).catch(() => null);
      if (e && (e.message === 'reimburse_folder_not_ready' || e.message === 'drive_file_conflict')) throw e;
      const x = new Error('drive_unavailable'); x.retry = true; throw x;
    }
    try {
      return await db.rpc('wr_ftm_done', { request_id: id, lease: b.lease, files: saved });
    } catch (e) {
      // Saved in Drive but not taken: the lease is let go, so the next try (same body) finds the files and takes it.
      // The refusal's own code (not PostgreSQL's P0001), so status can say what refused it (wr_ftm_state).
      await db.rpc('wr_ftm_fail', { request_id: id, lease: b.lease, error: 'record:' + (e && ERR[e.message] ? e.message : safeErr(e)) }).catch(() => null);
      throw e;
    }
  }

  const OPS = {
    config: async b => {
      const emp = typeof b.emp_id === 'string' ? b.emp_id : null;
      const out = await db.rpc('invoice_ftm_config', { emp_id: emp });
      let expense = null;
      try { expense = await db.rpc('wr_ftm_config', { emp_id: emp }); } catch (e) { console.error('ftm-expense config', safeErr(e)); }
      return { ...out, expense };
    },
    receipt_put: receiptPut,
    expense_approved: expenseApproved,
    expense_withdraw: b => {
      if (typeof b.request_id !== 'string' || !RQ.test(b.request_id)) throw new Error('bad_value');
      return db.rpc('wr_ftm_withdraw', { request_id: b.request_id, version: b.version, reason: b.reason });
    },
    status: async b => {
      const out = {};
      if (b.evidence_ids !== undefined || b.request_ids === undefined) {
        if (!Array.isArray(b.evidence_ids) || b.evidence_ids.length > 100 || b.evidence_ids.some(x => typeof x !== 'string' || !EV.test(x))) throw new Error('bad_value');
        out.receipts = await status(b.evidence_ids);
      }
      if (b.request_ids !== undefined) {
        if (!Array.isArray(b.request_ids) || b.request_ids.length > 100 || b.request_ids.some(x => typeof x !== 'string' || !RQ.test(x))) throw new Error('bad_value');
        out.expenses = await db.rpc('wr_ftm_status', { request_ids: b.request_ids });
      }
      return out;
    },
  };

  return async function handle(req) {
    const json = (v, s = 200) => new Response(JSON.stringify(v), { status: s, headers: { 'content-type': 'application/json' } });
    if (req.headers.get('origin')) return json({ error: 'origin' }, 403);
    if (req.method !== 'POST') return json({ error: 'method' }, 405);
    const len = Number(req.headers.get('content-length') || 0);
    if (len > MAX_BODY_CHARS) return json({ error: 'too_large' }, 413);
    try {
      if (!(await keyOk(req))) return json({ error: 'unauthorized' }, 401);
    } catch (e) { console.error('ftm-expense key', safeErr(e)); return json({ error: 'unavailable', retry: true }, 503); }
    let body;
    try { const t = await req.text(); if (t.length > MAX_BODY_CHARS) return json({ error: 'too_large' }, 413); body = JSON.parse(t || '{}'); }
    catch { return json({ error: 'bad_json' }, 400); }
    const op = OPS[body && body.op];
    if (!op) return json({ error: 'unknown_op' }, 400);
    try {
      return json(await op(body));
    } catch (e) {
      const code = String((e && e.message) || 'error').split(/[\s:]/)[0];
      const st = ERR[code] || 500;
      if (st === 500) console.error('ftm-expense', body.op, safeErr(e));
      return json({ error: st === 500 ? 'error' : code, ...(st === 409 && code === 'busy' || st >= 500 ? { retry: true } : {}) }, st);
    }
  };
}
