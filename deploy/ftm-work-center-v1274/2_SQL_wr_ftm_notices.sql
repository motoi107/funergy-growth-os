-- v1274（2026-12-20）：ワークセンターの FTM の申請を「要対応」と「連携状況」に分ける。入れるのは public.wr_ftm_notices(jsonb) だけ。
--   受け取り箱の表・wr_ftm_notices_put（新しい版を優先・同じ版の送り直し・権限）は変えない。データは何も書かない。
--   前の版（v1268・本体の md5 34d322c72f5a350f56c8b7f5825ce9d6）か、この版（8e8381a5cee699b113c80ea18f80127a）のときだけ入れ替える。ほかの版なら何も変えずに止まる（STOP）。
--   中身は deploy/ftm-benefits/work-center.sql の同じ関数と同じ（tests/ftm-work-center-deploy-v1274.test.mjs が確かめる）。
begin;
do $chk$
declare m text; put text;
begin
 select md5(p.prosrc) into m from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname='wr_ftm_notices' and pg_get_function_identity_arguments(p.oid)='p jsonb';
 select md5(p.prosrc) into put from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname='wr_ftm_notices_put' and pg_get_function_identity_arguments(p.oid)='body jsonb';
 if m is null or put is null or to_regclass('ftm_benefits_private.inbox') is null then
  raise exception 'STOP: the work center SQL (deploy/ftm-benefits/work-center.sql) is not in this database';
 end if;
 if put <> '53305e1a8066c4d02ff8ac2826f3418f' then raise exception 'STOP: wr_ftm_notices_put is another version (md5 %)', put; end if;
 if m not in ('34d322c72f5a350f56c8b7f5825ce9d6','8e8381a5cee699b113c80ea18f80127a') then raise exception 'STOP: wr_ftm_notices is neither the v1268 nor the v1274 version (md5 %)', m; end if;
end $chk$;

create or replace function public.wr_ftm_notices(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path=pg_catalog,pg_temp as $$
declare actor jsonb:=public.wr_actor(p); v_role text:=coalesce(actor->>'role',''); result jsonb;
begin
 if v_role not in ('gm','office') then return '{"rows":[],"todo":0,"linked":0}'::jsonb; end if;
 with allowed as materialized (
  select n.ticket,n.kind,n.state,n.changed_ms,e.name as requester_name,
   case
    when n.state in ('pending','attention') and ((v_role='gm' and n.kind<>'receipt') or (v_role='office' and n.kind='receipt')) then 'task'
    when n.state in ('sending','attention') or (n.kind='receipt' and n.state='received'
       and n.changed_ms>=extract(epoch from now()-interval '24 hours')*1000) then 'link'
    else 'done' end as lane
  from ftm_benefits_private.inbox n left join public.employees e on e.id::text=n.employee
  where (v_role='gm' or n.kind='receipt') and n.state<>'forwarded'
   and not (n.kind in ('gas','reimburse') and n.state='sending'
        and exists (select 1 from public.wr_ftm f where f.ftm_id=n.ticket and f.wr_id is not null))
 ), page as (
   select * from allowed where case p->>'tab' when 'todo' then lane<>'done' when 'history' then lane='done' when 'team' then true else false end
   order by (lane='task') desc, (lane='link') desc, changed_ms desc, ticket limit 500
 )
 select jsonb_build_object('todo',(select count(*) from allowed where lane='task'),
   'linked',(select count(*) from allowed where lane='link'),
   'rows',coalesce((select jsonb_agg(jsonb_build_object('key',md5(ticket),'code',left(ticket,8),'at',changed_ms,'kind',kind,
    'state',state,'lane',lane,'requester_name',requester_name) order by (lane='task') desc,(lane='link') desc,changed_ms desc,ticket) from page),'[]'::jsonb)) into result;
 return result;
end $$;
revoke all on function public.wr_ftm_notices(jsonb) from public,anon,authenticated;
grant execute on function public.wr_ftm_notices(jsonb) to service_role;
notify pgrst, 'reload schema';
commit;
