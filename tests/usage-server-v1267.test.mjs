// v1267（UI案116 の段階①）：関数 usage-beat（本物の handler）。whoami の代わりと PGlite の本物の SQL で。合成データだけ。本番にはつながない。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler, cleanSeg } from '../supabase/functions/usage-beat/handler.mjs';
import { world, sid } from './usage-world-v1267.mjs';

const ENV = { SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'service', SUPABASE_ANON_KEY: 'anon' };
const segAt = (now, o = {}) => ({ id: sid(), p: 'mypage', t: '', vs: 'S1', s: now - 20 * 60e3, e: now - 10 * 60e3, how: 'nav', dv: 'pc', sh: 'web', nv: true, ns: false, pd: 1, ...o });

function fakeDb({ on = true } = {}) {
  const calls = [];
  return { calls, on, async rpc(name, p) { calls.push([name, p === undefined ? undefined : JSON.parse(JSON.stringify(p))]); if (name === 'usage_on') return this.on ? { on: true, pid: 1 } : { on: false }; if (name === 'usage_beat') return { saved: p.segs.length, dropped: 0, pid: 1 }; throw new Error('bad'); } };
}
function mk({ db = fakeDb(), who = { 'pin-E8': 'E8', 'pin-E14': 'E14' }, now = Date.now() } = {}) {
  const asked = [];
  let clock = now;
  const h = createHandler({ env: k => ENV[k], db, now: () => clock, whoami: async tok => { asked.push(tok); if (tok === 'pin-down') throw new Error('down'); return who[tok] ? { emp: who[tok], role: 'staff', name: 'Cam Crew' } : null; } });
  // 送った時の端末の時計（ct）は、書いていなければ関数の時計と同じ（ずれなし）
  const call = async (body, { origin = 'https://funergy-plus.com', method = 'POST', raw } = {}) => {
    if (body && typeof body === 'object' && !Array.isArray(body) && !('ct' in body)) body = { ...body, ct: clock };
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
  assert.deepEqual(r.body, { ok: true, saved: 1, dropped: 0, pid: 1, fn: 1 });
  const [name, p] = t.db.calls.find(c => c[0] === 'usage_beat');
  assert.equal(name, 'usage_beat');
  assert.deepEqual(Object.keys(p).sort(), ['ct', 'emp_id', 'rt', 'segs', 'v']);
  assert.equal(p.emp_id, 'E8');
  assert.deepEqual(Object.keys(p.segs[0]).sort(), ['dv', 'e', 'how', 'id', 'ns', 'nv', 'p', 'pd', 's', 'sh', 't', 'vs']);
  assert.ok(!JSON.stringify(p).includes('Cam Crew') && !JSON.stringify(p).includes('Mozilla'));
  assert.equal(r.headers.get('access-control-allow-origin'), 'https://funergy-plus.com');
});

test('時計のずれは本文を受け取った時刻で直す（本人の確かめを待った時間を入れない）・SQL に受け取った時刻（rt）を渡す', async () => {
  const db = fakeDb();
  let clock = Date.now();
  const t0 = clock;
  const h = createHandler({ env: k => ENV[k], db, now: () => clock, whoami: async () => { clock += 6000; return { emp: 'E8' }; } });   // 確かめに 6 秒
  const seg = segAt(t0, { s: t0 - 60e3, e: t0 });
  const r = await h(new Request('https://fn.test/usage-beat', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://funergy-plus.com' },
    body: JSON.stringify({ action: 'beat', pin_session: 'pin-x', v: '1267', ct: t0, segs: [seg] }) }));
  assert.equal(r.status, 200);
  const p = db.calls.find(c => c[0] === 'usage_beat')[1];
  assert.equal(p.rt, t0, '受け取った時刻（確かめの前）');
  assert.equal(p.ct, t0);
});

test('スイッチが OFF：本人を確かめる前に {off:true}（work-requests を呼ばない）', async () => {
  const t = mk({ db: fakeDb({ on: false }) });
  const r = await t.call({ action: 'beat', pin_session: 'pin-E8', segs: [segAt(t.now())] });
  assert.deepEqual(r.body, { ok: true, off: true, fn: 1 });
  assert.equal(t.asked.length, 0);
  assert.ok(!t.db.calls.some(c => c[0] === 'usage_beat'));
});

