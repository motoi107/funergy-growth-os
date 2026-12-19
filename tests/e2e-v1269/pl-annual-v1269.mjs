// v1269（UI案117・Moto さん 12/16 の答え）：年間業績推移（PL）を本物のブラウザ（Chromium）のふつうの操作で確かめる。
// 本物の関数 secure-state（SS_REAL=1）と本物の SQL（PL_DB=1：20270103090000_pl_vault ＋直し 20270104090000_pl_vault_fixes を PGlite に）。合成データだけ（本番にはつながない・金額は架空）。
//   node tests/perf/gen-data.mjs /tmp/v1269/e2e/base.json 2026-12-16
//   node tests/e2e-v1246/data-v1246.mjs /tmp/v1269/e2e/base.json /tmp/v1269/e2e/data.json
//   DATA_FILE=/tmp/v1269/e2e/data.json VENDOR_DIR=/tmp/e2e/vendor/node_modules CERT_DIR=/tmp/e2e/cert SS_REAL=1 PL_DB=1 node tests/perf/server.mjs &
//   SHOTS=/tmp/v1269/shots node tests/e2e-v1269/pl-annual-v1269.mjs /tmp/v1269/e2e-result.json
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../runtime/', import.meta.url));
const XLSX = require('xlsx');
const { chromium } = await import('/opt/npm-tools/node_modules/playwright/index.mjs');
for (const k of Object.keys(process.env)) if (/proxy/i.test(k)) delete process.env[k];
const APP = process.env.APP || 'http://localhost:8080/';
const BASE = APP.replace(/\/$/, '');
const OUT = process.argv[2] || '';
const SHOTS = process.env.SHOTS || '';
const TMP = '/tmp/v1269/files'; fs.mkdirSync(TMP, { recursive: true });
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const ARGS = ['--host-resolver-rules=MAP tgbhgxzehzeouopklhje.supabase.co 127.0.0.1, MAP cdn.jsdelivr.net 127.0.0.1, MAP api.open-meteo.com 127.0.0.1, MAP archive-api.open-meteo.com 127.0.0.1', '--ignore-certificate-errors'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [], allErrors = [];
const ok = (name, cond, info) => { results.push({ name, ok: !!cond, info: info === undefined ? null : info }); console.log((cond ? 'OK  ' : 'NG  ') + name + (info !== undefined ? '  ' + JSON.stringify(info).slice(0, 400) : '')); };
const GM = { loc: 'OFFICE', name: 'Yui Yano', emp: 'e2', role: 'gm' }, CEO = { loc: 'OFFICE', name: 'Wes Endo', emp: 'e1', role: 'ceo' }, AM = { loc: 'OFFICE', name: 'Emi Wada', emp: 'e3', role: 'am' };
await fetch(BASE + '/__reset').catch(() => {});

// ---- 合成の計画書（KGI のシート＋各店のシート）。金額は架空
const MJ = ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'];
const PLAN = {
  F01: ['とりとん', 'Tori Ton', 100000.5, 0.26, 0.305], F02: ['てんきち', 'Tenkichi', 120000, 0.28, 0.265], 'F03+F03-G': ['Waikiki', 'Waikiki', 90000, 0.33, 0.27],
  F05: ['まるじゅう Marujuu', 'Marujuu', 80000.25, 0.25, 0.32] };
const kgiOf = k => MJ.map((_, i) => Math.round((PLAN[k][2] + i * 1000) * 100) / 100);
function planFile(path) {
  const k = [[], [], [], [], ['', '', '', '', '', 9999999], [], [], ['数字は全て税抜き']];
  for (const key of Object.keys(PLAN)) { const v = kgiOf(key); k.push([PLAN[key][0], null, ...MJ, '合計']); k.push(['売上目標', null, ...v, v.reduce((a, b) => a + b, 0)]); k.push(['結果', null, ...v.map(x => x * 0.9)]); }
  const tot = MJ.map((_, i) => Object.keys(PLAN).reduce((a, key) => a + kgiOf(key)[i], 0));
  k.push(['総合計', '(目標売上）', ...tot, tot.reduce((a, b) => a + b, 0)]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(k), '2026数値及びKGI（結果）');
  for (const key of Object.keys(PLAN)) {
    const [, sheet, , fc, lab] = PLAN[key], v = kgiOf(key);
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([[], [], [], [], [], [], [], [sheet], ['前年度売上'], ['売上目標 Daily (Dinner)', null, ...v.map(x => x * 0.8)], ['売上目標 Monthly（Total)', null, ...v], ['結果', null, ...v.map(x => x * 0.9)],
      ['食材原価目標 ⇒', null, ...MJ.map(() => fc)], ['食材原価結果', null, ...MJ.map(() => 0.3)], ['人件費率目標 ⇒', null, ...MJ.map(() => (key === 'F02' ? (lab * 100).toFixed(1) + '％' : lab))], ['人件費結果 ⇒', null, ...MJ.map(() => 0.3)]]), sheet);
  }
  XLSX.writeFile(wb, path);
}
// ---- 合成の PL ブック（店のシート × 1〜11 月・CURRENT と % of Income）。Waikiki は 10 月が空（計上なし）。ファイル名の「暫定」で 11 月だけ暫定
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov'].map(m => m + ' 2026');
const r2 = v => Math.round(v * 100) / 100;
function storeRows(seed, emptyCols = []) {
  const f = (b, i) => (emptyCols.includes(i) ? null : r2(b * seed + i * 101.37));
  const m = b => MONTHS.map((_, i) => f(b, i));
  const inc = [['40100 Sales - Food', m(80000)], ['40300 Sales - Liquor', m(4100)]], cogs = [['50100 COGS - Food', m(24000)]], pay = [['60300 Salaries - Employees', m(26000)]],
    opex = [['70100 Rent - Store', m(9000)], ['70200 Utilities - Electricity', m(2300)]], oexp = [['85000 Depreciation Expense', m(2000)], ['Head Office Expenses', m(7000)]];
  const tot = rows => MONTHS.map((_, i) => (rows.every(r => r[1][i] == null) ? null : r2(rows.reduce((a, r) => a + (r[1][i] || 0), 0))));
  const T = (a, b, s = 1) => a.map((v, i) => (v == null && b[i] == null ? null : r2((v || 0) + s * (b[i] || 0))));
  const I = tot(inc), C = tot(cogs), P = tot(pay), O = tot(opex), E = T(P, O), GP = T(I, C, -1), NOI = T(GP, E, -1), OE = tot(oexp), NO = OE.map(v => (v == null ? null : -v)), NI = T(NOI, NO);
  const R = [['Income'], ...inc, ['Total for Income', I], ['Cost of Goods Sold'], ...cogs, ['Total for Cost of Goods Sold', C], ['Gross Profit', GP], ['Expenses'], ['60000 1.Payroll expenses'], ...pay, ['Total for 60000 1.Payroll expenses', P],
    ['70000 2. Operating Expenses'], ...opex, ['Total for 70000 2. Operating Expenses', O], ['Total for Expenses', E], ['Net Operating Income', NOI], ['Other Expenses'], ...oexp, ['Total for Other Expenses', OE], ['Net Other Income', NO], ['Net Income', NI]];
  return { R, I, NOI, NI, OE };
}
function sheetOf(R) {
  const aoa = [['Store - PL - Year to Last Month'], ['Funergy Group Inc.'], ['January-November, 2026'], []], head = [''], sub = [''];
  MONTHS.forEach(m => { head.push(m, ''); sub.push('CURRENT', '% of Income'); }); head.push('Total', ''); sub.push('Jan 1 - Nov 30 2026', '% of Income');
  aoa.push(head, sub);
  for (const r of R) { const line = [r[0]]; if (r[1]) { r[1].forEach(v => line.push(v == null ? '' : v, '')); line.push(r2(r[1].reduce((a, v) => a + (v || 0), 0)), ''); } aoa.push(line); }
  return XLSX.utils.aoa_to_sheet(aoa);
}
const BOOK = { 'Tori Ton': storeRows(1), 'Tenkichi': storeRows(1.3), 'Waikiki': storeRows(0.7, [9]), 'Marujuu': storeRows(0.9) };
function plFile(path) { const wb = XLSX.utils.book_new(); for (const [n, s] of Object.entries(BOOK)) XLSX.utils.book_append_sheet(wb, sheetOf(s.R), n); XLSX.writeFile(wb, path); }
const PLAN_X = TMP + '/2026_plan_KGI.xlsx', PL_X = TMP + '/Funergy_PL_Nov26_暫定_Manager.xlsx';
planFile(PLAN_X); plFile(PL_X);
// 日本語のファイル名はパスで渡すと選ばれないので、中身と名前で渡す（「暫定」の判定はファイル名）
const PL_FILE = { name: 'Funergy_PL_Nov26_暫定_Manager.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: fs.readFileSync(PL_X) };
// 期待（セント）：1〜11 月の売上・NOI・純利益、Waikiki 10 月は計上なし
const cents = v => Math.round((v || 0) * 100);
const EXP = { sales: 0, noi: 0, ni: 0, hq: 0, rows: 0, zero: 1 };
for (const s of Object.values(BOOK)) s.I.forEach((v, i) => { if (v == null) return; EXP.rows++; EXP.sales += cents(v); EXP.noi += cents(s.NOI[i]); EXP.ni += cents(s.NI[i]); });
for (const s of Object.values(BOOK)) s.R.filter(r => r[0] === 'Head Office Expenses')[0][1].forEach(v => { EXP.hq += cents(v); });

let devN = 0;
async function device(tag, vp, mobile) {
  const dir = '/tmp/v1269/profile-' + tag + '-' + (++devN); fs.rmSync(dir, { recursive: true, force: true });
  const opt = { headless: true, args: ARGS, ignoreHTTPSErrors: true, viewport: vp || { width: 1366, height: 900 }, locale: 'ja-JP', timezoneId: 'Pacific/Honolulu' };
  if (mobile) Object.assign(opt, { isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const ctx = await chromium.launchPersistentContext(dir, opt);
  const page = ctx.pages()[0] || await ctx.newPage();
  const errors = [], dialogs = [];
  page.on('pageerror', e => { errors.push(String(e.message || e).slice(0, 300)); allErrors.push(tag + ': ' + String(e.message || e).slice(0, 300)); });
  page.on('dialog', d => { dialogs.push(d.message()); d.accept().catch(() => {}); });
  await page.goto(APP);
  await page.waitForFunction(() => document.querySelectorAll('#login-store-grid .store-btn').length > 2, null, { timeout: 120000 });
  return { ctx, page, errors, dialogs };
}
async function login(page, who) {
  await page.evaluate(s => loginPickLocation(s), who.loc);
  await page.locator('#login-name-grid .store-btn', { hasText: who.name }).first().click();
  const mail = await page.evaluate(() => { const m = document.getElementById('login-step-mail'); return !!(m && m.style.display !== 'none'); }).catch(() => false);
  if (mail) await page.click('#ml-pin');
  await page.fill('#login-pin-input', '1234'); await page.click('#login-pin-btn');
  await page.waitForFunction(() => { const a = document.getElementById('app-shell'); return a && getComputedStyle(a).display !== 'none' && document.getElementById('main-content').children.length > 0; }, null, { timeout: 120000 });
  await page.waitForFunction(() => window._heavyPending === false && !window._uxOpsBusy, null, { timeout: 120000, polling: 100 });
  await sleep(1200);
}
// メールのログインは模擬サーバーに無いので、セキュアページの入口だけ試しの印（関数への問い合わせは PIN の印で本物の関数が人を決める）
async function openSecure(page, who) {
  await page.evaluate(w => { window._authSession = { access_token: 'tok-' + w.emp, refresh_token: '', email: w.role + '@example.test', role: w.role, emp_id: w.emp }; return showManagerSecure(); }, who);
  await page.waitForSelector('#mgr-secure-body .seg-tabs', { timeout: 60000 });
  await page.locator('#mgr-secure-body .seg-tab', { hasText: '年間業績推移（PL）' }).first().click();
  await page.waitForFunction(() => typeof _plaSrv !== 'undefined' && _plaSrv.st !== 'loading' && _plaSrv.st !== 'idle', null, { timeout: 60000, polling: 200 });
  await sleep(600);
}
const SUB = { '推移': 'trend', 'PL表': 'table', '予算と目標': 'budget', '取込': 'import' };
async function sub(page, label) { await page.locator(`#mgr-secure-body .seg-tab[onclick="plaSub('${SUB[label]}')"]`).first().click(); await sleep(700); }
// セキュアページは画面の上に重なる箱（position:fixed・中でスクロール）。全体を撮るときだけ箱をふつうの流れにして、後ろの画面を隠す
async function shot(page, name, full) {
  if (!SHOTS) return;
  if (full) await page.evaluate(() => { const s = document.getElementById('manager-secure-screen'); if (!s || getComputedStyle(s).display === 'none') return;
    window.__shotCss = s.getAttribute('style'); s.style.position = 'absolute'; s.style.bottom = 'auto'; s.style.overflow = 'visible';
    const a = document.getElementById('app-shell'); if (a) { window.__shotApp = a.style.display; a.style.display = 'none'; } });
  await sleep(300);
  await page.screenshot({ path: SHOTS + '/' + name + '.png', fullPage: !!full }).catch(() => {});
  if (full) await page.evaluate(() => { const s = document.getElementById('manager-secure-screen'); if (s && window.__shotCss != null) s.setAttribute('style', window.__shotCss);
    const a = document.getElementById('app-shell'); if (a && window.__shotApp != null) a.style.display = window.__shotApp; window.__shotCss = null; window.__shotApp = null; });
}
const srvYear = page => page.evaluate(async () => { const r = await ssCall({ action: 'pl_year', year: 2026 }); return r && r.ok ? r.j : r; });
const sums = Y => { const o = { rows: 0, zero: 0, prov: 0, sales: 0, noi: 0, ni: 0, hq: 0 }; for (const m of Y.months || []) { o.rows++; if (m.rec.zero) o.zero++; if (m.prov) o.prov++; o.sales += cents(m.rec.c.sales); o.noi += cents(m.rec.c.netop); o.ni += cents(m.rec.c.netinc);
  for (const l of m.rec.ln || []) if (l[0] === 'oexp' && /Head Office Expenses/.test(l[2])) o.hq += cents(l[4]); } return o; };
async function plPreview(page) {
  try { await page.waitForSelector('.modal #pl-preview button.btn-primary', { timeout: 30000 }); }
  catch (e) { await shot(page, 'zz_pl_preview_fail'); const m = await page.evaluate(() => ({ n: document.querySelectorAll('#pl-file').length, files: [...document.querySelectorAll('#pl-file')].map(x => x.files.length + ':' + (x.closest('.modal') ? 'modal' : 'page') + ':' + x.offsetParent), prev: document.querySelectorAll('#pl-preview').length, modal: !!document.querySelector('.modal'), title: (document.querySelector('.modal-title') || {}).innerText, file: !!document.getElementById('pl-file') })); console.log('modal', JSON.stringify(m)); throw new Error('PL preview: ' + (await page.evaluate(() => (document.getElementById('pl-preview') || {}).innerText || 'none')).slice(0, 800)); }
}
const bodyText = page => page.evaluate(() => document.getElementById('mgr-secure-body').innerText);
const kpis = page => page.evaluate(() => { const M = plaModel(_plaYear || 2026); return JSON.parse(JSON.stringify(plaKpis(M, M.rows))); });

// ================================================================ 1. GM（PC）：空の年 → 計画書 → PL ブック → 取り込み直し → 確定
const A = await device('gm-pc');
await login(A.page, GM);
await openSecure(A.page, GM);
const tabs = await A.page.evaluate(() => [...document.querySelectorAll('#mgr-secure-body > .seg-tabs:first-child .seg-tab')].map(x => x.innerText.trim()).join('|'));
ok('GM: the secure page has 3 tabs (成長カルテ・年間業績推移（PL）・業務Bot), no PL分析／本部予算 tab', tabs === '成長カルテ|年間業績推移（PL）|業務Bot', tabs);
ok('GM: the tab reads the server (empty year)', await A.page.evaluate(() => _plaSrv.st === 'ok' && (_plaSrv.data.months || []).length === 0), await A.page.evaluate(() => _plaSrv.st));
await shot(A.page, '01_pc_empty');
// 計画書（予算と目標 › 計画書を取り込む）
await sub(A.page, '予算と目標');
ok('budget sub-tab shows the existing 本部予算 below the plan', /本部予算|年間計画/.test(await bodyText(A.page)));
await A.page.locator('button', { hasText: '計画書を取り込む' }).first().click(); await sleep(400);
await A.page.setInputFiles('#plan-file', PLAN_X);
await A.page.waitForFunction(() => typeof _planImport !== 'undefined' && _planImport && _planImport.sha, null, { timeout: 30000 });
const prev = await A.page.evaluate(() => ({ text: document.getElementById('plan-preview').innerText, diff: _planImport.checks.sheetDiff, stores: Object.keys(_planImport.data.stores), until: _planImport.data.until }));
ok('plan preview: 4 stores, store sheets agree with the KGI sheet (the Total row), until 2026-06', prev.stores.length === 4 && Object.values(prev.diff).every(d => d.length === 0) && prev.until === '2026-06', prev);
await shot(A.page, '02_pc_plan_preview');
await A.page.locator('.modal button', { hasText: '保存' }).last().click();
await A.page.waitForFunction(() => _plaSrv.st === 'ok' && _plaSrv.data.plan, null, { timeout: 30000, polling: 200 });
let Y = await srvYear(A.page);
const lab2 = Y.plan && Y.plan.data.stores.F02.lab;
ok('plan saved on the server (ver 1, KGI at full precision, text 26.5％ read as 0.265)', Y.plan && Y.plan.ver === 1 && Y.plan.data.stores.F01.kgi[0] === 100000.5 && lab2 && lab2.every(v => Math.abs(v - 0.265) < 1e-12), Y.plan && { ver: Y.plan.ver, k: Y.plan.data.stores.F01.kgi[0], lab2 });
// 同じ計画書をもう一度：版は進まない
await A.page.locator('button', { hasText: '計画書を取り込む' }).first().click(); await sleep(400);
await A.page.setInputFiles('#plan-file', PLAN_X);
await A.page.waitForFunction(() => typeof _planImport !== 'undefined' && _planImport && _planImport.sha, null, { timeout: 30000 });
await A.page.locator('.modal button', { hasText: '保存' }).last().click(); await sleep(1500);
Y = await srvYear(A.page);
ok('the same plan again: no new version', Y.plan.ver === 1, Y.plan.ver);
// PL ブック（取込 › PLブックを取り込む）
await sub(A.page, '取込');
await A.page.locator('button', { hasText: 'PLブックを取り込む' }).first().click(); await sleep(400);
await A.page.setInputFiles('.modal #pl-file', PL_FILE);
await plPreview(A.page);
await shot(A.page, '03_pc_pl_preview');
await A.page.locator('.modal #pl-preview button.btn-primary').first().click();
await A.page.waitForFunction(() => _plaSrv.st === 'ok' && (_plaSrv.data.months || []).length > 0, null, { timeout: 30000, polling: 200 });
Y = await srvYear(A.page);
let S = sums(Y);
ok('PL saved on the server: every store-month, Waikiki October as 計上なし, only November provisional', S.rows === EXP.rows + EXP.zero && S.zero === 1 && S.prov === 4, S);
ok('server sums = the book to the cent (sales, NOI, net income, HQ)', S.sales === EXP.sales && S.noi === EXP.noi && S.ni === EXP.ni && S.hq === EXP.hq, { S, EXP });
// 同じブックをもう一度：二重に数えない
await A.page.locator('button', { hasText: 'PLブックを取り込む' }).first().click(); await sleep(400);
await A.page.setInputFiles('.modal #pl-file', PL_FILE);
await plPreview(A.page);
await A.page.locator('.modal #pl-preview button.btn-primary').first().click(); await sleep(2500);
const Y2 = await srvYear(A.page), S2 = sums(Y2);
ok('the same book again: no double count (same rows and sums), 2 PL imports in the history', S2.rows === S.rows && S2.sales === S.sales && Y2.imports.filter(i => i.kind === 'pl').length === 2, { rows: S2.rows, imports: Y2.imports.map(i => i.kind + ':' + JSON.stringify(i.summary && i.summary.counts)) });
const last = Y2.imports.filter(i => i.kind === 'pl')[0];
ok('the second import says every row is the same', last && last.summary && last.summary.counts && last.summary.counts.same === S.rows && !last.summary.counts.new, last && last.summary && last.summary.counts);
// 推移：11 月は暫定（P）、Waikiki 10 月は計上なし
await sub(A.page, '推移');
let K = await kpis(A.page);
ok('trend before confirming: like-for-like has only confirmed months (not November)', K.lfl && K.lfl.n === 4 * 6 + 3 * 4 + 0 + 4, K.lfl);
await shot(A.page, '04_pc_trend_before', true);
// 11 月を確定（取込の確定の表から 1 店ずつ）
await sub(A.page, '取込');
const before = await A.page.evaluate(() => JSON.parse(JSON.stringify((ls('pl_public', {}) || {})['2026-11'] || {})));
for (const key of ['F01', 'F02', 'F03+F03-G', 'F05']) {
  const b = A.page.locator(`button[onclick="plaConfirmOne('${key}','2026-11',true)"]`).first();
  if (await b.count()) { await b.click(); await A.page.waitForFunction(k => (_plaSrv.data.confirms || []).some(c => c.store === k && c.ym === '2026-11' && c.final), key, { timeout: 30000, polling: 200 }); await sleep(400); }
}
Y = await srvYear(A.page);
const after = await A.page.evaluate(() => JSON.parse(JSON.stringify((ls('pl_public', {}) || {})['2026-11'] || {})));
ok('November confirmed on the server (4 marks, by the GM)', Y.confirms.filter(c => c.ym === '2026-11' && c.final).length === 4, Y.confirms.map(c => c.store + ':' + c.ym + ':' + c.final));
ok('the shared mark (pl_public) for November is no longer provisional (meeting tab etc.)', Object.keys(before).length >= 3 && Object.values(before).some(p => p.prov) && Object.values(after).every(p => !p.prov), { before: Object.fromEntries(Object.entries(before).map(([k, v]) => [k, !!v.prov])), after: Object.fromEntries(Object.entries(after).map(([k, v]) => [k, !!v.prov])) });
await sub(A.page, '推移');
K = await kpis(A.page);
ok('after confirming: like-for-like has all 11 months with a budget (Waikiki October counts as 0)', K.lfl && K.lfl.n === 44 && K.fin.n === 44 && !K.fin.prov, { lfl: K.lfl, fin: K.fin });
ok('confirmed sales/NOI/net income/HQ = the book', Math.round(K.fin.a * 100) === EXP.sales && Math.round(K.noi.a * 100) === EXP.noi && Math.round(K.ni.a * 100) === EXP.ni && Math.round(K.hq.a * 100) === EXP.hq, { sales: K.fin.a, noi: K.noi.a, ni: K.ni.a, hq: K.hq.a });
const kgiSum = Object.keys(PLAN).reduce((a, k) => a + kgiOf(k).reduce((x, y) => x + y, 0), 0);
ok('annual KGI = the plan (sum of the stores)', Math.abs(K.kgi - kgiSum) < 1e-6, { kgi: K.kgi, kgiSum });
// 店 × 月のマス → 詳しく
await A.page.locator(`#mgr-secure-body button[onclick="plaPick('F01','m6')"]`).first().click();
await sleep(600);
const drill = await bodyText(A.page);
ok('drill (Store A × July) opens: budget source, the gap split, a link to the PL table', /Store A · 7月/.test(drill) && /原価・人件費を引いた利益の予算差/.test(drill) && /PL表（勘定科目）で見る/.test(drill) && /会議タブと同じ計算|承認済み/.test(drill), drill.slice(drill.indexOf('Store A · 7月'), drill.indexOf('Store A · 7月') + 200));
const eff = await A.page.evaluate(() => { const M = plaModel(2026), r = M.rows.filter(x => x.key === 'F01')[0], c = [r.cells[6]], e = plaEffects(c, 'fp'), g = plaGap(c, 'fl', 'fp'); return { sum: e.vol + e.cogs + e.labor, gap: g && g.gap }; });
ok('the split adds up to the gap in profit after food and labor', eff.gap != null && Math.abs(eff.sum - eff.gap) < 1e-6, eff);
await shot(A.page, '05_pc_trend_drill', true);
const html = await A.page.evaluate(() => document.getElementById('mgr-secure-body').innerHTML);
ok('no NaN / undefined / Infinity on the trend screen', !/NaN|undefined|Infinity/.test(html.replace(/<[^>]+>/g, ' ')));
// PL表（前の PL分析）：この端末の PL で
await sub(A.page, 'PL表');
ok('PL表 shows the existing PL analysis', (await bodyText(A.page)).length > 200);
await shot(A.page, '06_pc_table');
// 前の値（pl・hq）
await A.page.evaluate(() => secTab('pl')); await sleep(500);
const m1 = await A.page.evaluate(() => [window._secTab, _plaSub]);
await A.page.evaluate(() => secTab('hq')); await sleep(500);
const m2 = await A.page.evaluate(() => [window._secTab, _plaSub]);
ok('old tab values open the new tab (pl → PL表, hq → 予算と目標)', m1.join() === 'pla,table' && m2.join() === 'pla,budget', { m1, m2 });

// ================================================================ 2. CEO（別の端末・この端末に PL なし）：サーバーから同じ数
const B = await device('ceo-pc');
await login(B.page, CEO);
await openSecure(B.page, CEO);
const KB = await kpis(B.page);
ok('CEO on another device sees the same numbers from the server', JSON.stringify(KB.fin) === JSON.stringify(K.fin) && JSON.stringify(KB.lfl) === JSON.stringify(K.lfl) && KB.kgi === K.kgi, { ceo: KB.fin, gm: K.fin });
const hyd = await B.page.evaluate(() => { const a = ls('pl_actual', {}) || {}; return { oct: Object.keys(a['2026-10'] || {}).sort(), nov: Object.keys(a['2026-11'] || {}).map(k => [k, !!a['2026-11'][k].prov]) }; });
const hydZ = await B.page.evaluate(() => { const z = ((ls('pl_actual', {}) || {})['2026-10'] || {})['F03+F03-G']; return z ? { zero: !!z.zero, sales: z.sales } : null; });
ok('the server PL fills this device for PL表 (the zero month as 0; confirmed November not provisional)', hyd.oct.length === 4 && hydZ && hydZ.zero && hydZ.sales === 0 && hyd.nov.every(x => !x[1]), { hyd, hydZ });
await shot(B.page, '07_ceo_trend', true);

// ================================================================ 3. AM：関数が断る
const C = await device('am');
await login(C.page, AM);
const am = await C.page.evaluate(async () => { const r = await ssCall({ action: 'pl_year', year: 2026 }); return { status: r.status, error: r.error, ok: r.ok }; });
ok('AM cannot read the PL vault (403)', am.status === 403 && !am.ok, am);
const amPut = await C.page.evaluate(async () => { const r = await ssCall({ action: 'pl_confirm2', items: [{ store: 'F01', ym: '2026-10', final: false, mver: 1, cver: 1 }] }); return { status: r.status, error: r.error }; });
ok('AM cannot confirm (403)', amPut.status === 403, amPut);

// ================================================================ 4. スマホ（GM）
const P = await device('gm-phone', { width: 390, height: 844 }, true);
await login(P.page, GM);
await openSecure(P.page, GM);
await shot(P.page, '08_phone_trend');
await shot(P.page, '09_phone_trend_full', true);
const over = await P.page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth, body: document.getElementById('mgr-secure-body').scrollWidth }));
ok('phone: the page does not scroll sideways (wide tables scroll inside their box)', over.sw <= over.iw + 1, over);
await P.page.evaluate(() => plaPick('ALL', 'ytd')); await sleep(600);
ok('phone: the YTD drill for all stores opens', /全店 · 年初来（確定）/.test(await bodyText(P.page)));
await shot(P.page, '10_phone_drill', true);
for (const s of ['PL表', '予算と目標', '取込']) { await sub(P.page, s); await shot(P.page, '11_phone_' + s, true); }
const over2 = await P.page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
ok('phone: other sub-tabs also do not scroll sideways', over2.sw <= over2.iw + 1, over2);

