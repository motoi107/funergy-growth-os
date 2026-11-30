-- v1243 を戻す（困ったときだけ）：S の等級の役割を外し、20261209090000 の形に戻す。
-- 先に：承認・閲覧設定のルールから S の等級の枠（S Office S3 以上 など）を外して有効にしておく（外さずに戻すと、その枠は当てはまる人がいない＝止まる）。
-- 下の 1 は、S の枠が残っているルール（有効・下書き）の数。0 でなければ止まる（何も変えない）。
do $$ begin
 if exists (select 1 from public.ar_rules r where r.status in ('active','draft') and r.def::text ~ '"role": ?"s[oc][1-6]\+?"') then
  raise exception 'STOP: S の等級の枠が残っているルールがあります（承認・閲覧設定で外してから。何も変えていません）';
 end if;
end $$;

create or replace function public.ar_role_label(p_role text) returns text
language plpgsql immutable security invoker set search_path = public, pg_temp as $$
begin return case p_role when 'ceo' then 'CEO' when 'gm' then 'GM' when 'am' then 'AM' when 'chef' then 'Head Chef'
  when 'acct_mgr' then '経理マネージャー' when 'acct_lead' then '経理リーダー' when 'office_crew' then '事務Crew' else coalesce(p_role, '') end; end $$;

create or replace function public.ar_role_rows() returns table(emp_id text, role text, stores text[], src text)
language sql stable security invoker set search_path = public, pg_temp as $$
 select m.emp_id::text, m.role::text, '{}'::text[], 'account' from public.manager_auth m where m.role in ('ceo','gm') and m.emp_id is not null
 union all
 select c.emp_id, 'am', public.wr_meet(c.am_stores, public.wr_arr(q.l->'am_stores')), 'confirmed'
  from public.wr_people c cross join lateral (select public.wr_person_live(c.emp_id) as l) q
  where c.role = 'am' and q.l is not null and (q.l->>'role') = 'am' and cardinality(public.wr_meet(c.am_stores, public.wr_arr(q.l->'am_stores'))) > 0
 union all
 select c.emp_id, 'chef', '{}'::text[], 'confirmed'
  from public.wr_people c cross join lateral (select public.wr_person_live(c.emp_id) as l) q
  where c.chef and q.l is not null and coalesce((q.l->>'chef')::boolean, false)
 union all
 select distinct e.id::text, case when btrim(coalesce(e.title, '')) = 'Accounting Leader' then 'acct_lead' else 'acct_mgr' end, '{}'::text[], 'account'
  from public.manager_auth m join public.employees e on e.id::text = m.emp_id::text where m.role = 'office'
 union all
 select x.emp, 'office_crew', '{}'::text[], min(x.src) from (
   select m.emp_id::text as emp, 'account' as src from public.manager_auth m where m.role = 'office_crew' and m.emp_id is not null
   union all
   select g.emp_id, 'confirmed' from public.wr_exp_grants g where g.crew is true
  ) x group by x.emp;
$$;

