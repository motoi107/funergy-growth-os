-- Install on the Funergy+ operations database. All transport is idle until start()
-- is called by the database owner. The employee role snapshot remains independent.
create schema if not exists ftm_departure;
revoke all on schema ftm_departure from public, anon, authenticated, service_role;
alter default privileges in schema ftm_departure revoke execute on functions from public;

create table if not exists ftm_departure.settings(
  singleton boolean primary key default true check(singleton), enabled_from timestamptz,
  line_group text
);
insert into ftm_departure.settings(singleton) values(true) on conflict do nothing;
create table if not exists ftm_departure.events(
  event_id uuid primary key default gen_random_uuid(), record_id text not null unique,
  employee text not null, employee_label text not null, actor uuid not null, last_work date not null,
  confirmed_at timestamptz not null default clock_timestamp(),
  state text not null default 'waiting' check(state in ('waiting','cancelled','stopped','already_stopped','review')),
  line_state text not null default 'none' check(line_state in ('none','ready','sent','review')),
  cancelled_in_flight boolean not null default false,
  stop_attempt timestamptz, stop_hash bytea, stop_taken boolean not null default false,
  line_first timestamptz, line_attempt timestamptz, ticket_hash bytea, ticket_taken boolean not null default false
);
create index if not exists ftm_departure_pending on ftm_departure.events(last_work) where state='waiting';
revoke all on all tables in schema ftm_departure from public,anon,authenticated,service_role;

