// v1259（UI案112・Moto さん 12/6 19:31 HST の答え）：メニュー › 注文の傾向。本物の Chromium・模擬サーバー（tests/perf/server.mjs）・合成データだけ。
//   node tests/perf/gen-data.mjs /tmp/v1259/e2e/base.json 2026-12-06 && node tests/e2e-v1259/data-v1259.mjs /tmp/v1259/e2e/base.json /tmp/v1259/e2e/data.json 2026-12-06
//   APP_DIR=… DATA_FILE=/tmp/v1259/e2e/data.json VENDOR_DIR=… CERT_DIR=… SS_REAL=1 MT_DB=1 node tests/perf/server.mjs &
//   DATA=/tmp/v1259/e2e/data.json SHOTS=/tmp/v1259/e2e/shots node tests/e2e-v1259/menu-trend-check.mjs
// MT_DB=1：段階 2 の関数（menu_trend_seg・menu_trend_people）を PGlite で本物の SQL のまま動かす。関数が無いときは、この試験の中で 404 を返して確かめる。
// 画面の数は、合成データからこの試験が別に計算した数と照らす（アプリのコードは使わない）。
const tryMods = [process.env.PLAYWRIGHT_MODULE, 'playwright', '/opt/npm-tools/node_modules/playwright/index.mjs'].filter(Boolean);
let chromium = null;
for (const m of tryMods) { try { const mod = await import(m); if (mod.chromium) { chromium = mod.chromium; break; } } catch (e) { /* 次 */ } }
if (!chromium) throw new Error('Playwright が見つかりません');
import fs from 'node:fs';
for (const k of Object.keys(process.env)) if (/proxy/i.test(k)) delete process.env[k];
const APP = process.env.APP || 'http://localhost:8080/';
const SNAP = JSON.parse(fs.readFileSync(process.env.DATA || '/tmp/v1259/e2e/data.json', 'utf8'));
const OUT = process.argv[2] || '';
const SHOTS = process.env.SHOTS || '';
const ARGS = ['--host-resolver-rules=MAP tgbhgxzehzeouopklhje.supabase.co 127.0.0.1, MAP cdn.jsdelivr.net 127.0.0.1, MAP api.open-meteo.com 127.0.0.1, MAP archive-api.open-meteo.com 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', '--ignore-certificate-errors'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const ok = (name, cond, info) => { results.push({ name, ok: !!cond, info }); console.log((cond ? 'OK  ' : 'NG  ') + name + (info !== undefined ? '  ' + JSON.stringify(info).slice(0, 400) : '')); };
const ctl = p => fetch(APP + p).then(r => r.text()).catch(() => '');
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const T = SNAP.tables, STORES = T.stores.map(s => s.data || s);
const GK = STORES.find(s => s.id === 'F04-K').toastGuid, GM = STORES.find(s => s.id === 'F05').toastGuid;
const MENU = T.toast_menu_items;
const gOf = (G, n) => MENU.find(r => r.restaurant_guid === G && r.name === n).guid;
const W0 = '2026-11-23', W1 = '2026-11-29';   // 見出しになる週（12/6 に開くと、途中でない最後の週）
const inW = d => d >= W0 && d <= W1;
const r1 = x => Math.round(x * 10) / 10;
const BOWL4 = ['Ume', 'Take', 'Matsu', 'Tokujo'].flatMap(n => [gOf(GK, n), gOf(GK, n + ' (Takeout)')]);

/* ---- 合成データからの期待値（アプリのコードを使わない） ---- */
function expA(G, items, scope) {
  const sales = new Map(T.toast_sales.filter(r => r.restaurant_guid === G).map(r => [r.business_date, r]));
  if (!scope) {
    const days = new Set(T.toast_item_sales.filter(r => r.restaurant_guid === G && inW(r.business_date)).map(r => r.business_date));
    let q = 0, g = 0;
    for (const d of days) { const s = sales.get(d); if (!s || !(s.guest_count > 0)) continue; g += s.guest_count; q += T.toast_item_sales.filter(r => r.restaurant_guid === G && r.business_date === d && items.includes(r.item_guid)).reduce((a, r) => a + r.qty, 0); }
    return { v: q / g * 100, q, g };
  }
  const O = T.toast_order_mix.filter(o => o.restaurant_guid === G && inW(o.business_date) && (scope.to === 'all' || (scope.to === 'in' ? !o.takeout : o.takeout)) && (scope.meal === 'all' || o.meal === scope.meal));
  const g = O.reduce((a, o) => a + o.guests, 0), q = O.reduce((a, o) => a + o.items.filter(x => items.includes(x.g)).reduce((b, x) => b + x.q, 0), 0);
  return { v: q / g * 100, q, g };
}
function expPeople(G, items, scope) {
  const O = T.toast_order_mix.filter(o => o.restaurant_guid === G && inW(o.business_date) && (scope.to === 'all' || (scope.to === 'in' ? !o.takeout : o.takeout)) && (scope.meal === 'all' || o.meal === scope.meal));
  let lo = 0, hi = 0, den = 0;
  for (const o of O) { const ge = Math.max(o.guests, 1), q = o.items.filter(x => items.includes(x.g)).reduce((b, x) => b + x.q, 0); den += ge; if (q > 0) { lo++; hi += Math.min(Math.ceil(q), ge); } }
  return { lo, hi, den, txt: Math.floor(lo / den * 100) + '〜' + Math.ceil(hi / den * 100) + '%' };
}
function expShareItems(G, types) {   // types：[[guid…]…]
  const cs = types.map(ty => T.toast_item_sales.filter(r => r.restaurant_guid === G && inW(r.business_date) && ty.includes(r.item_guid)).reduce((a, r) => a + r.qty, 0));
  const den = cs.reduce((a, b) => a + b, 0); return { cs, den, pct: cs.map(c => c / den * 100) };
}
function expMiso() {
  const L = T.toast_upgrade_lines.filter(r => r.restaurant_guid === GK && inW(r.business_date) && BOWL4.includes(r.bowl_guid));
  const by = k => L.filter(r => r.kind === k).reduce((a, r) => a + r.qty, 0), den = L.reduce((a, r) => a + r.qty, 0);
  return { aosa: by('aosa') / den * 100, den };
}
function expPatty() {
  const B = ['Cheese Hamberger', 'Teriyaki Hamberger', 'Wasabi mayo Hamberger'].map(n => gOf(GM, n));
  const R = T.toast_item_modifier_sales.filter(r => r.restaurant_guid === GM && inW(r.business_date) && B.includes(r.item_guid));
  const iq = new Map(); for (const r of R) iq.set(r.business_date + '|' + r.item_guid, r.item_qty);
  const den = [...iq.values()].reduce((a, b) => a + b, 0), single = R.filter(r => r.modifier_name === 'single').reduce((a, r) => a + r.qty, 0), dbl = R.filter(r => r.modifier_name === 'double').reduce((a, r) => a + r.qty, 0);
  return { den, single: single / den * 100, rest: den - single - dbl };
}

async function open(tag, W, H, touch, noSw) {
  const dir = '/tmp/v1259-ctx-' + tag; fs.rmSync(dir, { recursive: true, force: true });
  const ctx = await chromium.launchPersistentContext(dir, { headless: true, args: ARGS, ignoreHTTPSErrors: true, viewport: { width: W || 1440, height: H || 900 }, isMobile: !!touch, hasTouch: !!touch, deviceScaleFactor: touch ? 2 : 1, serviceWorkers: noSw ? 'block' : 'allow' });
  const page = ctx.pages()[0] || await ctx.newPage();
  const errors = []; page.on('pageerror', e => errors.push(String(e.message || e).slice(0, 200)));
  page.on('dialog', d => d.accept().catch(() => {}));
  return { ctx, page, errors };
}
async function login(page, who, loc) {
  await page.goto(APP);
  await page.waitForFunction(() => document.querySelectorAll('#login-store-grid .store-btn').length > 2, null, { timeout: 120000 });
  await page.evaluate(() => setLang('ja'));
  await page.evaluate(l => loginPickLocation(l), loc || 'OFFICE');
  await page.locator('#login-name-grid .store-btn', { hasText: who }).first().click();
  const mail = await page.evaluate(() => { const m = document.getElementById('login-step-mail'); return !!(m && m.style.display !== 'none'); }).catch(() => false);
  if (mail) await page.click('#ml-pin');
  await page.fill('#login-pin-input', '1234'); await page.click('#login-pin-btn');
  await page.waitForFunction(() => { const a = document.getElementById('app-shell'); return a && getComputedStyle(a).display !== 'none' && document.getElementById('main-content').children.length > 0; }, null, { timeout: 120000, polling: 100 });
  await page.waitForFunction(() => window._heavyPending === false && !window._uxOpsBusy, null, { timeout: 120000, polling: 200 }).catch(() => {});
  await sleep(1500);
}
/* 注文の傾向を開いて、店を選び、数が出るまで待つ */
async function openMix(page, sid) {
  await page.evaluate(() => { go('menu'); }); await sleep(600);
  await page.evaluate(() => mnSet('tab', 'mix')); await sleep(300);
  if (sid) await page.evaluate(sid => mtSet('store', sid), sid);
  await settle(page);
}
async function settle(page) {
  await page.waitForFunction(() => { const b = document.getElementById('mt-body'); return b && (b.querySelector('.mt-grid') || b.querySelector('.mn-banner.mn-bad') || b.querySelector('.mt-empty')) && !Object.keys(window._mtPending || {}).length && !(b.innerText || '').includes('読み込んでいます'); }, null, { timeout: 90000, polling: 200 }).catch(() => {});
  await sleep(400);
}
const txt = (page, sel) => page.evaluate(sel => { const e = document.querySelector(sel); return e ? e.innerText.replace(/\s+/g, ' ').trim() : ''; }, sel);
const visible = (page, sel) => page.evaluate(sel => [...document.querySelectorAll(sel)].some(e => e.offsetParent !== null && e.getBoundingClientRect().height > 0), sel);
const shot = async (page, name, sel) => { if (!SHOTS) return; try { if (sel) await page.locator(sel).first().screenshot({ path: `${SHOTS}/${name}.png` }); else await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }); } catch (e) { } };
const bigA = page => txt(page, '.mt-card-a .mt-big b');
const bigP = page => txt(page, '.mt-card-p .mt-big b');
const bigB = page => txt(page, '.mt-card-b .mt-big b');
const clickIn = (page, sel, text) => page.evaluate(({ sel, text }) => { const b = [...document.querySelectorAll(sel)].find(e => e.offsetParent !== null && e.textContent.replace(/\s+/g, ' ').includes(text)); if (b) b.click(); return !!b; }, { sel, text });

