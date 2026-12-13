// v1267（UI案116 の段階①）：使われ方の記録の SQL（20270102090000_usage_beat）を PGlite で。合成データだけ（名前は架空）。本番にはつながない。
// 仕様：docs/USAGE_RECORD_V1267_JA.md
import test from 'node:test';
import assert from 'node:assert/strict';
import { world, seg, hst, sid, MIG, PGlite } from './usage-world-v1267.mjs';

const AT = '2027-01-06 23:00';                       // 受け取った時刻（ハワイ時間・水曜）
const at = s => new Date(hst(s)).toISOString();
const tables = ['settings', 'salts', 'weeks_done', 'seen', 'segs', 'daily', 'weekly'];
async function dumpAll(w) {
  let out = '';
  for (const t of tables) out += JSON.stringify(await w.q(`select * from usage_private.${t}`));
  return out;
}

test('スイッチが OFF（入れた直後）：何も残さず {off:true}・usage_on も false', async () => {
  const w = await world({ enabled: false });
  assert.deepEqual(await w.beat('E8', [seg({ s: '2027-01-06 09:00', e: '2027-01-06 09:10' })], at(AT)), { off: true });
  assert.equal((await w.q('select count(*)::int n from usage_private.segs'))[0].n, 0);
  assert.equal((await w.q('select count(*)::int n from usage_private.salts'))[0].n, 0);
  assert.deepEqual((await w.q('select public.usage_on() r'))[0].r, { on: false });
});

test('受け取る：区分（スタッフ・店長・マネージャー／本部）と所属店舗をサーバーが付ける。名前・社員 ID はどこにも残らない', async () => {
  const w = await world();
  const who = { E8: ['staff', 'S1'], E10: ['staff', 'S2'], E7: ['staff', 'S1'], E6: ['g4', 'S1'], E11: ['g4', 'S2'], E5: ['mgr', 'S1'], E2: ['mgr', 'OFFICE'], E3: ['mgr', 'OFFICE'], E1: ['mgr', 'OFFICE'] };
  for (const e of Object.keys(who)) assert.deepEqual(await w.beat(e, [seg({ s: '2027-01-06 09:00', e: '2027-01-06 09:10', vs: 'ALL' })], at(AT)), { saved: 1, dropped: 0 }, e);
  const rows = await w.q('select grp, home, vs, wk from usage_private.segs order by s, id');
  assert.equal(rows.length, 9);
  const got = rows.map(r => r.grp + '/' + r.home).sort();
  assert.deepEqual(got, Object.values(who).map(x => x.join('/')).sort());
  assert.ok(rows.every(r => r.vs === 'ALL' && /^[0-9a-f]{32}$/.test(r.wk)));
  assert.equal(new Set(rows.map(r => r.wk)).size, 9, '人ごとに別の週の番号');
  // 列に名前・社員 ID・端末の印は無い
  const cols = (await w.q(`select table_name, column_name from information_schema.columns where table_schema = 'usage_private'`)).map(r => r.column_name);
  for (const c of ['emp', 'emp_id', 'name', 'device', 'ua', 'ip', 'user_agent']) assert.ok(!cols.includes(c), c);
  const all = await dumpAll(w);
  for (const s of ['"E8"', '"E2"', 'Cam Crew', 'Gabe GM', 'E10']) assert.ok(!all.includes(s), s + ' が残っていない');
});

test('同じ区間を 2 回送っても 1 つ・形の合わないもの・時刻の範囲の外は捨てる・知らない画面は other・知らないタブは画面だけ', async () => {
  const w = await world();
  const a = seg({ s: '2027-01-06 09:00', e: '2027-01-06 09:10', p: 'budget', t: 'daily' });
  assert.deepEqual(await w.beat('E8', [a], at(AT)), { saved: 1, dropped: 0 });
  assert.deepEqual(await w.beat('E8', [a], at(AT)), { saved: 0, dropped: 0 }, '同じ ID は数えない（受け取った扱い）');
  const bad = [
    { ...seg({ s: '2027-01-06 09:00', e: '2027-01-06 09:00' }) },               // 長さ 0
    { ...seg({ s: '2027-01-06 05:00', e: '2027-01-06 08:30' }) },               // 3 時間より長い
    { ...seg({ s: '2027-01-05 10:00', e: '2027-01-05 10:10' }) },               // 36 時間より前
    { ...seg({ s: '2027-01-06 23:05', e: '2027-01-06 23:20' }) },               // 10 分より先
    { ...seg({ s: '2027-01-06 09:00', e: '2027-01-06 09:10' }), id: 'XYZ' },    // ID の形
    { ...seg({ s: '2027-01-06 09:00', e: '2027-01-06 09:10' }), p: 'Budget' },  // 画面の名前の形
    { ...seg({ s: '2027-01-06 09:00', e: '2027-01-06 09:10' }), s: '1' },       // 数でない
    'x',
  ];
  assert.deepEqual(await w.beat('E8', bad, at(AT)), { saved: 0, dropped: bad.length });
  const odd = [
    seg({ s: '2027-01-06 10:00', e: '2027-01-06 10:05', p: 'secret_page' }),
    seg({ s: '2027-01-06 10:05', e: '2027-01-06 10:06', p: 'budget', t: 'nope' }),
    seg({ s: '2027-01-06 10:06', e: '2027-01-06 10:07', p: 'mypage', t: 'daily' }),
    { ...seg({ s: '2027-01-06 10:07', e: '2027-01-06 10:08', vs: 'S9' }), how: 'weird', dv: 'toaster', sh: 'x', nv: 'true' },
  ];
  assert.deepEqual(await w.beat('E8', odd, at(AT)), { saved: 4, dropped: 0 });
  const r = await w.q(`select page, tab, vs, how, dv, sh, nv from usage_private.segs where s >= '2027-01-06 20:00+00' order by s`);
  assert.deepEqual(r.map(x => [x.page, x.tab, x.vs, x.how, x.dv, x.sh, x.nv]), [
    ['other', '', 'S1', 'nav', 'pc', 'web', true], ['budget', '', 'S1', 'nav', 'pc', 'web', true], ['mypage', '', 'S1', 'nav', 'pc', 'web', true],
    ['dashboard', '', '', 'other', 'other', 'web', false]]);
  assert.ok(!(await dumpAll(w)).includes('secret_page'), '知らない画面の名前は残さない');
});

