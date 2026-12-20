// ============================================================
// drive-sync — Supabase Edge Function（OAuth のリフレッシュトークン方式）
// サービスアカウント鍵が組織ポリシーで禁止されている環境向け。認証情報は drive_oauth（anon 不可・service role だけ）。
//   action=oauth_exchange : 認可コード→リフレッシュトークンに交換し保存（OS のボタンから・メールで認証した CEO・GM だけ）
//   action=status         : 連携済みかどうか
//   action=setup          : 初期フォルダ作成
//   action=push           : Storage（invoices のバケットだけ）の画像を Drive の Unregistered へ。drive-sync が作った印（appProperties）を付ける
//   action=move           : 確認後にフォルダへ移動（drive-sync のファイルだけ）
//   action=delete         : 請求書／レシート削除時に Drive のファイルも削除（drive-sync のファイルだけ）
// 任意の環境変数: GDRIVE_ROOT_FOLDER_ID（未指定なら My Drive 直下に "Funergy 書類" を作成）。SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY は自動付与。
//
// 2026-12-10（Moto さん 08:12 HST「はい」）: 扱う範囲をアプリが使うものだけにした。
//  * push は invoices のバケットの、アプリが上げる形のパスだけを写す（ほかのバケットは読まない）。種類は invoice／receipt だけ。
//  * move・delete は drive-sync のファイルだけ：push で付けた印（appProperties fg_drive_sync=1）があるか、drive-sync の置き場所
//    （<ルート>/Invoices・<ルート>/Credit Card Receipts の下、3 階層まで：Unregistered・<店か人>/<年月>）にあるもの。
//    それ以外（会社のほかの書類など）は動かさない・消さない（not_drive_sync_file）。
//  * ファイル ID・フォルダの名前・年月の形を確かめる。
//  * 連携の設定し直し（oauth_exchange）は、メールで認証した人（Supabase Auth）で、manager_auth の役職が CEO か GM のときだけ
//    （Moto さん 12/10 09:20 HST「直してください」）。公開の鍵だけ・認証なしは email_required、ほかの役職は forbidden。保存は前と同じ。
// 動きはこれまでと同じ：置き場所・名前・返す値・未設定（not_configured）・すでに無いファイルの削除は成功。v13 との違いは上の確かめだけ。
// ============================================================
const ROOT_NAME = 'Funergy 書類';
const DRIVE = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const dp = 'supportsAllDrives=true&includeItemsFromAllDrives=true';
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
export const PUSH_BUCKETS = ['invoices'];
export const KINDS = ['invoice', 'receipt'];
export const MARK = 'fg_drive_sync';
const FILE_ID = /^[A-Za-z0-9_-]{10,200}$/;

// The app's upload paths (uploadInvoiceImage: <store>/<YYYY-MM>/inv_<ms>.<ext>; checks the same way): letters, digits, _ - . /, no empty,
// "." or ".." part.
export function safeStoragePath(p) {
  const s = String(p || '');
  if (!s || s.length > 300 || !/^[A-Za-z0-9_\-./]+$/.test(s)) return null;
  if (s.split('/').some(x => x === '' || x === '.' || x === '..')) return null;
  return s;
}
// A folder name the app gives (store, person): one line, at most 80 characters; '' when nothing usable is left.
export function folderName(v) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
}
// The Drive search language: a name in single quotes, with \ and ' escaped.
const q = s => "'" + String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";

