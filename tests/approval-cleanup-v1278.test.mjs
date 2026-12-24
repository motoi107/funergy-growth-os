// v1278（UI案121・Moto さん 2026-12-23）：承認の一覧の整理・FTM で承認済みは確認なし・予算は承認 1 回で正式な値まで・11/30 までの記録と修復の SQL。
// 本物の SQL（PGlite）と本物の関数 work-requests・ftm-expense・合成データだけ。本番にはつながない。仕様：docs/APPROVAL_CLEANUP_V1278_JA.md
import test from 'node:test';
import assert from 'node:assert/strict';
import { world, rec, dow, appBudget, reimb, gas, read, SQL, NAME } from './approval-cleanup-world.mjs';

const D = 'deploy/approval-cleanup-v1278/';
const payload = (r, ym, over = {}) => { const a = appBudget(r, null, ym); return { ap_id: 'ap1798' + String(Math.floor(Math.random() * 1e9)).padStart(9, '0'), title: '予算承認依頼', from_name: r.submittedBy, ref: r.storeId, ym, total_cents: a.total, days: a.days, ...over }; };
const submit = async (s, who, store, r, ym, over) => { const x = await s.ok(who, { action: 'submit', kind: 'budget', store_id: store, client_key: s.key(), payload: payload(r, ym, over) }); return x; };
const approve = (s, x, who = 'E2') => s.ok(who, { action: 'act', id: x.id, op: 'approve', expect_rev: x.rev, client_key: s.key() });
const sumApproved = async s => (await s.q(`select count(*)::int n from wr_events where action = 'approve'`))[0].n;

test('予算：1 回の承認で正式な予算まで反映・額と下書きとほかの月は変えない・写しと記録が 1 つ', async () => {
  const s = await world(); const r = rec('F01', { '2026-12': '承認済み', '2027-01': 'GM承認待ち', '2027-02': 'GM承認待ち' });
  r.months['2027-01'].draft = { dow: dow(99) }; r.months['2027-01'].days = { '2027-01-05': '1234.5', '2027-01-06': '' };
  r.dow = dow(5); r.actual = 7; r.segments = null; await s.putBudget('F01', r);
  await s.q(`insert into app_state(key, value) values ('budget_approved_F01_2027-01', '{"at":"前の承認の写し","budget":{}}')`);
  const x = await submit(s, 'E21', 'F01', r, '2027-01'); assert.equal(x.status, 'pending'); assert.equal(x.lane, 'open');
  assert.equal((await s.list('E2')).counts.todo, 1);
  const y = await approve(s, x);
  assert.equal(y.status, 'acct'); assert.equal(y.bg.st, 'ok'); assert.equal(y.lane, 'log');
  const b = await s.budget('F01'), m = b.months['2027-01'];
  assert.equal(m.status, '承認済み'); assert.equal(m.approvedBy, NAME.E2); assert.match(m.approvedAt, /^20\d\d\/\d\d\/\d\d \d\d:\d\d$/); assert.ok(m._ts > 1000 && b._ts === m._ts); assert.equal(b._statusYm, '2027-01');
  const { status, approvedBy, approvedAt, _ts, ...rest } = m, { status: a1, _ts: a2, ...was } = r.months['2027-01'];
  assert.deepEqual(rest, was, '状態と承認の欄だけが変わる（下書き・日ごとの額はそのまま）');
  const top = o => { const { months, _ts, _statusYm, status, approvedBy, approvedAt, ...z } = o; return z; }; assert.deepEqual(top(b), top(r), '店の共通の値（曜日の設定など）は変えない');
  assert.deepEqual(b.months['2027-02'], r.months['2027-02']); assert.deepEqual(b.months['2026-12'], r.months['2026-12']);
  assert.deepEqual(appBudget(b, null, '2027-01'), appBudget(r, null, '2027-01'), 'アプリの計算でも同じ額');
  const sn = (await s.state('budget_approved_F01_2027-01')).value; assert.deepEqual(sn.budget, b); assert.equal(sn.by, NAME.E2); assert.equal(sn.ym, '2027-01');
  assert.equal(await s.ledger(), 1); assert.equal(await sumApproved(s), 1);
  const l = await s.list('E2'); assert.equal(l.counts.todo, 0); assert.equal(l.rows.length, 0);
  assert.equal((await s.list('E2', 'team', 'closed')).rows.length, 1);
  // 送り直し（同じ鍵）でも 2 回書かない
  const again = await s.call('E2', { action: 'act', id: x.id, op: 'approve', expect_rev: x.rev, client_key: 'zz-nothing-1' }); assert.equal(again.status, 409); assert.equal(await s.ledger(), 1);
});