test('退職した人・知らない社員 ID・形の合わない本文は断る', async () => {
  const w = await world();
  const s1 = [seg({ s: '2027-01-06 09:00', e: '2027-01-06 09:10' })];
  await assert.rejects(w.beat('E14', s1, at(AT)), /forbidden/);
  await assert.rejects(w.beat('E99', s1, at(AT)), /forbidden/);
  await assert.rejects(w.beat('', s1, at(AT)), /forbidden/);
  await assert.rejects(w.pg.query(`select usage_private.beat_at('{"emp_id":"E8","segs":{}}'::jsonb, now())`), /bad_value/);
  assert.equal((await w.q('select count(*)::int n from usage_private.segs'))[0].n, 0);
});

test('週の番号：同じ人・同じ週は同じ・週が変われば別（乱数は週ごと）・人が違えば別', async () => {
  const w = await world();
  await w.beat('E8', [seg({ s: '2027-01-08 09:00', e: '2027-01-08 09:10' })], at('2027-01-08 23:00'));     // 金（週 01-03）
  await w.beat('E8', [seg({ s: '2027-01-09 09:00', e: '2027-01-09 09:10' })], at('2027-01-09 23:00'));     // 土（同じ週）
  await w.beat('E8', [seg({ s: '2027-01-10 09:00', e: '2027-01-10 09:10' })], at('2027-01-10 23:00'));     // 日（次の週）
  await w.beat('E12', [seg({ s: '2027-01-09 10:00', e: '2027-01-09 10:10' })], at('2027-01-09 23:00'));
  const r = await w.q(`select week::text w, wk from usage_private.segs order by s`);
  assert.deepEqual(r.map(x => x.w), ['2027-01-03', '2027-01-03', '2027-01-03', '2027-01-10']);
  assert.equal(r[0].wk, r[1].wk);
  assert.notEqual(r[0].wk, r[3].wk, '週が変われば別の番号');
  assert.notEqual(r[0].wk, r[2].wk, '同じ週でも人が違えば別');
  assert.equal((await w.q('select count(*)::int n from usage_private.salts'))[0].n, 2);
});

test('数え方：2 台の重なりはあとから始まった区間に・1 時間のマスに分ける・利用は 30 分あき／ログインし直しで区切る', async () => {
  const w = await world();
  await w.beat('E8', [
    seg({ s: '2027-01-06 09:50', e: '2027-01-06 10:30', p: 'dashboard', dv: 'pc', ns: true }),
    seg({ s: '2027-01-06 10:10', e: '2027-01-06 10:15', p: 'budget', t: 'daily', dv: 'iphone' }),   // 別の端末で重なる
    seg({ s: '2027-01-06 10:40', e: '2027-01-06 10:50', p: 'mypage' }),                              // 10 分あき：同じ利用
    seg({ s: '2027-01-06 11:30', e: '2027-01-06 11:40', p: 'mypage', nv: false }),                   // 40 分あき：新しい利用
    seg({ s: '2027-01-06 11:41', e: '2027-01-06 11:45', p: 'tasks', t: 'wr', ns: true }),            // ログインし直し：新しい利用
  ], at(AT));
  const f = await w.q(`select page, tab, hr, sum(secs)::int secs, sum(views)::int views, sum(uses)::int uses from usage_private.facts('2027-01-06', '2027-01-06') group by 1, 2, 3 order by 3, 1`);
  const m = Object.fromEntries(f.map(x => [`${x.page}|${x.tab}|${x.hr}`, x]));
  assert.equal(m['dashboard||9'].secs, 600, '09:50〜10:00');
  assert.equal(m['dashboard||10'].secs, 1500, '10:00〜10:30 から重なった 5 分を除く');
  assert.equal(m['budget|daily|10'].secs, 300, '重なった 5 分はあとから始まった iPhone に');
  assert.equal(m['mypage||10'].secs, 600);
  assert.equal(m['mypage||11'].secs, 600);
  assert.equal(m['tasks|wr|11'].secs, 240);
  const tot = f.reduce((a, x) => ({ secs: a.secs + x.secs, views: a.views + x.views, uses: a.uses + x.uses }), { secs: 0, views: 0, uses: 0 });
  assert.deepEqual(tot, { secs: 3840, views: 4, uses: 3 }, '合計は重なりを 1 回だけ（40＋10＋10＋4 分）・閲覧は nv の 4・利用は 3');
});

test('集計：3 人未満の行は残さない（その日の会社全体の合計だけ残す）・店 × 区分の行は作らない', async () => {
  const w = await world();
  // 予実 › Daily は 2 人・マイページは 3 人
  for (const e of ['E8', 'E12']) await w.beat(e, [seg({ s: '2027-01-06 09:00', e: '2027-01-06 09:20', p: 'budget', t: 'daily', ns: true })], at(AT));
  for (const e of ['E8', 'E12', 'E13']) await w.beat(e, [seg({ s: '2027-01-06 10:00', e: '2027-01-06 10:10', p: 'mypage', ns: true })], at(AT));
  // 1 人しか使っていない日
  await w.beat('E6', [seg({ s: '2027-01-05 23:00', e: '2027-01-05 23:10', p: 'mypage', ns: true })], at(AT));
  await w.q(`select usage_private.nightly('2027-01-07')`);
  const d = await w.q(`select day::text as day, hr, basis, store, grp, page, tab, dv, sh, people, uses, secs, views from usage_private.daily`);
  assert.ok(d.length > 0);
  assert.ok(d.every(r => r.people >= 3 || (r.hr === -1 && r.basis === '-' && r.store === '*' && r.grp === '*' && r.page === '*' && r.tab === '*' && r.dv === '*' && r.sh === '*')),
    '3 人未満は会社全体の合計だけ');
  assert.ok(!d.some(r => r.page === 'budget'), '予実（2 人）の行は無い');
  const mp = d.find(r => r.day === '2027-01-06' && r.page === 'mypage' && r.hr === -1 && r.basis === '-' && r.dv === '*' && r.grp === '*');
  assert.deepEqual([mp.people, mp.secs, mp.views], [3, 1800, 3]);
  const one = d.filter(r => r.day === '2027-01-05');
  assert.equal(one.length, 1, '1 人の日は会社全体の 1 行だけ');
  assert.equal(one[0].people, 1);
  const tot = d.find(r => r.day === '2027-01-06' && r.hr === -1 && r.basis === '-' && r.page === '*' && r.dv === '*' && r.grp === '*' && r.sh === '*');
  assert.deepEqual([tot.people, tot.secs, tot.uses], [3, 4200, 5], '利用は 2 人が 2 回（40 分あき）＋1 人が 1 回');
  assert.ok(d.some(r => r.basis === 'vs' && r.store === 'S1' && r.page === 'mypage'), '店（見ている店）× 画面');
  assert.ok(d.some(r => r.basis === 'home' && r.store === 'S1'), '所属店舗');
  assert.ok(!d.some(r => r.store !== '*' && r.grp !== '*'), '店 × 区分は無い');
  await assert.rejects(w.pg.query(`insert into usage_private.daily(day, store, grp, people, uses, secs, views) values ('2027-01-01', 'S1', 'g4', 5, 1, 1, 1)`), /check/i);
});

