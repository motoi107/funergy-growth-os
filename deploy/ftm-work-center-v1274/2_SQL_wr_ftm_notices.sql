-- v1274（2026-12-20・Codex #296 の直しを含む）：ワークセンターの FTM の申請を「要対応」と「連携状況」に分け、箱ごとの数と続き（200 件ずつ）を返す。
--   入れるのは public.wr_ftm_notices(jsonb) だけ。受け取り箱の表・wr_ftm_notices_put（新しい版を優先・同じ版の送り直し・権限）は変えない。データは何も書かない。
--   前の版（v1268・本体の md5 34d322c72f5a350f56c8b7f5825ce9d6）か、この版（7f1af9ee2e85e9eef5470b3e88323512）のときだけ入れ替える。ほかの版なら何も変えずに止まる（STOP）。
--   この版は経理への受け渡しの表（public.wr_ftm の state・updated_at と public.wr_requests の status）も読む。無い・service_role が読めないときも STOP。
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
 if m not in ('34d322c72f5a350f56c8b7f5825ce9d6','7f1af9ee2e85e9eef5470b3e88323512') then raise exception 'STOP: wr_ftm_notices is neither the v1268 nor the v1274 version (md5 %)', m; end if;
 -- この版は経理への受け渡し（public.wr_ftm の state・updated_at、public.wr_requests の status）も読む。security invoker なので service_role が読めること
 if to_regclass('public.wr_ftm') is null or to_regclass('public.wr_requests') is null
    or (select count(*) from information_schema.columns where table_schema='public' and table_name='wr_ftm'
         and column_name in ('ftm_id','wr_id','state','updated_at')) <> 4
    or (select count(*) from information_schema.columns where table_schema='public' and table_name='wr_requests'
         and column_name in ('id','status')) <> 2 then
  raise exception 'STOP: public.wr_ftm (ftm_id, wr_id, state, updated_at) or public.wr_requests (id, status) is not in this database';
 end if;
 if not coalesce(has_table_privilege('service_role', to_regclass('public.wr_ftm'), 'select')
        and has_table_privilege('service_role', to_regclass('public.wr_requests'), 'select'), false) then
  raise exception 'STOP: service_role cannot read public.wr_ftm or public.wr_requests';
 end if;
end $chk$;

create or replace function public.wr_ftm_notices(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path=pg_catalog,pg_temp as $$
declare actor jsonb:=public.wr_actor(p); v_role text:=coalesce(actor->>'role','');
  v_tab text:=coalesce(p->>'tab',''); v_lane text:=p->>'lane'; v_ms bigint; v_key text; v_rank int; v_size constant int:=200; result jsonb;
begin
 if v_role not in ('gm','office') then return '{"rows":[],"todo":0,"linked":0,"done":0,"page":{"lane":null,"size":200}}'::jsonb; end if;
 if v_lane is not null then
  if not ((v_tab='todo' and v_lane in ('task','link')) or (v_tab='history' and v_lane='done') or (v_tab='team' and v_lane='all'))
     or coalesce(p->>'after_ms','') !~ '^[0-9]{1,15}$' or coalesce(p->>'after_key','') !~ '^[0-9a-f]{32}$'
     or (v_lane='all' and coalesce(p->>'after_lane','') not in ('task','link','done')) then
   raise exception 'bad_value';
  end if;
  v_ms:=(p->>'after_ms')::bigint; v_key:=p->>'after_key';
  v_rank:=case coalesce(p->>'after_lane','') when 'task' then 1 when 'link' then 2 when 'done' then 3 else 0 end;
 end if;
 with allowed as materialized (
  select n.ticket,md5(n.ticket) as key,n.kind,n.state,n.changed_ms,e.name as requester_name,
   case
    when n.state in ('pending','attention') and ((v_role='gm' and n.kind<>'receipt') or (v_role='office' and n.kind='receipt')) then 'task'
    when n.state in ('sending','attention') or (n.kind='receipt' and n.state='received'
       and n.changed_ms>=extract(epoch from now()-interval '24 hours')*1000) then 'link'
    else 'done' end as lane
  from ftm_benefits_private.inbox n left join public.employees e on e.id::text=n.employee
  where (v_role='gm' or n.kind='receipt') and n.state<>'forwarded'
   and not (n.kind in ('gas','reimburse') and n.state='sending' and exists (
        select 1 from public.wr_ftm f join public.wr_requests r on r.id=f.wr_id
        where f.ftm_id=n.ticket and f.state='received'
          and (r.status='withdrawn' or f.updated_at>=to_timestamp(n.changed_ms/1000.0))))
 ), ranked as materialized (
  select a.*, case a.lane when 'task' then 1 when 'link' then 2 else 3 end as lr,
   row_number() over (partition by a.lane order by a.changed_ms desc, a.key desc) as pos,
   row_number() over (order by case a.lane when 'task' then 1 when 'link' then 2 else 3 end, a.changed_ms desc, a.key desc) as allpos
  from allowed a
 ), page as (
  select * from ranked r where case
   when v_lane is null then case v_tab
     when 'todo' then r.lane in ('task','link') and r.pos<=v_size
     when 'history' then r.lane='done' and r.pos<=v_size
     when 'team' then r.allpos<=v_size
     else false end
   when v_lane='all' then r.lr>v_rank or (r.lr=v_rank and (r.changed_ms<v_ms or (r.changed_ms=v_ms and r.key<v_key)))
   else r.lane=v_lane and (r.changed_ms<v_ms or (r.changed_ms=v_ms and r.key<v_key)) end
  order by r.lr, r.changed_ms desc, r.key desc
  limit case when v_lane is null and v_tab='todo' then 2*v_size else v_size end
 )
 select jsonb_build_object('todo',(select count(*) from allowed where lane='task'),
   'linked',(select count(*) from allowed where lane='link'),'done',(select count(*) from allowed where lane='done'),
   'page',jsonb_build_object('lane',v_lane,'size',v_size),
   'rows',coalesce((select jsonb_agg(jsonb_build_object('key',key,'code',left(ticket,8),'at',changed_ms,'kind',kind,
    'state',state,'lane',lane,'requester_name',requester_name) order by lr,changed_ms desc,key desc) from page),'[]'::jsonb)) into result;
 return result;
end $$;

revoke all on function public.wr_ftm_notices(jsonb) from public,anon,authenticated;
grant execute on function public.wr_ftm_notices(jsonb) to service_role;
notify pgrst, 'reload schema';
commit;
