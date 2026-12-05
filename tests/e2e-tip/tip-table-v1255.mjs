// v1255（Moto さん 12/5「Tip管理 ＞ 配分表｜全員の氏名と配分額を確認できるようにする」）：本物の Chromium で確かめる。
// 模擬サーバー（tests/perf/server.mjs・SS_REAL=1）と合成データ（tests/perf/gen-data.mjs ＋ tests/e2e-tip/data-tip.mjs）だけ。本番にはつながない。
//   TODAY=$(TZ=Pacific/Honolulu date +%F)
//   node tests/perf/gen-data.mjs /tmp/tipt/data.json $TODAY
//   node tests/e2e-tip/data-tip.mjs /tmp/tipt/data.json /tmp/tipt/data-many.json $TODAY
//   DATA_FILE=/tmp/tipt/data-many.json VENDOR_DIR=/tmp/e2e/vendor/node_modules CERT_DIR=/tmp/e2e/cert SS_REAL=1 node tests/perf/server.mjs &
//   DATA=/tmp/tipt/data-many.json SHOTS=/tmp/tipt/shots node tests/e2e-tip/tip-table-v1255.mjs /tmp/tipt/result.json
// 今月 2 日以降のハワイの日に流す（前日までの勤怠がある前提）。
// 確かめること（端末ごと）：
//   ・ふつうの操作だけ（PC はマウスのホイール＝CDP の synthesizeScrollGesture、スマホ・タブレットは指のスワイプ＝Input.dispatchTouchEvent）で、
//     先頭から最後の人・配分合計まで、全員の名前が一度は画面に見える（PC は名前の行が見えているあいだ、日付の見出しも見える）
//   ・元の明細（その日ごとの calcTipDistribution＝保存した勤怠からの配分）と表を照らす：人数・重複・欠け・1 人ずつの金額・合計
//   ・保存した勤怠（tip_labor）に出た名前は、表・「配分に出ていない出勤者」・No Tip のどれかに必ず入る（取得や描画の件数で落ちていない）
//   ・店・期間を画面のボタンで切り替えたあと、読み込み直したあとも同じ
//   ・PC は横にも動かせて、名前の列と期間の合計の列が見えたまま・長い名前は全部読める
const tryMods = [process.env.PLAYWRIGHT_MODULE, 'playwright', '/opt/npm-tools/node_modules/playwright/index.mjs', '/opt/node-tools/node_modules/playwright/index.mjs'].filter(Boolean);
/* ENGINE=webkit で Safari の描画エンジン（WebKit）でも流せる。WebKit には CDP が無いので、指のスワイプ・ホイールの代わりに page.mouse.wheel で動かす */
const ENGINE = process.env.ENGINE === 'webkit' ? 'webkit' : 'chromium';
let chromium = null;
for (const m of tryMods) { try { const mod = await import(m); if (mod[ENGINE]) { chromium = mod[ENGINE]; break; } } catch (e) { /* 次を試す */ } }
if (!chromium) throw new Error('Playwright が見つかりません（PLAYWRIGHT_MODULE に index.mjs の場所を入れてください）');
import fs from 'node:fs';
for (const k of Object.keys(process.env)) if (/proxy/i.test(k)) delete process.env[k];
const APP = process.env.APP || 'http://localhost:8080/';
const DATAFILE = process.env.DATA || '/tmp/tipt/data-many.json';
const SNAP = JSON.parse(fs.readFileSync(DATAFILE, 'utf8'));
const LOGIN = SNAP.login;
const ARGS = ['--host-resolver-rules=MAP tgbhgxzehzeouopklhje.supabase.co 127.0.0.1, MAP cdn.jsdelivr.net 127.0.0.1, MAP api.open-meteo.com 127.0.0.1, MAP archive-api.open-meteo.com 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1', '--ignore-certificate-errors'];
const SHOTS = process.env.SHOTS || '';
const OUT = process.argv[2] || '';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [], report = [], blocked = [];
const ok = (name, cond, info) => { results.push({ name, ok: !!cond }); console.log((cond ? 'OK  ' : 'NG  ') + name + (info !== undefined ? '  ' + JSON.stringify(info).slice(0, 400) : '')); };
try { await fetch(APP + '__reset'); } catch (e) { /* 前の回の保存を消す（模擬サーバーだけ） */ }

