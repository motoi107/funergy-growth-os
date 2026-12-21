// v1277 Head Chef Dashboard の店ごとのカードを本物のブラウザ（Chromium）で通す（UI案120 の答え・Moto さん 12/20 22:53 HST「推奨案で実装してください」＝1〜12 すべて A）。
// 模擬サーバー（tests/perf/server.mjs・SS_REAL=1）と合成データだけ。やることの書き込みは本物の mid-review の handler と本物の SQL（PGlite・v1273＋v1275 の migration）。
// データの作り方と模擬サーバーは v1275 と同じ（tests/e2e-hc/head-chef-v1275.mjs の先頭）：
//   BASE=/tmp/hc75/data.json SHOTS=/tmp/hc77/shots node tests/e2e-hc/head-chef-v1277.mjs /tmp/hc77/result.json
// 流れ：Head Chef（PC・日本語）が見る項目・上の数字 4 つ・カード（全社が先頭・気にする順・同じ目盛り）を見る → 絞り込み → 表で見る
// → カードから店を開いて戻る → カードの「やることを足す」→ カードが「取り組めている」に変わる → 準備中の 4 項目
// → 英語 → GM（見るだけ・総合点）→ AM（見るだけ）→ スマホ（390・1 列・項目は 1 行）。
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
  const dir = '/tmp/hc77/profile-' + tag; fs.rmSync(dir, { recursive: true, force: true });
  const phone = !!vp && vp.width < 500;
  const ctx = await chromium.launchPersistentContext(dir, { headless: true, args: ARGS, ignoreHTTPSErrors: true, viewport: vp || { width: 1440, height: 900 }, locale: 'ja-JP', timezoneId: 'Pacific/Honolulu', isMobile: phone, hasTouch: phone });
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
async function shotEl(page, sel, name) { if (!SHOTS) return; await page.locator(sel).first().screenshot({ path: SHOTS + '/' + name + '.png' }).catch(() => {}); }
// 締めた月の会計 PL（pl_public）と、今月の仕入れの集計・やることが端末に届いてから描く
async function openDash(page) {
  await page.evaluate(() => go('hc_dash'));
  await page.waitForFunction(ym => { try { return !!_meetPlKpi('F01', ym) && ipsLink('F02', curYm()).ok; } catch (e) { return false; } }, V.months[4], { timeout: 60000, polling: 300 }).catch(() => {});
  await waitFor(() => page.evaluate(() => !!(FHC._.S().data && Array.isArray(FHC._.S().data.actions))), 40000);
  await page.evaluate(() => { FHC.back(); renderPage('hc_dash'); });
  return waitFor(() => page.evaluate(() => document.querySelectorAll('article.hc-k').length));
}
const overflowX = page => page.evaluate(() => {
  const m = document.getElementById('main-content'); let mx = 0;
  const clipped = el => { for (let a = el.parentElement; a && a !== m; a = a.parentElement) if (/auto|scroll|hidden|clip/.test(getComputedStyle(a).overflowX)) return true; return false; };
  m.querySelectorAll('*').forEach(el => { const r = el.getBoundingClientRect(); if (r.width && r.right > mx && getComputedStyle(el).position !== 'fixed' && !clipped(el)) mx = r.right; });
  return Math.round(mx);
});
// PC はアプリ全体に zoom:1.1 が掛かっていて、座標で押すと画面の下の方でずれる（人の操作では起きない）。アプリの中のボタンは DOM で押す
async function tap(pg, sel, hasText) {
  const loc = hasText ? pg.locator(sel, { hasText }).first() : pg.locator(sel).first();
  await loc.waitFor({ state: 'attached', timeout: 30000 });
  await loc.evaluate(el => el.click());
}
const cardNames = page => page.evaluate(() => [...document.querySelectorAll('article.hc-k .hc-kn')].map(x => x.innerText.trim()));
const cardText = (page, name) => page.evaluate(n => { const k = [...document.querySelectorAll('article.hc-k')].find(x => x.querySelector('.hc-kn').innerText.trim() === n); return k ? k.innerText.replace(/\s+/g, ' ') : null; }, name);
const q1 = async (sql, p) => (await MR.q(sql, p))[0];

