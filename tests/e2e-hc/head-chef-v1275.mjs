// v1275 Head Chef Dashboard を本物のブラウザ（Chromium）で通す（UI案119 の答え・Moto さん 12/20 17:05 HST「1A 2A 3A 4A 5A 6A 7B 8A」）。
// 模擬サーバー（tests/perf/server.mjs・SS_REAL=1）と合成データだけ。中間レビューの関数は本物の handler と本物の SQL（PGlite・v1273＋v1275 の migration）。
//   TODAY=$(TZ=Pacific/Honolulu date +%F)          # 3 日以降
//   node tests/perf/gen-data.mjs /tmp/hc75/base.json $TODAY
//   node tests/e2e-hc/data-hc.mjs /tmp/hc75/base.json /tmp/hc75/data73.json $TODAY
//   node tests/e2e-hc/data-hc75.mjs /tmp/hc75/data73.json /tmp/hc75/data.json
//   DATA_FILE=/tmp/hc75/data.json VENDOR_DIR=/tmp/e2e/vendor/node_modules CERT_DIR=/tmp/e2e/cert SS_REAL=1 node tests/perf/server.mjs &
//   BASE=/tmp/hc75/data.json SHOTS=/tmp/hc75/shots node tests/e2e-hc/head-chef-v1275.mjs /tmp/hc75/result.json
// 流れ：Head Chef（PC）が締めた月の結果・月のマス・取り組みを見る → 店を開く → やることを足す・始めた・終わった・結果・やめる → 巡回の記録
// → GM・CEO（見るだけ・総合点はここだけ）→ AM（見るだけ）→ 同じ Head Chef のスマホ（カード・横の棒・足す）→ 中間レビューの自動の欄と提出版。日本語と英語。
import fs from 'node:fs';
import { makeMr } from './mr-db.mjs';
const { chromium } = await import('/opt/npm-tools/node_modules/playwright/index.mjs');
for (const k of Object.keys(process.env)) if (/proxy/i.test(k)) delete process.env[k];
const APP = process.env.APP || 'http://localhost:8080/';
const OUT = process.argv[2] || '';
const SHOTS = process.env.SHOTS || '';
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const BASE = JSON.parse(fs.readFileSync(process.env.BASE || '/tmp/hc75/data.json', 'utf8'));
const L = BASE.login, H = BASE.hc, V = H.v1275;
const ARGS = ['--host-resolver-rules=MAP tgbhgxzehzeouopklhje.supabase.co 127.0.0.1, MAP cdn.jsdelivr.net 127.0.0.1, MAP api.open-meteo.com 127.0.0.1, MAP archive-api.open-meteo.com 127.0.0.1', '--ignore-certificate-errors'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [], allErrors = [];
const ok = (name, cond, info) => { results.push({ name, ok: !!cond, info: info === undefined ? null : info }); console.log((cond ? 'OK  ' : 'NG  ') + name + (info !== undefined ? '  ' + JSON.stringify(info).slice(0, 400) : '')); };
await fetch(APP.replace(/\/$/, '') + '/__reset').catch(() => {});
const MR = await makeMr(BASE, { actions: true });
{ const r = await MR.call(L.gmId, { action: 'chef_save', emp_id: L.chefId, on: true }); ok('GM が Head Chef を担当に選ぶ（chef_save）', r.status === 200, r.status); }

async function device(tag, vp) {
  const dir = '/tmp/hc75/profile-' + tag; fs.rmSync(dir, { recursive: true, force: true });
  const ctx = await chromium.launchPersistentContext(dir, { headless: true, args: ARGS, ignoreHTTPSErrors: true, viewport: vp || { width: 1440, height: 900 }, locale: 'ja-JP', timezoneId: 'Pacific/Honolulu' });
  await ctx.route('**/functions/v1/mid-review', MR.route);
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
  await sleep(1200);
}
const main = page => page.evaluate(() => document.getElementById('main-content').innerText);
async function waitFor(fn, ms = 30000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) return null; await sleep(250); } }
async function shot(page, name, full) { if (!SHOTS) return; await page.screenshot({ path: SHOTS + '/' + name + '.png', fullPage: !!full }).catch(() => {}); }
// 締めた月の会計 PL（pl_public）と、今月・前の月の仕入れの集計が端末に届いてから描く
async function openDash(page) {
  await page.evaluate(() => go('hc_dash'));
  await page.waitForFunction(ym => { try { return !!_meetPlKpi('F01', ym) && ipsLink('F02', curYm()).ok; } catch (e) { return false; } }, V.months[4], { timeout: 60000, polling: 300 }).catch(() => {});
  await waitFor(() => page.evaluate(() => !!(FHC._.S().data && Array.isArray(FHC._.S().data.actions))), 40000);
  await page.evaluate(() => { FHC.back(); renderPage('hc_dash'); });
  return waitFor(() => page.evaluate(() => document.querySelectorAll('.hc-mrow').length));
}
const rowText = (page, name) => page.evaluate(n => { const r = [...document.querySelectorAll('.hc-mrow')].find(x => x.cells[0] && x.cells[0].innerText.split('\n')[0].trim() === n); return r ? r.innerText.replace(/\s+/g, ' ') : null; }, name);
const overflowX = page => page.evaluate(() => {
  const m = document.getElementById('main-content'); let mx = 0;
  const clipped = el => { for (let a = el.parentElement; a && a !== m; a = a.parentElement) if (/auto|scroll|hidden|clip/.test(getComputedStyle(a).overflowX)) return true; return false; };
  m.querySelectorAll('*').forEach(el => { const r = el.getBoundingClientRect(); if (r.width && r.right > mx && getComputedStyle(el).position !== 'fixed' && !clipped(el)) mx = r.right; });
  return Math.round(mx);
});
// PC はアプリ全体に zoom:1.1 が掛かっていて、Playwright の座標の押し方では画面の下の方で押す場所がずれる（人の操作では起きない）。アプリの中のボタンは DOM で押す
async function tap(pg, sel, hasText) {
  const loc = hasText ? pg.locator(sel, { hasText }).first() : pg.locator(sel).first();
  await loc.waitFor({ state: 'attached', timeout: 30000 });
  await loc.evaluate(el => el.click());
}
const q1 = async (sql, p) => (await MR.q(sql, p))[0];
const visible = (page, sel) => page.evaluate(s => { const e = document.querySelector(s); return !!e && getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().width > 0; }, sel);

