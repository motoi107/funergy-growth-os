// v1267（UI案116 の段階①）：アプリの使われ方の記録（index.html の FUNERGY_USAGE をそのまま VM で動かす）。合成データだけ（名前は架空）。
// 区切り・操作なし・読む画面・見えなくなる・スリープ・2 つのタブ・ログアウト・人の切り替え・店の共有ログイン・送る形・スイッチ OFF・端末にためる。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const A = '/* ==== FUNERGY_USAGE begin ==== */', B = '/* ==== FUNERGY_USAGE end ==== */';
const code = html.slice(html.indexOf(A), html.indexOf(B) + B.length);
const T0 = Date.parse('2027-01-06T09:00:00-10:00');
const MIN = 60e3;

function bus() { const subs = []; return class BC { constructor() { this.onmessage = null; subs.push(this); } postMessage(d) { for (const s of subs) if (s !== this && s.onmessage) s.onmessage({ data: d }); } close() {} }; }
function tab({ BC = bus(), store = new Map(), clock = { t: T0 }, on = true, answer = () => ({ status: 200, body: { ok: true, saved: 1 } }) } = {}) {
  const doc = { visibilityState: 'visible', L: {}, addEventListener(n, f) { (this.L[n] = this.L[n] || []).push(f); } };
  const sent = [];
  const ctx = {
    document: doc, navigator: { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)', maxTouchPoints: 0 },
    localStorage: { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k),
      get length() { return store.size; }, key: i => [...store.keys()][i] ?? null },
    BroadcastChannel: BC, crypto: globalThis.crypto, Math, JSON, Object, Promise, Uint8Array, String, Number, Array,
    setInterval: () => 1, clearInterval: () => {}, setTimeout: () => 1, clearTimeout: () => {},
    SUPABASE_URL: 'https://db.test', SUPABASE_ANON: 'anon', APP_VERSION: '1267',
    supaHeaders: () => ({ apikey: 'anon', Authorization: 'Bearer anon', 'Content-Type': 'application/json' }),
    curRole: null, curStoreLogin: false, curPage: 'dashboard', curStore: null, loginPerson: null, curUserName: null, _hwSession: null, budgetTab: 'daily',
    fetch: async (url, o) => { sent.push({ url, keepalive: o.keepalive, body: JSON.parse(o.body) }); const a = await answer(o); if (a === 'net') throw new Error('net'); return { status: a.status, json: async () => a.body }; },
  };
  ctx.window = ctx;
  ctx.addEventListener = (n, f) => { (doc.L['win:' + n] = doc.L['win:' + n] || []).push(f); };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  const U = ctx.FUNERGY_USAGE;
  U.now = () => clock.t;
  U._t.st.lastTick = clock.t;
  if (on) { U._t.st.on = true; U._t.st.pid = 1; }   // 記録が始まっていると分かっている（期間 1）。hello の試験は on: false で
  const fire = n => { for (const f of doc.L[n] || []) f({}); };
  const tick = () => U._t.tick();
  const run = ms => { const end = clock.t + ms; while (clock.t + 15e3 <= end) { clock.t += 15e3; tick(); } clock.t = end; };
  const login = (id, o = {}) => Object.assign(ctx, { curRole: o.role || 'crew', curStoreLogin: false, loginPerson: { id, name: o.name || 'Cam Crew' }, curUserName: o.name || 'Cam Crew', _hwSession: 'tok-' + id, curPage: o.page || 'mypage', curStore: o.store ?? 'S1' });
  const segs = () => JSON.parse(JSON.stringify(U._t.st.q.map(i => i.s)));
  const stored = () => [...store.keys()].filter(k => k.startsWith('_usage_q_v1/'));
  const flushAll = async () => { await U._t.flush(false); await new Promise(r => setImmediate(r)); };
  return { ctx, U, doc, fire, tick, run, login, segs, stored, sent, clock, store, BC, flushAll, st: U._t.st };
}
const secs = ss => ss.reduce((a, s) => a + (s.e - s.s), 0) / 1000;

test('店の共有ログイン（店の PIN）・ログインしていない・審査用（デモ）では何も記録しない・送らない', async () => {
  const t = tab();
  Object.assign(t.ctx, { curRole: 'sl', curStoreLogin: true, curUserName: 'Store One', curStore: 'S1', _hwSession: 'tok-store', curPage: 'store_cmd' });
  t.fire('pointerdown'); t.run(6 * MIN);
  assert.equal(t.segs().length, 0); assert.equal(t.sent.length, 0);
  const d = tab();
  d.login('E8'); d.ctx.fgReviewDemo = () => true;
  d.fire('pointerdown'); d.run(6 * MIN);
  assert.equal(d.segs().length, 0); assert.equal(d.sent.length, 0);
  const n = tab();
  n.fire('pointerdown'); n.run(6 * MIN);
  assert.equal(n.segs().length, 0);
});

