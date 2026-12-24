// v1278（UI案121）を本物のブラウザで通す：承認する／過去ログ・予算 1 回で反映・反映エラーのやり直し・FTM・11/30 の境目・読み直し・別の端末・日本語と英語・PC とスマホ。
// アプリ＝この index.html・申請の関数と SQL は本物（PGlite）・データは全部合成。本番にはつながない。
// 使い方：WR_UI79=1 WR_GUARD=1 WR_V1184=1 WR_V1190=1 VENDOR_DIR=… CERT_DIR=… node tests/e2e-v1278/approvals-v1278.mjs（SHOTS=フォルダ で画面の写真・APP_DIR=わざと壊した版）
import fs from 'node:fs';
import { chromium } from '/opt/npm-tools/node_modules/playwright/index.mjs';
import { startWorld } from '../e2e-wr/world.mjs';
import { prepareE2e, rec, appBudget, read } from '../approval-cleanup-world.mjs';
for (const k of Object.keys(process.env)) if (/proxy/i.test(k)) delete process.env[k];
const KEYS = /^(spl_budgets_v2_|daily_actuals_)/, seen = {};
const bridge = {   // アプリの app_state（模擬）と、本物の SQL の app_state を、申請の関数を呼ぶ前後で合わせる
  async before(pg, mock) {
    const rows = mock.T.app_state.filter(r => KEYS.test(r.key) && seen[r.key] !== r.updated_at); if (!rows.length) return;
    await pg.exec('reset role; alter table app_state disable trigger financial_web_guard_write');
    for (const r of rows) { await pg.query('insert into app_state(key, value, updated_at) values ($1,$2::jsonb,$3) on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at', [r.key, JSON.stringify(r.value), r.updated_at]); seen[r.key] = r.updated_at; }
    await pg.exec('alter table app_state enable trigger financial_web_guard_write; set role service_role');
  },
  async after(pg, mock) {
    for (const r of mock.T.app_state.filter(x => KEYS.test(x.key))) {
      const q = (await pg.query(`select value, to_char(updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"+00:00"') at from app_state where key = $1`, [r.key])).rows[0];
      if (q && JSON.stringify(q.value) !== JSON.stringify(r.value)) { r.value = q.value; r.updated_at = q.at; seen[r.key] = q.at; }
    }
  } };
const B1 = rec('F01', { '2026-12': '承認済み', '2027-01': 'GM承認待ち', '2027-02': 'GM承認待ち', '2027-03': 'GM承認待ち' }, { submittedBy: 'Mia Four' }), B2 = rec('F02', { '2027-01': 'GM承認待ち', '2027-02': 'GM承認待ち' }, { submittedBy: 'Ami Area' });
const T0 = '2026-12-20T01:00:00.000001+00:00';
const W = await startWorld({ vendor: process.env.VENDOR_DIR, cert: process.env.CERT_DIR, appPort: 8092, prepare: prepareE2e, bridge, ...(process.env.APP_DIR ? { appDir: process.env.APP_DIR } : {}),
  state: [B1, B2].map(b => ({ key: 'spl_budgets_v2_' + b.storeId, value: [b], updated_at: T0 })) });
