// drive-sync（Moto 2026-12-10 08:12 HST「はい」）: push copies only from the invoices bucket; move and delete touch only drive-sync's own
// files (its mark, or in its place under Invoices / Credit Card Receipts). Synthetic data only: the real handler, a stand-in for Google
// Drive, Storage and the drive_oauth row, all answered by one fake fetch. DRIVE_SYNC_IMPL=v13 runs the same cases on the code before
// (supabase/functions/drive-sync at 59ad45f2, through a Deno stand-in) to show which of them it failed:
//   git show 59ad45f2:supabase/functions/drive-sync/index.ts > supabase/functions/drive-sync/v13.ts
//   DRIVE_SYNC_IMPL=v13 node --experimental-strip-types --test tests/drive-sync.test.mjs   (then remove v13.ts)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler, safeStoragePath, folderName, MARK } from '../supabase/functions/drive-sync/handler.mjs';

const URL0 = 'https://db.test';
const ANON = 'anon-public-key';
// Signed-in people (Supabase Auth tokens) and their role in manager_auth (synthetic).
const USERS = {
  'tok-ceo': { id: '00000000-0000-4000-8000-0000000000c1', role: 'ceo' }, 'tok-gm': { id: '00000000-0000-4000-8000-0000000000c2', role: 'gm' },
  'tok-office': { id: '00000000-0000-4000-8000-0000000000c3', role: 'office' }, 'tok-none': { id: '00000000-0000-4000-8000-0000000000c4', role: null },
};
// A small Drive: folders and files with parents, mark and bytes; every request it answers is logged.
function world() {
  let n = 0;
  const items = new Map();
  const add = (name, parent, extra = {}) => { const id = 'ID' + String(++n).padStart(10, '0'); items.set(id, { id, name, parents: parent ? [parent] : [], ...extra }); return id; };
  const folder = (name, parent) => add(name, parent, { mimeType: 'application/vnd.google-apps.folder' });
  items.set('root', { id: 'root', name: 'My Drive', parents: [], mimeType: 'application/vnd.google-apps.folder' });   // My Drive: no parents
  const base = folder('Funergy 書類', 'root');
  const inv = folder('Invoices', base), rcpt = folder('Credit Card Receipts', base);
  const invUn = folder('Unregistered', inv), rcptUn = folder('Unregistered', rcpt);
  const other = folder('Payroll', 'root');                         // the company's other documents
  const storage = new Map([['invoices/LaLa/2026-12/inv_1796900000001.pdf', 'PDF-RECEIPT'], ['payroll/2026-12/run.pdf', 'PAYROLL'], ['invoices/a/../b.pdf', 'X']]);
  const log = [], saved = [];
  let authDown = false, dbDown = false, saveDown = false;
  const fetch = async (url, init = {}) => {
    const u = new URL(url), method = (init.method || 'GET').toUpperCase();
    log.push(method + ' ' + u.pathname + (u.search ? '?' + u.searchParams.toString() : ''));
    const res = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
    if (u.origin === URL0 && u.pathname === '/rest/v1/drive_oauth' && method === 'POST') { if (saveDown) return res({ message: 'unavailable' }, 503); saved.push(JSON.parse(init.body)[0]); return new Response(null, { status: 201 }); }
    if (u.origin === URL0 && u.pathname === '/rest/v1/drive_oauth') return res([{ id: 1, client_id: 'cid', client_secret: 'cs', refresh_token: 'rt', updated_at: '2026-12-01T00:00:00Z' }]);
    // Supabase Auth: a signed-in person's token → their user; the public key or anything else → 401
    if (u.origin === URL0 && u.pathname === '/auth/v1/user') {
      if (authDown) return res({ msg: 'unavailable' }, authDown === 429 ? 429 : 503);
      const who = USERS[String((init.headers || {}).authorization || '').replace(/^Bearer /, '')];
      return who ? res({ id: who.id, email: who.id + '@example.test' }) : res({ msg: 'invalid JWT' }, 401);
    }
    if (u.origin === URL0 && u.pathname === '/rest/v1/manager_auth') {
      if (dbDown) return res({ message: 'unavailable' }, 503);
      const id = (u.searchParams.get('user_id') || '').replace(/^eq\./, '');
      const w = Object.values(USERS).find(x => x.id === id);
      return res(w && w.role ? [{ role: w.role }] : []);
    }
    if (u.origin === URL0 && u.pathname.startsWith('/storage/v1/object/')) {
      const k = decodeURIComponent(u.pathname.slice('/storage/v1/object/'.length));
      return storage.has(k) ? new Response(storage.get(k), { status: 200, headers: { 'content-type': 'application/pdf' } }) : res({ error: 'not found' }, 400);
    }
    if (u.href === 'https://oauth2.googleapis.com/token') {
      const g = new URLSearchParams(String(init.body));
      return g.get('grant_type') === 'authorization_code' ? res({ access_token: 'at2', refresh_token: 'rt-new', expires_in: 3600 }) : res({ access_token: 'at', expires_in: 3600 });
    }
    if (u.origin === 'https://www.googleapis.com' && u.pathname === '/drive/v3/files' && method === 'GET') {
      const qs = u.searchParams.get('q');
      const m = /^name='((?:[^'\\]|\\.)*)' and mimeType='application\/vnd\.google-apps\.folder' and '((?:[^'\\]|\\.)*)' in parents and trashed=false$/.exec(qs);
      if (!m) return res({ error: 'bad query ' + qs }, 400);
      const un = s => s.replace(/\\(.)/g, '$1');
      const f = [...items.values()].find(x => x.mimeType && x.name === un(m[1]) && x.parents.includes(un(m[2])));
      return res({ files: f ? [{ id: f.id, name: f.name }] : [] });
    }
    if (u.origin === 'https://www.googleapis.com' && u.pathname === '/drive/v3/files' && method === 'POST') {
      const b = JSON.parse(init.body);
      return res({ id: folder(b.name, b.parents[0]) });
    }
    if (u.origin === 'https://www.googleapis.com' && u.pathname === '/upload/drive/v3/files') {
      const text = await new Response(init.body).text();
      const meta = JSON.parse(/\r\n\r\n(\{.*\})\r\n--/.exec(text)[1]);
      const id = add(meta.name, meta.parents[0], { appProperties: meta.appProperties, bytes: text.split('\r\n\r\n')[2].split('\r\n--')[0] });
      return res({ id, webViewLink: 'https://drive.google.com/file/d/' + id + '/view' });
    }
    const fm = /^\/drive\/v3\/files\/([^/]+)$/.exec(u.pathname);
    if (u.origin === 'https://www.googleapis.com' && fm) {
      const f = items.get(decodeURIComponent(fm[1]));
      if (!f) return res({ error: { code: 404 } }, 404);
      if (method === 'GET') return res({ id: f.id, parents: f.parents, ...(f.mimeType ? { mimeType: f.mimeType } : {}), ...(f.appProperties ? { appProperties: f.appProperties } : {}) });
      if (method === 'DELETE') { items.delete(f.id); return new Response(null, { status: 204 }); }
      if (method === 'PATCH') {
        const add2 = u.searchParams.get('addParents'), rm = (u.searchParams.get('removeParents') || '').split(',').filter(Boolean);
        f.parents = [...f.parents.filter(p => !rm.includes(p)), add2];
        return res({ id: f.id, webViewLink: 'https://drive.google.com/file/d/' + f.id + '/view' });
      }
    }
    throw new Error('unexpected request ' + method + ' ' + url);
  };
  return { items, add, folder, base, inv, rcpt, invUn, rcptUn, other, storage, log, saved, fetch, down: (a, d, sv = false) => { authDown = a; dbDown = d; saveDown = sv; } };
}

