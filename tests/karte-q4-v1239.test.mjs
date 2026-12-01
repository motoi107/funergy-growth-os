// 成長カルテ × 2026 Q4（v1239）：評価の参照元を期間ごとに切り替える。合成データだけ（本番につながない）。
//   node --test tests/karte-q4-v1239.test.mjs
// 見ること：
//   1. 印（版・Prep を対象者から外す道・S の ① の決まり・カルテの 2026 Q4 のカード）
//   2. FUNERGY_CS4 を vm で：今期の評価表と確定版の照合（食い違い・制度の版・G1・Prep）／区分（periodClass）／2026 Q3 は今までどおり
//   3. kevCareer4：S Chef・S Office は S の区分 × 等級の決まりだけ（G の係数を使わない・無ければ要設定）／G の人は今までどおり
//   4. 仮の値で「要設定」は解消しない（kevAdoptCfgMiss）
//   5. 基準点の境目（丸める前の分数）・カルテのカード（正式と入力中を分ける・本人に見せる表示は共有した内容だけ）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
const tick = () => new Promise((r) => setImmediate(r));
async function settle(n = 8) { for (let i = 0; i < n; i++) await tick(); }
function between(a, b) {
  const i = src.indexOf(a), j = src.indexOf(b, i + a.length);
  assert.ok(i >= 0 && j > i, a);
  return src.slice(i + a.length, j);
}
const CSQ4 = between('/* ==== FUNERGY_CSQ4 gen begin ==== */', '/* ==== FUNERGY_CSQ4 gen end ==== */');
const CS4 = between('/* ==== FUNERGY_CS4 begin ==== */', '/* ==== FUNERGY_CS4 end ==== */');
function fnSrc(name) {
  const i = src.indexOf('\nfunction ' + name + '(');
  assert.ok(i >= 0, name);
  const j = src.indexOf('\n}', i + 1);
  return src.slice(i + 1, j + 2);
}
function lineOf(start) {
  const i = src.indexOf('\n' + start);
  assert.ok(i >= 0, start);
  return src.slice(i + 1, src.indexOf('\n', i + 1));
}
const same = (a, b, m) => assert.deepEqual(JSON.parse(JSON.stringify(a)), b, m);

/* ---------------------------------------------------------------- 1. 印 */
test('version 1239 or later (page and service worker the same); the Q4 paths are in place', () => {
  const av = (src.match(/\nconst APP_VERSION = '(\d+)';/) || [])[1], sb = (sw.match(/\nconst SW_BUILD = '(\d+)';/) || [])[1];
  assert.ok(av && Number(av) >= 1239, 'APP_VERSION ' + av);
  assert.equal(sb, av);
  // Prep は 2026 Q4 の対象者から外す（例外にもできない）
  const el = fnSrc('bonusElig');
  assert.ok(el.split('\n').slice(0, 8).join('\n').includes('if(bonusCs4Prep(e, ctx.qr.q)) return {ok:false, out:{k:\'prep\''), 'Prep check comes before the grade check');
  assert.ok(fnSrc('bonusInclSet').includes('bonusCs4Prep(e, qr.q)'));
  assert.ok(fnSrc('kbExcCardHtml').includes("x.st.out.k==='prep'"));
  // 対象者の一覧（原資・確定版・記録はここから）
  assert.ok(fnSrc('karteEligibleEmps').includes('bonusElig(e, cfg, _ctx)'));
  assert.ok(fnSrc('kevTotals').includes('rows=karteEligibleEmps().map('));
  // S の ① の決まり
  // v1244（UI案106）：S の ① は区間の S の行（設定 › 賞与 ②）と区間の S の等級の基準点（tests/bonus-s-v1244.test.mjs）
  assert.ok(fnSrc('kevCareer4').includes('var SS=kevSScope(scope)'));
  // 2026 Q3 までの ① は今までどおり（kevCareer3 の先頭で Q4 だけ kevCareer4 へ）
  assert.ok(fnSrc('kevCareer3').split('\n')[1].includes('window.FUNERGY_CS4.bonusQ(kv && kv.q)) return kevCareer4('));
  // カルテ：2026 Q4 のカードと前の制度の札（2026 Q3 までは出さない）
  const det = fnSrc('renderKarteDetailPage');
  assert.ok(det.includes('_q4=kdCs4Q(cfg)') && det.includes('if(_q4) h+=kdCs4CardHtml(e, _q4, false);'));
  assert.ok(fnSrc('renderKarteSelfView').includes('if(_q4s) h+=kdCs4CardHtml(e, _q4s, true);'));
  // Q3 の ① の評価の選び方（kevCsTotal）はこの版で変えていない（評価日がその四半期の初日以降）
  assert.ok(fnSrc('kevCsTotal').includes("if(!out.date || out.date<qs) out.missing='old';"));
});

