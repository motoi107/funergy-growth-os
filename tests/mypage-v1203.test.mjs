// v1203（UI案98・段階 4・Moto さんの答え 1A・2A・4A・7B・8A）：G2〜CEO・本部のマイページを段に分ける。
// v1281（Moto さん 12/24）：「今日やること」・休暇の申請・Personal Growth Dashboard は廃止（評価履歴は残す）。残りの 5 つの段。
// 本物の関数（index.html の v1203 のかたまり）を VM で動かす。合成データだけ。仕様：docs/CLEANUP_10_V1281_JA.md。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(process.env.FUNERGY_INDEX || new URL('../index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const BLK = html.slice(html.indexOf('/* ===== v1203（UI案98・段階 4'), html.indexOf('function renderMypage() {'));
const ESC = html.slice(html.indexOf('function escapeHtml(s){'), html.indexOf('\n', html.indexOf('function escapeHtml(s){')));
const MYPAGE = html.slice(html.indexOf('function renderMypage() {'), html.indexOf('\n/* ============================================================\n   SETTINGS'));

function fakeEl(id) {
  let ih = ''; const attrs = {};
  return { id, style: {}, get innerHTML() { return ih; }, set innerHTML(v) { ih = v; }, getAttribute: k => (k in attrs ? attrs[k] : null), _attrs: attrs, scrolled: 0, scrollIntoView() { this.scrolled++; } };
}
function blk(over = {}) {
  const els = {};
  const ctx = {
    console, Math, JSON, Object, Array, String, Number, Date,
    curLang: 'ja', t: (ja, en) => (ctx.curLang === 'en' ? en : ja), tStatus: s => s,
    empSmIsPc: () => false, uiPcWatch1177: () => { ctx._watch = (ctx._watch || 0) + 1; },
    navGuardAllows: p => !(ctx._deny || []).includes(p), ls: (k, d) => (k in ctx._ls ? ctx._ls[k] : d), _ls: {},
    canSubmitExpense: () => false, canSubmitMileage: () => false, getExpenseRequests: () => [], getMileageRequests: () => [],
    FUNERGY_PV: null, STORES: [{ id: 'F01', name: 'Store A' }, { id: 'F02', name: 'Store B' }],
    empAnyStore: v => v === 'ALL' || /^office$/i.test(String(v || '')),
    DOW_SHIFT: ['日', '月', '火', '水', '木', '金', '土'], bizToday: () => '2026-11-19', isoDateStr: d => d.toISOString().slice(0, 10),   // 11/19 は木
    getWeekStr: () => '11/15', getShiftPlan: () => null, maybePullStaffShift: (st, w) => { (ctx._pulls = ctx._pulls || []).push(st + '|' + w); },
    document: { getElementById: id => els[id] || null, querySelector: sel => { const m = /data-mps="(\d+)"/.exec(sel); return m ? (els['sec' + m[1]] || null) : null; } },
    ...over,
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(ESC + '\n' + BLK, ctx);
  return { ctx, els };
}
const M = (c, o) => '<!--MPC:' + c + ':' + o + '-->', S = (s, o) => '<!--MPS:' + s + ':' + o + '-->';
const card = n => '<div class="card">' + n + '</div>';
// v1205 から：スマホの ④⑤⑥ は見出しがボタン（たたむ）。どちらの形でも段の番号・名前・カードを読む
const secsOf = h => [...h.matchAll(/<section class="mp-sec[^"]*" data-mps="(\d)"><h2 class="mp-sech">(?:<button[^>]*>)?<span class="mp-secn">.<\/span>([^<]*)(?:<i[^>]*><\/i><\/button>)?<\/h2>([\s\S]*?)<\/section>/g)]
  .map(m => ({ n: Number(m[1]), name: m[2], cards: [...m[3].matchAll(/<div class="card">([^<]*)<\/div>/g)].map(x => x[1]) }));

const numsOf = h => [...h.matchAll(/<span class="mp-secn">([^<]*)<\/span>/g)].map(m => m[1]);

test('five sections: the current marks go to their section and order; an unknown mark stays (end of 会社から); empty sections are left out and the numbers do not skip; the header stays first', () => {
  const { ctx } = blk();
  const body = '<div class="mypage-header">HEAD</div>'
    + M('g', 10) + card('focus') + M('g', 20) + card('lunch') + M('t', 10) + S(5, 20) + card('times')
    + M('t', 20) + card('pin') + card('device') + M('g', 45) + card('cs4') + M('t', 30) + card('lang') + M('t', 40) + card('msg')
    + M('g', 40) + card('badges') + M('w', 10) + card('att') + M('w', 40) + card('goal')
    + M('g', 50) + card('skillprog') + M('g', 60) + card('cs') + M('g', 70) + card('journey') + M('g', 80) + card('radar') + M('w', 30) + card('pay')
    + S(2, 10) + card('req') + S(4, 80) + card('evalhist') + M('x', 1) + card('stray') + S(9, 1) + card('stray2') + S(1, 10) + card('stray3') + M('g', 99) + '<!-- only a comment -->';
  const out = ctx.mpSecLayout(body);
  assert.ok(out.startsWith('<div class="mypage-header">HEAD</div><section'), 'header first, then the sections');
  assert.doesNotMatch(out, /<!--MP[CS]:/, 'no marks left');
  const s = secsOf(out);
  assert.deepEqual(s.map(x => x.n), [2, 3, 4, 5, 6]);
  assert.deepEqual(s.map(x => x.name), ['申請', '仕事', '成長', '会社から', '自分の設定']);
  assert.deepEqual(numsOf(out), ['①', '②', '③', '④', '⑤']);
  assert.deepEqual(s[0].cards, ['req']);
  assert.deepEqual(s[1].cards, ['att', 'pay', 'goal', 'focus']);
  assert.deepEqual(s[2].cards, ['skillprog', 'cs', 'journey', 'radar', 'cs4', 'badges', 'evalhist']);
  assert.deepEqual(s[3].cards, ['stray2', 'msg', 'stray3', 'times', 'lunch', 'stray'], 'an unknown mark (x:1) or section (9, the removed 1) is not dropped');
  assert.deepEqual(s[4].cards, ['pin', 'device', 'lang']);
  // 英語の画面
  ctx.curLang = 'en';
  assert.deepEqual(secsOf(ctx.mpSecLayout(body)).map(x => x.name), ['Requests', 'Work', 'Growth', 'From the company', 'My settings']);
  // 段が空なら出さない（仕事が無い管理者）。番号は出ている段だけに上から
  const mg = ctx.mpSecLayout('<div class="mypage-header"></div>' + S(2, 10) + card('req') + S(4, 80) + card('evalhist') + M('t', 20) + card('pin') + M('w', 10) + '  <!-- empty -->' + M('w', 30));
  assert.deepEqual(secsOf(mg).map(x => x.n), [2, 4, 6]); assert.deepEqual(numsOf(mg), ['①', '②', '③']);
});

test('PC: two columns (left 申請・仕事, right 成長・会社から・自分の設定) in .mp-pc (the v1177 grid); phone: one column in order; the width watcher is on', () => {
  const { ctx } = blk({ empSmIsPc: () => true });
  const body = '<div class="mypage-header"></div>' + S(4, 1) + card('grow') + S(2, 1) + card('req') + S(6, 1) + card('pin') + S(3, 1) + card('work') + S(5, 1) + card('co');
  const pc = ctx.mpSecLayout(body);
  const m = /<div class="mp-pc mp-pc6" data-pcv="pc"><div class="mp-col">([\s\S]*?)<\/div><div class="mp-col">([\s\S]*)<\/div><\/div>$/.exec(pc);
  assert.ok(m, pc);
  assert.deepEqual(secsOf(m[1]).map(x => x.n), [2, 3]);
  assert.deepEqual(secsOf(m[2]).map(x => x.n), [4, 5, 6]);
  assert.ok(ctx._watch >= 1);
  const ph = blk().ctx.mpSecLayout(body);
  assert.doesNotMatch(ph, /mp-pc/);
  assert.deepEqual(secsOf(ph).map(x => x.n), [2, 3, 4, 5, 6]);
});

test('one request card (4A): the server expense card (or the earlier entries) and lost receipt; the leave button is gone — my 2 newest leave records stay (only for people who have records); nothing → no card', () => {
  const { ctx } = blk({ getVacations: () => ctx._ls.my_vacations || [] });
  ctx.wrMyExpCard = w => '<div class="card" id="wr-myexp" data-where="' + w + '"><div class="card-title">経費の申請</div>BTN</div>';
  assert.doesNotMatch(ctx.mpReqCardHtml('Me'), /休暇|openLeaveLog/, 'no records: nothing about leave');
  ctx._ls.my_vacations = [{ employee: 'Me', startDate: '2026-09-01', endDate: '2026-09-01', status: '却下' }, { employee: 'Me', startDate: '2026-10-01', endDate: '2026-10-02', status: '承認', type: '有給' },
    { employee: 'Other', startDate: '2026-11-01', endDate: '2026-11-01', status: '申請中' }, { employee: 'Me', startDate: '2026-12-24', endDate: '2026-12-26', status: '申請中', type: '有給' },
    { employee: 'Me', startDate: '2026-12-30', endDate: '2026-12-30', status: '申請中', _deleted: true }];
  let h = ctx.mpReqCardHtml('Me');
  assert.match(h, /^<div class="card mp-req" id="mp-req"><div class="card" id="wr-myexp" data-where="mypage">/, 'one card; its name is the section heading “申請”');
  assert.match(h, /data-mp-req="lost" onclick="openLostReceiptForm\(\)"/); assert.doesNotMatch(h, /data-mp-req="vacation"|go\('vacation'\)/);
  assert.deepEqual([...h.matchAll(/approval-title">([^<]*)</g)].map(m => m[1]), ['2026-12-24〜2026-12-26', '2026-10-01〜2026-10-02'], 'my 2 newest only (not others, not deleted)');
  assert.match(h, /自分の休暇の記録/); assert.match(h, /onclick="openLeaveLog\(\)"/, 'all my records');
  // 「画面の表示」で経費の申請を出さない → 前の入口（出せる人だけ）
  ctx.FUNERGY_PV = { cardShown: k => k !== 'exp' };
  ctx.canSubmitMileage = () => true; ctx.getMileageRequests = () => [{ employee: 'Me', date: '2026-11-02', purpose: '買い出し', status: '承認' }, { employee: 'X', date: '2026-11-03', purpose: 'x', status: '承認' }];
  h = ctx.mpReqCardHtml('Me');
  assert.doesNotMatch(h, /wr-myexp/); assert.match(h, /ガソリン代[\s\S]*onclick="go\('mileage'\)"[\s\S]*2026-11-02 買い出し/); assert.doesNotMatch(h, /事前経費申請/);
  ctx.canSubmitExpense = () => true; ctx.getExpenseRequests = () => [{ employee: 'Me', project: 'Party', total: 120, status: '申請中' }];
  h = ctx.mpReqCardHtml('Me'); assert.match(h, /事前経費申請[\s\S]*Party[\s\S]*\$120\.00[\s\S]*ガソリン代/);
  // 開けない画面のボタンは出さない（「画面の表示」などで紛失届の画面を開けない人）
  ctx._deny = ['lost_receipt']; h = ctx.mpReqCardHtml('Me'); assert.doesNotMatch(h, /data-mp-req="lost"/);
  ctx._ls.my_vacations = []; ctx.canSubmitExpense = () => false; ctx.canSubmitMileage = () => false;
  assert.equal(ctx.mpReqCardHtml('Me'), '', 'nothing to send → no card');
});

test('v1281: 評価履歴 stays (reviews and Tip Rate, mine only, escaped); its button opens Career Score only for people who can open it', () => {
  const { ctx } = blk();
  assert.match(ctx.mpEvalHistHtml('Me'), /評価履歴[\s\S]*査定と Tip Rate の履歴はまだありません/);
  ctx._ls.eval_history = [{ name: 'Me', pct: 5, step: 2, date: '2026-07-01', note: 'ok' }, { name: 'Other', pct: 9, step: 9, date: '2026-07-02' }];
  ctx._ls.tip_requests = [1, 2, 3, 4, 5].map(n => ({ name: 'Me', rate: n * 10, reason: n === 5 ? '<b>x</b>' : 'r' + n, status: n === 5 ? '申請中' : '承認' })).concat([{ name: 'Other', rate: 99, status: '承認' }]);
  let h = ctx.mpEvalHistHtml('Me');
  assert.match(h, /査定 5%/); assert.match(h, /STEP 2/); assert.doesNotMatch(h, /STEP 9|99%/);
  assert.deepEqual([...h.matchAll(/<span>(\d+)%/g)].map(m => m[1]), ['50', '40', '30', '20'], 'the 4 newest Tip Rate requests');
  assert.ok(h.includes('&lt;b&gt;x&lt;/b&gt;') && !h.includes('<b>x</b>'));
  assert.match(h, /onclick="go\('leadership'\)"/);
  ctx._deny = ['leadership']; assert.doesNotMatch(ctx.mpEvalHistHtml('Me'), /go\('leadership'\)/);
  ctx.curLang = 'en'; h = ctx.mpEvalHistHtml('Me'); assert.match(h, /Review history/); assert.match(h, /Tip Rate history/); assert.doesNotMatch(h, /査定|履歴/);
});

test('renderMypage: G1 (crew) and the store account keep the v1177 layout; everyone else gets the sections; the Staff ID card is a button on the name band (2A)', () => {
  assert.match(MYPAGE, /var _newF = curRole !== 'crew' && !\(typeof curStoreLogin !== 'undefined' && curStoreLogin\);/);
  assert.match(MYPAGE, /\$\{_newF\?`<button class="btn btn-sm mp-pass" onclick="openStaffPass\(\)">/);
  assert.match(MYPAGE, /if \(!_newF\) html \+= `<div class="card" style="display:flex;align-items:center;gap:10px;padding:12px;cursor:pointer" onclick="openStaffPass\(\)">/);
  assert.match(MYPAGE, /if \(_newF\) html \+= _ms\(5,20\);[^\n]*\n\s*try \{ if \(!window\.FUNERGY_PV \|\| FUNERGY_PV\.cardShown\('times'\)\) html \+= timesCardHtml\(\)/);
  // 管理者の側（G4 以上・本部）：申請・会社から・評価履歴
  const mg = MYPAGE.slice(MYPAGE.indexOf('  if (!isCrewView) {\n    /* v1203'), MYPAGE.indexOf("    return mpSecLayout(html) + legalLinksHtml('mypage');") + 30);
  assert.ok(mg.length > 100);
  assert.match(mg, /html \+= _ms\(2,10\) \+ mpReqCardHtml\(me\);/);
  assert.match(mg, /_ms\(4,80\) \+ mpEvalHistHtml\(me\)/);
  assert.doesNotMatch(mg.replace(/\/\*[\s\S]*?\*\//g, ''), /mpLayout\(html, true\)/);
  // スタッフの側（G2・G3）は段・G1 は mpLayout
  assert.match(MYPAGE, /return mpSecLayout\(html\) \+ legalLinksHtml\('mypage'\);[^\n]*\n  \}\n  html = mpLayout\(html\);/);
  assert.equal((MYPAGE.match(/mpEvalHistHtml\(me\)/g) || []).length, 1, '評価履歴: the same people as before (it was a card of the Personal Growth Dashboard); staff see it in Career Score');
  for (const name of ["t('今月の勤怠記録',", "t('Your Skill Progress',"]) assert.ok(MYPAGE.includes(name), '7B: ' + name);
});

test('v1281: 今日やること・Personal Growth Dashboard・休暇の申請・相談 are gone from My Page, and nothing is read for them in the background', () => {
  const bare = (BLK + MYPAGE).replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(bare, /mpTodayHtml|mpTodayPaint|wrMyTodayHtml|wrGoTodo|renderPGD|Personal Growth Dashboard|growthhub|go\('vacation'\)|dev_nominations|openVacationModal/);
  for (const n of ['mpTodayHtml', 'mpTodayPaint', 'mpTodayRow', 'renderPGD', 'wrMyTodayHtml', 'wrGoTodo']) assert.ok(!html.includes('function ' + n + '('), n);
  assert.doesNotMatch(html, /wrMyTodayHtml\s*=|wrGoTodo\s*=/);
});