// ---- 期待値（合成データの PL と目標から。会議タブと同じ丸め）
const NOV = V.months[4], OCT = V.months[3];
const mL = ym => (+ym.slice(5, 7)) + '月';
const r1 = v => Math.round(v * 10) / 10;
const NAME = sid => { const s = BASE.tables.stores.map(x => x.data || x).find(x => x.id === sid); return s ? s.name : sid; };
const tgtOf = sid => H.plan[sid][3];
let cS = 0, cC = 0, tw = 0, ts = 0;
for (const [k, x] of Object.entries(V.pl[NOV])) {
  cS += x.sales; cC += x.cogs;
  const tv = (k === 'F03+F03-G' ? ['F03', 'F03-G'] : [k]).map(tgtOf).filter(v => v != null);
  if (tv.length) { tw += tv.reduce((a, v) => a + v, 0) / tv.length * x.sales; ts += x.sales; }
}
const expCo = r1(cC * 100 / cS), expTgt = tw / ts;
const today = BASE.today, addDay = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const md = iso => (+iso.slice(5, 7)) + '/' + (+iso.slice(8, 10));
// 気にする順（3A）：取り組めていない（✕ → △）→ ✕ → △ → 良し悪しなし → ◎。同じなら名前の順。始めはやることも巡回も無いので △ ✕ の店はすべて取り組めていない
const byName = ids => ids.map(NAME).sort();
const ORDER = [].concat(byName(['F04-K']), byName(['F02', 'F06']), byName(['F04-P', 'F03', 'F03-G']), byName(['F01', 'F04-A', 'F05']));

// ================= 1) Head Chef（PC・日本語）
let { ctx, page } = await device('chef-pc');
await login(page, 'OFFICE', L.chef);
ok('アプリの版が 1277', await page.evaluate(() => APP_VERSION === '1277'));
const n1 = await openDash(page);
ok('カード：全社と 9 店（10 枚）', n1 === 10, n1);
const tabs = await page.evaluate(() => [...document.querySelectorAll('.hc-mtb [role="tab"]')].map(b => [b.innerText.replace(/\s+/g, ' ').trim(), b.getAttribute('aria-selected')]));
ok('見る項目：原価率（初め）・クオリティ・ロス率・人材育成・衛生管理（4 つは準備中）', JSON.stringify(tabs) === JSON.stringify([['原価率', 'true'], ['クオリティ 準備中', 'false'], ['ロス率 準備中', 'false'], ['人材育成 準備中', 'false'], ['衛生管理 準備中', 'false']]), tabs);
const tiles = await page.evaluate(() => [...document.querySelectorAll('.hc-ktiles > .hc-kt')].map(x => x.innerText.replace(/\s+/g, ' ')));
ok('上の数字 4 つ：' + mL(NOV) + 'の結果（◎ 3・△ 2・✕ 1・良し悪しなし 3）・今月の巡回 0 / 9・やること 0・取り組めていない 3',
  tiles.length === 4 && tiles[0].includes(mL(NOV) + 'の結果（確定・会計 PL・9 店）') && /◎ 3 店/.test(tiles[0]) && /△ 2 店/.test(tiles[0]) && /✕ 1 店/.test(tiles[0]) && /良し悪しなし 3 店/.test(tiles[0])
  && /0 \/ 9 店/.test(tiles[1]) && /やること（原価率） 0/.test(tiles[2]) && /取り組めていない 3 店/.test(tiles[3]) && tiles[3].includes('この 3 店だけ見る'), tiles);
