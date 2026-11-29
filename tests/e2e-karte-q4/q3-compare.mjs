// v1239：2026 Q3 の成長カルテが、この変更の前（v1238・origin/main）と後（v1239）で同じかを、本物のブラウザで比べる。合成データだけ。
// 版ごとに模擬サーバー（APP_DIR＝その版のファイル）を動かし直して、同じ操作をして、見え方と計算を JSON に書き出す：
//   DATA_FILE=<合成データ> node tests/e2e-karte-q4/q3-compare.mjs <書き出す先>
// 操作：GM でログイン → 成長カルテ → 設定で 2026 Q3・原資（経常利益・経常利益率）→ G3 の職種 → 査定一覧・個人ページ（概要・グレード・ボーナス・面談）・計算（kevTotals）
import fs from 'node:fs';
import { SEEDS } from './seeds.mjs';
const { chromium } = await import('/opt/npm-tools/node_modules/playwright/index.mjs');
for (const k of Object.keys(process.env)) if (/proxy/i.test(k)) delete process.env[k];
const APP = process.env.APP || 'http://localhost:8080/';
const D = JSON.parse(fs.readFileSync(process.env.DATA_FILE, 'utf8'));
const OUT = process.argv[2];
const N = D.names;
const ARGS = ['--host-resolver-rules=MAP tgbhgxzehzeouopklhje.supabase.co 127.0.0.1, MAP cdn.jsdelivr.net 127.0.0.1, MAP api.open-meteo.com 127.0.0.1, MAP archive-api.open-meteo.com 127.0.0.1', '--ignore-certificate-errors'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const dir = '/tmp/kq4cmp'; fs.rmSync(dir, { recursive: true, force: true });
const ctx = await chromium.launchPersistentContext(dir, { headless: true, args: ARGS, ignoreHTTPSErrors: true, viewport: { width: 1366, height: 900 }, locale: 'ja-JP', timezoneId: 'Pacific/Honolulu' });
const page = ctx.pages()[0] || await ctx.newPage();
const errors = [];
page.on('pageerror', e => errors.push(String(e.message || e).slice(0, 200)));
page.on('dialog', d => d.accept().catch(() => {}));
await page.goto(APP);
await page.waitForFunction(() => document.querySelectorAll('#login-store-grid .store-btn').length > 2, null, { timeout: 120000 });
await page.evaluate(s => loginPickLocation(s), 'OFFICE');
await page.locator('#login-name-grid .store-btn', { hasText: N.gm }).first().click();
if (await page.evaluate(() => { const m = document.getElementById('login-step-mail'); return !!(m && m.style.display !== 'none'); }).catch(() => false)) await page.click('#ml-pin');
await page.fill('#login-pin-input', '1234'); await page.click('#login-pin-btn');
await page.waitForFunction(() => window._heavyPending === false && !window._uxOpsBusy, null, { timeout: 120000, polling: 100 });
await sleep(2000);
const version = await page.evaluate(() => APP_VERSION);
// 2026 Q4 の評価（新しい Career Score）も同じものを作っておく（Q3 の見え方に Q4 が混ざらないことも比べる）
const ss = p => page.evaluate(async x => { const r = await ssCall(Object.assign({ ms: 30000 }, x)); return { ok: !!r.ok, j: r.j || null }; }, p);
const seeded = {};
for (const [k, s] of Object.entries(SEEDS)) {
  const emp = D.cast[k];
  const a = await ss({ action: 'cs4_assign', items: [{ emp, system: s.system, grade: s.grade, type: s.type, expect: 0 }] });
  if (!a.ok || s.assignOnly) { seeded[k] = a.ok ? 'assign' : 'assign-fail'; continue; }
  const st = await ss({ action: 'cs4_start', emp }); if (!st.ok) { seeded[k] = 'start-fail'; continue; }
  const b = { action: 'cs4_save', id: st.j.id, expect: st.j.ver, entries: s.entries }; if (s.feedback) b.feedback = s.feedback; if (s.prep) b.prep = s.prep;
  const sv = await ss(b); if (!sv.ok) { seeded[k] = 'save-fail'; continue; }
  if (s.keepDraft) { seeded[k] = 'draft'; continue; }
  const sb = await ss({ action: 'cs4_act', id: st.j.id, expect: sv.j.ver, act: 'submit' });
  const cf = sb.ok ? await ss({ action: 'cs4_act', id: st.j.id, expect: sb.j.ver, act: 'confirm' }) : { ok: false };
  seeded[k] = cf.ok ? 'published' : 'confirm-fail';
}
await page.evaluate(() => go('growth_karte'));
await page.waitForFunction(() => !!(document.getElementById('kartePinIn') || document.querySelector('.phase-tabs')), null, { timeout: 60000 });
if (await page.$('#kartePinIn')) { await page.fill('#kartePinIn', '1234'); await page.click('button[onclick="karteTryUnlock()"]'); }
await page.waitForSelector('.phase-tabs', { timeout: 60000 });
const tab = async l => { await page.locator('.phase-tab', { hasText: l }).first().click(); await sleep(700); };
const main = () => page.evaluate(() => document.getElementById('main-content').innerText);
await tab('設定');
await page.selectOption('#kc-q', '2026-Q3'); await sleep(800);
await page.fill('#bp-profit', '380000'); await page.press('#bp-profit', 'Tab'); await sleep(500);
await page.fill('#bp-margin', '12'); await page.press('#bp-margin', 'Tab'); await sleep(500);
const open = async nm => { await tab('査定一覧'); await page.locator('tr', { hasText: nm }).locator('button.kev-go').first().click(); await page.waitForFunction(() => !!window._karteViewEmp, null, { timeout: 20000 }); await sleep(800); };
const det = async l => { await page.locator('.seg-tab', { hasText: l }).first().click(); await sleep(600); };
const back = async () => { await page.locator('button[onclick="karteBackToList()"]').first().click(); await sleep(600); };
for (const nm of [N.below, N.exact, N.above, N.minNot, N.wip, N.na]) {
  await open(nm); await det('グレード・ボーナス');
  const chip = page.locator('button.kev-chip', { hasText: 'キッチンリーダー' }).first();
  if (await chip.count()) { await chip.click(); await sleep(700); }
  await det('概要'); await back();
}
await tab('査定一覧'); await sleep(1500);
const strip = s => String(s || '').replace(/\d{4}\/\d{1,2}\/\d{1,2} \d{1,2}:\d{2}(:\d{2})?/g, '<time>').replace(/\s+/g, ' ').trim();
const out = { version, seeded, list: strip(await page.evaluate(() => { const r = document.getElementById('kbResult'); return r ? r.innerText : ''; })), persons: {}, errors };
for (const nm of [N.below, N.exact, N.prepG2, N.sOffice, N.chef, N.na]) {
  await open(nm);
  const p = { sum: strip(await main()) };
  await det('グレード・ボーナス'); p.grade = strip(await main());
  await det('面談・フィードバック'); p.talk = strip(await main());
  await det('本人に見せる表示').catch(() => {});
  await det('概要');
  await page.locator('button', { hasText: '本人に見せる表示' }).first().click(); await sleep(800); p.self = strip(await main());
  await page.locator('button', { hasText: '管理の表示に戻る' }).first().click(); await sleep(600);
  await back();
  out.persons[nm] = p;
}
out.calc = await page.evaluate(() => {
  const cfg = kbCfg(), kv = kevApplies(cfg), tot = kevTotals(cfg, kv);
  return { n: tot.rows.length, total: tot.total, cap: tot.cap, k: tot.k, rows: tot.rows.map(r => ({ id: r.e.id, blocked: r.b.blocked, amount: r.b.amount, miss: r.b.missing,
    segs: (r.b.segs || []).map(x => ({ g: x.g, key: x.key || null, days: x.days, coefs: x.coefs || null, c: x.items && x.items.c ? { score: x.items.c.score, coef: x.items.c.coef, step: x.items.c.step, src: x.items.c.total && x.items.c.total.src, miss: x.items.c.miss } : null })) })) };
});
fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
console.log('version', version, 'rows', out.calc.n, 'pageerrors', errors.length);
await ctx.close();