test('画面・中のタブ・見ている店が変わったら区切る（閲覧は画面とタブが変わったときだけ）・描き直しでは区切らない・1 秒未満は捨てる', () => {
  const t = tab();
  t.login('E8');
  t.fire('pointerdown');
  t.run(30e3); t.tick(); t.tick();                                  // 描き直し・見張り：何もしない
  assert.equal(t.segs().length, 0);
  t.clock.t += 30e3; t.ctx.curPage = 'budget'; t.ctx.budgetTab = 'daily'; t.fire('click');
  t.clock.t += 60e3; t.ctx.budgetTab = 'setup'; t.fire('click');
  t.clock.t += 60e3; t.ctx.curStore = 'S2'; t.fire('click');        // 店だけ変わる：区切るが閲覧は増やさない
  t.clock.t += 60e3; t.ctx.curPage = 'tasks'; t.fire('click');
  t.clock.t += 500; t.ctx.curPage = 'mypage'; t.fire('click');      // ワークセンターは 0.5 秒：捨てる
  const s = t.segs();
  assert.deepEqual(s.map(x => [x.p, x.t, x.vs, x.how, x.nv, (x.e - x.s) / 1000]), [
    ['mypage', '', 'S1', 'nav', true, 60], ['budget', 'daily', 'S1', 'nav', true, 60], ['budget', 'setup', 'S1', 'nav', true, 60],
    ['budget', 'setup', 'S2', 'nav', false, 60]]);
  assert.ok(s[0].ns && !s[1].ns, '最初の区間だけ利用の始まり');
  assert.equal(t.st.seg.p, 'mypage');
  assert.equal(t.st.seg.nv, true, '0.5 秒の画面を捨てても、前の画面と違えば閲覧');
  assert.ok(s.every(x => x.dv === 'pc' && x.sh === 'web' && /^[0-9a-f]{32}$/.test(x.id)));
});

test('操作なし 5 分で止める（最後の操作の 5 分後）・読む画面は 10 分・長い区間は 5 分ごとに区切る（閲覧は増やさない）', () => {
  const t = tab();
  t.login('E8');
  t.fire('pointerdown');
  t.run(2 * MIN); t.fire('scroll');                                  // 2 分後にスクロール
  t.run(9 * MIN);
  const s = t.segs();
  assert.equal(secs(s), 7 * 60, '2 分＋5 分');
  assert.deepEqual(s.map(x => x.how), ['cont', 'idle']);
  assert.deepEqual(s.map(x => x.nv), [true, false]);
  const r = tab();
  r.login('E8', { page: 'crew_handbook' });
  r.fire('pointerdown'); r.run(14 * MIN);
  assert.equal(secs(r.segs()), 10 * 60, 'Handbook は 10 分');
});

test('見えなくなったら止めてすぐ送る（keepalive）・戻ったら新しい区間（同じ画面なら閲覧は増やさない）', async () => {
  const t = tab();
  t.login('E8');
  t.fire('pointerdown'); t.run(2 * MIN);
  t.doc.visibilityState = 'hidden'; t.fire('visibilitychange');
  await new Promise(r => setImmediate(r));
  assert.equal(t.sent.length, 1);
  assert.equal(t.sent[0].keepalive, true);
  assert.deepEqual(t.sent[0].body.segs.map(x => [x.how, (x.e - x.s) / 1000]), [['hidden', 120]]);
  t.run(10 * MIN);                                                     // 見えないあいだ：何も数えない
  t.doc.visibilityState = 'visible'; t.fire('visibilitychange'); t.run(MIN);
  t.ctx.curPage = 'budget'; t.fire('click');
  const last = t.segs();
  assert.deepEqual(last.map(x => [x.p, x.nv, (x.e - x.s) / 1000]), [['mypage', false, 60]]);
});

test('スリープ（見張りの時計が 1 分以上飛ぶ）：飛ぶ前の時刻で止める・戻っても操作があるまで数えない', () => {
  const t = tab();
  t.login('E8');
  t.fire('pointerdown'); t.run(60e3);
  t.clock.t += 40 * MIN; t.tick();
  assert.deepEqual(t.segs().map(x => [x.how, (x.e - x.s) / 1000]), [['sleep', 60]]);
  t.run(2 * MIN);
  assert.equal(t.segs().length, 1, '操作が無いので新しい区間は無い');
  t.fire('pointerdown'); t.run(MIN); t.ctx.curPage = 'budget'; t.fire('click');
  const s = t.segs();
  assert.equal(s.length, 2);
  assert.equal(s[1].ns, true, '40 分あいたので新しい利用');
});

