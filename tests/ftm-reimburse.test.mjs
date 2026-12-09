// UI案114 段階 3（Moto 2026-12-08 の 3「承認は FTM だけ」・4「経理の確認で店の仕入を 1 回」）：FTM で承認した立替・ガソリン代 →
// Funergy＋ の申請（wr_requests）・Drive の Reimbursements（QuickBooks 対象外）→ 経理レビュー → 支払。食材の立替は経理の確認で店の買い出しに 1 回。
// 本物の SQL（PGlite：申請・承認ルール・wr_lost・20261217・20261218・段階 3）・本物の関数 ftm-expense・work-requests・payroll-expense。Drive は作り物。
// 合成データだけ（名前・金額は架空）。本番にはつながない。仕様：docs/RECEIPT_FLOW_STAGE3_V1264_JA.md
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler as ftmHandler, safeName, approvalAt } from '../supabase/functions/ftm-expense/handler.mjs';
import { createHandler as peHandler } from '../supabase/functions/payroll-expense/handler.mjs';
import { world, reimb, gas, file, jpg, sha, ym, FakeDrive, FTM_KEY, NAME } from './ftm-reimburse-world.mjs';

test('食材の立替 $40：FTM の承認 → 経理の確認待ち・Drive の Reimbursements（QuickBooks 対象外）→ 経理の確認で店の買い出しに 1 回 → 支払っても 1 回', async () => {
  const s = await world();
  const body = reimb(s);
  const a = await s.ftm(body);
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.equal(a.body.state, 'accounting');
  assert.equal(a.body.amount_cents, 4000);
  assert.match(a.body.code, /^[A-Z]+-\d{4}-\d{4,}$/);
  const r = await s.row(body.request_id);
  assert.deepEqual([r.kind, r.status, r.store_id, r.requester_emp, r.amount_cents, r.approved_emp, r.version], ['reimburse', 'approved', 'S1', 'E8', 4000, 'E2', 1]);
  assert.equal(r.payload.src, 'ftm');
  assert.equal(r.payload.purpose, '仕入れ');
  assert.equal(r.payload.payer, NAME.E8);
  assert.equal(r.payload.ftm.cat_kind, 'food');
  // Drive：Reimbursements/<人>/<年-月>/<人>_<日付>_<店>_<金額>_<FTM の申請 ID>.jpg・qb=excluded
  const files = s.drive.files();
  assert.equal(files.length, 1);
  assert.equal(s.drive.pathOf(files[0].id), `Reimbursements/${NAME.E8}/${ym(s)}`);
  assert.equal(files[0].name, `${NAME.E8}_${s.today}_Store One_40.00_${body.request_id}.jpg`);
  assert.deepEqual(files[0].appProperties, { ftm_request: body.request_id, ftm_version: '1', ftm_sha256: body.files[0].sha256, qb: 'excluded' });
  assert.equal(r.payload.receipt.drive_file_id, files[0].id);
  assert.equal(r.payload.receipt.drive_url, `https://drive.google.com/file/d/${files[0].id}/view`);
  // 出した・承認した の記録（人と同じ関数）
  const ev = await s.q(`select action, by_emp from wr_events where request_id = $1 order by id`, [r.id]);
  assert.deepEqual(ev.map(e => [e.action, e.by_emp]), [['submit', 'E8'], ['approve', 'E2']]);
  // 送り直し（答えが届かなかった）：同じ答え・2 つめを作らない・アップロードしない
  const again = await s.ftm(body);
  assert.equal(again.status, 200);
  assert.equal(again.body.replay, true);
  assert.equal(again.body.code, a.body.code);
  assert.equal(s.drive.uploads, 1);
  assert.equal((await s.q(`select count(*)::int n from wr_requests where payload->>'src' = 'ftm'`))[0].n, 1);
  // 確認待ちのあいだは店の仕入に入らない
  assert.equal(await s.food(), null);
  // 経理（E3）が確認 → 店の買い出しに $40 が 1 回
  const f1 = await s.fresh(r);
  const own = await s.ok('E8', { action: 'get', id: r.id });
  assert.deepEqual(own.can, [], '本人は Funergy＋ で直さない・取り下げない（FTM で）');
  const c = await s.act('E3', f1, 'check');
  assert.equal(c.status, 200, JSON.stringify(c.body));
  let fd = await s.food();
  assert.deepEqual(fd.months[ym(s)].S1, { c: 4000, n: 1, d: { [s.today]: 4000 } });
  assert.equal((await s.ftm({ op: 'status', request_ids: [body.request_id] })).body.expenses[0].state, 'checked_unpaid');
  // 支払っても足さない（1 回のまま）
  const p = await s.act('E3', await s.fresh(r), 'pay', { pay_date: s.today, pay_method: 'Payroll' });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  fd = await s.food();
  assert.deepEqual(fd.months[ym(s)].S1, { c: 4000, n: 1, d: { [s.today]: 4000 } });
  const st = (await s.ftm({ op: 'status', request_ids: [body.request_id, 'RQ-unknown'] })).body.expenses;
  assert.deepEqual([st[0].state, st[0].pay_date, st[1].state], ['paid', s.today, 'unknown']);
  // 支払を戻す → 確認済みのまま（1 回）・確認を戻す → 店の仕入から外れる・もう一度確認 → また 1 回
  assert.equal((await s.act('E3', await s.fresh(r), 'undo', { note: '日付の誤り' })).status, 200);
  assert.equal((await s.food()).months[ym(s)].S1.c, 4000);
  assert.equal((await s.act('E3', await s.fresh(r), 'undo', { note: '金額を確かめ直す' })).status, 200);
  assert.equal((await s.food()).months[ym(s)], undefined);
  assert.equal((await s.act('E3', await s.fresh(r), 'check')).status, 200);
  assert.deepEqual((await s.food()).months[ym(s)].S1, { c: 4000, n: 1, d: { [s.today]: 4000 } });
});