// ---- 期待値（合成データの PL と目標から。会議タブと同じ丸め：原価 ÷ 売上 を 0.1% に）
const NOV = V.months[4], OCT = V.months[3];
const mL = ym => (+ym.slice(5, 7)) + '月';
const r1 = v => Math.round(v * 10) / 10;
const tgtOf = sid => H.plan[sid][3];
let cS = 0, cC = 0, tw = 0, ts = 0;
for (const [k, x] of Object.entries(V.pl[NOV])) {
  cS += x.sales; cC += x.cogs;
  const tv = (k === 'F03+F03-G' ? ['F03', 'F03-G'] : [k]).map(tgtOf).filter(v => v != null);
  if (tv.length) { tw += tv.reduce((a, v) => a + v, 0) / tv.length * x.sales; ts += x.sales; }
}
const expCo = r1(cC * 100 / cS), expTgt = tw / ts, expDiff = r1(expCo - expTgt);
const P = H.plan, inc = Object.keys(P).filter(s => P[s][0] > 0);
const expFlash = inc.reduce((a, s) => a + P[s][1], 0) * 100 / inc.reduce((a, s) => a + P[s][0], 0);
const today = BASE.today, addDay = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const NAME = sid => { const s = BASE.tables.stores.map(x => x.data || x).find(x => x.id === sid); return s ? s.name : sid; };

// ================= 1) Head Chef（PC・日本語）：全店のいま
let { ctx, page } = await device('chef-pc');
await login(page, 'OFFICE', L.chef);
ok('アプリの版が 1275', await page.evaluate(() => APP_VERSION === '1275'));
const n1 = await openDash(page);
ok('月ごとの原価率の表に営業中の 9 店', n1 === 9, n1);
let t = await main(page);
ok('結果の月：' + mL(NOV) + 'の結果（締めた月・会計 PL）', t.includes(mL(NOV) + 'の結果（締めた月・会計 PL）'));
ok('全社：Σ会計 PL の原価 ÷ Σ売上（' + expCo.toFixed(1) + '%）・目標は売上で重み付け（' + expTgt.toFixed(1) + '%）・△ 少し高い・目標より ' + expDiff + ' 高い',
  await page.evaluate(([a, b, d]) => { const x = document.querySelector('.hc-tile-co'); return !!x && x.innerText.includes(a) && x.innerText.includes(b) && x.innerText.includes('△ 少し高い') && x.innerText.includes('目標より ' + d + ' 高い'); }, [expCo.toFixed(1) + '%', '目標 ' + expTgt.toFixed(1) + '%', expDiff.toFixed(1)]), { expCo, expTgt: expTgt.toFixed(3), expDiff });
