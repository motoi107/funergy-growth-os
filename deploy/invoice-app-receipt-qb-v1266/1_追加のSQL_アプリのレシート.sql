-- アプリのレシート → QuickBooks（Moto さん 2026-12-09 20:54 HST「登録したらすぐ送る」・18:30 HST の 4「両方転送できるように、1/1 以降は FTM に絞る」）。
-- Run after 20261229090000_invoice_ftm_receipts.sql. Running it twice is the same as once. Nothing is sent by this file and the switch
-- stays off (app_receipt_qb.enabled false): a person turns it on and sets since (deploy/invoice-app-receipt-qb-v1266/手順.md).
--  * invoice_qb_send_context: an app receipt (invoice_files.source 'app', intake_status 'archived') goes without being read or posted,
--    and is not held by the QuickBooks start (its own window is since/until). Every other row as before. It is replaced only when it
--    is the version this file was written for (or already this one): otherwise nothing is changed.
do $$ declare v text; begin
 if to_regprocedure('public.invoice_ftm_status(jsonb)') is null then
  raise exception '先に 20261229090000_invoice_ftm_receipts.sql を流してください（この SQL はそのあとに流します）';
 end if;
 select md5(p.prosrc) into v from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'invoice_qb_send_context';
 if v is distinct from 'dff2f6f39e99268eb65a27eff2667113' and v is distinct from '0f51f3893325c91ad008ab831e912ac5' then
  raise exception 'invoice_qb_send_context が想定と違う（%）。何も変えずに止めた', v;
 end if;
end $$;

