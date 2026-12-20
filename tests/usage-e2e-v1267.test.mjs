// v1267（UI案116 の段階①）：使われ方の記録を通しで（Codex #284 の 5 回目のレビュー）。
// アプリ（index.html の FUNERGY_USAGE をそのまま VM で）→ 関数 usage-beat（本物の handler）→ 本物の SQL（PGlite）→ 夜中の集計。
// 本当の時刻（S.t）・端末の時計のずれ・届くまでと答えが戻るまでの時間・端末の時計が直る・スリープを、試験が決める。
// DB の時刻＝本当の時刻。合成データだけ（名前は架空）。本番にはつながない。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createHandler } from '../supabase/functions/usage-beat/handler.mjs';
import { world } from './usage-world-v1267.mjs';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const A = '/* ==== FUNERGY_USAGE begin ==== */', B = '/* ==== FUNERGY_USAGE end ==== */';
const code = html.slice(html.indexOf(A), html.indexOf(B) + B.length);
const ENV = { SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'service', SUPABASE_ANON_KEY: 'anon' };
const MIN = 60e3;
const hst = s => Date.parse(s.replace(' ', 'T') + (s.length === 16 ? ':00' : '') + '-10:00');   // 'YYYY-MM-DD HH:MM[:SS]'（ハワイ時間）