/* ---------------------------------------------------------------- 2. FUNERGY_CS4 を vm で */
function app(opts = {}) {
  const calls = [];
  const c = {
    curUserName: opts.user || 'Gina Manager', curRole: opts.role || 'gm', curRealRole: opts.role || 'gm', curStoreLogin: null, curPage: 'growth_karte',
    _ssGen: 1, _today: opts.today || '2026-11-29', _secureMode: true,
    console, Intl, Date, JSON, Math, Promise, Object, Array, String, Number, BigInt, RegExp, Error, isFinite,
  };
  c.window = c;
  c.bizToday = () => c._today;
  c.t = (ja) => ja;
  c.showToast = () => {};
  c.confirm = () => true;
  c.askInput = async () => null;
  c.setTimeout = () => 0; c.clearTimeout = () => {};
  c.matchMedia = () => ({ matches: false });
  c.addEventListener = () => {};
  c.document = { getElementById: () => null, addEventListener: () => {}, activeElement: null, visibilityState: 'visible' };
  c.renderPage = () => {};
  c.karteRerender = () => { c._rer = (c._rer || 0) + 1; };
  c.ssCall = async (p) => { calls.push(p); return c._reply ? c._reply(p) : { legacy: true }; };
  c.go = () => {}; c.setLssView = () => {}; c.doLogout = () => {};
  c.ocsStartEdit = () => {}; c.ocsSaveEdit = () => Promise.resolve(); c.ocsConfirm = () => Promise.resolve(); c.ocsPeriodNow = () => '2026-Q4';
  vm.createContext(c);
  vm.runInContext(CSQ4, c, { filename: 'csq4.js' });
  vm.runInContext(CS4, c, { filename: 'cs4.js' });
  c._calls = calls;
  return c;
}
const VER = 'CAREER_2026_Q4_V1';
const A = (system, grade, type) => ({ system, grade: grade || null, type: type || null, ver: 1, at: '2026-11-01T00:00:00Z', by_name: 'Gina Manager' });
function pubB(system, grade, type, x) {
  return Object.assign({ id: 50, rev: 1, status: 'published', ver: 1, system, grade, type, shared: true, at: '2026-11-21T00:00:00Z', by_name: 'Gina Manager', confirmed_at: '2026-11-21T00:00:00Z',
    state: 'complete', confirmable: true, counts: null, total: '78.0', exact: '78/1', base: 75, provisional: false, baseMet: true }, x || {});
}
function row(emp, name, assign, published, open) {
  return { emp, name, store: 'S1', title: '', role: 'crew', grade: 3, out: false, suggest: null, assign: assign || null, open: open || null, published: published || null, reqs: 0, can: {} };
}
function meJ(over) { return Object.assign({ period: '2026-Q4', version: VER, state: 'none', assign: null, published: null, open: null, past: [], reqs: [], hist: [] }, over || {}); }

