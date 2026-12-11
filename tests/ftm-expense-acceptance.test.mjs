// FTM → Funergy＋ の経費の受け取り：本番を始める前の確認（Moto さん 2026-12-09 18:05 HST の依頼・FTM 側の手順書の 4）。
// 最新の main の実際の ftm-expense（handler.mjs）と本物の SQL（PGlite）・作り物の Drive で、手順書の確認項目を 1 つずつ通す。
// 合成データだけ。本番にはつながない。通常レシートの「再送で原本 1 つ」「held」は tests/invoice-ftm-receipts.test.mjs・
// tests/invoice-ftm-transactions.test.mjs（5b・5c）が同じ関数で確かめている（ここでは重ねない）。
//
// FTM_EXAMPLES_OUT=<path> を付けると、各場面の答え（HTTP と本文）を JSON で書き出す（Codex に渡す「期待する応答例」）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHandler as ftmHandler } from '../supabase/functions/ftm-expense/handler.mjs';
import { world, reimb, gas, file, jpg, FTM_KEY } from './ftm-reimburse-world.mjs';

const EXAMPLES = {};
const keep = (name, r) => { EXAMPLES[name] = { status: r.status, body: r.body }; return r; };
test.after(() => { if (process.env.FTM_EXAMPLES_OUT) fs.writeFileSync(process.env.FTM_EXAMPLES_OUT, JSON.stringify(EXAMPLES, null, 2) + '\n'); });

// The same handler world() uses, called with headers of our own (no key, another key, an Origin).
function raw(s) {
  const h = ftmHandler({ env: k => ({ SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'service' })[k], db: s.db, drive: s.drive, now: () => Date.now() });
  return async (body, headers) => {
    const r = await h(new Request('https://fn.test/ftm-expense', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }));
    return { status: r.status, body: await r.json() };
  };
}
const asAdmin = async (s, sql) => { await s.pg.exec('reset role'); await s.pg.exec(sql); await s.pg.exec('set role service_role'); };

test('1. 鍵：無い・違う → 401、共通受付 OFF → config・status も 401、Origin 付き → 403（正しい鍵でも）。断ったときは何も残さない', async () => {
  const s = await world();
  const call = raw(s);
  const good = { authorization: 'Bearer ' + FTM_KEY };
  assert.deepEqual([(await call({ op: 'config' }, {})).status], [401]);
  keep('no_key', await call({ op: 'config' }, {}));
  keep('wrong_key', await call({ op: 'config' }, { authorization: 'Bearer ' + 'x'.repeat(40) }));
  assert.equal(EXAMPLES.wrong_key.status, 401);
  keep('origin', await call({ op: 'config' }, { ...good, origin: 'https://ftm.example' }));
  assert.deepEqual([EXAMPLES.origin.status, EXAMPLES.origin.body.error], [403, 'origin']);
  const body = reimb(s);
  const viaBrowser = await call(body, { ...good, origin: 'https://ftm.example' });
  assert.equal(viaBrowser.status, 403);
  assert.equal(await s.row(body.request_id), undefined);
  assert.equal(s.drive.uploads, 0);
  // 正しい鍵：config が読める（受付・単価・用途・その人が出せる種類）
  const cfg = keep('config_ok', await call({ op: 'config', emp_id: 'E8' }, good));
  assert.equal(cfg.status, 200, JSON.stringify(cfg.body));
  assert.equal(cfg.body.expense.enabled, true);
  // 共通受付を OFF に：config と status も 401（鍵が合っていても）
  await asAdmin(s, `update invoice_settings set value = value || '{"enabled":false}' where key = 'ftm'`);
  keep('common_off_config', await call({ op: 'config' }, good));
  assert.equal(EXAMPLES.common_off_config.status, 401);
  assert.equal((await call({ op: 'status', request_ids: ['RQ-1'] }, good)).status, 401);
  assert.equal((await call(reimb(s), good)).status, 401);
  assert.equal(s.drive.uploads, 0);
});

