-- 試験用：本番の「売上と予算の行を守る SQL」（financial_web_private・financial_web_commit）の写し（2026-12-23 に本番を読んで写した形。データは無い）。
-- 本番の元の SQL はこのリポジトリに無いため、予算を正式な値に書く試験（tests/approval-cleanup-v1278*.mjs）だけがこれを使う。
create schema if not exists financial_web_private;
create table financial_web_private.settings(singleton boolean not null default true primary key check (singleton), web_ready boolean not null default false);
create table financial_web_private.protected_keys(key text not null primary key, enabled boolean not null default false);
create table financial_web_private.ledger(request_id uuid not null primary key, caller_role text not null, caller_subject text not null, request_body jsonb not null,
 before_values jsonb not null, after_values jsonb not null, acknowledgement jsonb not null, committed_at timestamptz not null default clock_timestamp());
create table financial_web_private.operations(backend_pid integer not null, transaction_id bigint not null, request_id uuid not null, caller_role text not null, caller_subject text not null,
 request_body jsonb not null, before_values jsonb not null, versions jsonb not null, primary key (backend_pid, transaction_id, request_id));
create table financial_web_private.permits(backend_pid integer not null, transaction_id bigint not null, request_id uuid not null, key text not null, old_exists boolean not null, old_value jsonb,
 old_updated_at timestamptz, new_value jsonb not null, new_updated_at timestamptz not null, consumed boolean not null default false, primary key (backend_pid, transaction_id, key));
insert into financial_web_private.settings values (true, true);
insert into financial_web_private.protected_keys(key, enabled) select p || s, true from unnest(array['daily_actuals_','spl_budgets_v2_']) p
 cross join unnest(array['F01','F02','F03','F03-G','F04-A','F04-K','F04-P','F05','F06','F07']) s;
grant usage on schema financial_web_private to anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION financial_web_private.actor()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_role text := pg_catalog.current_setting('role', true);
  v_claims jsonb;
  v_subject text;
begin
  if v_role is null or v_role not in ('anon','authenticated','service_role') then
    raise exception using errcode = '42501', message = 'financial_guard_role_required';
  end if;
  begin
    v_claims := coalesce(nullif(pg_catalog.current_setting('request.jwt.claims', true), ''), '{}')::jsonb;
  exception when invalid_text_representation then
    raise exception using errcode = '42501', message = 'financial_guard_identity_invalid';
  end;
  if pg_catalog.jsonb_typeof(v_claims) <> 'object'
      or (v_claims ? 'sub' and pg_catalog.jsonb_typeof(v_claims -> 'sub') <> 'string') then
    raise exception using errcode = '42501', message = 'financial_guard_identity_invalid';
  end if;
  v_subject := coalesce(v_claims ->> 'sub', '');
  if pg_catalog.length(v_subject) > 256 then
    raise exception using errcode = '42501', message = 'financial_guard_identity_invalid';
  end if;
  return pg_catalog.jsonb_build_object('role', v_role, 'subject', v_subject);
end;
$function$;

