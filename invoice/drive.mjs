// Google Drive v3 access for the intake worker. The worker only lists the
// configured 00_Upload folders, reads files it has recorded, and renames/moves
// files inside the configured store folders. It never deletes or trashes.
// ftm-expense (UI案114 段階 2) also saves the receipts FTM sends into the store's own folder (upload).

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const FILE_FIELDS = 'id,name,mimeType,size,md5Checksum,createdTime,modifiedTime,parents,trashed,owners(emailAddress),lastModifyingUser(emailAddress)';

export async function googleAccessToken({ fetch, clientId, clientSecret, refreshToken }) {
  if (!clientId || !clientSecret || !refreshToken) return { ok: false, error: 'drive_not_configured' };
  try {
    const r = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token' }).toString(),
    });
    if (!r.ok) return { ok: false, error: 'drive_auth_' + r.status };
    const j = await r.json();
    return j.access_token ? { ok: true, token: j.access_token } : { ok: false, error: 'drive_auth_no_token' };
  } catch { return { ok: false, error: 'drive_auth_network' }; }
}

const q = s => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");

export function createDrive({ fetch, getToken }) {
  let token = null;
  const driveOf = new Map();   // folder id -> shared drive id (null in My Drive)
  async function call(path, init = {}, raw = false) {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!token) { const t = await getToken(); if (!t.ok) { const e = new Error(t.error); e.code = t.error; throw e; } token = t.token; }
      const r = await fetch((path.startsWith(UPLOAD) ? '' : API) + path, { ...init, headers: { ...(init.headers || {}), authorization: 'Bearer ' + token } });
      if (r.status === 401 && attempt === 0) { token = null; continue; }
      if (raw) return r;
      let body = null; try { body = await r.json(); } catch { body = null; }
      return { status: r.status, body };
    }
  }
  const common = 'supportsAllDrives=true&includeItemsFromAllDrives=true';
  // Items inside a shared drive are listed with corpora=drive and that drive's id; the default
  // corpus ('user') is not relied on for folders that live in a shared drive.
  async function scope(folderId) {
    if (!driveOf.has(folderId)) {
      const r = await call(`/files/${encodeURIComponent(folderId)}?fields=id,driveId&supportsAllDrives=true`);
      if (r.status !== 200) return '';
      driveOf.set(folderId, (r.body && r.body.driveId) || null);
    }
    const id = driveOf.get(folderId);
    return id ? '&corpora=drive&driveId=' + encodeURIComponent(id) : '';
  }
  return {
    // opts.createdAfter (ISO time): only files put there at or after it (used for the store folder itself).
    async listFolder(folderId, pageToken, opts) {
      let query = `'${q(folderId)}' in parents and trashed=false and mimeType!='${FOLDER_MIME}'`;
      if (opts && opts.createdAfter != null) {
        const v = String(opts.createdAfter), t = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(v) ? new Date(v) : null;
        if (!t || !Number.isFinite(t.getTime())) throw new Error('bad_value');   // only an ISO time; the query gets the adapter's own ISO text
        query += ` and createdTime >= '${t.toISOString()}'`;
      }
      const p = new URLSearchParams({ q: query,
        fields: `nextPageToken,files(${FILE_FIELDS})`, pageSize: '100', orderBy: 'createdTime' });
      if (pageToken) p.set('pageToken', pageToken);
      const r = await call('/files?' + p + '&' + common + await scope(folderId));
      if (r.status !== 200) { const e = new Error('drive_list_' + r.status); e.status = r.status; throw e; }
      return { files: r.body.files || [], next: r.body.nextPageToken || null };
    },
    // opts.appProperties: also the appProperties (an FTM original checks that it is the one it pinned, below).
    async get(fileId, opts) {
      const fields = FILE_FIELDS + (opts && opts.appProperties ? ',appProperties' : '');
      const r = await call(`/files/${encodeURIComponent(fileId)}?fields=${encodeURIComponent(fields)}&supportsAllDrives=true`);
      // Google also answers a rate limit with 403 (rateLimitExceeded / userRateLimitExceeded): marked, so callers retry it
      // instead of taking it for "no access".
      const errs = (r.body && r.body.error && Array.isArray(r.body.error.errors)) ? r.body.error.errors : [];
      const limited = r.status === 403 && errs.some(e => /rateLimitExceeded/i.test(String((e && e.reason) || '')));
      return { status: r.status, file: r.status === 200 ? r.body : null, limited };
    },
    async download(fileId) {
      const r = await call(`/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`, {}, true);
      if (r.status !== 200) { const e = new Error('drive_download_' + r.status); e.status = r.status; throw e; }
      return new Uint8Array(await r.arrayBuffer());
    },
    async update(fileId, { name, addParents, removeParents }) {
      const p = new URLSearchParams({ fields: FILE_FIELDS, supportsAllDrives: 'true' });
      if (addParents) p.set('addParents', addParents);
      if (removeParents) p.set('removeParents', removeParents);
      const r = await call(`/files/${encodeURIComponent(fileId)}?${p}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(name ? { name } : {}) });
      if (r.status !== 200) { const e = new Error('drive_update_' + r.status); e.status = r.status; throw e; }
      return r.body;
    },
    async findFolders(parentId, name) {
      const p = new URLSearchParams({ q: `'${q(parentId)}' in parents and name='${q(name)}' and mimeType='${FOLDER_MIME}' and trashed=false`, fields: 'files(id,name)' });
      const r = await call('/files?' + p + '&' + common + await scope(parentId));
      if (r.status !== 200) { const e = new Error('drive_list_' + r.status); e.status = r.status; throw e; }
      return r.body.files || [];
    },
    async createFolder(parentId, name) {
      const r = await call('/files?supportsAllDrives=true&fields=id,name', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parentId] }) });
      if (r.status !== 200) { const e = new Error('drive_create_' + r.status); e.status = r.status; throw e; }
      return r.body;
    },
    // One file ID made by Drive before the upload (Codex 2026-12-09 #272): the receipt keeps it, so every try uploads under that one ID
    // and a second file can never be made for it (Drive refuses a second file with the same ID).
    async generateId() {
      const r = await call('/files/generateIds?count=1&space=drive&type=files');
      const id = r.status === 200 && r.body && Array.isArray(r.body.ids) ? r.body.ids[0] : null;
      if (!id) { const e = new Error('drive_generate_ids_' + r.status); e.status = r.status; throw e; }
      return id;
    },
    // A new file in a folder (a receipt FTM sent, UI案114 段階 2). appProperties let a retry find the file it made before (below);
    // id: the ID made by generateId (above).
    async upload({ parentId, name, mime, bytes, appProperties, id }) {
      const boundary = 'fgo-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
      const enc = new TextEncoder();
      const head = enc.encode(`--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n`
        + JSON.stringify({ ...(id ? { id } : {}), name, mimeType: mime, parents: [parentId], appProperties: appProperties || {} })
        + `\r\n--${boundary}\r\ncontent-type: ${mime}\r\n\r\n`);
      const tail = enc.encode(`\r\n--${boundary}--`);
      const body = new Uint8Array(head.length + bytes.length + tail.length);
      body.set(head, 0); body.set(bytes, head.length); body.set(tail, head.length + bytes.length);
      const r = await call(UPLOAD + '/files?uploadType=multipart&supportsAllDrives=true&fields=' + encodeURIComponent(FILE_FIELDS + ',appProperties'),
        { method: 'POST', headers: { 'content-type': 'multipart/related; boundary=' + boundary }, body });
      if (r.status !== 200) { const e = new Error('drive_upload_' + r.status); e.status = r.status; throw e; }
      return r.body;
    },
    // Files in a folder that carry one appProperty (set by upload above).
    async findByAppProperty(folderId, key, value) {
      const p = new URLSearchParams({ q: `'${q(folderId)}' in parents and trashed=false and appProperties has { key='${q(key)}' and value='${q(value)}' }`,
        fields: `files(${FILE_FIELDS},appProperties)`, pageSize: '10' });
      const r = await call('/files?' + p + '&' + common + await scope(folderId));
      if (r.status !== 200) { const e = new Error('drive_list_' + r.status); e.status = r.status; throw e; }
      return r.body.files || [];
    },
    async listNames(folderId) {
      const names = []; let pageToken = null;
      do {
        const p = new URLSearchParams({ q: `'${q(folderId)}' in parents and trashed=false`, fields: 'nextPageToken,files(id,name)', pageSize: '1000' });
        if (pageToken) p.set('pageToken', pageToken);
        const r = await call('/files?' + p + '&' + common + await scope(folderId));
        if (r.status !== 200) { const e = new Error('drive_list_' + r.status); e.status = r.status; throw e; }
        (r.body.files || []).forEach(f => names.push({ id: f.id, name: f.name }));
        pageToken = r.body.nextPageToken || null;
      } while (pageToken);
      return names;
    },
  };
}

export const viewUrl = id => 'https://drive.google.com/file/d/' + encodeURIComponent(id) + '/view';
export const folderUrl = id => 'https://drive.google.com/drive/folders/' + encodeURIComponent(id);