await ctl('__reset');
/* ====================================================== PC（1440×900）・GM・Totoya */
const a = await open('pc');
await login(a.page, SNAP.login.gm);
await openMix(a.page, 'F04-K');
await shot(a.page, 'pc-totoya');
const tabOn = await a.page.evaluate(() => { const b = [...document.querySelectorAll('.mn-tabs [role=tab]')].find(x => x.getAttribute('aria-selected') === 'true'); return b ? b.textContent.trim() : ''; });
ok('PC：メニュー › 「注文の傾向」のタブ（新）', /注文の傾向/.test(tabOn), tabOn);
const listNames = await a.page.evaluate(() => [...document.querySelectorAll('.mt-list .mt-lname .mn-ell')].map(e => e.textContent.trim()));
ok('PC：Totoya のメイン料理＝4 段の丼・Spicy Negitoro Bowl・Salmon Bowl（FT・単品・飲み物は入らない）', listNames.length === 3 && listNames.includes('4 段の丼') && listNames.includes('Salmon Bowl') && listNames.includes('Spicy Negitoro Bowl'), listNames);
const eA = expA(GK, BOWL4);
ok('PC：A＝4 段の丼の来店客 100 人あたり（11/23 の週・合成データから別に計算した数と同じ）', (await bigA(a.page)) === r1(eA.v).toFixed(1), { screen: await bigA(a.page), exp: r1(eA.v), q: eA.q, g: eA.g });
ok('PC：A の札は「分母：来店客」・式を出す', /分母：来店客/.test(await txt(a.page, '.mt-card-a')) && (await txt(a.page, '.mt-card-a .mt-big small')).includes(eA.q.toLocaleString('en-US') + ' 品 ÷ ' + eA.g.toLocaleString('en-US') + ' 人'), await txt(a.page, '.mt-card-a .mt-big'));
const eP = expPeople(GK, BOWL4, { to: 'all', meal: 'all' });
ok('PC：段階 2＝注文した人の割合の幅（下限〜上限・分母は人数）', (await bigP(a.page)) === eP.txt && (await txt(a.page, '.mt-card-p')).includes('来店客 ' + eP.den.toLocaleString('en-US') + ' 人'), { screen: await bigP(a.page), exp: eP });
const eB = expShareItems(GK, ['Ume', 'Take', 'Matsu', 'Tokujo'].map(n => [gOf(GK, n), gOf(GK, n + ' (Takeout)')]));
ok('PC：B＝4 段の丼の中の段の割合（Ume・分母：4 段の丼の出数）', (await bigB(a.page)) === 'Ume ' + eB.pct[0].toFixed(1) + '%' && /分母：4 段の丼の出数/.test(await txt(a.page, '.mt-card-b')), { screen: await bigB(a.page), exp: eB.pct[0].toFixed(1), den: eB.den });
await clickIn(a.page, '.mt-card-b .mt-type', 'Take'); await sleep(300);
ok('PC：種類を Take に（Take＝Take＋Take (Takeout)）', (await bigB(a.page)) === 'Take ' + eB.pct[1].toFixed(1) + '%', { screen: await bigB(a.page), exp: eB.pct[1].toFixed(1) });
await clickIn(a.page, '.mt-card-b .mn-seg button', '味噌汁'); await sleep(300);
const eM = expMiso();
ok('PC：B を味噌汁で分ける（分母：付いた数・Aosa）', (await bigB(a.page)) === 'Aosa ' + eM.aosa.toFixed(1) + '%' && /付いた味噌汁の数/.test(await txt(a.page, '.mt-card-b')), { screen: await bigB(a.page), exp: eM.aosa.toFixed(1) });
const colsPc = await a.page.evaluate(() => document.querySelectorAll('.mt-card-b .mt-cols .mt-col').length);
const missTxt = await a.page.evaluate(() => [...document.querySelectorAll('.mt-card-b .mt-cols .mt-col small')].map(e => e.textContent.trim()));
ok('PC：味噌汁の記録の前（10/16 より前）の週は「未取得」で 0 にしない・10/12 の週は 3/7 日', colsPc === 12 && missTxt.slice(0, 4).every(x => x === '未取得') && /3\/7日/.test(missTxt[4]), missTxt.slice(0, 6));
await shot(a.page, 'pc-totoya-miso', '.mt-card-b');
// 店内だけ・ランチだけ（分子と分母を同じ注文で）
await a.page.evaluate(() => mtSet('to', 'in')); await settle(a.page);
const eIn = expA(GK, BOWL4, { to: 'in', meal: 'all' }), pIn = expPeople(GK, BOWL4, { to: 'in', meal: 'all' });
ok('PC：店内だけ＝店内の注文の出数 ÷ 店内の人数（A と幅）', (await bigA(a.page)) === r1(eIn.v).toFixed(1) && (await bigP(a.page)) === pIn.txt && /集計の範囲：店内・終日/.test(await txt(a.page, '.mt-status')), { a: await bigA(a.page), expA: r1(eIn.v), p: await bigP(a.page), expP: pIn.txt });
await a.page.evaluate(() => mtSet('meal', 'L')); await settle(a.page);
const eInL = expA(GK, BOWL4, { to: 'in', meal: 'L' });
ok('PC：店内・ランチ', (await bigA(a.page)) === r1(eInL.v).toFixed(1), { a: await bigA(a.page), exp: r1(eInL.v) });
const hatchedBefore = await a.page.evaluate(() => [...document.querySelectorAll('.mt-card-a .mt-xl.mt-pc small')].map(e => e.textContent.trim()));
ok('PC：店内だけのとき、注文ごとの取り込みの無い週は「未取得」（線を切る）', hatchedBefore.slice(0, 7).every(x => x === '未取得') && !/未取得/.test(hatchedBefore[10]), hatchedBefore);
await a.page.evaluate(() => { mtSet('to', 'all'); mtSet('meal', 'all'); }); await settle(a.page);
// 26 週：欠けた日（10/14・10/15）と休業（11/27）
await a.page.evaluate(() => mtSet('span', '26')); await settle(a.page);
const note26 = await txt(a.page, '.mt > .mn-note');
const x26 = await a.page.evaluate(() => [...document.querySelectorAll('.mt-card-a .mt-xl.mt-pc > div')].map(e => e.innerText.replace(/\s+/g, ' ').trim()));
ok('PC：26 週。取り込みの無い 2 日を知らせ（0 ではない）、その週は 5/7 日', /取り込みの無い日が 2 日/.test(note26) && x26.some(x => /^10\/12 5\/7日$/.test(x)), { note26, w: x26.filter(x => /10\/12|11\/23/.test(x)) });
ok('PC：休業の日（11/27）は欠けに数えない（11/23 の週はそろった週）', x26.some(x => /^11\/23$/.test(x)), x26.slice(-3));
await shot(a.page, 'pc-totoya-26w', '.mt-card-a');
// 月
await a.page.evaluate(() => mtSet('unit', 'm')); await settle(a.page);
const xm = await a.page.evaluate(() => [...document.querySelectorAll('.mt-card-a .mt-xl.mt-pc > div span')].map(e => e.textContent.trim()));
ok('PC：月で 6 か月（7 月〜12 月・12 月は途中）', xm.join(',') === '7月,8月,9月,10月,11月,12月' && /途中 5\/31/.test(await txt(a.page, '.mt-card-a .mt-xl.mt-pc')), xm);
await a.page.evaluate(() => mtSet('unit', 'w')); await settle(a.page);
// 比べる
await a.page.evaluate(() => { const b = [...document.querySelectorAll('.mt-list .mt-cmp')].filter(x => !x.disabled); b.slice(0, 2).forEach(x => x.click()); }); await sleep(300);
const legend = await a.page.evaluate(() => [...document.querySelectorAll('.mt-card-a .mn-legend span span.mn-dot')].length);
const paths = await a.page.evaluate(() => document.querySelectorAll('.mt-card-a svg.mt-line.mt-pc path[stroke-width="2"][fill="none"], .mt-card-a svg.mt-line.mt-pc path[stroke-width="3"]').length);
ok('PC：比べる＝3 本の線と凡例', legend === 3 && paths >= 3, { legend, paths });
ok('PC：NaN・undefined が出ない', !/NaN|undefined/.test(await txt(a.page, '#mt-body')));

