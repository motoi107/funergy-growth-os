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

// docs/FTM_EXPENSE_API_JA.md（12/9 に決めた）：refused のあと「FTM で直すなら次の版で」。今の受信側は、受け取った版が無いので
// 版 2 を version_gap、同じ版 1 の直した本文を version_conflict で断る（2026-12-09 の確認で見つけた。直すのは Funergy＋ 側）。
test('7. refused のあと、FTM で内容を直して承認し直した次の版（版 2）を受け取る（約束の形）', { todo: '受信側が version_gap で断る（直す前）' }, async () => {
  const s = await world();
  const a = reimb(s, { category_id: 'repair' });
  let open; s.drive.gate = new Promise(res => { open = res; });
  const first = s.ftm(a);
  await new Promise(res => setTimeout(res, 50));
  await asAdmin(s, `update invoice_expense_categories set active = false where id = 'repair'`);
  open(); s.drive.gate = null;
  assert.equal((await first).body.error, 'category_not_usable');
  const v2 = { ...a, version: 2, category_id: 'supply', approved_at: new Date().toISOString(), files: [file(jpg('fixed-photo'))] };
  const r = keep('refused_then_version2', await s.ftm(v2));
  keep('refused_then_corrected_version1', await s.ftm({ ...a, category_id: 'supply', approved_at: new Date().toISOString() }));
  assert.deepEqual([r.status, r.body.state, r.body.version], [200, 'accounting', 2], JSON.stringify(r.body));
});