test('予算：四半期 3 か月をまとめて 1 回・違う月だけ反映エラー・その月だけ再承認なしでやり直せる', async () => {
  const s = await world(); const r = rec('F04-P', { '2027-01': 'GM承認待ち', '2027-02': 'GM承認待ち', '2027-03': 'GM承認待ち' }); await s.putBudget('F04-P', r);
  const xs = []; for (const ym of ['2027-01', '2027-02', '2027-03']) xs.push(await submit(s, 'E24', 'F04-P', r, ym));
  const r2 = JSON.parse(JSON.stringify(r)); r2.months['2027-02'].days = { '2027-02-10': 9999 }; await s.putBudget('F04-P', r2);   // 出したあとに店が 1 日だけ変えた
  const body = { action: 'bulk_approve', client_key: s.key(), items: xs.map(x => ({ id: x.id, rev: x.rev })) };
  const j = await s.ok('E2', body);
  assert.deepEqual(j.results.map(x => [x.outcome, x.status, x.bg.st]), [['final', 'acct', 'ok'], ['final', 'apply_error', 'error'], ['final', 'acct', 'ok']]);
  const e = j.results[1].bg; assert.equal(e.why, 'differs'); assert.equal(e.date, '2027-02-10'); assert.equal(e.have, 999900);
  let b = await s.budget('F04-P'); assert.deepEqual(['2027-01', '2027-02', '2027-03'].map(y => b.months[y].status), ['承認済み', 'GM承認待ち', '承認済み']);
  assert.equal(b.months['2027-02'].days['2027-02-10'], 9999, '違う額は上書きしない');
  const l = await s.list('E2'); assert.equal(l.counts.todo, 1); assert.equal(l.rows[0].status, 'apply_error'); assert.ok(l.rows[0].can.includes('apply_start'));
  assert.equal((await s.ok('E2', body)).replay, true);
  // 店が元に戻した → その月だけ反映し直す（承認の記録は 3 のまま）
  b.months['2027-02'].days = null; await s.putBudget('F04-P', b);
  const w = l.rows[0], k = s.key(), go = { action: 'act', id: w.id, op: 'apply_start', expect_rev: w.rev, client_key: k };
  assert.equal((await s.call('E24', go)).status, 403, 'GM・CEO だけ'); assert.equal((await s.call('E3', go)).status, 403);
  assert.equal((await s.call('E2', { ...go, expect_rev: w.rev - 1, client_key: s.key() })).status, 409);
  const y = await s.ok('E2', go); assert.equal(y.status, 'acct'); assert.equal(y.bg.st, 'ok');
  assert.equal((await s.ok('E2', go)).replay, true); assert.equal(await sumApproved(s), 3); assert.equal(await s.ledger(), 3);
  assert.equal((await s.budget('F04-P')).months['2027-02'].status, '承認済み'); assert.equal((await s.list('E2')).counts.todo, 0);
});

