// v1244（UI案106・Moto さん 11/30「1A 2B 3B 4A 5B」・S の賞与基準は等級ごとに任意（G と同じ）・S1 も対象）：賞与の表の S Chef・S Office の S1〜S6。
// index.html の本物の関数を VM で動かす（合成データだけ・本番につながない）。確かめること：
//   1. 基準額（bonusSegBase）：S の行 → 無ければ同じ数字の G の行（2B）→ S1 は G1 が対象外なので未設定。G の人・2026 Q3 は今までどおり
//   2. 区間の行（kevScopeOf）：グレード履歴の数字を S の等級に読み替える（4A）。G の人は今まで
//   3. 4 項目（kevRuleFor）：S の行で保存した値 ＞ 同じ数字の G の行（G3 は両部門育成・G6 は G5 も）＞ 初期値。キャリア × グレードの層は使わない
//   4. 対象者（bonusElig）：S の行の基準額が全く無い人は「未設定」で対象外の人の欄（3B：その人を除いて確定できる）。Prep は今まで
//   5. 設定 › 賞与 ② の表（kevRuleCardHtml）：2026 Q4 だけ S Chef・S Office の 12 行と Prep の行・未設定の帯・保存（bonusSetSBase・kevRuleSave）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
function fnSrc(name) { const i = src.indexOf('\nfunction ' + name + '('); assert.ok(i >= 0, name); return src.slice(i + 1, src.indexOf('\n}', i + 1) + 2); }
function lineOf(start) { const i = src.indexOf('\n' + start); assert.ok(i >= 0, start); return src.slice(i + 1, src.indexOf('\n', i + 1)); }
const J = x => JSON.parse(JSON.stringify(x));
const MASTER = JSON.parse(fs.readFileSync(new URL('../careerscore/cs-q4-v1.json', import.meta.url), 'utf8'));

function app(o = {}) {
  const c = {
    console, JSON, Math, Object, Array, String, Number, isFinite, RegExp, parseFloat,
    curRole: o.role || 'gm', RULES: o.rules || {}, OVR: {}, SYS: o.sys || {}, CFG: { quarter: o.q || '2026-Q4', gradeBase: Object.assign({ G2: 1000, G3: 3000, G4: 5000, G5: 8000, G6: 12000 }, o.gb || {}) },
    TOASTS: [], SAVED: [], PUT: [],
  };
  c.window = c;
  c.FUNERGY_CSQ4_MASTER = MASTER;
  c.FUNERGY_CS4 = { sysOf: (e, q) => (q === '2026-Q4' ? (c.SYS[e.id] || '') : ''), bonusQ: q => q === '2026-Q4' };
  vm.createContext(c);
  vm.runInContext(`
    function escapeHtml(s){ return String(s==null?'':s).replace(/[&<>"']/g, function(ch){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]; }); }
    function showToast(m){ TOASTS.push(m); }
    function kbCfg(){ return JSON.parse(JSON.stringify(CFG)); }
    function kbSave(x){ CFG = JSON.parse(JSON.stringify(x)); SAVED.push(CFG); }
    function kbRefresh(){}
    function kevRuleAll(){ return RULES; }
    function kevOvrAll(){ return OVR; }
    function kevOvrV1Base(){ return null; }
    function kevCsLost(){ return null; }
    function kevPutVer(key, all, prefix, from, set, why){ PUT.push({key:key, prefix:prefix, from:from, set:set, why:why}); RULES[prefix+'|'+from]={set:set}; return true; }
    function cgAtScope(cg, scope){ return CG ? { g:'G3', prefix:'cg:x:G3' } : null; }
    function cgOfId(){ return CG; }
    var CG = null;
    function cscTrackName(t){ return {op:'両部門育成', sv:'Server中心', kt:'Kitchen中心'}[t] || t; }
    function ghBadge(g){ return '<span class="gb">'+g+'</span>'; }
    function kevPtsTxt(v){ return String(v); }
    function kevCsDefBase(){ return {bp:60, bs:3, max:100}; }
    function kevCsBase(){ return {bp:60, bs:3}; }
    function kevApplies(cfg){ return {q:cfg.quarter}; }
    function ghNormG(g){ var t=String(g==null?'':g).toUpperCase(); var m=t.match(/^G?([1-6])$/); return m?('G'+m[1]):''; }
    function bonusSegs(e){ return e.segs; }
    function bonusCs4Prep(e){ return SYS[e.id] === 'PREP'; }
    function bonusOutReason(){ return null; }
    ${lineOf('var KEV_S_SYS =')}
    ${fnSrc('kevSScope')}
    ${fnSrc('kevSSysOf')}
    ${fnSrc('bonusSegBase')}
    ${fnSrc('kevScopeLabel')}
    ${fnSrc('kevScopeOf')}
    ${lineOf('function kevN(')}
    ${lineOf('function kevQOk(')}
    ${lineOf('function kevF2(')}
    ${lineOf('function kevCanEdit(')}
    ${lineOf('var KEV_START')}
    ${lineOf('var KEV_SCOPES')}
    ${lineOf('var KEV_GROUPS')}
    ${lineOf('var KEV2_START')}
    ${lineOf('var KEV2_DEF_RNG')}
    ${lineOf('var KEV3_START')}
    ${lineOf('var KEV3_LV')}
    ${lineOf('var KEV3_C_DEF')}
    ${lineOf('var KEV_J_DEF')}
    ${lineOf('var KEV_CS_LV=')}
    ${fnSrc('kevGen2')}
    ${fnSrc('kevGen3')}
    ${lineOf('function kevF3(')}
    ${lineOf('function kevLvOk(')}
    ${fnSrc('kevRange3Bad')}
    ${fnSrc('kevVer')}
    ${fnSrc('kevBaseDefaults')}
    ${fnSrc('kevGradeDefaults')}
    ${fnSrc('kevGradeDefaults2')}
    ${fnSrc('kevGradeDefaults3')}
    ${fnSrc('kevMerge')}
    ${fnSrc('kevRuleFor')}
    ${fnSrc('kevItemSrc')}
    ${lineOf('function kevSrcLabel(')}
    ${fnSrc('bonusElig')}
    ${fnSrc('bonusSetSBase')}
    ${fnSrc('kevRuleSave')}
    ${fnSrc('kevSegBadge')}
    ${fnSrc('kevRuleCardHtml')}
  `, c);
  return c;
}
const run = (c, code) => vm.runInContext(code, c);

