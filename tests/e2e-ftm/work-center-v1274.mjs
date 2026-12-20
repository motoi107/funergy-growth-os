// v1274（2026-12-20）：ワークセンターの FTM の申請で「GM の承認待ち」と「経理への送信待ち」を分ける。
//   本物のブラウザ（Chrome）・本物の work-requests（handler・SQL・PGlite）・本物の deploy/ftm-benefits/work-center.sql で確かめる。
//   合成データだけ（作りものの人・番号・時刻）。本番・FTM にはつながない。
//   1. 事故の再現：承認待ち 1・送信中 2 → 要対応 1（数と一覧が同じ）・連携状況 2（承認の作業に数えない・消えない）
//   2. あとの版で承認待ちが送信中に → 自動の読み直し（visibilitychange）で要対応から消える
//   3. 古い版が届き直しても戻らない
//   4. 経理が受け取った（wr_ftm に申請の番号）→ FTM の行は消え、今の経理の申請だけ（二重に出ない）・forwarded も出ない
//   5. 差し戻し・取下げ・通常レシート・休暇・GM と経理の見え方・日本語と英語・PC（1440）とスマホ（390）
//   6. Codex #296 の 2：要対応の数はどのタブでも同じ（前の SQL では分からないタブで「件数未確認」）
//   7. Codex #296 の 1：経理が差し戻した申請の新しい版は、その版が経理に届くまで連携状況に残る（GM の承認はやり直さない）
//   8. Codex #296 の 3：連携状況 210 件 → 「全 210 件中 200 件」と「さらに表示（残り 10 件）」→ 押すと 210 件
// 使い方：VENDOR_DIR=/tmp/e2e/vendor CERT_DIR=/tmp/e2e/cert node tests/e2e-ftm/work-center-v1274.mjs [結果の JSON]
//   SHOTS=フォルダ で画面の写真。直す前と比べる：APP_DIR=<前の版の index.html のあるフォルダ> FTM_SQL=<前の work-center.sql> BEFORE=1
//   アプリだけ先に入ったとき：FTM_SQL=<前の work-center.sql> MIXED=1
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const { chromium } = await import('/opt/npm-tools/node_modules/playwright/index.mjs');
const { startWorld } = await import('../e2e-wr/world.mjs');
for (const k of Object.keys(process.env)) if (/proxy/i.test(k)) delete process.env[k];
const ROOT = path.resolve(new URL('../..', import.meta.url).pathname);
const BEFORE = process.env.BEFORE === '1';
// MIXED=1：アプリだけ先に入った（v1274 のアプリ・前の SQL）。行に区分も印も無いので、画面が同じ決まりで分け、要対応の数も行から数える
const MIXED = process.env.MIXED === '1';
const W = await startWorld({ vendor: process.env.VENDOR_DIR, cert: process.env.CERT_DIR, appDir: process.env.APP_DIR || undefined });
// FTM の受け取り箱（work-center.sql）。wr_ftm は経理への受け渡しの表（ここでは ftm_id・wr_id・state・updated_at だけ使う・
// 列は supabase/migrations/20261230090000_ftm_reimburse.sql と同じ）。service_role は本番と同じく wr_requests・wr_ftm を読める
await W.pg.exec('reset role');
await W.pg.exec(`create schema if not exists ftm_benefits_private;
  create table if not exists public.wr_ftm(ftm_id text primary key, wr_id uuid unique,
    state text not null default 'saving' check (state in ('saving','received')), updated_at timestamptz not null default now());
  grant select on public.wr_ftm, public.wr_requests to service_role;`);
await W.pg.exec(fs.readFileSync(path.resolve(ROOT, process.env.FTM_SQL || 'deploy/ftm-benefits/work-center.sql'), 'utf8'));
await W.pg.exec('set role service_role');

