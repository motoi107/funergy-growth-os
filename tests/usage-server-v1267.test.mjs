// v1267（UI案116 の段階①）：関数 usage-beat（本物の handler）。whoami の代わりと PGlite の本物の SQL で。合成データだけ。本番にはつながない。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler, cleanSeg } from '../supabase/functions/usage-beat/handler.mjs';
import { world, sid } from './usage-world-v1267.mjs';

const ENV = { SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'service', SUPABASE_ANON_KEY: 'anon' };
const segAt = (now, o = {}) => ({ id: sid(), p: 'mypage', t: '', vs: 'S1', s: now - 20 * 60e3, e: now - 10 * 60e3, how: 'nav', dv: 'pc', sh: 'web', nv: true, ns: false, ...o });

function fakeDb({ on = true } = {}) {
  const calls = [];
  return { calls, on, async rpc(name, p) { calls.push([name, p === undefined ? undefined : JSON.parse(JSON.stringify(p))]); if (name === 'usage_on') return { on: this.on }; if (name === 'usage_beat') return { saved: p.segs.length, dropped: 0 }; throw new Error('bad'); } };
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
  assert.deepEqual(r.body, { ok: true, saved: 1, dropped: 0, fn: 1 });
  const [name, p] = t.db.calls.find(c => c[0] === 'usage_beat');
  assert.equal(name, 'usage_beat');
  assert.deepEqual(Object.keys(p).sort(), ['emp_id', 'segs', 'v']);
  assert.equal(p.emp_id, 'E8');
  assert.deepEqual(Object.keys(p.segs[0]).sort(), ['dv', 'e', 'how', 'id', 'ns', 'nv', 'p', 's', 'sh', 't', 'vs']);
  assert.ok(!JSON.stringify(p).includes('Cam Crew') && !JSON.stringify(p).includes('Mozilla'));
  assert.equal(r.headers.get('access-control-allow-origin'), 'https://funergy-plus.com');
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
  assert.deepEqual(r.body, { ok: true, saved: 0, dropped: 0, fn: 1 });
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
    segAt(n, { s: n - 4 * 3600e3 }), segAt(n, { vs: 'a b' }), segAt(n, { t: 'Daily' }), segAt(n, { s: 1.5 })];
  const r = await t.call({ action: 'beat', pin_session: 'pin-E8', segs: [...bad, segAt(n)] });
  assert.deepEqual(r.body, { ok: true, saved: 1, dropped: bad.length, fn: 1 });
  const none = await t.call({ action: 'beat', pin_session: 'pin-E8', segs: bad });
  assert.deepEqual(none.body, { ok: true, saved: 0, dropped: bad.length, fn: 1 });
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

test('cleanSeg：時刻の範囲（36 時間前〜10 分先・3 時間まで）', () => {
  const n = 1800000000000;
  const ok = segAt(n);
  assert.ok(cleanSeg(ok, n));
  assert.equal(cleanSeg({ ...ok, s: n - 36 * 3600e3 - 1 }, n), null);
  assert.equal(cleanSeg({ ...ok, e: n + 10 * 60e3 + 1 }, n), null);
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
  assert.deepEqual(r.body, { ok: true, saved: 1, dropped: 0, fn: 1 });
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