test('スリープのあと見張りより先に操作・表示が来たとき：前の区間は飛ぶ前で止め、戻ってからの区間は数える', () => {
  const t = tab();
  t.login('E8');
  t.fire('pointerdown'); t.run(60e3);
  t.clock.t += 3 * MIN; t.fire('pointerdown');                          // 3 分スリープ → 見張りより先にタップ
  t.run(2 * MIN); t.ctx.curPage = 'budget'; t.fire('click');
  assert.deepEqual(t.segs().map(x => [x.how, (x.e - x.s) / 1000, x.nv]), [['sleep', 60, true], ['nav', 120, false]]);
  const h = tab();                                                       // 見えないあいだ見張りが止まっていたタブに戻る
  h.login('E8');
  h.fire('pointerdown'); h.run(60e3);
  h.doc.visibilityState = 'hidden'; h.fire('visibilitychange');
  h.clock.t += 2 * 3600e3;
  h.doc.visibilityState = 'visible'; h.fire('visibilitychange');
  h.run(2 * MIN); h.ctx.curPage = 'budget'; h.fire('click');
  assert.deepEqual(h.segs().map(x => [x.how, (x.e - x.s) / 1000]), [['hidden', 60], ['nav', 120]]);
});

test('同じ端末で 2 つのタブ：最後に操作した 1 つだけが数える', () => {
  const BC = bus(), store = new Map(), clock = { t: T0 };
  const a = tab({ BC, store, clock }), b = tab({ BC, store, clock });
  a.login('E8'); b.login('E8', { page: 'budget' });
  a.fire('pointerdown'); a.run(2 * MIN);
  b.st.lastTick = clock.t;                                              // B の見張りも動いていた
  b.fire('pointerdown');                                                // B を操作 → A は止まる
  b.run(MIN); a.run(0); a.tick();
  assert.deepEqual(a.segs().map(x => [x.how, (x.e - x.s) / 1000]), [['other', 120]]);
  b.ctx.curPage = 'mypage'; b.fire('click');
  assert.deepEqual(b.segs().map(x => [x.p, (x.e - x.s) / 1000]).slice(-1), [['budget', 60]]);
  assert.equal(a.st.seg, null, 'A は操作されるまで数えない');
});

test('ログアウト：印を消す前に区間を閉じてその人の印で送る（keepalive）。送れなければ端末に残し、別の人では送らず、同じ人がまたログインしたら送る', async () => {
  let fail = true;
  const store = new Map(), clock = { t: T0 };
  const t = tab({ store, clock, answer: () => (fail ? 'net' : { status: 200, body: { ok: true, saved: 1 } }) });
  t.login('E8');
  t.fire('pointerdown'); t.run(3 * MIN);
  await t.U.logout();
  assert.equal(t.sent.length, 1);
  assert.equal(t.sent[0].body.pin_session, 'tok-E8');
  assert.equal(t.sent[0].keepalive, true);
  assert.deepEqual(t.sent[0].body.segs.map(x => x.how), ['logout']);
  Object.assign(t.ctx, { curRole: null, loginPerson: null, curUserName: null, _hwSession: null });   // ここで doLogout が印を消す
  assert.equal(t.segs().length, 1, '送れなかった分は残す');
  assert.equal(t.stored().length, 1, '1 区間ずつの名前で端末に残す');
  fail = false;
  t.login('E12', { name: 'Moe Crew' });
  t.fire('pointerdown'); t.run(MIN); t.ctx.curPage = 'budget'; t.fire('click');
  await t.flushAll();
  const e12 = t.sent.filter(x => x.body.pin_session === 'tok-E12');
  assert.equal(e12.length, 1);
  assert.equal(e12[0].body.segs.length, 1, 'E8 の分は E12 の印で送らない');
  assert.equal(t.sent.filter(x => x.body.pin_session === 'tok-E8').length, 1);
  assert.equal(t.segs().length, 1, 'E8 の分は残っている');
  await t.U.logout(); Object.assign(t.ctx, { curRole: null, loginPerson: null, _hwSession: null, curUserName: null });
  // 開き直したあと（同じ端末・メモリは空）に E8 がまたログイン
  const t2 = tab({ store, clock });
  t2.login('E8'); t2.fire('pointerdown');
  await t2.flushAll();
  const again = t2.sent.filter(x => x.body.pin_session === 'tok-E8');
  assert.equal(again.length, 1);
  assert.deepEqual(again[0].body.segs.map(x => x.how), ['logout']);
  assert.equal(t2.segs().length, 0);
});

