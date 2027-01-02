// v1287：マイページのセルフレビュー（2026 Q4 の自己評価）と自分の結果の、評価表の文の英語。合成データだけ（本番につながない）。
//   node --test tests/self-review-en-v1287.test.mjs
// 見ること：
//   1. 英語（careerscore/cs-q4-en-v1.json）が評価表（cs-q4-v1.json）の全部の文にある・番号と等級と用語が落ちていない・index.html の中身が作り直したものと同じ
//   2. 抜け・日本語が変わった・日本語が残る・行の数が違う・同じ日本語に 2 つの英語、は入れる前に止まる
//   3. 本人の画面：全部の評価表・型・状態で、英語を選ぶと日本語が残らない（人が書いた文はそのまま）。日本語の画面・評価する人の画面は変わらない・送る中身は同じ
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { block, compact, gen, problems, rows, BEGIN, END } from '../scripts/gen-index-csq4-en.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rd = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const src = rd('index.html'), M = JSON.parse(rd('careerscore/cs-q4-v1.json')), EN = JSON.parse(rd('careerscore/cs-q4-en-v1.json'));
const JP = /[\u3000-\u30ff\u3400-\u9fff\uff00-\uffef]/;
const copy = (x) => JSON.parse(JSON.stringify(x));
const between = (a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i + a.length); assert.ok(i >= 0 && j > i, a); return src.slice(i + a.length, j); };
const CSQ4 = between('/* ==== FUNERGY_CSQ4 gen begin ==== */', '/* ==== FUNERGY_CSQ4 gen end ==== */'), CS4 = between('/* ==== FUNERGY_CS4 begin ==== */', '/* ==== FUNERGY_CS4 end ==== */'), ENB = between(BEGIN, END);

/* ---------------------------------------------------------------- 1. 英語の中身 */
test('every text of the 2026 Q4 forms that a person can see has English, and index.html holds exactly what the script makes', () => {
  assert.deepEqual(problems(M, EN), []);
  assert.equal(gen(), src, 'run node scripts/gen-index-csq4-en.mjs');
  const all = rows(M, EN), n = (s) => M.systems[s].items.length;
  assert.deepEqual([n('G'), n('S_CHEF'), n('S_OFFICE'), n('PREP')], [122, 52, 46, 11]);
  assert.equal(all.filter((r) => r.item).length, 122 + 52 + 46 + 11 + 3);
  // 入れた形（同じ日本語の英語は 1 回だけ）から、全部の文の英語が引ける
  const c = compact(M, EN), D = new Map();
  Object.keys(c.scale).forEach((k) => D.set(M.scale[k], c.scale[k])); Object.entries(c.types).forEach(([k, v]) => D.set(k, v));
  for (const r of all) if (r.sys) { const a = (r.cat ? c.systems[r.sys].cats[r.cat] : c.systems[r.sys].items[r.item]) || []; r.ja.forEach((ja, i) => { if (a[i]) { assert.ok(!D.has(ja), 'once: ' + ja.slice(0, 20)); D.set(ja, a[i]); } }); }
  for (const r of all) r.ja.forEach((ja, i) => { if (ja) assert.equal(D.get(ja), r.en[i], r.key); });
});