let names = await cardNames(page);
ok('並び：全社が先頭、そのあと気にする順（' + ORDER.join('・') + '）', JSON.stringify(names) === JSON.stringify(['全社（9 店）'].concat(ORDER)), names);
const geo = await page.evaluate(() => [...document.querySelectorAll('article.hc-k')].slice(0, 4).map(k => { const r = k.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top)]; }));
ok('PC 1440：1 行に 3 枚', geo[0][1] === geo[1][1] && geo[1][1] === geo[2][1] && geo[3][1] > geo[0][1] && geo[0][0] < geo[1][0] && geo[1][0] < geo[2][0], geo);
const scale = await page.evaluate(() => FHC._.scaleOf(FHC._.gridOf()));
const notes = await page.evaluate(() => [...document.querySelectorAll('article.hc-k .hc-kct .hc-small')].map(x => x.innerText));
ok('どのカードも同じ目盛り（棒は 0〜' + scale + '%）', notes.length === 10 && notes.every(x => x === '棒は 0〜' + scale + '%（どの店も同じ目盛り）'), notes.slice(0, 2));
let t = await cardText(page, '全社（9 店）');
ok('全社のカード：' + expCo.toFixed(1) + '%・目標 ' + expTgt.toFixed(1) + '%（売上で重み付け）・△ 少し高い・前の月との差', t && t.includes(expCo.toFixed(1) + '%') && t.includes('目標 ' + expTgt.toFixed(1) + '%') && t.includes('△ 少し高い') && t.includes(mL(OCT) + 'より') && t.includes('Waikiki は 2 店合算の PL を 1 回だけ'), t);
t = await cardText(page, 'Totoya Kaimuki');
ok('Kaimuki のカード：35.2% ✕ 高い・目標 32.0%・2 か月続けて ✕ 高い・理由「やることがありません。今月まだ巡回していません。」・やることを足す',
  t && t.includes('35.2%') && t.includes('✕ 高い') && t.includes('目標 32.0%') && t.includes('目標より 3.2 高い') && t.includes('2 か月続けて ✕ 高い') && t.includes('取り組めていない やることがありません。今月まだ巡回していません。') && t.includes('やることを足す'), t);
const kb = await page.evaluate(() => { const k = [...document.querySelectorAll('article.hc-k')].find(x => x.querySelector('.hc-kn').innerText.trim() === 'Totoya Kaimuki');
  const bars = [...k.querySelectorAll('.hc-kb')].map(b => [b.className.replace('hc-kb hc-kb-', ''), Math.round(b.getBoundingClientRect().height)]);
  const plot = k.querySelector('.hc-kcols').getBoundingClientRect(), tg = k.querySelector('.hc-kt2').getBoundingClientRect();
  return { bars, plotH: Math.round(plot.height), tgFromBottom: Math.round(plot.bottom - tg.top) }; });
ok('Kaimuki の棒：0 から（' + mL(NOV) + ' 35.2 ÷ ' + scale + ' の高さ）・✕ は赤・今月は灰色・目標 32.0 の点線', kb.bars.length === 6 && kb.bars[4][0] === 'miss' && kb.bars[5][0] === 'gray'
  && Math.abs(kb.bars[4][1] - kb.plotH * 35.2 / scale) <= 2 && Math.abs(kb.tgFromBottom - kb.plotH * 32 / scale) <= 2, kb);