test('Codex #284 P1：日曜 0 時をまたぐ区間は週ごとに分ける（同じ人を 2 人と数えない・前の週を消す前と後で同じ・閲覧と利用を 2 回数えない）', async () => {
  const w = await world();
  const daily = async d => (await w.q(`select hr, basis, store, page, people, uses, secs, views from usage_private.daily where day = $1 order by hr, basis, store, page`, [d]));
  const tot = rows => rows.find(r => r.hr === -1 && r.basis === '-' && r.page === '*');
  for (const e of ['E8', 'E12']) {
    const a = seg({ s: '2027-01-09 23:58', e: '2027-01-10 00:02', p: 'mypage', vs: 'S1', ns: true, nv: true });
    const b = seg({ s: '2027-01-10 00:02', e: '2027-01-10 00:05', p: 'mypage', vs: 'S1', ns: false, nv: false });
    assert.deepEqual(await w.beat(e, [a, b], at('2027-01-10 01:00')), { saved: 2, dropped: 0 });
    assert.deepEqual(await w.beat(e, [a], at('2027-01-10 01:00')), { saved: 0, dropped: 0 }, '送り直しても増えない');
  }
  const r = await w.q(`select week::text w, s, e, nv, ns, sp, how from usage_private.segs order by s, e`);
  assert.equal(r.length, 6, '2 人 ×（前の週の 2 分・次の週の 2 分・次の週の 3 分）');
  assert.deepEqual(r.filter(x => x.sp).map(x => [x.w, x.nv, x.ns]), [['2027-01-10', false, false], ['2027-01-10', false, false]]);
  assert.deepEqual(r.filter(x => x.w === '2027-01-03').map(x => x.how), ['cont', 'cont']);
  await w.q(`select usage_private.nightly('2027-01-11')`);                 // 月曜：前の週を集計して消す
  const mon = await daily('2027-01-10');
  assert.deepEqual([tot(mon).people, tot(mon).secs, tot(mon).uses, tot(mon).views], [2, 600, 0, 0], '日曜：2 人・600 秒・利用と閲覧は土曜に');
  assert.ok(!mon.some(x => x.basis !== '-'), '2 人なので店ごとの行は無い');
  const sat = tot(await daily('2027-01-09'));
  assert.deepEqual([sat.people, sat.secs, sat.uses, sat.views], [2, 240, 2, 2]);
  assert.equal((await w.q(`select count(*)::int n from usage_private.segs where week = '2027-01-03'`))[0].n, 0, '前の週の明細は消えた');
  await w.q(`select usage_private.nightly('2027-01-12')`);                 // 火曜：前の週を消したあとに作り直す
  assert.deepEqual(await daily('2027-01-10'), mon, '前の週を消す前と後で同じ');
  const wk = (await w.q(`select people, secs from usage_private.weekly where week = '2027-01-03' and basis = '-' and grp = '*' and page = '*' and dv = '*' and sh = '*' and store = '*'`))[0];
  assert.deepEqual([wk.people, wk.secs], [2, 240]);
});

test('Codex #284 の 3 回目の P1：区間は最初に届いた時の扱いで決める（時計の直しが数秒違う送り直し・前の週を消したあとの送り直しでも、日曜の人数が増えない）', async () => {
  const w = await world();
  const daily = async d => (await w.q(`select hr, basis, store, page, people, uses, secs, views from usage_private.daily where day = $1 order by hr, basis, store, page`, [d]));
  const tot = rows => rows.find(r => r.hr === -1 && r.basis === '-' && r.page === '*');
  // Codex の手順：土曜 23:58〜日曜 00:00 の区間を 00:00 に遅れなしで受け取る（分けない）
  const a = seg({ s: '2027-01-09 23:58', e: '2027-01-10 00:00', p: 'mypage', vs: 'S1', ns: true });
  assert.deepEqual(await w.beat('E8', [a], at('2027-01-10 00:00')), { saved: 1, dropped: 0 });
  // 日曜 00:01〜00:04 に別の 2 人
  for (const e of ['E12', 'E13']) await w.beat(e, [seg({ s: '2027-01-10 00:01', e: '2027-01-10 00:04', p: 'mypage', vs: 'S1', ns: true })], at('2027-01-10 00:05'));
  await w.q(`select usage_private.roll_days('2027-01-09', '2027-01-10')`);
  const before = await daily('2027-01-10');
  assert.deepEqual([tot(before).people, tot(before).secs], [2, 360]);
  assert.ok(!before.some(x => x.basis !== '-'), '2 人なので店ごとの行は無い');
  // 答えが届かず、同じ ID・同じ時刻で 00:05 に送り直し、00:05:03 に届く（ずれの直しが 3 秒＝日曜にまたがって見える）
  const resend = () => w.beat('E8', [a], new Date(hst('2027-01-10 00:05') + 3000).toISOString(), '1267', hst('2027-01-10 00:05'));
  assert.deepEqual(await resend(), { saved: 0, dropped: 0 }, '送り直しは何も足さない');
  assert.equal((await w.q(`select count(*)::int n from usage_private.segs`))[0].n, 3, '後ろの半分も足さない');
  await w.q(`select usage_private.roll_days('2027-01-09', '2027-01-10')`);
  assert.deepEqual(await daily('2027-01-10'), before, '日曜は 2 人・360 秒のまま・店ごとの行は無い');
  // 月曜：前の週を集計して明細を消す。そのあとの送り直し（36 時間の中）も何も足さない
  await w.q(`select usage_private.nightly('2027-01-11')`);
  assert.equal((await w.q(`select count(*)::int n from usage_private.segs where week = '2027-01-03'`))[0].n, 0);
  assert.deepEqual(await w.beat('E8', [a], at('2027-01-11 03:10'), '1267', hst('2027-01-11 03:10') - 3000), { saved: 0, dropped: 0 });
  assert.equal((await w.q(`select count(*)::int n from usage_private.segs where week = '2027-01-10'`))[0].n, 2);
  await w.q(`select usage_private.roll_days('2027-01-10', '2027-01-10')`);
  assert.deepEqual(await daily('2027-01-10'), before);
  // 捨てた区間の送り直しも、最初の扱いのまま（あとで受け取ることはない）
  const bad = seg({ s: '2027-01-11 03:00', e: '2027-01-11 03:05', pd: 9 });
  assert.deepEqual(await w.beat('E8', [bad], at('2027-01-11 03:10')), { saved: 0, dropped: 1 });
  assert.deepEqual(await w.beat('E8', [{ ...bad, pd: 1 }], at('2027-01-11 03:10')), { saved: 0, dropped: 0 });
  // 届いた ID は 3 日で消す（送り直しが届きうるのは 36 時間まで）
  await w.q(`update usage_private.seen set at = now() - interval '4 days' where id = $1`, [a.id]);
  await w.q(`select usage_private.nightly(current_date)`);
  assert.equal((await w.q(`select count(*)::int n from usage_private.seen where id = $1`, [a.id]))[0].n, 0);
  assert.equal((await w.q(`select count(*)::int n from usage_private.seen where id = $1`, [bad.id]))[0].n, 1);
});