CREATE OR REPLACE FUNCTION financial_web_private.prepare(p_request_id uuid, p_action text, p_store text, p_expected jsonb, p_writes jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '2s'
AS $function$
declare
  v_actor jsonb := financial_web_private.actor();
  v_keys text[];
  v_input_keys text[];
  v_shape text[];
  v_key text;
  v_input jsonb;
  v_prior financial_web_private.ledger%rowtype;
  v_value jsonb;
  v_at timestamptz;
  v_expected_at timestamptz;
  v_next_at timestamptz;
  v_exists boolean;
  v_before jsonb := '{}'::jsonb;
  v_versions jsonb := '{}'::jsonb;
  v_ready boolean;
  v_count integer;
begin
  if p_request_id is null or p_request_id = '00000000-0000-0000-0000-000000000000'::uuid
      or p_store is null or p_store not in ('F01','F02','F03','F03-G','F04-A','F04-K','F04-P','F05','F06','F07') then
    raise exception using errcode = '22023', message = 'financial_guard_invalid_request';
  end if;
  case p_action
    when 'daily-actual.save' then v_keys := array['daily_actuals_' || p_store, 'spl_budgets_v2_' || p_store];
    when 'daily-memo.save' then v_keys := array['daily_actuals_' || p_store];
    when 'budget-month.save' then v_keys := array['spl_budgets_v2_' || p_store];
    else raise exception using errcode = '22023', message = 'financial_guard_invalid_action';
  end case;
  if pg_catalog.jsonb_typeof(p_expected) is distinct from 'object'
      or pg_catalog.jsonb_typeof(p_writes) is distinct from 'object'
      or pg_catalog.octet_length(p_expected::text) + pg_catalog.octet_length(p_writes::text) > 16000000 then
    raise exception using errcode = '22023', message = 'financial_guard_invalid_payload';
  end if;
  select pg_catalog.array_agg(k order by k) into v_input_keys from pg_catalog.jsonb_object_keys(p_expected) as keys(k);
  if v_input_keys is distinct from v_keys then
    raise exception using errcode = '22023', message = 'financial_guard_expected_keys_mismatch';
  end if;
  select pg_catalog.array_agg(k order by k) into v_input_keys from pg_catalog.jsonb_object_keys(p_writes) as keys(k);
  if v_input_keys is distinct from v_keys then
    raise exception using errcode = '22023', message = 'financial_guard_write_keys_mismatch';
  end if;
  foreach v_key in array v_keys loop
    if p_expected -> v_key <> 'null'::jsonb then
      if pg_catalog.jsonb_typeof(p_expected -> v_key) <> 'object' then
        raise exception using errcode = '22023', message = 'financial_guard_invalid_expected';
      end if;
      select pg_catalog.array_agg(k order by k) into v_shape
        from pg_catalog.jsonb_object_keys(p_expected -> v_key) as keys(k);
      if v_shape is distinct from array['updated_at','value']
          or pg_catalog.jsonb_typeof(p_expected -> v_key -> 'updated_at') <> 'string'
          or (p_expected -> v_key ->> 'updated_at') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$' then
        raise exception using errcode = '22023', message = 'financial_guard_invalid_expected';
      end if;
      begin
        v_expected_at := (p_expected -> v_key ->> 'updated_at')::timestamptz;
      exception when invalid_datetime_format or datetime_field_overflow then
        raise exception using errcode = '22023', message = 'financial_guard_invalid_version';
      end;
      if not pg_catalog.isfinite(v_expected_at) then
        raise exception using errcode = '22023', message = 'financial_guard_invalid_version';
      end if;
    end if;
    if v_key = 'daily_actuals_' || p_store then
      if pg_catalog.jsonb_typeof(p_writes -> v_key) <> 'object' then
        raise exception using errcode = '22023', message = 'financial_guard_invalid_actuals';
      end if;
    else
      if pg_catalog.jsonb_typeof(p_writes -> v_key) <> 'array' then
        raise exception using errcode = '22023', message = 'financial_guard_invalid_budget';
      end if;
      if pg_catalog.jsonb_array_length(p_writes -> v_key) <> 1
          or pg_catalog.jsonb_typeof(p_writes -> v_key -> 0) <> 'object'
          or p_writes -> v_key -> 0 ->> 'storeId' is distinct from p_store then
        raise exception using errcode = '22023', message = 'financial_guard_invalid_budget';
      end if;
    end if;
  end loop;
  v_input := pg_catalog.jsonb_build_object('role', v_actor ->> 'role', 'subject', v_actor ->> 'subject',
    'action', p_action, 'store', p_store, 'expected', p_expected, 'writes', p_writes);
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('financial_web_commit:' || p_request_id::text, 0));
  select * into v_prior from financial_web_private.ledger where request_id = p_request_id;
  if found then
    if v_prior.request_body is distinct from v_input then
      raise exception using errcode = '22023', message = 'financial_guard_request_id_reused';
    end if;
    return v_prior.acknowledgement;
  end if;
  -- Keep activation stable for the duration of this transaction. The reviewed
  -- Web can use exact CAS before activation; old writers are not excluded until
  -- protection is enabled. Native capability checks must remain stricter.
  select web_ready into v_ready from financial_web_private.settings where singleton for share;
  if not found then
    raise exception using errcode = 'P0001', message = 'financial_guard_configuration_missing';
  end if;
  perform key from financial_web_private.protected_keys where key = any(v_keys) order by key for share;
  select count(*) into v_count from financial_web_private.protected_keys where key = any(v_keys);
  if v_count <> pg_catalog.cardinality(v_keys) then
    raise exception using errcode = 'P0001', message = 'financial_guard_configuration_missing';
  end if;
  -- The helper locks/verifies canonical rows but NEVER writes business data.
  -- The caller's SECURITY INVOKER executor must still pass normal RLS/grants.
  perform key from public.app_state where key = any(v_keys) order by key for update;
  foreach v_key in array v_keys loop
    select value, updated_at into v_value, v_at from public.app_state where key = v_key;
    v_exists := found;
    if p_expected -> v_key = 'null'::jsonb then
      if v_exists then
        raise exception using errcode = 'PT409', message = 'financial_guard_version_conflict';
      end if;
      v_before := v_before || pg_catalog.jsonb_build_object(v_key, null);
    else
      v_expected_at := (p_expected -> v_key ->> 'updated_at')::timestamptz;
      if not v_exists or v_at is null or not pg_catalog.isfinite(v_at) or v_at is distinct from v_expected_at
          or coalesce(v_value, 'null'::jsonb) is distinct from p_expected -> v_key -> 'value' then
        raise exception using errcode = 'PT409', message = 'financial_guard_version_conflict';
      end if;
      v_before := v_before || pg_catalog.jsonb_build_object(v_key,
        pg_catalog.jsonb_build_object('value', v_value, 'updated_at', v_at));
    end if;
    v_next_at := greatest(pg_catalog.clock_timestamp(), v_at + interval '1 microsecond');
    v_versions := v_versions || pg_catalog.jsonb_build_object(v_key, v_next_at);
    insert into financial_web_private.permits(backend_pid, transaction_id, request_id, key,
      old_exists, old_value, old_updated_at, new_value, new_updated_at)
      values (pg_catalog.pg_backend_pid(), pg_catalog.txid_current(), p_request_id, v_key,
        v_exists, v_value, v_at, p_writes -> v_key, v_next_at);
  end loop;
  insert into financial_web_private.operations(backend_pid, transaction_id, request_id,
    caller_role, caller_subject, request_body, before_values, versions)
    values (pg_catalog.pg_backend_pid(), pg_catalog.txid_current(), p_request_id,
      v_actor ->> 'role', v_actor ->> 'subject', v_input, v_before, v_versions);
  return pg_catalog.jsonb_build_object('status', 'prepared', 'request_id', p_request_id, 'versions', v_versions);
