// v1248（UI案110 の答え 1 B・2 A・3 A・4 A・5 A・6 B・7 B・8 A）を、本物のブラウザ（Chromium）のふつうの画面で確かめる（依頼の完了の確かめ ①〜⑤）。
// 模擬サーバー（本物の関数 secure-state＝SS_REAL=1、本物の SQL を PGlite に＝CSQ4_DB=1）と合成データだけ（本番にはつながない）。
//   node tests/perf/gen-data.mjs /tmp/v1248/base.json 2026-12-01
//   node tests/e2e-v1246/data-v1246.mjs /tmp/v1248/base.json /tmp/v1248/d1246.json
//   node tests/e2e-v1247/data-v1247.mjs /tmp/v1248/d1246.json /tmp/v1248/d1247.json
//   node tests/e2e-v1248/data-v1248.mjs /tmp/v1248/d1247.json /tmp/v1248/data.json
//   DATA_FILE=/tmp/v1248/data.json VENDOR_DIR=/tmp/e2e/vendor/node_modules CERT_DIR=/tmp/e2e/cert SS_REAL=1 CSQ4_DB=1 node tests/perf/server.mjs &
//   DATA_FILE=/tmp/v1248/data.json SHOTS=/tmp/v1248/shots node tests/e2e-v1248/career-tab-acct-v1248.mjs /tmp/v1248/result.json
// 確かめること：
//  ① 表示設定に 23 区分・G1 は対象外（すべて選択でも入らない）・G2 は本人評価を始められる・S Chef S2 と S 経理 S2 は同じ S2 でもそれぞれの評価表・Prep は Prep の評価だけ
//     （賞与の対象外・育成計画・OJT は出さない）・区分はキャリア設定から（肩書・画面の役割ではない）
//  ② S Chef S2 をオフ → 保存 → ログインし直すと S Chef S2 の人はタブが無い（直接の行き先も止まる）・S 経理 S2 は出る・オンに戻すと下書きがそのまま
//  ③ 経理出力：半月（1〜15／16〜末）と月・範囲（全体・店舗・本部）・本部勤怠明細（兼務・本部だけ・退勤なし・期間合計）・シフトリーダー明細（Toast・手入力・対象外・
//     手当額の列は経理に出る・事務Crew には出ない）・店舗勤怠の未確定・CSV と まとめて Excel のファイル・出力で状態が変わらない
//  ④ 本部勤怠：退勤 18:00 → 18:30 を直すと、ログインし直し・ほかの端末の経理の確認・新しい出力で同じ（+30 分）。古い写しの端末が送っても戻らない・消した日が戻らない
//  ⑤ 保存に失敗したら「保存済み」にしない（保存失敗・もう一度）・もう一度で 1 回だけ変わる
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
const SN = Object.fromEntries(D.tables.stores.map(s => [s.id, (s.data || {}).name || s.name || s.id]));   // 合成データの店の名前（F04-K＝Store E など）
const store = n => { const e = D.tables.employees.find(x => x.name === n); return e ? e.data.store : ''; };
const GM = { loc: 'OFFICE', name: L.gm };
const who = n => ({ loc: ['ALL', '', undefined].includes(store(n)) ? 'OFFICE' : store(n), name: n });
await fetch(APP.replace(/\/$/, '') + '/__reset').catch(() => {});