test('base amount: S row > same-number G row (2B) > S1 unset; G people and Q3 are unchanged', () => {
  const c = app({ sys: { eC: 'S_CHEF', eO: 'S_OFFICE', eG: 'G', eP: 'PREP' }, gb: { 'S_CHEF:S3': 3600 } });
  const b = (id, g, q) => J(run(c, `bonusSegBase({id:'${id}'}, '${g}', CFG, '${q || '2026-Q4'}')`));
  assert.deepEqual(b('eC', 'G3'), { gb: 3600, key: 'S_CHEF:S3', src: 's' });
  assert.deepEqual(b('eC', 'G2'), { gb: 1000, key: 'S_CHEF:S2', src: 'g' }, 'S2 not saved → G2');
  assert.deepEqual(b('eO', 'G3'), { gb: 3000, key: 'S_OFFICE:S3', src: 'g' }, 'S Office is its own row (the S Chef S3 amount is not used)');
  assert.deepEqual(b('eC', 'G1'), { gb: null, key: 'S_CHEF:S1', src: 'none' }, 'S1: G1 is not a bonus row → unset');
  assert.deepEqual(b('eG', 'G3'), { gb: 3000, key: 'G3', src: 'g' });
  assert.deepEqual(b('eG', 'G1'), { gb: null, key: 'G1', src: 'none' });
  assert.deepEqual(b('eC', 'G3', '2026-Q3'), { gb: 3000, key: 'G3', src: 'g' }, 'Q3: as before');
  // S1 を入れると対象
  const d = app({ sys: { eO: 'S_OFFICE' }, gb: { 'S_OFFICE:S1': 400 } });
  assert.deepEqual(J(run(d, `bonusSegBase({id:'eO'}, 'G1', CFG, '2026-Q4')`)), { gb: 400, key: 'S_OFFICE:S1', src: 's' });
});

