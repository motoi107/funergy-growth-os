// v1287：マイページのセルフレビュー（2026 Q4 の自己評価）と自分の結果が、英語を選ぶと全部英語になることを、本物のブラウザ（Chromium）で確かめる。
// 模擬サーバー（本物の関数 secure-state＝SS_REAL=1、本物の SQL を PGlite に＝CSQ4_DB=1）と合成データだけ（本番にはつながない）。
//   node tests/perf/gen-data.mjs /tmp/v1287/base.json 2026-12-01
//   node tests/e2e-v1246/data-v1246.mjs /tmp/v1287/base.json /tmp/v1287/d1246.json
//   node tests/e2e-v1247/data-v1247.mjs /tmp/v1287/d1246.json /tmp/v1287/d1247.json
//   node tests/e2e-v1248/data-v1248.mjs /tmp/v1287/d1247.json /tmp/v1287/data.json
//   DATA_FILE=/tmp/v1287/data.json VENDOR_DIR=/tmp/e2e/vendor/node_modules CERT_DIR=/tmp/e2e/cert SS_REAL=1 CSQ4_DB=1 node tests/perf/server.mjs &
//   DATA_FILE=/tmp/v1287/data.json SHOTS=/tmp/v1287/shots node tests/e2e-v1287/self-review-en-v1287.mjs /tmp/v1287/result.json
// 確かめること：G2（スマホ）・G3（PC）・S Chef（スマホ）・S Office（PC）の自己評価と、承認したあとの G2・S Chef・Prep の自分の結果
//   ・英語：項目の名前・説明・正式な基準・0〜3 点の段階・カテゴリー・評価表の型・ボタン・知らせに日本語が残らない（本人と評価する人が書いた文だけはそのまま）
//   ・日本語に戻すと今までの日本語・途中の入力は言語を切り替えても消えない・送る中身は言語で変わらない
import fs from 'node:fs';
const { chromium } = await import('/opt/npm-tools/node_modules/playwright/index.mjs');
for (const k of Object.keys(process.env)) if (/proxy/i.test(k)) delete process.env[k];
const APP = process.env.APP || 'http://localhost:8080/';
const D = JSON.parse(fs.readFileSync(process.env.DATA_FILE, 'utf8'));
const OUT = process.argv[2] || '', SHOTS = process.env.SHOTS || '';
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const M = JSON.parse(fs.readFileSync(new URL('../../careerscore/cs-q4-v1.json', import.meta.url), 'utf8'));
const EN = JSON.parse(fs.readFileSync(new URL('../../careerscore/cs-q4-en-v1.json', import.meta.url), 'utf8'));
const ARGS = ['--host-resolver-rules=MAP tgbhgxzehzeouopklhje.supabase.co 127.0.0.1, MAP cdn.jsdelivr.net 127.0.0.1, MAP api.open-meteo.com 127.0.0.1, MAP archive-api.open-meteo.com 127.0.0.1', '--ignore-certificate-errors'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [], allErrors = [];
const ok = (name, cond, info) => { results.push({ name, ok: !!cond, info: info === undefined ? null : info }); console.log((cond ? 'OK  ' : 'NG  ') + name + (info !== undefined ? '  ' + JSON.stringify(info).slice(0, 500) : '')); };
const L = D.login, store = n => { const e = D.tables.employees.find(x => x.name === n); return e ? e.data.store : ''; };
const who = n => ({ loc: ['ALL', '', undefined].includes(store(n)) ? 'OFFICE' : store(n), name: n });
await fetch(APP.replace(/\/$/, '') + '/__reset').catch(() => {});
let devN = 0;
async function device(tag, mobile) {
  const dir = '/tmp/v1287/profile-' + tag + '-' + (++devN); fs.rmSync(dir, { recursive: true, force: true });
  const ctx = await chromium.launchPersistentContext(dir, Object.assign({ headless: true, args: ARGS, ignoreHTTPSErrors: true, viewport: mobile ? { width: 390, height: 844 } : { width: 1366, height: 900 }, locale: 'ja-JP', timezoneId: 'Pacific/Honolulu' }, mobile ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}));
  const page = ctx.pages()[0] || await ctx.newPage();
  page.on('pageerror', e => allErrors.push(tag + ': ' + String(e.message || e).slice(0, 300)));
  page.on('dialog', d => { page._dialog = d.message(); d.type() === 'prompt' ? d.accept('e2e').catch(() => {}) : d.accept().catch(() => {}); });
  page.sent = []; page.on('request', r => { if (/secure-state/.test(r.url()) && r.method() === 'POST') { try { const b = JSON.parse(r.postData() || '{}'); if (/^cs4_self_/.test(b.action || '')) page.sent.push(b); } catch { /* */ } } });
  await page.goto(APP);
  await page.waitForFunction(() => document.querySelectorAll('#login-store-grid .store-btn').length > 2, null, { timeout: 120000 });
  return { ctx, page };
}
async function login(page, w) {
  await page.evaluate(s => loginPickLocation(s), w.loc);
  await page.locator('#login-name-grid .store-btn', { hasText: w.name }).first().click();
  if (await page.evaluate(() => { const m = document.getElementById('login-step-mail'); return !!(m && m.style.display !== 'none'); }).catch(() => false)) await page.click('#ml-pin');
  await page.fill('#login-pin-input', '1234'); await page.click('#login-pin-btn');
  await page.waitForFunction(() => { const a = document.getElementById('app-shell'); return a && getComputedStyle(a).display !== 'none' && document.getElementById('main-content').children.length > 0; }, null, { timeout: 120000 });
  await page.waitForFunction(() => window._heavyPending === false && !window._uxOpsBusy, null, { timeout: 120000, polling: 100 });
  await sleep(1500);
}
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: SHOTS + '/' + name + '.png' }).catch(() => {}); };
const ss = (page, body) => page.evaluate(b => ssCall(Object.assign({ ms: 30000 }, b)), body);
async function myPage(page) { await page.evaluate(() => go('mypage')); await page.waitForFunction(() => { const m = document.getElementById('cs4-my'); return m && !/読み込んでいます|Loading/.test(m.innerText); }, null, { timeout: 40000 }); await sleep(400); }
// 言語の切り替え：マイページにボタンがある人（crew・G2・G3）はボタンで、無い人（本部）はログインの画面で選んだときと同じに
async function lang(page, l) { const btn = page.locator('#main-content button', { hasText: l === 'en' ? /^English$/ : /^日本語$/ }); if (await btn.count()) await btn.first().click(); else await page.evaluate(x => { setLang(x); buildNav(); renderPage('mypage'); }, l); await page.waitForFunction(() => { const m = document.getElementById('cs4-my'); return m && !/読み込んでいます|Loading/.test(m.innerText); }, null, { timeout: 40000 }); await sleep(300); }
// 見える文ぜんぶ（閉じている説明も開いて読む・開きの状態は戻す）と入れ物の中の薄い字。USER＝人が書いた文
const USER = ['忙しい日に仲間へ声をかけた', '今期は任されていない', '役割に無い', '改装のため', '手順を守れている', '提案を増やす', '発注を覚える'];
const words = page => page.evaluate(() => { const r = document.getElementById('cs4-my'), ds = [...r.querySelectorAll('details')], was = ds.map(d => d.open); ds.forEach(d => { d.open = true; }); const t = r.innerText + '\n' + [...r.querySelectorAll('[placeholder],[title],[aria-label]')].map(x => [x.getAttribute('placeholder'), x.title, x.getAttribute('aria-label')].filter(Boolean).join('\n')).join('\n'); ds.forEach((d, i) => { d.open = was[i]; }); return t; });
const JP = /[\u3000-\u30ff\u3400-\u9fff\uff00-\uffef]/;
const left = t => [...new Set(t.split('\n').map(x => USER.reduce((s, u) => s.split(u).join(''), x).replace(/／(?=(?:HR|AC|OF)-)/g, '/').trim()).filter(x => JP.test(x)))];
const itemsOf = s => M.systems[s].items;
const toastText = page => page.evaluate(() => (document.getElementById('ux-toasts') || document.body).innerText);