const ARGS = ['--host-resolver-rules=MAP tgbhgxzehzeouopklhje.supabase.co 127.0.0.1, MAP cdn.jsdelivr.net 127.0.0.1, MAP api.open-meteo.com 127.0.0.1, MAP archive-api.open-meteo.com 127.0.0.1', '--ignore-certificate-errors'];
const browser = await chromium.launch({ headless: true, args: ARGS, executablePath: process.env.CHROME || '/usr/bin/google-chrome' });
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [], allErrors = [];
const ok = (name, cond, info) => { results.push(!!cond); console.log((cond ? 'OK  ' : 'NG  ') + name + (info !== undefined && !cond ? '  ' + JSON.stringify(info).slice(0, 900) : '')); };
const shot = async (p, n) => { if (process.env.SHOTS) { fs.mkdirSync(process.env.SHOTS, { recursive: true }); await p.screenshot({ path: process.env.SHOTS + '/' + n + '.png', fullPage: true }).catch(() => {}); } };
const API = 'https://tgbhgxzehzeouopklhje.supabase.co/functions/v1/work-requests';
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
import https from 'node:https';
let seq = 0; const key = () => 'e2e-' + String(++seq).padStart(8, '0');
const fn = (who, body) => new Promise((res, rej) => { const q = https.request({ host: '127.0.0.1', port: 443, path: '/functions/v1/work-requests', method: 'POST', headers: { host: 'tgbhgxzehzeouopklhje.supabase.co', 'content-type': 'application/json' }, rejectUnauthorized: false }, r => { let s = ''; r.on('data', d => s += d); r.on('end', () => { const j = JSON.parse(s || '{}'); r.statusCode === 200 ? res(j) : rej(new Error(body.action + ' ' + r.statusCode + ' ' + s)); }); }); q.end(JSON.stringify({ pin_session: 'perf-session:' + who, ...body })); });
const tDay = new Date(Date.now() - 10 * 3600e3).toISOString().slice(0, 10);
const sendBudget = async (who, b, ym) => { const a = appBudget(b, null, ym); return fn(who, { action: 'submit', kind: 'budget', store_id: b.storeId, client_key: key(), payload: { ap_id: 'ap1798' + String(1e9 + ++seq).slice(1), title: '予算承認依頼', from_name: b.submittedBy, ref: b.storeId, ym, total_cents: a.total, days: a.days, basis: '去年の同じ月と予約', focus: '宴会' } }); };
const st = async sql => (await W.q(sql));

// ---- 承認ルール（本番と同じ：GM・CEO）を使い始める
{ let s = await fn('e2', { action: 'ar_state' }); for (const k of s.kinds) if (k.draft) await fn('e2', { action: 'ar_rule_activate', kind: k.kind, expect_ver: k.draft.ver, expect_rev: k.draft.rev, note: 'x' }); s = await fn('e2', { action: 'ar_state' }); await fn('e2', { action: 'ar_go_live', expect_rev: s.rev, note: 'x' }); }
for (const ym of ['2027-01', '2027-02', '2027-03']) await sendBudget('e13', B1, ym);
for (const ym of ['2027-01', '2027-02']) await sendBudget('e2', B2, ym).catch(e => { throw e; });
const exp = async (day, kind = 'mileage') => fn('e13', { action: 'submit', kind, store_id: 'F01', client_key: key(), payload: kind === 'mileage' ? { date: day, purpose: '買い出し', origin: 'A', destination: 'B', one_way_miles: 10 + (++seq) / 10, round_trip: false } : { date: day, payer: 'Mia Four', vendor: 'Costco', purpose: 'その他', amount_cents: 8000 + (++seq) } });
const wait1 = await exp(tDay), old1 = await exp(tDay), old2 = await exp(tDay, 'reimburse'), dec = await exp(tDay), back = await exp(tDay);
const act = (who, r, op, x = {}) => fn(who, { action: 'get', id: r.id }).then(g => fn(who, { action: 'act', id: r.id, op, expect_rev: g.rev, client_key: key(), ...x }));
for (const r of [old1, old2, dec]) await act('e2', r, 'approve'); await act('e3', dec, 'check'); await act('e2', back, 'return', { note: '日付を直して' });
await st(`update wr_requests set use_date = '2026-11-30', legacy = true where id in ('${old1.id}','${old2.id}')`); await st(`update wr_requests set use_date = '2026-12-01' where id = '${dec.id}'`);
await W.pg.exec('reset role'); await W.pg.query(`select set_config('appr.expect','2',false)`); await W.pg.exec(read('deploy/approval-cleanup-v1278/3_記録_11月30日まで精算済み.sql')); await W.pg.exec('reset role; set role service_role');
const inbox = (t, k, s) => st(`insert into ftm_benefits_private.inbox values ('${t}',1,'e10','${k}','${s}',${Date.now()}) on conflict (ticket) do update set state = excluded.state, rev = inbox.rev + 1`);
await inbox('ftmleave1', 'leave', 'pending'); await inbox('ftmgas01', 'gas', 'pending'); await inbox('ftmleave2', 'leave', 'approved');

