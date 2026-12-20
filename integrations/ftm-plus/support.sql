-- Dedicated FTM transport. No grants to web, PostgREST or employee accounts.
create schema if not exists ftm_support_int;
revoke all on schema ftm_support_int from public,anon,authenticated,service_role;
alter default privileges in schema ftm_support_int revoke execute on functions from public;
create table if not exists ftm_support_int.settings(singleton boolean primary key default true check(singleton), start_at timestamptz not null default now(),verified_at timestamptz);
alter table ftm_support_int.settings add column if not exists enabled boolean not null default false;
alter table ftm_support_int.settings add column if not exists activated_at timestamptz;
insert into ftm_support_int.settings(singleton) values(true) on conflict do nothing;
create table if not exists ftm_support_int.outbox(event_key text primary key, body jsonb not null, created_at timestamptz not null default now(), delivered_at timestamptz);
create index if not exists ftm_outbound_pending on ftm_support_int.outbox(created_at) where delivered_at is null;
create table if not exists ftm_support_int.requests(id bigint primary key, sent_at timestamptz not null default now(), requested_keys text[] not null default '{}');
create table if not exists ftm_support_int.case_versions(id uuid primary key, status_version integer not null);
-- Installation alone never scans cases, sends a heartbeat, or installs a scheduled job.
create or replace function ftm_support_int.set_enabled(p_enabled boolean) returns void
language plpgsql security invoker set search_path=pg_catalog,pg_temp as $activate$
declare cutoff timestamptz;
begin
  if p_enabled is null then raise exception 'enabled_required'; end if;
  perform pg_advisory_xact_lock(hashtextextended('funergy.ftm.support.delivery',0));
  cutoff:=clock_timestamp();
  update ftm_support_int.settings set enabled=p_enabled,
    start_at=case when p_enabled and activated_at is null then cutoff else start_at end,
    activated_at=case when p_enabled then coalesce(activated_at,cutoff) else activated_at end
    where singleton;
end;
$activate$;

create or replace function ftm_support_int.store_room(p_store text) returns text
language sql immutable strict parallel safe set search_path=pg_catalog as $map$
  select case p_store when 'F01' then 'store-toriton' when 'F02' then 'store-tenkichi'
    when 'F04-K' then 'store-totoya-kaimuki' when 'F04-P' then 'store-totoya-piikoi'
    when 'F04-A' then 'store-totoya-aiea' when 'F05' then 'store-marujuu' when 'F06' then 'store-lala' end;
$map$;

create or replace function ftm_support_int.complete_report(
  p_event text, p_actor text, p_actor_name text, p_room text,
  p_case_ids uuid[], p_text text, p_category text, p_reported_room text, p_store_room text
) returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $body$
declare
  c public.bot_cases%rowtype;
  locked_id uuid;
  receipt_id bigint;
  receipt_key text;
  request_data jsonb;
  prior jsonb;
  decision jsonb;
  result jsonb;
  results jsonb := '[]'::jsonb;
