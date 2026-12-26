// v1282 Head Chef Dashboard を本物のブラウザ（Chromium）で通す（UI案123「案2 を直した版」・Moto さん 12/25 09:02・09:03 HST）。
// 模擬サーバー（tests/perf/server.mjs・SS_REAL=1）と合成データだけ。中間レビューの関数は本物の handler と本物の SQL（PGlite・v1273＋v1275 の migration）。
//   TODAY=$(TZ=Pacific/Honolulu date +%F)          # 3 日以降
//   node tests/perf/gen-data.mjs /tmp/hc82/base.json $TODAY
//   node tests/e2e-hc/data-hc.mjs /tmp/hc82/base.json /tmp/hc82/data73.json $TODAY
//   node tests/e2e-hc/data-hc75.mjs /tmp/hc82/data73.json /tmp/hc82/data75.json
//   node tests/e2e-hc/data-hc82.mjs /tmp/hc82/data75.json /tmp/hc82/data.json $TODAY
//   DATA_FILE=/tmp/hc82/data.json VENDOR_DIR=/tmp/e2e/vendor/node_modules CERT_DIR=/tmp/e2e/cert SS_REAL=1 node tests/perf/server.mjs &
//   BASE=/tmp/hc82/data.json SHOTS=/tmp/hc82/shots node tests/e2e-hc/head-chef-v1282.mjs /tmp/hc82/result.json
// 流れ：Head Chef（PC）が全店の印を見る → 前の月（確定）→ 帯の店 → 記録（足りないとき・続けて 2 回）・直す・消す・書きかけ → 中間レビューを提出
// → GM（見るだけ・返信・確認完了・総合点）→ AM・CEO → 同じ Head Chef のスマホ（390・360・記録）→ 英語。
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { makeMr } from './mr-db.mjs';
const { chromium } = await import('/opt/npm-tools/node_modules/playwright/index.mjs');
for (const k of Object.keys(process.env)) if (/proxy/i.test(k)) delete process.env[k];
const APP = process.env.APP || 'http://localhost:8080/', OUT = process.argv[2] || '', SHOTS = process.env.SHOTS || '';
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const BASE = JSON.parse(fs.readFileSync(process.env.BASE || '/tmp/hc82/data.json', 'utf8')), L = BASE.login, H = BASE.hc, V = H.v1275, V82 = H.v1282;
const ARGS = ['--host-resolver-rules=MAP tgbhgxzehzeouopklhje.supabase.co 127.0.0.1, MAP cdn.jsdelivr.net 127.0.0.1, MAP api.open-meteo.com 127.0.0.1, MAP archive-api.open-meteo.com 127.0.0.1', '--ignore-certificate-errors'];
const sleep = ms => new Promise(r => setTimeout(r, ms)), results = [], errors = [];
const ok = (name, cond, info) => { results.push({ name, ok: !!cond, info: info === undefined ? null : info }); console.log((cond ? 'OK  ' : 'NG  ') + name + (info !== undefined && !cond ? '  ' + JSON.stringify(info).slice(0, 600) : '')); };
const waitFor = async (fn, ms = 30000) => { const t = Date.now(); for (;;) { const v = await fn().catch(() => null); if (v) return v; if (Date.now() - t > ms) return null; await sleep(200); } };
await fetch(APP.replace(/\/$/, '') + '/__reset').catch(() => {});
const MR = await makeMr(BASE, { actions: true });
{ const r = await MR.call(L.gmId, { action: 'chef_save', emp_id: L.chefId, on: true }); ok('GM が Head Chef を担当に選ぶ', r.status === 200, r.status); }
const day = n => { const d = new Date(Date.now() - 10 * 3600e3); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }, TODAY = day(0), inM = d => d.slice(0, 7) === H.ym, md = d => (+d.slice(5, 7)) + '/' + (+d.slice(8, 10));
const seed = async o => { const r = await MR.call(L.chefId, { action: 'hc_patrol_save', patrol: { client_id: randomUUID(), done: '', next_date: '', next_what: '', next_how: '', follow: [], extra: {}, summary: (o.done || o.facts).slice(0, 120), ...o } }); if (r.status !== 200) throw new Error('seed ' + JSON.stringify(r)); };
await seed({ store_id: 'F04-K', day: day(-1), decision: 'change', facts: '刺身が平均 86g（標準 80g）', done: '盛る前に 1 食ずつ量る手順に変えた', next_date: day(2), next_what: '夜の営業で 10 食を実測する', next_how: '平均 80g±3g' });
await seed({ store_id: 'F04-A', day: day(-40), decision: 'check', facts: '炊いた米が 1 日 2kg 残る', done: '炊く量を半分にした', next_date: day(-20), next_what: '残った米を量る', next_how: '1 日 0.5kg 以下' });