test('予算：もう承認済み・新しい承認・差し戻し・行が無い・保存の失敗では、書かない（承認は残る）', async () => {
  const s = await world(); const r = rec('F02', { '2027-01': '承認済み', '2027-02': '承認済み', '2027-03': '差し戻し', '2027-04': 'GM承認待ち', '2027-05': 'GM承認待ち' }); await s.putBudget('F02', r);
  const go = async (ym, over) => approve(s, await submit(s, 'E22', 'F02', r, ym, over));
  let y = await go('2027-01'); assert.equal(y.status, 'acct'); assert.equal(await s.ledger(), 0, '同じなら書き直さない'); assert.ok(await s.state('budget_approved_F02_2027-01'), '写しが無ければ作る');
  const p = payload(r, '2027-02'); p.days['2027-02-03'] += 100; p.total_cents += 100;
  y = await go('2027-02', { days: p.days, total_cents: p.total_cents }); assert.equal(y.status, 'apply_error'); assert.equal(y.bg.why, 'newer');
  y = await go('2027-03'); assert.equal(y.bg.why, 'returned');
  const gone = JSON.parse(JSON.stringify(r)); delete gone.months['2027-04']; const x4 = await submit(s, 'E22', 'F02', r, '2027-04'); await s.putBudget('F02', gone);
  y = await approve(s, x4); assert.equal(y.bg.why, 'missing');
  // 日ごとの額が無い版（前の形）は、合計で比べる
  { const q = rec('F02', { '2027-06': 'GM承認待ち', '2027-05': 'GM承認待ち' }); await s.putBudget('F02', q); const c = appBudget(q, null, '2027-06').total;
    const z = await submit(s, 'E22', 'F02', q, '2027-06', { days: undefined, total_cents: c + 500 }); y = await approve(s, z); assert.equal(y.bg.why, 'differs'); assert.equal(y.bg.want, c + 500); assert.equal(y.bg.have, c); }
  const x5 = await submit(s, 'E22', 'F02', r, '2027-05'); await s.pg.exec('reset role');
  await s.pg.exec(`alter function public.financial_web_commit(uuid,text,text,jsonb,jsonb) rename to fwc_keep; create function public.financial_web_commit(p1 uuid, p2 text, p3 text, p4 jsonb, p5 jsonb) returns jsonb language plpgsql as $$ begin raise exception using errcode = 'PT409', message = 'financial_guard_version_conflict'; end $$; grant execute on function public.financial_web_commit(uuid,text,text,jsonb,jsonb) to service_role; set role service_role;`);
  y = await approve(s, x5); assert.equal(y.status, 'apply_error'); assert.equal(y.bg.why, 'busy'); assert.equal(y.approved.by, NAME.E2);
  assert.deepEqual((await s.budget('F02')).months['2027-05'], r.months['2027-05']); assert.equal((await s.state('budget_approved_F02_2027-05')), undefined);
  assert.equal(await s.ledger(), 0);
});

test('予算の額：アプリの計算と SQL の計算が、いろいろな形の予算で 1 セントまで同じ', async () => {
  const s = await world(); let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648, pick = a => a[Math.floor(rnd() * a.length)];
  const num = () => pick([0, '', null, '12', 35, 35.5, '28.35', 1.005, 0.07, 101.999, '7.', 'abc', 33.33, 12.5]);
  const row = () => pick([0, 1, 1]) ? Array.from({ length: pick([7, 7, 7, 6]) }, () => ({ guests: num(), spend: num(), orders: num() })) : undefined;
  let n = 0, dows = 0;
  for (let i = 0; i < 300; i++) {
    const ym = pick(['2026-07', '2026-11', '2026-12', '2027-01', '2027-02', '2028-02']), r = rec('F01', { [ym]: pick(['GM承認待ち', '承認済み', '下書き']) }), m = r.months[ym];
    if (rnd() < 0.8) m.dow = { lunch: row(), dinner: row(), takeout: row() }; else { delete m.dow; r.dow = rnd() < 0.5 ? { lunch: row(), dinner: row(), takeout: row() } : null; }
    if (rnd() < 0.5) { m.days = {}; for (let d = 1; d <= 28; d++) if (rnd() < 0.4) m.days[ym + '-' + String(d).padStart(2, '0')] = pick([num(), 1234.565, '4500', 0]); }
    if (ym >= '2027-01' && rnd() < 0.3) delete m.sub;
    const da = {}; if (rnd() < 0.3) da[ym + '-15'] = { budget: pick([null, 5000.5, '321.1', 0]), sales: 1 };
    const app = appBudget(r, da, ym), sql = (await s.q('select wr_bg_days($1::jsonb,$2::jsonb,$3) v', [JSON.stringify(r), JSON.stringify(da), ym]))[0].v;
    if (sql.why) { assert.equal(sql.why, 'not_submitted'); assert.ok(ym >= '2027-01' && m.status === '下書き' && !m.sub); continue; }
    assert.deepEqual(sql.days, app.days, JSON.stringify([i, ym, m])); assert.ok(Math.abs(sql.total - app.total) <= 0, 'total ' + i); n++; if (app.total > 0) dows++;
  }
  assert.ok(n > 200 && dows > 150, n + '/' + dows);
});

