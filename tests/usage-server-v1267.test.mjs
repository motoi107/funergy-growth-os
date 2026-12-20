// v1267（UI案116 の段階①）：関数 usage-beat（本物の handler）。whoami の代わりと PGlite の本物の SQL で。合成データだけ。本番にはつながない。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler, cleanSeg } from '../supabase/functions/usage-beat/handler.mjs';
import { world, sid } from './usage-world-v1267.mjs';

const ENV = { SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'service', SUPABASE_ANON_KEY: 'anon' };
// 区間の時刻はアプリがサーバーの時計に直したもの・u＝不確かさ（ミリ秒）
const segAt = (now, o = {}) => ({ id: sid(), p: 'mypage', t: '', vs: 'S1', s: now - 20 * 60e3, e: now - 10 * 60e3, u: 300, how: 'nav', dv: 'pc', sh: 'web', nv: true, ns: false, pd: 1, ...o });
const DBNOW = 1800000000123;   // 偽の DB の時刻（答えの now）

function fakeDb({ on = true } = {}) {
  const calls = [];
  return { calls, on, async rpc(name, p) { calls.push([name, p === undefined ? undefined : JSON.parse(JSON.stringify(p))]); if (name === 'usage_on') return this.on ? { on: true, pid: 1, now: DBNOW } : { on: false, now: DBNOW }; if (name === 'usage_beat') return { saved: p.segs.length, dropped: 0, pid: 1, now: DBNOW }; throw new Error('bad'); } };
}
function mk({ db = fakeDb(), who = { 'pin-E8': 'E8', 'pin-E14': 'E14' }, now = Date.now() } = {}) {
  const asked = [];
  let clock = now;
  const h = createHandler({ env: k => ENV[k], db, now: () => clock, whoami: async tok => { asked.push(tok); if (tok === 'pin-down') throw new Error('down'); return who[tok] ? { emp: who[tok], role: 'staff', name: 'Cam Crew' } : null; } });
  const call = async (body, { origin = 'https://funergy-plus.com', method = 'POST', raw } = {}) => {
    const r = await h(new Request('https://fn.test/usage-beat', { method, headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}) }, body: method === 'POST' ? (raw ?? JSON.stringify(body)) : undefined }));
    return { status: r.status, body: r.status === 204 ? null : await r.json(), headers: r.headers };
  };
  return { h, call, asked, db, tick: ms => { clock += ms; }, now: () => clock };
}

test('受け取る：社員 ID だけを SQL に渡す（名前・役割は渡さない）・決まった項目だけにする', async () => {
  const t = mk();
  const s = { ...segAt(t.now()), extra: 'x', name: 'Cam Crew' };
  const r = await t.call({ action: 'beat', pin_session: 'pin-E8', v: '1267', segs: [s], ua: 'Mozilla' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, saved: 1, dropped: 0, pid: 1, now: DBNOW, fn: 1 }, '答えに DB の時刻（アプリがサーバーの時計を測る）');
  const [name, p] = t.db.calls.find(c => c[0] === 'usage_beat');
  assert.equal(name, 'usage_beat');
  assert.deepEqual(Object.keys(p).sort(), ['emp_id', 'segs', 'v']);
  assert.equal(p.emp_id, 'E8');
  assert.deepEqual(Object.keys(p.segs[0]).sort(), ['dv', 'e', 'how', 'id', 'ns', 'nv', 'p', 'pd', 's', 'sh', 't', 'u', 'vs']);
  assert.ok(!JSON.stringify(p).includes('Cam Crew') && !JSON.stringify(p).includes('Mozilla'));
  assert.equal(r.headers.get('access-control-allow-origin'), 'https://funergy-plus.com');
});

test('Codex #284 の 5 回目の P1：区間の時刻はアプリが直したまま SQL に渡す（届くまで・本人の確かめを待った時間を足さない）・送った時の端末の時計（ct）は使わない', async () => {
  const db = fakeDb();
  let clock = Date.now();
  const t0 = clock;
  const h = createHandler({ env: k => ENV[k], db, now: () => clock, whoami: async () => { clock += 6000; return { emp: 'E8' }; } });   // 確かめに 6 秒
  const seg = segAt(t0, { s: t0 - 62e3, e: t0 - 2e3 });
  const r = await h(new Request('https://fn.test/usage-beat', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://funergy-plus.com' },
    body: JSON.stringify({ action: 'beat', pin_session: 'pin-x', v: '1267', ct: t0 - 3600e3, segs: [seg] }) }));
  assert.equal(r.status, 200);
  const p = db.calls.find(c => c[0] === 'usage_beat')[1];
  assert.deepEqual([p.segs[0].s, p.segs[0].e, p.segs[0].u], [seg.s, seg.e, 300], 'そのまま');
  assert.ok(!('ct' in p) && !('rt' in p));
});