test('ガソリン代：距離 × Funergy＋ の単価・領収書なし（Drive に置かない）。FTM の金額が違えば断って何も残さない', async () => {
  const s = await world();
  const bad = gas(s, { amount_cents: 1500 });
  const x = await s.ftm(bad);
  assert.deepEqual([x.status, x.body.error], [409, 'amount_differs']);
  assert.equal(await s.row(bad.request_id), undefined);
  assert.equal((await s.q(`select count(*)::int n from wr_ftm`))[0].n, 0);
  const body = gas(s, { amount_cents: 1400 });   // 10 マイル × 往復 × $0.70
  const a = await s.ftm(body);
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.deepEqual([a.body.state, a.body.amount_cents], ['accounting', 1400]);
  const r = await s.row(body.request_id);
  assert.deepEqual([r.kind, r.status, r.payload.miles, r.payload.purpose], ['mileage', 'approved', 20, '買い出し']);
  assert.equal(s.drive.uploads, 0);
  // 経理が確認しても店の仕入には入らない（食材の立替だけ）
  assert.equal((await s.act('E3', await s.fresh(r), 'check')).status, 200);
  assert.equal(await s.food(), null);
  // 備品の立替も入らない
  const sup = reimb(s, { category_id: 'supply' });
  assert.equal((await s.ftm(sup)).status, 200);
  const rs = await s.row(sup.request_id);
  assert.equal(rs.payload.purpose, '消耗品');
  assert.equal((await s.act('E3', await s.fresh(rs), 'check')).status, 200);
  assert.equal(await s.food(), null);
});

