// v1239（成長カルテ × 2026 Q4）を本物のブラウザ（Chromium）で、ふつうの画面の操作で確かめる。模擬サーバーと合成データだけ（本番にはつながない）。
// 模擬サーバー（tests/perf/server.mjs）を SS_REAL=1（本物の関数 secure-state）・CSQ4_DB=1（本物の SQL の csq4_*）・BC_REAL=1（本物の関数 bonus-close と SQL）で、
// DATA_FILE に node tests/e2e-karte-q4/data-karte-q4.mjs で作った合成データを渡して動かしてから：
//   DATA_FILE=<合成データ> node tests/e2e-karte-q4/karte-q4-v1239.mjs <結果の JSON>
// 新しい Career Score の評価（評価表・採点・確認待ち・確定・公開）は、GM が関数に頼んで作る（画面の操作は tests/e2e-cs4 で確かめ済み）。
// メールのログインは模擬サーバーに無いので、賞与の締め（bonus-close）の前に試しの印（tok-<社員 ID>）を入れる（関数と SQL は本物）。
import fs from 'node:fs';
import { SEEDS } from './seeds.mjs';
const { chromium } = await import('/opt/npm-tools/node_modules/playwright/index.mjs');
for (const k of Object.keys(process.env)) if (/proxy/i.test(k)) delete process.env[k];
const APP = process.env.APP || 'http://localhost:8080/';
const D = JSON.parse(fs.readFileSync(process.env.DATA_FILE, 'utf8'));
const OUT = process.argv[2] || '';
const SHOTS = process.env.SHOTS || '';
const ARGS = ['--host-resolver-rules=MAP tgbhgxzehzeouopklhje.supabase.co 127.0.0.1, MAP cdn.jsdelivr.net 127.0.0.1, MAP api.open-meteo.com 127.0.0.1, MAP archive-api.open-meteo.com 127.0.0.1', '--ignore-certificate-errors'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const C = D.cast, N = D.names;
const results = [];
const ok = (name, cond, info) => { results.push({ name, ok: !!cond, info: info === undefined ? null : info }); console.log((cond ? 'OK  ' : 'NG  ') + name + (info !== undefined ? '  ' + JSON.stringify(info).slice(0, 600) : '')); };

async function open(tag, vp) {
  const dir = '/tmp/kq4check-' + tag; fs.rmSync(dir, { recursive: true, force: true });
  const ctx = await chromium.launchPersistentContext(dir, { headless: true, args: ARGS, ignoreHTTPSErrors: true, viewport: vp || { width: 1366, height: 900 }, locale: 'ja-JP', timezoneId: 'Pacific/Honolulu' });
  const page = ctx.pages()[0] || await ctx.newPage();
  const errors = [], dialogs = [];
  page.on('pageerror', e => errors.push(String(e.message || e).slice(0, 200)));
  page.on('dialog', d => { dialogs.push(d.message().slice(0, 160)); d.accept().catch(() => {}); });
  await page.goto(APP);
  await page.waitForFunction(() => document.querySelectorAll('#login-store-grid .store-btn').length > 2, null, { timeout: 120000 });
  return { ctx, page, errors, dialogs };
}
async function login(page, loc, name) {
  await page.evaluate(s => loginPickLocation(s), loc);
  await page.locator('#login-name-grid .store-btn', { hasText: name }).first().click();
  const mail = await page.evaluate(() => { const m = document.getElementById('login-step-mail'); return !!(m && m.style.display !== 'none'); }).catch(() => false);
  if (mail) await page.click('#ml-pin');
  await page.fill('#login-pin-input', '1234'); await page.click('#login-pin-btn');
  await page.waitForFunction(() => { const a = document.getElementById('app-shell'); return a && getComputedStyle(a).display !== 'none' && document.getElementById('main-content').children.length > 0; }, null, { timeout: 120000 });
  await page.waitForFunction(() => window._heavyPending === false && !window._uxOpsBusy, null, { timeout: 120000, polling: 100 });
  await sleep(2000);
}
const ss = (page, p) => page.evaluate(async x => { const r = await ssCall(Object.assign({ ms: 30000 }, x)); return { ok: !!r.ok, status: r.status || 0, error: r.error || (r.j && r.j.error) || '', j: r.j || null }; }, p);
const main = page => page.evaluate(() => { const m = document.getElementById('main-content'); return m ? m.innerText : ''; });
async function shot(page, name) { if (SHOTS) await page.screenshot({ path: SHOTS + '/' + name + '.png', fullPage: false }).catch(() => {}); }
async function settleKarte(page) { await page.waitForFunction(() => { const F = window.FUNERGY_CS4, e = F && F._t.E(); return !e || (!e.rosLoad && !e.probing); }, null, { timeout: 60000, polling: 200 }); await sleep(1200); }
async function toKarte(page) {
  await page.evaluate(() => go('growth_karte'));
  await page.waitForFunction(() => !!(document.getElementById('kartePinIn') || document.querySelector('.phase-tabs')), null, { timeout: 60000 });
  if (await page.$('#kartePinIn')) { await page.fill('#kartePinIn', '1234'); await page.click('button[onclick="karteTryUnlock()"]'); }
  await page.waitForSelector('.phase-tabs', { timeout: 60000 });
}
async function karteTab(page, label) { await page.locator('.phase-tab', { hasText: label }).first().click(); await sleep(600); }
async function setQuarter(page, q) {
  await karteTab(page, '設定');
  await page.selectOption('#kc-q', q);
  await sleep(800);
}
async function openPerson(page, name) {
  await karteTab(page, '査定一覧');
  await settleKarte(page);
  await page.locator('tr', { hasText: name }).locator('button.kev-go').first().click();
  await page.waitForFunction(() => !!window._karteViewEmp, null, { timeout: 20000 });
  await sleep(800);
}
async function back(page) { await page.locator('button[onclick="karteBackToList()"]').first().click(); await sleep(600); }
async function detTab(page, label) { await page.locator('.seg-tab', { hasText: label }).first().click(); await sleep(600); }
// 2026 Q3 の見え方と記録（比べるため）
async function q3Snapshot(page, people) {
  const out = { list: '', exc: '', persons: {}, store: null };
  await karteTab(page, '査定一覧'); await settleKarte(page);
  out.list = await page.evaluate(() => { const t = document.querySelector('#kbResult table'); return t ? t.innerText : ''; });
  out.top = await page.evaluate(() => { const r = document.getElementById('kbResult'); return r ? r.innerText.replace(/\d{4}\/\d{1,2}\/\d{1,2} \d{1,2}:\d{2}(:\d{2})?|\d{1,2}:\d{2}/g, '') : ''; });
  for (const nm of people) {
    await openPerson(page, nm);
    const p = {};
    p.sum = (await main(page));
    await detTab(page, 'グレード・ボーナス'); p.grade = await main(page);
    await detTab(page, '面談・フィードバック'); p.talk = await main(page);
    await detTab(page, '概要');
    await back(page);
    out.persons[nm] = p;
  }
  out.store = await page.evaluate(() => {
    const bq = (typeof ssReadVal === 'function') ? ssReadVal('bonus_q', {}) : {}, ev = (typeof ssReadVal === 'function') ? ssReadVal('bonus_eval', {}) : {}, gk = (typeof ssReadVal === 'function') ? ssReadVal('growth_karte', {}) : {};
    const q3 = bq['2026-Q3'] || null, evQ3 = {}; Object.keys(ev).filter(k => k.indexOf('2026-Q3|') === 0).sort().forEach(k => { evQ3[k] = ev[k]; });
    const pay = {}; Object.keys(gk).sort().forEach(id => { const l = (gk[id] && gk[id].payLog) || []; const q = l.filter(x => x && x.quarter === '2026-Q3'); if (q.length) pay[id] = q; });
    return JSON.stringify({ q3, evQ3, pay });
  });
  return out;
}
const strip = s => String(s || '').replace(/\s+/g, ' ').trim();

// ---------------------------------------------------------------- 1. GM：新しい Career Score の評価を作る（2026 Q4・関数に頼む）
const { ctx, page, errors } = await open('gm');
await login(page, 'OFFICE', N.gm);
ok('GM signed in (PIN)', await page.evaluate(() => curRole === 'gm'));
const seeded = {};
for (const [k, s] of Object.entries(SEEDS)) {
  const emp = C[k];
  const r0 = await ss(page, { action: 'cs4_assign', items: [{ emp, system: s.system, grade: s.grade, type: s.type, expect: 0 }] });
  if (!r0.ok) { seeded[k] = 'assign ' + r0.status + ' ' + r0.error; continue; }
  if (s.assignOnly) { seeded[k] = 'assign'; continue; }
  const st = await ss(page, { action: 'cs4_start', emp });
  if (!st.ok) { seeded[k] = 'start ' + st.status + ' ' + st.error; continue; }
  let ver = st.j.ver;
  const body = { action: 'cs4_save', id: st.j.id, expect: ver, entries: s.entries };
  if (s.feedback) body.feedback = s.feedback;
  if (s.prep) body.prep = s.prep;
  const sv = await ss(page, body);
  if (!sv.ok) { seeded[k] = 'save ' + sv.status + ' ' + sv.error; continue; }
  ver = sv.j.ver;
  if (s.keepDraft) { seeded[k] = 'draft'; continue; }
  const sb = await ss(page, { action: 'cs4_act', id: st.j.id, expect: ver, act: 'submit' });
  if (!sb.ok) { seeded[k] = 'submit ' + sb.status + ' ' + sb.error; continue; }
  const cf = await ss(page, { action: 'cs4_act', id: st.j.id, expect: sb.j.ver, act: 'confirm' });
  seeded[k] = cf.ok ? 'published' : 'confirm ' + cf.status + ' ' + cf.error;
}
ok('seed: assessment forms and evaluations (2026 Q4) were made through the real function', Object.values(seeded).every(v => ['published', 'draft', 'assign'].includes(v)), seeded);

// ---------------------------------------------------------------- 2. 成長カルテ（2026 Q3）：原資を入れて、今の見え方と記録を覚える
await toKarte(page);
ok('karte opened (GM)', !!(await page.$('.phase-tabs')));
await setQuarter(page, '2026-Q4');
await page.fill('#bp-profit', '400000'); await page.press('#bp-profit', 'Tab'); await sleep(500);
await page.fill('#bp-margin', '12'); await page.press('#bp-margin', 'Tab'); await sleep(500);
await setQuarter(page, '2026-Q3');
await page.fill('#bp-profit', '380000'); await page.press('#bp-profit', 'Tab'); await sleep(500);
await page.fill('#bp-margin', '12'); await page.press('#bp-margin', 'Tab'); await sleep(500);
// メールのログインの代わり（試しの印。関数 bonus-close と SQL は本物）
await page.evaluate(() => { window._authSession = { access_token: 'tok-e2', refresh_token: '', email: 'gm@example.test', role: 'gm', emp_id: 'e2' }; });
async function bcReady(page, q) {
  await karteTab(page, '査定一覧');
  await page.waitForFunction(qq => typeof _bc !== 'undefined' && _bc.q === qq && _bc.load === 'ok' && !_bc.busy, q, { timeout: 60000, polling: 200 });
  await settleKarte(page);
}
const bcState = page => page.evaluate(() => { const D = _bc.data || {}; return { rev: D.rev, vers: (D.versions || []).map(v => ({ ver: v.ver, kind: v.kind, status: v.status, n: v.n, paid: v.paid_total, prov: !!v.has_prov })), eff: D.effective || null, pay: D.pay || null }; });
const bcSnapOf = (page, ver) => page.evaluate(async v => { const r = await bcAPI({ action: 'version', quarter: _bc.q, ver: v }); return r && r.snap ? { order: r.snap.order, people: Object.keys(r.snap.people || {}).sort(), paid: r.snap.paid, cap: r.snap.cap, coef: r.snap.coefSnap } : r; }, ver);
async function bulk1(page, why) {
  const b = page.locator('button', { hasText: '未確定部分を 1.00 で試算' }).first();
  if (!(await b.count())) return 'no button';
  await b.click(); await sleep(500);
  if (!(await page.$('#bc-bulk-why'))) return 'no modal';
  await page.fill('#bc-bulk-why', why);
  await page.locator('.modal button.btn-primary', { hasText: '1.00 を入れる' }).first().click();
  await page.waitForFunction(() => !_bc.busy, null, { timeout: 30000 }); await sleep(800);
  return 'ok';
}
async function blockers(page) {
  return page.evaluate(() => { const cfg = kbCfg(), kv = bcLiveKv(cfg, bcChoices(), false), tot = kevTotals(cfg, kv);
    return tot.rows.filter(r => r.b.blocked).map(r => r.e.name + '［' + r.b.blocked + '］' + (r.b.missing || []).slice(0, 3).join('／')); });
}
async function provClose(page) {
  const dis = await page.locator('button', { hasText: '仮締めを保存' }).first().isDisabled();
  if (dis) return 'disabled: ' + JSON.stringify(await blockers(page));
  const toasts0 = await page.evaluate(() => [...document.querySelectorAll('.toast, .toast-msg, #toast-container > *')].map(x => x.innerText).join('|'));
  await page.locator('button', { hasText: '仮締めを保存' }).first().click();
  await sleep(1500);
  await page.waitForFunction(() => !_bc.busy, null, { timeout: 60000 }); await sleep(1500);
  const t = await page.evaluate(() => [...document.querySelectorAll('.toast, .toast-msg, #toast-container > *')].map(x => x.innerText).join('|'));
  return t.replace(toasts0, '');
}
async function finalClose(page, why) {
  await page.locator('button', { hasText: '支給額を確定' }).first().click(); await sleep(600);
  await page.fill('#bc-ask-why', why);
  await page.locator('.modal button.btn-primary', { hasText: '支給額を確定' }).first().click();
  await page.waitForFunction(() => !_bc.busy, null, { timeout: 60000 }); await sleep(2000);
}

// G3 の職種（賞与の区分）を四半期ごとに選ぶ（今までの決まり：役職名から決まらない人は選ぶ）
const G3 = [N.below, N.exact, N.above, N.minNot, N.wip, N.na];
async function setTracks(page) {
  for (const nm of G3) {
    await openPerson(page, nm); await detTab(page, 'グレード・ボーナス');
    const chip = page.locator('button.kev-chip', { hasText: 'キッチンリーダー' }).first();
    if (await chip.count()) { await chip.click(); await sleep(700); }
    await detTab(page, '概要'); await back(page);
  }
}
// ---------------------------------------------------------------- 3. 2026 Q3 を締める（仮締め → 支給額を確定）。そのあとの見え方と記録を覚える
await setTracks(page);
await bcReady(page, '2026-Q3');
ok('Q3: bulk 1.00 for the parts not decided (the previous Career Score is not complete in the synthetic data)', (await bulk1(page, 'Q3 の確かめ（合成）')) === 'ok');
const pc3 = await provClose(page);
if (/^disabled/.test(pc3)) console.log('Q3 blockers', pc3);
let S3 = await bcState(page);
ok('Q3: provisional close saved (bonus-close, real SQL)', S3.vers.some(v => v.kind === 'provisional'), S3.vers);
await finalClose(page, 'Q3 の確かめ（合成）');
S3 = await bcState(page);
const q3Final = S3.vers.find(v => v.kind === 'final' || v.status === 'final') || null;
ok('Q3: final saved (支給額を確定)', !!q3Final || !!S3.eff, { vers: S3.vers, eff: S3.eff });
const q3SnapSrv = await bcSnapOf(page, (q3Final || S3.vers[S3.vers.length - 1] || {}).ver);
const Q3P = [N.below, N.exact, N.prepG2, N.sOffice, N.chef];
const before = await q3Snapshot(page, Q3P);
ok('Q3 (confirmed): the list has the cast with the previous Career Score; Prep-to-be (G2) is still a Q3 target', before.list.includes(N.below) && before.list.includes(N.prepG2) && !/2026 Q4/.test(before.list), { rows: (before.list.match(/個人ページ/g) || []).length });
ok('Q3 (confirmed): the server version includes the G2 person who becomes Prep in Q4 (class decided by the period)', Array.isArray(q3SnapSrv.people) && q3SnapSrv.people.includes(C.prepG2), q3SnapSrv.people);
await shot(page, 'q3-confirmed');

// ---------------------------------------------------------------- 4. 2026 Q4：新しい Career Score に切り替わる
await setQuarter(page, '2026-Q4');
await setTracks(page);
await bcReady(page, '2026-Q4');
const rowsQ4 = await page.evaluate(() => [...document.querySelectorAll('#kbResult table tbody tr')].map(tr => tr.innerText.replace(/\s+/g, ' ')));
const rowOf = nm => rowsQ4.find(r => r.startsWith(nm)) || '';
ok('Q4: Prep (G2 in the grade history, Prep in the Q4 form) and Prep (title) are not in the list', !rowOf(N.prepG2) && !rowOf(N.prep), rowsQ4.map(r => r.slice(0, 24)));
ok('Q4: the target count excludes Prep (10 = GM, AM, Chef, 6 × G3, S Office)', rowsQ4.length === 10, rowsQ4.length);
const exc = await page.evaluate(() => { const c = [...document.querySelectorAll('.card')].find(x => /対象外の人/.test(x.innerText)); return c ? c.innerText : ''; });
ok('Q4: both Prep people are in 「対象外の人」 with 「Prep（2026 Q4 の賞与は対象外）」 and no 例外 button', exc.includes(N.prepG2) && exc.includes(N.prep) && /Prep（2026 Q4 の賞与は対象外）/.test(exc) && !/例外として入れる/.test(exc.split(N.prepG2)[1] || ''), exc.slice(0, 400));
// ① は個人ページの「グレード・ボーナス」の内訳で見る（締めの画面の一覧は「評価完了」の未選択が先に出るため）
async function coefC(page, nm) {
  await openPerson(page, nm); await detTab(page, 'グレード・ボーナス');
  const t = await main(page);
  await detTab(page, '概要'); await back(page);
  const m = t.match(/× ① Career\n([^\n]*)\n([^\n]*)/);
  if (m) return m[2].trim();
  if (/① 要設定/.test(t)) return '要設定';
  if (/不足があるため計算しません/.test(t)) return '不足：' + ((t.match(/不足があるため計算しません：\n([^\n]*)/) || [])[1] || '');
  return '?';
}
const CO = {};
for (const k of ['below', 'exact', 'above', 'minNot', 'na', 'wip', 'chef', 'sOffice']) CO[k] = await coefC(page, N[k]);
ok('Q4 ①, G3 boundary: just below base (74.976…, shown 75.0) ×0.95 / exactly 75 ×1.00 / just above (75.05…) ×1.00', CO.below === '0.95' && CO.exact === '1.00' && CO.above === '1.00', CO);
ok('Q4 ①: total met but minimum condition not met → ① from the total (1.00); the minimum condition is shown separately (below)', CO.minNot === '1.00', CO.minNot);
ok('Q4 ①: a whole category not applicable (target 95) → 71.8 → 2 steps below → 0.90', CO.na === '0.90', CO.na);
ok('Q4 ①: an evaluation still in progress (未評価 5) is not used → 不足 (not 0, not provisional)', /^不足/.test(CO.wip) && /確定・公開した評価がまだありません/.test(CO.wip), CO.wip);
// v1244（UI案106・Moto さん 11/30「2B・4A・5B」）：S の人は S の行（まだ保存していなければ同じ数字の G の行）で ① を出す。区間はグレード履歴の数字（Chef は G4 → S Chef S4）
// S Office S2 は G2 の行（① だけ反映）と同じ → ① の係数。S Chef S4 は G4 の行（① ② ③ 反映）と同じ → ① は出るが、② 売上は合成データに売上予算が無いので「不足」（要設定ではない）
ok('Q4 ① (v1244): S Office S2 gets a coefficient from its S row (G2 as the starting value); S Chef S4 starts like G4 (② 売上 reflected → 不足 here), never 要設定', /^\d\.\d\d$/.test(CO.sOffice) && /^不足：売上予算/.test(CO.chef), { chef: CO.chef, sOffice: CO.sOffice });
ok('Q4 list (v1244): the S people show their S grade from the grade history (S Chef S4・S Office S2) and no 「要設定」', /S4\s*S Chef/.test(rowOf(N.chef)) && /S2\s*S Office/.test(rowOf(N.sOffice)) && !/要設定/.test(rowOf(N.chef) + rowOf(N.sOffice)), { chef: rowOf(N.chef).slice(0, 200), sOffice: rowOf(N.sOffice).slice(0, 200) });
await shot(page, 'q4-list');

// 個人ページ（管理の表示）
await openPerson(page, N.below);
let t = await main(page);
ok('Q4 person (below): the 2026 Q4 card shows the confirmed version, the unrounded total and 「75 点：未達」', /2026 Q4 Career Score/.test(t) && /確定・公開（正式）/.test(t) && /丸める前 74\.9761/.test(t) && /75 点：未達/.test(t), t.slice(0, 300));
ok('Q4 person (below): the tile shows the Q4 total and base; the previous system is labelled', /Career Score（2026 Q4）/.test(t) && /基準 75 点・未達/.test(t) && /前の制度（2026 Q3 までの Career Score/.test(t));
ok('Q4 person (below): feedback from the confirmed version', t.includes('段取りが良い（合成）'));
await shot(page, 'q4-person-below');
await detTab(page, 'グレード・ボーナス');
await page.locator('button', { hasText: '個別評価で開く' }).first().click(); await sleep(1500);
t = await main(page);
ok('Q4 個別評価 (below): ① card = new Career Score, base 75, 1 step 3 points, ×0.95, the confirmed version', /Career Score（2026 Q4・総合点）/.test(t) && /基準点 75 点/.test(t) && /基準まで あと/.test(t) && /×0\.95/.test(t) && /確定・公開した評価（第 1 版/.test(t), (t.match(/① Career Score（2026 Q4[\s\S]{0,500}/) || [''])[0]);
await shot(page, 'q4-eval-below');
await karteTab(page, '査定一覧');

await openPerson(page, N.minNot); t = await main(page);
ok('Q4 person (min not met): 「75 点：達成」 and 「最低条件（基準点とは別に判定） 未達」 are separate', /75 点：達成/.test(t) && /最低条件（基準点とは別に判定）\s*未達/.test(t), (t.match(/基準点[\s\S]{0,120}/) || [''])[0]);
await back(page);
await openPerson(page, N.na); t = await main(page);
ok('Q4 person (not applicable): マーケティング removed from the target (対象配点 95), 未担当 2 counted as 0', /対象配点 \/ 元配点\s*95 \/ 100/.test(t) && /対象から外す/.test(t) && /未担当 2（0 点で数えます）/.test(t), (t.match(/対象配点[\s\S]{0,80}/) || [''])[0]);
await back(page);
await openPerson(page, N.wip); t = await main(page);
ok('Q4 person (in progress): no confirmed version; the draft is shown as reference only', /確定・公開した評価はまだありません/.test(t) && /入力中（参考）/.test(t) && /71\.7 \/ 100 仮/.test(t) && /賞与と査定には使いません/.test(t));
// 本人に見せる表示：共有した確定版だけ
await page.locator('button', { hasText: '本人に見せる表示' }).first().click(); await sleep(800);
t = await main(page);
ok('Q4 self view (in progress person): only shared confirmed content (no draft total)', /2026 Q4 の評価/.test(t) && /確定した評価はまだありません/.test(t) && !/71\.7/.test(t) && !/入力中（参考）/.test(t));
await page.locator('button', { hasText: '管理の表示に戻る' }).first().click(); await sleep(600);
await back(page);
await openPerson(page, N.below);
await page.locator('button', { hasText: '本人に見せる表示' }).first().click(); await sleep(800);
t = await main(page);
ok('Q4 self view (below): the shared confirmed version (total, base, feedback) and no manager-only parts', /2026 Q4 の評価/.test(t) && /75\.0/.test(t) && /段取りが良い（合成）/.test(t) && !/丸める前/.test(t) && !/今期の評価表/.test(t) && !/賞与の ① に使います/.test(t));
await shot(page, 'q4-self-below');
await page.locator('button', { hasText: '管理の表示に戻る' }).first().click(); await sleep(600);
await back(page);
await openPerson(page, N.chef); await detTab(page, 'グレード・ボーナス'); t = await main(page);
ok('Q4 person (S Chef) grade tab (v1244): no 「要設定」', !/① 要設定/.test(t), (t.match(/① [^\n]{0,120}/) || [''])[0]);
await page.locator('button', { hasText: '個別評価で開く' }).first().click(); await sleep(1500);
t = await main(page);
ok('Q4 個別評価 (S Chef, v1244): ① uses the S Chef S4 row (G4 と同じ・初期値) and the S4 base point 85; the form grade S2 is noted', /S Chef S4（G4 と同じ・初期値）/.test(t) && /基準点 85 点/.test(t) && /評価表の等級は S2/.test(t), (t.match(/① Career Score（2026 Q4[\s\S]{0,700}/) || [''])[0]);
await shot(page, 'q4-eval-chef');
await karteTab(page, '査定一覧');
// Prep：対象外の人から開く（評価は見られる・賞与は対象外）
await page.locator('.card', { hasText: '対象外の人' }).locator('button', { hasText: N.prepG2 }).first().click();
await page.waitForFunction(() => !!window._karteViewEmp, null, { timeout: 20000 }); await sleep(1500);
await detTab(page, '概要'); await sleep(1200);
t = await main(page);
ok('Q4 Prep (opened from 対象外): evaluation is viewable (行動確認スコア 66.7) and 賞与：対象外', /行動確認スコア/.test(t) && /66\.7/.test(t) && /賞与：対象外/.test(t) && /今期ボーナス\s*対象外/.test(t), t.slice(0, 400));
await detTab(page, 'グレード・ボーナス'); t = await main(page);
ok('Q4 Prep grade tab: 「対象外：Prep は 2026 Q4 の賞与の対象外」 (no amount)', /対象外：Prep は 2026 Q4 の賞与の対象外/.test(t));
await shot(page, 'q4-prep');
await detTab(page, '概要'); await back(page);

// 何度同期しても増えない・上書きしない
const counts0 = {};
for (const k of ['below', 'exact', 'wip', 'chef', 'prepG2', 'prep']) { const g = await ss(page, { action: 'cs4_get', emp: C[k] }); counts0[k] = g.ok ? g.j.evals.map(e => e.status + ':' + e.rev + ':' + (e.result && e.result.total ? e.result.total.exact : (e.result && e.result.score ? e.result.score.exact : ''))).join(',') : g.status; }
for (let i = 0; i < 3; i++) {
  await page.evaluate(() => { const E = FUNERGY_CS4._t.E(); E.rosAt = 0; E.kd = {}; });
  const syncBtn = page.locator('button, .hdr-pill, [onclick]', { hasText: '同期' }).first();
  if (await syncBtn.count()) await syncBtn.click().catch(() => {});
  await sleep(2500); await karteTab(page, '査定一覧'); await settleKarte(page);
}
const rowsQ4b = await page.evaluate(() => [...document.querySelectorAll('#kbResult table tbody tr')].map(tr => tr.innerText.replace(/\s+/g, ' ')));
const counts1 = {};
for (const k of Object.keys(counts0)) { const g = await ss(page, { action: 'cs4_get', emp: C[k] }); counts1[k] = g.ok ? g.j.evals.map(e => e.status + ':' + e.rev + ':' + (e.result && e.result.total ? e.result.total.exact : (e.result && e.result.score ? e.result.score.exact : ''))).join(',') : g.status; }
ok('repeated sync (3×): same list rows, no new or changed evaluations', JSON.stringify(rowsQ4b.map(r => r.slice(0, 60))) === JSON.stringify(rowsQ4.map(r => r.slice(0, 60))) && JSON.stringify(counts0) === JSON.stringify(counts1), { counts0, counts1 });

ok('Q4 person (below): the tile shows the total with 1 decimal (75.0)', /Career Score（2026 Q4）\s*75\.0 \/ 100/.test(await (async () => { await openPerson(page, N.below); const x = await main(page); await back(page); return x; })()));

// ---------------------------------------------------------------- 5. 2026 Q4 の評価をふつうの画面で保存する（Career Score →「今期の評価」）
await page.evaluate(() => go('leadership'));
await page.waitForSelector('#cs4-list', { timeout: 60000 });
await page.waitForFunction(k => { const r = FUNERGY_CS4._t.E().rosMap; return r && r[k]; }, C.wip, { timeout: 30000, polling: 200 });
const iw = await page.evaluate(k => FUNERGY_CS4._t.E().ixm[String(k)], C.wip);
await page.click(`button[onclick="FUNERGY_CS4.h.open(${iw})"]`);   // 入力中の評価は「再開」
await page.waitForSelector('#cs4-main', { timeout: 30000 });
await page.waitForFunction(() => { const e = FUNERGY_CS4._t.E(); return !e.busy && e.cu && !e.cu.ld; }, null, { timeout: 30000, polling: 100 });
const navs = await page.evaluate(() => Array.from(document.querySelectorAll('#cs4-nav [onclick*="FUNERGY_CS4.h.cat("]')).map(b => b.getAttribute('onclick')));
let scored = 0;
for (const oc of navs) {
  await page.click(`#cs4-nav [onclick="${oc}"]`); await sleep(150);
  scored += await page.evaluate(() => { let n = 0; for (let i = 0; i < 60; i++) { const it = [...document.querySelectorAll('#cs4-main .cs4-it')].find(x => !x.querySelector('button.cs4-sb.on')); if (!it) break; const b = it.querySelector('button.cs4-sb[onclick*="\'S2\'"]'); if (!b) break; b.click(); n++; } return n; });
}
await page.click('#cs4-actb button[onclick="FUNERGY_CS4.h.save()"]');
await page.waitForFunction(() => { const e = FUNERGY_CS4._t.E(); return e.cu && e.cu.st === 'saved' && !FUNERGY_CS4.unsaved(); }, null, { timeout: 30000, polling: 100 });
const wipNow = await ss(page, { action: 'cs4_get', emp: C.wip });
const wipEv = wipNow.ok ? wipNow.j.evals[0] : null;
ok('Q4 save (Career Score page, normal operation): the 5 未評価 items scored and saved; still a draft (not published)', scored === 5 && wipEv && wipEv.status === 'draft' && wipEv.result.state === 'complete', { scored, status: wipEv && wipEv.status, state: wipEv && wipEv.result.state, total: wipEv && wipEv.result.total && wipEv.result.total.display });
await page.click('button[onclick="FUNERGY_CS4.h.back()"]').catch(() => {});
await toKarte(page);
await openPerson(page, N.wip);
t = await main(page);
ok('Q4 karte after the save: the in-progress version shows the new total as reference; ① still 不足 (only confirmed versions count)', t.includes('入力中（参考）') && t.includes(wipEv.result.total.display + ' / 100') && /確定・公開した評価がまだないため、賞与の ① は「不足」/.test(t), wipEv.result.total.display);
await back(page);

// ---------------------------------------------------------------- 6. 2026 Q4 を締める：要設定の人がいると仮締めできない → 会社の判断（無条件で基準額）で進める → Prep は確定版に入らない
await bcReady(page, '2026-Q4');
ok('Q4: bulk 1.00 for the undecided parts (evaluation gaps only)', (await bulk1(page, 'Q4 の確かめ（合成）')) === 'ok');
const blk = await blockers(page);
ok('Q4 (v1244): the S people are not blocked by 「要設定」 any more', !blk.some(x => /要設定/.test(x)), blk);
for (const nm of [N.chef, N.sOffice]) {
  await page.locator('#kbResult tr', { hasText: nm }).locator('button', { hasText: '無条件で基準額' }).first().click(); await sleep(600);
  await page.fill('#bc-ask-why', '会社の判断待ち（合成）');
  await page.locator('.modal button.btn-primary').first().click();
  await page.waitForFunction(() => !_bc.busy, null, { timeout: 30000 }); await sleep(1500);
}
await bcReady(page, '2026-Q4');
const pc4 = await provClose(page);
let S4 = await bcState(page);
const v4 = S4.vers.find(v => v.kind === 'provisional');
ok('Q4: 仮締め saved after the two S people are set to 「無条件で基準額」', !!v4 && !/^disabled/.test(pc4), { pc4: String(pc4).slice(0, 300), vers: S4.vers });
const sn4 = v4 ? await bcSnapOf(page, v4.ver) : null;
ok('Q4 仮締め (server version): 10 people, no Prep (target count, allocation and payout exclude Prep)', sn4 && sn4.people.length === 10 && !sn4.people.includes(C.prepG2) && !sn4.people.includes(C.prep), sn4 && sn4.people);
await finalClose(page, 'Q4 の確かめ（合成）');
S4 = await bcState(page);
const f4 = S4.vers.find(v => v.kind === 'final');
const fs4 = f4 ? await bcSnapOf(page, f4.ver) : null;
ok('Q4 確定 (支給額を確定): the effective final has 10 people and no Prep', !!f4 && fs4 && fs4.people.length === 10 && !fs4.people.includes(C.prepG2) && !fs4.people.includes(C.prep), { f4, people: fs4 && fs4.people });
ok('Q4 確定: the G3 ① range in the record is the G3 Kitchen setting (G3-kt 0.85〜1.15); the S people are 基準額支給 with no G setting key', fs4 && fs4.coef && fs4.coef[C.below] && fs4.coef[C.below].cur && fs4.coef[C.below].cur.key === 'G3-kt' && fs4.coef[C.below].cur.lo === 0.85
  && [C.chef, C.sOffice].every(id => fs4.coef[id] && fs4.coef[id].cur && !fs4.coef[id].cur.key && S4.pay && S4.pay[id] && S4.pay[id].b === true), fs4 && fs4.coef && { below: fs4.coef[C.below].cur, chef: fs4.coef[C.chef].cur, pay: S4.pay });
await shot(page, 'q4-final');

// ---------------------------------------------------------------- 7. 2026 Q3 に戻る：評価・履歴・確定した賞与が同じ
await setQuarter(page, '2026-Q3');
await bcReady(page, '2026-Q3');
const after = await q3Snapshot(page, Q3P);
const S3b = await bcState(page);
const q3SnapSrv2 = await bcSnapOf(page, (q3Final || {}).ver);
const diffP = Object.keys(before.persons).filter(nm => strip(before.persons[nm].sum) !== strip(after.persons[nm].sum) || strip(before.persons[nm].grade) !== strip(after.persons[nm].grade) || strip(before.persons[nm].talk) !== strip(after.persons[nm].talk));
ok('Q3 → Q4 → Q3: the Q3 list (people, ①〜④, amounts) is the same', strip(before.list) === strip(after.list), { b: before.list.length, a: after.list.length });
ok('Q3 → Q4 → Q3: the Q3 person pages (概要・グレード・ボーナス・面談) are the same', diffP.length === 0, diffP);
ok('Q3 → Q4 → Q3: Q3 records (bonus_q 2026-Q3 incl. the confirmed copy, bonus_eval 2026-Q3, payLog 2026-Q3) are byte-for-byte the same', before.store === after.store, { b: before.store.length, a: after.store.length });
ok('Q3 → Q4 → Q3: the confirmed Q3 version on the server is unchanged (same versions, same people and amounts)', JSON.stringify(S3.vers) === JSON.stringify(S3b.vers) && JSON.stringify(q3SnapSrv) === JSON.stringify(q3SnapSrv2), { before: S3.vers, after: S3b.vers });
await shot(page, 'q3-after');

fs.mkdirSync('/tmp/kq4', { recursive: true }); fs.writeFileSync('/tmp/kq4/state.json', JSON.stringify({ before, after, q3SnapSrv, q3SnapSrv2, S3, S3b, S4, sn4, fs4, CO }));
if (OUT) fs.writeFileSync(OUT, JSON.stringify({ results, errors }, null, 1));
console.log('DONE', results.length, 'checks', results.filter(r => !r.ok).length, 'NG', 'pageerrors', errors.length, errors.slice(0, 3));
await ctx.close();