begin
  if coalesce(length(p_event),0) not between 1 and 180
      or coalesce(length(p_actor),0) not between 1 and 200
      or coalesce(length(trim(p_actor_name)),0) not between 1 and 120
      or coalesce(length(p_room),0) not between 1 and 200
      or coalesce(length(trim(p_text)),0) not between 1 and 4000
      or coalesce(cardinality(p_case_ids),0) not between 1 and 20
      or array_position(p_case_ids,null::uuid) is not null
      or p_category is null or p_category not in ('labor','finance')
      or coalesce(length(trim(p_reported_room)),0) not between 1 and 200
      or (p_reported_room <> p_room and p_store_room is null)
      or p_room is distinct from ('support-'||p_category) then
    raise exception 'invalid_report' using errcode='22023';
  end if;
  receipt_key := 'ftm:complete:' || p_event;
  request_data := jsonb_build_object('ftm_actor',p_actor,'ftm_room',p_room,
    'case_ids',to_jsonb(p_case_ids),'category',p_category,'text',p_text);
  if p_reported_room<>p_room or p_store_room is not null then
    request_data:=request_data||jsonb_strip_nulls(jsonb_build_object('reported_room',p_reported_room,'store_room',p_store_room));
  end if;
  insert into public.bot_events(event_key,kind,data) values(receipt_key,'ftm_completion_received',request_data)
  on conflict(event_key) do nothing returning id into receipt_id;
  if receipt_id is null then
    select data into prior from public.bot_events where event_key=receipt_key and kind='ftm_completion_received';
    if prior is null or (prior-'results')<>request_data or not (prior?'results') then
      raise exception 'event_conflict' using errcode='22023';
    end if;
    return jsonb_build_object('duplicate',true,'results',prior->'results');
  end if;
  -- Acquire locks in a stable order even if concurrent reporters list IDs in another order.
  perform matched.id from public.bot_cases matched where matched.id=any(p_case_ids) order by matched.id for update;
  for locked_id in select distinct id from unnest(p_case_ids) as ids(id) order by id loop
    select b.* into c from public.bot_cases b join public.store_config s on s.store_id=b.store_id and s.active
    where b.id=locked_id and (p_store_room is null or ftm_support_int.store_room(b.store_id)=p_store_room) and (
      (p_category='labor' and b.kind='labor') or
      (p_category='finance' and (b.kind='unpaid' or (b.kind='void' and b.payload->>'scope'='payment')))
    );
    if not found then
      result := jsonb_build_object('id',locked_id,'error','not_found');
    elsif c.status='done' then
      result := jsonb_build_object('id',c.id,'code',c.code,'status','done','already_closed',true);
    else
      decision := jsonb_build_object('type','ftm_reported','action','completed','note',trim(p_text),
        'actor',trim(p_actor_name),'ftm_user',p_actor,'ftm_room',p_reported_room,'ftm_lane',p_category,'at',now());
      update public.bot_cases set status='done', closed_at=now(), due_date=null, updated_at=now(), version=version+1,
        payload=(coalesce(payload,'{}'::jsonb)-'returned'-'verification') ||
          jsonb_build_object('response',decision,'closure',decision)
      where id=c.id returning * into c;
      insert into public.bot_events(case_id,kind,data)
        values(c.id,'case_completed',decision||jsonb_build_object('event',receipt_key,'status','done'));
      result := jsonb_build_object('id',c.id,'code',c.code,'status','done','version',c.version);
    end if;
    results:=results||jsonb_build_array(result);
  end loop;
  update public.bot_events set data=request_data||jsonb_build_object('results',results) where id=receipt_id;
  return jsonb_build_object('results',results);
end;
$body$;

-- Keep existing direct callers and their original idempotency keys valid.
create or replace function ftm_support_int.complete_report(
  p_event text,p_actor text,p_actor_name text,p_room text,p_case_ids uuid[],p_text text,p_category text
) returns jsonb language sql security invoker set search_path=pg_catalog,pg_temp as $legacy$
  select ftm_support_int.complete_report(p_event,p_actor,p_actor_name,p_room,p_case_ids,p_text,p_category,p_room,null);
$legacy$;