/* ---------------------------------------------- Marujuu（ハンバーグ・ハンバーガー・リブアイステーキ） */
await a.page.evaluate(() => mtSet('store', 'F05')); await settle(a.page);
await shot(a.page, 'pc-marujuu');
const mNames = await a.page.evaluate(() => [...document.querySelectorAll('.mt-list .mt-lname .mn-ell')].map(e => e.textContent.trim()).sort());
ok('PC：Marujuu＝ハンバーグ・ハンバーガー・リブアイステーキ（煮込み・飲み物は入らない）', mNames.join(',') === ['ハンバーガー', 'ハンバーグ', 'リブアイステーキ'].sort().join(','), mNames);
const HB = ['Hamburg Only', 'Hamburg Chicken', 'Hamburg Oyster', 'Hamburg Ribeye', 'Hamburg Sausage', 'Meat Lover Combo', 'Hamburg 200g only', 'Hamburg & Oysters', 'Hamburg & Ribeye', 'Hamburg & Sausage'].map(n => gOf(GM, n));
await clickIn(a.page, '.mt-list .mt-lname', 'ハンバーグ'); await settle(a.page);
const eHB = expA(GM, HB);
ok('PC：ハンバーグ（Hamburg 200g＋持ち帰りの名前の違う 4 品を合わせる）の来店客 100 人あたり', (await bigA(a.page)) === r1(eHB.v).toFixed(1), { screen: await bigA(a.page), exp: r1(eHB.v) });
const hbTypes = await a.page.evaluate(() => [...document.querySelectorAll('.mt-card-b .mt-type')].map(e => e.textContent.trim()));
ok('PC：ハンバーグの種類＝6 つ（Hamburg Only〜Meat Lover Combo）', hbTypes.length === 6 && hbTypes[0] === 'Hamburg Only', hbTypes);
await clickIn(a.page, '.mt-list .mt-lname', 'ハンバーガー'); await settle(a.page);
const segs = await a.page.evaluate(() => [...document.querySelectorAll('.mt-card-b .mn-seg button')].map(e => e.textContent.trim()));
ok('PC：ハンバーガーは 味・パティ・コンボ で分けられる', segs.length === 3 && /味/.test(segs[0]) && /パティ/.test(segs[1]) && /コンボ/.test(segs[2]), segs);
await clickIn(a.page, '.mt-card-b .mn-seg button', 'パティ'); await settle(a.page);
const ePt = expPatty();
ok('PC：パティ（モディファイヤー）：single の割合・分母はハンバーガーに付いた数・「未選択」は残り', (await bigB(a.page)) === 'single ' + ePt.single.toFixed(1) + '%' && /分母：ハンバーガーに付いたパティの数/.test(await txt(a.page, '.mt-card-b')) && (await txt(a.page, '.mt-card-b .mt-types')).includes('未選択'), { screen: await bigB(a.page), exp: ePt });
await clickIn(a.page, '.mt-list .mt-lname', 'リブアイステーキ'); await settle(a.page);
const eRb = expA(GM, [gOf(GM, 'Ribeye Steak')]);
ok('PC：リブアイステーキの来店客 100 人あたり・種類が無いことを知らせる', (await bigA(a.page)) === r1(eRb.v).toFixed(1) && /この料理には種類がありません/.test(await txt(a.page, '.mt-card-b')), { screen: await bigA(a.page), exp: r1(eRb.v) });
const pRb = expPeople(GM, [gOf(GM, 'Ribeye Steak')], { to: 'all', meal: 'all' });
ok('PC：リブアイステーキの注文した人の幅', (await bigP(a.page)) === pRb.txt, { screen: await bigP(a.page), exp: pRb.txt });
await a.page.evaluate(() => mtSet('unit', 'm')); await settle(a.page);
await clickIn(a.page, '.mt-list .mt-lname', 'ハンバーガー'); await settle(a.page);
await clickIn(a.page, '.mt-card-b .mn-seg button', 'パティ'); await settle(a.page);
const pmCols = await a.page.evaluate(() => [...document.querySelectorAll('.mt-card-b .mt-cols .mt-col')].map(e => e.innerText.replace(/\s+/g, ' ').trim()));
ok('PC：月で見ると、モディファイヤーの記録の前（7 月）は「記録前」・8 月は 8/14 から（18/31 日）', /記録前/.test(pmCols[0]) && /%/.test(pmCols[1]) && /18\/31日/.test(pmCols[1]), pmCols.slice(0, 2));
await a.page.evaluate(() => mtSet('unit', 'w')); await settle(a.page);
await shot(a.page, 'pc-marujuu-patty', '.mt-card-b');
ok('PC（Marujuu）：NaN・undefined が出ない', !/NaN|undefined/.test(await txt(a.page, '#mt-body')));

