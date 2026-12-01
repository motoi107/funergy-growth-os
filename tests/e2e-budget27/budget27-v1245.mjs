// v1245（UI案107・2027 年の月別予算と Q の重点項目の提出）を本物のブラウザ（Chromium）で、ふつうの画面の操作で確かめる。
// 模擬サーバー（tests/perf/server.mjs・SS_REAL=1）と合成データだけ（本番にはつながない）。中間レビューの関数は模擬サーバーに無いので、
// 会議の重点カード（5A）の確かめだけは、ブラウザの中で mid-review の答え（合成の提出版）を返す。
//   node tests/perf/gen-data.mjs /tmp/q27/base.json 2026-11-30
//   node tests/e2e-budget27/data-budget27.mjs /tmp/q27/base.json /tmp/q27/data.json
//   DATA_FILE=/tmp/q27/data.json VENDOR_DIR=/tmp/e2e/vendor/node_modules CERT_DIR=/tmp/e2e/cert SS_REAL=1 node tests/perf/server.mjs &
//   SHOTS=/tmp/q27/shots node tests/e2e-budget27/budget27-v1245.mjs /tmp/q27/result.json
// 受入確認 27〜32（依頼の 4）と、決めてほしいこと 1A〜5A をそれぞれ確かめる。
import fs from 'node:fs';
const { chromium } = await import('/opt/npm-tools/node_modules/playwright/index.mjs');
for (const k of Object.keys(process.env)) if (/proxy/i.test(k)) delete process.env[k];
const APP = process.env.APP || 'http://localhost:8080/';
const OUT = process.argv[2] || '';
const SHOTS = process.env.SHOTS || '';
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const ARGS = ['--host-resolver-rules=MAP tgbhgxzehzeouopklhje.supabase.co 127.0.0.1, MAP cdn.jsdelivr.net 127.0.0.1, MAP api.open-meteo.com 127.0.0.1, MAP archive-api.open-meteo.com 127.0.0.1', '--ignore-certificate-errors'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [], allErrors = [];
const ok = (name, cond, info) => { results.push({ name, ok: !!cond, info: info === undefined ? null : info }); console.log((cond ? 'OK  ' : 'NG  ') + name + (info !== undefined ? '  ' + JSON.stringify(info).slice(0, 500) : '')); };
const SL = { loc: 'F02', name: 'Uma Doi' }, GM = { loc: 'OFFICE', name: 'Yui Yano' };
await fetch(APP.replace(/\/$/, '') + '/__reset').catch(() => {});

let devN = 0;
async function device(tag, vp) {
  const dir = '/tmp/q27/profile-' + tag + '-' + (++devN); fs.rmSync(dir, { recursive: true, force: true });
  const ctx = await chromium.launchPersistentContext(dir, { headless: true, args: ARGS, ignoreHTTPSErrors: true, viewport: vp || { width: 1366, height: 900 }, locale: 'ja-JP', timezoneId: 'Pacific/Honolulu' });
  const page = ctx.pages()[0] || await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => { errors.push(String(e.message || e).slice(0, 300)); allErrors.push(tag + ': ' + String(e.message || e).slice(0, 300)); });
  page.on('dialog', d => d.accept().catch(() => {}));
  await page.goto(APP);
  await page.waitForFunction(() => document.querySelectorAll('#login-store-grid .store-btn').length > 2, null, { timeout: 120000 });
  return { ctx, page, errors };
}
async function login(page, who) {
  await page.evaluate(s => loginPickLocation(s), who.loc);
  await page.locator('#login-name-grid .store-btn', { hasText: who.name }).first().click();
  const mail = await page.evaluate(() => { const m = document.getElementById('login-step-mail'); return !!(m && m.style.display !== 'none'); }).catch(() => false);
  if (mail) await page.click('#ml-pin');
  await page.fill('#login-pin-input', '1234'); await page.click('#login-pin-btn');
  await page.waitForFunction(() => { const a = document.getElementById('app-shell'); return a && getComputedStyle(a).display !== 'none' && document.getElementById('main-content').children.length > 0; }, null, { timeout: 120000 });
  await page.waitForFunction(() => window._heavyPending === false && !window._uxOpsBusy, null, { timeout: 120000, polling: 100 });
  await sleep(1500);
}
const main = page => page.evaluate(() => (document.getElementById('main-content') || {}).innerText || '');
async function shot(page, name, full) { if (SHOTS) await page.screenshot({ path: SHOTS + '/' + name + '.png', fullPage: !!full }).catch(() => {}); }
// サーバー（模擬）の行をそのまま読む
const srv = (page, key) => page.evaluate(async k => {
  const r = await fetch(SUPABASE_URL + '/rest/v1/app_state?select=key,value,updated_at&key=eq.' + encodeURIComponent(k), { headers: supaHeaders() });
  const j = await r.json(); return j && j[0] ? j[0].value : null;
}, key);
const bud = async (page, sid) => { const v = await srv(page, 'spl_budgets_v2_' + sid); return Array.isArray(v) ? v[0] : null; };
const budApprovals = async (page, sid) => ((await srv(page, 'approvals')) || []).filter(a => a && a.type === '予算' && a.ref === sid && String(a.ym || '') >= '2027-01');
async function waitFor(fn, ms) { const t0 = Date.now(); let v; while (Date.now() - t0 < (ms || 20000)) { v = await fn(); if (v) return v; await sleep(400); } return v; }
async function guardIdle(page) { await page.waitForFunction(() => { try { const s = FUNERGY_FINANCIAL_SAVE.getState().status; return !s || s === 'idle' || s === 'committed'; } catch (e) { return true; } }, null, { timeout: 60000, polling: 200 }); await sleep(300); }
async function toSetup(page, ym, sid) {
  await page.evaluate(() => { if (curPage !== 'budget') go('budget'); setBudgetTab('setup'); if (_bbStore && !_bbDirty) bbClose(); });
  await sleep(500);
  if (sid) { await page.evaluate(s => setBudgetStore(s), sid); await sleep(300); }
  const label = (+ym.slice(0, 4)) + '年' + (+ym.slice(5, 7)) + '月';
  await page.selectOption('.section-header select', { label: await page.evaluate(l => { const o = [...document.querySelectorAll('.section-header select option')].find(x => x.textContent.startsWith(l)); return o ? o.textContent : l; }, label) });
  await sleep(1200);
  await page.evaluate(() => { if (!_bbStore && typeof _bq27 !== 'undefined') { _bq27.step = 'months'; renderPage('budget'); } }); await sleep(500);
}
async function clickText(page, sel, text) { await page.locator(sel, { hasText: text }).first().click(); await sleep(900); }
async function openMonthFromList(page, monLabel) { await page.locator('button', { hasText: new RegExp(monLabel + ' (の入力を始める|を開く|を見る)') }).first().click(); await page.waitForSelector('#bb-save-bottom, .alert-warning', { timeout: 60000 }); await sleep(900); }
async function setDow(page, i, seg, qty, spend) {
  await page.fill(`input[oninput="bbDowIn(${i},'${seg}','qty',this.value)"]`, String(qty));
  if (spend != null) await page.fill(`input[oninput="bbDowIn(${i},'${seg}','spend',this.value)"]`, String(spend));
}
async function saveDraft(page) { await page.click('#bb-save-bottom'); await guardIdle(page); await page.waitForFunction(() => !_bq27.busy, null, { timeout: 60000 }); await sleep(1200); }
const reader = (page, sid, ym) => page.evaluate(([s, m]) => ({ amt: Math.round(monthSalesBudget(s, m)), none: !!getBudgetForMonth(s, m)._q27none, guests: monthGuestBudget(s, _ymToOffset(m)) }), [sid, ym]);

