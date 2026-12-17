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
create or replace function public.wr_ftm_notices(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path=pg_catalog,pg_temp as $$
declare actor jsonb:=public.wr_actor(p); result jsonb;
begin
 if coalesce(actor->>'role','') not in ('gm','office') then return '{"rows":[],"todo":0}'::jsonb; end if;
 with allowed as materialized (
  select n.*,e.name as requester_name,
     n.state in ('pending','attention','sending') or (n.kind='receipt' and n.state='received'
       and n.changed_ms>=extract(epoch from now()-interval '24 hours')*1000) as active
  from ftm_benefits_private.inbox n left join public.employees e on e.id::text=n.employee
  where (actor->>'role'='gm' or n.kind='receipt') and n.state<>'forwarded'
   and not (n.kind in ('gas','reimburse') and n.state='sending'
        and exists (select 1 from public.wr_ftm f where f.ftm_id=n.ticket and f.wr_id is not null))
 ), page as (
   select * from allowed where case p->>'tab' when 'todo' then active when 'history' then not active when 'team' then true else false end
   order by active desc, changed_ms desc, ticket limit 500
 )
 select jsonb_build_object('todo',(select count(*) from allowed where state in ('pending','attention')),
   'rows',coalesce((select jsonb_agg(jsonb_build_object('code',left(ticket,8),'at',changed_ms,'kind',kind,
    'state',state,'requester_name',requester_name) order by active desc,changed_ms desc,ticket) from page),'[]'::jsonb)) into result;
 return result;
end $$;
revoke all on function public.wr_ftm_notices_put(jsonb),public.wr_ftm_notices(jsonb) from public,anon,authenticated;
grant execute on function public.wr_ftm_notices_put(jsonb),public.wr_ftm_notices(jsonb) to service_role;
notify pgrst, 'reload schema';
commit;