t = await cardText(page, NAME('F03'));
ok('Waikiki（' + NAME('F03') + '）のカード：合算・良し悪しなし（会議タブと同じ）', t && t.includes('合算') && t.includes('店ごとの良し悪しは付けません') && !t.includes('取り組めていない'), t);
t = await cardText(page, NAME('F04-P'));
ok('目標の無い店（' + NAME('F04-P') + '）：目標なし・目標が未設定です（KPI設定）', t && t.includes('目標なし') && t.includes('目標が未設定です（KPI設定）'), t);
t = await cardText(page, NAME('F06'));
ok('開店の前の月（' + NAME('F06') + '）は「開店前」', t && (t.match(/開店前/g) || []).length >= 2, t);
t = await cardText(page, NAME('F01'));
ok('◎ の店（' + NAME('F01') + '）：取り組めていないには入れない（理由を書く）', t && t.includes('◎ 目標内') && t.includes('巡回がまだでも「取り組めていない」には入れません') && !/取り組めていない やること/.test(t), t);
ok('表は初めたたむ（2A）', await page.evaluate(() => !document.querySelector('table.hc-mtbl') && document.querySelector('.hc-ktog').getAttribute('aria-expanded') === 'false'));
ok('PC 1440：横にはみ出さない', (await overflowX(page)) <= 1440, await overflowX(page));
await shot(page, '01-pc-home-ja', true);
await shotEl(page, 'article.hc-k-bad', '02-pc-card-kaimuki-ja');
// 表で見る
await tap(page, '.hc-ktog'); await sleep(300);
const rows = await page.evaluate(() => document.querySelectorAll('table.hc-mtbl .hc-mrow').length);
ok('表で見る：月ごとの原価率の表（9 店）・カードと同じ数字', rows === 9 && /35\.2% ✕ 高い/.test(await page.evaluate(() => [...document.querySelectorAll('table.hc-mtbl .hc-mrow')].find(r => r.cells[0].innerText.includes('Totoya Kaimuki')).innerText.replace(/\s+/g, ' '))), rows);
await shot(page, '03-pc-table-ja', false);
await tap(page, '.hc-ktog'); await sleep(200);
ok('表をたたむ', await page.evaluate(() => !document.querySelector('table.hc-mtbl')));
// 絞り込み
await tap(page, '.hc-kbtn'); await sleep(300);
names = await cardNames(page);
ok('「この 3 店だけ見る」：取り組めていない 3 店だけ（全社のカードは出さない）', JSON.stringify(names) === JSON.stringify(ORDER.slice(0, 3)) && await page.evaluate(() => document.querySelector('.hc-kf.on').innerText === '取り組めていない 3'), names);
await tap(page, '.hc-kf', '良し悪しなし'); await sleep(200);
ok('良し悪しなし：合算・目標なしの 3 店', JSON.stringify(await cardNames(page)) === JSON.stringify(ORDER.slice(3, 6)), await cardNames(page));
await tap(page, '.hc-kf', '取り組めていない'); await sleep(200);
// カードを押すと店のページ → 戻ると同じ絞り込み
await tap(page, 'article.hc-k', 'Totoya Kaimuki'); await sleep(400);
ok('カードを押すと店のページ（やることボード・巡回の記録）', await page.evaluate(() => FHC._.S().view === 'store' && FHC._.S().sel === 'F04-K') && /やることボード|やること/.test(await main(page)) && (await main(page)).includes('巡回の記録'));
await tap(page, '.hc-dhead .btn', '全店'); await sleep(400);
ok('戻ると同じ絞り込み（取り組めていない）', JSON.stringify(await cardNames(page)) === JSON.stringify(ORDER.slice(0, 3)), await cardNames(page));
// カードの「やることを足す」
await tap(page, 'article.hc-k-bad .hc-kadd'); await sleep(300);
ok('カードの「やることを足す」：その店の足す画面', await page.evaluate(() => FHC._.S().view === 'add' && FHC._.S().add && FHC._.S().add.sid === 'F04-K') && (await main(page)).includes('Totoya Kaimuki'));
await tap(page, '.hc-kind', '量を量る');
await page.locator('#hc-add-note').fill('刺身の量を量る');
await tap(page, '.hc-opt2[onclick*="\'due\'"]', '1 週間後');
await tap(page, '.hc-opt2[onclick*="\'start\',\'now\'"]');
await tap(page, '.hc-save');
await waitFor(async () => (await q1(`select count(*)::int n from mr_hc_actions where store_id = 'F04-K'`)).n === 1, 15000);
await waitFor(() => page.evaluate(() => FHC._.S().view === 'store'), 15000); await sleep(300);
const a1 = await MR.q(`select status, kind, note, due::text due, started_on::text so from mr_hc_actions where store_id = 'F04-K'`);
ok('足した（今日から）：1 件・やっている・1 週間後に確かめる', a1.length === 1 && a1[0].status === 'doing' && a1[0].note === '刺身の量を量る' && a1[0].due === addDay(today, 7) && a1[0].so === today, a1);
await page.evaluate(() => FHC.back()); await sleep(300);
await tap(page, '.hc-kf', 'すべて'); await sleep(300);
t = await cardText(page, 'Totoya Kaimuki');
ok('Kaimuki のカードが変わる：やること 1 件（やっている 1）・「取り組めている 「刺身の量を量る」（' + md(today) + ' から）」・理由は未巡回だけ',
  t && t.includes('やること 1 件 やっている 1') && t.includes('取り組めている 「刺身の量を量る」（' + md(today) + ' から）') && t.includes('取り組めていない 今月まだ巡回していません。') && !t.includes('やることがありません') && !t.includes('やることを足す'), t);