test('アプリの問い合わせ（segs が空）：ON なら本人を確かめて 200（SQL は呼ばない）・OFF なら {off:true}・店の共有ログインは 401', async () => {
  const t = mk();
  const r = await t.call({ action: 'beat', pin_session: 'pin-E8', v: '1267', segs: [] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, saved: 0, dropped: 0, pid: 1, fn: 1 });
  assert.deepEqual(t.asked, ['pin-E8']);
  assert.ok(!t.db.calls.some(c => c[0] === 'usage_beat'));
  assert.equal((await t.call({ action: 'beat', pin_session: 'pin-store', segs: [] })).status, 401);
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
    segAt(n, { pd: undefined }), segAt(n, { pd: 0 }), segAt(n, { pd: '1' })];          // 記録の期間の番号が無い・0・文字
  const r = await t.call({ action: 'beat', pin_session: 'pin-E8', segs: [...bad, segAt(n)] });
  assert.deepEqual(r.body, { ok: true, saved: 1, dropped: bad.length, pid: 1, fn: 1 });
  const none = await t.call({ action: 'beat', pin_session: 'pin-E8', segs: bad });
  assert.deepEqual(none.body, { ok: true, saved: 0, dropped: bad.length, pid: 1, fn: 1 });
  // 送った時の端末の時計（ct）が無い・数でない・ありえない値は 400（区間を見る前・スイッチを聞く前）
  for (const ct of [undefined, '1800000000000', 12, 1.8e12 + 0.5]) {
    const b = { action: 'beat', pin_session: 'pin-E8', segs: [segAt(n)], ct };
    if (ct === undefined) b.ct = undefined;
    assert.equal((await t.h(new Request('https://fn.test/usage-beat', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://funergy-plus.com' }, body: JSON.stringify(b) }))).status, 400, String(ct));
  }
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

test('cleanSeg：時刻の範囲（端末の時計のずれを直して 36 時間前〜2 分先・3 時間まで）', () => {
  const n = 1800000000000;
  const ok = segAt(n);
  assert.ok(cleanSeg(ok, n));
  assert.equal(cleanSeg({ ...ok, s: n - 36 * 3600e3 - 1 }, n), null);
  assert.equal(cleanSeg({ ...ok, e: n + 2 * 60e3 + 1 }, n), null);
  assert.ok(cleanSeg({ ...ok, s: n - 60e3, e: n + 2 * 60e3 }, n));
  // 端末の時計が 1 時間進んでいる（skew＝−1 時間）：端末の時刻では 1 時間先でも、直せば今
  assert.ok(cleanSeg({ ...ok, s: n + 3600e3 - 60e3, e: n + 3600e3 }, n, -3600e3));
  assert.equal(cleanSeg({ ...ok, s: n + 3600e3 - 60e3, e: n + 3600e3 }, n), null);
  // 遅れている（skew＝＋40 時間）：端末の時刻では 40 時間前でも、直せば今
  assert.ok(cleanSeg({ ...ok, s: n - 40 * 3600e3 - 60e3, e: n - 40 * 3600e3 }, n, 40 * 3600e3));
  assert.equal(cleanSeg({ ...ok, s: n - 3 * 3600e3 - 1, e: n }, n), null);
  assert.ok(cleanSeg({ ...ok, s: n - 3 * 3600e3, e: n }, n));
  assert.equal(cleanSeg({ ...ok, e: ok.s }, n), null);
});

test('本物の SQL（PGlite・service_role）：受け取る・退職した人は 403・SQL がまだ無ければ 503 usage_missing', async () => {
  const w = await world();
  const db = { async rpc(name, p) {
    await w.pg.exec('set role service_role');
    try { const r = p === undefined ? await w.pg.query(`select public.${name}() as v`) : await w.pg.query(`select public.${name}($1::jsonb) as v`, [JSON.stringify(p)]); return r.rows[0].v; }
    finally { await w.pg.exec('reset role'); }
  } };
  const t = mk({ db, who: { 'pin-E8': 'E8', 'pin-E14': 'E14' } });
  const r = await t.call({ action: 'beat', pin_session: 'pin-E8', v: '1267', segs: [segAt(t.now(), { p: 'budget', t: 'setup' })] });
  assert.deepEqual(r.body, { ok: true, saved: 1, dropped: 0, pid: 1, fn: 1 });
  const row = (await w.q('select grp, home, page, tab, av from usage_private.segs'))[0];
  assert.deepEqual(row, { grp: 'staff', home: 'S1', page: 'budget', tab: 'setup', av: 1267 });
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

test('Codex #284 の 2 回目の P1（本物の SQL）：答えに記録の期間の番号・端末の時計が進んでいても遅れていても、止めていたあいだの利用は残らない', async () => {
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
  assert.deepEqual((await t.call({ action: 'beat', pin_session: 'pin-E8', segs: [] })).body, { ok: true, saved: 0, dropped: 0, pid: 2, fn: 1 }, '聞くと今の期間の番号');
  // 端末の時計が 5 分進んでいる：本当は止めていたあいだの利用（−64〜−61 分）が、端末では期間 2 の中（−59〜−56 分）に見える
  const ahead = { ct: now + 5 * M };
  for (const pd of [1, 2]) {
    const r = await t.call({ action: 'beat', pin_session: 'pin-E8', ...ahead, segs: [segAt(now, { s: now - 59 * M, e: now - 56 * M, pd })] });
    assert.deepEqual(r.body, { ok: true, saved: 0, dropped: 1, pid: 2, fn: 1 }, 'pd ' + pd);
  }
  // 遅れている（5 分）：本当は期間 2 の中（−58〜−55 分）の利用が、端末では期間 2 の前（−63〜−60 分）に見える → 直して残す
  const r = await t.call({ action: 'beat', pin_session: 'pin-E8', ct: now - 5 * M, segs: [segAt(now, { s: now - 63 * M, e: now - 60 * M, pd: 2 })] });
  assert.deepEqual(r.body, { ok: true, saved: 1, dropped: 0, pid: 2, fn: 1 });
  const row = (await w.q(`select extract(epoch from s)*1000 s from usage_private.segs`))[0];
  assert.ok(Math.abs(Number(row.s) - (now - 58 * M)) < 5000, '本当の時刻（受け取るまでの数秒の差だけ）');
  assert.equal((await w.q('select count(*)::int n from usage_private.segs'))[0].n, 1);
});