// ================= 店長（G3 Uma Doi・F02）：月別予算を下書きで =================
let { ctx, page } = await device('sl1');
await login(page, SL);
const ver = await page.evaluate(() => APP_VERSION);
ok('アプリの版が 1245', ver === '1245', ver);
// 32 の前：2026 Q4 の予算・Qコミット・読む側の値を控える
const before = await page.evaluate(() => {
  const o = { amt:{}, keys:{}, q:{} };
  ['F01','F02'].forEach(s => ['2026-10','2026-11','2026-12'].forEach(m => { o.amt[s + m] = Math.round(monthSalesBudget(s, m)); }));
  ['F01','F02'].forEach(s => { o.q[s] = JSON.stringify(getQBudget(s, 2026, 4)); });
  _mr.kpi = {}; o.keys.F02 = mrLiveSnap('F02', '2026-11').focus.keys; return o; });
const srvBefore = { F02: await bud(page, 'F02'), F01: await bud(page, 'F01'), q: await srv(page, 'q_budgets') };
const tmplBefore = JSON.stringify(srvBefore.F02.dow);

// 27：月の選択に 2027 年 1〜12 月
const opts = await page.evaluate(() => { go('budget'); return [...document.querySelectorAll('.section-header select option')].map(o => o.textContent); });
const o27 = opts.filter(x => /^2027年\d+月/.test(x));
ok('27：予実の月の選択に 2027 年 1〜12 月がすべてある', o27.length === 12 && o27[0].startsWith('2027年1月') && o27[11].startsWith('2027年12月'), o27);
await toSetup(page, '2027-02', 'F02');
const ym2 = await page.evaluate(() => budYmStr());
ok('27：11/30 に 2027 年 2 月を選ぶと 2 月（月末の日の繰り上がりなし）', ym2 === '2027-02', ym2);
let txt = await main(page);
ok('1A：2027 年の予算設定は Q の画面（Q1〜Q4・① 月別予算 ② 重点項目 ③ このQを提出）', /Q1/.test(txt) && /① 月別予算/.test(txt) && /② 重点項目/.test(txt) && /③ このQを提出/.test(txt) && /2027 年 1 月/.test(txt) && /2027 年 3 月/.test(txt));
ok('引き継ぎ：v1245 の前に入れた 2027 年 3 月の予算は、開く前から入力中として出る（書き換えない）', /2027 年 3 月[\s\S]*入力中/.test(txt));
await shot(page, '01-q1-overview-empty');
// 2A：まだ出していない 2027 年の月は、読む側では予算なし（3 月の既入力・店の共通の曜日設定も出さない）
let r3 = await reader(page, 'F02', '2027-03'), r1 = await reader(page, 'F02', '2027-01');
ok('2A：提出前の 2027 年の月は読む側で予算 0（3 月の既入力・店の共通の曜日設定を読まない）', r3.amt === 0 && r3.none && r1.amt === 0 && r1.none, { r1, r3 });

