// v1252（週の原価率）を本物のブラウザ（Chromium）で、ふつうの画面の操作で確かめる。
// 模擬サーバー（tests/perf/server.mjs・SS_REAL=1）と合成データだけ（本番にはつながない）。
//   TODAY=$(TZ=Pacific/Honolulu date +%F)
//   node tests/perf/gen-data.mjs /tmp/fcw/base.json $TODAY
//   node tests/e2e-fcw/data-fcw.mjs /tmp/fcw/base.json /tmp/fcw/data.json $TODAY
//   DATA_FILE=/tmp/fcw/data.json VENDOR_DIR=/tmp/e2e/vendor/node_modules CERT_DIR=/tmp/e2e/cert SS_REAL=1 node tests/perf/server.mjs &
//   BASE=/tmp/fcw/base.json SHOTS=/tmp/fcw/shots node tests/e2e-fcw/weekly-food-cost-v1252.mjs /tmp/fcw/result.json
// 12 月 1〜3 日に実績がある前提（12/4〜12/6 のハワイの日に流す）。
import fs from 'node:fs';
const { chromium } = await import('/opt/npm-tools/node_modules/playwright/index.mjs');
for (const k of Object.keys(process.env)) if (/proxy/i.test(k)) delete process.env[k];
const APP = process.env.APP || 'http://localhost:8080/';
const OUT = process.argv[2] || '';
const SHOTS = process.env.SHOTS || '';
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const BASE = JSON.parse(fs.readFileSync(process.env.BASE || '/tmp/fcw/base.json', 'utf8'));
const ARGS = ['--host-resolver-rules=MAP tgbhgxzehzeouopklhje.supabase.co 127.0.0.1, MAP cdn.jsdelivr.net 127.0.0.1, MAP api.open-meteo.com 127.0.0.1, MAP archive-api.open-meteo.com 127.0.0.1', '--ignore-certificate-errors'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [], allErrors = [];
const ok = (name, cond, info) => { results.push({ name, ok: !!cond, info: info === undefined ? null : info }); console.log((cond ? 'OK  ' : 'NG  ') + name + (info !== undefined ? '  ' + JSON.stringify(info).slice(0, 400) : '')); };
await fetch(APP.replace(/\/$/, '') + '/__reset').catch(() => {});

async function device(tag, vp) {
  const dir = '/tmp/fcw/profile-' + tag; fs.rmSync(dir, { recursive: true, force: true });
  const ctx = await chromium.launchPersistentContext(dir, { headless: true, args: ARGS, ignoreHTTPSErrors: true, viewport: vp || { width: 1366, height: 900 }, locale: 'ja-JP', timezoneId: 'Pacific/Honolulu' });
  const page = ctx.pages()[0] || await ctx.newPage();
  page.on('pageerror', e => allErrors.push(tag + ': ' + String(e.message || e).slice(0, 300)));
  page.on('dialog', d => d.accept().catch(() => {}));
  await page.goto(APP);
  await page.waitForFunction(() => document.querySelectorAll('#login-store-grid .store-btn').length > 2, null, { timeout: 120000 });
  return { ctx, page };
}
async function login(page, loc, name) {
  await page.evaluate(s => loginPickLocation(s), loc);
  await page.locator('#login-name-grid .store-btn', { hasText: name }).first().click();
  const mail = await page.evaluate(() => { const m = document.getElementById('login-step-mail'); return !!(m && m.style.display !== 'none'); }).catch(() => false);
  if (mail) await page.click('#ml-pin');
  await page.fill('#login-pin-input', '1234'); await page.click('#login-pin-btn');
  await page.waitForFunction(() => { const a = document.getElementById('app-shell'); return a && getComputedStyle(a).display !== 'none' && document.getElementById('main-content').children.length > 0; }, null, { timeout: 120000 });
  await page.waitForFunction(() => window._heavyPending === false && !window._uxOpsBusy, null, { timeout: 120000, polling: 100 });
  await sleep(1500);
}
const panelText = (page, sid, ym) => page.evaluate(([s, m]) => { const el = document.getElementById(_mdFcDomId(s, m)); return el ? el.innerText : null; }, [sid, ym]);
async function shotEl(page, sel, name) { if (!SHOTS) return; const el = page.locator(sel).first(); if (await el.count()) await el.screenshot({ path: SHOTS + '/' + name + '.png' }).catch(() => {}); }
const cardSel = sid => `.md-sc:has(#md-fcw-${sid.replace(/[^A-Za-z0-9_-]/g, '')}-${'2026-12'})`;

const gm = BASE.login.gm;
let { ctx, page } = await device('gm');
await login(page, 'OFFICE', gm);
ok('アプリの版が 1252', await page.evaluate(() => APP_VERSION) === '1252');
const today = await page.evaluate(() => bizToday());
ok('今日（ハワイ）は 12/2〜12/6（12 月の W1 に前日までの日がある）', today >= '2026-12-02' && today <= '2026-12-06', today);
await page.evaluate(() => go('dashboard')); await sleep(1500);
// 仕入れの集計（Invoice取込）が端末に届くまで待つ（届く前は「未集計」と出す）
await page.waitForFunction(() => { try { return ipsLink('F02', '2026-12').ok && ipsLink('F02', '2026-11').ok; } catch (e) { return false; } }, null, { timeout: 60000, polling: 300 });
await page.evaluate(() => { mdCacheClear(); renderPage('dashboard'); }); await sleep(1500);

const t02 = await panelText(page, 'F02', '2026-12');
ok('F02：原価率 26.5%［達成］', /原価率\s*26\.5%\s*［達成］/.test(t02 || ''), t02);
ok('F02：目標 30.0% ｜ 目標より 3.5pt 低い', /目標 30\.0% ｜ 目標より 3\.5pt 低い/.test(t02 || ''));
ok('F02：今週の仕入れ $530 ／ 今週の売上 $2,000', /今週の仕入れ \$530 ／ 今週の売上 \$2,000/.test(t02 || ''));
const t01 = await panelText(page, 'F01', '2026-12');
ok('F01：$650 → 32.5%［目標超過］・2.5pt 高い', /原価率\s*32\.5%\s*［目標超過］/.test(t01 || '') && /目標より 2\.5pt 高い/.test(t01 || '') && /今週の仕入れ \$650 ／ 今週の売上 \$2,000/.test(t01 || ''), t01);
const tk = await panelText(page, 'F04-K', '2026-12');
ok('F04-K：$600 → 30.0%［達成］・差 0.0pt', /原価率\s*30\.0%\s*［達成］/.test(tk || '') && /目標との差 0\.0pt/.test(tk || '') && /今週の仕入れ \$600 ／ 今週の売上 \$2,000/.test(tk || ''), tk);
const t05 = await panelText(page, 'F05', '2026-12');
ok('F05：確認待ちがある週は「未集計」（確認済みだけの小さい率で達成と言わない）', /原価率\s*未集計/.test(t05 || '') && /確認待ちの invoice 1 件 \$1,720/.test(t05 || '') && /今週の仕入れ（確認済み） \$113\.20 ／ 今週の売上 \$2,000/.test(t05 || '') && !/\b530\b/.test(t05 || ''), t05);
const heat = await page.evaluate(() => [...document.querySelectorAll('.md-sc .md-hm .rl')].map(e => e.textContent));
ok('ダッシュボードの「週ごとの達成率」の原価率の行は今までのまま（Moto さん 12/4）', heat.length > 0 && heat.includes('原価率'), [...new Set(heat)]);
await shotEl(page, cardSel('F02'), 'card-F02-dec');
await shotEl(page, cardSel('F05'), 'card-F05-dec');

// 前月（11 月）：週を切り替える（カードを押したときの予実へは行かない）
await page.evaluate(() => mdSetPeriod('prev')); await sleep(1500);
const nov = await page.evaluate(() => mdWeekFoodCost('F02', '2026-11').map(s => ({ from: s.from, to: s.to, sales: s.salesAll, purch: s.purch, rate: s.rate, target: s.target, state: s.state })));
const sales = d => 800 + (d % 7) * 150;
const weeksNov = [[1, 7, 1510.5], [8, 14, 1500], [15, 21, 1234.56], [22, 28, 2100], [29, 30, 444]];
const hand = weeksNov.map(([a, b, p]) => { let s = 0; for (let d = a; d <= b; d++) s += sales(d); return { s, p, r: p * 100 / s }; });
ok('11 月の 5 週：表示の率＝手計算の「週の仕入れ合計 ÷ 週の売上合計」・目標は 11 月の 28%', nov.length === 5 && nov.every((w, i) => Math.abs(w.sales - hand[i].s) < 1e-9 && Math.abs(w.purch - hand[i].p) < 1e-9 && Math.abs(w.rate - hand[i].r) < 1e-9 && w.target === 28), { nov, hand });
const url0 = await page.evaluate(() => curPage);
await page.locator('#md-fcw-F02-2026-11 .md-fcw-tab', { hasText: 'W2' }).click(); await sleep(500);
const w2 = await panelText(page, 'F02', '2026-11');
const exp2 = (Math.round(hand[1].r * 10) / 10).toFixed(1);
ok('W2 に切り替え：11/8〜11/14 の率・この週の仕入れ・売上に変わる（予実へは行かない）', new RegExp('原価率\\s*' + exp2.replace('.', '\\.') + '%').test(w2 || '') && /この週の仕入れ \$1,500 ／ この週の売上/.test(w2 || '') && /11\/8（日）〜11\/14（土）/.test(w2 || '') && await page.evaluate(() => curPage) === url0, { w2, exp2 });
const w2pressed = await page.evaluate(() => [...document.querySelectorAll('#md-fcw-F02-2026-11 .md-fcw-tab')].map(b => b.getAttribute('aria-pressed')));
ok('押した週のボタンだけ aria-pressed=true', w2pressed[1] === 'true' && w2pressed.filter(x => x === 'true').length === 1, w2pressed);
const f01nov = await panelText(page, 'F01', '2026-11');
ok('ほかの店（F01）の段は変わらない（初めの週＝いちばん新しい週のまま）', /11\/29（日）〜11\/30（月）/.test(f01nov || ''), f01nov);
await shotEl(page, '.md-sc:has(#md-fcw-F02-2026-11)', 'card-F02-nov-W2');
// 今月に戻ると 12 月の値（混ざらない）
await page.evaluate(() => mdSetPeriod('month')); await sleep(1200);
ok('今月に戻ると 12 月の F02 は 26.5% のまま', /原価率\s*26\.5%/.test(await panelText(page, 'F02', '2026-12') || ''));

// スマホの幅
await page.setViewportSize({ width: 390, height: 844 }); await sleep(800);
await page.evaluate(() => renderPage('dashboard')); await sleep(1200);
const fit = await page.evaluate(() => { const el = document.getElementById(_mdFcDomId('F02', '2026-12')); if (!el) return null; const r = el.getBoundingClientRect(); return { w: r.width, sw: el.scrollWidth, cw: el.clientWidth }; });
ok('スマホ（390px）で段が横にはみ出さない', fit && fit.sw <= fit.cw + 1, fit);
await shotEl(page, cardSel('F02'), 'card-F02-dec-mobile');
await ctx.close();

ok('pageerror 0', allErrors.length === 0, allErrors.slice(0, 5));
const pass = results.filter(r => r.ok).length;
console.log(pass + '/' + results.length);
if (OUT) fs.writeFileSync(OUT, JSON.stringify({ pass, total: results.length, results, errors: allErrors }, null, 1));
process.exit(pass === results.length ? 0 : 1);