// ================================================================ 5. Codex #287 の直し（古い画面・端末の PL の送り・暫定に戻す）
// P1-3：CEO の端末にはサーバーの PL しか無い → 「この端末の PL を送る」は何も送らない
const put0 = (await (await fetch(BASE + '/__pl')).json()).byFn.pl_put2 || 0;
await B.page.evaluate(() => plaUploadDevice()); await sleep(800);
ok('P1-3: sending this device’s PL sends nothing that the server already has', ((await (await fetch(BASE + '/__pl')).json()).byFn.pl_put2 || 0) === put0);
// P1-1：CEO の画面（読んだまま）で 11 月の F01 を見ている間に、GM が確定のファイルで額を変える → CEO の画面から「暫定に戻す」は 409・何も書かない・読み直す
const seenB = await B.page.evaluate(() => { const m = _plaSrv.data.months.find(x => x.store === 'F01' && x.ym === '2026-11'); const c = _plaSrv.data.confirms.find(x => x.store === 'F01' && x.ym === '2026-11'); return { mver: m.ver, cver: c.ver, rec: m.rec }; });
const rec2 = JSON.parse(JSON.stringify(seenB.rec)); rec2.c.sales = Math.round((rec2.c.sales + 100) * 100) / 100; rec2.c.gp = Math.round((rec2.c.sales - rec2.c.cogs) * 100) / 100; if (rec2.v) rec2.v.sales = rec2.c.sales;
const chg = await A.page.evaluate(async rec => { const r = await ssCall({ action: 'pl_put2', rows: [{ store: 'F01', ym: '2026-11', prov: false, rec }], file: 'PL 修正.xlsx', sha: '' }); return r && r.ok ? r.j.rows.map(x => x.kind) : r; }, rec2);
ok('P1-1: the GM saves a corrected final file for F01 November (finChg)', JSON.stringify(chg) === '["finChg"]', chg);
const conf0 = (await srvYear(A.page)).confirms.find(c => c.store === 'F01' && c.ym === '2026-11');
await B.page.evaluate(() => plaConfirmOne('F01', '2026-11', false));
await B.page.waitForFunction(v => { const m = (_plaSrv.data && _plaSrv.data.months || []).find(x => x.store === 'F01' && x.ym === '2026-11'); return m && m.ver > v; }, seenB.mver, { timeout: 30000, polling: 200 });
const conf1 = (await srvYear(A.page)).confirms.find(c => c.store === 'F01' && c.ym === '2026-11');
ok('P1-1: the old screen cannot change the mark of an amount it has not seen (409, nothing written, the screen reloads)', conf1.final === true && conf1.ver === conf0.ver && conf1.at === conf0.at, { conf0, conf1 });
// 読み直した画面からは暫定に戻せる。そのあとの暫定のファイルは「暫定のまま変わった」（確定を守ったにならない）
await B.page.evaluate(() => plaConfirmOne('F01', '2026-11', false));
await B.page.waitForFunction(() => (_plaSrv.data.confirms || []).some(c => c.store === 'F01' && c.ym === '2026-11' && c.final === false), null, { timeout: 30000, polling: 200 });
const conf2 = (await srvYear(A.page)).confirms.find(c => c.store === 'F01' && c.ym === '2026-11');
ok('P2-4: after reloading, “back to preliminary” is saved (mark version +1)', conf2.final === false && conf2.ver === conf0.ver + 1, conf2);
// 2d5fec6 の P1：会議タブの共有の値はサーバーの状態から（この端末の古い金額に新しい時刻を付けない）
const pubB = await B.page.evaluate(() => { const p = ((ls('pl_public', {}) || {})['2026-11'] || {}).F01; return p ? { prov: p.prov, sv: p.sv, sales: p.sales } : null; });
const mB = (await srvYear(A.page)).months.find(m => m.store === 'F01' && m.ym === '2026-11');
ok('the shared value on this device is the server state after “back to preliminary” (the corrected amount, provisional, sv = version × 1e6 + mark version)',
  pubB && pubB.prov === 1 && pubB.sv === mB.ver * 1000000 + conf2.ver && pubB.sales === (rec2.v ? rec2.v.sales : rec2.c.sales), { pubB, ver: mB.ver, cver: conf2.ver });