// 1 月：曜日ごとに客数 × 客単価・日別の 0 と空欄・考え方 ① だけ
await openMonthFromList(page, '1 月');
ok('1 か月の画面に、曜日 7 行 × ランチ・ディナー・TO の客数（注文数）と単価', await page.locator('input[oninput^="bbDowIn("]').count() === 42);
await setDow(page, 0, 'lunch', 45, 24); await setDow(page, 0, 'dinner', 95, 30); await setDow(page, 0, 'takeout', 15, 25);
await page.click('button[onclick="bbCopy(6)"]'); await sleep(900);
await setDow(page, 4, 'dinner', 125, 30); await setDow(page, 5, 'lunch', 70, 25); await setDow(page, 5, 'dinner', 130, 31); await setDow(page, 6, 'lunch', 65, 25);
await page.fill('.bb-day[data-date="2027-01-01"]', '0');
await page.fill('.bb-day[data-date="2027-01-02"]', '7000');
await page.fill('#bb-r-basis', '前年 1 月の実績 ×104%');
await shot(page, '02-month-jan-editor');
await saveDraft(page);
let b = await bud(page, 'F02'), m1 = (b.months || {})['2027-01'] || {};
ok('29：1 月の途中で下書き保存（日別の 0 と 7000・空欄は入れない・① だけ）', m1.draft && JSON.stringify(m1.draft.days) === JSON.stringify({ '2027-01-01': 0, '2027-01-02': 7000 }) && m1.draft.rationale.basis === '前年 1 月の実績 ×104%' && m1.draft.rationale.focus === '' && m1.draft.dow.dinner[4].guests === 125, m1.draft && m1.draft.days);
ok('2A：下書き保存は提出した額・店の共通の曜日設定を変えない', !m1.dow && !m1.status && JSON.stringify(b.dow) === tmplBefore);
ok('29：下書き保存では承認依頼（知らせ）を出さない', (await budApprovals(page, 'F02')).length === 0);
r1 = await reader(page, 'F02', '2027-01');
ok('29・2A：下書きのあいだ、読む側（日次進捗・会議・ダッシュボード）の 1 月の予算は 0', r1.amt === 0 && r1.none, r1);
txt = await main(page);
ok('下書き保存済み・日時・名前が出る', /下書き保存済み · \d{4}\/\d{2}\/\d{2} \d{2}:\d{2} · Uma Doi/.test(txt));
await ctx.close();

// ================= 別の端末で再開（ログインし直し）：1 月の続き → 2 月 → 3 月 =================
({ ctx, page } = await device('sl2'));
await login(page, SL);
await toSetup(page, '2027-01', 'F02');
await openMonthFromList(page, '1 月');
const rest = await page.evaluate(() => ({ d1: document.querySelector('.bb-day[data-date="2027-01-01"]').value, d2: document.querySelector('.bb-day[data-date="2027-01-02"]').value, d3: document.querySelector('.bb-day[data-date="2027-01-03"]').value,
  basis: document.getElementById('bb-r-basis').value, focus: document.getElementById('bb-r-focus').value, fri: document.querySelector('input[oninput="bbDowIn(4,\'dinner\',\'qty\',this.value)"]').value }));
