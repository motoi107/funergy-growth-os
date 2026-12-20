// v1273 Head Chef Dashboard と Head Chef レビューを本物のブラウザ（Chromium）で通す。
// 模擬サーバー（tests/perf/server.mjs・SS_REAL=1）と合成データだけ。中間レビューの関数は本物の handler と本物の SQL（PGlite・mr-db.mjs）。
//   TODAY=$(TZ=Pacific/Honolulu date +%F)          # 3 日以降
//   node tests/perf/gen-data.mjs /tmp/hc/base.json $TODAY
//   node tests/e2e-hc/data-hc.mjs /tmp/hc/base.json /tmp/hc/data.json $TODAY
//   DATA_FILE=/tmp/hc/data.json VENDOR_DIR=/tmp/e2e/vendor/node_modules CERT_DIR=/tmp/e2e/cert SS_REAL=1 node tests/perf/server.mjs &
//   BASE=/tmp/hc/data.json SHOTS=/tmp/hc/shots node tests/e2e-hc/head-chef-v1273.mjs /tmp/hc/result.json
// 流れ：巡回の記録 → ダッシュボード → 下書き → 提出 → あとで直す → 前の版が残る → 出し直す。役割ごとの可否・別の端末・ログインし直し・
// 保存の失敗と二度押し・前の月間行動計画（読むだけ）・店舗別レビューが今までどおり。PC 1440・スマホ 390、日本語と英語。
import fs from 'node:fs';
import { makeMr } from './mr-db.mjs';
const { chromium } = await import('/opt/npm-tools/node_modules/playwright/index.mjs');
for (const k of Object.keys(process.env)) if (/proxy/i.test(k)) delete process.env[k];
const APP = process.env.APP || 'http://localhost:8080/';
const OUT = process.argv[2] || '';
const SHOTS = process.env.SHOTS || '';
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const BASE = JSON.parse(fs.readFileSync(process.env.BASE || '/tmp/hc/data.json', 'utf8'));
const L = BASE.login, HC = BASE.hc;
const ARGS = ['--host-resolver-rules=MAP tgbhgxzehzeouopklhje.supabase.co 127.0.0.1, MAP cdn.jsdelivr.net 127.0.0.1, MAP api.open-meteo.com 127.0.0.1, MAP archive-api.open-meteo.com 127.0.0.1', '--ignore-certificate-errors'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [], allErrors = [];
const ok = (name, cond, info) => { results.push({ name, ok: !!cond, info: info === undefined ? null : info }); console.log((cond ? 'OK  ' : 'NG  ') + name + (info !== undefined ? '  ' + JSON.stringify(info).slice(0, 400) : '')); };
await fetch(APP.replace(/\/$/, '') + '/__reset').catch(() => {});
const MR = await makeMr(BASE);
// GM が中間レビューの「担当・閲覧設定」で Head Chef を選ぶ（中間レビューの今のやり方）
{ const r = await MR.call(L.gmId, { action: 'chef_save', emp_id: L.chefId, on: true }); ok('GM が Head Chef を担当に選ぶ（chef_save）', r.status === 200, r.status); }

async function device(tag, vp) {
  const dir = '/tmp/hc/profile-' + tag; fs.rmSync(dir, { recursive: true, force: true });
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
async function openDash(page) {
  await page.evaluate(() => go('hc_dash'));
  // 仕入れの集計（Invoice取込）が端末に届くまで待つ（届く前は「未取得」と出す）
  await page.waitForFunction(() => { try { return ipsLink('F02', curYm()).ok && ipsLink('F02', (function(){ var y = curYm(); var m = +y.slice(5, 7); return m === 1 ? (+y.slice(0, 4) - 1) + '-12' : y.slice(0, 5) + String(m - 1).padStart(2, '0'); })()).ok; } catch (e) { return false; } }, null, { timeout: 60000, polling: 300 }).catch(() => {});
  await page.evaluate(() => renderPage('hc_dash'));
  return waitFor(() => page.evaluate(() => document.querySelectorAll('.hc-row[data-sid]').length));
}
const rowText = (page, sid) => page.evaluate(s => { const r = document.querySelector('.hc-row[data-sid="' + s + '"]'); return r ? r.innerText.replace(/\s+/g, ' ') : null; }, sid);
// 横のはみ出し：Head Chef の画面（#main-content の中）でいちばん右の端（横に動かす枠の中は除く）。
// 上のバー（ロゴの文字）の 4px は main `9262196` でも同じ（このログイン・390px）なので、ここでは数えない（docs/HEAD_CHEF_V1273_JA.md）
const overflowX = page => page.evaluate(() => {
  const m = document.getElementById('main-content'); let mx = 0;
  const clipped = el => { for (let a = el.parentElement; a && a !== m; a = a.parentElement) if (/auto|scroll|hidden|clip/.test(getComputedStyle(a).overflowX)) return true; return false; };
  m.querySelectorAll('*').forEach(el => { const r = el.getBoundingClientRect(); if (r.width && r.right > mx && getComputedStyle(el).position !== 'fixed' && !clipped(el)) mx = r.right; });
  return Math.round(mx);
});
// PC はアプリ全体に zoom:1.1 が掛かっていて、Playwright の座標の押し方では画面の下の方で押す場所がずれる（人の操作では起きない）。
// アプリの中のボタンは DOM で押す（押したときの onclick・change は本物と同じに動く）
async function tap(pg, sel, hasText) {
  const loc = hasText ? pg.locator(sel, { hasText }).first() : pg.locator(sel).first();
  await loc.waitFor({ state: 'attached', timeout: 30000 });
  await loc.evaluate(el => el.click());
}
const fill = async (page, sel, v) => { const el = page.locator(sel).first(); await el.fill(v); };
const q1 = async (sql, p) => (await MR.q(sql, p))[0];

// ---- 期待値（合成データの計画から計算。店の率の単純平均ではない）
const P = HC.plan, sids = Object.keys(P);
const inc = sids.filter(s => P[s][0] > 0);
const sumS = inc.reduce((a, s) => a + P[s][0], 0), sumC = inc.reduce((a, s) => a + P[s][1], 0);
const tg = inc.filter(s => P[s][3] != null);
const sT = tg.reduce((a, s) => a + P[s][0], 0), cT = tg.reduce((a, s) => a + P[s][1], 0), wT = tg.reduce((a, s) => a + P[s][3] * P[s][0], 0);
const expCo = sumC * 100 / sumS, expTgt = wT / sT, expDiff = cT * 100 / sT - expTgt;
const pt = v => (v > 0 ? '+' : v < 0 ? '−' : '±') + Math.abs(v).toFixed(1) + 'pt';

// ================= 1) Head Chef（PC・日本語）
let { ctx, page } = await device('chef-pc');
await login(page, 'OFFICE', L.chef);
ok('アプリの版が 1273', await page.evaluate(() => APP_VERSION === '1273'));
ok('ナビに Head Chef Dashboard（月間行動計画の入口を置き換え）', await page.evaluate(() => NAV_ITEMS.some(n => n.id === 'hc_dash' && n.label === 'Head Chef Dashboard') && !NAV_ITEMS.some(n => n.id === 'cc_plan')));
await page.evaluate(() => go('cc_plan')); await sleep(400);
ok('前の行き先（cc_plan）は Head Chef Dashboard へ', await page.evaluate(() => curPage === 'hc_dash'));
const n1 = await openDash(page);
ok('店の一覧に営業中の 9 店（目標未設定・売上 0 の店も出す）', n1 === 9, n1);
let t = await main(page);
ok('見出し「原価コントロール」・期間・速報・更新の時刻', /原価コントロール/.test(t) && /前日まで/.test(t) && /速報/.test(t) && /更新 \d+\/\d+ \d\d:\d\d/.test(t));
ok('全社原価率＝Σ仕入れ ÷ Σ売上（' + expCo.toFixed(1) + '%）・対象 8/9 店', t.includes(expCo.toFixed(1) + '%') && /対象 8\/9 店/.test(t), expCo.toFixed(2));
ok('目標＝店の目標を売上で重み付け（' + expTgt.toFixed(1) + '%）', t.includes(expTgt.toFixed(1) + '%'), expTgt.toFixed(3));
ok('目標との差 ' + pt(expDiff), t.includes(pt(expDiff)), expDiff.toFixed(3));
let r = await rowText(page, 'F04-K');
ok('Kaimuki：33.6%・目標 32.0%・▲ +1.6pt・未記録', r && r.includes('33.6%') && r.includes('32.0%') && r.includes('▲ +1.6pt') && r.includes('未記録'), r);
r = await rowText(page, 'F02'); ok('Tenkichi：31.8%・31.0%・▲ +0.8pt', r && r.includes('31.8%') && r.includes('31.0%') && r.includes('▲ +0.8pt'), r);
r = await rowText(page, 'F01'); ok('ToriTon：29.6%・30.0%・▼ −0.4pt', r && r.includes('29.6%') && r.includes('30.0%') && r.includes('▼ −0.4pt'), r);
r = await rowText(page, 'F04-P'); ok('目標の無い店は「目標未設定」（0 にしない）', r && r.includes('目標未設定') && !/差 ▲|差 ▼/.test(r), r);
r = await rowText(page, 'F03-G'); ok('売上 0 の店は「売上が $0」（0% にしない）', r && /今 売上が \$0/.test(r), r);
ok('PC：一覧と詳しいパネルが横に並ぶ', await page.evaluate(() => { const l = document.querySelector('.hc-list'), d = document.querySelector('.hc-det'); return l && d && getComputedStyle(d).display !== 'none' && d.getBoundingClientRect().left > l.getBoundingClientRect().right - 2; }));
await shot(page, '01-pc-cost-ja');

// Kaimuki を開いて巡回を記録（変える）。二度押しでも 1 件
await tap(page, '.hc-row[data-sid="F04-K"]'); await sleep(300);
t = await page.evaluate(() => document.querySelector('.hc-det').innerText);
ok('詳しい：Kaimuki・推移の図（目標の点線・今月と前月の同じ期間の点）', t.includes('Totoya Kaimuki') && await page.evaluate(() => !!document.querySelector('.hc-det svg .hc-tgt') && !!document.querySelector('.hc-det svg .hc-dot-now') && !!document.querySelector('.hc-det svg .hc-dot-prev')));
await tap(page, '.hc-det button', '巡回を記録'); await sleep(300);
t = await main(page);
ok('記録の画面：前回の対策の欄（この店の記録はまだない）', /前回の対策と確認の予定/.test(t));
await tap(page, '.hc-decb-change'); await sleep(200);
await fill(page, 'input[oninput*="\'summary\'"]', '基準量は変えず、盛り付け前の計量に変える');
await fill(page, 'textarea[oninput*="\'facts\'"]', '標準 80g・10 食の平均 86g');
await fill(page, 'textarea[oninput*="\'done\'"]', '計量台を盛り付け台の横に移した');
const nextDay = (() => { const d = new Date(BASE.today + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + 3); return d.toISOString().slice(0, 10); })();
await page.locator('.hc-nextf input[type=date]').first().fill(nextDay);
await fill(page, 'input[oninput*="\'next_what\'"]', 'ランチとディナーで 5 食ずつ量る');
await fill(page, 'input[oninput*="\'next_how\'"]', '平均 80g±3g');
await tap(page, 'details.hc-sec summary', 'レシピ・計測量'); await sleep(150);
await tap(page, 'details.hc-sec[open] button', '行を足す'); await sleep(200);
await page.locator('.hc-xr input[oninput*="\'dish\'"]').first().fill('Take 丼の刺身');
await page.locator('.hc-xr input[oninput*="\'std\'"]').first().fill('80g');
await page.locator('.hc-xr input[oninput*="\'measured\'"]').first().fill('86g');
await page.locator('.hc-xr select[onchange*="\'ok\'"]').first().selectOption('0');
await shot(page, '02-pc-form-ja');
const before = MR.calls.filter(c => c === 'hc_patrol_save').length;
await page.evaluate(() => { const b = document.getElementById('hc-save'); b.click(); b.click(); });
await waitFor(() => page.evaluate(() => FHC._.S().view === 'cost'));
await sleep(500);
const kRows = await MR.q(`select count(*)::int n, max(decision) d, max(next_date::text) nd, max(extra::text) x from mr_hc_patrols where store_id = 'F04-K' and not deleted`);
ok('二度押しでも記録は 1 件（変える・次の確認の日・レシピの行）', kRows[0].n === 1 && kRows[0].d === 'change' && kRows[0].nd === nextDay && /Take 丼の刺身/.test(kRows[0].x), kRows[0]);
ok('二度押しの 2 回目は送らない（送信 1 回）', MR.calls.filter(c => c === 'hc_patrol_save').length - before === 1, MR.calls.filter(c => c === 'hc_patrol_save').length - before);
r = await rowText(page, 'F04-K');
ok('一覧：Kaimuki は「変える」・まとめの 1 行・今月未巡回が消える', r && r.includes('変える') && r.includes('基準量は変えず') && !r.includes('今月未巡回'), r);
t = await page.evaluate(() => document.querySelector('.hc-det').innerText);
ok('詳しい：次の確認（日・何を・基準）・実施済み・確認した事実', t.includes('次の確認') && t.includes('ランチとディナーで 5 食ずつ量る') && t.includes('平均 80g±3g') && t.includes('計量台を盛り付け台の横に移した') && t.includes('標準 80g・10 食の平均 86g'), t.slice(0, 300));
await shot(page, '03-pc-detail-ja');

// 保存の失敗（1 回だけ 500）：入力は残り、もう一度で 1 件
await tap(page, '.hc-row[data-sid="F02"]'); await sleep(250);
await tap(page, '.hc-det button', '巡回を記録'); await sleep(250);
await tap(page, '.hc-decb-check'); await sleep(150);
await fill(page, 'input[oninput*="\'summary\'"]', '海老のまとめ買い：量は変えず在庫と売上を確かめる');
await page.locator('.hc-nextf input[type=date]').first().fill(nextDay);
await fill(page, 'input[oninput*="\'next_what\'"]', '海老の在庫と売上');
await fill(page, 'input[oninput*="\'next_how\'"]', '在庫 3 日分以内');
MR.fail.action = 'hc_patrol_save'; MR.fail.n = 1; MR.fail.status = 500;
await tap(page, '#hc-save');
await waitFor(() => page.evaluate(() => !!document.querySelector('.hc-err')));
t = await main(page);
const errTxt = await page.evaluate(() => (document.querySelector('.hc-err') || {}).innerText || '');
ok('保存の失敗：理由を出して、書いた内容は残る', errTxt.length > 0 && await page.evaluate(() => (document.querySelector('input[oninput*="\'summary\'"]') || {}).value === '海老のまとめ買い：量は変えず在庫と売上を確かめる'), errTxt);
await tap(page, '#hc-save');
const back2 = await waitFor(() => page.evaluate(() => FHC._.S().view === 'cost'));
const f02 = await q1(`select count(*)::int n, count(distinct client_id)::int c from mr_hc_patrols where store_id = 'F02'`);
ok('もう一度で保存・記録は 1 件（同じ client_id）', !!back2 && f02.n === 1 && f02.c === 1, f02);
// ToriTon は続ける（次の確認なしでよい）
await tap(page, '.hc-row[data-sid="F01"]'); await sleep(250);
await tap(page, '.hc-det button', '巡回を記録'); await sleep(250);
await tap(page, '.hc-decb-keep'); await sleep(150);
await fill(page, 'input[oninput*="\'summary\'"]', '今のやり方を続ける');
await tap(page, '#hc-save');
await waitFor(() => page.evaluate(() => FHC._.S().view === 'cost'));
// 3 つの絞り込み
const flt = async (label) => { await tap(page, '.hc-fb', label); await sleep(250); return page.evaluate(() => [...document.querySelectorAll('.hc-row[data-sid]')].map(x => x.dataset.sid)); };
const fc = await flt('変える'), fk = await flt('確認する'), fp = await flt('続ける');
ok('絞り込み：変える＝Kaimuki・確認する＝Tenkichi・続ける＝ToriTon', fc.join() === 'F04-K' && fk.join() === 'F02' && fp.join() === 'F01', { fc, fk, fp });
t = await page.evaluate(() => document.querySelector('.hc-fbar').innerText.replace(/\s+/g, ' '));
ok('件数：すべて 9・変える 1・確認する 1・続ける 1・未記録 6', /すべて 9/.test(t) && /変える 1/.test(t) && /確認する 1/.test(t) && /続ける 1/.test(t) && /未記録 6/.test(t), t);
await shot(page, '04-pc-filter-keep-ja');
await flt('すべて');
// 総合点
await page.evaluate(() => FHC.go('score')); await sleep(400);
t = await main(page);
ok('総合点：7 項目・仮・未接続（品質・ロス）は点にしない', (t.match(/[①②③④⑤⑥⑦]/g) || []).length >= 7 && /仮/.test(t) && /未接続/.test(t), t.slice(0, 200));
await shot(page, '05-pc-score-ja', true);
// 巡回記録
await tap(page, '.hc-entb', '巡回記録'); await sleep(400);
t = await main(page);
ok('巡回記録：確認すること 2 件（月をまたいで残る）と記録 3 件', /確認すること[^\n]*\n?\s*2/.test(t) && t.includes('今のやり方を続ける') && t.includes('海老のまとめ買い'), t.slice(0, 300));
await shot(page, '06-pc-patrols-ja', true);
// 自分の記録を直す（版 2）
const toriId = (await q1(`select id from mr_hc_patrols where store_id = 'F01'`)).id;
await page.evaluate(id => FHC.edit(id), toriId); await sleep(300);
await fill(page, 'input[oninput*="\'summary\'"]', '今のやり方を続ける（仕込み量は良い）');
await tap(page, '#hc-save');
await waitFor(() => page.evaluate(() => FHC._.S().view !== 'form'));
const tv = await q1(`select version, summary from mr_hc_patrols where id = $1`, [toriId]);
ok('記録を直す：同じ記録の版 2', tv.version === 2 && tv.summary === '今のやり方を続ける（仕込み量は良い）', tv);
await page.evaluate(() => FHC.hist('F04-K')); await sleep(300);
ok('履歴：Kaimuki の記録が日付の順に', (await main(page)).includes('基準量は変えず'));

// 中間レビュー › Head Chef レビュー（下書き）。その前に中間レビューで店のページを開いておく：ダッシュボードの「中間レビュー」は、
// そのページではなく Head Chef レビューを開く（Codex 2026-12-20 #295 の 5）
await page.evaluate(() => { FHC.mode(false); go('mid_review'); });
await waitFor(() => page.evaluate(() => typeof _mr !== 'undefined' && !!_mr.who), 30000);
await page.evaluate(() => mrOpenStore('F01')); await sleep(400);
const storeOpened = await page.evaluate(() => !!(_mr.view && _mr.view.id === 'F01'));
await page.evaluate(() => go('hc_dash')); await sleep(300);
await page.evaluate(() => FHC.go('cost')); await sleep(200);
await tap(page, '.hc-entb', '中間レビュー');
await waitFor(() => page.evaluate(() => !!document.querySelector('textarea[oninput*="edV(\'summary\'"]')), 40000);
ok('中間レビュー：「店舗別レビュー｜Head Chefレビュー」の切り替え・Head Chef の下書き', await page.evaluate(() => curPage === 'mid_review' && document.querySelectorAll('.hc-togb').length === 2 && !!document.querySelector('textarea[oninput*="edV(\'summary\'"]')));
ok('中間レビューで店のページを開いたあとでも、ダッシュボードの「中間レビュー」は Head Chef レビューへ', storeOpened && await page.evaluate(() => !_mr.view && FHC.isMode()));
t = await main(page);
ok('自動の数字（全社・総合点・店ごと）が出る・店を選ぶ欄は無い', t.includes(expCo.toFixed(1) + '%') && /総合点/.test(t) && t.includes('Totoya Kaimuki') && !/店を選ぶ/.test(t));
await fill(page, 'textarea[oninput*="edV(\'summary\'"]', 'Kaimuki は計量の順を変えた。Tenkichi は海老の在庫を確かめる。');
await page.locator('input[name=hc-consult]').nth(1).evaluate(el => el.click());
await waitFor(() => page.evaluate(() => /下書きを保存しました/.test((document.getElementById('hc-ed-st') || {}).textContent || '')), 15000);
const d1 = await q1(`select status, body->>'summary' s, body->>'consult' c, version from mr_hc_reviews`);
ok('下書きをサーバーに保存（下書き・手書きの所見）', d1 && d1.status === 'draft' && /計量の順/.test(d1.s) && d1.c === 'none', d1);
// 書いた直後（自動保存の 1.2 秒より前）に、中間レビューの「対象月」を前の月へ：この月の下書きに保存し終えてから移る
await page.locator('textarea[oninput*="edV(\'summary\'"]').first().evaluate((el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }, 'Kaimuki は計量の順を変えた。Tenkichi は海老の在庫を確かめる。（追記）');
await page.selectOption('.mr-envbar select', HC.prevYm);
await waitFor(() => page.evaluate(ym => _mr.ym === ym, HC.prevYm), 15000);
const dm = await MR.q(`select ym, body->>'summary' s from mr_hc_reviews order by ym`);
ok('書いた直後に月を切り替えても、その月の下書きに保存してから移る（前の月には書かない）', dm.length === 1 && dm[0].ym === HC.ym && /（追記）/.test(dm[0].s), dm);
await page.selectOption('.mr-envbar select', HC.ym);
await waitFor(() => page.evaluate(() => /（追記）/.test((document.querySelector('textarea[oninput*="edV(\'summary\'"]') || {}).value || '')), 30000);
ok('月を戻すと、保存した下書き', await page.evaluate(() => /（追記）/.test((document.querySelector('textarea[oninput*="edV(\'summary\'"]') || {}).value || '')));
await shot(page, '07-pc-review-draft-ja', true);

// ================= 2) 同じ Head Chef の別の端末（スマホ 390）
let sp = await device('chef-sp', { width: 390, height: 844 });
await login(sp.page, 'OFFICE', L.chef);
await sp.page.evaluate(() => { go('mid_review'); });
await waitFor(() => sp.page.evaluate(() => !!document.querySelector('.hc-togb')), 30000);
await tap(sp.page, '.hc-togb', 'Head Chef');
await waitFor(() => sp.page.evaluate(() => !!document.querySelector('textarea[oninput*="edV(\'summary\'"]')), 40000);
ok('別の端末：下書きがサーバーから戻る', await sp.page.evaluate(() => /計量の順/.test((document.querySelector('textarea[oninput*="edV(\'summary\'"]') || {}).value || '')));
ok('スマホ：レビューが横にはみ出さない', (await overflowX(sp.page)) <= 390, await overflowX(sp.page));
await shot(sp.page, '08-sp-review-ja', true);
const nsp = await openDash(sp.page);
ok('スマホ：カードの一覧（詳しいは隠れている）', nsp === 9 && await sp.page.evaluate(() => getComputedStyle(document.querySelector('.hc-det')).display === 'none'));
ok('スマホ：横にはみ出さない（一覧）', (await overflowX(sp.page)) <= 390, await overflowX(sp.page));
await shot(sp.page, '09-sp-cost-ja');
// 月・絞り込み・スクロールの位置を保って戻る
const prevYm = HC.prevYm;
await sp.page.selectOption('.hc-head select.hc-sel', prevYm);
await waitFor(() => sp.page.evaluate(ym => !!(FHC._.S().data && FHC._.S().data.ym === ym) && document.querySelectorAll('.hc-row[data-sid]').length > 0, prevYm), 30000);
ok('月を変えると、その月の集合を読み込む（前の月の数字・件数をその月の記録から）', await sp.page.evaluate(ym => FHC._.S().data.ym === ym && FHC._.S().loadYm === ym, prevYm));
await sleep(300);
await sp.page.evaluate(() => { const rows = document.querySelectorAll('.hc-row[data-sid]'); rows[rows.length - 1].scrollIntoView({ block: 'center' }); }); await sleep(300);
const y0 = await sp.page.evaluate(() => window.scrollY);
const lastSid = await sp.page.evaluate(() => { const rows = document.querySelectorAll('.hc-row[data-sid]'); return rows[rows.length - 1].dataset.sid; });
await tap(sp.page, '.hc-row[data-sid="' + lastSid + '"]'); await sleep(500);
ok('スマホ：店を押すと詳しい（一覧は隠れる）', await sp.page.evaluate(() => document.querySelector('.hc-cols').dataset.det === '1' && getComputedStyle(document.querySelector('.hc-list')).display === 'none'));
ok('スマホ：詳しいも横にはみ出さない', (await overflowX(sp.page)) <= 390, await overflowX(sp.page));
await shot(sp.page, '10-sp-detail-ja', true);
await tap(sp.page, '.hc-det .hc-back'); await sleep(600);
const y1 = await sp.page.evaluate(() => window.scrollY);
ok('スマホ：戻ると月・スクロールの位置がそのまま', (await sp.page.inputValue('.hc-head select.hc-sel')) === prevYm && Math.abs(y1 - y0) < 60, { y0, y1 });
await sp.page.selectOption('.hc-head select.hc-sel', HC.ym);
await waitFor(() => sp.page.evaluate(ym => !!(FHC._.S().data && FHC._.S().data.ym === ym) && document.querySelectorAll('.hc-row[data-sid]').length > 0, HC.ym), 30000);
// 続きの確認（継続・次の日）を Tenkichi に
await tap(sp.page, '.hc-row[data-sid="F02"]'); await sleep(300);
await tap(sp.page, '.hc-det button', '巡回を記録'); await sleep(300);
await tap(sp.page, '.hc-fol input[type=checkbox]'); await sleep(250);
await sp.page.locator('.hc-fol textarea').first().fill('海老の在庫 4 日分。売上は先週と同じ');
const nextDay2 = (() => { const d = new Date(BASE.today + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + 6); return d.toISOString().slice(0, 10); })();
await sp.page.locator('.hc-fol input[type=date]').first().fill(nextDay2);
await tap(sp.page, '.hc-decb-check'); await sleep(200);
await fill(sp.page, 'input[oninput*="\'summary\'"]', '海老の発注を 1 回分減らして様子を見る');
await sp.page.locator('.hc-nextf input[type=date]').first().fill(nextDay2);
await fill(sp.page, 'input[oninput*="\'next_what\'"]', '海老の在庫');
await fill(sp.page, 'input[oninput*="\'next_how\'"]', '在庫 3 日分以内');
ok('スマホ：記録の画面が横にはみ出さない', (await overflowX(sp.page)) <= 390, await overflowX(sp.page));
await shot(sp.page, '11-sp-form-ja', true);
await tap(sp.page, '#hc-save');
ok('スマホ：保存して店の詳しいに戻る', !!(await waitFor(() => sp.page.evaluate(() => FHC._.S().view === 'cost'))), await sp.page.evaluate(() => FHC._.S().form && FHC._.S().form.miss));
const fol = await q1(`select follow::text f from mr_hc_patrols where store_id = 'F02' order by created_at desc limit 1`);
ok('続きの確認：結果・継続・次の日を記録（前の記録とつながる）', /continue/.test(fol.f) && fol.f.includes(nextDay2) && /4 日分/.test(fol.f), fol.f);
// 英語
await sp.page.evaluate(() => { setLang('en'); renderPage('hc_dash'); }); await sleep(500);
t = await main(sp.page);
ok('英語：見出し・タイル・判断の言葉', /Food cost control/.test(t) && /Company food cost/.test(t) && /Gap to target/.test(t) && /Change/.test(t) && /Check/.test(t) && /Keep/.test(t), t.slice(0, 200));
ok('英語：横にはみ出さない', (await overflowX(sp.page)) <= 390, await overflowX(sp.page));
await shot(sp.page, '12-sp-cost-en');
await tap(sp.page, '.hc-row[data-sid="F04-K"]'); await sleep(400);
ok('英語：詳しい（次の確認）', /Next check/.test(await main(sp.page)));
await shot(sp.page, '13-sp-detail-en', true);
await sp.page.evaluate(() => setLang('ja'));
await sp.ctx.close();

// ================= 3) 提出 → あとで直す → 前の版が残る → 出し直す（PC）
await page.evaluate(() => { FHC.rvReload(); mrRerender(); });
await waitFor(() => page.evaluate(() => !!document.getElementById('hc-submit')), 30000);
// スマホで巡回を記録したあとなので、この PC が読み込んだ巡回の記録は古い：提出しない・最新を読み込み直す（下書きは残る）
await tap(page, '#hc-submit');
await waitFor(() => page.evaluate(() => /巡回の記録か配点の設定が、数字を読み込んだあとに変わりました/.test(document.getElementById('main-content').innerText)), 30000);
ok('古い巡回の記録で作った数字は提出しない（stale_data）・読み込み直す・下書きは残る', (await q1(`select count(*)::int n from mr_hc_submissions`)).n === 0
  && await page.evaluate(() => /（追記）/.test((document.querySelector('textarea[oninput*="edV(\'summary\'"]') || {}).value || '')));
await waitFor(() => page.evaluate(() => !!document.getElementById('hc-submit') && !!FHC._.S().data), 30000);
await tap(page, '#hc-submit');
await waitFor(async () => (await q1(`select count(*)::int n from mr_hc_submissions`)).n === 1, 20000);
const s1 = await q1(`select no, snapshot->'counts' c, jsonb_array_length(snapshot->'records') rec, body->>'summary' s from mr_hc_submissions order by no`);
ok('提出：第 1 版（数字・判断・記録を固定）', s1 && s1.no === 1 && s1.c.change === 1 && s1.c.check === 1 && s1.c.keep === 1 && s1.rec >= 4, s1);
await waitFor(() => page.evaluate(() => !!document.getElementById('hc-submit')), 30000);
await tap(page, '#hc-submit'); await sleep(1500);
ok('変えずに押し直しても新しい版は作らない', (await q1(`select count(*)::int n from mr_hc_submissions`)).n === 1);
await waitFor(() => page.evaluate(() => !!document.querySelector('textarea[oninput*="edV(\'summary\'"]')), 30000);
await fill(page, 'textarea[oninput*="edV(\'summary\'"]', 'Kaimuki は計量の順を変えた。Tenkichi は海老の在庫を確かめる。ToriTon は今のまま。');
await waitFor(() => page.evaluate(() => /下書きを保存しました/.test((document.getElementById('hc-ed-st') || {}).textContent || '')), 15000);
await tap(page, '#hc-submit');
await waitFor(async () => (await q1(`select count(*)::int n from mr_hc_submissions`)).n === 2, 20000);
const subs = await MR.q(`select no, body->>'summary' s from mr_hc_submissions order by no`);
ok('出し直し：第 2 版・第 1 版はそのまま残る', subs.length === 2 && !subs[0].s.includes('ToriTon') && subs[1].s.includes('ToriTon'), subs);
// 第 1 版の数字は、スマホの記録（Tenkichi の続き）を読み込み直したあとの記録で作った（古い集計と新しい記録を混ぜない）
const sv = await q1(`select snapshot->'counts' c, (select count(*)::int from jsonb_array_elements(snapshot->'records')) rec from mr_hc_submissions where no = 1`);
const live = await q1(`select count(*)::int n from mr_hc_patrols where not deleted and to_char(day, 'YYYY-MM') = $1`, [HC.ym]);
ok('提出版の記録の数＝その月の巡回の記録の数（画面の数字も同じ記録から）', sv.rec === live.n && sv.c.check >= 1, { sv, live });
await waitFor(() => page.evaluate(() => [...document.querySelectorAll('.hc-verbar option')].length >= 3), 20000);
await page.selectOption('.hc-verbar select', '1'); await sleep(500);
t = await main(page);
ok('前の版（第 1 版）を開くと、そのときの所見', t.includes('計量の順を変えた') && !t.includes('ToriTon は今のまま'));
await shot(page, '14-pc-review-v1-ja', true);
// 英語：提出版の記録の判断・点の根拠（日本語の画面で出した版でも、見る人の言語で）（Codex 2026-12-20 #295 の 5）
await page.evaluate(() => { setLang('en'); FHC._.S().rv.open = { 'F04-K': true }; mrRerender(); }); await sleep(500);
t = await main(page);
ok('英語：提出版の記録の判断は Change（変える ではない）・点の根拠も英語', /Change: /.test(t) && !/変える：/.test(t) && /Only some stores are counted|Company /.test(t) && !/一部の店しか集計できていない|全社の目標との差/.test(t), t.slice(0, 400));
await shot(page, '14b-pc-review-v1-en', true);
await page.evaluate(() => { setLang('ja'); mrRerender(); }); await sleep(300);

// ================= 4) GM（PC）：同じ画面で見る・前の計画は読むだけ・確認完了・店舗別レビュー
let gm = await device('gm-pc');
await login(gm.page, 'OFFICE', L.gm);
await openDash(gm.page);
r = await rowText(gm.page, 'F04-K');
ok('GM：同じ画面で Head Chef の判断と次の確認が見える', r && r.includes('変える') && r.includes('基準量は変えず'), r);
ok('GM：巡回の記録はできない（ボタンが無い）', await gm.page.evaluate(() => document.querySelectorAll('[onclick*="FHC.newPatrol"]').length === 0));
const denyGm = await gm.page.evaluate(() => mrAPI({ action: 'hc_patrol_save', patrol: { client_id: crypto.randomUUID(), store_id: 'F01', day: bizToday(), decision: 'keep', summary: 'x' } }).then(() => 'ok', e => (e && (e.code || e.message)) || 'err'));
ok('GM：サーバーも巡回の記録を断る', denyGm !== 'ok', denyGm);
await tap(gm.page, '.hc-topr button', '過去の月間行動計画'); await sleep(500);
await tap(gm.page, '.hc-fbar .hc-fb', '2026年8月'); await sleep(400);   // 新しい月から開く・8 月の計画を選ぶ
t = await main(gm.page);
ok('前の月間行動計画（2026-08・ロック）を読むだけで見られる', /2026年8月/.test(t) && /盛り付けの前に量る/.test(t) && /置き換わりました/.test(t), t.slice(0, 300));
await shot(gm.page, '15-pc-archive-ja', true);
const old = await gm.page.evaluate(() => { const before = JSON.stringify(ccAllPlans()); const r1 = ccSavePlan('2026-08', { status: '下書き' }); return { r1, same: JSON.stringify(ccAllPlans()) === before }; });
ok('前の計画の書き込み（提出・承認・新しい計画）は止めた', old.r1 === false && old.same, old);
await gm.page.evaluate(() => FHC.go('score')); await sleep(300);
await gm.page.evaluate(() => FHC.setOpen()); await sleep(300);
t = await main(gm.page);
ok('GM：配点の設定（7 項目・合計 100・試しの値で計算）', /合計 100/.test(t) && (t.match(/[①②③④⑤⑥⑦]/g) || []).length >= 7, t.slice(0, 200));
await shot(gm.page, '16-pc-score-settings-ja', true);
await gm.page.evaluate(() => FHC.setClose());
await gm.page.evaluate(() => { FHC.mode(true); go('mid_review'); });
await waitFor(() => gm.page.evaluate(() => !!document.querySelector('.hc-row2, .hc-verbar')), 40000);
if (await gm.page.evaluate(() => !!document.querySelector('.hc-row2'))) { await tap(gm.page, '.hc-row2'); }
await waitFor(() => gm.page.evaluate(() => !!document.querySelector('.hc-verbar')), 30000);
t = await main(gm.page);
ok('GM：提出した版（第 2 版）を見る・本文は書き換えられない', /第2版/.test(t) && t.includes('ToriTon は今のまま') && await gm.page.evaluate(() => !document.querySelector('textarea[oninput*="edV(\'summary\'"]')));
await gm.page.evaluate(() => FHC.repOpen('company')); await sleep(300);
await gm.page.locator('.hc-comp textarea').first().fill('Kaimuki の計量は来週の会議で結果を聞きます');
await tap(gm.page, '.hc-comp button', '送る');
await waitFor(async () => (await q1(`select count(*)::int n from mr_hc_replies`)).n === 1, 15000);
const rep1 = await q1(`select target, kind, sub_no from mr_hc_replies`);
ok('GM：項目ごとに返信（全社の数字へ・表示している第 2 版に）', rep1.target === 'company' && rep1.sub_no === 2, rep1);
// 第 1 版を表示すると、確認完了のボタンは出ない（最新の版を出しているときだけ）
await gm.page.selectOption('.hc-verbar select', '1'); await sleep(400);
ok('GM：第 1 版を表示しているあいだは確認完了のボタンが無い', await gm.page.evaluate(() => !document.querySelector('[onclick="FHC.rvConfirm()"]')) && /最新の第2版を表示しているときだけ/.test(await main(gm.page)));
await gm.page.selectOption('.hc-verbar select', '2'); await sleep(400);
await tap(gm.page, 'button', '確認完了（第2版）');
await waitFor(async () => (await q1(`select status from mr_hc_reviews`)).status === 'confirmed', 15000);
ok('GM：確認完了（第 2 版）', (await q1(`select status, confirmed_no from mr_hc_reviews where ym = $1`, [HC.ym])).confirmed_no === 2);
await shot(gm.page, '17-pc-review-gm-ja', true);
await tap(gm.page, '.hc-togb', '店舗別レビュー'); await sleep(1500);
t = await main(gm.page);
ok('店舗別レビュー：今までどおり店の一覧が出る', t.includes('Tenkichi') && t.includes('ToriTon') && await gm.page.evaluate(() => FHC.isMode() === false));
await shot(gm.page, '18-pc-store-review-ja');
await gm.ctx.close();

// ================= 5) AM（PC）：見る・返信はできる・本文は書けない
let am = await device('am-pc');
await login(am.page, 'OFFICE', L.am);
// PC のナビは開いている大タブの中タブだけを描く：AM の大タブの中に入っていて開けることを、ナビの決まり（groupsForRole・navChildAllowed）で見る
ok('AM：ナビに Head Chef Dashboard（予実の中）', await am.page.evaluate(() => groupsForRole().some(g => (g.children || []).includes('hc_dash')) && navChildAllowed('hc_dash')));
await openDash(am.page);
ok('AM：同じ数字と判断を見る・巡回は記録できない・前の計画の入口は無い', (await rowText(am.page, 'F04-K') || '').includes('変える') && await am.page.evaluate(() => document.querySelectorAll('[onclick*="FHC.newPatrol"]').length === 0 && !/過去の月間行動計画/.test(document.getElementById('main-content').innerText)));
const denyAm = await am.page.evaluate(() => mrAPI({ action: 'hc_settings_save', key: 'score', value: {}, expect_version: 0 }).then(() => 'ok', e => (e && (e.code || e.message)) || 'err'));
ok('AM：配点の設定はサーバーが断る', denyAm !== 'ok', denyAm);
await am.ctx.close();

// ================= 6) 店長（G4）：入口が無い・サーバーも断る
let g4 = await device('g4', { width: 390, height: 844 });
await login(g4.page, L.g4Store, L.g4);
ok('店長：ナビに Head Chef Dashboard が無い', await g4.page.evaluate(() => !document.querySelector('[onclick*="hc_dash"]') && !(groupsForRole().some(g => (g.children || []).includes('hc_dash')) && navChildAllowed('hc_dash'))));
const denyG4 = await g4.page.evaluate(() => (typeof mrAPI === 'function' ? mrAPI({ action: 'hc_data' }).then(() => 'ok', e => (e && (e.code || e.message)) || 'err') : 'no-api'));
ok('店長：サーバーも断る（hc_data）', denyG4 !== 'ok', denyG4);
await g4.ctx.close();

// ================= 7) Head Chef がログインし直す（同じ PC）。巡回の記録の書きかけがあると、ログアウトの前に聞く（Codex 2026-12-20 #295 の 5）
await page.evaluate(() => go('hc_dash')); await sleep(300);
await page.evaluate(() => FHC.newPatrol('F03')); await sleep(300);
await fill(page, 'input[oninput*="\'summary\'"]', 'ログアウトの前の書きかけ');
const asked = []; page.on('dialog', d => asked.push(d.message()));
ok('巡回の記録の書きかけは「保存していない入力」', await page.evaluate(() => FHC.unsaved()));
await page.evaluate(() => { try { doLogout(); } catch (e) { location.reload(); } }); await sleep(1500);
ok('ログアウトの前に聞く（Head Chef の書きかけ）', asked.some(m => /Head Chef に保存されていない入力/.test(m)), asked);
ok('ログアウトで Head Chef の画面の状態を捨てる', await page.evaluate(() => !FHC.unsaved() && !FHC._.S().form && !FHC._.S().data));
await page.goto(APP);
await page.waitForFunction(() => document.querySelectorAll('#login-store-grid .store-btn').length > 2, null, { timeout: 120000 });
await login(page, 'OFFICE', L.chef);
await openDash(page);
r = await rowText(page, 'F04-K');
ok('ログインし直す：記録はサーバーから戻る（端末に頼らない）', r && r.includes('変える') && r.includes('基準量は変えず'), r);
ok('前の月間行動計画の入口（Head Chef は前と同じく見られる）', /過去の月間行動計画/.test(await main(page)));
await ctx.close();

ok('画面のエラー（pageerror）なし', allErrors.length === 0, allErrors.slice(0, 5));
const pass = results.filter(x => x.ok).length;
console.log(`\n${pass}/${results.length}`);
if (OUT) fs.writeFileSync(OUT, JSON.stringify({ pass, total: results.length, results, errors: allErrors }, null, 1));
process.exit(pass === results.length ? 0 : 1);