async function device(tag, W, Hh, who, lang) {
  const b = await chromium.launch({ headless: true, args: ARGS }), m = W < 768;
  const ctx = await b.newContext({ ignoreHTTPSErrors: true, viewport: { width: W, height: Hh }, isMobile: m, hasTouch: m, locale: 'ja-JP', timezoneId: 'Pacific/Honolulu', serviceWorkers: 'block' });
  await ctx.route('**/functions/v1/mid-review', MR.route);
  const p = await ctx.newPage(); p.dialogs = [];
  p.on('pageerror', e => errors.push(tag + ': ' + String(e.stack || e).slice(0, 300))); p.on('dialog', d => { p.dialogs.push(d.message()); d.accept().catch(() => {}); });
  await p.goto(APP); await p.waitForFunction(() => document.querySelectorAll('#login-store-grid .store-btn').length > 2, null, { timeout: 120000 });
  if (lang === 'en') await p.evaluate(() => setLang('en'));
  await p.evaluate(() => loginPickLocation('OFFICE')); await p.locator('#login-name-grid .store-btn', { hasText: who }).first().click();
  if (await p.evaluate(() => { const x = document.getElementById('login-step-mail'); return !!(x && x.style.display !== 'none'); })) await p.click('#ml-pin');
  await p.fill('#login-pin-input', '1234'); await p.click('#login-pin-btn');
  await p.waitForFunction(() => { const a = document.getElementById('app-shell'); return a && getComputedStyle(a).display !== 'none' && document.getElementById('main-content').children.length > 0; }, null, { timeout: 120000 });
  await p.waitForFunction(() => window._heavyPending === false, null, { timeout: 120000, polling: 200 }); await sleep(1000);
  await p.evaluate(() => go('hc_dash'));
  await p.waitForFunction(ym => { try { return ipsLink('F02', curYm()).ok && !!_meetPlKpi('F01', ym) && document.querySelectorAll('.hc-rw').length > 5 && !/取得中|not fetched/.test(document.querySelector('.hc').innerText); } catch (e) { return false; } }, V.months[4], { timeout: 60000, polling: 300 });
  return { b, p };
}
const shot = (p, n) => SHOTS ? p.evaluate(() => scrollTo(0, 0)).then(() => p.screenshot({ path: SHOTS + '/' + n + '.png', fullPage: true })).catch(() => {}) : null;
const tap = (p, sel, text) => (text ? p.locator(sel, { hasText: text }).first() : p.locator(sel).first()).evaluate(e => e.click());   // PC は画面全体に zoom が掛かるので DOM で押す
const rowAt = (p, id) => p.evaluate(i => { const r = document.getElementById('hc-rw-' + i); if (!r) return null; const b = r.querySelector('.hc-rb'); return { t: b.innerText.replace(/\s+/g, ' '), lab: r.querySelector('.hc-m').getAttribute('aria-label'), cls: (r.className.match(/hc-k-(\w+)/) || [])[1], open: r.classList.contains('on'), all: r.innerText.replace(/\s+/g, ' ') }; }, id);
const over = p => p.evaluate(() => { const m = document.getElementById('main-content'), w = document.documentElement.clientWidth, o = []; m.querySelectorAll('.hc *').forEach(e => { const r = e.getBoundingClientRect(); if (r.width && r.right > w + 1) { for (let a = e.parentElement; a && a !== m; a = a.parentElement) if (/auto|scroll|hidden|clip/.test(getComputedStyle(a).overflowX)) return; o.push(String(e.className).slice(0, 40)); } }); return o.slice(0, 5); });
const q = (s, a) => MR.q(s, a), live = sid => q('select * from mr_hc_patrols where store_id=$1 and not deleted order by created_at', [sid]);
const r1 = v => Math.round(v * 10) / 10, fx = v => r1(v).toFixed(1);
const kOf = (v, t) => t == null ? 'gray' : r1(r1(v) - t) <= 0 ? 'ok' : r1(r1(v) - t) < 1.5 ? 'warn' : 'miss', WORD = { ok: '目標内', warn: '少し高い', miss: '高い' };

