// ftm-expense: FTM's server sends Funergy＋ the receipts employees register in FTM (UI案114 段階 2, Moto 2026-12-08 の 2・7).
// Funergy＋ keeps the stores, the expense categories, Drive and QuickBooks; FTM only reads and sends (docs/FTM_EXPENSE_API_JA.md).
//  config       the stores, the categories and (with emp_id) whether that employee can send
//  receipt_put  one receipt: saved in the store's Drive folder (FTM Receipts) and read by the intake like an invoice. The same evidence
//               ID with the same content is the same receipt (a retry after no answer is safe); with other content it is refused.
//  status       where receipts stand (up to 送信済み: Moto 2026-12-08 の 6)
// Only FTM's server calls this (Authorization: Bearer <key>; only the key's SHA-256 is stored, invoice_settings 'ftm'). A browser never
// does: a request with an Origin is refused. The key is checked before anything else is read.
import { createDrive, googleAccessToken } from '../../../invoice/drive.mjs';
import { REASONS } from '../../../invoice/rules.mjs';

export const MAX_FILE_BYTES = 10 * 1048576;
const MAX_BODY_CHARS = 14500000;   // a 10 MB file in base64 and the rest
const EXT = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png' };
export const FOLDER_NAME = 'FTM Receipts';
const EV = /^EV-[A-Za-z0-9_-]{4,60}$/;
const ERR = { bad_json: 400, bad_value: 400, unknown_op: 400, bad_file: 400, sha_mismatch: 400, too_large: 413, unauthorized: 401, origin: 403,
  evidence_conflict: 409, busy: 409, drive_file_conflict: 409, store_not_ready: 409, category_not_usable: 409, employee_not_active: 409,
  drive_unavailable: 503 };

export function postgrestDb({ fetch, url, key }) {
  const h = { apikey: key, authorization: 'Bearer ' + key, 'content-type': 'application/json' };
  return {
    async rpc(name, p) {
      if (!/^invoice_[a-z_]+$/.test(name)) throw new Error('bad_rpc');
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
      // Moved out of the store folder (not in the bin): a try that stopped may have left this receipt's original there, so it is looked
      // for there too before anything is uploaded (PR #272 review P3-3). An original in the bin is not used.
      if (f && !f.trashed && String(f.mimeType || '').includes('folder')) b.moved_from = b.folder_id;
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
        if (!pin) {
          // A try of the version before the ID was recorded (none in production) left the file in the folder: it is used, never uploaded twice.
          const before = [...await drive.findByAppProperty(folder, 'ftm_evidence', id),
            ...(b.moved_from && b.moved_from !== folder ? await drive.findByAppProperty(b.moved_from, 'ftm_evidence', id) : [])].filter(f => !f.trashed);
          saved = before.find(f => f.appProperties && f.appProperties.ftm_sha256 === sha);
          if (!saved && before.length) throw new Error('drive_file_conflict');
        }
        if (!saved) {
          if (!pin) pin = (await db.rpc('invoice_ftm_receipt_pin', { evidence_id: id, lease: b.lease, drive_id: await drive.generateId(), folder_id: folder })).drive_id;
          try {
            saved = await drive.upload({ id: pin, parentId: folder, name: `FTM_${hstDate(now())}_${id}.${EXT[mime]}`, mime, bytes,
              appProperties: { ftm_evidence: id, ftm_sha256: sha } });
          } catch (e) {
            // Made all the same (the answer was lost, or a try whose lease ran out made it first under the same ID): that one is used.
            saved = await pinned(pin, sha);
            if (!saved) throw e;
          }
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

  const OPS = {
    config: b => db.rpc('invoice_ftm_config', { emp_id: typeof b.emp_id === 'string' ? b.emp_id : null }),
    receipt_put: receiptPut,
    status: async b => {
      if (!Array.isArray(b.evidence_ids) || b.evidence_ids.length > 100 || b.evidence_ids.some(x => typeof x !== 'string' || !EV.test(x))) throw new Error('bad_value');
      return { receipts: await status(b.evidence_ids) };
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
