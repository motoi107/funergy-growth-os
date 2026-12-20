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
// clock.t＝端末の時計・clock.j＝端末の時計 − 止まらない時計（時計を直す・止まらない時計が止まると変わる）・clock.srv＝サーバーの時計 − 端末の時計。
// autoNow：200 の答えに now（サーバーの時計）を付ける（ふだん）。on：記録が始まっていて、サーバーの時計も測れている（期間 1）
function tab({ BC = bus(), store = new Map(), clock = { t: T0 }, on = true, autoNow = true, answer = () => ({ status: 200, body: { ok: true, saved: 1, pid: 1 } }) } = {}) {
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
    fetch: async (url, o) => {
      sent.push({ url, keepalive: o.keepalive, body: JSON.parse(o.body) }); const a = await answer(o); if (a === 'net') throw new Error('net');
      const b = autoNow && a.status === 200 && a.body && typeof a.body === 'object' && !('now' in a.body) ? { ...a.body, now: clock.t + (clock.srv || 0) } : a.body;
      return { status: a.status, json: async () => b };
    },
  };
  ctx.window = ctx;
  ctx.addEventListener = (n, f) => { (doc.L['win:' + n] = doc.L['win:' + n] || []).push(f); };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  const U = ctx.FUNERGY_USAGE;
  U.now = () => clock.t;
  U.mono = () => clock.t - (clock.j || 0);
  U._t.st.lastTick = clock.t;
  if (on) { U._t.st.on = true; U._t.st.pid = 1; U._t.st.anc = { off: clock.srv || 0, u: 300, at: clock.t }; }   // 記録が始まっていると分かっている（期間 1）・時計も測れている。hello の試験は on: false で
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
  assert.deepEqual(Object.keys(b.body).sort(), ['action', 'pin_session', 'segs', 'v'], '送った時の端末の時計は送らない（区間の時刻はサーバーの時計に直してある）');
  assert.equal(b.body.v, '1267');
  for (const s of b.body.segs) assert.deepEqual(Object.keys(s).sort(), ['dv', 'e', 'how', 'id', 'ns', 'nv', 'p', 'pd', 's', 'sh', 't', 'u', 'vs']);
  assert.ok(b.body.segs.every(s => Number.isSafeInteger(s.u) && s.u >= 300 && s.u < 1000), '時刻の不確かさ（往復の半分＋0.3 秒・測ってからの時間で少し増える）');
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
  r.clock.t += 31e3; r.fire('pointerdown'); await new Promise(res => setImmediate(res));   // 1 分たった（見張りの時計の前に操作）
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
  for (let i = 0; i < 350; i++) items.push({ w: 'aaaa', d: T0 - 2 * 3600e3 + i * 1000 + 500, s: { id: i.toString(16).padStart(32, '0'), p: 'mypage', t: '', vs: 'S1', s: T0 - 2 * 3600e3 + i * 1000, e: T0 - 2 * 3600e3 + i * 1000 + 500, u: 300, how: 'nav', dv: 'pc', sh: 'web', nv: true, ns: false } });
  items.unshift({ w: 'aaaa', d: T0 - 25 * 3600e3, s: { ...items[0].s, id: 'f'.repeat(32), s: T0 - 30 * 3600e3, e: T0 - 25 * 3600e3 } });   // いちばん古い
  // サーバーの時計に直す前の形（u・d が無い）は捨てる
  items.push({ w: 'aaaa', s: { ...items[1].s, id: 'e'.repeat(32), u: undefined } });
  for (const it of items) store.set('_usage_q_v1/' + it.s.id, JSON.stringify(it));
  store.set('_usage_q_v1/' + 'a'.repeat(32), '{"bad":1}');                // 形の合わないものは消す
  const t = tab({ store, clock });
  assert.ok(!t.st.q.some(i => i.s.id === 'e'.repeat(32)), '時刻を直していない古い形は捨てる');
  t.U._t.prune(clock.t);                                                // 次に送る・ためる時に整える（端末の時計で）
  assert.equal(t.st.q.length, 300);
  assert.equal(t.stored().length, 300, '捨てた区間は端末からも消す');
  assert.ok(!t.st.q.some(i => i.s.id === 'f'.repeat(32)), '1 日より古いものは捨てる');
  assert.equal(t.st.q[0].s.id, (50).toString(16).padStart(32, '0'), '古いものから捨てる');
});