test('一覧：「承認する」は承認するものだけ（経理の確認・支払い・重複は数えない）・過去ログ・経理レビューの読み方は今まで通り', async () => {
  const s = await world();
  const a = await s.subOk('E6', 'mileage', 'S1'), b = await s.subOk('E6', 'reimburse', 'S1'), c = await s.subOk('E6', 'mileage', 'S1');
  let l = await s.list('E2'); assert.equal(l.counts.todo, 3); assert.equal(l.rows.length, 3); assert.equal(l.lanes, 1);
  await approve(s, a); await s.ok('E2', { action: 'act', id: c.id, op: 'return', expect_rev: c.rev, client_key: s.key(), note: '直して' });
  const f = await s.fresh(b); await s.approve('E2', f); await s.ok('E3', { action: 'act', id: b.id, op: 'check', expect_rev: (await s.fresh(b)).rev, client_key: s.key() });
  l = await s.list('E2'); assert.equal(l.counts.todo, 0); assert.deepEqual(l.rows, []); assert.equal(l.counts.acct_open, 2);
  const ac = await s.list('E3'); assert.equal(ac.counts.todo, 0, '経理の確認・支払いは経理レビュー'); assert.equal(ac.counts.acct_open, 2);
  assert.deepEqual((await s.list('E3', 'team', 'open')).rows.map(r => r.status).sort(), ['approved', 'checked', 'returned'], '経理レビューが読む open は今まで通り');
  assert.deepEqual((await s.list('E2', 'team', 'closed')).rows.map(r => r.status).sort(), ['approved', 'checked']);
  const me = await s.list('E6', 'mine', 'all'); assert.equal(me.counts.fix, 1); assert.equal(me.counts.todo, 0); assert.equal(me.rows.find(r => r.id === c.id).lane, 'open');
  assert.equal((await s.fresh(a)).lane, 'log');
});

