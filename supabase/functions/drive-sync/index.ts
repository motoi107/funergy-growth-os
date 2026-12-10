// ============================================================
// drive-sync — Supabase Edge Function（OAuthリフレッシュトークン方式）
// サービスアカウント鍵が組織ポリシーで禁止されている環境向け。
// 認証情報は Supabase の drive_oauth テーブルに保存（anon不可・service roleのみ）。
//   action=oauth_exchange : 認可コード→リフレッシュトークンに交換し保存（OSのボタンから）
//   action=status         : 連携済みかどうか
//   action=setup          : 初期フォルダ作成
//   action=push           : Storageの画像をDriveのUnregisteredへ
//   action=move           : 確認後にフォルダへ移動
//   action=delete         : 請求書/レシート削除時にDriveのファイルも削除
// 任意の環境変数: GDRIVE_ROOT_FOLDER_ID（未指定なら My Drive直下に "Funergy 書類" を作成）
// SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY は自動付与
// ============================================================
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const ROOT_FOLDER_ID = Deno.env.get("GDRIVE_ROOT_FOLDER_ID") || "";
const ROOT_NAME = "Funergy 書類";
const DRIVE = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3";
const TOKEN_URL = "https://oauth2.googleapis.com/token";

function json(o: any, status = 200) {
  return new Response(JSON.stringify(o), { status, headers: { ...cors, "Content-Type": "application/json" } });
}
function svcHeaders(extra: any = {}) {
  return { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json", ...extra };
}
async function getCreds(): Promise<any | null> {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/drive_oauth?id=eq.1&select=*`, { headers: svcHeaders() });
  if (!r.ok) return null;
  const a = await r.json();
  return (a && a[0]) || null;
}
async function saveCreds(clientId: string, clientSecret: string, refreshToken: string) {
  await fetch(`${SUPABASE_URL}/rest/v1/drive_oauth`, {
    method: "POST",
    headers: svcHeaders({ Prefer: "resolution=merge-duplicates,return=minimal" }),
    body: JSON.stringify([{ id: 1, client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, updated_at: new Date().toISOString() }]),
  });
}
async function exchangeCode(clientId: string, clientSecret: string, code: string, redirectUri: string) {
  const body = new URLSearchParams({ client_id: clientId, client_secret: clientSecret, code, redirect_uri: redirectUri, grant_type: "authorization_code" });
  const r = await fetch(TOKEN_URL, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body });
  return await r.json();
}
let _tok: { t: string; exp: number } | null = null;
async function getToken(): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  if (_tok && _tok.exp > now + 60) return _tok.t;
  const c = await getCreds();
  if (!c || !c.refresh_token) throw new Error("not_configured");
  const body = new URLSearchParams({ client_id: c.client_id, client_secret: c.client_secret, refresh_token: c.refresh_token, grant_type: "refresh_token" });
  const r = await fetch(TOKEN_URL, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body });
  const j = await r.json();
  if (!j.access_token) throw new Error("token error: " + JSON.stringify(j));
  _tok = { t: j.access_token, exp: now + (j.expires_in || 3500) - 60 };
  return j.access_token;
}
const dp = "supportsAllDrives=true&includeItemsFromAllDrives=true";
async function findFolder(token: string, name: string, parentId: string): Promise<string | null> {
  const q = `name='${name.replace(/'/g, "\\'")}' and mimeType='application/vnd.google-apps.folder' and '${parentId}' in parents and trashed=false`;
  const r = await fetch(`${DRIVE}/files?q=${encodeURIComponent(q)}&${dp}&fields=files(id,name)`, { headers: { Authorization: `Bearer ${token}` } });
  const j = await r.json();
  return (j.files && j.files[0]) ? j.files[0].id : null;
}
async function ensureFolder(token: string, name: string, parentId: string): Promise<string> {
  const f = await findFolder(token, name, parentId);
  if (f) return f;
  const r = await fetch(`${DRIVE}/files?${dp}`, {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ name, mimeType: "application/vnd.google-apps.folder", parents: [parentId] }),
  });
  const j = await r.json();
  if (!j.id) throw new Error("folder create failed: " + JSON.stringify(j));
  return j.id;
}
async function rootBase(token: string): Promise<string> {
  if (ROOT_FOLDER_ID) return ROOT_FOLDER_ID;
  return await ensureFolder(token, ROOT_NAME, "root");
}
async function rootFor(token: string, kind: string): Promise<string> {
  const base = await rootBase(token);
  return await ensureFolder(token, kind === "receipt" ? "Credit Card Receipts" : "Invoices", base);
}
async function targetFolder(token: string, kind: string, opts: any): Promise<string> {
  const root = await rootFor(token, kind);
  if (!opts || (!opts.store && !opts.employee)) return await ensureFolder(token, "Unregistered", root);
  const sub = kind === "receipt" ? (opts.employee || opts.store || "Unknown") : (opts.store || "Unknown");
  const subId = await ensureFolder(token, String(sub), root);
  const ym = opts.ym || new Date().toISOString().slice(0, 7);
  return await ensureFolder(token, String(ym), subId);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const body = await req.json().catch(() => ({}));
    const action = body.action;

    // 認可コード→リフレッシュトークン（Secrets未設定でも実行可。OSのボタンから呼ぶ）
    if (action === "oauth_exchange") {
      const { clientId, clientSecret, code, redirectUri } = body;
      if (!clientId || !clientSecret || !code || !redirectUri) return json({ ok: false, error: "missing_params" });
      const j = await exchangeCode(clientId, clientSecret, code, redirectUri);
      if (j.error) return json({ ok: false, error: j.error, detail: j.error_description || "" });
      if (!j.refresh_token) return json({ ok: false, error: "no_refresh_token", detail: "再認可時はGoogleの画面でアクセス権を一度取り消すか、prompt=consentで再試行してください" });
      await saveCreds(clientId, clientSecret, j.refresh_token);
      return json({ ok: true, saved: true });
    }
    if (action === "status") {
      const c = await getCreds();
      return json({ ok: true, configured: !!(c && c.refresh_token), updated_at: c ? c.updated_at : null });
    }

    const token = await getToken(); // 未設定なら not_configured を throw

    if (action === "setup") {
      const i = await rootFor(token, "invoice"); await ensureFolder(token, "Unregistered", i);
      const r2 = await rootFor(token, "receipt"); await ensureFolder(token, "Unregistered", r2);
      return json({ ok: true, invoicesRoot: i, receiptsRoot: r2 });
    }
    if (action === "push") {
      const { bucket, storagePath, fileName, kind } = body;
      const dl = await fetch(`${SUPABASE_URL}/storage/v1/object/${bucket}/${storagePath}`, { headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY } });
      if (!dl.ok) return json({ ok: false, error: "storage_download_failed", status: dl.status });
      const blob = await dl.blob();
      const folder = await targetFolder(token, kind, null);
      const meta = { name: fileName || ("file_" + Date.now()), parents: [folder] };
      const boundary = "funergy" + Date.now();
      const pre = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: ${blob.type || "application/octet-stream"}\r\n\r\n`;
      const post = `\r\n--${boundary}--`;
      const up = await fetch(`${UPLOAD}/files?uploadType=multipart&${dp}&fields=id,webViewLink`, {
        method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": `multipart/related; boundary=${boundary}` },
        body: new Blob([pre, blob, post]),
      });
      const j = await up.json();
      if (!j.id) return json({ ok: false, error: "drive_upload_failed", detail: j });
      return json({ ok: true, fileId: j.id, webViewLink: j.webViewLink, folderId: folder });
    }
    if (action === "move") {
      const { fileId, kind, store, employee, ym } = body;
      if (!fileId) return json({ ok: false, error: "no_fileId" });
      const target = await targetFolder(token, kind, { store, employee, ym });
      const meta = await fetch(`${DRIVE}/files/${fileId}?fields=parents&${dp}`, { headers: { Authorization: `Bearer ${token}` } });
      const mj = await meta.json();
      const removeParents = (mj.parents || []).join(",");
      const r = await fetch(`${DRIVE}/files/${fileId}?addParents=${target}&removeParents=${encodeURIComponent(removeParents)}&${dp}&fields=id,webViewLink`, {
        method: "PATCH", headers: { Authorization: `Bearer ${token}` },
      });
      const j = await r.json();
      return json({ ok: !!j.id, fileId: j.id, webViewLink: j.webViewLink, folderId: target });
    }
    if (action === "delete") {
      const { fileId } = body;
      if (!fileId) return json({ ok: false, error: "no_fileId" });
      const r = await fetch(`${DRIVE}/files/${fileId}?${dp}`, {
        method: "DELETE", headers: { Authorization: `Bearer ${token}` },
      });
      // 204(成功) と 404(既に存在しない) はどちらも成功扱い
      if (r.ok || r.status === 404) return json({ ok: true, deleted: true });
      const t = await r.text().catch(() => "");
      return json({ ok: false, error: "drive_delete_failed", status: r.status, detail: t });
    }
    return json({ ok: false, error: "unknown_action" });
  } catch (e) {
    const msg = String((e && (e as any).message) || e);
    if (msg === "not_configured") return json({ ok: false, error: "not_configured", message: "Drive連携が未設定です（OSのDrive連携設定から認証してください）" });
    return json({ ok: false, error: msg });
  }
});