ok('29：ログインし直す（別の端末）と、入力値・空欄・0 が区別されて戻る', rest.d1 === '0' && rest.d2 === '7000' && rest.d3 === '' && rest.basis === '前年 1 月の実績 ×104%' && rest.focus === '' && rest.fri === '125', rest);
await page.fill('#bb-r-focus', '1/1 は休み（日別 0）。1/2 は初売りで増');
await saveDraft(page);
// 次の月（2 月）：前の月の曜日設定を写して、少し変える
await page.locator('button', { hasText: '次の月（2 月）へ' }).first().click(); await page.waitForSelector('#bb-save-bottom', { timeout: 60000 }); await sleep(900);
await page.click('button[onclick="bq27CopyPrevDow()"]'); await sleep(900);
await setDow(page, 0, 'lunch', 30, 24); await setDow(page, 5, 'dinner', 100, 31);
await page.fill('#bb-r-basis', '2 月は日数が少ない。前年 ×100%');
await page.fill('#bb-r-focus', 'バレンタインのセット');
// 保存に失敗したとき（サーバーの答えがエラー）：入力は画面に残り、もう一度押すと保存できる
await fetch(APP.replace(/\/$/, '') + '/__fin_fail?store=F02&n=1');
await page.click('#bb-save-bottom'); await sleep(2500); await guardIdle(page); await page.waitForFunction(() => !_bq27.busy, null, { timeout: 60000 }); await sleep(1500);
const kept = await page.evaluate(() => ({ basis: document.getElementById('bb-r-basis').value, focus: document.getElementById('bb-r-focus').value, mon: document.querySelector('input[oninput="bbDowIn(0,\'lunch\',\'qty\',this.value)"]').value, need: _bq27.needArm }));
ok('保存に失敗しても入力は画面に残る', kept.basis === '2 月は日数が少ない。前年 ×100%' && kept.focus === 'バレンタインのセット' && kept.mon === '30', kept);
await page.fill('#bb-r-focus', 'バレンタインのセット（直した）');
await saveDraft(page);
const febRetry = ((await bud(page, 'F02')).months['2027-02'] || {}).draft;
ok('もう一度押すと、画面の入力のまま保存できる', febRetry && febRetry.rationale.focus === 'バレンタインのセット（直した）' && febRetry.dow.lunch[0].guests === 30, febRetry && febRetry.rationale);
let ov = await page.evaluate(() => { var b = getBudgets().find(x => x.storeId === 'F02'); return bq27Plan(b, 'F02', 2027, 1, getQBudget('F02', 2027, 1)); });
ok('28：1・2 月だけの下書きを保存でき、足りない所（3 月の考え方 ①②・重点項目の軸）が分かる', ov.miss.length === 3 && ov.miss.filter(x => x.ym === '2027-03').length === 2 && ov.miss.some(x => x.what === 'fbasis'), ov.miss);
await page.locator('button', { hasText: '次の月（3 月）へ' }).first().click(); await page.waitForSelector('#bb-save-bottom', { timeout: 60000 }); await sleep(900);
const marLoaded = await page.evaluate(() => document.querySelector('input[oninput="bbDowIn(0,\'lunch\',\'qty\',this.value)"]').value);
ok('引き継ぎ：2027 年 3 月の既入力（v1245 の前）から始まる', marLoaded === '70', marLoaded);
await page.fill('#bb-r-basis', '3 月は春休みで増');
await page.fill('#bb-r-focus', '新メニュー');
await saveDraft(page);
await clickText(page, 'button', 'Q1 の一覧へ');
txt = await main(page);
ok('① 月別予算：3 か月中 3 か月 入力済み', /3 か月中 3 か月 入力済み/.test(txt));
const amts = await page.evaluate(() => { var b = getBudgets().find(x => x.storeId === 'F02'); return ['2027-01','2027-02','2027-03'].map(m => Math.round(bq27Amount('F02', m, bq27Work(b, m)))); });
ok('27：月ごとに違う額', new Set(amts).size === 3 && amts.every(a => a > 0), amts);
await shot(page, '03-q1-overview-3months');

// ② 重点項目：軸を空のまま下書き保存 → 足りないと分かる
await page.locator('button', { hasText: '② 重点項目（Qコミット）' }).first().click(); await sleep(900);
await page.click('#bq27f-repeat'); await sleep(600); await page.click('#bq27f-staff'); await sleep(600);
await page.locator('button', { hasText: '下書き保存' }).last().click(); await sleep(1500);
let q = await waitFor(async () => { const v = await srv(page, 'q_budgets'); return v && v.F02_2027Q1 && v.F02_2027Q1.draft ? v : null; });
ok('28：3 か月入力済み・重点項目の軸が空でも下書き保存できる', q && JSON.stringify(q.F02_2027Q1.draft.focusItems) === JSON.stringify(['repeat', 'staff']) && q.F02_2027Q1.draft.basis === '' && !q.F02_2027Q1.status, q && q.F02_2027Q1);
await page.locator('button', { hasText: '③ このQを提出' }).first().click(); await sleep(900);
txt = await main(page);
const subBtnOff = await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => /このQを提出/.test(x.textContent) && x.querySelector('.ti-send')); return b ? b.disabled : null; });
ok('28：足りない所（重点項目の達成の軸・根拠）が示され、提出ボタンは押せない', /重点項目の「達成の軸・根拠」が空欄/.test(txt) && subBtnOff === true, subBtnOff);
await shot(page, '04-review-missing');
ok('29：重点項目の下書きでも、会議・中間レビューは提出済みだけ（2027 Q1 の項目なし）', await page.evaluate(() => { _mr.kpi = {}; return mrLiveSnap('F02', '2027-02').focus.keys.length === 0 && qcFocusRows('F02', 2027, 1).length === 0; }));
await ctx.close();