// ---------------------------------------------------------------- 1) Head Chef（PC）
const A = await device('chef-pc', 1440, 900, L.chef), p = A.p;
for (const sid of ['F04-K', 'F04-A', 'F02', 'F01', 'F03', 'F04-P']) {
  const pl = H.plan[sid], c = (V82.per[sid] ? V82.per[sid][0] : pl[1]) * 100 / pl[0], k = kOf(c, pl[3]), r = await rowAt(p, sid);
  ok(`${sid}：${fx(c)}% と目標 ${pl[3]} の印（${k}）`, r && r.cls === k && r.lab.includes(fx(c) + '%') && (pl[3] == null ? r.t.includes('目標未設定') : r.lab.endsWith(WORD[k])), r);
}
{ const a = await rowAt(p, 'F06'), b = await rowAt(p, 'F03-G'); ok('数字の無い店は 0% とも「良い」とも出ない', a.cls === 'gray' && /実績待ち/.test(a.t) && /売上が未入力/.test(a.t) && b.cls === 'gray' && !/(^|\s)0\.0%/.test(a.t + b.t), [a.t, b.t]); }
{ const r = await rowAt(p, 'F05'); ok('確認待ちを入れると印が変わる店は「集計中」（目標内と出さない）', r.cls === 'gray' && r.t.includes('集計中') && /確認待ちを入れると 34\.\d%（高い）/.test(r.all) && r.t.includes('確認待ち 2 件'), r); }
ok('上の帯：月が出る・月別だけ押せる', await p.evaluate(ym => { const b = document.getElementById('sw-bar').innerText; return b.includes(ym.slice(0, 4) + '年' + (+ym.slice(5)) + '月') && !b.includes('期間で変わりません'); }, H.ym));
ok('数の合計＝店の数', await p.evaluate(() => { const n = [...document.querySelectorAll('.hc-tl:not(.w) .n')].reduce((a, e) => a + (+e.textContent), 0); return n === document.querySelectorAll('.hc-rw').length; }));
await shot(p, 'pc-list');
await tap(p, '.hc-tl', '確認の期限過ぎ'); ok('絞り込み：期限過ぎの店だけ', await p.evaluate(() => [...document.querySelectorAll('.hc-rw')].map(e => e.id).join() === 'hc-rw-F04-A'));
await tap(p, '.hc-linkb', '全店に戻す');
await tap(p, '.hc-sg button', '対応が遅い順'); ok('対応が遅い順：期限過ぎの店が一番上', await p.evaluate(() => document.querySelector('.hc-rw').id === 'hc-rw-F04-A')); await tap(p, '.hc-sg button', '原価が高い順');
ok('原価が高い順：いちばん高い店が一番上', await p.evaluate(() => document.querySelector('.hc-rw').id === 'hc-rw-F04-K'));
// 店を開く
await tap(p, '#hc-rw-F04-K .hc-rb'); await sleep(300);
{ const r = await rowAt(p, 'F04-K'), days = H.curDays, s = 1000 * days, a = 348 * days, t0 = 320 * days, usd = v => '$' + v.toLocaleString('en-US');
  ok('開いた店：金額（売上 × 目標と実績の差）', r.all.includes(`売上 ${usd(s)} なら、原価は ${usd(t0)} まで。実績は ${usd(a)} で ${usd(a - t0)} 多い`), r.all.slice(0, 500));
  ok('どの仕入れが動いたか：足すと前月との差になる', await p.evaluate(() => { const v = [...document.querySelectorAll('#hc-rw-F04-K .hc-cs b')].map(e => parseFloat(e.textContent.replace('−', '-'))); return v.length === 3 && Math.abs(v.reduce((x, y) => x + y, 0) - 2.8) < 0.16; }));
  ok('確認待ちの請求書は「まだ入っていません」', r.all.includes('確認待ちの請求書 1 件 $250 はまだ入っていません'));
  ok('推移：6 か月・確定した月の印', await p.evaluate(rs => { const m = [...document.querySelectorAll('#hc-rw-F04-K .hc-tr .mk')]; return m.length === 6 && rs.every((v, i) => m[i].textContent.trim() === v.toFixed(1)) && m[3].className.includes('hc-k-miss') && m[2].className.includes('hc-k-warn') && m[0].className.includes('hc-k-ok'); }, V.rate['F04-K']));
  ok('ほかの店も見えたまま', await p.evaluate(() => document.querySelectorAll('.hc-rw').length > 5)); await shot(p, 'pc-open'); }