test('segment row: grade history numbers become S grades (4A); G people as before', () => {
  const c = app({ sys: { eC: 'S_CHEF' } });
  assert.deepEqual(J(run(c, `kevScopeOf({id:'eC'}, {g:'G2'}, '2026-Q4')`)), { key: 'S_CHEF:S2', g: 'G2', s: 'S_CHEF' });
  assert.deepEqual(J(run(c, `kevScopeOf({id:'eC'}, {g:'G3'}, '2026-Q4')`)), { key: 'S_CHEF:S3', g: 'G3', s: 'S_CHEF' }, 'G3 → S3 (no track needed)');
  assert.deepEqual(J(run(c, `kevScopeOf({id:'eG'}, {g:'G4'}, '2026-Q4')`)), { key: 'G4', g: 'G4' });
  assert.equal(run(c, `kevScopeLabel('S_OFFICE:S5')`), 'S Office S5');
  assert.equal(run(c, `kevScopeLabel('G3-op')`), 'G3 両部門育成');
});

test('4 items: S row saved values > same-number G row (G3 両部門育成・G6 → G5) > defaults; the career layer is not used', () => {
  const rules = {
    'G3-op|2026-Q4': { set: { c: { on: true, lo: 0.9, hi: 1.1, g3: 1 }, s: { on: true, lo: 0.95, hi: 1.05, g2: 1 } } },
    'G5|2026-Q4': { set: { p: { on: true, lo: 0.9, hi: 1.1, g2: 1 } } },
  };
  const c = app({ rules });
  run(c, 'CG = {dept:"経理"}');
  let RF = J(run(c, `kevRuleFor('S_OFFICE:S3', '2026-Q4', null, null, CFG)`));
  assert.equal(RF.r.c.lo, 0.9); assert.equal(RF.r.c.hi, 1.1); assert.equal(RF.r.s.on, true);
  assert.equal(RF.grade, null); assert.equal(RF.cg, null, 'no career layer for S rows');
  assert.equal(run(c, `kevItemSrc(kevRuleFor('S_OFFICE:S3', '2026-Q4', null, null, CFG).src, 'c')`), 'gfall');
  assert.equal(run(c, `kevSrcLabel('gfall', 'S_OFFICE:S3')`), 'G3 両部門育成 と同じ（初期値）');
  // S の行で ① だけ保存 → ① は S の行・② は G3 のまま
  run(c, `RULES['S_OFFICE:S3|2026-Q4'] = { set: { c: { on: true, lo: 0.95, hi: 1.05, g3: 1 } } }`);
  RF = J(run(c, `kevRuleFor('S_OFFICE:S3', '2026-Q4', null, null, CFG)`));
  assert.equal(RF.r.c.lo, 0.95); assert.equal(RF.r.s.lo, 0.95); assert.equal(RF.grade.from, '2026-Q4');
  assert.equal(run(c, `kevItemSrc(kevRuleFor('S_OFFICE:S3', '2026-Q4', null, null, CFG).src, 'c')`), 'grade');
  assert.equal(run(c, `kevItemSrc(kevRuleFor('S_OFFICE:S3', '2026-Q4', null, null, CFG).src, 's')`), 'gfall');
  // S Chef S3 は S Office S3 の保存値を使わない
  assert.equal(J(run(c, `kevRuleFor('S_CHEF:S3', '2026-Q4', null, null, CFG)`)).r.c.lo, 0.9);
  // S6 は G6 → G5（④ 利益の幅）・G4 の初期値（① ② ③ 反映）
  assert.equal(J(run(c, `kevRuleFor('S_CHEF:S6', '2026-Q4', null, null, CFG)`)).r.p.lo, 0.9);
  const s4 = J(run(c, `kevRuleFor('S_CHEF:S4', '2026-Q4', null, null, CFG)`)).r;
  assert.deepEqual([s4.c.on, s4.s.on, s4.f.on, s4.p.on], [true, true, true, false], 'S4 starts like G4');
  // G の行は今までどおり（キャリアの層も今までどおり使う）
  assert.ok(J(run(c, `kevRuleFor('G3-op', '2026-Q4', null, null, CFG)`)).cg, 'G rows still use the career layer');
});

