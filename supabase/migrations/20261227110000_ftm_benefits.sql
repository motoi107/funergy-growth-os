-- One private, append-only receipt per approved FTM application. Legacy name-keyed
-- records remain read-only. Public clients cannot read receipts, dates, or the bridge.
begin;
create schema if not exists ftm_benefits_private;
revoke all on schema ftm_benefits_private from public, anon, authenticated;
create table if not exists ftm_benefits_private.receipts (
 request_id text primary key,
 employee_id text not null,
 approved_at timestamptz not null,
 days jsonb not null check (jsonb_typeof(days)='array')
);
create table if not exists ftm_benefits_private.days (
 request_id text not null references ftm_benefits_private.receipts(request_id),
 employee_id text not null,
 day date not null,
 kind text not null check (kind in ('regular_off','pto','sick','holiday','birthday')),
 units numeric not null check (units in (0.5,1)),
 primary key(employee_id, day)
);
alter table ftm_benefits_private.receipts enable row level security;
alter table ftm_benefits_private.days enable row level security;
revoke all on all tables in schema ftm_benefits_private from public, anon, authenticated;

-- career_settings is the dated source of truth. grade_hist reduces S to a G
-- number and drops Prep periods, so it cannot establish an S/Prep assignment.
create or replace function ftm_benefits_private.grade_context(e public.employees)
returns jsonb language sql stable set search_path=pg_catalog,pg_temp as $$
 select jsonb_build_object('id',e.id::text,'title',coalesce(nullif(e.data->>'title',''),e.title),
   'role',coalesce(nullif(e.data->>'role',''),e.role),
   'confirmedGrade',(select grade from public.wr_people where emp_id=e.id::text),'hire',coalesce(nullif(e.data->>'hireDate',''),
       (select value->(e.id::text)->>'hireDate' from public.app_state where key='growth_karte')),
   'resign',e.data->>'resignDate','history',coalesce((select value->(e.id::text)->'recs'
       from public.app_state where key='grade_hist'),'[]'::jsonb),
   'periods',coalesce((select jsonb_agg(jsonb_build_object('starts',r.starts,'ends',r.ends,'system',r.system,
       'grade',r.grade,'check',r.needs_check)) from public.career_settings r where r.emp_id=e.id::text and r.status='active'),'[]'::jsonb),
   'hasPeriods',exists(select 1 from public.career_settings where emp_id=e.id::text) or
       exists(select 1 from public.career_settings_migrated where emp_id=e.id::text),
   'assignments',coalesce((select jsonb_object_agg(r.period,jsonb_build_object('system',r.system,'grade',r.grade))
       from public.csq4_assign r where r.emp_id=e.id::text),'{}'::jsonb))
$$;

create or replace function ftm_benefits_private.person(p_emp text)
returns jsonb language plpgsql stable set search_path=pg_catalog,pg_temp as $$
declare
 e public.employees; verified public.wr_people; nm text; result jsonb;
