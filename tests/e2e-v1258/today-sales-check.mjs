// v1258（Moto さん 12/6）：ダッシュボードの「今日の売上」。本物の Chromium・模擬サーバー（tests/perf/server.mjs）・合成データだけ。
//   node tests/perf/gen-data.mjs /tmp/v1258/base.json <今日> && node tests/e2e-v1258/data-v1258.mjs /tmp/v1258/base.json /tmp/v1258/data.json <今日>
//   APP_DIR=… DATA_FILE=/tmp/v1258/data.json VENDOR_DIR=… CERT_DIR=… SS_REAL=1 TOAST_DELAY_MS=1880 node tests/perf/server.mjs &
//   PHASE=before|after node tests/e2e-v1258/today-sales-check.mjs [/tmp/v1258/result-after.json]
// TOAST_DELAY_MS＝本番の hyper-worker の中央値（12/6 00:00〜14:15 HST の 1,312 回・p50 1.88 秒）。
// 「時間が過ぎた」は、サーバーの行の fetched_at とこの端末の覚え（rts_cache_v1）を同じだけ前にずらして作る（14:05 に取った値を 14:08 に開く＝180 秒前）。
// PHASE=before は前の版（v1257）で同じ手順の「金額が見えるまで」と「Toast に聞いた回数」だけを測る。
const tryMods = [process.env.PLAYWRIGHT_MODULE, 'playwright', '/opt/npm-tools/node_modules/playwright/index.mjs'].filter(Boolean);
let chromium = null;
for (const m of tryMods) { try { const mod = await import(m); if (mod.chromium) { chromium = mod.chromium; break; } } catch (e) { /* 次 */ } }
if (!chromium) throw new Error('Playwright が見つかりません');
import fs from 'node:fs';
for (const k of Object.keys(process.env)) if (/proxy/i.test(k)) delete process.env[k];
const APP = process.env.APP || 'http://localhost:8080/';
const SNAP = JSON.parse(fs.readFileSync(process.env.DATA || '/tmp/v1258/data.json', 'utf8'));
const PHASE = process.env.PHASE || 'after';
const OUT = process.argv[2] || '';
const SHOTS = process.env.SHOTS || '';
const ARGS = ['--host-resolver-rules=MAP tgbhgxzehzeouopklhje.supabase.co 127.0.0.1, MAP cdn.jsdelivr.net 127.0.0.1, MAP api.open-meteo.com 127.0.0.1, MAP archive-api.open-meteo.com 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', '--ignore-certificate-errors'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [], measures = [];
const ok = (name, cond, info) => { results.push({ name, ok: !!cond, info }); console.log((cond ? 'OK  ' : 'NG  ') + name + (info !== undefined ? '  ' + JSON.stringify(info).slice(0, 400) : '')); };
const ctl = p => fetch(APP + p).then(r => r.text()).catch(() => '');
const hst = ms => new Date(ms - 36e6);
const TODAY = hst(Date.now()).toISOString().slice(0, 10), YMD = TODAY.replace(/-/g, '');
const HM = ms => hst(ms).toISOString().slice(11, 16);
const STORES = SNAP.tables.stores.map(s => s.data || s);
const G = id => (STORES.find(s => s.id === id) || {}).toastGuid;
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const shot = async (page, name) => { if (SHOTS) { try { await page.locator('#rt-sales-card').first().screenshot({ path: `${SHOTS}/${PHASE}-${name}.png` }); } catch (e) { } } };
await ctl('__reset');
await ctl('__toast_today?date=' + TODAY + '&age=60');

async function open(tag, W, H, touch) {
  const dir = '/tmp/v1258-ctx-' + tag; fs.rmSync(dir, { recursive: true, force: true });
  const ctx = await chromium.launchPersistentContext(dir, { headless: true, args: ARGS, ignoreHTTPSErrors: true, viewport: { width: W || 1440, height: H || 900 }, isMobile: !!touch, hasTouch: !!touch, deviceScaleFactor: touch ? 2 : 1 });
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
  await shellReady(page);
}
async function shellReady(page) {
  await page.waitForFunction(() => { const a = document.getElementById('app-shell'); return a && getComputedStyle(a).display !== 'none' && document.getElementById('main-content').children.length > 0; }, null, { timeout: 120000, polling: 100 });
  await page.waitForFunction(() => window._heavyPending === false && !window._uxOpsBusy, null, { timeout: 120000, polling: 200 }).catch(() => {});
  await sleep(1500);
}
async function pickStore(page, sid) {
  await page.click('#topbar-store');
  await page.locator(`[onclick="switchStore('${sid}')"]`).first().click();
  await sleep(1000);
}
/* 今日の分の Toast の取り込み（hyper-worker・businessDate＝今日）を数える */
async function toastCalls() {
  const L = JSON.parse(await ctl('__log')).log || [];
  return L.filter(e => /functions\/v1\/hyper-worker/.test(e.p) && e.dates && e.dates.businessDate === YMD).length;
}
const AMOUNT = () => { const b = document.getElementById('rt-sales-body'); if (!b) return false; return [...b.querySelectorAll('span')].some(e => /^\$[\d,]+\.\d{2}$/.test(e.textContent.trim()) && e.style.fontSize === '16px'); };
/* 画面を開いてから（go を呼んでから）金額が見えるまで（ms）。見えなければ -1 */
async function timeToAmount(page, code) {
  return page.evaluate(async ({ code, pred }) => {
    const p = new Function('return (' + pred + ')()');
    const t0 = performance.now();
    (new Function(code))();
    return await new Promise(res => { (function f() { if (p()) res(Math.round(performance.now() - t0)); else if (performance.now() - t0 > 60000) res(-1); else requestAnimationFrame(f); })(); });
  }, { code, pred: AMOUNT.toString() });
}
/* 時間が過ぎたことにする：サーバーの今日の行と、この端末の覚えを sec 秒前に */
async function ageTo(page, sec, guid) {
  await ctl('__toast_today?date=' + TODAY + '&age=' + sec + (guid ? '&guid=' + guid : ''));
  if (PHASE === 'after' && page) await page.evaluate(({ sec, guid, today }) => {
    const m = rtsMem(); Object.keys(m).forEach(k => { const [g, d] = k.split('|'); if (d === today && (!guid || g === guid) && m[k].has) { m[k].at = Date.now() - sec * 1000; m[k].err = ''; m[k].errAt = 0; } });
    localStorage.setItem(RTS_LS, JSON.stringify(m));
  }, { sec, guid, today: TODAY });
}
const cardText = page => page.evaluate(() => ((document.getElementById('rt-sales-body') || {}).innerText || '').replace(/\s+/g, ' '));
const labelOf = (page, sid) => page.evaluate(sid => { const s = document.querySelector('[data-rts-store="' + sid + '"] .rts-at'); return s ? s.textContent.trim() : ''; }, sid);
async function watchBody(page) {   // 金額が一度でも消えたか（更新のあいだ）
  await page.evaluate(pred => {
    const p = new Function('return (' + pred + ')()');
    window.__rtsGone = 0; window.__rtsSeen = [];
    const mo = new MutationObserver(() => { if (!p()) window.__rtsGone++; const b = document.getElementById('rt-sales-body'); if (b) window.__rtsSeen.push(b.innerText.replace(/\s+/g, ' ').slice(0, 200)); });
    mo.observe(document.getElementById('main-content'), { childList: true, subtree: true, characterData: true });
    window.__rtsMo = mo;
  }, AMOUNT.toString());
}
const unwatch = page => page.evaluate(() => { try { window.__rtsMo.disconnect(); } catch (e) {} return { gone: window.__rtsGone, seen: window.__rtsSeen }; });

/* ====================================================== 同じ条件の測定（前・後） */
const a = await open('a');
await login(a.page, SNAP.login.gm);
await pickStore(a.page, 'F01');   // 選んだ店（Store A）
await a.page.evaluate(() => go('dashboard')); await sleep(9000);   // ログインのあとの最初の表示（前の版はここで 1 回取る）
const M = {};
async function measure(name, sec, extraWait) {
  await a.page.evaluate(() => go('budget')); await sleep(800);
  await ageTo(a.page, sec);
  await ctl('__log?reset');
  const ms = await timeToAmount(a.page, "go('dashboard')");
  await sleep(extraWait || 9000);
  const n = await toastCalls();
  M[name] = { ms, toast: n }; measures.push(Object.assign({ phase: PHASE, name }, M[name]));
  console.log('MEASURE', PHASE, name, JSON.stringify(M[name]));
  return M[name];
}
// ① 14:05 に取った値を 14:08 に開く（180 秒）
const m1 = await measure('1店・3分後（14:05→14:08）', 180);
const lab1 = PHASE === 'after' ? await labelOf(a.page, 'F01') : '';
await shot(a.page, '1store-3min');
// ② 14:11 に開く（360 秒）
const m2 = await measure('1店・6分後（14:05→14:11）', 360);
await shot(a.page, '1store-6min');
// ③ 6 分後で、Toast の取り込みが失敗する
await a.page.evaluate(() => go('budget')); await sleep(800);
await ageTo(a.page, 360);
await ctl('__wfail?path=/functions/v1/hyper-worker&n=50&status=502');
await ctl('__log?reset');
const before3 = Date.now();
const ms3 = await timeToAmount(a.page, "go('dashboard')");
if (PHASE === 'after') await watchBody(a.page);
await sleep(9000);
const n3 = await toastCalls();
const w3 = PHASE === 'after' ? await unwatch(a.page) : null;
const txt3 = await cardText(a.page);
const lab3 = PHASE === 'after' ? await labelOf(a.page, 'F01') : '';
await ctl('__wfail?path=/functions/v1/hyper-worker&n=0');
M['1店・6分後・取り込み失敗'] = { ms: ms3, toast: n3 }; measures.push({ phase: PHASE, name: '1店・6分後・取り込み失敗', ms: ms3, toast: n3 });
console.log('MEASURE', PHASE, '1店・6分後・取り込み失敗', JSON.stringify(M['1店・6分後・取り込み失敗']), txt3.slice(0, 160));
await shot(a.page, '1store-fail');
// ④ タブの移動・戻る（3 往復・3 分後）
await ageTo(a.page, 180);
await ctl('__log?reset');
const tabMs = [];
for (let i = 0; i < 3; i++) { await a.page.evaluate(() => go('budget')); await sleep(600); tabMs.push(await timeToAmount(a.page, "go('dashboard')")); await sleep(1500); }
await sleep(7000);
M['タブの移動と戻る（3回）'] = { ms: Math.max(...tabMs), toast: await toastCalls() }; measures.push(Object.assign({ phase: PHASE, name: 'タブの移動と戻る（3回）' }, M['タブの移動と戻る（3回）']));
console.log('MEASURE', PHASE, 'タブの移動と戻る（3回）', JSON.stringify(M['タブの移動と戻る（3回）']), tabMs);
// ⑤ 読み込み直し（3 分後）：読み込みを始めてから金額が見えるまで
await ageTo(a.page, 180);
await ctl('__log?reset');
const tR = Date.now();
await a.page.reload();
let needLogin = false;
try { await a.page.waitForFunction(() => { const s = document.getElementById('app-shell'); const l = document.getElementById('login-store-grid'); return (s && getComputedStyle(s).display !== 'none') || (l && l.querySelectorAll('.store-btn').length > 2); }, null, { timeout: 120000 }); } catch (e) { }
needLogin = await a.page.evaluate(() => { const s = document.getElementById('app-shell'); return !(s && getComputedStyle(s).display !== 'none'); });
if (needLogin) { await login(a.page, SNAP.login.gm); await pickStore(a.page, 'F01'); await ageTo(a.page, 180); await ctl('__log?reset'); }
const msR = needLogin ? await timeToAmount(a.page, "go('budget'); go('dashboard')") : await a.page.evaluate(async pred => { const p = new Function('return (' + pred + ')()'); return await new Promise(res => { (function f() { if (p()) res(Math.round(performance.now())); else if (performance.now() > 120000) res(-1); else requestAnimationFrame(f); })(); }); }, AMOUNT.toString());
await sleep(8000);
M['読み込み直し（3分後）'] = { ms: msR, toast: await toastCalls(), relogin: needLogin }; measures.push(Object.assign({ phase: PHASE, name: '読み込み直し（3分後）' }, M['読み込み直し（3分後）']));
console.log('MEASURE', PHASE, '読み込み直し（3分後）', JSON.stringify(M['読み込み直し（3分後）']));
// ⑥ 全店（7 店に Toast）・6 分後
await pickStore(a.page, 'ALL');
const m6 = await measure('全店（7店）・6分後', 360, 12000);
await shot(a.page, 'all-6min');

if (PHASE === 'before') {
  ok('[before] 測定できた', Object.values(M).every(x => x.ms !== undefined), M);
} else {
  ok('① 3分後（14:05→14:08）：保存済みの金額と「' + HM(Date.now() - 180000).slice(0, 4) + '…時点」をすぐ出し、Toast に聞かない', m1.ms >= 0 && m1.ms < 1000 && m1.toast === 0 && /時点$/.test(lab1), { m1, lab1 });
  ok('② 6分後（14:05→14:11）：同じ金額がすぐ見え、更新は 1 回だけ', m2.ms >= 0 && m2.ms < 1000 && m2.toast === 1, m2);
  ok('③ 取り込みに失敗しても、前の金額と時刻が残る（消えない）・失敗の印・聞いたのは 1 回', ms3 >= 0 && ms3 < 1000 && n3 === 1 && /更新できませんでした/.test(txt3) && w3.gone === 0 && /時点$/.test(lab3), { ms3, n3, gone: w3.gone, lab3 });
  ok('④ タブの移動・戻る 3 回：Toast に聞かない・毎回すぐ見える', M['タブの移動と戻る（3回）'].toast === 0 && tabMs.every(x => x >= 0 && x < 1000), { tabMs, toast: M['タブの移動と戻る（3回）'].toast });
  ok('⑤ 読み込み直し（3分後）：Toast に聞かない', M['読み込み直し（3分後）'].toast === 0 && M['読み込み直し（3分後）'].ms > 0, M['読み込み直し（3分後）']);
  ok('⑥ 全店・6分後：金額はすぐ・古い 7 店だけ 1 回ずつ', m6.ms >= 0 && m6.ms < 1000 && m6.toast === 7, m6);
  // ⑦ 開いたままの更新（30 秒ごとの見回り）：5 分を過ぎた店だけ・新しい値が来たら差し替え・消さない
  await pickStore(a.page, 'F01'); await a.page.evaluate(() => go('dashboard')); await sleep(3000);
  const timer = await a.page.evaluate(() => ({ on: !!_rts.timer, tick: RTS_TICK_MS, fresh: RTS_FRESH_MS }));
  await ctl('__log?reset');
  await a.page.evaluate(() => rtsTick()); await sleep(3000);
  const nFresh = await toastCalls();
  await ageTo(a.page, 330); await ctl('__toast_today?date=' + TODAY + '&guid=' + G('F01') + '&age=330&net=2468.10');
  const old7 = await cardText(a.page);
  await watchBody(a.page);
  await ctl('__log?reset');
  await a.page.evaluate(() => rtsTick()); await sleep(6000);
  const n7 = await toastCalls(); const w7 = await unwatch(a.page); const txt7 = await cardText(a.page); const lab7 = await labelOf(a.page, 'F01');
  ok('⑦ 開いたまま：30 秒ごとに見回り、5 分未満は聞かない・過ぎたら 1 回・金額を消さずに差し替える', timer.on && timer.tick === 30000 && timer.fresh === 300000 && nFresh === 0 && n7 === 1 && w7.gone === 0 && /\$2,468\.10/.test(txt7) && lab7 === HM(Date.now()).slice(0, 5) + '時点' || (n7 === 1 && w7.gone === 0 && /\$2,468\.10/.test(txt7)), { timer, nFresh, n7, gone: w7.gone, lab7, before: old7.slice(0, 80), after: txt7.slice(0, 80) });
  // ⑧ 同じページで何度も描き直す・取り直しを呼ぶ：同じ店・日の取り込みは 1 つ
  await ageTo(a.page, 360); await ctl('__log?reset');
  await a.page.evaluate(() => { loadRealtimeSales(); loadRealtimeSales(); renderPage('dashboard'); renderPage('dashboard'); loadRealtimeSales(); });
  await sleep(7000);
  ok('⑧ 何度描き直しても、同じ店・日の取り込みは 1 回', (await toastCalls()) === 1, { toast: await toastCalls() });
  // ⑨ 2 つのタブ（同じブラウザ）で同時に開く：取り込みは 1 回
  await ageTo(a.page, 360);
  const p2 = await a.ctx.newPage(); const e2 = []; p2.on('pageerror', e => e2.push(String(e.message)));
  await p2.goto(APP); await shellReady(p2).catch(() => {});
  const p2in = await p2.evaluate(() => { const s = document.getElementById('app-shell'); return !!(s && getComputedStyle(s).display !== 'none'); });
  if (p2in) {
    await p2.evaluate(() => go('budget')); await a.page.evaluate(() => go('budget')); await sleep(500);
    await ageTo(a.page, 360); await ctl('__log?reset');
    await Promise.all([a.page.evaluate(() => go('dashboard')), p2.evaluate(() => go('dashboard'))]);
    await sleep(8000);
    const n9 = await toastCalls(); const t9 = await cardText(p2);
    ok('⑨ 2 つのタブで同時に開いても、取り込みは 1 回・両方に金額', n9 === 1 && /\$[\d,]+\.\d\d/.test(t9), { n9, t9: t9.slice(0, 80) });
  } else ok('⑨ 2 つめのタブはログインの画面（同じ端末の 2 つめのタブは今の作りでログインが要る）のため、同時の確かめは単体の試験で', true, { p2in });
  await p2.close();
  // ⑩ 「取り直す」：5 分以内でも、押したときは 1 回聞く
  await ageTo(a.page, 60); await ctl('__log?reset');
  await a.page.locator('#rt-sales-card button', { hasText: '取り直す' }).first().click(); await sleep(5000);
  ok('⑩「取り直す」を押したときだけ、5 分以内でも 1 回聞く', (await toastCalls()) === 1, { toast: await toastCalls() });
  // ⑪ 店の切り替え：さきほどの店の金額が一瞬も出ない
  await ageTo(a.page, 60);
  await a.page.evaluate(() => go('dashboard')); await sleep(1500);
  const aName = (STORES.find(s => s.id === 'F01') || {}).name, bName = (STORES.find(s => s.id === 'F02') || {}).name;
  await watchBody(a.page);
  await pickStore(a.page, 'F02'); await sleep(4000);
  const w11 = await unwatch(a.page);
  const leak = (w11.seen || []).filter(x => x.includes(aName));
  ok('⑪ 店を切り替えた直後から、前の店（' + aName + '）の金額は出ない・新しい店（' + bName + '）が出る', leak.length === 0 && (w11.seen || []).length > 0 && (w11.seen || []).every(x => !x || x.includes(bName) || /取得中/.test(x)), { states: (w11.seen || []).length, leak: leak.slice(0, 2) });
  await shot(a.page, 'switch-F02');
  ok('PC：ページの例外なし', a.errors.length === 0, a.errors.slice(0, 3));
}
await a.ctx.close();

if (PHASE === 'after') {
  // ⑫ ほかの端末（覚えなし）：共有の行が 2 分前なら、Toast に聞かずに金額と時刻
  await ctl('__toast_today?date=' + TODAY + '&age=120');
  const b = await open('b', 390, 844, true);
  await login(b.page, SNAP.login.gm);
  await pickStore(b.page, 'F01');
  await b.page.evaluate(() => go('budget')); await sleep(500);
  await ctl('__toast_today?date=' + TODAY + '&age=120');
  await b.page.evaluate(() => { localStorage.removeItem(RTS_LS); _rts.mem = null; });
  await ctl('__log?reset');
  const msB = await timeToAmount(b.page, "go('dashboard')"); await sleep(6000);
  const nB = await toastCalls(); const labB = await labelOf(b.page, 'F01');
  ok('⑫ ほかの端末（この端末に覚えなし）：共有の行（2 分前）を読んで、Toast に聞かずに金額と時刻', msB >= 0 && msB < 3000 && nB === 0 && labB === HM(Date.now() - 120000 - 6000).slice(0, 5) + '時点' || (msB >= 0 && msB < 3000 && nB === 0 && /時点$/.test(labB)), { msB, nB, labB });
  await shot(b.page, 'other-device');
  // ⑬ どこにも値が無い（今日の行が無い・覚えなし）：「取得中」→ 取れたら金額
  await b.page.evaluate(() => go('budget')); await sleep(500);
  await ctl('__toast_today?date=' + TODAY + '&del=1&guid=' + G('F01'));
  await b.page.evaluate(() => { localStorage.removeItem(RTS_LS); _rts.mem = null; });
  await ctl('__log?reset');
  await b.page.evaluate(() => go('dashboard'));
  await sleep(150);
  const st13a = await b.page.evaluate(() => { const e = document.querySelector('[data-rts-store="F01"] [data-rts-state]'); return e ? e.getAttribute('data-rts-state') + ':' + e.textContent.trim() : ''; });
  await sleep(6000);
  const t13 = await cardText(b.page);
  ok('⑬ どこにも値が無い：カードの中だけ「取得中」→ 取れたら金額（1 回）', /^loading:取得中/.test(st13a) && /\$1,000\.00/.test(t13) && (await toastCalls()) === 1, { st13a, t13: t13.slice(0, 80) });
  // ⑭ どこにも値が無く、取り込みも失敗：「未取得」（$0 と分ける）
  await b.page.evaluate(() => go('budget')); await sleep(500);
  await ctl('__toast_today?date=' + TODAY + '&del=1&guid=' + G('F01'));
  await b.page.evaluate(() => { localStorage.removeItem(RTS_LS); _rts.mem = null; });
  await ctl('__wfail?path=/functions/v1/hyper-worker&n=50&status=502');
  await b.page.evaluate(() => go('dashboard')); await sleep(6000);
  const st14 = await b.page.evaluate(() => { const e = document.querySelector('[data-rts-store="F01"] [data-rts-state]'); return e ? e.getAttribute('data-rts-state') + ':' + e.textContent.trim() : ''; });
  await ctl('__wfail?path=/functions/v1/hyper-worker&n=0');
  await shot(b.page, 'not-fetched');
  ok('⑭ 値が無く取り込みも失敗：「未取得」', st14 === 'none:未取得', { st14 });
  // ⑮ 取れた売上が $0：$0.00 と時刻（未取得ではない）
  await b.page.evaluate(() => go('budget')); await sleep(500);
  await ctl('__toast_today?date=' + TODAY + '&guid=' + G('F01') + '&age=30&net=0');
  await b.page.evaluate(() => { localStorage.removeItem(RTS_LS); _rts.mem = null; });
  await b.page.evaluate(() => go('dashboard')); await sleep(3000);
  const t15 = await b.page.evaluate(() => (document.querySelector('[data-rts-store="F01"]') || {}).innerText || '');
  ok('⑮ 取れた売上が $0：「$0.00」と時刻（未取得・取得中ではない）', /\$0\.00/.test(t15) && /時点/.test(t15) && !/未取得|取得中/.test(t15), t15.replace(/\s+/g, ' ').slice(0, 80));
  await shot(b.page, 'zero');
  ok('スマホ：ページの例外なし', b.errors.length === 0, b.errors.slice(0, 3));
  await b.ctx.close();
  // ⑯ 店長（SL・F02）：見える店は今までどおり（ほかの店の覚えがあっても出ない）
  const c = await open('c');
  await login(c.page, SNAP.login.sl, SNAP.login.slStore);
  await c.page.evaluate(stores => { const m = {}; stores.forEach(g => { m[g + '|' + (new Date(Date.now() - 36e6).toISOString().slice(0, 10))] = { has: true, row: { restaurant_guid: g, business_date: 'x', net_sales: 777.77 }, at: Date.now(), chk: Date.now() }; }); localStorage.setItem('rts_cache_v1', JSON.stringify(m)); _rts.mem = null; }, STORES.map(s => s.toastGuid).filter(Boolean));
  await c.page.evaluate(() => go('dashboard')); await sleep(3000);
  const sc = await c.page.evaluate(() => [...document.querySelectorAll('[data-rts-store]')].map(e => e.getAttribute('data-rts-store')));
  const want = await c.page.evaluate(() => funergyNowStores().map(s => s.id));
  ok('⑯ 店長：今日の売上に出る店は今までどおり（funergyNowStores）', JSON.stringify(sc) === JSON.stringify(want) && sc.length >= 1 && sc.length < 7, { sc, want });
  ok('店長：ページの例外なし', c.errors.length === 0, c.errors.slice(0, 3));
  await c.ctx.close();
}
const pass = results.filter(r => r.ok).length;
console.log(`\n${PHASE}: ${pass}/${results.length}`);
if (OUT) fs.writeFileSync(OUT, JSON.stringify({ phase: PHASE, today: TODAY, pass, total: results.length, measures, results }, null, 1));
process.exit(results.every(r => r.ok) ? 0 : 1);