create or replace function public.invoice_qb_send_context(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare o public.invoice_qb_outbox; f public.invoice_files; q jsonb := public.invoice_setting('qb'); g public.invoice_gmail_auth; v_why text; m record;
begin
 select * into o from public.invoice_qb_outbox where id=(p->>'id')::uuid;
 if o.id is null or o.state <> 'sending' or o.reserved_by is distinct from p->>'owner' then return jsonb_build_object('ok', false, 'why', 'not_reserved'); end if;
 select * into f from public.invoice_files where id=o.file_id;
 select * into g from public.invoice_gmail_auth where id=1;
 -- always assigned (a record read in the CASE below must be), with nulls when this is not an invoice of several originals
 select * into m from public.invoice_qb_merges_of(array[o.file_id]) x where o.parts is not null and x.head_file=o.file_id;
 v_why := case
  when o.stop_requested_at is not null then 'recon_cancelled'
  when not coalesce((q->>'enabled')::boolean, false) then 'qb_off'
  when coalesce(q->>'route', '') <> 'invoice-intake' then 'route_changed'
  when o.to_address is distinct from q->>'to' then 'to_changed'
  when f.source <> 'app' and not coalesce(f.drive_created_at >= public.invoice_qb_since_at(), false) then 'before_since'
  -- アプリのレシート（20261231110000・Moto 2026-12-09「登録したらすぐ送る」）は読まず・反映せずに送る（archived）。ほかは反映したものだけ
  when f.intake_status <> case when f.source = 'app' then 'archived' else 'posted' end then 'not_posted'
  when o.parts is null and f.current_sha256 is distinct from o.sha256 then 'content_changed'
  when o.parts is not null and m.head_file is null then 'merge_changed'
  when o.parts is not null and m.why = 'part_changed' then 'content_changed'
  when o.parts is not null and m.composite is distinct from o.sha256 then 'merge_changed'
  when public.invoice_rename_waiting(f.id) then 'rename_waiting'
  when o.parts is not null and m.why is not null then m.why
  when g.id is null or g.status is distinct from 'ok' or g.refresh_token is null then 'gmail_not_ok'
  when g.account is null or lower(g.account) <> lower(coalesce(q->>'from','')) then 'sender_mismatch'
 end;
 if v_why is not null then return jsonb_build_object('ok', false, 'why', v_why); end if;
 return jsonb_build_object('ok', true, 'to', o.to_address, 'from', g.account, 'attempt_key', o.attempt_key, 'sha256', o.sha256,
  'reserved_at', o.reserved_at, 'file', jsonb_build_object('id', f.id, 'drive_file_id', f.drive_file_id, 'current_name', f.current_name, 'mime_type', f.mime_type,
   'size', (select v.size_bytes from public.invoice_file_versions v where v.file_id=f.id and v.sha256=o.sha256 limit 1)),
  -- the pages, in the order they are joined into one PDF (each one's content is checked against its sha256 before joining)
  'parts', (select jsonb_agg(jsonb_build_object('file_id', pf.id, 'drive_file_id', pf.drive_file_id, 'current_name', pf.current_name, 'mime_type', pf.mime_type,
     'sha256', e->>'sha256', 'part_no', (e->>'part_no')::int) order by (e->>'part_no')::int, pf.id)
   from jsonb_array_elements(o.parts) e join public.invoice_files pf on pf.id=(e->>'file_id')::uuid));
end $$;

-- ================================================================ アプリのレシート → QuickBooks（20261231110000・Moto 2026-12-09）
-- The receipts registered in the app (レシート管理: docType 'Receipt', saved by drive-sync in Drive) go to QuickBooks right after
-- they are registered (Moto 2026-12-09 20:54 HST「登録したらすぐ送る」), from Funergy＋'s Gmail, only those registered from the moment
-- this is switched on, until 2026-12-31 (from 1/1 only FTM, Moto 18:30 HST). No person confirms them first and nothing reads them:
-- the original is recorded as invoice_files source 'app' and intake_status 'archived' (like backfill: never read, posted, renamed,
-- filed or counted as a purchase) and queued in the same QuickBooks ledger (the same Gmail sender, sent-mail check, unknown lookup,
-- notices and screen). The worker finds them in the app's data (app_state spl_invoices_<store>) every run (5 minutes).
create table if not exists public.invoice_app_receipts(
 entry_id text primary key check (entry_id ~ '^inv[0-9]{13}'),
 store_id text not null,
 drive_file_id text not null unique,
 registered_at timestamptz not null,
 state text not null check (state in ('queued','skipped')),
 why text,
 file_id uuid unique references public.invoice_files(id),
 outbox_id uuid,
 created_at timestamptz not null default now()
);
alter table public.invoice_app_receipts enable row level security;
revoke all on public.invoice_app_receipts from public, anon, authenticated;
grant select, insert, update on public.invoice_app_receipts to service_role;

-- Off until a person turns it on; since: registered from then on (set when it is turned on); until: 2027-01-01 00:00 HST.
insert into public.invoice_settings(key, value) values ('app_receipt_qb', jsonb_build_object('enabled', false, 'since', null, 'until', '2027-01-01T10:00:00Z'))
on conflict (key) do nothing;

-- The app's receipts that wait: registered inside the window (the time in the entry's own number inv<ms>), with a Drive original,
-- not deleted, not handled yet (by entry or by original). Nothing while the switch, the ledger or the Gmail route is off.
create or replace function public.invoice_app_receipt_due(p jsonb) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 with s as (select public.invoice_setting('app_receipt_qb') s, public.invoice_setting('qb') q),
 w as (select nullif(s->>'since', '')::timestamptz since, nullif(s->>'until', '')::timestamptz until from s
       where coalesce((s->>'enabled')::boolean, false) and coalesce((q->>'enabled')::boolean, false) and coalesce(q->>'route', '') = 'invoice-intake'
         and coalesce(q->>'to', '') <> '' and nullif(s->>'since', '') is not null),
 e as (
  select distinct on (x->>'id') x->>'id' entry_id, x->>'storeId' store_id, x->>'driveFileId' drive_file_id, x->>'empName' emp_name,
   to_timestamp(substring(x->>'id' from 4 for 13)::bigint / 1000.0) registered_at
  from w, public.app_state a,
   lateral (select case when jsonb_typeof(a.value::jsonb) = 'object' and a.value::jsonb->>'__st' = '1' then a.value::jsonb->'v' else a.value::jsonb end v) j,   -- ::jsonb: the column may be json or jsonb
   lateral jsonb_array_elements(case when jsonb_typeof(j.v) = 'array' then j.v else '[]'::jsonb end) x
  where a.key like 'spl\_invoices\_%' and (a.updated_at is null or a.updated_at >= w.since)
   and jsonb_typeof(x) = 'object' and x->>'docType' = 'Receipt' and coalesce(x->>'_deleted', '') not in ('true', '1')
   and coalesce(x->>'id', '') ~ '^inv[0-9]{13}' and coalesce(x->>'driveFileId', '') ~ '^[A-Za-z0-9_-]{10,200}$' and coalesce(x->>'storeId', '') <> ''
  order by x->>'id', a.key)
 select coalesce(jsonb_agg(to_jsonb(z) order by z.entry_id), '[]'::jsonb) from (
  select e.* from e, w
  where e.registered_at >= w.since and (w.until is null or e.registered_at < w.until)
   and not exists(select 1 from public.invoice_app_receipts r where r.entry_id = e.entry_id or r.drive_file_id = e.drive_file_id)
  order by e.entry_id limit least(greatest(coalesce((p->>'limit')::int, 3), 1), 20)) z;
$$;

-- One receipt the worker read from Drive (its bytes' SHA-256), or one it could not use (p.skip: drive_missing, drive_no_access,
-- drive_trashed, unsupported_type, too_large). Recorded once per entry and per original; queued once per content and address
-- (the same picture registered twice goes once). The switch, the window, the ledger and the route are checked again here.
create or replace function public.invoice_app_receipt_put(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare s jsonb := public.invoice_setting('app_receipt_qb'); q jsonb := public.invoice_setting('qb'); r public.invoice_app_receipts;
 f public.invoice_files; o public.invoice_qb_outbox; v_entry text := p->>'entry_id'; v_drive text := p->>'drive_file_id'; v_store text := p->>'store_id';
 v_sha text := nullif(p->>'sha256', ''); v_reg timestamptz; v_skip text := nullif(p->>'skip', ''); k text;
begin
 if coalesce(v_entry, '') !~ '^inv[0-9]{13}' or coalesce(v_drive, '') !~ '^[A-Za-z0-9_-]{10,200}$' or coalesce(v_store, '') = '' then raise exception 'bad_value'; end if;
 if v_skip is not null and v_skip not in ('drive_missing','drive_no_access','drive_trashed','unsupported_type','too_large') then raise exception 'bad_value'; end if;
 if v_skip is null and coalesce(v_sha, '') !~ '^[0-9a-f]{64}$' then raise exception 'bad_value'; end if;
 perform pg_advisory_xact_lock(hashtext('invoice_app_receipt'));
 select * into r from public.invoice_app_receipts where entry_id = v_entry or drive_file_id = v_drive order by (entry_id = v_entry) desc limit 1;
 if r.entry_id is not null then return jsonb_build_object('state', r.state, 'why', r.why, 'already', true, 'outbox_id', r.outbox_id); end if;
 if not coalesce((s->>'enabled')::boolean, false) or nullif(s->>'since', '') is null or not coalesce((q->>'enabled')::boolean, false)
    or coalesce(q->>'route', '') <> 'invoice-intake' or coalesce(q->>'to', '') = '' then
  return jsonb_build_object('state', 'waiting', 'why', 'off');
 end if;
 v_reg := to_timestamp(substring(v_entry from 4 for 13)::bigint / 1000.0);
 if v_reg < (s->>'since')::timestamptz or (nullif(s->>'until', '') is not null and v_reg >= (s->>'until')::timestamptz) then v_skip := 'outside_window';
 elsif v_skip is not null then null;
 elsif not exists(select 1 from public.invoice_stores where store_id = v_store) then v_skip := 'store_unknown';
 elsif exists(select 1 from public.invoice_files where drive_file_id = v_drive) then v_skip := 'known_file';
 else
  k := 'qb-' || v_sha || '-' || md5(q->>'to');
  if exists(select 1 from public.invoice_qb_outbox where attempt_key = k) then v_skip := 'same_content'; end if;
 end if;
 if v_skip is not null then
  insert into public.invoice_app_receipts(entry_id, store_id, drive_file_id, registered_at, state, why) values (v_entry, v_store, v_drive, v_reg, 'skipped', v_skip);
  perform public.invoice_event(null, null, 'worker', 'app_receipt_skipped', jsonb_build_object('entry', v_entry, 'store', v_store, 'why', v_skip));
  return jsonb_build_object('state', 'skipped', 'why', v_skip);
 end if;
 insert into public.invoice_files(drive_file_id, store_id, source, original_name, current_name, mime_type, size_bytes, drive_created_at,
  drive_modified_at, drive_md5, parent_ids, submitter, current_sha256, intake_status)
 values (v_drive, v_store, 'app', coalesce(nullif(p->>'name', ''), v_drive), coalesce(nullif(p->>'name', ''), v_drive), nullif(p->>'mime_type', ''),
  (nullif(p->>'size', ''))::bigint, (nullif(p->>'created_time', ''))::timestamptz, (nullif(p->>'modified_time', ''))::timestamptz, nullif(p->>'md5', ''),
  coalesce(array(select jsonb_array_elements_text(case when jsonb_typeof(p->'parents') = 'array' then p->'parents' else '[]'::jsonb end)), '{}'),
  nullif(left(coalesce(p->>'emp_name', ''), 80), ''), v_sha, 'archived')
 returning * into f;
 insert into public.invoice_file_versions(file_id, sha256, drive_md5, size_bytes) values (f.id, v_sha, f.drive_md5, f.size_bytes);
 insert into public.invoice_qb_outbox(file_id, sha256, to_address, route, attempt_key) values (f.id, v_sha, q->>'to', 'invoice-intake', k) returning * into o;
 insert into public.invoice_app_receipts(entry_id, store_id, drive_file_id, registered_at, state, file_id, outbox_id) values (v_entry, v_store, v_drive, v_reg, 'queued', f.id, o.id);
 perform public.invoice_event(null, f.id, 'worker', 'qb_queued', jsonb_build_object('to', q->>'to', 'app_receipt', v_entry));
 return jsonb_build_object('state', 'queued', 'file_id', f.id, 'outbox_id', o.id);
end $$;

do $$ declare f text; begin
 foreach f in array array['invoice_app_receipt_due(jsonb)','invoice_app_receipt_put(jsonb)'] loop
  execute format('revoke all on function public.%s from public, anon, authenticated', f);
  execute format('grant execute on function public.%s to service_role', f);
 end loop;
end $$;