// 別の端末で：重点項目の続き → 提出
({ ctx, page } = await device('sl3'));
await login(page, SL);
await toSetup(page, '2027-03', 'F02');
await page.locator('button', { hasText: '② 重点項目（Qコミット）' }).first().click(); await sleep(900);
const fRest = await page.evaluate(() => ({ r: document.getElementById('bq27f-repeat').checked, s: document.getElementById('bq27f-staff').checked, p: document.getElementById('bq27f-ppa').checked }));
ok('29：重点項目の途中もログインし直して戻る', fRest.r && fRest.s && !fRest.p, fRest);
await page.click('#bq27f-ppa'); await sleep(600);
await page.fill('#bq27-basis', 'リピートは常連カードの声かけを全員で。客単価はディナーのセット提案');
await page.fill('#bq27-focus', '朝礼で毎日 2 回確認');
await page.locator('button', { hasText: '下書き保存' }).last().click(); await sleep(1500);
await shot(page, '05-focus');
await page.locator('button', { hasText: '次へ：③ 確認して提出' }).first().click(); await sleep(900);
await shot(page, '06-review-ready');
const preApprovals = (await srv(page, 'approvals') || []).length;
await page.locator('button:has(.ti-send)', { hasText: 'このQを提出' }).first().click();
await page.waitForFunction(() => /提出しました/.test(document.getElementById('main-content').innerText), null, { timeout: 60000 }); await guardIdle(page); await sleep(1500);
await shot(page, '07-submitted');
b = await bud(page, 'F02');
const ms = ['2027-01','2027-02','2027-03'].map(m => b.months[m]);
ok('29：正式提出で 3 か月が GM承認待ち・下書きは消え・提出の印は 1 つ', ms.every(m => m.status === 'GM承認待ち' && !m.draft && m.sub && m.sub.ts === ms[0].sub.ts && m.sub.q === '2027Q1'), ms.map(m => [m.status, !!m.draft, m.sub && m.sub.ts]));
ok('提出した中身＝下書き（1 月の日別の 0 と 7000・金曜ディナー 125・考え方）', JSON.stringify(ms[0].days) === JSON.stringify({ '2027-01-01': 0, '2027-01-02': 7000 }) && ms[0].dow.dinner[4].guests === 125 && ms[0].rationale.focus === '1/1 は休み（日別 0）。1/2 は初売りで増');
let apps = await waitFor(async () => { const a = await budApprovals(page, 'F02'); return a.length >= 3 ? a : null; });
ok('3A：GM へ 3 か月分の承認依頼（月ごと・1 回ずつ）', apps && apps.length === 3 && ['2027-01','2027-02','2027-03'].every(m => apps.filter(a => a.ym === m && a.status === 'pending').length === 1), apps && apps.map(a => [a.ym, a.status, a.title]));
q = await srv(page, 'q_budgets');
ok('29：重点項目は提出した版（第 1 版）・会議と中間レビューが読む上の段も同じ', q.F02_2027Q1.status === 'committed' && q.F02_2027Q1.sub.no === 1 && JSON.stringify(q.F02_2027Q1.focusItems) === JSON.stringify(['repeat','staff','ppa']) && !q.F02_2027Q1.draft, q.F02_2027Q1.sub);
const rd = await page.evaluate(() => ['2027-01','2027-02','2027-03'].map(m => Math.round(monthSalesBudget('F02', m))));
ok('27・2A：提出後の読む側（日次進捗・会議・ダッシュボード）の額＝提出した額（月ごと）', JSON.stringify(rd) === JSON.stringify(amts), { rd, amts });
const qt = await page.evaluate(() => Math.round(quarterTargets('F02', 2027, 1).sales));
ok('27：Q 合計＝3 か月の合計（Quarterly の目標）', Math.abs(qt - amts.reduce((a, x) => a + x, 0)) <= 1, { qt, sum: amts.reduce((a, x) => a + x, 0) });
const day = await page.evaluate(() => { const b = getBudgetForMonth('F02', '2027-01'); return [dayBudgetFor(b, '2027-01-01'), dayBudgetFor(b, '2027-01-02'), Math.round(dayBudgetFor(b, '2027-01-04'))]; });
ok('日別の 0（休み）・7000・空欄（曜日設定どおり）が読む側でも分かれる', day[0] === 0 && day[1] === 7000 && day[2] === 45 * 24 + 95 * 30 + 15 * 25, day);
// 押し直し・送り直し
const offAfter = await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => x.querySelector('.ti-send')); return b ? [b.disabled, b.textContent.trim()] : null; });
ok('30：提出のあとはボタンが「提出済み（変わったところはありません）」で押せない', offAfter && offAfter[0] === true && /提出済み/.test(offAfter[1]), offAfter);
await page.evaluate(async () => { await Promise.all([bq27Submit('F02', 2027, 1), bq27Submit('F02', 2027, 1)]); await bq27SubmitMonths('F02', 2027, 1); });
await guardIdle(page); await sleep(2500);
const b2 = await bud(page, 'F02'), q2 = await srv(page, 'q_budgets'), apps2 = await budApprovals(page, 'F02');
ok('30：押し直し・呼び直しても提出は 1 回（承認依頼 3 件のまま・第 1 版のまま・提出の印は同じ）', apps2.length === 3 && q2.F02_2027Q1.sub.no === 1 && b2.months['2027-01'].sub.ts === ms[0].sub.ts, { apps: apps2.length, no: q2.F02_2027Q1.sub.no });
ok('29・31：提出したら中間レビューの 1・2・3 月は Q1 の重点項目', await page.evaluate(() => { _mr.kpi = {}; return ['2027-01','2027-02','2027-03'].every(m => JSON.stringify(mrLiveSnap('F02', m).focus.keys) === JSON.stringify(['repeat','staff','ppa'])); }));