test('Codex #284 の 5 回目の P1（アプリ）：区間の時刻は、区間を閉じた時にサーバーの時計に直す（端末の時計が 5 分遅れていても本当の時刻）。送るのが 62 秒遅れても時刻は変わらない・その往復では測り直さない', async () => {
  const clock = { t: T0, srv: 5 * MIN };                                 // 端末の時計は 5 分遅れ
  let delay = 0;
  const t = tab({ clock, on: false, answer: () => { clock.t += delay; return { status: 200, body: { ok: true, saved: 1, pid: 1 } }; } });
  t.login('E8'); t.fire('pointerdown'); await new Promise(r => setImmediate(r));   // 問い合わせ（往復 0 秒）で測る
  assert.deepEqual([t.st.on, t.st.anc.off, t.st.anc.u], [true, 5 * MIN, 300]);
  t.fire('pointerdown'); t.run(2 * MIN); t.ctx.curPage = 'budget'; t.fire('click');
  const s0 = t.segs()[0];
  assert.deepEqual([s0.s, s0.e, s0.u >= 300 && s0.u < 400], [T0 + 5 * MIN, T0 + 2 * MIN + 5 * MIN, true], '本当の時刻（端末の時計＋5 分）');
  const anc = JSON.stringify(t.st.anc);
  delay = 62e3;                                                           // 送るのに 62 秒かかる
  t.run(5 * MIN); await new Promise(r => setImmediate(r));
  const b = t.sent.filter(x => x.body.segs.length).at(-1).body;
  assert.deepEqual([b.segs[0].s, b.segs[0].e], [s0.s, s0.e], '送った時刻は区間を閉じた時に直したまま');
  assert.equal(JSON.stringify(t.st.anc), anc, '62 秒の往復では測り直さない（10 秒まで）');
});

test('Codex #284 の 5 回目の P1（アプリ）：往復が 10 秒より長い・往復のあいだに端末の時計が動いた測りは使わない（数えない・1 分あとに測り直す）。前の測りより不確かな測りでは入れ替えない', async () => {
  const clock = { t: T0 };
  let delay = 11e3, jumpInFlight = 0;
  const t = tab({ clock, on: false, answer: () => { clock.t += delay; clock.j = (clock.j || 0) + jumpInFlight; return { status: 200, body: { ok: true, saved: 0, pid: 1 } }; } });
  t.login('E8'); t.fire('pointerdown'); await new Promise(r => setImmediate(r));
  assert.equal(t.st.anc, null); assert.equal(t.st.on, true);
  t.fire('pointerdown'); t.run(30e3);
  assert.equal(t.segs().length, 0); assert.equal(t.st.seg, null, '測れるまで数えない');
  assert.equal(t.sent.length, 1, '1 分たつまで測り直さない');
  delay = 0; jumpInFlight = 2000;                                         // 往復は短いが、そのあいだに端末の時計が 2 秒直された
  t.clock.t += 31e3; t.fire('pointerdown'); await new Promise(r => setImmediate(r));
  assert.equal(t.sent.length, 2); assert.equal(t.st.anc, null);
  jumpInFlight = 0;
  t.clock.t += 61e3; t.fire('pointerdown'); await new Promise(r => setImmediate(r));
  assert.equal(t.sent.length, 3); assert.deepEqual([t.st.anc.u, t.st.anc.off], [300, 0]);
  t.fire('pointerdown'); t.run(MIN); t.ctx.curPage = 'budget'; t.fire('click');
  assert.equal(t.segs().length, 1, '測れたら数える');
  // 不確かな測り（往復 4 秒＝u 2.3 秒）では、前の測り（u 0.3 秒＋1 分 × 0.05%＝0.33 秒）を入れ替えない。もっと確かな測り（往復 20 ミリ秒）は入れ替える
  assert.equal(t.U._t.measure(t.clock.t - 4000, clock.j, t.clock.t + 777), false);
  assert.equal(t.st.anc.off, 0);
  assert.equal(t.U._t.measure(t.clock.t - 20, clock.j, t.clock.t + 50), true);
  assert.deepEqual([t.st.anc.off, t.st.anc.u], [60, 310]);
});