const OUT = process.argv[2] || '';
const SHOTS = process.env.SHOTS || '';
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const ARGS = ['--host-resolver-rules=MAP tgbhgxzehzeouopklhje.supabase.co 127.0.0.1, MAP cdn.jsdelivr.net 127.0.0.1, MAP api.open-meteo.com 127.0.0.1, MAP archive-api.open-meteo.com 127.0.0.1', '--ignore-certificate-errors'];
const browser = await chromium.launch({ headless: true, args: ARGS, executablePath: process.env.CHROME || '/usr/bin/google-chrome' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [], all = [];
const ok = (name, cond, info) => { results.push({ name, ok: !!cond, info: info === undefined ? null : info }); console.log((cond ? 'OK  ' : 'NG  ') + name + (info !== undefined ? '  ' + JSON.stringify(info).slice(0, 400) : '')); };
const shot = async (D, name) => { if (SHOTS) await D.page.screenshot({ path: path.join(SHOTS, name + '.png'), fullPage: true }).catch(() => {}); };
const REVIEW = 'https://ftm-crew.m-kubota1984.chatgpt.site/#mypage/review';

async function device(width, lang) {
  const o = { ignoreHTTPSErrors: true, viewport: { width, height: width < 600 ? 844 : 900 }, serviceWorkers: 'block', timezoneId: 'Pacific/Honolulu' };
  if (width < 600) Object.assign(o, { isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const ctx = await browser.newContext(o);
  await ctx.addInitScript(l => { try { localStorage.setItem('funergy_lang', l); } catch (e) { } }, lang);
  const page = await ctx.newPage();
  const D = { ctx, page, errors: [], lang, width };
  page.on('dialog', d => d.accept());
  page.on('pageerror', e => D.errors.push(String(e.message).slice(0, 200)));
  all.push(D);
  return D;
}
async function login(D, store, name) {
  const { page } = D;
  await page.goto(W.url);
  await page.waitForFunction(() => document.querySelectorAll('#login-store-grid .store-btn').length >= 2, null, { timeout: 60000 });
  await page.evaluate(s => loginPickLocation(s), store); await sleep(400);
  await page.locator('#login-name-grid .store-btn', { hasText: name }).first().click();
  const mail = await page.evaluate(() => { const m = document.getElementById('login-step-mail'); return !!(m && m.style.display !== 'none'); }).catch(() => false);
  if (mail) await page.click('#ml-pin');
  await page.fill('#login-pin-input', '1234'); await page.click('#login-pin-btn');
  await page.waitForFunction(() => window._heavyPending === false, null, { timeout: 120000 }).catch(() => {});
  await sleep(1500);
}
// ワークセンター › 申請・承認（view：todo／team／history）
async function openWc(D, view) {
  await D.page.evaluate(v => { try { closeModalDirect(); } catch (e) { } workTab = 'wr'; go('tasks'); if (v) setTimeout(() => wrSetView(v), 50); }, view || '');
  await D.page.waitForFunction(() => !/読み込み中|Loading/.test((document.querySelector('.wr-3-c') || document.body).innerText) && typeof wrSetView === 'function', null, { timeout: 20000 }).catch(() => {});
  await sleep(1200);
}
// 画面から読む：FTM の箱・行・「あなたの対応待ち」のタイル・要対応のタブ
const read = D => D.page.evaluate(() => {
  // FTM の箱（v1274 は .ftm-box・前の版は見出しが「FTM · 」の section.card）。行は見出し（strong）のある子の div
  const boxes = [...document.querySelectorAll('section.card')].filter(b => /^FTM · /.test(((b.querySelector('strong') || {}).textContent || '').trim())).map(b => ({
    title: ((b.querySelector('strong') || {}).textContent || '').trim(),
    note: ((b.querySelector(':scope > strong + div:not(.ftm-sub):not(.ftm-row)') || {}).textContent || '').trim(),
    subs: [...b.querySelectorAll('.ftm-sub')].map(x => x.textContent.trim()),
    rows: [...b.querySelectorAll(':scope > div')].filter(d => d.querySelector('strong')).map(r => ({ key: r.getAttribute('data-ftm-key'), lane: r.getAttribute('data-ftm-lane'), text: r.innerText.replace(/\s+/g, ' ').trim(), links: [...r.querySelectorAll('a')].map(a => ({ href: a.getAttribute('href'), text: a.textContent.trim(), target: a.getAttribute('target'), rel: a.getAttribute('rel') })) })),
    text: b.innerText,
  }));
  const tileEl = [...document.querySelectorAll('[onclick="wrSetView(\'todo\')"]')].find(e => /対応待ち|Waiting for you/.test(e.innerText));
  const num = tileEl ? tileEl.innerText.split('\n').map(s => s.trim()).find(s => /^\d+(件)?$/.test(s)) : null;
  const tab = [...document.querySelectorAll('.phase-tab')].find(e => /^(要対応|To do)/.test(e.innerText.trim()));
  const more = [...document.querySelectorAll('[data-ftm-more]')].map(b => ({ lane: b.getAttribute('data-ftm-more'), text: b.textContent.trim(), disabled: b.disabled }));
  const center = document.querySelector('.wr-3-c');
  return { boxes, more, tileText: tileEl ? tileEl.innerText.replace(/\s+/g, ' ').trim() : '', tile: num == null ? null : Number(num.replace('件', '')), tab: tab ? tab.innerText.trim() : null,
    inCenter: !!(center && center.querySelector('.ftm-box')), doc: document.documentElement.scrollWidth, win: window.innerWidth,
    list: [...document.querySelectorAll('[onclick^="wrOpen("]')].map(e => e.innerText.replace(/\s+/g, ' ').slice(0, 160)) };
});
const box = (s, re) => s.boxes.find(b => re.test(b.title));
const rowsOf = (s, lane) => s.boxes.flatMap(b => b.rows).filter(r => r.lane === lane);
const keyOf = t => crypto.createHash('md5').update(t).digest('hex');
// 行がその申請か（v1274 は行の印・前の版は画面の #番号＝先頭 8 文字。合成データの番号は乱数なので重ならない）
const isOf = (r, t) => r.key ? r.key === keyOf(t) : r.text.includes('#' + t.slice(0, 8));
const has = (rows, t) => rows.some(r => isOf(r, t));
const hasJa = t => /[ぁ-んァ-ヶ一-龯]/.test(t);

// ---------------------------------------------------------------- 合成データ（作りものの人：Cam Crew e10・Lee Two e11・Sam Three e12・Mia Four e13）
const put = (...items) => W.db.rpc('wr_ftm_notices_put', { operation: 'workCenter', items });
const uuid = () => crypto.randomUUID();
const hex64 = () => crypto.randomBytes(32).toString('hex');
const T0 = Date.now() - 3 * 864e5;   // 3 日前：古い承認待ちでも、時間だけでは外さない
const wait = { kind: 'gas', state: 'pending', ticket: uuid(), employee: 'e10', rev: 1, at: T0 };
const s1 = { kind: 'gas', state: 'sending', ticket: uuid(), employee: 'e10', rev: 1, at: T0 + 3600e3 };
const s2 = { kind: 'gas', state: 'sending', ticket: uuid(), employee: 'e11', rev: 1, at: T0 + 7200e3 };
await put(wait, s1, s2);

// ---------------------------------------------------------------- 1. GM（PC 1440・日本語）：事故の再現
const GM = await device(1440, 'ja');
await login(GM, 'OFFICE', 'Gabe Gm');
await openWc(GM, 'todo');
let s = await read(GM);
await shot(GM, '1_gm_pc_ja_incident');
if (BEFORE) {
  const one = s.boxes[0] || { rows: [], title: '', text: '' };
  ok('直す前：要対応に 1 つの箱「FTM · 申請 (3)」＝承認待ち 1・送信中 2 が混ざる', s.boxes.length === 1 && one.title === 'FTM · 申請 (3)' && one.rows.length === 3, { titles: s.boxes.map(b => b.title) });
  ok('直す前：送信中は「送信中」・要対応の数は 1（一覧の 3 行と合わない）', (one.text.match(/送信中/g) || []).length === 2 && s.tile === 1 && s.tab === '要対応 1', { tile: s.tile, tab: s.tab });
  const ol = one.rows.flatMap(r => r.links).map(a => a.href);
  ok('直す前：ガソリン代のリンクは経費レシートの確認の画面（#mypage/review-receipts）', ol.length === 3 && ol.every(h => /#mypage\/review-receipts$/.test(h)), ol);
} else {
  const todo = box(s, /^FTM · 要対応/), link = box(s, /^FTM · 連携状況/);
  ok('要対応の見出しは 1・行も 1（GM承認待ち）', !!todo && /\(1\)$/.test(todo.title) && todo.rows.length === 1 && /GM承認待ち/.test(todo.rows[0].text), todo && { title: todo.title, rows: todo.rows.map(r => r.text) });
  ok('要対応の中で「GM承認待ち (1)」と分ける', !!todo && todo.subs.includes('GM承認待ち (1)'), todo && todo.subs);
  ok('連携状況は 2（送信中の 2 行・消えずに見える）', !!link && /\(2\)$/.test(link.title) && link.rows.length === 2, link && { title: link.title });
  ok('送信中は「経理への送信待ち」（承認済み・送信中とは出さない）', !!link && link.rows.every(r => /経理への送信待ち/.test(r.text)) && !s.boxes.some(b => /承認済み|送信中/.test(b.text)));
  ok('連携状況は承認の作業ではない・取下げの連携も含むと書く', !!link && /承認の作業ではありません/.test(link.note) && /取下げ/.test(link.note), link && link.note);
  ok('「あなたの対応待ち」と要対応のタブは 1（画面の要対応の行と同じ）', s.tile === 1 && s.tab === '要対応 1' && rowsOf(s, 'task').length === 1, { tile: s.tile, tab: s.tab });
  ok('3 行とも「最終更新（HST）」', s.boxes.flatMap(b => b.rows).every(r => /最終更新（HST）/.test(r.text)));
  const links = s.boxes.flatMap(b => b.rows).flatMap(r => r.links);
  ok('ガソリン代の 3 行に「FTMで最新状況を確認」（FTM の確認の画面・新しいタブ）', links.length === 3 && links.every(a => a.href === REVIEW && a.text === 'FTMで最新状況を確認' && a.target === '_blank' && /noopener/.test(a.rel || '')), links);
  const keys = s.boxes.flatMap(b => b.rows).map(r => r.key);
  if (!MIXED) ok('行の印は申請ごとに別（受付番号の先頭 8 文字ではない）', keys.length === 3 && new Set(keys).size === 3 && keys.includes(keyOf(wait.ticket)) && keys.every(k => /^[0-9a-f]{32}$/.test(k)), keys);
  else ok('前の SQL の答え（区分・印なし）でも画面が同じ決まりで分ける', keys.every(k => k === '') && rowsOf(s, 'task').length === 1 && rowsOf(s, 'link').length === 2, keys);
  ok('PC は 3 列の真ん中に出る・横にはみ出さない', s.inCenter && s.doc <= s.win + 1, { doc: s.doc, win: s.win });
}

// ---------------------------------------------------------------- 2. あとの版で承認待ちが送信中に → 自動の読み直しで要対応から消える
await put({ ...wait, rev: 2, state: 'sending', at: Date.now() - 60e3 });
const calls0 = W.calls.length;
await GM.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
await GM.page.waitForFunction(() => !document.querySelector('.ftm-row[data-ftm-lane="task"]') && !/GM承認待ち/.test(document.body.innerText), null, { timeout: 15000 }).catch(() => {});
await sleep(800);
s = await read(GM);
await shot(GM, '2_gm_pc_ja_after_update');
if (!BEFORE) {
  ok('自動の読み直し（ftm_notices → list）で要対応 0・連携状況 3', !box(s, /^FTM · 要対応/) && /\(3\)$/.test((box(s, /^FTM · 連携状況/) || {}).title || '') && s.tile === 0 && s.tab === '要対応',
    { titles: s.boxes.map(b => b.title), tile: s.tile, tab: s.tab, calls: W.calls.slice(calls0).map(c => c.action) });
}

// ---------------------------------------------------------------- 3. 古い版が届き直しても戻らない
const again = await put(wait);
await GM.page.evaluate(() => wrRefresh());
await sleep(2500);
s = await read(GM);
ok('古い版（rev 1）の再送は受け付けるだけで、承認待ちに戻らない', again && again.accepted === 1 && rowsOf(s, 'task').length === 0 && s.tile === (BEFORE ? 0 : 0), { again, tile: s.tile });

// ---------------------------------------------------------------- 4. 経理が受け取った → FTM の行は消え、今の経理の申請だけ
const today = new Date(Date.now() - 10 * 3600e3).toISOString().slice(0, 10);
const sub = await W.db.rpc('wr_submit', { emp_id: 'e11', name: 'Lee Two', kind: 'mileage', store_id: 'F01', client_key: 'e2e-ftm-1274-' + crypto.randomBytes(6).toString('hex'), dup_reason: null,
  payload: { date: today, purpose: '買い出し', origin: 'Store A', destination: 'Costco', one_way_miles: 6, round_trip: false, memo: '' } });
const reqId = sub && (sub.id || (sub.request && sub.request.id));
const reqRow = (await W.q('select id, code, rev, status from public.wr_requests where id = $1', [reqId]))[0];
const act = await W.db.rpc('wr_act', { emp_id: 'e2', name: 'Gabe Gm', id: reqRow.id, action: 'approve', expect_rev: reqRow.rev, client_key: 'e2e-ftm-1274-ap-' + crypto.randomBytes(4).toString('hex'), note: null });
const after = (await W.q('select code, status from public.wr_requests where id = $1', [reqRow.id]))[0];
await W.q(`insert into public.wr_ftm(ftm_id, wr_id, state, updated_at) values ($1, $2, 'received', now())`, [s1.ticket, reqRow.id]);
await put({ ...s2, rev: 2, state: 'forwarded', at: Date.now() - 30e3 });
ok('（準備）経理の申請を作って GM が承認した＝経理の確認待ち', !!reqRow && !!act && after && after.status !== 'pending', { code: after && after.code, status: after && after.status });
await GM.page.evaluate(() => wrRefresh());
await sleep(2500);
s = await read(GM);
const gmRows = s.boxes.flatMap(b => b.rows);
ok('GM の要対応：受け取った送信中と forwarded は出ない（送信中は 1 行だけ）', !has(gmRows, s1.ticket) && !has(gmRows, s2.ticket) && gmRows.length === 1 && has(gmRows, wait.ticket), gmRows.map(r => r.text.slice(0, 60)));
await GM.page.evaluate(() => wrSetView('team'));
await sleep(2500);
s = await read(GM);
await shot(GM, '4_gm_pc_ja_team_after_receipt');
const codeCount = s.list.filter(t => t.includes(after.code)).length;
const teamRows = s.boxes.flatMap(b => b.rows);
ok('GM のチーム／全件：今の経理の申請は 1 回だけ・FTM の箱には出ない（二重に出ない）', codeCount === 1 && !has(teamRows, s1.ticket) && !has(teamRows, s2.ticket), { codeCount, ftmRows: teamRows.length });

// ---------------------------------------------------------------- 5. 差し戻し・取下げ・通常レシート・休暇（いろいろな状態）
const now = Date.now();
const L1 = { kind: 'leave', state: 'pending', ticket: hex64(), employee: 'e12', rev: 1, at: now - 5 * 3600e3 };
const R1 = { kind: 'reimburse', state: 'attention', ticket: uuid(), employee: 'e13', rev: 3, at: now - 4 * 3600e3 };
const LS = { kind: 'leave', state: 'sending', ticket: hex64(), employee: 'e11', rev: 2, at: now - 3 * 3600e3 };
const RA = { kind: 'receipt', state: 'attention', ticket: uuid(), employee: 'e10', rev: 1, at: now - 2 * 3600e3 };
const RN = { kind: 'receipt', state: 'received', ticket: uuid(), employee: 'e10', rev: 2, at: now - 3600e3 };
const RO = { kind: 'receipt', state: 'received', ticket: uuid(), employee: 'e10', rev: 2, at: now - 30 * 3600e3 };
const RS = { kind: 'receipt', state: 'sending', ticket: uuid(), employee: 'e12', rev: 1, at: now - 1800e3 };
const GR = { kind: 'gas', state: 'returned', ticket: uuid(), employee: 'e13', rev: 2, at: now - 6 * 3600e3 };
const RW = { kind: 'reimburse', state: 'withdrawn', ticket: uuid(), employee: 'e11', rev: 2, at: now - 7 * 3600e3 };
const LA = { kind: 'leave', state: 'approved', ticket: hex64(), employee: 'e12', rev: 2, at: now - 8 * 3600e3 };
await put(L1, R1, LS, RA, RN, RO, RS, GR);
await put(RW, LA);
await GM.page.evaluate(() => wrSetView('todo'));
await sleep(2500);
s = await read(GM);
await shot(GM, '5_gm_pc_ja_todo_all_states');
if (!BEFORE) {
  const todo = box(s, /^FTM · 要対応/), link = box(s, /^FTM · 連携状況/);
  ok('GM の要対応 2（休暇の承認待ち・立替の要確認）・数と同じ', !!todo && /\(2\)$/.test(todo.title) && s.tile === 2 && s.tab === '要対応 2' && rowsOf(s, 'task').length === 2 && has(rowsOf(s, 'task'), L1.ticket) && has(rowsOf(s, 'task'), R1.ticket), { title: todo && todo.title, tile: s.tile, tab: s.tab });
  ok('要対応の中を「GM承認待ち (1)」「要確認 (1)」に分ける', !!todo && todo.subs.join('|') === 'GM承認待ち (1)|要確認 (1)', todo && todo.subs);
  const lt = t => ((link ? link.rows : []).find(r => isOf(r, t)) || {}).text || '';
  ok('連携状況 5：送信待ちのガソリン代・休暇の反映待ち・レシート 3（どれも数に入れない）', !!link && /\(5\)$/.test(link.title) && link.rows.length === 5, link && { title: link.title });
  ok('休暇の送信中は「Funergy＋への反映待ち」', /Funergy＋への反映待ち/.test(lt(LS.ticket)), lt(LS.ticket));
  ok('GM から見たレシートの要確認は「連携状況を確認」（GM の承認には見せない）', /連携状況を確認/.test(lt(RA.ticket)) && !/GM承認待ち|要確認/.test(lt(RA.ticket)), lt(RA.ticket));
  ok('受付から 24 時間のレシートは「経理受付」・送信中のレシートは「経理への送信待ち」', /経理受付/.test(lt(RN.ticket)) && /経理への送信待ち/.test(lt(RS.ticket)));
  const rowsAll = s.boxes.flatMap(b => b.rows);
  const linkOf = t => (rowsAll.find(r => isOf(r, t)) || { links: [] }).links.map(a => a.text).join();
  ok('FTM へのリンク：ガソリン代・立替は「FTMで最新状況を確認」・休暇は今のまま・レシートは無し',
    linkOf(R1.ticket) === 'FTMで最新状況を確認' && linkOf(wait.ticket) === 'FTMで最新状況を確認' && linkOf(L1.ticket) === 'FTMで確認' && linkOf(RA.ticket) === '' && linkOf(RN.ticket) === '');
}
await GM.page.evaluate(() => wrSetView('history'));
await sleep(2500);
s = await read(GM);
await shot(GM, '5b_gm_pc_ja_history');
const hist = box(s, /^FTM · 申請/);
ok('GM の履歴：差し戻し・取下げ・承認済み・24 時間を過ぎた受付（4 件・forwarded は出ない）', !!hist && hist.rows.length === 4 && /差し戻し/.test(hist.text) && /取下げ/.test(hist.text) && /承認済み/.test(hist.text) && /経理受付/.test(hist.text) && !has(hist.rows, s2.ticket), hist && { title: hist.title, rows: hist.rows.map(r => r.text.slice(0, 40)) });
ok('履歴でも送信中の行に「承認済み」は付かない', !s.boxes.some(b => b.rows.some(r => /経理への送信待ち/.test(r.text) && /承認済み/.test(r.text))));
// 6. Codex #296 の 2：要対応の数はどのタブでも同じ。前の SQL（MIXED）では、履歴の行からは決められないので「件数未確認」（0 にも、前の SQL の 3 にもしない）
if (!BEFORE) {
  if (!MIXED) ok('履歴でも「あなたの対応待ち」と要対応のタブは 2（要対応の画面と同じ）', s.tile === 2 && s.tab === '要対応 2', { tile: s.tile, tab: s.tab });
  else ok('前の SQL：履歴では要対応の数を決められない →「要対応 0+?」・タイルに「件数未確認」', s.tab === '要対応 0+?' && s.tile === 0 && /件数未確認/.test(s.tileText), { tile: s.tile, tab: s.tab, text: s.tileText });
  await GM.page.evaluate(() => wrSetView('team'));
  await sleep(2500);
  s = await read(GM);
  ok('チーム／全件でも要対応の数は 2（前の SQL でも行から決められる）', s.tile === 2 && s.tab === '要対応 2', { tile: s.tile, tab: s.tab });
}

// ---------------------------------------------------------------- GM（スマホ 390・英語）
const GMp = await device(390, 'en');
await login(GMp, 'OFFICE', 'Gabe Gm');
await openWc(GMp, 'todo');
s = await read(GMp);
await shot(GMp, '6_gm_phone_en_todo');
if (!BEFORE) {
  const todo = box(s, /^FTM · To do/), link = box(s, /^FTM · Link status/);
  ok('スマホ・英語：To do (2)・Link status (5)・数と同じ', !!todo && /\(2\)$/.test(todo.title) && !!link && /\(5\)$/.test(link.title) && s.tile === 2 && s.tab === 'To do 2', { titles: s.boxes.map(b => b.title), tile: s.tile, tab: s.tab });
  ok('スマホ・英語の言葉（Waiting for GM approval・Needs review・Waiting to reach accounting・Waiting to reach Funergy+・Check the link status・Received・Last update (HST)・Check the latest in FTM）',
    ['Waiting for GM approval', 'Needs review', 'Waiting to reach accounting', 'Waiting to reach Funergy+', 'Check the link status', 'Received', 'Last update (HST)', 'Check the latest in FTM', 'not an approval task'].every(w => s.boxes.some(b => b.text.includes(w))));
  ok('スマホ・英語：FTM の箱に日本語が残らない', !s.boxes.some(b => hasJa(b.text.replace(/Cam Crew|Lee Two|Sam Three|Mia Four/g, ''))));
  ok('スマホ：横にはみ出さない', s.doc <= s.win + 1, { doc: s.doc, win: s.win });
}

// ---------------------------------------------------------------- 経理（PC 1440・英語）：通常レシートだけ・GM の承認には見えない
const AC = await device(1440, 'en');
await login(AC, 'OFFICE', 'Ann Acct');
await openWc(AC, 'todo');
s = await read(AC);
await shot(AC, '7_acct_pc_en_todo');
if (!BEFORE) {
  const todo = box(s, /^FTM · To do/), link = box(s, /^FTM · Link status/);
  const regular = s.list.filter(t => t.includes(after.code)).length;
  ok('経理：To do (1)＝レシートの要確認・Link status (2)＝受付と送信待ち', !!todo && /\(1\)$/.test(todo.title) && todo.rows.length === 1 && isOf(todo.rows[0], RA.ticket) && /Needs review/.test(todo.rows[0].text) && !!link && link.rows.length === 2 && has(link.rows, RN.ticket) && has(link.rows, RS.ticket), { titles: s.boxes.map(b => b.title) });
  ok('経理：ガソリン代・立替・休暇の行は出ない・FTM へのリンクも無い', !s.boxes.some(b => b.rows.some(r => /Mileage|Reimbursement|Time off/.test(r.text) || r.links.length)));
  ok('経理：「Waiting for GM approval」は出ない', !s.boxes.some(b => /Waiting for GM approval|GM approval needed/.test(b.text)));
  ok('経理：今の経理の申請（GM 承認済み）は一覧に 1 回・「あなたの対応待ち」＝申請 1 ＋ FTM の要対応 1', regular === 1 && s.tile === 2 && s.tab === 'To do 2', { regular, tile: s.tile, tab: s.tab });
}

// ---------------------------------------------------------------- 経理（スマホ 390・日本語）
const ACp = await device(390, 'ja');
await login(ACp, 'OFFICE', 'Ann Acct');
await openWc(ACp, 'todo');
s = await read(ACp);
await shot(ACp, '8_acct_phone_ja_todo');
if (!BEFORE) {
  const todo = box(s, /^FTM · 要対応/), link = box(s, /^FTM · 連携状況/);
  ok('経理・スマホ・日本語：要対応 (1) 要確認・連携状況 (2)・GM承認待ちは出ない', !!todo && /\(1\)$/.test(todo.title) && todo.subs.join() === '要確認 (1)' && !!link && /\(2\)$/.test(link.title) && !s.boxes.some(b => /GM承認待ち/.test(b.text)), { titles: s.boxes.map(b => b.title), subs: todo && todo.subs });
  ok('経理・スマホ：横にはみ出さない', s.doc <= s.win + 1, { doc: s.doc, win: s.win });
}

// ---------------------------------------------------------------- 7. Codex #296 の 1：差し戻し → 新しい版の送信に失敗 → 連携状況に残る → その版が届いたら消える
if (!BEFORE && !MIXED) {
  await W.q(`update public.wr_ftm set updated_at = now() - interval '1 hour' where ftm_id = $1`, [s1.ticket]);   // 前の版（v1）は 1 時間前に受け取った
  await W.q(`update public.wr_requests set status = 'returned' where id = $1`, [reqRow.id]);                // 経理が差し戻した
  await put({ ...s1, rev: 2, state: 'pending', at: Date.now() - 20 * 60e3 });                            // FTM で直して出し直した
  await put({ ...s1, rev: 3, state: 'sending', at: Date.now() - 10 * 60e3 });                            // GM がもう一度承認した・送信は 503
  await GM.page.evaluate(() => wrSetView('todo'));
  await sleep(2500);
  s = await read(GM);
  await shot(GM, '9_gm_pc_ja_resent_after_return');
  const lk = box(s, /^FTM · 連携状況/);
  ok('差し戻しのあとの新しい版：受け取り済みの前の版があっても連携状況に出る（要対応には入れない）', !!lk && has(lk.rows, s1.ticket) && /\(6\)$/.test(lk.title) && !has(rowsOf(s, 'task'), s1.ticket) && s.tile === 2,
    { title: lk && lk.title, tile: s.tile });
  await W.q(`update public.wr_ftm set state = 'received', updated_at = now() where ftm_id = $1`, [s1.ticket]);   // 新しい版が経理に届いた
  await W.q(`update public.wr_requests set status = 'approved' where id = $1`, [reqRow.id]);
  await GM.page.evaluate(() => wrRefresh());
  await sleep(2500);
  s = await read(GM);
  ok('新しい版が届いたら FTM の行は消え、今の経理の申請だけ（GM の承認はやり直さない）', !s.boxes.some(b => has(b.rows, s1.ticket)) && /\(5\)$/.test((box(s, /^FTM · 連携状況/) || {}).title || '') && s.tile === 2,
    { titles: s.boxes.map(b => b.title), tile: s.tile });
}

// ---------------------------------------------------------------- 8. Codex #296 の 3：連携状況 210 件（全部が 1 ページに入らない）
if (!BEFORE) {
  await W.pg.exec('reset role');
  await W.pg.query(`insert into ftm_benefits_private.inbox(ticket, rev, employee, kind, state, changed_ms)
    select gen_random_uuid()::text, 1, 'e1' || (10 + g % 4), 'reimburse', 'sending', $1::bigint - g * 1000 from generate_series(0, 204) g`, [Date.now() - 12 * 3600e3]);
  await W.pg.exec('set role service_role');
  await GM.page.evaluate(() => { wrSetView('todo'); wrRefresh(); });
  await sleep(2500);
  s = await read(GM);
  await shot(GM, '10_gm_pc_ja_more');
  let lk = box(s, /^FTM · 連携状況/);
  if (!MIXED) {
    ok('連携状況：「全 210 件中 200 件」・「さらに表示（残り 10 件）」・要対応の数は変わらない', !!lk && lk.title === 'FTM · 連携状況 (全 210 件中 200 件)' && lk.rows.length === 200
      && s.more.length === 1 && s.more[0].lane === 'link' && s.more[0].text === 'さらに表示（残り 10 件）' && s.tile === 2, { title: lk && lk.title, rows: lk && lk.rows.length, more: s.more, tile: s.tile });
    if (s.more.length) await GM.page.click('[data-ftm-more="link"]');
    await GM.page.waitForFunction(() => !document.querySelector('[data-ftm-more]'), null, { timeout: 15000 }).catch(() => {});
    await sleep(600);
    s = await read(GM);
    lk = box(s, /^FTM · 連携状況/);
    const keys = lk ? lk.rows.map(r => r.key) : [];
    ok('押すと残りの 10 件が出る：連携状況 (210)・210 行（重なり・抜けなし）・ボタンは消える', !!lk && lk.title === 'FTM · 連携状況 (210)' && keys.length === 210 && new Set(keys).size === 210 && s.more.length === 0,
      { title: lk && lk.title, rows: keys.length, unique: new Set(keys).size });
  } else {
    ok('前の SQL：500 行に入るので全部出る（続きのボタンは出ない・数は行と同じ）', !!lk && new RegExp('\\(' + lk.rows.length + '\\)$').test(lk.title) && lk.rows.length === 210 && s.more.length === 0,
      { title: lk && lk.title, rows: lk && lk.rows.length });
  }
}

ok('pageerror 0（4 つの端末）', all.every(D => D.errors.length === 0), all.map(D => D.errors));
const pass = results.filter(r => r.ok).length;
console.log(`\n${pass}/${results.length}`);
if (OUT) fs.writeFileSync(OUT, JSON.stringify({ at: new Date().toISOString(), before: BEFORE, mixed: MIXED, pass, total: results.length, results }, null, 2));
await browser.close(); W.close();
process.exit(pass === results.length ? 0 : 1);