// Quarterly の約束：2027 は読むだけ・登録は予算設定へ
await page.evaluate(() => { setBudgetTab('quarter'); _qbY = 2027; _qbQ = 1; setQbStore('F02'); }); await sleep(1200);
txt = await main(page);
ok('3：Quarterly の約束は提出した版を読むだけ（前の下書き保存・コミットのボタンは出さない）', /提出済み 第 1 版/.test(txt) && /予算設定で直す/.test(txt) && !(await page.locator('button[onclick^="saveQBudget("]').count()));
await shot(page, '08-quarterly-q1');
await page.evaluate(() => { _qbY = 2027; _qbQ = 2; renderPage('budget'); }); await sleep(1000);
txt = await main(page);
ok('3：まだ提出していない Q（2027 Q2）は「予算設定で登録する」へ案内・前の Quarterly の下書きは出さない', /予算設定で登録する/.test(txt) && !/前の Quarterly で入れた下書き/.test(txt));
await page.locator('button', { hasText: '予算設定で登録する' }).first().click(); await sleep(1200);
ok('3：Quarterly の登録ボタンで、対応する予算設定（2027 Q2）が開く', await page.evaluate(() => budgetTab === 'setup' && budYmStr() === '2027-04'));

// 30：Q2（4 月だけ）は Q1 と混ざらない
await openMonthFromList(page, '4 月');
await setDow(page, 0, 'lunch', 20, 22); await page.fill('#bb-r-basis', 'Q2 の 4 月'); await page.fill('#bb-r-focus', 'GW 前');
await saveDraft(page);
b = await bud(page, 'F02'); q = await srv(page, 'q_budgets');
ok('30：Q2 の下書きは Q1 の提出と混ざらない（Q1 は第 1 版・3 か月 GM承認待ちのまま、Q2 の Qコミットは前の下書きのまま）', b.months['2027-04'].draft && !b.months['2027-04'].status && ['2027-01','2027-02','2027-03'].every(m => b.months[m].status === 'GM承認待ち') && q.F02_2027Q1.sub.no === 1 && q.F02_2027Q2.status === 'draft' && !q.F02_2027Q2.sub);
ok('31：4 月の中間レビューは Q2（まだ提出していないので項目なし）', await page.evaluate(() => { _mr.kpi = {}; return mrLiveSnap('F02', '2027-04').focus.keys.length === 0 && mrLiveSnap('F02', '2027-04').focus.q === 2; }));

// 4A：重点項目を直して再提出（予算の承認はそのまま・前の版は残る）
await toSetup(page, '2027-01', 'F02');
await page.locator('button', { hasText: '② 重点項目（Qコミット）' }).first().click(); await sleep(900);
await page.fill('#bq27-basis', 'リピートと客単価に加えて、口コミの返信を毎日');
await page.click('#bq27f-review'); await sleep(600);
await page.locator('button', { hasText: '下書き保存' }).last().click(); await sleep(1500);
ok('4A・2A：直して下書きのあいだ、会議・中間レビュー・Quarterly は第 1 版のまま', await page.evaluate(() => { _mr.kpi = {}; const v = getQBudgetView('F02', 2027, 1); return v.sub.no === 1 && v.basis.indexOf('口コミ') < 0 && mrLiveSnap('F02', '2027-02').focus.keys.indexOf('review') < 0; }));
await page.locator('button', { hasText: '次へ：③ 確認して提出' }).first().click(); await sleep(900);
await page.locator('button:has(.ti-send)', { hasText: '重点項目を再提出' }).first().click();
await page.waitForFunction(() => /重点項目を再提出しました/.test(document.getElementById('main-content').innerText), null, { timeout: 60000 }); await sleep(1500);
q = await srv(page, 'q_budgets'); apps = await budApprovals(page, 'F02');
ok('4A：重点項目を再提出 → 第 2 版。前の版（第 1 版）は残る。予算の承認依頼は増えない', q.F02_2027Q1.sub.no === 2 && q.F02_2027Q1.subHist.length === 1 && q.F02_2027Q1.subHist[0].no === 1 && q.F02_2027Q1.focusItems.indexOf('review') >= 0 && apps.length === 3, { no: q.F02_2027Q1.sub.no, hist: (q.F02_2027Q1.subHist || []).map(s => s.no), apps: apps.length });
await shot(page, '09-resubmitted-v2');
await ctx.close();