ok('全社：Waikiki は 2 店合算の PL を 1 回だけ', /Waikiki は 2 店合算の PL を 1 回だけ/.test(t));
const tiles = await page.evaluate(() => [...document.querySelectorAll('.hc-tiles .hc-tile')].map(x => x.innerText.replace(/\s+/g, ' ')));
ok('◎ 3 店（ToriTon・' + NAME('F04-A') + '・' + NAME('F05') + '）・△ 2 店（Tenkichi・' + NAME('F06') + '）・✕ 1 店（Totoya Kaimuki）',
  tiles.some(x => /◎ 目標内 3 店/.test(x) && x.includes('ToriTon') && x.includes(NAME('F04-A')) && x.includes(NAME('F05')))
  && tiles.some(x => /△ 少し高い 2 店/.test(x) && x.includes('Tenkichi') && x.includes(NAME('F06'))) && tiles.some(x => /✕ 高い 1 店/.test(x) && x.includes('Totoya Kaimuki')), tiles);
ok('今月（' + mL(H.ym) + '）は灰色の「途中」（' + r1(expFlash).toFixed(1) + '%・良し悪しなし）', tiles.some(x => x.includes(mL(H.ym) + '（途中）') && x.includes(r1(expFlash).toFixed(1) + '%') && x.includes('途中') && !/◎|△|✕/.test(x)), tiles[4]);
ok('Head Chef の画面に速報・pt・前月同期間比・総合点を出さない（6A）', !/速報|pt\b|前月同期間比|比較保留|総合点/.test(t));
ok('取り組み：巡回した店 0 / 9・やること 0 件', /巡回した店\s*0\s*\/ 9 店/.test(t) && /やること\s*0\s*件/.test(t));
const bad0 = await page.evaluate(() => [...document.querySelectorAll('.hc-wh-bad ~ .hc-wi')].map(x => x.innerText.replace(/\s+/g, ' ')));
ok('取り組めていない（5A）：Totoya Kaimuki（2 か月続けて ✕ 高い・やることがない・未巡回）・Tenkichi（2 か月）・' + NAME('F06') + '（3 か月）',
  bad0.some(x => x.includes('Totoya Kaimuki') && x.includes('2 か月続けて ✕ 高い') && x.includes('やることがありません') && x.includes('今月まだ巡回していません'))
  && bad0.some(x => x.includes('Tenkichi') && x.includes('2 か月続けて目標より高い')) && bad0.some(x => x.includes(NAME('F06')) && x.includes('3 か月続けて目標より高い')) && bad0.length === 3, bad0);
let r = await rowText(page, 'Totoya Kaimuki');
ok('表：Kaimuki の ' + mL(NOV) + ' 35.2% ✕ 高い・' + mL(OCT) + ' 34.9% ✕・今月 33.6% 途中・目標 32.0%・やることなし・まだ巡回していない',
  r && r.includes('35.2% ✕ 高い') && r.includes('34.9% ✕ 高い') && r.includes('33.6% 途中') && r.includes('32.0%') && r.includes('なし') && r.includes('まだ'), r);
r = await rowText(page, NAME('F06'));
ok('表：開店（9/19）より前の月は「—」・開店の月から会計 PL', r && r.includes('— — 33.5% △ 少し高い'), r);
r = await rowText(page, NAME('F03'));
ok('表：Waikiki は「合算」（灰色・良し悪しなし）', r && r.includes('合算') && !/◎|△|✕/.test(r), r);
r = await rowText(page, NAME('F04-P'));
ok('表：目標の無い店は「目標なし」「未設定」（0 にしない・良し悪しなし）', r && r.includes('目標なし') && r.includes('未設定') && !/◎|△|✕/.test(r), r);
ok('凡例：会議タブと同じ線（108%）・灰色・合算', /目標の 108% まで/.test(t) && /合算＝Waikiki/.test(t));
ok('PC：表を出し、スマホのカードは隠す', await visible(page, '.hc-tblw.hc-pc') && !(await visible(page, '.hc-sp')));
ok('PC 1440：横にはみ出さない', (await overflowX(page)) <= 1440, await overflowX(page));
await shot(page, '01-pc-home-ja', true);