create or replace function ftm_support_int.tick() returns void language plpgsql security invoker
set search_path=pg_catalog,pg_temp as $ftm$
declare
  response_row record; reply jsonb; item jsonb; result jsonb; cas record; lane text;
  events jsonb; keys text[]; request_id bigint; secret text; receipt_key text; mapped text;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('funergy.ftm.support.delivery',0)) then return; end if;
  if not exists(select 1 from ftm_support_int.settings where singleton and enabled and activated_at is not null) then return; end if;
  -- A request can be retried safely after an outage on either side. Acknowledgements
  -- can mark only events carried by that exact HTTPS request as delivered.
  for response_row in select q.id,q.requested_keys,r.status_code,r.content from ftm_support_int.requests q
    join net._http_response r on r.id=q.id order by q.id limit 15 loop
    if response_row.status_code between 200 and 299 then
      begin reply:=response_row.content::jsonb; exception when invalid_text_representation then reply:=null; end;
      if jsonb_typeof(reply->'accepted')='array' and jsonb_typeof(reply->'reports')='array' then
        update ftm_support_int.settings set verified_at=clock_timestamp() where singleton;
        update ftm_support_int.outbox set delivered_at=now() where delivered_at is null and event_key=any(response_row.requested_keys)
          and event_key in(select jsonb_array_elements_text(reply->'accepted'));
        for item in select value from jsonb_array_elements(reply->'reports') limit 40 loop
          lane:=case item->>'room' when 'support-labor' then 'labor' when 'support-finance' then 'finance' end;
          if lane is null or coalesce(item->>'id','') !~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'
            or coalesce(item->>'key','') !~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' then continue; end if;
          receipt_key:='receipt:'||(item->>'key');
          if exists(select 1 from ftm_support_int.outbox where event_key=receipt_key) then continue;end if;
          -- Reports can refer only to canonical cases previously exported into FTM.
          if not exists(select 1 from ftm_support_int.case_versions where id=(item->>'id')::uuid) then continue;end if;
          result:=ftm_support_int.complete_report(item->>'key',item->>'reporter',left(coalesce(nullif(item->>'actor_name',''),item->>'reporter'),120),
            item->>'room',array[(item->>'id')::uuid],item->>'report',lane,
            coalesce(item->>'reportedRoom',item->>'room'),item->>'storeRoom')->'results'->0;
          mapped:=case when result ? 'error' then 'not_found' when coalesce((result->>'already_closed')::boolean,false) then 'already_closed' else 'done' end;
          insert into ftm_support_int.outbox(event_key,body) values(receipt_key,jsonb_build_object(
            'key',receipt_key,'kind','receipt','lane',lane,'reportKey',item->>'key','result',mapped,'id',item->>'id','code',result->>'code','time',clock_timestamp()))
          on conflict do nothing;
        end loop;
      end if;
    end if;
    delete from ftm_support_int.requests where id=response_row.id;
  end loop;
  -- Initial deployment starts with newly created cases; an existing LINE backlog is never broadcast.
  for cas in select c.id,c.code,c.legacy_code,c.kind,c.store_id,c.status,c.business_date,c.created_at,c.updated_at,
    c.status_version,s.name as store_name,left(c.subject,250) as subject
    from public.bot_cases c join public.store_config s on s.store_id=c.store_id and s.active
    left join ftm_support_int.case_versions v on v.id=c.id
    where c.created_at >= (select start_at from ftm_support_int.settings where singleton)
      and (c.kind in ('labor','unpaid') or (c.kind='void' and c.payload->>'scope'='payment'))
      and (v.id is null or v.status_version<>c.status_version)
    order by c.created_at,c.id limit 60 loop
    lane:=case when cas.kind='labor' then 'labor' else 'finance' end;
    receipt_key:='case:'||cas.id||':'||cas.status_version;
    insert into ftm_support_int.outbox(event_key,body)
    values(receipt_key,jsonb_build_object('key',receipt_key,'id',cas.id,'code',cas.code,'legacy',cas.legacy_code,'lane',lane,
      'caseType',cas.kind,'storeRoom',ftm_support_int.store_room(cas.store_id),'storeName',cas.store_name,
      'kind',case when cas.status='done' then 'done' else 'case' end,'time',cas.updated_at,
      'title',concat_ws(' · ',cas.store_name,cas.business_date,case cas.kind when 'labor' then '勤怠修正' when 'unpaid' then '未収確認' else '決済取消確認' end,cas.subject)))
    on conflict do nothing;
    insert into ftm_support_int.case_versions(id,status_version) values(cas.id,cas.status_version)
      on conflict(id) do update set status_version=excluded.status_version;
  end loop;
  delete from ftm_support_int.requests where sent_at<now()-interval '2 hours';
  delete from ftm_support_int.outbox where delivered_at<now()-interval '30 days';
  if exists(select 1 from ftm_support_int.requests where sent_at>now()-interval '50 seconds') then return; end if;
  select coalesce(jsonb_agg(x.body order by x.created_at,x.event_key),'[]'::jsonb),coalesce(array_agg(x.event_key),'{}'::text[])
   into events,keys from(select body,event_key,created_at from ftm_support_int.outbox where delivered_at is null order by created_at,event_key limit 30)x;
  select decrypted_secret into strict secret from vault.decrypted_secrets where name='ftm_support_transport_v1';
  select net.http_post(url:='https://ftm-crew.m-kubota1984.chatgpt.site/api/support/bridge',
      headers:=jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||secret),
      body:=jsonb_build_object('events',events),timeout_milliseconds:=25000) into request_id;
  insert into ftm_support_int.requests(id,requested_keys) values(request_id,keys);
end;
$ftm$;
revoke all on all tables in schema ftm_support_int from public,anon,authenticated,service_role;
revoke all on all functions in schema ftm_support_int from public,anon,authenticated,service_role;