begin
 select * into e from public.employees where id::text=p_emp;
 select * into verified from public.wr_people where emp_id=p_emp;
 nm := coalesce(nullif(e.name,''),e.data->>'name');
 -- Never trust an editable employees.name alone as the owner of legacy records.
 if e.id is null or public.wr_emp_out(e) or verified.emp_id is null or nm is null
    or nm<>verified.name or nm='' or coalesce(nullif(e.data->>'name',''),nm)<>nm
    or exists(select 1 from public.wr_people where emp_id<>p_emp and name=nm)
    or exists(select 1 from public.employees x where x.id::text<>p_emp and (x.name=nm or x.data->>'name'=nm))
    or exists(select 1 from public.employee_field_log l where l.field in ('name','col:name')
       and ((l.emp_id=p_emp and l.old_value #>> '{}' <> nm and l.old_value #>> '{}' <> '')
          or (l.emp_id<>p_emp and (l.old_value #>> '{}'=nm or l.new_value #>> '{}'=nm)))) then
   raise exception 'identity_unavailable';
 end if;
 result:=ftm_benefits_private.grade_context(e)||jsonb_build_object('name',nm);
 return result;
end $$;

create or replace function ftm_benefits_private.grade(p jsonb, day date)
returns text language plpgsql immutable set search_path=pg_catalog,pg_temp as $$
declare g text; title text:=p->>'title'; n int; first_rec jsonb; matches jsonb; setting jsonb; q text;
begin
 if day is null or day < nullif(p->>'hire','')::date or day > nullif(p->>'resign','')::date then return null; end if;
 if (p->>'hasPeriods')::boolean then
  select jsonb_agg(r) into matches from jsonb_array_elements(p->'periods') r where
    (r->>'starts')::date<=day and (r->>'ends' is null or (r->>'ends')::date>=day);
  if coalesce(jsonb_array_length(matches),0)<>1 then return null; end if;
  setting:=matches->0;
 elsif p->'assignments'<>'{}'::jsonb then
  q:=to_char(day,'YYYY-"Q"Q');
  setting:=p->'assignments'->q;
  if setting is null and exists(select 1 from jsonb_object_keys(p->'assignments') k where k<q) then return null; end if;
 end if;
 if setting is not null then
  if setting->>'system'='PREP' then return 'PREP'; end if;
  if coalesce((setting->>'check')::boolean,false) then return null; end if;
  if (setting->>'system'='G' and setting->>'grade' ~ '^G[1-6]$')
    or (setting->>'system' in ('S_CHEF','S_OFFICE') and setting->>'grade' ~ '^S[1-6]$') then return setting->>'grade'; end if;
  return null;
 end if;
 -- Unmigrated staff without an assignment retain the legacy G grade route.
 if title in ('Prep','Prep Specialist') then return 'PREP'; end if;
 -- ghTimeline: a start record applies on d, a promotion on d+1.
 select r->>'g' into g from jsonb_array_elements(p->'history') r
 where r->>'g' ~ '^G[1-6](-P)?$' and (r->>'d')::date + (case when r->'start'='true'::jsonb then 0 else 1 end) <= day
 order by (r->>'d')::date desc, coalesce(r->'start'='true'::jsonb,false), r->>'at' desc limit 1;
 if g is null then
  select r into first_rec from jsonb_array_elements(p->'history') r where r->>'g' ~ '^G[1-6](-P)?$'
  order by (r->>'d')::date, coalesce(r->'start'='true'::jsonb,false) desc, r->>'at' limit 1;
  if coalesce(first_rec->'start'<>'true'::jsonb,true) then g:=nullif(first_rec->>'from',''); end if;
 end if;
 if g ~ '^G[1-6](-P)?$' then return g; end if;
 -- empGrade: recognized title wins over role (wr_grade itself takes the greater).
 if title in ('Crew','Office Crew','Office Staff') then n:=1;
 elsif public.wr_grade(title,'')>1 then n:=public.wr_grade(title,'');
 elsif p->>'role' in ('gm','am','g4','chef','sl','g2','crew','office_crew') then n:=public.wr_grade('',p->>'role');
 else return null;
 end if;
 -- The legacy employee title/role is editable outside the secure career system.
 -- Do not elevate it above the last manager-confirmed grade.
 if n>=3 and (p->>'confirmedGrade')::integer is distinct from n then return null; end if;
 return 'G'||n::text;
end $$;

create or replace function ftm_benefits_private.eligible(p jsonb, day date)
returns boolean language sql immutable set search_path=pg_catalog,pg_temp as $$
 select coalesce(ftm_benefits_private.grade(p,day) ~ '^[GS][3-6]$',false)
$$;

create or replace function ftm_benefits_private.legacy(nm text)
returns setof jsonb language sql stable set search_path=pg_catalog,pg_temp as $$
 with part as (
   select r from public.app_state s cross join lateral jsonb_array_elements(s.value) r where s.key='spl_my_vacations_'||nm
 ), combined as (
   select r from part union all
   select old.item from public.app_state s cross join lateral jsonb_array_elements(s.value) old(item) where s.key='my_vacations'
   and old.item->>'employee'=nm and not exists(select 1 from part p where p.r->>'id'=old.item->>'id' or (old.item->>'id' is null and p.r=old.item))
 )
 select r from combined where r->>'employee'=nm and coalesce(r->>'_deleted','false')<>'true'
$$;

create or replace function ftm_benefits_private.balances(p jsonb, yr integer, at_day date default (now() at time zone 'Pacific/Honolulu')::date)
returns jsonb language sql stable set search_path=pg_catalog,pg_temp as $$
 with types(k, label, base, kind, ord) as (values
  ('paid','有給休暇',5,'pto',1),('sick','傷病休暇',3,'sick',2),('holiday','祝日休暇',5,'holiday',3),
  ('birthday','バースデー',1,'birthday',4),('bereavement','忌引き',3,'',5),('maternity','出産',3,'',6),('marriage','結婚',2,'',7)),
 yrmap as (
  select coalesce((select value from public.app_state where key='spl_benefit_adjust_'||yr),
    (select value->yr::text from public.app_state where key='benefit_adjust')) adj,
    (select value->yr::text->(p->>'name') from public.app_state where key='benefit_manual') man,
    ftm_benefits_private.eligible(p,at_day) eligible
 ), v as materialized (select r from ftm_benefits_private.legacy(p->>'name') r where left(r->>'startDate',4)=yr::text),
 amounts as (
  select t.*, m.eligible, coalesce(((case when m.adj->'__st'='1'::jsonb then m.adj->'v' else m.adj end)->(p->>'name')->>k)::numeric,0) adj,
   coalesce((m.man->k->>'d')::numeric,0) manual,
   coalesce(l.used,0)+coalesce(f.used,0) used, coalesce(l.pending,0) pending
  from types t cross join yrmap m
  cross join lateral (select sum(units) filter(where status='承認') used, sum(units) filter(where status='申請中') pending from (
    select r->>'status' status, case when jsonb_typeof(r->'breakdown')='object' then (r->'breakdown'->>label)::numeric
    when r->>'type'=label then greatest(0,(r->>'endDate')::date-(r->>'startDate')::date+1)::numeric end units from v
  ) a) l
  cross join lateral (select sum(d.units) used from ftm_benefits_private.days d where d.employee_id=p->>'id' and d.kind=t.kind
   and d.day>=make_date(yr,1,1) and d.day<make_date(yr+1,1,1)) f
 ), rows as (select *, (case when eligible then base else 0 end)+adj granted, used+manual total from amounts)
 select jsonb_build_object('employeeId',p->>'id','year',yr,'eligible',(select eligible from yrmap),'asOf',now(),
  'balances',coalesce(jsonb_agg(jsonb_build_object('key',k,'granted',granted,'used',total,'pending',pending,'remaining',granted-total)
   order by ord) filter(where eligible or adj<>0 or total<>0 or pending<>0),'[]'::jsonb)) from rows
$$;

create or replace function public.ftm_benefits_op(body jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
 op text:=body->>'operation'; emp text:=body->>'employeeId'; rid text:=body->>'requestId'; person jsonb;
 candidate jsonb; days jsonb; d date; start_day date; end_day date; paid boolean; holiday boolean;
 approved timestamptz; prior ftm_benefits_private.receipts; yr int;
begin
 if emp is null or length(emp) not between 1 and 64 then raise exception 'invalid_request'; end if;
 if op not in ('balance','validate','recordApproval') or op is null then raise exception 'invalid_request'; end if;
 if op='recordApproval' then
  if rid is null or rid !~ '^[a-zA-Z0-9:_-]{1,128}$' or coalesce(body->>'approvedAt','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T.*(Z|[+-][0-9]{2}:[0-9]{2})$' then raise exception 'invalid_request'; end if;
  approved:=(body->>'approvedAt')::timestamptz;
  perform pg_advisory_xact_lock(hashtextextended('ftm:req:'||rid,0));
  perform pg_advisory_xact_lock(hashtextextended('ftm:emp:'||emp,0));
 end if;
 person:=ftm_benefits_private.person(emp);
 if op='balance' then
  if jsonb_typeof(body->'year') is distinct from 'number' or body->>'year' !~ '^[0-9]{4}$' then raise exception 'invalid_request'; end if;
  yr:=(body->>'year')::int;
  if yr not between 2000 and 2100 then raise exception 'invalid_request'; end if;
  return ftm_benefits_private.balances(person,yr);
 end if;
 if jsonb_typeof(body->'days') is distinct from 'array' or jsonb_array_length(body->'days') not between 1 and 366 then raise exception 'invalid_request'; end if;
 for candidate in select value from jsonb_array_elements(body->'days') loop
  if jsonb_typeof(candidate) is distinct from 'object' or coalesce(candidate->>'date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or coalesce(candidate->>'type','') not in ('regular_off','pto','sick','holiday','birthday')
    or coalesce(candidate->'units','null'::jsonb) not in ('0.5'::jsonb,'1'::jsonb) then raise exception 'invalid_request'; end if;
  d:=(candidate->>'date')::date;
  if d not between date '2000-01-01' and date '2100-12-31' then raise exception 'invalid_request'; end if;
 end loop;
 select jsonb_agg(jsonb_build_object('date',v->>'date','type',v->>'type','units',v->'units') order by v->>'date'),
   min((v->>'date')::date), max((v->>'date')::date), bool_or(v->>'type'='pto'), bool_or(v->>'type'='holiday')
 into days,start_day,end_day,paid,holiday from jsonb_array_elements(body->'days') v;
 if (select count(distinct v->>'date') from jsonb_array_elements(days) v)<>jsonb_array_length(days) then raise exception 'invalid_request'; end if;
 if op='recordApproval' then
  select * into prior from ftm_benefits_private.receipts where request_id=rid;
  if found then
   if prior.employee_id<>emp or prior.approved_at<>approved or prior.days<>days then raise exception 'request_conflict'; end if;
   return jsonb_build_object('recorded',true,'requestId',rid,'employeeId',emp);
  end if;
 end if;
 if not ftm_benefits_private.eligible(person,(now() at time zone 'Pacific/Honolulu')::date)
    or exists(select 1 from jsonb_array_elements(days) v where not ftm_benefits_private.eligible(person,(v->>'date')::date))
 then raise exception 'ineligible'; end if;
 if paid and holiday then raise exception 'paid_holiday_conflict'; end if;
 if exists(select 1 from ftm_benefits_private.legacy(person->>'name') v where v->>'status' in ('申請中','承認')
   and (v->>'startDate')::date<=end_day+1 and (v->>'endDate')::date>=start_day-1
   and ((paid and (v->>'type'='祝日休暇' or (v->'breakdown'->>'祝日休暇')::numeric>0))
     or (holiday and (v->>'type'='有給休暇' or (v->'breakdown'->>'有給休暇')::numeric>0)))) then raise exception 'paid_holiday_conflict'; end if;
 if exists(select 1 from ftm_benefits_private.days x where x.employee_id=emp and x.day between start_day-1 and end_day+1
    and ((paid and x.kind='holiday') or (holiday and x.kind='pto'))) then raise exception 'paid_holiday_conflict'; end if;
 if exists(select 1 from jsonb_array_elements(days) v where exists(select 1 from ftm_benefits_private.days x
    where x.employee_id=emp and x.day=(v->>'date')::date) or exists(select 1 from ftm_benefits_private.legacy(person->>'name') l
    where l->>'status' in ('申請中','承認') and (v->>'date')::date between (l->>'startDate')::date and (l->>'endDate')::date)) then raise exception 'date_conflict'; end if;
 if op='validate' then return jsonb_build_object('valid',true,'employeeId',emp); end if;
 insert into ftm_benefits_private.receipts values(rid,emp,approved,days);
 insert into ftm_benefits_private.days select rid,emp,(v->>'date')::date,v->>'type',(v->>'units')::numeric from jsonb_array_elements(days) v;
 return jsonb_build_object('recorded',true,'requestId',rid,'employeeId',emp);
end $$;
revoke all on function public.ftm_benefits_op(jsonb) from public,anon,authenticated;
grant execute on function public.ftm_benefits_op(jsonb) to service_role;
-- Writes from older Plus clients still go through app_state. Serialize changed
-- active leave dates against FTM approval and reject overlaps in either order.
create or replace function ftm_benefits_private.guard_legacy() returns trigger language plpgsql
security definer set search_path=pg_catalog,pg_temp as $$
declare old_rows jsonb := '[]'; r jsonb; emp text; start_day date; end_day date;
begin
 if jsonb_typeof(new.value)<>'array' then return new; end if;
 if tg_op='UPDATE' then
  if new.value=old.value then return new; end if;
  if jsonb_typeof(old.value)='array' then old_rows:=old.value; end if;
 end if;
 -- Stable lock ordering for a legacy root row containing several people.
 for r,emp in select v,c.emp_id from jsonb_array_elements(new.value) v
     join public.wr_people c on c.name=v->>'employee'
     where v->>'status' in ('承認','申請中') and coalesce(v->>'_deleted','false')<>'true'
     and not exists(select 1 from jsonb_array_elements(old_rows) o where o=v)
     order by c.emp_id loop
   perform pg_advisory_xact_lock(hashtextextended('ftm:emp:'||emp,0));
   start_day:=(r->>'startDate')::date; end_day:=(r->>'endDate')::date;
   if exists(select 1 from ftm_benefits_private.days f where f.employee_id=emp and
       (f.day between start_day and end_day or (f.day between start_day-1 and end_day+1 and (
          (f.kind='pto' and (r->>'type'='祝日休暇' or (r->'breakdown'->>'祝日休暇')::numeric>0)) or
          (f.kind='holiday' and (r->>'type'='有給休暇' or (r->'breakdown'->>'有給休暇')::numeric>0)))))) then
    raise exception 'date_conflict';
   end if;
 end loop;
 return new;
end $$;
drop trigger if exists ftm_benefits_guard_legacy on public.app_state;
create trigger ftm_benefits_guard_legacy before insert or update of value on public.app_state
 for each row when (new.key='my_vacations' or starts_with(new.key,'spl_my_vacations_'))
 execute function ftm_benefits_private.guard_legacy();

create or replace function ftm_benefits_private.self_balance(emp text, yr integer, requested_day date)
returns jsonb language plpgsql stable set search_path=pg_catalog,pg_temp as $$
begin
 if yr is null or yr not between 2000 and 2100 or (requested_day is not null and extract(year from requested_day)<>yr) then
   raise exception 'invalid_request';
 end if;
 return ftm_benefits_private.balances(ftm_benefits_private.person(emp),yr,coalesce(requested_day,(now() at time zone 'Pacific/Honolulu')::date));
end $$;

-- Existing PIN sign-in verifies a signed, stable ID before invoking this service-only RPC.
create or replace function public.wr_ftm_benefits_self(p jsonb) returns jsonb language sql stable security definer set search_path=pg_catalog,pg_temp as $$
 select ftm_benefits_private.self_balance(p->>'emp_id',(p->>'year')::integer,(p->>'day')::date)
$$;
revoke all on function public.wr_ftm_benefits_self(jsonb) from public,anon,authenticated;
grant execute on function public.wr_ftm_benefits_self(jsonb) to service_role;

create or replace function public.ftm_benefits_manager_id() returns text language plpgsql stable security definer set search_path=pg_catalog,pg_temp as $$
declare emp text;
begin
 select e.id::text into strict emp from public.manager_auth a join public.employees e on e.id::text=a.emp_id::text
   where a.user_id=auth.uid() and a.role in ('ceo','gm','office') and not public.wr_emp_out(e);
 return emp;
exception when no_data_found or too_many_rows then raise insufficient_privilege;
end $$;
revoke all on function public.ftm_benefits_manager_id() from public,anon,authenticated;

create or replace function public.ftm_benefits_manager_self(p_year integer,p_day date default null) returns jsonb language sql stable security definer set search_path=pg_catalog,pg_temp as $$
 select ftm_benefits_private.self_balance(public.ftm_benefits_manager_id(),p_year,p_day)
$$;
-- Only HR sees other people's aggregate units. No dates, reasons, or notes.
create or replace function public.ftm_benefits_hr_year(p_year integer)
returns table(employee_id text,kind text,used numeric,grade text) language plpgsql stable security definer set search_path=pg_catalog,pg_temp as $$
begin
 perform public.ftm_benefits_manager_id();
 if p_year not between 2000 and 2100 then raise exception 'invalid_request'; end if;
 return query select e.id::text,'grade'::text,0::numeric,ftm_benefits_private.grade(ftm_benefits_private.grade_context(e),(now() at time zone 'Pacific/Honolulu')::date)
   from public.employees e where not public.wr_emp_out(e)
 union all select d.employee_id,d.kind,sum(d.units),null::text from ftm_benefits_private.days d
 where d.day>=make_date(p_year,1,1) and d.day<make_date(p_year+1,1,1) and d.kind<>'regular_off'
 group by d.employee_id,d.kind;
end $$;
revoke all on function public.ftm_benefits_hr_year(integer),public.ftm_benefits_manager_self(integer,date) from public,anon;
grant execute on function public.ftm_benefits_hr_year(integer),public.ftm_benefits_manager_self(integer,date) to authenticated;
commit;
