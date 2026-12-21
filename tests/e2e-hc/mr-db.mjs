// v1273・v1275 の通しの試験で使う中間レビューの関数（本物の handler と、本物の SQL を入れた PGlite）。本番にはつながない。
// PIN の印は模擬サーバーと同じ形（perf-session:<社員 ID>）を本物の確かめの代わりに読む（本物の確かめは非公開の 1 ファイル）。
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createHandler } from '../../supabase/functions/mid-review/handler.mjs';

const { PGlite } = await import(process.env.BOT_PGLITE_MODULE || new URL('../runtime/node_modules/@electric-sql/pglite/dist/index.js', import.meta.url).href);
const MIG = ['20261012090000_mid_review.sql', '20261013090000_mid_review_fixes.sql', '20261015090000_mid_review_v2.sql', '20261016090000_mid_review_v2_versions.sql',
  '20261017090000_mid_review_stores_save_fix.sql', '20261018090000_mid_review_scope_gm.sql', '20261102090000_mid_review_live.sql', '20270108090000_mr_head_chef.sql'];
const mig = f => fs.readFileSync(new URL('../../supabase/migrations/' + f, import.meta.url), 'utf8');

// base: tests/perf/gen-data.mjs → data-hc.mjs の合成データ
// opts.actions: v1275 の「やること」（20270109090000）も入れる
export async function makeMr(base, opts = {}) {
  const pg = new PGlite();
  await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on sequences to anon, authenticated;
    alter default privileges in schema public grant all on functions to anon, authenticated;
    create table public.manager_auth(user_id uuid primary key, role text, emp_id text);
    create table public.employees(id text primary key, name text, emp_code text, role text, perms jsonb, title text, store text, support jsonb, status text, emp_type text, data jsonb);
    create table public.stores(id text primary key, name text, am text, active boolean, data jsonb);
    grant select on public.manager_auth, public.employees, public.stores to service_role;`);
  for (const e of base.tables.employees) {
    const d = e.data || {};
    await pg.query('insert into employees(id, name, role, title, store, status) values($1,$2,$3,$4,$5,$6)', [e.id, e.name, e.role, d.title || '', d.store || '', d.status || '在籍']);
  }
  for (const s of base.tables.stores) { const d = s.data || s; await pg.query('insert into stores(id, name, am, active) values($1,$2,$3,$4)', [d.id, d.name, d.am || null, d.active !== false]); }
  const L = base.login;
  for (const [r, id] of [['ceo', L.ceoId], ['gm', L.gmId]]) await pg.query('insert into manager_auth(user_id, role, emp_id) values($1,$2,$3)', [randomUUID(), r, id]);
  for (const f of MIG.concat(opts.actions ? ['20270109090000_mr_head_chef_actions.sql'] : [])) await pg.exec(mig(f));
  // 店舗別レビュー（前からの画面が今までどおり出ることの確かめ）：営業中の店を live に
  let i = 0;
  for (const s of base.tables.stores) { const d = s.data || s; if (d.active === false) continue; await pg.query(`insert into mr_stores(env, store_id, name, sort, active) values ('live',$1,$2,$3,true) on conflict do nothing`, [d.id, d.name, ++i]); }
  await pg.exec('set role service_role');
  const db = { async rpc(name, p) { const r = await pg.query(`select public.${name}($1::jsonb) as v`, [JSON.stringify(p ?? {})]); return r.rows[0].v; } };
  const env = k => ({ SUPABASE_URL: 'https://db.test', SUPABASE_SERVICE_ROLE_KEY: 'service', SUPABASE_ANON_KEY: 'anon-key' })[k];
  const verifyPin = async tok => { const m = /^perf-session:(.+)$/.exec(String(tok || '')); return m ? { emp_id: m[1] } : null; };
  const h = createHandler({ env, fetch: async () => { throw new Error('no network'); }, db, verifyPin });
  const fail = { action: '', n: 0, status: 500 };
  const calls = [];
  // ブラウザからの要求をそのまま本物の handler へ
  const route = async (route) => {
    const req = route.request();
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST, OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const body = req.postData() || '{}';
    let action = ''; try { action = JSON.parse(body).action || ''; } catch (e) { }
    calls.push(action);
    if (fail.n > 0 && (!fail.action || fail.action === action)) { fail.n--; return route.fulfill({ status: fail.status, headers: cors, contentType: 'application/json', body: JSON.stringify({ error: 'injected' }) }); }
    const r = await h(new Request('https://fn.test', { method: 'POST', headers: { authorization: req.headers().authorization || '', 'content-type': 'application/json' }, body }));
    await route.fulfill({ status: r.status, headers: cors, contentType: 'application/json', body: await r.text() });
  };
  const call = async (emp, b) => { const r = await h(new Request('https://fn.test', { method: 'POST', headers: { authorization: 'Bearer anon-key' }, body: JSON.stringify({ ...b, pin_session: 'perf-session:' + emp }) })); return { status: r.status, body: await r.json() }; };
  const q = async (sql, p = []) => { await pg.exec('reset role'); try { return (await pg.query(sql, p)).rows; } finally { await pg.exec('set role service_role'); } };
  return { pg, route, call, q, fail, calls };
}