test('スイッチが OFF：本人を確かめる前に {off:true}（work-requests を呼ばない）', async () => {
  const t = mk({ db: fakeDb({ on: false }) });
  const r = await t.call({ action: 'beat', pin_session: 'pin-E8', segs: [segAt(t.now())] });
  assert.deepEqual(r.body, { ok: true, off: true, fn: 1 });
  assert.equal(t.asked.length, 0);
  assert.ok(!t.db.calls.some(c => c[0] === 'usage_beat'));
});

test('アプリの問い合わせ（segs が空）：ON なら本人を確かめてから、DB にスイッチと今の時刻を聞き直して 200（覚えた答えは使わない・usage_beat は呼ばない）・OFF なら {off:true}・店の共有ログインは 401', async () => {
  const t = mk();
  const r = await t.call({ action: 'beat', pin_session: 'pin-E8', v: '1267', segs: [] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, saved: 0, dropped: 0, pid: 1, now: DBNOW, fn: 1 });
  assert.deepEqual(t.asked, ['pin-E8']);
  assert.ok(!t.db.calls.some(c => c[0] === 'usage_beat'));
  assert.deepEqual(t.db.calls.map(c => c[0]), ['usage_on', 'usage_on'], 'スイッチ（覚える）と、本人を確かめたあとの今の時刻');
  await t.call({ action: 'beat', pin_session: 'pin-E8', v: '1267', segs: [] });
  assert.deepEqual(t.db.calls.map(c => c[0]), ['usage_on', 'usage_on', 'usage_on'], '2 回目もスイッチは覚えた答え・今の時刻は聞き直す');
  assert.equal((await t.call({ action: 'beat', pin_session: 'pin-store', segs: [] })).status, 401);
  t.db.on = false;                                                         // 覚えた答えは ON のまま止めた：聞き直すので {off:true}
  assert.deepEqual((await t.call({ action: 'beat', pin_session: 'pin-E8', segs: [] })).body, { ok: true, off: true, fn: 1 });
  const o = mk({ db: fakeDb({ on: false }) });
  assert.deepEqual((await o.call({ action: 'beat', pin_session: 'pin-E8', segs: [] })).body, { ok: true, off: true, fn: 1 });
  assert.equal(o.asked.length, 0);
});

test('店の共有ログイン・期限切れ（whoami が断る）は 401・印が無いのも 401・つながらなければ 503', async () => {
  const t = mk();
  assert.equal((await t.call({ action: 'beat', pin_session: 'pin-store', segs: [segAt(t.now())] })).status, 401);
  assert.equal((await t.call({ action: 'beat', segs: [segAt(t.now())] })).status, 401);
  assert.equal((await t.call({ action: 'beat', pin_session: 'pin-down', segs: [segAt(t.now())] })).status, 503);
  assert.ok(!t.db.calls.some(c => c[0] === 'usage_beat'));
});

