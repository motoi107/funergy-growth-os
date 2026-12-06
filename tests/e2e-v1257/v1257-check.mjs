// v1257（Moto さん 12/6）：本物の Chromium で ① 予実 › Daily の日の詳細 ② LaLa オープン準備 ④ 月次締めチェックリスト ③ 退職手続き中 → 復職・休職 を通常の画面操作で確かめる。
// 模擬サーバー（tests/perf/server.mjs・SS_REAL=1）と合成データだけ（本番にはつながない）。
//   node tests/e2e-v1257/data-v1257.mjs /tmp/gk/data.json /tmp/v1257/data.json
//   APP_DIR=/tmp/v1257/www DATA_FILE=/tmp/v1257/data.json VENDOR_DIR=… CERT_DIR=… SS_REAL=1 node tests/perf/server.mjs &
//   PHASE=before|after DATA=/tmp/v1257/data.json SHOTS=/tmp/v1257/shots node tests/e2e-v1257/v1257-check.mjs [/tmp/v1257/result-after.json]
// PHASE=before は前の版（v1256）の画面の写真だけ（比べるため）。after は全部を確かめる。
const tryMods = [process.env.PLAYWRIGHT_MODULE, 'playwright', '/opt/npm-tools/node_modules/playwright/index.mjs'].filter(Boolean);
let chromium = null;
for (const m of tryMods) { try { const mod = await import(m); if (mod.chromium) { chromium = mod.chromium; break; } } catch (e) { /* 次を試す */ } }
if (!chromium) throw new Error('Playwright が見つかりません');
import fs from 'node:fs';
for (const k of Object.keys(process.env)) if (/proxy/i.test(k)) delete process.env[k];
const APP = process.env.APP || 'http://localhost:8080/';
const SNAP = JSON.parse(fs.readFileSync(process.env.DATA || '/tmp/v1257/data.json', 'utf8'));
const LOGIN = SNAP.login;
const PHASE = process.env.PHASE || 'after';
const SHOTS = process.env.SHOTS || '';
const OUT = process.argv[2] || '';
const ARGS = ['--host-resolver-rules=MAP tgbhgxzehzeouopklhje.supabase.co 127.0.0.1, MAP cdn.jsdelivr.net 127.0.0.1, MAP api.open-meteo.com 127.0.0.1, MAP archive-api.open-meteo.com 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', '--ignore-certificate-errors'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const ok = (name, cond, info) => { results.push({ name, ok: !!cond, info }); console.log((cond ? 'OK  ' : 'NG  ') + name + (info !== undefined ? '  ' + JSON.stringify(info).slice(0, 400) : '')); };
const ctl = p => fetch(APP + p).then(r => r.text()).catch(() => '');
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const shot = async (page, name, opt) => { if (SHOTS) await page.screenshot(Object.assign({ path: `${SHOTS}/${PHASE}-${name}.png` }, opt || {})); };
await ctl('__reset');

async function open(tag, W, H, touch) {
  const dir = '/tmp/v1257-ctx-' + tag; fs.rmSync(dir, { recursive: true, force: true });
  const ctx = await chromium.launchPersistentContext(dir, { headless: true, args: ARGS, ignoreHTTPSErrors: true, viewport: { width: W, height: H }, isMobile: touch, hasTouch: touch, deviceScaleFactor: touch ? 2 : 1 });
  const page = ctx.pages()[0] || await ctx.newPage();
  const errors = []; page.on('pageerror', e => errors.push(String(e.message || e).slice(0, 200)));
  page.on('dialog', d => d.accept().catch(() => {}));
  return { ctx, page, errors };
}
async function login(page, who) {
  await page.goto(APP);
  await page.waitForFunction(() => document.querySelectorAll('#login-store-grid .store-btn').length > 2, null, { timeout: 120000 });
  await page.evaluate(() => setLang('ja'));
  await page.evaluate(() => loginPickLocation('OFFICE'));
  await page.locator('#login-name-grid .store-btn', { hasText: who }).first().click();
  const mail = await page.evaluate(() => { const m = document.getElementById('login-step-mail'); return !!(m && m.style.display !== 'none'); }).catch(() => false);
  if (mail) await page.click('#ml-pin');
  await page.fill('#login-pin-input', '1234'); await page.click('#login-pin-btn');
  await page.waitForFunction(() => { const a = document.getElementById('app-shell'); return a && getComputedStyle(a).display !== 'none' && document.getElementById('main-content').children.length > 0; }, null, { timeout: 120000, polling: 100 });
  await page.waitForFunction(() => window._heavyPending === false && !window._uxOpsBusy, null, { timeout: 120000, polling: 200 }).catch(() => {});
  await sleep(1200);
  // メールの認証（「在籍に戻す」と同じ）：模擬サーバーの auth-pin が答える。本物のメールのログインの代わり（試験だけ）
  await page.evaluate(() => { window.invInSession = () => ({ access_token: 'mock-email-session', refresh_token: 'mock-r' }); });
}
async function pickStore(page, sid) {
  await page.click('#topbar-store');
  await page.locator(`[onclick="switchStore('${sid}')"]`).first().click();
  await sleep(1000);
}

/* ================================================================ ① 予実 › Daily */
async function dailyMetrics(page) {
  return page.evaluate(() => {
    const r = el => el ? el.getBoundingClientRect() : null;
    const split = document.querySelector('.bud-day-split'), main = document.querySelector('.bud-day-main'), side = document.querySelector('.bud-day-side'), card = document.querySelector('.card.bud-dl');
    const cs = side ? getComputedStyle(side) : null;
    return { split: split && Math.round(r(split).width), main: main && Math.round(r(main).width), card: card && Math.round(r(card).width),
      side: side ? { w: Math.round(r(side).width), h: Math.round(r(side).height), top: Math.round(r(side).top), bottom: Math.round(r(side).bottom), pos: cs.position, text: side.innerText.replace(/\s+/g, ' ').slice(0, 120) } : null,
      vw: innerWidth, vh: innerHeight, pick: typeof _budDayPick !== 'undefined' ? _budDayPick : null,
      month: (document.querySelector('.card.bud-dl .card-title') || {}).innerText || '' };
  });
}
async function openDaily(page) {
  await pickStore(page, 'F01');
  await page.evaluate(() => { budgetTab = 'daily'; go('budget'); });
  await page.waitForSelector('.card.bud-dl table', { timeout: 60000 });
  await sleep(800);
}
async function rightEdge(page) {
  return page.evaluate(async () => {
    const card = document.querySelector('.card.bud-dl'); card.scrollLeft = card.scrollWidth;
    await new Promise(r => setTimeout(r, 200));
    const ths = [...card.querySelectorAll('table thead th')].filter(th => th.offsetParent !== null);
    const last = ths[ths.length - 1], cr = card.getBoundingClientRect(), lr = last.getBoundingClientRect();
    const out = { lastHead: last.innerText.trim(), lastRight: Math.round(lr.right), cardRight: Math.round(cr.right), cardLeft: Math.round(cr.left), scrolled: card.scrollLeft, max: card.scrollWidth - card.clientWidth, vw: innerWidth,
      editBtns: card.querySelectorAll('button[onclick^="openDailyActualModal"]').length };
    out.visible = lr.right <= cr.right + 1 && lr.left >= cr.left - 1 && lr.right <= innerWidth + 1;
    card.scrollLeft = 0;
    return out;
  });
}
const toList = page => page.evaluate(() => { const c = document.querySelector('.card.bud-dl'); const stk = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--stk')) || 52; window.scrollBy(0, c.getBoundingClientRect().top - stk - 12); });
async function dailyChecks(page, tag, W) {
  await openDaily(page);
  const m0 = await dailyMetrics(page);
  await toList(page); await sleep(300);
  await shot(page, 'daily-' + tag + '-initial', { fullPage: false });
  if (PHASE === 'before') { ok(`[before ${tag}] 前の版：選ぶ前から日の詳細の案内（${m0.side ? m0.side.w + 'px' : 'なし'}）`, true, m0); return; }
  ok(`① ${tag}：日を選ぶ前は「日の詳細」の案内カード・空き列が無い`, !m0.side && !/日を押すと、理由と確かめることを出します/.test(await page.innerText('#main-content')), m0);
  ok(`① ${tag}：日次一覧が使える幅いっぱい（一覧の幅＝区切りの幅）`, m0.main === m0.split && m0.card >= m0.split - 2, { main: m0.main, split: m0.split, card: m0.card });
  const e0 = await rightEdge(page);
  ok(`① ${tag}：表の右端の列（${e0.lastHead || '編集'}）まで見える（横に送ったとき）`, e0.visible && (e0.max <= 0 || e0.scrolled >= e0.max - 1), e0);
  // 日を選ぶ → 日の詳細
  const day = '2026-12-03';
  await page.locator(`.card.bud-dl td[onclick="budPickDay('${day}')"]`).first().click();
  await sleep(700);
  const m1 = await dailyMetrics(page);
  if (W > 900) { await toList(page); await sleep(300); }
  await shot(page, 'daily-' + tag + '-picked', { fullPage: false });
  ok(`① ${tag}：日を押すと、その日の詳細（予算・実績・理由）が出る`, !!(m1.side && /12月3日/.test(m1.side.text) && /予算/.test(m1.side.text) && /実績/.test(m1.side.text) && m1.pick === day), m1.side);
  if (W <= 900) ok(`① ${tag}：スマホは画面の下から出す（固定・画面の中）`, m1.side && m1.side.pos === 'fixed' && m1.side.bottom <= m1.vh && m1.side.top >= 0, m1.side);
  else ok(`① ${tag}：PC は一覧の右に出す`, m1.side && m1.side.pos === 'sticky' && m1.main < m1.split, { main: m1.main, side: m1.side && m1.side.w });
  await page.click('.bud-day-side .bud-dd-x');
  await sleep(600);
  const m2 = await dailyMetrics(page);
  ok(`① ${tag}：× で閉じると元の一覧（幅いっぱい）に戻る`, !m2.side && m2.main === m2.split && m2.pick === '', m2);
  // 月の切り替え（一覧のカードの ◀）：前の月を出し、その月の日を選び、戻ると閉じる
  await page.locator('.card.bud-dl .card-title button:has(i.ti-chevron-left)').first().click();
  await page.waitForFunction(() => /11月/.test((document.querySelector('.card.bud-dl .card-title') || {}).innerText || ''), null, { timeout: 60000 });
  await sleep(800);
  const nRowsNov = await page.locator('.card.bud-dl tbody tr:not([hidden])').count();
  await page.locator(`.card.bud-dl td[onclick="budPickDay('2026-11-10')"]`).first().click(); await sleep(600);
  const m3 = await dailyMetrics(page);
  ok(`① ${tag}：月の切り替え（前の月）：一覧が出て、その月の日も選べる`, nRowsNov >= 28 && !!(m3.side && /11月10日/.test(m3.side.text)), { rows: nRowsNov, side: m3.side && m3.side.text });
  // スマホは日の詳細が画面の下を覆うので、PC は開いたまま・スマホは閉じてから月を戻す（どちらも戻した月では閉じている）
  if (W <= 900) { await page.click('.bud-day-side .bud-dd-x'); await sleep(500); }
  await page.locator('.card.bud-dl .card-title button:has(i.ti-chevron-right)').first().click();
  await page.waitForFunction(() => /12月/.test((document.querySelector('.card.bud-dl .card-title') || {}).innerText || ''), null, { timeout: 60000 });
  await sleep(800);
  const m4 = await dailyMetrics(page);
  ok(`① ${tag}：月を戻すと、前の月の日の詳細は閉じて幅いっぱい`, !m4.side && m4.pick === '' && m4.main === m4.split, m4);
  // 絞り込み（要確認の日だけ）
  const allRows = await page.locator('.card.bud-dl tbody tr:not(.bud-fold):not([hidden])').count();
  await page.locator('.bud-checks button', { hasText: '要確認の日だけ' }).click(); await sleep(700);
  const needRows = await page.locator('.card.bud-dl tbody tr:not(.bud-fold):not([hidden])').count();
  const firstNeed = await page.locator('.card.bud-dl tbody tr:not(.bud-fold):not([hidden]) td[onclick^="budPickDay"]').first().getAttribute('onclick').catch(() => null);
  let m5 = null;
  if (firstNeed) { await page.locator(`.card.bud-dl td[onclick="${firstNeed}"]`).first().click(); await sleep(600); m5 = await dailyMetrics(page); }
  ok(`① ${tag}：絞り込み（要確認の日だけ）で行が減り、その日の詳細も開ける`, needRows < allRows && (!firstNeed || !!(m5 && m5.side)), { allRows, needRows, side: m5 && m5.side && m5.side.text });
  if (m5 && m5.side) { await page.click('.bud-day-side .bud-dd-x'); await sleep(500); }
  await page.locator('.bud-checks button', { hasText: '要確認の日だけ' }).click(); await sleep(700);
  // 行の編集（表の行の ✎）：実績を直して保存 → 表に出る
  const val = W <= 900 ? '2468.5' : '1357.25';
  await page.locator(`.card.bud-dl button[onclick^="openDailyActualModal('F01','2026-12-02'"]`).first().click();
  await page.waitForSelector('#da-actual', { timeout: 20000 });
  await page.fill('#da-actual', val);
  await page.locator('.modal button', { hasText: '保存' }).last().click();
  await sleep(2500);
  const rowTxt = await page.evaluate(() => { const td = document.querySelector(".card.bud-dl td[onclick=\"budPickDay('2026-12-02')\"]"); return td ? td.parentElement.innerText.replace(/\s+/g, ' ') : ''; });
  const want = Number(val).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  ok(`① ${tag}：行の編集（✎）で直した実績が一覧に出る`, rowTxt.includes(want), { rowTxt: rowTxt.slice(0, 120), want });
  // 詳細の「この日の実績を直す」も同じ画面
  await page.locator(`.card.bud-dl td[onclick="budPickDay('2026-12-02')"]`).first().click(); await sleep(600);
  await page.locator('.bud-day-side button', { hasText: 'この日の実績を直す' }).click();
  const modalOk = await page.waitForSelector('#da-actual', { timeout: 10000 }).then(() => true).catch(() => false);
  const v2 = modalOk ? await page.inputValue('#da-actual') : '';
  ok(`① ${tag}：日の詳細の「この日の実績を直す」で同じ入力画面が開く`, modalOk && Number(v2) === Number(val), { v2 });
  await page.evaluate(() => closeModalDirect()); await sleep(300);
  if (await page.locator('.bud-day-side .bud-dd-x').count()) { await page.click('.bud-day-side .bud-dd-x'); await sleep(400); }
  const e1 = await rightEdge(page);
  ok(`① ${tag}：直したあとも右端の列まで見える`, e1.visible, e1);
}

/* ================================================================ ② LaLa ④ 月次締め */
async function navChecks(page) {
  const n = await page.evaluate(() => ({ item: NAV_ITEMS.some(i => i.id === 'lala'), inMenu: groupsForRole().some(g => (g.children || []).includes('lala')), text: document.body.innerText.includes('LaLa オープン準備') }));
  await page.evaluate(() => go('tasks')); await sleep(1500);
  await shot(page, 'workcenter-nav', { fullPage: false });
  const navTxt = await page.evaluate(() => (document.querySelector('#sidebar') || document.querySelector('nav') || document.body).innerText.replace(/\s+/g, ' ').slice(0, 2000));
  if (PHASE === 'before') { ok('[before] 前の版：ワークセンターに「LaLa オープン準備」', n.item && n.inMenu, n); return; }
  ok('② タブ・メニューに「LaLa オープン準備」が無い', !n.item && !n.inMenu && !/LaLa オープン準備/.test(navTxt), n);
  await page.evaluate(() => go('lala')); await sleep(1500);
  const r = await page.evaluate(() => ({ page: curPage, timer: !!_lalaPollTimer, text: document.getElementById('main-content').innerText.slice(0, 60) }));
  ok('② 古いリンク・記憶（go(\'lala\')）は有効な画面（ワークセンター）へ戻る', r.page === 'tasks' && !r.timer, r);
  const st = await page.evaluate(() => ({ f06: (STORES.find(s => s.id === 'F06') || {}).name || '' }));
  ok('② LaLa の店（F06）の情報は残る', !!st.f06, st);
}
async function acctChecks(page) {
  await page.evaluate(() => { _acCat = 'dash'; go('acct_center'); }); await sleep(2000);
  await shot(page, 'acct-home', { fullPage: true });
  const txt = await page.innerText('#main-content');
  if (PHASE === 'before') { ok('[before] 前の版：経理センターに月次締めチェックリスト', /月次締めチェックリスト/.test(txt)); return; }
  ok('④ 経理センターのホームに「月次締めチェックリスト」（カード・件数）が無い', !/月次締めチェックリスト|締めが未完了|締め・出力/.test(txt), txt.slice(0, 200));
  ok('④ ホームに空の枠が残っていない（出力・取り込みと採用事務はある）', /出力・取り込み/.test(txt) && /採用事務/.test(txt) && !(await page.evaluate(() => [...document.querySelectorAll('.ac-home-grp .card')].some(c => !c.innerText.trim()))));
  const tabs = await page.evaluate(() => AC_TABS.map(c => c.id));
  const bad = [];
  for (const id of tabs) {
    await page.evaluate(i => acSetCat(i), id); await sleep(1200);
    const tx = await page.innerText('#main-content');
    if (!tx.trim() || /月次締めチェックリスト/.test(tx)) bad.push(id);
  }
  ok('④ 経理センターのほかのタブ（勤怠・経理出力など）は開ける', bad.length === 0, { tabs, bad });
  await page.evaluate(() => { go('office_mgr'); }); await sleep(800);
  await page.evaluate(() => { try { setOfficeMgrTab('attend'); } catch (e) {} }); await sleep(1500);
  const at = await page.innerText('#main-content');
  ok('④ 勤怠確認（Office）は使える', at.trim().length > 50, at.slice(0, 80));
  await page.evaluate(() => { try { setOfficeMgrTab('export'); } catch (e) {} }); await sleep(1200);
  const ex = await page.innerText('#main-content');
  ok('④ 出力センター（経理出力）は使える', /給与|Tip|経理区分/.test(ex), ex.slice(0, 80));
  const ec = await page.evaluate(() => (typeof ecCollect === 'function' ? ecCollect() : []).filter(x => x.cat === '月次締め').length);
  ok('④ 自動チェックに「月次締め」の未完了が出ない', ec === 0, { ec });
  const keep = await page.evaluate(async () => { const r = await fetch(SUPABASE_URL + '/rest/v1/app_state?select=key,value&key=in.(lala_tasks,office_close)', { headers: supaHeaders() }); return r.ok ? (await r.json()).map(x => x.key + ':' + JSON.stringify(x.value).length) : ['err ' + r.status]; });
  ok('②④ LaLa の準備の記録（lala_tasks）・前の月締めの記録（office_close）は残る', keep.length === 2 && keep.every(k => !/^err/.test(k)), keep);
}

/* ================================================================ ③ 復職・休職 */
const PEOPLE = { A: 'Test Return A', B: 'Test Leave B', C: 'Test Request C', D: 'Test Retry D', E: 'Test Nochange E' };
async function openStaff(page) {
  await page.evaluate(() => { try { empFilter = 'all'; empStoreFilter = 'all'; empSearchQ = ''; } catch (e) {} go('staff_master'); });
  await page.waitForSelector(PHASE === 'before' ? '.sm-chk' : '[data-ob-card]', { timeout: 60000 }); await sleep(800);
}
async function staffState(page) {
  return page.evaluate(P => {
    const card = document.querySelector('[data-ob-card]');
    const list = [...card.querySelectorAll('div[style*="border-bottom"]')].map(d => d.innerText.replace(/\s+/g, ' '));
    const inList = n => list.some(t => t.includes(n));
    // 従業員マスターの一覧（PC は表の行 tr.sm-row・スマホはカード .staff-item）に出ている状態の札
    const tagOf = n => { const e = getEmployees().find(x => x.name === n); const it = (e && document.querySelector('tr.sm-row[data-eid="' + e.id + '"]')) || [...document.querySelectorAll('.staff-item')].find(x => x.innerText.includes(n)); if (!it) return null; const tg = [...it.querySelectorAll('.tag')].map(t => t.innerText.trim()).find(t => ['在籍', '休職', '退職', '研修中'].includes(t)); return tg || null; };
    const emp = n => { const e = getEmployees().find(x => x.name === n); return e ? { status: e.status, resignDate: e.resignDate || '', os: !!e.osDisabled } : null; };
    const ob = n => { const o = getOffboardings().find(x => x.empName === n); return o ? { status: o.status, to: o.resolution && o.resolution.to, state: o.resolution && o.resolution.state, by: o.resolution && o.resolution.by, at: o.resolution && (o.resolution.doneAt || o.resolution.at), checklist: (o.checklist || []).length } : null; };
    const out = { head: (document.querySelector('.section-sub') || {}).innerText || '', count: ((card.querySelector('.card-title .tag') || {}).innerText || '0件'),
      pending: !!card.querySelector('[data-ob-rs-pending]'), pendingText: ((card.querySelector('[data-ob-rs-pending]') || {}).innerText || '').replace(/\s+/g, ' '),
      history: ((card.querySelector('[data-ob-rs-history]') || {}).textContent || '').replace(/\s+/g, ' ') };
    Object.entries(P).forEach(([k, n]) => { out[k] = { inList: inList(n), tag: tagOf(n), emp: emp(n), ob: ob(n) }; });
    return out;
  }, PEOPLE);
}
async function resolveVia(page, name, to) {
  const row = page.locator('[data-ob-card] div[style*="border-bottom"]', { hasText: name }).first();
  await row.locator('button[data-ob-rs-btn]').click();
  await page.waitForSelector('input[name="ob-rs"]', { timeout: 10000 });
  await page.locator(`input[name="ob-rs"][value="${to}"]`).check();
  await page.click('#ob-rs-save');
  await page.waitForFunction(() => !document.getElementById('ob-rs-save') || !document.getElementById('ob-rs-save').dataset._busy, null, { timeout: 30000 }).catch(() => {});
  await sleep(1500);
  return page.evaluate(() => ((document.getElementById('ux-toasts') || {}).innerText || '').replace(/\s+/g, ' ').slice(0, 300));
}
async function offboardChecks(page) {
  await openStaff(page);
  await shot(page, 'offboard-list', { fullPage: false });
  if (PHASE === 'before') { ok('[before] 前の版：退職手続きの一覧（復職・休職のボタンは無い）', !(await page.locator('[data-ob-rs-btn]').count())); return; }
  const s0 = await staffState(page);
  ok('③ 準備：5 人が退職手続き中（4 人は退職・1 人は承認待ち）', ['A', 'B', 'C', 'D', 'E'].every(k => s0[k].inList) && s0.A.emp.status === '退職' && s0.C.emp.status === '在籍', { count: s0.count, head: s0.head });
  // 1) 保存の失敗（記録を送れない）：何も変わらない
  await ctl('__wfail?path=/rest/v1/app_state&n=40&status=503');
  const tE = await resolveVia(page, PEOPLE.E, '復職');
  await ctl('__wfail?path=/rest/v1/app_state&n=0');
  await page.evaluate(() => { try { closeModalDirect(); } catch (e) {} renderPage('staff_master'); }); await sleep(800);
  const s1 = await staffState(page);
  ok('③ 保存に失敗したら何も変えない（E は手続き中のまま・従業員マスターも退職のまま）', s1.E.inList && s1.E.emp.status === '退職' && s1.E.ob.status === '進行中' && !s1.E.ob.to && s1.E.tag === '退職', { toast: tE, E: s1.E });
  // 2) A：退職手続き中 → 復職
  const tA = await resolveVia(page, PEOPLE.A, '復職');
  await shot(page, 'offboard-after-return', { fullPage: false });
  const s2 = await staffState(page);
  ok('③ A：退職手続き中 → 復職（同じ ID のまま在籍・退職予定日なし・一覧から外れる・記録は取消＋誰が・いつ）', !s2.A.inList && s2.A.emp.status === '在籍' && s2.A.emp.resignDate === '' && !s2.A.emp.os && s2.A.tag === '在籍'
    && s2.A.ob.status === '取消' && s2.A.ob.to === '復職' && s2.A.ob.state === 'done' && s2.A.ob.by === LOGIN.gm && s2.A.ob.checklist === 2, { toast: tA, A: s2.A });
  // 3) B（OS 無効まで進んだ人）：→ 休職
  const tB = await resolveVia(page, PEOPLE.B, '休職');
  const s3 = await staffState(page);
  ok('③ B：退職手続き中 → 休職（同じ ID のまま休職・ログイン停止も外れる・一覧から外れる）', !s3.B.inList && s3.B.emp.status === '休職' && !s3.B.emp.os && s3.B.emp.resignDate === '' && s3.B.tag === '休職' && s3.B.ob.to === '休職' && s3.B.ob.state === 'done', { toast: tB, B: s3.B });
  ok('③ 件数：従業員マスターの在籍・退職の数と「うち休職」に出る', /うち休職 1名/.test(s3.head), s3.head);
  // 4) C（承認待ち・在籍のまま）：→ 休職。承認待ちの申請は取り下げ
  const tC = await resolveVia(page, PEOPLE.C, '休職');
  const s4 = await staffState(page);
  const apC = await page.evaluate(() => { const a = (ls('approvals', []) || []).find(x => x.ref === 'obT3'); return a ? a.status : null; });
  ok('③ C：承認待ちの退職 → 休職（申請は取り下げ・一覧から外れる）', !s4.C.inList && s4.C.emp.status === '休職' && s4.C.ob.status === '取消' && s4.C.ob.from !== null && apC === 'withdrawn', { toast: tC, C: s4.C, approval: apC });
  // 5) D：在籍に戻したあと、休職の保存に失敗 → 途中（一覧と従業員マスターは食い違わない）→ 続ける
  await ctl('__wfail?path=/rest/v1/employees&n=60&status=503');
  const tD = await resolveVia(page, PEOPLE.D, '休職');
  await ctl('__wfail?path=/rest/v1/employees&n=0');
  await page.evaluate(() => { try { closeModalDirect(); } catch (e) {} renderPage('staff_master'); }); await sleep(800);
  const s5 = await staffState(page);
  await shot(page, 'offboard-pending', { fullPage: false });
  ok('③ 失敗：D は退職手続き中の一覧から外れ、従業員マスターは在籍（退職ではない）・「変更が途中の人」に出る', !s5.D.inList && s5.D.emp.status !== '退職' && s5.D.tag !== '退職' && s5.D.ob.status === '取消' && s5.D.ob.state === 'pending' && /Test Retry D/.test(s5.pendingText), { toast: tD, D: s5.D, pending: s5.pendingText.slice(0, 120) });
  await page.locator('[data-ob-rs-pending] button', { hasText: '続ける' }).first().click();
  await page.waitForSelector('#ob-rs-save', { timeout: 10000 });
  const pre = await page.evaluate(() => (document.querySelector('input[name="ob-rs"]:checked') || {}).value || '');
  await page.click('#ob-rs-save');
  await page.waitForFunction(() => { const o = getOffboardings().find(x => x.empName === 'Test Retry D'); return o && o.resolution && o.resolution.state === 'done' && !document.getElementById('ob-rs-save'); }, null, { timeout: 30000 }).catch(() => {});
  await sleep(800);
  const s6 = await staffState(page);
  ok('③ 続ける：D は休職になり、変更は「済」', pre === '休職' && s6.D.emp.status === '休職' && s6.D.ob.state === 'done' && !s6.pending, { pre, D: s6.D });
  // E を仕上げる（今度は通る）
  await resolveVia(page, PEOPLE.E, '復職');
  const s7 = await staffState(page);
  ok('③ E：もう一度押すと復職になる', s7.E.emp.status === '在籍' && !s7.E.inList, s7.E);
  ok('③ 退職手続きの件数は 0 件・履歴に誰が・いつ・何に変えたかが出る', !s7.A.inList && !s7.B.inList && !s7.C.inList && !s7.D.inList && !s7.E.inList && /Test Return A[\s\S]*復職/.test(s7.history) && /Test Leave B[\s\S]*休職/.test(s7.history) && s7.history.includes(LOGIN.gm), { count: s7.count, history: s7.history.slice(0, 300) });
  await page.locator('[data-ob-card] details[data-ob-rs-history] summary').click(); await sleep(400);
  await shot(page, 'offboard-history', { fullPage: false });
  // 記録を開く：チェック・清算はそのまま、誰が・いつ・何に
  await page.locator('[data-ob-rs-history] button', { hasText: '記録' }).first().click(); await sleep(600);
  const rec = await page.evaluate(() => (document.querySelector('.modal') || document.body).innerText.replace(/\s+/g, ' ').slice(0, 400));
  ok('③ 記録を開くと、チェック・清算はそのまま、変更（誰が・いつ・何に）が出る', /手続きチェックリスト/.test(rec) && /制服の返却/.test(rec) && /退職手続き → (復職|休職)（取消）/.test(rec) && rec.includes(LOGIN.gm), rec.slice(0, 200));
  await page.evaluate(() => closeModalDirect());
  // 完了・アカウント停止はもうできない（取消の記録）
  const after = await page.evaluate(() => { const o = getOffboardings().find(x => x.empName === 'Test Return A'); return { canEdit: offboardCanEdit(o), canResolve: _obResolveOpen(o) }; });
  ok('③ 取消の記録は、あとから退職確定・アカウント停止・もう一度の変更ができない', !after.canEdit && !after.canResolve, after);
  // 承認待ちだった C の申請を、あとから承認しても退職にならない
  await page.evaluate(async () => { const a = (ls('approvals', []) || []).find(x => x.ref === 'obT3'); if (a) { a.status = 'pending'; lsSet('approvals', ls('approvals', []).map(x => x.id === a.id ? a : x)); } try { await approveItem(a.id, 'approved', null, { fresh: true }); } catch (e) {} });
  await sleep(1500);
  const cAfter = await page.evaluate(() => { const e = getEmployees().find(x => x.name === 'Test Request C'); const o = getOffboardings().find(x => x.empName === 'Test Request C'); return { emp: e && e.status, ob: o && o.status }; });
  ok('③ 取消のあとで退職の申請を承認しても、退職にならない', cAfter.emp === '休職' && cAfter.ob === '取消', cAfter);
}
async function persistChecks(page, label) {
  await openStaff(page);
  const s = await staffState(page);
  ok(`③ ${label}：復職・休職が残る（一覧・従業員マスター・件数）`, s.A.emp.status === '在籍' && s.B.emp.status === '休職' && s.C.emp.status === '休職' && s.D.emp.status === '休職' && s.E.emp.status === '在籍'
    && ['A', 'B', 'C', 'D', 'E'].every(k => !s[k].inList) && s.A.tag === '在籍' && s.B.tag === '休職' && /うち休職 3名/.test(s.head) && /Test Return A/.test(s.history), { head: s.head, A: s.A.emp, B: s.B.emp, history: s.history.slice(0, 160) });
}

/* ================================================================ 実行 */
const pc = await open('pc', 1440, 900, false);
await login(pc.page, LOGIN.gm);
await dailyChecks(pc.page, 'PC 1440×900', 1440);
await navChecks(pc.page);
await acctChecks(pc.page);
await offboardChecks(pc.page);
if (PHASE === 'after') {
  // 読み込み直し
  await pc.page.reload(); await sleep(2000);
  const needLogin = await pc.page.evaluate(() => { const a = document.getElementById('app-shell'); return !(a && getComputedStyle(a).display !== 'none'); });
  if (needLogin) await login(pc.page, LOGIN.gm);
  await persistChecks(pc.page, '読み込み直し');
  ok('PC：ページの例外なし', pc.errors.length === 0, pc.errors.slice(0, 3));
}
await pc.ctx.close();
// スマホ（別の端末・CEO）
const sp = await open('sp', 390, 844, true);
await login(sp.page, LOGIN.ceo);
await dailyChecks(sp.page, 'スマホ 390×844', 390);
if (PHASE === 'after') {
  await persistChecks(sp.page, '別の端末（スマホ・CEO）');
  await shot(sp.page, 'offboard-sp', { fullPage: false });
  ok('スマホ：ページの例外なし', sp.errors.length === 0, sp.errors.slice(0, 3));
} else {
  await shot(sp.page, 'offboard-sp', { fullPage: false });
}
await sp.ctx.close();
const pass = results.filter(r => r.ok).length;
console.log(`\n${PHASE}: ${pass}/${results.length}`);
if (OUT) fs.writeFileSync(OUT, JSON.stringify({ phase: PHASE, pass, total: results.length, results }, null, 1));
process.exit(results.every(r => r.ok) ? 0 : 1);