/* ---------------------------------------------- 料理のまとめ方（だれでも・全部の端末で共有） */
await a.page.evaluate(() => mtOpenCfg());
await a.page.waitForFunction(() => document.getElementById('mt-save') && !document.querySelector('#modal-body .ti-loader'), null, { timeout: 30000 }).catch(() => {});
await sleep(400);
const catsOn = await a.page.evaluate(() => [...document.querySelectorAll('#modal-body .mt-cats input[type=checkbox]')].slice(0, 20).filter(x => x.checked).map(x => x.parentElement.textContent.trim().replace(/\s*（.*$/, '')));
ok('設定：Marujuu の始まりの形（Hamburg 200g・Hamberger・Ribeye Steak・Takeout）', ['Hamburg 200g', 'Hamberger', 'Ribeye Steak', 'Takeout'].every(c => catsOn.includes(c)) && !catsOn.includes('Braised Hamburg'), catsOn);
await shot(a.page, 'pc-cfg', '#modal-body');
await a.page.evaluate(() => { const l = [...document.querySelectorAll('#modal-body .mt-cats label')].find(x => /^Braised Hamburg/.test(x.textContent.trim())); l.querySelector('input').click(); });
await sleep(400);
await a.page.click('#mt-save');
await a.page.waitForFunction(() => !document.getElementById('mt-save'), null, { timeout: 20000 }).catch(() => {});
await settle(a.page);
const after1 = await a.page.evaluate(() => [...document.querySelectorAll('.mt-list .mt-lname .mn-ell')].map(e => e.textContent.trim()));
const cloud = async page => page.evaluate(async () => { const r = await fetch(SUPABASE_URL + '/rest/v1/app_state?key=eq.menu_trend_cfg&select=value,updated_at', { headers: { apikey: SUPABASE_ANON, Authorization: 'Bearer ' + SUPABASE_ANON } }); const j = await r.json(); return j[0] || null; });
const c1 = await cloud(a.page);
ok('設定：Braised Hamburg を足して保存 → 料理が増え、クラウドの共有の行に書いた（保存した人の名前つき）', after1.some(n => /Nikomi/.test(n)) && c1 && c1.value.F05 && c1.value.F05.cfg.cats.includes('Braised Hamburg') && !!c1.value.F05.by, { after1, by: c1 && c1.value.F05 && c1.value.F05.by });

