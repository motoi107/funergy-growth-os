// FTM Talk への切り替え（PR #254）を、本物のブラウザ（Chromium）のふつうの画面で確かめる。
// 模擬サーバーと合成データだけ（本番にはつながない）。FTM のページはブラウザの中で差し替える（外へは出ない）。
//   DATA_FILE=/tmp/v1248/data.json VENDOR_DIR=/tmp/e2e/vendor/node_modules CERT_DIR=/tmp/e2e/cert SS_REAL=1 CSQ4_DB=1 node tests/perf/server.mjs &
//   DATA_FILE=/tmp/v1248/data.json SHOTS=/tmp/ftm/shots node tests/e2e-ftm/ftm-talk.mjs /tmp/ftm/talk.json
// 確かめること：
//  ① PC：右下の「FTM Talk」で小窓が開く（同じタブは動かない）。入力途中の値・選んだ店・開いていた画面がそのまま。小窓で
//     会話を送ったつもりで閉じて戻り、入力を続けられる。もう一度押すと同じ小窓が前に出る（2 つ目を開かない）
//  ② スマホ：別のタブで開く（元のタブは動かない・入力が残る）
//  ③ グローバルのチャット（go('chat')）・通知センターのチャット・ワークセンターの「通知とチャット」・申請のトークの入口が FTM を開く。
//     FTM の URL は決まった 1 つ（社員・申請・会話の ID を付けない）
//  ④ 前のチャットの知らせのリンク（?chat=1）：自分で押す案内だけ出す（勝手に開かない）・URL のほかの部分は残す
//  ⑤ 店の共用ログイン：FTM を開かない・ボタンも出さない
//  ⑥ 業務（申請の画面・経理の画面）は Funergy+ のまま開ける
import fs from 'node:fs';
const { chromium } = await import('/opt/npm-tools/node_modules/playwright/index.mjs');
for (const k of Object.keys(process.env)) if (/proxy/i.test(k)) delete process.env[k];
const APP = process.env.APP || 'http://localhost:8080/';
const D = JSON.parse(fs.readFileSync(process.env.DATA_FILE, 'utf8'));
const OUT = process.argv[2] || '';
const SHOTS = process.env.SHOTS || '';
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const TALK = 'https://ftm-crew.m-kubota1984.chatgpt.site/?from=funergy-plus#talk';
const ARGS = ['--host-resolver-rules=MAP tgbhgxzehzeouopklhje.supabase.co 127.0.0.1, MAP cdn.jsdelivr.net 127.0.0.1, MAP api.open-meteo.com 127.0.0.1, MAP archive-api.open-meteo.com 127.0.0.1', '--ignore-certificate-errors'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [], allErrors = [];
const ok = (name, cond, info) => { results.push({ name, ok: !!cond, info: info === undefined ? null : info }); console.log((cond ? 'OK  ' : 'NG  ') + name + (info !== undefined ? '  ' + JSON.stringify(info).slice(0, 300) : '')); };
const L = D.login;
const store = n => { const e = D.tables.employees.find(x => x.name === n); return e ? e.data.store : ''; };
const who = n => ({ loc: ['ALL', '', undefined].includes(store(n)) ? 'OFFICE' : store(n), name: n });
await fetch(APP.replace(/\/$/, '') + '/__reset').catch(() => {});

let devN = 0;
async function device(tag, opts = {}) {
  const dir = '/tmp/ftm/profile-' + tag + '-' + (++devN); fs.rmSync(dir, { recursive: true, force: true });
  const o = { headless: true, args: ARGS, ignoreHTTPSErrors: true, viewport: opts.vp || { width: 1366, height: 900 }, locale: 'ja-JP', timezoneId: 'Pacific/Honolulu' };
  if (opts.mobile) Object.assign(o, { isMobile: true, hasTouch: true, deviceScaleFactor: 2, viewport: { width: 390, height: 844 } });
  const ctx = await chromium.launchPersistentContext(dir, o);
  // FTM のページ：外へ出さず、ブラウザの中で差し替える（何を受け取ったかを残す）
  const ftmHits = [];
  await ctx.route('https://ftm-crew.m-kubota1984.chatgpt.site/**', r => {
    ftmHits.push({ url: r.request().url(), referer: r.request().headers()['referer'] || '' });
    r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>FTM</title><textarea id="msg"></textarea><button id="send" onclick="document.body.dataset.sent=document.getElementById(\'msg\').value">送信</button>' });
  });
  const page = ctx.pages()[0] || await ctx.newPage();
  page.on('pageerror', e => allErrors.push(tag + ': ' + String(e.message || e).slice(0, 300)));
  page.on('dialog', d => d.accept().catch(() => {}));
  await page.goto(APP + (opts.query || ''));
  await page.waitForFunction(() => document.querySelectorAll('#login-store-grid .store-btn').length > 2, null, { timeout: 120000 });
  return { ctx, page, ftmHits };
}
async function login(page, w) {
  await page.evaluate(s => loginPickLocation(s), w.loc);
  await page.locator('#login-name-grid .store-btn', { hasText: w.name }).first().click();
  const mail = await page.evaluate(() => { const m = document.getElementById('login-step-mail'); return !!(m && m.style.display !== 'none'); }).catch(() => false);
  if (mail) await page.click('#ml-pin');
  await page.fill('#login-pin-input', '1234'); await page.click('#login-pin-btn');
  await page.waitForFunction(() => { const a = document.getElementById('app-shell'); return a && getComputedStyle(a).display !== 'none' && document.getElementById('main-content').children.length > 0; }, null, { timeout: 120000 });
  await page.waitForFunction(() => window._heavyPending === false && !window._uxOpsBusy, null, { timeout: 120000, polling: 100 });
  await sleep(1200);
}
async function shot(page, name) { if (SHOTS) await page.screenshot({ path: SHOTS + '/' + name + '.png' }).catch(() => {}); }
// 入力途中の画面：本物の画面の入力欄に打つ（無ければ開いた画面の中の入力欄）。画面・店・入力を覚える
async function typeDraft(page, text) {
  return page.evaluate(t => {
    window.__e2eSentinel = 'kept-' + Math.random();
    const vis = sel => [...document.querySelectorAll(sel)].filter(e => e.offsetParent && !e.disabled && !e.readOnly);
    // 文字の欄を先に（続きを打てる）。無ければ日付の欄（Crew の画面は日付の欄だけのことがある）
    const el = vis('#main-content input[type=text], #main-content input:not([type]), #main-content textarea')[0] || vis('#main-content input[type=date]')[0];
    if (!el) return null;
    el.id = el.id || 'e2e-draft-field';
    el.focus(); el.value = el.type === 'date' ? '2026-12-24' : t; el.dispatchEvent(new Event('input', { bubbles: true }));
    return { id: el.id, type: el.type || 'text', value: el.value, page: curPage, store: (typeof curStore !== 'undefined' ? curStore : null), sentinel: window.__e2eSentinel };
  }, text);
}
const draftState = (page, d) => page.evaluate(d => { const el = document.getElementById(d.id); return { value: el ? el.value : null, page: curPage, store: (typeof curStore !== 'undefined' ? curStore : null), sentinel: window.__e2eSentinel }; }, d);
async function openPageWithInput(page) {
  for (const pg of ['employees', 'staff_master', 'inventory', 'vendors', 'recipes', 'mypage', 'requests', 'kpi_settings', 'settings', 'store_cmd']) {
    await page.evaluate(p => { try { go(p); } catch (e) {} }, pg); await sleep(1200);
    const d = await typeDraft(page, '入力途中のメモ（' + pg + '）');
    if (d) return d;
  }
  return null;
}

/* ---------- ① PC：GM（個人のログイン） ---------- */
{
  const { ctx, page, ftmHits } = await device('pc');
  await login(page, { loc: 'OFFICE', name: L.gm });
  const fab = page.locator('#ftm-talk-fab');
  ok('① PC：個人のログインで右下に「FTM Talk」', await fab.count() === 1 && await fab.isVisible(), await fab.getAttribute('href'));
  ok('① ボタンの行き先は決まった 1 つ（ID を付けない）', await fab.getAttribute('href') === TALK);
  const d = await openPageWithInput(page);
  ok('① 入力途中の画面を用意した', !!d, d);
  await shot(page, 'pc-before');
  const pp = ctx.waitForEvent('page', { timeout: 15000 });
  await fab.click();
  const popup = await pp;
  await popup.waitForLoadState('domcontentloaded').catch(() => {});
  await popup.waitForURL(u => String(u).startsWith('https://ftm-crew'), { timeout: 15000 }).catch(() => {});
  const size = await popup.evaluate(() => ({ w: window.outerWidth, h: window.outerHeight, opener: window.opener === null })).catch(() => null);
  ok('① PC：小窓で FTM が開く（幅 450 前後・元の窓とつながらない）', String(popup.url()) === TALK && size && size.w <= 520 && size.opener, { url: popup.url(), size });
  ok('① FTM に Referer を渡さない', ftmHits.length >= 1 && ftmHits.every(h => !h.referer), ftmHits);
  const after = d ? await draftState(page, d) : null;
  ok('① 元のタブ：入力・画面・店がそのまま（読み込み直していない）', d && after && after.value === d.value && after.page === d.page && after.store === d.store && after.sentinel === d.sentinel, { d, after });
  // 小窓で送って閉じる → 戻って入力を続ける
  await popup.fill('#msg', 'こんにちは'); await popup.click('#send');
  const sent = await popup.evaluate(() => document.body.dataset.sent);
  await popup.close();
  if (d) { await page.locator('#' + d.id).click(); await page.keyboard.press('End'); await page.keyboard.type('（続き）'); }
  const after2 = d ? await draftState(page, d) : null;
  ok('① 小窓で送って閉じたあと、元の入力の続きを打てる', d && d.type !== 'date' && sent === 'こんにちは' && after2 && after2.value === d.value + '（続き）' && after2.sentinel === d.sentinel, { sent, after2 });
  // もう一度：同じ小窓（開いている間は 2 つ目を開かない）
  const p2 = ctx.waitForEvent('page', { timeout: 15000 }); await fab.click(); const popup2 = await p2; await popup2.waitForLoadState('domcontentloaded').catch(() => {});
  const before3 = ctx.pages().length;
  await fab.click(); await sleep(1200);
  ok('① 開いている間にもう一度押しても 2 つ目を開かない（前に出すだけ）', ctx.pages().length === before3, { pages: ctx.pages().length });
  await popup2.close();
  // ③ ほかの入口
  const opens = [];
  // 人が押したのと同じ（本物のクリック）：入口を呼ぶボタンを一時的に置いて押す
  for (const [label, code] of [['go(chat)', "go('chat')"], ['通知センターのチャット', "ncSetFlt('chat')"], ['申請のトーク', "chatOpenCase('11111111-2222-3333-4444-555555555555')"], ['最新のトーク', 'chatOpenLatest()']]) {
    const p = ctx.waitForEvent('page', { timeout: 8000 }).catch(() => null);
    await page.evaluate(c => { const b = document.createElement('button'); b.id = 'e2e-entry'; b.textContent = 'entry'; b.style.cssText = 'position:fixed;left:8px;top:8px;z-index:99999'; b.setAttribute('onclick', c); document.body.appendChild(b); }, code);
    await page.click('#e2e-entry'); await page.evaluate(() => document.getElementById('e2e-entry').remove());
    const w = await p; let u = w ? w.url() : null;
    if (w) { await w.waitForURL(x => String(x).startsWith('https://ftm-crew'), { timeout: 8000 }).catch(() => {}); u = w.url(); await w.close(); }
    opens.push({ label, url: u });
  }
  ok('③ go(chat)・通知センター・申請のトーク・最新のトークはどれも同じ FTM の URL（申請の ID を渡さない）', opens.every(o => o.url === TALK), opens);
  const wc = await page.evaluate(() => { setWorkTab && setWorkTab('chat'); return chatWorkTab(); });
  ok('③ ワークセンターの「通知とチャット」は FTM を開くリンク', /ftm-crew\.m-kubota1984\.chatgpt\.site\/\?from=funergy-plus#talk/.test(wc) && /FTMでトークを開く/.test(wc), wc.slice(0, 200));
  ok('③ 前のチャットの未読の数・印は出さない', await page.evaluate(() => chatUnread() === 0 && chatTabBadge() === '' && chatUnreadThreads() === null));
  const legacyRunning = await page.evaluate(() => !!(window.FUNERGY_CHAT && window.FUNERGY_CHAT.S && window.FUNERGY_CHAT.S.timer));
  ok('③ 前のチャットの読み込み・見張りは動いていない', !legacyRunning);
  // ⑥ 業務の画面は Funergy+ のまま
  await page.evaluate(() => go('requests')); await sleep(1500);
  ok('⑥ 申請の画面は Funergy+ のまま開く', await page.evaluate(() => curPage) === 'requests' && ctx.pages().length === 1, await page.evaluate(() => curPage));
  await page.evaluate(() => go('acct_center')); await sleep(1500);
  ok('⑥ 経理センターも Funergy+ のまま', await page.evaluate(() => curPage) === 'acct_center' && ctx.pages().length === 1, await page.evaluate(() => curPage));
  await shot(page, 'pc-after');
  // ⑤ 店の共用ログイン（同じ画面で、共用ログインの状態にして押す）
  await page.evaluate(() => { window.curStoreLogin = true; chatReset(); chatStart(); });
  const before5 = ctx.pages().length;
  await page.evaluate(() => { go('chat'); ftmOpenTalk(); chatOpenCase('x'); });
  await sleep(1200);
  ok('⑤ 店の共用ログイン：FTM を開かない・ボタンも出さない', ctx.pages().length === before5 && await page.locator('#ftm-talk-fab').count() === 0 && await page.evaluate(() => chatCaseButton({ id: 'x' })) === '');
  await page.evaluate(() => { window.curStoreLogin = false; });
  await ctx.close();
}

/* ---------- ② スマホ：Crew ---------- */
{
  const { ctx, page, ftmHits } = await device('sp', { mobile: true });
  await login(page, who(L.crew));
  const fab = page.locator('#ftm-talk-fab');
  ok('② スマホ：「FTM Talk」が出る', await fab.count() === 1 && await fab.isVisible());
  const box = await fab.boundingBox();
  ok('② スマホ：ボタンが画面の中（右下・指で押せる大きさ）', box && box.x + box.width <= 390 && box.y + box.height <= 844 && box.height >= 44, box);
  const d = await openPageWithInput(page);
  ok('② 入力途中の画面を用意した', !!d, d);
  await shot(page, 'sp-before');
  const pp = ctx.waitForEvent('page', { timeout: 15000 });
  await fab.tap();
  const tab = await pp; await tab.waitForURL(u => String(u).startsWith('https://ftm-crew'), { timeout: 15000 }).catch(() => {});
  ok('② スマホ：別のタブで FTM が開く', String(tab.url()) === TALK, tab.url());
  const after = d ? await draftState(page, d) : null;
  ok('② 元のタブ：入力・画面・店がそのまま', d && after && after.value === d.value && after.page === d.page && after.sentinel === d.sentinel, { d, after });
  await tab.close();
  if (d && d.type !== 'date') { await page.locator('#' + d.id).tap(); await page.keyboard.press('End'); await page.keyboard.type('X'); }
  else if (d) { await page.locator('#' + d.id).fill('2026-12-25'); await sleep(1200); }   // 日付を変えると画面がその日で描き直す（アプリのふつうの動き）
  const after2 = d ? await page.evaluate(d => { const el = document.getElementById(d.id) || document.querySelector('#main-content input[type=date]'); return { value: el ? el.value : null, page: curPage, sentinel: window.__e2eSentinel }; }, d) : null;
  ok('② 戻って入力を続けられる（打った値が画面に効く）', after2 && after2.value === (d.type === 'date' ? '2026-12-25' : d.value + 'X') && after2.sentinel === d.sentinel && after2.page === d.page, after2);
  await shot(page, 'sp-after');
  await ctx.close();
}

/* ---------- ④ 前のチャットの知らせのリンク（?chat=1） ---------- */
{
  const { ctx, page } = await device('legacy', { query: '?chat=1&view=roster#shift' });
  const dlg = await page.evaluate(() => { const d = document.getElementById('ftm-talk-prompt'); return d ? { open: d.open, html: d.innerHTML.slice(0, 300) } : null; });
  ok('④ ?chat=1：自分で押す案内（ダイアログ）だけ出す・勝手に開かない', dlg && dlg.open && /FTMでトークを開く/.test(dlg.html) && ctx.pages().length === 1, dlg);
  ok('④ URL の ?chat=1 だけ外し、ほかは残す', await page.evaluate(() => location.search + location.hash) === '?view=roster#shift', await page.evaluate(() => location.href));
  await ctx.close();
}

ok('画面の JavaScript のエラーが無い（pageerror 0）', allErrors.length === 0, allErrors.slice(0, 5));
const pass = results.filter(r => r.ok).length;
console.log(`\n${pass}/${results.length}`);
if (OUT) fs.writeFileSync(OUT, JSON.stringify({ pass, total: results.length, results, errors: allErrors }, null, 1));
process.exit(pass === results.length ? 0 : 1);