const STORE = 'F02', OTHER = 'F01';
const CONFIGS = [
  { tag: 'PC 1440×900・日本語・マウス', W: 1440, H: 900, touch: false, lang: 'ja', full: true },
  { tag: 'PC 1280×720・英語・マウス', W: 1280, H: 720, touch: false, lang: 'en', horiz: true },
  { tag: 'スマホ縦 390×844・日本語・指', W: 390, H: 844, touch: true, lang: 'ja', full: true },
  { tag: 'スマホ縦 390×844・英語・指', W: 390, H: 844, touch: true, lang: 'en' },
  { tag: 'スマホ横 844×390・指', W: 844, H: 390, touch: true, lang: 'ja' },
  { tag: 'タブレット縦 820×1180・指', W: 820, H: 1180, touch: true, lang: 'ja' },
];

async function open(c) {
  const dir = '/tmp/tip1255-' + ENGINE + '-' + c.W + 'x' + c.H + '-' + c.lang; fs.rmSync(dir, { recursive: true, force: true });
  const ctx = await chromium.launchPersistentContext(dir, { headless: true, args: ENGINE === 'chromium' ? ARGS : [], ignoreHTTPSErrors: true,
    viewport: { width: c.W, height: c.H }, isMobile: c.touch && c.W < 768, hasTouch: c.touch, deviceScaleFactor: c.touch ? 2 : 1 });
  if (ENGINE === 'webkit') {
    /* WebKit には --host-resolver-rules が無い：模擬サーバー（:443）へ Host ごとに回し、ほかの宛先は外へ出さずに止める（本番にはつながない） */
    const MAPPED = ['tgbhgxzehzeouopklhje.supabase.co', 'cdn.jsdelivr.net', 'api.open-meteo.com', 'archive-api.open-meteo.com'];
    await ctx.route('**/*', async route => {
      const u = new URL(route.request().url());
      if (u.hostname === 'localhost' || u.hostname === '127.0.0.1') return route.continue();
      if (!MAPPED.includes(u.hostname)) { blocked.push(u.hostname); return route.abort(); }
      const res = await route.fetch({ url: 'https://127.0.0.1' + u.pathname + u.search, headers: { ...route.request().headers(), host: u.hostname } });
      return route.fulfill({ response: res });
    });
    await ctx.routeWebSocket(() => true, ws => ws.close());
  }
  const page = ctx.pages()[0] || await ctx.newPage();
  const errors = []; page.on('pageerror', e => errors.push(String(e.message || e).slice(0, 200)));
  page.on('dialog', d => d.dismiss().catch(() => {}));
  const cdp = ENGINE === 'chromium' ? await ctx.newCDPSession(page) : null;
  return { ctx, page, errors, cdp };
}
async function login(page, lang) {
  await page.goto(APP);
  await page.waitForFunction(() => document.querySelectorAll('#login-store-grid .store-btn').length > 2, null, { timeout: 120000 });
  await page.evaluate(l => setLang(l), lang);
  await page.evaluate(() => loginPickLocation('OFFICE'));
  await page.locator('#login-name-grid .store-btn', { hasText: LOGIN.gm }).first().click();
  const mail = await page.evaluate(() => { const m = document.getElementById('login-step-mail'); return !!(m && m.style.display !== 'none'); }).catch(() => false);
  if (mail) await page.click('#ml-pin');
  await page.fill('#login-pin-input', '1234'); await page.click('#login-pin-btn');
  await page.waitForFunction(() => { const a = document.getElementById('app-shell'); return a && getComputedStyle(a).display !== 'none' && document.getElementById('main-content').children.length > 0; }, null, { timeout: 120000, polling: 100 });
  await page.waitForFunction(() => window._heavyPending === false && !window._uxOpsBusy, null, { timeout: 120000, polling: 200 }).catch(() => {});
  await sleep(1500);
}
/* 店は上の店の切り替え（画面のボタン）で選ぶ。チップ管理はメニューの行き先（go）で開き、配分表のタブは押す */
async function pickStore(page, sid) {
  await page.click('#topbar-store');
  await page.locator(`[onclick="switchStore('${sid}')"]`).first().click();
  await sleep(1200);
}
async function openTip(page, sid) {
  await pickStore(page, sid);
  await page.evaluate(() => { window._u11TipDay = null; go('tip'); });
  await sleep(1200);
  await page.locator('#main-content .phase-tab', { hasText: /配分表|Distribution/ }).first().click();
  await sleep(1800);
  await page.evaluate(() => scrollTo(0, 0)); await sleep(300);
}

