// v1260（UI案113・Moto さん 12/7 12:48 HST）：棚卸しの対象月・25日からの入力・GM の前倒しを、本物のブラウザ（Chromium）の
// ふつうの画面の操作で確かめ、画面の表示と実際の保存先（この端末・模擬サーバーのクラウド）を照らす。合成データだけ（本番にはつながない）。
//   node tests/perf/gen-data.mjs /tmp/v1260/e2e/base.json 2026-12-01
//   node tests/e2e-v1246/data-v1246.mjs /tmp/v1260/e2e/base.json /tmp/v1260/e2e/data.json
//   DATA_FILE=/tmp/v1260/e2e/data.json VENDOR_DIR=/tmp/e2e/vendor/node_modules CERT_DIR=/tmp/e2e/cert SS_REAL=1 RLS_IU=1 node tests/perf/server.mjs &
//   SHOTS=/tmp/v1260/shots node tests/e2e-v1260/inventory-month-v1260.mjs /tmp/v1260/e2e-result.json
// 時計：ブラウザは Playwright の clock（ハワイ時間）、関数 secure-state は模擬サーバーの /__ss_now（同じ時刻）。
// RLS_IU=1：SQL 20261227090000 のあと（公開の鍵では inv_unlock を書けない）。
import fs from 'node:fs';
const { chromium } = await import('/opt/npm-tools/node_modules/playwright/index.mjs');
for (const k of Object.keys(process.env)) if (/proxy/i.test(k)) delete process.env[k];
const APP = process.env.APP || 'http://localhost:8080/';
const BASE = APP.replace(/\/$/, '');
const OUT = process.argv[2] || '';
const SHOTS = process.env.SHOTS || '';
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const ARGS = ['--host-resolver-rules=MAP tgbhgxzehzeouopklhje.supabase.co 127.0.0.1, MAP cdn.jsdelivr.net 127.0.0.1, MAP api.open-meteo.com 127.0.0.1, MAP archive-api.open-meteo.com 127.0.0.1', '--ignore-certificate-errors'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [], allErrors = [];
const ok = (name, cond, info) => { results.push({ name, ok: !!cond, info: info === undefined ? null : info }); console.log((cond ? 'OK  ' : 'NG  ') + name + (info !== undefined ? '  ' + JSON.stringify(info).slice(0, 400) : '')); };
const SL = { loc: 'F02', name: 'Uma Doi' }, GM = { loc: 'OFFICE', name: 'Yui Yano' }, CEO = { loc: 'OFFICE', name: 'Wes Endo' };
// ハワイ時間（UTC-10・夏時間なし）
const hst = s => new Date(s + '-10:00');
await fetch(BASE + '/__reset').catch(() => {});

async function serverClock(d) { await fetch(BASE + '/__ss_now?ms=' + d.getTime()); }
let devN = 0;
async function device(tag, when, vp, mobile) {
  const dir = '/tmp/v1260/profile-' + tag + '-' + (++devN); fs.rmSync(dir, { recursive: true, force: true });
  const opt = { headless: true, args: ARGS, ignoreHTTPSErrors: true, viewport: vp || { width: 1366, height: 900 }, locale: 'ja-JP', timezoneId: 'Pacific/Honolulu', acceptDownloads: true };
  if (mobile) Object.assign(opt, { isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const ctx = await chromium.launchPersistentContext(dir, opt);
  await ctx.clock.install({ time: when });   // ここから時間は流れる（setSystemTime で飛ばす）
  await serverClock(when);
  const page = ctx.pages()[0] || await ctx.newPage();
  const errors = [], dialogs = [];
  page.on('pageerror', e => { errors.push(String(e.message || e).slice(0, 300)); allErrors.push(tag + ': ' + String(e.message || e).slice(0, 300)); });
  page.on('dialog', d => { dialogs.push(d.message()); d.accept().catch(() => {}); });
  await page.goto(APP);
  await page.waitForFunction(() => document.querySelectorAll('#login-store-grid .store-btn').length > 2, null, { timeout: 120000 });
  return { ctx, page, errors, dialogs };
}
async function jump(page, when) { await page.clock.setSystemTime(when); await serverClock(when); }
async function login(page, who) {
  await page.evaluate(s => loginPickLocation(s), who.loc);
  await page.locator('#login-name-grid .store-btn', { hasText: who.name }).first().click();
  const mail = await page.evaluate(() => { const m = document.getElementById('login-step-mail'); return !!(m && m.style.display !== 'none'); }).catch(() => false);
  if (mail) await page.click('#ml-pin');
  await page.fill('#login-pin-input', '1234'); await page.click('#login-pin-btn');
  await page.waitForFunction(() => { const a = document.getElementById('app-shell'); return a && getComputedStyle(a).display !== 'none' && document.getElementById('main-content').children.length > 0; }, null, { timeout: 120000 });
  await page.waitForFunction(() => window._heavyPending === false && !window._uxOpsBusy, null, { timeout: 120000, polling: 100 });
  await sleep(1500);
}
// 読み込み直し（この端末にログインが残っていればそのまま、無ければ同じ人で入り直す。端末のデータは残る）
async function reloadAs(page, who) {
  await page.reload();
  await page.waitForFunction(() => { const a = document.getElementById('app-shell'); const lg = document.querySelectorAll('#login-store-grid .store-btn').length > 2; return (a && getComputedStyle(a).display !== 'none' && document.getElementById('main-content').children.length > 0) || lg; }, null, { timeout: 120000 });
  const inApp = await page.evaluate(() => { const a = document.getElementById('app-shell'); return !!(a && getComputedStyle(a).display !== 'none'); });
  if (!inApp) await login(page, who);
  await page.waitForFunction(() => window._heavyPending === false && !window._uxOpsBusy, null, { timeout: 120000, polling: 100 });
  await sleep(1500);
}
async function shot(page, name, full) { if (SHOTS) await page.screenshot({ path: SHOTS + '/' + name + '.png', fullPage: !!full }).catch(() => {}); }
// クラウド（模擬サーバー）の行。公開の鍵で読む（inv_unlock も読める）
const srv = (page, key) => page.evaluate(async k => {
  const r = await fetch(SUPABASE_URL + '/rest/v1/app_state?select=key,value,updated_at&key=eq.' + encodeURIComponent(k), { headers: supaHeaders() });
  const j = await r.json(); return j && j[0] ? j[0].value : null;
}, key);
const srvKeys = (page, like) => page.evaluate(async l => {
  const r = await fetch(SUPABASE_URL + '/rest/v1/app_state?select=key&key=like.' + encodeURIComponent(l), { headers: supaHeaders() });
  const j = await r.json(); return Array.isArray(j) ? j.map(x => x.key) : null;
}, like);
async function waitFor(fn, ms) { const t0 = Date.now(); let v; while (Date.now() - t0 < (ms || 20000)) { v = await fn(); if (v) return v; await sleep(400); } return v; }
async function toInv(page, sid) {
  await page.evaluate(s => { _soloSel['inventory'] = s; if (curPage === 'inventory') renderPage('inventory'); else go('inventory'); }, sid);
  await sleep(900);
  await page.waitForSelector('#inv-month-band', { timeout: 30000 });
}
const band = page => page.evaluate(() => {
  const b = document.getElementById('inv-month-band'); if (!b) return null;
  const sub = document.getElementById('inv-target-ym'), fin = document.getElementById('inv-finalize-btn');
  const ins = [...document.querySelectorAll('#main-content input[oninput^="setInvCount("]')];
  return { store: b.getAttribute('data-store'), ym: b.getAttribute('data-ym'), lock: b.getAttribute('data-lock'), text: b.innerText.replace(/\s+/g, ' ').trim(),
    sub: sub ? sub.getAttribute('data-ym') : null, finYm: fin ? (/'(\d{4}-\d{2})'\)/.exec(fin.getAttribute('onclick') || '') || [])[1] : null, finDisabled: fin ? fin.disabled : null,
    inputs: ins.length, inputYms: [...new Set(ins.map(i => (/'(\d{4}-\d{2})'\)$/.exec(i.getAttribute('oninput')) || [])[1]))],
    unlockBtn: !!document.getElementById('inv-unlock-btn'), relockBtn: !!document.getElementById('inv-relock-btn'), label: (document.getElementById('inv-autosave') || {}).textContent || '' };
});
const qtyIn = (page, sid, code) => page.locator(`#main-content input[oninput^="setInvCount('${sid}',${code},"]`).first();
async function type(page, sid, code, v) { const i = qtyIn(page, sid, code); await i.click(); await i.fill(String(v)); const lab = await page.evaluate(() => (document.getElementById('inv-autosave') || {}).textContent || ''); await sleep(350); await page.evaluate(() => document.activeElement && document.activeElement.blur()); await sleep(200); return lab; }
const local = (page, k) => page.evaluate(k => ls(k, null), k);
const localKeys = (page, re) => page.evaluate(src => Object.keys(localStorage).filter(k => new RegExp(src).test(k)), re);
const nav = async (page, d) => { await page.locator('#inv-month-band > div:first-child > button').nth(d < 0 ? 0 : 1).click(); await sleep(700); };
const counted = obj => { const o = {}; for (const [k, v] of Object.entries(obj || {})) if (k !== '_at' && v !== null && typeof v !== 'object') o[k] = Number(v); return o; };

// ============== ① 12月24日 23:58 → 25日 0:00（Tenkichi 相当の F02・店長・PC） ==============
let d = await device('sl-1224', hst('2026-12-24T23:58:00'));
let page = d.page;
await login(page, SL);
ok('アプリの版が 1260 以上', Number(await page.evaluate(() => APP_VERSION)) >= 1260, await page.evaluate(() => APP_VERSION));
await toInv(page, 'F02');
let b = await band(page);
ok('①12/24 に開くと前月（11月分）・入力できる', b.ym === '2026-11' && b.lock === 'open' && b.sub === '2026-11' && b.finYm === '2026-11' && /2026年11月分/.test(b.text) && b.inputYms.join() === '2026-11', b);
await nav(page, 1);
b = await band(page);
ok('①12/24：12月分はロック（12月25日（金）0:00 から・あと 1 日）・入力欄なし・確定できない', b.ym === '2026-12' && b.lock === 'locked' && /12月25日（金） 0:00（ハワイ時間）から入力できます/.test(b.text) && /あと 1 日/.test(b.text) && b.inputs === 0 && b.finDisabled === true, b);
ok('①店長には前倒しのボタンがない（GM に頼む案内）', !b.unlockBtn && /GM に前倒しを頼んでください/.test(b.text), b.text.slice(0, 200));
await shot(page, '01-1224-locked-pc');
// 書く関数を直接呼んでも書かない（下書き・自動保存・確定の道）
await page.evaluate(() => { setInvCount('F02', 10001, 5, '2026-12'); setInvTop('F02', 'purchase', '100', '2026-12'); });
d.dialogs.length = 0;
await page.evaluate(() => saveInventory('F02', '2026-12'));
await sleep(300);
ok('①12/24：12月分へ書く道（数量・表紙・確定）はすべて書かない', !(await local(page, 'inv_count_F02_2026-12')) && !(await local(page, 'inv_top_F02_2026-12')) && !(await page.evaluate(() => invSnapForYm('F02', '2026-12'))), await localKeys(page, '^inv_.*F02_2026-12'));
ok('①確定を押すと「12月25日（金） 0:00（ハワイ時間）から」と出る', d.dialogs.some(m => /12月25日（金） 0:00（ハワイ時間）から入力・確定できます/.test(m)), d.dialogs);
ok('①保存の印は「保存していません（12月分は入力開始前）」', /保存していません（12月分は入力開始前）/.test((await band(page)).label), (await band(page)).label);
// 0:00 をまたぐ（読み込み直さない）
await jump(page, hst('2026-12-25T00:00:05'));
const opened = await waitFor(async () => { const x = await band(page); return x && x.lock === 'open' ? x : null; }, 35000);
ok('①25日 0:00 を過ぎると、開いたままの画面が入力できる 12月分に変わる（読み込み直しなし）', opened && opened.ym === '2026-12' && opened.inputs > 0 && opened.inputYms.join() === '2026-12' && opened.finDisabled === false, opened);
await type(page, 'F02', 10001, 3);
ok('①25日：入れた数は 12月分（inv_count_F02_2026-12）に保存', counted(await local(page, 'inv_count_F02_2026-12'))['10001'] === 3 && /自動保存 12月分/.test((await band(page)).label), [await local(page, 'inv_count_F02_2026-12'), (await band(page)).label]);
ok('①25日：12月分はクラウドにも', !!(await waitFor(async () => counted(await srv(page, 'inv_count_F02_2026-12'))['10001'] === 3, 40000)));
await shot(page, '02-1225-open-pc');
await d.ctx.close();

// ============== ③ 入力中に月をまたぐ（12/31 23:58 → 1/1 0:02・同じ画面） ==============
d = await device('sl-1231', hst('2026-12-31T23:58:00'));
page = d.page;
await login(page, SL);
await toInv(page, 'F02');
b = await band(page);
ok('③12/31 に開くと 12月分（当月分）・クラウドの数（3）が出る', b.ym === '2026-12' && b.lock === 'open' && /当月分/.test(b.text) && (await qtyIn(page, 'F02', 10001).inputValue()) === '3', b);
await type(page, 'F02', 10004, 12);
await jump(page, hst('2027-01-01T00:02:00'));
await sleep(500);
const lab31 = await type(page, 'F02', 10007, 2);
const c31 = counted(await local(page, 'inv_count_F02_2026-12'));
ok('③1/1 0:02 に入れた数も 12月分に残る（10001・10004・10007）', c31['10001'] === 3 && c31['10004'] === 12 && c31['10007'] === 2, c31);
ok('③この端末に 2027-01 の棚卸しのキーは作らない', (await localKeys(page, '^(inv_count|inv_top|inv_price)_F02_2027-01')).length === 0, await localKeys(page, '2027-01'));
ok('③保存の印は「自動保存 12月分 00:02」', /自動保存 12月分 00:02/.test(lab31), lab31);
const s31 = await waitFor(async () => { const v = counted(await srv(page, 'inv_count_F02_2026-12')); return v['10004'] === 12 && v['10007'] === 2 ? v : null; }, 40000);
ok('③1月になってから同期しても、クラウドでも 12月分に', !!s31, s31);
await d.ctx.close();

// ============== ② 12/31 に数えて 1/1 に入力（スマホ・新しく開く） ==============
d = await device('sl-0101-sp', hst('2027-01-01T09:00:00'), { width: 390, height: 844 }, true);
page = d.page;
await login(page, SL);
await toInv(page, 'F02');
b = await band(page);
ok('②1/1 に開くと「2026年12月分・前月分（月末の棚卸し）」', b.ym === '2026-12' && b.sub === '2026-12' && b.lock === 'open' && /2026年12月分/.test(b.text) && /前月分（月末の棚卸し）/.test(b.text) && b.inputYms.join() === '2026-12' && b.finYm === '2026-12', b);
ok('②スマホ（390px）で横にはみ出さない', await page.evaluate(() => document.scrollingElement.scrollWidth <= window.innerWidth + 1), await page.evaluate(() => [document.scrollingElement.scrollWidth, window.innerWidth]));
await shot(page, '03-0101-dec-sp');
await type(page, 'F02', 10002, 1.5);
await type(page, 'F02', 10009, 1);
await waitFor(async () => { const v = counted(await srv(page, 'inv_count_F02_2026-12')); return v['10002'] === 1.5 && v['10009'] === 1; }, 40000);
await reloadAs(page, SL);
await toInv(page, 'F02');
b = await band(page);
const shown = {}; for (const c of [10001, 10002, 10004, 10007, 10009]) shown[c] = await qtyIn(page, 'F02', c).inputValue();
ok('②読み込み直しても 12月分・入れた数がそのまま出る', b.ym === '2026-12' && JSON.stringify(shown) === JSON.stringify({ 10001: '3', 10002: '1.5', 10004: '12', 10007: '2', 10009: '1' }), [b.ym, shown]);
// 確定（ボタン）
d.dialogs.length = 0;
await page.locator('#inv-finalize-btn').click();
await sleep(1500);
const snap = await page.evaluate(() => invSnapForYm('F02', '2026-12'));
const want = await page.evaluate(() => { const P = {}; getIngredients().forEach(i => { P[i.code] = Number(i.price) || 0; }); const Q = { 10001: 3, 10002: 1.5, 10004: 12, 10007: 2, 10009: 1 }; let s = 0; for (const k in Q) s += Q[k] * P[k]; return Math.round(s * 100) / 100; });
ok('②確定は 12月分の記録（ym 2026-12）・金額が入れた数どおり', snap && snap.ym === '2026-12' && Math.abs(Number(snap.grand) - want) < 0.01, snap ? { ym: snap.ym, grand: snap.grand, want } : null);
const fcDec = await local(page, 'fc_monthly_F02_2026-12');
ok('②原価の月（fc_monthly）も 12月分', !!fcDec && !(await local(page, 'fc_monthly_F02_2027-01')), [!!fcDec]);
const cloudHist = await waitFor(async () => { const v = await srv(page, 'spl_inv_hist_F02_2026-12'); return v ? v : null; }, 40000);
ok('②クラウドの確定の記録も 12月分（spl_inv_hist_F02_2026-12）', !!cloudHist, cloudHist ? Object.keys(cloudHist).slice(0, 5) : null);
// 業者別の集計・出力の月
const vend = await page.evaluate(() => { const v = invStoreVendorData('F02', 2026, 11); return v ? Object.fromEntries(Object.entries(v.byVendor).map(([k, x]) => [k, Math.round(x.total * 100) / 100])) : null; });
const vendJan = await page.evaluate(() => invStoreVendorData('F02', 2027, 0));
ok('②業者別の集計は 12月分に入り、1月分には無い', vend && Math.abs(Object.values(vend).reduce((a, x) => a + x, 0) - want) < 0.01 && vendJan === null, vend);
await page.evaluate(() => { _invExpMonth = 0; openInvExportModal(); }); await sleep(500);
const expLabel0 = await page.evaluate(() => document.getElementById('modal-body').innerText.match(/\d{4}年\d{1,2}月/));
await page.locator('#modal-body button[onclick="setInvExpMonth(-1)"]').click(); await sleep(400);
const expLabel = await page.evaluate(() => document.getElementById('modal-body').innerText.match(/\d{4}年\d{1,2}月/));
ok('②棚卸 Excel 出力は今のまま今月（2027年1月）から開き（UI案113 の 5＝B）、‹ で 2026年12月', expLabel0 && expLabel0[0] === '2027年1月' && expLabel && expLabel[0] === '2026年12月', [expLabel0 && expLabel0[0], expLabel && expLabel[0]]);
await page.evaluate(() => { const c = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { window.__dlName = this.download; return c.apply(this, arguments); }; });
const dl = page.waitForEvent('download', { timeout: 15000 }).catch(() => null);
await page.locator(`#modal-body button[onclick^="invExpStore('F02'"]`).first().click().catch(() => {});
const file = await dl;
let xls = '';
if (file) { const p = await file.path(); xls = p ? fs.readFileSync(p, 'utf8') : ''; }
const dlName = await page.evaluate(() => window.__dlName || '');
const vendA = vend ? Object.entries(vend).map(([v, t]) => [v, t.toFixed(2)]) : [];
ok('②出力したファイルは 12月分（名前・見出しの月・業者別の金額）', !!file && /_2026-12\.xls$/.test(dlName) && /2026年12月/.test(xls) && !/2027年1月/.test(xls) && vendA.every(([v, t]) => xls.includes(v) && xls.includes(String(Number(t)))), [dlName, xls.length, (xls.match(/\d{4}年\d{1,2}月/g) || []).slice(0, 4)]);
await page.evaluate(() => closeModalDirect()); await sleep(300);
const k27 = await srvKeys(page, '%F02_2027-01%');
const k27inv = (k27 || []).filter(k => /^(inv_|spl_inv_hist_|fc_monthly_)/.test(k));
ok('②1月分には数量も下書きも作らない（クラウドに F02 の 2027-01 の棚卸しのキーなし）', Array.isArray(k27) && k27inv.length === 0 && (await localKeys(page, '^(inv_|spl_inv_hist_|fc_monthly_).*F02_2027-01')).length === 0, k27inv);
await nav(page, 1);
b = await band(page);
ok('②1月分は 1月25日（月）まで鍵（あと 24 日）・入力欄なし', b.ym === '2027-01' && b.lock === 'locked' && /1月25日（月） 0:00（ハワイ時間）から入力できます/.test(b.text) && /あと 24 日/.test(b.text) && b.inputs === 0, b);
ok('②次の月（2月）へは進めない（› が押せない）', await page.evaluate(() => document.querySelectorAll('#inv-month-band > div:first-child > button')[1].disabled), null);
await shot(page, '04-0101-jan-locked-sp');
await d.ctx.close();

// ============== ④ 1/10：GM が F02 の 1月分だけ前倒し ==============
const T10 = hst('2027-01-10T10:00:00');
const sl = await device('sl-0110', T10);
await login(sl.page, SL);
await toInv(sl.page, 'F02');
b = await band(sl.page);
ok('④1/10 に開くと 12月分（確定済み）', b.ym === '2026-12' && b.lock === 'done', b);
await nav(sl.page, 1);
b = await band(sl.page);
ok('④前倒しの前：店長の 1月分はロック・解除のボタンなし', b.ym === '2027-01' && b.lock === 'locked' && !b.unlockBtn, b);
const slTry = await sl.page.evaluate(async () => { const a = await ssCall({ action: 'inv_unlock', store: 'F02', ym: '2027-01', on: true, reason: 'x' }); const b2 = await ssCall({ action: 'inv_unlock', store: 'F01', ym: '2027-01', on: true }); return [a.status || (a.j && a.j.error) || a, b2.status || (b2.j && b2.j.error) || b2]; });
ok('④店長が関数で解除しようとしても断られる（A店・B店とも 403）', slTry.every(x => x === 403 || x === 'forbidden'), slTry);
const rest = await sl.page.evaluate(async () => { const r = await fetch(SUPABASE_URL + '/rest/v1/app_state', { method: 'POST', headers: Object.assign({}, supaHeaders(), { 'content-type': 'application/json', Prefer: 'resolution=merge-duplicates' }), body: JSON.stringify([{ key: 'inv_unlock', value: { 'F02|2027-01': { on: true, _at: Date.now(), by: 'x' } } }]) }); return r.status; });
ok('④公開の鍵で inv_unlock を直接書いても断られる（401）', rest === 401, rest);

const ceo = await device('ceo-0110', T10);
await login(ceo.page, CEO);
await toInv(ceo.page, 'F02'); await nav(ceo.page, 1);
b = await band(ceo.page);
const ceoTry = await ceo.page.evaluate(async () => { const r = await ssCall({ action: 'inv_unlock', store: 'F02', ym: '2027-01', on: true }); return r.status || (r.j && r.j.error) || r; });
ok('④CEO にも前倒しのボタンはなく、関数も断る（UI案113 の 1＝A・GM だけ）', b.ym === '2027-01' && b.lock === 'locked' && !b.unlockBtn && ceoTry === 403, [b.unlockBtn, ceoTry]);
await ceo.ctx.close();

const gm = await device('gm-0110', T10);
await login(gm.page, GM);
await toInv(gm.page, 'F02');
await nav(gm.page, 1);
b = await band(gm.page);
const f02name = await gm.page.evaluate(() => (STORES.find(s => s.id === 'F02') || {}).name);
ok('④GM には「（店）の 1月分を前倒しで開く」', b.ym === '2027-01' && b.lock === 'locked' && b.unlockBtn && new RegExp(f02name + ' の 1月分を前倒しで開く').test(b.text), b.text.slice(0, 300));
await gm.page.locator('#inv-unlock-btn').click(); await sleep(400);
await shot(gm.page, '05-0110-gm-confirm-pc');
await gm.page.fill('#inv-ul-reason', '年始の休業前に数えるため');
await gm.page.locator('#inv-ul-go').click();
const early = await waitFor(async () => { const x = await band(gm.page); return x && x.lock === 'early' ? x : null; }, 20000);
ok('④GM の画面は「前倒しで入力できます」（だれ・いつ・理由）', early && /前倒しで入力できます/.test(early.text) && /GM Yui Yano が 1\/10 10:00 に開きました（理由：年始の休業前に数えるため）/.test(early.text) && early.relockBtn, early && early.text.slice(0, 400));
await shot(gm.page, '06-0110-gm-early-pc');
const rec = (await srv(gm.page, 'inv_unlock') || {})['F02|2027-01'];
ok('④クラウドの記録：F02|2027-01・GM・だれとロールと時刻は関数が書く', rec && rec.on === true && rec.by === 'Yui Yano' && rec.role === 'gm' && rec.at === T10.toISOString() && rec.reason === '年始の休業前に数えるため', rec);
const all = await srv(gm.page, 'inv_unlock');
ok('④ほかの店・月の記録はない（F01|2027-01・F02|2027-02 なし）', all && !all['F01|2027-01'] && !all['F02|2027-02'] && Object.keys(all).filter(k => !/^(log:|_)/.test(k)).length === 1, Object.keys(all || {}));
const feb = await gm.page.evaluate(async () => { const r = await ssCall({ action: 'inv_unlock', store: 'F02', ym: '2027-02', on: true }); return [invLockState('F02', '2027-02').locked, r.status || (r.j && r.j.error)]; });
ok('④A店の 2月分はロックのまま（GM でも来月は前倒しできない）', feb[0] === true && (feb[1] === 409 || feb[1] === 'state'), feb);
await toInv(gm.page, 'F01');
b = await band(gm.page);
ok('④店を F01 に変えると F01 の決まりの月（12月分）から', b.store === 'F01' && b.ym === '2026-12', b);
await nav(gm.page, 1);
b = await band(gm.page);
ok('④B店（F01）の 1月分はロックのまま', b.store === 'F01' && b.ym === '2027-01' && b.lock === 'locked' && b.inputs === 0, b);
const ssStat = await (await fetch(BASE + '/__ss')).json();
ok('④アプリは inv_unlock を公開の鍵で書こうとしない（関数だけ）', (ssStat.anonIu || 0) === 1, ssStat);   // 1 は上の「直接書いて断られる」の確かめの分

// 店長：読み込み直すと 1月分が入力できる（別の端末の前倒し）
await reloadAs(sl.page, SL);
await toInv(sl.page, 'F02');
b = await band(sl.page);
ok('④店長が読み込み直すと、開くのは決まりの月（12月分）のまま', b.ym === '2026-12', b);
await nav(sl.page, 1);
b = await band(sl.page);
ok('④店長も 1月分を選んで入力できる（前倒しの帯・元に戻すボタンはない）', b.ym === '2027-01' && b.lock === 'early' && b.inputs > 0 && b.inputYms.join() === '2027-01' && !b.relockBtn && /GM Yui Yano が 1\/10 10:00 に開きました/.test(b.text), b);
await type(sl.page, 'F02', 10001, 4);
ok('④1月分の数は 1月分（inv_count_F02_2027-01）に', counted(await local(sl.page, 'inv_count_F02_2027-01'))['10001'] === 4 && counted(await local(sl.page, 'inv_count_F02_2026-12'))['10001'] === 3, [await local(sl.page, 'inv_count_F02_2027-01')]);
ok('④1月分はクラウドにも', !!(await waitFor(async () => counted(await srv(sl.page, 'inv_count_F02_2027-01'))['10001'] === 4, 40000)));
await shot(sl.page, '07-0110-sl-early-pc');
// UI案113 の 4（Moto さん 12/7「毎月1〜19日」）：1〜19 日は 1月分の下書きがあっても開かない・「続ける」も出さない。20 日からは続き
await reloadAs(sl.page, SL);
await toInv(sl.page, 'F02');
b = await band(sl.page);
ok('④1/10 に開き直すと、1月分の下書きがあっても決まりの 12月分（「続ける」も出さない）', b.ym === '2026-12' && !(await sl.page.$('#inv-drafts')), [b.ym, !!(await sl.page.$('#inv-drafts'))]);
await jump(sl.page, hst('2027-01-20T09:00:00'));
await reloadAs(sl.page, SL);
await toInv(sl.page, 'F02');
b = await band(sl.page);
ok('④1/20 に開き直すと、この端末の 1月分（未確定）の続きを開く', b.ym === '2027-01' && b.lock === 'early' && /この端末で入力していた 1月分（未確定）の続きを開いています/.test(b.text) && (await qtyIn(sl.page, 'F02', 10001).inputValue()) === '4', b.text.slice(0, 300));
await shot(sl.page, '07b-0120-sl-resume-pc');
await gm.ctx.close();

// ============== ⑤ 別の端末（GM のスマホ）で同じ状態・記録・元に戻す ==============
const gs = await device('gm-0110-sp', hst('2027-01-10T10:30:00'), { width: 390, height: 844 }, true);
await login(gs.page, GM);
await toInv(gs.page, 'F02');
await nav(gs.page, 1);
b = await band(gs.page);
ok('⑤別の端末でも F02 の 1月分は前倒し中（同じ記録）', b.ym === '2027-01' && b.lock === 'early' && /GM Yui Yano が 1\/10 10:00 に開きました/.test(b.text) && b.relockBtn, b.text.slice(0, 300));
ok('⑤スマホ（390px）で横にはみ出さない', await gs.page.evaluate(() => document.scrollingElement.scrollWidth <= window.innerWidth + 1), await gs.page.evaluate(() => [document.scrollingElement.scrollWidth, window.innerWidth]));
await shot(gs.page, '08-0110-gm-early-sp');
await gs.page.evaluate(() => invUnlockLog('F02', '2027-01')); await sleep(400);
const logTxt = await gs.page.evaluate(() => document.body.innerText);
ok('⑤記録の画面に「開いた・Yui Yano・理由」', /Yui Yano/.test(logTxt) && /年始の休業前に数えるため/.test(logTxt), null);
await shot(gs.page, '09-0110-log-sp');
await gs.page.evaluate(() => closeModalDirect()); await sleep(300);
await gs.page.locator('#inv-relock-btn').click(); await sleep(400);
await gs.page.locator('#inv-ul-go').click();
const relocked = await waitFor(async () => { const x = await band(gs.page); return x && x.lock === 'locked' ? x : null; }, 20000);
ok('⑤GM が元に戻すと 1月分は再びロック', relocked && relocked.ym === '2027-01' && relocked.inputs === 0, relocked);
const rec2 = (await srv(gs.page, 'inv_unlock') || {});
const logs = Object.entries(rec2).filter(([k]) => /^log:/.test(k)).map(([, v]) => v);
ok('⑤クラウドの記録：on false・記録は 2 件（開いた・元に戻した）', rec2['F02|2027-01'] && rec2['F02|2027-01'].on === false && logs.length === 2, [rec2['F02|2027-01'], logs.length]);
// 店長の画面：開いたままでも見張りで鍵に変わる（クラウドから取り込んだあと）
await reloadAs(sl.page, SL);
await toInv(sl.page, 'F02'); await nav(sl.page, 1);
b = await band(sl.page);
ok('⑤店長の端末も 1月分はロック・入れた数は消さない（クラウドに 4 のまま）', b.ym === '2027-01' && b.lock === 'locked' && b.inputs === 0 && counted(await srv(sl.page, 'inv_count_F02_2027-01'))['10001'] === 4, b);
// 英語の画面
await gs.page.evaluate(() => { setLang('en'); renderPage('inventory'); }); await sleep(600);
b = await band(gs.page);
ok('⑤英語：月と開始日（Opens Mon, Jan 25 …）と前倒しのボタン', /INVENTORY FOR/.test(b.text) && /1\/2027/.test(b.text) && /Opens/.test(b.text) && b.unlockBtn, b.text.slice(0, 300));
await shot(gs.page, '10-0110-en-sp');
await gs.page.evaluate(() => { setLang('ja'); });
await gs.ctx.close();
await sl.ctx.close();

// ============== ⑥ 1/25 0:00：1月分がふつうに開く ==============
d = await device('sl-0125', hst('2027-01-25T00:00:30'));
page = d.page;
await login(page, SL);
await toInv(page, 'F02');
b = await band(page);
ok('⑥1/25 に開くと 1月分（当月分）・入力できる・前倒しで入れた数が出る', b.ym === '2027-01' && b.lock === 'open' && /当月分/.test(b.text) && (await qtyIn(page, 'F02', 10001).inputValue()) === '4', b);
await d.ctx.close();

const pass = results.filter(r => r.ok).length;
console.log(`\n${pass}/${results.length}  pageerror ${allErrors.length}`);
if (allErrors.length) console.log(allErrors.slice(0, 10));
if (OUT) fs.writeFileSync(OUT, JSON.stringify({ pass, total: results.length, errors: allErrors, results }, null, 1));
process.exit(pass === results.length && !allErrors.length ? 0 : 1);