test('2. 立替：差戻し → FTM で直して承認 → 同じ申請 ID の版 2。版飛ばしは 409 version_gap', async () => {
  const s = await world();
  const v1 = reimb(s, { amount_cents: 4500 });
  const a1 = keep('reimburse_accepted', await s.ftm(v1));
  assert.deepEqual([a1.status, a1.body.state, a1.body.version], [200, 'accounting', 1]);
  keep('gap_first', await s.ftm(reimb(s, { version: 2 })));
  assert.deepEqual([EXAMPLES.gap_first.status, EXAMPLES.gap_first.body.error], [409, 'version_gap']);
  const r = await s.row(v1.request_id);
  assert.equal((await s.act('E3', await s.fresh(r), 'return', { note: '金額がレシートと違う' })).status, 200);
  keep('returned_status', await s.ftm({ op: 'status', request_ids: [v1.request_id] }));
  assert.deepEqual([EXAMPLES.returned_status.body.expenses[0].state, EXAMPLES.returned_status.body.expenses[0].version], ['returned', 1]);
  keep('gap_after_return', await s.ftm({ ...v1, version: 3, amount_cents: 4000 }));
  assert.deepEqual([EXAMPLES.gap_after_return.status, EXAMPLES.gap_after_return.body.error], [409, 'version_gap']);
  const v2 = { ...v1, version: 2, amount_cents: 4000, approved_at: new Date().toISOString() };
  const a2 = keep('version2_accepted', await s.ftm(v2));
  assert.deepEqual([a2.status, a2.body.state, a2.body.version, a2.body.amount_cents], [200, 'accounting', 2, 4000]);
  const r2 = await s.row(v1.request_id);
  assert.deepEqual([r2.id, r2.version], [r.id, 2], '同じ Funergy＋ の申請の版 2');
  keep('replay', await s.ftm(v2));
  assert.equal(EXAMPLES.replay.body.replay, true);
});

test('3. 承認者が Funergy＋ の承認ルールに合わない → 409 approver_not_allowed（何も残さない）', async () => {
  const s = await world();
  const b = reimb(s, { approver_emp_id: 'E6' });   // 店長：今のルール（GM・CEO・経理マネージャー・事務Crew のどれか 1 人）に入らない
  const r = keep('approver_not_allowed', await s.ftm(b));
  assert.deepEqual([r.status, r.body.error], [409, 'approver_not_allowed']);
  assert.equal(await s.row(b.request_id), undefined);
  assert.equal(s.drive.uploads, 0);
});

test('4. ガソリン代の往復：片道 1.05 マイル・往復 → 2.1 マイル（小数 1 桁）× 単価 → セントに四捨五入。違う金額は amount_differs', async () => {
  const s = await world();
  const rate = (await s.ftm({ op: 'config', emp_id: 'E8' })).body.expense.mileage_rate;
  const cents = Math.round(Math.round(1.05 * 2 * 10) / 10 * Number(rate) * 100);
  const wrong = keep('amount_differs', await s.ftm(gas(s, { one_way_miles: 1.05, round_trip: true, amount_cents: cents + 1 })));
  assert.deepEqual([wrong.status, wrong.body.error], [409, 'amount_differs']);
  const ok = keep('gas_round_trip', await s.ftm(gas(s, { one_way_miles: 1.05, round_trip: true, amount_cents: cents })));
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.amount_cents, cents);
  const oneWay = Math.round(Math.round(1.05 * 10) / 10 * Number(rate) * 100);
  const ow = await s.ftm(gas(s, { one_way_miles: 1.05, round_trip: false, amount_cents: oneWay }));
  assert.deepEqual([ow.status, ow.body.amount_cents], [200, oneWay]);
  assert.equal(s.drive.uploads, 0, 'ガソリン代は領収書なし（Drive に置かない）');
});

test('5. 取り下げ：経理が確認する前だけ', async () => {
  const s = await world();
  const a = reimb(s);
  assert.equal((await s.ftm(a)).status, 200);
  const w = keep('withdrawn', await s.ftm({ op: 'expense_withdraw', request_id: a.request_id, version: 1, reason: '二重に出した' }));
  assert.deepEqual([w.status, w.body.state], [200, 'withdrawn']);
  keep('closed', await s.ftm({ ...a, version: 2 }));
  assert.equal(EXAMPLES.closed.body.error, 'closed');
});