// ======================================================================= 準備：GM がキャリア設定を入れる
let { ctx: gctx, page: gm } = await device('gm');
await login(gm, who(L.gm));
ok('アプリの版が 1287 以上', Number(await gm.evaluate(() => APP_VERSION)) >= 1287);
const r0 = await ss(gm, { action: 'cs_set_save', reason: 'e2e v1287', items: [{ op: 'add', emp: L.csG2Id, starts: '2026-10-01', system: 'G', grade: 'G2', axis: 'Kitchen中心' }, { op: 'add', emp: L.slId, starts: '2026-10-01', system: 'G', grade: 'G3', axis: '両部門育成' },
  { op: 'add', emp: L.csSCId, starts: '2026-10-01', system: 'S_CHEF', grade: 'S2' }, { op: 'add', emp: L.csSOId, starts: '2026-10-01', system: 'S_OFFICE', grade: 'S2' }, { op: 'add', emp: L.csPPId, starts: '2026-10-01', system: 'PREP', grade: 'P2' }] });
ok('準備：キャリア設定に 5 人', r0.ok && r0.j.ok, r0.j || r0);

// ======================================================================= 自己評価（4 つの評価表）
for (const [k, n, sys, mobile] of [['G2', L.csG2, 'G', true], ['G3', L.sl, 'G', false], ['S Chef', L.csSC, 'S_CHEF', true], ['S Office', L.csSO, 'S_OFFICE', false]]) {
  const { ctx, page } = await device('p-' + sys + '-' + k.replace(/\W/g, ''), mobile);
  await login(page, who(n)); await myPage(page);
  ok(k + '：日本語の入口', /今期の自己評価/.test(await words(page)));
  await lang(page, 'en');
  let t = await words(page);
  ok(k + '：英語の入口に日本語が無い', /Self-review for this period/.test(t) && !left(t).length, left(t));
  if (mobile) ok(k + '：上のメニューの名前も切り替えてすぐ英語', /^Menu$/.test(await page.evaluate(() => [...document.querySelectorAll('button')].filter(x => x.offsetWidth && x.querySelector('.ti-menu-2')).map(x => x.innerText.trim())[0] || '')));
  await page.locator('#cs4-my button', { hasText: 'Start self-review' }).first().click();
  await page.waitForFunction(() => !!document.getElementById('cs4-sf'), null, { timeout: 30000 });
  t = await words(page);
  const its = itemsOf(sys), e = EN.systems[sys], flat = s => s.replace(/\s+/g, ' ').trim(), T = flat(t);
  ok(k + '：英語の自己評価に日本語が無い（' + its.length + ' 項目）', !left(t).length, left(t).slice(0, 8));
  const miss = its.filter(it => !['name', 'desc', 'detail'].every(f => !it[f] || T.includes(flat(e.items[it.id][f]))));
  ok(k + '：項目の名前・説明・正式な基準が全部英語で出る', !miss.length, miss.map(x => x.id));
  ok(k + '：カテゴリーと 0〜3 点の段階も英語', Object.values(e.categories).every(c => T.includes(c.name)) && Object.values(EN.scale).every(s => t.split(s).length - 1 >= its.length), Object.values(e.categories).map(c => c.name));
  const wide = await page.evaluate(() => { const r = document.getElementById('cs4-my'); return [...r.querySelectorAll('*')].filter(x => x.scrollWidth > x.clientWidth + 2 && getComputedStyle(x).overflowX === 'visible' && x.clientWidth > 0 && getComputedStyle(x).display !== 'inline').length + (document.documentElement.scrollWidth > innerWidth + 1 ? 100 : 0); });
  ok(k + '：英語の文が幅からはみ出さない（' + (mobile ? 390 : 1366) + 'px）', wide === 0, wide);
  await page.evaluate(() => document.getElementById('cs4-my').scrollIntoView({ block: 'start' })); await sleep(300); await shot(page, k.replace(' ', '') + '-en-1');
  // 点・理由・コメント → 言語を切り替えても残る
  await page.locator('#cs4s-0 .cs4-sf-sc button').nth(2).click(); await sleep(150);
  await page.locator('#cs4s-0 textarea').last().fill(USER[0]);
  await page.locator('#cs4s-1 .cs4-sf-sc button').nth(4).click(); await sleep(150);
  await page.locator('#cs4s-1 textarea').first().fill(USER[1]);
  await page.evaluate(() => FUNERGY_CS4.h.selfSave()); await page.waitForFunction(() => { const f = FUNERGY_CS4._t.E().sf; return f && f.st === 'saved' && !Object.keys(f.pend).length; }, null, { timeout: 30000 });
  await page.locator('#cs4-sf-bar button', { hasText: 'Submit self-review' }).click(); await sleep(700);
  const ts = await toastText(page);
  ok(k + '：足りないまま提出したときの知らせが英語', /Some items are not filled in/.test(ts) && !/入っていない項目/.test(ts), ts.slice(0, 160));   // 模擬サーバーでは売上の同期の知らせ（この変更とは別）が一緒に出ることがある
  t = await words(page);
  ok(k + '：足りない項目の一覧も英語', /Items not filled in/.test(t) && !left(t).length, left(t).slice(0, 5));
  await shot(page, k.replace(' ', '') + '-en-2');
  await lang(page, 'ja');
  t = await words(page); const J = flat(t);
  ok(k + '：日本語に戻すと今までの日本語（項目・説明・段階）', its.every(it => J.includes(flat(it.name)) && J.includes(flat(it.desc))) && Object.values(M.scale).every(s => t.includes(s)) && !J.includes(flat(e.items[its[0].id].name)));
  const kept = () => page.evaluate(() => [document.querySelector('#cs4s-0 .cs4-sf-sc button.on b').innerText, [...document.querySelectorAll('#cs4s-0 textarea')].pop().value, document.querySelector('#cs4s-1 textarea').value]);
  const k1 = await kept(); await lang(page, 'en'); const k2 = await kept();
  ok(k + '：言語を切り替えても入力が残る', JSON.stringify(k1) === JSON.stringify(['2', USER[0], USER[1]]) && JSON.stringify(k1) === JSON.stringify(k2), k2);
  const sv = page.sent.find(b => b.action === 'cs4_self_save');
  ok(k + '：送る中身は番号と点と本人の文だけ（英語の文は送らない）', sv && Object.keys(sv.entries).every(id => its.some(x => x.id === id)) && sv.entries[its[0].id].score === 2 && sv.entries[its[0].id].evidence === USER[0] && !/Key points|teammates/.test(JSON.stringify(page.sent)), sv && Object.keys(sv.entries));
  if (k === 'G2' || k === 'S Chef') {   // 全部入れて提出（英語のまま）→ GM が評価して承認 → 自分の結果
    const emp = k === 'G2' ? L.csG2Id : L.csSCId;
    await page.evaluate(() => { for (let i = 2; i < 200; i++) { const b = document.querySelector('#cs4s-' + i + ' .cs4-sf-sc button:nth-child(3)'); if (!b) break; b.click(); } });
    await page.evaluate(() => FUNERGY_CS4.h.selfSave()); await page.waitForFunction(() => { const f = FUNERGY_CS4._t.E().sf; return f && f.st === 'saved' && !Object.keys(f.pend).length; }, null, { timeout: 30000 });
    await page.locator('#cs4-sf-bar button', { hasText: 'Submit self-review' }).click(); await page.waitForFunction(() => { const f = FUNERGY_CS4._t.E().sf; return f && f.state === 'submitted'; }, null, { timeout: 30000 }); await sleep(400);
    t = await words(page);
    ok(k + '：提出の確かめ・提出したあとの画面も英語', page._dialog && /Submit your self-review/.test(page._dialog) && !JP.test(page._dialog) && !left(t).length, left(t).slice(0, 5));
    const g = await ss(gm, { action: 'cs4_get', emp }), ev = g.j.evals.find(x => x.status === 'draft'), ids = its.map(x => x.id), en = {};
    ids.forEach((id, i) => { en[id] = { status: 'SCORED', score: i % 3 === 0 ? 3 : 2 }; });
    en[ids[0]].feedbackComment = USER[4];
    if (sys === 'G') { en['05-01'] = { status: 'UNASSIGNED', unassignedReason: USER[1], feedbackComment: USER[5] }; en['06-16'] = { status: 'NOT_APPLICABLE', naReasonType: 'ROLE_NOT_APPLICABLE', naReason: USER[2] }; en['04-17'] = { status: 'NOT_APPLICABLE', naReasonType: 'COMPANY_UNASSIGNED_THIS_PERIOD', naReason: USER[3], periodOnly: true, periodFrom: '2026-10-01', periodTo: '2026-12-31' }; }
    else en['CF-32'] = { status: 'NOT_APPLICABLE', naReasonType: 'ROLE_NOT_APPLICABLE', naReason: USER[2] };
    const s1 = await ss(gm, { action: 'cs4_save', id: ev.id, expect: ev.ver, entries: en, feedback: { good: USER[4], improve: USER[5], next: USER[6] } });
    const s2 = s1.ok ? await ss(gm, { action: 'cs4_act', id: ev.id, expect: s1.j.ver, act: 'submit' }) : s1, s3 = s2.ok ? await ss(gm, { action: 'cs4_act', id: ev.id, expect: s2.j.ver, act: 'confirm' }) : s2;
    ok(k + '：GM が評価して承認（本物の関数と SQL）', s3.ok && s3.j, s3.j ? { id: s3.j.id, status: s3.j.status } : s3);
    await page.evaluate(() => { FUNERGY_CS4.h.selfClose(); }); await sleep(300); await page.evaluate(() => FUNERGY_CS4.h.myRetry()); await page.waitForFunction(() => { const x = FUNERGY_CS4._t.E().me; return x && x.state === 'published'; }, null, { timeout: 30000 }); await lang(page, 'en');
    t = await words(page); const R = flat(t);
    const want = sys === 'G' ? [e.items['05-01'].name, e.items['06-16'].name, e.items['04-17'].name, e.items['01-01'].name, ...Object.values(e.categories).map(c => c.name)] : [e.items['CF-32'].name, e.items['01-01'].name, ...Object.values(e.categories).map(c => c.name)];
    ok(k + '：自分の結果（カテゴリー別・任されていない・非該当・コメント）が英語', /Confirmed and published/.test(t) && want.every(w => R.includes(flat(w))) && !left(t).length, { left: left(t).slice(0, 6), miss: want.filter(w => !R.includes(flat(w))) });
    ok(k + '：人が書いた文はそのまま', R.includes(USER[4]) && R.includes(USER[6]));
    await page.evaluate(() => { document.querySelectorAll('#cs4-my details').forEach(d => { d.open = true; }); document.getElementById('cs4-my').scrollIntoView({ block: 'start' }); }); await sleep(300); await shot(page, k.replace(' ', '') + '-en-result');
    await lang(page, 'ja'); t = await words(page);
    ok(k + '：結果も日本語に戻すと日本語', (sys === 'G' ? M.systems.G : M.systems.S_CHEF).categories.every(c => t.includes(c.name)) && !/Confirmed and published/.test(t));
  }
  await ctx.close();
}