async function sim({ enabled = true } = {}) {
  const w = await world({ enabled });
  const S = { t: 0, devs: [], pend: new Set(), log: [], w };
  const db = { async rpc(name, p) {
    await w.pg.exec('set role service_role');
    try {
      if (name === 'usage_on') return { ...(await w.pg.query('select public.usage_on() v')).rows[0].v, now: Math.round(S.t) };   // DB の時刻＝本当の時刻（ミリ秒の整数）
      if (name === 'usage_beat') return (await w.pg.query('select usage_private.beat_at($1::jsonb, $2::timestamptz) v', [JSON.stringify(p), new Date(S.t).toISOString()])).rows[0].v;
      throw new Error('bad_rpc');
    } finally { await w.pg.exec('reset role'); }
  } };
  const handler = createHandler({ env: k => ENV[k], db, now: () => S.t, whoami: async tok => (/^tok-E\d+$/.test(tok) ? { emp: tok.slice(4) } : null) });
  S.settle = async () => { for (let i = 0; i < 50; i++) { await new Promise(r => setImmediate(r)); if (!S.pend.size) { await new Promise(r => setImmediate(r)); if (!S.pend.size) return; } else await Promise.allSettled([...S.pend]); } };
  S.setEnabled = (on, when) => w.q('select usage_private.set_enabled($1, $2::timestamptz)', [on, new Date(hst(when)).toISOString()]);
  // 端末（1 人 1 台・1 タブ）。skew＝端末の時計 − 本当の時刻。mono＝止まらない時計 − 本当の時刻（スリープで止まると減る）
  S.device = (emp, { skew = 0, store = 'S1', delay = () => [100, 100] } = {}) => {
    const d = { emp, skew, mono: 0, online: true, awake: true, delay, next: null, truth: [], open: null };
    const ls = new Map();
    const doc = { visibilityState: 'hidden', L: {}, addEventListener(n, f) { (this.L[n] = this.L[n] || []).push(f); } };
    const ctx = {
      document: doc, navigator: { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)', maxTouchPoints: 0 },
      localStorage: { getItem: k => (ls.has(k) ? ls.get(k) : null), setItem: (k, v) => ls.set(k, String(v)), removeItem: k => ls.delete(k), get length() { return ls.size; }, key: i => [...ls.keys()][i] ?? null },
      crypto: globalThis.crypto, Math, JSON, Object, Promise, Uint8Array, String, Number, Array,
      setInterval: () => 1, clearInterval: () => {}, setTimeout: () => 1, clearTimeout: () => {},
      SUPABASE_URL: 'https://db.test', SUPABASE_ANON: 'anon', APP_VERSION: '1267',
      supaHeaders: () => ({ apikey: 'anon', Authorization: 'Bearer anon', 'Content-Type': 'application/json' }),
      curRole: 'crew', curStoreLogin: false, curPage: 'mypage', curStore: store, loginPerson: { id: emp, name: 'Test ' + emp }, curUserName: 'Test ' + emp, _hwSession: 'tok-' + emp, budgetTab: 'daily',
      fetch: (url, o) => {
        const p = (async () => {
          if (!d.online) throw new Error('net');
          const [dq, dr] = d.next || d.delay(); d.next = null;
          S.t += dq;                                                        // 届くまで
          const res = await handler(new Request(url, { method: 'POST', headers: { origin: 'https://funergy-plus.com', 'content-type': 'application/json' }, body: o.body }));
          const txt = await res.text();
          S.t += dr;                                                        // 答えが戻るまで
          S.log.push({ emp, sent: JSON.parse(o.body), status: res.status, got: JSON.parse(txt) });
          return { status: res.status, json: async () => JSON.parse(txt) };
        })();
        S.pend.add(p); p.then(() => S.pend.delete(p), () => S.pend.delete(p));
        return p;
      },
    };
    ctx.window = ctx;
    ctx.addEventListener = () => {};
    vm.createContext(ctx);
    vm.runInContext(code, ctx);
    const U = ctx.FUNERGY_USAGE;
    U.now = () => S.t + d.skew;
    U.mono = () => S.t + d.mono;
    U._t.st.lastTick = U.now();
    const fire = n => { for (const f of doc.L[n] || []) f({}); };
    // 本当に使っていた時間（見えていて起きているあいだ・最初の操作から）。数えた時間はこの中にしかない
    const begin = () => { if (!d.open) d.open = { s: S.t, p: ctx.curPage, vs: ctx.curStore }; };
    const end = () => { if (d.open) { d.truth.push({ ...d.open, e: S.t }); d.open = null; } };
    Object.assign(d, {
      U, ctx, st: U._t.st,
      act: () => { if (doc.visibilityState !== 'visible') { doc.visibilityState = 'visible'; fire('visibilitychange'); } begin(); fire('pointerdown'); },
      go: p => { end(); ctx.curPage = p; begin(); fire('click'); U._t.check(U.now()); },
      hide: () => { d.wakeUp(); end(); doc.visibilityState = 'hidden'; fire('visibilitychange'); },
      step: ms => { end(); d.skew += ms; },                                  // 端末の時計が直る（止まらない時計は動かない）
      // スリープ：見張りも操作も無い。monoStops なら止まらない時計も止まる（iPhone）
      sleep: (ms, monoStops) => { if (!d.awake) return; end(); d.awake = false; d.sleepAt = S.t; d.wake = S.t + ms; d.monoStops = monoStops; },
      wakeUp: () => { if (d.awake) return; if (d.monoStops) d.mono -= S.t - d.sleepAt; d.awake = true; },
    });
    S.devs.push(d);
    return d;
  };
  // 本当の時刻 T まで進める（起きている端末は 15 秒ごとに見張り）
  S.to = async T => {
    while (S.t + 15e3 <= T) {
      S.t += 15e3;
      for (const d of S.devs) {
        if (!d.awake && S.t >= d.wake) d.wakeUp();
        if (d.awake) d.U._t.tick();
      }
      await S.settle();
    }
    if (S.t < T) S.t = T;
  };
  S.at = async (when, fn) => { await S.to(typeof when === 'number' ? when : hst(when)); fn(); await S.settle(); };
  S.flushAll = async () => { for (const d of S.devs) { d.online = true; await d.U._t.flush(false); await S.settle(); } };
  return S;
}

async function sunday(S) {
  await S.w.q(`select usage_private.nightly('2027-01-18')`);
  const daily = await S.w.q(`select hr, basis, store, page, dv, sh, grp, people, secs from usage_private.daily where day = '2027-01-10' order by hr, basis, store`);
  const weekly = await S.w.q(`select basis, store, people, days from usage_private.weekly where week = '2027-01-10' and grp = '*' and page = '*' and tab = '*' and dv = '*' and sh = '*' order by basis, store`);
  const tot = daily.find(r => r.hr === -1 && r.basis === '-' && r.page === '*' && r.grp === '*' && r.dv === '*' && r.sh === '*');
  return { daily, weekly, tot };
}