test('Codex #284 の 4 回目の P1：最初の送信が 3 秒遅れて届いても、日曜の人数は 2 人のまま・店ごとの行は作らない（正しい時計・送り直しなし）／本当に 3 人なら作る', async () => {
  for (const real3 of [false, true]) {
    const w = await world();
    const daily = async d => (await w.q(`select hr, basis, store, page, dv, people, uses, secs, views from usage_private.daily where day = $1 order by hr, basis, store, page, dv`, [d]));
    const tot = rows => rows.find(r => r.hr === -1 && r.basis === '-' && r.page === '*' && r.store === '*' && r.dv === '*');
    // 土曜 23:58:00〜23:59:59 に使った人（E8）が、終わると同時に送る。正しい時計（ct＝23:59:59）・届いたのは 3 秒後の日曜 00:00:02
    const a = { ...seg({ s: '2027-01-09 23:58', e: '2027-01-09 23:59', p: 'mypage', vs: 'S1', ns: true }), e: hst('2027-01-09 23:59') + 59000 };
    const r0 = await w.beat('E8', [a], new Date(hst('2027-01-10 00:00') + 2000).toISOString(), '1267', hst('2027-01-09 23:59') + 59000);
    assert.deepEqual(r0, { saved: 1, dropped: 0 });
    // 日曜に使ったのは同じ店の別の 2 人（3 分ずつ）
    for (const e of ['E12', 'E13']) await w.beat(e, [seg({ s: '2027-01-10 00:01', e: '2027-01-10 00:04', p: 'mypage', vs: 'S1', ns: true })], at('2027-01-10 00:05'));
    if (real3) await w.beat('E8', [seg({ s: '2027-01-10 00:05', e: '2027-01-10 00:08', p: 'mypage', vs: 'S1', ns: true, pd: 1 })], at('2027-01-10 00:09'));   // 本当に日曜にも使った
    await w.q(`select usage_private.roll_days('2027-01-09', '2027-01-10')`);
    const sun = await daily('2027-01-10');
    if (!real3) {
      assert.equal(tot(sun).people, 2, '日曜の人数：届くまでの 3 秒で日曜に入った 2 秒の人は数えない');
      assert.ok(Math.abs(tot(sun).secs - 362) <= 1, '秒は全部を足す（2 人の 360 秒＋ずれた 2 秒）');
      assert.ok(!sun.some(x => x.basis !== '-'), '店ごとの行（所属店舗・見ている店）は作らない');
      assert.ok(!sun.some(x => x.hr === 0), '0 時の行も作らない（2 人）');
      assert.equal(tot(await daily('2027-01-09')).people, 1, '土曜は E8 の 1 人');
    } else {
      assert.equal(tot(sun).people, 3);
      assert.deepEqual(sun.filter(x => x.basis !== '-' && x.hr === -1 && x.page === '*' && x.dv === '*').map(x => [x.basis, x.store, x.people]).sort(), [['home', 'S1', 3], ['vs', 'S1', 3]], '本当に 3 人なら店ごとの行を作る');
    }
    // 週の集計も同じ（次の週＝日曜からの週）
    await w.q(`select usage_private.nightly('2027-01-18')`);
    const wk = await w.q(`select basis, store, people from usage_private.weekly where week = '2027-01-10' and grp = '*' and page = '*' and tab = '*' and dv = '*' and sh = '*' order by basis, store`);
    assert.deepEqual(wk.map(x => [x.basis, x.store, x.people]), real3 ? [['-', '*', 3], ['home', 'S1', 3], ['vs', 'S1', 3]] : [['-', '*', 2]]);
    const tw = (await w.q(`select days, nonusers from usage_private.weekly where week = '2027-01-10' and basis = '-' and store = '*' and grp = '*' and page = '*' and tab = '*' and dv = '*' and sh = '*'`))[0];
    assert.equal(tw.days.reduce((x, y) => x + y, 0), real3 ? 3 : 2, '何日使ったかの分布も 2 秒の人を数えない');
    assert.equal(tw.nonusers, 12 - (real3 ? 3 : 2));
  }
});