test('6. 保存中のルール変更：答えは 409、照会は refused・reason・retry:false（自動で送り直さない）。同じ本文の手動再送は、Funergy＋ で直れば同じ原本で受け取る', async () => {
  const s = await world();
  const a = reimb(s, { category_id: 'repair' });
  let open; s.drive.gate = new Promise(res => { open = res; });
  const first = s.ftm(a);
  await new Promise(res => setTimeout(res, 50));
  await asAdmin(s, `update invoice_expense_categories set active = false where id = 'repair'`);
  open(); s.drive.gate = null;
  const x = keep('refused_answer', await first);
  assert.deepEqual([x.status, x.body.error], [409, 'category_not_usable']);
  const st = keep('refused_status', await s.ftm({ op: 'status', request_ids: [a.request_id] }));
  assert.deepEqual([st.body.expenses[0].state, st.body.expenses[0].reason, st.body.expenses[0].retry], ['refused', 'category_not_usable', false]);
  // 直る前の同じ本文：同じ 409（Drive は増えない）
  assert.equal((await s.ftm(a)).body.error, 'category_not_usable');
  assert.equal(s.drive.uploads, 1);
  // Funergy＋ で直したあと、人が同じ本文を送り直す：受け取る（保存した原本を使う）
  await asAdmin(s, `update invoice_expense_categories set active = true where id = 'repair'`);
  const y = keep('refused_manual_resend', await s.ftm(a));
  assert.deepEqual([y.status, y.body.state, y.body.version], [200, 'accounting', 1]);
  assert.equal(s.drive.uploads, 1, '同じ原本');
});

// docs/FTM_EXPENSE_API_JA.md（12/9 に決めた）：refused のあと「FTM で直すなら次の版で」。2026-12-09 の確認で、受信側が版 2 を
// version_gap で断ることが分かり、直した（断った版の次の版を受け取る。断った版を直した本文で送り直すのは version_conflict のまま）。
test('7. refused のあと、FTM で内容を直して承認し直した次の版（版 2）を受け取る（約束の形）', async () => {
  const s = await world();
  const a = reimb(s, { category_id: 'repair' });
  let open; s.drive.gate = new Promise(res => { open = res; });
  const first = s.ftm(a);
  await new Promise(res => setTimeout(res, 50));
  await asAdmin(s, `update invoice_expense_categories set active = false where id = 'repair'`);
  open(); s.drive.gate = null;
  assert.equal((await first).body.error, 'category_not_usable');
  const v2 = { ...a, version: 2, category_id: 'supply', approved_at: new Date().toISOString(), files: [file(jpg('fixed-photo'))] };
  // 断った版 1 を直した本文で送るのは version_conflict（版を上げる）。版 3 は version_gap
  const c1 = keep('refused_then_corrected_version1', await s.ftm({ ...a, category_id: 'supply', approved_at: new Date().toISOString() }));
  assert.deepEqual([c1.status, c1.body.error], [409, 'version_conflict']);
  assert.equal((await s.ftm({ ...v2, version: 3 })).body.error, 'version_gap');
  const r = keep('refused_then_version2', await s.ftm(v2));
  assert.deepEqual([r.status, r.body.state, r.body.version], [200, 'accounting', 2], JSON.stringify(r.body));
  const row = await s.row(a.request_id);
  assert.deepEqual([row.version, row.payload.purpose !== undefined], [1, true], 'Funergy＋ の申請は 1 つ（その申請の初めの版）');
  // 版 2 の送り直しは同じ答え・版 1（断った版）の同じ本文はもう古い
  assert.equal((await s.ftm(v2)).body.replay, true);
  assert.equal((await s.ftm(a)).body.error, 'stale_version');
  const st = (await s.ftm({ op: 'status', request_ids: [a.request_id] })).body.expenses[0];
  assert.deepEqual([st.state, st.version], ['accounting', 2]);
});

// #278 のルーティンのレビュー（2026-12-10T06:08Z・a431782a・P2）：断られた版の次の版を受け取るようにしたので、まだ受け取っていない申請で
// 古い版が新しい版より後に受け取られる道ができた（版 1 → 断る・版 2 → 断る・版 1 の同じ本文 → 200・版 2 → in_review）。今の版より古い版は
// 受け取っていなければ stale_version（FTM は今の版を送り直す）。
test('7b. 断られた版が 2 つ続いたあと、古い版 1 の送り直しは stale_version・今の版 2 を受け取る（版が戻らない）', async () => {
  const s = await world();
  const v1 = reimb(s, { category_id: 'repair' });
  const refuse = async body => {
    let open; s.drive.gate = new Promise(res => { open = res; });
    const p = s.ftm(body);
    await new Promise(res => setTimeout(res, 50));
    await asAdmin(s, `update invoice_expense_categories set active = false where id = 'repair'`);
    open(); s.drive.gate = null;
    return p;
  };
  assert.equal((await refuse(v1)).body.error, 'category_not_usable');
  await asAdmin(s, `update invoice_expense_categories set active = true where id = 'repair'`);
  const v2 = { ...v1, version: 2, approved_at: new Date().toISOString(), files: [file(jpg('v2-photo'))] };
  assert.equal((await refuse(v2)).body.error, 'category_not_usable');
  await asAdmin(s, `update invoice_expense_categories set active = true where id = 'repair'`);
  const old = keep('refused_twice_old_version1', await s.ftm(v1));
  assert.deepEqual([old.status, old.body.error], [409, 'stale_version'], JSON.stringify(old.body));
  assert.equal(await s.row(v1.request_id), undefined, '古い版では何も受け取らない');
  const now2 = await s.ftm(v2);
  assert.deepEqual([now2.status, now2.body.state, now2.body.version], [200, 'accounting', 2], JSON.stringify(now2.body));
  assert.equal((await s.ftm(v1)).body.error, 'stale_version');
  // 差戻しのあと：受け取った版 2 より古い版 1 は今までどおり stale_version、受け取った版 2 の送り直しは同じ答え
  assert.equal((await s.ftm(v2)).body.replay, true);
});