test('人の切り替え（ログアウトを通らない）：区切って新しい利用にする', () => {
  const t = tab();
  t.login('E8'); t.fire('pointerdown'); t.run(MIN);
  t.login('E12', { name: 'Moe Crew' }); t.fire('pointerdown'); t.run(MIN); t.ctx.curPage = 'budget'; t.fire('click');
  const s = t.segs();
  assert.deepEqual(s.map(x => [x.how, x.ns]), [['switch', true], ['nav', true]]);
  assert.notEqual(t.st.q[0].w, t.st.q[1].w);
});

test('送る形：決まった項目だけ（名前・社員 ID・人の印・端末の印・URL・ユーザーエージェントは送らない）・5 分ごとにまとめて', async () => {
  const t = tab();
  t.login('E8', { name: 'Cam Crew' });
  t.fire('pointerdown'); t.run(MIN); t.ctx.curPage = 'budget'; t.fire('click'); t.run(5 * MIN);
  await new Promise(r => setImmediate(r));
  assert.ok(t.sent.length >= 1);
  const b = t.sent[0];
  assert.equal(b.url, 'https://db.test/functions/v1/usage-beat');
  assert.deepEqual(Object.keys(b.body).sort(), ['action', 'ct', 'pin_session', 'segs', 'v']);
  assert.equal(b.body.v, '1267');
  assert.ok(Number.isSafeInteger(b.body.ct) && b.body.ct >= T0, '送った時の端末の時計');
  for (const s of b.body.segs) assert.deepEqual(Object.keys(s).sort(), ['dv', 'e', 'how', 'id', 'ns', 'nv', 'p', 'pd', 's', 'sh', 't', 'vs']);
  assert.ok(b.body.segs.every(s => s.pd === 1), '区間を開いた時の記録の期間の番号');
  const txt = JSON.stringify(t.sent);
  for (const w of ['Cam Crew', '"E8"', 'Macintosh', t.st.q.length ? t.st.q[0].w : '__', t.st.tabId]) assert.ok(!txt.includes(w), w);
  const kept = t.stored().map(k => t.store.get(k)).join('');
  assert.ok(!kept.includes('Cam Crew') && !kept.includes('E8'), '端末にも名前・社員 ID は残さない');
});

test('サーバーのスイッチが OFF・関数がまだ無い：ためたものを捨てて 6 時間送らない（数えもしない）。断られたログイン（401）では送らない・数えない（ためた区間は残す）', async () => {
  let ans = { status: 200, body: { ok: true, off: true } };
  const t = tab({ answer: () => ans });
  t.login('E8'); t.fire('pointerdown'); t.run(MIN); t.ctx.curPage = 'budget'; t.fire('click');
  await t.flushAll();
  assert.equal(t.segs().length, 0); assert.equal(t.st.seg, null);
  const n = t.sent.length;
  t.fire('pointerdown'); t.run(30 * MIN); await new Promise(r => setImmediate(r));
  assert.equal(t.sent.length, n, '6 時間は送らない'); assert.equal(t.segs().length, 0, '数えない');
  t.clock.t += 6 * 3600e3; ans = { status: 200, body: { ok: true, saved: 1, pid: 2 } };
  t.fire('pointerdown');                                                  // 6 時間たったら、まず記録が始まっているかを聞く
  assert.equal(t.st.seg, null, '答えが来るまでは数えない');
  await new Promise(r => setImmediate(r));
  assert.deepEqual(t.sent.at(-1).body.segs, [], '区間なしで聞く');
  t.run(MIN); t.ctx.curPage = 'mypage'; t.fire('click');
  assert.equal(t.segs().length, 1, '6 時間たったら また数える');
  const m = tab({ answer: () => ({ status: 404, body: {} }) });
  m.login('E8'); m.fire('pointerdown'); m.run(MIN); m.ctx.curPage = 'budget'; m.fire('click'); await m.flushAll();
  assert.equal(m.segs().length, 0); assert.ok(m.st.offUntil > m.clock.t);
  const d = tab({ answer: o => (JSON.parse(o.body).pin_session === 'tok-E8' ? { status: 401, body: { error: 'unauthorized' } } : { status: 200, body: { ok: true, saved: 1, pid: 1 } }) });
  d.login('E8'); d.fire('pointerdown'); d.run(MIN); d.ctx.curPage = 'budget'; d.fire('click'); await d.flushAll();
  assert.equal(d.segs().length, 1, 'ためた区間は消さない'); d.fire('pointerdown'); d.run(2 * MIN); assert.equal(d.st.seg, null, '断られた印では数えない');
  const n401 = d.sent.length; await d.flushAll(); assert.equal(d.sent.length, n401, '断られた印では送り直さない');
  d.ctx._hwSession = 'tok-E8-new'; d.fire('pointerdown'); d.run(MIN);   // ログインし直して印が変わった
  assert.ok(d.st.seg, '新しい印なら また数える');
  await d.flushAll();
  assert.equal(d.sent.at(-1).body.pin_session, 'tok-E8-new'); assert.equal(d.segs().length, 0, '新しい印で送れた');
  const s5 = tab({ answer: () => ({ status: 503, body: { error: 'auth_unavailable' } }) });
  s5.login('E8'); s5.fire('pointerdown'); s5.run(MIN); s5.ctx.curPage = 'budget'; s5.fire('click'); await s5.flushAll();
  assert.equal(s5.segs().length, 1, 'つながらない・一時の失敗は残して次に送る');
});

