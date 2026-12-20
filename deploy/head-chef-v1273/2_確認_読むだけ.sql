-- v1273 Head Chef Dashboard と Head Chef レビュー：入れたあとの確認（読むだけ。何も書き換えません）。
-- 20270108090000_mr_head_chef.sql を流したあとに流し、1〜6 の行がすべて OK になることを確かめます。7 は件数だけ（名前・本文は出しません）。
-- 入れる前に流しても止まりません（表・関数が無い所は NG と出ます）。
with t(name) as (
  values ('mr_hc_patrols'),('mr_hc_reviews'),('mr_hc_submissions'),('mr_hc_replies'),('mr_hc_settings'),('mr_hc_events')
), tb as (
  select t.name, c.oid, c.relrowsecurity,
   case when c.oid is null then null else
    has_table_privilege('anon', c.oid, 'select') or has_table_privilege('anon', c.oid, 'insert') or has_table_privilege('anon', c.oid, 'update') or has_table_privilege('anon', c.oid, 'delete')
    or has_table_privilege('authenticated', c.oid, 'select') or has_table_privilege('authenticated', c.oid, 'insert') or has_table_privilege('authenticated', c.oid, 'update') or has_table_privilege('authenticated', c.oid, 'delete') end as open_to_browser,
   case when c.oid is null then null else has_table_privilege('service_role', c.oid, 'select') and has_table_privilege('service_role', c.oid, 'insert') end as service_ok
  from t left join pg_class c on c.relname = t.name and c.relkind = 'r' and c.relnamespace = 'public'::regnamespace
), fn(sig) as (
  values ('mr_hc_ym_ok(text)'),('mr_hc_str(jsonb,integer,boolean)'),('mr_hc_num(jsonb,numeric,numeric)'),('mr_hc_store_ok(text)'),('mr_hc_ver(jsonb)'),
   ('mr_hc_event(text,text,jsonb)'),('mr_hc_extra_ok(jsonb)'),('mr_hc_closed(uuid,uuid)'),('mr_hc_patrol_json(public.mr_hc_patrols)'),('mr_hc_patrol_save(jsonb)'),
   ('mr_hc_patrol_delete(jsonb)'),('mr_hc_score_ok(jsonb)'),('mr_hc_split_ok(jsonb)'),('mr_hc_setting_json(text)'),('mr_hc_settings_save(jsonb)'),('mr_hc_stamp()'),('mr_hc_data(jsonb)'),
   ('mr_hc_body_ok(jsonb)'),('mr_hc_missing(jsonb)'),('mr_hc_snap_ok(jsonb,text)'),('mr_hc_deadlines(text)'),('mr_hc_review_info(public.mr_hc_reviews)'),
   ('mr_hc_review_row(text,public.mr_members)'),('mr_hc_review_list(jsonb)'),('mr_hc_review_get(jsonb)'),('mr_hc_review_save(jsonb)'),('mr_hc_review_submit(jsonb)'),
   ('mr_hc_post(jsonb)'),('mr_hc_confirm(jsonb)'),('mr_hc_unconfirm(jsonb)'),('mr_hc_deadline_save(jsonb)')
), fx as (
  select fn.sig, to_regprocedure('public.' || fn.sig) as oid from fn
), f as (
  select fx.sig, fx.oid,
   case when fx.oid is null then null else has_function_privilege('anon', fx.oid, 'execute') or has_function_privilege('authenticated', fx.oid, 'execute') end as open_to_browser,
   case when fx.oid is null then null else has_function_privilege('service_role', fx.oid, 'execute') end as service_ok
  from fx
)
select * from (
 select 1 as n, '1 tables (6)' as "確認",
  case when (select count(*) from tb where oid is not null) = 6 then 'OK' else 'NG' end as "結果",
  (select count(*) from tb where oid is not null)::text || ' / 6' as "中身"
 union all
 select 2, '2 row level security on every table',
  case when (select count(*) from tb where relrowsecurity) = 6 then 'OK' else 'NG' end,
  coalesce((select string_agg(name, ', ' order by name) from tb where not coalesce(relrowsecurity, false)), '')
 union all
 select 3, '3 tables: browser keys cannot read or write, service_role can',
  case when (select count(*) from tb where open_to_browser is false and service_ok) = 6 then 'OK' else 'NG' end,
  coalesce((select string_agg(name, ', ' order by name) from tb where open_to_browser is not false or service_ok is not true), '')
 union all
 select 4, '4 functions (31)',
  case when (select count(*) from f where oid is not null) = 31 then 'OK' else 'NG' end,
  (select count(*) from f where oid is not null)::text || ' / 31' || coalesce(' missing: ' || (select string_agg(sig, ', ' order by sig) from f where oid is null), '')
 union all
 select 5, '5 functions: only service_role can run them',
  case when (select count(*) from f where open_to_browser is false and service_ok) = 31 then 'OK' else 'NG' end,
  coalesce((select string_agg(sig, ', ' order by sig) from f where open_to_browser is not false or service_ok is not true), '')
 union all
 select 6, '6 the mid-review base is there (20261102090000)',
  case when to_regprocedure('public.mr_auth(uuid,text[],boolean)') is not null and to_regprocedure('public.mr_member_role(public.mr_members)') is not null then 'OK' else 'NG' end, ''
 union all
 select 7, '7 counts (patrols / reviews / submissions / replies / settings / events)', 'info',
  -- 表の名前は流すときに読む（表が無い DB でもこの SQL 全体は止まらない）
  case when (select count(*) from tb where oid is not null) = 6 then
   (select string_agg(substring(query_to_xml(format('select count(*) as c from public.%I', v.name), false, true, '')::text from '<c>([0-9]+)</c>'), ' / ' order by v.ord)
     from (values (1, 'mr_hc_patrols'), (2, 'mr_hc_reviews'), (3, 'mr_hc_submissions'), (4, 'mr_hc_replies'), (5, 'mr_hc_settings'), (6, 'mr_hc_events')) v(ord, name))
  else '-' end
) q order by n;