export function createHandler(deps) {
  const env = deps.env;
  const fetch = deps.fetch || globalThis.fetch.bind(globalThis);
  const now = deps.now || (() => Date.now());
  const SUPABASE_URL = env('SUPABASE_URL') || '';
  const SERVICE_KEY = env('SUPABASE_SERVICE_ROLE_KEY') || '';
  const ANON_KEY = env('SUPABASE_ANON_KEY') || '';
  const ROOT_FOLDER_ID = env('GDRIVE_ROOT_FOLDER_ID') || '';
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
  const svcHeaders = (extra = {}) => ({ apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json', ...extra });

  // The person behind the request: a Supabase Auth sign-in (email), whose role the database keeps (manager_auth). The browser's own idea
  // of its role is never used. null: no sign-in (or only the public key); otherwise { role } (role null when not registered).
  async function signedIn(req) {
    const auth = req.headers.get('authorization') || '';
    if (!/^Bearer\s+\S+$/.test(auth) || (ANON_KEY && auth === 'Bearer ' + ANON_KEY)) return null;
    const u = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: ANON_KEY || SERVICE_KEY, authorization: auth } });
    // Auth not answering is not "not signed in" (the screen would ask for the sign-in again and again): told apart as unavailable
    if (u.status >= 500 || u.status === 429) throw new Error('db_unavailable');
    if (!u.ok) return null;
    let user = null; try { user = await u.json(); } catch { user = null; }
    if (!user || typeof user.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(user.id)) return null;
    const r = await fetch(`${SUPABASE_URL}/rest/v1/manager_auth?user_id=eq.${user.id}&select=role`, { headers: svcHeaders() });
    if (!r.ok) throw new Error('db_unavailable');
    const rows = await r.json();
    return { role: (Array.isArray(rows) && rows[0] && rows[0].role) || null };
  }
  async function getCreds() {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/drive_oauth?id=eq.1&select=*`, { headers: svcHeaders() });
    if (!r.ok) return null;
    const a = await r.json();
    return (a && a[0]) || null;
  }
  // The new connection saved: true only when the database took it (the code from Google is spent either way).
  async function saveCreds(clientId, clientSecret, refreshToken) {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/drive_oauth`, {
      method: 'POST',
      headers: svcHeaders({ Prefer: 'resolution=merge-duplicates,return=minimal' }),
      body: JSON.stringify([{ id: 1, client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, updated_at: new Date(now()).toISOString() }]),
    });
    return r.ok;
  }
  async function exchangeCode(clientId, clientSecret, code, redirectUri) {
    const body = new URLSearchParams({ client_id: clientId, client_secret: clientSecret, code, redirect_uri: redirectUri, grant_type: 'authorization_code' });
    const r = await fetch(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
    return await r.json();
  }
  let tok = null;
  async function getToken() {
    const t = Math.floor(now() / 1000);
    if (tok && tok.exp > t + 60) return tok.t;
    const c = await getCreds();
    if (!c || !c.refresh_token) throw new Error('not_configured');
    const body = new URLSearchParams({ client_id: c.client_id, client_secret: c.client_secret, refresh_token: c.refresh_token, grant_type: 'refresh_token' });
    const r = await fetch(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
    const j = await r.json();
    if (!j.access_token) throw new Error('token_error');
    tok = { t: j.access_token, exp: t + (j.expires_in || 3500) - 60 };
    return j.access_token;
  }
  async function findFolder(token, name, parentId) {
    const query = `name=${q(name)} and mimeType='application/vnd.google-apps.folder' and ${q(parentId)} in parents and trashed=false`;
    const r = await fetch(`${DRIVE}/files?q=${encodeURIComponent(query)}&${dp}&fields=files(id,name)`, { headers: { Authorization: `Bearer ${token}` } });
    const j = await r.json();
    return (j.files && j.files[0]) ? j.files[0].id : null;
  }
  // The folders found or made during one request (each request looks again: a folder moved or deleted in Drive meanwhile is not reused).
  const known = new Map();
  async function ensureFolder(token, name, parentId) {
    const ck = parentId + '/' + name;
    if (known.has(ck)) return known.get(ck);
    const id = await ensureFolderUncached(token, name, parentId);
    known.set(ck, id);
    return id;
  }
  async function ensureFolderUncached(token, name, parentId) {
    const f = await findFolder(token, name, parentId);
    if (f) return f;
    const r = await fetch(`${DRIVE}/files?${dp}`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder', parents: [parentId] }),
    });
    const j = await r.json();
    if (!j.id) throw new Error('folder_create_failed');
    return j.id;
  }
  async function rootBase(token) { return ROOT_FOLDER_ID || await ensureFolder(token, ROOT_NAME, 'root'); }
  async function rootFor(token, kind) {
    const base = await rootBase(token);
    return await ensureFolder(token, kind === 'receipt' ? 'Credit Card Receipts' : 'Invoices', base);
  }
  async function targetFolder(token, kind, opts) {
    const root = await rootFor(token, kind);
    const store = folderName(opts && opts.store), employee = folderName(opts && opts.employee);
    if (!opts || (!store && !employee)) return await ensureFolder(token, 'Unregistered', root);
    const sub = kind === 'receipt' ? (employee || store || 'Unknown') : (store || 'Unknown');
    const subId = await ensureFolder(token, sub, root);
    const ym = /^\d{4}-(0[1-9]|1[0-2])$/.test(String((opts && opts.ym) || '')) ? opts.ym : new Date(now()).toISOString().slice(0, 7);
    return await ensureFolder(token, ym, subId);
  }
  async function meta(token, id, fields) {
    const r = await fetch(`${DRIVE}/files/${encodeURIComponent(id)}?fields=${encodeURIComponent(fields)}&${dp}`, { headers: { Authorization: `Bearer ${token}` } });
    let body = null; try { body = await r.json(); } catch { body = null; }
    return { status: r.status, body };
  }
  // drive-sync's own file: its mark (set by push), or in drive-sync's place — under <root>/Invoices or <root>/Credit Card Receipts,
  // at most three levels down (Unregistered; <store or person>/<year-month>). Anything else is left alone.
  // A folder is never drive-sync's file here (a folder's delete would take every original in it, for good).
  async function ownFile(token, fileId) {
    const m = await meta(token, fileId, 'id,parents,appProperties,mimeType');
    if (m.status === 404) return { gone: true };
    if (m.status !== 200 || !m.body) return { error: 'drive_meta_failed', status: m.status };
    if (m.body.mimeType === 'application/vnd.google-apps.folder') return { own: false };
    if (m.body.appProperties && m.body.appProperties[MARK] === '1') return { own: true, parents: m.body.parents || [] };
    const roots = new Set([await rootFor(token, 'invoice'), await rootFor(token, 'receipt')]);
    let level = m.body.parents || [];
    for (let depth = 0; depth < 3 && level.length; depth++) {
      if (level.some(p => roots.has(p))) return { own: true, parents: m.body.parents || [] };
      const up = await meta(token, level[0], 'id,parents');
      if (up.status === 404) return { own: false };   // a folder this connection cannot see: not drive-sync's place
      if (up.status !== 200 || !up.body) return { error: 'drive_meta_failed', status: up.status };
      level = up.body.parents || [];
    }
    return { own: false };
  }

  return async function handle(req) {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
    known.clear();
    try {
      const body = await req.json().catch(() => ({}));
      const action = body.action;

      if (action === 'oauth_exchange') {
        const who = await signedIn(req);
        if (!who) return json({ ok: false, error: 'email_required' }, 401);
        if (!['ceo', 'gm'].includes(who.role)) return json({ ok: false, error: 'forbidden' }, 403);
        const { clientId, clientSecret, code, redirectUri } = body;
        if (!clientId || !clientSecret || !code || !redirectUri) return json({ ok: false, error: 'missing_params' });
        const j = await exchangeCode(clientId, clientSecret, code, redirectUri);
        if (j.error) return json({ ok: false, error: j.error, detail: j.error_description || '' });
        if (!j.refresh_token) return json({ ok: false, error: 'no_refresh_token', detail: '再認可時はGoogleの画面でアクセス権を一度取り消すか、prompt=consentで再試行してください' });
        // Not saved: the code is spent, so the person starts again from Google (the connection before is unchanged).
        if (!(await saveCreds(clientId, clientSecret, j.refresh_token))) return json({ ok: false, error: 'save_failed' }, 503);
        return json({ ok: true, saved: true });
      }
      if (action === 'status') {
        const c = await getCreds();
        return json({ ok: true, configured: !!(c && c.refresh_token), updated_at: c ? c.updated_at : null });
      }

      const token = await getToken(); // 未設定なら not_configured

      if (action === 'setup') {
        const i = await rootFor(token, 'invoice'); await ensureFolder(token, 'Unregistered', i);
        const r2 = await rootFor(token, 'receipt'); await ensureFolder(token, 'Unregistered', r2);
        return json({ ok: true, invoicesRoot: i, receiptsRoot: r2 });
      }
      if (action === 'push') {
        const { bucket, fileName, kind } = body;
        if (!PUSH_BUCKETS.includes(bucket)) return json({ ok: false, error: 'bucket_not_allowed' });
        if (!KINDS.includes(kind)) return json({ ok: false, error: 'bad_kind' });
        const storagePath = safeStoragePath(body.storagePath);
        if (!storagePath) return json({ ok: false, error: 'bad_path' });
        const dl = await fetch(`${SUPABASE_URL}/storage/v1/object/${bucket}/${storagePath}`, { headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY } });
        if (!dl.ok) return json({ ok: false, error: 'storage_download_failed', status: dl.status });
        const blob = await dl.blob();
        const folder = await targetFolder(token, kind, null);
        const name = String(fileName || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 250) || ('file_' + now());
        const m = { name, parents: [folder], appProperties: { [MARK]: '1', fg_kind: kind } };
        const boundary = 'funergy' + now();
        const pre = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(m)}\r\n--${boundary}\r\nContent-Type: ${blob.type || 'application/octet-stream'}\r\n\r\n`;
        const post = `\r\n--${boundary}--`;
        const up = await fetch(`${UPLOAD}/files?uploadType=multipart&${dp}&fields=id,webViewLink`, {
          method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': `multipart/related; boundary=${boundary}` },
          body: new Blob([pre, blob, post]),
        });
        const j = await up.json();
        if (!j.id) return json({ ok: false, error: 'drive_upload_failed' });
        return json({ ok: true, fileId: j.id, webViewLink: j.webViewLink, folderId: folder });
      }
      if (action === 'move') {
        const { fileId, kind, store, employee, ym } = body;
        if (!fileId) return json({ ok: false, error: 'no_fileId' });
        if (!FILE_ID.test(String(fileId))) return json({ ok: false, error: 'bad_file_id' });
        if (!KINDS.includes(kind)) return json({ ok: false, error: 'bad_kind' });
        const own = await ownFile(token, fileId);
        if (own.gone) return json({ ok: false, error: 'drive_file_missing' });
        if (own.error) return json({ ok: false, error: own.error, status: own.status });
        if (!own.own) return json({ ok: false, error: 'not_drive_sync_file' });
        const target = await targetFolder(token, kind, { store, employee, ym });
        const removeParents = own.parents.filter(p => p !== target).join(',');
        const r = await fetch(`${DRIVE}/files/${encodeURIComponent(fileId)}?addParents=${encodeURIComponent(target)}&removeParents=${encodeURIComponent(removeParents)}&${dp}&fields=id,webViewLink`, {
          method: 'PATCH', headers: { Authorization: `Bearer ${token}` },
        });
        const j = await r.json();
        return json({ ok: !!j.id, fileId: j.id, webViewLink: j.webViewLink, folderId: target });
      }
      if (action === 'delete') {
        const { fileId } = body;
        if (!fileId) return json({ ok: false, error: 'no_fileId' });
        if (!FILE_ID.test(String(fileId))) return json({ ok: false, error: 'bad_file_id' });
        const own = await ownFile(token, fileId);
        // 404 (already gone) is success, as before
        if (own.gone) return json({ ok: true, deleted: true });
        if (own.error) return json({ ok: false, error: own.error, status: own.status });
        if (!own.own) return json({ ok: false, error: 'not_drive_sync_file' });
        const r = await fetch(`${DRIVE}/files/${encodeURIComponent(fileId)}?${dp}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
        if (r.ok || r.status === 404) return json({ ok: true, deleted: true });
        return json({ ok: false, error: 'drive_delete_failed', status: r.status });
      }
      return json({ ok: false, error: 'unknown_action' });
    } catch (e) {
      const msg = String((e && e.message) || e);
      if (msg === 'not_configured') return json({ ok: false, error: 'not_configured', message: 'Drive連携が未設定です（OSのDrive連携設定から認証してください）' });
      // the sign-in or the database could not be read: nothing was done, the same request can be sent again
      if (msg === 'db_unavailable') return json({ ok: false, error: 'db_unavailable' }, 503);
      return json({ ok: false, error: msg });
    }
  };
}