async function device(width, lang) {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width, height: width < 700 ? 844 : 900 }, serviceWorkers: 'block', timezoneId: 'Pacific/Honolulu', locale: 'ja-JP' }), page = await ctx.newPage(), toasts = [];
  page.on('dialog', d => d.accept().catch(() => {})); page.on('pageerror', e => allErrors.push(String(e.message).slice(0, 200)));
  await page.exposeFunction('__toast', (m, k) => { toasts.push([k, String(m)]); }); return { ctx, page, toasts, lang };
}
async function login(D, store, name) {
  const { page } = D; await page.goto(W.url); await page.waitForFunction(() => document.querySelectorAll('#login-store-grid .store-btn').length >= 2, null, { timeout: 60000 });
  await page.evaluate(s => loginPickLocation(s), store); await sleep(400); await page.locator('#login-name-grid .store-btn', { hasText: name }).first().click(); await sleep(200);
  if (await page.evaluate(() => { const m = document.getElementById('login-step-mail'); return !!(m && m.style.display !== 'none'); })) await page.click('#ml-pin');
  await page.fill('#login-pin-input', '1234'); await page.click('#login-pin-btn'); await page.waitForFunction(() => window._heavyPending === false, null, { timeout: 120000 }).catch(() => {}); await sleep(1500);
  await page.evaluate(l => { const o = window.showToast; window.showToast = function (m, k) { try { window.__toast(m, k); } catch (e) { } return o && o.apply(this, arguments); }; if (l) { try { setLang(l); } catch (e) { curLang = l; } } }, D.lang || '');
}
const openWr = async (D, view = 'todo') => { await D.page.evaluate(v => { workTab = 'wr'; go('tasks'); _wrState && 0; }, view).catch(() => {}); await D.page.evaluate(v => { workTab = 'wr'; go('tasks'); wrSetView(v); }, view); await idle(D); };
const idle = async D => { await sleep(300); await D.page.waitForFunction(() => { const m = document.getElementById('main-content'); return m && !/読み込み中|Loading…/.test(m.innerText); }, null, { timeout: 20000 }).catch(() => {}); await sleep(400); };
const text = D => D.page.evaluate(() => document.getElementById('main-content').innerText);
const months = async s => { const v = (await st(`select value from app_state where key = 'spl_budgets_v2_${s}'`))[0].value[0]; return Object.fromEntries(Object.entries(v.months).map(([k, m]) => [k, m.status])); };
const loc = (D, s) => D.page.evaluate(x => { const b = getBudgets().find(q => q.storeId === x); return Object.fromEntries(Object.keys(b.months).map(k => [k, [budStatusFor(b, k), Math.round(monthSalesBudget(x, k) * 100)]])); }, s);

