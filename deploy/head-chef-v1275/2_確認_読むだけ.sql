-- v1275 Head Chef Dashboard の「やること」：入れる前と入れたあとの確認（読むだけ。何も書き換えません）。
-- 20270109090000_mr_head_chef_actions.sql を流したあとに流し、1〜6 の行がすべて OK になることを確かめます。7 は件数だけ（本文・名前は出しません）。
-- 入れる前に流しても止まりません（1 が OK、2〜6 は NG と出ます）。
with tb as (
  select c.oid, c.relrowsecurity,
   has_table_privilege('anon', c.oid, 'select') or has_table_privilege('anon', c.oid, 'insert') or has_table_privilege('anon', c.oid, 'update') or has_table_privilege('anon', c.oid, 'delete')
   or has_table_privilege('authenticated', c.oid, 'select') or has_table_privilege('authenticated', c.oid, 'insert') or has_table_privilege('authenticated', c.oid, 'update') or has_table_privilege('authenticated', c.oid, 'delete') as open_to_browser,
   has_table_privilege('service_role', c.oid, 'select') and has_table_privilege('service_role', c.oid, 'insert') and has_table_privilege('service_role', c.oid, 'update') as service_ok
  from pg_class c where c.relname = 'mr_hc_actions' and c.relkind = 'r' and c.relnamespace = 'public'::regnamespace
), fn(sig) as (
  values ('mr_hc_action(jsonb)'),('mr_hc_stamp()'),('mr_hc_data(jsonb)'),('mr_hc_review_submit(jsonb)')
), f as (
  select fn.sig, to_regprocedure('public.' || fn.sig) as oid from fn
  union all   -- 表の型を引数に持つ関数は、表があるときだけ探す（無い型の名前で探さない）
  select 'mr_hc_action_json(public.mr_hc_actions)', (select p.oid::regprocedure from pg_proc p where p.proname = 'mr_hc_action_json' and p.pronamespace = 'public'::regnamespace limit 1)
), fr as (
  select f.sig, f.oid,
   case when f.oid is null then null else has_function_privilege('anon', f.oid, 'execute') or has_function_privilege('authenticated', f.oid, 'execute') end as open_to_browser,
   case when f.oid is null then null else has_function_privilege('service_role', f.oid, 'execute') end as service_ok,
   case when f.oid is null then null else position('mr_hc_actions' in (select p.prosrc from pg_proc p where p.oid = f.oid)) > 0 end as reads_actions
  from f
)
select * from (
 select 1 as n, '1 the v1273 base is there (20270108090000)' as "確認",
  case when to_regprocedure('public.mr_hc_data(jsonb)') is not null and to_regprocedure('public.mr_hc_review_submit(jsonb)') is not null and to_regclass('public.mr_hc_patrols') is not null then 'OK' else 'NG' end as "結果", '' as "中身"
 union all
 select 2, '2 table mr_hc_actions', case when (select count(*) from tb) = 1 then 'OK' else 'NG' end, (select count(*) from tb)::text || ' / 1'
 union all
 select 3, '3 row level security on mr_hc_actions', case when (select bool_and(relrowsecurity) from tb) then 'OK' else 'NG' end, ''
 union all
 select 4, '4 the table: browser keys cannot read or write, service_role can',
  case when (select bool_and(not open_to_browser and service_ok) from tb) then 'OK' else 'NG' end, ''
 union all
 select 5, '5 functions (5): there, and only service_role can run them',
  case when (select count(*) from fr where oid is not null and open_to_browser is false and service_ok) = 5 then 'OK' else 'NG' end,
  (select count(*) from fr where oid is not null)::text || ' / 5' || coalesce(' missing or open: ' || (select string_agg(sig, ', ' order by sig) from fr where oid is null or open_to_browser is not false or service_ok is not true), '')
 union all
 select 6, '6 mr_hc_stamp・mr_hc_data・mr_hc_review_submit read the actions (the v1275 bodies)',
  case when (select count(*) from fr where sig in ('mr_hc_stamp()','mr_hc_data(jsonb)','mr_hc_review_submit(jsonb)') and reads_actions) = 3 then 'OK' else 'NG' end,
  (select count(*) from fr where sig in ('mr_hc_stamp()','mr_hc_data(jsonb)','mr_hc_review_submit(jsonb)') and reads_actions)::text || ' / 3'
 union all
 select 7, '7 counts (not started / doing / done / dropped)', 'info',
  -- 表の名前は流すときに読む（表が無い DB でもこの SQL 全体は止まらない）
  case when (select count(*) from tb) = 1 then
   (select string_agg(coalesce(substring(query_to_xml(format('select count(*) as c from public.mr_hc_actions where status = %L', v.st), false, true, '')::text from '<c>([0-9]+)</c>'), '0'), ' / ' order by v.ord)
     from (values (1, 'todo'), (2, 'doing'), (3, 'done'), (4, 'dropped')) v(ord, st))
  else '-' end
) q order by n;