/* 元の明細（保存した勤怠 → その日ごとの配分）と表を照らす */
const source = page => page.evaluate(() => {
  const sid = curStore, info = tipPeriodInfo(), M = tipPeriodMatrix(sid, info);
  const per = {}, dayL = {}, dayD = {};
  let grand = 0;
  M.dists.forEach(x => { let l = 0, d = 0; (x.dist.list || []).forEach(r => { per[r.name] = (per[r.name] || 0) + (r.lunch || 0) + (r.dinner || 0); l += r.lunch || 0; d += r.dinner || 0; }); dayL[x.date] = l; dayD[x.date] = d; grand += l + d; });
  /* 保存した勤怠に出た名前（その期間・その店）。決まりで初めから数えないもの＝その日の時間が 0・Order Only のアカウント（calcTipDistribution と同じ） */
  const labor = new Set(), noTip = new Set(); let zero = 0, orderOnly = 0;
  M.dists.forEach(x => { const lab = getTipLabor(sid, x.date) || {}; Object.keys(lab).forEach(nm => { const e = lab[nm] || {};
    if (!(((+e.lunch || 0) + (+e.dinner || 0)) > 0)) { zero++; return; }
    if (isOrderOnlyAccount(nm) || isOrderOnlyAccount(e.toastName)) { orderOnly++; return; }
    labor.add(nm); if (typeof effectiveTipRate === 'function' && effectiveTipRate(nm) === 0) noTip.add(nm); }); });
  const unm = new Set(M.unmatched.map(u => u.name));
  const covered = [...labor].filter(nm => M.names.includes(nm) || unm.has(nm) || noTip.has(nm));
  return { sid, from: info.from, to: info.to, dates: M.dists.map(x => x.date), names: M.names, per, dayL, dayD, grand,
    labor: labor.size, zero, orderOnly, laborCovered: covered.length, laborMissing: [...labor].filter(nm => !covered.includes(nm)).slice(0, 5), unmatched: unm.size, noTip: noTip.size,
    sp: !!window._u11TipSpNow };
});
const domPeriod = page => page.evaluate(() => {
  const tb = document.querySelector('#main-content table.u11-tipm'); if (!tb) return null;
  const rows = [...tb.querySelectorAll('tbody tr[data-u11nm]')];
  const money = s => Number(String(s).replace(/[^0-9.\-]/g, '')) || 0;
  const sum = tb.querySelector('tbody tr.u11-sum');
  const sumTds = sum ? [...sum.querySelectorAll('td')] : [];
  return { names: rows.map(tr => tr.getAttribute('data-u11nm')), totals: rows.map(tr => money(tr.querySelector('td.u11-tot').innerText)),
    grand: sum ? money(sum.querySelector('td.u11-tot').innerText) : null,
    daySums: sumTds.slice(1, -1).map(td => td.innerText.trim() === '—' ? 0 : money(td.innerText)) };
});
async function reconcile(page, c, label) {
  const S = await source(page);
  const tag = c.tag + '：' + label + '（' + S.sid + '・' + S.from + '〜' + S.to + '）';
  ok(tag + '：保存した勤怠で時間のある名前は、表か「配分に出ていない出勤者」のどちらかに入る（落ちていない）', S.labor === S.laborCovered, { labor: S.labor, covered: S.laborCovered, zeroHourEntries: S.zero, orderOnly: S.orderOnly, missing: S.laborMissing, unmatched: S.unmatched, noTip: S.noTip });
  if (!S.sp) {
    const D = await domPeriod(page);
    const dup = D.names.filter((n, i) => D.names.indexOf(n) !== i);
    const missing = S.names.filter(n => !D.names.includes(n)), extra = D.names.filter(n => !S.names.includes(n));
    ok(tag + '：表の人数＝元の明細の人数・重複なし・欠けなし', D.names.length === S.names.length && !dup.length && !missing.length && !extra.length, { src: S.names.length, table: D.names.length, dup, missing, extra });
    const bad = D.names.filter((n, i) => Math.abs(D.totals[i] - Math.round(S.per[n] * 100) / 100) > 0.005);
    ok(tag + '：1 人ずつの期間の合計＝元の明細', !bad.length, { bad: bad.slice(0, 3) });
    ok(tag + '：配分合計＝元の明細の合計', Math.abs(D.grand - Math.round(S.grand * 100) / 100) <= 0.005, { table: D.grand, src: Math.round(S.grand * 100) / 100 });
    const want = []; S.dates.forEach(d => { want.push(Math.round(S.dayL[d] * 100) / 100, Math.round(S.dayD[d] * 100) / 100); });
    const badDay = want.map((v, i) => Math.abs(v - (D.daySums[i] || 0)) > 0.005 ? i : -1).filter(i => i >= 0);
    ok(tag + '：日ごとの L・D の配分合計＝元の明細', !badDay.length, { badDay: badDay.slice(0, 4) });
    report.push({ tag, people: S.names.length, shown: D.names.length });
    return S;
  }
  /* スマホ（1 日ずつ）：日を画面の選択で送り、その日の表を照らす（配分のある日と今日） */
  const days = S.dates.filter(d => S.dayL[d] + S.dayD[d] > 0);
  const pick = [...new Set([days[0], days[days.length - 1]].filter(Boolean))];
  let allShown = new Set();
  for (const d of pick) {
    await page.locator('#main-content .u11-dnav select').selectOption(d); await sleep(900);
    const R = await page.evaluate(day => {
      const tb = [...document.querySelectorAll('#main-content table.u11-tdt')].pop();
      const money = s => Number(String(s).replace(/[^0-9.\-]/g, '')) || 0;
      const last = tb.querySelector('tbody tr.u11-sum');
      const M = tipPeriodMatrix(curStore, tipPeriodInfo());
      const X = M.dists.find(x => x.date === day);
      const people = [...tb.querySelectorAll('tbody tr[data-u11nm]')];
      return { names: people.map(tr => tr.getAttribute('data-u11nm')), ptot: people.map(tr => money(tr.children[3].innerText)),
        l: money(last.children[1].innerText), d: money(last.children[2].innerText), srcL: (X.dist.list || []).reduce((a, r) => a + (r.lunch || 0), 0), srcD: (X.dist.list || []).reduce((a, r) => a + (r.dinner || 0), 0) };
    }, d);
    const dup = R.names.filter((n, i) => R.names.indexOf(n) !== i);
    const missing = S.names.filter(n => !R.names.includes(n));
    ok(tag + '：' + d + ' の表：人数＝元の明細・重複なし・欠けなし', !dup.length && !missing.length && R.names.length === S.names.length, { src: S.names.length, table: R.names.length, dup, missing: missing.slice(0, 3) });
    const bad = R.names.filter((n, i) => Math.abs(R.ptot[i] - Math.round(S.per[n] * 100) / 100) > 0.005);
    ok(tag + '：' + d + ' の表：1 人ずつの期間計＝元の明細', !bad.length, { bad: bad.slice(0, 3) });
    ok(tag + '：' + d + ' の表：その日の L・D の配分合計＝元の明細', Math.abs(R.l - Math.round(R.srcL * 100) / 100) <= 0.005 && Math.abs(R.d - Math.round(R.srcD * 100) / 100) <= 0.005, R);
    R.names.forEach(n => allShown.add(n));
  }
  report.push({ tag, people: S.names.length, shown: allShown.size });
  return S;
}