test('人数は、その行で 1 分以上使った人（1 分未満の人は数えず、秒・閲覧・利用は足す）・3 人未満の行を残さない決まりもこの人数で', async () => {
  const w = await world();
  // 同じ店・同じ画面：3 人が 30 秒ずつ・2 人が 2 分ずつ
  for (const e of ['E8', 'E12', 'E13']) await w.beat(e, [{ ...seg({ s: '2027-01-06 10:00', e: '2027-01-06 10:01', p: 'budget', t: 'daily', ns: true }), e: hst('2027-01-06 10:00') + 30000 }], at(AT));
  for (const e of ['E6', 'E7']) await w.beat(e, [seg({ s: '2027-01-06 11:00', e: '2027-01-06 11:02', p: 'budget', t: 'daily', ns: true })], at(AT));
  await w.q(`select usage_private.roll_days('2027-01-06', '2027-01-06')`);
  const rows = await w.q(`select hr, basis, store, page, people, secs, views, uses from usage_private.daily where day = '2027-01-06' order by hr, basis, store, page`);
  const t = rows.find(r => r.hr === -1 && r.basis === '-' && r.page === '*');
  assert.deepEqual([t.people, t.secs, t.views, t.uses], [2, 330, 5, 5], '会社全体：1 分以上は 2 人・秒と閲覧と利用は 5 人分');
  assert.ok(!rows.some(r => r.basis !== '-'), '店の行：1 分以上は 2 人なので残さない');
  assert.ok(!rows.some(r => r.page === 'budget'), '画面の行も残さない');
});

test('Codex #284 の 4 回目の P2：1 人・1 週 6,000 区間まで（5,999 区間ある人が 100 区間まとめて送ると 1 つだけ受け取る）', async () => {
  const w = await world();
  // 週 2027-01-03 の E8 の区間を 5,999（1 つを送って週の番号を作り、残りは同じ週の番号で直に入れる）
  await w.beat('E8', [seg({ s: '2027-01-06 01:00', e: '2027-01-06 01:01' })], at('2027-01-06 23:00'));
  await w.q(`insert into usage_private.segs(id, week, wk, grp, home, vs, page, tab, s, e, how, dv, sh, nv, ns, sp, av)
    select md5('fill' || i), g.week, g.wk, g.grp, g.home, g.vs, g.page, g.tab, g.s + i * interval '1 second', g.s + i * interval '1 second' + interval '500 milliseconds', g.how, g.dv, g.sh, false, false, false, g.av
    from usage_private.segs g, generate_series(1, 5998) i`);
  assert.equal((await w.q(`select count(*)::int n from usage_private.segs`))[0].n, 5999);
  const batch = Array.from({ length: 100 }, (_, i) => ({ ...seg({ s: '2027-01-06 20:00', e: '2027-01-06 20:01' }), s: hst('2027-01-06 20:00') + i * 2000, e: hst('2027-01-06 20:00') + i * 2000 + 1000 }));
  assert.deepEqual(await w.beat('E8', batch, at('2027-01-06 23:00')), { saved: 1, dropped: 99 });
  assert.equal((await w.q(`select count(*)::int n from usage_private.segs`))[0].n, 6000);
  assert.deepEqual(await w.beat('E8', [seg({ s: '2027-01-06 21:00', e: '2027-01-06 21:01' })], at('2027-01-06 23:00')), { saved: 0, dropped: 1 }, '満杯');
  assert.deepEqual(await w.beat('E12', [seg({ s: '2027-01-06 21:00', e: '2027-01-06 21:01' })], at('2027-01-06 23:00')), { saved: 1, dropped: 0 }, 'ほかの人は受け取る');
  // 次の週は別に数える
  assert.deepEqual(await w.beat('E8', [seg({ s: '2027-01-10 09:00', e: '2027-01-10 09:01' })], at('2027-01-10 23:00')), { saved: 1, dropped: 0 });
});

test('時計のずれは、関数が本文を受け取った時刻（rt）で直す（受け取ってから SQL までの時間を入れない）', async () => {
  const w = await world();
  const ct = hst('2027-01-06 10:00');
  const r = (await w.pg.query('select usage_private.beat_at($1::jsonb, $2::timestamptz) as r',
    [JSON.stringify({ emp_id: 'E8', v: '1267', ct, rt: ct, segs: [{ ...seg({ s: '2027-01-06 09:59', e: '2027-01-06 10:00' }) }] }), new Date(ct + 6000).toISOString()])).rows[0].r;
  assert.equal(r.saved, 1);
  const row = (await w.q(`select extract(epoch from e)*1000 e from usage_private.segs`))[0];
  assert.equal(Number(row.e), ct, '6 秒あとの at ではなく rt で直す');
});

