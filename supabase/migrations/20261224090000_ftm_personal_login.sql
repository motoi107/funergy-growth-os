-- Private storage for first-party FTM employee sign-in. Depends on the existing
-- device/passkey migrations (dl_emp and dl_pk_is_mgr).
begin;
create schema if not exists ftm_login_private;
revoke all on schema ftm_login_private from public, anon, authenticated;
create table if not exists ftm_login_private.attempts (
  state text primary key, receipt text not null, verifier text not null, expires timestamptz not null
);
create index if not exists ftm_login_attempt_expiry on ftm_login_private.attempts(expires);
create table if not exists ftm_login_private.sessions (
  hash text primary key, subject text not null, employee text not null, binding text not null,
  expires timestamptz not null, active boolean not null default true
);
create table if not exists ftm_login_private.marks (
  mark text primary key, session text not null references ftm_login_private.sessions(hash), expires timestamptz not null
);
create index if not exists ftm_login_mark_session on ftm_login_private.marks(session);
create or replace function public.ftm_login_op(op text,p jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  a ftm_login_private.attempts;
  s ftm_login_private.sessions;
  e jsonb;
  m ftm_login_private.marks;
  cutoff timestamptz;
  mg record;
begin
  if op='employee' then
    e:=public.dl_emp(p->>'employee');
    if e is null or (e->>'out') is distinct from 'false' or nullif(e->>'name','') is null then return null; end if;
    return jsonb_build_object('kind',case when public.dl_pk_is_mgr(p->>'employee') then 'manager' else 'staff' end,'name',e->>'name');
  elsif op='manager' then
    -- Who may send the FTM connection check: an email sign-in (Supabase Auth user) registered in manager_auth
    -- whose linked employee is in service. Nothing else is read.
    if coalesce(p->>'user','') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then return null; end if;
    select ma.role::text as role, ma.emp_id::text as emp into mg from public.manager_auth ma where ma.user_id::text = lower(p->>'user') limit 1;
    if not found or mg.role is null then return null; end if;
    if mg.emp is not null then
      e:=public.dl_emp(mg.emp);
      if e is null or (e->>'out') is distinct from 'false' then return null; end if;
    end if;
    return jsonb_build_object('role',mg.role,'emp',mg.emp);
  elsif op='client_key' then
    -- The FTM connection key (32 random bytes as 64 lowercase hex), made inside the database with
    --   select vault.create_secret(encode(extensions.gen_random_bytes(32),'hex'),'ftm_plus_login_v1','FTM personal sign-in client key');
    -- and kept apart from the calendar and employee-master keys. Only the service role (the Edge Function) reads it.
    return jsonb_build_object('key',(select ds.decrypted_secret from vault.decrypted_secrets ds where ds.name='ftm_plus_login_v1' limit 1));
  elsif op='begin' then
    perform pg_advisory_xact_lock(774731,1);
    delete from ftm_login_private.attempts where expires <= now();
    delete from ftm_login_private.marks where expires < now()-interval '1 hour';
    delete from ftm_login_private.sessions x where (not x.active or x.expires<=now())
      and not exists(select 1 from ftm_login_private.marks m1 where m1.session=x.hash);
    if (select count(*) from ftm_login_private.attempts)>=2048 then raise exception 'capacity'; end if;
    insert into ftm_login_private.attempts values(p->>'state',p->>'receipt',p->>'verifier',least(to_timestamp((p->>'expires')::bigint/1000.0),now()+interval '5 minutes'));
    return 'true'::jsonb;
  elsif op='take' then
    delete from ftm_login_private.attempts where state=p->>'state' and receipt=p->>'receipt' and expires>now() returning * into a;
    if not found then return null; end if;
    return jsonb_build_object('verifier',a.verifier);
  elsif op='session_new' then
    insert into ftm_login_private.sessions(hash,subject,employee,binding,expires)
      values (p->>'hash',p->>'subject',p->>'employee',p->>'binding',least(to_timestamp((p->>'expires')::bigint/1000.0),now()+interval '8 hours'));
    return 'true'::jsonb;
  elsif op='logout' then
    update ftm_login_private.sessions set active=false where hash=p->>'hash';
    return 'true'::jsonb;
  elsif op='mark' then
    select * into strict s from ftm_login_private.sessions where hash=p->>'hash' and expires>now() and active for update;
    cutoff:=least(s.expires,to_timestamp((p->>'expires')::bigint/1000.0));
    insert into ftm_login_private.marks(mark,session,expires) values(p->>'mark',s.hash,cutoff)
      on conflict(mark) do update set expires=excluded.expires where ftm_login_private.marks.session=excluded.session;
    if not found then raise exception 'mark_collision'; end if;
    return 'true'::jsonb;
  elsif op='session' then
    select * into s from ftm_login_private.sessions where hash=p->>'hash';
    if not found then return null; end if;
    cutoff:=s.expires;
  elsif op='mark_lookup' then
    select * into m from ftm_login_private.marks where mark=p->>'mark';
    if not found then return null; end if;
    select * into strict s from ftm_login_private.sessions where hash=m.session;
    cutoff:=least(m.expires,s.expires);
  else raise exception 'unknown_operation';
  end if;
  return jsonb_build_object('subject',s.subject,'employee',s.employee,'binding',s.binding,
    'expires',floor(extract(epoch from cutoff)*1000)::bigint,'active',s.active);
end $$;
revoke all on function public.ftm_login_op(text,jsonb) from public, anon, authenticated;
grant execute on function public.ftm_login_op(text,jsonb) to service_role;
commit;
