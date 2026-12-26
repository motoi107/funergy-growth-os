// v1256（Moto さん 12/5「会議 ＞ KPI推移 ＞ Googleレビュー」の実績に口コミの点数が出ない）：
//   ・Google の実績は k2GoogleAct 1 か所（KPI設定の行・会議の達成状況カード・KPI推移の表で同じ値と出所）
//   ・その月に投稿された口コミの平均★（Business Profile の自動）が先。今の総合評価はどの月にも写さない
//   ・値が無い月：Business Profile に結んでいない店は「未接続」、結んでいるのに記録が無い月は「—」（どちらも 0・未達にしない）
//   ・結んでいるかと理由は関数 google-reviews の status（本物の handler と本物の SQL＝PGlite で確かめる）
// 合成データだけ・本番にはつながない。画面の通しは tests/e2e-gkpi/meeting-google-v1256.mjs（Chromium）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { createHandler } from '../supabase/functions/google-reviews/handler.mjs';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
function fnSrc(name) {
  const i = html.indexOf('function ' + name + '(');
  assert.ok(i >= 0, name);
  let d = 0, k = html.indexOf('{', i);
  for (; k < html.length; k++) { if (html[k] === '{') d++; else if (html[k] === '}') { d--; if (!d) break; } }
  return html.slice(i, k + 1);
}
function line(prefix, end = '\n') { const i = html.indexOf(prefix); assert.ok(i >= 0, prefix); return html.slice(i, html.indexOf(end, i) + end.length); }