let devN = 0;
async function device(tag, vp, mobile) {
  const dir = '/tmp/v1248/profile-' + tag + '-' + (++devN); fs.rmSync(dir, { recursive: true, force: true });
  const opt = { headless: true, args: ARGS, ignoreHTTPSErrors: true, viewport: vp || { width: 1366, height: 900 }, locale: 'ja-JP', timezoneId: 'Pacific/Honolulu', acceptDownloads: true };
  if (mobile) Object.assign(opt, { isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const ctx = await chromium.launchPersistentContext(dir, opt);
  const page = ctx.pages()[0] || await ctx.newPage();
  page.on('pageerror', e => allErrors.push(tag + ': ' + String(e.message || e).slice(0, 300)));
  page.on('dialog', d => { d.type() === 'prompt' ? d.accept('e2e の理由').catch(() => {}) : d.accept().catch(() => {}); });
  await page.goto(APP);
  await page.waitForFunction(() => document.querySelectorAll('#login-store-grid .store-btn').length > 2, null, { timeout: 120000 });
  return { ctx, page };
}
async function login(page, w) {
  await page.evaluate(s => loginPickLocation(s), w.loc);
  await page.locator('#login-name-grid .store-btn', { hasText: w.name }).first().click();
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
const navHas = page => page.evaluate(() => groupsForRole().some(g => (g.children || []).indexOf('leadership') >= 0));
const navLabel = page => page.evaluate(() => { const g = groupsForRole().find(x => (x.children || []).indexOf('leadership') >= 0); return g ? g.label : ''; });
const myCat = async page => { await page.waitForFunction(() => { const E = FUNERGY_CS4._t.E(); return E.probe === 'yes' || E.probe === 'noemp'; }, null, { timeout: 30000 }).catch(() => {}); return page.evaluate(() => FUNERGY_CS4.myCat()); };
const mainText = page => page.evaluate(() => document.getElementById('main-content').innerText);
async function openCs(page) {
  await page.evaluate(() => go('leadership'));
  await page.waitForFunction(() => { const m = document.getElementById('cs4-my'); return m && !/読み込んでいます/.test(m.innerText); }, null, { timeout: 30000 }).catch(() => {});
  await sleep(500);
}
// 本人評価：始める（または続き）→ 項目 n に点 k → 下書き保存
async function selfDraft(page, picks) {
  await page.locator('#cs4-my button', { hasText: /自己評価を始める|続きから入力/ }).first().click();
  await page.waitForFunction(() => !!document.getElementById('cs4-sf'), null, { timeout: 30000 });
  for (const [n, k] of picks) { await page.locator('#cs4s-' + n + ' .cs4-sf-sc button').nth(k).click(); await sleep(150); }
  await page.evaluate(() => FUNERGY_CS4.h.selfSave());   // 入力のあとの自動保存が先に済んでいれば何もしない（ボタンは押せない）
  await page.waitForFunction(() => { const f = FUNERGY_CS4._t.E().sf; return f && f.st === 'saved' && !Object.keys(f.pend).length; }, null, { timeout: 30000 }).catch(() => {});
  return page.evaluate(() => { const f = FUNERGY_CS4._t.E().sf; return { sys: f.sys, grade: f.grade, n: (FUNERGY_CS4._t.E().me.self.open || {}).id ? Object.keys(f.srv).length : 0, st: f.st, items: document.querySelectorAll('#cs4-sf .cs4-sf-it').length, form: (document.querySelector('#cs4-sf .cs4-note') || {}).innerText || '' }; });
}
async function vsSave(page, cat, on, reason) {
  await page.evaluate(() => go('view_settings'));
  await page.waitForSelector('[data-vs-cat="' + cat + '"]', { timeout: 30000 });
  await page.waitForFunction(() => document.querySelector('[data-vs-fn="0"]') === null, null, { timeout: 30000 }).catch(() => {});
  const box = page.locator('[data-vs-cat="' + cat + '"]');
  if ((await box.isChecked()) !== on) await box.click();
  await page.fill('#vs-reason', reason);
  await page.locator('[data-vs-save]').click();
  await page.waitForFunction(() => { const m = document.querySelector('[data-vs-msg]'); return m && m.getAttribute('data-vs-msg'); }, null, { timeout: 40000 }).catch(() => {});
  return page.evaluate(() => { const m = document.querySelector('[data-vs-msg]'); return m ? { k: m.getAttribute('data-vs-msg'), t: m.innerText } : null; });
}
const cfgOf = (page) => page.evaluate(async () => { await pullOpKey('cs_tab_cfg'); return ls('cs_tab_cfg', null); });
// 経理出力の項目を作る（作り直し）
async function axGet(page, id) { return page.evaluate(async k => { const r = await FUNERGY_AX.get(k, true); return r; }, id); }
const rowsHas = (rows, re) => rows.some(r => re.test(r.join('\t')));
const findRows = (rows, re) => rows.filter(r => re.test(r.join('\t')));

// ======================================================================= 準備：GM がキャリア設定（区分）を入れる
let { ctx, page } = await device('gm');
await login(page, GM);
ok('アプリの版が 1248', await page.evaluate(() => APP_VERSION) === '1248');
const items = [
  { op: 'add', emp: L.csG1Id, starts: '2026-10-01', system: 'G', grade: 'G1', axis: 'Kitchen中心' },
  { op: 'add', emp: L.csG2Id, starts: '2026-10-01', system: 'G', grade: 'G2', axis: 'Kitchen中心' },
  { op: 'add', emp: L.csSCId, starts: '2026-10-01', system: 'S_CHEF', grade: 'S2' },
  { op: 'add', emp: L.csSOId, starts: '2026-10-01', system: 'S_OFFICE', grade: 'S2' },
  { op: 'add', emp: L.csPPId, starts: '2026-10-01', system: 'PREP', grade: 'P2' }
];
let r0 = await ss(page, { action: 'cs_set_save', items, reason: 'e2e v1248：区分の確かめ' });
ok('準備：キャリア設定に 5 人（G1・G2・S Chef S2・S 経理 S2・Prep P2）', r0.ok && r0.j.ok, r0.j || r0);
ok('関数の答えに cstab:1', await page.evaluate(() => !!(_ss.cstab && _ss.cstab.id === ssSess().id)));

// ======================================================================= ① 表示設定（23 区分・G1 は対象外）
await page.evaluate(() => go('view_settings'));
await page.waitForSelector('[data-vs-cat]', { timeout: 30000 });
await page.waitForFunction(() => /人/.test((document.querySelector('[data-vs-cat="S_CHEF:S2"]') || {}).parentElement ? document.querySelector('[data-vs-cat="S_CHEF:S2"]').parentElement.innerText : ''), null, { timeout: 30000 }).catch(() => {});
let vs = await page.evaluate(() => ({ en: document.querySelectorAll('[data-vs-cat]:not([disabled])').length, g1: !!document.querySelector('[data-vs-cat="G:G1"][disabled]'), on: document.querySelectorAll('[data-vs-cat]:checked').length,
  cnt: document.querySelector('[data-vs-count]').getAttribute('data-vs-count'), sc: document.querySelector('[data-vs-cat="S_CHEF:S2"]').parentElement.innerText, cats: Array.from(document.querySelectorAll('[data-vs-cat]')).map(x => x.getAttribute('data-vs-cat')) }));
ok('①：表示設定に 23 区分（G2〜G6・S Chef S1〜S6・S 経理 S1〜S6・Prep P1〜P6）・初めはぜんぶ表示', vs.en === 23 && vs.on === 23 && vs.cnt === '23', vs);
ok('①：G1 は対象外（固定・押せない）', vs.g1 && !vs.cats.filter(c => c !== 'G:G1').some(c => /^G:G1$/.test(c)));
ok('①：人数はキャリア設定から（S Chef S2 は 1 人）', /1 人/.test(vs.sc), vs.sc);
await page.locator('button', { hasText: 'すべて外す' }).click(); await sleep(200);
const offN = await page.evaluate(() => document.querySelectorAll('[data-vs-cat]:checked').length);
await page.locator('button', { hasText: 'すべて選択（G1 は含まない）' }).click(); await sleep(200);
vs = await page.evaluate(() => ({ on: document.querySelectorAll('[data-vs-cat]:checked').length, g1: document.querySelector('[data-vs-cat="G:G1"]').checked }));
ok('①：すべて外す → 0・すべて選択 → 23（G1 は入らない）', offN === 0 && vs.on === 23 && !vs.g1, { offN, vs });
await page.locator('button', { hasText: '戻す' }).click().catch(() => {});
await shot(page, '01-view-settings');
ok('①：GM（管理者）のタブは今のまま', await navHas(page));
ok('①：表示設定は CEO・GM だけ（守る画面）', await page.evaluate(() => PAGE_GUARD.view_settings.join(',') === 'ceo,gm'));
await ctx.close();

// ---- 区分ごとの本人のタブ ----
const person = {};
for (const [k, n] of [['g1', L.csG1], ['g2', L.csG2], ['sc', L.csSC], ['so', L.csSO], ['pp', L.csPP]]) {
  ({ ctx, page } = await device('p-' + k));
  await login(page, who(n));
  const cat = await myCat(page);
  await page.evaluate(() => buildNav()); await sleep(300);
  const has = await navHas(page), lab = await navLabel(page), guard = await page.evaluate(() => navGuardAllows('leadership'));
  person[k] = { cat, has, lab, guard };
  if (k === 'g1') {
    const sk = await page.evaluate(() => (groupsForRole().find(g => g.id === 'g_skill') || {}).label || '');
    ok('①：G1（キャリア設定 G1）はタブが無い・大タブは「スキル」のまま・直接の行き先も止まる', cat === 'G:G1' && !has && !guard && sk === 'スキル', person[k]);
  } else if (k === 'g2') {
    ok('①：G2（Crew のメニュー）は大タブ「育成・評価」に Career Score', cat === 'G:G2' && has && guard && lab === '育成・評価', person[k]);
    await openCs(page);
    const t = await mainText(page);
    ok('①：G2 のタブは「自分の評価」（一覧・前の Career Score の見出しは出さない）', !!(await page.$('#cs4-my')) && !/リーダー以上のキャリア・スキルの見える化/.test(t) && !(await page.$('#cs4-list')), t.slice(0, 160));
    const d = await selfDraft(page, [[0, 2], [1, 3]]);
    ok('①：G2 は本人評価を始めて下書き保存できる（G の評価表）', d.sys === 'G' && d.grade === 'G2' && d.st === 'saved' && d.items > 50, d);
    person.g2.items = d.items;
    await shot(page, '02-g2-self');
  } else if (k === 'sc' || k === 'so') {
    ok('①：' + (k === 'sc' ? 'S Chef S2（店の Crew）' : 'S 経理 S2（事務Crew）') + 'はタブがある（区分はキャリア設定から）', cat === (k === 'sc' ? 'S_CHEF:S2' : 'S_OFFICE:S2') && has && guard, person[k]);
    await openCs(page);
    const d = await selfDraft(page, k === 'sc' ? [[0, 2], [2, 1]] : [[0, 1]]);
    person[k].form = d;
    ok('①：' + (k === 'sc' ? 'S Chef S2 は S Chef の評価表' : 'S 経理 S2 は S 経理（Office）の評価表'), d.sys === (k === 'sc' ? 'S_CHEF' : 'S_OFFICE') && d.grade === 'S2' && d.st === 'saved', d);
    if (k === 'sc') await shot(page, '03-sc-self');
  } else {
    ok('①：Prep P2 はタブがある', cat === 'PREP:P2' && has && guard, person[k]);
    await openCs(page);
    const t = await mainText(page);
    ok('①：Prep は Prep の評価だけ（自己評価・賞与の対象外・育成計画・OJT は出さない）', /Prep の評価 2026 Q4/.test(t) && /自分の評価（Prep）/.test(t) && !/100 点満点/.test(t) && !/自己評価を始める/.test(t) && !/賞与|対象外|育成計画|OJT/.test(t), t.slice(0, 300));
    await shot(page, '04-prep');
  }
  await ctx.close();
}
ok('①：同じ S2 でも S Chef と S 経理で評価表が違う（項目の数）', person.sc.form && person.so.form && person.sc.form.sys !== person.so.form.sys, { sc: person.sc.form, so: person.so.form });

// ======================================================================= ② S Chef S2 をオフ → ログインし直し → オンで下書きが戻る
({ ctx, page } = await device('gm2'));
await login(page, GM);
let m = await vsSave(page, 'S_CHEF:S2', false, 'e2e：S Chef S2 を外す');
ok('②：S Chef S2 をオフにして保存（関数で書いた）', m && m.k === 'ok', m);
let cfg = await cfgOf(page);
ok('②：クラウドの cs_tab_cfg に S Chef S2 オフ・変更の記録（理由・した人）', cfg && cfg['S_CHEF:S2'] && cfg['S_CHEF:S2'].show === false && Object.keys(cfg).some(k => /^log:/.test(k) && /S Chef S2 を外す/.test(cfg[k].reason)), cfg);
await shot(page, '05-view-settings-off');
// 公開の鍵では書けない（関数だけ）：REST で直接書くと断られる（SQL の守りは模擬サーバーには無いので関数の側だけ確かめる）
const forb = await (async () => { const { ctx: c2, page: p2 } = await device('crew-forbid'); await login(p2, who(L.csSO)); const r = await ss(p2, { action: 'put', key: 'cs_tab_cfg', value: { 'S_CHEF:S2': { show: true, _at: Date.now() } } }); await c2.close(); return r; })();
ok('②：GM・CEO でない人は関数で書けない（403）', forb.status === 403, forb);
await ctx.close();
({ ctx, page } = await device('sc-off'));
await login(page, who(L.csSC));
await myCat(page); await page.evaluate(() => buildNav()); await sleep(300);
const offHas = await navHas(page), offGuard = await page.evaluate(() => navGuardAllows('leadership'));
await page.evaluate(() => go('leadership')); await sleep(800);
const cp = await page.evaluate(() => curPage);
ok('②：S Chef S2 の人はタブが無い・直接開いても別の画面', !offHas && !offGuard && cp !== 'leadership', { offHas, offGuard, cp });
await page.evaluate(() => go('mypage'));
await page.waitForFunction(() => { const m = document.getElementById('cs4-my'); return m && /続きから入力/.test(m.innerText); }, null, { timeout: 30000 }).catch(() => {});
ok('②：マイページの自己評価と下書きはそのまま', /続きから入力/.test(await page.evaluate(() => (document.getElementById('cs4-my') || {}).innerText || '')));
await ctx.close();
({ ctx, page } = await device('so-on'));
await login(page, who(L.csSO));
await myCat(page); await page.evaluate(() => buildNav()); await sleep(300);
ok('②：S 経理 S2 の人は出る（区分ごと）', await navHas(page));
await ctx.close();
({ ctx, page } = await device('gm3'));
await login(page, GM);
m = await vsSave(page, 'S_CHEF:S2', true, 'e2e：S Chef S2 を戻す');
ok('②：S Chef S2 をオンに戻して保存', m && m.k === 'ok', m);
await ctx.close();
({ ctx, page } = await device('sc-on'));
await login(page, who(L.csSC));
await myCat(page); await page.evaluate(() => buildNav()); await sleep(300);
ok('②：オンに戻すとタブが出る', await navHas(page));
await openCs(page);
await page.locator('#cs4-my button', { hasText: '続きから入力' }).first().click();
await page.waitForFunction(() => !!document.getElementById('cs4-sf'), null, { timeout: 30000 }).catch(() => {});
const back = await page.evaluate(() => { const f = FUNERGY_CS4._t.E().sf; return f ? { n: Object.keys(f.srv).length, ent: f.srv } : null; });
ok('②：下書きが同じ内容で戻る（2 項目）', back && back.n === 2, back);
await ctx.close();

// ======================================================================= ③ 経理出力（経理 A）
({ ctx, page } = await device('of-a'));
await login(page, who(L.ofA));
await page.evaluate(() => { acctExportMonth = 0; go('acct_export'); });
await page.waitForSelector('#ax8-root', { timeout: 30000 });
await page.evaluate(() => setAcctMonth(-1));
await page.waitForSelector('#ax8-root', { timeout: 30000 });
const ids = await page.evaluate(() => FUNERGY_AX.items());
ok('③：経理の確認項目（経理：本部シフトインは CEO・GM だけ）', ids.length === 11 && !ids.includes('hq_shift') && ids.includes('hq_att') && ids.includes('sl'), ids);
const snap0 = await page.evaluate(n => JSON.stringify([ls('office_attend_' + n[0], []), ls('office_attend_' + n[1], []), ls('att_day_approve_F02', {}), ls('sl_manual_F04-P', {})]), [L.ofA, L.ofB]);
let hq = await axGet(page, 'hq_att');
const A16 = findRows(hq.rows, new RegExp('^2026-11-16\\t16〜30 日\\t' + L.ofA));
ok('③：本部勤怠明細：11/15 は 1〜15 日・11/16 は 16〜30 日（ハワイ時間の境目）', rowsHas(hq.rows, new RegExp('^2026-11-15\\t1〜15 日\\t' + L.ofA)) && A16.length === 2, A16);
ok('③：兼務の人：本部の記録と F02 の Toast の勤務（勤務先つき・区分「本部・店舗の兼務」）', A16.some(r => r[4] === '本部' && r[3] === '本部・店舗の兼務') && A16.some(r => r[4] === SN.F02 + '（Toast）' && r[8] === '2.00'), A16);
ok('③：本部だけの人', rowsHas(hq.rows, new RegExp('^2026-11-0[345]\\t1〜15 日\\t' + L.ofB + '\\t本部だけ\\t本部')));
ok('③：未確定は状態で分ける（退勤なし・記録済・承認）', rowsHas(hq.rows, new RegExp('^2026-11-17\\t16〜30 日\\t' + L.ofA + '.*退勤なし')) && rowsHas(hq.rows, new RegExp('^2026-11-14\\t1〜15 日\\t' + L.ofA + '.*\\t承認\\t')));
const totA = findRows(hq.rows, new RegExp('^' + L.ofA + '\\t本部・店舗の兼務\\t16〜30 日\\t'));
ok('③：期間合計（本部 8.50 + 店舗 2.00 = 10.50・未確定の数）', totA.length === 1 && totA[0][3] === '8.50' && totA[0][4] === '2.00' && totA[0][5] === '10.50' && /退勤なし 1/.test(totA[0][6]), totA);
ok('③：経理の出力に時給・概算給与の列は無い（CEO・GM だけ）', !rowsHas(hq.rows, /時給（\$）/) && rowsHas(hq.rows, /時給・概算給与の列は CEO・GM/));
let sl = await axGet(page, 'sl');
ok('③：シフトリーダー明細：Toast（Job）・F04-K・11/03 D・対象・手当額（経理にも＝6B）', rowsHas(sl.rows, new RegExp('^2026-11-03\\t1〜15 日\\t' + SN['F04-K'] + '\\t' + L.sl1 + '\\tD\\t[^\\t]*5\\.17h[^\\t]*\\tToast（Job: Shift Leader）\\t対象\\t10\\.00$')), findRows(sl.rows, /2026-11-03/));
ok('③：シフトリーダー明細：16〜30 日のランチ・G2 は対象外（理由）・手入力（した人）', rowsHas(sl.rows, new RegExp('^2026-11-16\\t16〜30 日\\t[^\\t]*\\t' + L.sl2 + '\\tL\\t')) && rowsHas(sl.rows, new RegExp(L.slg2 + '\\tD\\t[^\\t]*\\tToast（Job: Shift Leader）\\t対象外：Grade G2 は対象外')) && rowsHas(sl.rows, /手入力（e2e SM 2026\/11\/03 15:00）/), findRows(sl.rows, /対象外|手入力/));
const st = await axGet(page, 'store_att');
const slDay = findRows(st.rows, new RegExp('^2026-11-03\\t1〜15 日\\t' + SN['F04-K'] + '\\t' + L.sl1 + '\\t'));
const slTot = findRows(st.rows, new RegExp('^' + SN['F04-K'] + '\\t' + L.sl1 + '\\t1〜15 日\\t'));
ok('③：シフトリーダーの時間を二重に足さない（店舗勤怠の実働は 1 回だけ・期間合計も同じ）', slDay.length === 1 && slDay[0][8] === '5.17' && slTot.length === 1 && Number(slTot[0][3]) >= 5.17 && !rowsHas(st.rows, /シフトリーダー/), { slDay, slTot });
ok('③：店舗勤怠明細：未承認・修正待ち・打刻欠け（退勤なし）を状態で分ける', ((st.un['未承認'] || 0) + (st.un['修正待ち'] || 0)) > 0 && (st.un['打刻欠け'] || 0) >= 1 && rowsHas(st.rows, new RegExp('^2026-11-20\\t16〜30 日\\t' + SN.F02 + '\\t' + L.open + '\\t[^\\t]*\\t—\\t.*打刻欠け')), { un: st.un, row: findRows(st.rows, new RegExp(L.open + '\\t')).slice(0, 2) });
// 月まるごと・範囲
await page.evaluate(() => FUNERGY_AX.h.pat('month'));
hq = await axGet(page, 'hq_att');
ok('③：月まるごと：期間は「月（1〜30 日）」・期間合計は 1 行', rowsHas(hq.rows, new RegExp('^2026-11-16\\t月（1〜30 日）\\t' + L.ofA)) && findRows(hq.rows, new RegExp('^' + L.ofA + '\\t本部・店舗の兼務\\t月')).length === 1);
await page.evaluate(() => { FUNERGY_AX.h.pat('half'); FUNERGY_AX.h.scope('hq'); });
const stHq = await axGet(page, 'store_att');
hq = await axGet(page, 'hq_att');
ok('③：範囲「本部」：店舗勤怠は 0 件・本部勤怠は本部の人', stHq.n === 0 && rowsHas(hq.rows, new RegExp(L.ofB)), stHq.n);
await page.evaluate(() => { FUNERGY_AX.h.scope('store'); FUNERGY_AX.h.store('F02'); });
hq = await axGet(page, 'hq_att');
const hqF02 = hq.rows.filter(r => /^2026-11-\d\d$/.test(String(r[0])));
ok('③：範囲「店舗 F02」：本部勤怠は F02 での本部の人の勤務だけ（11/16 の兼務を含む）', hq.n === hqF02.length && hqF02.length >= 1 && hqF02.every(r => r[4] === SN.F02 + '（Toast）') && hqF02.some(r => r[0] === '2026-11-16' && r[2] === L.ofA && r[8] === '2.00'), hqF02);
await page.evaluate(() => FUNERGY_AX.h.scope('all'));
// 一覧の件数と未確定
await page.waitForFunction(() => document.querySelectorAll('#ax8-root [data-ax8-n]').length >= 11 && Array.from(document.querySelectorAll('#ax8-root [data-ax8-n]')).every(x => x.getAttribute('data-ax8-n') !== ''), null, { timeout: 90000 }).catch(() => {});
await shot(page, '06-acct-items', true);
const listTxt = await page.evaluate(() => document.getElementById('ax8-root').innerText);
ok('③：一覧に件数・未確定（支給の確定値と分ける）', /本部勤怠明細/.test(listTxt) && /退勤なし/.test(listTxt) && /未承認|修正待ち/.test(listTxt), listTxt.slice(0, 300));
// ファイル（CSV・まとめて Excel）
let [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), page.locator('[data-ax8-out="hq_att:csv"]').click()]);
let txt = fs.readFileSync(await dl.path(), 'utf8');
ok('③：CSV（本部勤怠明細）のファイル', /本部勤怠明細/.test(txt) && txt.includes(L.ofA) && /2026-11-16/.test(txt), dl.suggestedFilename());
[dl] = await Promise.all([page.waitForEvent('download', { timeout: 120000 }), page.locator('[data-ax8-book]').click()]);
txt = fs.readFileSync(await dl.path(), 'utf8');
const sheets = (txt.match(/<Worksheet ss:Name="([^"]+)"/g) || []).map(x => x.replace(/^.*Name="|"$/g, ''));
ok('③：まとめて Excel（一覧＋項目ごとのタブ 11）', sheets.length === 12 && sheets[0] === '一覧' && sheets.some(s => /本部勤怠明細/.test(s)) && sheets.some(s => /シフトリーダー明細/.test(s)), sheets);
const snap1 = await page.evaluate(n => JSON.stringify([ls('office_attend_' + n[0], []), ls('office_attend_' + n[1], []), ls('att_day_approve_F02', {}), ls('sl_manual_F04-P', {})]), [L.ofA, L.ofB]);
ok('③：出力しても勤怠・承認・手当の記録は変わらない', snap0 === snap1);
await ctx.close();
// 事務Crew：本部勤怠は全員分（7B）・手当額の列は無い・経理だけの項目は出ない
({ ctx, page } = await device('oc'));
await login(page, who(L.oc));
await page.evaluate(() => { acctExportMonth = -1; go('acct_export'); });
await page.waitForSelector('#ax8-root', { timeout: 30000 });
const idsOc = await page.evaluate(() => FUNERGY_AX.items());
ok('③：事務Crew の項目（カードレシート・請求書・棚卸・本部シフトインは出ない）', !['receipt', 'invoice', 'inventory', 'hq_shift'].some(x => idsOc.includes(x)) && idsOc.includes('hq_att'), idsOc);
hq = await axGet(page, 'hq_att'); sl = await axGet(page, 'sl');
ok('③：事務Crew：本部勤怠明細は全員分（7B）・時給の列は無い', rowsHas(hq.rows, new RegExp(L.ofA)) && rowsHas(hq.rows, new RegExp(L.ofB)) && !rowsHas(hq.rows, /時給（\$）/));
ok('③：事務Crew：シフトリーダー明細に手当額の列は無い（理由の 1 行）', !rowsHas(sl.rows, /手当額（\$）/) && rowsHas(sl.rows, /手当額の列は入れていません/));
await shot(page, '07-acct-oc', true);
await ctx.close();

// ======================================================================= ④ 本部勤怠の修正 18:00 → 18:30（古い写しの端末・消した日）
const C = await device('stale');   // 古い写しの端末（GM）：先に読んでおく
await login(C.page, GM);
await C.page.evaluate(async n => { for (const x of n) await pullOpKey('office_attend_' + x); }, [L.ofA, L.ofB]);
const oldC = await C.page.evaluate(n => (getOfficeAttend(n).find(r => r.date === '2026-11-16') || {}).out, L.ofA);
({ ctx, page } = await device('of-a2'));
await login(page, who(L.ofA));
await page.evaluate(n => { officeAttendName = n; officeAttendMonth = '2026-11'; officeMgrTab = 'attend'; _acCat = 'attend'; _acSub = 'attend'; go('acct_center'); }, L.ofA);
await page.waitForSelector('#oa-save-banner', { timeout: 30000, state: 'attached' });
await sleep(1500);
await page.evaluate(n => officeAttendEdit(n, '2026-11-16', 'out', '18:30'), L.ofA);
const sv = await waitFor(async () => { const s = await page.evaluate(n => { const x = oaSaveOf(n, '2026-11-16'); return x && x.st; }, L.ofA); return s === 'ok' ? s : null; }, 30000);
const cell = await page.evaluate(() => { const td = Array.from(document.querySelectorAll('[id^="oa-sv-"]')).find(x => /2026-11-16$/.test(x.id)); return td ? td.innerText : ''; });
ok('④：直したら「保存中」→ クラウドに届いて「保存済み（時刻）」', sv === 'ok' && /保存済み \d\d\/\d\d \d\d:\d\d/.test(cell), cell);
await shot(page, '08-hq-saved');
// 古い写しの端末が、同じ人の別の日（11/14 の休憩）を直して送る → 11/16 は戻らない
ok('④：古い写しの端末は 11/16 を 18:00 のまま持っている', oldC === '18:00', oldC);
await C.page.evaluate(n => officeAttendEdit(n, '2026-11-14', 'breakMin', 45), L.ofA);
await waitFor(async () => (await C.page.evaluate(n => { const x = oaSaveOf(n, '2026-11-14'); return x && x.st; }, L.ofA)) === 'ok' || null, 30000);
// 消した日：経理 A の端末で経理 B の 11/20 を消す → 古い写しの端末が経理 B の別の日を直しても戻らない
await page.evaluate(n => officeAttendDelDay(n, '2026-11-20'), L.ofB);
await waitFor(async () => (await page.evaluate(n => { const x = oaSaveOf(n, '2026-11-20'); return x && x.st; }, L.ofB)) === 'ok' || null, 30000);
await C.page.evaluate(n => officeAttendEdit(n, '2026-11-05', 'breakMin', 15), L.ofB);
await waitFor(async () => (await C.page.evaluate(n => { const x = oaSaveOf(n, '2026-11-05'); return x && x.st; }, L.ofB)) === 'ok' || null, 30000);
await C.ctx.close();
// ほかの端末（GM・新しくログイン）：本部タイムカード・経理の確認・新しい出力
const G2 = await device('gm4');
await login(G2.page, GM);
await G2.page.evaluate(async n => { for (const x of n) await pullOpKey('office_attend_' + x); }, [L.ofA, L.ofB]);
const g16 = await G2.page.evaluate(n => getOfficeAttend(n).find(r => r.date === '2026-11-16'), L.ofA);
const g14 = await G2.page.evaluate(n => getOfficeAttend(n).find(r => r.date === '2026-11-14'), L.ofA);
const g20 = await G2.page.evaluate(n => getOfficeAttend(n).find(r => r.date === '2026-11-20'), L.ofB);
ok('④：ほかの端末でも 18:30（古い写しの端末が送っても戻らない）・実働 +30 分', g16 && g16.out === '18:30' && g16.hours === 9, g16);
ok('④：古い写しの端末の変更（11/14 休憩 45 分）も入る・承認のあとの修正は「修正あり（承認待ち）」', g14 && g14.breakMin === 45 && g14.status === '記録済' && !!g14.reedit, g14);
ok('④：消した日（11/20）は戻らない', !g20, g20 || null);
await G2.page.evaluate(() => { acctExportMonth = -1; go('acct_export'); });
await G2.page.waitForSelector('#ax8-root', { timeout: 30000 });
hq = await axGet(G2.page, 'hq_att');
const r16 = findRows(hq.rows, new RegExp('^2026-11-16\\t16〜30 日\\t' + L.ofA + '\\t[^\\t]*\\t本部\\t'));
ok('④：新しい出力も 18:30・9.00 h・最終保存・修正の記録（18:00 → 18:30）', r16.length === 1 && r16[0][6] === '18:30' && r16[0][8] === '9.00' && /退勤 18:00 → 18:30/.test(r16[0][11]) && !!r16[0][10], r16);
ok('④：GM の出力には時給・概算給与の列（CEO・GM）', rowsHas(hq.rows, /時給（\$）/));
const totA2 = findRows(hq.rows, new RegExp('^' + L.ofA + '\\t本部・店舗の兼務\\t16〜30 日\\t'));
ok('④：期間合計も +30 分（本部 9.00・合計 11.00）', totA2.length === 1 && totA2[0][3] === '9.00' && totA2[0][5] === '11.00', totA2);
await G2.page.evaluate(n => { officeAttendName = n; officeAttendMonth = '2026-11'; officeMgrTab = 'attend'; _acCat = 'attend'; _acSub = 'attend'; go('acct_center'); }, L.ofA);
await G2.page.waitForSelector('#oa-save-banner', { timeout: 30000, state: 'attached' });
const outVal = await G2.page.evaluate(() => { const i = Array.from(document.querySelectorAll('input[type=time]')).filter(x => /'2026-11-16','out'/.test(x.getAttribute('onchange') || '')); return i.length ? i[0].value : ''; });
ok('④：ほかの端末の本部タイムカード（経理の確認）も 18:30', outVal === '18:30', outVal);
await G2.ctx.close();

// ======================================================================= ⑤ 保存の失敗（保存済みにしない・もう一度で 1 回だけ）
await page.route('**/rest/v1/app_state*', route => (route.request().method() === 'GET' ? route.continue() : route.abort()));
await page.evaluate(n => officeAttendEdit(n, '2026-11-16', 'out', '18:45'), L.ofA);
const f1 = await waitFor(async () => { const s = await page.evaluate(n => { const x = oaSaveOf(n, '2026-11-16'); return x && x.st; }, L.ofA); return s && s !== 'saving' ? s : null; }, 40000);
const fcell = await page.evaluate(() => { const td = Array.from(document.querySelectorAll('[id^="oa-sv-"]')).find(x => /2026-11-16$/.test(x.id)); return td ? td.innerText : ''; });
const ban = await page.evaluate(() => (document.querySelector('[data-oa-banner]') || {}).innerText || '');
ok('⑤：届かなかったら「保存失敗」（保存済みにしない）・入力は残る・帯', f1 === 'fail' && /保存失敗/.test(fcell) && !/保存済み/.test(fcell) && /保存できていない日/.test(ban) && (await page.evaluate(n => getOfficeAttend(n).find(r => r.date === '2026-11-16').out, L.ofA)) === '18:45', { f1, fcell, ban });
await shot(page, '09-hq-failed');
await page.unroute('**/rest/v1/app_state*');
await page.locator('[id^="oa-sv-"] button', { hasText: 'もう一度' }).first().click();
const f2 = await waitFor(async () => { const s = await page.evaluate(n => { const x = oaSaveOf(n, '2026-11-16'); return x && x.st; }, L.ofA); return s === 'ok' ? s : null; }, 40000);
ok('⑤：もう一度 → 保存済み', f2 === 'ok');
await ctx.close();
const G3 = await device('gm5');
await login(G3.page, GM);
await G3.page.evaluate(n => pullOpKey('office_attend_' + n), L.ofA);
const g16b = await G3.page.evaluate(n => getOfficeAttend(n).find(r => r.date === '2026-11-16'), L.ofA);
const ed = (g16b && g16b.edits || []).map(x => x.what);
ok('⑤：クラウドは 18:45・修正の記録は 1 回だけ増える（18:30 → 18:45 が 1 つ）', g16b && g16b.out === '18:45' && ed.filter(x => /18:30 → 18:45/.test(x)).length === 1 && ed.filter(x => /18:00 → 18:30/.test(x)).length === 1, ed);
await G3.ctx.close();

const pass = results.filter(r => r.ok).length;
console.log(`\n${pass}/${results.length}  pageerror ${allErrors.length}`);
if (allErrors.length) console.log(allErrors.slice(0, 10));
if (OUT) fs.writeFileSync(OUT, JSON.stringify({ pass, total: results.length, errors: allErrors, results }, null, 1));
process.exit(pass === results.length && !allErrors.length ? 0 : 1);