test('Codex #284 P1：記録が始まっていると答えが来るまで数えない（区間なしで聞く）・OFF なら数えない・つながらなければ 1 分あとに聞き直す', async () => {
  let ans = () => new Promise(() => {});                                    // まだ答えない
  const t = tab({ on: false, answer: o => ans(o) });
  t.login('E8');
  t.fire('pointerdown'); t.run(3 * MIN);
  assert.equal(t.st.seg, null); assert.equal(t.segs().length, 0, '答えが来るまでは何もためない');
  assert.equal(t.sent.length, 1, '聞くのは 1 回（答えを待つあいだ繰り返さない）');
  assert.deepEqual(t.sent[0].body.segs, []); assert.equal(t.sent[0].body.pin_session, 'tok-E8');
  // OFF の答え
  const o = tab({ on: false, answer: () => ({ status: 200, body: { ok: true, off: true } }) });
  o.login('E8'); o.fire('pointerdown'); await new Promise(r => setImmediate(r));
  o.fire('pointerdown'); o.run(10 * MIN);
  assert.equal(o.segs().length, 0); assert.equal(o.st.seg, null); assert.ok(o.st.offUntil > o.clock.t);
  assert.equal(o.sent.length, 1, 'OFF のあいだは聞き直さない');
  // つながらない → 1 分あとに聞き直す → 始まっている → その時から数える
  let n = 0;
  const r = tab({ on: false, answer: () => (++n === 1 ? 'net' : { status: 200, body: { ok: true, saved: 0, pid: 3 } }) });
  r.login('E8'); r.fire('pointerdown'); await new Promise(res => setImmediate(res));
  r.run(30e3); r.fire('pointerdown'); await new Promise(res => setImmediate(res));
  assert.equal(r.sent.length, 1, '1 分たつまで聞き直さない');
  r.run(45e3); r.fire('pointerdown'); await new Promise(res => setImmediate(res));
  assert.equal(r.sent.length, 2);
  const since = r.clock.t;
  r.run(2 * MIN); r.ctx.curPage = 'budget'; r.fire('click');
  assert.deepEqual(r.segs().map(x => [x.p, x.s === since, (x.e - x.s) / 1000, x.pd]), [['mypage', true, 120, 3]], '答えのあとから数える（答えの期間の番号で）');  // サーバーの失敗（500）も 1 分は聞き直さない
  const f = tab({ on: false, answer: () => ({ status: 500, body: { error: 'server_error' } }) });
  f.login('E8'); f.fire('pointerdown'); await new Promise(res => setImmediate(res));
  for (let i = 0; i < 5; i++) { f.clock.t += 5e3; f.fire('pointerdown'); await new Promise(res => setImmediate(res)); }
  assert.equal(f.sent.length, 1);
  assert.equal(f.segs().length, 0);
});