// ======================================================================= Prep：自分の結果
{
  const st = await ss(gm, { action: 'cs4_start', emp: L.csPPId }); const P = M.systems.PREP, en = {}; P.items.forEach(x => { en[x.id] = { status: 'SCORED', score: 2, feedbackComment: x.id === 'PH1' ? USER[4] : undefined }; }); delete en.H3.feedbackComment;
  const g = await ss(gm, { action: 'cs4_get', emp: L.csPPId }), ev = g.j.evals.find(x => x.id === st.j.id);
  const s1 = await ss(gm, { action: 'cs4_save', id: ev.id, expect: ev.ver, entries: JSON.parse(JSON.stringify(en)), prep: { quality: { Q1: 'clear', Q2: 'not_clear', Q3: 'clear' }, currentStep: 'P2' } });
  const s2 = s1.ok ? await ss(gm, { action: 'cs4_act', id: ev.id, expect: s1.j.ver, act: 'submit' }) : s1, s3 = s2.ok ? await ss(gm, { action: 'cs4_act', id: ev.id, expect: s2.j.ver, act: 'confirm' }) : s2;
  ok('Prep：GM が評価して承認', s3.ok, s3.j || s3);
  const { ctx, page } = await device('p-prep', true); await login(page, who(L.csPP)); await myPage(page); await lang(page, 'en');
  const t = await words(page), e = EN.systems.PREP.items;
  ok('Prep：自分の結果が英語（出来ばえの 3 つ・コメントの項目）', ['Q1', 'Q2', 'Q3'].every(q => t.includes(q + ' ' + e[q].name)) && t.includes('PH1 ' + e.PH1.name) && !left(t).length, left(t));
  await page.evaluate(() => document.getElementById('cs4-my').scrollIntoView({ block: 'start' })); await sleep(300); await shot(page, 'Prep-en-result');
  await ctx.close();
}
await gctx.close();
ok('ページのエラー 0', !allErrors.length, allErrors.slice(0, 5));
const ng = results.filter(r => !r.ok).length;
console.log('\n' + (results.length - ng) + '/' + results.length + ' OK');
if (OUT) fs.writeFileSync(OUT, JSON.stringify({ at: new Date().toISOString(), results, allErrors }, null, 1));
process.exit(ng ? 1 : 0);