/* ふつうの操作で先頭から最後まで：見えた名前を集める */
async function walk(page, cdp, c, label, S) {
  await page.evaluate(() => scrollTo(0, 0)); await sleep(300);
  if (S.sp) { const days = S.dates.filter(d => S.dayL[d] + S.dayD[d] > 0); if (days.length) { await page.locator('#main-content .u11-dnav select').selectOption(days[days.length - 1]); await sleep(900); await page.evaluate(() => scrollTo(0, 0)); await sleep(300); } }
  const seen = new Set(); let sawLast = false, sawTotal = false, headMiss = 0, still = 0, prev = '', g = 0;
  const lastName = S.names[S.names.length - 1];
  for (; g < 120; g++) {
    const s = await page.evaluate(() => {
      const tb = document.querySelector('#main-content table.u11-tipm') || [...document.querySelectorAll('#main-content table.u11-tdt')].pop();
      const rows = [...tb.querySelectorAll('tbody tr')];
      const hit = c => { if (!c) return false; const b = c.getBoundingClientRect(); const x = b.left + Math.min(8, b.width / 2), y = b.top + b.height / 2; if (y < 0 || y > innerHeight || x < 0 || x > innerWidth) return false; const e = document.elementFromPoint(x, y); return !!(e && (e === c || c.contains(e))); };
      const people = rows.filter(tr => tr.hasAttribute('data-u11nm'));
      const seen = people.filter(tr => hit(tr.querySelector('td'))).map(tr => tr.getAttribute('data-u11nm'));
      const sum = tb.querySelector('tbody tr.u11-sum');
      const w = document.querySelector('#main-content .u11-tipwrap');
      return { seen, total: hit(sum && sum.querySelector('td')), head: hit(tb.querySelector('thead th')), y: Math.round(scrollY), inY: w ? Math.round(w.scrollTop) : 0 };
    });
    s.seen.forEach(n => seen.add(n));
    if (s.seen.includes(lastName)) sawLast = true;
    if (s.total) sawTotal = true;
    if (!S.sp && s.seen.length && !s.head) headMiss++;
    const key = s.y + ':' + s.inY; still = key === prev ? still + 1 : 0; prev = key; if (still >= 2) break;
    const pt = await page.evaluate(() => { const w = document.querySelector('#main-content .u11-tipwrap') || [...document.querySelectorAll('#main-content table.u11-tdt')].pop(); const b = w.getBoundingClientRect(); const top = Math.max(b.top, 110), bot = Math.min(b.bottom, innerHeight - 10);
      return bot - top > 40 ? { x: Math.round(b.left + Math.min(b.width / 2, 300)), y: Math.round((top + bot) / 2) } : { x: Math.round(innerWidth / 2), y: Math.round(innerHeight / 2) }; });
    const dist = Math.min(Math.round(c.H * 0.3), 200);
    if (!cdp) {
      await page.mouse.move(pt.x, pt.y); await page.mouse.wheel(0, dist);
    } else if (c.touch) {
      const x = pt.x, y0 = Math.min(pt.y + dist / 2, c.H - 20), y1 = Math.max(y0 - dist, 70), steps = 12;
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: y0 }] });
      for (let k = 1; k <= steps; k++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y0 + (y1 - y0) * k / steps }] }); await sleep(16); }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } else {
      await cdp.send('Input.synthesizeScrollGesture', { x: pt.x, y: pt.y, yDistance: -dist, gestureSourceType: 'mouse', speed: 1200 });
    }
    await sleep(350);
  }
  const tag = c.tag + '：' + label;
  const missing = S.names.filter(n => !seen.has(n));
  ok(tag + '：' + (!cdp ? 'ホイール（WebKit）' : c.touch ? '指のスワイプ' : 'マウスのホイール') + 'だけで全員の名前が見える（対象 ' + S.names.length + ' 人中 ' + (S.names.length - missing.length) + ' 人）', !missing.length, { missing: missing.slice(0, 5), gestures: g });
  ok(tag + '：最後の人（' + lastName + '）と配分合計まで見える', sawLast && sawTotal, { sawLast, sawTotal });
  if (!S.sp) ok(tag + '：名前の行が見えているあいだ、日付の見出しも見える', headMiss === 0, { headMiss });
  report.push({ tag: tag + '（ふつうの操作）', people: S.names.length, seen: S.names.length - missing.length, last: sawLast && sawTotal });
}