test('Codex #284 P2：同じ端末の 2 つのタブの送れていない区間を上書きしない（1 区間ずつ・送れた区間だけ消す）', async () => {
  let net = true;
  const BC = bus(), store = new Map(), clock = { t: T0 };
  const ans = () => (net ? 'net' : { status: 200, body: { ok: true, saved: 1 } });
  const a = tab({ BC, store, clock, answer: ans }), b = tab({ BC, store, clock, answer: ans });
  a.login('E8'); b.login('E8', { page: 'budget' });
  a.fire('pointerdown'); a.clock.t += 10e3; a.ctx.curPage = 'dashboard'; a.fire('click');            // A：マイページ 10 秒
  b.st.lastTick = clock.t; b.fire('pointerdown'); b.clock.t += 10e3; b.ctx.curPage = 'mypage'; b.fire('click');   // B：予実 10 秒
  await a.flushAll(); await b.flushAll();                                // 送れない
  assert.equal(a.stored().length, 2, 'A のマイページ 10 秒・B の予実 10 秒（A のダッシュボードは B の操作ですぐ閉じた＝1 秒未満）');
  const c = tab({ BC, store, clock, answer: ans });                     // 読み込み直したタブ
  assert.deepEqual(c.segs().map(x => [x.p, (x.e - x.s) / 1000]).sort(), [['budget', 10], ['mypage', 10]]);
  net = false;
  await a.flushAll();
  assert.deepEqual(a.sent.filter(x => x.body.segs.length).at(-1).body.segs.map(x => x.p).sort(), ['budget', 'mypage'], '端末にためた区間をまとめて送る（同じ人）');
  assert.equal(a.stored().length, 0, '送れた区間を消す');
  const nb = b.sent.length;
  await b.flushAll();
  assert.equal(b.sent.length, nb, 'B は、A が送って消した区間をメモリから送らない');
  assert.equal(b.segs().length, 0);
});

test('Codex #284 の 2 回目の P1：区間には開いた時の記録の期間の番号を付ける（送り直しても付け替えない）・番号が変わったら開いている区間は捨てる', async () => {
  let n = 0;
  const t = tab({ answer: () => (++n === 1 ? 'net' : { status: 200, body: { ok: true, saved: 1, pid: 2 } }) });   // 期間 1 で始まっている
  t.login('E8'); t.fire('pointerdown'); t.run(MIN); t.ctx.curPage = 'budget'; t.fire('click');   // マイページ 1 分（番号 1）
  await t.flushAll();                                                       // 送れない（オフライン）
  assert.deepEqual(t.segs().map(x => [x.p, x.pd]), [['mypage', 1]]);
  t.run(MIN); t.fire('pointerdown');                                        // 予実を開いている（番号 1 のまま）
  await t.flushAll();                                                       // つながった：答えは期間 2（止めて、また始めた）
  const b = t.sent.at(-1).body;
  assert.deepEqual(b.segs.map(x => [x.p, x.pd]), [['mypage', 1]], '送り直しても番号を付け替えない');
  assert.equal(b.ct, t.clock.t, '送った時の端末の時計');
  assert.equal(t.st.pid, 2);
  assert.equal(t.st.seg, null, '前の番号で開いていた予実の区間は捨てる（止めていたあいだかもしれない）');
  t.fire('pointerdown'); t.run(MIN); t.ctx.curPage = 'mypage'; t.fire('click');
  assert.deepEqual(t.segs().map(x => [x.p, x.pd, x.ns]), [['budget', 2, true]], '新しい番号で開き直す（利用の始まり）');
  // 送っているあいだに閉じた区間（番号 1）は、答えで番号が 2 になっても、次に送るとき番号 1 のまま
  let release; let k = 0;
  const u = tab({ answer: () => (++k === 1 ? new Promise(r => { release = () => r({ status: 200, body: { ok: true, saved: 1, pid: 2 } }); }) : { status: 200, body: { ok: true, saved: 1, pid: 2 } }) });
  u.login('E8'); u.fire('pointerdown'); u.run(MIN); u.ctx.curPage = 'budget'; u.fire('click');
  const pending = u.U._t.flush(false);
  u.run(MIN); u.ctx.curPage = 'tasks'; u.fire('click');                    // 予実（番号 1）を閉じる・答えはまだ
  release(); await pending; await new Promise(r => setImmediate(r));
  assert.equal(u.st.pid, 2);
  await u.flushAll();
  assert.deepEqual(u.sent.at(-1).body.segs.map(x => [x.p, x.pd]), [['budget', 1]]);
  // 番号の無い 200 の答えでは、記録が始まったことにしない
  const h = tab({ on: false, answer: () => ({ status: 200, body: { ok: true, saved: 0 } }) });
  h.login('E8'); h.fire('pointerdown'); await new Promise(r => setImmediate(r));
  h.run(MIN); h.fire('pointerdown');
  assert.equal(h.st.on, false); assert.equal(h.st.seg, null);
});