test('形：ほかの Origin は 403・POST だけ・action は beat だけ・200 区間まで・大きすぎる本文は 413・形の合わない区間は数えて捨てる', async () => {
  const t = mk();
  assert.equal((await t.call({ action: 'beat', pin_session: 'pin-E8', segs: [] }, { origin: 'https://evil.test' })).status, 403);
  assert.equal((await t.call(null, { method: 'GET' })).status, 405);
  const opt = await t.h(new Request('https://fn.test/usage-beat', { method: 'OPTIONS', headers: { origin: 'https://funergy-plus.com' } }));
  assert.equal(opt.status, 204);
  assert.equal((await t.call({ action: 'list', pin_session: 'pin-E8', segs: [] })).status, 400);
  assert.equal((await t.call({ action: 'beat', pin_session: 'pin-E8', segs: 'x' })).status, 400);
  assert.equal((await t.call({ action: 'beat', pin_session: 'pin-E8', segs: Array.from({ length: 201 }, () => segAt(t.now())) })).status, 400);
  assert.equal((await t.call(null, { raw: '{"action":"beat","segs":[' + 'x'.repeat(130000) + ']}' })).status, 413);
  assert.equal((await t.call(null, { raw: '{not json' })).status, 400);
  const n = t.now();
  const bad = [segAt(n, { id: 'XYZ' }), segAt(n, { s: n - 40 * 3600e3, e: n - 39 * 3600e3 }), segAt(n, { e: n + 30 * 60e3 }), segAt(n, { how: 'zzz' }), segAt(n, { nv: 'true' }),
    segAt(n, { s: n - 4 * 3600e3 }), segAt(n, { vs: 'a b' }), segAt(n, { t: 'Daily' }), segAt(n, { s: 1.5 }),
    segAt(n, { pd: undefined }), segAt(n, { pd: 0 }), segAt(n, { pd: '1' }),          // 記録の期間の番号が無い・0・文字
    segAt(n, { u: undefined }), segAt(n, { u: '300' }), segAt(n, { u: 300.5 }), segAt(n, { u: -1 }), segAt(n, { u: 20001 })];   // 時刻の不確かさが無い・形が合わない
  const r = await t.call({ action: 'beat', pin_session: 'pin-E8', segs: [...bad, segAt(n)] });
  assert.deepEqual(r.body, { ok: true, saved: 1, dropped: bad.length, pid: 1, now: DBNOW, fn: 1 });
  const none = await t.call({ action: 'beat', pin_session: 'pin-E8', segs: bad });
  assert.deepEqual(none.body, { ok: true, saved: 0, dropped: bad.length, pid: 1, now: DBNOW, fn: 1 });
});

test('同じ印は 10 分 whoami を覚える（断られた印は 1 分）', async () => {
  const t = mk();
  for (let i = 0; i < 3; i++) await t.call({ action: 'beat', pin_session: 'pin-E8', segs: [segAt(t.now())] });
  assert.equal(t.asked.filter(x => x === 'pin-E8').length, 1);
  t.tick(11 * 60e3);
  await t.call({ action: 'beat', pin_session: 'pin-E8', segs: [segAt(t.now())] });
  assert.equal(t.asked.filter(x => x === 'pin-E8').length, 2);
  await t.call({ action: 'beat', pin_session: 'pin-store', segs: [] });
  await t.call({ action: 'beat', pin_session: 'pin-store', segs: [] });
  assert.equal(t.asked.filter(x => x === 'pin-store').length, 1);
});

test('cleanSeg：時刻の範囲（36 時間前〜1 分先・3 時間まで・端末の時計で直さない）・不確かさ u は 0〜20 秒の整数', () => {
  const n = 1800000000000;
  const ok = segAt(n);
  assert.ok(cleanSeg(ok, n));
  assert.equal(cleanSeg({ ...ok, s: n - 36 * 3600e3 - 1 }, n), null);
  assert.equal(cleanSeg({ ...ok, e: n + 60e3 + 1 }, n), null);
  assert.ok(cleanSeg({ ...ok, s: n - 60e3, e: n + 60e3 }, n));
  assert.equal(cleanSeg({ ...ok, s: n - 3 * 3600e3 - 1, e: n }, n), null);
  assert.ok(cleanSeg({ ...ok, s: n - 3 * 3600e3, e: n }, n));
  assert.equal(cleanSeg({ ...ok, e: ok.s }, n), null);
  for (const u of [0, 1, 20000]) assert.equal(cleanSeg({ ...ok, u }, n).u, u);
  for (const u of [undefined, null, -1, 20001, 1.5, '5', NaN]) assert.equal(cleanSeg({ ...ok, u }, n), null, String(u));
  assert.equal(cleanSeg(ok, n, -3600e3).s, ok.s, '3 つめの引数（前のずれの直し）は無い');
});