test('bonus ①: the confirmed evaluation must match the period\'s assessment form (class, grade, type); Prep and G1 are not used', async () => {
  const c = app();
  const rows = [
    row('E1', 'Gee Three', A('G', 'G3', 'Kitchen'), pubB('G', 'G3', 'Kitchen')),
    row('E2', 'Pat Prep', A('PREP'), null),
    row('E3', 'Mix Up', A('G', 'G3', 'Kitchen'), pubB('S_CHEF', 'S2', null, { base: 70 })),
    row('E4', 'One Gee', A('G', 'G1', 'Hall'), pubB('G', 'G1', 'Hall', { base: 55 })),
    row('E5', 'Chef Two', A('S_CHEF', 'S2'), pubB('S_CHEF', 'S2', null, { exact: '214/3', total: '71.3', base: 70 })),
    row('E6', 'Re Eval', A('G', 'G3', 'Kitchen'), pubB('G', 'G3', 'Kitchen'), { id: 60, rev: 2, status: 'draft', system: 'G', grade: 'G3', type: 'Kitchen', total: '81.0', base: 75, state: 'in_progress' }),
    row('E7', 'Moved Up', A('G', 'G4', '店長'), pubB('G', 'G3', 'Kitchen')),
    row('E8', 'No Form', null, null),
  ];
  c._reply = (p) => (p.action === 'cs4_me' ? { ok: true, j: meJ() } : (p.action === 'cs4_roster' ? { ok: true, j: { period: '2026-Q4', rows } } : { status: 400 }));
  const F = c.FUNERGY_CS4;
  F.on();
  await settle();
  F.bonusRow({ id: 'E1', name: 'Gee Three' }, '2026-Q4');
  await settle();
  const r1 = F.bonusRow({ id: 'E1', name: 'Gee Three' }, '2026-Q4');
  assert.equal(r1.ok, true); assert.equal(r1.system, 'G'); assert.equal(r1.grade, 'G3'); assert.equal(r1.exact, '78/1');
  same(F.bonusRow({ id: 'E2', name: 'Pat Prep' }, '2026-Q4'), { code: 'prep' });
  same(F.bonusRow({ id: 'E3', name: 'Mix Up' }, '2026-Q4'), { code: 'mismatch', asg: { system: 'G', grade: 'G3', type: 'Kitchen' }, pub: { system: 'S_CHEF', grade: 'S2', type: null, rev: 1 } });
  same(F.bonusRow({ id: 'E4', name: 'One Gee' }, '2026-Q4'), { code: 'g1', pub: { system: 'G', grade: 'G1', type: 'Hall', rev: 1 } });
  const r5 = F.bonusRow({ id: 'E5', name: 'Chef Two' }, '2026-Q4');
  assert.equal(r5.ok, true); assert.equal(r5.system, 'S_CHEF'); assert.equal(r5.grade, 'S2'); assert.equal(r5.base, 70); assert.equal(r5.exact, '214/3');
  const r6 = F.bonusRow({ id: 'E6', name: 'Re Eval' }, '2026-Q4');
  assert.equal(r6.ok, true); assert.equal(r6.exact, '78/1', 'the published version, not the draft');
  same(r6.open, { status: 'draft', rev: 2, system: 'G', grade: 'G3', type: 'Kitchen', total: '81.0', base: 75, state: 'in_progress', score: null });
  assert.equal(F.bonusRow({ id: 'E7', name: 'Moved Up' }, '2026-Q4').code, 'mismatch', 'assessment form changed after the confirmation');
  same(F.bonusRow({ id: 'E8', name: 'No Form' }, '2026-Q4'), { code: 'none' });
  // 区分（Prep を対象者から外す）
  assert.equal(F.periodClass({ id: 'E2', name: 'Pat Prep' }, '2026-Q4'), 'prep');
  assert.equal(F.periodClass({ id: 'E1', name: 'Gee Three' }, '2026-Q4'), 'other');
  assert.equal(F.periodClass({ id: 'E5', name: 'Chef Two' }, '2026-Q4'), 'other');
  assert.equal(F.periodClass({ id: 'E8', name: 'No Form' }, '2026-Q4'), 'none');
  assert.equal(F.periodClass({ id: 'E9', name: 'Who' }, '2026-Q4'), 'hidden');
  // 2026 Q3 は今までどおり（新しい評価を見ない）
  assert.equal(F.periodClass({ id: 'E2', name: 'Pat Prep' }, '2026-Q3'), 'off');
  same(F.bonusRow({ id: 'E1', name: 'Gee Three' }, '2026-Q3'), { code: 'off' });
  assert.equal(F.karteQ('2026-Q3'), false);
  assert.equal(F.karteQ('2026-Q4'), true);
  assert.equal(F.karteQ('2027-Q1'), false);
  // 読んだのは cs4_me と cs4_roster だけ（何も書かない）
  assert.deepEqual([...new Set(c._calls.map((x) => x.action))].sort(), ['cs4_me', 'cs4_roster']);
});