test('乱数で確かめる：届くまでの時間（0〜30 秒）と端末の時計のずれ（±10 分）がどうあっても、残した行（会社全体の合計を除く）には本当にその行にいた人が 3 人以上いる', async () => {
  const H = 3600e3, D = 24 * H;
  const OFF = -10 * H;                                                      // HST（夏時間なし）
  const dayOf = ms => new Date(ms + OFF).toISOString().slice(0, 10);
  const day0 = d => Date.parse(d + 'T00:00:00-10:00');
  const who = { E1: ['mgr', 'OFFICE'], E2: ['mgr', 'OFFICE'], E3: ['mgr', 'OFFICE'], E5: ['mgr', 'S1'], E6: ['g4', 'S1'], E7: ['staff', 'S1'], E8: ['staff', 'S1'],
    E9: ['staff', 'S2'], E10: ['staff', 'S2'], E11: ['g4', 'S2'], E12: ['staff', 'S1'], E13: ['staff', 'S1'] };
  const views = [['mypage', ''], ['budget', 'daily'], ['budget', 'setup'], ['dashboard', '']];
  const anchors = ['2027-01-09 23:59', '2027-01-10 00:00', '2027-01-06 10:59', '2027-01-06 11:00', '2027-01-06 23:59', '2027-01-07 00:00'].map(hst);
  let checked = 0;
  for (let seed = 1; seed <= 6; seed++) {
    let r = seed * 7919;
    const rnd = () => (r = (r * 48271) % 2147483647) / 2147483647;
    const pick = a => a[Math.floor(rnd() * a.length)];
    const w = await world();
    const truth = [];
    for (const e of Object.keys(who)) {
      let t = pick(anchors) - Math.floor(rnd() * 240e3);
      const n = 1 + Math.floor(rnd() * 4);
      for (let k = 0; k < n; k++) {
        const len = 1000 + Math.floor(rnd() * (rnd() < 0.5 ? 50e3 : 300e3));            // 1 秒〜5 分（半分は 1 分未満）
        const [pg, tb] = pick(views);
        const sg = { e, s: t, eTrue: t + len, p: pg, t: tb, vs: pick(['S1', 'S2', 'ALL']), dv: pick(['pc', 'iphone']) };
        truth.push(sg);
        const lat = Math.floor(rnd() * 30e3), o = Math.floor((rnd() - 0.5) * 20 * 60e3), sendTrue = sg.eTrue + Math.floor(rnd() * 600e3);
        const res = await w.beat(e, [{ id: sid(), p: pg, t: tb, vs: sg.vs, s: sg.s + o, e: sg.eTrue + o, how: 'nav', dv: sg.dv, sh: 'web', nv: true, ns: k === 0, pd: 1 }],
          new Date(sendTrue + lat).toISOString(), '1267', sendTrue + o);
        assert.equal(res.saved, 1, JSON.stringify({ seed, e, k, res }));
        t = sg.eTrue + Math.floor(rnd() * 120e3);
      }
    }
    await w.q(`select usage_private.nightly('2027-01-19')`);               // 日ごと・2 つの週とも集計
    const present = (row, from, to) => new Set(truth.filter(g => g.s < to && g.eTrue > from
      && (row.grp === '*' || who[g.e][0] === row.grp) && (row.page === '*' || (g.p === row.page && g.t === row.tab)) && (row.dv === '*' || g.dv === row.dv)
      && (row.basis === '-' || (row.basis === 'vs' ? g.vs === row.store : who[g.e][1] === row.store))).map(g => g.e)).size;
    for (const row of await w.q(`select day::text as day, hr, basis, store, grp, page, tab, dv, sh, people from usage_private.daily`)) {
      const total = row.hr === -1 && row.basis === '-' && row.grp === '*' && row.page === '*' && row.dv === '*' && row.sh === '*';
      const from = day0(row.day) + (row.hr === -1 ? 0 : row.hr * H), to = row.hr === -1 ? day0(row.day) + D : from + H;
      const n = present(row, from, to);
      assert.ok(row.people <= n, `数えすぎ ${JSON.stringify({ seed, row, n })}`);
      if (!total) { assert.ok(n >= 3, `3 人未満の行 ${JSON.stringify({ seed, row, n })}`); checked++; }
    }
    for (const row of await w.q(`select week::text as week, basis, store, grp, page, tab, dv, sh, people from usage_private.weekly`)) {
      const total = row.basis === '-' && row.grp === '*' && row.page === '*' && row.dv === '*' && row.sh === '*';
      const n = present(row, day0(row.week), day0(row.week) + 7 * D);
      assert.ok(row.people <= n, `数えすぎ（週） ${JSON.stringify({ seed, row, n })}`);
      if (!total) { assert.ok(n >= 3, `3 人未満の行（週） ${JSON.stringify({ seed, row, n })}`); checked++; }
    }
    assert.ok(dayOf(hst('2027-01-10 00:00')) === '2027-01-10');
  }
  assert.ok(checked > 50, '確かめた行の数 ' + checked);
});

test('Codex #284 P1：記録していた期間の中の区間だけ受け取る（始める前・止めていたあいだ・またぐものは、あとから届いても受け取らない）', async () => {
  const w = await world({ enabled: false });
  const on = (b, t) => w.q(`select usage_private.set_enabled($1, $2::timestamptz) r`, [b, at(t)]);
  assert.equal((await on(true, '2027-01-06 12:00'))[0].r.pid, 1);
  await on(true, '2027-01-06 12:30');                                       // 2 回入れても期間は 1 つ
  assert.equal((await w.q('select count(*)::int n from usage_private.periods'))[0].n, 1);
  assert.deepEqual((await w.q('select public.usage_on() r'))[0].r, { on: true, pid: 1 });
  assert.deepEqual(await w.beat('E8', [seg({ s: '2027-01-06 11:00', e: '2027-01-06 11:05' })], at('2027-01-06 12:06')), { saved: 0, dropped: 1 }, '始める前');
  assert.deepEqual(await w.beat('E8', [seg({ s: '2027-01-06 11:58', e: '2027-01-06 12:03' })], at('2027-01-06 12:06')), { saved: 0, dropped: 1 }, '始めた時刻をまたぐ');
  assert.deepEqual(await w.beatRaw('E8', [seg({ s: '2027-01-06 12:01', e: '2027-01-06 12:05' })], at('2027-01-06 12:06')), { saved: 1, dropped: 0, pid: 1 });
  assert.deepEqual(await w.beat('E8', [{ ...seg({ s: '2027-01-06 12:01', e: '2027-01-06 12:05' }), pd: undefined }], at('2027-01-06 12:06')), { saved: 0, dropped: 1 }, '期間の番号の無い区間');
  assert.deepEqual(await w.beat('E8', [seg({ s: '2027-01-06 12:01', e: '2027-01-06 12:05', pd: 9 })], at('2027-01-06 12:06')), { saved: 0, dropped: 1 }, '知らない番号');
  await on(false, '2027-01-06 13:00');
  assert.deepEqual(await w.beat('E8', [seg({ s: '2027-01-06 12:20', e: '2027-01-06 12:25' })], at('2027-01-06 13:30')), { off: true });
  assert.deepEqual((await w.q('select public.usage_on() r'))[0].r, { on: false });
  assert.equal((await on(true, '2027-01-06 14:00'))[0].r.pid, 2);
  const late = await w.beatRaw('E8', [
    seg({ s: '2027-01-06 13:10', e: '2027-01-06 13:20' }),                 // 止めていたあいだ（オフラインでためていた・前の番号）
    seg({ s: '2027-01-06 12:55', e: '2027-01-06 13:05' }),                 // 止めた時刻をまたぐ
    seg({ s: '2027-01-06 12:30', e: '2027-01-06 12:40' }),                 // 前の期間の中（遅れて届いた）
    seg({ s: '2027-01-06 14:01', e: '2027-01-06 14:04', pd: 2 }),
    seg({ s: '2027-01-06 13:10', e: '2027-01-06 13:20', pd: 2 }),          // 新しい番号でも、その期間の前なら受け取らない
  ], at('2027-01-06 14:05'));
  assert.deepEqual(late, { saved: 2, dropped: 3, pid: 2 });
  assert.equal((await w.q(`select count(*)::int n from usage_private.segs`))[0].n, 3);
  // スイッチを直接 update しても期間は開かない（受け取らない）
  await on(false, '2027-01-06 15:00');
  await w.pg.exec('update usage_private.settings set enabled = true');
  assert.deepEqual(await w.beat('E8', [seg({ s: '2027-01-06 15:10', e: '2027-01-06 15:12', pd: 2 })], at('2027-01-06 15:20')), { off: true });
  assert.deepEqual((await w.q('select public.usage_on() r'))[0].r, { on: false });
  assert.equal((await w.q(`select count(*)::int n from usage_private.segs`))[0].n, 3);
});