// ================= GM：月ごとの承認・承認済みの月を直す（再提出までは承認した額）・別の店・会議の中間レビュー =================
({ ctx, page } = await device('gm'));
await login(page, GM);
await page.evaluate(() => approveBudgetSeg('F02', '2027-01')); await guardIdle(page); await sleep(1500);
b = await bud(page, 'F02');
ok('3A：GM の承認は月ごと（1 月だけ承認済み）', b.months['2027-01'].status === '承認済み' && b.months['2027-02'].status === 'GM承認待ち');
const janApproved = await page.evaluate(() => Math.round(monthSalesBudget('F02', '2027-01')));
await toSetup(page, '2027-01', 'F02');
await openMonthFromList(page, '1 月');
await page.fill('.bb-day[data-date="2027-01-02"]', '9000');
await saveDraft(page);
await clickText(page, 'button', 'Q1 の一覧へ');
txt = await main(page);
const janNow = await page.evaluate(() => Math.round(monthSalesBudget('F02', '2027-01')));
ok('2A：提出済みの月を直しているあいだ、読む側は承認した額のまま（下書きの変更ありと出る）', janNow === janApproved && /下書きの変更あり/.test(txt) && /提出済みの額/.test(txt), { janNow, janApproved });
await page.locator('button', { hasText: '③ このQを提出' }).first().click(); await sleep(900);
await page.locator('button:has(.ti-send)', { hasText: 'このQを提出' }).first().click();
await page.waitForFunction(() => /提出しました/.test(document.getElementById('main-content').innerText), null, { timeout: 60000 }); await guardIdle(page); await sleep(2000);
b = await bud(page, 'F02'); apps = await waitFor(async () => { const a = await budApprovals(page, 'F02'); return a.length >= 4 ? a : null; });
const janNew = await page.evaluate(() => Math.round(monthSalesBudget('F02', '2027-01')));
ok('3A：直した 1 月だけを出し直し（1 月の新しい承認依頼 1 件・2・3 月は作り直さない）', b.months['2027-01'].status === 'GM承認待ち' && apps && apps.length === 4 && apps.filter(a => a.ym === '2027-01' && a.status === 'pending').length === 1 && apps.filter(a => a.ym === '2027-02').length === 1 && janNew === janApproved + 2000, { apps: apps && apps.map(a => [a.ym, a.status]), janNew, janApproved });
// 30：別の店（F01）の 2027 Q1 は何も無い
await toSetup(page, '2027-01', 'F01');
txt = await main(page);
const f01 = await bud(page, 'F01'); q = await srv(page, 'q_budgets');
ok('30：別の店（F01）の 2027 Q1 と混ざらない', !Object.keys(f01.months).some(m => m >= '2027-01') && !q.F01_2027Q1 && /2027 年 1 月[\s\S]*未入力/.test(txt));
// 5A：会議の重点カードに中間レビューの最新の提出版（模擬の答え・読むだけ）
const mrCalls = [];
await page.route('**/functions/v1/mid-review', async route => {
  const req = JSON.parse(route.request().postData() || '{}'); mrCalls.push({ action: req.action, ym: req.ym, store: req.store_id });
  const body = (no, focus) => ({ v: 2, focus });
  let subs = [];
  if (req.action === 'get' && req.store_id === 'F02' && req.ym === '2027-02') subs = [{ no: 1, at: '2027-02-14T20:00:00Z', by: 'Uma Doi', body: body(1, { repeat: { status: 'late' } }) },
    { no: 2, at: '2027-02-15T20:00:00Z', by: 'Uma Doi', body: body(2, { repeat: { status: 'ok', done: '常連カードの声かけを全員で 1 日 20 件', remaining: 'ランチの声かけが少ない', next: 'ランチ担当に名札で目印', owner: 'Uma' }, ppa: { status: 'late', done: 'セット提案を朝礼で確認', remaining: '週末に提案が抜ける', next: '週末はリーダーが声かけ' } }) }];
  if (req.action === 'get' && req.store_id === 'F02' && req.ym === '2027-01') subs = [{ no: 3, at: '2027-01-15T20:00:00Z', by: 'Uma Doi', body: body(3, { repeat: { status: 'done' }, staff: { status: 'help' } }) }];
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ review: { status: 'submitted' }, submissions: subs, replies: [], perms: {} }) });
});
await page.evaluate(() => { go('meeting'); setBudgetStore('F02'); setBudgetMonthSel(_ymToOffset('2027-02')); }); await sleep(1500);
await page.waitForFunction(() => /常連カードの声かけを全員で 1 日 20 件/.test(document.getElementById('main-content').innerText), null, { timeout: 30000 }).catch(() => {});
txt = await main(page);
ok('5A：会議の重点カードに、その月の中間レビューの最新の提出版（順調・実施・課題・次・担当）', /2 月 の中間レビュー（提出版 2）/.test(txt) && /実施：常連カードの声かけを全員で 1 日 20 件／課題：ランチの声かけが少ない／次：ランチ担当に名札で目印／担当：Uma/.test(txt) && /遅延/.test(txt) && /提出済み 第 2 版/.test(txt), txt.match(/2027 Q1 の重点項目[\s\S]{0,600}/) && txt.match(/2027 Q1 の重点項目[\s\S]{0,600}/)[0]);
await shot(page, '10-meeting-midreview');
await page.locator('a', { hasText: '前の月の中間レビューを見る' }).first().click(); await sleep(1500);
txt = await main(page);
ok('31：以前の月（1 月）の中間レビューの記録も見られる', /1 月：提出版 3 — リピート強化 完了／スタッフ育成 支援必要／客単価UP —/.test(txt), (txt.match(/1 月：[^\n]*/) || [''])[0]);
ok('5A：中間レビューの記録を共通データに書かない（関数には読む get だけ）', mrCalls.length >= 2 && mrCalls.every(c => c.action === 'get'), mrCalls);
// 32：2026 Q4 は前と同じ
const after = await page.evaluate(() => {
  const o = { amt:{}, keys:{}, q:{} };
  ['F01','F02'].forEach(s => ['2026-10','2026-11','2026-12'].forEach(m => { o.amt[s + m] = Math.round(monthSalesBudget(s, m)); }));
  ['F01','F02'].forEach(s => { o.q[s] = JSON.stringify(getQBudget(s, 2026, 4)); });
  _mr.kpi = {}; o.keys.F02 = mrLiveSnap('F02', '2026-11').focus.keys; return o; });
