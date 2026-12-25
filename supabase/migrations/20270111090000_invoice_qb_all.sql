-- QuickBooks へ全件（Moto さん 2026-12-24「経理が確認する場所を QuickBooks に統一。要確認・承認などの手作業を転送の条件から外す」）.
-- Run after 20270106090000_invoice_app_receipt_office.sql. Running it twice is the same as once. Nothing is sent by this file: the
-- switch (invoice_settings key qb_all, {"enabled": true}) is off, and with it off every function here answers as before.
-- With the switch on:
--  * every original that came in through Drive or FTM since qb.since is queued once it was read (or could not be read for 30 minutes),
--    whatever waits for a person: 要確認, the name, the month, the posting. The posting, the names and the cost go on by their own rules.
--  * what is not queued, each with its reason (invoice_qb_coverage): the same invoice already in QuickBooks (duplicate), an original a
--    person took out (rejected), one replaced by another (superseded), and what is no invoice or receipt (not_voucher: a statement or
--    another document). A person can still send any of them (invoice_qb_pick).
--  * an original replaced in Drive after it went is sent as a correction (訂正_), as the app's receipts are (Moto 2026-12-10).
--  * a technical failure is tried again without end (5 tries, then every 6 hours for about two weeks); a send whose result is not
--    known is looked for in the sent mail three times and, not found, queued again by itself (the sent mail is searched once more
--    before it goes).
--  * 「メール送信済み」 and 「QuickBooks が受け取った」 are two things: ack (null: not known / ok / refused) is kept apart from the state.
-- Reimbursements and mileage (立替・ガソリン代) are not in this ledger and are not touched.
do $$ begin
 if to_regprocedure('public.invoice_app_receipt_reconcile(jsonb)') is null or to_regprocedure('public.invoice_qb_merges_of(uuid[])') is null then
  raise exception '先に 20270106090000_invoice_app_receipt_office.sql を流してください（この SQL はそのあとに流します）';
 end if;
end $$;

alter table public.invoice_files add column if not exists qb_pick_at timestamptz;
alter table public.invoice_files add column if not exists qb_pick_by text;
alter table public.invoice_qb_outbox add column if not exists ack text;
alter table public.invoice_qb_outbox add column if not exists ack_at timestamptz;
alter table public.invoice_qb_outbox add column if not exists ack_note jsonb;
alter table public.invoice_qb_outbox drop constraint if exists invoice_qb_outbox_ack_check;
alter table public.invoice_qb_outbox add constraint invoice_qb_outbox_ack_check check (ack is null or ack in ('ok','refused'));

insert into public.invoice_settings(key, value) values ('qb_all', jsonb_build_object('enabled', false)) on conflict (key) do nothing;

create or replace function public.invoice_qb_all_on() returns boolean
language sql stable security invoker set search_path=public,pg_temp as $$
 select coalesce(public.invoice_setting('qb_all')->>'enabled', '') = 'true' and coalesce(public.invoice_setting('qb')->>'route', '') = 'invoice-intake';
$$;
create or replace function public.invoice_qb_max_tries() returns integer
language sql stable security invoker set search_path=public,pg_temp as $$
 select case when public.invoice_qb_all_on() then 60 else 5 end;
$$;
-- A row taken back before it was sent for one of these comes back by itself when the original may go again.
create or replace function public.invoice_qb_all_resumable() returns text[]
language sql immutable security invoker set search_path=public,pg_temp as $$
 select array['multi_file','merge_changed','duplicate','rejected','superseded','not_voucher','qb_all_rollback'];
$$;

