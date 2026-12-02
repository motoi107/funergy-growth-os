// v1247（PR #250 のルーティンのレビューの直し・UI案109 の答え：1 A・2 A・3 A・4 A）を、本物のブラウザ（Chromium）のふつうの画面で確かめる。
// 模擬サーバー（本物の関数 secure-state＝SS_REAL=1、本物の SQL を PGlite に＝CSQ4_DB=1）と合成データだけ（本番にはつながない）。
//   node tests/perf/gen-data.mjs /tmp/v1247/base.json 2026-12-01
//   node tests/e2e-v1246/data-v1246.mjs /tmp/v1247/base.json /tmp/v1247/d1246.json
//   node tests/e2e-v1247/data-v1247.mjs /tmp/v1247/d1246.json /tmp/v1247/data.json
//   DATA_FILE=/tmp/v1247/data.json VENDOR_DIR=/tmp/e2e/vendor/node_modules CERT_DIR=/tmp/e2e/cert SS_REAL=1 CSQ4_DB=1 node tests/perf/server.mjs &
//   DATA_FILE=/tmp/v1247/data.json SHOTS=/tmp/v1247/shots node tests/e2e-v1247/career-fixes-v1247.mjs /tmp/v1247/result.json
// 確かめること：
//  P2-2：キャリア設定の保存で外れるグレード履歴の Q4 の記録（特例の理由つき）は、保存の前に箱で見える・「戻る」で何も保存しない・
//        「この人の記録を先に写す」で記録が期間になり外れない・「確かめて保存する」で外れた記録は「置き換えた記録」に残る（区間には使わない）
//  P2-3：従業員マスター・昇格申請の承認（G1 から／G2 から）・Leader 昇格で、等級の変わる肩書にしても全部は戻らない（肩書・役割だけ変わる）・
//        「キャリア設定で期間を足す」で期間の追加が入った状態で開く（開始日＝今日・等級＝新しい肩書の等級・担当軸は選ぶ）・グレード履歴は書かない
//  文：グレード履歴の下の説明（v1246 の決まり）・スマホで箱がはみ出ない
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
const GM = { loc: 'OFFICE', name: L.gm };
await fetch(APP.replace(/\/$/, '') + '/__reset').catch(() => {});