let v13 = null;
async function load(W) {
  const env = k => ({ SUPABASE_URL: URL0, SUPABASE_SERVICE_ROLE_KEY: 'service', SUPABASE_ANON_KEY: ANON })[k];
  if (process.env.DRIVE_SYNC_IMPL === 'v13') {
    // The code before, run as Supabase runs it: Deno.serve(handler) with the env and this world's fetch.
    // (imported once: it reads the env when loaded and calls the global fetch on every request)
    globalThis.fetch = W.fetch;
    if (!v13) { globalThis.Deno = { env: { get: env }, serve: f => { v13 = f; } }; await import('../supabase/functions/drive-sync/v13.ts'); }
    return v13;
  }
  return createHandler({ env, fetch: W.fetch, now: () => Date.parse('2026-12-10T18:00:00Z') });
}
const call = async (h, body, token = ANON) => {
  const r = await h(new Request('https://fn.test', { method: 'POST', headers: { authorization: 'Bearer ' + token, apikey: ANON }, body: JSON.stringify(body) }));
  return r.json();
};

test('push: the app\'s upload goes to Unregistered with drive-sync\'s mark; nothing from another bucket or an odd path is read', async () => {
  const W = world(), h = await load(W);
  const r = await call(h, { action: 'push', bucket: 'invoices', storagePath: 'LaLa/2026-12/inv_1796900000001.pdf', fileName: 'Crew_2026-12-10_LaLa_12.34.pdf', kind: 'receipt' });
  assert.equal(r.ok, true, JSON.stringify(r));
  const f = W.items.get(r.fileId);
  assert.deepEqual([f.name, f.parents, f.bytes], ['Crew_2026-12-10_LaLa_12.34.pdf', [W.rcptUn], 'PDF-RECEIPT']);
  assert.deepEqual(f.appProperties, { [MARK]: '1', fg_kind: 'receipt' });
  assert.equal(r.folderId, W.rcptUn);
  const before = W.items.size, reads = () => W.log.filter(x => x.includes('/storage/')).length, r0 = reads();
  for (const [p, why] of [[{ bucket: 'payroll', storagePath: '2026-12/run.pdf' }, 'bucket_not_allowed'], [{ bucket: 'invoices', storagePath: 'a/../b.pdf' }, 'bad_path'],
    [{ bucket: 'invoices', storagePath: '/LaLa/x.pdf' }, 'bad_path'], [{ bucket: 'invoices', storagePath: 'LaLa/x%2e.pdf' }, 'bad_path'], [{ bucket: 'invoices', storagePath: '' }, 'bad_path']]) {
    assert.deepEqual(await call(h, { action: 'push', kind: 'receipt', fileName: 'x.pdf', ...p }), { ok: false, error: why }, JSON.stringify(p));
  }
  assert.deepEqual(await call(h, { action: 'push', bucket: 'invoices', storagePath: 'LaLa/2026-12/inv_1796900000001.pdf', kind: 'contract' }), { ok: false, error: 'bad_kind' });
  assert.equal(W.items.size, before, 'nothing put in Drive');
  assert.equal(reads(), r0, 'Storage not read for any of them');
  // A missing upload, as before.
  assert.deepEqual(await call(h, { action: 'push', bucket: 'invoices', storagePath: 'LaLa/2026-12/none.pdf', kind: 'invoice', fileName: 'v.pdf' }), { ok: false, error: 'storage_download_failed', status: 400 });
});