/* ---------------------------------------------------------------- A：k2GoogleAct と年間の表（VM） */
const ON = ['sales', 'reviewScore'];
function load({ gm = {}, man = {}, edits = {}, seed = {}, linked = {}, why = {}, overall = {}, on = ON, now = '2026-12-05' } = {}) {
  const ctx = {
    console, JSON, Math, Object, Array, String, Number, RegExp, Date,
    t: ja => ja, escapeHtml: s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    fmtK: v => '$' + Math.round(v), ls: (k, d) => d, guestCountType: () => 'guest', qbCanEdit: () => true,
    getKgiEdits: () => JSON.parse(JSON.stringify(edits)),
    keyKpiStats: (stores, days) => ({ sales: 100000, budget: 120000, guests: 4000, ppa: 25, opDays: 30 }),
    daysOfYm: ym => [{ date: ym + '-01' }], bizNow: () => new Date(now + 'T12:00:00'), _plPrevYear: () => null,
    k2ExplicitTarget: (sid, ym, key) => (key === 'reviewScore' && ym >= '2026-11' ? 4.4 : null),
    grMonthOf: (sid, ym) => (gm[sid] && Object.prototype.hasOwnProperty.call(gm[sid], ym) ? gm[sid][ym] : null),
    grOverallOf: sid => overall[sid] || null,
    grLinkedOf: sid => (Object.prototype.hasOwnProperty.call(linked, sid) ? linked[sid] : null),
    grWhyNone: (sid, ym) => why[sid] || '',
    getKpiManual: (sid, per) => (man[sid] && man[sid][per]) || {}, k2Period: ym => { const p = ym.split('-'); return p[0] + '.' + parseInt(p[1], 10); },
    _k2Num: v => (v === '' || v == null || !isFinite(Number(v))) ? null : Number(v),
    curYm: () => now.slice(0, 7), k2On: (sid, ym, key) => on.includes(key), k2GuestLabel: () => '客数', curLang: 'ja', k2Hpd: v => String(v),
    storeDrinkSales: () => ({ hasCfg: false, total: 0, drink: 0 }), k2HoursDaysM: () => ({ openDays: 0, avg: null }),
  };
  vm.createContext(ctx);
  vm.runInContext([line('var MEET_KPI_DEF', '\n];'), line('var MEETING_KGI_SEED_UNTIL'), line('var K2_DEFS = [', '\n];'), line('var MEET_K2 = {', '};\n'), line('var MEET_K2R = '), line('var MEET_ZERO_OK = {', '};\n'),
    fnSrc('_meetHasAct'), fnSrc('k2Def'), fnSrc('k2Label'), fnSrc('k2YmLabel'), 'var MEETING_KGI_SEED = ' + JSON.stringify(seed) + ';',
    ...['_ymToOffset', '_meetKpiDef', 'getMeetThreshold', '_meetPtGap', '_meetStatus', '_meetStatColor', '_meetStatTint', '_meetDiffStr',
      '_meetIsConfirmed', '_meetPlProv', '_meetConfirmSrc', '_meetConfirmBadge', '_meetPlKpi', '_meetConfirmState', '_meetApplyPl', 'k2GoogleAct', '_meetYearMatrix'].map(fnSrc)].join('\n'), ctx);
  return ctx;
}
/* 年間の表の Google の実績の行：月ごとに { text, g（data-meet-g）, title, edit（✎）, click（手入力を開けるか） } */
function gCells(c, sid, sel = '2026-12') {
  const h = c._meetYearMatrix({ id: sid, name: sid }, 2026, sel);
  const rows = [...h.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(m => m[1]);
  const i = rows.findIndex(r => /Googleレビュー/.test(r) && /目標/.test(r));
  if (i < 0) return null;
  return [...rows[i + 1].matchAll(/<td([^>]*)>([\s\S]*?)<\/td>/g)].slice(0).map(m => ({
    text: m[2].replace(/<sup[^>]*>[\s\S]*?<\/sup>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().split(' ')[0],
    g: (/data-meet-g="([^"]*)"/.exec(m[1]) || [])[1] || '', title: (/title="([^"]*)"/.exec(m[1]) || [])[1] || '',
    edit: /✎/.test(m[2]), click: /openMeetKgiEdit/.test(m[2]), off: /data-off="1"/.test(m[1]), auto: /data-meet-auto="1"/.test(m[2]) }));
}

test('v1256：版（ページと SW が同じ・1256 以上）', () => {
  const v = Number((/const APP_VERSION = '(\d+)';/.exec(html) || [])[1]), w = Number((/const SW_BUILD = '(\d+)';/.exec(sw) || [])[1]);
  assert.ok(v >= 1256, String(v)); assert.equal(v, w);
});

test('v1256：k2GoogleAct の順（7 月から：自動 → KPI設定の手入力 → 会議の表の手入力。自動で取れた月に 0 件なら「—」）', () => {
  const c = load({
    gm: { S1: { '2026-11': { avg: 4.62, cnt: 13 }, '2026-12': { avg: null, cnt: 0 } } },
    man: { S1: { '2026.11': { gAvg: 3.9 }, '2026.12': { gAvg: 4.0 }, '2026.10': { gAvg: 4.2 } }, S2: { '2026.10': { gAvg: 4.5 } } },
    edits: { S1: { google: { a9: 4.1, a10: 4.3, a11: 4.1, a12: 4.1 } }, S2: { google: { a10: 4.9, a9: 4.7 } } },
    overall: { S1: { rating: 4.1, total: 820 } }, linked: { S1: true, S2: false, S3: true }, why: { S3: 'Business Profile に結んでいますが…（reviews_403）' },
  });
  const a = (s, ym) => { const r = c.k2GoogleAct(s, ym); return [r.v, r.src, r.state]; };
  assert.deepEqual(a('S1', '2026-11'), [4.62, 'auto', 'ok'], '自動が手入力（3.9）・会議の手入力（4.1）より先');
  assert.deepEqual(a('S1', '2026-12'), [null, 'auto', 'none'], '自動で取れている月に口コミ 0 件：手入力（4.0）・会議の 4.1・総合評価 4.1 に落とさない');
  assert.match(c.k2GoogleAct('S1', '2026-12').note, /この月の口コミはまだありません/);
  assert.deepEqual(a('S1', '2026-10'), [4.2, 'manual', 'ok'], '自動の無い月は KPI設定の手入力');
  assert.deepEqual(a('S1', '2026-09'), [4.1, 'edit', 'ok'], 'KPI設定の手入力も無い月は会議の表の手入力');
  assert.deepEqual(a('S2', '2026-10'), [4.5, 'manual', 'ok'], '未接続の店でも手入力があれば出す');
  assert.deepEqual(a('S2', '2026-09'), [4.7, 'edit', 'ok']);
  assert.deepEqual(a('S2', '2026-08'), [null, '', 'unlinked'], '値が無く Business Profile に結んでいない＝未接続');
  assert.deepEqual(a('S3', '2026-08'), [null, '', 'none'], '結んでいるのに記録が無い＝「—」');
  assert.match(c.k2GoogleAct('S3', '2026-08').note, /reviews_403/, '理由はメモに');
  assert.deepEqual(a('S9', '2026-08'), [null, '', 'none'], '結んでいるか分からない（status をまだ読めていない）ときは「未接続」と言い切らない');
  // 今の総合評価（4.1）はメモだけ。値にはしない
  assert.match(c.k2GoogleAct('S1', '2026-11').note, /今の総合評価 ★4\.1（月の実績には入れない）/);
  for (const ym of ['2026-07', '2026-08']) assert.notEqual(c.k2GoogleAct('S1', ym).v, 4.1, ym + '：総合評価を写さない');
});

test('v1256：6 月までは今までどおり（会議の表の手入力 → Excel の会議記録 → 自動・手入力）', () => {
  const c = load({ seed: { S1: { google: { t: Array(12).fill(4.4), a: [4.1, 4.2, null, null, null, 4.6, null, null, null, null, null, null] } } },
    edits: { S1: { google: { a2: 4.9 } } }, man: { S1: { '2026.3': { gAvg: 4.3 } } }, linked: { S1: false } });
  const v = ym => c.k2GoogleAct('S1', ym);
  assert.deepEqual([v('2026-01').v, v('2026-01').src], [4.1, 'seed']);
  assert.deepEqual([v('2026-02').v, v('2026-02').src], [4.9, 'edit'], '手入力が Excel より先（今の表と同じ）');
  assert.deepEqual([v('2026-03').v, v('2026-03').src], [4.3, 'manual']);
  assert.deepEqual([v('2026-04').v, v('2026-04').state], [null, 'unlinked']);
  assert.deepEqual([v('2026-06').v, v('2026-06').src], [4.6, 'seed']);
});

test('v1256：年間の表の Google の行＝k2GoogleAct（値・「未接続」・「—」・✎ は会議の手入力のときだけ・自動のマスは手入力を開かない）', () => {
  const c = load({
    gm: { S1: { '2026-11': { avg: 4.62, cnt: 13 }, '2026-12': { avg: 4.5, cnt: 4 } } },
    edits: { S1: { google: { a10: 4.3, a11: 4.1 } } }, overall: { S1: { rating: 4.1 } }, linked: { S1: true, S2: false }, why: { S1: 'Google の記録は 2026-11 から（それより前の月は手入力）' },
  });
  const r = gCells(c, 'S1');
  assert.ok(r, 'Google の行がある');
  const m = k => r[k];   // r[0] は「実績」の見出し、r[1]〜r[12] が 1〜12 月
  assert.equal(m(0).text, '実績');
  assert.deepEqual([m(11).text, m(11).g, m(11).edit, m(11).click], ['4.6', 'auto', false, false], '11 月：自動 4.62（会議の手入力 4.1 ではない）・小数 1 桁・押しても手入力を開かない');
  assert.match(m(11).title, /Google（自動）この月 13 件の平均/);
  assert.deepEqual([m(12).text, m(12).g], ['4.5', 'auto'], '12 月：自動 4.5（今の総合評価 4.1 ではない）');
  assert.deepEqual([m(10).text, m(10).g, m(10).edit, m(10).click], ['4.3', 'edit', true, true], '10 月：自動の前の月は会議の手入力（✎・押すと直せる）');
  for (const k of [7, 8, 9]) { assert.equal(m(k).text, '—', k + ' 月'); assert.equal(m(k).g, 'none'); assert.match(m(k).title, /2026-11 から/); }
  const r2 = gCells(c, 'S2');
  for (const k of [7, 8, 9, 10, 11, 12]) assert.deepEqual([r2[k].text, r2[k].g], ['未接続', 'unlinked'], 'S2 ' + k + ' 月');
  assert.match(r2[12].title, /Business Profile の店に結んでいません/);
  // 未接続・記録なしは 0 や未達の色にしない
  const h = c._meetYearMatrix({ id: 'S2', name: 'S2' }, 2026, '2026-12');
  const actRow = h.slice(h.lastIndexOf('<tr>'), h.lastIndexOf('</tr>'));
  assert.match(actRow, /実績/);
  assert.doesNotMatch(actRow, /0\.0|var\(--red\)|var\(--yellow\)/, '実績の行に 0 も赤・黄も無い');
});

test('v1256（Moto さん 12/5 の答え 4）：手入力は残すが、自動の月は「自動」と出して自動を優先（手入力の値は理由の文に）', () => {
  const c = load({
    gm: { S1: { '2026-11': { avg: 4.62, cnt: 13 }, '2026-12': { avg: null, cnt: 0 } } },
    edits: { S1: { google: { a7: 4.1, a10: 4.3, a11: 4.1, a12: 4.1 } } }, man: { S1: { '2026.11': { gAvg: 3.9 } } }, linked: { S1: true },
  });
  const nov = c.k2GoogleAct('S1', '2026-11');
  assert.deepEqual([nov.v, nov.src], [4.62, 'auto'], '11 月：自動を優先');
  assert.deepEqual(JSON.parse(JSON.stringify(nov.kept)), { edit: 4.1, manual: 3.9 }, '手入力は消さない（どちらも残っている）');
  assert.match(nov.note, /KPI設定の手入力 ★3\.9・会議の表の手入力 ★4\.1 は残しています（自動を優先）/);
  const dec = c.k2GoogleAct('S1', '2026-12');
  assert.deepEqual([dec.v, dec.src, dec.state], [null, 'auto', 'none'], '12 月：自動で 0 件なら「—」（手入力 4.1 にしない）');
  assert.match(dec.note, /会議の表の手入力 ★4\.1 は残しています（自動を優先）/);
  assert.equal(c.k2GoogleAct('S1', '2026-10').kept, undefined, '自動の無い月は手入力がそのまま値');
  const r = gCells(c, 'S1');
  assert.deepEqual([r[11].text, r[11].auto, r[11].edit, r[11].click], ['4.6', true, false, false], '11 月のマス：「自動」の印・✎ なし・手入力を開かない');
  assert.deepEqual([r[12].text, r[12].auto, r[12].click], ['—', true, false], '12 月（0 件）：「—」に「自動」の印・手入力を開かない');
  assert.deepEqual([r[10].text, r[10].auto, r[10].edit], ['4.3', false, true], '10 月：手入力（✎）・「自動」は付けない');
  assert.deepEqual([r[7].text, r[7].auto, r[7].edit], ['4.1', false, true]);
  // 英語の画面は auto
  c.t = (ja, en) => en;
  const h = c._meetYearMatrix({ id: 'S1', name: 'S1' }, 2026, '2026-12');
  assert.match(h, /data-meet-auto="1"[^>]*>auto</);
});

test('v1256：KPI設定で使わない店・月は今までどおり（行を出さない／「対象外」）', () => {
  const c = load({ on: ['sales'], gm: { S1: { '2026-12': { avg: 4.5, cnt: 4 } } }, linked: { S1: true } });
  assert.equal(gCells(c, 'S1'), null, 'OFF の店は行が無い');
});

test('v1256：KPI設定の行（会議のカードの元）と年間の表は同じ k2GoogleAct・カードは「未接続」と出所を出す', () => {
  const raw = fnSrc('_k2ActualsRaw');
  assert.match(raw, /var _ga=k2GoogleAct\(sid, ym\); r\.act=_ga\.v; r\.actNote=_ga\.note; r\.gsrc=_ga\.src; r\.gstate=_ga\.state;/);
  assert.doesNotMatch(raw, /man\.gAvg/, 'KPI設定の行が自分で手入力を読まない（k2GoogleAct だけ）');
  assert.match(raw, /r\.st=\(r\.gstate==='unlinked'\) \? t\('未接続','Not connected'\)/);
  const card = fnSrc('_meetStoreCard');
  assert.match(card, /else if\(it\.key==='google'\)\{ ex=\(it\.row && it\.row\.actNote\) \? escapeHtml\(it\.row\.actNote\) : ''; \}/);
  assert.match(card, /actText:\(\(it\.key==='google' && it\.act==null && it\.row && it\.row\.gstate==='unlinked'\) \? t\('未接続','Not connected'\) : null\)/);
  assert.match(fnSrc('_meetKpiTile'), /\(_meetHasAct\(key, act\)\?fmtV\(act\):\(opts\.actText\?escapeHtml\(opts\.actText\):'—'\)\)/);
  const ym = fnSrc('_meetYearMatrix');
  assert.match(ym, /if\(kk==='google' && ta==='a'\) return gAct\(ym, off\)\.v;/);
  assert.match(ym, /kk==='google'\)\{ try\{ return k2GoogleAct\(sid, ym\)\.v; \}/);
  // 会議の店のまとめ（全店）も同じ行（_meetCfgRows＝k2Actuals）から
  assert.match(fnSrc('_meetStoreSummary'), /_meetCfgRows\(store\.id, ym, periodK\)/);
});

/* ---------------------------------------------------------------- B：結んでいるか・理由（本物の handler と SQL） */
const { PGlite } = await import(process.env.BOT_PGLITE_MODULE || './runtime/node_modules/@electric-sql/pglite/dist/index.js');
const B0 = '/* ==== FUNERGY_GR（v1157）', E0 = '/* ==== FUNERGY_GR end ==== */';
const MOD = html.slice(html.indexOf(B0), html.indexOf(E0) + E0.length);
const SQLS = ['20261122090000_google_reviews.sql', '20261215090000_google_places_caps.sql', '20261215100000_google_places_scope.sql']
  .map(f => fs.readFileSync(new URL('../supabase/migrations/' + f, import.meta.url), 'utf8'));
const PEOPLE = { E2: ['gm', 'Gabe GM', [], []], E5: ['am', 'Ami Area', [], ['S1', 'S2']] };
const ACC = 'accounts/111';
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function server({ connect = true, status = 'ok', error = null, lastOk = true } = {}) {
  const pg = new PGlite();
  await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on functions to anon, authenticated;`);
  for (const s of SQLS) await pg.exec(s);
  if (connect) await pg.query(`update public.gr_bp set refresh_token = 'rt-secret', account = 'owner@example.test', status = $1, error = $2, connected_at = now(), last_ok_at = $3 where id = 1`,
    [status, error, lastOk ? '2026-12-05T14:30:00Z' : null]);
  // S1：結んで取り終えた（11 月から）・S2：結んだがまだ一度も取り終えていない・S3：結んでいない
  await pg.query(`insert into public.gr_bp_loc (store_id, account, location, title, synced_at, from_ym) values ('S1', $1, 'locations/901', 'One', now(), '2026-11'), ('S2', $1, 'locations/902', 'Two', null, null)`, [ACC]);
  await pg.query(`insert into public.gr_reviews (name, store_id, rating, created, updated, ym) values ($1, 'S1', 5, '2026-11-12T20:00:00Z', '2026-11-12T20:00:00Z', '2026-11'), ($2, 'S1', 4, '2026-11-13T20:00:00Z', '2026-11-13T20:00:00Z', '2026-11')`,
    [ACC + '/locations/901/reviews/a1', ACC + '/locations/901/reviews/a2']);
  await pg.exec('set role service_role');
  const db = { async rpc(name, p) { const r = await pg.query(`select public.${name}($1::jsonb) as v`, [JSON.stringify(p ?? {})]); return r.rows[0].v; } };
  const handler = createHandler({ env: k => ({ SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'service', SUPABASE_ANON_KEY: 'anon', GBP_OAUTH_CLIENT_ID: 'cid', GBP_OAUTH_CLIENT_SECRET: 'cs' })[k],
    db, fetch: async () => new Response('{}', { status: 404 }), now: () => Date.parse('2026-12-05T20:00:00Z'),
    whoami: async tok => { const m = /^pin-(E\d+)$/.exec(tok); const p = m && PEOPLE[m[1]]; return p ? { emp: m[1], role: p[0], name: p[1], stores: p[2], am_stores: p[3] } : null; } });
  return { pg, handler };
}
async function app(srv, emp, role) {
  const pages = [], calls = []; let pending = 0;
  const ctx = {
    console, Promise, Date, Math, JSON, Object, Array, String, Number, Error, RegExp, Map, Set, URL, URLSearchParams, AbortController,
    setTimeout, clearTimeout, setInterval: () => 1, clearInterval: () => {}, crypto: webcrypto,
    SUPABASE_URL: 'https://db.test', SUPABASE_ANON: 'anon-key', _hwSession: 'pin-' + emp, curStoreLogin: false, curRole: role, curPage: 'meeting',
    location: { href: 'https://funergy-plus.com/' }, history: { replaceState() {} }, t: ja => ja, showToast() {},
    renderPage: p => pages.push('render:' + p), FUNERGY_UX: { noteDataChange: () => pages.push('note'), bgRefresh: () => pages.push('bg') },
    getStoresAll: () => [{ id: 'S1', name: 'One' }, { id: 'S2', name: 'Two' }, { id: 'S3', name: 'Three' }],
    getKpiManual: () => ({}), k2Period: ym => ym, _k2Num: v => (v == null ? null : Number(v)),
    fetch: async (url, init) => { pending++; try { calls.push(JSON.parse(init.body).action); return await srv.handler(new Request(url, init)); } finally { pending--; } },
  };
  const D = { getElementById: () => null, querySelectorAll: () => [], addEventListener() {}, createElement: () => ({ style: {}, setAttribute() {} }), head: { appendChild() {} } };
  ctx.window = ctx; ctx.document = D;
  vm.createContext(ctx); vm.runInContext(MOD, ctx);
  const idle = async () => { for (let q = 0; q < 3;) { await sleep(8); q = pending ? 0 : q + 1; } };
  return { ctx, pages, calls, idle };
}

test('v1256：結んでいるかは status から（GM は全店・結んでいない店は false）。読めるまでは null（「未接続」と言い切らない）。変わったときだけ描き直す', async () => {
  const s = await server();
  const a = await app(s, 'E2', 'gm');
  assert.equal(a.ctx.grLinkedOf('S1'), null, 'まだ読んでいない');
  await a.idle();
  assert.deepEqual(['S1', 'S2', 'S3'].map(x => a.ctx.grLinkedOf(x)), [true, true, false]);
  assert.equal(a.calls.filter(x => x === 'status').length, 1, 'status は 1 回（60 秒は読み直さない）');
  assert.equal(a.pages.filter(x => x === 'bg').length, 1, '結び方が分かったので 1 回だけ描き直す');
  a.ctx.grLinkedOf('S1'); a.ctx.grLinkedOf('S2'); await a.idle();
  assert.equal(a.calls.filter(x => x === 'status').length, 1, '描き直しで読み直さない（繰り返さない）');
  // 会議・KPI設定のほかのページでは読まない
  const b = await app(s, 'E2', 'gm'); b.ctx.curPage = 'dashboard'; b.ctx.grLinkedOf('S1'); await b.idle();
  assert.equal(b.calls.filter(x => x === 'status').length, 0);
});

test('v1256：AM は担当の店だけ返るので、返らない店は null（未接続にしない）', async () => {
  const s = await server();
  const a = await app(s, 'E5', 'am');
  a.ctx.grLinkedOf('S1'); await a.idle();
  assert.deepEqual(['S1', 'S2', 'S3'].map(x => a.ctx.grLinkedOf(x)), [true, true, null]);
});

test('v1256：理由：審査・有効化待ち（reviews_403）・まだ取り終えていない・記録の始まりより前の月。Business Profile をつないでいなければ全店 false', async () => {
  const s = await server({ status: 'pending', error: 'reviews_403', lastOk: false });
  const a = await app(s, 'E2', 'gm');
  a.ctx.grLinkedOf('S1'); await a.idle();
  const w2 = a.ctx.grWhyNone('S2', '2026-12');
  assert.match(w2, /Google が口コミの読み取りを断っています/); assert.match(w2, /reviews_403/); assert.match(w2, /最後に取れた日：なし/);
  assert.match(a.ctx.grWhyNone('S1', '2026-10'), /Google の記録は 2026-11 から/);
  assert.equal(a.ctx.grWhyNone('S1', '2026-12'), '', '取れている月は理由なし');
  assert.equal(a.ctx.grWhyNone('S3', '2026-12'), '', '結んでいない店は理由でなく「未接続」');
  const s0 = await server({ connect: false });
  const b = await app(s0, 'E2', 'gm'); b.ctx.grLinkedOf('S1'); await b.idle();
  assert.deepEqual(['S1', 'S2', 'S3'].map(x => b.ctx.grLinkedOf(x)), [false, false, false], 'つないでいない＝どの店も未接続');
});

test('v1256：自動の月の値は保存された口コミの平均（今の総合評価ではない）・取れなかった日のあとも前に取れた値が残る', async () => {
  const s = await server({ status: 'pending', error: 'reviews_403' });
  const a = await app(s, 'E2', 'gm');
  a.ctx.grAuto('S1'); await a.idle();
  assert.deepEqual(JSON.parse(JSON.stringify(a.ctx.grMonthOf('S1', '2026-11'))), { avg: 4.5, cnt: 2 }, '(5+4)/2・取れない状態（pending）でも保存した値');
  assert.deepEqual(JSON.parse(JSON.stringify(a.ctx.grMonthOf('S1', '2026-12'))), { avg: null, cnt: 0 }, '12 月はまだ 0 件＝「—」');
  assert.equal(a.ctx.grMonthOf('S1', '2026-10'), null, '記録の始まりの前の月は自動ではない');
  assert.equal(a.ctx.grMonthOf('S2', '2026-11'), null, 'まだ取り終えていない店は自動ではない');
});