test('Codex #284 の 2 回目の P1：端末の時計がずれていても、止めていたあいだの利用は受け取らない（進んでいる・遅れている両方）', async () => {
  const w = await world({ enabled: false });
  const on = (b, t) => w.q(`select usage_private.set_enabled($1, $2::timestamptz) r`, [b, at(t)]);
  const n = async () => (await w.q('select count(*)::int n from usage_private.segs'))[0].n;
  const M5 = 5 * 60e3;
  await on(true, '2027-01-06 12:00');   // 期間 1：12:00〜13:00（端末は 12 時に番号 1 を受け取り、そのあとオフライン）
  await on(false, '2027-01-06 13:00');
  await on(true, '2027-01-06 14:00');   // 期間 2：14:00〜15:00
  // Codex の手順：端末の時計が 5 分進んでいる。本当は 13:56〜13:59 の利用が 14:01〜14:04 と記録され、14:01 に送られる（端末の時計は 14:06）
  const ahead = { s: '2027-01-06 14:01', e: '2027-01-06 14:04' };
  assert.deepEqual(await w.beat('E8', [seg({ ...ahead, pd: 1 })], at('2027-01-06 14:01'), '1267', hst('2027-01-06 14:06')), { saved: 0, dropped: 1 }, '番号 1 の期間は 13:00 まで');
  assert.deepEqual(await w.beat('E8', [seg({ ...ahead, pd: 2 })], at('2027-01-06 14:01'), '1267', hst('2027-01-06 14:06')), { saved: 0, dropped: 1 }, '時計を直すと 13:56〜13:59＝期間 2 の前');
  assert.equal(await n(), 0);
  // 遅れている端末（5 分）：本当の 14:01〜14:04 が 13:56〜13:59 と記録される。番号 2・時計を直して受け取る
  const behind = seg({ s: '2027-01-06 13:56', e: '2027-01-06 13:59', pd: 2 });
  assert.deepEqual(await w.beat('E8', [behind], at('2027-01-06 14:05'), '1267', hst('2027-01-06 14:00')), { saved: 1, dropped: 0 });
  const row = (await w.q(`select extract(epoch from s)*1000 s, extract(epoch from e)*1000 e from usage_private.segs`))[0];
  assert.deepEqual([Number(row.s), Number(row.e)], [hst('2027-01-06 14:01'), hst('2027-01-06 14:04')], '本当の時刻で残す');
  // 止める時刻の側：期間 2 は 15:00 まで。遅れている端末の本当の 15:01〜15:04（記録は 14:56〜14:59）は、番号 2 でも受け取らない
  await on(false, '2027-01-06 15:00');
  await on(true, '2027-01-06 16:00');   // 期間 3
  const tail = seg({ s: '2027-01-06 14:56', e: '2027-01-06 14:59', pd: 2 });
  assert.deepEqual(await w.beat('E8', [tail], at('2027-01-06 16:05'), '1267', hst('2027-01-06 16:00')), { saved: 0, dropped: 1 }, '時計を直すと 15:01〜15:04＝期間 2 の後');
  // 進んでいる端末の、期間 3 の中の本当の利用は受け取る
  assert.deepEqual(await w.beat('E8', [seg({ s: '2027-01-06 16:10', e: '2027-01-06 16:12', pd: 3 })], at('2027-01-06 16:08'), '1267', hst('2027-01-06 16:13')), { saved: 1, dropped: 0 });
  // 時計を直したあと、受け取った時刻より 2 分より先に終わる区間は受け取らない
  assert.deepEqual(await w.beat('E8', [seg({ s: '2027-01-06 16:20', e: '2027-01-06 16:25', pd: 3 })], at('2027-01-06 16:20'), '1267', hst('2027-01-06 16:20')), { saved: 0, dropped: 1 });
  assert.deepEqual(await w.beat('E8', [seg({ s: '2027-01-06 16:19', e: '2027-01-06 16:21', pd: 3 })], at('2027-01-06 16:20'), '1267', hst('2027-01-06 16:20')), { saved: 1, dropped: 0 });
  assert.equal(await n(), 3);
  // 送った時の端末の時計が無い・数でないときは受け取らない（形が合わない）
  await assert.rejects(w.pg.query(`select usage_private.beat_at($1::jsonb, now())`, [JSON.stringify({ emp_id: 'E8', segs: [] })]), /bad_value/);
  await assert.rejects(w.pg.query(`select usage_private.beat_at($1::jsonb, now())`, [JSON.stringify({ emp_id: 'E8', ct: '1800000000000', segs: [] })]), /bad_value/);
});