test('Codex #284 の 2 回目の P2：端末にためるのは端末全体で 300 区間（2 つのタブが交互に 402 回操作）・ほかのタブが消した区間は送らない', async () => {
  let net = true;
  const BC = bus(), store = new Map(), clock = { t: T0 };
  const ans = () => (net ? 'net' : { status: 200, body: { ok: true, saved: 1, pid: 1 } });
  const a = tab({ BC, store, clock, answer: ans }), b = tab({ BC, store, clock, answer: ans });
  a.login('E8'); b.login('E8', { page: 'budget' });
  b.st.lastTick = clock.t;
  for (let i = 0; i < 402; i++) {                                          // 2 秒ごとに交互に操作（操作したタブがもう片方の区間を閉じる）
    clock.t += 2000;
    const x = i % 2 ? b : a;
    x.st.lastTick = clock.t; x.fire('pointerdown');
  }
  await a.flushAll(); await b.flushAll();                                  // 送れない
  assert.ok(a.stored().length <= 300, '端末に ' + a.stored().length);
  assert.ok(a.st.q.length <= 300 && b.st.q.length <= 300, `A ${a.st.q.length}・B ${b.st.q.length}`);
  const kept = new Set(a.stored().map(k => k.slice('_usage_q_v1/'.length)));
  assert.equal(kept.size, 300);
  // 端末の中で古いものから消える：残るのは新しい 300
  const ends = a.stored().map(k => JSON.parse(store.get(k)).s.e).sort((x, y) => x - y);
  assert.ok(ends[0] > T0 + 2000 * 100, '古い区間を消した');
  // A だけが使い続けて端末のいちばん古い区間を消す。B のメモリにはまだ残っている（古い）
  clock.t += 2000; a.st.lastTick = clock.t; a.fire('pointerdown');          // A が前に出る（B の区間を B が閉じる）
  const staleB = b.st.q.map(i => i.s.id);
  for (let i = 0; i < 5; i++) { clock.t += 2000; a.ctx.curPage = i % 2 ? 'mypage' : 'dashboard'; a.fire('click'); }
  const keptNow = new Set(a.stored().map(k => k.slice('_usage_q_v1/'.length)));
  const removed = staleB.filter(id => !keptNow.has(id));
  assert.ok(removed.length >= 4, 'A が消した区間 ' + removed.length);
  assert.ok(removed.every(id => b.st.q.some(i => i.s.id === id)), 'B のメモリにはまだある');
  // つながった：B は、ためた場所を読み直してから送る（A が消した区間は送らない）
  net = false;
  const before = b.sent.length;
  await b.flushAll();
  const sent = b.sent.slice(before).flatMap(x => x.body.segs.map(y => y.id));
  assert.equal(sent.length, 100, '1 回に 100 区間');
  assert.ok(sent.every(id => keptNow.has(id)), 'B は端末に残っている区間だけを送る');
  assert.ok(!sent.some(id => removed.includes(id)));
  assert.ok(b.st.q.length <= 300);
});

test('Codex #284 の 3 回目の P2：古いログインのタブが 401／403 を受けても、別のタブの新しいログインの分まで消さない（新しいログインで送れる）', async () => {
  for (const code of [401, 403]) {
    const BC = bus(), store = new Map(), clock = { t: T0 };
    let net = true;
    const ans = o => { if (net) return 'net'; return JSON.parse(o.body).pin_session === 'tok-E8' ? { status: code, body: { error: 'unauthorized' } } : { status: 200, body: { ok: true, saved: 1, pid: 1 } }; };
    const a = tab({ BC, store, clock, answer: ans }), b = tab({ BC, store, clock, answer: ans });
    a.login('E8'); b.login('E8', { page: 'budget' }); b.ctx._hwSession = 'tok-E8-new';   // 同じ人・別のログインの印
    b.st.lastTick = clock.t;
    for (let i = 0; i < 402; i++) { clock.t += 2000; const x = i % 2 ? b : a; x.st.lastTick = clock.t; x.fire('pointerdown'); }
    await a.flushAll(); await b.flushAll();                                // 送れない
    assert.equal(a.stored().length, 300, String(code));
    net = false;
    await a.flushAll();                                                    // 古い印のタブ：断られる
    assert.equal(a.sent.at(-1).body.pin_session, 'tok-E8'); assert.equal(a.sent.at(-1).body.segs.length, 100);
    assert.equal(a.stored().length, 300, code + '：断られても、ためた区間は消さない');
    const na = a.sent.length; await a.flushAll(); assert.equal(a.sent.length, na, '古い印のタブはもう送らない');
    for (let k = 0; k < 3; k++) await b.flushAll();                        // 新しい印のタブが全部送る
    const fromB = b.sent.filter(x => x.body.segs.length && x.body.pin_session === 'tok-E8-new').flatMap(x => x.body.segs.map(y => y.id));
    assert.equal(new Set(fromB).size, 300, code + '：新しいログインで 300 区間とも送れた');
    assert.equal(a.stored().length, 0);
  }
});

