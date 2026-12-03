// v1250（UI案111）：FTM の Talk を Funergy＋ の小窓で開く。本物のブラウザ（Chromium）・模擬サーバー・合成データだけ（本番にはつながない）。
// FTM のページと ftm-login はブラウザの中で差し替える（外へは出ない）。FTM の代わりは docs/FTM_EMBED_SPEC_JA.md の約束どおりに話す。
//   DATA_FILE=/tmp/v1248/data.json VENDOR_DIR=/tmp/e2e/vendor/node_modules CERT_DIR=/tmp/e2e/cert SS_REAL=1 CSQ4_DB=1 node tests/perf/server.mjs &
//   DATA_FILE=/tmp/v1248/data.json SHOTS=/tmp/ftm/panel node tests/e2e-ftm/ftm-panel.mjs /tmp/ftm/panel.json
// 確かめること（依頼の完了確認 ①〜④ のうち、Funergy＋ 側で確かめられるもの）：
//  ① PC：入力途中の業務の画面の上に、右下 440×660 の小窓（D1）。開いたまま後ろの入力欄に打てる。小窓の中で書いて
//     たたむ・開き直すと、同じ FTM（同じ書きかけ）。閉じたあとも業務の入力・画面・店はそのまま。動かす・大きさ・前面に固定・
//     Moment で大きくする（FTM の size）・FTM の「Funergy＋に戻る」（close）で閉じる。別ウィンドウのボタンは無い（D2 A）
//  ② ログイン：小窓の FTM が ready を送ると、Funergy＋ は本人の印と nonce を ftm-login（action embed）に送り、
//     返ったコードを同じ nonce で FTM に postMessage で渡す（URL に出さない）。見えている／いないを visibility で知らせる
//  ③ 未読の丸：一度開いてから（D3＝開く前に FTM を読み込まない）。FTM の unread の数を出す
//  ④ ログアウト・人の切り替え：小窓と中の FTM を消す。次の人は新しい FTM（前の人の書きかけは出ない）
//  ⑤ スマホ：下から 58%（D5 A）・広げる・閉じると業務の画面に戻る
//  ⑥ FTM につながっていない人（403）・FTM の準備がまだ（ready が来ない）・店舗の共用ログイン（ボタンなし）
import fs from 'node:fs';
const { chromium } = await import('/opt/npm-tools/node_modules/playwright/index.mjs');
for (const k of Object.keys(process.env)) if (/proxy/i.test(k)) delete process.env[k];
const APP = process.env.APP || 'http://localhost:8080/';
const D = JSON.parse(fs.readFileSync(process.env.DATA_FILE, 'utf8'));
const OUT = process.argv[2] || '';
const SHOTS = process.env.SHOTS || '';
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const FTM = 'https://ftm-crew.m-kubota1984.chatgpt.site';
const ARGS = ['--host-resolver-rules=MAP tgbhgxzehzeouopklhje.supabase.co 127.0.0.1, MAP cdn.jsdelivr.net 127.0.0.1, MAP api.open-meteo.com 127.0.0.1, MAP archive-api.open-meteo.com 127.0.0.1', '--ignore-certificate-errors'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [], allErrors = [];
const ok = (name, cond, info) => { results.push({ name, ok: !!cond, info: info === undefined ? null : info }); console.log((cond ? 'OK  ' : 'NG  ') + name + (info !== undefined ? '  ' + JSON.stringify(info).slice(0, 300) : '')); };
const L = D.login;
const store = n => { const e = D.tables.employees.find(x => x.name === n); return e ? e.data.store : ''; };
const who = n => ({ loc: ['ALL', '', undefined].includes(store(n)) ? 'OFFICE' : store(n), name: n });
await fetch(APP.replace(/\/$/, '') + '/__reset').catch(() => {});

// FTM の代わり：embed=1 で枠の中のときだけ約束どおりに話す（mode=silent なら何も言わない＝FTM 側がまだ）
function ftmPage(mode) {
  return `<!doctype html><meta charset="utf-8"><title>FTM</title><body style="margin:0;font:14px sans-serif;background:#fbf7f0">
<div id="who">-</div><textarea id="msg" aria-label="msg"></textarea><button id="send">送信</button>
<button id="moment">Moment</button><button id="talk">Talk</button><button id="back">Funergy+に戻る</button><button id="top">通知設定</button>
<script>
const q=new URLSearchParams(location.search), embed=q.get('embed')==='1' && window.top!==window;
window.__got=[]; window.__href=location.href;
function send(type,extra){ parent.postMessage(Object.assign({source:'ftm-embed',v:1,type},extra||{}),'*'); }
window.addEventListener('message',e=>{ const m=e.data; if(!m||m.source!=='ftm-embed') return; window.__got.push(m);
  if(m.type==='code'){ document.getElementById('who').textContent='signed:'+m.code.slice(0,6)+':'+m.nonce.length; send('signed-in'); send('unread',{total:5,rooms:2}); }
  if(m.type==='logout'){ document.getElementById('msg').value=''; document.getElementById('who').textContent='-'; }
});
document.getElementById('moment').onclick=()=>send('size',{want:'expand'});
document.getElementById('talk').onclick=()=>send('size',{want:'normal'});
document.getElementById('back').onclick=()=>send('close');
document.getElementById('top').onclick=()=>send('open-top');
${mode === 'silent' ? '' : "if(embed) send('ready',{need:'code'});"}
</script></body>`;
}

let devN = 0;
async function device(tag, opts = {}) {
  const dir = '/tmp/ftm/profile-panel-' + tag + '-' + (++devN); fs.rmSync(dir, { recursive: true, force: true });
  // 本物の origin（公開のサイト）から手元の模擬サーバー（127.0.0.1）を呼ぶので、Chromium のローカルネットワークの止めを外す（試験の中だけ）
  const o = { headless: true, args: opts.site ? ARGS.concat(['--disable-features=LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests,PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults']) : ARGS, ignoreHTTPSErrors: true, viewport: opts.vp || { width: 1366, height: 900 }, locale: 'ja-JP', timezoneId: 'Pacific/Honolulu' };
  if (opts.mobile) Object.assign(o, { isMobile: true, hasTouch: true, deviceScaleFactor: 2, viewport: { width: 390, height: 844 } });
  if (opts.site) o.serviceWorkers = 'block';
  const ctx = await chromium.launchPersistentContext(dir, o);
  const hits = { ftm: [], login: [], flag: [], popups: 0 };
  ctx.on('page', () => { hits.popups++; });
  if (opts.init) await ctx.addInitScript(opts.init);
  if (opts.site) {
    // 本物と同じ origin（https://funergy-plus.com）で開く：中身は手元の模擬サーバー。talk.json だけ遅らせて返す（遅い回線）
    await ctx.route('https://funergy-plus.com/**', async r => {
      const u = new URL(r.request().url());
      if (u.pathname === '/ftm-connect/talk.json') hits.flag.push(Date.now());
      if (u.pathname === '/ftm-connect/talk.json' && !opts.site.real) {
        await sleep(opts.site.delay);
        return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ version: 1, embed: opts.site.embed }) });
      }
      const resp = await r.fetch({ url: APP.replace(/\/$/, '') + u.pathname + u.search });
      return r.fulfill({ response: resp });
    });
  }
  const st = { mode: opts.ftmMode || 'talk', loginAnswer: opts.loginAnswer || { status: 200 } };
  await ctx.route(FTM + '/**', async r => { hits.ftm.push(r.request().url()); hits.ftmAt = Date.now(); if (opts.ftmDelay) await sleep(opts.ftmDelay); hits.ftmDone = Date.now(); r.fulfill({ status: 200, contentType: 'text/html', body: ftmPage(st.mode) }); });
  await ctx.route('https://tgbhgxzehzeouopklhje.supabase.co/functions/v1/ftm-login', async r => {
    const req = r.request();
    if (req.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type', 'access-control-allow-methods': 'POST, OPTIONS' } });
    let b = null; try { b = JSON.parse(req.postData() || 'null'); } catch (e) {}
    hits.login.push(b); hits.loginAt = hits.loginAt || Date.now();
    const a = st.loginAnswer;
    const body = a.status === 200 ? { code: 'C'.repeat(43), expires: Date.now() + 60000 } : { error: a.error };
    r.fulfill({ status: a.status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
  });
  const page = ctx.pages()[0] || await ctx.newPage();
  page.on('pageerror', e => allErrors.push(tag + ': ' + String(e.message || e).slice(0, 300)));
  page.on('dialog', d => d.accept().catch(() => {}));
  await page.goto((opts.site ? 'https://funergy-plus.com/' : APP) + (opts.query === undefined ? '?ftm-embed=pilot' : opts.query));
  await page.waitForFunction(() => document.querySelectorAll('#login-store-grid .store-btn').length > 2, null, { timeout: 120000 });
  hits.popups = 0;
  return { ctx, page, hits, st };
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
  await page.evaluate(() => { try { chatStart(); } catch (e) {} });   // 本物はログインの 3 秒あと（待つ時間を縮める）
  await page.waitForSelector('#ftm-talk-fab', { timeout: 15000 });
  await sleep(300);
}
async function shot(page, name) { if (SHOTS) await page.screenshot({ path: SHOTS + '/' + name + '.png' }).catch(() => {}); }
async function typeDraft(page, text) {
  return page.evaluate(t => {
    window.__e2eSentinel = 'kept-' + Math.random();
    const vis = sel => [...document.querySelectorAll(sel)].filter(e => e.offsetParent && !e.disabled && !e.readOnly);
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
const panel = page => page.evaluate(() => { const el = document.getElementById('ftm-panel'); if (!el) return null; const r = el.getBoundingClientRect(); const z = parseFloat(getComputedStyle(document.body).zoom) || 1;
  return { hidden: el.hidden, cls: el.className, x: r.left, y: r.top, w: r.width, h: r.height, z, vw: innerWidth, vh: innerHeight, st: window.ftmPanel.state(), btns: [...el.querySelectorAll('.ftm-pbar [data-act]')].map(b => b.getAttribute('data-act')),
    note: (el.querySelector('.ftm-pnote') || {}).hidden === false ? el.querySelector('.ftm-pnote').textContent.slice(0, 80) : '' }; });
const frameOf = page => page.frames().find(f => f.url().startsWith(FTM));
// 枠の中のボタンを押す（PC は body に zoom:1.1 が掛かっていて、Playwright の位置の計算が枠の中で合わないため、DOM で押す）
const tapIn = (page, sel) => frameOf(page).evaluate(s => document.querySelector(s).click(), sel);
const lastVis = async page => { const g = await frameOf(page).evaluate(() => window.__got.filter(m => m.type === 'visibility').map(m => m.visible)); return { last: g[g.length - 1], n: g.length }; };
const fab = page => page.evaluate(() => { const f = document.getElementById('ftm-talk-fab'); return f ? { shown: !!f.offsetParent, text: f.textContent.trim(), href: f.getAttribute('href') } : null; });

try {
  /* ---------------- ① ② ③ PC ---------------- */
  {
    const { ctx, page, hits } = await device('pc');
    await login(page, who(L.crew));
    const d = await openPageWithInput(page);
    ok('PC：入力途中の業務の画面を用意', !!d, d);
    ok('③ 開く前は FTM を読み込まない（D3 重くしない）', hits.ftm.length === 0 && !(await page.$('#ftm-panel')), { ftm: hits.ftm.length });
    const f0 = await fab(page);
    ok('右下の「チャット」ボタン（小窓のとき）', f0 && f0.shown && /チャット/.test(f0.text), f0);
    await page.click('#ftm-talk-fab');
    await page.waitForFunction(() => window.ftmPanel && window.ftmPanel.state().shown, null, { timeout: 10000 });
    await page.waitForFunction(() => window.ftmPanel.state().signedIn, null, { timeout: 15000 });
    await sleep(400);
    let p = await panel(page);
    const exW = 440 * p.z, exH = 660 * p.z;
    ok('① 小窓は右下に 440×660（D1・PC の 1.1 倍の表示を含む）', !p.hidden && Math.abs(p.w - exW) < 3 && Math.abs(p.h - exH) < 3 && Math.abs(p.vw - (p.x + p.w) - 20 * p.z) < 4 && Math.abs(p.vh - (p.y + p.h) - 20 * p.z) < 4, p);
    ok('① 同じタブのまま（ページは動かない）・別ウィンドウを開かない', page.url().startsWith(APP) && ctx.pages().length === 1, { url: page.url(), pages: ctx.pages().length });
    ok('D2 A：別ウィンドウのボタンは無い（大きく・固定・たたむ・閉じるだけ）', JSON.stringify(p.btns) === JSON.stringify(['big', 'pin', 'min', 'close']), p.btns);
    const fr = frameOf(page);
    ok('小窓の中は FTM の embed の入口（URL に ID・コード・名前を付けない）', fr && fr.url() === FTM + '/?from=funergy-plus&embed=1#talk', fr && fr.url());
    const lg = hits.login[0] || {};
    const mark = await page.evaluate(() => window._hwSession);
    ok('② ready → ftm-login（action embed）にいまの本人の印と nonce（社員 ID・名前は送らない）', hits.login.length === 1 && lg.action === 'embed' && lg.pin_session === mark && !!mark && /^[A-Za-z0-9_-]{43}$/.test(lg.nonce || '') && JSON.stringify(Object.keys(lg).sort()) === JSON.stringify(['action', 'nonce', 'pin_session']), { n: hits.login.length, action: lg.action, nonce: (lg.nonce || '').length, keys: Object.keys(lg) });
    const got = fr ? await fr.evaluate(() => window.__got) : [];
    const code = got.find(m => m.type === 'code');
    ok('② コードは同じ nonce で postMessage（URL に出ない）', code && code.code === 'C'.repeat(43) && code.nonce === lg.nonce && !(await fr.evaluate(() => location.href)).includes('C'.repeat(10)), { code: !!code });
    ok('② 見えていることを知らせる（visibility true）', got.some(m => m.type === 'visibility' && m.visible === true), got.map(m => m.type));
    ok('つないでいます… の表示は消える', p.note === '' , p.note);
    await shot(page, 'pc-open');
    // Codex 12/2 の指摘 3：案内やほかの画面が会話を覆うあいだは「見えていない」・戻ると「見えている」
    let v = await lastVis(page);
    ok('指摘3：開いて会話が見えている：最後の知らせは visible true', v.last === true, v);
    await tapIn(page, '#top'); await sleep(300);
    v = await lastVis(page);
    ok('指摘3：「この設定は FTM の画面で」の案内で会話が隠れる → visible false', (await panel(page)).st.note === 'top' && v.last === false, v);
    await page.click('#ftm-panel .ftm-pnote [data-act="note0"]'); await sleep(300);
    v = await lastVis(page);
    ok('指摘3：案内を閉じて会話が見える → visible true', (await panel(page)).st.note === '' && v.last === true, v);
    await page.evaluate(() => openModal('<p>確かめの画面（試験）</p>')); await sleep(1600);
    v = await lastVis(page);
    ok('指摘3：Funergy＋ のほかの画面が小窓の上に重なる → visible false（1 秒ごとの確かめ）', v.last === false, v);
    await page.evaluate(() => closeModalDirect()); await sleep(1600);
    const v2 = await lastVis(page);
    ok('指摘3：重なりが消える → visible true', v2.last === true, v2);
    await sleep(2500);
    const v3 = await lastVis(page);
    ok('指摘3：変わらないあいだは知らせを繰り返さない', v3.n === v2.n, { before: v2.n, after: v3.n });
    // 開いたまま後ろの業務の入力欄に打てる
    await page.click('#' + d.id, { position: { x: 5, y: 5 } }).catch(() => {});
    await page.evaluate(id => { const el = document.getElementById(id); el.focus(); }, d.id);
    if (d.type !== 'date') { await page.keyboard.press('End'); await page.keyboard.type('・続き'); }
    const s1 = await draftState(page, d);
    ok('① 開いたまま後ろの業務の欄を直せる', d.type === 'date' ? s1.value === d.value : s1.value === d.value + '・続き', s1);
    // 小窓の中で書く → たたむ → 開き直す：同じ書きかけ
    await fr.fill('#msg', '小窓で書いている途中');
    await page.click('#ftm-panel [data-act="min"]');
    await sleep(300);
    p = await panel(page);
    const g1 = await frameOf(page).evaluate(() => window.__got.slice(-1)[0]);
    ok('① たたむ：小窓は隠れる・中の FTM は消さない・見えないことを知らせる', p.hidden && p.st.frame && g1 && g1.type === 'visibility' && g1.visible === false, { hidden: p.hidden, last: g1 });
    const f1 = await fab(page);
    ok('③ 一度開いたあとは未読の丸（FTM の未読のある会話の数）', f1 && f1.shown && /2/.test(f1.text), f1);
    await page.click('#ftm-talk-fab');
    await sleep(300);
    const keep = await frameOf(page).evaluate(() => ({ msg: document.getElementById('msg').value, signed: document.getElementById('who').textContent }));
    ok('① 開き直すと同じ書きかけ・同じログインのまま（読み直さない）', keep.msg === '小窓で書いている途中' && /^signed:/.test(keep.signed) && hits.login.length === 1 && hits.ftm.length === 1, { keep, login: hits.login.length, loads: hits.ftm.length });
    // 動かす・大きさ・位置を覚える
    p = await panel(page);
    const bar = await page.locator('#ftm-panel .ftm-pbar-t').boundingBox();
    await page.mouse.move(bar.x + 20, bar.y + 10); await page.mouse.down(); await page.mouse.move(bar.x - 200, bar.y - 100, { steps: 6 }); await page.mouse.up();
    const p2 = await panel(page);
    ok('① 上の帯で動かせる', p2.x < p.x - 100 && p2.y < p.y - 50, { from: [p.x, p.y], to: [p2.x, p2.y] });
    const rz = await page.locator('#ftm-panel .ftm-prz').boundingBox();
    await page.mouse.move(rz.x + 9, rz.y + 9); await page.mouse.down(); await page.mouse.move(rz.x + 89, rz.y + 49, { steps: 6 }); await page.mouse.up();
    const p3 = await panel(page);
    ok('① 右下で大きさを変えられる', p3.w > p2.w + 50 && p3.h > p2.h + 20, { from: [p2.w, p2.h], to: [p3.w, p3.h] });
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('_ftm_panel_v1') || 'null'));
    ok('① 位置と大きさを覚える（この端末・人の情報は入れない）', saved && saved.geo && Object.keys(saved).every(k => ['geo', 'pinned'].includes(k)), saved);
    await page.click('#ftm-panel [data-act="pin"]');
    p = await panel(page);
    ok('① 前面に固定（アプリの中のほかの画面より上）', /pinned/.test(p.cls) && p.st.pinned, p.cls);
    await page.click('#ftm-panel [data-act="pin"]');
    // Moment：FTM が大きくしたいと言う → 大きく、Talk に戻る → 元の大きさ
    await tapIn(page, '#moment');
    await sleep(300);
    const pb = await panel(page);
    ok('① Moment などで大きくする（FTM の size expand）', pb.st.big && pb.w > pb.vw * 0.85, { w: pb.w, vw: pb.vw });
    await shot(page, 'pc-big');
    await tapIn(page, '#talk');
    await sleep(300);
    const pn = await panel(page);
    ok('① Talk に戻ると元の大きさ（覚えた大きさ）', !pn.st.big && Math.abs(pn.w - p3.w) < 3, { w: pn.w, before: p3.w });
    // FTM の「Funergy＋に戻る」→ 閉じる、× → 閉じて次は一覧（open）
    await tapIn(page, '#back');
    await sleep(300);
    ok('① FTM の「Funergy＋に戻る」で小窓を閉じる', (await panel(page)).hidden);
    await page.click('#ftm-talk-fab'); await sleep(300);
    await page.click('#ftm-panel [data-act="close"]'); await sleep(300);
    const g2 = await frameOf(page).evaluate(() => window.__got.map(m => m.type));
    ok('D4 B：× で閉じると次は Talk の一覧（open を送るだけ）', (await panel(page)).hidden && g2.includes('open'), g2.slice(-3));
    const s2 = await draftState(page, d);
    ok('① 閉じたあとも業務の入力・画面・店はそのまま', s2.value === s1.value && s2.page === d.page && s2.store === d.store && s2.sentinel === d.sentinel, s2);
    // 申請・通知の入口：小窓を開く（D4 B＝一覧）
    for (const fn of ['chatOpenCase', 'chatOpenLatest', 'chatGo']) {
      await page.evaluate(f => { window.ftmPanel.hide(); window[f]('private-id'); }, fn); await sleep(200);
      const pp = await panel(page);
      ok('入口 ' + fn + '：小窓を開く（新しいタブは開かない）', !pp.hidden && ctx.pages().length === 1, { hidden: pp.hidden, pages: ctx.pages().length });
    }
    // ④ ログアウト → 小窓と中の FTM を消す → 次の人は新しい FTM
    await page.evaluate(() => { window._forceLogout = true; try { doLogout(); } catch (e) {} window._forceLogout = false; });
    await sleep(800);
    ok('④ ログアウトで小窓と中の FTM を消す', !(await page.$('#ftm-panel')) && !(await page.$('#ftm-frame')) && !(await page.$('#ftm-talk-fab')));
    await page.waitForFunction(() => document.querySelectorAll('#login-store-grid .store-btn').length > 2, null, { timeout: 60000 });
    await login(page, who(L.sl));
    await page.click('#ftm-talk-fab');
    await page.waitForFunction(() => window.ftmPanel.state().signedIn, null, { timeout: 15000 });
    const fresh = await frameOf(page).evaluate(() => ({ msg: document.getElementById('msg').value }));
    ok('④ 次の人は新しい FTM（前の人の書きかけは出ない）・もう一度本人を確かめる', fresh.msg === '' && hits.login.length === 2 && hits.ftm.length === 2, { fresh, login: hits.login.length, loads: hits.ftm.length });
    await ctx.close();
  }
  /* ---------------- ⑤ スマホ ---------------- */
  {
    const { ctx, page } = await device('phone', { mobile: true });
    await login(page, who(L.crew));
    const d = await openPageWithInput(page);
    await page.tap('#ftm-talk-fab');
    await page.waitForFunction(() => window.ftmPanel && window.ftmPanel.state().signedIn, null, { timeout: 15000 });
    await sleep(400);
    let p = await panel(page);
    ok('⑤ スマホ：同じ画面の手前に下から 58%（D5 A）', !p.hidden && p.st.mode === 'sheet' && Math.abs(p.h - p.vh * 0.58) < 6 && Math.abs(p.y + p.h - p.vh) < 2 && Math.abs(p.w - p.vw) < 2, { h: p.h, vh: p.vh, y: p.y });
    ok('⑤ スマホ：ほかのタブ・アプリに移らない', ctx.pages().length === 1 && page.url().startsWith(APP));
    ok('⑤ スマホ：ボタンは「広げる」と「閉じる」', JSON.stringify(p.btns) === JSON.stringify(['full1', 'min']), p.btns);
    await shot(page, 'phone-open');
    await page.tap('#ftm-panel [data-act="full1"]'); await sleep(300);
    p = await panel(page);
    ok('⑤ 広げると画面いっぱい', p.st.full && Math.abs(p.h - p.vh) < 3, { h: p.h, vh: p.vh });
    await tapIn(page, '#talk'); await sleep(200);   // FTM の size normal → 58% に戻る
    p = await panel(page);
    ok('⑤ FTM が元の大きさを頼むと 58% に戻る', !p.st.full && Math.abs(p.h - p.vh * 0.58) < 6, { h: p.h });
    await page.tap('#ftm-panel [data-act="min"]'); await sleep(300);
    const s = d ? await draftState(page, d) : null;
    ok('⑤ 閉じると編集中の業務の画面に戻る（入力・画面・店はそのまま）', (await panel(page)).hidden && (!d || (s.value === d.value && s.page === d.page && s.sentinel === d.sentinel)), s);
    await ctx.close();
  }
  /* ---------------- ⑥ つながっていない・準備がまだ・店舗の共用ログイン・旗が無い ---------------- */
  {
    const { ctx, page } = await device('unlinked', { loginAnswer: { status: 403, error: 'unavailable_identity' } });
    await login(page, who(L.crew));
    await page.click('#ftm-talk-fab');
    await page.waitForFunction(() => window.ftmPanel.state().note === 'unlinked', null, { timeout: 15000 });
    const p = await panel(page);
    ok('⑥ FTM につながっていない人：本部に頼む案内（コードは渡さない）', /まだ FTM につながっていません/.test(p.note) && !p.st.signedIn, p.note);
    const got = await frameOf(page).evaluate(() => window.__got.map(m => m.type));
    ok('⑥ つながっていない人には code を送らない', !got.includes('code'), got);
    await ctx.close();
  }
  {
    const { ctx, page, hits } = await device('notready', { ftmMode: 'silent' });
    await login(page, who(L.crew));
    await page.click('#ftm-talk-fab');
    await page.waitForFunction(() => window.ftmPanel.state().note === 'notready', null, { timeout: 25000 });
    const p = await panel(page);
    const gotN = await frameOf(page).evaluate(() => window.__got.filter(m => m.type === 'code').length);
    ok('⑥ FTM 側がまだ（ready が来ない）：準備ができていない案内と「FTM を開く」・コードは渡さない（v1251：先に頼んだコードは使わずに捨てる）', /準備ができていません/.test(p.note) && hits.login.length <= 1 && gotN === 0, { note: p.note, login: hits.login.length, code: gotN });
    await ctx.close();
  }
  {
    const { ctx, page } = await device('store');
    await login(page, who(L.crew));
    await page.evaluate(() => { window.curStoreLogin = true; chatReset(); chatStart(); try { window.ftmOpenTalk(); } catch (e) {} });
    await sleep(800);
    const st = await page.evaluate(() => ({ fab: !!document.getElementById('ftm-talk-fab'), panel: !!document.getElementById('ftm-panel') }));
    ok('⑥ 店舗の共用ログイン：ボタンも小窓も出さない', !st.fab && !st.panel, st);
    await ctx.close();
  }
  {
    const { ctx, page, hits } = await device('flagoff', { query: '' });
    await login(page, who(L.crew));
    const f = await fab(page);
    ok('旗が無いとき（talk.json の embed:false・試しの印なし）は今まで（v1249）の「FTM Talk」のまま', f && /FTM Talk/.test(f.text) && !(await page.$('#ftm-panel')) && hits.ftm.length === 0, f);
    await ctx.close();
  }
  /* ---------------- Codex 12/2 の指摘 2：旗の確かめ中（遅い回線）の最初のタップ ---------------- */
  {
    const { ctx, page, hits } = await device('slow-on', { site: { delay: 3000, embed: true }, query: '' });
    await login(page, who(L.crew));
    const t0 = await page.evaluate(() => window.ftmPanel.state().shown);
    await page.click('#ftm-talk-fab'); await page.click('#ftm-talk-fab');
    await sleep(200);
    const mid = await page.evaluate(() => ({ panel: !!document.getElementById('ftm-panel'), busy: (document.getElementById('ftm-talk-fab') || {}).getAttribute?.('aria-busy') || null }));
    ok('指摘2：遅い回線：旗を確かめているあいだに押しても、別ウィンドウも小窓もまだ開かない', !t0 && !mid.panel && hits.popups === 0 && hits.flag.length === 1 && mid.busy === 'true', { mid, popups: hits.popups, flag: hits.flag.length });
    await page.waitForFunction(() => window.ftmPanel.state().signedIn, null, { timeout: 20000 });
    await sleep(500);
    const p = await panel(page);
    ok('指摘2：旗が embed:true で返ると、一度だけ小窓（別ウィンドウは開かない・FTM の読み込みと本人の確かめは 1 回）', !p.hidden && hits.popups === 0 && ctx.pages().length === 1 && hits.ftm.length === 1 && hits.login.length === 1 && page.url().startsWith('https://funergy-plus.com/'), { popups: hits.popups, pages: ctx.pages().length, ftm: hits.ftm.length, login: hits.login.length });
    const f = await fab(page);
    ok('指摘2：その後のボタンは「チャット」（小窓）', f && /チャット/.test(f.text), f);
    await ctx.close();
  }
  {
    const { ctx, page, hits } = await device('slow-off', { site: { delay: 3000, embed: false }, query: '' });
    await login(page, who(L.crew));
    await page.click('#ftm-talk-fab'); await page.click('#ftm-talk-fab');
    await sleep(200);
    const before = hits.popups;
    await sleep(3500);
    ok('指摘2：旗が embed:false で返ると、今まで（v1249）の別の小さいウィンドウを一度だけ（2 回押しても 1 つ）', before === 0 && hits.popups === 1 && !(await page.$('#ftm-panel')) && hits.login.length === 0, { before, popups: hits.popups, login: hits.login.length });
    await ctx.close();
  }
  {
    const { ctx, page, hits } = await device('slow-late', { site: { delay: 6500, embed: false }, query: '' });
    await login(page, who(L.crew));
    await page.click('#ftm-talk-fab');
    await sleep(7200);
    const dlg = await page.evaluate(() => { const d = document.getElementById('ftm-talk-prompt'); return d ? { open: d.open, link: (d.querySelector('a') || {}).href || '' } : null; });
    ok('指摘2：とても遅いとき（押してから 5 秒より後）は、勝手に窓を開かず「FTMでトークを開く」を押す案内', hits.popups === 0 && dlg && dlg.open && dlg.link.startsWith(FTM), { popups: hits.popups, dlg });
    await ctx.close();
  }
  {
    const { ctx, page, hits } = await device('slow-phone', { mobile: true, site: { delay: 3000, embed: true }, query: '' });
    await login(page, who(L.crew));
    await page.tap('#ftm-talk-fab');
    await page.waitForFunction(() => window.ftmPanel && window.ftmPanel.state().signedIn, null, { timeout: 20000 });
    const p = await panel(page);
    ok('指摘2：スマホも同じ：遅い回線の最初のタップで別タブを開かず、旗のあとに手前のパネル', !p.hidden && p.st.mode === 'sheet' && hits.popups === 0 && ctx.pages().length === 1, { popups: hits.popups, mode: p.st.mode });
    await ctx.close();
  }
  /* ---------------- v1251：開いたら FTM の読み込みと同時に本人のコードを頼む（初めて開くときの待ちを短く） ---------------- */
  {
    const { ctx, page, hits } = await device('prefetch', { ftmDelay: 1500 });
    await login(page, who(L.crew));
    const t0 = Date.now();
    await page.click('#ftm-talk-fab');
    await page.waitForFunction(() => window.ftmPanel.state().signedIn, null, { timeout: 20000 });
    const ms = Date.now() - t0;
    const got = await frameOf(page).evaluate(() => window.__got.filter(m => m.type === 'code'));
    const lg = hits.login[0] || {};
    ok('v1251：FTM の画面が届く前に ftm-login に頼む（並べて待つ）・コードは ready のあとに同じ nonce で 1 回だけ渡す', hits.login.length === 1 && hits.loginAt < hits.ftmDone && got.length === 1 && got[0].nonce === lg.nonce, { loginBeforeFtm: hits.ftmDone - hits.loginAt, login: hits.login.length, codes: got.length, ms });
    await ctx.close();
  }
  /* ---------------- 全員に公開（リポジトリの ftm-connect/talk.json をそのまま配る・試しの印なし） ---------------- */
  if (process.env.REAL_FLAG === '1') {
    const flag = JSON.parse(fs.readFileSync(new URL('../../ftm-connect/talk.json', import.meta.url), 'utf8'));
    ok('公開：リポジトリの talk.json は {"version":1,"embed":true}', flag.version === 1 && flag.embed === true, flag);
    {
      const { ctx, page, hits } = await device('rollout', { site: { real: true }, query: '' });
      const pil = await page.evaluate(() => localStorage.getItem('_ftm_embed_pilot'));
      await login(page, who(L.crew));
      await page.click('#ftm-talk-fab');
      await page.waitForFunction(() => window.ftmPanel && window.ftmPanel.state().signedIn, null, { timeout: 20000 });
      const p = await panel(page);
      ok('公開：試しの印を一度も付けていないブラウザで、通常の URL から個人ログイン →「チャット」を押すだけで小窓', pil === null && !p.hidden && hits.popups === 0 && ctx.pages().length === 1 && hits.login.length === 1 && page.url().startsWith('https://funergy-plus.com/'), { pilot: pil, popups: hits.popups, login: hits.login.length });
      await page.evaluate(() => { window.curStoreLogin = true; chatReset(); chatStart(); try { window.ftmOpenTalk(); } catch (e) {} });
      await sleep(800);
      const st = await page.evaluate(() => ({ fab: !!document.getElementById('ftm-talk-fab'), panel: !!document.getElementById('ftm-panel') }));
      ok('公開：店舗の共用ログインはボタンも小窓も出さない（今まで）', !st.fab && !st.panel, st);
      await ctx.close();
    }
    {
      const { ctx, page, hits } = await device('rollout-installed', { site: { real: true }, query: '', init: 'window.Capacitor = { isNativePlatform: () => true };' });
      await login(page, who(L.crew));
      const f = await fab(page);
      ok('公開：インストール版（Capacitor）は今まで（talk.json が true でも小窓にしない・talk.json を読まない）', f && /FTM Talk/.test(f.text) && hits.flag.length === 0, { fab: f, flag: hits.flag.length });
      await ctx.close();
    }
  }
  /* ---------------- Codex 12/2 の指摘 1：インストール版では小窓にしない（Web 版だけ） ---------------- */
  {
    const { ctx, page, hits } = await device('installed', { init: 'window.Capacitor = { isNativePlatform: () => true };' });
    await login(page, who(L.crew));
    const f = await fab(page);
    await page.click('#ftm-talk-fab'); await sleep(800);
    ok('指摘1：インストール版（Capacitor）は試しの印があっても小窓にしない（今まで（v1249）の開き方・ftm-login に頼まない）', f && /FTM Talk/.test(f.text) && !(await page.$('#ftm-panel')) && hits.login.length === 0 && hits.ftm.length <= 1, { fab: f, login: hits.login.length, popups: hits.popups });
    await ctx.close();
  }
} catch (e) { ok('例外なく最後まで', false, String(e && e.stack || e).slice(0, 600)); }

ok('ページのエラーが無い（pageerror 0）', allErrors.length === 0, allErrors.slice(0, 5));
const pass = results.filter(r => r.ok).length;
console.log(pass + '/' + results.length);
if (OUT) fs.writeFileSync(OUT, JSON.stringify({ pass, total: results.length, results, errors: allErrors }, null, 1));
process.exit(pass === results.length ? 0 : 1);