// ================= 1b) 店を開く・やることを足す・始めた・終わった・結果・やめる
await tap(page, '.hc-mrow', 'Totoya Kaimuki'); await sleep(300);
t = await main(page);
ok('店：' + mL(NOV) + '（締めた月・会計 PL）35.2% ✕ 高い・目標 32.0%・目標より 3.2 高い・2 か月続けて ✕ 高い', t.includes(mL(NOV) + '（締めた月・会計 PL）') && /35\.2%\s*✕ 高い/.test(t) && t.includes('目標 32.0%・目標より 3.2 高い') && t.includes('2 か月続けて ✕ 高い'));
ok('店：今月は灰色の途中（33.6%）', t.includes(mL(H.ym) + '（途中）') && t.includes('33.6%'));
ok('PC：月ごとの縦の棒（0% から・目標の点線・◎△✕ の文字）を出し、スマホの横の棒は隠す', await page.evaluate(() => { const s = document.querySelector('.hc-store svg.hc-svg'); return !!s && getComputedStyle(s).display !== 'none' && s.querySelectorAll('.hc-bar').length === 6 && !!s.querySelector('.hc-tgt') && /0%/.test(s.textContent) && /✕/.test(s.textContent) && /途中/.test(s.textContent); }) && !(await visible(page, '.hc-hbars')));
ok('やることボード：まだ 0・やっている 0・できた 0・「やることを足す」', /まだ\s*0/.test(t) && /やっている\s*0/.test(t) && /できた\s*0/.test(t) && await page.evaluate(() => !!document.querySelector('.hc-add')));
await shot(page, '02-pc-store-ja', true);
// 3 つを選ばずに保存 → 足りない所を示して送らない
await tap(page, '.hc-add'); await sleep(250);
const sent0 = MR.calls.filter(c => c === 'hc_action').length;
await tap(page, '.hc-save'); await sleep(400);
ok('足す：何も選ばずに保存すると 3 つの質問を示し、送らない', await page.evaluate(() => document.querySelectorAll('.hc-q.hc-miss').length === 3) && MR.calls.filter(c => c === 'hc_action').length === sent0);
await shot(page, '03-pc-add-missing-ja', true);
await tap(page, '.hc-kind', '量を量る');
await page.locator('#hc-add-note').fill('刺身の量を量る');
await tap(page, '.hc-opt2[onclick*="\'due\'"]', '1 週間後');
await tap(page, '.hc-opt2[onclick*="\'start\',\'now\'"]');
await page.evaluate(() => { const b = document.querySelector('.hc-save'); b.click(); b.click(); });   // 二度押し
await waitFor(() => page.evaluate(() => FHC._.S().view === 'store'), 20000); await sleep(400);
let a1 = await MR.q(`select id, kind, note, status, due::text due, started_on::text so, author_name, version from mr_hc_actions where store_id = 'F04-K' order by created_at`);
ok('足す（今日から始める）：二度押しでも 1 件・やっている・1 週間後に確かめる・書いた人', a1.length === 1 && a1[0].status === 'doing' && a1[0].kind === 'measure' && a1[0].note === '刺身の量を量る' && a1[0].due === addDay(today, 7) && a1[0].so === today && a1[0].author_name === L.chef, a1);
await tap(page, '.hc-add'); await sleep(200);
await tap(page, '.hc-kind', '仕入れ先・値段');
await tap(page, '.hc-opt2[onclick*="\'due\'"]', '2 週間後');
await tap(page, '.hc-opt2[onclick*="\'start\',\'later\'"]');
await tap(page, '.hc-save');
await waitFor(async () => (await MR.q(`select count(*)::int n from mr_hc_actions where store_id = 'F04-K'`))[0].n === 2, 15000);
await waitFor(() => page.evaluate(() => FHC._.S().view === 'store'), 15000); await sleep(300);
t = await main(page);
ok('足す（あとで始める・ひとことなし）：「まだ」に「仕入れ先・値段」', /まだ\s*1/.test(t) && /仕入れ先・値段/.test(await page.evaluate(() => document.querySelector('.hc-acol-todo').innerText)));
const vid = (await q1(`select id from mr_hc_actions where store_id = 'F04-K' and kind = 'vendor'`)).id;
await tap(page, `button[onclick*="FHC.act('${vid}','start')"]`);
await waitFor(async () => (await q1(`select status from mr_hc_actions where id = $1`, [vid])).status === 'doing', 15000);
const mid = a1[0].id;
await waitFor(() => page.evaluate(id => !!document.querySelector(`button[onclick*="FHC.act('${id}','done')"]`), mid), 15000);
await tap(page, `button[onclick*="FHC.act('${mid}','done')"]`);
await waitFor(async () => (await q1(`select status from mr_hc_actions where id = $1`, [mid])).status === 'done', 15000);
await waitFor(() => page.evaluate(id => !!document.getElementById('hc-arn-' + id), mid), 15000);
await page.locator('#hc-arn-' + mid).fill('平均 86g → 81g');
await tap(page, `button[onclick*="FHC.actResult('${mid}','better')"]`);
await waitFor(async () => (await q1(`select result from mr_hc_actions where id = $1`, [mid])).result === 'better', 15000);
let a2 = await MR.q(`select kind, status, result, result_note, done_on::text d, version from mr_hc_actions where store_id = 'F04-K' order by created_at`);
ok('始めた → 終わった → よくなった（ひとこと）・変えるたびに版が上がる', a2[0].status === 'done' && a2[0].result === 'better' && a2[0].result_note === '平均 86g → 81g' && a2[0].d === today && a2[0].version === 3 && a2[1].status === 'doing' && a2[1].version === 2, a2);
await sleep(400);
t = await main(page);
ok('ボード：やっている 1（仕入れ先・値段）・できた 1（よくなった）・「その後の原価率」は月が締まってから', /やっている\s*1/.test(t) && /できた\s*1/.test(t) && await page.evaluate(() => /よくなった/.test(document.querySelector('.hc-acol-done').innerText) && /が締まったら、ここに出ます/.test(document.querySelector('.hc-acol-done').innerText)));
// やめる（確かめのあと・消さずに印だけ）
await tap(page, '.hc-add'); await sleep(200);
await tap(page, '.hc-kind', '教える'); await tap(page, '.hc-opt2[onclick*="\'due\'"]', '来月のはじめ'); await tap(page, '.hc-opt2[onclick*="\'start\',\'later\'"]'); await tap(page, '.hc-save');
await waitFor(async () => (await MR.q(`select count(*)::int n from mr_hc_actions where store_id = 'F04-K'`))[0].n === 3, 15000);
const tid = (await q1(`select id from mr_hc_actions where store_id = 'F04-K' and kind = 'teach'`)).id;
await waitFor(() => page.evaluate(id => !!document.querySelector(`button[onclick*="FHC.act('${id}','drop')"]`), tid), 15000);
await tap(page, `button[onclick*="FHC.act('${tid}','drop')"]`);
await waitFor(async () => (await q1(`select status from mr_hc_actions where id = $1`, [tid])).status === 'dropped', 15000);
await sleep(400);
ok('やめる：確かめてから・記録は残し（dropped）ボードから外れる', (await q1(`select count(*)::int n from mr_hc_actions where id = $1`, [tid])).n === 1 && !(await main(page)).includes('教える'));
ok('書いた操作は記録に残る（action_add・start・done・result・drop）', (await q1(`select count(*)::int n from mr_hc_events where kind like 'action_%'`)).n >= 6);
await shot(page, '04-pc-board-ja', true);
// 巡回の記録（続ける）→ 店の記録に「この日にやることを N 件足した」
await page.evaluate(() => FHC.newPatrol('F04-K')); await sleep(300);
await tap(page, '.hc-decb-keep');
await page.locator('input[oninput*="\'summary\'"]').first().fill('計量を続ける');
await page.evaluate(() => document.getElementById('hc-save').click());
await waitFor(async () => (await q1(`select count(*)::int n from mr_hc_patrols where store_id = 'F04-K'`)).n === 1, 15000);
await openDash(page);
await tap(page, '.hc-mrow', 'Totoya Kaimuki'); await sleep(300);
ok('店：巡回の記録に「→ この日にやることを 3 件足した」', /この日にやることを 3 件足した/.test(await main(page)));
await page.evaluate(() => FHC.back()); await sleep(300);
t = await main(page);
const good1 = await page.evaluate(() => [...document.querySelectorAll('.hc-wl')].map(x => x.innerText.replace(/\s+/g, ' ')));
ok('全店：Kaimuki は「取り組めている」へ（やっている 1・できた 1）・取り組めていないから外れる', good1.some(x => /取り組めている/.test(x) && /Totoya Kaimuki やっている 1・できた 1/.test(x)) && good1.some(x => /取り組めていない/.test(x) && !x.includes('Totoya Kaimuki')), good1);
ok('取り組み：巡回した店 1 / 9・やること 2 件（できた 1・やっている 1・まだ 0）', /巡回した店\s*1\s*\/ 9 店/.test(t) && /やること\s*2\s*件/.test(t) && t.includes('できた 1・やっている 1・まだ 0'));