test('periodClass before the roster is read is unknown (Prep is not decided by the current title)', async () => {
  const c = app();
  let release;
  const gate = new Promise((r) => { release = r; });
  c._reply = async (p) => {
    if (p.action === 'cs4_me') return { ok: true, j: meJ() };
    if (p.action === 'cs4_roster') { await gate; return { ok: true, j: { rows: [row('E2', 'Pat Prep', A('PREP'), null)] } }; }
    return { status: 400 };
  };
  const F = c.FUNERGY_CS4;
  F.on();
  await settle();
  assert.equal(F.periodClass({ id: 'E2', name: 'Pat Prep', title: 'Prep' }, '2026-Q4'), 'unknown');
  release();
  await settle();
  assert.equal(F.periodClass({ id: 'E2', name: 'Pat Prep', title: 'Prep' }, '2026-Q4'), 'prep');
  // 役職が Prep でも評価表が G なら Prep ではない
  const c2 = app();
  c2._reply = (p) => (p.action === 'cs4_me' ? { ok: true, j: meJ() } : { ok: true, j: { rows: [row('E3', 'Title Prep', A('G', 'G2', 'Kitchen'), null)] } });
  c2.FUNERGY_CS4.on(); await settle();
  c2.FUNERGY_CS4.periodClass({ id: 'E3', name: 'Title Prep', title: 'Prep' }, '2026-Q4'); await settle();
  assert.equal(c2.FUNERGY_CS4.periodClass({ id: 'E3', name: 'Title Prep', title: 'Prep' }, '2026-Q4'), 'other');
});

test('self (own record through cs4_me): a confirmed version from another system version is not used', async () => {
  const c = app({ user: 'Gina Manager' });
  const pub = { id: 41, rev: 2, system: 'G', grade: 'G6', type: '全社責任', version: 'CAREER_2026_Q4_V0', confirmed_at: '2026-11-20T21:00:00Z', confirmed_by_name: 'CEO',
    shared: { result: { state: 'complete', totalProvisional: false, total: { exact: '96/1', value: 96, display: '96.0' }, base: 95 } } };
  c._reply = (p) => (p.action === 'cs4_me' ? { ok: true, j: meJ({ state: 'published', assign: A('G', 'G6', '全社責任'), published: pub }) } : (p.action === 'cs4_roster' ? { ok: true, j: { rows: [] } } : { status: 400 }));
  const F = c.FUNERGY_CS4;
  F.on(); await settle();
  F.bonusRow({ id: 'G1', name: 'Gina Manager' }, '2026-Q4'); await settle();
  const r = F.bonusRow({ id: 'G1', name: 'Gina Manager' }, '2026-Q4');
  assert.equal(r.code, 'ver');
  assert.equal(r.pub.version, 'CAREER_2026_Q4_V0');
});