// Codex の再レビュー（2026-12-10T17:16Z・fa877107・P1-1）：版 1 を断る → 直した版 2 の初回が Drive の一時障害（503）→ 照会は saving・版 2・retry:true
// なのに、同じ本文の版 2 の送り直しが version_gap になっていた（保存中の同じ版の続きより先に、受け取った版・断った版で版飛ばしを見ていた）。
// 保存中の同じ版・同じ本文は続きから（申請は 1 つ・原本は 1 つ）。本文が違えば version_conflict、ほかの試しが動いていれば busy のまま。
test('7d. 断られた版の次の版の初回が一時障害 → 同じ版の送り直しで最後まで受け取る（申請 1 つ・原本 1 つ）', async () => {
  const s = await world();
  const v1 = reimb(s, { category_id: 'repair' });
  let open; s.drive.gate = new Promise(res => { open = res; });
  const first = s.ftm(v1);
  await new Promise(res => setTimeout(res, 50));
  await asAdmin(s, `update invoice_expense_categories set active = false where id = 'repair'`);
  open(); s.drive.gate = null;
  assert.equal((await first).body.error, 'category_not_usable');
  const v2 = { ...v1, version: 2, category_id: 'supply', approved_at: new Date().toISOString(), files: [file(jpg('v2-fixed'))] };
  s.drive.failUpload = 1;
  const down = keep('next_version_drive_down', await s.ftm(v2));
  assert.deepEqual([down.status, down.body.error], [503, 'drive_unavailable'], JSON.stringify(down.body));
  const st = (await s.ftm({ op: 'status', request_ids: [v1.request_id] })).body.expenses[0];
  assert.deepEqual([st.state, st.version, st.retry], ['saving', 2, true], JSON.stringify(st));
  assert.equal((await s.ftm({ ...v2, purpose: '別の本文' })).body.error, 'version_conflict', '同じ版で本文が違う');
  const again = keep('next_version_resumed', await s.ftm(v2));
  assert.deepEqual([again.status, again.body.state, again.body.version], [200, 'accounting', 2], JSON.stringify(again.body));
  assert.equal((await s.q(`select count(*)::int n from wr_requests where payload->'ftm'->>'request_id' = $1`, [v1.request_id]))[0].n, 1, '申請は 1 つ');
  assert.equal(s.drive.files().length, 2, '原本は版 1 の 1 つと版 2 の 1 つ（版 2 は 1 回だけ）');
  assert.equal((await s.ftm(v1)).body.error, 'stale_version');
  assert.equal((await s.ftm({ ...v2, version: 3 })).body.error, 'in_review', '受け取ったあとの次の版は今までどおり');
});

// Moto さん 2026-12-10 07:14 HST の 4「GM 本人の立替・ガソリン代は GM に（本人が承認）」：Funergy＋ のルールは self: gm（今の本番と同じ形）なので、
// GM 本人の申請を GM 本人が承認した版は受け取る。GM 以外の本人の承認は今までどおり approver_not_allowed。
test('7c. GM 本人の立替・ガソリン代を GM 本人が承認 → 受け取る（self: gm）。GM 以外の本人の承認は断る', async () => {
  const s = await world();
  const own = keep('gm_self_approved', await s.ftm(reimb(s, { emp_id: 'E2', approver_emp_id: 'E2' })));
  assert.deepEqual([own.status, own.body.state], [200, 'accounting'], JSON.stringify(own.body));
  const g = await s.ftm(gas(s, { emp_id: 'E2', approver_emp_id: 'E2' }));
  assert.deepEqual([g.status, g.body.state], [200, 'accounting'], JSON.stringify(g.body));
  const crew = await s.ftm(reimb(s, { emp_id: 'E8', approver_emp_id: 'E8' }));
  assert.deepEqual([crew.status, crew.body.error], [409, 'approver_not_allowed']);
});