-- Deliberately read no free-text reasons, payroll records or employee contacts.
create or replace function ftm_departure.records(p_id text) returns table(employee text,last_work text,status text,deleted boolean)
language sql stable set search_path='' as $$
  select r->>'empId',r->>'lastWorkDate',r->>'status',coalesce(r->'_deleted'='true'::jsonb,false)
  from public.app_state s cross join lateral jsonb_array_elements(
    case when jsonb_typeof(s.value)='array' then s.value else '[]'::jsonb end) r
  where (s.key like 'spl\_offboardings\_%' escape '\' or (s.key='offboardings' and not exists(
    select 1 from public.app_state split where split.key like 'spl\_offboardings\_%' escape '\'))) and r->>'id'=p_id
$$;

-- Bind the auditable employee and final date to a real HQ session at the normal
-- completion button, while its canonical record is still in progress. No backfill.
create or replace function public.ftm_confirm_retirement(p_record text,p_employee text,p_last_work_date date)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  uid uuid := auth.uid(); op text; me text; employee_label text; target_role text;
  existing ftm_departure.events%rowtype; permitted boolean;
begin
  if uid is null then raise exception using errcode='42501',message='manager_signin_required'; end if;
  if p_record is null or length(p_record) not between 1 and 180 or p_employee is null or length(p_employee) not between 1 and 120
     or p_last_work_date is null or not isfinite(p_last_work_date) then raise exception 'invalid_record'; end if;
  select m.role,m.emp_id into op,me from public.manager_auth m where m.user_id=uid;
  if coalesce(op,'') not in ('ceo','gm','am','office') or me is null or me=p_employee
    or not exists(select 1 from public.employees e where e.id=me and e.status='在籍'
                  and coalesce(e.data->>'osDisabled','false')<>'true')
    then raise exception using errcode='42501',message='manager_not_eligible'; end if;
  select e.name,lower(trim(coalesce(nullif(e.data->>'role',''),e.role,''))) into employee_label,target_role from public.employees e where e.id=p_employee;
  if not found or (op not in ('gm','ceo') and (target_role in ('ceo','gm') or exists(
    select 1 from public.manager_auth m where m.emp_id=p_employee and m.role in ('ceo','gm')) or exists(
    select 1 from public.employee_access_hold h where h.emp_id=p_employee and h.kind='manager' and h.prev->>'role' in ('ceo','gm'))))
    then raise exception using errcode='42501',message='target_not_eligible'; end if;
  perform pg_advisory_xact_lock(hashtextextended('ftm.departure.record:'||p_record,0));
  if not exists(select 1 from ftm_departure.settings where enabled_from is not null and enabled_from<=now()) then
    raise exception 'ftm_retirement_not_active'; end if;
  select * into existing from ftm_departure.events where record_id=p_record;
  if found then
    if existing.employee<>p_employee or existing.last_work<>p_last_work_date or existing.state='cancelled'
      then raise exception 'record_changed'; end if;
    return jsonb_build_object('ok',true);
  end if;
  select count(*)>0 and bool_and(coalesce(employee=p_employee and last_work=to_char(p_last_work_date,'YYYY-MM-DD')
                   and status='進行中' and not deleted,false)) into permitted from ftm_departure.records(p_record);
  if permitted is not true then raise exception 'offboarding_state_changed'; end if;
  insert into ftm_departure.events(record_id,employee,employee_label,actor,last_work)
    values(p_record,p_employee,coalesce(nullif(employee_label,''),p_employee),uid,p_last_work_date);
  return jsonb_build_object('ok',true);
end $$;
revoke all on function public.ftm_confirm_retirement(text,text,date) from public,anon,authenticated,service_role;
grant execute on function public.ftm_confirm_retirement(text,text,date) to authenticated;

-- Restoring and later retiring again must use a new approved offboarding record.
create or replace function ftm_departure.on_restored() returns trigger language plpgsql security definer set search_path='' as $$
begin
  update ftm_departure.events set state='cancelled' where employee=old.id and state='waiting';
  return new;
end $$;
drop trigger if exists ftm_departure_restore on public.employees;
create trigger ftm_departure_restore after update on public.employees
for each row when(old.status='退職' and new.status is distinct from '退職') execute function ftm_departure.on_restored();

-- Activation pins the real pre-verified group ID; changing a display label later
-- must never silently redirect employee information to another LINE group.
create or replace function ftm_departure.start(p_group text,p_from timestamptz) returns void
language plpgsql security invoker set search_path='' as $$
begin
  if p_group is null or p_group !~ '^C[0-9a-fA-F]{32}$' or p_from is null or not isfinite(p_from)
    or not exists(select 1 from public.bot_groups where group_id=p_group and enabled and all_stores and label='本部業務連絡GR')
    or not exists(select 1 from vault.secrets where name='ftm_departure_v1') then raise exception 'activation_not_ready'; end if;
  update ftm_departure.settings set enabled_from=p_from,line_group=p_group
    where singleton and enabled_from is null and p_from >= statement_timestamp()-interval '10 minutes';
  if not found and not exists(select 1 from ftm_departure.settings where enabled_from=p_from and line_group=p_group)
    then raise exception 'activation_conflict'; end if;
  perform cron.schedule('ftm-verified-departures','*/5 * * * *','select ftm_departure.tick()');
end $$;

create or replace function ftm_departure.due(p_event uuid default null) returns table(event_id uuid,employee text,last_work date,confirmed_at timestamptz)
language sql stable set search_path='' as $$
  select e.event_id,e.employee,e.last_work,e.confirmed_at from ftm_departure.events e
  join public.employees p on p.id=e.employee
  join ftm_departure.settings s on s.singleton
  where e.state='waiting' and (p_event is null or e.event_id=p_event) and e.confirmed_at>=s.enabled_from
    and e.last_work < (now() at time zone 'Pacific/Honolulu')::date
    and p.status='退職' and coalesce(p.data->>'osDisabled','false')='true'
    and (select count(*)>0 and bool_and(coalesce(r.employee=e.employee and r.last_work=to_char(e.last_work,'YYYY-MM-DD')
            and r.status='完了' and not r.deleted,false)) from ftm_departure.records(e.record_id) r)
    and (p_event is not null or e.stop_attempt is null or e.stop_attempt<now()-interval '7 minutes')
  order by e.confirmed_at,e.event_id limit 5
$$;

-- These private credentials never transit pg_net. Its wakeup contains only a
-- one-event ticket; the fixed Edge relay acknowledges using its own service role.
create or replace function public.ftm_departure_stop_claim(p_id uuid,p_ticket text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare e ftm_departure.events%rowtype; master_key text; stop_key text;
begin
  if p_ticket is null or length(p_ticket)<>64 then return null; end if;
  select decrypted_secret into strict master_key from vault.decrypted_secrets where name='ftm_master_sync_v1';
  select decrypted_secret into strict stop_key from vault.decrypted_secrets where name='ftm_departure_v1';
  if not(coalesce(master_key,'') ~ '^[a-f0-9]{64}$' and coalesce(stop_key,'') ~ '^[a-f0-9]{64}$') then raise exception 'transport_not_configured'; end if;
  update ftm_departure.events set stop_taken=true where event_id=p_id and not stop_taken
    and stop_attempt>now()-interval '5 minutes' and stop_hash=extensions.digest(p_ticket,'sha256')
    and exists(select 1 from ftm_departure.due(p_id)) returning * into e;
  if not found then return null; end if;
  return jsonb_build_object('masterKey',master_key,'stopKey',stop_key,'eventId',e.event_id,
    'employeeId',e.employee,'effectiveDate',to_char(e.last_work+1,'YYYY-MM-DD'),
    'confirmedAt',floor(extract(epoch from e.confirmed_at)*1000)::bigint);
end $$;

create or replace function public.ftm_departure_stop_finish(p_id uuid,p_ticket text,p_employee text,p_result text)
returns void language plpgsql security definer set search_path='' as $$
begin
  if p_result is null or p_result not in ('stopped','already_stopped','review') or p_ticket is null or length(p_ticket)<>64 then return; end if;
  update ftm_departure.events set cancelled_in_flight=(state='cancelled'),state=p_result,line_state='ready',stop_hash=null
   where event_id=p_id and employee=p_employee and stop_taken and stop_hash=extensions.digest(p_ticket,'sha256')
   and state in ('waiting','cancelled');
end $$;
revoke all on function public.ftm_departure_stop_claim(uuid,text),public.ftm_departure_stop_finish(uuid,text,text,text)
  from public,anon,authenticated,service_role;
grant execute on function public.ftm_departure_stop_claim(uuid,text),public.ftm_departure_stop_finish(uuid,text,text,text)
  to service_role;

-- This one-event ticket authorizes only a precommitted LINE delivery for the
-- pinned group. The Edge function holds the existing LINE channel credential.
create or replace function ftm_departure.dispatch_line() returns void language plpgsql set search_path='' as $$
declare e record; ticket text;
begin
  update ftm_departure.events set line_state='review' where line_state='ready' and line_first<=now()-interval '23 hours';
  for e in select event_id from ftm_departure.events where line_state='ready'
       and (line_attempt is null or line_attempt<now()-interval '7 minutes') order by confirmed_at limit 5 for update skip locked loop
    ticket:=encode(extensions.gen_random_bytes(32),'hex');
    update ftm_departure.events set line_first=coalesce(line_first,now()),line_attempt=now(),
      ticket_hash=extensions.digest(ticket,'sha256'),ticket_taken=false where event_id=e.event_id;
    perform net.http_post(url:='https://tgbhgxzehzeouopklhje.supabase.co/functions/v1/ftm-departure-line',
      headers:=jsonb_build_object('Content-Type','application/json','X-FTM-Delivery',ticket),
      body:=jsonb_build_object('action','line','eventId',e.event_id),timeout_milliseconds:=20000);
  end loop;
end $$;

create or replace function public.ftm_departure_line_claim(p_id uuid,p_ticket text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare e ftm_departure.events%rowtype; g text;
begin
  if p_ticket is null or length(p_ticket)<>64 then return null; end if;
  select b.group_id into g from ftm_departure.settings s join public.bot_groups b on b.group_id=s.line_group
    where s.enabled_from is not null and b.label='本部業務連絡GR' and b.enabled and b.all_stores;
  if g is null then return null; end if;
  update ftm_departure.events set ticket_taken=true where event_id=p_id and line_state='ready' and not ticket_taken
    and line_attempt>now()-interval '5 minutes' and line_first>now()-interval '23 hours'
    and ticket_hash=extensions.digest(p_ticket,'sha256') returning * into e;
  if not found then return null; end if;
  return jsonb_build_object('groupId',g,'employeeLabel',e.employee_label,'outcome',e.state,'lastWorkDate',e.last_work,'cancelledInFlight',e.cancelled_in_flight);
end $$;

create or replace function public.ftm_departure_line_finish(p_id uuid,p_ticket text,p_result text) returns void
language plpgsql security definer set search_path='' as $$
begin
  if p_result is null or p_result not in ('sent','review') or length(p_ticket)<>64 then return; end if;
  update ftm_departure.events set line_state=p_result,ticket_hash=null where event_id=p_id and line_state='ready'
    and ticket_taken and ticket_hash=extensions.digest(p_ticket,'sha256');
end $$;
revoke all on function public.ftm_departure_line_claim(uuid,text),public.ftm_departure_line_finish(uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.ftm_departure_line_claim(uuid,text),public.ftm_departure_line_finish(uuid,text,text) to service_role;
revoke all on all functions in schema ftm_departure from public,anon,authenticated,service_role;

do $setup$
begin
  if not exists(select 1 from vault.secrets where name='ftm_departure_v1') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32),'hex'),'ftm_departure_v1','FTM verified offboarding transport');
  end if;
end $setup$;

-- The original role-snapshot sync continues on its existing independent cron.
create or replace function ftm_departure.tick() returns void language plpgsql set search_path='' as $$
declare e record; ticket text;
begin
  if not exists(select 1 from ftm_departure.settings where enabled_from<=now())
    or not pg_try_advisory_xact_lock(hashtextextended('ftm.departure.send',0)) then return; end if;
  update ftm_departure.events ev set state='cancelled' where ev.state='waiting'
    and exists(select 1 from ftm_departure.records(ev.record_id) r where r.deleted or r.status='取消');
  for e in select event_id from ftm_departure.due() loop
    ticket:=encode(extensions.gen_random_bytes(32),'hex');
    update ftm_departure.events set stop_hash=extensions.digest(ticket,'sha256'),stop_taken=false,stop_attempt=now()
      where event_id=e.event_id and state='waiting';
    if found then
       perform net.http_post(url:='https://tgbhgxzehzeouopklhje.supabase.co/functions/v1/ftm-departure-line',
         headers:=jsonb_build_object('Content-Type','application/json','X-FTM-Delivery',ticket),
         body:=jsonb_build_object('action','stop','eventId',e.event_id),timeout_milliseconds:=20000);
    end if;
  end loop;
  perform ftm_departure.dispatch_line();
end $$;
revoke all on function ftm_departure.tick() from public,anon,authenticated,service_role;