/* ---------------------------------------------------------------- 3. kevCareer4 と S の決まり */
function k4App(X, rules) {
  const c = { BigInt, Number, String, Math, isFinite, window: null, X, RULES: rules || {} };
  c.window = c;
  c.FUNERGY_CS4 = { bonusRow: () => c.X };
  c.ghMD = (d) => d;
  c.ghNormG = (g) => (g ? String(g) : '');
  c.kevScopeLabel = (x) => String(x || '');
  c.kevRuleAll = () => c.RULES;
  c.kevPtsTxt = (v) => String(v);
  c.FUNERGY_CSQ4_MASTER = { base: { G: { 1: 55, 2: 65, 3: 75, 4: 85, 5: 90, 6: 95 }, S: { 1: 65, 2: 70, 3: 75, 4: 85, 5: 90, 6: 95 } } };
  vm.createContext(c);
  vm.runInContext([lineOf('var KEV3_LV'), lineOf('function kevN('), lineOf('function kevQOk('), fnSrc('kevVer'), lineOf('function kevF3('), lineOf('function kevLvOk('), fnSrc('kevRange3Bad'), lineOf('function kevCsSheetName('),
    lineOf('function kevCs4Form('), fnSrc('kevCsMissTxt'), lineOf('var KEV4_STEP='), fnSrc('kevCs4Step'), fnSrc('kevCs4Need'),
    lineOf('var KEV4_S_SYS ='), lineOf('function kevS4Key('), fnSrc('kevS4Rule'), lineOf('var KEV_S_SYS ='), fnSrc('kevSScope'), fnSrc('kevCareer4'), lineOf('function kevItemNm('), fnSrc('kevAdoptCfgMiss')].join('\n'), c);
  return c;
}
const GRULE = { c: { on: true, lo: 0.85, hi: 1.15 } };
const S2C = { ok: true, exact: '214/3', score: 71.3, base: 70, rev: 1, id: 7, system: 'S_CHEF', grade: 'S2', type: null };

test('S Chef / S Office (v1244・UI案106 の 2B・5B): ① uses the segment\'s S row and the segment\'s S base point; the G range is the starting value', () => {
  // S Chef S2 の区間・S2 の行の幅（まだ保存していなければ G2 の行と同じ＝kevRuleFor が渡す R）
  let c = k4App(S2C);
  let r = c.kevCareer4({ title: 'Sous Chef' }, { g: 'G2' }, GRULE, { grade: null }, { q: '2026-Q4' }, 'S_CHEF:S2');
  assert.equal(r.base.bp, 70, 'S2 base point from the master');
  assert.equal(r.step, 0); assert.equal(r.coef, 1); same(r.miss, []);
  assert.equal(r.s4.key, 'S_CHEF:S2'); assert.equal(r.s4.gfall, true); assert.equal(r.s4.gf, 'G2'); assert.equal(r.s4need, false);
  // 保存した S の行（2026-Q4 から・幅 0.90〜1.10）→ その幅で止める
  c = k4App(Object.assign({}, S2C, { exact: '100/1', score: 100 }));
  r = c.kevCareer4({}, { g: 'G2' }, { c: { on: true, lo: 0.9, hi: 1.1 } }, { grade: { from: '2026-Q4' } }, { q: '2026-Q4' }, 'S_CHEF:S2');
  assert.equal(r.step, 3); assert.equal(r.raw, 1.15); assert.equal(r.coef, 1.1); assert.equal(r.capped, true);
  assert.equal(r.s4.from, '2026-Q4'); assert.equal(r.s4.gfall, false);
  // 5B：昇格前の区間（S2）と後の区間（S3）は、同じ総合点でも基準点が違う（S2 70・S3 75）
  c = k4App(Object.assign({}, S2C, { grade: 'S3', base: 75, exact: '76/1', score: 76 }));
  const a2 = c.kevCareer4({}, { g: 'G2' }, GRULE, {}, { q: '2026-Q4' }, 'S_CHEF:S2');
  const a3 = c.kevCareer4({}, { g: 'G3' }, GRULE, {}, { q: '2026-Q4' }, 'S_CHEF:S3');
  assert.equal(a2.base.bp, 70); assert.equal(a2.step, 2); assert.equal(a2.coef, 1.1);
  assert.equal(a3.base.bp, 75); assert.equal(a3.step, 0); assert.equal(a3.coef, 1);
  assert.ok(/S Chef S2/.test(a2.note) && /評価表の等級は S3/.test(a2.note), a2.note);
  assert.equal(a3.note, '');
  // S Office は S Office の行（区分が違えば別の行）
  c = k4App(Object.assign({}, S2C, { system: 'S_OFFICE' }));
  r = c.kevCareer4({}, { g: 'G2' }, GRULE, {}, { q: '2026-Q4' }, 'S_OFFICE:S2');
  assert.equal(r.s4.key, 'S_OFFICE:S2'); assert.equal(r.s4.sys, 'S_OFFICE');
  // 1.00 固定の行 → 反映しない（評価は記録）・不足にしない
  r = c.kevCareer4({}, { g: 'G2' }, { c: { on: false } }, {}, { q: '2026-Q4' }, 'S_OFFICE:S2');
  assert.equal(r.on, false); assert.equal(r.s4.fixed, true); same(r.miss, []);
  // 幅が 7 種類に合わない → 設定の確認が必要（仮の値では解消しない）
  r = c.kevCareer4({}, { g: 'G2' }, { c: { on: true, lo: 0.7, hi: 1.3 } }, {}, { q: '2026-Q4' }, 'S_OFFICE:S2');
  assert.equal(r.coef, null); assert.ok(r.miss.some((m) => /新しい決まり/.test(m)));
  same(c.kevAdoptCfgMiss('c', r), JSON.parse(JSON.stringify(r.miss)));
});