test('8. 差戻しのあとの版が保存中に断られた：申請は差し戻されたまま、照会に refused_version・reason・retry:false。直した次の版を受け取る', async () => {
  const s = await world();
  const v1 = reimb(s, { category_id: 'food' });
  assert.equal((await s.ftm(v1)).status, 200);
  const r = await s.row(v1.request_id);
  assert.equal((await s.act('E3', await s.fresh(r), 'return', { note: '費目の誤り' })).status, 200);
  const v2 = { ...v1, version: 2, category_id: 'repair', approved_at: new Date().toISOString(), files: [file(jpg('v2-photo'))] };
  let open; s.drive.gate = new Promise(res => { open = res; });
  const first = s.ftm(v2);
  await new Promise(res => setTimeout(res, 50));
  await asAdmin(s, `update invoice_expense_categories set active = false where id = 'repair'`);
  open(); s.drive.gate = null;
  assert.equal((await first).body.error, 'category_not_usable');
  const st = keep('returned_then_refused_status', await s.ftm({ op: 'status', request_ids: [v1.request_id] }));
  const e = st.body.expenses[0];
  assert.deepEqual([e.state, e.version, e.refused_version, e.reason, e.retry, e.saving_version], ['returned', 1, 2, 'category_not_usable', false, undefined], JSON.stringify(e));
  const v3 = { ...v2, version: 3, category_id: 'supply', approved_at: new Date().toISOString() };
  const a3 = await s.ftm(v3);
  assert.deepEqual([a3.status, a3.body.state, a3.body.version], [200, 'accounting', 3], JSON.stringify(a3.body));
  assert.equal((await s.row(v1.request_id)).id, r.id, '同じ Funergy＋ の申請');
});

test('9. 立替の原本は上げる前に Drive の ID を決める：答えが届かなかった・リースが切れて重なった・フォルダを動かした、どれも原本は 1 つ', async (t) => {
  await t.test('上げたが答えが届かない → 次の試しは ID で見つけて使う（2 つ目を上げない）', async () => {
    const s = await world();
    const a = reimb(s);
    s.drive.loseAnswer = 1;
    const x = await s.ftm(a);
    assert.equal(x.status, 200, JSON.stringify(x.body));
    assert.deepEqual([s.drive.files().length, s.drive.uploads], [1, 1]);
    assert.equal((await s.row(a.request_id)).payload.receipt.drive_file_id, s.drive.files()[0].id);
  });
  await t.test('Drive に置いたあと記録の前に止まり、人がフォルダを動かした → 送り直しは ID で見つける', async () => {
    const s = await world();
    const a = reimb(s);
    s.failOnce('wr_ftm_done');
    const x = await s.ftm(a);
    assert.notEqual(x.status, 200);
    const f = s.drive.files()[0];
    s.drive.folder('ELSEWHERE', 'Moved by a person', 'ROOT');
    s.drive.items.get(f.id).parents = ['ELSEWHERE'];
    const y = await s.ftm(a);
    assert.equal(y.status, 200, JSON.stringify(y.body));
    assert.deepEqual([s.drive.files().length, s.drive.uploads], [1, 1]);
  });
  await t.test('リースが切れても上げている途中の試しと、次の試しが重なる → 同じ ID なので原本は 1 つ', async () => {
    const s = await world();
    const a = reimb(s);
    let open; s.drive.gate = new Promise(res => { open = res; });
    const first = s.ftm(a);
    await new Promise(res => setTimeout(res, 50));
    await asAdmin(s, `update wr_ftm set lease_until = now() - interval '1 minute'`);
    const second = s.ftm(a);
    await new Promise(res => setTimeout(res, 50));
    open(); s.drive.gate = null;
    const [x, y] = await Promise.all([first, second]);
    assert.ok([x.status, y.status].includes(200), JSON.stringify([x.body, y.body]));
    assert.equal(s.drive.files().length, 1, 'one original');
    const z = await s.ftm(a);
    assert.equal(z.status, 200, JSON.stringify(z.body));
    assert.equal(s.drive.files().length, 1);
  });
});