test('move: drive-sync\'s files (marked, or in its place) go to <root>/<store or person>/<year-month>; any other file is not moved', async () => {
  const W = world(), h = await load(W);
  const pushed = (await call(h, { action: 'push', bucket: 'invoices', storagePath: 'LaLa/2026-12/inv_1796900000001.pdf', fileName: 'r.pdf', kind: 'receipt' })).fileId;
  const legacy = W.add('old-invoice.pdf', W.invUn);                 // pushed before the mark: in Invoices/Unregistered
  const deep = W.add('older.pdf', W.folder('2026-11', W.folder('Kaimuki', W.inv)));
  const payroll = W.add('payroll-2026-12.pdf', W.other);
  const r1 = await call(h, { action: 'move', fileId: pushed, kind: 'receipt', store: 'LaLa', employee: 'Test Crew A', ym: '2026-12' });
  assert.equal(r1.ok, true, JSON.stringify(r1));
  const ymF = W.items.get(W.items.get(pushed).parents[0]);
  assert.deepEqual([ymF.name, W.items.get(ymF.parents[0]).name, W.items.get(ymF.parents[0]).parents[0]], ['2026-12', 'Test Crew A', W.rcpt]);
  assert.equal((await call(h, { action: 'move', fileId: legacy, kind: 'invoice', store: 'LaLa', ym: '2026-12' })).ok, true);
  assert.equal((await call(h, { action: 'move', fileId: deep, kind: 'invoice', store: 'Kaimuki', ym: '2026-12' })).ok, true);
  const patches = () => W.log.filter(x => x.startsWith('PATCH')).length, p0 = patches();
  assert.deepEqual(await call(h, { action: 'move', fileId: payroll, kind: 'invoice', store: 'LaLa', ym: '2026-12' }), { ok: false, error: 'not_drive_sync_file' });
  assert.deepEqual(W.items.get(payroll).parents, [W.other], 'the other document stays where it was');
  // drive-sync's own folders are not files: never moved (the review of d0a69f79 P2-1)
  for (const f of [W.invUn, W.rcptUn, W.items.get(W.items.get(pushed).parents[0]).parents[0]]) {
    assert.deepEqual(await call(h, { action: 'move', fileId: f, kind: 'invoice', store: 'LaLa', ym: '2026-12' }), { ok: false, error: 'not_drive_sync_file' });
  }
  assert.equal(patches(), p0);
  for (const [b, why] of [[{ fileId: '../x' }, 'bad_file_id'], [{ fileId: "ID' or 'a'='a" }, 'bad_file_id'], [{ fileId: pushed, kind: 'other' }, 'bad_kind'], [{ fileId: 'IDnotthere99' }, 'drive_file_missing']]) {
    assert.deepEqual(await call(h, { action: 'move', kind: 'invoice', store: 'LaLa', ...b }), { ok: false, error: why }, JSON.stringify(b));
  }
  // Names and the month as the app gives them; a quote or backslash in a name stays a name; a month that is not one is this month.
  const odd = (await call(h, { action: 'push', bucket: 'invoices', storagePath: 'LaLa/2026-12/inv_1796900000001.pdf', fileName: 'o.pdf', kind: 'invoice' })).fileId;
  assert.equal((await call(h, { action: 'move', fileId: odd, kind: 'invoice', store: "O'Brien \\ Co", ym: "2026-13' or name contains '" })).ok, true);
  const oy = W.items.get(W.items.get(odd).parents[0]);
  assert.deepEqual([oy.name, W.items.get(oy.parents[0]).name], ['2026-12', "O'Brien \\ Co"]);
});

