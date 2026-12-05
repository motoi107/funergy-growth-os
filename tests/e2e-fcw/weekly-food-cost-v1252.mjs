// v1252（ヒートマップの原価率の行＝その週の仕入れ ÷ 売上の％）を本物のブラウザ（Chromium）で確かめる。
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
// その店のカードのヒートマップの、ある行のマス（W1〜）の文字・色・ツールチップ
const rowCells = (page, sid, label) => page.evaluate(([s, l]) => {
  const card = [...document.querySelectorAll('.md-sc')].find(c => (c.getAttribute('onclick') || '').indexOf("mdOpenStore('" + s + "')") >= 0);
  if (!card) return null;
  const kids = [...card.querySelectorAll('.md-hm > div')];
  const i = kids.findIndex(d => d.classList.contains('rl') && d.textContent === l);
  if (i < 0) return null;
  const out = []; for (let j = i + 1; j < kids.length && kids[j].classList.contains('cel'); j++) out.push({ text: kids[j].textContent, bg: kids[j].style.background || '', na: kids[j].classList.contains('na'), tip: kids[j].title || '' });
  return out;
}, [sid, label]);
async function shotEl(page, sel, name) { if (!SHOTS) return; const el = page.locator(sel).first(); if (await el.count()) await el.screenshot({ path: SHOTS + '/' + name + '.png' }).catch(() => {}); }
const cardSel = sid => `.md-sc[onclick="mdOpenStore('${sid}')"]`;

const gm = BASE.login.gm;
let { ctx, page } = await device('gm');
await login(page, 'OFFICE', gm);
ok('アプリの版が 1252 以上', Number(await page.evaluate(() => APP_VERSION)) >= 1252);
const today = await page.evaluate(() => bizToday());
ok('今日（ハワイ）は 12/2〜12/6（12 月の W1 に前日までの日がある）', today >= '2026-12-02' && today <= '2026-12-06', today);
await page.evaluate(() => go('dashboard')); await sleep(1500);
// 仕入れの集計（Invoice取込）が端末に届くまで待つ（届く前は「未集計」と出す）
await page.waitForFunction(() => { try { return ipsLink('F02', '2026-12').ok && ipsLink('F02', '2026-11').ok; } catch (e) { return false; } }, null, { timeout: 60000, polling: 300 });
await page.evaluate(() => { mdCacheClear(); renderPage('dashboard'); }); await sleep(1500);

const c02 = await rowCells(page, 'F02', '原価率');
ok('F02：ヒートマップの原価率 W1 は「26.5%」（$530 ÷ $2,000）・緑', c02 && c02[0].text === '26.5%' && /green/.test(c02[0].bg) && /仕入れ \$530 ÷ 売上 \$2,000 ＝ 26\.5%/.test(c02[0].tip), c02 && c02.slice(0, 2));
const c01 = await rowCells(page, 'F01', '原価率');
ok('F01：$650 → 「32.5%」・赤（目標 30%）', c01 && c01[0].text === '32.5%' && /red/.test(c01[0].bg), c01 && c01[0]);
const ck = await rowCells(page, 'F04-K', '原価率');
ok('F04-K：$600 → 「30.0%」・緑（目標ちょうど）', ck && ck[0].text === '30.0%' && /green/.test(ck[0].bg), ck && ck[0]);
const c05 = await rowCells(page, 'F05', '原価率');
ok('F05：確認待ちは入らない（集計の進み具合のまま）→「5.7%」・ツールチップに確認待ち', c05 && c05[0].text === '5.7%' && /確認待ち 1 件 \$1,720 は入っていません/.test(c05[0].tip), c05 && c05[0]);
ok('W2 から先（これからの週）は「—」', c02 && c02.slice(1).every(x => x.text === '—' && x.na), c02 && c02.map(x => x.text));
const sales02 = await rowCells(page, 'F02', '売上');
ok('ほかの行（売上など）は今までどおり達成率の数字（％を付けない）', sales02 && sales02.length === c02.length && sales02.every(x => !/%/.test(x.text)), sales02 && sales02.map(x => x.text));
const anyIdx = await page.evaluate(() => [...document.querySelectorAll('.md-sc .md-hm')].some(hm => { const k = [...hm.children]; const i = k.findIndex(d => d.classList.contains('rl') && d.textContent === '原価率'); for (let j = i + 1; j < k.length && k[j].classList.contains('cel'); j++) if (/^\d+$/.test(k[j].textContent)) return true; return false; }));
ok('ダッシュボードのどの店の原価率の行にも、単位のない指数（530 など）が出ない', anyIdx === false);
ok('カードに別の段は増えていない（作りは今までどおり）', await page.evaluate(() => document.querySelectorAll('.md-fcw, [id^="md-fcw-"]').length === 0));
await shotEl(page, cardSel('F02'), 'card-F02-dec');
await shotEl(page, cardSel('F05'), 'card-F05-dec');