test('Codex #284 の 5 回目の P1（通し）：送るのが 3 秒・62 秒遅れて届いても、端末の時計が ±10 分ずれていても、土曜に使い終えた人は日曜の人数に入らない（店ごとの行は作らない）／本当に日曜に 3 人なら作る', async () => {
  for (const [delay, real3, skew] of [[3e3, false, 0], [62e3, false, 0], [62e3, false, 10 * MIN], [62e3, false, -10 * MIN], [3e3, true, 0], [62e3, true, 7 * MIN]]) {
    const label = JSON.stringify({ delay, real3, skew });
    const S = await sim();
    S.t = hst('2027-01-09 23:50');
    const e8 = S.device('E8', { skew }), e12 = S.device('E12', { skew: -3 * MIN }), e13 = S.device('E13', { skew: 2 * MIN });
    // E8：土曜 23:56:30〜23:59:59（終わると同時に送る＝見えなくなった時。その送信が delay 遅れて届く）
    for (let t = hst('2027-01-09 23:56:30'); t < hst('2027-01-09 23:59:59'); t += 30e3) await S.at(t, () => e8.act());
    await S.at('2027-01-09 23:59:59', () => { e8.next = [delay, 100]; e8.hide(); });
    assert.ok(S.log.some(x => x.emp === 'E8' && x.sent.segs.length && x.got.saved === 1), '届いた ' + label);
    // 日曜：同じ店の別の 2 人が 00:01〜00:04
    for (let t = hst('2027-01-10 00:01'); t < hst('2027-01-10 00:04'); t += 30e3) await S.at(t, () => { e12.act(); e13.act(); });
    await S.at('2027-01-10 00:04', () => { e12.hide(); e13.hide(); });
    if (real3) {                                                             // E8 は本当に日曜にも使った
      for (let t = hst('2027-01-10 00:05'); t < hst('2027-01-10 00:08'); t += 30e3) await S.at(t, () => e8.act());
      await S.at('2027-01-10 00:08', () => e8.hide());
    }
    await S.flushAll();
    assert.ok((await S.w.q('select count(*)::int n from usage_private.segs'))[0].n >= 3, label);
    const { daily, weekly, tot } = await sunday(S);
    if (!real3) {
      assert.equal(tot.people, 2, '日曜は 2 人 ' + label);
      assert.ok(!daily.some(r => r.basis !== '-'), '店ごとの行（所属店舗・見ている店）は作らない ' + label);
      assert.deepEqual(weekly.map(r => [r.basis, r.store, r.people]), [['-', '*', 2]], label);
      // E8 の土曜の区間は本当の時刻（不確かさ 0.4 秒ほど）で残る＝日曜の秒にも入らない
      assert.ok(Math.abs(tot.secs - 360) <= 2, '日曜の秒は 2 人の 6 分（E8 の秒は入らない） ' + label + ' ' + tot.secs);
    } else {
      assert.equal(tot.people, 3, label);
      assert.deepEqual(daily.filter(r => r.basis !== '-' && r.hr === -1 && r.page === '*' && r.dv === '*').map(r => [r.basis, r.store, r.people]).sort(), [['home', 'S1', 3], ['vs', 'S1', 3]], label);
      assert.deepEqual(weekly.map(r => [r.basis, r.store, r.people]), [['-', '*', 3], ['home', 'S1', 3], ['vs', 'S1', 3]], label);
    }
    for (const r of weekly.filter(x => x.days)) assert.equal(r.days.reduce((a, b) => a + b, 0), r.people, label);
  }
});