const P = await device(1440); await login(P, 'OFFICE', 'Gabe Gm').catch(async () => login(P, 'ALL', 'Gabe Gm'));
await openWr(P); let t = await text(P); await shot(P.page, '01-todo-pc');
ok('承認する：いま必要な 6 件だけ（予算 5・ガソリン代 1）', /いま、あなたの承認が必要\s*6 件/.test(t), t.slice(0, 1200));
ok('タブは 承認する 6／自分の申請／全件／過去ログ', /承認する 6[\s\S]*自分の申請[\s\S]*全件[\s\S]*過去ログ/.test(t));
ok('FTM の未承認は件数と入口だけ（2 件・一覧と件数に入れない）', /FTM で承認する申請\s*2 件\s*FTM で開く/.test(t));
ok('経理の処理は件数と経理レビューへの入口だけ（12/1 の 1 件）', /承認のあとの経理の処理（確認・支払い）\s*1 件\s*経理レビューで開く/.test(t));
ok('支払い待ち・精算済みの行は出ない', !new RegExp([old1.code, old2.code, dec.code].join('|')).test(t));
ok('バッジの数も同じ 6', /6/.test(await P.page.evaluate(() => wrTabBadge().replace(/<[^>]*>/g, ''))));
// ---- 古い写しの端末でも：この端末が読んだあとに、別の端末が同じ店の別の月（2026-12）を変えた
{ const r = W.mock.T.app_state.find(x => x.key === 'spl_budgets_v2_F01'); const v = JSON.parse(JSON.stringify(r.value)); v[0].months['2026-12'].days = { '2026-12-31': 4321 }; r.value = v; r.updated_at = '2026-12-20T02:00:00.000001+00:00'; }
await P.page.click('[data-bgq^="F01"] .btn-primary'); await P.page.waitForFunction(() => /反映完了/.test((document.getElementById('wr-bulk') || {}).innerText || ''), null, { timeout: 20000 }); await sleep(800);
t = await P.page.evaluate(() => document.getElementById('wr-bulk').innerText); await shot(P.page, '02-result-pc');
ok('四半期 3 か月を 1 回押すだけで、3 か月とも「反映完了」（端末の写しが古くても止まらない）', /反映完了\s*3\s*反映エラー\s*0/.test(t) && /2027 年 1 月[\s\S]*2027 年 2 月[\s\S]*2027 年 3 月/.test(t), t);
ok('正式な予算：3 か月が承認済み・別の端末の変更（12/31）は残る', JSON.stringify(await months('F01')) === JSON.stringify({ '2026-12': '承認済み', '2027-01': '承認済み', '2027-02': '承認済み', '2027-03': '承認済み' }) && (await st(`select value from app_state where key = 'spl_budgets_v2_F01'`))[0].value[0].months['2026-12'].days['2026-12-31'] === 4321, await months('F01'));
await sleep(1200); let l1 = await loc(P, 'F01');
ok('この端末でも、読み直さずにすぐ承認済み・額も同じ', ['2027-01', '2027-02', '2027-03'].every(y => l1[y][0] === '承認済み' && l1[y][1] === appBudget(B1, null, y).total), l1);
ok('予算設定の画面へ切り替わらない（ワークセンターのまま）', await P.page.evaluate(() => curPage) === 'tasks');
await P.page.evaluate(() => closeModalDirect()); await idle(P); t = await text(P); ok('一覧の件数が 3 に減る', /いま、あなたの承認が必要\s*3 件/.test(t), t.slice(0, 400));
// ---- 反映エラー：出したあとに店が 2 月の 1 日だけ変えた
{ const r = W.mock.T.app_state.find(x => x.key === 'spl_budgets_v2_F02'); const v = JSON.parse(JSON.stringify(r.value)); v[0].months['2027-02'].days = { '2027-02-14': 5000 }; r.value = v; r.updated_at = '2026-12-20T03:00:00.000001+00:00'; }
await P.page.click('[data-bgq^="F02"] .btn-primary'); await P.page.waitForFunction(() => /反映エラー/.test((document.getElementById('wr-bulk') || {}).innerText || ''), null, { timeout: 20000 }); await sleep(600);
t = await P.page.evaluate(() => document.getElementById('wr-bulk').innerText); await shot(P.page, '03-error-pc');
ok('1 か月だけ「反映エラー」と理由（日・承認した額・いまの額）、もう 1 か月は「反映完了」', /反映完了/.test(t) && /反映エラー[\s\S]*2\/14：承認 \$[\d,.]+／いま \$5,000\.00/.test(t) && /この月だけ反映し直す/.test(t), t);
ok('違う額は上書きしていない', (await st(`select value from app_state where key = 'spl_budgets_v2_F02'`))[0].value[0].months['2027-02'].days['2027-02-14'] === 5000);
await P.page.evaluate(() => closeModalDirect()); await idle(P); t = await text(P); await shot(P.page, '04-error-card-pc');
ok('一覧に「反映エラー」の札が 1 枚（承認は済み）', /反映エラー/.test(t) && /承認は済んでいます/.test(t) && /いま、あなたの承認が必要\s*2 件/.test(t), t.slice(0, 900));
{ const r = W.mock.T.app_state.find(x => x.key === 'spl_budgets_v2_F02'); const v = JSON.parse(JSON.stringify(r.value)); v[0].months['2027-02'].days = null; r.value = v; r.updated_at = '2026-12-20T04:00:00.000001+00:00'; }
const ap0 = (await st(`select count(*)::int n from wr_events where action = 'approve'`))[0].n; await P.page.click('.wr-bg-err .btn-primary'); await sleep(2500); await idle(P); t = await text(P);
ok('店が元に戻したあと、その月だけ反映し直せる（再承認なし）', !/反映エラー/.test(t) && (await months('F02'))['2027-02'] === '承認済み' && (await st(`select count(*)::int n from wr_events where action = 'approve'`))[0].n === ap0, [t.slice(0, 500), P.toasts.slice(-3)]);
// ---- 1 件の画面からの承認（ガソリン代）
await P.page.evaluate(i => wrOpen(i), wait1.id); await sleep(900); await P.page.evaluate(() => wrAsk('approve')); await sleep(1500); await P.page.evaluate(() => closeModalDirect()); await idle(P); t = await text(P);
ok('全部承認すると 0 件・「いま承認するものはありません」', /いま、あなたの承認が必要\s*0 件/.test(t) && /いま承認するものはありません/.test(t), t.slice(0, 600)); await shot(P.page, '05-empty-pc');
// ---- 過去ログ
await openWr(P, 'history'); t = await text(P); await shot(P.page, '06-log-pc');
ok('過去ログ：予算 5・11/30 までの 2・12/1 の 1・承認したガソリン代 1・FTM の休暇 1 の 10 件', /10 件（承認した日時の新しい順）/.test(t) && [old1.code, old2.code, dec.code, wait1.code].every(c => t.includes(c)) && /FTM で承認済み/.test(t) && (t.match(/反映完了/g) || []).length === 5, t.slice(0, 1500));
ok('11/30 までは「精算済み」とだけ出る（特別な表示なし）', new RegExp(old1.code).test(t) && /精算済み/.test(t) && !/まとめて記録/.test(t));
await P.page.evaluate(() => wrSetFilter('ym', '2026-11')); await sleep(400); t = await text(P); ok('対象の月で絞れる（11 月は 2 件）', /2 件（承認した日時/.test(t) && !t.includes(dec.code), t.slice(0, 700));
await P.page.evaluate(() => { wrSetFilter('ym', ''); wrSetFilter('kind', 'budget'); }); await idle(P); t = await text(P); ok('種別で絞れる（予算 5 件・FTM は出ない）', /5 件（承認した日時/.test(t) && !/FTM で承認済み/.test(t), t.slice(0, 500));
await P.page.evaluate(() => wrSetFilter('kind', '')); await idle(P); await P.page.click('tr[data-a="' + old1.id + '"]'); await sleep(1200); t = await P.page.evaluate(() => document.getElementById('wr-detail').innerText); await shot(P.page, '07-log-detail-pc');
ok('過去ログから元の申請・額・承認した人・履歴が開ける', t.includes(old1.code) && /Gabe Gm/.test(t) && /承認した/.test(t) && /支払・精算を記録した/.test(t), t.slice(0, 900)); await P.page.evaluate(() => closeModalDirect());
// ---- FTM：承認されたあとの再同期（受け箱が forwarded になり、申請の行として届く）
await inbox('ftmleave1', 'leave', 'approved'); await openWr(P); t = await text(P); ok('FTM で承認されると、FTM の件数が 1 に減り、承認する件数は 0 のまま', /FTM で承認する申請\s*1 件/.test(t) && /いま、あなたの承認が必要\s*0 件/.test(t), t.slice(0, 500));
// ---- 開き直し
await P.page.reload(); await login(P, 'OFFICE', 'Gabe Gm').catch(async () => login(P, 'ALL', 'Gabe Gm')); await sleep(1500); l1 = await loc(P, 'F01'); const l2 = await loc(P, 'F02');
ok('開き直しても同じ額・承認済み（2 店 5 か月）', ['2027-01', '2027-02', '2027-03'].every(y => l1[y][0] === '承認済み' && l1[y][1] === appBudget(B1, null, y).total) && ['2027-01', '2027-02'].every(y => l2[y][0] === '承認済み' && l2[y][1] === appBudget(B2, null, y).total), [l1, l2]);
await P.page.evaluate(() => { dailyMonthOffset = _ymToOffset('2027-02'); go('budget'); }); await sleep(1500); await shot(P.page, '08-budget-pc');
// ---- 別の端末：店長（自分の申請の差し戻し）・経理
const Q = await device(390); await login(Q, 'F01', 'Mia Four'); await openWr(Q); t = await text(Q); await shot(Q.page, '09-store-phone');
ok('店長：承認するものは 0・直して出し直す 1 件は「自分の申請」へ', /いま、あなたの承認が必要\s*0 件/.test(t) && /直して出し直すもの\s*1 件/.test(t), t.slice(0, 700)); l1 = await loc(Q, 'F01'); ok('別の端末でも予算は承認済み', l1['2027-02'][0] === '承認済み', l1);
const A = await device(1440); await login(A, 'OFFICE', 'Ann Acct').catch(async () => login(A, 'ALL', 'Ann Acct')); await openWr(A); t = await text(A);
ok('経理：承認するものは 0・確認と支払いは経理レビューへ', /いま、あなたの承認が必要\s*0 件/.test(t) && /経理の処理（確認・支払い）\s*\d+ 件\s*経理レビューで開く/.test(t), t.slice(0, 700));
await A.page.evaluate(() => acOpenSub('all')); await sleep(2500); t = await text(A); await shot(A.page, '10-acct-review-pc'); ok('経理レビューに、確認待ち（予算・ガソリン代）が出る', t.includes(wait1.code) && /予算/.test(t), t.slice(0, 1500));
// ---- スマホ・英語
const M = await device(390); await login(M, 'OFFICE', 'Gabe Gm').catch(async () => login(M, 'ALL', 'Gabe Gm')); await sendBudget('e13', rec('F01', { '2027-04': 'GM承認待ち' }), '2027-04').catch(() => {}); await openWr(M); await shot(M.page, '11-todo-phone');
// 予算の差し戻し：正式な予算も「差し戻し」になり、画面は変わらない（前は保存を待たず「まだ申請中」と出ていた）
{ const w = (await st(`select value from app_state where key = 'spl_budgets_v2_F01'`))[0].value[0]; const r = W.mock.T.app_state.find(x => x.key === 'spl_budgets_v2_F01'); w.months['2027-04'] = rec('F01', { '2027-04': 'GM承認待ち' }).months['2027-04']; r.value = [w]; r.updated_at = new Date().toISOString().replace('Z', '001+00:00'); await sleep(200); const id = await M.page.evaluate(() => document.querySelector('[data-bgq^="F01"] a[data-a]').dataset.a);
  await M.page.evaluate(i => wrOpen(i), id); await sleep(900); await M.page.evaluate(() => wrAsk('return')); await M.page.fill('#wr-note', '3 日の額を直して'); await M.page.evaluate(() => wrAskGo()); await sleep(3500);
  const m4 = W.mock.T.app_state.find(x => x.key === 'spl_budgets_v2_F01').value[0].months['2027-04']; ok('予算の差し戻し：正式な予算も「差し戻し」・理由も残る・画面はそのまま', m4.status === '差し戻し' && await M.page.evaluate(() => curPage) === 'tasks' && !M.toasts.some(x => /まだ「申請中」/.test(x[1])), [m4.status, M.toasts.slice(-4)]); await M.page.evaluate(() => closeModalDirect()); await openWr(M); t = await text(M); ok('差し戻したら「承認する」は 0 件', /いま、あなたの承認が必要\s*0 件/.test(t), t.slice(0, 300)); }