test('G: unchanged (scope range); a different grade in the grade history is shown but does not block; evaluation gaps can be covered provisionally', () => {
  let c = k4App({ ok: true, exact: '1561/20', score: 78.05, base: 75, rev: 2, id: 41, system: 'G', grade: 'G3', type: 'Kitchen' });
  let r = c.kevCareer4({}, { g: 'G3' }, GRULE, {}, { q: '2026-Q4' }, 'G3-kt');
  assert.equal(r.coef, 1.05); assert.equal(r.s4, null); assert.equal(r.note, ''); same(r.miss, []);
  r = c.kevCareer4({}, { g: 'G4' }, GRULE, {}, { q: '2026-Q4' }, 'G4');
  assert.equal(r.coef, 1.05); same(r.miss, []);
  assert.ok(/グレード履歴の区間（G4）/.test(r.note) && /評価表の等級（G3）/.test(r.note));
  // 評価表の食い違い・G1・制度の版：文を出し、係数は出さない。評価の不足なので仮の値で進められる（設定の確認には数えない）
  for (const X of [{ code: 'mismatch', asg: { system: 'G', grade: 'G3', type: 'Kitchen' }, pub: { system: 'S_CHEF', grade: 'S2', type: null, rev: 1 } }, { code: 'g1', pub: { system: 'G', grade: 'G1', type: 'Hall' } }, { code: 'ver', pub: { system: 'G', grade: 'G3', version: 'X' } }, { code: 'prep' }]) {
    c = k4App(X);
    r = c.kevCareer4({}, { g: 'G3' }, GRULE, {}, { q: '2026-Q4' }, 'G3-kt');
    assert.equal(r.coef, null, X.code);
    assert.equal(r.total.missing, 'cs4_' + X.code);
    assert.ok(r.miss.length === 1 && r.miss[0].length > 12, X.code);
    same(c.kevAdoptCfgMiss('c', r), [], X.code);
  }
  c = k4App({ code: 'mismatch', asg: { system: 'G', grade: 'G3', type: 'Kitchen' }, pub: { system: 'S_CHEF', grade: 'S2', type: null } });
  r = c.kevCareer4({}, { g: 'G3' }, GRULE, {}, { q: '2026-Q4' }, 'G3-kt');
  assert.ok(r.miss[0].includes('S Chef S2') && r.miss[0].includes('G G3 Kitchen'), r.miss[0]);
});