test('Funergy＋ の決まりで断る：承認できない人・段の足りない承認・在籍していない人・出せない人・使えない費目・受付 OFF。断ったら何も残さない', async () => {
  const s = await world();
  const none = async (body, code, status = 409) => {
    const r = await s.ftm(body);
    assert.deepEqual([r.status, r.body.error], [status, code], JSON.stringify(r.body));
    assert.equal(await s.row(body.request_id), undefined, code);
  };
  await none(reimb(s, { approver_emp_id: 'E6' }), 'approver_not_allowed');   // 店長は今の決まりでは承認しない
  await none(reimb(s, { approver_emp_id: 'E8' }), 'approver_not_allowed');   // 本人
  await none(reimb(s, { approvals: [{ emp_id: 'E2', at: new Date().toISOString() }, { emp_id: 'E1', at: new Date().toISOString() }] }), 'approval_incomplete');
  await none(reimb(s, { store_id: 'S2' }), 'not_allowed');                 // 自分の店ではない
  await s.pg.exec('reset role'); await s.pg.exec(`update invoice_expense_categories set active = false where id = 'repair'`); await s.pg.exec('set role service_role');
  await none(reimb(s, { category_id: 'repair' }), 'category_not_usable');
  await none(reimb(s, { category_id: 'nothing' }), 'bad_value', 400);
  await none(reimb(s, { files: [] }), 'bad_value', 400);                   // 立替は領収書が要る
  await none(reimb(s, { approved_at: '2026-12-08 10:00' }), 'bad_value', 400);   // 時刻はタイムゾーンつき
  await s.retire('E9');
  await none(reimb(s, { emp_id: 'E9', store_id: 'S2' }), 'employee_not_active');
  await s.retire('E2');
  await none(reimb(s), 'approver_not_allowed');                             // 承認した人が辞めた
  assert.equal(s.drive.uploads, 0, 'Drive には何も置かない');
  assert.equal((await s.q(`select count(*)::int n from wr_ftm`))[0].n, 0);
  assert.equal((await s.q(`select count(*)::int n from wr_requests`))[0].n, 0);
  // 受付 OFF
  const t = await world({ enabled: false });
  const off = reimb(t);
  const r = await t.ftm(off);
  assert.deepEqual([r.status, r.body.error], [409, 'reimburse_off']);
  // 鍵が違えば何も読まない
  const h = ftmHandler({ env: () => null, db: { rpc: async n => (n === 'invoice_ftm_key' ? { sha256: sha(FTM_KEY), enabled: true } : assert.fail(n)) }, drive: new FakeDrive() });
  const u = await h(new Request('https://fn.test/ftm-expense', { method: 'POST', headers: { authorization: 'Bearer wrong-key-0123456789abcdefghijklmn' }, body: JSON.stringify(off) }));
  assert.equal(u.status, 401);
});

test('承認ルールを使っていないとき（前からの決まり）も同じ関数で：GM の承認で経理の確認待ち', async () => {
  const s = await world({ arLive: false });
  const body = reimb(s);
  const a = await s.ftm(body);
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.equal(a.body.state, 'accounting');
  const bad = await s.ftm(reimb(s, { approver_emp_id: 'E6' }));
  assert.equal(bad.status, 409);
});

test('差戻し → FTM で直して版 2：同じ申請 ID・版で追う。同じ版の別の中身・古い版・経理の確認待ちのあいだの版は断る', async () => {
  const s = await world();
  const v1 = reimb(s, { amount_cents: 4500 });
  assert.equal((await s.ftm(v1)).status, 200);
  const r = await s.row(v1.request_id);
  // 経理の確認待ちのあいだに版 2 は受けない
  const early = await s.ftm({ ...v1, version: 2, amount_cents: 4000 });
  assert.deepEqual([early.status, early.body.error], [409, 'in_review']);
  // 同じ版 1 の別の中身
  const other = await s.ftm({ ...v1, amount_cents: 4400 });
  assert.deepEqual([other.status, other.body.error], [409, 'version_conflict']);
  // 経理が差し戻す（理由）→ FTM に理由
  assert.equal((await s.act('E3', await s.fresh(r), 'return', { note: '金額がレシートと違う' })).status, 200);
  const st = (await s.ftm({ op: 'status', request_ids: [v1.request_id] })).body.expenses[0];
  assert.deepEqual([st.state, st.note, st.version], ['returned', '金額がレシートと違う', 1]);
  // Funergy＋ では本人も直せない（FTM で直す）
  const g = await s.ok('E8', { action: 'get', id: r.id });
  assert.ok(!g.can.includes('resubmit') && !g.can.includes('withdraw'), JSON.stringify(g.can));
  const rs = await s.act('E8', g, 'resubmit', { payload: { ...r.payload, amount_cents: 4000 } });
  assert.notEqual(rs.status, 200);
  // FTM で直して上長がまた承認 → 版 2
  const fixed = jpg('receipt-fixed');
  const v2 = { ...v1, version: 2, amount_cents: 4000, files: [file(fixed)], approved_at: new Date().toISOString() };
  const a2 = await s.ftm(v2);
  assert.equal(a2.status, 200, JSON.stringify(a2.body));
  assert.deepEqual([a2.body.state, a2.body.version, a2.body.amount_cents, a2.body.code], ['accounting', 2, 4000, (await s.ftm({ op: 'status', request_ids: [v1.request_id] })).body.expenses[0].code]);
  const r2 = await s.row(v1.request_id);
  assert.deepEqual([r2.id, r2.version, r2.status, r2.amount_cents], [r.id, 2, 'approved', 4000]);
  assert.equal((await s.q(`select count(*)::int n from wr_versions where request_id = $1`, [r.id]))[0].n, 2);
  assert.equal(s.drive.files().length, 2, '版 1 の原本は残る（消さない）');
  // 版 1 をもう一度（届かなかった答えの送り直し）＝同じ答え（今の状態）・版 1 の別の中身は断る
  assert.equal((await s.ftm(v1)).body.version, 2);
  assert.equal((await s.ftm({ ...v1, amount_cents: 1 })).body.error, 'version_conflict');
  // 確認したあとは新しい版を受けない
  assert.equal((await s.act('E3', await s.fresh(r2), 'check')).status, 200);
  assert.equal((await s.ftm({ ...v2, version: 3 })).body.error, 'already_checked');
});