let devN = 0;
async function device(tag, vp, mobile) {
  const dir = '/tmp/v1247/profile-' + tag + '-' + (++devN); fs.rmSync(dir, { recursive: true, force: true });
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
async function shot(page, name, full) { if (SHOTS) await page.screenshot({ path: SHOTS + '/' + name + '.png', fullPage: !!full }).catch(() => {}); }
async function waitFor(fn, ms) { const t0 = Date.now(); let v; while (Date.now() - t0 < (ms || 30000)) { v = await fn(); if (v) return v; await sleep(400); } return v; }
const ss = (page, body) => page.evaluate(b => ssCall(Object.assign({ ms: 30000 }, b)), body);
const csetS = page => page.evaluate(() => { const S = FUNERGY_CSET._S(); return { list: !!S.list, busy: S.busy, sel: S.sel, msg: S.msg, err: S.err, form: S.form, from: S.from, box: !!S.box }; });
async function csetIdle(page) { await page.waitForFunction(() => { const S = FUNERGY_CSET._S(); return !!S.list && !S.busy && !S.ld; }, null, { timeout: 60000, polling: 200 }); await sleep(500); }
const modalText = page => page.evaluate(() => { const m = document.getElementById('modal-body'); const o = document.getElementById('modal-overlay') || (m && m.closest('.modal-overlay')); const on = m && m.offsetParent !== null; return on ? m.innerText : ''; });
const toastsText = page => page.evaluate(() => Array.from(document.querySelectorAll('#ux-toasts .ux-toast')).filter(x => !x._uxGone).map(x => x.innerText).join(' | '));
const empOf = (page, id) => page.evaluate(k => { const e = getEmployees().find(x => String(x.id) === k); return e ? { title: e.title, role: e.role } : null; }, id);
const ghOf = async (page, id) => { const r = await ss(page, { action: 'get', key: 'grade_hist' }); return r.ok && r.j.value ? r.j.value[id] || null : null; };
async function pickPerson(page, name, id) {
  await page.fill('#cset-q', name); await sleep(300);
  await page.locator('#cset-list .cset-p[data-emp="' + id + '"]').click(); await sleep(700);
}
async function fillForm(page, f) {
  if (f.starts) { await page.fill('#cset-starts', f.starts); await page.dispatchEvent('#cset-starts', 'change'); await sleep(150); }
  if (f.system) { await page.selectOption('#cset-system', f.system); await sleep(200); }
  if (f.grade) { await page.selectOption('#cset-grade', f.grade); await sleep(200); }
  if (f.axis) { await page.selectOption('#cset-axis', f.axis); await sleep(200); }
  if (f.reason) await page.fill('#cset-reason', f.reason);
}
// 従業員マスターで肩書を変えて「保存」（行を押したときと同じ openEmpModal）
async function empTitle(page, id, title) {
  await page.evaluate(() => go('staff_master')); await sleep(800);
  await page.evaluate(k => openEmpModal(k), id);
  await page.waitForSelector('#e-title', { timeout: 30000 }); await sleep(800);
  await page.selectOption('#e-title', title); await sleep(300);
  await page.locator('#modal-body button', { hasText: /^保存$/ }).click();
  await page.waitForFunction(() => !!document.getElementById('gh-cs-add'), null, { timeout: 20000 }).catch(() => {});
  await page.waitForFunction(() => { const e = document.getElementById('gh-cs-cur'); return e && !/読み込んで/.test(e.textContent); }, null, { timeout: 20000 }).catch(() => {});
}
async function noFail(page) { const t = await toastsText(page); return !/保存できませんでした|元のまま/.test(t); }

// =============== GM（PC） ===============
let { ctx, page } = await device('gm');
await login(page, GM);
ok('アプリの版が 1247', await page.evaluate(() => APP_VERSION) === '1247');

// ---- P2-2：まだ写していない人（pq）に期間を足す → 箱 ----
await page.evaluate(() => go('career_settings')); await csetIdle(page);
ok('P2-2：関数が v1247（csset2）', await page.evaluate(() => FUNERGY_CSET._S().list.csset2 === 1));
await pickPerson(page, L.pq, L.pqId);
await page.locator('#cset-one button', { hasText: '期間を追加' }).click(); await sleep(400);
await fillForm(page, { starts: '2026-12-01', system: 'G', grade: 'G3', axis: '両部門育成', reason: 'e2e：P2-2' });
await page.locator('#cset-form button', { hasText: '保存する' }).click();
await page.waitForFunction(() => /グレード履歴の記録が変わります/.test((document.getElementById('modal-body') || {}).innerText || ''), null, { timeout: 30000 }).catch(() => {});
let mt = await modalText(page);
ok('P2-2：保存の前に箱（グレード履歴の記録が変わります）', /グレード履歴の記録が変わります/.test(mt), mt.slice(0, 120));
ok('P2-2：消える記録（2026/11/14 G2 → G3・特例・理由）と作る記録（2026/11/30）', /消える\s*2026\/11\/14\s*G2 → G3/.test(mt) && /特例変更（評価なし）/.test(mt) && /店長代行のため/.test(mt) && /作る\s*2026\/11\/30\s*G2 → G3/.test(mt), mt.slice(0, 600));
ok('P2-2：「置き換えた記録」に残る説明・「この人の記録を先に写す」', /置き換えた記録/.test(mt) && /この人の記録を先に写す/.test(mt));
await shot(page, '10-p22-box-pc');
await page.locator('#modal-body button', { hasText: '戻る' }).click(); await sleep(600);
ok('P2-2：「戻る」で何も保存しない（期間 0・フォームはそのまま）', (await ss(page, { action: 'cs_set_get', emp: L.pqId })).j.rows.length === 0 && (await csetS(page)).form && (await csetS(page)).form.emp === L.pqId && !(await modalText(page)));
// もう一度「保存する」→ 箱 →「この人の記録を先に写す」
await page.locator('#cset-form button', { hasText: '保存する' }).click();
await page.waitForFunction(() => !!Array.from(document.querySelectorAll('#modal-body button')).find(b => /この人の記録を先に写す/.test(b.textContent)), null, { timeout: 30000 });
await page.locator('#modal-body button', { hasText: 'この人の記録を先に写す' }).click(); await csetIdle(page);
let cs = await csetS(page);
ok('P2-2：1 人だけ写した（件数）・入れかけの期間は残る', /写しました：\d+ 件/.test(cs.msg) && cs.form && cs.form.emp === L.pqId && cs.form.starts === '2026-12-01', { msg: cs.msg, form: cs.form });
const pqRows = (await ss(page, { action: 'cs_set_get', emp: L.pqId })).j.rows.map(r => r.starts + '|' + (r.ends || '') + '|' + r.grade);
ok('P2-2：写した期間に Q4 の特例の記録が入る（〜11/14 G2・11/15〜 G3）', pqRows.includes('2026-10-01|2026-11-14|G2') && pqRows.includes('2026-11-15||G3'), pqRows);
const otherMig = (await ss(page, { action: 'cs_set_get', emp: L.pq2Id })).j.rows.length;
ok('P2-2：ほかの人（pq2）は写していない', otherMig === 0, otherMig);
// 写した 11/15〜 G3 は担当軸がまだ（確認が必要）→ そのまま終えようとすると、先に担当軸を入れる案内（関数に断られる前に）
ok('P2-2：写した期間の担当軸がまだのときは、終える前に「先に担当軸を」', !!(await page.$('[data-cset-axis-missing]')));
await page.locator('#cset-form button', { hasText: 'やめる' }).click(); await sleep(500);
// 写した 11/15〜 G3 を「直す」で担当軸を入れて保存 → 箱は出ない（記録は外れない）
await page.locator('#cset-one tr[data-set]', { hasText: '2026-11-15' }).locator('button', { hasText: '直す' }).click(); await sleep(400);
await fillForm(page, { axis: '両部門育成' });
await page.locator('#cset-form button', { hasText: '保存する' }).click(); await sleep(800);
await csetIdle(page);
mt = await modalText(page);
cs = await csetS(page);
ok('P2-2：写したあとは箱が出ずに保存（外れる記録が無い）', !/グレード履歴の記録が変わります/.test(mt) && /保存しました/.test(cs.msg), cs.msg);
let gh = await waitFor(async () => { const v = await ghOf(page, L.pqId); return v && v.recs && v.recs.some(r => r.id === 'pq-q4') ? v : null; });
ok('P2-2：特例の記録（理由つき）はグレード履歴の区間に残る・置き換えた記録は無い', gh && gh.recs.find(r => r.id === 'pq-q4').reason === '店長代行のため' && !gh.replaced, gh);

// ---- P2-2：「確かめて保存する」（pq2）→ 置き換えた記録 ----
await pickPerson(page, L.pq2, L.pq2Id);
await page.locator('#cset-one button', { hasText: '期間を追加' }).click(); await sleep(400);
await fillForm(page, { starts: '2026-12-01', system: 'G', grade: 'G3', axis: '両部門育成', reason: 'e2e：確かめて保存' });
await page.locator('#cset-form button', { hasText: '保存する' }).click();
await page.waitForFunction(() => /グレード履歴の記録が変わります/.test((document.getElementById('modal-body') || {}).innerText || ''), null, { timeout: 30000 }).catch(() => {});
await page.locator('#modal-body button', { hasText: '確かめて保存する' }).click(); await csetIdle(page);
cs = await csetS(page);
ok('P2-2：確かめて保存した', /保存しました/.test(cs.msg), cs.msg);
gh = await waitFor(async () => { const v = await ghOf(page, L.pq2Id); return v && Array.isArray(v.replaced) ? v : null; });
ok('P2-2：外れた記録は置き換えた記録に（理由・した人つき）・区間はキャリア設定から', gh && gh.replaced.length === 1 && gh.replaced[0].id === 'pq2-q4' && gh.replaced[0].reason === '店長代行のため' && gh.replaced[0].replacedBy
  && JSON.stringify(gh.recs.map(r => [r.d, r.g, r.src])) === JSON.stringify([['2026-06-30', 'G2', 'promo'], ['2026-11-30', 'G3', 'career']]), gh);
const repHtml = await waitFor(() => page.evaluate(k => (typeof ghReplaced === 'function' && ghReplaced(k).length) ? ghAllTableHtml(false) : '', L.pq2Id), 30000);
ok('P2-2：成長カルテ › グレード履歴の一覧に「置き換えた記録 1件」（理由つき）', /置き換えた記録 1件/.test(repHtml || '') && /店長代行のため/.test(repHtml || ''));
const segs = await page.evaluate(k => { const e = getEmployees().find(x => String(x.id) === k); return ghSegments(e, '2026-10-01', '2026-12-31').map(s => s.g + ' ' + s.from + '〜' + s.to); }, L.pq2Id);
ok('P2-2：区間（賞与）は置き換えた記録を使わない（〜11/30 G2・12/1〜 G3）', JSON.stringify(segs) === JSON.stringify(['G2 2026-10-01〜2026-11-30', 'G3 2026-12-01〜2026-12-31']), segs);

// ---- P2-3：従業員マスター（em）G2 → G3：肩書だけ保存 ----
const em0 = await empOf(page, L.emId);
await empTitle(page, L.emId, 'Kitchen Leader');
mt = await modalText(page);
ok('P2-3：従業員マスターで「肩書を変えます」の箱（前の期間の評価の画面ではない）', /肩書を変えます/.test(mt) && !/前のグレードの期間の評価を確定/.test(mt.replace(/前のグレードの期間の評価の確定と確定日は、ここではもう聞きません/, '')), mt.slice(0, 300));
ok('P2-3：肩書の等級 G2 → G3・評価・賞与の等級（キャリア設定）・画面の権限', /G2[\s\S]*G3/.test(mt) && /評価・賞与の等級/.test(mt) && /未設定のまま|のまま/.test(mt) && /権限になります/.test(mt), mt.slice(0, 400));
ok('P2-3：ボタン（キャンセル・肩書だけ保存・保存してキャリア設定で期間を足す（G3））', /キャンセル/.test(mt) && /肩書だけ保存/.test(mt) && /保存してキャリア設定で期間を足す（G3）/.test(mt));
await shot(page, '20-p23-emp-box-pc');
await page.locator('#gh-cs-only').click(); await sleep(1500);
let e1 = await empOf(page, L.emId);
let tt = await toastsText(page);
ok('P2-3：肩書だけ保存した（Kitchen Leader・権限 G3）・全部は戻らない', e1.title === 'Kitchen Leader' && e1.role === 'sl' && em0.title === 'Crew Leader' && await noFail(page), { before: em0, after: e1, toasts: tt });
ok('P2-3：知らせ「肩書を保存しました。等級はキャリア設定のまま」と「キャリア設定を開く」', /肩書を保存しました。等級はキャリア設定のまま/.test(tt) && /キャリア設定を開く/.test(tt), tt);
await shot(page, '21-p23-toast');
ok('P2-3：グレード履歴は書かない（em の記録なし）', !(await ghOf(page, L.emId)));
const srvEm = await waitFor(async () => { const r = await ss(page, { action: 'cs_set_list' }); const p = r.ok && r.j.people.find(x => x.id === L.emId); return p && p.title === 'Kitchen Leader' ? p : null; }, 40000);
ok('P2-3：サーバーにも肩書が届いた', !!srvEm, srvEm);
// 知らせのボタン → キャリア設定（em の期間の追加が入っている）
await page.locator('#ux-toasts button[data-gh-cset="' + L.emId + '"]').first().click().catch(() => {});
await csetIdle(page); await sleep(800);
cs = await csetS(page);
ok('P2-3：知らせのボタンでキャリア設定（em・開始日 今日・G3・担当軸は空）', cs.form && cs.form.emp === L.emId && cs.form.grade === 'G3' && cs.form.system === 'G' && cs.form.axis === '' && cs.form.starts === await page.evaluate(() => ghToday()), cs.form);
await page.locator('#cset-form button', { hasText: 'やめる' }).click(); await sleep(400);

// ---- P2-3：従業員マスター（em2）→「保存してキャリア設定で期間を足す」→ 保存 ----
await empTitle(page, L.em2Id, 'Server Leader');
await page.locator('#gh-cs-add').click();
await page.waitForFunction(k => { const S = FUNERGY_CSET._S(); return S.form && S.form.emp === k && !S.busy && !S.ld; }, L.em2Id, { timeout: 60000 }).catch(() => {});
await sleep(1000);
cs = await csetS(page);
const td = await page.evaluate(() => ghToday());
ok('P2-3：キャリア設定に移って期間の追加が入っている（開始日＝今日・G3・理由）', cs.form && cs.form.emp === L.em2Id && cs.form.starts === td && cs.form.grade === 'G3' && /肩書を Server Leader に/.test(cs.form.reason), cs.form);
const fromT = await page.evaluate(() => (document.querySelector('[data-cset-from]') || {}).innerText || '');
ok('P2-3：「従業員マスターから来ました」と「担当軸を選んでから保存」', /従業員マスターから来ました/.test(fromT) && /Server Leader に保存しました/.test(fromT) && /担当軸を選んでから保存/.test(fromT), fromT);
ok('P2-3：em2 の肩書は保存済み', (await empOf(page, L.em2Id)).title === 'Server Leader' && await noFail(page));
await shot(page, '22-p23-cset-prefill');
await page.selectOption('#cset-axis', 'Server中心').catch(async () => { await page.selectOption('#cset-axis', { index: 1 }); }); await sleep(200);
await page.locator('#cset-form button', { hasText: '保存する' }).click(); await sleep(800); await csetIdle(page);
cs = await csetS(page);
ok('P2-3：期間を保存（箱なし・評価表に反映）', /保存しました/.test(cs.msg) && !(await modalText(page)), cs.msg);
const asg2 = await waitFor(async () => { const r = await ss(page, { action: 'cs4_get', emp: L.em2Id }); return r.ok && r.j.assign && r.j.assign.grade === 'G3' ? r.j.assign : null; });
ok('P2-3：2026 Q4 の評価表が G3 に', !!asg2, asg2);
gh = await waitFor(async () => { const v = await ghOf(page, L.em2Id); return v && v.recs && v.recs.length ? v : null; });
ok('P2-3：グレード履歴はキャリア設定から（2026/11/30 に G3）', gh && gh.recs.length === 1 && gh.recs[0].d === '2026-11-30' && gh.recs[0].g === 'G3' && gh.recs[0].src === 'career', gh);

// ---- P2-3：昇格申請の承認（G1 → G2：承認（肩書だけ）・G2 → G3：承認してキャリア設定で） ----
await page.evaluate(n => { addLssRequest({ id: 'lss-e2e-1', name: n[0], kind: 'promo', status: '申請中', wantTitle: 'Crew Leader', reason: 'e2e', date: todayJP() }); addLssRequest({ id: 'lss-e2e-2', name: n[1], kind: 'promo', status: '申請中', wantTitle: 'Kitchen Leader', reason: 'e2e', date: todayJP() }); }, [L.pr1, L.pr2]);
await sleep(1500);
await page.evaluate(() => approveLssRequest('lss-e2e-1', '承認'));   // 承認待ちの「承認」ボタンと同じ
await page.waitForFunction(() => !!document.getElementById('gh-cs-only'), null, { timeout: 20000 }).catch(() => {});
mt = await modalText(page);
ok('P2-3：G1 からの承認でも箱（昇格申請を承認します・G1 → G2）', /昇格申請を承認します/.test(mt) && /G1[\s\S]*G2/.test(mt) && /承認（肩書だけ変える）/.test(mt) && /承認してキャリア設定で期間を足す（G2）/.test(mt), mt.slice(0, 300));
await shot(page, '30-p23-approve-box');
await page.locator('#gh-cs-only').click(); await sleep(1500);
const rq1 = await page.evaluate(() => (getLssRequests().find(r => r.id === 'lss-e2e-1') || {}).status);
ok('P2-3：承認した（申請は承認・肩書 Crew Leader）・全部は戻らない', rq1 === '承認' && (await empOf(page, L.pr1Id)).title === 'Crew Leader' && await noFail(page), { rq1, e: await empOf(page, L.pr1Id), toasts: await toastsText(page) });
await page.evaluate(() => approveLssRequest('lss-e2e-2', '承認'));
await page.waitForFunction(() => !!document.getElementById('gh-cs-add'), null, { timeout: 20000 }).catch(() => {});
mt = await modalText(page);
ok('P2-3：G2 → G3 の承認（前の期間の評価の画面ではない）', /昇格申請を承認します/.test(mt) && /G2[\s\S]*G3/.test(mt) && !/の期間の評価を確定してから/.test(mt), mt.slice(0, 300));
await page.locator('#gh-cs-add').click();
await page.waitForFunction(k => { const S = FUNERGY_CSET._S(); return S.form && S.form.emp === k && !S.busy && !S.ld; }, L.pr2Id, { timeout: 60000 }).catch(() => {});
await sleep(800);
cs = await csetS(page);
const rq2 = await page.evaluate(() => (getLssRequests().find(r => r.id === 'lss-e2e-2') || {}).status);
ok('P2-3：承認してキャリア設定へ（pr2・G3・「昇格申請の承認から来ました」）', rq2 === '承認' && (await empOf(page, L.pr2Id)).title === 'Kitchen Leader' && cs.form && cs.form.emp === L.pr2Id && cs.form.grade === 'G3' && cs.from && /昇格申請の承認から来ました/.test(cs.from.text), { rq2, form: cs.form, from: cs.from });
await page.locator('#cset-form button', { hasText: 'やめる' }).click(); await sleep(400);
ok('P2-3：「やめる」で期間は入らない（等級は今のまま）', !(await csetS(page)).form && (await ss(page, { action: 'cs_set_get', emp: L.pr2Id })).j.rows.length === 0);

// ---- P2-3：Leader 昇格（st：G2 → G3） ----
await page.evaluate(n => { const d = getDevData(n); d.stage = 5; d.targetCareer = 'Operation Leader'; setDevData(n, d); }, L.st); await sleep(800);
await page.evaluate(n => approveAdvance(n), L.st);   // 育成パイプラインの「承認」と同じ
await page.waitForFunction(() => !!document.getElementById('gh-cs-only'), null, { timeout: 20000 }).catch(() => {});
mt = await modalText(page);
ok('P2-3：Leader 昇格の箱（Leader に昇格します・G2 → G3）', /Leader に昇格します/.test(mt) && /昇格（肩書だけ変える）/.test(mt) && /昇格してキャリア設定で期間を足す（G3）/.test(mt), mt.slice(0, 300));
await page.locator('#gh-cs-only').click(); await sleep(1500);
const stE = await empOf(page, L.stId), stStage = await page.evaluate(n => getDevData(n).stage, L.st);
ok('P2-3：昇格した（ステージ 6・肩書 Operation Leader）・全部は戻らない', stStage === 6 && stE.title === 'Operation Leader' && await noFail(page), { stStage, stE, toasts: await toastsText(page) });
ok('P2-3：承認・昇格でもグレード履歴は書かない', !(await ghOf(page, L.pr1Id)) && !(await ghOf(page, L.stId)));

// ---- 文：グレード履歴の下の説明 ----
const ghTab = await page.evaluate(() => renderGradeHistTab(kbCfg()).replace(/<[^>]+>/g, ''));
ok('文：グレード履歴の下の説明が v1246 の決まりに合う（自動で記録しない）', /グレード履歴は読むだけです。2026 Q4 から効く記録は、キャリア設定を保存したときに作り直します/.test(ghTab) && !/その日を確定日として自動で記録します/.test(ghTab), (ghTab.match(/グレード履歴は読むだけです。.{0,80}/) || [''])[0]);
await ctx.close();

// =============== スマホ（GM）：箱がはみ出ない ===============
({ ctx, page } = await device('gm-sp', { width: 390, height: 844 }, true));
await login(page, GM);
await empTitle(page, L.g2aId, 'Kitchen Leader');
mt = await modalText(page);
const ov = await page.evaluate(() => { const m = document.getElementById('modal-body'); const r = m ? m.getBoundingClientRect() : null; return { sw: document.documentElement.scrollWidth, w: innerWidth, right: r ? Math.round(r.right) : null }; });
ok('スマホ：肩書を変えますの箱・横にはみ出ない', /肩書を変えます/.test(mt) && ov.sw <= ov.w + 1 && ov.right <= ov.w + 1, ov);
await shot(page, '40-p23-box-phone');
await page.locator('#modal-body button', { hasText: 'キャンセル' }).click(); await sleep(600);
ok('スマホ：キャンセルで編集の画面に戻る（保存しない）', !!(await page.$('#e-title')) && (await empOf(page, L.g2aId)).title === 'Crew Leader');
await page.evaluate(() => closeModalDirect());
await ctx.close();

const pass = results.filter(r => r.ok).length;
console.log(`\n${pass}/${results.length}  pageerror ${allErrors.length}`);
if (allErrors.length) console.log(allErrors.slice(0, 10));
if (OUT) fs.writeFileSync(OUT, JSON.stringify({ pass, total: results.length, errors: allErrors, results }, null, 1));
process.exit(pass === results.length && !allErrors.length ? 0 : 1);
