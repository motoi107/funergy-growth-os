// v1266（Moto 2026-12-10 09:20 HST「直してください」）: reconnecting Google Drive is only for an email sign-in of a CEO or GM. The app's
// own code (index.html) is run with stand-ins for the sign-in, the modal and the server: Google is not opened without a sign-in, the code
// from Google is exchanged only with the sign-in (secAuthCall to drive-sync, never the public key), and a lost sign-in keeps the code.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const cut = (from, to) => { const i = html.indexOf(from), j = html.indexOf(to, i); assert.ok(i >= 0 && j > i, from); return html.slice(i, j); };
const code = cut('function driveOAuthRoleOk(s)', '/* v764: IndexedDB の起動。') + cut('function secAuthNeedLogin(j, fresh, title, again, kind){', 'function secAuthErrText(j, kind){');

function app({ session = null, answer = { ok: true, saved: true } } = {}) {
  const log = [];
  const box = { innerHTML: '' };
  const ctx = {
    session, answer, log, box, stored: { drive_oauth_tmp: { clientId: 'cid', clientSecret: 'csec' } },
    location: { search: '?state=drive_oauth&code=CODE-1', href: 'https://app.test/', origin: 'https://app.test', pathname: '/' },
    history: { replaceState: () => log.push('replaceState') },
    URLSearchParams,
    document: { getElementById: id => (id === 'drive-oauth-result' ? box : null) },
    docVal: id => ({ 'drive-cid': 'cid', 'drive-csec': 'csec' })[id] || '',
    ls: k => ctx.stored[k], lsSet: (k, v) => { ctx.stored[k] = v; },
    driveRedirectUri: () => 'https://app.test/',
    secAuthEnsure: async () => ctx.session,
    secAuthLoginModal: (title, after, note) => { log.push('login'); ctx.after = after; ctx.note = note; },
    secAuthCall: async (fn, p) => { log.push(['call', fn, p.action, p.code]); return typeof ctx.answer === 'function' ? ctx.answer() : ctx.answer; },
    secAuthErrText: (j, kind) => 'forbidden:' + kind,
    driveSync: async a => { log.push(['driveSync', a]); return { ok: true }; },
    openModal: () => log.push('modal'), openDriveSetup: () => log.push('setup'),
    showToast: () => {}, alert: m => log.push(['alert', m]), escapeHtml: s => String(s), console,
  };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  return ctx;
}