// ================= 2) GM（PC）：同じ画面で見る（書けない）・総合点は GM・CEO だけ
let gm = await device('gm-pc');
await login(gm.page, 'OFFICE', L.gm);
await openDash(gm.page);
t = await main(gm.page);
ok('GM：同じ数字（全社 ' + expCo.toFixed(1) + '%）と Head Chef の取り組み', t.includes(expCo.toFixed(1) + '%') && (await rowText(gm.page, 'Totoya Kaimuki') || '').includes('やっている 1・できた 1'));
ok('GM：総合点（GM・CEO だけ）のカード', /総合点（12月・GM・CEO だけ）|総合点（\d+月・GM・CEO だけ）/.test(t) && await gm.page.evaluate(() => !!document.querySelector('.hc-scard')));
await tap(gm.page, '.hc-mrow', 'Totoya Kaimuki'); await sleep(300);
t = await main(gm.page);
ok('GM：やることが見える（何を・状態・結果）・見るだけ（足す・始めた・終わったのボタンが無い）', t.includes('刺身の量を量る') && t.includes('よくなった') && t.includes('見るだけです（書くのは Head Chef）')
  && await gm.page.evaluate(() => !document.querySelector('.hc-add') && !document.querySelector('[onclick*="FHC.act("]') && !document.querySelector('[id^="hc-arn-"]')));