const tl = await page.evaluate(() => [...document.querySelectorAll('.hc-ktiles > .hc-kt')].map(x => x.innerText.replace(/\s+/g, ' ')));
ok('上の数字：やること 1 件（やっている 1）・取り組めていない 3 店のまま（巡回がまだ）', /やること（原価率） 1 件/.test(tl[2]) && tl[2].includes('やっている 1') && /取り組めていない 3 店/.test(tl[3]), tl);
await shotEl(page, 'article.hc-k-bad', '04-pc-card-kaimuki-acting-ja');
// 準備中の 4 項目
for (const [k, label, words] of [['q', 'クオリティ', ['段階 3', '売れ筋 5 品']], ['loss', 'ロス率', ['段階 4', '廃棄額 ÷ 売上']], ['hr', '人材育成', ['段階 2', 'Lv2「一人でできる」以上']], ['hy', '衛生管理', ['段階 3', '41°F 以下']]]) {
  await tap(page, '.hc-mtb [role="tab"]', label); await sleep(300);
  const s = await page.evaluate(() => ({ prep: !!document.querySelector('.hc-prep'), cards: document.querySelectorAll('article.hc-k').length, tiles: !!document.querySelector('.hc-ktiles'), sel: document.querySelector('.hc-mtb [aria-selected="true"]').innerText.split('\n')[0] }));
  const tx = await main(page);
  ok(label + '：準備中（数え方・始める時期）だけ・カードと上の数字は出さない', s.prep && s.cards === 0 && !s.tiles && s.sel === label && tx.includes(label + 'は準備中です') && words.every(w => tx.includes(w)) && tx.includes('Moto さんの OK のあと'), s);
  if (k === 'hr') await shot(page, '05-pc-prep-hr-ja', true);
}
await tap(page, '.hc-prep .btn-primary'); await sleep(300);
ok('「原価率のカードを見る」で戻る', (await cardNames(page)).length === 10 && await page.evaluate(() => FHC._.S().met === 'fc'));
// 英語
await page.evaluate(() => { setLang('en'); renderPage('hc_dash'); }); await sleep(500);
t = await main(page);
ok('英語：Show・Food cost・Quality・Waste・Training・Hygiene・Coming・Not acting・Food cost and work by store・Show as a table',
  ['Show', 'Food cost', 'Quality', 'Waste', 'Training', 'Hygiene', 'Coming', 'Not acting', 'Food cost and work by store', 'Show as a table', 'Company (9 stores)', 'same scale for every store'].every(w => t.includes(w)));
ok('英語：日本語の言葉が残らない', !/見る項目|取り組めていない|良し悪しなし|店を開く|今月の巡回|月ごとの原価率|準備中|全社|目標/.test(t), (t.match(/.{0,20}(見る項目|取り組めていない|良し悪しなし|店を開く|今月の巡回|月ごとの原価率|準備中|全社|目標).{0,20}/) || [''])[0]);
await shot(page, '06-pc-home-en', true);
await tap(page, '.hc-mtb [role="tab"]', 'Training'); await sleep(300);
ok('英語：準備中の項目（Training is coming）', (await main(page)).includes('Training is coming') && !/[ぁ-んァ-ヶ]/.test(await page.evaluate(() => document.querySelector('.hc-prep').innerText)));
await page.evaluate(() => { FHC.met('fc'); setLang('ja'); renderPage('hc_dash'); });
await ctx.close();