test('the English keeps the item numbers, grades, terms and the Key points / Example form of the Japanese', () => {
  const ids = (s) => [...new Set(s.match(/(?<![A-Za-z0-9-])(?:\d\d-\d\d|(?:CF|(?:OF|AC|HR)-[A-Z])-\d\d)/g) || [])].sort();
  const grades = (s) => [...new Set(s.match(/(?<![A-Za-z0-9-])[GS][1-6](?!\d)/g) || [])].sort();
  const range = { '08-07': '08-01〜07', 'CF-31': 'CF-29〜31', 'CF-08': 'CF-05〜08' };   // 日本語では「〜07」のように後ろの番号だけ
  const terms = ['KPI', 'KGI', 'Food Cost', 'Labor', 'POS', 'Toast', 'Tip Rate', 'QSC', 'Google', 'Food Handler', 'Kitchen Leader', 'Head Chef', 'Opening', 'Closing', 'Office', 'FL', 'AI', 'Prep', 'AM'];
  for (const r of rows(M, EN)) r.ja.forEach((ja, i) => {
    const en = r.en[i], at = r.key + '#' + i; if (!ja) return;
    const a = ids(ja), b = ids(en);
    assert.deepEqual(a.filter((x) => !b.includes(x)), [], at + ': a number is missing');
    assert.deepEqual(b.filter((x) => !a.includes(x) && !(range[x] && ja.includes(range[x]))), [], at + ': a number that the Japanese does not have');
    assert.deepEqual(grades(en), grades(ja), at + ': grades');
    for (const t of terms) { const re = new RegExp('(?<![A-Za-z])' + t + 's?(?![A-Za-z])'); if (re.test(ja)) assert.match(en, re, at + ': ' + t); }
    assert.equal(en.includes('Key points:'), ja.includes('確認の要点：'), at); assert.equal(en.includes('Example:'), ja.includes('例：'), at);
    for (const [j, e] of [['重複', /twice|duplicat|double/i], ['承認', /approv/i], ['必須', /required/i], ['のみ対象', /only/i]]) if (ja.includes(j)) assert.match(en, e, at + ': ' + j);
  });
});

test('the script stops before embedding when the English is missing, out of date, half translated or ambiguous', () => {
  const broke = (f) => { const m = copy(M), e = copy(EN); f(m, e); return problems(m, e).join('\n'); };
  assert.match(broke((m, e) => { delete e.systems.G.items['01-01'].desc; }), /G:01-01: no English/);
  assert.match(broke((m, e) => { delete e.systems.S_CHEF.items['CF-08']; }), /S_CHEF:CF-08: no English/);
  assert.match(broke((m) => { m.systems.S_OFFICE.items[20].detail += '追加の条件。'; }), /S_OFFICE:.*the Japanese changed/);
  assert.match(broke((m) => { m.scale['2'] = '別の基準'; }), /scale: the Japanese changed/);
  assert.match(broke((m, e) => { e.systems.G.items['02-04'].name += '（確認）'; }), /G:02-04: Japanese left/);
  assert.match(broke((m, e) => { e.systems.G.items['01-16'].desc = e.systems.G.items['01-16'].desc.replace('\n', ' '); }), /G:01-16: the number of lines differs/);
  assert.match(broke((m, e) => { e.systems.S_CHEF.items['01-01'].name = 'Another name'; }), /S_CHEF:01-01: the same Japanese has two English texts/);
  assert.match(broke((m, e) => { e.systems.G.items['99-99'] = { name: 'x' }; }), /G item 99-99: not in the form/);
  assert.match(broke((m, e) => { e.basedOn = 'X'; }), /basedOn/);
  assert.match(broke((m, e) => { delete e.types['店長']; }), /type:店長: no English/);
  assert.ok(block().startsWith(BEGIN) && block().endsWith(END) && !/<\/script/i.test(block()));
});

