-- Status only. No pay, notes, route, attachment, leave type, or client-provided name.
begin;
create table if not exists ftm_benefits_private.inbox (
  ticket text primary key check (ticket ~ '^([a-f0-9]{64}|[a-f0-9]{8}-([a-f0-9]{4}-){3}[a-f0-9]{12})$'),
  rev bigint not null check (rev > 0), employee text not null check (length(employee) between 1 and 64),
  kind text not null check (kind in ('leave','gas','reimburse','receipt')),
  state text not null check (state in ('pending','attention','sending','returned','rejected','withdrawn','approved','received','duplicate','forwarded')),
  changed_ms bigint not null check (changed_ms between 946684800000 and 4133980800000)
);
alter table ftm_benefits_private.inbox enable row level security;
revoke all on ftm_benefits_private.inbox from public, anon, authenticated;
grant usage on schema ftm_benefits_private to service_role;
grant select,insert,update on ftm_benefits_private.inbox to service_role;
create index if not exists ftm_wc_recent on ftm_benefits_private.inbox(changed_ms desc);

create or replace function public.wr_ftm_notices_put(body jsonb) returns jsonb
language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
declare x jsonb;
begin
 if body->>'operation' is distinct from 'workCenter' or jsonb_typeof(body->'items') is distinct from 'array'
   or jsonb_array_length(body->'items') not between 1 and 8 then raise exception 'invalid_request'; end if;
 for x in select value from jsonb_array_elements(body->'items') loop
  if (x->>'kind'='leave') is distinct from (length(x->>'ticket')=64)
    or (x->>'state'='pending' and x->>'kind'='receipt') then raise exception 'invalid_request'; end if;
  insert into ftm_benefits_private.inbox as n(ticket,rev,employee,kind,state,changed_ms)
    values (x->>'ticket',(x->>'rev')::bigint,x->>'employee',x->>'kind',x->>'state',(x->>'at')::bigint)
  on conflict(ticket) do update set rev=excluded.rev, state=excluded.state, changed_ms=excluded.changed_ms
    where n.employee=excluded.employee and n.kind=excluded.kind and n.rev<excluded.rev;
  if not found and not exists(select 1 from ftm_benefits_private.inbox n where n.ticket=x->>'ticket'
       and n.employee=x->>'employee' and n.kind=x->>'kind' and (n.rev>(x->>'rev')::bigint or
       (n.rev=(x->>'rev')::bigint and n.state=x->>'state' and n.changed_ms=(x->>'at')::bigint))) then
    raise exception 'request_conflict';
  end if;
 end loop;
 return jsonb_build_object('accepted',jsonb_array_length(body->'items'));
end $$;

-- Only work-requests supplies the authenticated employee. GM receives requests,
-- accounting sees ordinary receipts. Money claims move to the existing queue on approval.
-- v1274 (2026-12-20): each row carries its lane, so the count and the screen are the same set.
--   task: the reviewer's own work. GM: time off, mileage and reimbursements waiting for approval (pending)
--         or flagged (attention). Accounting: ordinary receipts flagged (attention). A receipt is never a GM approval.
--   link: the FTM -> Funergy+ link status, not a task: sending (it may be an approval or a withdrawal on its way;
--         nothing here infers which), a receipt received in the last 24 hours, a flagged receipt seen by the GM.
--   done: everything else (approved, rejected, returned, withdrawn, older receipts, duplicates).
-- todo / linked / done are the role's totals (the same in every tab). Nothing moves out of task by age: only a newer rev does.
-- key is opaque and unique per request (md5 of the request id); code (8 characters) is only shown to people.
-- A sending mileage or reimbursement is hidden only when Funergy+ already holds what FTM is sending (Codex #296 1): the version
--   Funergy+ received was received at or after the time FTM moved the request to sending (FTM's at), or FTM's withdrawal reached it.
--   So a new version after 経理 returned the claim stays in Link status until that version is received, also when an earlier
--   version was (the earlier receipt is older than the new send); a version being saved or refused (state saving) is not received.
--   Only done() moves wr_ftm.updated_at while the state is received (fail and pin change saving rows only).
-- Pages (Codex #296 3): 200 rows per lane. The first page (no lane) is task + link for To do, done for History, all for Team;
--   the rest come with lane + the last row the screen has (after_ms, after_key; after_lane for Team). page.lane echoes the lane,
--   so a screen can tell a server that does not page (it answers the first page with page.lane null).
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
revoke all on function public.wr_ftm_notices_put(jsonb),public.wr_ftm_notices(jsonb) from public,anon,authenticated;
grant execute on function public.wr_ftm_notices_put(jsonb),public.wr_ftm_notices(jsonb) to service_role;
notify pgrst, 'reload schema';
commit;