const denyGm = await gm.page.evaluate(() => mrAPI({ action: 'hc_action', op: 'add', client_id: crypto.randomUUID(), store_id: 'F01', kind: 'measure', note: '', due: bizToday(), start: 'later' }).then(() => 'ok', e => (e && (e.code || e.message)) || 'err'));
ok('GM：サーバーもやることの書き込みを断る', denyGm !== 'ok', denyGm);
await shot(gm.page, '05-pc-store-gm-ja', true);
await gm.page.evaluate(() => FHC.go('score')); await sleep(400);
ok('GM：総合点の画面（7 項目）を開ける', /①/.test(await main(gm.page)) && await gm.page.evaluate(() => FHC._.S().view === 'score'));
await gm.page.evaluate(() => { FHC.back(); setLang('en'); renderPage('hc_dash'); }); await sleep(500);
t = await main(gm.page);
ok('英語：On target・A little high・High・Not acting yet・Acting・Food cost by month（日本語の言葉が残らない）', /On target/.test(t) && /A little high/.test(t) && /\bHigh\b/.test(t) && /Not acting yet/.test(t) && /\bActing\b/.test(t) && /Food cost by month/.test(t) && !/目標内|少し高い|取り組めていない|月ごとの原価率/.test(t), t.slice(0, 300));
await shot(gm.page, '06-pc-home-gm-en', true);
await gm.page.evaluate(() => { setLang('ja'); renderPage('hc_dash'); });
await gm.ctx.close();

// ================= 3) CEO（PC）：同じく見るだけ・総合点のカード
let ceo = await device('ceo-pc');
await login(ceo.page, 'OFFICE', L.ceo);
await openDash(ceo.page);
ok('CEO：同じ画面・総合点のカード・やることは見るだけ', await ceo.page.evaluate(() => !!document.querySelector('.hc-scard')) && (await rowText(ceo.page, 'Totoya Kaimuki') || '').includes('やっている 1・できた 1'));
await tap(ceo.page, '.hc-mrow', 'Totoya Kaimuki'); await sleep(300);
ok('CEO：見るだけ（ボタンが無い）', await ceo.page.evaluate(() => !document.querySelector('.hc-add') && !document.querySelector('[onclick*="FHC.act("]')) && (await main(ceo.page)).includes('見るだけです'));
await ceo.ctx.close();

// ================= 4) AM（PC）：見るだけ・総合点のカードは無い
let am = await device('am-pc');
await login(am.page, 'OFFICE', L.am);
await openDash(am.page);
ok('AM：同じ数字と取り組みを見る・総合点のカードは無い', (await main(am.page)).includes(expCo.toFixed(1) + '%') && await am.page.evaluate(() => !document.querySelector('.hc-scard')));
const denyAm = await am.page.evaluate(() => mrAPI({ action: 'hc_action', op: 'add', client_id: crypto.randomUUID(), store_id: 'F01', kind: 'measure', note: '', due: bizToday(), start: 'later' }).then(() => 'ok', e => (e && (e.code || e.message)) || 'err'));
ok('AM：サーバーもやることの書き込みを断る', denyAm !== 'ok', denyAm);
await am.ctx.close();