/* ====================================================== スマホ（390×844）・別の人・別の端末 */
const b = await open('sp', 390, 844, true);
await login(b.page, SNAP.login.ceo);
await openMix(b.page, 'F05');
const roleOk = await b.page.evaluate(() => !!document.querySelector('#mt-body .mt-grid'));
ok('スマホ：別の人（CEO）・別の端末で開ける', roleOk);
if (roleOk) {
  await shot(b.page, 'sp-marujuu');
  const spNames = await b.page.evaluate(() => [...document.querySelectorAll('.mt-chips .mn-chip')].map(e => e.textContent.trim()));
  ok('スマホ：別の端末にも共有のまとめ方が届く（煮込みハンバーグが出る）', spNames.some(n => /Nikomi/.test(n)), spNames);
  const sw = await b.page.evaluate(() => ({ sw: document.scrollingElement.scrollWidth, w: window.innerWidth }));
  ok('スマホ：横にはみ出さない', sw.sw <= sw.w + 1, sw);
  const inCard = await b.page.evaluate(() => { const c = document.querySelector('.mt-filters').getBoundingClientRect(); const out = [...document.querySelectorAll('.mt-filters button, .mt-filters select, .mt-card, .mt-chips')].filter(e => e.offsetParent).filter(e => { const r = e.getBoundingClientRect(); return e.closest('.mt-filters') ? r.right > c.right + 1 : r.right > window.innerWidth + 1 && !e.classList.contains('mt-chips'); }); return out.map(e => e.textContent.trim().slice(0, 20)); });
  ok('スマホ：絞り込みのボタンが枠の外に出ない（店内・持ち帰り・ランチ・ディナーが全部見える）', inCard.length === 0, inCard);
  ok('スマホ：PC の一覧・縦棒は隠れ、料理のチップ・スマホの線・横棒が出る', !(await visible(b.page, '.mt-list.mt-pc')) && (await visible(b.page, '.mt-chips')) && (await visible(b.page, '.mt-card-a svg.mt-line.mt-sp')) && !(await visible(b.page, '.mt-card-a svg.mt-line.mt-pc')), {});
  const fs1 = await b.page.evaluate(() => { const t = document.querySelector('.mt-card-a svg.mt-line.mt-sp text'); if (!t) return 0; const svg = t.ownerSVGElement; return Number(t.getAttribute('font-size')) * svg.getBoundingClientRect().width / svg.viewBox.baseVal.width; });
  ok('スマホ：グラフの目盛りの文字は 10px 以上', fs1 >= 10, r1(fs1));
  const tgt = await b.page.evaluate(() => [...document.querySelectorAll('.mt-filters button, .mt-chips .mn-chip, .mt-card-b .mt-type, .mt-card-b .mn-seg button')].filter(e => e.offsetParent).map(e => Math.round(e.getBoundingClientRect().height)));
  ok('スマホ：押すところは 36px 以上', tgt.length > 5 && Math.min(...tgt) >= 36, { min: Math.min(...tgt), n: tgt.length });
  await clickIn(b.page, '.mt-chips .mn-chip', 'ハンバーガー'); await settle(b.page);
  await clickIn(b.page, '.mt-card-b .mn-seg button', 'パティ'); await settle(b.page);
  const bars = await b.page.evaluate(() => [...document.querySelectorAll('.mt-card-b .mt-bars .mt-brow')].filter(e => e.offsetParent).length);
  ok('スマホ：種類の割合は新しい順の横棒（8 週）', bars === 8, bars);
  await shot(b.page, 'sp-marujuu-patty');
  ok('スマホ：NaN・undefined が出ない', !/NaN|undefined/.test(await txt(b.page, '#mt-body')));
}

