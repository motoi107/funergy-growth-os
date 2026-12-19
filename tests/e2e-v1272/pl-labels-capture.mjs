// v1272（Moto さん 12/18）：年間業績推移（PL）の画面を本物のブラウザで 1 つずつ開き、文字と HTML を書き出す（表示名の変更の前と後で比べる）。
// 年間推移（指標・月／四半期・グラフ・閉じた店・店 × 期間の詳しく）・PL表の 7 つのタブ（店・金額／％・選んだ月）・内訳と実PL入力の箱・
// 予算と目標（統合／内訳／予算設定 × 層・指標・店）・計画の箱・取込と明細・PL ブックの取り込みの箱。256 の表示。
// 模擬サーバー（tests/perf/server.mjs・SS_REAL=1・PL_DB=1・APP_DIR に比べる版の index.html と sw.js）を先に起こす。
// SEED=1 は SEED_DIR の plan.json・pl_rows.json・meta.json（サーバーの PL の形）を本物の関数と SQL で入れて 1〜11 月を確定にする。
// 金額の入ったファイルはリポジトリに入れない（手元だけ）。比べるのは pl-labels-compare.mjs。
//   OUT=/tmp/v1272/old.json SEED=1 SEED_DIR=<手元> node tests/e2e-v1272/pl-labels-capture.mjs   （変更の前の版で）
//   APP_DIR の index.html・sw.js を変更の後に入れ替えて OUT=/tmp/v1272/new.json node tests/e2e-v1272/pl-labels-capture.mjs
//   LANG_UI=en で英語の画面
import fs from 'node:fs';
const { chromium } = await import('/opt/npm-tools/node_modules/playwright/index.mjs');
for (const k of Object.keys(process.env)) if (/proxy/i.test(k)) delete process.env[k];
const APP = 'http://localhost:8080/';
const OUT = process.env.OUT;
const LANG = process.env.LANG_UI || 'ja';
const SEED_DIR = process.env.SEED_DIR || '';
const ARGS = ['--host-resolver-rules=MAP tgbhgxzehzeouopklhje.supabase.co 127.0.0.1, MAP cdn.jsdelivr.net 127.0.0.1, MAP api.open-meteo.com 127.0.0.1, MAP archive-api.open-meteo.com 127.0.0.1, MAP fonts.googleapis.com 127.0.0.1, MAP fonts.gstatic.com 127.0.0.1', '--ignore-certificate-errors'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const GM = { loc: 'OFFICE', name: 'Yui Yano', emp: 'e2', role: 'gm' };

const dir = '/tmp/v1272/profile-' + Date.now(); fs.rmSync(dir, { recursive: true, force: true });
const ctx = await chromium.launchPersistentContext(dir, { headless: true, args: ARGS, ignoreHTTPSErrors: true, viewport: { width: 1440, height: 900 }, locale: 'ja-JP', timezoneId: 'Pacific/Honolulu' });
const page = ctx.pages()[0] || await ctx.newPage();
const errors = [];
page.on('pageerror', e => errors.push(String(e.message || e).slice(0, 300)));
page.on('dialog', d => d.accept().catch(() => {}));
await page.goto(APP);
await page.waitForFunction(() => document.querySelectorAll('#login-store-grid .store-btn').length > 2, null, { timeout: 120000 });
await page.evaluate(s => loginPickLocation(s), GM.loc);
await page.locator('#login-name-grid .store-btn', { hasText: GM.name }).first().click();
const mail = await page.evaluate(() => { const m = document.getElementById('login-step-mail'); return !!(m && m.style.display !== 'none'); }).catch(() => false);
if (mail) await page.click('#ml-pin');
await page.fill('#login-pin-input', '1234'); await page.click('#login-pin-btn');
await page.waitForFunction(() => { const a = document.getElementById('app-shell'); return a && getComputedStyle(a).display !== 'none' && document.getElementById('main-content').children.length > 0; }, null, { timeout: 120000 });
await page.waitForFunction(() => window._heavyPending === false && !window._uxOpsBusy, null, { timeout: 120000, polling: 100 });
await sleep(1200);
const version = await page.evaluate(() => APP_VERSION);
if (LANG === 'en') await page.evaluate(() => { try { if (typeof setLang === 'function') setLang('en'); else { window._lang = 'en'; } } catch (e) {} });
await page.evaluate(w => { window._authSession = { access_token: 'tok-' + w.emp, refresh_token: '', email: w.role + '@example.test', role: w.role, emp_id: w.emp }; return showManagerSecure(); }, GM);
await page.waitForSelector('#mgr-secure-body .seg-tabs', { timeout: 60000 });
await page.locator('#mgr-secure-body .seg-tab', { hasText: LANG === 'en' ? 'Annual performance (PL)' : '年間業績推移（PL）' }).first().click();
await page.waitForFunction(() => typeof _plaSrv !== 'undefined' && _plaSrv.st !== 'loading' && _plaSrv.st !== 'idle', null, { timeout: 60000, polling: 200 });

if (process.env.SEED === '1') {
  if (!SEED_DIR) throw new Error('SEED_DIR');
  const plan = JSON.parse(fs.readFileSync('' + SEED_DIR + '/plan.json', 'utf8'));
  const rows = JSON.parse(fs.readFileSync('' + SEED_DIR + '/pl_rows.json', 'utf8'));
  const meta = JSON.parse(fs.readFileSync('' + SEED_DIR + '/meta.json', 'utf8'));
  const r = await page.evaluate(async ({ plan, rows, meta }) => {
    const out = {};
    const p = await ssCall({ action: 'pl_plan_put2', year: 2026, base: 0, data: plan.data || plan, file: meta.planFile, sha: meta.planSha });
    out.plan = p && (p.ok ? 'ok' : JSON.stringify(p).slice(0, 200));
    const q = await ssCall({ action: 'pl_put2', rows, file: meta.plFile, sha: meta.plSha });
    out.put = q && (q.ok ? JSON.stringify(q.j.counts) : JSON.stringify(q).slice(0, 200));
    plaLoad(true);
    for (let i = 0; i < 100 && (_plaSrv.st === 'loading' || _plaSrv.st === 'idle'); i++) await new Promise(r => setTimeout(r, 200));
    const items = [];
    for (const m of _plaSrv.data.months) if (m.ym >= '2026-01' && m.ym <= '2026-11') { const s = plaSeen(m.store, m.ym); items.push({ store: m.store, ym: m.ym, final: true, mver: s.mver, cver: s.cver }); }
    const c = await plaConfirm(items, '1〜11 月を確定（手元の試し）');
    out.confirm = c + ' ' + items.length;
    for (let i = 0; i < 100 && (_plaSrv.st === 'loading' || _plaSrv.st === 'idle'); i++) await new Promise(r => setTimeout(r, 200));
    return out;
  }, { plan, rows, meta });
  console.log('seed', JSON.stringify(r));
  await sleep(1500);
}

const snaps = [];
async function snap(key, setup, modal) {
  await page.evaluate(setup);
  await sleep(modal ? 500 : 350);
  const s = await page.evaluate(m => {
    const el = m ? document.getElementById('modal-body') : document.getElementById('mgr-secure-body');
    const open = m ? document.getElementById('modal-overlay').classList.contains('open') : true;
    return { open, text: el ? el.innerText : '', html: el ? el.innerHTML : '' };
  }, !!modal);
  snaps.push({ key, ...s });
  if (modal) await page.evaluate(() => { try { closeModalDirect(); } catch (e) {} });
}
// 年間推移
const MEAS = ['sales', 'fl', 'cr', 'lr', 'noi', 'ni'], CHART = ['sales', 'gross', 'noi', 'ni'];
for (const g of ['m', 'q']) for (const me of MEAS) await snap(`trend/${g}/${me}`, `(function(){ _plaSub='trend'; _plaSelK=null; _plaSelC=null; _plaGran='${g}'; _plaMeas='${me}'; _secRerender(); })()`);
for (const ch of CHART) await snap(`trend/chart/${ch}`, `(function(){ _plaGran='m'; _plaMeas='sales'; _plaChart='${ch}'; _secRerender(); })()`);
await snap('trend/exclosed', `(function(){ _plaExClosed=true; _secRerender(); })()`);
await page.evaluate(() => { _plaExClosed = false; });
const keys = await page.evaluate(() => { const M = plaModel(2026); return ['ALL'].concat(M.rows.map(r => r.key)); });
for (const k of keys) for (const c of ['m0', 'm5', 'm10', 'm11', 'ytd', 'fy']) await snap(`trend/drill/${k}/${c}`, `(function(){ _plaGran='m'; _plaSelK='${k}'; _plaSelC='${c}'; _secRerender(); })()`);
for (const c of ['q0', 'q3']) await snap(`trend/drill/ALL/${c}`, `(function(){ _plaGran='q'; _plaSelK='ALL'; _plaSelC='${c}'; _secRerender(); })()`);
await page.evaluate(() => { _plaGran = 'm'; _plaSelK = null; _plaSelC = null; });
// PL表
const PT = ['overview', 'sales', 'cogs', 'cost', 'profit', 'store', 'month'];
const scopes = await page.evaluate(() => { try { return ['ALL'].concat((getStoresAll() || []).map(s => s.id)); } catch (e) { return ['ALL']; } });
for (const tb of PT) await snap(`table/${tb}`, `(function(){ _plaSub='table'; plSetTab('${tb}'); })()`);
for (const sc of scopes) for (const md of ['amt','pct']) for (const tb of ['cost', 'profit', 'sales']) await snap(`table/${tb}/${sc}/${md}`, `(function(){ _plaSub='table'; _plTab='${tb}'; _plTrendMode='${md}'; plSetScope('${sc}'); })()`);
await page.evaluate(() => { _plTrendMode='amt'; plSetScope('ALL'); plSetTab('month'); });
const months = await page.evaluate(() => { try { return [...new Set((plTrendMonths('ALL') || []).map(r => r.ym))]; } catch (e) { return []; } });
for (const ymv of months.slice(-4)) await snap(`table/cost/sel/${ymv}`, `(function(){ _plaSub='table'; _plTab='cost'; _plTrendYm='${ymv}'; _secRerender(); })()`);
const sids = await page.evaluate(() => (getStoresAll() || []).map(s => s.id));
for (const sid of sids) {
  for (const key of ['profit', 'fix', 'get', 'vc', 'sales', 'cogs', 'labor']) await snap(`modal/detail/${sid}/${key}`, `(function(){ _plaSub='table'; _plTab='month'; _secRerender(); try{ openPlDetailModal('${sid}','${key}'); }catch(e){ openModal('ERR '+e.message); } })()`, true);
  await snap(`modal/actual/${sid}`, `(function(){ try{ openPlActualModal('${sid}'); }catch(e){ openModal('ERR '+e.message); } })()`, true);
}
// 予算と目標
const MET = await page.evaluate(() => HQ_METRICS.map(x => x[0]));
for (const v of ['uni', 'list', 'setup']) for (const l of ['hq', 'store', 'act', 'diff']) await snap(`budget/${v}/${l}`, `(function(){ _plaSub='budget'; _hqView='${v}'; _hqLayer='${l}'; _secRerender(); })()`);
for (const mt of MET) await snap(`budget/uni/metric/${mt}`, `(function(){ _plaSub='budget'; _hqView='uni'; _hqLayer='hq'; _hqMetric='${mt}'; _secRerender(); })()`);
for (const sc of ['ALL'].concat(sids.slice(0, 3))) await snap(`budget/list/${sc}`, `(function(){ _plaSub='budget'; _hqView='list'; _hqScope='${sc}'; _secRerender(); })()`);
await snap('modal/hqplan', `(function(){ try{ openHqPlanModal('2026-03', (getStoresAll()[0]||{}).id); }catch(e){ openModal('ERR '+e.message); } })()`, true);
// 取込と明細
await snap('import', `(function(){ _plaSub='import'; _hqScope='ALL'; _secRerender(); })()`);
await snap('modal/plimport', `(function(){ openPlImport(); })()`, true);

fs.writeFileSync(OUT, JSON.stringify({ version, errors, snaps }));
console.log('version', version, 'snaps', snaps.length, 'errors', errors.length, errors.slice(0, 3));
await ctx.close();