/* ---------------------------------------------------------------- 5. 境目とカルテのカード */
test('base boundary uses the unrounded fraction: 84.96 shows 85.0 but is below 85; exactly 85 and above are met', () => {
  const c = k4App({ code: 'none' });
  assert.equal(c.kevCs4Step('2124/25', 85), -1);   // 84.96
  assert.equal(c.kevCs4Step('85/1', 85), 0);
  assert.equal(c.kevCs4Step('2127/25', 85), 0);    // 85.08
  assert.equal(c.kevCs4Step('88/1', 85), 1);       // ちょうど 1 段上
  assert.equal(c.kevCs4Step('8799/100', 85), 0);   // 87.99
  // カードの「基準達成／基準まで あと」も丸める前の分数で（表示 75.0 でも 74.976… は届いていない）
  vm.runInContext(fnSrc('kevCs4Gap'), c);
  same(c.kevCs4Gap('3149/42', 75), { met: false, pts: 0.1 });
  same(c.kevCs4Gap('75/1', 75), { met: true, pts: 0 });
  same(c.kevCs4Gap('61468/819', 75), { met: true, pts: 0.1 });
  same(c.kevCs4Gap('2124/25', 85), { met: false, pts: 0.1 });
  assert.ok(fnSrc('kevCareerCardHtml4').includes('kevCs4Gap(T.exact, B.bp)'), 'the card uses the unrounded gap');
  const a = app();
  const X = a.FUNERGY_CS4._t.exactTxt;
  assert.equal(X('2124/25', 4), '84.9600');
  assert.equal(X('214/3', 4), '71.3333…');
  assert.equal(X('bad', 4), '');
});

const CAT = (key, name, weight, tw, disp, counts) => ({ key, name, weight, targetWeight: tw, state: 'counted', score: disp == null ? null : { exact: '0/1', value: Number(disp), display: disp }, counts });
const RESULT_G3 = {
  ok: true, version: VER, system: 'G', grade: 'G3', type: 'Kitchen', state: 'complete', confirmable: true,
  total: { exact: '2124/25', value: 84.96, display: '85.0' }, totalProvisional: false, targetWeight: 100, baseWeight: 100, base: 85, baseMet: false,
  counts: { items: 122, scored: 118, unassigned: 2, naRole: 2, naCompany: 0, unassessed: 0 },
  categories: [CAT('PHILO', '理念', 20, 20, '17.0', { items: 20, scored: 20, unassigned: 0, naRole: 0, naCompany: 0, unassessed: 0 }), CAT('KITCHEN', 'キッチン', 30, 30, '25.5', { items: 30, scored: 28, unassigned: 2, naRole: 0, naCompany: 0, unassessed: 0 })],
  minimum: { overall: 'not_met', conditions: [{ key: 'basic', label: '基本業務', min: 2, avg: { display: '1.8' }, state: 'not_met' }], noOpportunity: [] },
};
function getJ(evals, assign) { return { period: '2026-Q4', version: VER, person: { emp: 'E1', name: 'Gee Three' }, assign, evals, reqs: [], log: [], can: {} }; }

test('karte card (manager): the confirmed version and the in-progress version are separate; total met but minimum not met are shown separately', async () => {
  const c = app();
  const pub = { id: 50, emp_id: 'E1', system: 'G', grade: 'G3', type: 'Kitchen', version: VER, rev: 1, status: 'published', result: RESULT_G3, feedback: { good: '段取りが良い', next: '在庫の管理' },
    shared: { v: 1, rev: 1, system: 'G', grade: 'G3', type: 'Kitchen', result: RESULT_G3, feedback: { good: '段取りが良い' }, items: {} }, confirmed_at: '2026-11-21T00:00:00Z', confirmed_by_name: 'Gina Manager' };
  const draft = { id: 60, emp_id: 'E1', system: 'G', grade: 'G3', type: 'Kitchen', version: VER, rev: 2, status: 'draft', result: Object.assign({}, RESULT_G3, { state: 'in_progress', totalProvisional: true, total: { exact: '90/1', value: 90, display: '90.0' }, counts: Object.assign({}, RESULT_G3.counts, { unassessed: 4 }) }), feedback: {} };
  c._reply = (p) => (p.action === 'cs4_me' ? { ok: true, j: meJ() } : (p.action === 'cs4_get' ? { ok: true, j: getJ([draft, pub], A('G', 'G3', 'Kitchen')) } : { ok: true, j: { rows: [] } }));
  const F = c.FUNERGY_CS4;
  F.on(); await settle();
  const e = { id: 'E1', name: 'Gee Three' };
  c._karteViewEmp = 'E1';   // カルテでこの人を開いている（読み終わったら描き直す）
  assert.ok(F.karteCardHtml(e, '2026-Q4').includes('読み込んでいます'));
  await settle();
  assert.ok(c._rer >= 1, 'karte re-rendered after loading');
  const h = F.karteCardHtml(e, '2026-Q4');
  assert.ok(h.includes('正式スコア（承認済み）') && h.includes('評価中（'), 'v1246: the approved score and the in-progress (評価中) version are separate');
  assert.ok(h.includes('丸める前 84.9600'), 'unrounded');
  assert.ok(h.includes('85 点：未達'), 'base not met even though 85.0 is shown');
  assert.ok(h.includes('最低条件（基準点とは別に判定）') && h.includes('未達'));
  assert.ok(h.includes('賞与の ① に使います'));
  assert.ok(h.includes('管理者点（評価中）') && h.includes('90.0') && h.includes('GM か CEO が承認した正式スコアだけを使います'), 'draft shown as 評価中 only (v1246)');
  assert.ok(h.includes('キッチン') && h.includes('25.5'), 'category table');
  assert.ok(h.includes('段取りが良い') && h.includes('在庫の管理'));
  // 2026 Q3 には出さない
  assert.equal(F.karteCardHtml(e, '2026-Q3'), '');
  // 本人に見せる表示：共有した確定版だけ（入力中・上司だけのメモは出さない）
  const s = F.karteCardHtml(e, '2026-Q4', { self: true });
  assert.ok(s.includes('確定・公開'));
  assert.ok(!s.includes('入力中') && !s.includes('90.0') && !s.includes('在庫の管理'));
  // 読んだのは cs4_me と cs4_get（何も書かない）
  assert.deepEqual([...new Set(c._calls.map((x) => x.action))].sort(), ['cs4_get', 'cs4_me']);
});