test('取り下げ：経理が確認する前だけ（同じ答えの送り直し・確認のあとは断る）', async () => {
  const s = await world();
  const a = reimb(s);
  assert.equal((await s.ftm(a)).status, 200);
  const w = await s.ftm({ op: 'expense_withdraw', request_id: a.request_id, version: 1, reason: '二重に出した' });
  assert.equal(w.status, 200, JSON.stringify(w.body));
  assert.deepEqual([w.body.state, w.body.note], ['withdrawn', 'FTM で取り下げ：二重に出した']);
  assert.equal((await s.ftm({ op: 'expense_withdraw', request_id: a.request_id, version: 1, reason: '二重に出した' })).body.replay, true);
  assert.equal((await s.ftm({ ...a, version: 2 })).body.error, 'closed');
  const b = reimb(s);
  assert.equal((await s.ftm(b)).status, 200);
  assert.equal((await s.act('E3', await s.fresh(await s.row(b.request_id)), 'check')).status, 200);
  const late = await s.ftm({ op: 'expense_withdraw', request_id: b.request_id, version: 1, reason: 'やっぱり' });
  assert.deepEqual([late.status, late.body.error], [409, 'already_checked']);
  assert.equal((await s.ftm({ op: 'expense_withdraw', request_id: 'RQ-nothing', version: 1, reason: 'x' })).status, 404);
});

test('Funergy＋ の中で FTM の申請を承認待ちに戻さない・直さない・FTM の申請に見せかけない', async () => {
  const s = await world();
  const a = reimb(s);
  assert.equal((await s.ftm(a)).status, 200);
  const r = await s.row(a.request_id);
  // GM の「承認を戻す」（承認待ちへ）は出ない・押しても通らない
  const g = await s.ok('E2', { action: 'get', id: r.id });
  assert.ok(!g.can.includes('undo') && !g.can.includes('approve'), JSON.stringify(g.can));
  assert.notEqual((await s.act('E2', g, 'undo', { note: '戻す' })).status, 200);
  // 経理の確認・差戻しは今までどおり
  const e3 = await s.ok('E3', { action: 'get', id: r.id });
  assert.ok(e3.can.includes('check') && e3.can.includes('return'), JSON.stringify(e3.can));
  // 確認したあと：経理は確認を戻せる（確認済み → 承認済み）
  assert.equal((await s.act('E3', e3, 'check')).status, 200);
  assert.ok((await s.ok('E3', { action: 'get', id: r.id })).can.includes('undo'));
  // 表を直接書いても（関数の外）止まる
  await assert.rejects(s.q(`update wr_requests set status = 'pending' where id = $1`, [r.id]), /forbidden: ftm_only/);
  await assert.rejects(s.q(`update wr_requests set amount_cents = 1 where id = $1`, [r.id]), /ftm_only/);
  // 画面からの申請に src: ftm を入れても FTM の申請にはならない
  const fake = await s.sub('E8', 'reimburse', 'S1', { src: 'ftm', ftm: { cat_kind: 'food', request_id: 'RQ-fake' } });
  if (fake.status === 200) assert.equal((await s.q(`select payload from wr_requests where id = $1`, [fake.body.id]))[0].payload.src, undefined);
  assert.equal((await s.q(`select count(*)::int n from wr_requests where payload->>'src' = 'ftm'`))[0].n, 1);
  await assert.rejects(s.q(`insert into wr_requests(code, kind, status, store_id, requester_emp, requester_name, payload, amount_cents, use_date)
    values ('X-1', 'reimburse', 'checked', 'S1', 'E8', 'x', '{"src":"ftm","ftm":{"cat_kind":"food"}}', 99, current_date)`), /ftm_only/);
  const other = (await s.q(`select id from wr_requests where payload->>'src' is null limit 1`))[0];
  await assert.rejects(s.q(`update wr_requests set payload = payload || '{"src":"ftm"}' where id = $1`, [other.id]), /ftm_only/);
  // ふつうの申請は今までどおり
  assert.equal((await s.sub('E8', 'reimburse', 'S1')).status, 200);
});