/* ---------------------------------------------- 同時に直した：あとから保存した人の変更を消さない */
await a.page.evaluate(() => mtOpenCfg());
await a.page.waitForFunction(() => !!document.getElementById('mt-save'), null, { timeout: 20000 });
await b.page.evaluate(() => mtOpenCfg());
await b.page.waitForFunction(() => !!document.getElementById('mt-save'), null, { timeout: 20000 });
await sleep(800);
await b.page.evaluate(() => { const i = document.querySelector('#modal-body .mt-grp .mt-grph input'); i.value = 'ハンバーグ（全部）'; i.dispatchEvent(new Event('change')); });
await sleep(300);
await b.page.evaluate(() => document.getElementById('mt-save').click());
await b.page.waitForFunction(() => !document.getElementById('mt-save'), null, { timeout: 20000 }).catch(() => {});
await sleep(500);
const c2 = await cloud(a.page);
await a.page.evaluate(() => { const l = [...document.querySelectorAll('#modal-body .mt-cats label')].find(x => /^Braised Hamburg/.test(x.textContent.trim())); l.querySelector('input').click(); });
await sleep(300);
const toastSeen = a.page.waitForFunction(() => /ほかの人が先に/.test(document.body.innerText), null, { timeout: 15000 }).then(() => true).catch(() => false);
await a.page.evaluate(() => document.getElementById('mt-save').click());
const conflictShown = await toastSeen;
const c3 = await cloud(a.page);
ok('同時：スマホの人が先に保存 → PC の保存は断り（「ほかの人が先に」）、スマホの人の変更が残る', conflictShown && c3 && c3.updated_at === c2.updated_at && c3.value.F05.cfg.groups[0].name === 'ハンバーグ（全部）' && c3.value.F05.cfg.cats.includes('Braised Hamburg'), { conflictShown, group: c3 && c3.value.F05.cfg.groups[0].name });
const stillOpen = await a.page.evaluate(() => !!document.getElementById('mt-save'));
ok('同時：断ったときは画面を閉じない（入れた内容は消さない）', stillOpen);
await a.page.evaluate(() => mtCfgClose());

