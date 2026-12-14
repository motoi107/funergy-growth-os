// v1267（UI案116 の段階①）：アプリの使われ方の記録の試験の土台。本物の SQL（20270102090000_usage_beat）を PGlite に。合成データだけ（名前は架空）。
import fs from 'node:fs';

export const { PGlite } = await import(process.env.BOT_PGLITE_MODULE || './runtime/node_modules/@electric-sql/pglite/dist/index.js');
export const MIG = fs.readFileSync(new URL('../supabase/migrations/20270102090000_usage_beat.sql', import.meta.url), 'utf8');
const WR = fs.readFileSync(new URL('../supabase/migrations/20261104090000_work_requests.sql', import.meta.url), 'utf8');
// 申請の SQL から、区分を決める 2 つの関数だけを写す（本番と同じ中身）
const pick = name => { const m = WR.match(new RegExp('create or replace function public\\.' + name + '\\([\\s\\S]*?\\n\\$\\$;')); if (!m) throw new Error('no ' + name); return m[0]; };
export const PEOPLE = [   // [id, 名前, 役割, 肩書き, 店, manager_auth]
  ['E1', 'Cora CEO', 'ceo', 'CEO', 'OFFICE', 'ceo'], ['E2', 'Gabe GM', 'gm', 'General Manager', 'OFFICE', 'gm'],
  ['E3', 'Ann Acct', 'office', 'Office Manager', 'OFFICE', 'office'], ['E5', 'Ami Area', 'am', 'Area Manager', 'S1', null],
  ['E6', 'Sam Store', 'sl', 'Store Manager', 'S1', null], ['E7', 'Lee Leader', 'sl', 'Server Leader', 'S1', null],
  ['E8', 'Cam Crew', 'crew', 'Crew', 'S1', null], ['E9', 'Kai Kitchen', 'crew', 'Crew', 'S2', null], ['E10', 'Pia Prep', 'crew', 'Prep', 'S2', null],
  ['E11', 'Hal Head', 'chef', 'Head Chef', 'S2', null], ['E12', 'Moe Crew', 'crew', 'Crew', 'S1', null], ['E13', 'Ned Crew', 'crew', 'Crew', 'S1', null],
  ['E14', 'Old Crew', 'crew', 'Crew', 'S1', null],
];
export async function world({ enabled = true, migrate = true } = {}) {
  const pg = new PGlite();
  await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create table public.manager_auth(user_id uuid primary key default gen_random_uuid(), role text, emp_id text);
    create table public.employees(id text primary key, name text, role text, title text, store text, support jsonb, status text, data jsonb);
    create table public.stores(id text primary key, name text, am text, active boolean);
    grant usage on schema public to service_role, anon, authenticated;
    grant select on public.manager_auth, public.employees, public.stores to service_role;
    insert into public.stores values ('S1','Store One',null,true),('S2','Store Two',null,true),('S3','Store Three',null,true);`);
  await pg.exec(pick('wr_grade'));
  await pg.exec(pick('wr_emp_out'));
  await pg.exec('grant execute on all functions in schema public to service_role');
  for (const [id, name, role, title, store, ma] of PEOPLE) {
    await pg.query(`insert into employees values($1,$2,$3,$4,$5,'[]',$6,$7)`, [id, name, role, title, store, id === 'E14' ? '退職' : '在籍', JSON.stringify({ name })]);
    if (ma) await pg.query('insert into manager_auth(role, emp_id) values($1,$2)', [ma, id]);
  }
  if (migrate) await pg.exec(MIG);
  if (migrate && enabled) await pg.exec(`select usage_private.set_enabled(true, '2020-01-01 00:00+00')`);   // 記録していた期間：ずっと前から
  const q = async (sql, params) => (await pg.query(sql, params)).rows;
  // 受け取る（at＝受け取った時刻。ふだんは now()）。区間の時刻はサーバーの時計に直したもの（アプリが直す）。
  // 答えの pid（記録の期間の番号）と now（受け取った時刻のミリ秒）は beatRaw だけが返す
  const beatRaw = async (emp, segs, at, v = '1267') => (await pg.query('select usage_private.beat_at($1::jsonb, $2::timestamptz) as r', [JSON.stringify({ emp_id: emp, v, segs }), at])).rows[0].r;
  const beat = async (...a) => { const r = await beatRaw(...a); if (r && typeof r === 'object') { const { pid, now, ...rest } = r; return rest; } return r; };
  return { pg, q, beat, beatRaw };
}
let n = 0;
export const sid = () => (++n).toString(16).padStart(32, '0');
// ハワイ時間の「YYYY-MM-DD HH:MM」→ ミリ秒
export const hst = s => Date.parse(s.replace(' ', 'T') + ':00-10:00');
// pd＝区間を開いた時に知っていた記録の期間の番号（ふだんは 1＝最初の期間）。u＝時刻の不確かさ（ミリ秒・ふだんは 0）
export const seg = (o) => ({ id: o.id || sid(), p: o.p || 'dashboard', t: o.t || '', vs: o.vs ?? 'S1', s: hst(o.s), e: hst(o.e), u: o.u ?? 0, how: o.how || 'nav', dv: o.dv || 'pc', sh: o.sh || 'web', nv: o.nv ?? true, ns: o.ns ?? false, pd: o.pd ?? 1 });