test('止まった保存の再開：Drive に置いたあと記録の前に止まっても、送り直しは置いた原本を使う（2 つ置かない）。保存中の 2 つめは busy', async () => {
  const s = await world();
  const a = reimb(s);
  s.failOnce('wr_ftm_done');
  const x = await s.ftm(a);
  assert.deepEqual([x.status, x.body.retry], [500, true]);
  assert.equal(s.drive.uploads, 1);
  assert.equal(await s.row(a.request_id), undefined);
  assert.equal((await s.ftm({ op: 'status', request_ids: [a.request_id] })).body.expenses[0].state, 'saving');
  const y = await s.ftm(a);
  assert.equal(y.status, 200, JSON.stringify(y.body));
  assert.equal(s.drive.uploads, 1, '同じ原本を使う');
  assert.equal((await s.row(a.request_id)).payload.receipt.drive_file_id, s.drive.files()[0].id);
  // Drive が落ちている：retry・何も残さない（もう一度で通る）
  const b = reimb(s);
  s.drive.failUpload = 1;
  const z = await s.ftm(b);
  assert.deepEqual([z.status, z.body.error, z.body.retry], [503, 'drive_unavailable', true]);
  assert.equal(await s.row(b.request_id), undefined);
  assert.equal((await s.ftm(b)).status, 200);
  // 保存中に同じ申請がもう 1 本：busy（retry）
  const c = reimb(s);
  let open; s.drive.gate = new Promise(res => { open = res; });
  const first = s.ftm(c);
  await new Promise(res => setTimeout(res, 50));
  const second = await s.ftm(c);
  assert.deepEqual([second.status, second.body.error, second.body.retry], [409, 'busy', true]);
  open(); s.drive.gate = null;
  assert.equal((await first).status, 200);
  // Reimbursements のフォルダがごみ箱：人が直すまで断る（直せば同じ本文で通る）
  const d = reimb(s);
  s.drive.items.get('RB').trashed = true;
  assert.equal((await s.ftm(d)).body.error, 'reimburse_folder_not_ready');
  s.drive.items.get('RB').trashed = false;
  assert.equal((await s.ftm(d)).status, 200);
});

test('重複の候補（同じ店・日・金額）：受け取って経理の確認待ちに。支払の前に経理が重複を確かめる', async () => {
  const s = await world();
  const a = reimb(s), b = reimb(s);
  assert.equal((await s.ftm(a)).status, 200);
  const rb = await s.ftm(b);
  assert.equal(rb.status, 200);
  assert.equal(rb.body.dup_wait, true);
  const r = await s.row(b.request_id);
  assert.equal(r.dup_codes.length, 1);
  assert.equal((await s.act('E3', await s.fresh(r), 'check')).status, 200);
  const pay = await s.act('E3', await s.fresh(r), 'pay', { pay_date: s.today, pay_method: 'Payroll' });
  assert.notEqual(pay.status, 200, '重複を確かめる前は払わない');
  // 経理出力（Payroll）にも今までの申請と同じに載る（確認済み・未払い）
  const pe = await s.q(`select count(*)::int n from wr_requests where status = 'checked' and kind = 'reimburse'`);
  assert.equal(pe[0].n, 1);
});

test('config：FTM が出す前に見るもの（受付・単価・用途・その人が出せる種類と店）', async () => {
  const s = await world();
  const c = await s.ftm({ op: 'config', emp_id: 'E8' });
  assert.equal(c.status, 200);
  assert.deepEqual([c.body.expense.enabled, c.body.expense.mileage_rate, c.body.expense.employee.kinds, c.body.expense.employee.stores],
    [true, 0.7, ['gas', 'reimburse'], ['S1']]);
  assert.deepEqual(c.body.expense.mileage_purposes, ['買い出し', 'ミーティング', '銀行・郵便', '店舗間移動', 'その他']);
  assert.deepEqual((await s.ftm({ op: 'config', emp_id: 'E999' })).body.expense.employee, { ok: false });
  assert.equal(safeName('a/b:c*?"<>|d'), 'a_b_c_d');
});