test('夜中の集計：翌週の日曜が終わった月曜に週を集計して明細と乱数を消す・遅れて届いた区間は受け取らない・13 か月より古い集計を消す', async () => {
  const w = await world();
  // 週 2027-01-03（日）〜01-09（土）：A 1 日・B 2 日・C 3 日
  const days = { E8: ['2027-01-04'], E12: ['2027-01-04', '2027-01-05'], E13: ['2027-01-04', '2027-01-05', '2027-01-06'] };
  for (const [e, ds] of Object.entries(days)) for (const d of ds) await w.beat(e, [seg({ s: d + ' 09:00', e: d + ' 09:30', p: 'mypage' })], at(d + ' 20:00'));
  // 次の週の日曜（01-10）にも 1 つ
  await w.beat('E8', [seg({ s: '2027-01-10 09:00', e: '2027-01-10 09:10' })], at('2027-01-10 20:00'));
  await w.q(`insert into usage_private.daily(day, people, uses, secs, views) values ('2025-11-01', 9, 9, 9, 9)`);
  await w.q(`insert into usage_private.weekly(week, people, uses, secs, views) values ('2025-11-02', 9, 9, 9, 9)`);
  let r = (await w.q(`select usage_private.nightly('2027-01-10') r`))[0].r;
  assert.equal(r.weeks, 0, '日曜の夜中：その週の日曜はまだ終わっていない');
  assert.equal((await w.q(`select count(*)::int n from usage_private.segs where week = '2027-01-03'`))[0].n, 6);
  r = (await w.q(`select usage_private.nightly('2027-01-11') r`))[0].r;
  assert.equal(r.weeks, 1, '月曜：前の週を集計');
  assert.equal((await w.q(`select count(*)::int n from usage_private.segs where week = '2027-01-03'`))[0].n, 0, '明細を消した');
  assert.deepEqual((await w.q(`select week::text w from usage_private.salts order by 1`)).map(x => x.w), ['2027-01-10'], '前の週の乱数を消した');
  assert.deepEqual((await w.q(`select week::text w, segs from usage_private.weeks_done`)), [{ w: '2027-01-03', segs: 6 }]);
  const tot = (await w.q(`select * from usage_private.weekly where week = '2027-01-03' and basis = '-' and store = '*' and grp = '*' and page = '*' and tab = '*' and dv = '*' and sh = '*'`))[0];
  assert.equal(tot.people, 3);
  assert.deepEqual(tot.days, [1, 1, 1, 0, 0, 0, 0], '1 日・2 日・3 日の人が 1 人ずつ');
  assert.equal(tot.nonusers, 12 - 3, '在籍 12 人（退職は数えない）− 使った 3 人');
  const g = (await w.q(`select * from usage_private.weekly where week = '2027-01-03' and grp = 'staff' and page = '*' and dv = '*' and sh = '*'`))[0];
  assert.equal(g.people, 3);
  assert.ok(Number.isInteger(g.nonusers));
  const hs = (await w.q(`select * from usage_private.weekly where week = '2027-01-03' and basis = 'home' and store = 'S1' and page = '*' and dv = '*'`))[0];
  assert.deepEqual(hs.days, [1, 1, 1, 0, 0, 0, 0]);
  // 日ごとの集計は残っている（月〜水）
  assert.deepEqual((await w.q(`select day::text d, people from usage_private.daily where hr = -1 and basis = '-' and page = '*' and dv = '*' and grp = '*' and sh = '*' and day between '2027-01-03' and '2027-01-09' order by 1`)),
    [{ d: '2027-01-04', people: 3 }, { d: '2027-01-05', people: 2 }, { d: '2027-01-06', people: 1 }]);
  // 遅れて届いた前の週の区間（36 時間以内でも）は受け取らない
  assert.deepEqual(await w.beat('E8', [seg({ s: '2027-01-09 22:00', e: '2027-01-09 22:10' })], at('2027-01-11 01:00')), { saved: 0, dropped: 1 });
  assert.equal((await w.q(`select count(*)::int n from usage_private.salts where week = '2027-01-03'`))[0].n, 0, '乱数を作り直さない');
  // 13 か月より古い集計は消えた
  assert.equal((await w.q(`select count(*)::int n from usage_private.daily where day = '2025-11-01'`))[0].n, 0);
  assert.equal((await w.q(`select count(*)::int n from usage_private.weekly where week = '2025-11-02'`))[0].n, 0);
  // 2 回流しても同じ
  r = (await w.q(`select usage_private.nightly('2027-01-11') r`))[0].r;
  assert.equal(r.weeks, 0);
  assert.equal((await w.q(`select people from usage_private.weekly where week = '2027-01-03' and basis = '-' and grp = '*' and page = '*' and dv = '*' and sh = '*' and store = '*'`))[0].people, 3);
});

test('だれが使えるか：ブラウザの役割は表も関数も使えない・関数 usage-beat（service_role）は受け取るだけ', async () => {
  const w = await world();
  for (const role of ['anon', 'authenticated']) {
    await w.pg.exec(`set role ${role}`);
    await assert.rejects(w.pg.query('select * from usage_private.segs'), /permission denied/, role + ' segs');
    await assert.rejects(w.pg.query('select * from usage_private.daily'), /permission denied/, role + ' daily');
    await assert.rejects(w.pg.query(`select public.usage_beat('{}'::jsonb)`), /permission denied/, role + ' usage_beat');
    await assert.rejects(w.pg.query(`select public.usage_on()`), /permission denied/, role + ' usage_on');
    await w.pg.exec('reset role');
  }
  await w.pg.exec('set role service_role');
  const now = Date.now();
  const s = { id: sid(), p: 'mypage', t: '', vs: 'S1', s: now - 20 * 60e3, e: now - 10 * 60e3, how: 'nav', dv: 'pc', sh: 'web', nv: true, ns: true, pd: 1 };
  assert.deepEqual((await w.pg.query(`select public.usage_beat($1::jsonb) r`, [JSON.stringify({ emp_id: 'E8', v: '1267', ct: now, segs: [s] })])).rows[0].r, { saved: 1, dropped: 0, pid: 1 });
  assert.deepEqual((await w.pg.query(`select public.usage_on() r`)).rows[0].r, { on: true, pid: 1 });
  await assert.rejects(w.pg.query('select * from usage_private.daily'), /permission denied/, '集計は読めない（段階②の GM の関数で）');
  await assert.rejects(w.pg.query(`select usage_private.nightly()`), /permission denied/, '集計・消去は cron だけ');
  await assert.rejects(w.pg.query(`select usage_private.set_enabled(true)`), /permission denied/, 'スイッチは SQL Editor だけ');
  await assert.rejects(w.pg.query(`insert into usage_private.periods(started_at) values (now())`), /permission denied/);
  await assert.rejects(w.pg.query(`update usage_private.settings set enabled = false`), /permission denied/, 'スイッチは変えられない');
  await assert.rejects(w.pg.query(`delete from usage_private.segs`), /permission denied/);
  await w.pg.exec('reset role');
});

test('入れ直し：2 回流しても同じ（スイッチ・明細は残る）・前提が無ければ STOP で何も作らない', async () => {
  const w = await world();
  await w.beat('E8', [seg({ s: '2027-01-06 09:00', e: '2027-01-06 09:10' })], at(AT));
  await w.pg.exec(MIG);
  assert.equal((await w.q('select enabled from usage_private.settings'))[0].enabled, true);
  assert.equal((await w.q('select count(*)::int n from usage_private.segs'))[0].n, 1);
  const pg = new PGlite();
  await pg.exec(`create role anon; create role authenticated; create role service_role;`);
  await assert.rejects(pg.exec(MIG), /STOP/);
  assert.equal((await pg.query(`select count(*)::int n from pg_namespace where nspname = 'usage_private'`)).rows[0].n, 0);
});
