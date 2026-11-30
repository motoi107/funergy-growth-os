-- v1243（UI案102 の 4 A・Moto さん 11/30「全部Aで」）：承認のルートに S の等級の役割を足す。
--   役割の名前：so1〜so6（S Office の S1〜S6 だけ）・sc1〜sc6（S Chef の S1〜S6 だけ）・so1+〜so6+／sc1+〜sc6+（その等級以上）。
--   等級は Career Score 2026 Q4 の評価表（csq4_assign・従業員マスターの 1 人の画面で GM・CEO が決める・公開の鍵では読めない・書けない）。
--   期間は、ハワイの今日で始まっている期間のうちいちばん新しい期間（2026 Q4 のあとに新しい期間が無ければ 2026 Q4 のまま）。
--   S の役割に受け持ちの店は無い（全社とみなす：ar_holders の「AM 以外で店が空なら全社」のまま）。退職・利用停止は今までどおり ar_role_cache で外す。
--   出したあとの申請のルート（枠）は変えない（今までどおり）。等級が変わると、次に見るときから当たる人が変わる。
--   変えるのは ar_role_label・ar_role_rows・ar_slot_errors・ar_role_list と、csq4_assign のトリガー（作り直しの印を消す）だけ。work-requests の関数は変えない。

create or replace function public.ar_s_period() returns text
language plpgsql stable security invoker set search_path = public, pg_temp as $$
begin
 if to_regclass('public.csq4_periods') is null or not has_table_privilege('public.csq4_periods', 'select') then return null; end if;
 return (select p.period from public.csq4_periods p where p.starts <= public.ar_today() order by p.starts desc limit 1);
end $$;

create or replace function public.ar_role_label(p_role text) returns text
language plpgsql immutable security invoker set search_path = public, pg_temp as $$
declare m text[];
begin
 m := regexp_match(coalesce(p_role, ''), '^(so|sc)([1-6])(\+?)$');
 if m is not null then
  return case m[1] when 'so' then 'S Office' else 'S Chef' end || ' S' || m[2] || case when m[3] = '+' then ' 以上' else ' だけ' end;
 end if;
 return case p_role when 'ceo' then 'CEO' when 'gm' then 'GM' when 'am' then 'AM' when 'chef' then 'Head Chef'
  when 'acct_mgr' then '経理マネージャー' when 'acct_lead' then '経理リーダー' when 'office_crew' then '事務Crew' else coalesce(p_role, '') end;
end $$;

-- S の等級の役割の行（今の期間の評価表から）。S3 の人は so3（だけ）と so1+・so2+・so3+（以上）を持つ
create or replace function public.ar_s_role_rows() returns table(emp_id text, role text, stores text[], src text)
language plpgsql stable security invoker set search_path = public, pg_temp as $$
declare v_per text := public.ar_s_period();
begin
 -- 表が無い・読めない（権限）ときは S の役割なし（ほかの役割と承認はいつもどおり動く）
 if v_per is null or to_regclass('public.csq4_assign') is null or not has_table_privilege('public.csq4_assign', 'select') then return; end if;
 return query
  select a.emp_id::text, x.r, '{}'::text[], 'career'
   from public.csq4_assign a
   cross join lateral (select case a.system when 'S_OFFICE' then 'so' else 'sc' end as f, substr(a.grade, 2, 1)::int as n) g
   cross join lateral (select g.f || g.n as r union all select g.f || k || '+' from generate_series(1, g.n) k) x
   where a.period = v_per and a.system in ('S_OFFICE', 'S_CHEF') and a.grade ~ '^S[1-6]$';
end $$;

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
  ) x group by x.emp
 union all
 select s.emp_id, s.role, s.stores, s.src from public.ar_s_role_rows() s;
$$;

-- 評価表が変わったら、同じ取引の中でも役割の一覧を作り直す
do $$ begin
 if to_regclass('public.csq4_assign') is not null then
  execute 'drop trigger if exists ar_role_cache_reset on public.csq4_assign';
  execute 'create trigger ar_role_cache_reset after insert or update or delete or truncate on public.csq4_assign for each statement execute function public.ar_role_cache_reset()';
 end if;
end $$;

-- 枠の形：S の等級の役割を足す（ほかは前のまま）
create or replace function public.ar_slot_errors(s jsonb, p_viewer boolean) returns text[]
language plpgsql immutable security invoker set search_path = public, pg_temp as $$
declare o text[] := '{}'::text[];
begin
 if jsonb_typeof(s) is distinct from 'object' then return array['slot']; end if;
 if exists (select 1 from jsonb_object_keys(s) k where k not in ('t','role','scope','stores','each','emp')) then o := o || 'slot_key'::text; end if;
 if s->>'t' = 'role' then
  if coalesce(s->>'role', '') not in ('ceo','gm','am','chef','acct_mgr','acct_lead','office_crew')
     and coalesce(s->>'role', '') !~ '^(so|sc)[1-6]\+?$' then o := o || 'slot_role'::text; end if;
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

-- 役割の人の一覧：「以上」の役割（so3+ など）は人ごとに何本も出るので一覧には出さない（「だけ」の役割で等級が分かる）。sroles：S の役割を知っている SQL
create or replace function public.ar_role_list(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path = public, pg_temp as $$
declare a jsonb := public.ar_admin(p);
begin
 return jsonb_build_object('sroles', true, 'people', (select coalesce(jsonb_agg(jsonb_build_object('emp', e.id::text, 'name', btrim(coalesce(e.name, '')), 'title', e.title,
   'store', e.store, 'out', public.wr_emp_out(e),
   'roles', (select coalesce(jsonb_agg(jsonb_build_object('role', g.role, 'label', public.ar_role_label(g.role), 'stores', to_jsonb(g.stores), 'src', g.src) order by g.role), '[]'::jsonb)
     from public.ar_role_rows() g where g.emp_id = e.id::text and g.role !~ '\+$')) order by btrim(coalesce(e.name, ''))), '[]'::jsonb)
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

-- 呼べるのはサーバーの鍵だけ（20261209090000 と同じ。新しい関数と作り直した関数）
do $$ declare f record; begin
 for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname like 'ar\_%' loop
  execute format('revoke all on function %s from public, anon, authenticated', f.sig);
  execute format('grant execute on function %s to service_role', f.sig);
 end loop;
end $$;

notify pgrst, 'reload schema';