test('Codex #284 の 5 回目の P1（通し・Codex の手順）：12:00 開始・13:00 停止・14:00 再開。古い番号のまま 5 分遅れの時計でオフラインのまま 13:01〜13:02 に使い、14:01 に時計が直ってから送っても残らない（時計が直らなくても同じ）', async () => {
  for (const fix of [true, false]) {
    const S = await sim({ enabled: false });
    S.t = hst('2027-01-06 11:59');
    await S.setEnabled(true, '2027-01-06 12:00');
    const d = S.device('E8', { skew: -5 * MIN });                          // 端末の時計は 5 分遅れ
    for (let t = hst('2027-01-06 12:00:30'); t < hst('2027-01-06 12:10'); t += 30e3) await S.at(t, () => d.act());
    await S.at('2027-01-06 12:10', () => d.hide());                         // 12:00〜12:10 は送れて残る
    await S.at('2027-01-06 12:50', () => { d.online = false; });
    await S.to(hst('2027-01-06 13:00')); await S.setEnabled(false, '2027-01-06 13:00');
    for (let t = hst('2027-01-06 13:01'); t < hst('2027-01-06 13:02'); t += 20e3) await S.at(t, () => d.act());
    await S.at('2027-01-06 13:02', () => d.hide());                         // 端末の記録は 12:56〜12:57（オフライン・番号 1）
    assert.ok(d.st.q.some(i => i.s.pd === 1 && Math.abs(i.s.s - hst('2027-01-06 13:01')) < 2000), 'アプリは本当の時刻（13:01）に直して残している');
    await S.to(hst('2027-01-06 14:00')); await S.setEnabled(true, '2027-01-06 14:00');
    await S.at('2027-01-06 14:01', () => { if (fix) d.step(5 * MIN); d.online = true; });   // 再接続時に時計が直る
    for (let t = hst('2027-01-06 14:01:10'); t < hst('2027-01-06 14:05'); t += 30e3) await S.at(t, () => d.act());
    await S.at('2027-01-06 14:05', () => d.hide());
    await S.flushAll();
    const rows = await S.w.q(`select extract(epoch from s)*1000 s, extract(epoch from e)*1000 e from usage_private.segs order by s`);
    const stop = [hst('2027-01-06 13:00'), hst('2027-01-06 14:00')];
    assert.ok(!rows.some(r => Number(r.e) > stop[0] && Number(r.s) < stop[1]), '止めていたあいだにかかる区間は無い ' + JSON.stringify({ fix, rows }));
    assert.ok(rows.some(r => Number(r.s) < hst('2027-01-06 12:11')), '12 時台は残る');
    const sent13 = S.log.filter(x => x.sent.segs.some(g => g.s >= stop[0] && g.s < stop[1]));
    assert.ok(sent13.length >= 1 && sent13.every(x => x.got.dropped >= 1), '13:01 の区間は送ったが受け取られない ' + fix);
    if (fix) assert.ok(rows.some(r => Number(r.s) >= hst('2027-01-06 14:01')), '時計が直って測り直したあとの 14 時台は残る');
  }
});

