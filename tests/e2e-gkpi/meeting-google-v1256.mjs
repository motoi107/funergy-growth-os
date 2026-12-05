// v1256（Moto さん 12/5「会議 ＞ KPI推移 ＞ Googleレビュー」）：本物の Chromium で、会議の達成状況カードと KPI推移の表の Google の実績を確かめる。
// 模擬サーバー（tests/perf/server.mjs・SS_REAL=1）と合成データだけ。関数 google-reviews の答えは page.route が返す（本番にはつながない）。
//   node tests/perf/gen-data.mjs /tmp/gk/base.json 2026-12-05
//   node tests/e2e-gkpi/data-gkpi.mjs /tmp/gk/base.json /tmp/gk/data.json
//   DATA_FILE=/tmp/gk/data.json VENDOR_DIR=… CERT_DIR=… SS_REAL=1 node tests/perf/server.mjs &
//   DATA=/tmp/gk/data.json node tests/e2e-gkpi/meeting-google-v1256.mjs [/tmp/gk/result.json]
// 3 つの段（Google の答え）：
//   P＝今の本番と同じ：Business Profile はつながっているが口コミは 403（F01・F02・F05 は結んだがまだ取れていない）・Places だけの店（F04-K など）
//   S＝次の取り込みが成功：F01・F02・F05 が 2026-11 から取れた（F02 の 12 月は 0 件）
//   F＝そのあとまた 403：保存した口コミ（月の平均）はそのまま
const tryMods = [process.env.PLAYWRIGHT_MODULE, 'playwright', '/opt/npm-tools/node_modules/playwright/index.mjs'].filter(Boolean);
let chromium = null;
for (const m of tryMods) { try { const mod = await import(m); if (mod.chromium) { chromium = mod.chromium; break; } } catch (e) { /* 次を試す */ } }
if (!chromium) throw new Error('Playwright が見つかりません');
import fs from 'node:fs';
for (const k of Object.keys(process.env)) if (/proxy/i.test(k)) delete process.env[k];
const APP = process.env.APP || 'http://localhost:8080/';
const SNAP = JSON.parse(fs.readFileSync(process.env.DATA || '/tmp/gk/data.json', 'utf8'));
const LOGIN = SNAP.login;
const ARGS = ['--host-resolver-rules=MAP tgbhgxzehzeouopklhje.supabase.co 127.0.0.1, MAP cdn.jsdelivr.net 127.0.0.1, MAP api.open-meteo.com 127.0.0.1, MAP archive-api.open-meteo.com 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', '--ignore-certificate-errors'];
const OUT = process.argv[2] || '';
const SHOTS = process.env.SHOTS || '';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [], report = [];
const ok = (name, cond, info) => { results.push({ name, ok: !!cond }); console.log((cond ? 'OK  ' : 'NG  ') + name + (info !== undefined ? '  ' + JSON.stringify(info).slice(0, 500) : '')); };
try { await fetch(APP + '__reset'); } catch (e) { /* 模擬サーバーだけ */ }

/* ---------------------------------------------------------------- 関数 google-reviews の答え（合成） */
const G = { phase: 'P', calls: [] };
const PLACES = ['F01', 'F02', 'F04-A', 'F04-K', 'F04-P', 'F05', 'F06'];
const LINKED = ['F01', 'F02', 'F05'];
const SYNC_AT = '2026-12-05T14:30:00Z';
const MONTHS = { '2026-11': { F01: { avg: 4.62, cnt: 13 }, F02: { avg: 4.8, cnt: 5 }, F05: { avg: 4.25, cnt: 8 } }, '2026-12': { F01: { avg: 4.5, cnt: 4 }, F05: { avg: 5, cnt: 1 } } };
function answer(action) {
  const ok2 = G.phase === 'S';
  const synced = G.phase !== 'P';
  if (action === 'whoami') return { me: { emp: LOGIN.gmId, role: 'gm', name: LOGIN.gm }, fn: 3, places: true, oauth: true };
  if (action === 'status') {
    const stores = {};
    PLACES.forEach(id => { stores[id] = { place: true, loc: false, rating: null, total: null, synced_at: null, from: null }; });
    LINKED.forEach(id => { stores[id] = Object.assign(stores[id], { loc: true, synced_at: synced ? SYNC_AT : null, from: synced ? '2026-11' : null }); });
    return { bp: { status: ok2 ? 'ok' : 'pending', connected: true, connected_at: '2026-11-27T22:54:58Z', checked_at: SYNC_AT, last_ok_at: synced ? SYNC_AT : null, error: ok2 ? null : 'reviews_403' },
      stores, run: { at: SYNC_AT, kind: 'daily', ok: ok2 } };
  }
  if (action === 'kpi') {
    if (!synced) return { connected: true, status: 'pending', last_ok_at: null, auto: [], from: {}, months: {}, overall: {}, places: PLACES };
    return { connected: true, status: ok2 ? 'ok' : 'pending', last_ok_at: SYNC_AT, auto: LINKED, from: { F01: '2026-11', F02: '2026-11', F05: '2026-11' },
      months: MONTHS, overall: { F01: { rating: 4.1, total: 820, at: SYNC_AT } }, places: PLACES };
  }
  return { error: 'unknown_action' };
}