const rec3 = JSON.parse(JSON.stringify(rec2)); rec3.c.sales = Math.round((rec3.c.sales + 50) * 100) / 100; rec3.c.gp = Math.round((rec3.c.sales - rec3.c.cogs) * 100) / 100; if (rec3.v) rec3.v.sales = rec3.c.sales;
const pchg = await A.page.evaluate(async rec => { const r = await ssCall({ action: 'pl_put2', rows: [{ store: 'F01', ym: '2026-11', prov: true, rec }], file: 'PL 暫定.xlsx', sha: '' }); return r && r.ok ? r.j.rows.map(x => x.kind) : r; }, rec3);
ok('P2-4: a provisional file after “back to preliminary” is saved (provChg, not kept)', JSON.stringify(pchg) === '["provChg"]', pchg);
// P1-2：欠けた形の行は 400・何も変わらない
const bad = await A.page.evaluate(async () => { const r = await ssCall({ action: 'pl_put2', rows: [{ store: 'F01', ym: '2026-10', prov: false, rec: {} }], file: 'x', sha: '' }); return { status: r.status, error: r.error }; });
const f10 = (await srvYear(A.page)).months.find(m => m.store === 'F01' && m.ym === '2026-10');
ok('P1-2: a row without sales is refused (400) and the confirmed October stays', bad.status === 400 && f10.rec.c.sales > 0 && f10.ver === 1, { bad, ver: f10.ver });

const pl = await (await fetch(BASE + '/__pl')).json();
ok('the real SQL answered (PGlite)', pl.calls > 0, pl);
ok('no page errors', allErrors.length === 0, allErrors.slice(0, 5));
for (const d of [A, B, C, P]) await d.ctx.close();
const fail = results.filter(r => !r.ok).length;
console.log(`\n${results.length - fail}/${results.length} OK`);
if (OUT) fs.writeFileSync(OUT, JSON.stringify({ at: new Date().toISOString(), results, errors: allErrors }, null, 1));
process.exit(fail ? 1 : 0);