// 帯の店
await p.evaluate(() => FUNERGY_SW.store('F02')); await sleep(600); ok('帯で店を選ぶと、その店の行が開く', await p.evaluate(() => { const o = [...document.querySelectorAll('.hc-rw.on')]; return o.length === 1 && o[0].id === 'hc-rw-F02' && document.querySelectorAll('.hc-rw').length > 5; }));
await p.evaluate(() => FUNERGY_SW.store('ALL')); await sleep(400); ok('「全店」で閉じる', await p.evaluate(() => !document.querySelector('.hc-rw.on')));
// 前の月（確定）
await p.evaluate(() => FUNERGY_SW.step(-1)); await waitFor(() => p.evaluate(ym => FHC._.S().data && FHC._.S().data.ym === ym && document.querySelectorAll('.hc-rw').length > 4, H.prevYm));
for (const sid of ['F04-K', 'F02', 'F01', 'F06']) { const v = V.rate[sid][4], t = H.plan[sid][3], r = await rowAt(p, sid); ok(`前の月 ${sid}：会計PL ${v}% の印`, r && r.cls === kOf(v, t) && r.lab.includes(fx(v) + '%') && !/多い|少ない/.test(r.t), r); }
ok('前の月：全社は「確定」・記録のボタンは無い', await p.evaluate(() => { FHC.tog('F04-K'); return /確定/.test(document.querySelector('.hc-co').innerText); }) && !(await p.evaluate(() => /FHC\.rec\(/.test(document.querySelector('.hc').innerHTML)))); await shot(p, 'pc-prev');
await p.evaluate(() => FUNERGY_SW.step(1)); await waitFor(() => p.evaluate(ym => FHC._.S().data && FHC._.S().data.ym === ym && document.querySelectorAll('.hc-rw').length > 4, H.ym));
// 記録：足りないまま保存 → 知らせる・送らない
await p.evaluate(() => { if (FHC._.S().sel !== 'F04-K') FHC.tog('F04-K'); }); await tap(p, '#hc-rw-F04-K .hc-btn-p', '巡回を記録'); await sleep(300);
ok('方法と基準は前回から引き継ぐ', await p.evaluate(() => [...document.querySelectorAll('.hc-two input')].map(e => e.value).join('|') === '夜の営業で 10 食を実測する|平均 80g±3g'));
const n0 = MR.calls.filter(x => x === 'hc_patrol_save').length;
await tap(p, '#hc-save'); await sleep(300); ok('足りないところを知らせて、送らない', (await p.evaluate(() => document.querySelectorAll('.hc-fm .hc-al').length)) === 4 && MR.calls.filter(x => x === 'hc_patrol_save').length === n0); await shot(p, 'pc-missing');
await tap(p, '.hc-pick', '基準の外'); await p.locator('#hc-f-facts').fill('10 食の平均 84g'); await p.locator('#hc-f-done').fill('はかりを盛り付け台の横に置いた');
// 途中で閉じても残る
await tap(p, '.hc-fmb .hc-btn', 'やめる'); await sleep(200); ok('やめても書きかけが残る', await p.evaluate(() => document.querySelector('#hc-rw-F04-K').innerText.includes('書きかけの続き') && FHC.unsaved()));
await tap(p, '#hc-rw-F04-K .hc-btn-p', '書きかけの続き'); await sleep(200); ok('続きから書ける', (await p.inputValue('#hc-f-facts')) === '10 食の平均 84g' && await p.evaluate(() => document.querySelector('.hc-pick.on').innerText.includes('基準の外')));
await tap(p, '.hc-q .hc-pick', '変える'); await shot(p, 'pc-form'); await tap(p, '#hc-save');
await waitFor(() => p.evaluate(() => !!document.querySelector('.hc-say.ok')));
{ const l = await live('F04-K'), z = l[1]; ok('保存：1 件・本物の表に入る', l.length === 2 && z.facts === '10 食の平均 84g' && z.decision === 'change' && z.follow.length === 1 && z.follow[0].state === 'continue' && z.follow[0].result === '基準の外：10 食の平均 84g', z);
  await sleep(800); ok('次の確認は 1 つだけ（新しい日に引き継ぐ）', await p.evaluate(d => { const n = document.querySelectorAll('#hc-rw-F04-K .hc-nx'); return n.length === 1 && n[0].innerText.includes(d); }, md(day(7))) && !(await p.evaluate(() => FHC.unsaved()))); }
// 2 回目：基準内・解決
await tap(p, '#hc-rw-F04-K .hc-btn-p', '巡回を記録'); await sleep(200); await tap(p, '.hc-pick', '基準内'); await p.locator('#hc-f-facts').fill('平均 80.4g'); await tap(p, '.hc-q .hc-pick', '続ける'); await tap(p, '.hc-pick', '解決した'); await tap(p, '#hc-save'); await waitFor(async () => (await live('F04-K')).length === 3); await sleep(1200);
ok('基準内で解決：開いている確認が無くなる', await p.evaluate(() => /次の確認はありません（解決）/.test(document.querySelector('#hc-rw-F04-K').innerText)), (await rowAt(p, 'F04-K')).t);
await tap(p, '#hc-rw-F04-K .hc-linkb', 'もっと前の記録'); await sleep(200); ok('前の記録に「その後」が出る', await p.evaluate(() => /に確認：基準の外（10 食の平均 84g）/.test(document.querySelector('#hc-rw-F04-K').innerText) && /に確認：基準内（平均 80\.4g）/.test(document.querySelector('#hc-rw-F04-K').innerText))); await shot(p, 'pc-history');
// 直す・消す
await tap(p, '#hc-rw-F04-K .hc-vsb .hc-linkb', '直す'); await sleep(200); await p.locator('#hc-f-facts').fill('平均 80.6g（11 食）'); await tap(p, '#hc-save'); await waitFor(async () => (await live('F04-K'))[2].facts === '平均 80.6g（11 食）'); ok('直した記録：版が 2・件数はそのまま', (await live('F04-K'))[2].version === 2 && (await live('F04-K')).length === 3); await sleep(1000);
await tap(p, '#hc-rw-F04-K .hc-vsb .hc-linkb', '消す'); await waitFor(async () => (await live('F04-K')).length === 2); await sleep(1200); ok('消すと、閉じていた確認がまた開く', p.dialogs.length > 0 && await p.evaluate(d => { const n = document.querySelectorAll('#hc-rw-F04-K .hc-nx:not(.none)'); return n.length === 1 && n[0].innerText.includes(d); }, md(day(7))));
// 中間レビュー
await tap(p, '.hc-tab', '中間レビュー'); await waitFor(() => p.evaluate(() => !!document.getElementById('hc-submit')));
{ const t = await p.evaluate(() => document.querySelector('.hc').innerText.replace(/\s+/g, ' ')); ok('レビュー：画面は離れず、店ごとの事実と対応が自動で入る', await p.evaluate(() => curPage === 'hc_dash') && t.includes('10 食の平均 84g → はかりを盛り付け台の横に置いた') && t.includes('この月の巡回の記録がありません') && t.includes('総合点（仮）'), t.slice(0, 400)); }
await p.locator('.hc-bx textarea').first().fill('12 月は計量から直しています'); await tap(p, '.hc-bx .hc-pick', 'なし'); await sleep(1800); await shot(p, 'pc-review');
await tap(p, '#hc-submit'); await waitFor(async () => (await q('select no from mr_hc_submissions')).length === 1); await sleep(1500);
{ const s = (await q('select body, snapshot from mr_hc_submissions'))[0]; const k = s.snapshot.stores.find(x => x.id === 'F04-K'); ok('提出版に、画面と同じ印と全社の数字が残る', s.body.summary === '12 月は計量から直しています' && k.k === 'miss' && k.gap === 2.8 && s.snapshot.company.view.hi_pt === 1.5 && s.snapshot.records.length === 2, [k, s.snapshot.company.view]); }
ok('提出の履歴に第1版', await p.evaluate(() => /第1版を提出/.test(document.querySelector('.hc-ev').innerText)));
await A.b.close();

// ---------------------------------------------------------------- 2) GM・AM・CEO
const G = await device('gm', 1280, 800, L.gm), g = G.p;
await g.evaluate(() => FHC.tog('F04-K')); await sleep(300);
ok('GM：同じ一覧と記録が見えて、書くボタンは無い', await g.evaluate(() => { const h = document.querySelector('.hc'); return h.innerText.includes('10 食の平均 84g') && h.innerText.includes('見るだけ（記録は Head Chef）') && !/FHC\.(rec|edit|del)\(/.test(h.innerHTML); }));
ok('GM：横にはみ出さない（1280）', (await over(g)).length === 0, await over(g));
await tap(g, '.hc-btn', '7 項目の内訳と設定'); await sleep(300); ok('GM：総合点の内訳と設定', await g.evaluate(() => /総合点の内訳（7 項目）/.test(document.querySelector('.hc').innerText) && !document.querySelector('.hc select[onchange*="setYm"]'))); 
await tap(g, '.hc-tab', '中間レビュー'); await waitFor(() => g.evaluate(() => /第1版/.test(document.querySelector('.hc').innerText) && /計量から直しています/.test(document.querySelector('.hc').innerText))); await shot(g, 'gm-review');
ok('GM：Head Chef が 1 人なら、提出版がすぐ開く', await g.evaluate(() => /12 月は計量から直しています/.test(document.querySelector('.hc').innerText) && document.querySelectorAll('.hc-vr').length > 5));
await tap(g, '.hc-bx .hc-linkb', '書く（'); await sleep(200); await g.locator('.hc-bx textarea').first().fill('人数も書いてください'); await tap(g, '.hc-bx .btn-primary', '送る'); await waitFor(async () => (await q('select 1 from mr_hc_posts')).length === 1).catch(() => null); await sleep(800);
ok('GM：返信が履歴に入る', await g.evaluate(() => /返信（.*人数も書いてください/.test(document.querySelector('.hc-ev').innerText.replace(/\n/g, ' '))), await g.evaluate(() => document.querySelector('.hc-ev').innerText));
await tap(g, '.hc-btn-p', '確認完了（第1版）'); await waitFor(() => g.evaluate(() => /確認完了（/.test(document.querySelector('.hc-ev') ? document.querySelector('.hc-ev').innerText : ''))); ok('GM：確認完了', (await q('select status from mr_hc_reviews'))[0].status === 'confirmed');
await g.evaluate(() => { FHC.mode(true); go('mid_review'); }); await waitFor(() => g.evaluate(() => document.querySelectorAll('#main-content .hc-vr').length > 5)); ok('中間レビューの画面の「Head Chefレビュー」も同じ形', await g.evaluate(() => /店舗別レビュー/.test(document.getElementById('main-content').innerText) && document.querySelectorAll('.hc-vr').length > 5)); await shot(g, 'gm-mid');
await G.b.close();
for (const [who, name] of [['am', L.am], ['ceo', L.ceo]]) { const D = await device(who, 1440, 900, name); await D.p.evaluate(() => FHC.tog('F04-K')); await sleep(200); const h = await D.p.evaluate(() => document.querySelector('.hc').innerHTML); ok(`${who}：見るだけ・総合点は ${who === 'ceo' ? 'ある' : '無い'}`, !/FHC\.(rec|edit|del)\(/.test(h) && h.includes('7 項目の内訳と設定') === (who === 'ceo')); await D.b.close(); }

// ---------------------------------------------------------------- 3) スマホ
for (const W of [390, 360]) {
  const S = await device('chef-' + W, W, 844, L.chef), s = S.p;
  ok(`スマホ ${W}：一覧が横にはみ出さない`, (await over(s)).length === 0, await over(s)); await shot(s, 'sp-list-' + W);
  await s.locator('#hc-rw-F04-A .hc-rb').tap(); await sleep(500); ok(`スマホ ${W}：開いた店がはみ出さない・上の方に見える`, (await over(s)).length === 0 && await s.evaluate(() => { const y = document.getElementById('hc-rw-F04-A').getBoundingClientRect().top; return y > 40 && y < 420; }), await over(s)); await shot(s, 'sp-open-' + W);
  await s.locator('#hc-rw-F04-A .hc-btn-p').tap(); await sleep(500); ok(`スマホ ${W}：記録は 1 画面・はみ出さない・押す所は 40px 以上`, (await over(s)).length === 0 && await s.evaluate(() => [...document.querySelectorAll('.hc-fm button:not(.hc-linkb)')].every(e => e.getBoundingClientRect().height >= 40)), await over(s)); await shot(s, 'sp-form-' + W);
  if (W === 390) {
    await s.locator('.hc-pick', { hasText: '確かめられなかった' }).tap(); await s.fill('#hc-f-facts', '閉店が早く量れなかった'); await s.locator('.hc-q .hc-pick', { hasText: '確認する' }).tap(); await s.locator('#hc-save').tap();
    await waitFor(async () => (await live('F04-A')).length === 2); const z = (await live('F04-A'))[1]; ok('スマホ：4 回押して 1 か所書けば保存できる', z && z.follow[0].state === 'continue' && z.follow[0].result.startsWith('確かめられなかった：') && z.summary === '閉店が早く量れなかった', z);
    await s.evaluate(() => FHC.go('review')); await waitFor(() => s.evaluate(() => document.querySelectorAll('.hc-vr').length > 5)); ok('スマホ：レビューがはみ出さない', (await over(s)).length === 0, await over(s)); await shot(s, 'sp-review');
  }
  await S.b.close();
}
// ---------------------------------------------------------------- 4) 英語
{ const E = await device('chef-en', 1280, 800, L.chef, 'en'), e = E.p; await e.evaluate(() => { FHC.tog('F04-K'); }); await sleep(300); await e.evaluate(() => FHC.rec('F04-K')); await sleep(300);
  const t = await e.evaluate(() => { const h = document.querySelector('.hc').cloneNode(true); h.querySelectorAll('dd,.hc-was p,textarea,input').forEach(x => x.remove()); return h.innerText; });
  ok('英語：記録の中身のほかに日本語が残らない', !/[ぁ-んァ-ヶ一-龠]/.test(t), (t.match(/[ぁ-んァ-ヶ一-龠]+/g) || []).slice(0, 8)); ok('英語：はみ出さない', (await over(e)).length === 0, await over(e)); await shot(e, 'en-form'); await E.b.close(); }
ok('画面のエラー 0', errors.length === 0, errors);
const bad = results.filter(r => !r.ok); console.log(`\n${results.length - bad.length}/${results.length} OK`);
if (OUT) fs.writeFileSync(OUT, JSON.stringify({ results, errors }, null, 1));
process.exit(bad.length ? 1 : 0);