test('古いログインの印の 401 が、ログインし直したあとに届いても止めない（ためたまま新しい印で送る）', async () => {
  let release;
  let first = true;
  const t = tab({ answer: () => (first ? (first = false, new Promise(r => { release = () => r({ status: 401, body: { error: 'unauthorized' } }); })) : { status: 200, body: { ok: true, saved: 1 } }) });
  t.login('E8'); t.fire('pointerdown'); t.run(MIN); t.ctx.curPage = 'budget'; t.fire('click');
  const p = t.U._t.flush(false);
  t.ctx._hwSession = 'tok-E8-new'; t.fire('pointerdown');               // 送っているあいだにログインし直した
  release(); await p; await new Promise(r => setImmediate(r));
  assert.equal(t.st.deny[t.st.who], undefined, '止めない');
  assert.equal(t.segs().length, 1, 'ためたまま');
  await t.flushAll();
  assert.equal(t.sent.at(-1).body.pin_session, 'tok-E8-new');
  assert.equal(t.segs().length, 0);
});

test('端末にためるのは 300 区間・1 日まで（古いものから捨てる）', () => {
  const store = new Map(), clock = { t: T0 };
  const items = [];
  for (let i = 0; i < 350; i++) items.push({ w: 'aaaa', s: { id: i.toString(16).padStart(32, '0'), p: 'mypage', t: '', vs: 'S1', s: T0 - 2 * 3600e3 + i * 1000, e: T0 - 2 * 3600e3 + i * 1000 + 500, how: 'nav', dv: 'pc', sh: 'web', nv: true, ns: false } });
  items.unshift({ w: 'aaaa', s: { ...items[0].s, id: 'f'.repeat(32), s: T0 - 30 * 3600e3, e: T0 - 25 * 3600e3 } });   // いちばん古い
  for (const it of items) store.set('_usage_q_v1/' + it.s.id, JSON.stringify(it));
  store.set('_usage_q_v1/' + 'a'.repeat(32), '{"bad":1}');                // 形の合わないものは消す
  const t = tab({ store, clock });
  t.U._t.prune(clock.t);                                                // 次に送る・ためる時に整える（端末の時計で）
  assert.equal(t.st.q.length, 300);
  assert.equal(t.stored().length, 300, '捨てた区間は端末からも消す');
  assert.ok(!t.st.q.some(i => i.s.id === 'f'.repeat(32)), '1 日より古いものは捨てる');
  assert.equal(t.st.q[0].s.id, (50).toString(16).padStart(32, '0'), '古いものから捨てる');
});

test('アプリに組み込んだ所：ログアウトの最初（印を消す前・ほかのログインを閉じる前）・go・同期しない端末の置き場・版 1267', () => {
  const lo = [...html.matchAll(/function doLogout\(\) \{[\s\S]*?\}\)\.apply\(this,arguments\)/g)][0][0];
  const hook = 'FUNERGY_USAGE.logout()';
  const parts = html.split('FUNERGY_USAGE.logout();');
  assert.equal(parts.length, 3, 'doLogout の 2 か所');
  for (const body of [lo, html.slice(html.indexOf('}).apply(this,arguments));return (function doLogout() {'))]) {
    const i = body.indexOf(hook);
    assert.ok(i > 0 && i < body.indexOf('FUNERGY_DL.onLogout') && i < body.indexOf('FUNERGY_ML.onLogout') && i < body.indexOf('window._hwSession = null'), '印を消す前');
    assert.ok(i > body.indexOf('mrUnsaved()'), 'ログアウトをやめたときは送らない');
  }
  assert.match(html, /function go\(page\) \{\n  if \(page === 'chat'[^\n]*\n  try\{ if\(window\.FUNERGY_USAGE\) FUNERGY_USAGE\.soon\(\); \}catch\(e\)\{\}/);
  assert.match(html, /function isLocalOnlyKey\(key\)\{[^\n]*k\.indexOf\('_usage_q_v1\/'\)===0/);
  assert.match(html, /const APP_VERSION = '1267';/);
  assert.match(sw, /const SW_BUILD = '1267';/);
  assert.ok(!/userAgent[^\n]*segs|navigator\.userAgent[^;]*body/.test(code), 'ユーザーエージェントは送らない');
});