test('本物の SQL（PGlite・service_role）：受け取る・退職した人は 403・SQL がまだ無ければ 503 usage_missing', async () => {
  const w = await world();
  const db = { async rpc(name, p) {
    await w.pg.exec('set role service_role');
    try { const r = p === undefined ? await w.pg.query(`select public.${name}() as v`) : await w.pg.query(`select public.${name}($1::jsonb) as v`, [JSON.stringify(p)]); return r.rows[0].v; }
    finally { await w.pg.exec('reset role'); }
  } };
  const t = mk({ db, who: { 'pin-E8': 'E8', 'pin-E14': 'E14' } });
  const r = await t.call({ action: 'beat', pin_session: 'pin-E8', v: '1267', segs: [segAt(t.now(), { p: 'budget', t: 'setup', u: 450 })] });
  const { now: dbNow, ...rest } = r.body;
  assert.deepEqual(rest, { ok: true, saved: 1, dropped: 0, pid: 1, fn: 1 });
  assert.ok(Math.abs(dbNow - Date.now()) < 60e3, '答えに DB の時刻');
  const row = (await w.q('select grp, home, page, tab, av, u from usage_private.segs'))[0];
  assert.deepEqual(row, { grp: 'staff', home: 'S1', page: 'budget', tab: 'setup', av: 1267, u: 450 });
  const hi = await t.call({ action: 'beat', pin_session: 'pin-E8', segs: [] });
  assert.deepEqual([hi.status, hi.body.pid, Math.abs(hi.body.now - Date.now()) < 60e3], [200, 1, true], '問い合わせにも DB の時刻');
  assert.equal((await t.call({ action: 'beat', pin_session: 'pin-E14', segs: [segAt(t.now())] })).status, 403);
  await w.pg.exec('update usage_private.settings set enabled = false');
  const off = mk({ db, who: { 'pin-E8': 'E8' } });
  assert.deepEqual((await off.call({ action: 'beat', pin_session: 'pin-E8', segs: [segAt(off.now())] })).body, { ok: true, off: true, fn: 1 });
  const none = await world({ migrate: false });
  const db2 = { async rpc(name) { try { return (await none.pg.query(`select public.${name}() as v`)).rows[0].v; } catch (e) { throw new Error(e.message); } } };
  const t2 = mk({ db: db2 });
  const miss = await t2.call({ action: 'beat', pin_session: 'pin-E8', segs: [segAt(t2.now())] });
  assert.deepEqual([miss.status, miss.body.error], [503, 'usage_missing']);
});

test('Codex #284 の 5 回目の P1（本物の SQL）：答えに記録の期間の番号と DB の時刻・届くまでの時間を足さない・止めていたあいだにかかりうる区間（不確かさの分も）は残らない', async () => {
  const w = await world({ enabled: false });
  const db = { async rpc(name, p) {
    await w.pg.exec('set role service_role');
    try { const r = p === undefined ? await w.pg.query(`select public.${name}() as v`) : await w.pg.query(`select public.${name}($1::jsonb) as v`, [JSON.stringify(p)]); return r.rows[0].v; }
    finally { await w.pg.exec('reset role'); }
  } };
  const now = Date.now(), M = 60e3;
  const set = (on, ms) => w.q(`select usage_private.set_enabled($1, $2::timestamptz) r`, [on, new Date(ms).toISOString()]);
  await set(true, now - 180 * M); await set(false, now - 120 * M); await set(true, now - 60 * M);   // 期間 1・（止めた 1 時間）・期間 2
  const t = mk({ db, now });
  const hi = (await t.call({ action: 'beat', pin_session: 'pin-E8', segs: [] })).body;
  assert.deepEqual([hi.pid, typeof hi.now], [2, 'number'], '聞くと今の期間の番号と DB の時刻');
  const send = async segs => { const { now: x, ...b } = (await t.call({ action: 'beat', pin_session: 'pin-E8', segs })).body; return b; };
  // Codex の手順：番号 1 のまま、止めていたあいだ（−119〜−118 分）に使った区間。アプリがその時の測りで直した時刻のまま、あとで送る
  assert.deepEqual(await send([segAt(now, { s: now - 119 * M, e: now - 118 * M, pd: 1, u: 400 })]), { ok: true, saved: 0, dropped: 1, pid: 2, fn: 1 });
  // 止めた時刻（−120 分）の 0.5 秒前に終わった区間：不確かさ 0.4 秒なら残す・1 秒なら止めていたあいだにかかりうる＝残さない
  assert.deepEqual(await send([segAt(now, { s: now - 122 * M, e: now - 120 * M - 500, pd: 1, u: 1000 })]), { ok: true, saved: 0, dropped: 1, pid: 2, fn: 1 });
  assert.deepEqual(await send([segAt(now, { s: now - 122 * M, e: now - 120 * M - 500, pd: 1, u: 400 })]), { ok: true, saved: 1, dropped: 0, pid: 2, fn: 1 });
  // 期間 2 の中は残す（時刻はそのまま）
  const x = segAt(now, { s: now - 58 * M, e: now - 55 * M, pd: 2, u: 300 });
  assert.deepEqual(await send([x]), { ok: true, saved: 1, dropped: 0, pid: 2, fn: 1 });
  const rows = await w.q(`select extract(epoch from s)*1000 s, u from usage_private.segs order by s`);
  assert.deepEqual(rows.map(r => [Number(r.s), r.u]), [[now - 122 * M, 400], [x.s, 300]]);
});