-- Is this document the same invoice as one QuickBooks has, or has queued? (an original's own rows do not count)
--  * marked as a duplicate (by the reading: the same bytes or the same content; or by a person): its original, to the end of the chain
--  * the same store, vendor, invoice number and total as another original (scanned or photographed twice, the lines read differently)
--  * a packing list whose delivery's invoice (possible duplicate: same vendor, store, date and total) is there
create or replace function public.invoice_qb_same_elsewhere(p_doc uuid, p_row uuid) returns uuid
language sql stable security invoker set search_path=public,pg_temp as $$
 with recursive d as (select * from public.invoice_docs where id=p_doc),
 chain as (
  select d.duplicate_of id, 1 n from d where d.status='duplicate' and d.duplicate_of is not null
  union all
  select x.duplicate_of, c.n+1 from chain c join public.invoice_docs x on x.id=c.id where x.status='duplicate' and x.duplicate_of is not null and c.n < 6),
 others as (
  select c.id from chain c
  union
  select o.id from d join public.invoice_docs o on o.vendor_key=d.vendor_key and o.invoice_no_norm=d.invoice_no_norm
   where d.invoice_no_norm is not null and d.vendor_key is not null and d.total_cents is not null and o.id<>d.id and o.file_id<>d.file_id
    and o.store_id=d.store_id and o.total_cents=d.total_cents and o.doc_type=d.doc_type
  union
  select o.id from d cross join lateral jsonb_array_elements(case when jsonb_typeof(d.reasons)='array' then d.reasons else '[]'::jsonb end) r
   cross join lateral regexp_split_to_table(coalesce(r->>'detail',''), ',') z
   join public.invoice_docs o on o.id = case when z ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then z::uuid end
   where r->>'code'='duplicate_candidate' and exists(select 1 from jsonb_array_elements(d.reasons) k where k->>'code'='packing_list')
    and not exists(select 1 from jsonb_array_elements(case when jsonb_typeof(o.reasons)='array' then o.reasons else '[]'::jsonb end) k where k->>'code'='packing_list'))
 select o.id from others x join public.invoice_docs o on o.id=x.id join public.invoice_files of on of.id=o.file_id, d
 where o.file_id<>d.file_id and (
  exists(select 1 from public.invoice_qb_outbox b where b.state<>'cancelled' and b.id is distinct from p_row and b.to_address=public.invoice_setting('qb')->>'to'
    and (b.sha256=o.sha256 or (b.parts is not null and b.parts @> jsonb_build_array(jsonb_build_object('sha256', o.sha256)))))
  -- before this ledger began: accounting put those in QuickBooks by hand
  or of.drive_created_at < public.invoice_qb_since_at())
 limit 1;
$$;

-- May this original go now, and as what? {sha256, parts?, doc_id} or {why}. p_row: the ledger row it is asked for (just before sending).
create or replace function public.invoice_qb_ready_all(p_file uuid, p_row uuid default null) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare q jsonb := public.invoice_setting('qb'); f public.invoice_files; m record; v_doc uuid; v_same uuid;
 n int; n_dup int; n_rej int; n_sup int; n_none int; n_live int; v_head uuid; v_busy boolean;
begin
 select * into f from public.invoice_files where id=p_file;
 if f.id is null then return jsonb_build_object('why', 'not_found'); end if;
 if f.source not in ('drive','ftm') then return jsonb_build_object('why', 'not_new_intake'); end if;
 if coalesce(q->>'route','') <> 'invoice-intake' then return jsonb_build_object('why', 'route_not_assigned'); end if;
 if not coalesce(f.drive_created_at >= public.invoice_qb_since_at(), false) then return jsonb_build_object('why', 'before_since'); end if;
 if f.current_sha256 is null then return jsonb_build_object('why', case when f.intake_status = 'unsupported' then 'cannot_send' else 'reading' end); end if;
 if f.drive_state in ('missing','trashed') then return jsonb_build_object('why', 'original_' || f.drive_state); end if;
 select count(*), count(*) filter (where d.status='duplicate'), count(*) filter (where d.status='rejected'), count(*) filter (where d.status='superseded'),
   count(*) filter (where d.status not in ('duplicate','rejected','superseded') and d.posting_kind='none' and d.doc_type in ('statement','other')),
   count(*) filter (where d.status not in ('duplicate','rejected','superseded'))
  into n, n_dup, n_rej, n_sup, n_none, n_live
  from public.invoice_docs d where d.file_id=f.id and d.sha256=f.current_sha256;
 -- Being read: it goes when the reading is over, or 30 minutes later when it could not be read (an error, no answer): never waits for good.
 if n = 0 and f.intake_status in ('pending','processing','error') and greatest(f.ingested_at, (select max(v.seen_at) from public.invoice_file_versions v where v.file_id=f.id)) > now() - interval '30 minutes' then
  return jsonb_build_object('why', 'reading');
 end if;
 select d.id into v_doc from public.invoice_docs d where d.file_id=f.id and d.sha256=f.current_sha256
  order by (d.status='posted') desc, (d.status in ('review','merged')) desc, d.doc_index limit 1;
 -- A person's word (invoice_qb_pick) goes over the reasons below, never over what already went.
 if n > 0 and f.qb_pick_at is null then
  if n_live = 0 then
   if n_dup > 0 then
    select public.invoice_qb_same_elsewhere(d.id, p_row) into v_same from public.invoice_docs d
     where d.file_id=f.id and d.sha256=f.current_sha256 and d.status='duplicate' and public.invoice_qb_same_elsewhere(d.id, p_row) is not null limit 1;
    if v_same is not null then return jsonb_build_object('why', 'duplicate', 'doc_id', v_doc, 'same_as', v_same); end if;
   end if;
   if n_rej > 0 then return jsonb_build_object('why', 'rejected', 'doc_id', v_doc); end if;
   if n_sup > 0 then return jsonb_build_object('why', 'superseded', 'doc_id', v_doc); end if;
   -- a duplicate whose original never went and never will: this one goes
  elsif n_none = n_live then return jsonb_build_object('why', 'not_voucher', 'doc_id', v_doc);
  elsif n_live = 1 and not exists(select 1 from public.invoice_docs d where d.file_id=f.id and d.sha256=f.current_sha256 and d.status in ('posted','merged')) then
   select public.invoice_qb_same_elsewhere(d.id, p_row) into v_same from public.invoice_docs d
    where d.file_id=f.id and d.sha256=f.current_sha256 and d.status='review';
   if v_same is not null then return jsonb_build_object('why', 'duplicate', 'doc_id', v_doc, 'same_as', v_same); end if;
  end if;
 end if;
 -- The same content already went (or waits) as a page of an invoice of several originals: never again alone.
 if exists(select 1 from public.invoice_qb_outbox o where o.parts is not null and o.state <> 'cancelled' and o.to_address=q->>'to' and o.id is distinct from p_row
           and o.parts @> jsonb_build_array(jsonb_build_object('sha256', f.current_sha256))) then
  return jsonb_build_object('why', 'part_already_sent', 'doc_id', v_doc);
 end if;
 -- An invoice a person put together from several originals before any of them went: one PDF, by its first original. Once one of them
 -- went (they go as they come), the others go one by one too.
 select h.file_id into v_head from public.invoice_docs d join public.invoice_docs h on h.id=coalesce(d.merged_into, d.id)
  where d.file_id=f.id and d.sha256=f.current_sha256 and h.status='posted' and (d.merged_into is not null or exists(select 1 from public.invoice_docs x where x.merged_into=d.id)) limit 1;
 if v_head is not null then
  select * into m from public.invoice_qb_merges_of(array[v_head]) x where x.head_file=v_head;
  if m.head_file is not null and coalesce(m.why, '') <> 'part_changed' then
   select exists(select 1 from jsonb_array_elements(m.parts) e join public.invoice_qb_outbox o on o.sha256=e->>'sha256' and o.to_address=q->>'to' and o.state<>'cancelled' and o.id is distinct from p_row)
     or exists(select 1 from jsonb_array_elements(m.parts) e join public.invoice_files pf on pf.id=(e->>'file_id')::uuid where pf.drive_state in ('missing','trashed'))
    into v_busy;
   if not v_busy then
    if v_head = f.id then return jsonb_build_object('sha256', m.composite, 'parts', m.parts, 'doc_id', m.head_doc); end if;
    return jsonb_build_object('why', 'with_first_page', 'doc_id', v_doc);
   end if;
  end if;
 end if;
 return jsonb_build_object('sha256', f.current_sha256, 'doc_id', v_doc);
end $$;

-- A send whose result is not known goes again by itself when it was looked for and not found, up to three times. Not when the sent mail
-- holds the same marks with something else (a person looks: the reason says so).
create or replace function public.invoice_qb_unknown_auto(p_id uuid) returns boolean
language sql stable security invoker set search_path=public,pg_temp as $$
 select exists(select 1 from public.invoice_qb_outbox o where o.id=p_id and o.route='invoice-intake' and o.state='unknown' and o.stop_requested_at is null
  and coalesce(o.last_error, '') !~ '(same_drive_id_other_content|found_unverified)'
  and coalesce(o.result->>'seen_message', '') = ''
  and (select count(*) from public.invoice_events e where e.file_id=o.file_id and e.kind='qb_requeued' and e.data->>'outbox_id'=o.id::text) < 3);
$$;

-- What may be queued now. With the switch on, the rules of invoice_qb_ready_all; off, exactly as before.
create or replace function public.invoice_qb_ready(p_file uuid) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare q jsonb := public.invoice_setting('qb'); f public.invoice_files; m record; v_doc uuid;
begin
 -- 要確認を待たない転送（20270111090000・スイッチ qb_all）: every original, whatever waits for a person.
 if public.invoice_qb_all_on() then return public.invoice_qb_ready_all(p_file); end if;
 select * into f from public.invoice_files where id=p_file;
 if f.id is null or f.current_sha256 is null then return jsonb_build_object('why', 'not_found'); end if;
 if f.source not in ('drive','ftm') then return jsonb_build_object('why', 'not_new_intake'); end if;
 if coalesce(q->>'route','') not in ('invoice-intake','external') then return jsonb_build_object('why', 'route_not_assigned'); end if;
 if not coalesce(f.drive_created_at >= public.invoice_qb_since_at(), false) then return jsonb_build_object('why', 'before_since'); end if;
 -- Every document of the current content is settled and one is posted: possible duplicates, replaced originals and documents
 -- that could not be read are still waiting for a person (review), so they are never queued.
 select d0.id into v_doc from public.invoice_docs d0 where d0.file_id=f.id and d0.sha256=f.current_sha256 and d0.status='posted' order by d0.doc_index limit 1;
 if f.intake_status <> 'posted' or v_doc is null
    or exists(select 1 from public.invoice_docs d where d.file_id=f.id and d.sha256=f.current_sha256 and d.status='review') then
  return jsonb_build_object('why', 'not_ready');
 end if;
 if public.invoice_rename_waiting(f.id) then return jsonb_build_object('why', 'rename_waiting', 'doc_id', v_doc); end if;
 select * into m from public.invoice_qb_merges_of(array[f.id]) x where x.head_file=f.id;
 if m.head_file is not null then
  -- The old forwarder (route external) cannot send an invoice of several originals as one: it waits out of its ledger as before.
  if coalesce(q->>'route','') <> 'invoice-intake' then return jsonb_build_object('why', 'multi_file', 'doc_id', m.head_doc); end if;
  if m.why is not null then return jsonb_build_object('why', m.why, 'doc_id', m.head_doc); end if;
  return jsonb_build_object('sha256', m.composite, 'parts', m.parts, 'doc_id', m.head_doc);
 end if;
 -- The same content already went as a page of an invoice of several originals: never sent again alone.
 if exists(select 1 from public.invoice_qb_outbox o where o.parts is not null and o.state <> 'cancelled' and o.to_address=q->>'to'
           and o.parts @> jsonb_build_array(jsonb_build_object('sha256', f.current_sha256))) then
  return jsonb_build_object('why', 'part_already_sent', 'doc_id', v_doc);
 end if;
 return jsonb_build_object('sha256', f.current_sha256, 'doc_id', v_doc);
end $$;

-- The originals the worker queues (every run). Off: exactly as before.
create or replace function public.invoice_qb_candidates(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare q jsonb := public.invoice_setting('qb');
begin
 if public.invoice_qb_all_on() then
  -- 要確認を待たない転送: originals none of whose content is in the ledger yet (one cheap look each), then the full rules one by one.
  return (select coalesce(jsonb_agg(jsonb_build_object('file_id', c.id) order by c.ingested_at), '[]') from (
   select x.id, x.ingested_at from (
    select f.id, f.ingested_at from public.invoice_files f
    where f.source in ('drive','ftm') and f.current_sha256 is not null and f.drive_created_at >= (select public.invoice_qb_since_at())
     and not exists(select 1 from public.invoice_qb_outbox o where o.sha256=f.current_sha256 and o.to_address=q->>'to'
       and not (o.state='cancelled' and coalesce(o.last_error, '') = any(public.invoice_qb_all_resumable())))
     and not exists(select 1 from public.invoice_qb_outbox o where o.parts is not null and o.state<>'cancelled' and o.to_address=q->>'to'
       and o.parts @> jsonb_build_array(jsonb_build_object('sha256', f.current_sha256)))
    offset 0) x
   where not (public.invoice_qb_ready_all(x.id) ? 'why')
   order by x.ingested_at limit coalesce((p->>'limit')::int, 20)) c);
 end if;
 return (select coalesce(jsonb_agg(jsonb_build_object('file_id', c.id)), '[]') from (
  select f.id from public.invoice_files f
  left join public.invoice_qb_merges() m on m.head_file=f.id
  cross join lateral (select 'qb-' || coalesce(m.composite, f.current_sha256) || '-' || md5(q->>'to') k) kk
  -- Moto 2026-10-12: an original goes to QuickBooks once it is posted (「この内容で反映」 or automatically) and renamed.
  where f.source in ('drive','ftm') and f.current_sha256 is not null and f.intake_status='posted'
   and f.drive_created_at >= (select public.invoice_qb_since_at())
   and exists(select 1 from public.invoice_docs d0 where d0.file_id=f.id and d0.sha256=f.current_sha256 and d0.status='posted')
   -- Possible duplicates, replaced originals and documents that could not be read wait for a person (review): never forwarded before.
   and not exists(select 1 from public.invoice_docs d where d.file_id=f.id and d.sha256=f.current_sha256 and d.status='review')
   and f.id not in (select w.file_id from public.invoice_rename_waiting_all() w)
   -- An invoice of several originals (merged_into) goes as one PDF when this system sends and nothing of it is sent or under way.
   and (m.head_file is null or (coalesce(q->>'route','') = 'invoice-intake' and m.why is null))
   and not exists(select 1 from public.invoice_qb_outbox o where o.parts is not null and o.state <> 'cancelled' and o.to_address=q->>'to'
                  and m.head_file is null and o.parts @> jsonb_build_array(jsonb_build_object('sha256', f.current_sha256)))
   -- Any row of the same key (also one taken back before it was sent) keeps it out, unless invoice_qb_enqueue brings that row back.
   and not exists(select 1 from public.invoice_qb_outbox o where o.attempt_key=kk.k
     and not (o.state='cancelled' and ((o.last_error='multi_file' and o.parts is null and m.head_file is null)
       or (o.last_error='recon_cancelled' and exists(select 1 from public.invoice_docs dr where dr.id=coalesce(m.head_doc,
            (select d1.id from public.invoice_docs d1 where d1.file_id=f.id and d1.sha256=f.current_sha256 and d1.status='posted' order by d1.doc_index limit 1))
          and dr.recon_status='reconciled')))))
  order by f.ingested_at limit coalesce((p->>'limit')::int, 20)) c);
end $$;

create or replace function public.invoice_qb_enqueue(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare q jsonb := public.invoice_setting('qb'); r jsonb; o public.invoice_qb_outbox; v_file uuid := (p->>'file_id')::uuid; k text;
begin
 -- Same readiness as invoice_qb_candidates (invoice_qb_ready: intake_status 'posted' with nothing in review, invoice_rename_waiting,
 -- the start, the route; merged_into: an invoice of several originals goes as one PDF, or waits as multi_file on the old route),
 -- checked again at the moment of queuing.
 r := public.invoice_qb_ready(v_file);
 if r->>'why' = 'not_found' then raise exception 'not_found'; end if;
 if r ? 'why' then return jsonb_build_object('queued', false, 'why', r->>'why'); end if;
 k := 'qb-' || (r->>'sha256') || '-' || md5(q->>'to');
 select * into o from public.invoice_qb_outbox where attempt_key=k for update;
 if o.id is not null then
  -- A row taken back before it was sent comes back by itself only when what took it back is over: the invoice it waited for as
  -- several originals is one original again (unmerged), or its reconciliation that was taken back is given again.
  if o.state = 'cancelled' and ((o.last_error = 'multi_file' and o.parts is null and r->'parts' is null)
       or (public.invoice_qb_all_on() and o.last_error = any(public.invoice_qb_all_resumable()))
       or (o.last_error = 'recon_cancelled' and exists(select 1 from public.invoice_docs d where d.id=(r->>'doc_id')::uuid and d.recon_status='reconciled'))) then
   update public.invoice_qb_outbox set state='pending', file_id=v_file, route=q->>'route', attempts=least(attempts, 4), reserved_by=null, reserved_at=null,
    next_at=null, last_error=null, stop_requested_at=null, updated_at=now() where id=o.id;
   perform public.invoice_event(null, v_file, 'worker', 'qb_resumed', jsonb_build_object('to', q->>'to', 'why', o.last_error));
   return jsonb_build_object('queued', true, 'id', o.id, 'resumed', true);
  end if;
  return jsonb_build_object('queued', false, 'why', 'already');
 end if;
 insert into public.invoice_qb_outbox(file_id, sha256, to_address, route, attempt_key, parts)
 values(v_file, r->>'sha256', q->>'to', q->>'route', k, r->'parts')
 on conflict do nothing returning * into o;
 if o.id is null then return jsonb_build_object('queued', false, 'why', 'already'); end if;
 perform public.invoice_event(null, v_file, 'worker', 'qb_queued', jsonb_build_object('to', q->>'to', 'pages', jsonb_array_length(coalesce(r->'parts', '[]'::jsonb))));
 return jsonb_build_object('queued', true, 'id', o.id);
end $$;

-- The settings and the original again, just before sending. An app receipt (source app) as before.
create or replace function public.invoice_qb_send_context(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare o public.invoice_qb_outbox; f public.invoice_files; q jsonb := public.invoice_setting('qb'); g public.invoice_gmail_auth; v_why text; m record;
 ar record; v_now jsonb; v_app text; v_all boolean := public.invoice_qb_all_on(); v_rd jsonb; d0 record;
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
 -- 要確認を待たない転送（20270111090000）: the rules of queuing again, just before sending (a person may have marked it 重複 or 取消 since).
 if v_all and f.source in ('drive','ftm') then v_rd := public.invoice_qb_ready_all(f.id, o.id); end if;
 v_why := case
  when o.stop_requested_at is not null then 'recon_cancelled'
  when not coalesce((q->>'enabled')::boolean, false) then 'qb_off'
  when coalesce(q->>'route', '') <> 'invoice-intake' then 'route_changed'
  when o.to_address is distinct from q->>'to' then 'to_changed'
  when f.source <> 'app' and not coalesce(f.drive_created_at >= public.invoice_qb_since_at(), false) then 'before_since'
  -- アプリのレシート（20261231110000・Moto 2026-12-09「登録したらすぐ送る」）は読まず・反映せずに送る（archived）。ほかは反映したものだけ
  when v_rd->>'why' in ('duplicate','rejected','superseded','not_voucher') then v_rd->>'why'
  when v_rd is null and f.intake_status <> case when f.source = 'app' then 'archived' else 'posted' end then 'not_posted'
  when v_app is not null then v_app
  when o.parts is null and f.current_sha256 is distinct from o.sha256 then 'content_changed'
  when o.parts is not null and m.head_file is null then 'merge_changed'
  when o.parts is not null and m.why = 'part_changed' then 'content_changed'
  when o.parts is not null and m.composite is distinct from o.sha256 then 'merge_changed'
  when v_rd is null and public.invoice_rename_waiting(f.id) then 'rename_waiting'
  when o.parts is not null and m.why is not null and not (v_rd is not null and m.why = 'rename_waiting') then m.why
  when g.id is null or g.status is distinct from 'ok' or g.refresh_token is null then 'gmail_not_ok'
  when g.account is null or lower(g.account) <> lower(coalesce(q->>'from','')) then 'sender_mismatch'
 end;
 if v_why is not null then return jsonb_build_object('ok', false, 'why', v_why); end if;
 -- What the attachment is named with: the original's posted name once it has it; otherwise what was read (never 要確認_…).
 select x.invoice_date, coalesce(x.vendor_name, x.vendor_raw) vendor, x.invoice_no, x.doc_type into d0 from public.invoice_docs x
  where x.file_id=f.id and x.sha256=f.current_sha256 order by (x.status='posted') desc, x.doc_index limit 1;
 return jsonb_build_object('ok', true, 'named', v_rd is null or (f.intake_status='posted' and not public.invoice_rename_waiting(f.id) and coalesce(f.rename_key, '') not like 'exc:%'),
  'known', case when v_rd is not null then jsonb_build_object('invoice_date', d0.invoice_date, 'vendor', d0.vendor, 'invoice_no', d0.invoice_no, 'doc_type', d0.doc_type, 'original_name', f.original_name) end,
  -- the same Drive original went before with other content (it was replaced in Drive): this one goes as a correction (訂正_)
  'replaces', v_rd is not null and exists(select 1 from public.invoice_qb_outbox b where b.file_id=f.id and b.id<>o.id and b.state='sent' and b.sha256<>o.sha256 and b.parts is null and o.parts is null),
  'to', o.to_address, 'from', g.account, 'attempt_key', o.attempt_key, 'sha256', o.sha256,
  'reserved_at', o.reserved_at, 'file', jsonb_build_object('id', f.id, 'drive_file_id', f.drive_file_id, 'current_name', f.current_name, 'mime_type', f.mime_type,
   'size', (select v.size_bytes from public.invoice_file_versions v where v.file_id=f.id and v.sha256=o.sha256 limit 1)),
  -- the pages, in the order they are joined into one PDF (each one's content is checked against its sha256 before joining)
  'parts', (select jsonb_agg(jsonb_build_object('file_id', pf.id, 'drive_file_id', pf.drive_file_id, 'current_name', pf.current_name, 'mime_type', pf.mime_type,
     'sha256', e->>'sha256', 'part_no', (e->>'part_no')::int) order by (e->>'part_no')::int, pf.id)
   from jsonb_array_elements(o.parts) e join public.invoice_files pf on pf.id=(e->>'file_id')::uuid));
end $$;

create or replace function public.invoice_qb_content_changed(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare o public.invoice_qb_outbox; f public.invoice_files;
begin
 select * into o from public.invoice_qb_outbox where id=(p->>'id')::uuid for update;
 if o.id is null or o.state <> 'sending' or o.reserved_by is distinct from p->>'owner' then return jsonb_build_object('ok', false); end if;
 if p->>'why' in ('merge_changed', 'part_already_sent', 'duplicate', 'rejected', 'superseded', 'not_voucher') then
  update public.invoice_qb_outbox set state='cancelled', last_error=p->>'why', next_at=null, updated_at=now() where id=o.id;
  perform public.invoice_event(null, o.file_id, 'worker', 'qb_' || (p->>'why'), jsonb_build_object('outbox_id', o.id));
  return jsonb_build_object('ok', true);
 end if;
 update public.invoice_qb_outbox set state='cancelled', last_error='content_changed', next_at=null, updated_at=now() where id=o.id;
 update public.invoice_files set drive_checked_at=null where id=o.file_id returning * into f;
 update public.invoice_files set drive_checked_at=null
 where o.parts is not null and id in (select (e->>'file_id')::uuid from jsonb_array_elements(o.parts) e);
 perform public.invoice_event(null, o.file_id, 'worker', 'qb_content_changed', jsonb_build_object('outbox_id', o.id));
 perform public.invoice_qb_alert_put(jsonb_build_object('kind', 'content_changed', 'key', 'content_changed:' || o.id,
  'data', jsonb_build_object('name', f.current_name, 'store', f.store_id, 'store_label', (select s.label from public.invoice_stores s where s.store_id=f.store_id), 'outbox_id', o.id, 'drive_file_id', f.drive_file_id)));
 return jsonb_build_object('ok', true);
end $$;

create or replace function public.invoice_qb_has_due(p jsonb) returns boolean
language sql stable security invoker set search_path=public,pg_temp as $$
 select coalesce(public.invoice_setting('qb')->>'route', '') = 'invoice-intake'
  and exists(select 1 from public.invoice_gmail_auth where id=1 and status='ok' and refresh_token is not null)
  and exists(select 1 from public.invoice_qb_outbox where route='invoice-intake' and state in ('pending','error') and (next_at is null or next_at<=now()) and attempts < public.invoice_qb_max_tries());
$$;

create or replace function public.invoice_qb_reserve(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare o public.invoice_qb_outbox;
begin
 update public.invoice_qb_outbox set state='sending', attempts=attempts+1, reserved_by=p->>'owner', reserved_at=now(), updated_at=now()
 where id=(select id from public.invoice_qb_outbox where state in ('pending','error') and (next_at is null or next_at<=now())
            and attempts < public.invoice_qb_max_tries() and route='invoice-intake' order by created_at limit 1 for update skip locked)
 returning * into o;
 return case when o.id is null then null else to_jsonb(o) end;
end $$;

create or replace function public.invoice_qb_status(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid;
begin
 if coalesce(p->>'monitor', '') <> 'true' then perform public.invoice_require(actor, array['ceo','gm','office','office_crew']); end if;
 return jsonb_build_object(
  'counts', (select coalesce(jsonb_object_agg(r, s), '{}') from (select route r, jsonb_object_agg(state, n) s from (
     select route, state, count(*) n from public.invoice_qb_outbox where state <> 'cancelled' or last_error = 'content_changed' group by route, state) a group by route) b),
  'stopped', (select count(*) from public.invoice_qb_outbox where route='invoice-intake' and state='error' and attempts >= public.invoice_qb_max_tries()),
  'waiting_30', (select count(*) from public.invoice_qb_outbox where route='invoice-intake' and state in ('pending','error') and attempts < public.invoice_qb_max_tries() and created_at < now() - interval '30 minutes'),
  'external_waiting', (select count(*) from public.invoice_qb_outbox where route='external' and state in ('pending','error','sending') and attempts < public.invoice_qb_max_tries()),
  'oldest_waiting', (select min(created_at) from public.invoice_qb_outbox where route='invoice-intake' and state in ('pending','error','sending') and attempts < public.invoice_qb_max_tries()),
  'rows', (select coalesce(jsonb_agg(to_jsonb(x) order by x.updated_at desc), '[]') from (
     select o.id, o.route, o.state, o.attempts, o.next_at, o.last_error, o.message_id, o.created_at, o.reserved_at, o.sent_at, o.updated_at, o.result,
      f.store_id, f.current_name, f.drive_file_id, f.renamed_at, (select max(d.posted_at) from public.invoice_docs d where d.file_id=f.id and d.status='posted') posted_at
     from public.invoice_qb_outbox o join public.invoice_files f on f.id=o.file_id
     where o.state <> 'cancelled' or o.last_error = 'content_changed'
     order by o.updated_at desc limit least(coalesce((p->>'limit')::int, 40), 100)) x),
  -- What needs a person (unknown, or this system's row that used its five tries), oldest first, apart from the recent rows: an old
  -- one is never pushed out of sight by newer sends.
  'open_total', (select count(*) from public.invoice_qb_outbox where state='unknown' or (route='invoice-intake' and state='error' and attempts >= public.invoice_qb_max_tries())),
  'open', (select coalesce(jsonb_agg(to_jsonb(x) order by x.updated_at), '[]') from (
     select o.id, o.route, o.state, o.attempts, o.next_at, o.last_error, o.message_id, o.created_at, o.reserved_at, o.sent_at, o.updated_at, o.result,
      f.store_id, f.current_name, f.drive_file_id, f.renamed_at, (select max(d.posted_at) from public.invoice_docs d where d.file_id=f.id and d.status='posted') posted_at
     from public.invoice_qb_outbox o join public.invoice_files f on f.id=o.file_id
     where o.state='unknown' or (o.route='invoice-intake' and o.state='error' and o.attempts >= public.invoice_qb_max_tries())
     order by o.updated_at limit 100) x),
  'notices_failed', (select count(*) from public.invoice_qb_alerts where created_at > now() - interval '7 days' and (email_state='failed' or line_state='failed')),
  'gmail', public.invoice_gmail_public('{}'::jsonb),
  'qb', public.invoice_setting('qb'),
  'notify', public.invoice_setting('qb_notify'),
  -- 要確認を待たない転送（20270111090000）: on or off, and every original since the start by what became of it
  'all', public.invoice_qb_all_on(), 'coverage', case when public.invoice_qb_all_on() then public.invoice_qb_coverage('{}'::jsonb) end);
end $$;

create or replace function public.invoice_qb_doc_states(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid; q jsonb := public.invoice_setting('qb'); res jsonb := '{}'::jsonb; v_id text;
 d public.invoice_docs; h public.invoice_docs; o public.invoice_qb_outbox; m record; shas text[]; v_last text; v_cid uuid; rd jsonb;
begin
 perform public.invoice_require(actor, array['ceo','gm','office','office_crew']);
 if jsonb_typeof(p->'doc_ids') is distinct from 'array' or jsonb_array_length(p->'doc_ids') > 200 then raise exception 'bad_value'; end if;
 for v_id in select distinct x from jsonb_array_elements_text(p->'doc_ids') x where x ~ '^[0-9a-fA-F-]{36}$' loop
  select * into d from public.invoice_docs where id=v_id::uuid;
  if d.id is null then continue; end if;
  select * into h from public.invoice_docs where id=coalesce(d.merged_into, d.id);
  shas := array(select x.sha256 from public.invoice_docs x where x.id=h.id or x.merged_into=h.id);
  m := null;
  select * into m from public.invoice_qb_merges_of(array[h.file_id]) x where x.head_doc=h.id;
  o := null;
  select * into o from public.invoice_qb_outbox ob where ob.to_address=q->>'to' and ob.state<>'cancelled'
   and ob.sha256 = coalesce(m.composite, h.sha256) order by ob.created_at desc limit 1;
  -- an invoice of several originals every page of which is in QuickBooks already (by hand, or in an earlier send)
  if o.id is null and array_length(shas, 1) > 1 and not exists(select 1 from unnest(shas) z
       where not exists(select 1 from public.invoice_qb_outbox ob where ob.state='sent' and ob.to_address=q->>'to' and ob.sha256=z)
        and not exists(select 1 from public.invoice_qb_outbox ob where ob.parts is not null and ob.state='sent' and ob.to_address=q->>'to'
         and ob.parts @> jsonb_build_array(jsonb_build_object('sha256', z)))) then
   select * into o from public.invoice_qb_outbox ob where ob.state='sent' and ob.to_address=q->>'to'
    and ob.id in (select x.id from public.invoice_qb_outbox x where x.sha256 = any(shas)
     union select x.id from unnest(shas) z join public.invoice_qb_outbox x on x.parts @> jsonb_build_array(jsonb_build_object('sha256', z)) where x.parts is not null)
   order by ob.sent_at desc nulls last limit 1;
  end if;
  if o.id is null then
   select ob.id, ob.last_error into v_cid, v_last from public.invoice_qb_outbox ob where ob.to_address=q->>'to' and ob.sha256 = coalesce(m.composite, h.sha256)
    and ob.state='cancelled' order by ob.updated_at desc limit 1;
   rd := public.invoice_qb_ready(h.file_id);
   -- can_retry: 「もう一度送る」 would wait it again now (the same rule as invoice_qb_retry; the screen shows the button only then)
   res := res || jsonb_build_object(d.id::text, jsonb_build_object('state', 'not_sent', 'why', coalesce(v_last, rd->>'why'),
     'cancelled', v_last is not null, 'cancelled_id', v_cid, 'pages', coalesce(array_length(shas, 1), 1),
     'can_retry', coalesce(v_last in ('content_changed','merge_changed','recon_cancelled') and not (rd ? 'why')
       and (v_last <> 'recon_cancelled' or h.recon_status = 'reconciled'), false)));
  else
   res := res || jsonb_build_object(d.id::text, jsonb_build_object('id', o.id,
     'state', case o.state when 'pending' then 'queued' when 'sending' then 'sending' when 'sent' then 'sent' when 'error' then 'failed' else o.state end,
     'manual', o.route = 'manual', 'combined', o.parts is not null, 'attempts', o.attempts, 'stopped', o.state = 'error' and o.attempts >= public.invoice_qb_max_tries(),
     'last_error', o.last_error, 'sent_at', o.sent_at, 'ack', o.ack, 'ack_at', o.ack_at, 'next_at', o.next_at, 'pages', coalesce(array_length(shas, 1), 1),
     'route', o.route, 'can_retry', o.state = 'error' and o.route = 'invoice-intake', 'stop_requested', o.stop_requested_at is not null));
  end if;
 end loop;
 return jsonb_build_object('enabled', coalesce((q->>'enabled')::boolean, false), 'route', q->>'route', 'states', res);
end $$;

create or replace function public.invoice_qb_result(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare o public.invoice_qb_outbox; s text := p->>'state';
begin
 if s not in ('sent','error','unknown','pending') then raise exception 'bad_state'; end if;
 select * into o from public.invoice_qb_outbox where id=(p->>'id')::uuid for update;
 if o.id is null then raise exception 'not_found'; end if;
 -- A person (accounting, 事務Crew, GM, CEO) may only settle an unknown result after checking the sender's records.
 if nullif(p->>'actor','') is not null and p->>'actor' <> 'external' then
  perform public.invoice_require((p->>'actor')::uuid, array['ceo','gm','office','office_crew']);
  if o.state <> 'unknown' or s not in ('sent','pending') then raise exception 'invalid_state'; end if;
 end if;
 -- The external sender may only report on its own rows, and only after reserving them.
 if p->>'actor' = 'external' and (o.route <> 'external' or o.state not in ('sending','unknown') or s = 'pending') then raise exception 'invalid_state'; end if;
 if s='pending' then
  -- Only a person who checked the sender's records may re-queue an unknown send.
  if o.state<>'unknown' then raise exception 'invalid_state'; end if;
  perform public.invoice_require(nullif(p->>'actor','')::uuid, array['ceo','gm','office','office_crew']);
 end if;
 if o.state='sent' then return jsonb_build_object('ok', true, 'state', 'sent'); end if;
 if o.stop_requested_at is not null and s in ('error','pending') then
  update public.invoice_qb_outbox set state='cancelled', last_error='recon_cancelled', next_at=null, reserved_by=null, reserved_at=null,
   result=coalesce(p->'result', result),
   -- stopped before sending (send_context said recon_cancelled): not a try
   attempts=case when s='pending' then least(attempts, 4) when p->>'error' = 'recon_cancelled' then greatest(attempts-1, 0) else attempts end,
   updated_at=now()
  where id=o.id;
  perform public.invoice_event(null, o.file_id, coalesce(p->>'actor','worker'), 'qb_cancelled',
   jsonb_build_object('why', 'recon_cancelled', 'outbox_id', o.id, 'state', s, 'error', left(p->>'error',300)));
  return jsonb_build_object('ok', true, 'state', 'cancelled', 'why', 'recon_cancelled');
 end if;
 update public.invoice_qb_outbox set state=s, sent_at=case when s='sent' then now() else sent_at end,
  message_id=coalesce(p->>'message_id', message_id), result=coalesce(p->'result', result), last_error=left(p->>'error',300),
  -- 要確認を待たない転送: after five tries it goes on every 6 hours (a technical failure mends itself; the notice was given once)
  next_at=case when s='error' then now() + make_interval(mins => case when attempts >= 5 then 360 else least(720, 15 * power(2, least(attempts,5))::int) end) end,
  -- a person who checked the sent mail and sends again gives one more try (no more): a row that had used its five would wait forever
  attempts=case when s='pending' then least(attempts, 4) else attempts end, updated_at=now()
 where id=o.id;
 perform public.invoice_event(null, o.file_id, coalesce(p->>'actor','worker'), 'qb_'||s, jsonb_build_object('message_id', p->>'message_id', 'error', left(p->>'error',300)));
 return jsonb_build_object('ok', true, 'state', s);
end $$;

create or replace function public.invoice_qb_alert_scan(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare rs timestamptz; v_n int := 0; r record; v_day text := to_char(now() at time zone 'Pacific/Honolulu', 'YYYY-MM-DD');
 w30 int; unk int; stp int; ext int;
begin
 begin rs := nullif(public.invoice_setting('qb')->>'route_since', '')::timestamptz; exception when others then rs := null; end;
 if rs is null then return jsonb_build_object('made', 0); end if;
 perform pg_advisory_xact_lock(hashtext('invoice_qb_alert_scan'));
 for r in select o.id, o.sent_at, o.created_at, o.reserved_at, o.message_id, f.current_name, f.store_id, f.renamed_at,
   (select max(d.posted_at) from public.invoice_docs d where d.file_id=f.id and d.status='posted') posted_at
  from public.invoice_qb_outbox o join public.invoice_files f on f.id=o.file_id
  where o.route='invoice-intake' and o.state='sent' and o.sent_at >= rs and o.result->>'via' = 'gmail' order by o.sent_at limit 1 loop
  if public.invoice_qb_alert_put(jsonb_build_object('kind', 'first_sent', 'key', 'first_sent:' || rs::text, 'data', jsonb_build_object('name', r.current_name, 'store', r.store_id, 'store_label', (select s.label from public.invoice_stores s where s.store_id=r.store_id),
     'posted_at', r.posted_at, 'renamed_at', r.renamed_at, 'queued_at', r.created_at, 'started_at', r.reserved_at, 'sent_at', r.sent_at, 'message_id', r.message_id))) then v_n := v_n + 1; end if;
 end loop;
 -- Each kind leaves out what was already told before taking 20, so the next scan goes on to what is not told yet.
 -- unknown: once per unknown (the try, and how many times a person sent it again: a resend can end unknown at the same try).
 for r in select o.id, o.route, o.attempts, o.last_error, o.updated_at, f.current_name, f.store_id, k.key from public.invoice_qb_outbox o join public.invoice_files f on f.id=o.file_id
  cross join lateral (select 'unknown:' || o.id || ':' || o.attempts || ':'
     || (select count(*) from public.invoice_events e where e.file_id = o.file_id and e.kind = 'qb_pending') as key) k
  where o.state='unknown' and o.updated_at >= rs and not (public.invoice_qb_all_on() and public.invoice_qb_unknown_auto(o.id)) and not exists(select 1 from public.invoice_qb_alerts a where a.key = k.key) order by o.updated_at limit 20 loop
  if public.invoice_qb_alert_put(jsonb_build_object('kind', 'unknown', 'key', r.key, 'data', jsonb_build_object('name', r.current_name,
     'store', r.store_id, 'store_label', (select s.label from public.invoice_stores s where s.store_id=r.store_id), 'outbox_id', r.id, 'route', r.route, 'error', r.last_error, 'at', r.updated_at))) then v_n := v_n + 1; end if;
 end loop;
 for r in select o.id, o.route, o.attempts, o.last_error, o.updated_at, f.current_name, f.store_id from public.invoice_qb_outbox o join public.invoice_files f on f.id=o.file_id
  where o.state='error' and o.attempts >= 5 and o.updated_at >= rs and not exists(select 1 from public.invoice_qb_alerts a where a.key = 'error_final:' || o.id)
  order by o.updated_at limit 20 loop
  if public.invoice_qb_alert_put(jsonb_build_object('kind', 'error_final', 'key', 'error_final:' || r.id, 'data', jsonb_build_object('name', r.current_name,
     'store', r.store_id, 'store_label', (select s.label from public.invoice_stores s where s.store_id=r.store_id), 'outbox_id', r.id, 'route', r.route, 'error', r.last_error, 'attempts', r.attempts, 'goes_on', public.invoice_qb_max_tries() > 5, 'at', r.updated_at))) then v_n := v_n + 1; end if;
 end loop;
 for r in select f.id, f.current_name, f.store_id, f.intake_status, f.last_error, f.updated_at from public.invoice_files f
  where ((f.intake_status = 'error' and f.attempts >= 3) or f.intake_status = 'unsupported') and f.updated_at >= rs
   and not exists(select 1 from public.invoice_qb_alerts a where a.key = 'intake_error:' || f.id || ':' || f.intake_status) order by f.updated_at limit 20 loop
  if public.invoice_qb_alert_put(jsonb_build_object('kind', 'intake_error', 'key', 'intake_error:' || r.id || ':' || r.intake_status, 'data', jsonb_build_object('name', r.current_name,
     'store', r.store_id, 'store_label', (select s.label from public.invoice_stores s where s.store_id=r.store_id), 'status', r.intake_status, 'error', left(r.last_error, 120), 'at', r.updated_at))) then v_n := v_n + 1; end if;
 end loop;
 for r in select f.id, f.current_name, f.store_id, f.rename_error, f.updated_at from public.invoice_files f
  where f.rename_state = 'error' and f.rename_attempts >= 3 and f.updated_at >= rs
   and not exists(select 1 from public.invoice_qb_alerts a where a.key = 'rename_error:' || f.id) order by f.updated_at limit 20 loop
  if public.invoice_qb_alert_put(jsonb_build_object('kind', 'rename_error', 'key', 'rename_error:' || r.id, 'data', jsonb_build_object('name', r.current_name,
     'store', r.store_id, 'store_label', (select s.label from public.invoice_stores s where s.store_id=r.store_id), 'error', left(r.rename_error, 120), 'holds', not public.invoice_qb_all_on(), 'at', r.updated_at))) then v_n := v_n + 1; end if;
 end loop;
 select count(*) into w30 from public.invoice_qb_outbox where route='invoice-intake' and state in ('pending','error') and attempts < public.invoice_qb_max_tries() and created_at < now() - interval '30 minutes' and created_at >= rs;
 select count(*) into unk from public.invoice_qb_outbox uo where uo.state='unknown' and not (public.invoice_qb_all_on() and public.invoice_qb_unknown_auto(uo.id)) and updated_at < now() - interval '12 hours' and updated_at >= rs;
 select count(*) into stp from public.invoice_qb_outbox where state='error' and attempts >= public.invoice_qb_max_tries() and updated_at < now() - interval '12 hours' and updated_at >= rs;
 select count(*) into ext from public.invoice_qb_outbox where route='external' and state in ('pending','error','sending') and attempts < 5 and created_at < now() - interval '3 hours';
 if w30 + unk + stp + ext > 0 then
  if public.invoice_qb_alert_put(jsonb_build_object('kind', 'backlog', 'key', 'backlog:' || v_day, 'data', jsonb_build_object('waiting', w30, 'unknown', unk, 'stopped', stp,
     'external', ext, 'oldest', (select min(created_at) from public.invoice_qb_outbox where route='invoice-intake' and state in ('pending','error') and attempts < 5),
     'gmail', (select status from public.invoice_gmail_auth where id=1)))) then v_n := v_n + 1; end if;
 end if;
 return jsonb_build_object('made', v_n);
end $$;

create or replace function public.invoice_settings_save(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid; k text := p->>'key'; v jsonb := p->'value'; cur jsonb;
 g_status text; g_token text; g_account text; g_scopes text[]; g_check jsonb;
begin
 perform public.invoice_require(actor, array['ceo','gm']);
 if k not in ('mode','rules','qb','qb_external','qb_notify','qb_all') then raise exception 'bad_key'; end if;
 if jsonb_typeof(v) is distinct from 'object' then raise exception 'bad_value'; end if;
 if k = 'qb_external' and (select count(*) from jsonb_object_keys(v) x where x <> 'enabled') > 0 then raise exception 'field_not_editable'; end if;
 -- Where the notices go (UI案56 decision 1): three switches and nothing else.
 if k = 'qb_notify' and ((select count(*) from jsonb_object_keys(v) x where x not in ('app','email','line')) > 0
    or exists(select 1 from jsonb_each(v) e where jsonb_typeof(e.value) <> 'boolean')) then raise exception 'bad_value'; end if;
 -- 要確認を待たない転送（20270111090000）: one switch; when it was turned on is written here.
 if k = 'qb_all' then
  if (select count(*) from jsonb_object_keys(v) x where x <> 'enabled') > 0 or jsonb_typeof(v->'enabled') is distinct from 'boolean' then raise exception 'bad_value'; end if;
  if (v->>'enabled')::boolean then v := v || jsonb_build_object('at', now()); end if;
 end if;
 cur := public.invoice_setting(k);
 if k='rules' then
  if (v ? 'price_jump_pct') and not ((v->>'price_jump_pct')::numeric between 1 and 100) then raise exception 'bad_value'; end if;
  if (v ? 'total_tolerance_cents') and not ((v->>'total_tolerance_cents')::int between 0 and 100) then raise exception 'bad_value'; end if;
  if (v ? 'closed_through') and v->>'closed_through' is not null and (v->>'closed_through') !~ '^\d{4}-\d{2}$' then raise exception 'bad_value'; end if;
 end if;
 if k='qb' and (v ? 'route') and v->>'route' is not null and v->>'route' not in ('invoice-intake','external') then raise exception 'bad_value'; end if;
 if k='qb' and (v ? 'to') then raise exception 'field_not_editable'; end if;
 -- The sender (set once by SQL) and the moment this system took over are never set from a screen.
 if k='qb' and ((v ? 'from') or (v ? 'route_since')) then raise exception 'field_not_editable'; end if;
 -- This system sends only from the Gmail of qb.from, connected with both scopes (sending, and reading the sent mail), checked
 -- (確かめる) after connecting, and, when an original had been sent before, found again in the sent mail by the same search.
 if k='qb' and v->>'route' = 'invoice-intake' and coalesce(cur->>'route','') <> 'invoice-intake' then
  select status, refresh_token, account, scopes, check_result into g_status, g_token, g_account, g_scopes, g_check from public.invoice_gmail_auth where id=1;
  if g_status is distinct from 'ok' or g_token is null or nullif(cur->>'from','') is null or lower(coalesce(g_account,'')) <> lower(cur->>'from')
     or not coalesce(g_scopes @> array['https://www.googleapis.com/auth/gmail.send','https://www.googleapis.com/auth/gmail.readonly'], false)
     or coalesce(g_check->>'ok', '') <> 'true'
     or (coalesce(g_check->'history_probe'->>'tried', '') = 'true' and coalesce(g_check->'history_probe'->>'found', '') <> 'true') then
   raise exception 'gmail_not_ready';
  end if;
  v := v || jsonb_build_object('route_since', now());
 end if;
 -- qb.since: a Hawaii date, or the moment (with its offset) the forwarding switched to this ledger (Moto 2026-10-12).
 if k='qb' and (v ? 'since') then
  if not (jsonb_typeof(v->'since')='string' and ((v->>'since') ~ '^\d{4}-\d{2}-\d{2}$'
     or (v->>'since') ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$')) then raise exception 'bad_value'; end if;
  begin perform (v->>'since')::timestamptz; exception when others then raise exception 'bad_value'; end;
 end if;
 -- Renaming after posting (Moto 2026-10-12). rename_since is set here each time renaming is turned on (from off), so
 -- originals posted before, or while it was off, keep their names; nobody sets it by hand.
 if k='mode' and (v ? 'rename_since') then raise exception 'field_not_editable'; end if;
 if k='mode' and (v ? 'rename') and jsonb_typeof(v->'rename') <> 'boolean' then raise exception 'bad_value'; end if;
 if k='mode' and v->>'rename' = 'true' and coalesce(cur->>'rename', 'false') <> 'true' then v := v || jsonb_build_object('rename_since', now()); end if;
 insert into public.invoice_settings(key, value, updated_by) values(k, cur || v, actor::text)
 on conflict(key) do update set value=excluded.value, updated_at=now(), updated_by=excluded.updated_by;
 -- Keys (qb_external) are never written to the history or returned to a screen.
 perform public.invoice_event(null, null, actor::text, 'settings_'||k, jsonb_build_object('old', cur - 'key', 'new', (cur || v) - 'key'));
 return public.invoice_setting(k) - 'key';
end $$;

-- 価格変動アラートは廃止（Moto さん 2026-12-24）: the small row the dashboards read is written no more and taken away. The unit prices, their
-- history and the purchase analysis (invoice_purchase_prices) stay as they are.
create or replace function public.invoice_price_compare_publish(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare v_j jsonb; v_h text; v_old text; v_now timestamptz := now();
begin
 perform pg_advisory_xact_lock(hashtext('invoice_price_compare_publish'));
 -- Stopped with the purchase summary (db/invoice-purchase-stop.sql): the app is told so and shows nothing from it.
 if coalesce((public.invoice_setting('purchase')->>'off')::boolean, false) then
  v_j := jsonb_build_object('v', 1, 'off', true);
 else
  v_j := public.invoice_price_compare_data();
 end if;
 v_h := md5(v_j::text);
 select a.value->>'hash' into v_old from public.app_state a where a.key='invoice_purchase_prices';
 if v_old is not distinct from v_h and not coalesce((p->>'force')::boolean, false) then
  return jsonb_build_object('ok', true, 'changed', false);
 end if;
 insert into public.app_state(key, value, updated_at) values('invoice_purchase_prices', v_j || jsonb_build_object('hash', v_h, 'generated_at', v_now), v_now)
 on conflict(key) do update set value=excluded.value, updated_at=excluded.updated_at;
 return jsonb_build_object('ok', true, 'changed', true);
end $$;
delete from public.app_state where key='invoice_purchase_prices_alerts';

-- Every run: the sends whose result is not known, looked for in the sent mail three times and not found, wait again (the sent mail is
-- searched once more just before each send, so what went is recorded, never sent twice).
create or replace function public.invoice_qb_unknown_requeue(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare r record; n int := 0;
begin
 if not public.invoice_qb_all_on() then return jsonb_build_object('requeued', 0); end if;
 for r in select o.id, o.file_id, o.gmail_checks, o.last_error from public.invoice_qb_outbox o
   where o.state='unknown' and o.route='invoice-intake' and o.gmail_checks >= 3 and public.invoice_qb_unknown_auto(o.id) order by o.updated_at limit 10 for update skip locked loop
  update public.invoice_qb_outbox set state='pending', attempts=least(attempts, public.invoice_qb_max_tries()-1), next_at=null, last_error=null, reserved_by=null, reserved_at=null,
   gmail_checks=0, gmail_checked_at=null, updated_at=now() where id=r.id;
  perform public.invoice_event(null, r.file_id, 'worker', 'qb_requeued', jsonb_build_object('outbox_id', r.id, 'checks', r.gmail_checks, 'was', r.last_error, 'why', 'not_in_sent_mail'));
  n := n + 1;
 end loop;
 return jsonb_build_object('requeued', n);
end $$;

-- 「QuickBooks へ送る」 for an original the rules leave out (rejected, not an invoice, a duplicate that is not one): accounting, 事務Crew, GM,
-- CEO; or by (a name) from SQL. What already went is never sent again (the ledger's key is the content).
create or replace function public.invoice_qb_pick(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid; v_file uuid; r jsonb;
begin
 if actor is not null then perform public.invoice_require(actor, array['ceo','gm','office','office_crew']);
 elsif nullif(p->>'by','') is null then raise exception 'forbidden'; end if;
 if not public.invoice_qb_all_on() then raise exception 'qb_all_off'; end if;
 v_file := coalesce(nullif(p->>'file_id','')::uuid, (select d.file_id from public.invoice_docs d where d.id=nullif(p->>'doc_id','')::uuid));
 update public.invoice_files set qb_pick_at=now(), qb_pick_by=coalesce(actor::text, left(p->>'by', 60)), updated_at=now() where id=v_file;
 if not found then raise exception 'not_found'; end if;
 r := public.invoice_qb_enqueue(jsonb_build_object('file_id', v_file));
 perform public.invoice_event(null, v_file, coalesce(actor::text, left(p->>'by', 60)), 'qb_picked', r);
 return r || jsonb_build_object('ok', true);
end $$;

-- What is known of QuickBooks itself for a sent original: ok (it is there) or refused (it answered that it could not take it). A person
-- (actor) or the worker reading QuickBooks' answers (by). Kept apart from the state: 「メール送信済み」 says only that the mail went.
create or replace function public.invoice_qb_ack(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid; o public.invoice_qb_outbox; v text := nullif(p->>'ack','');
begin
 if actor is not null then perform public.invoice_require(actor, array['ceo','gm','office','office_crew']);
 elsif nullif(p->>'by','') is null then raise exception 'forbidden'; end if;
 if v is not null and v not in ('ok','refused') then raise exception 'bad_value'; end if;
 select * into o from public.invoice_qb_outbox where id=(p->>'id')::uuid for update;
 if o.id is null then raise exception 'not_found'; end if;
 if o.state <> 'sent' then raise exception 'invalid_state'; end if;
 -- an answer read by the worker never writes over a person's
 if actor is null and o.ack_note->>'actor' is not null then return jsonb_build_object('ok', true, 'kept', true); end if;
 update public.invoice_qb_outbox set ack=v, ack_at=case when v is not null then now() end,
  ack_note=case when v is not null then jsonb_strip_nulls(jsonb_build_object('actor', actor, 'by', left(p->>'by', 40), 'message_id', left(p->>'message_id', 80), 'text', left(p->>'text', 200))) end, updated_at=now() where id=o.id;
 perform public.invoice_event(null, o.file_id, coalesce(actor::text, left(p->>'by', 40)), 'qb_ack', jsonb_build_object('outbox_id', o.id, 'ack', v, 'text', left(p->>'text', 200)));
 return jsonb_build_object('ok', true, 'ack', v);
end $$;

-- QuickBooks の返事: Intuit answers a mail that arrived with one of its own ("We got your email", holding our subject with its three marks). Read from
-- the mailbox every 30 minutes (the first time 90 days back), each once. The latest answer decides: ok = QuickBooks has it, refused = it says
-- it could not take it. An answer that says neither is only kept. A person's record is never written over (invoice_qb_ack).
create table if not exists public.invoice_qb_replies(
 message_id text primary key, kind text not null check (kind in ('ok','refused','other')), subject text, sha256 text, attempt_key text,
 outbox_id uuid references public.invoice_qb_outbox(id) on delete set null, replied_at timestamptz, created_at timestamptz not null default now());
create index if not exists invoice_qb_replies_outbox on public.invoice_qb_replies(outbox_id, replied_at) where outbox_id is not null;
alter table public.invoice_qb_replies enable row level security;
revoke all on table public.invoice_qb_replies from public, anon, authenticated;
grant all on table public.invoice_qb_replies to service_role;

create or replace function public.invoice_qb_replies_due(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare v jsonb;
begin
 if not public.invoice_qb_all_on() then return jsonb_build_object('due', false); end if;
 select value into v from public.invoice_settings where key='qb_all' for update;
 if (v->>'replies_at')::timestamptz > now() - interval '30 minutes' then return jsonb_build_object('due', false); end if;
 update public.invoice_settings set value = value || jsonb_build_object('replies_at', now()) where key='qb_all';
 return jsonb_build_object('due', true, 'days', case when coalesce((v->>'replies_all')::boolean, false) then 4 else 90 end);
end $$;

create or replace function public.invoice_qb_replies_new(p jsonb) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select coalesce(jsonb_agg(x.id), '[]') from jsonb_array_elements_text(coalesce(p->'ids', '[]'::jsonb)) x(id)
  where not exists(select 1 from public.invoice_qb_replies r where r.message_id=x.id);
$$;

-- rows: [{message_id, kind, subject, sha256, attempt_key, at}]. all: every message of the search was read (the next look goes 4 days back only).
create or replace function public.invoice_qb_replies_put(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare r jsonb; v_o uuid; v_last record; n int := 0; m int := 0;
begin
 for r in select * from jsonb_array_elements(coalesce(p->'rows', '[]'::jsonb)) loop
  select o.id into v_o from public.invoice_qb_outbox o where o.state='sent' and (o.attempt_key=r->>'attempt_key' or (o.sha256=r->>'sha256' and o.to_address=public.invoice_setting('qb')->>'to'))
   order by (o.attempt_key=r->>'attempt_key') desc nulls last limit 1;
  insert into public.invoice_qb_replies(message_id, kind, subject, sha256, attempt_key, outbox_id, replied_at)
   values (left(r->>'message_id', 80), r->>'kind', left(r->>'subject', 200), r->>'sha256', left(r->>'attempt_key', 200), v_o, (r->>'at')::timestamptz) on conflict (message_id) do nothing;
  if not found then continue; end if;
  n := n + 1;
  if v_o is null or r->>'kind' = 'other' then continue; end if;
  select x.kind, x.message_id, x.subject into v_last from public.invoice_qb_replies x where x.outbox_id=v_o and x.kind in ('ok','refused') order by x.replied_at desc nulls last, x.created_at desc limit 1;
  perform public.invoice_qb_ack(jsonb_build_object('by', 'QuickBooks の返事', 'id', v_o, 'ack', v_last.kind, 'message_id', v_last.message_id, 'text', v_last.subject));
  m := m + 1;
 end loop;
 if coalesce((p->>'all')::boolean, false) then update public.invoice_settings set value = value || '{"replies_all": true}'::jsonb where key='qb_all';
 else update public.invoice_settings set value = value - 'replies_at' where key='qb_all'; end if;
 return jsonb_build_object('new', n, 'matched', m);
end $$;

-- Every original since qb.since by what became of it (read only). by_source: drive / ftm / app; rows: what did not go and why, newest first.
create or replace function public.invoice_qb_coverage(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
begin
 -- asked by a person (the screen): the same people as the rest of the ledger. from / to (Hawaii days) / store_id: only those originals
 if p ? 'actor' then perform public.invoice_require(nullif(p->>'actor','')::uuid, array['ceo','gm','office','office_crew']); end if;
 return (with q as (select public.invoice_setting('qb')->>'to' qto, public.invoice_qb_since_at() since),
 f as (
  select f.id, f.source, f.store_id, f.current_name, f.drive_file_id, f.current_sha256, f.drive_created_at,
   (select jsonb_build_object('state', o.state, 'ack', o.ack, 'attempts', o.attempts) from public.invoice_qb_outbox o
     where o.to_address=q.qto and o.sha256=f.current_sha256 and o.state<>'cancelled' limit 1) o1,
   (select jsonb_build_object('state', o.state, 'ack', o.ack, 'attempts', o.attempts) from public.invoice_qb_outbox o
     where o.parts is not null and o.state<>'cancelled' and o.to_address=q.qto and o.parts @> jsonb_build_array(jsonb_build_object('sha256', f.current_sha256))
     order by (o.state='sent') desc limit 1) o2
  from public.invoice_files f, q where (f.source in ('drive','ftm') and f.drive_created_at >= q.since or f.source='app')
   and (nullif(p->>'from','') is null or f.drive_created_at >= ((p->>'from')::date)::timestamp at time zone 'Pacific/Honolulu')
   and (nullif(p->>'to','') is null or f.drive_created_at < ((p->>'to')::date + 1)::timestamp at time zone 'Pacific/Honolulu')
   and (nullif(p->>'store_id','') is null or f.store_id=p->>'store_id')),
 g as (
  select f.*, coalesce(f.o1, f.o2) o, case when coalesce(f.o1, f.o2) is null and f.source <> 'app' then public.invoice_qb_ready_all(f.id)->>'why' end why from f),
 h as (
  select g.*, case when g.o->>'state'='sent' then 'sent' when g.o->>'state' in ('pending','sending') then 'waiting' when g.o->>'state'='error' then 'retrying'
    when g.o->>'state'='unknown' then 'unknown' when g.source='app' then 'taken_out' when g.why is null then 'waiting' when g.why='part_already_sent' then 'sent' else g.why end kind from g)
 select jsonb_build_object('since', (select since from q), 'on', public.invoice_qb_all_on(), 'total', (select count(*) from h),
  'by_source', (select coalesce(jsonb_object_agg(s.source, s.j), '{}') from (select source, jsonb_object_agg(kind, n) || jsonb_build_object('total', sum(n)) j from (select source, kind, count(*) n from h group by source, kind) a group by source) s),
  'ack', (select jsonb_build_object('ok', count(*) filter (where o->>'ack'='ok'), 'refused', count(*) filter (where o->>'ack'='refused'), 'unknown', count(*) filter (where o->>'ack' is null)) from h where kind='sent'),
  'ack_by', (select coalesce(jsonb_object_agg(s.source, s.j), '{}') from (select source, jsonb_build_object('ok', count(*) filter (where o->>'ack'='ok'), 'refused', count(*) filter (where o->>'ack'='refused'), 'unknown', count(*) filter (where o->>'ack' is null)) j from h where kind='sent' group by source) s),
  'rows', (select coalesce(jsonb_agg(to_jsonb(x) order by x.drive_created_at desc), '[]') from (
    select h.id file_id, h.source, h.store_id, h.current_name, h.drive_file_id, h.kind, h.drive_created_at,
     (select jsonb_build_object('id', d.id, 'vendor', coalesce(d.vendor_name, d.vendor_raw), 'no', d.invoice_no, 'date', d.invoice_date, 'cents', d.total_cents, 'type', d.doc_type, 'status', d.status)
       from public.invoice_docs d where d.file_id=h.id order by (d.status in ('posted','review')) desc, d.doc_index limit 1) doc
    from h where h.kind not in ('sent') order by h.drive_created_at desc limit 300) x)));
end $$;

create or replace function public.invoice_worker_context(p jsonb) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select jsonb_build_object(
  'settings', jsonb_build_object('mode', public.invoice_setting('mode'), 'rules', public.invoice_setting('rules'), 'qb', public.invoice_setting('qb')),
  -- 要確認を待たない転送（20270111090000）
  'qb_all', public.invoice_qb_all_on(),
  'stores', (select coalesce(jsonb_agg(to_jsonb(s) order by s.store_id), '[]') from public.invoice_stores s where s.active),
  'all_stores', (select coalesce(jsonb_agg(to_jsonb(s) order by s.store_id), '[]') from public.invoice_stores s),
  'vendors', (select coalesce(jsonb_agg(to_jsonb(v)), '[]') from public.invoice_vendor_rules v),
  -- the links in use (a link taken back is kept as a record only, 2026-10-18)
  'maps', (select coalesce(jsonb_agg(to_jsonb(m)), '[]') from public.invoice_item_maps m where m.retired_at is null));
$$;

do $$ declare f text; begin
 foreach f in array array['invoice_qb_all_on()','invoice_qb_max_tries()','invoice_qb_all_resumable()','invoice_qb_same_elsewhere(uuid,uuid)','invoice_qb_ready_all(uuid,uuid)','invoice_qb_unknown_auto(uuid)',
   'invoice_qb_unknown_requeue(jsonb)','invoice_qb_pick(jsonb)','invoice_qb_ack(jsonb)','invoice_qb_coverage(jsonb)','invoice_qb_replies_due(jsonb)','invoice_qb_replies_new(jsonb)','invoice_qb_replies_put(jsonb)','invoice_qb_ready(uuid)','invoice_qb_candidates(jsonb)','invoice_qb_enqueue(jsonb)','invoice_qb_send_context(jsonb)',
   'invoice_qb_content_changed(jsonb)','invoice_qb_has_due(jsonb)','invoice_qb_reserve(jsonb)','invoice_qb_status(jsonb)','invoice_qb_doc_states(jsonb)','invoice_qb_result(jsonb)','invoice_qb_alert_scan(jsonb)','invoice_worker_context(jsonb)','invoice_settings_save(jsonb)'] loop
  execute format('revoke all on function public.%s from public, anon, authenticated', f);
  execute format('grant execute on function public.%s to service_role', f);
 end loop;
end $$;
