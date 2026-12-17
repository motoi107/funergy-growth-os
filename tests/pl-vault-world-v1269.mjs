// v1269（UI案117）：会計 PL の置き場所の試験の土台。本物の SQL（20270103090000_pl_vault＋直し 20270104090000_pl_vault_fixes）を PGlite に。合成データだけ（金額は架空）。
import fs from 'node:fs';

export const { PGlite } = await import('./runtime/node_modules/@electric-sql/pglite/dist/index.js');
export const MIG = fs.readFileSync(new URL('../supabase/migrations/20270103090000_pl_vault.sql', import.meta.url), 'utf8');
export const FIX = fs.readFileSync(new URL('../supabase/migrations/20270104090000_pl_vault_fixes.sql', import.meta.url), 'utf8');

// fix:false は本番に最初に入れた形（直しの前）。ふつうは直しまで入れる
export async function plWorld({ fix = true } = {}) {
  const pg = new PGlite();
  await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    grant usage on schema public to service_role, anon, authenticated;`);
  await pg.exec(MIG);
  if (fix) await pg.exec(FIX);
  const q = async (sql, params) => (await pg.query(sql, params)).rows;
  // 関数 secure-state と同じに service_role で呼ぶ
  const call = async (sql, params) => { await pg.exec('set role service_role'); try { return (await pg.query(sql, params)).rows[0].r; } finally { await pg.exec('reset role'); } };
  // 直しのあとは書く関数の名前が pl_put2・pl_confirm2・pl_plan_put2（前の名前は断る）
  const P = fix ? '2' : '';
  const put = (rows, file = 'PL.xlsx', sha = '', by = ['E2', 'Gabe GM', 'gm']) =>
    call(`select public.pl_put${P}($1::jsonb, $2, $3, $4, $5, $6) r`, [JSON.stringify(rows), file, sha, ...by]);
  const confirm = (items, reason = '', by = ['E1', 'Cora CEO', 'ceo']) => call(`select public.pl_confirm${P}($1::jsonb, $2, $3, $4, $5) r`, [JSON.stringify(items), reason, ...by]);
  // base（直しのあと）：画面が読んだ計画の版。省くと今の版（版の照合を試すときは数を渡す）
  const planPut = async (year, data, file = 'plan.xlsx', sha = '', by = ['E2', 'Gabe GM', 'gm'], base) => {
    if (!fix) return call('select public.pl_plan_put($1, $2::jsonb, $3, $4, $5, $6, $7) r', [year, JSON.stringify(data), file, sha, ...by]);
    const b = base !== undefined ? base : ((await q('select ver from public.pl_plans where year = $1', [year]))[0] || { ver: 0 }).ver;
    return call('select public.pl_plan_put2($1, $2::jsonb, $3, $4, $5, $6, $7, $8) r', [year, JSON.stringify(data), b, file, sha, ...by]);
  };
  const year = y => call('select public.pl_year($1) r', [y]);
  return { pg, q, call, put, confirm, planPut, year };
}
// 合成の 1 店 × 月（セント）
export const rec = (sales, ni = 1000, extra = {}) => ({ c: { sales, cogs: Math.round(sales * 0.3), gp: sales - Math.round(sales * 0.3), payroll: Math.round(sales * 0.3), opex: 1000, netop: 2000, netinc: ni }, v: { sales: Math.round(sales) }, ln: [['inc', '40100', 'Sales - Food', '', sales, 8, 0]], ...extra });