const over = () => M.page.evaluate(() => { const w = document.documentElement.clientWidth; return [...document.querySelectorAll('#main-content *')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.right > w + 1 && !e.closest('.tbl') && getComputedStyle(e).position !== 'fixed' && !e.closest('[style*="overflow"]') && !e.closest('.phase-tabs'); }).slice(0, 5).map(e => e.className + ':' + e.textContent.slice(0, 40)); });
ok('スマホ：横にはみ出さない（承認する）', (await over()).length === 0, await over()); await openWr(M, 'history'); await shot(M.page, '12-log-phone'); ok('スマホ：横にはみ出さない（過去ログ）', (await over()).length === 0, await over());
const E = await device(1440, 'en'); await login(E, 'OFFICE', 'Gabe Gm').catch(async () => login(E, 'ALL', 'Gabe Gm')); await openWr(E); t = await text(E); await shot(E.page, '13-todo-en'); ok('英語：To approve・Past log・Needs your approval now', /Needs your approval now/.test(t) && /To approve/.test(t) && /Past log/.test(t) && !/いま、あなたの/.test(t), t.slice(0, 500));
ok('画面のエラー 0', allErrors.length === 0, allErrors);
console.log(results.filter(Boolean).length + '/' + results.length); await browser.close(); W.close(); process.exit(results.every(Boolean) ? 0 : 1);