async function open(W, H, touch) {
  const dir = '/tmp/gk1256-' + W; fs.rmSync(dir, { recursive: true, force: true });
  const ctx = await chromium.launchPersistentContext(dir, { headless: true, args: ARGS, ignoreHTTPSErrors: true, viewport: { width: W, height: H }, isMobile: touch, hasTouch: touch, deviceScaleFactor: touch ? 2 : 1 });
  await ctx.route('**/functions/v1/google-reviews', async route => {
    const req = route.request();
    const cors = { 'access-control-allow-origin': req.headers().origin || '*', 'access-control-allow-headers': 'authorization, apikey, content-type', 'access-control-allow-methods': 'POST, OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    let b = {}; try { b = JSON.parse(req.postData() || '{}'); } catch (e) { /* 空 */ }
    G.calls.push(b.action);
    return route.fulfill({ status: 200, headers: Object.assign({ 'content-type': 'application/json' }, cors), body: JSON.stringify(answer(b.action)) });
  });
  const page = ctx.pages()[0] || await ctx.newPage();
  const errors = []; page.on('pageerror', e => errors.push(String(e.message || e).slice(0, 200)));
  page.on('dialog', d => d.dismiss().catch(() => {}));
  return { ctx, page, errors };
}
async function login(page) {
  await page.goto(APP);
  await page.waitForFunction(() => document.querySelectorAll('#login-store-grid .store-btn').length > 2, null, { timeout: 120000 });
  await page.evaluate(() => setLang('ja'));
  await page.evaluate(() => loginPickLocation('OFFICE'));
  await page.locator('#login-name-grid .store-btn', { hasText: LOGIN.gm }).first().click();
  const mail = await page.evaluate(() => { const m = document.getElementById('login-step-mail'); return !!(m && m.style.display !== 'none'); }).catch(() => false);
  if (mail) await page.click('#ml-pin');
  await page.fill('#login-pin-input', '1234'); await page.click('#login-pin-btn');
  await page.waitForFunction(() => { const a = document.getElementById('app-shell'); return a && getComputedStyle(a).display !== 'none' && document.getElementById('main-content').children.length > 0; }, null, { timeout: 120000, polling: 100 });
  await page.waitForFunction(() => window._heavyPending === false && !window._uxOpsBusy, null, { timeout: 120000, polling: 200 }).catch(() => {});
  await sleep(1200);
}
async function pickStore(page, sid) {
  await page.click('#topbar-store');
  await page.locator(`[onclick="switchStore('${sid}')"]`).first().click();
  await sleep(1000);
}
async function openMeeting(page, sid) {
  await pickStore(page, sid);
  await page.evaluate(() => go('meeting'));
  await page.waitForSelector('[data-meet-matrix]', { timeout: 60000 });
  await settle(page);
}
async function pickMonth(page, ym) {
  const off = await page.evaluate(v => { const s = document.querySelector('select[onchange^="setBudgetMonthSel"]'); const o = [...s.options].find(x => x.textContent.startsWith(v.slice(0, 4) + '年' + parseInt(v.slice(5), 10) + '月')); return o ? o.value : null; }, ym);
  await page.selectOption('select[onchange^="setBudgetMonthSel"]', off);
  await page.waitForSelector('[data-meet-matrix]', { timeout: 60000 });
  await settle(page);
}
/* Google の答えが届いて描き直しが落ち着くまで（状態と月の平均の両方） */
async function settle(page) {
  await page.waitForFunction(() => { const g = window._grState && _grState(); return !!(g && g.status && g.kpi && !g.statusP && !g.kpiP); }, null, { timeout: 30000, polling: 200 }).catch(() => {});
  await sleep(1500);
}
/* 段を変えたあと、次の読み直し（10 分ごと・60 秒ごと）を待たずに読み直す＝「次の同期のあと」の代わり */
async function refresh(page) {
  await page.evaluate(() => { const g = _grState(); if (g.status) g.status._at = 0; g.statusFail = 0; g.kpiFail = 0; return grLoadKpi(true); });
  await page.evaluate(() => { if (typeof grLinkedOf === 'function') grLinkedOf('F01'); });
  await settle(page); await sleep(800);
}
/* KPI推移の表（Google の実績の行）とカードのタイル */
const read = (page, sid) => page.evaluate(sid => {
  const card = document.querySelector('[data-meet-matrix="' + sid + '"]');
  let cells = null, selYm = null;
  if (card) {
    const rows = [...card.querySelectorAll('tr')];
    const i = rows.findIndex(r => /Googleレビュー/.test(r.innerText) && /目標/.test(r.innerText));
    if (i >= 0) cells = [...rows[i + 1].querySelectorAll('td')].slice(1).map(td => ({ text: td.innerText.replace(/✎|自動|auto/g, '').split('\n')[0].trim(), g: td.getAttribute('data-meet-g') || '', title: td.getAttribute('title') || '', edit: /✎/.test(td.innerText), auto: !!td.querySelector('[data-meet-auto]'), off: td.getAttribute('data-off') === '1' }));
  }
  const tile = document.querySelector('[data-meet-tiles="' + sid + '"] [data-meet-kpi="google"]');
  let act = null, st = null, note = '';
  if (tile) {
    const cap = [...tile.querySelectorAll('div')].find(d => d.children.length === 0 && d.textContent.trim() === '実績');
    act = cap ? cap.nextElementSibling.querySelector('span').textContent.trim() : null;
    st = tile.getAttribute('data-meet-st');
    note = tile.innerText;
  }
  return { cells, act, st, note, tileExists: !!tile, rowExists: !!cells };
}, sid);
const num = s => { const m = /([0-9]+(?:\.[0-9]+)?)/.exec(String(s || '')); return m ? Number(m[1]) : null; };
const M = ym => parseInt(ym.slice(5), 10);   // 表の列（1〜12 月）
/* カードと表の同じ月が同じか（値なら同じ数・無いなら両方「—」か両方「未接続」） */
function same(r, ym) {
  const c = r.cells[M(ym) - 1];
  if (r.act === '未接続' || c.text === '未接続') return r.act === c.text;
  if (r.act === '—' || c.text === '—') return r.act === c.text;
  return Math.abs(num(r.act) - num(c.text)) < 1e-9;
}
function row(tag, sid, ym, r, stored) {
  const c = r.cells ? r.cells[M(ym) - 1] : null;
  report.push({ tag, sid, ym, stored, card: r.act, table: c ? c.text : '（行なし）' });
}

const { ctx, page, errors } = await open(1440, 900, false);
try {
  await login(page);
  /* ---------------- P：今の本番と同じ */
  await openMeeting(page, 'F01');
  let r = await read(page, 'F01');
  ok('P：F01 に Google の行とタイルがある', r.rowExists && r.tileExists, { row: r.rowExists, tile: r.tileExists });
  ok('P：F01 の 1〜6 月は Excel の会議記録（4.1）', r.cells.slice(0, 6).every(c => c.text === '4.1' && !c.edit), r.cells.slice(0, 6));
  ok('P：F01 の 7〜9 月は「—」（記録なし・0 や未達にしない）', r.cells.slice(6, 9).every(c => c.text === '—' && c.g === 'none'), r.cells.slice(6, 9));
  ok('P：F01 の 12 月は「—」・理由は口コミの読み取りが断られている（reviews_403）', r.cells[11].text === '—' && /断っています/.test(r.cells[11].title) && /reviews_403/.test(r.cells[11].title), r.cells[11]);
  ok('P：F01 の 10・11 月は会議の表の手入力（✎）', r.cells[9].text === '4.3' && r.cells[9].edit && r.cells[10].text === '4.1' && r.cells[10].edit, [r.cells[9], r.cells[10]]);
  ok('P：自動の値が無いあいだは「自動」の印はどの月にも無い', r.cells.every(c => !c.auto), r.cells.filter(c => c.auto));
  ok('P：F01 の 12 月：カード＝表（「—」）・カードに理由', same(r, '2026-12') && /断っています/.test(r.note), { act: r.act, note: r.note.slice(0, 120) });
  row('P（今の本番と同じ）', 'F01', '2026-12', r, 'なし（口コミ 0 件・403）');
  await pickStore(page, 'F04-K'); await settle(page);
  r = await read(page, 'F04-K');
  ok('P：F04-K（Places だけ・Business Profile に結んでいない）の 7〜12 月は「未接続」', r.cells.slice(6).every(c => c.text === '未接続' && c.g === 'unlinked'), r.cells.slice(6));
  ok('P：F04-K のカードも「未接続」（0 や未達にしない）', r.act === '未接続' && r.st !== 'miss', { act: r.act, st: r.st });
  row('P（今の本番と同じ）', 'F04-K', '2026-12', r, 'なし（Business Profile に結んでいない）');
  await pickStore(page, 'F06'); await settle(page);
  r = await read(page, 'F06');
  ok('P：F06（KPI設定で Google を使わない）は行もタイルも出さない', !r.rowExists && !r.tileExists, r);

  /* ---------------- S：次の取り込みが成功（保存した履歴がすぐ出る） */
  G.phase = 'S';
  await pickStore(page, 'F01'); await refresh(page);
  r = await read(page, 'F01');
  ok('S：F01 の 12 月＝4.5（この月 4 件の平均）', r.cells[11].text === '4.5' && r.cells[11].g === 'auto' && /4 件の平均/.test(r.cells[11].title), r.cells[11]);
  ok('S：F01 の 11 月＝4.6（自動 4.62・会議の手入力 4.1 より先）・✎ なし', r.cells[10].text === '4.6' && !r.cells[10].edit && r.cells[10].g === 'auto', r.cells[10]);
  ok('S（12/5 の答え 4）：11・12 月に「自動」の印・11 月の手入力 4.1 は消さずに理由の文に（自動を優先）', r.cells[10].auto && r.cells[11].auto && /会議の表の手入力 ★4\.1 は残しています（自動を優先）/.test(r.cells[10].title), [r.cells[10], r.cells[11]]);
  ok('S：手入力の 10 月は「自動」の印なし・✎ のまま', !r.cells[9].auto && r.cells[9].edit, r.cells[9]);
  ok('S：F01 の 10 月は記録の始まり（2026-11）より前なので会議の手入力 4.3 のまま', r.cells[9].text === '4.3' && r.cells[9].edit, r.cells[9]);
  ok('S：F01 の 7〜9 月は「—」・理由は記録の始まり', r.cells.slice(6, 9).every(c => c.text === '—' && /2026-11 から/.test(c.title)), r.cells.slice(6, 9));
  ok('S：今の総合評価 4.1 を 11・12 月にコピーしない', r.cells[10].text !== '4.1' && r.cells[11].text !== '4.1');
  ok('S：F01 の 12 月：カード ★4.5＝表 4.5', same(r, '2026-12') && r.act === '★4.5', { act: r.act });
  row('S（次の取り込みが成功）', 'F01', '2026-12', r, '4.50（4 件）');
  await pickMonth(page, '2026-11');
  r = await read(page, 'F01');
  ok('S：月を 11 月に：カード ★4.6＝表 4.6・目標 4.4 で達成', same(r, '2026-11') && r.act === '★4.6' && r.st === 'ok', { act: r.act, st: r.st });
  row('S（次の取り込みが成功）', 'F01', '2026-11', r, '4.62（13 件）');
  await pickMonth(page, '2026-10');
  r = await read(page, 'F01');
  ok('S：月を 10 月に：カード＝表＝会議の手入力 4.3', same(r, '2026-10') && r.act === '★4.3', { act: r.act });
  row('S（次の取り込みが成功）', 'F01', '2026-10', r, 'なし（記録は 11 月から・会議の手入力 4.3）');
  await pickMonth(page, '2026-12');
  await pickStore(page, 'F02'); await settle(page);
  r = await read(page, 'F02');
  ok('S：F02 の 11 月＝4.8（目標なしでも実績は出す・判定の色なし）', r.cells[10].text === '4.8', r.cells[10]);
  ok('S：F02 の 12 月は口コミ 0 件＝「—」と「自動」（手入力にも総合評価にも落とさない）', r.cells[11].text === '—' && r.cells[11].auto && /まだありません/.test(r.cells[11].title), r.cells[11]);
  ok('S：F02 の 12 月：カード＝表（「—」）', same(r, '2026-12'), { act: r.act });
  row('S（次の取り込みが成功）', 'F02', '2026-12', r, 'なし（この月 0 件）');
  await pickMonth(page, '2026-11');
  r = await read(page, 'F02');
  ok('S：F02 を 11 月に：カード ★4.8＝表 4.8（目標なし＝判定なし・未達にしない）', same(r, '2026-11') && r.act === '★4.8' && r.st !== 'miss', { act: r.act, st: r.st });
  row('S（次の取り込みが成功）', 'F02', '2026-11', r, '4.80（5 件）');
  await pickMonth(page, '2026-12');
  await pickStore(page, 'F05'); await settle(page);
  r = await read(page, 'F05');
  ok('S：F05 の 11 月＝4.3（4.25 を小数 1 桁）・12 月＝5.0', r.cells[10].text === '4.3' && r.cells[11].text === '5.0', [r.cells[10], r.cells[11]]);
  ok('S：F05 の 12 月：カード ★5.0＝表 5.0', same(r, '2026-12') && r.act === '★5.0', { act: r.act });
  row('S（次の取り込みが成功）', 'F05', '2026-12', r, '5.00（1 件）');
  await pickStore(page, 'F04-K'); await settle(page);
  r = await read(page, 'F04-K');
  ok('S：F04-K は「未接続」のまま', r.cells.slice(6).every(c => c.text === '未接続') && r.act === '未接続');
  if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await pickStore(page, 'F01'); await settle(page); await page.locator('[data-meet-matrix="F01"]').scrollIntoViewIfNeeded(); await page.screenshot({ path: SHOTS + '/meeting-google-F01-1440.png' }); }

  /* ---------------- 読み込み直し */
  await page.reload(); await login(page); await openMeeting(page, 'F01');
  r = await read(page, 'F01');
  ok('読み込み直したあと：F01 の 12 月 4.5・11 月 4.6・カード＝表', r.cells[11].text === '4.5' && r.cells[10].text === '4.6' && same(r, '2026-12'), { dec: r.cells[11].text, nov: r.cells[10].text, act: r.act });
  row('読み込み直したあと', 'F01', '2026-12', r, '4.50（4 件）');

  /* ---------------- F：そのあと取り込みがまた失敗（保存した月の平均は残る） */
  G.phase = 'F';
  await refresh(page);
  r = await read(page, 'F01');
  ok('F：取り込みが失敗しても前に取れた 12 月 4.5・11 月 4.6 は出たまま', r.cells[11].text === '4.5' && r.cells[10].text === '4.6' && same(r, '2026-12'), { dec: r.cells[11].text, nov: r.cells[10].text });
  row('F（そのあとまた失敗）', 'F01', '2026-12', r, '4.50（4 件・保存したまま）');

  ok('会議タブは Places（評価と口コミを見る）を呼ばない', !G.calls.includes('places_now'), [...new Set(G.calls)]);
  ok('pageerror 0', errors.length === 0, errors);
} catch (e) {
  ok('途中で止まらない', false, String(e && e.stack || e).slice(0, 400));
} finally { await ctx.close(); }