test('FTM：承認済みは確認なしで支払い待ち・一覧に出ない・送り直しで戻らない・重複だけは経理の確かめを待つ・取り下げできる', async () => {
  const s = await world(); const x = gas(s); const r1 = await s.ftm(x); assert.equal(r1.status, 200, JSON.stringify(r1.body)); assert.equal(r1.body.state || r1.body.result?.state, 'checked_unpaid', JSON.stringify(r1.body));
  let r = await s.row(x.request_id); assert.equal(r.status, 'checked'); assert.equal(r.checked_emp, null);
  for (const who of ['E1', 'E2', 'E3', 'E4']) assert.equal((await s.list(who)).counts.todo, 0, who);
  await s.ftm(x); r = await s.row(x.request_id); assert.equal(r.status, 'checked'); assert.equal((await s.q(`select count(*)::int n from wr_events where request_id = $1 and action in ('approve','check')`, [r.id]))[0].n, 2);
  const f = reimb(s); await s.ftm(f); assert.equal((await s.row(f.request_id)).status, 'checked'); assert.equal((await s.food()).months[s.today.slice(0, 7)].S1.c, 4000, '食材は店の原価に 1 回');
  // 同じ店・日・金額＝重複の候補：経理が確かめるまで止まる → 「重複ではない」で支払い待ち
  const d = reimb(s); await s.ftm(d); let q = await s.row(d.request_id); assert.equal(q.status, 'approved'); assert.equal((await s.list('E2')).counts.todo, 0);
  const g = await s.ok('E3', { action: 'get', id: q.id }); assert.ok(g.can.includes('dup_ok'));
  const h = await s.ok('E3', { action: 'act', id: q.id, op: 'dup_ok', expect_rev: g.rev, client_key: s.key(), note: '別のレシート' }); assert.equal(h.status, 'checked');
  // FTM からの取り下げ：Payroll の出力の前ならできる・出力のあとはできない
  const w = await s.ftm({ op: 'expense_withdraw', request_id: f.request_id, version: 1, reason: '間違い' }); assert.equal(w.status, 200, JSON.stringify(w.body)); assert.equal((await s.row(f.request_id)).status, 'withdrawn');
  assert.equal((await s.food()).months[s.today.slice(0, 7)].S1.c, 4000);
  await s.db.rpc('pe_sync', {}).catch(() => s.pg.query('select pe_sync()'));
  const z = (await s.q('select period from pe_alloc where request_id = $1 and off_at is null', [r.id]))[0]; assert.ok(z);
  await s.q(`insert into pe_exports(period, ver, fp, pay_day, rows, totals, lines, by_emp, by_name) values ($1,1,'x',current_date,'[]','{}',jsonb_build_array(jsonb_build_object('id',$2::text,'state','pay')),'E3','x')`, [z.period, r.id]);
  const w2 = await s.ftm({ op: 'expense_withdraw', request_id: x.request_id, version: 1, reason: '遅い' }); assert.equal(w2.status, 409); assert.equal((await s.row(x.request_id)).status, 'checked');
});

test('FTM の受け箱：この画面の件数に数えない・未承認の件数だけ・過去ログには決まったものだけ', async () => {
  const s = await world(); const now = Date.now(), put = (t, kind, state, ms = now) => s.q(`insert into ftm_benefits_private.inbox values ($1,1,'E8',$2,$3,$4) on conflict (ticket) do update set state = excluded.state, rev = inbox.rev + 1`, [t, kind, state, ms]);
  await put('t1', 'leave', 'pending'); await put('t2', 'gas', 'attention'); await put('t3', 'gas', 'sending'); await put('t4', 'gas', 'sending', now - 3 * 864e5); await put('t5', 'leave', 'approved'); await put('t6', 'reimburse', 'returned'); await put('t7', 'gas', 'forwarded'); await put('t8', 'receipt', 'received');
  const l = await s.list('E2'); assert.equal(l.counts.todo, 0); assert.deepEqual([l.ftm.todo, l.ftm.wait, l.ftm.stuck, l.ftm.rows.length], [0, 2, 1, 0]);
  assert.deepEqual((await s.list('E2', 'team', 'closed')).ftm.rows.map(r => r.state).sort(), ['approved', 'received']);
  await put('t1', 'leave', 'approved'); assert.equal((await s.list('E2')).ftm.wait, 1); assert.deepEqual((await s.list('E2', 'team', 'closed')).ftm.rows.map(r => r.state).sort(), ['approved', 'approved', 'received']);
  assert.equal((await s.list('E3')).ftm.wait, 0); assert.equal((await s.list('E6')).ftm, undefined);
});

async function run(s, file, set = {}) { await s.pg.exec('reset role'); try { for (const [k, v] of Object.entries(set)) await s.pg.query('select set_config($1,$2,false)', [k, String(v)]); await s.pg.exec(read(D + file)); } finally { await s.pg.exec('reset role; set role service_role'); } }
const mk = async (s, kind, day, st, over = {}) => { const x = await s.subOk('E6', kind, 'S1', { date: day }); await s.q('update wr_requests set status = $2, legacy = $3, use_date = $4::date, checked_at = $5, route = null where id = $1', [x.id, st, !!over.legacy, day, st === 'checked' ? new Date().toISOString() : null]); return x.id; };