test('経理出力（Payroll・v1212）：食材の立替 $40 は支払 $40 が 1 回・仕入 $40 が 1 回。支給済みのあとの出力に $0（二重に払わない）', async () => {
  const s = await world();
  const wrWho = async tok => { const r = await s.handler(new Request('https://fn.test/work-requests', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'whoami', pin_session: tok }) })); if (r.status !== 200) return null; const j = await r.json(); return j.me; };
  const h = peHandler({ env: k => ({ SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'service', SUPABASE_ANON_KEY: 'anon' })[k], db: s.db, now: () => Date.now(),
    whoami: async tok => { const me = await wrWho(tok); return me && { emp: me.emp, role: me.role, name: me.name }; } });
  const pe = async body => { const r = await h(new Request('https://fn.test/payroll-expense', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://funergy-plus.com' },
    body: JSON.stringify({ pin_session: 'pin-E3', ...body }) })); const b = await r.json(); assert.equal(r.status, 200, JSON.stringify(b)); return b; };
  const a = reimb(s);
  assert.equal((await s.ftm(a)).status, 200);
  const r = await s.row(a.request_id);
  assert.equal((await s.act('E3', await s.fresh(r), 'check')).status, 200);
  // 精算確定の日（経理の確認）を 11/5 に（期間を決めるため・合成）
  await s.q(`update wr_requests set checked_at = '2026-11-05 12:00'::timestamp at time zone 'Pacific/Honolulu' where id = $1`, [r.id]);
  const g = await pe({ action: 'get', ym: '2026-11' });
  const per = g.periods.find(x => x.period === '2026-11-1');
  assert.equal(per.totals.payroll, 4000);
  assert.equal(per.rows.find(x => x.emp === 'E8').payroll, 4000);
  const x = await pe({ action: 'export', period: '2026-11-1' });
  const pd = await pe({ action: 'paid', period: '2026-11-1', ver: x.ver, fp: x.fp, note: '合成の Payroll' });
  assert.equal(pd.paid_requests, 1);
  const st = (await s.ftm({ op: 'status', request_ids: [a.request_id] })).body.expenses[0];
  assert.deepEqual([st.state, st.pay_date], ['paid', pd.pay_day]);
  // 次の期間・次の月に出てこない（$0）
  const g2 = await pe({ action: 'get', ym: '2026-11' });
  assert.equal((g2.periods.find(x => x.period === '2026-11-2').rows || []).filter(x => x.emp === 'E8').length, 0);
  const g3 = await pe({ action: 'get', ym: '2026-12' });
  assert.ok(g3.periods.every(p => (p.rows || []).every(x => x.emp !== 'E8')), JSON.stringify(g3.periods.map(p => p.rows)));
  // 店の仕入は経理の確認のときの 1 回のまま（利用日の月）
  assert.deepEqual((await s.food()).months[ym(s)].S1, { c: 4000, n: 1, d: { [s.today]: 4000 } });
});