test('eligibility: a person whose S rows have no base amount is 「未設定」 in 対象外の人 (3B); partial unset days are excluded; Prep as before', () => {
  const c = app({ sys: { e1: 'S_OFFICE', e2: 'S_OFFICE', e3: 'PREP', e4: 'G' } });
  const ctx = `{qr:{q:'2026-Q4'}, d:{}}`;
  const st = (segs, id) => J(run(c, `bonusElig({id:'${id}', segs:${JSON.stringify(segs)}}, CFG, ${ctx})`));
  const u = st([{ g: 'G1' }], 'e1');
  assert.equal(u.ok, false); assert.equal(u.sunset, true); assert.equal(u.out.k, 'sunset'); assert.equal(u.out.fixed, true);
  assert.match(u.out.label, /未設定：S Office S1 の基準額/);
  assert.deepEqual(st([{ g: 'G1' }, { g: 'G2' }], 'e2'), { ok: true, out: null }, 'S1 → S2 in the quarter: the S2 days count');
  assert.equal(st([{ g: 'G2' }], 'e3').out.k, 'prep');
  assert.deepEqual(st([{ g: 'G1' }], 'e4'), { ok: false, out: null, hide: true }, 'a G1 person: hidden as before');
  run(c, `CFG.gradeBase['S_OFFICE:S1'] = 500`);
  assert.deepEqual(st([{ g: 'G1' }], 'e1'), { ok: true, out: null }, 'S1 is a bonus target once its base is set');
});

test('settings ② table: in 2026 Q4 the S Chef and S Office rows (12) and Prep; unset banner; save S base and S rules (GM/CEO only)', () => {
  const c = app({ gb: { 'S_CHEF:S2': 1500 } });
  const h = run(c, 'kevRuleCardHtml(CFG)');
  for (const f of ['S Chef', 'S Office']) for (let n = 1; n <= 6; n++) assert.ok(h.includes(f + ' S' + n), f + ' S' + n);
  assert.match(h, /S Chef（調理の専門職）/); assert.match(h, /S Office（経理・人事の専門職）/);
  assert.match(h, /Prep<\/td><td colspan="6"[^>]*>賞与の対象外/);
  assert.match(h, /<b>未設定 2<\/b>：S Chef S1・S Office S1/, 'S1 rows have no G1 to copy');
  assert.match(h, /aria-label="S Chef S2 基準額"[^>]* value="1500"/);
  assert.match(h, /aria-label="S Office S3 基準額"[^>]*placeholder="G3 と同じ 3000"[^>]* value=""/);
  assert.match(h, /kevRuleOpen\('S_OFFICE:S4','c'\)/);
  assert.match(h, /基準 85 点（2026 Q4）/, 'S4 base point from the master');
  assert.match(h, /G3 両部門育成 と同じ（初期値）/);
  // 2026 Q3 は S の行を出さない
  const q3 = app({ q: '2026-Q3' });
  assert.doesNotMatch(run(q3, 'kevRuleCardHtml(CFG)'), /S Office S1/);
  // 基準額：入れる・空にすると G の行に戻す・負の数は断る
  run(c, `bonusSetSBase('S_OFFICE:S3', '3,200')`);
  assert.equal(run(c, `CFG.gradeBase['S_OFFICE:S3']`), 3200);
  run(c, `bonusSetSBase('S_OFFICE:S3', '')`);
  assert.equal(run(c, `'S_OFFICE:S3' in CFG.gradeBase`), false);
  run(c, `bonusSetSBase('S_OFFICE:S3', '-5')`);
  assert.equal(run(c, `'S_OFFICE:S3' in CFG.gradeBase`), false); assert.match(c.TOASTS.at(-1), /0 以上/);
  run(c, `bonusSetSBase('G3', '1')`); assert.equal(run(c, `CFG.gradeBase.G3`), 3000, 'only S keys');
  // 4 項目の保存は S の行も通す（G の行と同じ）・ほかの名前は断る
  assert.equal(run(c, `kevRuleSave('S_CHEF:S5', '2026-Q4', {c:{on:true, lo:0.9, hi:1.1, g3:1}}, '合成', 'x')`), true);
  assert.equal(run(c, `kevRuleSave('S_CHEF:S7', '2026-Q4', {c:{on:true}}, '合成', 'x')`), false);
  // AM は変えられない
  const am = app({ role: 'am' });
  run(am, `bonusSetSBase('S_OFFICE:S3', '100')`); assert.equal(run(am, `'S_OFFICE:S3' in CFG.gradeBase`), false);
  assert.equal(run(am, `kevRuleSave('S_CHEF:S5', '2026-Q4', {c:{on:true}}, '合成', 'x')`), false);
});

test('segment badge in the list: S people show the S grade; G people as before', () => {
  const c = app();
  assert.match(run(c, `kevSegBadge({key:'S_OFFICE:S3', g:'G3'})`), />S3<\/span> <span[^>]*>S Office</);
  assert.equal(run(c, `kevSegBadge({key:'G3-kt', g:'G3'})`), '<span class="gb">G3</span>');
});