const ONLY = process.env.ONLY || '';   /* 例：ONLY=1280 で 1 つの端末だけ */
for (const c of CONFIGS.filter(x => !ONLY || x.tag.includes(ONLY))) {
  const { ctx, page, errors, cdp } = await open(c);
  try {
    await login(page, c.lang);
    await openTip(page, STORE);
    let S = await reconcile(page, c, '今の期間');
    ok(c.tag + '：1 画面に入らない人数（' + S.names.length + ' 人）', S.names.length >= 40, S.names.length);
    ok(c.tag + '：表の形（' + (S.sp ? '1 日ずつ' : '期間の表') + '）', c.W < 768 || c.H < 500 ? S.sp : !S.sp, { sp: S.sp });
    await walk(page, cdp, c, '今の期間', S);
    if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: SHOTS + '/tip-' + c.W + 'x' + c.H + '-' + c.lang + '.png' }); }
    if (!S.sp) {
      /* 長い名前は全部読める（折り返す・切れない） */
      const ln = await page.evaluate(() => { const tr = [...document.querySelectorAll('#main-content table.u11-tipm tr[data-u11nm]')].find(x => /Kalani/.test(x.getAttribute('data-u11nm'))); if (!tr) return null; const td = tr.querySelector('td.u11-tnm');
        return { name: tr.getAttribute('data-u11nm'), text: td.innerText, clipped: td.scrollWidth > td.clientWidth + 1, w: Math.round(td.getBoundingClientRect().width) }; });
      ok(c.tag + '：長い名前は全文が読める（切れない）', ln && ln.text.indexOf(ln.name) >= 0 && !ln.clipped, ln);
      /* 止まる行のあいだにすき間が無い（下の行の字が見えない） */
      const gap = await page.evaluate(() => { const rows = [...document.querySelectorAll('#main-content table.u11-tipm tr.u11-st')]; const c0 = rows.map(tr => tr.querySelector('th,td').getBoundingClientRect()); let mx = 0; for (let i = 1; i < c0.length; i++) mx = Math.max(mx, c0[i].top - c0[i - 1].bottom); return { mx: Math.round(mx * 10) / 10, stick: document.querySelector('#main-content table.u11-tipm').getAttribute('data-u11stick') }; });
      ok(c.tag + '：止まる行のあいだにすき間が無い', gap.mx <= 1, gap);
    }
    if (S.sp) {
      /* 1 日ずつの表：長い名前は折り返して全部読める・金額の列（L・D・期間計）は横に動かさなくても画面の中 */
      const sp = await page.evaluate(() => {
        const tb = [...document.querySelectorAll('#main-content table.u11-tdt')].pop();
        const tr = [...tb.querySelectorAll('tbody tr[data-u11nm]')].find(x => /Kalani/.test(x.getAttribute('data-u11nm')));
        if (!tr) return null;
        tr.scrollIntoView({ block: 'center' });
        const td = tr.children[0], b3 = tr.children[3].getBoundingClientRect();
        const box = tb.parentElement;
        return { name: tr.getAttribute('data-u11nm'), text: td.innerText, clipped: td.scrollWidth > td.clientWidth + 1, nameW: Math.round(td.getBoundingClientRect().width),
          totRight: Math.round(b3.right), vw: innerWidth, sideScroll: box.scrollWidth - box.clientWidth };
      });
      ok(c.tag + '：長い名前は全文が読める・期間計の列は横に動かさなくても見える', sp && sp.text.indexOf(sp.name) >= 0 && !sp.clipped && sp.totRight <= sp.vw && sp.sideScroll <= 1, sp);
    }
    if (c.horiz) {
      /* 横に動かす（マウスのホイールの横・トラックパッド）：日の列の最後まで行けて、名前と期間の合計は見えたまま */
      for (let k = 0; k < 12; k++) {
        const b = await page.locator('#main-content .u11-tipwrap').boundingBox();
        const hx = Math.round(b.x + b.width / 2), hy = Math.round(Math.min(b.y + b.height / 2, c.H - 60));
        if (cdp) await cdp.send('Input.synthesizeScrollGesture', { x: hx, y: hy, xDistance: -500, gestureSourceType: 'mouse', speed: 2000 });
        else { await page.mouse.move(hx, hy); await page.mouse.wheel(500, 0); }
        await sleep(200);
      }
      const h = await page.evaluate(() => { const w = document.querySelector('#main-content .u11-tipwrap'); const tb = w.querySelector('table');
        const hit = c => { const b = c.getBoundingClientRect(); const x = b.left + Math.min(8, b.width / 2), y = b.top + b.height / 2; const e = document.elementFromPoint(x, y); return !!(e && (e === c || c.contains(e))); };
        /* 画面に見えている名前の行ごとに、名前の欄と期間の合計の欄が両方見える（見出しの下に隠れている行は両方隠れる） */
        const wr = w.getBoundingClientRect();
        const rows = [...tb.querySelectorAll('tbody tr[data-u11nm]')].filter(tr => { const b = tr.getBoundingClientRect(), y = (b.top + b.bottom) / 2; return y > Math.max(0, wr.top) && y < Math.min(innerHeight, wr.bottom); });
        const both = rows.filter(tr => hit(tr.querySelector('td.u11-tnm')) && hit(tr.querySelector('td.u11-tot'))).length;
        const odd = rows.filter(tr => hit(tr.querySelector('td.u11-tnm')) !== hit(tr.querySelector('td.u11-tot'))).map(tr => tr.getAttribute('data-u11nm')).slice(0, 3);
        const ths = [...tb.querySelectorAll('thead tr:first-child th')]; const lastDay = ths[ths.length - 2];
        return { left: Math.round(w.scrollLeft), max: w.scrollWidth - w.clientWidth, rows: rows.length, both, odd, lastDay: lastDay ? lastDay.innerText.trim() : '', lastDayHit: lastDay ? hit(lastDay) : false }; });
      ok(c.tag + '：横に最後の日の列まで動かせる・名前と期間の合計が見えたまま', h.max > 0 && h.left >= h.max - 1 && h.both >= 5 && !h.odd.length && h.lastDayHit, h);
    }
    /* 期間を画面のボタンで切り替える（前の月の後期 → 戻す） */
    await page.locator('#main-content [onclick="setTipMonth(-1)"]').first().click(); await sleep(800);
    await page.locator('#main-content [onclick="setTipHalf(\'second\')"]').first().click(); await sleep(1500);
    const S2 = await reconcile(page, c, '前の月の後期');
    if (c.full && S2.names.length) await walk(page, cdp, c, '前の月の後期', S2);
    await page.locator('#main-content [onclick="setTipMonth(1)"]').first().click(); await sleep(800);
    await page.locator('#main-content [onclick="setTipHalf(\'first\')"]').first().click(); await sleep(1500);
    if (c.full) {
      /* 店を切り替える → 戻す */
      await openTip(page, OTHER);
      await reconcile(page, c, 'ほかの店');
      await openTip(page, STORE);
      S = await reconcile(page, c, '店を戻したあと');
      await walk(page, cdp, c, '店を戻したあと', S);
      /* 読み込み直す */
      await page.reload(); await login(page, c.lang); await openTip(page, STORE);
      S = await reconcile(page, c, '読み込み直したあと');
      await walk(page, cdp, c, '読み込み直したあと', S);
    }
    ok(c.tag + '：pageerror 0', errors.length === 0, errors);
  } catch (e) {
    ok(c.tag + '：途中で止まらない', false, String(e && e.message || e).slice(0, 300));
  } finally { await ctx.close(); }
}

if (blocked.length) console.log('止めた宛先（外へは出していない）：' + [...new Set(blocked)].join(', '));
const pass = results.filter(r => r.ok).length;
console.log('\n[' + ENGINE + ']\n' + report.map(r => r.tag + '：対象 ' + r.people + ' 人中 ' + (r.seen != null ? r.seen : r.shown) + ' 人を表示' + (r.last ? '・最終行まで確認' : '')).join('\n'));
console.log(pass + '/' + results.length);
if (OUT) fs.writeFileSync(OUT, JSON.stringify({ pass, total: results.length, results, report }, null, 1));
process.exit(pass === results.length ? 0 : 1);