/* ---------------------------------------------- 段階 2 の関数がまだ無い（本番に SQL を入れる前） */
const c = await open('nofn', 1440, 900, false, true);
await c.ctx.route(/\/rest\/v1\/rpc\/menu_trend_(seg|people)/, r => r.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ code: 'PGRST202', message: 'Could not find the function public.menu_trend_seg' }) }));
await login(c.page, SNAP.login.gm);
await openMix(c.page, 'F04-K');
const cPeople = await txt(c.page, '.mt-card-p');
const dis = await c.page.evaluate(() => [...document.querySelectorAll('.mt-scope button')].filter(b => b.disabled).length);
ok('関数なし：A と B はそのまま出し、幅は「段階 2 がまだ入っていません」・店内／ランチは押せない', (await bigA(c.page)) === r1(eA.v).toFixed(1) && /段階 2）がまだ入っていません/.test(cPeople) && dis === 4, { a: await bigA(c.page), dis });
await c.page.evaluate(() => { window._mt.to = 'in'; mtRedraw(); }); await settle(c.page);
ok('関数なし：店内を選んでいても「店内＋持ち帰り・終日」で出して、帯で知らせる', /今は読めないので「店内＋持ち帰り・終日」/.test(await txt(c.page, '#mt-body')) && (await bigA(c.page)) === r1(eA.v).toFixed(1));
await shot(c.page, 'pc-nofn');