// ================= 2) GM（PC）：同じカード・見るだけ・総合点
let gm = await device('gm-pc');
await login(gm.page, 'OFFICE', L.gm);
await openDash(gm.page);
ok('GM：同じカード（10 枚）・足すボタンが無い・総合点のカード', (await cardNames(gm.page)).length === 10 && await gm.page.evaluate(() => !document.querySelector('.hc-kadd') && !!document.querySelector('.hc-scard')));
t = await cardText(gm.page, 'Totoya Kaimuki');
ok('GM：Head Chef が足したやることが見える（取り組めている）', t && t.includes('取り組めている 「刺身の量を量る」'), t);
await gm.ctx.close();

// ================= 3) AM（PC）：見るだけ・総合点は無い
let am = await device('am-pc');
await login(am.page, 'OFFICE', L.am);
await openDash(am.page);
ok('AM：同じカード・足すボタンも総合点も無い', (await cardNames(am.page)).length === 10 && await am.page.evaluate(() => !document.querySelector('.hc-kadd') && !document.querySelector('.hc-scard')));
await am.ctx.close();

// ================= 4) Head Chef のスマホ（390）
let sp = await device('chef-sp', { width: 390, height: 844 });
await login(sp.page, 'OFFICE', L.chef);
await openDash(sp.page);
const sgeo = await sp.page.evaluate(() => ({ cards: [...document.querySelectorAll('article.hc-k')].map(k => Math.round(k.getBoundingClientRect().left)), tabs: [...document.querySelectorAll('.hc-mtb [role="tab"]')].map(b => Math.round(b.getBoundingClientRect().top)),
  tabH: Math.round(document.querySelector('.hc-mtb').getBoundingClientRect().height), res: Math.round(document.querySelector('.hc-kt-res').getBoundingClientRect().width), main: Math.round(document.querySelector('.hc-ktiles').getBoundingClientRect().width) }));
ok('スマホ：カードは 1 列・見る項目は 1 行（5 つ）・結果の数字は横いっぱい', sgeo.cards.length === 10 && new Set(sgeo.cards).size === 1 && new Set(sgeo.tabs).size === 1 && sgeo.tabs.length === 5 && Math.abs(sgeo.res - sgeo.main) <= 1, sgeo);
ok('スマホ 390：横にはみ出さない', (await overflowX(sp.page)) <= 390, await overflowX(sp.page));
const tapH = await sp.page.evaluate(() => [...document.querySelectorAll('.hc-mtab, .hc-kf, .hc-ko, .hc-kbtn, .hc-ktog')].map(b => Math.round(b.getBoundingClientRect().height)).filter(h => h > 0));
ok('スマホ：押す所は 44px 以上（項目・絞り込み・店を開く・表で見る）', tapH.length > 10 && tapH.every(h => h >= 44), Math.min(...tapH));
await shot(sp.page, '07-sp-home-ja', true);
await shotEl(sp.page, 'article.hc-k-bad', '08-sp-card-ja');
await tap(sp.page, 'article.hc-k', NAME('F02')); await sleep(400);
ok('スマホ：カードを押すと店のページ', await sp.page.evaluate(() => FHC._.S().view === 'store' && FHC._.S().sel === 'F02'));
await sp.page.evaluate(() => FHC.back()); await sleep(300);
await tap(sp.page, '.hc-mtb [role="tab"]', '衛生管理'); await sleep(300);
ok('スマホ：準備中の項目（衛生管理）', (await main(sp.page)).includes('衛生管理は準備中です') && (await overflowX(sp.page)) <= 390);
await shot(sp.page, '09-sp-prep-hy-ja', true);
await sp.ctx.close();

ok('画面のエラー（pageerror）なし', allErrors.length === 0, allErrors.slice(0, 5));
const pass = results.filter(x => x.ok).length;
console.log(`\n${pass}/${results.length}`);
if (OUT) fs.writeFileSync(OUT, JSON.stringify({ pass, total: results.length, results, errors: allErrors }, null, 1));
await MR.close?.();
process.exit(pass === results.length ? 0 : 1);