test('Codex #284 の 5 回目の P1（アプリ・Codex の手順）：古い番号のまま 5 分遅れの時計でオフラインで使った区間は、その時の測りで本当の時刻（13:01〜13:02）に直して残す。時計が直ったら開いている区間を前に見た時刻で止め、測り直すまで数えない', async () => {
  const real = hhmm => Date.parse(`2027-01-06T${hhmm}-10:00`);
  const clock = { t: real('12:00:30') - 5 * MIN, srv: 5 * MIN };          // 本当は 12:00:30。端末の時計は 5 分遅れ
  let online = true, pid = 1;
  const t = tab({ clock, on: false, answer: () => (online ? { status: 200, body: { ok: true, saved: 1, pid } } : 'net') });
  t.login('E8'); t.fire('pointerdown'); await new Promise(r => setImmediate(r));
  assert.deepEqual([t.st.pid, t.st.anc.off], [1, 5 * MIN]);
  online = false;                                                         // ここからオフライン（番号 1 のまま）
  t.run(real('13:01:00') - 5 * MIN - t.clock.t);                         // 本当の 13:01（端末は 12:56）
  const before = t.segs().length;
  t.fire('pointerdown'); t.run(MIN); t.ctx.curPage = 'budget'; t.fire('click');   // 13:01〜13:02 にマイページ
  t.run(30e3); t.fire('pointerdown'); t.run(15e3);                         // 予実を開いたまま（最後に見たのは 13:02:45）
  clock.t += 15e3 + 5 * MIN; clock.j = 5 * MIN; clock.srv = 0;           // 13:03：端末の時計が直る（5 分進む・止まらない時計は動かない）
  t.tick();
  let s = t.segs().slice(before);
  assert.deepEqual(s.map(x => [x.p, x.how, x.s, x.e, x.pd]), [['mypage', 'nav', real('13:01:00'), real('13:02:00'), 1], ['budget', 'sleep', real('13:02:00'), real('13:02:45'), 1]],
    '本当の時刻・番号 1。開いていた区間は飛ぶ前に見た時刻で止め、前の測りで直す');
  assert.equal(t.st.anc, null); assert.equal(t.st.seg, null, '測り直すまで数えない');
  t.fire('pointerdown'); await new Promise(r => setImmediate(r));          // オフライン：測れない
  t.run(real('14:01:00') - t.clock.t); await new Promise(r => setImmediate(r));
  assert.equal(t.segs().length, before + 2, 'オフラインのあいだ（測れない）は数えない');
  online = true; pid = 2;                                                  // 14:01：つながった（止めて、また始めた＝番号 2）
  t.clock.t += 61e3; t.fire('pointerdown'); await new Promise(r => setImmediate(r));   // 前に測れなかった 1 分あと
  assert.deepEqual([t.st.pid, t.st.anc.off], [2, 0]);
  await t.flushAll();
  const b = t.sent.filter(x => x.body.segs.length).at(-1).body;
  assert.deepEqual(b.segs.filter(x => x.s >= real('13:00:00')).map(x => [x.p, x.pd, x.s, x.e]), [['mypage', 1, real('13:01:00'), real('13:02:00')], ['budget', 1, real('13:02:00'), real('13:02:45')]],
    '送る時（14:01）の時計では直さない（サーバーは番号 1 の期間＝13:00 までの外として受け取らない）');
});

