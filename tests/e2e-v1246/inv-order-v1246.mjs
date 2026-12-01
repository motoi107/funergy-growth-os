// v1246 棚卸しの入力順（任意順・業者順・品名順）を本物のブラウザ（Chromium）で、ふつうの画面の操作で確かめる。
// 模擬サーバー（tests/perf/server.mjs）と合成データだけ（本番にはつながない）。
//   node tests/perf/gen-data.mjs /tmp/v1246/base.json 2026-12-01
//   node tests/e2e-v1246/data-v1246.mjs /tmp/v1246/base.json /tmp/v1246/data.json
//   DATA_FILE=/tmp/v1246/data.json VENDOR_DIR=/tmp/e2e/vendor/node_modules CERT_DIR=/tmp/e2e/cert SS_REAL=1 node tests/perf/server.mjs &
//   SHOTS=/tmp/v1246/shots node tests/e2e-v1246/inv-order-v1246.mjs /tmp/v1246/inv-result.json
// 受入確認 ①：業者が交互の並び・その場の並べ替え・任意順に戻す・別の端末と次の棚卸しで同じ並び・ほかの店は変わらない・小計と総額が同じ。
import fs from 'node:fs';
const { chromium } = await import('/opt/npm-tools/node_modules/playwright/index.mjs');
for (const k of Object.keys(process.env)) if (/proxy/i.test(k)) delete process.env[k];
const APP = process.env.APP || 'http://localhost:8080/';
const OUT = process.argv[2] || '';
const SHOTS = process.env.SHOTS || '';
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const ARGS = ['--host-resolver-rules=MAP tgbhgxzehzeouopklhje.supabase.co 127.0.0.1, MAP cdn.jsdelivr.net 127.0.0.1, MAP api.open-meteo.com 127.0.0.1, MAP archive-api.open-meteo.com 127.0.0.1', '--ignore-certificate-errors'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [], allErrors = [];
const ok = (name, cond, info) => { results.push({ name, ok: !!cond, info: info === undefined ? null : info }); console.log((cond ? 'OK  ' : 'NG  ') + name + (info !== undefined ? '  ' + JSON.stringify(info).slice(0, 500) : '')); };
const SL = { loc: 'F02', name: 'Uma Doi' }, GM = { loc: 'OFFICE', name: 'Yui Yano' };
await fetch(APP.replace(/\/$/, '') + '/__reset').catch(() => {});

let devN = 0;
async function device(tag, vp, mobile) {
  const dir = '/tmp/v1246/profile-' + tag + '-' + (++devN); fs.rmSync(dir, { recursive: true, force: true });
  const opt = { headless: true, args: ARGS, ignoreHTTPSErrors: true, viewport: vp || { width: 1366, height: 900 }, locale: 'ja-JP', timezoneId: 'Pacific/Honolulu' };
  if (mobile) Object.assign(opt, { isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const ctx = await chromium.launchPersistentContext(dir, opt);
  const page = ctx.pages()[0] || await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => { errors.push(String(e.message || e).slice(0, 300)); allErrors.push(tag + ': ' + String(e.message || e).slice(0, 300)); });
  page.on('dialog', d => d.accept().catch(() => {}));
  await page.goto(APP);
  await page.waitForFunction(() => document.querySelectorAll('#login-store-grid .store-btn').length > 2, null, { timeout: 120000 });
  return { ctx, page, errors };
}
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
async function shot(page, name, full) { if (SHOTS) await page.screenshot({ path: SHOTS + '/' + name + '.png', fullPage: !!full }).catch(() => {}); }
const srv = (page, key) => page.evaluate(async k => {
  const r = await fetch(SUPABASE_URL + '/rest/v1/app_state?select=key,value,updated_at&key=eq.' + encodeURIComponent(k), { headers: supaHeaders() });
  const j = await r.json(); return j && j[0] ? j[0].value : null;
}, key);
async function waitFor(fn, ms) { const t0 = Date.now(); let v; while (Date.now() - t0 < (ms || 20000)) { v = await fn(); if (v) return v; await sleep(400); } return v; }
async function toInv(page, sid) {
  await page.evaluate(s => { _soloSel['inventory'] = s; if (curPage === 'inventory') renderPage('inventory'); else go('inventory'); }, sid);
  await sleep(900);
  await page.waitForSelector('#inv-sortbar', { timeout: 30000 });
}
// 画面の表の行の並び（任意順・品名順は 1 つの表、業者順は業者ごとの表を上から）
const rowNames = page => page.evaluate(() => {
  const flat = document.getElementById('inv-flat');
  if (flat) return [...flat.querySelectorAll('tbody.inv-ord')].map(tb => +tb.getAttribute('data-code'));
  return [...document.querySelectorAll('#main-content input[oninput^="setInvCount("]')].map(i => +(/,(\d+),/.exec(i.getAttribute('oninput')) || [])[1]);
});
const vendorOf = page => page.evaluate(() => { const m = {}; getIngredients().forEach(i => { m[i.code] = i.vendor; }); return m; });
const qtyIn = (page, code) => page.locator(`#main-content input[oninput^="setInvCount('F02',${code},"]`).first();
const totals = page => page.evaluate(() => {
  const t = invComputeTotals('F02');
  const sub = {}; _invVendorList('F02').forEach((v, i) => { const el = document.getElementById('inv-vsub-' + i); sub[v] = el ? el.textContent.trim() : null; });
  const g = document.getElementById('inv-grand');
  return { perVendor: t.perVendor, grand: t.grand, shownSub: sub, shownGrand: g ? g.textContent.trim() : null };
});
const sortBtn = (page, label) => page.locator('#inv-sortbar button', { hasText: label }).first();

// ================= 店長（G3 Uma Doi・F02）・PC =================
let { ctx, page } = await device('sl-pc');
await login(page, SL);
ok('アプリの版が 1246', await page.evaluate(() => APP_VERSION) === '1246', await page.evaluate(() => APP_VERSION));
await toInv(page, 'F02');
const V = await vendorOf(page);
let order0 = await rowNames(page);
ok('任意順が最初（並べ替えていない店は業者順から始める）', await page.evaluate(() => invSortMode('F02')) === 'custom' && JSON.stringify(order0) === JSON.stringify([10001, 10002, 10003, 10004, 10005, 10006, 10007, 10008, 10009]), order0);
ok('「まだ並べ替えていません」の案内', /まだ並べ替えていません/.test(await page.locator('#inv-sortbar').innerText()));
await shot(page, '01-inv-custom-start', true);

// 数を入れる（品目の番号で残る）
const Q = { 10001: 3, 10004: 12, 10007: 2, 10002: 1.5, 10009: 1 };
for (const [c, q] of Object.entries(Q)) { await qtyIn(page, c).fill(String(q)); await sleep(150); }
await sleep(1500);
const tBefore = await totals(page);
ok('入れた数の小計（業者ごと）と総額', Math.abs(tBefore.grand - (3 * 12.5 + 1.5 * 8 + 12 * 4 + 2 * 6 + 40)) < 0.01, tBefore);

// 棚を回る順：牛肉（A）→ 卵（B）→ チーズ（A）→ 醤油（C）→ 豚（A）…を「上へ／下へ」とドラッグで作る
async function up(code) { await page.locator(`#inv-flat tbody.inv-ord[data-code="${code}"] .inv-up`).click(); await sleep(250); }
async function down(code) { await page.locator(`#inv-flat tbody.inv-ord[data-code="${code}"] .inv-down`).click(); await sleep(250); }
// 卵（10004）を 2 番目へ：上へ 2 回
await up(10004); await up(10004);
// 醤油（10007）を 4 番目へ：今は 7 番目 → 上へ 3 回
await up(10007); await up(10007); await up(10007);
// 豆腐（10005）をドラッグで最後に（つまみを掴んで米の行の下半分へ）
{
  await page.evaluate(() => document.getElementById('inv-flat').scrollIntoView({ block: 'start' })); await sleep(300);   // 表の全体を画面に入れてから（ドラッグの途中で画面を動かさない）
  const dst = page.locator('#inv-flat tbody.inv-ord[data-code="10009"]');
  const bb = await dst.boundingBox();
  await page.locator('#inv-flat tbody.inv-ord[data-code="10005"] .inv-grip').dragTo(dst, { targetPosition: { x: 40, y: bb.height - 4 } });
  await sleep(600);
}
let ord1 = await rowNames(page);
const want1 = [10001, 10004, 10002, 10007, 10003, 10006, 10008, 10009, 10005];
ok('業者をまたいだ並び（A→B→A→C→A…）を上へ・下へ・ドラッグで作れる', JSON.stringify(ord1) === JSON.stringify(want1), { ord1, vendors: ord1.map(c => V[c]) });
const alt = ord1.slice(0, 4).map(c => V[c]);
ok('業者が交互（A・B・A・C）', JSON.stringify(alt) === JSON.stringify(['Vendor A', 'Vendor B', 'Vendor A', 'Vendor C']), alt);
ok('並べ替えたあとも数は同じ品目に残る', await page.evaluate(() => { const c = getInvCounts('F02'); return c[10001] === 3 && c[10004] === 12 && c[10007] === 2 && c[10002] === 1.5 && c[10009] === 1; }));
ok('並べ替えたあとも入力の欄の値は同じ品目', (await qtyIn(page, 10004).inputValue()) === '12' && (await qtyIn(page, 10002).inputValue()) === '1.5');
// 保存（この端末）とサーバー
const saved = await page.evaluate(() => ls('inv_order_F02', null));
ok('任意順を店ごとに保存（inv_order_F02・並べ替えた人と時刻）', saved && JSON.stringify(saved.order) === JSON.stringify(want1) && saved.by === 'Uma Doi' && !!saved.at, saved);
const onSrv = await waitFor(async () => { const v = await srv(page, 'inv_order_F02'); return v && JSON.stringify(v.order) === JSON.stringify(want1) ? v : null; }, 30000);
ok('サーバーにも同じ並び（ほかの端末・次の棚卸しで使う）', !!onSrv, onSrv);
await shot(page, '02-inv-custom-arranged', true);
// 並べ替えのあと数を入れても同じ品目（並べ替えのあとの入力）
await qtyIn(page, 10005).fill('4'); await sleep(1200);
const tMid = await totals(page);
ok('任意順の画面の業者別の小計は業者順の計算と同じ', Object.keys(tMid.perVendor).every(v => tMid.shownSub[v] === (await_money(tMid.perVendor[v]))), tMid);
function await_money(n) { return '$' + (Number(n) || 0).toFixed(2); }

// その場の並べ替え：業者順 → 品名順 → 任意順
await sortBtn(page, '業者順').click(); await sleep(800);
const ordV = await rowNames(page);
ok('業者順（その場だけ）：業者ごとの表に戻る', !(await page.$('#inv-flat')) && JSON.stringify(ordV) === JSON.stringify([10001, 10002, 10003, 10004, 10005, 10006, 10007, 10008, 10009]), ordV);
const tV = await totals(page);
ok('業者順の小計・総額は任意順と同じ', JSON.stringify(tV.perVendor) === JSON.stringify(tMid.perVendor) && tV.grand === tMid.grand && JSON.stringify(tV.shownSub) === JSON.stringify(tMid.shownSub), { tV, tMid });
ok('業者順に切り替えても保存した並びは変わらない', JSON.stringify((await page.evaluate(() => ls('inv_order_F02', null))).order) === JSON.stringify(want1));
await shot(page, '03-inv-vendor', true);
await sortBtn(page, '品名順').click(); await sleep(800);
const ordN = await rowNames(page);
const names = await page.evaluate(() => { const m = {}; getIngredients().forEach(i => { m[i.code] = i.name; }); return m; });
const wantN = [...want1].sort((a, b) => names[a].localeCompare(names[b], 'ja'));
ok('品名順（その場だけ）', JSON.stringify(ordN) === JSON.stringify(wantN), ordN.map(c => names[c]));
ok('品名順では動かすボタンを出さない', (await page.$$('#inv-flat .inv-up')).length === 0);
ok('品名順でも保存した並びは変わらない', JSON.stringify((await page.evaluate(() => ls('inv_order_F02', null))).order) === JSON.stringify(want1));
await sortBtn(page, '任意順').click(); await sleep(800);
ok('「任意順」に戻すと保存した並び', JSON.stringify(await rowNames(page)) === JSON.stringify(want1));
// 品名順で入れた数も同じ品目
await sortBtn(page, '品名順').click(); await sleep(600);
await qtyIn(page, 10008).fill('5'); await sleep(1200);
await sortBtn(page, '任意順').click(); await sleep(600);
ok('品名順で入れた数も同じ品目（Mirin）', (await qtyIn(page, 10008).inputValue()) === '5' && await page.evaluate(() => getInvCounts('F02')[10008] === 5));

// 新しい品目は末尾（保存した並びを崩さない）
await page.evaluate(() => { addStoreIngredient('F02', 10003 + 0); });   // すでにある品目（何もしない）
await page.evaluate(() => { const all = ls('store_ingredients', {}); all.F02 = all.F02.concat([10013]); lsSet('store_ingredients', all); renderPage('inventory'); });
await sleep(800);
const ordNew = await rowNames(page);
ok('新しい品目は保存した並びの末尾', JSON.stringify(ordNew) === JSON.stringify(want1.concat([10013])), ordNew);
// 帳票・出力は業者ごと（確定の画面）
const tAll = await totals(page);
ok('品目を足したあとも小計の表示と計算が同じ', Object.keys(tAll.perVendor).every(v => tAll.shownSub[v] === await_money(tAll.perVendor[v])), tAll);
await ctx.close();

// ================= 同じ店の別の端末（スマホ）：同じ並び・上へ／下へ =================
({ ctx, page } = await device('sl-sp', { width: 390, height: 844 }, true));
await login(page, SL);
await toInv(page, 'F02');
const ordSp = await rowNames(page);
ok('別の端末（スマホ）で同じ並び', JSON.stringify(ordSp.slice(0, want1.length)) === JSON.stringify(want1), ordSp);
ok('スマホはつまみを隠し「上へ／下へ」を出す', await page.evaluate(() => { const g = document.querySelector('#inv-flat .inv-grip'); const u = document.querySelector('#inv-flat .inv-up'); return !!g && getComputedStyle(g).display === 'none' && !!u && u.getBoundingClientRect().width >= 30; }));
ok('スマホで入れた数が見える（同じ品目）', (await qtyIn(page, 10004).inputValue()) === '12');
await page.locator('#inv-flat tbody.inv-ord[data-code="10003"] .inv-up').tap(); await sleep(500);
const ordSp2 = await rowNames(page);
ok('スマホの「上へ」で動く（豚を醤油の上へ）', ordSp2.indexOf(10003) === ordSp.indexOf(10003) - 1, ordSp2);
await shot(page, '04-inv-sp', false);
const want2 = ordSp2.slice();
await waitFor(async () => { const v = await srv(page, 'inv_order_F02'); return v && JSON.stringify(v.order) === JSON.stringify(want2); }, 30000);
await ctx.close();

// ================= GM の端末：同じ店の並び・ほかの店は変わらない =================
({ ctx, page } = await device('gm-pc'));
await login(page, GM);
await toInv(page, 'F02');
ok('別の人（GM）の端末でも、スマホで変えた並び', JSON.stringify(await rowNames(page)) === JSON.stringify(want2));
await page.evaluate(() => { invMonthOffset = -1; window._invEditYm = null; renderPage('inventory'); }); await sleep(800);
const prevMonth = await page.$('#inv-flat') ? await rowNames(page) : null;
ok('ほかの月（前の月）を開いても同じ店の並び（月ごとに並べ直さない）', !prevMonth || JSON.stringify(prevMonth) === JSON.stringify(want2), prevMonth);
await page.evaluate(() => { invMonthOffset = 0; window._invEditYm = null; renderPage('inventory'); }); await sleep(500);
await toInv(page, 'F01');
const ordF01 = await rowNames(page);
ok('ほかの店（F01）は業者順のまま（F02 の並びは使わない）', JSON.stringify(ordF01) === JSON.stringify([10011, 10013, 10012, 10014]) && !(await page.evaluate(() => ls('inv_order_F01', null))), ordF01);
await shot(page, '05-inv-f01', true);
await ctx.close();

const pass = results.filter(r => r.ok).length;
console.log(`\n${pass}/${results.length}  pageerror ${allErrors.length}`);
if (allErrors.length) console.log(allErrors.slice(0, 10));
if (OUT) fs.writeFileSync(OUT, JSON.stringify({ pass, total: results.length, errors: allErrors, results }, null, 1));
process.exit(pass === results.length && !allErrors.length ? 0 : 1);