/* ---------------------------------------------- 読み込み直し */
await a.page.reload();
await a.page.waitForFunction(() => { const s = document.getElementById('app-shell'); const l = document.getElementById('login-store-grid'); return (s && getComputedStyle(s).display !== 'none') || (l && l.querySelectorAll('.store-btn').length > 2); }, null, { timeout: 120000 }).catch(() => {});
await sleep(1500);
if (await a.page.evaluate(() => { const s = document.getElementById('app-shell'); return !(s && getComputedStyle(s).display !== 'none'); })) await login(a.page, SNAP.login.gm);
await openMix(a.page, 'F05');
const afterReload = await a.page.evaluate(() => [...document.querySelectorAll('.mt-list .mt-lname .mn-ell')].map(e => e.textContent.trim()));
ok('読み込み直し：保存したまとめ方（スマホの人の名前の変更）のまま', afterReload.includes('ハンバーグ（全部）') && afterReload.some(n => /Nikomi/.test(n)), afterReload);

const errs = [...a.errors, ...b.errors, ...c.errors];
ok('pageerror 0', errs.length === 0, errs.slice(0, 5));
const mt = JSON.parse(await ctl('__log')).log || [];
console.log('rpc calls', mt.filter(e => /rpc\/menu_trend_/.test(e.p)).length);
await a.ctx.close(); await b.ctx.close(); await c.ctx.close();
const n = results.filter(r => r.ok).length;
console.log(`\n${n}/${results.length}`);
if (OUT) fs.writeFileSync(OUT, JSON.stringify(results, null, 1));
process.exit(n === results.length ? 0 : 1);
