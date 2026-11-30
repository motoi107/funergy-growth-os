// v1243（UI案102 の 4 A）：承認のルートの S の等級の役割（so3+ など）。本物の SQL（PGlite）と本物の work-requests の handler・合成データだけ。
import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, M, STAGE, G } from './approval-rules-world.mjs';

const S = M('20261221090000_ar_s_grade_roles');
// csq4 の表は Career Score の SQL のうち、この試験に要る形だけ（期間と評価表）
const CSQ4 = `create table if not exists public.csq4_periods (period text primary key, starts date not null, ends date not null, version text not null);
  create table if not exists public.csq4_assign (emp_id text not null, period text not null references public.csq4_periods(period), system text not null, grade text, type text,
    ver integer not null default 1, updated_at timestamptz not null default now(), by_emp text, by_name text, by_role text, primary key (emp_id, period));
  grant select on public.csq4_periods to service_role; grant select, insert, update on public.csq4_assign to service_role;   -- 20261214090000 と同じ権限
  insert into public.csq4_periods values ('2026-Q4', '2026-10-01', '2027-01-01', 'CAREER_2026_Q4_V1') on conflict do nothing;`;

async function world({ csq4 = true } = {}) {
  const s = await setup();
  await s.pg.exec('reset role');
  if (csq4) await s.pg.exec(CSQ4);
  await s.pg.exec(S);
  await s.pg.exec('set role service_role');
  await s.activate(); await s.live();
  return s;
}
const asg = (s, emp, system, grade) => s.q(`insert into csq4_assign(emp_id, period, system, grade) values ($1, '2026-Q4', $2, $3)
  on conflict (emp_id, period) do update set system = excluded.system, grade = excluded.grade, ver = csq4_assign.ver + 1`, [emp, system, grade]);
const holders = async (s, role) => (await s.q(`select public.ar_holders($1, 'all', null, null) as h`, [role]))[0].h;

test('v1243 S roles: S3 holds so3 and so1+〜so3+; "以上" and "だけ"; S Chef is separate; retired people drop out', async () => {
  const s = await world();
  await asg(s, 'E4', 'S_OFFICE', 'S3');   // 事務Crew
  await asg(s, 'E12', 'S_OFFICE', 'S5');  // 経理リーダー
  await asg(s, 'E11', 'S_CHEF', 'S4');    // Head Chef
  await asg(s, 'E8', 'G', 'G1');          // G は S の役割にならない
  assert.deepEqual((await holders(s, 'so3+')).sort(), ['E12', 'E4']);
  assert.deepEqual(await holders(s, 'so3'), ['E4']);
  assert.deepEqual(await holders(s, 'so4+'), ['E12']);
  assert.deepEqual(await holders(s, 'so6+'), []);
  assert.deepEqual(await holders(s, 'sc4+'), ['E11']);
  assert.deepEqual(await holders(s, 'sc5+'), []);
  const lbl = async r => (await s.q('select public.ar_role_label($1) as l', [r]))[0].l;
  assert.equal(await lbl('so3+'), 'S Office S3 以上');
  assert.equal(await lbl('sc2'), 'S Chef S2 だけ');
  assert.equal(await lbl('acct_lead'), '経理リーダー', 'the old labels stay');
  await asg(s, 'E4', 'S_OFFICE', 'S6');   // 評価表を変えると作り直す（トリガー）
  assert.deepEqual((await holders(s, 'so5+')).sort(), ['E12', 'E4'], 'E4 moved to S6');
  await s.retire('E12');
  assert.deepEqual(await holders(s, 'so5+'), ['E4'], 'a retired person is not a holder');
});

test('v1243 S roles in a rule: save, route, approve; bad S names are refused; the role list shows exact roles only', async () => {
  const s = await world();
  await asg(s, 'E4', 'S_OFFICE', 'S3');
  const def = { default: { stages: [STAGE({ t: 'role', role: 'so3+', scope: 'all' })] } };
  await s.setRule('reimburse', def);
  const r = await s.subOk('E6', 'reimburse', 'S1');
  assert.deepEqual(r.route.stages[0].slots[0].names, ['Oli Office'], 'the S Office S3 person is the approver');
  assert.equal((await s.approve('E2', r)).status, 403, 'the GM is not in this slot');
  const a = await s.approve('E4', r); assert.equal(a.status, 200, JSON.stringify(a.body)); assert.equal(a.body.status, 'approved');
  for (const bad of ['so7+', 'so0', 'sx3', 'so3++', 'S3']) {
    const v = await s.saveRule('mileage', { default: { stages: [STAGE({ t: 'role', role: bad, scope: 'all' })] } });
    const t = await s.call('E2', { action: 'ar_rule_activate', kind: 'mileage', expect_ver: v.body.draft ? v.body.draft.ver : 0, expect_rev: v.body.draft ? v.body.draft.rev : 0, note: 'x' });
    assert.notEqual(t.status, 200, bad + ' must not become a live rule');
  }
  const L = await s.ok('E2', { action: 'ar_role_list' });
  const people = L.people || [];
  const oli = people.find(p => p.emp === 'E4');
  assert.ok(oli, 'E4 is listed');
  assert.deepEqual(oli.roles.map(x => x.role).sort(), ['office_crew', 'so3']);
});

test('v1243 without the Career Score tables (SQL order) nothing breaks: no S holders, the old roles work', async () => {
  const s = await world({ csq4: false });
  assert.deepEqual(await holders(s, 'so1+'), []);
  assert.deepEqual(await holders(s, 'gm'), ['E2']);
  await s.setRule('reimburse', { default: { stages: [STAGE(G)] } });
  const r = await s.subOk('E6', 'reimburse', 'S1');
  assert.equal((await s.approve('E2', r)).body.status, 'approved');
});

test('v1243 when the server key cannot read the Career Score sheet, approvals keep working without S roles', async () => {
  const s = await world();
  await asg(s, 'E4', 'S_OFFICE', 'S3');
  await s.pg.exec('reset role'); await s.pg.exec('revoke select on public.csq4_assign from service_role'); await s.pg.exec('set role service_role');
  assert.deepEqual((await s.pg.query(`select public.ar_holders('so1+', 'all', null, null) as h`)).rows[0].h, [], 'as the server key: no S holders');
  await s.setRule('reimburse', { default: { stages: [STAGE(G)] } });
  const r = await s.subOk('E6', 'reimburse', 'S1');
  assert.equal((await s.approve('E2', r)).body.status, 'approved');
});