test('レビュー P3：経理が事前経費に結ぶ（予定を超えると承認待ちに戻る）・承認の時刻の書き方', async () => {
  const s = await world();
  const a = reimb(s);   // $40
  assert.equal((await s.ftm(a)).status, 200);
  const r = await s.row(a.request_id);
  const pre = async (code, cents) => (await s.q(`insert into wr_requests(code, kind, status, store_id, requester_emp, requester_name, payload, amount_cents, use_date, checked_at)
    values ($1, 'expense_pre', 'done', 'S1', 'E8', $2, '{"purpose":"仕入れ"}', $3, current_date, now()) returning id`, [code, NAME.E8, cents]))[0].id;
  const small = await pre('EX-T-1', 1000), big = await pre('EX-T-2', 5000);
  // 予定（$10）を超える：Funergy＋ では承認待ちに戻せないので、いつもの「この操作はできません」（403 forbidden）・何も変わらない
  const f = await s.fresh(r);
  const over = await s.call('E3', { action: 'link_pre', id: r.id, pre: small, expect_rev: f.rev, client_key: 'link-over-0001' });
  assert.deepEqual([over.status, over.body.error], [403, 'forbidden'], JSON.stringify(over.body));
  const r1 = await s.row(a.request_id);
  assert.deepEqual([r1.status, r1.pre_id, r1.rev], ['approved', null, r.rev]);
  // 予定（$50）の内なら結べる（状態は変わらない）
  const ok = await s.call('E3', { action: 'link_pre', id: r.id, pre: big, expect_rev: r1.rev, client_key: 'link-in-00001' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const r2 = await s.row(a.request_id);
  assert.deepEqual([r2.status, r2.pre_id], ['approved', big]);
  // 同じ時刻を別の書き方（+00:00・ミリ秒）で送り直しても同じ版
  const at = new Date(Date.UTC(2026, 11, 8, 19, 0, 0)).toISOString();   // 2026-12-08T19:00:00.000Z
  const b = reimb(s, { approved_at: at });
  const b1 = await s.ftm(b);
  assert.equal(b1.status, 200);
  const b2 = await s.ftm({ ...b, approved_at: '2026-12-09T05:00:00.400+10:00' });
  assert.deepEqual([b2.status, b2.body.replay, b2.body.code], [200, true, b1.body.code], JSON.stringify(b2.body));
  assert.equal((await s.ftm({ ...b, approved_at: '2026-12-08T19:00:01Z' })).body.error, 'version_conflict', '1 秒違えば別の本文');
  assert.deepEqual([approvalAt('2026-12-08T19:00:00Z'), approvalAt('2026-12-08T19:00:00.999+00:00'), approvalAt('2026-12-08T19:00'), approvalAt(5)],
    ['2026-12-08T19:00:00Z', '2026-12-08T19:00:00Z', '2026-12-08T19:00', 5]);
});

test('Codex 12/9（#274）：設定に無い店・止めた店は断る／本部は本部を出せる人だけ', async () => {
  const s = await world();
  const none = async (body, code) => {
    const r = await s.ftm(body);
    assert.deepEqual([r.status, r.body.error], [409, code], JSON.stringify(r.body));
    assert.equal(await s.row(body.request_id), undefined, code);
  };
  // 本部を出せる人（GM の E2・承認は CEO の E1）が、設定に無い店 S9 の食材 $40 を出す：前は 200 で経理も通り、S9 に 4000 が集まった
  await none(reimb(s, { emp_id: 'E2', store_id: 'S9', approver_emp_id: 'E1' }), 'store_not_usable');
  await s.pg.exec('reset role'); await s.pg.exec(`update stores set active = false where id = 'S3'`); await s.pg.exec('set role service_role');
  await none(reimb(s, { emp_id: 'E2', store_id: 'S3', approver_emp_id: 'E1' }), 'store_not_usable');
  await none(reimb(s, { store_id: '---' }), 'not_allowed');   // 店のスタッフは本部を出せない
  assert.equal(s.drive.uploads, 0);
  const hq = reimb(s, { emp_id: 'E2', store_id: '---', approver_emp_id: 'E1' });
  const a = await s.ftm(hq);
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.equal(a.body.store_id, '---');
  assert.equal((await s.ftm(reimb(s, { emp_id: 'E2', approver_emp_id: 'E1' }))).status, 200, '有効な店はそのまま');
});

test('Codex 12/9（#274）：版は 1 から 1 つずつ・受付の条件は config と同じ・差戻しのあとの版は同じ写真でも原本を別に', async () => {
  const s = await world();
  // 初めの版が 1 でない（1000 だと次の版が作れない）
  for (const v of [1000, 2]) {
    const r = await s.ftm(reimb(s, { version: v }));
    assert.deepEqual([r.status, r.body.error], [409, 'version_gap']);
  }
  assert.equal((await s.q(`select count(*)::int n from wr_ftm`))[0].n, 0);
  // 40 ドル → 差戻し → 同じ写真で 59 ドルに直して版 2：原本は版ごと（版 2 は 59.00・_v2）
  const v1 = reimb(s);
  assert.equal((await s.ftm(v1)).status, 200);
  const r = await s.row(v1.request_id);
  assert.equal((await s.act('E3', await s.fresh(r), 'return', { note: '金額の誤り' })).status, 200);
  assert.deepEqual([(await s.ftm({ ...v1, version: 3, amount_cents: 5900 })).body.error], ['version_gap']);
  const v2 = { ...v1, version: 2, amount_cents: 5900, approved_at: new Date().toISOString() };
  const a2 = await s.ftm(v2);
  assert.equal(a2.status, 200, JSON.stringify(a2.body));
  const files = s.drive.files().sort((x, y) => x.id.localeCompare(y.id, 'en', { numeric: true }));
  assert.equal(files.length, 2, '版 1 と版 2 の原本');
  assert.match(files[0].name, new RegExp(`_40\\.00_${v1.request_id}\\.jpg$`));
  assert.match(files[1].name, new RegExp(`_59\\.00_${v1.request_id}_v2\\.jpg$`));
  assert.deepEqual([files[0].appProperties.ftm_version, files[1].appProperties.ftm_version], ['1', '2']);
  const r2 = await s.row(v1.request_id);
  assert.deepEqual([r2.amount_cents, r2.payload.receipt.drive_file_id], [5900, files[1].id]);
  // 版 2 の送り直しは同じ原本（増えない）
  assert.equal((await s.ftm(v2)).body.replay, true);
  assert.equal(s.drive.uploads, 2);
  // 受付が ON でもフォルダが無ければ、添付の無いガソリン代も受けない（config の enabled と同じ）
  await s.pg.exec('reset role'); await s.pg.exec(`update invoice_settings set value = '{"enabled":true,"folder_id":null}' where key = 'ftm_reimburse'`); await s.pg.exec('set role service_role');
  assert.equal((await s.ftm({ op: 'config', emp_id: 'E8' })).body.expense.enabled, false);
  const g = await s.ftm(gas(s));
  assert.deepEqual([g.status, g.body.error], [409, 'reimburse_off']);
});

test('Codex・Claude 12/9（#274）：FTM でない通常の立替を確認・支払しても、食材の集計は書かない', async () => {
  const s = await world();
  const n = await s.subOk('E8', 'reimburse', 'S1', { purpose: '仕入れ' });
  const r1 = await s.act('E2', await s.fresh({ id: n.id }), 'approve');
  assert.equal(r1.status, 200, JSON.stringify(r1.body));
  assert.equal((await s.act('E3', await s.fresh({ id: n.id }), 'check')).status, 200);
  assert.equal((await s.act('E3', await s.fresh({ id: n.id }), 'pay', { pay_date: s.today, pay_method: 'Payroll' })).status, 200);
  assert.equal(await s.food(), null, '空の行も作らない');
});

// 12/9（#275 の決めること・Moto さん「任せます」）：保存中に費目を止めた → 409 が答え。照会も refused（同じ本文で送り直さない）。
// 費目を戻せば同じ本文で受け取り、Drive に置いた原本を使う（2 つ置かない）。
test('#275：保存中に費目が止められた → 409 category_not_usable・照会は refused（送り直さない）・戻せば同じ原本で受け取る', async () => {
  const s = await world();
  const a = reimb(s, { category_id: 'repair' });
  let open; s.drive.gate = new Promise(res => { open = res; });
  const first = s.ftm(a);
  await new Promise(res => setTimeout(res, 50));
  await s.pg.exec('reset role'); await s.pg.exec(`update invoice_expense_categories set active = false where id = 'repair'`); await s.pg.exec('set role service_role');
  open(); s.drive.gate = null;
  const x = await first;
  assert.deepEqual([x.status, x.body.error], [409, 'category_not_usable'], JSON.stringify(x.body));
  assert.equal(s.drive.uploads, 1, 'the original was saved before the refusal (kept, outside QuickBooks)');
  assert.equal(await s.row(a.request_id), undefined);
  const st = (await s.ftm({ op: 'status', request_ids: [a.request_id] })).body.expenses[0];
  assert.deepEqual([st.state, st.reason, st.retry], ['refused', 'category_not_usable', false], JSON.stringify(st));
  // The same body again: the same answer, nothing new in Drive.
  assert.equal((await s.ftm(a)).body.error, 'category_not_usable');
  assert.equal(s.drive.uploads, 1);
  // Fixed in Funergy＋: the same body is taken with the original already saved.
  await s.pg.exec('reset role'); await s.pg.exec(`update invoice_expense_categories set active = true where id = 'repair'`); await s.pg.exec('set role service_role');
  const y = await s.ftm(a);
  assert.equal(y.status, 200, JSON.stringify(y.body));
  assert.equal(s.drive.uploads, 1, 'the same original');
  assert.equal((await s.ftm({ op: 'status', request_ids: [a.request_id] })).body.expenses[0].state, 'accounting');
});