/* ---------------------------------------------------------------- 2. 画面（vm・答えは偽物） */
const settle = async (n = 10) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
function app(lang, me, o = {}) {
  const c = { curUserName: o.user || 'Sam Crew', curRole: o.role || 'crew', curRealRole: o.role || 'crew', curStoreLogin: null, curPage: o.page || 'mypage', _ssGen: 1, curLang: lang,
    console, Intl, Date, JSON, Math, Promise, Object, Array, String, Number, BigInt, RegExp, Error, Map, isFinite, calls: [], toasts: [], asks: [], confirms: [] };
  c.window = c; c.bizToday = () => '2027-01-02'; c.t = (ja, en) => (c.curLang === 'en' && en != null ? en : ja);
  c.showToast = (m) => c.toasts.push(m); c.confirm = (m) => { c.confirms.push(m); return true; }; c.askInput = async (x) => { c.asks.push(x); return 'typed'; };
  c.setTimeout = () => 0; c.clearTimeout = () => {}; c.matchMedia = () => ({ matches: false }); c.addEventListener = () => {};
  c.document = { getElementById: () => null, addEventListener: () => {}, activeElement: null, visibilityState: 'visible' };
  for (const f of ['renderPage', 'go', 'setLssView', 'doLogout']) c[f] = () => {};
  c.ssCall = async (p) => { c.calls.push(copy(p)); const r = o.reply && o.reply(p); return r || (p.action === 'cs4_me' ? { ok: true, j: copy(me) } : p.action === 'cs4_roster' ? { ok: true, j: { rows: [] } } : { status: 400, error: 'bad_value' }); };
  vm.createContext(c); vm.runInContext(CSQ4, c); if (o.en !== false) vm.runInContext(o.en || ENB, c); vm.runInContext(CS4, c);
  return c;
}
const vis = (h) => { const at = [...h.matchAll(/\s(?:title|placeholder|aria-label)="([^"]*)"/g)].map((m) => m[1]); return (h.replace(/<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]*>/g, '\n') + '\n' + at.join('\n')).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&'); };
const WROTE = ['本人が書いた文A', '評価する人の文B', '改装のため', '役割に無い'];
/* 日本語が残っている所（人が書いた文と、番号の中の「／」は除く） */
const left = (h) => [...new Set(vis(h).split('\n').map((x) => WROTE.reduce((s, w) => s.split(w).join(''), x).replace(/／(?=(?:HR|AC|OF)-)/g, '/').trim()).filter((x) => JP.test(x)))];
const FORMS = [];
for (const [g, w] of Object.entries(M.systems.G.weights)) if (g !== 'G1') for (const t of Object.keys(w)) FORMS.push({ system: 'G', grade: g, type: t });
for (const s of ['S_CHEF', 'S_OFFICE']) for (const g of Object.keys(M.systems[s].weights)) FORMS.push({ system: s, grade: g, type: '' });
const PREP = { system: 'PREP', grade: '', type: '' };
const idsOf = (s) => M.systems[s].items.map((x) => x.id);
const base = (a, x) => Object.assign({ period: { quarter: '2026-Q4' }, version: M.version, state: 'none', stage: 'self', assign: Object.assign({ ver: 1 }, a), self: { need: a.system !== 'PREP', open: null }, published: null, open: null, past: [], reqs: [], hist: [] }, x);
const draft = (a) => base(a, { self: { need: true, open: { id: 5, self_ver: 1, state: 'draft', system: a.system, missing: idsOf(a.system).slice(1), entries: { [idsOf(a.system)[0]]: { status: 'SCORED', score: 2, evidence: WROTE[0] } } } } });
function shared(a) {   // 全部の項目の名前がどれかの一覧に出る結果
  const s = M.systems[a.system], it = {}, pick = (k) => s.items.filter((x, i) => i % 4 === k).map((x) => ({ id: x.id, name: x.name }));
  s.items.forEach((x, i) => { it[x.id] = [{ status: 'UNASSIGNED', unassignedReason: WROTE[1], feedbackComment: WROTE[1] }, { status: 'NOT_APPLICABLE', naReasonType: 'COMPANY_UNASSIGNED_THIS_PERIOD', naReason: WROTE[2], periodFrom: '2026-10-01', periodTo: '2026-10-31' }, { status: 'NOT_APPLICABLE', naReasonType: 'ROLE_NOT_APPLICABLE', naReason: WROTE[3] }, { status: 'SCORED', score: 2, feedbackComment: WROTE[1] }][i % 4]; });
  const r = a.system === 'PREP' ? { score: { display: '66.7' }, counts: { scored: 5, na: 3, unassessed: 1 }, quality: s.quality.map((q, i) => ({ id: q.id, name: q.name, state: ['clear', 'not_clear', 'unconfirmed'][i] })), measure: { speed: { display: '1.2' }, range: { display: '0.8' } }, pay: { step: 'P3', wageUsd: 19 } }
    : { total: { display: '71.2' }, base: 65, baseMet: true, minimum: { overall: 'not_met' }, counts: { scored: 9, unassigned: 3, naRole: 2, naCompany: 2, unassessed: 1 }, categories: s.categories.map((k) => ({ key: k.key, name: k.name, weight: 10, score: { display: '7.0' } })), unassignedList: pick(0), roleNaList: pick(2) };
  return Object.assign({ rev: 2, items: it, feedback: { good: WROTE[1], improve: WROTE[1], next: WROTE[1] }, result: r }, a);
}
const reqs = (a) => [{ id: 1, status: 'open', kind: 'not_assigned', item_id: idsOf(a.system)[0], note: WROTE[0], created_at: '2026-12-01T01:00:00Z' }];
const pubMe = (a) => { const sh = shared(a), r = { rev: 2, system: a.system, grade: a.grade, type: a.type, shared: sh }; return base(a, { state: 'published', stage: 'published', published: Object.assign({ id: 41, version: M.version, confirmed_at: '2026-12-20T21:00:00Z', confirmed_by_name: 'Gina' }, r), past: [Object.assign({ id: 40, closed_at: '2026-12-10T00:00:00Z' }, r)], reqs: reqs(a) }); };
const shMe = (a) => base(a, { state: 'shared', stage: 'approval', open: Object.assign({ id: 61, rev: 2, shared: shared(a) }, a), reqs: reqs(a) });
async function openForm(c) { c.FUNERGY_CS4.on(); await settle(); c.FUNERGY_CS4.h.selfOpen(); await settle(); return c.FUNERGY_CS4.myCardHtml(); }

test('self-review in English: every form and type shows its items, descriptions, standards, categories, 0–3 labels and messages with no Japanese left', async () => {
  assert.equal(FORMS.length, 9 + 6 + 6);
  for (const a of FORMS) {
    const at = JSON.stringify(a), c = app('en', draft(a)), h = await openForm(c), v = vis(h), x = EN.systems[a.system];
    assert.deepEqual(left(h), [], at);
    for (const it of M.systems[a.system].items) for (const f of ['name', 'desc', 'detail']) if (it[f]) assert.ok(v.includes(x.items[it.id][f]), at + ' ' + it.id + ' ' + f);
    for (const k of Object.values(x.categories)) assert.ok(v.includes(k.name), at + ' ' + k.name);
    for (const s of Object.values(EN.scale)) assert.equal(v.split(s).length - 1, M.systems[a.system].items.length, at + ' ' + s);
    if (a.type) assert.ok(v.includes(a.grade + ' · ' + EN.types[a.type]), at + ' type');
    assert.ok(v.includes(WROTE[0]), 'what the person wrote stays as written');
    await c.FUNERGY_CS4.h.selfSubmit(); await settle();
    assert.deepEqual(c.toasts, ['Some items are not filled in (use the list below)'], at);
    assert.deepEqual(left(c.FUNERGY_CS4.myCardHtml()), [], at + ' after submitting too early');
  }
  const g1 = app('en', base({ system: 'G', grade: 'G1', type: 'Kitchen中心' }, { self: { need: false } })); await openForm(g1);
  assert.deepEqual(g1.toasts, ['This form has no self-review (G1 / Prep)']);
});

test('own result in English: categories, not assigned, not applicable, comments, requests, earlier versions and Prep quality have no Japanese left', async () => {
  for (const a of [...FORMS.filter((x) => ['G2', 'G6', 'S2'].includes(x.grade)), PREP]) for (const me of [pubMe(a), shMe(a)]) {
    const at = JSON.stringify(a) + ' ' + me.state, x = EN.systems[a.system];
    for (const page of ['mypage', 'leadership']) {
      const c = app('en', me, { page }), F = c.FUNERGY_CS4; F.on(); await settle();
      const hs = [F.myCardHtml()]; if (page === 'leadership') for (const t of ['fb', 'hist']) { F.h.tab(t); await settle(); hs.push(F.pageHtml()); }
      for (const h of hs) assert.deepEqual(left(h), [], at + ' ' + page);
      const v = vis(hs[0]);
      // コメントのある項目・任されていない・非該当の名前（Prep はコメントの項目と出来ばえ）
      M.systems[a.system].items.forEach((it, i) => { if (a.system !== 'PREP' || i % 4 === 3) assert.ok(v.includes(x.items[it.id].name), at + ' ' + it.id); });
      if (a.system === 'PREP') for (const q of M.systems.PREP.quality) assert.ok(v.includes(q.id + ' ' + x.items[q.id].name), q.id);
      else for (const k of Object.values(x.categories)) assert.ok(v.includes(k.name), at + ' ' + k.name);
      assert.ok(v.includes(WROTE[1]), 'what the assessor wrote stays as written');
    }
  }
  const a = FORMS[0], c = app('en', shMe(a)), F = c.FUNERGY_CS4; F.on(); await settle();
  await F.h.req(Number(F.myCardHtml().match(/FUNERGY_CS4\.h\.req\((\d+)\)/)[1]));
  assert.ok(c.asks[0].hint.includes(EN.systems.G.items['01-05'].name), c.asks[0].hint);   // 01-01 はもう見直しを希望した（答え待ち）ので、最初のボタンは次の任されていない項目 assert.ok(!JP.test(c.asks[0].title + c.asks[0].hint + c.asks[0].label));
});

test('Japanese stays as it was, also right after switching back; what is sent does not depend on the language', async () => {
  for (const a of [...FORMS.filter((x) => ['G3', 'S3'].includes(x.grade)), PREP]) for (const me of [draft, pubMe, shMe].filter((f) => f !== draft || a.system !== 'PREP').map((f) => f(a))) {
    const on = app('ja', me), off = app('ja', me, { en: false }), sw = app('en', me);
    const A = me.state === 'none' ? await openForm(on) : (on.FUNERGY_CS4.on(), await settle(), on.FUNERGY_CS4.myCardHtml()), B = me.state === 'none' ? await openForm(off) : (off.FUNERGY_CS4.on(), await settle(), off.FUNERGY_CS4.myCardHtml());
    assert.equal(A, B, JSON.stringify(a) + ' ' + me.state);
    const S0 = me.state === 'none' ? await openForm(sw) : (sw.FUNERGY_CS4.on(), await settle(), sw.FUNERGY_CS4.myCardHtml());
    assert.notEqual(S0, A); sw.curLang = 'ja'; assert.equal(sw.FUNERGY_CS4.myCardHtml(), A, 'switched back');
  }
  const sent = {};
  for (const lang of ['ja', 'en']) {
    const a = FORMS[0], n = idsOf('G').length, reply = (p) => (p.action === 'cs4_self_save' ? { ok: true, j: { self_ver: p.expect + 1, at: '2027-01-02T20:00:00Z', missing: [] } } : p.action === 'cs4_self_submit' ? { ok: true, j: {} } : null);
    const c = app(lang, draft(a), { reply }); await openForm(c); const F = c.FUNERGY_CS4;
    for (let i = 1; i < n; i++) F.h.selfSt(i, i % 4);
    F.h.selfSt(7, -1); F.h.selfTx(7, WROTE[0], 1); await F.h.selfSubmit(); await settle();
    sent[lang] = c.calls.filter((p) => /^cs4_self_/.test(p.action)); assert.equal(c.confirms.length, 1); assert.equal(JP.test(c.confirms[0]), lang === 'ja');
  }
  assert.ok(sent.ja.length === 2 && Object.keys(sent.ja[0].entries).length === idsOf('G').length - 1);
  assert.deepEqual(sent.en, sent.ja);
});

test('screens for assessors are the same with and without the English (Japanese, in both languages)', async () => {
  const ALL = { start: true, edit: true, share: true, submit: true, confirm: true, return: true, cancel: true, reeval: true, assign: true, return_self: true, answer: true };
  for (const a of [FORMS[0], FORMS.find((x) => x.system === 'S_CHEF'), FORMS.find((x) => x.system === 'S_OFFICE'), PREP]) for (const lang of ['ja', 'en']) {
    const s = shared(a), ev = Object.assign({ id: 91, rev: 3, ver: 7, status: 'draft', version: M.version, entries: s.items, feedback: {}, self_state: 'submitted', self_ver: 2, self_entries: s.items, self_submitted_at: '2026-12-01T20:00:00Z' }, a);
    const row = { emp: 'E5', name: 'Gail Second', store: 'S1', title: '', role: 'crew', grade: a.grade || 'G1', out: false, suggest: null, assign: Object.assign({ ver: 1 }, a), open: Object.assign({ id: 91, rev: 3, status: 'draft', at: '2026-12-01T20:00:00Z' }, a), published: null, reqs: reqs(a), can: ALL };
    const reply = (p) => (p.action === 'cs4_roster' ? { ok: true, j: { rows: [row] } } : p.action === 'cs4_get' ? { ok: true, j: { period: { quarter: '2026-Q4' }, version: M.version, person: { emp: 'E5', name: 'Gail Second', store: 'S1' }, assign: Object.assign({ ver: 1 }, a), evals: [ev], reqs: reqs(a), log: [{ at: '2026-12-01T20:00:00Z', action: 'request', by_name: 'x', detail: { kind: 'not_assigned', item: idsOf(a.system)[0] } }], can: ALL } } : null);
    const out = [];
    for (const en of [ENB, false]) {
      const c = app(lang, base(a, { assign: null, self: null }), { user: 'Gina Manager', role: 'gm', page: 'leadership', reply, en }), F = c.FUNERGY_CS4;
      F.on(); await settle(); F.bonusRow({ id: 'E5', name: 'Gail Second' }, '2026-Q4'); await settle();
      const list = F.pageHtml(); F.h.open(Number(list.match(/FUNERGY_CS4\.h\.open\((\d+)\)/)[1])); await settle(); out.push(list + F.pageHtml());
    }
    assert.equal(out[0], out[1], JSON.stringify(a) + ' ' + lang); assert.ok(out[0].includes(M.systems[a.system].items[0].name), 'the assessor sees the Japanese item');
  }
});

test('text without English stays in Japanese: a name that is not in the form, or a form of another version', async () => {
  const a = FORMS[0], me = pubMe(a); me.published.shared.result.unassignedList[0].name = '前の版の項目名';
  const c = app('en', me); c.FUNERGY_CS4.on(); await settle(); const v = vis(c.FUNERGY_CS4.myCardHtml());
  assert.ok(v.includes('前の版の項目名')); assert.ok(v.includes(EN.systems.G.items['01-02'].name));
  const old = app('en', draft(a), { en: ENB.replace('"basedOn":"CAREER_2026_Q4_V1"', '"basedOn":"CAREER_2099"') }); const h = vis(await openForm(old));
  assert.ok(h.includes(M.systems.G.items[0].name) && !h.includes(EN.systems.G.items['01-01'].name));
});

test('the language buttons on My page also redraw the menu', () => {
  for (const l of ['ja', 'en']) assert.ok(src.includes(`onclick="setLang('${l}');buildNav();renderPage('mypage')"`), l);
});