test('delete: drive-sync\'s files only; one already gone is success, as before', async () => {
  const W = world(), h = await load(W);
  const pushed = (await call(h, { action: 'push', bucket: 'invoices', storagePath: 'LaLa/2026-12/inv_1796900000001.pdf', fileName: 'r.pdf', kind: 'receipt' })).fileId;
  const deep = W.add('older.pdf', W.folder('2026-11', W.folder('Test Crew A', W.rcpt)));
  const payroll = W.add('payroll-2026-12.pdf', W.other);
  const nested = W.add('contract.pdf', W.folder('Legal', W.folder('Archive', W.folder('More', W.inv))));   // four levels down: not drive-sync's place
  assert.deepEqual(await call(h, { action: 'delete', fileId: pushed }), { ok: true, deleted: true });
  assert.deepEqual(await call(h, { action: 'delete', fileId: deep }), { ok: true, deleted: true });
  assert.ok(!W.items.has(pushed) && !W.items.has(deep));
  assert.deepEqual(await call(h, { action: 'delete', fileId: payroll }), { ok: false, error: 'not_drive_sync_file' });
  assert.deepEqual(await call(h, { action: 'delete', fileId: nested }), { ok: false, error: 'not_drive_sync_file' });
  assert.ok(W.items.has(payroll) && W.items.has(nested), 'the other documents are still there');
  // drive-sync's own folders (Unregistered, a store or person, a month) are never deleted: a folder's delete takes everything in it for good
  const month = W.folder('2026-12', W.folder('LaLa', W.inv)), inMonth = W.add('in-month.pdf', month);
  for (const f of [W.invUn, W.rcptUn, W.items.get(month).parents[0], month]) {
    assert.deepEqual(await call(h, { action: 'delete', fileId: f }), { ok: false, error: 'not_drive_sync_file' }, W.items.get(f).name);
  }
  assert.ok(W.items.has(month) && W.items.has(inMonth));
  assert.equal(W.log.filter(x => x.startsWith('DELETE')).length, 2);
  assert.deepEqual(await call(h, { action: 'delete', fileId: 'IDgone000001' }), { ok: true, deleted: true });
  assert.deepEqual(await call(h, { action: 'delete', fileId: 'x' }), { ok: false, error: 'bad_file_id' });
  assert.deepEqual(await call(h, { action: 'delete' }), { ok: false, error: 'no_fileId' });
});

