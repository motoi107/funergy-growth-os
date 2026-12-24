// v1278（承認の一覧の整理・FTM の確認なし・予算の反映をサーバーで）の試験の世界：本物の SQL（PGlite）と本物の関数 work-requests・ftm-expense。合成データだけ。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { world as ftmWorld, before3, MIG as STAGE3, M, NAME, reimb, gas } from './ftm-reimburse-world.mjs';
export { M, NAME, reimb, gas };
export const read = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
export const SQL = process.env.APPR_MUT_FILE ? fs.readFileSync(process.env.APPR_MUT_FILE, 'utf8') : M('20270110090000_wr_approval_cleanup');
export const STORES = ['F01', 'F02', 'F04-P'];
const between = (s, a, b) => { const i = s.indexOf(a), j = s.indexOf(b, i); assert.ok(i >= 0 && j > i, a); return s.slice(i, j + b.length); };

// 予算の保存の守りと、FTM の受け箱（本番と同じ形）
export async function guards(pg) {
  await pg.exec(read('tests/fixtures/financial-web-guard.sql'));
  await pg.exec(`create schema ftm_benefits_private; create table ftm_benefits_private.inbox(ticket text primary key, rev bigint, employee text, kind text, state text, changed_ms bigint);
      grant usage on schema ftm_benefits_private to service_role; grant select, insert, update on ftm_benefits_private.inbox to service_role;`);
  await pg.exec(between(read('deploy/ftm-benefits/work-center.sql').replace(/create function public\.wr_ftm_notices\(/, 'create or replace function public.wr_ftm_notices('), 'create or replace function public.wr_ftm_notices(', '$$;'));
}
// ブラウザの試験：申請の SQL（承認ルールまで）のあとに、段階 3・守り・この版の SQL を入れる
export async function prepareE2e(pg) { await before3(pg); await pg.exec(STAGE3); await guards(pg); await pg.exec(SQL); }
export async function world({ mig = true } = {}) {
  const s = await ftmWorld({});
  await s.pg.exec('reset role');
  await guards(s.pg);
  for (const st of STORES) await s.pg.query('insert into stores values ($1,$1,null,true)', [st]);
  for (const [id, nm, st] of [['E21', 'Fay First', 'F01'], ['E22', 'Fin Second', 'F02'], ['E24', 'Flo Fourth', 'F04-P']]) {
    await s.pg.query(`insert into employees values($1,$2,'sl','Store Manager',$3,'[]','在籍',$4)`, [id, nm, st, JSON.stringify({ name: nm, status: '在籍' })]); NAME[id] = nm;
  }
  if (mig) { await s.pg.exec(SQL); await s.pg.exec(SQL); }   // 2 回流しても同じ
  await s.pg.exec('set role service_role');
  const gm = { emp_id: 'E2', name: NAME.E2 }, d = await s.db.rpc('wr_people_diff', gm); await s.db.rpc('wr_people_sync', { ...gm, digest: d.digest });
  const state = async k => (await s.q('select value, updated_at from app_state where key = $1', [k]))[0];
  // 予算の行を直接置く（試験の準備。保存の守りは止めて書く）
  const putBudget = async (store, rec, at) => { await s.pg.exec('reset role'); await s.pg.exec('alter table app_state disable trigger financial_web_guard_write');
    await s.pg.query(`insert into app_state(key, value, updated_at) values ($1,$2::jsonb,coalesce($3::timestamptz, clock_timestamp())) on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at`, ['spl_budgets_v2_' + store, JSON.stringify([rec]), at || null]);
    await s.pg.exec('alter table app_state enable trigger financial_web_guard_write'); await s.pg.exec('set role service_role'); };
  const budget = async store => (await state('spl_budgets_v2_' + store)).value[0];
  const list = (who, scope = 'todo', st = 'open') => s.ok(who, { action: 'list', scope, state: st, limit: 500, ftm: true });
  const ledger = async () => (await s.q('select count(*)::int n from financial_web_private.ledger'))[0].n;
  return { ...s, state, putBudget, budget, list, ledger };
}
// アプリの予算の計算（index.html の本物の関数）を取り出す
export function appBudget(rec, da, ym) {
  const src = read('index.html'), pick = name => { const i = src.search(new RegExp('\\nfunction ' + name + '\\s*\\(')); assert.ok(i >= 0, name); let d = 0, j = src.indexOf('{', i); for (; ; j++) { if (src[j] === '{') d++; else if (src[j] === '}' && --d === 0) break; } return src.slice(i, j + 1); };
  const names = ['usesDowMode', 'emptyDow', 'getDow', 'segSales', 'segmentsTotal', 'hasSegments', 'getSegments', 'emptySegments', 'budgetAuthorLabel', 'bizDayFactor', 'dayBudgetFromBases', 'dayBudgetFor', '_bq27BudgetView', 'bq27IsSub', 'getBudgetForMonth', 'monthSalesBudget'];
  const ctx = { STORES: [], BUDGET_MONTHLY: {}, getBudgets: () => [JSON.parse(JSON.stringify(rec))], getDailyActuals: () => da || {}, _monthSalesBudgetByPlan: () => 0, _ymDaysCount: () => 30,
    bq27On: y => y >= '2027-01', BQ27_SUB_ST: ['GM承認待ち', '承認済み', '差し戻し', '再提出済み'], console };
  ctx.daysOfYm = y => { const [a, b] = y.split('-').map(Number), n = new Date(Date.UTC(a, b, 0)).getUTCDate(); return Array.from({ length: n }, (_, i) => { const dt = y + '-' + String(i + 1).padStart(2, '0'); return { date: dt, dow: ['日', '月', '火', '水', '木', '金', '土'][new Date(dt + 'T00:00:00').getDay()] }; }); };
  vm.createContext(ctx);
  vm.runInContext("const DOW = ['月','火','水','木','金','土','日'];\n" + names.map(pick).join('\n') + `
    ;globalThis.days = function(store, ym){ var b = getBudgetForMonth(store, ym), ov = getDailyActuals(store) || {}, o = {}; if (!b || !budgetAuthorLabel(b)) return null;
      daysOfYm(ym).forEach(function(d){ var x = (ov[d.date] || {}).budget, v = Math.round((Number(x != null ? x : dayBudgetFor(b, d.date)) || 0) * 100); o[d.date] = v > 0 ? Math.min(v, 1e10) : 0; }); return o; };
    globalThis.total = function(store, ym){ var t = Math.round((Number(monthSalesBudget(store, ym)) || 0) * 100); return t > 0 ? t : 0; };`, ctx);
  return { days: JSON.parse(JSON.stringify(ctx.days(rec.storeId, ym))), total: ctx.total(rec.storeId, ym) };
}
export const dow = (g = 30, s = 28.35) => ({ lunch: Array.from({ length: 7 }, (_, i) => ({ guests: g + i, spend: s })), dinner: Array.from({ length: 7 }, (_, i) => ({ guests: g + 2 * i, spend: s + 1.1 })), takeout: Array.from({ length: 7 }, () => ({ guests: 0, orders: 3, spend: 21.5 })) });
export function rec(store, months, over = {}) {   // months: { ym: 状態 }
  const o = { storeId: store, period: '2026.12', submittedBy: 'Fay First', submittedAt: '2026/12/01 09:00', _ts: 1000, months: {} };
  for (const [ym, st] of Object.entries(months)) o.months[ym] = { dow: dow(20 + Number(ym.slice(5))), days: null, status: st, submittedBy: 'Fay First', submittedAt: '2026/12/01 09:00', _ts: 1000, ...(ym >= '2027-01' ? { sub: { ts: 1, at: 'x', by: 'Fay First', q: '2027Q1' } } : {}) };
  return Object.assign(o, over);
}