test('11/30 までの記録：11/30 は対象・12/1 と承認待ちは対象外・件数が違えば書かない・Payroll に出ない・戻せる', async () => {
  const s = await world(); const a = await mk(s, 'mileage', '2026-11-30', 'approved', { legacy: true }), b = await mk(s, 'reimburse', '2026-10-05', 'checked', { legacy: true }), c = await mk(s, 'mileage', '2026-12-01', 'approved'),
    p = await mk(s, 'mileage', '2026-11-20', 'pending'), e = await mk(s, 'mileage', '2026-11-09', 'checked');
  const before = (await s.q('select id, payload, amount_cents, approved_by, version from wr_requests order by id'));
  await s.q(`insert into pe_alloc(request_id, period, how, basis, by_name) values ($1,'2026-12-1','auto','x','auto'), ($2,'2026-12-2','auto','x','auto')`, [e, b]);
  await s.q(`insert into pe_exports(period, ver, fp, pay_day, rows, totals, lines, by_emp, by_name) values ('2026-12-1',1,'x','2026-12-22','[]','{}',jsonb_build_array(jsonb_build_object('id',$1::text,'state','pay')),'E3','x')`, [e]);
  await assert.rejects(run(s, '3_記録_11月30日まで精算済み.sql', { 'appr.expect': '' }), /expect/); await assert.rejects(run(s, '3_記録_11月30日まで精算済み.sql', { 'appr.expect': 3 }), /件数が違います/);
  assert.equal((await s.q('select count(*)::int n from wr_settled'))[0].n, 0);
  await run(s, '3_記録_11月30日まで精算済み.sql', { 'appr.expect': 2 });
  const st = async id => (await s.q('select status, paid_at, pay_date, paid_by from wr_requests where id = $1', [id]))[0];
  assert.equal((await st(a)).status, 'paid'); assert.equal((await st(a)).paid_at, null); assert.equal((await st(a)).pay_date, null); assert.equal((await st(b)).status, 'paid');
  assert.equal((await st(c)).status, 'approved'); assert.equal((await st(p)).status, 'pending'); assert.equal((await st(e)).status, 'checked', 'Payroll の出力に入っているものは、その期間の「支給済み」に任せる');
  assert.deepEqual(await s.q('select id, payload, amount_cents, approved_by, version from wr_requests order by id'), before, '元の申請・額・承認した人は変えない');
  await s.pg.query('select pe_sync()'); assert.equal((await s.q('select count(*)::int n from pe_alloc where request_id in ($1,$2) and off_at is null', [a, b]))[0].n, 0, 'Payroll に載らない');
  for (const y of ['2026-10', '2026-11', '2026-12']) assert.deepEqual((await s.pg.query('select pe_review($1) v', [y])).rows[0].v.filter(q => [a, b].includes(q.id)), [], y);
  const l = await s.list('E2'); assert.deepEqual(l.rows.map(r => r.id), [p]); assert.equal(l.counts.todo, 1); assert.ok((await s.list('E2', 'team', 'closed')).rows.some(r => r.id === a));
  await run(s, '3_記録_11月30日まで精算済み.sql', { 'appr.expect': 0 });   // もう一度流しても何も無い
  await run(s, '戻す_記録.sql'); assert.equal((await st(a)).status, 'approved'); assert.equal((await st(b)).status, 'checked'); assert.equal((await s.q('select count(*)::int n from wr_settled'))[0].n, 0);
});