/* スマホ（390px）：カードと表が同じ値 */
{
  G.phase = 'S';
  const { ctx: c2, page: p2, errors: e2 } = await open(390, 844, true);
  try {
    await login(p2); await openMeeting(p2, 'F01');
    const r = await read(p2, 'F01');
    ok('スマホ 390px：F01 の 12 月 カード ★4.5＝表 4.5・11 月 4.6', r.act === '★4.5' && r.cells[11].text === '4.5' && r.cells[10].text === '4.6', { act: r.act, dec: r.cells && r.cells[11].text });
    row('スマホ 390px', 'F01', '2026-12', r, '4.50（4 件）');
    if (SHOTS) await p2.screenshot({ path: SHOTS + '/meeting-google-F01-390.png', fullPage: false });
    ok('スマホ：pageerror 0', e2.length === 0, e2);
  } catch (e) { ok('スマホ：途中で止まらない', false, String(e && e.stack || e).slice(0, 300)); } finally { await c2.close(); }
}

const pass = results.filter(x => x.ok).length;
console.log('\n店舗／対象期間／保存された評価点（合成）／会議タブの表示値（カード・表）');
report.forEach(x => console.log([x.tag, x.sid, x.ym, x.stored, x.card + ' ・ ' + x.table].join(' ／ ')));
console.log(pass + '/' + results.length);
if (OUT) fs.writeFileSync(OUT, JSON.stringify({ pass, total: results.length, results, report }, null, 1));
process.exit(pass === results.length ? 0 : 1);