test('back from Google without a sign-in: sign in first, then the same code is exchanged with the sign-in (never the public key)', async () => {
  const c = app();
  assert.equal(await vm.runInContext('checkDriveOAuthReturn()', c), true);
  assert.deepEqual(c.log.filter(x => x === 'login' || Array.isArray(x)), ['login'], 'nothing is sent before the sign-in');
  c.session = { access_token: 't', role: 'gm' };
  await c.after();
  assert.deepEqual(c.log.filter(Array.isArray), [['call', 'drive-sync', 'oauth_exchange', 'CODE-1'], ['driveSync', 'setup']]);
  assert.match(c.box.innerHTML, /連携が完了しました/);
  assert.equal(vm.runInContext('_driveOAuthPending', c), null, 'the code is used once');
  assert.equal(JSON.stringify(c.stored.drive_oauth_tmp), '{}', 'the client secret kept for the trip is cleared');
  assert.ok(!/driveSync\('oauth_exchange'/.test(html), 'the public-key call is gone from the app');
});

test('a sign-in that ran out on the way: asked again, the code kept; a refusal (not GM or CEO) is shown, nothing saved', async () => {
  let first = true;
  const c = app({ session: { access_token: 'old', role: 'ceo' }, answer: () => (first ? (first = false, { ok: false, error: 'email_required' }) : { ok: true, saved: true }) });
  await vm.runInContext('checkDriveOAuthReturn()', c);
  assert.equal(c.log.filter(x => x === 'login').length, 1);
  assert.equal(vm.runInContext('_driveOAuthPending && _driveOAuthPending.code', c), 'CODE-1', 'kept for after the sign-in');
  await c.after();
  assert.match(c.box.innerHTML, /連携が完了しました/);
  const d = app({ session: { access_token: 't', role: 'office' }, answer: { ok: false, error: 'forbidden' } });
  await vm.runInContext('checkDriveOAuthReturn()', d);
  assert.match(d.box.innerHTML, /連携に失敗しました[\s\S]*forbidden:drive/);
  assert.ok(!d.log.some(x => Array.isArray(x) && x[0] === 'driveSync'), 'no setup after a refusal');
});

test('the server not answering (db_unavailable): the code is kept and the same exchange can be tried again; the sign-in screen speaks of Drive', async () => {
  let n = 0;
  const c = app({ session: { access_token: 't', role: 'gm' }, answer: () => (++n === 1 ? { ok: false, error: 'db_unavailable' } : { ok: true, saved: true }) });
  await vm.runInContext('checkDriveOAuthReturn()', c);
  assert.match(c.box.innerHTML, /もう一度/);
  assert.equal(vm.runInContext('_driveOAuthPending && _driveOAuthPending.code', c), 'CODE-1', 'not thrown away: no new consent at Google');
  await vm.runInContext('driveOAuthExchange()', c);
  assert.match(c.box.innerHTML, /連携が完了しました/);
  assert.deepEqual(c.log.filter(x => Array.isArray(x) && x[0] === 'call').map(x => x[3]), ['CODE-1', 'CODE-1']);
  // the connection itself cut (the call throws): the same, try again with the same code
  const x = app({ session: { access_token: 't', role: 'gm' }, answer: () => { throw new TypeError('Failed to fetch'); } });
  await vm.runInContext('checkDriveOAuthReturn()', x);
  assert.match(x.box.innerHTML, /もう一度/);
  assert.equal(vm.runInContext('_driveOAuthPending && _driveOAuthPending.code', x), 'CODE-1');
  const d = app();
  await vm.runInContext('checkDriveOAuthReturn()', d);
  assert.match(d.note, /Google Drive 連携の設定し直しは、メールで認証した GM・CEO だけ/);
  // the client ID and secret kept for the trip to Google stay on this device (never sent to the cloud copy)
  assert.match(html, /var LS_LOCAL_ONLY = \[[^\]]*'drive_oauth_tmp'[^\]]*\]/);
});

test('going to Google: only after an email sign-in, and not for a role that is not GM or CEO', async () => {
  const c = app();
  await vm.runInContext('startDriveOAuth()', c);
  assert.deepEqual(c.log, ['login']);
  assert.equal(c.location.href, 'https://app.test/', 'Google is not opened');
  const o = app({ session: { access_token: 't', role: 'office' } });
  await vm.runInContext('startDriveOAuth()', o);
  assert.deepEqual(o.log, [['alert', 'forbidden:drive']]);
  assert.equal(o.location.href, 'https://app.test/');
  const g = app({ session: { access_token: 't', role: 'gm' } });
  await vm.runInContext('startDriveOAuth()', g);
  assert.match(g.location.href, /^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?client_id=cid&.*state=drive_oauth$/);
});

test('v1266: APP_VERSION and SW_BUILD agree; the setup screen says who can reconnect', () => {
  const v = /const APP_VERSION = '(\d+)'/.exec(html)[1];
  assert.ok(Number(v) >= 1266, v);   // v1267 からはそれ以上（版が上がっても Drive の決まりは同じ）
  assert.match(fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8'), new RegExp("const SW_BUILD = '" + v + "';"));
  assert.ok(html.includes('設定し直しは、メールで認証した GM・CEO だけです'));
  assert.ok(html.includes("if (kind === 'drive') return t('このメールのアカウントでは Drive 連携を設定し直せません"));
});
