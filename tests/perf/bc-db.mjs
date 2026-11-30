// v1239：模擬サーバー（mock-api.mjs）の BC_REAL=1 で使う、賞与の締め（関数 bonus-close）。合成データだけ・本番にはつながない。
// 本物の SQL（supabase/migrations/20261028090000_bonus_close.sql と 20261030090000_bonus_base_special.sql）を PGlite に流し、本物の handler を呼ぶ。
// メールのログインは模擬サーバーに無いので、試しの印「tok-<社員 ID>」を Supabase Auth の代わりに確かめる（manager_auth は合成データの CEO・GM・経理から作る）。
import fs from 'node:fs';
import { createHandler } from '../../supabase/functions/bonus-close/handler.mjs';

export async function createBcDb(T) {
  const { PGlite } = await import('../runtime/node_modules/@electric-sql/pglite/dist/index.js');
  const pg = new PGlite();
  await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create table public.manager_auth(user_id uuid primary key, role text, emp_id text);
    create table public.employees(id text primary key, name text, status text);
    grant select on public.manager_auth, public.employees to service_role;`);
  const users = {};
  let n = 0;
  for (const e of T.employees || []) {
    const d = e.data || {}, role = e.role || d.role || '', st = d.status || e.status || '在籍';
    await pg.query('insert into public.employees(id, name, status) values($1, $2, $3)', [String(e.id), e.name || d.name || '', st]);
    if (['ceo', 'gm', 'office'].includes(role)) {
      const uid = '00000000-0000-4000-8000-' + String(++n).padStart(12, '0');
      await pg.query('insert into public.manager_auth(user_id, role, emp_id) values($1, $2, $3)', [uid, role, String(e.id)]);
      users['tok-' + e.id] = uid;
    }
  }
  for (const f of ['20261028090000_bonus_close.sql', '20261030090000_bonus_base_special.sql'])   // v1109＋v1116（支給方式・特別報酬）
    await pg.exec(fs.readFileSync(new URL('../../supabase/migrations/' + f, import.meta.url), 'utf8'));
  await pg.exec('set role service_role');
  let chain = Promise.resolve();
  const lock = f => { const p = chain.then(f, f); chain = p.catch(() => {}); return p; };
  const db = { async rpc(name, p) { return lock(async () => (await pg.query(`select public.${name}($1::jsonb) as v`, [JSON.stringify(p ?? {})])).rows[0].v); } };
  const authFetch = async (url, init) => {
    const id = users[String((init && init.headers && (init.headers.authorization || init.headers.Authorization)) || '').replace('Bearer ', '')];
    return id ? Response.json({ id }) : new Response('{}', { status: 401 });
  };
  const env = k => ({ SUPABASE_URL: 'https://mock.local', SUPABASE_SERVICE_ROLE_KEY: 'mock-service-key', SUPABASE_ANON_KEY: 'mock-anon',
    BC_ALLOWED_ORIGINS: 'http://localhost:8080,https://localhost:8080' })[k];
  const handler = createHandler({ env, fetch: authFetch, db });
  const calls = [];
  return {
    pg, calls,
    async call(body, headers) {
      const h = { 'content-type': 'application/json' };
      for (const [k, v] of Object.entries(headers || {})) if (['authorization', 'origin', 'apikey'].includes(String(k).toLowerCase())) h[String(k).toLowerCase()] = v;
      try { calls.push(JSON.parse(body || '{}').action || ''); } catch (e) { calls.push(''); }
      const r = await handler(new Request('https://mock.local/functions/v1/bonus-close', { method: 'POST', headers: h, body: body || '{}' }));
      const out = {}; r.headers.forEach((v, k) => { out[k] = v; });
      return { status: r.status, body: await r.text(), headers: out };
    },
  };
}
