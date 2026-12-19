-- アプリのレシート → QuickBooks（Moto さん 2026-12-09 20:54 HST「登録したらすぐ送る」・18:30 HST の 4「両方転送できるように、1/1 以降は FTM に絞る」）。
-- Run after 20261229090000_invoice_ftm_receipts.sql. Running it twice is the same as once. Nothing is sent by this file and the switch
-- stays off (app_receipt_qb.enabled false): a person turns it on and sets since (deploy/invoice-app-receipt-qb-v1266/手順.md).
--  * invoice_qb_send_context: an app receipt (invoice_files.source 'app', intake_status 'archived') goes without being read or posted,
--    and is not held by the QuickBooks start (its own window is since/until); it goes only while the receipt, as the app keeps it now,
--    is still on that original (else app_superseded / app_entry_deleted: set aside, never sent). Every other row as before. It is
--    replaced only when it is the version this file was written for (or already this one): otherwise nothing is changed.
--  * Codex 2026-12-10T17:16Z (#281): P1 the original must be the app's own upload of that receipt in that store (else not sent);
--    P1 a picture sent again goes (its earlier original's failure is not carried over; after one already sent it goes as a correction, 訂正_);
--    P2 one original that Drive or Storage does not answer waits alone (retry, next_at); P2 a receipt is its store and its number.
--  * Codex 2026-12-18 (#281, a561d664): P1 each picture of a receipt keeps its version (gen), the amount when it was queued (note) and the
--    pictures it replaces (replaces); the newest picture QuickBooks has is the one to keep, an older one found to have gone later is history
--    (invoice_app_receipt_chain: the notices and accounting's list say the same); P2 a notice that cannot be made never undoes the ledger's
--    "sent" (it waits on its row: notices_due, made again by invoice_app_receipt_notice_flush).
do $$ declare v text; begin
 if to_regprocedure('public.invoice_ftm_status(jsonb)') is null then
  raise exception '先に 20261229090000_invoice_ftm_receipts.sql を流してください（この SQL はそのあとに流します）';
 end if;
 select md5(p.prosrc) into v from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'invoice_qb_send_context';
 if v is distinct from 'dff2f6f39e99268eb65a27eff2667113' and v is distinct from '0c9c6ede654088df33d5cce7418f6123' then
  raise exception 'invoice_qb_send_context が想定と違う（%）。何も変えずに止めた', v;
 end if;
end $$;

create or replace function public.invoice_qb_send_context(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare o public.invoice_qb_outbox; f public.invoice_files; q jsonb := public.invoice_setting('qb'); g public.invoice_gmail_auth; v_why text; m record;
 ar record; v_now jsonb; v_app text;
begin
 select * into o from public.invoice_qb_outbox where id=(p->>'id')::uuid;
 if o.id is null or o.state <> 'sending' or o.reserved_by is distinct from p->>'owner' then return jsonb_build_object('ok', false, 'why', 'not_reserved'); end if;
 select * into f from public.invoice_files where id=o.file_id;
 select * into g from public.invoice_gmail_auth where id=1;
 -- always assigned (a record read in the CASE below must be), with nulls when this is not an invoice of several originals
 select * into m from public.invoice_qb_merges_of(array[o.file_id]) x where o.parts is not null and x.head_file=o.file_id;
 -- アプリのレシート（20261231110000）: sent only while the receipt, as the app keeps it now, is still on this original (Codex 2026-12-10T17:16Z P1)
 if f.source = 'app' then
  select * into ar from public.invoice_app_receipts r where r.file_id = f.id;
  if ar.store_id is not null then v_now := public.invoice_app_receipt_entry(ar.store_id, ar.entry_id); end if;
  v_app := case when ar.store_id is null or v_now is null or coalesce(v_now->>'_deleted', '') in ('true', '1') then 'app_entry_deleted'
   when v_now ? 'dup' or v_now->>'driveFileId' is distinct from f.drive_file_id then 'app_superseded' end;
 end if;
 v_why := case
  when o.stop_requested_at is not null then 'recon_cancelled'
  when not coalesce((q->>'enabled')::boolean, false) then 'qb_off'
  when coalesce(q->>'route', '') <> 'invoice-intake' then 'route_changed'
  when o.to_address is distinct from q->>'to' then 'to_changed'
  when f.source <> 'app' and not coalesce(f.drive_created_at >= public.invoice_qb_since_at(), false) then 'before_since'
  -- アプリのレシート（20261231110000・Moto 2026-12-09「登録したらすぐ送る」）は読まず・反映せずに送る（archived）。ほかは反映したものだけ
  when f.intake_status <> case when f.source = 'app' then 'archived' else 'posted' end then 'not_posted'
  when v_app is not null then v_app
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
-- Only an original the server can tie to the store and the receipt goes (Codex 2026-12-10T17:16Z P1): the app's own upload of that
-- receipt (storage.objects, bucket invoices, at the entry's imagePath, in that store's folder, from the window on), referenced by no other
-- record, whose bytes are the Drive original's bytes (the worker reads both). Anything it cannot tie is recorded and not sent.
-- One row per original (store, receipt number, Drive file): a picture sent again in place of one that never went is a new original and
-- goes; a receipt whose earlier original already went sends its new picture as a correction (Moto 2026-12-10 08:12「自動で送り直す」:
-- its name starts 訂正_, the ledger row says why 'correction'; the same picture is never sent twice: same_content).
-- A Drive or Storage that does not answer is tried again later for that original only (retry, next_at), so the next ones still go.
create table if not exists public.invoice_app_receipts(
 store_id text not null,
 entry_id text not null check (entry_id ~ '^inv[0-9]{13}'),
 drive_file_id text not null,
 image_path text,
 registered_at timestamptz not null,
 state text not null check (state in ('retry','queued','skipped','superseded')),
 why text,
 tries integer not null default 0,
 next_at timestamptz,
 file_id uuid unique references public.invoice_files(id),
 outbox_id uuid,
 -- Codex 2026-12-18 P1: when this picture was queued — its version among the receipt's pictures (1, 2, 3 … in the order they were queued),
 -- the receipt as the app kept it then (vendor, amount, employee: what accounting is told about this picture), and the receipt's earlier
 -- pictures that QuickBooks had or might have had then (the ones it replaces).
 gen integer,
 note jsonb,
 replaces jsonb,
 -- Codex 2026-12-18 P2: notices about this picture that could not be made yet (made again every run; the ledger is never held back by them).
 notices_due jsonb not null default '[]'::jsonb,
 notice_error text,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 primary key (store_id, entry_id, drive_file_id)
);
create index if not exists invoice_app_receipts_outbox on public.invoice_app_receipts(outbox_id);
alter table public.invoice_app_receipts enable row level security;
revoke all on public.invoice_app_receipts from public, anon, authenticated;
grant select, insert, update on public.invoice_app_receipts to service_role;

-- Two notices for accounting (mail and LINE, like the others; the app's bell does not show them): a correction sent, and an app receipt
-- that does not go by itself (Codex 2026-12-10T18:18Z P2). The kinds before are kept.
alter table public.invoice_qb_alerts drop constraint if exists invoice_qb_alerts_kind_check;
alter table public.invoice_qb_alerts add constraint invoice_qb_alerts_kind_check
 check (kind in ('first_sent','unknown','error_final','content_changed','backlog','auth','intake_error','rename_error','app_receipt_correction','app_receipt_not_sent'));

-- Off until a person turns it on; since: registered from then on (set when it is turned on); until: 2027-01-01 00:00 HST; line: its notices
-- also by LINE (off: mail only, Moto 2026-12-10 09:20 HST).
insert into public.invoice_settings(key, value) values ('app_receipt_qb', jsonb_build_object('enabled', false, 'since', null, 'until', '2027-01-01T10:00:00Z', 'line', false))
on conflict (key) do nothing;

-- The receipt as the app keeps it now (spl_invoices_<store>, sometimes in a wrapper {__st:'1', v:[…]}): the one element with this
-- number whose own store is this store; null when there is none; {"dup":true} when the list holds the number twice.
create or replace function public.invoice_app_receipt_entry(p_store text, p_entry text) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select case when count(*) = 0 then null when count(*) > 1 then jsonb_build_object('dup', true) else (array_agg(x))[1] end
 from public.app_state a,
  lateral (select case when jsonb_typeof(a.value::jsonb) = 'object' and a.value::jsonb->>'__st' = '1' then a.value::jsonb->'v' else a.value::jsonb end v) j,   -- ::jsonb: the column may be json or jsonb
  lateral jsonb_array_elements(case when jsonb_typeof(j.v) = 'array' then j.v else '[]'::jsonb end) x
 where a.key = 'spl_invoices_' || p_store and jsonb_typeof(x) = 'object' and x->>'id' = p_entry and x->>'storeId' = p_store;
$$;

-- A notice about the app's receipts (Moto 2026-12-10 09:20 HST「Gmail だけで良い・LINE は後から追加できるように」): made once like the other
-- QuickBooks notices, by mail (Funergy＋'s Gmail) only; LINE only when app_receipt_qb.line is true (a person turns it on later).
-- p.row (store_id, entry_id, drive_file_id): the picture it is about. A notice that cannot be made now (the notice settings, the notices
-- table …) never undoes what the caller did (Codex 2026-12-18 P2): it waits on that row (notices_due) and is made again every run; one
-- about a picture that has gone (p.outbox_id) is then told as things are at that time (invoice_app_receipt_sent_notice).
create or replace function public.invoice_app_receipt_notice(p jsonb) returns void
language plpgsql security invoker set search_path=public,pg_temp as $$
declare n jsonb := p - 'row' - 'outbox_id';
begin
 if p->>'kind' not in ('app_receipt_correction', 'app_receipt_not_sent') then raise exception 'bad_value'; end if;
 begin
  if public.invoice_qb_alert_put(n) and not coalesce((public.invoice_setting('app_receipt_qb')->>'line')::boolean, false) then
   update public.invoice_qb_alerts set line_state = 'off' where key = n->>'key' and line_state = 'pending';
  end if;
 exception when others then
  update public.invoice_app_receipts set notice_error = left(sqlerrm, 200), notices_due = notices_due
   || jsonb_build_array(case when p ? 'outbox_id' then jsonb_build_object('kind', n->>'kind', 'key', n->>'key', 'outbox_id', p->>'outbox_id') else n end)
  where store_id = p->'row'->>'store_id' and entry_id = p->'row'->>'entry_id' and drive_file_id = p->'row'->>'drive_file_id'
   and not notices_due @> jsonb_build_array(jsonb_build_object('key', n->>'key'));
 end;
end $$;

-- The app's receipts that wait: in their own store's list, registered inside the window (the time in the entry's own number inv<ms>),
-- with a Drive original, not deleted, whose original (store, number, Drive file) is not handled yet or is due to be tried again.
-- Nothing while the switch, the ledger or the Gmail route is off. The oldest first.
create or replace function public.invoice_app_receipt_due(p jsonb) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 with s as (select public.invoice_setting('app_receipt_qb') s, public.invoice_setting('qb') q),
 w as (select nullif(s->>'since', '')::timestamptz since, nullif(s->>'until', '')::timestamptz until from s
       where coalesce((s->>'enabled')::boolean, false) and coalesce((q->>'enabled')::boolean, false) and coalesce(q->>'route', '') = 'invoice-intake'
         and coalesce(q->>'to', '') <> '' and nullif(s->>'since', '') is not null),
 e as (
  select distinct on (substring(a.key from 14), x->>'id', x->>'driveFileId') substring(a.key from 14) store_id, x->>'id' entry_id, x->>'driveFileId' drive_file_id,
   x->>'imagePath' image_path, x->>'empName' emp_name, to_timestamp(substring(x->>'id' from 4 for 13)::bigint / 1000.0) registered_at
  from w, public.app_state a,
   lateral (select case when jsonb_typeof(a.value::jsonb) = 'object' and a.value::jsonb->>'__st' = '1' then a.value::jsonb->'v' else a.value::jsonb end v) j,   -- ::jsonb: the column may be json or jsonb
   lateral jsonb_array_elements(case when jsonb_typeof(j.v) = 'array' then j.v else '[]'::jsonb end) x
  where a.key like 'spl\_invoices\_%' and (a.updated_at is null or a.updated_at >= w.since)
   and jsonb_typeof(x) = 'object' and x->>'docType' = 'Receipt' and coalesce(x->>'_deleted', '') not in ('true', '1')
   and x->>'storeId' = substring(a.key from 14)
   and coalesce(x->>'id', '') ~ '^inv[0-9]{13}' and coalesce(x->>'driveFileId', '') ~ '^[A-Za-z0-9_-]{10,200}$'
  order by substring(a.key from 14), x->>'id', x->>'driveFileId')
 select coalesce(jsonb_agg(to_jsonb(z) order by z.registered_at, z.store_id, z.entry_id), '[]'::jsonb) from (
  select e.* from e cross join w
   left join public.invoice_app_receipts r on r.store_id = e.store_id and r.entry_id = e.entry_id and r.drive_file_id = e.drive_file_id
  where e.registered_at >= w.since and (w.until is null or e.registered_at < w.until)
   and (r.store_id is null or (r.state = 'retry' and r.next_at <= now()))
  -- new ones first, then the ones due to be tried again (the longest waiting first): ones that keep failing never hold new ones back
  order by (r.store_id is not null), coalesce(r.next_at, e.registered_at), e.store_id, e.entry_id limit least(greatest(coalesce((p->>'limit')::int, 3), 1), 20)) z;
$$;

-- One original of one receipt (store, number, Drive file), from the worker:
--  * nothing else: may it be read? Everything the database can say is checked first (and what fails is recorded, not read);
--    {state:'read'} means the worker reads the Drive original and the app's upload and calls again;
--  * skip: what Drive or the upload said for good (drive_missing, drive_trashed, unsupported_type, too_large, size_unknown,
--    upload_missing, original_mismatch): recorded, never sent;
--  * retry: Drive or Storage did not answer (drive_unavailable, drive_no_access, upload_unavailable, error): this original is tried
--    again after 5, 10, 20, 40, then every 60 minutes; the others go on;
--  * sha256 (the bytes the worker read, the same in Drive and in the upload): queued once per content and address.
-- Every time, under one lock: the switch and the window, the receipt as the app keeps it now (gone or moved to another original:
-- nothing recorded, {state:'changed'}), the store, the upload record, no other record using the same upload or Drive file, the Drive
-- file not known already, and the receipt's earlier originals (one being sent: wait; one sent or maybe sent: this one is a correction).
create or replace function public.invoice_app_receipt_put(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare s jsonb := public.invoice_setting('app_receipt_qb'); q jsonb := public.invoice_setting('qb'); r public.invoice_app_receipts;
 f public.invoice_files; o public.invoice_qb_outbox; x jsonb; v_entry text := p->>'entry_id'; v_drive text := p->>'drive_file_id'; v_store text := p->>'store_id';
 v_path text := nullif(p->>'image_path', ''); v_sha text := nullif(p->>'sha256', ''); v_skip text := nullif(p->>'skip', ''); v_retry text := nullif(p->>'retry', '');
 v_reg timestamptz; v_why text; v_label text; v_sname text; v_sfolder text; v_obj_at timestamptz; v_found boolean := false; v_refs bigint; v_prev text;
 v_fix boolean := false; k text; v_note jsonb; v_row jsonb := jsonb_build_object('store_id', p->>'store_id', 'entry_id', p->>'entry_id', 'drive_file_id', p->>'drive_file_id');
 v_gen integer; v_replaces jsonb;
begin
 if coalesce(v_entry, '') !~ '^inv[0-9]{13}' or coalesce(v_drive, '') !~ '^[A-Za-z0-9_-]{10,200}$' or coalesce(v_store, '') = '' then raise exception 'bad_value'; end if;
 if v_skip is not null and v_skip not in ('drive_missing','drive_trashed','unsupported_type','too_large','size_unknown','upload_missing','original_mismatch') then raise exception 'bad_value'; end if;
 if v_retry is not null and v_retry not in ('drive_unavailable','drive_no_access','upload_unavailable','error') then raise exception 'bad_value'; end if;
 if v_sha is not null and v_sha !~ '^[0-9a-f]{64}$' then raise exception 'bad_value'; end if;
 if num_nonnulls(v_skip, v_retry, v_sha) > 1 then raise exception 'bad_value'; end if;
 perform pg_advisory_xact_lock(hashtext('invoice_app_receipt'));
 select * into r from public.invoice_app_receipts where store_id = v_store and entry_id = v_entry and drive_file_id = v_drive;
 if r.state is not null and r.state <> 'retry' then return jsonb_build_object('state', r.state, 'why', r.why, 'already', true, 'outbox_id', r.outbox_id); end if;
 if not coalesce((s->>'enabled')::boolean, false) or nullif(s->>'since', '') is null or not coalesce((q->>'enabled')::boolean, false)
    or coalesce(q->>'route', '') <> 'invoice-intake' or coalesce(q->>'to', '') = '' then
  return jsonb_build_object('state', 'waiting', 'why', 'off');
 end if;
 v_reg := to_timestamp(substring(v_entry from 4 for 13)::bigint / 1000.0);
 x := public.invoice_app_receipt_entry(v_store, v_entry);
 -- The receipt is gone, deleted or on another original now: nothing is recorded for this original (the new one comes next run).
 if x is null or coalesce(x->>'_deleted', '') in ('true', '1') or (not (x ? 'dup') and (x->>'driveFileId' is distinct from v_drive
    or coalesce(x->>'imagePath', '') is distinct from coalesce(v_path, ''))) then
  update public.invoice_app_receipts set state = 'superseded', why = 'entry_changed', next_at = null, updated_at = now()
  where store_id = v_store and entry_id = v_entry and drive_file_id = v_drive and state = 'retry';
  return jsonb_build_object('state', 'changed');
 end if;
 select label into v_label from public.invoice_stores where store_id = v_store;
 -- The store's folder as the app names it (uploadInvoiceImage: saniStore(the store's name in the store master public.stores)), besides
 -- the intake's label (Codex 2026-12-10T18:18Z P2: a name with a space is "Waikiki_Garlic_Shack" in Storage; a label cannot hold "_").
 if to_regclass('public.stores') is not null then
  select st.name into v_sname from public.stores st where st.id = v_store;
  v_sfolder := coalesce(nullif(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(coalesce(v_sname, ''), '[/\\]', ' ', 'g'),
   '^\s+|\s+$', '', 'g'), '\s+', '_', 'g'), '[^A-Za-z0-9_-]', '', 'g'), '_+', '_', 'g'), ''), case when v_sname is not null then 'store' end);
 end if;
 -- What a person sees about this receipt in a notice (the app's own record: names, amounts and times only).
 v_note := jsonb_build_object('store', v_store, 'store_label', coalesce(v_label, v_store), 'entry', v_entry, 'registered_at', v_reg,
  'vendor', left(x->>'vendor', 60), 'total', left(x->>'total', 20), 'emp', left(x->>'empName', 40), 'name', nullif(left(coalesce(p->>'name', ''), 120), ''));
 if v_path is not null then
  if to_regclass('storage.objects') is not null then
   select true, o2.created_at into v_found, v_obj_at from storage.objects o2 where o2.bucket_id = 'invoices' and o2.name = v_path;
  end if;
  select count(*) into v_refs from public.app_state a,
   lateral (select case when jsonb_typeof(a.value::jsonb) = 'object' and a.value::jsonb->>'__st' = '1' then a.value::jsonb->'v' else a.value::jsonb end v) j,
   lateral jsonb_array_elements(case when jsonb_typeof(j.v) = 'array' then j.v else '[]'::jsonb end) y
  where (a.key like 'spl\_invoices\_%' or a.key like 'spl\_reimbursements\_%' or a.key like 'spl\_checks\_%') and jsonb_typeof(y) = 'object'
   and (y->>'driveFileId' = v_drive or y->>'imagePath' = v_path);
 end if;
 -- What the database says, in this order: each one recorded for good (the original is never sent).
 v_why := case
  when v_reg < (s->>'since')::timestamptz or (nullif(s->>'until', '') is not null and v_reg >= (s->>'until')::timestamptz) then 'outside_window'
  when x ? 'dup' then 'duplicate_entry'
  when x->>'docType' is distinct from 'Receipt' then 'not_receipt'
  when not exists(select 1 from public.invoice_stores where store_id = v_store) then 'store_unknown'
  when v_path is null or not coalesce(v_found, false) then 'no_upload_record'
  when split_part(v_path, '/', 1) is distinct from v_label and split_part(v_path, '/', 1) is distinct from v_sfolder then 'other_store_upload'
  when v_obj_at < (s->>'since')::timestamptz - interval '1 day' then 'upload_before_window'
  when v_refs > 1 then 'shared_original'
  when exists(select 1 from public.invoice_files where drive_file_id = v_drive) then 'known_file'
 end;
 if v_why is null then
  -- An earlier original of the same receipt: being sent now → wait; sent (or maybe sent) → this one goes as a correction (Moto 2026-12-10).
  select string_agg(distinct ob.state, ',') into v_prev from public.invoice_app_receipts e join public.invoice_qb_outbox ob on ob.id = e.outbox_id
  where e.store_id = v_store and e.entry_id = v_entry and e.drive_file_id <> v_drive and e.state = 'queued' and ob.state in ('sent', 'unknown', 'sending');
  if v_prev like '%sending%' then return jsonb_build_object('state', 'wait', 'why', 'earlier_original_sending'); end if;
  v_fix := v_prev is not null;
 end if;
 -- An upload in a folder that is not this store's name: held, not recorded for good (looked at again every hour, so a store master or
 -- label put right lets it go; Codex 2026-12-10T18:18Z P2). A person is told once.
 if v_why = 'other_store_upload' then
  insert into public.invoice_app_receipts(store_id, entry_id, drive_file_id, image_path, registered_at, state, why, tries, next_at)
  values (v_store, v_entry, v_drive, v_path, v_reg, 'retry', v_why, 1, now() + interval '60 minutes')
  on conflict (store_id, entry_id, drive_file_id) do update set why = excluded.why, tries = invoice_app_receipts.tries + 1,
   next_at = now() + interval '60 minutes', image_path = excluded.image_path, updated_at = now()
  returning * into r;
  perform public.invoice_app_receipt_notice(jsonb_build_object('kind', 'app_receipt_not_sent', 'key', 'app_receipt_not_sent:' || v_store || ':' || v_entry || ':' || v_drive,
   'data', v_note || jsonb_build_object('why', v_why, 'held', true), 'row', v_row));
  return jsonb_build_object('state', 'retry', 'why', v_why, 'tries', r.tries, 'next_at', r.next_at);
 end if;
 v_why := coalesce(v_why, v_skip);
 if v_why is not null then
  insert into public.invoice_app_receipts(store_id, entry_id, drive_file_id, image_path, registered_at, state, why)
  values (v_store, v_entry, v_drive, v_path, v_reg, 'skipped', v_why)
  on conflict (store_id, entry_id, drive_file_id) do update set state = 'skipped', why = excluded.why, image_path = excluded.image_path, next_at = null, updated_at = now();
  perform public.invoice_event(null, null, 'worker', 'app_receipt_skipped', jsonb_build_object('entry', v_entry, 'store', v_store, 'why', v_why));
  -- A receipt that will not go by itself and that a person can do something about: told once (accounting sends it by hand if needed).
  if v_why not in ('outside_window', 'store_unknown', 'known_file', 'same_content', 'not_receipt') then
   perform public.invoice_app_receipt_notice(jsonb_build_object('kind', 'app_receipt_not_sent', 'key', 'app_receipt_not_sent:' || v_store || ':' || v_entry || ':' || v_drive,
    'data', v_note || jsonb_build_object('why', v_why), 'row', v_row));
  end if;
  return jsonb_build_object('state', 'skipped', 'why', v_why);
 end if;
 if v_retry is not null then
  insert into public.invoice_app_receipts(store_id, entry_id, drive_file_id, image_path, registered_at, state, why, tries, next_at)
  values (v_store, v_entry, v_drive, v_path, v_reg, 'retry', v_retry, 1, now() + interval '5 minutes')
  -- 10, 20, 40, then 60 minutes: the power is capped before it is taken (Codex 2026-12-10T18:18Z P2: 5 min × 2^35 is out of range)
  on conflict (store_id, entry_id, drive_file_id) do update set why = excluded.why, tries = invoice_app_receipts.tries + 1,
   next_at = now() + interval '1 minute' * least(60, 5 * power(2, least(invoice_app_receipts.tries, 4))), updated_at = now()
  returning * into r;
  -- Still not read after six tries (about two and a half hours): a person is told once.
  if r.tries = 6 then
   perform public.invoice_app_receipt_notice(jsonb_build_object('kind', 'app_receipt_not_sent', 'key', 'app_receipt_not_sent:' || v_store || ':' || v_entry || ':' || v_drive || ':late',
    'data', v_note || jsonb_build_object('why', v_retry, 'late', true), 'row', v_row));
  end if;
  return jsonb_build_object('state', 'retry', 'why', v_retry, 'tries', r.tries, 'next_at', r.next_at);
 end if;
 if v_sha is null then return jsonb_build_object('state', 'read'); end if;
 -- Queued: the receipt's earlier originals that never went are set aside (their failures stay theirs).
 update public.invoice_qb_outbox ob set state = 'cancelled', last_error = 'app_superseded', next_at = null, reserved_by = null, reserved_at = null, updated_at = now()
 from public.invoice_app_receipts e
 where e.outbox_id = ob.id and e.store_id = v_store and e.entry_id = v_entry and e.drive_file_id <> v_drive and ob.state in ('pending', 'error');
 update public.invoice_app_receipts e set state = 'superseded', why = 'new_original', next_at = null, updated_at = now()
 where e.store_id = v_store and e.entry_id = v_entry and e.drive_file_id <> v_drive
  and (e.state = 'retry' or (e.state = 'queued' and exists(select 1 from public.invoice_qb_outbox ob where ob.id = e.outbox_id and ob.state = 'cancelled')));
 k := 'qb-' || v_sha || '-' || md5(q->>'to');
 select * into o from public.invoice_qb_outbox where attempt_key = k for update;
 -- The same picture already queued for another receipt (or sent): recorded, not sent again. The same picture of THIS receipt that was set
 -- aside above (the picture sent again in place of itself) takes its own row back.
 if o.id is not null and not (o.state = 'cancelled' and o.last_error in ('app_superseded', 'app_entry_deleted')) then
  insert into public.invoice_app_receipts(store_id, entry_id, drive_file_id, image_path, registered_at, state, why)
  values (v_store, v_entry, v_drive, v_path, v_reg, 'skipped', 'same_content')
  on conflict (store_id, entry_id, drive_file_id) do update set state = 'skipped', why = 'same_content', next_at = null, updated_at = now();
  perform public.invoice_event(null, null, 'worker', 'app_receipt_skipped', jsonb_build_object('entry', v_entry, 'store', v_store, 'why', 'same_content'));
  return jsonb_build_object('state', 'skipped', 'why', 'same_content');
 end if;
 insert into public.invoice_files(drive_file_id, store_id, source, original_name, current_name, mime_type, size_bytes, drive_created_at,
  drive_modified_at, drive_md5, parent_ids, submitter, current_sha256, intake_status)
 values (v_drive, v_store, 'app', coalesce(nullif(p->>'name', ''), v_drive), case when v_fix then '訂正_' else '' end || coalesce(nullif(p->>'name', ''), v_drive), nullif(p->>'mime_type', ''),
  (nullif(p->>'size', ''))::bigint, (nullif(p->>'created_time', ''))::timestamptz, (nullif(p->>'modified_time', ''))::timestamptz, nullif(p->>'md5', ''),
  coalesce(array(select jsonb_array_elements_text(case when jsonb_typeof(p->'parents') = 'array' then p->'parents' else '[]'::jsonb end)), '{}'),
  nullif(left(coalesce(p->>'emp_name', ''), 80), ''), v_sha, 'archived')
 returning * into f;
 insert into public.invoice_file_versions(file_id, sha256, drive_md5, size_bytes) values (f.id, v_sha, f.drive_md5, f.size_bytes);
 if o.id is not null then
  update public.invoice_qb_outbox set state = 'pending', file_id = f.id, attempts = 0, reserved_by = null, reserved_at = null, last_error = null, next_at = null,
   updated_at = now() where id = o.id returning * into o;
 else
  insert into public.invoice_qb_outbox(file_id, sha256, to_address, route, attempt_key) values (f.id, v_sha, q->>'to', 'invoice-intake', k) returning * into o;
 end if;
 -- Codex 2026-12-18 P1: this picture's version, the receipt as the app keeps it now (the amount accounting is told for this picture) and
 -- the earlier pictures QuickBooks has or may have (the ones it replaces), all as they are now (under the lock).
 select coalesce(max(e.gen), 0) + 1 into v_gen from public.invoice_app_receipts e where e.store_id = v_store and e.entry_id = v_entry;
 select coalesce(jsonb_agg(jsonb_build_object('gen', e.gen, 'drive_file_id', e.drive_file_id, 'state', ob.state) order by e.gen), '[]'::jsonb) into v_replaces
 from public.invoice_app_receipts e join public.invoice_qb_outbox ob on ob.id = e.outbox_id
 where e.store_id = v_store and e.entry_id = v_entry and e.drive_file_id <> v_drive and e.state = 'queued' and ob.state in ('sent', 'unknown');
 insert into public.invoice_app_receipts(store_id, entry_id, drive_file_id, image_path, registered_at, state, why, file_id, outbox_id, gen, note, replaces)
 values (v_store, v_entry, v_drive, v_path, v_reg, 'queued', case when v_fix then 'correction' end, f.id, o.id, v_gen,
  jsonb_build_object('vendor', v_note->>'vendor', 'total', v_note->>'total', 'emp', v_note->>'emp'), v_replaces)
 on conflict (store_id, entry_id, drive_file_id) do update set state = 'queued', why = excluded.why, file_id = excluded.file_id, outbox_id = excluded.outbox_id,
  image_path = excluded.image_path, next_at = null, gen = excluded.gen, note = excluded.note, replaces = excluded.replaces, updated_at = now();
 perform public.invoice_event(null, f.id, 'worker', 'qb_queued', jsonb_build_object('to', q->>'to', 'app_receipt', v_entry, 'store', v_store, 'correction', v_fix));
 -- A correction: accounting is told once it has gone (invoice_app_receipt_on_sent, when its row becomes sent), not now (Codex 2026-12-10T23:23Z).
 return jsonb_build_object('state', 'queued', 'file_id', f.id, 'outbox_id', o.id);
end $$;

-- The pictures of one receipt that were queued for QuickBooks (Codex 2026-12-18 P1), oldest version first: each one's version, its picture's
-- name, its state in the ledger, when it went, and the receipt as the app kept it when it was queued (vendor, amount, employee).
-- keep: the newest version QuickBooks has (sent) — the one to use. role: keep; old (older than the one to keep: QuickBooks has it or may
-- have it, cancel it there); next (newer than the one to keep, not gone yet). Pictures set aside before they went are not in it.
-- The notices and accounting's list (deploy/…/5_要確認の一覧_読むだけ.sql) both read this, so they say the same.
create or replace function public.invoice_app_receipt_chain(p_store text, p_entry text) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 with v as (
  select e.gen, e.drive_file_id, e.why, e.note, f.current_name, ob.state, ob.sent_at, ob.id outbox_id
  from public.invoice_app_receipts e join public.invoice_qb_outbox ob on ob.id = e.outbox_id join public.invoice_files f on f.id = e.file_id
  where e.store_id = p_store and e.entry_id = p_entry and e.state = 'queued' and ob.state <> 'cancelled'),
 k as (select max(gen) g from v where state = 'sent')
 select jsonb_build_object('keep', k.g, 'versions', coalesce((select jsonb_agg(jsonb_build_object('gen', v.gen, 'drive_file_id', v.drive_file_id,
   'name', v.current_name, 'state', v.state, 'sent_at', v.sent_at, 'outbox_id', v.outbox_id, 'correction', coalesce(v.why = 'correction', false),
   'vendor', v.note->>'vendor', 'total', v.note->>'total', 'emp', v.note->>'emp',
   'role', case when k.g is null or v.gen > k.g then 'next' when v.gen = k.g then 'keep' else 'old' end) order by v.gen) from v), '[]'::jsonb))
 from k;
$$;

-- What accounting is told when one of an app receipt's pictures has gone (its row in the QuickBooks ledger became sent: sent here, found in
-- the sent mail, or settled by a person), or null when there is nothing to tell (the first picture of a receipt):
--  * it is the newest picture QuickBooks has (keep): the picture to use, its version and amount, and the earlier pictures to cancel (the ones
--    QuickBooks has or may have, newest first), and whether a newer one is still on its way (Moto 2026-12-10「自動で送り直す」);
--  * it is older than one that went before it (old: its sending was found later): history — cancel it, the one to keep is the newer one
--    (Codex 2026-12-18 P1: never "cancel the newest").
-- The amounts are the ones each picture was queued with (note), not the receipt as it is now.
create or replace function public.invoice_app_receipt_sent_notice(p_outbox uuid) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare r public.invoice_app_receipts; c jsonb; me jsonb; k jsonb; v_label text; v_earlier jsonb; v_newer int; d jsonb;
begin
 select * into r from public.invoice_app_receipts e where e.outbox_id = p_outbox and e.state = 'queued' order by e.updated_at desc limit 1;
 if r.store_id is null then return null; end if;
 c := public.invoice_app_receipt_chain(r.store_id, r.entry_id);
 select x into me from jsonb_array_elements(c->'versions') x where x->>'drive_file_id' = r.drive_file_id;
 if me is null or me->>'state' <> 'sent' then return null; end if;
 select coalesce(jsonb_agg(jsonb_build_object('name', x->>'name', 'gen', (x->>'gen')::int, 'total', x->>'total', 'state', x->>'state', 'sent_at', x->>'sent_at')
   order by (x->>'gen')::int desc), '[]'::jsonb) into v_earlier
 from jsonb_array_elements(c->'versions') x where (x->>'gen')::int < (me->>'gen')::int and x->>'state' in ('sent', 'unknown');
 select count(*) into v_newer from jsonb_array_elements(c->'versions') x where x->>'role' = 'next';
 select label into v_label from public.invoice_stores where store_id = r.store_id;
 d := jsonb_build_object('store', r.store_id, 'store_label', coalesce(v_label, r.store_id), 'entry', r.entry_id, 'registered_at', r.registered_at,
  'vendor', me->>'vendor', 'total', me->>'total', 'emp', me->>'emp', 'name', me->>'name', 'gen', (me->>'gen')::int, 'sent_at', me->>'sent_at');
 if me->>'role' = 'keep' then
  if not (me->>'correction')::boolean and jsonb_array_length(v_earlier) = 0 then return null; end if;
  d := d || jsonb_build_object('role', 'keep', 'previous', v_earlier, 'newer', v_newer);
 else
  select x into k from jsonb_array_elements(c->'versions') x where x->>'role' = 'keep';
  d := d || jsonb_build_object('role', 'old', 'previous', v_earlier, 'newer', v_newer,
   'keep', jsonb_build_object('name', k->>'name', 'gen', (k->>'gen')::int, 'total', k->>'total', 'sent_at', k->>'sent_at'));
 end if;
 return jsonb_build_object('kind', 'app_receipt_correction', 'key', 'app_receipt_correction:' || p_outbox, 'data', d,
  'outbox_id', p_outbox, 'row', jsonb_build_object('store_id', r.store_id, 'entry_id', r.entry_id, 'drive_file_id', r.drive_file_id));
end $$;

-- One of an app receipt's pictures has gone (its row in the QuickBooks ledger became sent): accounting is told (invoice_app_receipt_sent_notice;
-- Codex 2026-12-10T23:23Z: only once it has gone). The ledger's "sent" is never held back by the notice (Codex 2026-12-18 P2): a notice
-- that cannot be made now waits on the picture's row and is made by invoice_app_receipt_notice_flush (every run).
create or replace function public.invoice_app_receipt_on_sent() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
declare v jsonb;
begin
 begin
  v := public.invoice_app_receipt_sent_notice(new.id);
  if v is not null then perform public.invoice_app_receipt_notice(v); end if;
 exception when others then
  update public.invoice_app_receipts set notice_error = left(sqlerrm, 200),
   notices_due = notices_due || jsonb_build_array(jsonb_build_object('kind', 'app_receipt_correction', 'key', 'app_receipt_correction:' || new.id, 'outbox_id', new.id))
  where outbox_id = new.id and state = 'queued' and not notices_due @> jsonb_build_array(jsonb_build_object('key', 'app_receipt_correction:' || new.id));
 end;
 return null;
end $$;

-- The notices that could not be made yet (Codex 2026-12-18 P2), every run: each is made again (a picture that has gone is told as it is
-- now: invoice_app_receipt_sent_notice); one that still cannot be made waits again. made: made now; waiting: still waiting.
create or replace function public.invoice_app_receipt_notice_flush(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare r record; n jsonb; v jsonb; v_took int := 0; v_wait int := 0; v_left int; v_all int;
 v_row jsonb;
begin
 for r in select store_id, entry_id, drive_file_id, notices_due from public.invoice_app_receipts where notices_due <> '[]'::jsonb
   order by updated_at limit least(greatest(coalesce((p->>'limit')::int, 20), 1), 50) for update skip locked loop
  update public.invoice_app_receipts set notices_due = '[]'::jsonb, notice_error = null
  where store_id = r.store_id and entry_id = r.entry_id and drive_file_id = r.drive_file_id;
  v_row := jsonb_build_object('store_id', r.store_id, 'entry_id', r.entry_id, 'drive_file_id', r.drive_file_id);
  for n in select x from jsonb_array_elements(r.notices_due) x loop
   v_took := v_took + 1;
   begin
    v := case when n ? 'outbox_id' then public.invoice_app_receipt_sent_notice((n->>'outbox_id')::uuid) else n || jsonb_build_object('row', v_row) end;
   exception when others then
    update public.invoice_app_receipts set notices_due = notices_due || jsonb_build_array(n), notice_error = left(sqlerrm, 200)
    where store_id = r.store_id and entry_id = r.entry_id and drive_file_id = r.drive_file_id;
    continue;
   end;
   -- made, or back on its row when it still cannot be (invoice_app_receipt_notice)
   if v is not null then perform public.invoice_app_receipt_notice(v); end if;
  end loop;
  select jsonb_array_length(notices_due) into v_left from public.invoice_app_receipts
  where store_id = r.store_id and entry_id = r.entry_id and drive_file_id = r.drive_file_id;
  v_wait := v_wait + coalesce(v_left, 0);
 end loop;
 select coalesce(sum(jsonb_array_length(notices_due)), 0) into v_all from public.invoice_app_receipts where notices_due <> '[]'::jsonb;
 return jsonb_build_object('made', greatest(v_took - v_wait, 0), 'waiting', v_all);
end $$;
drop trigger if exists invoice_app_receipt_on_sent on public.invoice_qb_outbox;
create trigger invoice_app_receipt_on_sent after update of state on public.invoice_qb_outbox
 for each row when (new.state = 'sent' and old.state is distinct from 'sent') execute function public.invoice_app_receipt_on_sent();

-- An app receipt's row that the send check stopped (the receipt is gone or on another original now): set aside, never sent; its
-- original is marked superseded so the receipt's new original can go. Only the sender that holds the reservation does this.
create or replace function public.invoice_app_receipt_set_aside(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare o public.invoice_qb_outbox; v_why text := p->>'why';
begin
 if v_why is null or v_why not in ('app_superseded', 'app_entry_deleted') then raise exception 'bad_value'; end if;
 update public.invoice_qb_outbox set state = 'cancelled', last_error = v_why, next_at = null, reserved_by = null, reserved_at = null, updated_at = now()
 where id = (p->>'id')::uuid and state = 'sending' and reserved_by is not distinct from p->>'owner'
  and exists(select 1 from public.invoice_files f where f.id = invoice_qb_outbox.file_id and f.source = 'app')
 returning * into o;
 if o.id is null then return jsonb_build_object('ok', false); end if;
 update public.invoice_app_receipts set state = 'superseded', why = case when v_why = 'app_entry_deleted' then 'entry_deleted' else 'entry_changed' end,
  next_at = null, updated_at = now() where outbox_id = o.id;
 perform public.invoice_event(null, o.file_id, 'worker', 'qb_' || v_why, jsonb_build_object('outbox_id', o.id));
 return jsonb_build_object('ok', true);
end $$;

do $$ declare f text; begin
 foreach f in array array['invoice_app_receipt_entry(text,text)','invoice_app_receipt_notice(jsonb)','invoice_app_receipt_due(jsonb)','invoice_app_receipt_put(jsonb)','invoice_app_receipt_set_aside(jsonb)','invoice_app_receipt_on_sent()',
   'invoice_app_receipt_chain(text,text)','invoice_app_receipt_sent_notice(uuid)','invoice_app_receipt_notice_flush(jsonb)'] loop
  execute format('revoke all on function public.%s from public, anon, authenticated', f);
  execute format('grant execute on function public.%s to service_role', f);
 end loop;
end $$;