create or replace function public.ar_slot_errors(s jsonb, p_viewer boolean) returns text[]
language plpgsql immutable security invoker set search_path = public, pg_temp as $$
declare o text[] := '{}'::text[];
begin
 if jsonb_typeof(s) is distinct from 'object' then return array['slot']; end if;
 if exists (select 1 from jsonb_object_keys(s) k where k not in ('t','role','scope','stores','each','emp')) then o := o || 'slot_key'::text; end if;
 if s->>'t' = 'role' then
  if coalesce(s->>'role', '') not in ('ceo','gm','am','chef','acct_mgr','acct_lead','office_crew') then o := o || 'slot_role'::text; end if;
  if coalesce(s->>'scope', 'all') not in ('all','mine','stores') then o := o || 'slot_scope'::text; end if;
  if s->>'scope' = 'stores' and (jsonb_typeof(s->'stores') is distinct from 'array' or jsonb_array_length(s->'stores') = 0 or jsonb_array_length(s->'stores') > 50
     or exists (select 1 from jsonb_array_elements(s->'stores') x where jsonb_typeof(x) <> 'string' or length(x #>> '{}') > 40)) then o := o || 'slot_stores'::text; end if;
  if s ? 'each' and (jsonb_typeof(s->'each') <> 'boolean' or p_viewer) then o := o || 'slot_each'::text; end if;
  if s ? 'emp' then o := o || 'slot_key'::text; end if;
 elsif s->>'t' = 'emp' then
  if coalesce(s->>'emp', '') !~ '^[A-Za-z0-9_.:-]{1,64}$' then o := o || 'slot_emp'::text; end if;
  if s ?| array['role','scope','stores','each'] then o := o || 'slot_key'::text; end if;
 else o := o || 'slot'::text;
 end if;
 return o;
end $$;

create or replace function public.ar_role_list(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path = public, pg_temp as $$
declare a jsonb := public.ar_admin(p);
begin
 return jsonb_build_object('people', (select coalesce(jsonb_agg(jsonb_build_object('emp', e.id::text, 'name', btrim(coalesce(e.name, '')), 'title', e.title,
   'store', e.store, 'out', public.wr_emp_out(e),
   'roles', (select coalesce(jsonb_agg(jsonb_build_object('role', g.role, 'label', public.ar_role_label(g.role), 'stores', to_jsonb(g.stores), 'src', g.src) order by g.role), '[]'::jsonb)
     from public.ar_role_rows() g where g.emp_id = e.id::text)) order by btrim(coalesce(e.name, ''))), '[]'::jsonb)
   from public.employees e where exists (select 1 from public.ar_role_rows() g where g.emp_id = e.id::text)),
  'wait', (select coalesce(jsonb_agg(jsonb_build_object('emp', x.emp, 'name', public.ar_emp_name(x.emp), 'role', x.role, 'label', public.ar_role_label(x.role), 'why', x.why)
     order by public.ar_emp_name(x.emp), x.role), '[]'::jsonb) from (
    select e.id::text as emp, 'am' as role, 'confirm' as why from public.employees e cross join lateral (select public.wr_person_live(e.id::text) as l) q
     where not public.wr_emp_out(e) and q.l is not null and (q.l->>'role') = 'am'
      and not exists (select 1 from public.ar_role_rows() g where g.emp_id = e.id::text and g.role = 'am')
    union all
    select e.id::text, 'chef', 'confirm' from public.employees e cross join lateral (select public.wr_person_live(e.id::text) as l) q
     where not public.wr_emp_out(e) and q.l is not null and coalesce((q.l->>'chef')::boolean, false)
      and not exists (select 1 from public.ar_role_rows() g where g.emp_id = e.id::text and g.role = 'chef')
    union all
    select e.id::text, case when btrim(coalesce(e.title, '')) = 'Accounting Leader' then 'acct_lead' else 'acct_mgr' end, 'account' from public.employees e
     where not public.wr_emp_out(e) and btrim(coalesce(e.title, '')) in ('Accounting Leader','Office Manager','Accounting Manager','Accountant')
      and not exists (select 1 from public.ar_role_rows() g where g.emp_id = e.id::text and g.role in ('acct_mgr','acct_lead'))
   ) x),
  'stores', (select coalesce(jsonb_agg(jsonb_build_object('id', st.id::text, 'name', st.name, 'am', st.am) order by st.id::text), '[]'::jsonb) from public.stores st where coalesce(st.active, true)));
end $$;

drop trigger if exists ar_role_cache_reset on public.csq4_assign;
drop function if exists public.ar_s_role_rows();
drop function if exists public.ar_s_period();

do $$ declare f record; begin
 for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname like 'ar\_%' loop
  execute format('revoke all on function %s from public, anon, authenticated', f.sig);
  execute format('grant execute on function %s to service_role', f.sig);
 end loop;
end $$;

notify pgrst, 'reload schema';