test('status, setup and an unknown action answer as before', async () => {
  const W = world(), h = await load(W);
  assert.deepEqual(await call(h, { action: 'status' }), { ok: true, configured: true, updated_at: '2026-12-01T00:00:00Z' });
  assert.deepEqual(await call(h, { action: 'setup' }), { ok: true, invoicesRoot: W.inv, receiptsRoot: W.rcpt });
  assert.deepEqual(await call(h, { action: 'nothing' }), { ok: false, error: 'unknown_action' });
});

test('reconnecting Drive (oauth_exchange) is only for a signed-in CEO or GM; nothing is saved otherwise', async () => {
  const W = world(), h = await load(W);
  const ex = { action: 'oauth_exchange', clientId: 'other-client', clientSecret: 'other-secret', code: 'code-1', redirectUri: 'https://app.test/' };
  assert.deepEqual(await call(h, ex), { ok: false, error: 'email_required' }, 'the public key only');
  assert.deepEqual(await call(h, ex, 'forged-token'), { ok: false, error: 'email_required' }, 'a token Supabase Auth does not know');
  assert.deepEqual(await call(h, ex, 'tok-office'), { ok: false, error: 'forbidden' }, 'accounting');
  assert.deepEqual(await call(h, ex, 'tok-none'), { ok: false, error: 'forbidden' }, 'signed in, not registered');
  assert.equal(W.saved.length, 0, 'the connection is not replaced');
  assert.equal(W.log.filter(x => x.includes('oauth2.googleapis.com')).length, 0, 'Google is not asked either');
  assert.deepEqual(await call(h, ex, 'tok-gm'), { ok: true, saved: true });
  assert.deepEqual(await call(h, { ...ex, code: 'code-2' }, 'tok-ceo'), { ok: true, saved: true });
  assert.deepEqual(W.saved.map(x => [x.client_id, x.refresh_token]), [['other-client', 'rt-new'], ['other-client', 'rt-new']]);
  // Auth or the database not answering: unavailable (503, try again), not "sign in" — and nothing saved
  for (const [a, d] of [[true, false], [429, false], [false, true]]) {
    W.down(a, d);
    const r = await h(new Request('https://fn.test', { method: 'POST', headers: { authorization: 'Bearer tok-gm' }, body: JSON.stringify({ ...ex, code: 'code-3' }) }));
    assert.equal(r.status, 503);
    assert.deepEqual(await r.json(), { ok: false, error: 'db_unavailable' });
  }
  W.down(false, false);
  assert.equal(W.saved.length, 2);
  // Google gave a new connection but the database did not take it: said so (save_failed), not "saved"
  W.down(false, false, true);
  assert.deepEqual(await call(h, { ...ex, code: 'code-4' }, 'tok-ceo'), { ok: false, error: 'save_failed' });
  W.down(false, false);
  // status and setup stay as before (the app reads status before anyone signs in)
  assert.equal((await call(h, { action: 'status' })).configured, true);
});

test('the checks the handler uses', { skip: process.env.DRIVE_SYNC_IMPL === 'v13' }, () => {
  for (const p of ['LaLa/2026-12/inv_1796900000001.pdf', 'Waikiki_Five_Star_Poke/2026-12/inv_1.jpg', 'store/2026-12/rb_1.pdf']) assert.equal(safeStoragePath(p), p);
  for (const p of ['', '/a.pdf', 'a//b.pdf', 'a/./b.pdf', 'a/../b.pdf', 'a/b%2F.pdf', 'a b.pdf', 'x'.repeat(301), null]) assert.equal(safeStoragePath(p), null, String(p));
  assert.equal(folderName('  Test\nCrew\tA  '), 'Test Crew A');
  assert.equal(folderName('x'.repeat(100)).length, 80);
});