// 前月（11 月）：5 週とも手計算の「週の仕入れ合計 ÷ 週の売上合計」
await page.evaluate(() => mdSetPeriod('prev')); await sleep(1500);
const sales = d => 800 + (d % 7) * 150;
const weeksNov = [[1, 7, 1510.5], [8, 14, 1500], [15, 21, 1234.56], [22, 28, 2100], [29, 30, 444]];
const handK = k => weeksNov.map(([a, b, p]) => { let s = 0; for (let d = a; d <= b; d++) s += sales(d); return (Math.round(p * k * 1000 / s) / 10).toFixed(1) + '%'; });
const hand = handK(1), hand01 = handK(2);
const nov = await rowCells(page, 'F02', '原価率');
ok('11 月の 5 週：表示の％＝手計算', nov && nov.length === 5 && nov.every((x, i) => x.text === hand[i]), { nov: nov && nov.map(x => x.text), hand });
const nov01 = await rowCells(page, 'F01', '原価率');
ok('ほかの店（F01・仕入れが 2 倍）の 11 月は F01 の値（混ざらない）', nov01 && nov01.length === 5 && nov01.every((x, i) => x.text === hand01[i]) && hand01[0] !== hand[0], { nov01: nov01 && nov01.map(x => x.text), hand01 });
await shotEl(page, cardSel('F02'), 'card-F02-nov');
const meetRow = await page.evaluate(() => { const h = mdWeekHeatHtml('F02', '2026-11', true); const i = h.indexOf('<div class="rl">原価率</div>'); return h.slice(i, i + 200); });
ok('会議タブの表（meeting）の原価率の行は今までどおり（％を付けない）', /<div class="rl">原価率<\/div>/.test(meetRow) && !/%</.test(meetRow), meetRow);
await page.evaluate(() => mdSetPeriod('month')); await sleep(1200);
ok('今月に戻ると 12 月の F02 は 26.5% のまま', ((await rowCells(page, 'F02', '原価率')) || [])[0]?.text === '26.5%');

// スマホの幅
await page.setViewportSize({ width: 390, height: 844 }); await sleep(800);
await page.evaluate(() => renderPage('dashboard')); await sleep(1200);
const fit = await page.evaluate(() => { const card = document.querySelector(`.md-sc[onclick="mdOpenStore('F02')"]`); const hm = card && card.querySelector('.md-hm'); if (!hm) return null; const cells = [...hm.querySelectorAll('.cel')]; return { sw: hm.scrollWidth, cw: hm.clientWidth, clipped: cells.filter(c => c.scrollWidth > c.clientWidth + 1).length }; });
ok('スマホ（390px）でマスの文字がはみ出さない', fit && fit.sw <= fit.cw + 1 && fit.clipped === 0, fit);
await shotEl(page, cardSel('F02'), 'card-F02-dec-mobile');
await ctx.close();

ok('pageerror 0', allErrors.length === 0, allErrors.slice(0, 5));
const pass = results.filter(r => r.ok).length;
console.log(pass + '/' + results.length);
if (OUT) fs.writeFileSync(OUT, JSON.stringify({ pass, total: results.length, results, errors: allErrors }, null, 1));
process.exit(pass === results.length ? 0 : 1);