// ================= 5) 同じ Head Chef のスマホ（390）：気にする順のカード・横の棒・足す
let sp = await device('chef-sp', { width: 390, height: 844 });
await login(sp.page, 'OFFICE', L.chef);
await openDash(sp.page);
ok('スマホ：表は隠し、カードを出す', await visible(sp.page, '.hc-sp') && !(await visible(sp.page, '.hc-tblw.hc-pc')));
const cards = await sp.page.evaluate(() => [...document.querySelectorAll('.hc-sp .hc-sc')].map(x => ({ bad: x.classList.contains('hc-sc-bad'), t: x.innerText.replace(/\s+/g, ' ') })));
ok('スマホ：取り組めていない店（△ ✕ でやることなし・未巡回）が先・次に ✕ の Kaimuki', cards.length === 9 && cards[0].bad && cards[1].bad && !cards[2].bad && cards[2].t.includes('Totoya Kaimuki') && [cards[0].t, cards[1].t].some(x => x.includes('Tenkichi')), cards.map(c => c.t.slice(0, 40)));
ok('スマホ：別の端末にも同じやること（サーバー）', cards[2].t.includes('やっている 1・できた 1'));
ok('スマホ 390：横にはみ出さない（全店）', (await overflowX(sp.page)) <= 390, await overflowX(sp.page));
await shot(sp.page, '07-sp-home-ja', true);
await tap(sp.page, '.hc-sc', 'Tenkichi'); await sleep(300);
ok('スマホ：横の棒を出し、縦の棒は隠す', await visible(sp.page, '.hc-hbars') && !(await visible(sp.page, '.hc-store svg.hc-svg')));
ok('スマホ：やることボードは縦に 1 列', await sp.page.evaluate(() => { const c = [...document.querySelectorAll('.hc-acol')].map(x => x.getBoundingClientRect()); return c.length === 3 && c[0].left === c[1].left && c[1].left === c[2].left && c[1].top > c[0].top; }));
ok('スマホ 390：横にはみ出さない（店）', (await overflowX(sp.page)) <= 390, await overflowX(sp.page));
await shot(sp.page, '08-sp-store-ja', true);
await tap(sp.page, '.hc-add'); await sleep(250);
await tap(sp.page, '.hc-kind', 'レシピを直す'); await tap(sp.page, '.hc-opt2[onclick*="\'due\'"]', '来月のはじめ'); await tap(sp.page, '.hc-opt2[onclick*="\'start\',\'now\'"]');
ok('スマホ 390：足す画面が横にはみ出さない・押す所が 44px 以上', (await overflowX(sp.page)) <= 390 && await sp.page.evaluate(() => [...document.querySelectorAll('.hc-kind, .hc-opt2, .hc-save')].every(b => b.getBoundingClientRect().height >= 44)), await overflowX(sp.page));
await shot(sp.page, '09-sp-add-ja', true);
await tap(sp.page, '.hc-save');
await waitFor(async () => (await MR.q(`select count(*)::int n from mr_hc_actions where store_id = 'F02'`))[0].n === 1, 15000);
ok('スマホ：Tenkichi に「レシピを直す」（やっている・来月のはじめに確かめる）', (await q1(`select kind, status, extract(isodow from due)::int dow from mr_hc_actions where store_id = 'F02'`)).dow === 1);
await sp.page.evaluate(() => { FHC.back(); setLang('en'); renderPage('hc_dash'); }); await sleep(500);
t = await main(sp.page);
ok('スマホ・英語：カードの言葉も英語', /Not visited this month|Visited/.test(t) && /On target|A little high|High/.test(t) && !/今月まだ巡回していない|目標内/.test(t));
await shot(sp.page, '10-sp-home-en', true);
await sp.page.evaluate(() => { setLang('ja'); renderPage('hc_dash'); });
await sp.ctx.close();

// ================= 6) 中間レビュー（Head Chef レビュー）：数字と取り組みは自動・提出した版にやることを写す
await openDash(page);
await page.evaluate(() => FHC.refresh());   // スマホで足したやることを読み込む
await waitFor(() => page.evaluate(() => ((FHC._.S().data || {}).actions || []).some(a => a.store_id === 'F02')), 30000);
await tap(page, '.hc-entb', '中間レビュー');
await waitFor(() => page.evaluate(() => !!document.querySelector('textarea[oninput*="edV(\'summary\'"]')), 40000);
t = await main(page);
ok('レビュー：数字（自動・ダッシュボードと同じ）・' + mL(NOV) + 'の結果（会計 PL）' + expCo.toFixed(1) + '%・取り組み（自動・今）', t.includes('数字（自動・ダッシュボードと同じ）') && t.includes(mL(NOV) + 'の結果（会計 PL）') && t.includes(expCo.toFixed(1) + '%') && t.includes('取り組み（自動・今）'));
const wk = await page.evaluate(() => [...document.querySelectorAll('.hc-wh-bad ~ .hc-small')].map(x => x.innerText.replace(/\s+/g, ' ')).filter(x => x.startsWith('・')));
ok('レビュー：取り組めていない＝' + NAME('F06') + '（やることがない・未巡回）・Tenkichi（スマホで足したので「未巡回」だけ）', wk.some(x => x.includes(NAME('F06')) && x.includes('やることがありません'))
  && wk.some(x => x.includes('Tenkichi') && x.includes('今月まだ巡回していません') && !x.includes('やることがありません')) && !wk.some(x => x.includes('Totoya Kaimuki')), wk);