test('修復：状態だけ戻った月は写しと同じ額のときだけ戻す・記録の無い出し直しは「承認する」に 1 件・2 回流しても増えない', async () => {
  const s = await world(); await s.q("insert into stores values ('F03','F03',null,true)"); const r = rec('F03', { '2026-07': 'GM承認待ち', '2026-08': '承認済み' }), ok = JSON.parse(JSON.stringify(r)); ok.months['2026-07'].status = '承認済み'; await s.putBudget('F03', r);
  await s.q(`insert into app_state(key, value) values ('budget_approved_F03_2026-07', $1::jsonb)`, [JSON.stringify({ storeId: 'F03', ym: '2026-07', by: 'Gabe GM', at: '2026/09/12 18:15', ts: 1, budget: ok })]);
  const p = rec('F04-P', { '2026-11': 'GM承認待ち', '2026-10': '差し戻し' }); p.months['2026-11'].submittedBy = 'Flo Fourth'; await s.putBudget('F04-P', p);
  await run(s, '5_予算の修復.sql'); let b = await s.budget('F03'); assert.equal(b.months['2026-07'].status, '承認済み'); assert.equal(b.months['2026-07'].approvedAt, '2026/09/12 18:15'); assert.deepEqual(b.months['2026-08'], r.months['2026-08']);
  assert.deepEqual(appBudget(b, null, '2026-07'), appBudget(r, null, '2026-07')); let l = await s.list('E2'); assert.equal(l.counts.todo, 1); assert.equal(l.rows[0].payload.ym, '2026-11'); assert.equal(l.rows[0].amount_cents, appBudget(p, null, '2026-11').total);
  await run(s, '5_予算の修復.sql'); l = await s.list('E2'); assert.equal(l.counts.todo, 1); assert.equal(await s.ledger(), 1);
  assert.equal((await approve(s, l.rows[0])).status, 'acct'); b = await s.budget('F04-P'); assert.equal(b.months['2026-11'].status, '承認済み'); assert.equal(b.months['2026-10'].status, '差し戻し');
  const s2 = await world(); await s2.q("insert into stores values ('F03','F03',null,true)"); await s2.putBudget('F03', r); ok.months['2026-07'].days = { '2026-07-04': 1 };
  await s2.q(`insert into app_state(key, value) values ('budget_approved_F03_2026-07', $1::jsonb)`, [JSON.stringify({ by: 'x', at: 'y', budget: ok })]); await s2.putBudget('F04-P', p);
  await assert.rejects(run(s2, '5_予算の修復.sql'), /違います/); assert.equal((await s2.budget('F03')).months['2026-07'].status, 'GM承認待ち'); assert.equal((await s2.list('E2')).counts.todo, 0);
});

test('入れる一式：1_ は migration と同じ・確認の SQL が全部 true（前は false）・今ある FTM の承認済みを支払い待ちへ・戻す SQL で前の版の動きに戻る', async () => {
  assert.equal(read(D + '1_SQL_20270110090000_wr_approval_cleanup.sql'), read('supabase/migrations/20270110090000_wr_approval_cleanup.sql'));
  const s = await world({ mig: false }); const x = gas(s); await s.ftm(x); assert.equal((await s.row(x.request_id)).status, 'approved'); const fp = async () => (await s.q(`select proname, md5(prosrc) m from pg_proc where proname in ('wr_act','ar_bulk','wr_row','wr_list','wr_ftm_notices','pe_in_scope','wr_stage','wr_ftm_apply','wr_ftm_withdraw') order by 1`));
  const f0 = await fp(); await s.pg.exec('reset role'); await s.pg.exec(SQL); const c = (await s.pg.query(read(D + '2_確認_読むだけ.sql').replace(/;\s*$/, ''))).rows; assert.equal(c.length, 5); assert.deepEqual(c.filter(r => !r.ok), []); await s.pg.exec('set role service_role');
  await assert.rejects(run(s, '4_FTMで承認済みを支払い待ちへ.sql', { 'appr.expect_ftm': 2 }), /件数/); await run(s, '4_FTMで承認済みを支払い待ちへ.sql', { 'appr.expect_ftm': 1 }); assert.equal((await s.row(x.request_id)).status, 'checked');
  await s.pg.exec('reset role'); await s.pg.query(read(D + '0_最初に確認_読むだけ.sql').replace(/;\s*$/, '')); await s.pg.exec(read('db/wr-approval-cleanup-rollback.sql')); await s.pg.exec('set role service_role');
  assert.deepEqual(await fp(), f0); assert.equal((await s.q("select to_regclass('public.wr_settled') t"))[0].t, null);
});
