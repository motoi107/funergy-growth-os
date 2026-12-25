-- QuickBooks へ送るレシートは 12 月のものから（Moto 2026-12-24 23:49 HST「却下したものは転送不要、レシートは12月のものは送ってください、それ以前は不要です」）.
-- Run after 20270111090000_invoice_qb_all.sql. Running it twice is the same as once. Nothing is sent by this file and no switch is touched.
-- Two functions, each with one more condition, read from the settings (none there = as before):
--  * qb_all.receipts_from (a day): a receipt of Drive / FTM dated before it does not go (why before_since). Invoices are not looked at.
--  * app_receipt_qb.receipts_from (a day): a receipt of the app dated before it is never taken up.
-- What a person cancelled (rejected) already does not go (20270111090000). The day itself is set when the switch is turned on (deploy/invoice-qb-receipts-from).
do $$ begin
 if to_regprocedure('public.invoice_qb_ready_all(uuid,uuid)') is null or to_regprocedure('public.invoice_app_receipt_due(jsonb)') is null then
  raise exception '先に 20270111090000_invoice_qb_all.sql を流してください（この SQL はそのあとに流します）';
 end if;
end $$;

create or replace function public.invoice_qb_ready_all(p_file uuid, p_row uuid default null) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare q jsonb := public.invoice_setting('qb'); f public.invoice_files; m record; v_doc uuid; v_same uuid;
 n int; n_dup int; n_rej int; n_sup int; n_none int; n_live int; v_head uuid; v_busy boolean;
 v_from date := nullif(public.invoice_setting('qb_all')->>'receipts_from', '')::date;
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
 -- Receipts from this day on only (Moto 2026-12-24 23:49 HST「レシートは12月のものは送ってください、それ以前は不要です」): the date on the receipt; not
 -- read, the day it came in (Hawaii). Invoices are not looked at. A person's word (invoice_qb_pick) goes over it.
 if v_from is not null and n_live > 0 and f.qb_pick_at is null and not exists(select 1 from public.invoice_docs d where d.file_id=f.id and d.sha256=f.current_sha256
    and d.status not in ('duplicate','rejected','superseded')
    and (d.doc_type is distinct from 'receipt' or coalesce(d.invoice_date, (f.drive_created_at at time zone 'Pacific/Honolulu')::date) >= v_from)) then
  return jsonb_build_object('why', 'before_since', 'doc_id', v_doc);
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

create or replace function public.invoice_app_receipt_due(p jsonb) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 with s as (select public.invoice_setting('app_receipt_qb') s, public.invoice_setting('qb') q),
 w as (select nullif(s->>'since', '')::timestamptz since, nullif(s->>'until', '')::timestamptz until, nullif(s->>'receipts_from', '') rfrom from s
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
   -- receipts dated from this day on (Moto 2026-12-24: 12 月のものだけ); a date the app does not have is not a reason to leave it out
   and (w.rfrom is null or coalesce(x->>'date', '') !~ '^\d{4}[/-]\d{2}[/-]\d{2}' or left(replace(x->>'date', '/', '-'), 10) >= w.rfrom)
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

do $$ declare f text; begin
 foreach f in array array['invoice_qb_ready_all(uuid,uuid)','invoice_app_receipt_due(jsonb)'] loop
  execute 'revoke all on function public.'||f||' from public, anon, authenticated';
  execute 'grant execute on function public.'||f||' to service_role';
 end loop;
end $$;