await page.locator('textarea[oninput*="edV(\'summary\'"]').first().fill('Kaimuki は計量を続ける。Tenkichi はレシピを直す。');
await page.locator('input[name=hc-consult]').nth(1).evaluate(el => el.click());
await waitFor(() => page.evaluate(() => /下書きを保存しました/.test((document.getElementById('hc-ed-st') || {}).textContent || '')), 15000);
await waitFor(() => page.evaluate(() => !!document.getElementById('hc-submit') && !!FHC._.S().data), 30000);
for (let i = 0; i < 3 && (await q1(`select count(*)::int n from mr_hc_submissions`)).n === 0; i++) {
  await tap(page, '#hc-submit');
  await waitFor(async () => (await q1(`select count(*)::int n from mr_hc_submissions`)).n === 1 || /読み込んだあとに変わりました/.test(await main(page)), 20000);
  if ((await q1(`select count(*)::int n from mr_hc_submissions`)).n === 0) await waitFor(() => page.evaluate(() => !!document.getElementById('hc-submit') && !!FHC._.S().data), 30000);
}
const sub = await q1(`select no, snapshot->'company'->'res' res, snapshot->'company'->'work' work, jsonb_array_length(snapshot->'actions') na,
  (select s->'auto' from jsonb_array_elements(snapshot->'stores') s where s->>'id' = 'F04-K') kauto from mr_hc_submissions order by no desc limit 1`);
ok('提出：数字（' + mL(NOV) + '・会計 PL・' + expCo.toFixed(1) + '%・△）・取り組み・店ごとの自動の欄が版に残る', sub && sub.res && sub.res.kind === 'final' && sub.res.act === expCo && sub.res.st === 'warn' && sub.work && sub.work.on === true
  && sub.kauto && sub.kauto.res && sub.kauto.res.act === 35.2 && sub.kauto.streak === 2, sub);
ok('提出：サーバーがやること 4 件を写した（できた・やっている 2・やめた）', sub && sub.na === 4, sub && sub.na);
await waitFor(() => page.evaluate(() => [...document.querySelectorAll('.hc-verbar option')].length >= 2), 20000);
await page.selectOption('.hc-verbar select', '1'); await sleep(400);
await tap(page, 'details.hc-sst summary', 'Totoya Kaimuki');   // 店の欄を開く（人と同じく summary を押す）
await waitFor(() => main(page).then(x => x.includes('やること（提出時）')), 15000);
t = await main(page);
const ax = (t.match(/やること（提出時）[^]{0,160}/) || [''])[0].replace(/\s+/g, ' ');
ok('提出した版：取り組み（自動・提出したとき）・やること（提出時）に できた：刺身の量を量る（よくなった）', t.includes('取り組み（自動・提出したとき）') && /できた：刺身の量を量る\s*（よくなった）/.test(ax), { work: t.includes('取り組み（自動・提出したとき）'), ax });
await shot(page, '11-pc-review-v1-ja', true);
await page.evaluate(() => { setLang('en'); mrRerender(); }); await sleep(400);
t = await main(page);
ok('提出した版・英語：Numbers (auto…)・Work (auto, as submitted)・Actions (as submitted)', t.includes('Numbers (auto, same as the dashboard)') && t.includes('Work (auto, as submitted)') && t.includes('Actions (as submitted)'));
await page.evaluate(() => { setLang('ja'); mrRerender(); });
await ctx.close();

ok('画面のエラー（pageerror）なし', allErrors.length === 0, allErrors.slice(0, 5));
const pass = results.filter(x => x.ok).length;
console.log(`\n${pass}/${results.length}`);
if (OUT) fs.writeFileSync(OUT, JSON.stringify({ pass, total: results.length, results, errors: allErrors }, null, 1));
process.exit(pass === results.length ? 0 : 1);