test('karte card: Prep shows the evaluation and "対象外"; a mismatched confirmation is not used; no confirmed version → 不足', async () => {
  const c = app();
  const prepRes = { ok: true, system: 'PREP', state: 'complete', confirmable: true, score: { exact: '80/1', value: 80, display: '80.0' }, counts: { items: 11, scored: 11, na: 0, unassessed: 0 },
    quality: [{ id: 'Q1', name: '品質', state: 'clear' }], qualityState: 'clear', measure: { reason: 'need_3_days' }, pay: { state: 'unmeasured', step: null } };
  const D = {
    P1: getJ([{ id: 1, system: 'PREP', grade: null, type: null, version: VER, rev: 1, status: 'published', result: prepRes, shared: { v: 1, rev: 1, system: 'PREP', result: prepRes, items: {} }, feedback: {}, confirmed_at: '2026-11-22T00:00:00Z' }], A('PREP')),
    M1: getJ([{ id: 2, system: 'S_CHEF', grade: 'S2', type: null, version: VER, rev: 1, status: 'published', result: Object.assign({}, RESULT_G3, { system: 'S_CHEF', grade: 'S2', base: 70 }), feedback: {} }], A('G', 'G3', 'Kitchen')),
    N1: getJ([], A('G', 'G2', 'Kitchen')),
  };
  c._reply = (p) => (p.action === 'cs4_me' ? { ok: true, j: meJ() } : (p.action === 'cs4_get' ? { ok: true, j: D[p.emp] } : { ok: true, j: { rows: [] } }));
  const F = c.FUNERGY_CS4;
  F.on(); await settle();
  for (const id of ['P1', 'M1', 'N1']) F.karteCardHtml({ id, name: id }, '2026-Q4');
  await settle();
  const p = F.karteCardHtml({ id: 'P1', name: 'P1' }, '2026-Q4');
  assert.ok(p.includes('行動確認スコア') && p.includes('80.0') && p.includes('賞与：対象外'));
  const m = F.karteCardHtml({ id: 'M1', name: 'M1' }, '2026-Q4');
  assert.ok(m.includes('今期の評価表と違うため') && !m.includes('賞与の ① に使います'));
  const n = F.karteCardHtml({ id: 'N1', name: 'N1' }, '2026-Q4');
  assert.ok(n.includes('正式スコア（承認済み）はまだありません') && n.includes('「不足」'));   // v1246 の言葉
});