const srvAfter = { F02: await bud(page, 'F02'), F01: await bud(page, 'F01'), q: await srv(page, 'q_budgets') };
const pick = (bb) => JSON.stringify(['2026-10','2026-11','2026-12'].map(m => bb.months[m]));
ok('32：2026 Q4 の予算（サーバーの月の中身）は変更の前後で同じ', pick(srvAfter.F02) === pick(srvBefore.F02) && pick(srvAfter.F01) === pick(srvBefore.F01));
ok('32：2026 Q4 の Qコミット（提出済み・メモ）は同じ', JSON.stringify(srvAfter.q.F02_2026Q4) === JSON.stringify(srvBefore.q.F02_2026Q4) && JSON.stringify(srvAfter.q.F01_2026Q4) === JSON.stringify(srvBefore.q.F01_2026Q4));
ok('32：2026 Q4 の読む側の予算額・中間レビューの重点項目は同じ', JSON.stringify(after.amt) === JSON.stringify(before.amt) && JSON.stringify(after.keys) === JSON.stringify(before.keys) && JSON.stringify(after.q) === JSON.stringify(before.q), { before: before.amt, after: after.amt });
await page.evaluate(() => { go('budget'); setBudgetTab('setup'); setBudgetStore('F02'); setBudgetMonthSel(_ymToOffset('2026-11')); }); await sleep(1200);
txt = await main(page);
ok('1A：2026 年の月の予算設定は今の画面（2027 年への入口だけ足した）', /予算エディタ（曜日設定＋日別一覧）|この画面で設定する対象月/.test(txt) && /2027 Q1 を開く/.test(txt));
await ctx.close();

// スマホ（390px）
({ ctx, page } = await device('sp', { width: 390, height: 844 }));
await login(page, SL);
await toSetup(page, '2027-04', 'F02');
await shot(page, '11-sp-q2', true);
const spW = await page.evaluate(() => document.documentElement.scrollWidth);
ok('スマホ（390px）：横にはみ出さない', spW <= 392, spW);
await ctx.close();

ok('画面のエラー（pageerror）なし', allErrors.length === 0, allErrors.slice(0, 5));
const pass = results.filter(r => r.ok).length;
console.log(`\n${pass}/${results.length}`);
if (OUT) fs.writeFileSync(OUT, JSON.stringify({ pass, total: results.length, results, errors: allErrors }, null, 1));
process.exit(pass === results.length ? 0 : 1);
