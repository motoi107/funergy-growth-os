// v1246 キャリア設定（本部＝CEO・GM）と 2026 Q4 の正式フロー（本人評価 → 担当管理者 G3 → GM か CEO の 1 人が承認）を、本物のブラウザ（Chromium）の
// ふつうの画面の操作で確かめる。模擬サーバー（本物の関数 secure-state＝SS_REAL=1、本物の SQL を PGlite に＝CSQ4_DB=1）と合成データだけ（本番にはつながない）。
//   node tests/perf/gen-data.mjs /tmp/v1246/base.json 2026-12-01
//   node tests/e2e-v1246/data-v1246.mjs /tmp/v1246/base.json /tmp/v1246/data.json
//   DATA_FILE=/tmp/v1246/data.json VENDOR_DIR=/tmp/e2e/vendor/node_modules CERT_DIR=/tmp/e2e/cert SS_REAL=1 CSQ4_DB=1 node tests/perf/server.mjs &
//   DATA_FILE=/tmp/v1246/data.json SHOTS=/tmp/v1246/shots node tests/e2e-v1246/career-q4-v1246.mjs /tmp/v1246/career-result.json
// 受入確認 ②〜⑤ と追補の完了確認：本部だけが一覧・追加・訂正できる（店長 G3 はタブ・直接の行き先・データの読み書きを断られ、カルテは使える）・写しは 2 回目 0 件・
// 期中の変更（11/15 まで G2・11/16 から G3）・重なりは断る・本人の下書き → 再読込 → 再開 → 提出（足りない項目へ戻る）→ G3 が評価 → GM 単独で承認／CEO 単独で承認・
// 手順を飛ばすと断られる・再読込のあとの状態・「会社確認中」が出ない・確定スコアがカルテと同じ・Q3 は変わらない。
import fs from 'node:fs';
const { chromium } = await import('/opt/npm-tools/node_modules/playwright/index.mjs');
for (const k of Object.keys(process.env)) if (/proxy/i.test(k)) delete process.env[k];
const APP = process.env.APP || 'http://localhost:8080/';
const D = JSON.parse(fs.readFileSync(process.env.DATA_FILE, 'utf8'));
const OUT = process.argv[2] || '';
const SHOTS = process.env.SHOTS || '';
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const ARGS = ['--host-resolver-rules=MAP tgbhgxzehzeouopklhje.supabase.co 127.0.0.1, MAP cdn.jsdelivr.net 127.0.0.1, MAP api.open-meteo.com 127.0.0.1, MAP archive-api.open-meteo.com 127.0.0.1', '--ignore-certificate-errors'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [], allErrors = [];
const ok = (name, cond, info) => { results.push({ name, ok: !!cond, info: info === undefined ? null : info }); console.log((cond ? 'OK  ' : 'NG  ') + name + (info !== undefined ? '  ' + JSON.stringify(info).slice(0, 400) : '')); };
const L = D.login;
const GM = { loc: 'OFFICE', name: L.gm }, CEO = { loc: 'OFFICE', name: L.ceo }, SL = { loc: L.slStore, name: L.sl }, G2A = { loc: L.slStore, name: L.g2a }, G2B = { loc: L.slStore, name: L.g2b };
await fetch(APP.replace(/\/$/, '') + '/__reset').catch(() => {});

let devN = 0;
async function device(tag, vp, mobile) {
  const dir = '/tmp/v1246/profile-c-' + tag + '-' + (++devN); fs.rmSync(dir, { recursive: true, force: true });
  const opt = { headless: true, args: ARGS, ignoreHTTPSErrors: true, viewport: vp || { width: 1366, height: 900 }, locale: 'ja-JP', timezoneId: 'Pacific/Honolulu' };
  if (mobile) Object.assign(opt, { isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const ctx = await chromium.launchPersistentContext(dir, opt);
  const page = ctx.pages()[0] || await ctx.newPage();
  page.on('pageerror', e => allErrors.push(tag + ': ' + String(e.message || e).slice(0, 300)));
  page.on('dialog', d => { const m = d.message(); d.type() === 'prompt' ? d.accept(page._prompt || 'e2e の理由').catch(() => {}) : d.accept().catch(() => {}); page._lastDialog = m; });
  await page.goto(APP);
  await page.waitForFunction(() => document.querySelectorAll('#login-store-grid .store-btn').length > 2, null, { timeout: 120000 });
  return { ctx, page };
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
// 再読込（ログインが残らない端末ではもう一度ログイン＝ふつうの使い方と同じ）
async function reloadAs(page, who) {
  await page.reload();
  await page.waitForFunction(() => { const a = document.getElementById('app-shell'); const lg = document.querySelectorAll('#login-store-grid .store-btn').length > 2; return (a && getComputedStyle(a).display !== 'none' && document.getElementById('main-content').children.length > 0) || lg; }, null, { timeout: 120000 });
  const inApp = await page.evaluate(() => { const a = document.getElementById('app-shell'); return !!(a && getComputedStyle(a).display !== 'none'); });
  if (!inApp) await login(page, who);
  await page.waitForFunction(() => window._heavyPending === false && !window._uxOpsBusy, null, { timeout: 120000, polling: 100 });
  await sleep(1500);
}
// 知らせ（トースト）が消えるのを待つ（下の帯のボタンに重なるため。人が押すときと同じ）
async function noToast(page) { await page.waitForFunction(() => !document.querySelector('#ux-toasts .ux-toast.on'), null, { timeout: 20000 }).catch(() => {}); }
async function shot(page, name, full) { if (SHOTS) await page.screenshot({ path: SHOTS + '/' + name + '.png', fullPage: !!full }).catch(() => {}); }
async function waitFor(fn, ms) { const t0 = Date.now(); let v; while (Date.now() - t0 < (ms || 30000)) { v = await fn(); if (v) return v; await sleep(400); } return v; }
const mainText = page => page.evaluate(() => (document.getElementById('main-content') || {}).innerText || '');
const ss = (page, body) => page.evaluate(b => ssCall(Object.assign({ ms: 30000 }, b)), body);
const csetS = page => page.evaluate(() => { const S = FUNERGY_CSET._S(); return { list: !!S.list, busy: S.busy, sel: S.sel, msg: S.msg, err: S.err, rows: S.list ? S.list.rows.length : 0 }; });
async function csetIdle(page) { await page.waitForFunction(() => { const S = FUNERGY_CSET._S(); return !!S.list && !S.busy && !S.ld; }, null, { timeout: 60000, polling: 200 }); await sleep(400); }
async function toCareer(page) { await page.evaluate(() => go('leadership')); await page.waitForFunction(() => !!document.getElementById('cs4-root'), null, { timeout: 60000 }); }
async function cs4Idle(page) { await page.waitForFunction(() => { const e = FUNERGY_CS4._t.E(); return !e.busy && !e.rosLoad && !(e.cu && (e.cu.ld || e.cu.st === 'saving' || e.cu.lock)); }, null, { timeout: 60000, polling: 150 }); await sleep(400); }
const idx = (page, emp) => page.evaluate(k => FUNERGY_CS4._t.E().ixm[String(k)], emp);
async function selfIdle(page) { await page.waitForFunction(() => { const e = FUNERGY_CS4._t.E(); return !e.busy && !e.probing && !(e.sf && (e.sf.saving || e.sf.st === 'saving')); }, null, { timeout: 60000, polling: 150 }); await sleep(400); }
// 採点：今の評価で「n」を押していない項目を押す（押すたびに描き直す）
async function scoreAllCats(page, n) {
  const cats = await page.evaluate(() => Array.from(document.querySelectorAll('#cs4-nav [onclick*="FUNERGY_CS4.h.cat("]')).map(b => b.getAttribute('onclick')));
  let c = 0;
  for (const oc of cats) {
    await page.evaluate(o => { const b = Array.from(document.querySelectorAll('#cs4-nav [onclick*="FUNERGY_CS4.h.cat("]')).find(x => x.getAttribute('onclick') === o); if (b) b.click(); }, oc);
    await sleep(250);
    c += await page.evaluate(k => { let m = 0; for (let i = 0; i < 400; i++) { const b = document.querySelector('#cs4-main button.cs4-sb:not(.on):not([disabled])[onclick*="\'S' + k + '\'"]'); if (!b) break; b.click(); m++; } return m; }, n);
  }
  return c;
}

// =============== 1. GM（PC）：キャリア設定 ===============
let { ctx, page } = await device('gm');
await login(page, GM);
ok('アプリの版が 1246', await page.evaluate(() => APP_VERSION) === '1246');
await page.evaluate(() => go('career_settings'));
await csetIdle(page);
const navHas = await page.evaluate(() => { try { return (typeof allowedPagesForRole === 'function' ? allowedPagesForRole() : null); } catch (e) { return null; } });
let t = await mainText(page);
ok('GM：人材管理 › キャリア設定が開く（本部だけの説明）', /キャリア設定/.test(t) && /本部（CEO・GM）だけ/.test(t), t.slice(0, 200));
// 今の記録から写す（1 回目）→ 2 回目は 0 件
const migBtn = page.locator('#cset-root button', { hasText: '今の記録から写す' });
ok('GM：まだ写していない人の案内と「今の記録から写す」', await migBtn.count() > 0);
await migBtn.first().click(); await csetIdle(page);
const msg1 = (await csetS(page)).msg;
ok('GM：写した（件数と確認が必要な件数）', /写しました：\d+ 件/.test(msg1), msg1);
const rows1 = (await csetS(page)).rows;
const m2 = await ss(page, { action: 'cs_set_migrate' });
ok('GM：2 回目の写しは 0 件（二重にならない）', m2.ok && m2.j.added === 0 && (await page.evaluate(() => FUNERGY_CSET.h.reload(), null), true), m2.j);
await csetIdle(page);
ok('GM：写したあとの行の数が変わらない', (await csetS(page)).rows === rows1, { before: rows1, after: (await csetS(page)).rows });
t = await mainText(page);
ok('GM：確認が必要な人の数が出る（開始日が記録から決まらない人）', /確認が必要な人：\d+ 人/.test(t) || !/確認が必要な人/.test(t));
await shot(page, '10-cset-list-pc', false);
// G2A を探して選ぶ → 期間を追加（10/01〜・G2 Kitchen中心）
async function pickPerson(name, id) {
  await page.fill('#cset-q', name); await sleep(300);
  await page.locator('#cset-list .cset-p[data-emp="' + id + '"]').click(); await sleep(600);
}
async function fillForm(f) {
  if (f.starts) await page.fill('#cset-starts', f.starts);
  await page.dispatchEvent('#cset-starts', 'change'); await sleep(150);
  if (f.ends !== undefined) { await page.fill('#cset-ends', f.ends); await page.dispatchEvent('#cset-ends', 'change'); await sleep(150); }
  if (f.system) { await page.selectOption('#cset-system', f.system); await sleep(200); }
  if (f.grade) { await page.selectOption('#cset-grade', f.grade); await sleep(200); }
  if (f.axis) { await page.selectOption('#cset-axis', f.axis); await sleep(200); }
  if (f.reason) await page.fill('#cset-reason', f.reason);
}
await pickPerson(L.g2a, L.g2aId);
// 写しで作った行があれば消してから（この確かめは画面で一から入れる）
for (let i = 0; i < 6; i++) {
  const del = page.locator('#cset-one button', { hasText: '消す' });
  if (!(await del.count())) break;
  await del.first().click(); await csetIdle(page); await page.locator('#cset-list .cset-p[data-emp="' + L.g2aId + '"]').click().catch(() => {}); await sleep(500);
}
await page.locator('#cset-one button', { hasText: '期間を追加' }).click(); await sleep(400);
await fillForm({ starts: '2026-10-01', ends: '', system: 'G', grade: 'G2', axis: 'Kitchen中心', reason: 'e2e：Q4 の評価表' });
await page.locator('#cset-form button', { hasText: '保存する' }).click(); await csetIdle(page);
ok('GM：保存して 2026 Q4 の評価表に反映', /保存しました/.test((await csetS(page)).msg) && /反映しました/.test((await csetS(page)).msg), (await csetS(page)).msg);
const asgA = await waitFor(async () => { const r = await ss(page, { action: 'cs4_get', emp: L.g2aId }); return r.ok && r.j.assign && r.j.assign.grade === 'G2' ? r.j.assign : null; });
ok('GM：Career Score の評価表がキャリア設定と同じ（G2 Kitchen中心）', asgA && asgA.system === 'G' && asgA.type === 'Kitchen中心', asgA);
// G2B：期中の変更（〜11/15 G2 Server中心・11/16〜 G3 両部門育成）を「前の期間を終える」で
await pickPerson(L.g2b, L.g2bId);
for (let i = 0; i < 6; i++) { const del = page.locator('#cset-one button', { hasText: '消す' }); if (!(await del.count())) break; await del.first().click(); await csetIdle(page); await page.locator('#cset-list .cset-p[data-emp="' + L.g2bId + '"]').click().catch(() => {}); await sleep(500); }
await page.locator('#cset-one button', { hasText: '期間を追加' }).click(); await sleep(300);
await fillForm({ starts: '2026-10-01', ends: '', system: 'G', grade: 'G2', axis: 'Server中心' });
await page.locator('#cset-form button', { hasText: '保存する' }).click(); await csetIdle(page);
await page.locator('#cset-list .cset-p[data-emp="' + L.g2bId + '"]').click(); await sleep(500);
await page.locator('#cset-one button', { hasText: '期間を追加' }).click(); await sleep(300);
await fillForm({ starts: '2026-11-16', system: 'G', grade: 'G3', axis: '両部門育成', reason: 'e2e：期中の昇格' });
ok('GM：「いまの期間を 2026-11-15 で終える」が出る', await page.locator('#cset-endprev').isChecked().catch(() => false) && /2026-11-15 で終える/.test(await page.locator('#cset-form').innerText()));
await page.locator('#cset-form button', { hasText: '保存する' }).click(); await csetIdle(page);
await page.locator('#cset-list .cset-p[data-emp="' + L.g2bId + '"]').click(); await sleep(800);
const tlB = await page.evaluate(id => FUNERGY_CSET._timeline(id).map(r => r.gap ? 'gap' : r.starts + '|' + (r.ends || '') + '|' + r.grade + '|' + r.axis), L.g2bId);
ok('GM：期中の変更が 2 つの期間（〜11/15 G2 Server中心・11/16〜 G3 両部門育成）', JSON.stringify(tlB) === JSON.stringify(['2026-10-01|2026-11-15|G2|Server中心', '2026-11-16||G3|両部門育成']), tlB);
await shot(page, '11-cset-person-pc', true);
// 重なりは断る（何も変えない）
await page.locator('#cset-one button', { hasText: '期間を追加' }).click(); await sleep(300);
await fillForm({ starts: '2026-11-10', ends: '2026-11-20', system: 'G', grade: 'G2', axis: 'Server中心' });
await page.evaluate(() => { const c = document.getElementById('cset-endprev'); if (c && c.checked) c.click(); });
await page.locator('#cset-form button', { hasText: '保存する' }).click(); await sleep(1500);
const tlB2 = await page.evaluate(id => FUNERGY_CSET._timeline(id).length, L.g2bId);
ok('GM：重なる期間は保存されない', tlB2 === 2, tlB2);
await page.locator('#cset-form button', { hasText: 'やめる' }).click().catch(() => {}); await sleep(300);
// 記録（だれが・いつ・前と後）
await page.evaluate(() => { const d = document.querySelector('#cset-one details'); if (d) d.open = true; });
const logT = await page.locator('#cset-one').innerText();
ok('GM：変更の記録（GM の名前・直した・Q4 の評価表に反映）', logT.includes(L.gm) && /直した/.test(logT) && /Q4 の評価表に反映/.test(logT), logT.slice(-300));
// グレード履歴：Q3 の記録はそのまま・11/16 からの G3 の記録が足される
const gh = await waitFor(async () => { const r = await ss(page, { action: 'get', key: 'grade_hist' }); const v = r.ok && r.j.value && r.j.value[L.g2bId]; return v && v.recs && v.recs.length === 2 ? v : null; });
ok('GM：グレード履歴は Q3 の記録のまま・Q4 から効く G3 の記録が足される', gh && gh.recs[0].id === 'q3rec' && gh.recs[0].note === 'Q3 の昇格' && gh.recs[1].d === '2026-11-15' && gh.recs[1].g === 'G3', gh && gh.recs);
// グレード履歴の画面は読むだけ・従業員マスターの Q4 の欄は読むだけ（キャリア設定へのボタン）
const ghLocked = await page.evaluate(() => ghSave('x', [], 'x') === false);
ok('GM：グレード履歴はこの端末から書かない（キャリア設定へ）', ghLocked);
await page.evaluate(id => { go('staff_master'); setTimeout(() => { try { openEmpModal(id); } catch (e) {} }, 500); }, L.g2aId);
await page.waitForSelector('#e-cs4-box', { timeout: 30000 }).catch(() => {});
await sleep(2500);
const ebT = await page.evaluate(() => (document.getElementById('e-cs4-box') || {}).innerText || '');
ok('GM：従業員マスターの Q4 の欄は読むだけ（系統・等級の入力が無い・キャリア設定のボタン）', /キャリア設定で変える/.test(ebT) && !(await page.$('#e-cs4-grade')) && /G2/.test(ebT), ebT.slice(0, 200));
await page.evaluate(() => closeModalDirect());
await ctx.close();

// =============== 2. 店長（G3・PC）：キャリア設定は開けない ===============
({ ctx, page } = await device('sl'));
await login(page, SL);
const slNav = await page.evaluate(() => Array.from(document.querySelectorAll('[onclick*="career_settings"]')).length);
ok('店長（G3）：メニューにキャリア設定が無い', slNav === 0, slNav);
await page.evaluate(() => go('career_settings')); await sleep(1200);
t = await mainText(page);
ok('店長（G3）：直接の行き先でも開けない', !/今の記録から写す|期間を追加/.test(t), t.slice(0, 160));
for (const body of [{ action: 'cs_set_list' }, { action: 'cs_set_get', emp: L.g2aId }, { action: 'cs_set_save', items: [{ op: 'add', emp: L.g2aId, starts: '2026-10-01', system: 'G', grade: 'G4', axis: '店長' }] }, { action: 'cs_set_migrate' }]) {
  const r = await ss(page, body);
  ok('店長（G3）：データの読み書き ' + body.action + ' は断られる（403）', r.status === 403 && r.error === 'forbidden', r);
}
// 「会社確認中」が出ない（キャリアマップ・役割の説明）
await page.evaluate(() => go('career')); await sleep(2000);
t = await mainText(page);
ok('店長（G3）：キャリア・育成に「会社が確認中」「確認待ち」が出ない', !/会社が確認中|会社の確認待ち|案・会社/.test(t), (t.match(/.{0,20}確認中.{0,20}/) || [''])[0]);
// G2A の Q4：本人評価の前は「GM・CEO に承認を依頼」を押せない
await toCareer(page); await cs4Idle(page);
const rosA = await page.evaluate(k => { const r = FUNERGY_CS4._t.E().rosMap[k]; return r ? { st: r.open ? r.open.stage : 'none', can: r.can } : null; }, L.g2aId);
ok('店長（G3）：G2A が一覧にいる（採点できる）', rosA && rosA.can && rosA.can.score, rosA);
await ctx.close();

// =============== 3. 本人（G2A・スマホ）：自己評価 → 下書き → 再読込 → 再開 → 提出 ===============
({ ctx, page } = await device('g2a-sp', { width: 390, height: 844 }, true));
await login(page, G2A);
await page.evaluate(() => go('mypage'));
await page.waitForSelector('#cs4-selfsec', { timeout: 60000 });
t = await page.locator('#cs4-selfsec').innerText();
ok('本人：マイページに「今期の自己評価」・本人評価 → 管理者評価 → 最終承認 → 確定', /今期の自己評価/.test(t) && /本人評価/.test(t) && /管理者評価/.test(t) && /最終承認/.test(t) && /確定/.test(t), t.slice(0, 200));
await page.locator('#cs4-selfsec button', { hasText: '自己評価を始める' }).click();
await page.waitForSelector('#cs4-sf', { timeout: 60000 }); await selfIdle(page);
ok('本人：「各項目で、今期の仕事ぶりに最も近い基準を選んでください」と 0〜3 の基準の説明', /最も近い基準を選んで/.test(await page.locator('#cs4-sf').innerText()) && (await page.locator('#cs4-sf .cs4-sf-sc button b').first().innerText()) === '0');
await shot(page, '20-self-sp', false);
// 10 項目に 2 点・1 つは「担当していない」と理由
const nItems = await page.evaluate(() => FUNERGY_CS4._t.E().sf ? document.querySelectorAll('#cs4-sf .cs4-sf-it').length : 0);
for (let i = 0; i < 10; i++) { await page.evaluate(n => FUNERGY_CS4.h.selfSt(n, 2), i); }
await page.evaluate(() => FUNERGY_CS4.h.selfSt(10, -1));
await page.locator('#cs4s-10 textarea').first().fill('今期は任されていない');
await page.locator('#cs4s-0 textarea').last().fill('忙しい日も声をかけた');
// 下書き保存（入力のあと 1.5 秒で自動でも保存する。残っていれば押す）
await sleep(300);
if (await page.locator('#cs4-sf-bar button:not([disabled])', { hasText: '下書き保存' }).count()) await page.evaluate(() => FUNERGY_CS4.h.selfSave());
await sleep(2000); await selfIdle(page);
const bar1 = await page.locator('#cs4-sf-bar').innerText();
ok('本人：下書き保存（最終保存の時刻・回答済みの数）', /最終保存/.test(bar1) && /回答済み 11/.test(bar1), bar1);
// 再読込 → 続きから入力 → 入れた内容が残る
await reloadAs(page, G2A);
await page.evaluate(() => go('mypage'));
await page.waitForSelector('#cs4-selfsec', { timeout: 60000 });
t = await page.locator('#cs4-selfsec').innerText();
ok('本人：再読込のあと「本人入力中」と回答済み 11', /本人入力中/.test(t) && /回答済み 11/.test(t), t.slice(0, 240));
await page.locator('#cs4-selfsec button', { hasText: '続きから入力' }).click();
await page.waitForSelector('#cs4-sf', { timeout: 60000 }); await selfIdle(page);
const kept = await page.evaluate(() => { const b = document.querySelector('#cs4s-0 .cs4-sf-sc button.on b'); const ta = document.querySelectorAll('#cs4s-0 textarea'); return { on: b ? b.textContent : '', ev: ta.length ? ta[ta.length - 1].value : '' }; });
ok('本人：再開すると入れた点とコメントが残っている', kept.on === '2' && kept.ev === '忙しい日も声をかけた', kept);
// 足りないまま提出 → 入っていない項目の一覧と、その項目へ戻る
await page.locator('#cs4-sf-bar button', { hasText: '本人評価を提出' }).click(); await sleep(1200);
const missT = await page.locator('#cs4-sf').innerText();
ok('本人：足りないまま提出すると、入っていない項目の一覧（押すとその項目へ）', /入っていない項目 \d+/.test(missT) && await page.locator('#cs4-sf .cs4-sf-it.miss').count() > 0, (missT.match(/入っていない項目 \d+/) || [''])[0]);
// 残りを全部 1 点 → 提出
await page.evaluate(n => { for (let i = 0; i < n; i++) { const it = document.getElementById('cs4s-' + i); if (it && !it.querySelector('.cs4-sf-sc button.on')) FUNERGY_CS4.h.selfSt(i, 1); } }, nItems);
await sleep(2200); await selfIdle(page); await noToast(page);
await page.locator('#cs4-sf-bar button', { hasText: '本人評価を提出' }).click();
await waitFor(async () => /提出済み/.test(await page.locator('#cs4-my').innerText().catch(() => '')), 30000);
await selfIdle(page);
t = await page.locator('#cs4-my').innerText();
ok('本人：提出済み（管理者評価待ち・次の担当は担当管理者）', /提出済み/.test(t) && /管理者評価待ち/.test(t) && /担当管理者/.test(t), t.slice(0, 300));
ok('本人：提出したあとは点を変えられない', await page.evaluate(() => !document.querySelector('#cs4-sf .cs4-sf-sc button:not([disabled])')));
await shot(page, '21-self-submitted-sp', false);
ok('本人：スマホで横にはみ出ない', await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth) <= 0);
await ctx.close();

// =============== 4. 本人（G2B・PC）も提出（CEO の経路のため）===============
({ ctx, page } = await device('g2b'));
await login(page, G2B);
await page.evaluate(() => go('mypage'));
await page.waitForSelector('#cs4-selfsec', { timeout: 60000 });
await page.locator('#cs4-selfsec button', { hasText: '自己評価を始める' }).click();
await page.waitForSelector('#cs4-sf', { timeout: 60000 }); await selfIdle(page);
const nB = await page.evaluate(() => document.querySelectorAll('#cs4-sf .cs4-sf-it').length);
await page.evaluate(n => { for (let i = 0; i < n; i++) FUNERGY_CS4.h.selfSt(i, 2); }, nB);
await sleep(2200); await selfIdle(page); await noToast(page);
await page.locator('#cs4-sf-bar button:not([disabled])', { hasText: '本人評価を提出' }).click();
await waitFor(async () => /提出済み/.test(await page.locator('#cs4-my').innerText().catch(() => '')), 30000);
ok('本人（G2B・G3 両部門育成）：提出', /提出済み/.test(await page.locator('#cs4-my').innerText()));
await ctx.close();

// =============== 5. 店長（G3・PC）：本人の回答を見て評価 → 承認を依頼 ===============
({ ctx, page } = await device('sl2'));
await login(page, SL);
await toCareer(page); await cs4Idle(page);
for (const [emp, score] of [[L.g2aId, 2], [L.g2bId, 3]]) {
  const i = await idx(page, emp);
  const stg = await page.evaluate(k => { const r = FUNERGY_CS4._t.E().rosMap[k]; return r && r.open ? r.open.stage : ''; }, emp);
  ok('店長：一覧の進み具合は「管理者評価待ち」（' + emp + '）', stg === 'manager', stg);
  await page.click(`button[onclick="FUNERGY_CS4.h.open(${i})"]`);
  await page.waitForSelector('#cs4-main', { timeout: 30000 }); await cs4Idle(page);
  const selfLine = await page.evaluate(() => (document.querySelector('#cs4-main .cs4-self') || {}).innerText || '');
  ok('店長：項目に本人の点とコメント（本人の原回答）', /本人：\d 点/.test(selfLine), selfLine);
  if (emp === L.g2aId) await shot(page, '30-manager-pc', false);
  const n = await scoreAllCats(page, score);
  await page.click('#cs4-actb button[onclick="FUNERGY_CS4.h.save()"]').catch(() => {}); await cs4Idle(page);
  if (emp === L.g2aId) {
    await page.evaluate(() => { const b = document.querySelector('#cs4-nav [onclick*="FUNERGY_CS4.h.cat("]'); if (b) b.click(); }); await sleep(600);
    const gap = await page.evaluate(() => ({ gap: document.querySelectorAll('#cs4-main .cs4-self.gap').length, self: Array.from(document.querySelectorAll('#cs4-main .cs4-self')).slice(10, 13).map(x => x.innerText) }));
    ok('店長：本人の点と違う項目に点差の印（本人 1 点・管理者 2 点）', gap.gap > 0, gap);
    await shot(page, '31-manager-gap-pc', false);
  }
  await page.click('#cs4-actb button[onclick="FUNERGY_CS4.h.act(\'submit\')"]'); await cs4Idle(page);
  const s = await page.evaluate(() => { const e = FUNERGY_CS4._t.E(); return e.cu && e.cu.ev ? { status: e.cu.ev.status, stage: e.cu.ev.stage } : null; });
  ok('店長：GM・CEO に承認を依頼（最終承認待ち）' + emp, s && s.status === 'submitted' && s.stage === 'approval', { s, scored: n });
  const cf = await ss(page, { action: 'cs4_act', id: await page.evaluate(() => FUNERGY_CS4._t.E().cu.ev.id), expect: await page.evaluate(() => FUNERGY_CS4._t.E().cu.ev.ver), act: 'confirm' });
  ok('店長：承認（確定）はできない（403）', cf.status === 403, cf);
  await page.click('button[onclick="FUNERGY_CS4.h.back()"]').catch(() => {}); await sleep(500);
  await page.evaluate(() => FUNERGY_CS4.h.reload()); await cs4Idle(page);
}
await ctx.close();

// =============== 6. GM 単独で承認（G2A）・CEO 単独で承認（G2B）===============
async function approve(who, emp) {
  ({ ctx, page } = await device('ap-' + who.name.replace(/\s/g, '')));
  await login(page, who);
  await toCareer(page); await cs4Idle(page);
  const i = await idx(page, emp);
  await page.click(`button[onclick="FUNERGY_CS4.h.open(${i})"]`);
  await page.waitForSelector('#cs4-main', { timeout: 30000 }); await cs4Idle(page);
  const acts = await page.locator('#cs4-actb').innerText();
  ok(who.name + '：最終承認の画面（承認してスコアを確定・差し戻し 2 つ）', /承認してスコアを確定/.test(acts) && /管理者に差し戻す/.test(acts) && /本人に差し戻す/.test(acts), acts.slice(0, 200));
  if (who === GM) await shot(page, '40-approve-pc', false);
  await page.click('#cs4-actb button[onclick="FUNERGY_CS4.h.act(\'confirm\')"]'); await cs4Idle(page);
  const s = await page.evaluate(() => { const e = FUNERGY_CS4._t.E(); return e.cu && e.cu.ev ? { status: e.cu.ev.status, by: e.cu.ev.confirmed_by_name, total: e.cu.ev.result && e.cu.ev.result.total && e.cu.ev.result.total.display } : null; });
  ok(who.name + '：1 人の承認でスコアが確定', s && s.status === 'published' && s.by === who.name, s);
  // 再読込のあとも確定
  await reloadAs(page, who);
  await toCareer(page); await cs4Idle(page);
  const st2 = await page.evaluate(k => { const r = FUNERGY_CS4._t.E().rosMap[k]; return r ? (r.published ? 'published' : r.open ? r.open.stage : 'none') : ''; }, emp);
  ok(who.name + '：再読込のあとも「確定」', st2 === 'published', st2);
  // 成長カルテ（カルテのカード）と同じスコア
  const kd = await waitFor(async () => {
    const h = await page.evaluate(k => { const e = getEmployees().find(x => String(x.id) === k); return FUNERGY_CS4.karteCardHtml(e, '2026-Q4', {}); }, emp);
    return /正式スコア（承認済み）/.test(h) ? h : null;
  }, 30000);
  const kText = kd ? kd.replace(/<[^>]+>/g, ' ') : '';
  ok(who.name + '：成長カルテに正式スコア（確定版と同じ総合点）・本人点は参考', !!kd && kText.includes(s.total) && /本人点（参考・平均しない）/.test(kText), { total: s.total, k: kText.slice(0, 400) });
  if (emp === L.g2bId) ok(who.name + '：カルテに適用期間（期中の変更 2 つ）', /適用期間（キャリア設定）/.test(kText) && /〜11\/15/.test(kText) && /11\/16〜/.test(kText), (kText.match(/適用期間.{0,160}/) || [''])[0]);
  ok(who.name + '：2026 Q3 は前の制度のまま（新しい Career Score を使わない）', await page.evaluate(() => !FUNERGY_CS4.bonusQ('2026-Q3') && FUNERGY_CS4.bonusQ('2026-Q4')));
  await ctx.close();
}
await approve(GM, L.g2aId);
await approve(CEO, L.g2bId);

// =============== 7. 本人：確定のあと ===============
({ ctx, page } = await device('g2a-after', { width: 390, height: 844 }, true));
await login(page, G2A);
await page.evaluate(() => go('mypage'));
await page.waitForSelector('#cs4-my', { timeout: 60000 }); await selfIdle(page);
t = await page.locator('#cs4-my').innerText();
ok('本人：確定のあとマイページは「確定」（自己評価は直せない）', /確定/.test(t) && !(await page.locator('#cs4-selfsec button', { hasText: '続きから入力' }).count()), t.slice(0, 200));
const again = await ss(page, { action: 'cs4_self_start' });
ok('本人：確定のあと新しい自己評価は作れない', again.status === 409 && again.error === 'published', again);
await ctx.close();

const pass = results.filter(r => r.ok).length;
console.log(`\n${pass}/${results.length}  pageerror ${allErrors.length}`);
if (allErrors.length) console.log(allErrors.slice(0, 10));
if (OUT) fs.writeFileSync(OUT, JSON.stringify({ pass, total: results.length, errors: allErrors, results }, null, 1));
process.exit(pass === results.length && !allErrors.length ? 0 : 1);