end;
$function$;

CREATE OR REPLACE FUNCTION financial_web_private.enforce()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_protected boolean;
  v_keys text[];
  v_config record;
  v_count integer := 0;
  v_permit financial_web_private.permits%rowtype;
  v_actor jsonb;
  v_operation financial_web_private.operations%rowtype;
begin
  if tg_op = 'TRUNCATE' then
    select pg_catalog.array_agg(prefix || store order by prefix || store) into v_keys
      from pg_catalog.unnest(array['daily_actuals_','spl_budgets_v2_']) as prefixes(prefix)
      cross join pg_catalog.unnest(array['F01','F02','F03','F03-G','F04-A','F04-K','F04-P','F05','F06','F07']) as stores(store);
  elsif tg_op = 'INSERT' then
    v_keys := array[new.key];
  elsif tg_op = 'DELETE' then
    v_keys := array[old.key];
  else
    v_keys := array[old.key,new.key];
  end if;
  select coalesce(pg_catalog.array_agg(distinct k order by k),array[]::text[]) into v_keys
    from pg_catalog.unnest(v_keys) as keys(k)
    where k ~ '^(daily_actuals_|spl_budgets_v2_)(F01|F02|F03|F03-G|F04-A|F04-K|F04-P|F05|F06|F07)$';
  v_protected := false;
  -- DML already holds a table write lock. Never wait here for an activation
  -- that holds configuration locks and is draining that table: NOWAIT fails
  -- closed instead. A preactivation REPEATABLE READ snapshot also cannot lock
  -- a configuration row changed since its snapshot (PostgreSQL raises 40001).
  for v_config in select key,enabled from financial_web_private.protected_keys
      where key = any(v_keys) order by key for share nowait loop
    v_count := v_count + 1;
    v_protected := v_protected or v_config.enabled;
  end loop;
  if v_count <> pg_catalog.cardinality(v_keys) then
    raise exception using errcode = 'P0001', message = 'financial_guard_configuration_missing';
  end if;
  if tg_op = 'TRUNCATE' then
    if v_protected then
      raise exception using errcode = 'P0001', message = 'financial_guard_protocol_required';
    end if;
    return null;
  end if;
  if tg_op = 'DELETE' then
    if v_protected then
      raise exception using errcode = 'P0001', message = 'financial_guard_protocol_required';
    end if;
    return old;
  end if;
  if v_protected and tg_op = 'UPDATE' and old.key is distinct from new.key then
    raise exception using errcode = 'P0001', message = 'financial_guard_key_change_blocked';
  end if;
  -- Even while protection is disabled, reviewed writes must consume their exact
  -- permits so finish() can prove the invoker writes actually happened. Only a
  -- write without a permit may take the legacy compatibility path.
  select * into v_permit from financial_web_private.permits
    where backend_pid = pg_catalog.pg_backend_pid() and transaction_id = pg_catalog.txid_current()
      and key = new.key and not consumed;
  if not found then
    if v_protected then
      raise exception using errcode = 'P0001', message = 'financial_guard_protocol_required';
    end if;
    return new;
  end if;
  if tg_op = 'UPDATE' and old.key is distinct from new.key then
    raise exception using errcode = 'P0001', message = 'financial_guard_key_change_blocked';
  end if;
  select * into v_operation from financial_web_private.operations
    where backend_pid = pg_catalog.pg_backend_pid() and transaction_id = pg_catalog.txid_current()
      and request_id = v_permit.request_id;
  if not found then
    raise exception using errcode = 'P0001', message = 'financial_guard_protocol_required';
  end if;
  v_actor := financial_web_private.actor();
  if v_operation.caller_role is distinct from v_actor ->> 'role'
      or v_operation.caller_subject is distinct from v_actor ->> 'subject'
      or new.value is distinct from v_permit.new_value or new.updated_at is distinct from v_permit.new_updated_at then
    raise exception using errcode = 'P0001', message = 'financial_guard_permit_mismatch';
  end if;
  if tg_op = 'INSERT' then
    if v_permit.old_exists then
      raise exception using errcode = '40001', message = 'financial_guard_version_conflict';
    end if;
  elsif not v_permit.old_exists or old.value is distinct from v_permit.old_value
      or old.updated_at is distinct from v_permit.old_updated_at then
    raise exception using errcode = '40001', message = 'financial_guard_version_conflict';
  end if;
  update financial_web_private.permits set consumed = true
    where backend_pid = v_permit.backend_pid and transaction_id = v_permit.transaction_id and key = v_permit.key;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION financial_web_private.finish(p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor jsonb := financial_web_private.actor();
  v_operation financial_web_private.operations%rowtype;
  v_permit financial_web_private.permits%rowtype;
  v_after jsonb := '{}'::jsonb;
  v_ack jsonb;
  v_value jsonb;
  v_at timestamptz;
  v_count integer := 0;
begin
  select * into v_operation from financial_web_private.operations
    where backend_pid = pg_catalog.pg_backend_pid() and transaction_id = pg_catalog.txid_current() and request_id = p_request_id;
  if not found or v_operation.caller_role is distinct from v_actor ->> 'role'
      or v_operation.caller_subject is distinct from v_actor ->> 'subject' then
    raise exception using errcode = '42501', message = 'financial_guard_not_prepared';
  end if;
  for v_permit in select * from financial_web_private.permits
      where backend_pid = pg_catalog.pg_backend_pid() and transaction_id = pg_catalog.txid_current()
        and request_id = p_request_id order by key loop
    v_count := v_count + 1;
    if not v_permit.consumed then
      raise exception using errcode = 'PT409', message = 'financial_guard_write_verification_failed';
    end if;
    select value,updated_at into v_value,v_at from public.app_state where key = v_permit.key;
    if not found or v_value is distinct from v_permit.new_value or v_at is distinct from v_permit.new_updated_at then
      raise exception using errcode = 'PT409', message = 'financial_guard_write_verification_failed';
    end if;
    v_after := v_after || pg_catalog.jsonb_build_object(v_permit.key,
      pg_catalog.jsonb_build_object('value',v_value,'updated_at',v_at));
  end loop;
  if v_count <> (select count(*) from pg_catalog.jsonb_object_keys(v_operation.versions)) then
    raise exception using errcode = 'PT409', message = 'financial_guard_write_verification_failed';
  end if;
  v_ack := pg_catalog.jsonb_build_object('status','committed','request_id',p_request_id,
    'action',v_operation.request_body ->> 'action','store_id',v_operation.request_body ->> 'store',
    'versions',v_operation.versions);
  insert into financial_web_private.ledger(request_id,caller_role,caller_subject,request_body,
    before_values,after_values,acknowledgement)
    values(p_request_id,v_operation.caller_role,v_operation.caller_subject,v_operation.request_body,
      v_operation.before_values,v_after,v_ack);
  delete from financial_web_private.permits where backend_pid = pg_catalog.pg_backend_pid()
    and transaction_id = pg_catalog.txid_current() and request_id = p_request_id;
  delete from financial_web_private.operations where backend_pid = pg_catalog.pg_backend_pid()
    and transaction_id = pg_catalog.txid_current() and request_id = p_request_id;
  return v_ack;
end;
$function$;

CREATE OR REPLACE FUNCTION public.financial_web_commit(p_request_id uuid, p_action text, p_store text, p_expected jsonb, p_writes jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
 SET lock_timeout TO '2s'
AS $function$
declare
  v_prepared jsonb;
  v_key text;
  v_at timestamptz;
  v_written_value jsonb;
  v_written_at timestamptz;
begin
  v_prepared := financial_web_private.prepare(p_request_id,p_action,p_store,p_expected,p_writes);
  if v_prepared ->> 'status' = 'committed' then return v_prepared; end if;
  for v_key in select k from pg_catalog.jsonb_object_keys(p_writes) as keys(k) order by k loop
    v_at := (v_prepared -> 'versions' ->> v_key)::timestamptz;
    if p_expected -> v_key = 'null'::jsonb then
      begin
        insert into public.app_state as s(key,value,updated_at) values(v_key,p_writes -> v_key,v_at)
          returning s.value,s.updated_at into v_written_value,v_written_at;
      exception when unique_violation then
        raise exception using errcode = 'PT409', message = 'financial_guard_version_conflict';
      end;
    else
      update public.app_state as s set value = p_writes -> v_key,updated_at = v_at
        where s.key = v_key and s.updated_at = (p_expected -> v_key ->> 'updated_at')::timestamptz
          and coalesce(s.value,'null'::jsonb) = p_expected -> v_key -> 'value'
        returning s.value,s.updated_at into v_written_value,v_written_at;
      if not found then
        raise exception using errcode = 'PT409', message = 'financial_guard_write_refused';
      end if;
    end if;
    if v_written_value is distinct from p_writes -> v_key or v_written_at is distinct from v_at then
      raise exception using errcode = 'PT409', message = 'financial_guard_write_verification_failed';
    end if;
  end loop;
  -- Verifies final values after all row/statement triggers and writes one audit
  -- receipt. Any exception rolls back every business write and private permit.
  return financial_web_private.finish(p_request_id);
end;
$function$;

create trigger financial_web_guard_write before insert or delete or update on public.app_state for each row execute function financial_web_private.enforce();
grant execute on all functions in schema financial_web_private to anon, authenticated, service_role;
grant execute on function public.financial_web_commit(uuid, text, text, jsonb, jsonb) to anon, authenticated, service_role;
