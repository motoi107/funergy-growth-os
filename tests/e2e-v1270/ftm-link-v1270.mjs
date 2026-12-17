// v1270（UI案118）FTM連携管理：本物のブラウザ（Chromium）で、ふつうのログインから開いて表示を確かめる（PC とスマホ）。
// サーバーの RPC（public.ftm_link_*）は Playwright で合成データを返す（本番にはつながない）。
//   DATA_FILE=/tmp/v1269/e2e/data.json VENDOR_DIR=/tmp/e2e/vendor/node_modules CERT_DIR=/tmp/e2e/cert SS_REAL=1 node tests/perf/server.mjs &
//   SHOTS=/tmp/v1270/shots node tests/e2e-v1270/ftm-link-v1270.mjs
import fs from 'node:fs';
const { chromium } = await import('/opt/npm-tools/node_modules/playwright/index.mjs');
for (const k of Object.keys(process.env)) if (/proxy/i.test(k)) delete process.env[k];
const APP = process.env.APP || 'http://localhost:8080/';
const SHOTS = process.env.SHOTS || '';
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const ARGS = ['--host-resolver-rules=MAP tgbhgxzehzeouopklhje.supabase.co 127.0.0.1, MAP cdn.jsdelivr.net 127.0.0.1, MAP api.open-meteo.com 127.0.0.1, MAP archive-api.open-meteo.com 127.0.0.1', '--ignore-certificate-errors'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const ok = (name, cond, info) => { results.push({ name, ok: !!cond }); console.log((cond ? 'OK  ' : 'NG  ') + name + (info !== undefined ? '  ' + JSON.stringify(info).slice(0, 300) : '')); };
const GM = { loc: 'OFFICE', name: 'Yui Yano' };
const now = Date.now(), iso = m => new Date(now - m * 60000).toISOString();
const people = [];
const stores = ['F01', 'F02', 'F03', 'F04-A', 'F05'];
for (let i = 0; i < 40; i++) people.push({ empId: 'x' + i, key: i < 30 ? 'u' + i : null, name: 'Sample Person ' + i, store: stores[i % 5], support: i % 7 === 0 ? ['F02'] : [], empStatus: i % 13 === 0 ? '休職' : '在籍',
  link: i < 28 ? 'linked' : i < 30 ? 'link_wait' : i < 33 ? 'invited' : 'not_invited', registeredAt: i < 30 ? iso(900 - i) : null, detectedAt: i < 30 ? iso(898 - i) : null, masterAt: i < 30 ? iso(898 - i) : null,
  returnedAt: i < 30 ? iso(898 - i) : null, linkedAt: i < 28 ? iso(890 - i) : null, invitedAt: i >= 30 && i < 33 ? iso(60 * 24 * 10) : null, overdue: i >= 30 && i < 33, createdAt: iso(60 * 24 * 40) });
const DATA = {
  ok: true, role: 'gm', settings: { enabled: true, autoCreate: true, inviteDays: 7, notify: true }, lastRun: { at: iso(3), ok: true },
  link: { fresh: true, rosterAt: iso(3), people, ftmOnly: [{ key: 'u99', name: 'Sample Person 5', store: 'F01', state: 'review', reason: 'same_name_active', registeredAt: iso(50), detectedAt: iso(48) }] },
  requests: { fresh: true, items: [
    { kind: 'gas', ftmId: 'g1', plusId: null, empId: 'x1', store: 'F02', submittedAt: iso(60), sys: 'missing' },
    { kind: 'reimburse', ftmId: 'r1', plusId: 'wr:1', empId: 'x1', store: 'F02', submittedAt: iso(600), status: 'approved', steps: { approved: true }, sys: 'synced' },
    { kind: 'receipt', ftmId: 'ev1', plusId: 'rc:ev1', empId: 'x1', store: 'F02', submittedAt: iso(700), steps: { drive: true, imported: false }, sys: 'synced' } ] },
  alerts: [{ key: 'f:u99:review', kind: 'review', store: 'F01' }, { key: 'p:x29:link_wait', kind: 'link_wait', store: 'F05' }], notices: [{ at: iso(20), detail: { count: 2 } }]
};
async function device(tag, vp, mobile) {
  const dir = '/tmp/v1270/profile-' + tag; fs.rmSync(dir, { recursive: true, force: true });
  const opt = { headless: true, args: ARGS, ignoreHTTPSErrors: true, viewport: vp, locale: 'ja-JP', timezoneId: 'Pacific/Honolulu' };
  if (mobile) Object.assign(opt, { isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const ctx = await chromium.launchPersistentContext(dir, opt);
  const page = ctx.pages()[0] || await ctx.newPage();
  const errors = [], rpc = [];
  page.on('pageerror', e => errors.push(String(e.message || e).slice(0, 300)));
  page.on('dialog', d => d.accept().catch(() => {}));
  await page.route('**/rest/v1/rpc/ftm_link_*', async route => {
    const u = route.request().url(); rpc.push(u.split('/').pop());
    const body = /ftm_link_view/.test(u) ? DATA : /history/.test(u) ? [{ at: iso(48), what: 'review', by: 'システム', reason: 'same_name_active' }] : { ok: true, read: 0, sent: true };
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
  await page.goto(APP);
  await page.waitForFunction(() => document.querySelectorAll('#login-store-grid .store-btn').length > 2, null, { timeout: 120000 });
  await page.evaluate(s => loginPickLocation(s), GM.loc);
  await page.locator('#login-name-grid .store-btn', { hasText: GM.name }).first().click();
  const mail = await page.evaluate(() => { const m = document.getElementById('login-step-mail'); return !!(m && m.style.display !== 'none'); }).catch(() => false);
  if (mail) await page.click('#ml-pin');
  await page.fill('#login-pin-input', '1234'); await page.click('#login-pin-btn');
  await page.waitForFunction(() => { const a = document.getElementById('app-shell'); return a && getComputedStyle(a).display !== 'none' && document.getElementById('main-content').children.length > 0; }, null, { timeout: 120000 });
  await sleep(2500);
  return { ctx, page, errors, rpc };
}
const text = page => page.evaluate(() => document.getElementById('main-content').innerText);

// PC
{
  const d = await device('pc', { width: 1440, height: 900 });
  await d.page.evaluate(() => go('hiring')); await sleep(800);
  let tx = await text(d.page);
  ok('PC：ナビの名前は FTM連携管理', await d.page.evaluate(() => /FTM連携管理/.test(document.body.innerText)));
  ok('PC：メール認証が無いときは認証のボタン', /メールで認証/.test(tx), tx.slice(0, 200));
  await d.page.evaluate(() => { window._authSession = { access_token: 'synthetic', refresh_token: 'r', role: 'gm', emp_id: 'e2' }; renderPage('hiring'); });
  await sleep(1200);
  tx = await text(d.page);
  ok('PC：全体の件数', /40\s*在籍・休職/.test(tx) && /28\s*連携完了/.test(tx), tx.slice(0, 400));
  ok('PC：対応が要る人に要確認・紐付け待ち・期限切れの招待', /要確認/.test(tx) && /FTM紐付け待ち/.test(tx) && /招待済み・本人登録待ち/.test(tx));
  ok('PC：GM への知らせの経路', /経路：Funergy＋ の通知（宛先 GM）/.test(tx));
  ok('PC：横にはみ出さない', await d.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  if (SHOTS) await d.page.screenshot({ path: SHOTS + '/pc-all.png', fullPage: true });
  await d.page.locator('tr.ftml-click', { hasText: 'Sample Person 5' }).first().click(); await sleep(800);
  tx = await text(d.page);
  ok('PC：従業員の 4 段階と決めるボタン（GM）', /① FTM で本人登録/.test(tx) && /この社員に結ぶ/.test(tx) && /新しい社員として登録/.test(tx));
  ok('PC：記録（history）を読んだ', d.rpc.includes('ftm_link_history'));
  if (SHOTS) await d.page.screenshot({ path: SHOTS + '/pc-emp.png', fullPage: true });
  await d.page.evaluate(() => { _ftml.fKind = 'gas'; _ftml.fSys = 'missing'; ftmlSet('sub', 'req'); }); await sleep(400);
  tx = await text(d.page);
  ok('PC：申請タブの＋未着', /FTMで提出済み・＋未着/.test(tx));
  // 前の流れのタブ（入社履歴）がそのまま出る
  await d.page.evaluate(() => setHiringTab('main')); await sleep(800);
  tx = await text(d.page);
  ok('PC：入社履歴（前の採用・オンボーディング）が出る', /入社履歴（前の採用・オンボーディング）/.test(tx) && /新しい入社は FTM の招待から/.test(tx) && /パイプライン|進行中/.test(tx), tx.slice(0, 300));
  // 通知から開く
  await d.page.evaluate(() => { const n = { id: 'ftmlink:test', page: 'hiring', ftmTab: 'alert', toRoles: ['gm'] }; ftmlApplyNotifFocus(n); go('hiring'); }); await sleep(1000);
  tx = await text(d.page);
  ok('PC：通知から開くと対応が要る人を絞る', /通知から開きました/.test(tx) && /対応が要る人（2）/.test(tx), tx.slice(0, 600));
  ok('PC：エラーなし', d.errors.length === 0, d.errors);
  await d.ctx.close();
}
// スマホ
{
  const d = await device('sp', { width: 390, height: 844 }, true);
  await d.page.evaluate(() => { window._authSession = { access_token: 'synthetic', refresh_token: 'r', role: 'gm', emp_id: 'e2' }; go('hiring'); }); await sleep(1500);
  const tx = await text(d.page);
  ok('スマホ：全体が出る', /対応が要る人/.test(tx) && /連携完了/.test(tx), tx.slice(0, 200));
  ok('スマホ：ページが横にはみ出さない', await d.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), await d.page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]));
  if (SHOTS) await d.page.screenshot({ path: SHOTS + '/sp-all.png', fullPage: true });
  await d.page.evaluate(() => ftmlPick('f:u99')); await sleep(800);
  ok('スマホ：従業員の詳しく', /① FTM で本人登録/.test(await text(d.page)));
  ok('スマホ：詳しくでも横にはみ出さない', await d.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  if (SHOTS) await d.page.screenshot({ path: SHOTS + '/sp-emp.png', fullPage: true });
  ok('スマホ：エラーなし', d.errors.length === 0, d.errors);
  await d.ctx.close();
}
const ng = results.filter(r => !r.ok).length;
console.log(`\n${results.length - ng}/${results.length} OK`);
process.exit(ng ? 1 : 0);