test('Codex #284 の 5 回目の P1（アプリ）：スリープで止まらない時計が止まった（iPhone）・時計が戻された：開いている区間を前に見た時刻で止め、測り直してから数える。止まらない時計の無い端末では数えない', async () => {
  const clock = { t: T0 };
  const t = tab({ clock });
  t.login('E8'); t.fire('pointerdown'); t.run(MIN);
  clock.t += 10 * MIN; clock.j = 10 * MIN;                                // 10 分スリープ（止まらない時計は止まっていた）
  t.fire('pointerdown');
  assert.deepEqual(t.segs().map(x => [x.how, (x.e - x.s) / 1000]), [['sleep', 60]]);
  assert.equal(t.st.anc, null); assert.equal(t.st.seg, null);
  await new Promise(r => setImmediate(r));                                // 測り直し（答えに now）
  t.fire('pointerdown'); t.run(MIN); t.ctx.curPage = 'budget'; t.fire('click');
  assert.deepEqual(t.segs().map(x => [x.p, (x.e - x.s) / 1000]), [['mypage', 60], ['mypage', 60]]);
  // 時計が 1 分戻された
  t.run(MIN); clock.t -= MIN; clock.j -= MIN; t.tick();
  assert.equal(t.segs().at(-1).how, 'sleep'); assert.equal(t.st.anc, null);
  // 止まらない時計が無い：測れない・前の測りがあっても数えない
  const n = tab({ on: false });
  n.U.mono = () => { throw new Error('no performance'); };
  n.login('E8'); n.fire('pointerdown'); await new Promise(r => setImmediate(r));
  n.fire('pointerdown'); n.run(3 * MIN); n.ctx.curPage = 'budget'; n.fire('click');
  assert.equal(n.segs().length, 0); assert.equal(n.st.anc, null);
  const m = tab();
  m.U.mono = () => undefined;
  m.login('E8'); m.fire('pointerdown'); m.run(3 * MIN); m.ctx.curPage = 'budget'; m.fire('click');
  assert.equal(m.segs().length, 0, '測りがあっても、時計の飛びを見られない端末では数えない');
});

test('Codex #284 の 5 回目の P1（アプリ）：答えが来た時に、まだ見ていない時計の飛びがあれば、先に開いている区間を前の測りで止めてから測り直す', () => {
  const clock = { t: T0, srv: 0 };
  const t = tab({ clock });
  t.login('E8'); t.fire('pointerdown'); t.run(MIN);                         // マイページを開いている（最後に見たのは 1 分）
  clock.t += 5 * MIN; clock.j = 5 * MIN; clock.srv = -5 * MIN;           // 端末の時計が 5 分進められた（サーバーの時計は変わらない）
  assert.equal(t.U._t.measure(clock.t, clock.j, clock.t - 5 * MIN), true);   // 見張りより先に答えが来た
  const s = t.segs();
  assert.deepEqual(s.map(x => [x.how, x.s, x.e]), [['sleep', T0, T0 + MIN]], '前の測りで直す（新しい測りで直すと 5 分先になる）');
  assert.equal(t.st.anc.off, -5 * MIN);
});

test('アプリに組み込んだ所：ログアウトの最初（印を消す前・ほかのログインを閉じる前）・go・同期しない端末の置き場・1267 以降の版の一致', () => {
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
  const version = /^const APP_VERSION = '(\d+)';/m.exec(html)?.[1];
  assert.ok(Number(version) >= 1267, 'APP_VERSION must be at least 1267');
  assert.equal(/^const SW_BUILD = '(\d+)';/m.exec(sw)?.[1], version, 'SW_BUILD must match APP_VERSION');
  assert.ok(!/userAgent[^\n]*segs|navigator\.userAgent[^;]*body/.test(code), 'ユーザーエージェントは送らない');
});