test('乱数で確かめる（通し）：届くまでの時間（〜90 秒）・端末の時計のずれ（±10 分）・使っている途中で時計が直る・スリープで止まらない時計が止まる、がどうあっても、残した行（会社全体の合計を除く）には本当にその行で人数に数える秒以上使った人が 3 人以上いる・人数はその数をこえない', async () => {
  const H = 3600e3, D = 24 * H;
  const day0 = d => Date.parse(d + 'T00:00:00-10:00');
  const who = { E1: ['mgr', 'OFFICE'], E2: ['mgr', 'OFFICE'], E3: ['mgr', 'OFFICE'], E5: ['mgr', 'S1'], E6: ['g4', 'S1'], E7: ['staff', 'S1'], E8: ['staff', 'S1'],
    E9: ['staff', 'S2'], E10: ['staff', 'S2'], E11: ['g4', 'S2'], E12: ['staff', 'S1'], E13: ['staff', 'S1'] };
  const pages = [['mypage', ''], ['dashboard', ''], ['budget', 'daily']];
  let checked = 0, people = 0;
  for (let seed = 1; seed <= 4; seed++) {
    let r = seed * 104729;
    const rnd = () => (r = (r * 48271) % 2147483647) / 2147483647;
    const pick = a => a[Math.floor(rnd() * a.length)];
    const S = await sim();
    const min = (await S.w.q('select usage_private.min_secs() m'))[0].m;
    S.t = hst('2027-01-09 23:40');
    const delay = () => { const x = rnd(); return (x < 0.7 ? [20 + rnd() * 480, 20 + rnd() * 480] : x < 0.9 ? [rnd() * 5e3, rnd() * 5e3] : [5e3 + rnd() * 85e3, rnd() * 5e3]).map(Math.round); };
    const ev = [];
    for (const e of Object.keys(who)) {
      const d = S.device(e, { skew: Math.round((rnd() * 2 - 1) * 10 * MIN), store: pick(['S1', 'S2', 'ALL']), delay });
      const n = 1 + Math.floor(rnd() * 3);
      for (let k = 0; k < n; k++) {
        const start = pick([hst('2027-01-09 23:55'), hst('2027-01-10 00:50'), hst('2027-01-09 23:58')]) + Math.floor(rnd() * 8 * MIN) + k * 12 * MIN;
        const len = 20e3 + Math.floor(rnd() * 6 * MIN);
        const [p, t] = pick(pages);
        ev.push({ t: start, fn: () => { d.ctx.curPage = p; d.ctx.budgetTab = t || 'daily'; d.act(); } });
        for (let x = start + 30e3; x < start + len; x += 20e3 + Math.floor(rnd() * 30e3)) ev.push({ t: x, fn: () => { if (d.awake) d.act(); } });
        if (rnd() < 0.2) ev.push({ t: start + Math.floor(rnd() * len), fn: () => d.step(Math.round((rnd() * 2 - 1) * 5 * MIN)) });          // 時計が直る
        if (rnd() < 0.15) { const at = start + Math.floor(rnd() * len), L = 30e3 + Math.floor(rnd() * 3 * MIN); ev.push({ t: at, fn: () => d.sleep(L, rnd() < 0.7) }); }   // スリープ
        ev.push({ t: start + len, fn: () => d.hide() });
      }
    }
    ev.sort((a, b) => a.t - b.t);
    for (const x of ev) await S.at(x.t, x.fn);
    for (const d of S.devs) d.hide();
    await S.settle();
    await S.flushAll();
    await S.w.q(`select usage_private.nightly('2027-01-19')`);
    const truth = S.devs.flatMap(d => d.truth.map(g => ({ ...g, e8: d.emp })));
    const present = (row, from, to) => {
      const by = new Map();
      for (const g of truth) {
        const [grp, home] = who[g.e8];
        if (!((row.grp === '*' || grp === row.grp) && (row.page === '*' || g.p === row.page) && (row.dv === '*' || row.dv === 'pc') && (row.sh === '*' || row.sh === 'web')
          && (row.basis === '-' || (row.basis === 'vs' ? g.vs === row.store : home === row.store)))) continue;
        by.set(g.e8, (by.get(g.e8) || 0) + Math.max(0, Math.min(g.e, to) - Math.max(g.s, from)));
      }
      return [...by.values()].filter(ms => ms >= min * 1000).length;
    };
    for (const row of await S.w.q(`select day::text as day, hr, basis, store, grp, page, tab, dv, sh, people from usage_private.daily`)) {
      const total = row.hr === -1 && row.basis === '-' && row.grp === '*' && row.page === '*' && row.dv === '*' && row.sh === '*';
      const from = day0(row.day) + (row.hr === -1 ? 0 : row.hr * H), to = row.hr === -1 ? day0(row.day) + D : from + H;
      const n = present(row, from, to);
      assert.ok(row.people <= n, `数えすぎ ${JSON.stringify({ seed, row, n })}`);
      if (total) people += row.people;
      if (!total) { assert.ok(n >= 3, `3 人未満の行 ${JSON.stringify({ seed, row, n })}`); checked++; }
    }
    for (const row of await S.w.q(`select week::text as week, basis, store, grp, page, tab, dv, sh, people, days from usage_private.weekly`)) {
      const total = row.basis === '-' && row.grp === '*' && row.page === '*' && row.dv === '*' && row.sh === '*';
      const n = present(row, day0(row.week), day0(row.week) + 7 * D);
      assert.ok(row.people <= n, `数えすぎ（週） ${JSON.stringify({ seed, row, n })}`);
      if (row.days) assert.equal(row.days.reduce((a, b) => a + b, 0), row.people);
      if (!total) { assert.ok(n >= 3, `3 人未満の行（週） ${JSON.stringify({ seed, row, n })}`); checked++; }
    }
  }
  assert.ok(checked >= 20, '確かめた行の数 ' + checked);
  assert.ok(people >= 20, '数えた人（日ごとの会社全体） ' + people);
});
