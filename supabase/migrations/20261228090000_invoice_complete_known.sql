-- Invoice・レシートの 2 つの経路 段階 1（UI案114・Moto さんの答え 2026-12-08 10:39 HST の 1）。
-- Run after 20261216090000_invoice_qb_reconcile.sql. Running it twice is the same as once. Nothing is posted, renamed, sent or deleted
-- by this file, and no setting is changed: it replaces three functions and adds four. Both switches below are off until a person turns
-- them on (設定 › 運用, or the steps in deploy/).
--  * mode.complete_known: an invoice whose store, vendor, date and total are known is completed without a person. A vendor still in its
--    「確認」 mode and a ship-to the store's names do not match (the store is the folder's) no longer hold it; everything else that holds an
--    invoice still does (a total that does not add up, an unreadable line amount, a possible duplicate, a closed month, a store a person
--    chose, the store's own switch …). Invoices already waiting that meet it are completed by the worker, a few per run (invoice_auto_due).
--  * mode.exc_name: an original that waits for a person is named 要確認_<what>_<date>_<vendor>_<number>.ext in Drive, so that what is not
--    known can be seen from the name; posted, it gets its usual name (日付_業者名_番号) before it goes to QuickBooks, also with renaming off.
do $$ begin
 if to_regprocedure('public.invoice_qb_ready(uuid)') is null or to_regprocedure('public.invoice_rename_waiting_all()') is null then
  raise exception '先に 20261216090000_invoice_qb_reconcile.sql を流してください（この SQL はそのあとに流します）';
 end if;
end $$;

-- The reasons that do not hold an automatic posting: those for reference (products, unit prices: info in invoice_post) and, with
-- mode.complete_known (Moto 2026-12-08・UI案114 1), a vendor still in its 「確認」 mode and a ship-to that does not match the store's
-- names (the store is the one whose folder the original was put in). invoice/rules.mjs INFO_REASONS and COMPLETE_KNOWN_REASONS are the
-- same two lists (tests/invoice-complete-known keeps them equal).
create or replace function public.invoice_auto_codes(p_known boolean) returns text[]
language sql immutable security invoker set search_path=public,pg_temp as $$
 select array['unmapped','map_ambiguous','map_unverified','unit_mismatch','unit_unverified','spec_changed','no_price_ref','price_jump',
  'mode_review_item','catch_weight','line_math','zero_price','negative_line','line_qty_price_missing','discount_allocation','mixed_tax']
  || case when p_known then array['mode_review_vendor','ship_to_unrecognized'] else array[]::text[] end;
$$;

-- (replaced) automatic posting with mode.complete_known (above); a person's posting is as before.
create or replace function public.invoice_post(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare d public.invoice_docs; old public.invoice_docs; actor uuid := nullif(p->>'actor','')::uuid; who text; mode text; rules jsonb; m jsonb;
 closed text; n int := 0; l public.invoice_lines; skipped int := 0; blocking text; ack text[]; known boolean := false; fl public.invoice_files;
 -- Accounting checks the vendor, the invoice number, the amount and the store (Moto 2026-10-07). Products and unit prices
 -- are kept for reference only: they never stop posting (info), and a line that cannot be matched is not price history.
 must_fix text[] := array['duplicate_certain','total_missing','date_missing','date_unreadable','date_disagree','vendor_unknown',
  'currency','doc_type_unknown','receipt_route','statement','unreadable','ai_failed','ai_truncated'];
 info text[] := array['unmapped','map_ambiguous','map_unverified','unit_mismatch','unit_unverified','spec_changed','no_price_ref','price_jump',
  'mode_review_item','catch_weight','line_math','zero_price','negative_line','line_qty_price_missing','discount_allocation','mixed_tax'];
 -- A line amount that cannot be read leaves the total unchecked: posted only when the person checked it against the
 -- original. line_value_missing is the code documents read before 2026-10-07 carry for the same case (Codex R7).
 may_ack text[] := array['total_mismatch','original_replaced','line_amount_missing','line_value_missing'];
begin
 select * into d from public.invoice_docs where id=(p->>'doc_id')::uuid for update;
 if d.id is null then raise exception 'not_found'; end if;
 if d.version <> (p->>'version')::int then raise exception 'conflict'; end if;
 if d.status <> 'review' then raise exception 'invalid_state'; end if;
 if d.posting_kind <> 'purchase' then raise exception 'not_a_purchase'; end if;
 if d.effective_date is null or d.vendor_key is null or d.total_cents is null then raise exception 'header_incomplete'; end if;
 rules := public.invoice_setting('rules'); m := public.invoice_setting('mode');
 ack := coalesce(array(select jsonb_array_elements_text(p->'ack')), '{}');
 select r->>'code' into blocking from jsonb_array_elements(d.reasons) r where r->>'code' = any(must_fix) limit 1;
 if blocking is not null then raise exception 'blocked:%', blocking; end if;
 select r->>'code' into blocking from jsonb_array_elements(d.reasons) r where r->>'code' = any(may_ack) and not (r->>'code' = any(ack))
  and not (r->>'code' = 'original_replaced' and nullif(p->>'supersedes','') is not null) limit 1;
 if blocking is not null then raise exception 'blocked:%', blocking; end if;
 if d.doc_type='credit_memo' and (d.related_doc_id is null or d.relation is distinct from 'credit_for') then raise exception 'relation_required'; end if;
 if actor is null then
  -- Automatic posting: only a document whose reasons are all for reference (products, unit prices), with every switch on.
  if not coalesce((m->>'auto_post')::boolean,false) then raise exception 'auto_off'; end if;
  -- Moto 2026-12-08 (UI案114 1): with mode.complete_known an invoice whose store, vendor, date and total are known is completed without
  -- a person. The vendor's 「確認」 mode and a ship-to the store's names do not match no longer hold it (invoice_auto_codes(true)); the
  -- store's switch, a store a person chose and every other reason still do.
  known := coalesce((m->>'complete_known')::boolean,false);
  if known then info := public.invoice_auto_codes(true); end if;
  if not (d.auto_eligible or known) or d.doc_type<>'invoice' then raise exception 'not_eligible'; end if;
  -- Codex 2026-12-09 (#270): only the document of the original as it is now in Drive. One whose original was replaced (read again with
  -- other content), waits to be read again or is being read by another run waits for a person. The file is locked so it cannot change
  -- meanwhile; p.owner: the run that is reading it now (a document it has just read, before the file settles).
  select * into fl from public.invoice_files where id=d.file_id for update;
  if fl.id is null or fl.current_sha256 is distinct from d.sha256
     or not (fl.intake_status='review' or (fl.intake_status='processing' and fl.lease_owner is not null and fl.lease_owner=p->>'owner')) then
   raise exception 'not_current';
  end if;
  if exists(select 1 from public.invoice_docs x join public.invoice_files xf on xf.id=x.file_id
            where x.merged_into=d.id and xf.current_sha256 is distinct from x.sha256) then raise exception 'not_current'; end if;
  if exists(select 1 from jsonb_array_elements(d.reasons) r where not (r->>'code' = any(info))) then raise exception 'not_eligible'; end if;
  if exists(select 1 from public.invoice_lines il, jsonb_array_elements_text(il.reasons) c where il.doc_id=d.id and not (c = any(info))) then raise exception 'not_eligible'; end if;
  if not exists(select 1 from public.invoice_stores where store_id=d.store_id and auto_post and active) then raise exception 'not_eligible'; end if;
  if not exists(select 1 from public.invoice_vendor_rules where vendor_key=d.vendor_key and (auto_post or known)) then raise exception 'not_eligible'; end if;
  -- A file whose store a person chose waits for a person (UI案50).
  if exists(select 1 from public.invoice_files where id=d.file_id and store_assigned_by is not null) then raise exception 'not_eligible'; end if;
  who := 'auto'; mode := 'auto';
 else
  -- 事務Crew (office_crew) posts like accounting (Moto 2026-10-09: 事務Crew completes the invoice work on their own).
  perform public.invoice_require(actor, array['ceo','gm','office','office_crew']);
  who := actor::text; mode := 'manual';
  if length(coalesce(p->>'reason','')) = 0 and jsonb_array_length(d.reasons) > 0 then raise exception 'reason_required'; end if;
 end if;
 closed := rules->>'closed_through';
 if closed is not null and to_char(coalesce(d.invoice_date, d.effective_date),'YYYY-MM') <= closed then
  if actor is null or not coalesce((p->>'adjustment_ack')::boolean,false) then raise exception 'closed_month'; end if;
  update public.invoice_docs set needs_adjustment=true where id=d.id;
 end if;
 -- A corrected version replaces a posted one in the same transaction; the old one is kept as superseded.
 if nullif(p->>'supersedes','') is not null then
  select * into old from public.invoice_docs where id=(p->>'supersedes')::uuid for update;
  if old.id is null or old.status<>'posted' or old.store_id<>d.store_id or old.vendor_key is distinct from d.vendor_key then raise exception 'bad_supersede'; end if;
  -- An invoice made of several originals is not replaced by a new version of one of them (UI案50 5): a person decides.
  if exists(select 1 from public.invoice_docs c where c.merged_into=old.id) then raise exception 'has_parts'; end if;
  if closed is not null and to_char(old.invoice_date,'YYYY-MM') <= closed then
   if not coalesce((p->>'adjustment_ack')::boolean,false) then raise exception 'closed_month'; end if;
   update public.invoice_docs set needs_adjustment=true where id=old.id;
  end if;
  update public.invoice_price_history set status='voided', voided_by=who, voided_at=now(), void_reason='superseded' where doc_id=old.id and status='active';
  update public.invoice_docs set status='superseded', version=version+1, updated_at=now() where id=old.id;
  update public.invoice_docs set related_doc_id=old.id, relation='correction_of' where id=d.id;
  update public.invoice_files set organize_target='unreconciled', organize_status='pending', organize_attempts=0, organize_next_at=null
  where id in (old.file_id, d.file_id) and organize_target='reconciled';
  perform public.invoice_event(old.id, old.file_id, who, 'superseded', jsonb_build_object('by', d.id));
 end if;
 for l in select * from public.invoice_lines where doc_id=d.id order by line_no loop
  if public.invoice_price_insert(d.id, l.id, who, nullif(p->>'reason','')) then n := n + 1; else skipped := skipped + 1; end if;
 end loop;
 update public.invoice_docs set status='posted', posted_at=now(), posted_by=who, posted_mode=mode, version=version+1, updated_at=now()
 where id=d.id;
 update public.invoice_files set organize_target=coalesce(organize_target,'unreconciled') where id=d.file_id or id in (select x.file_id from public.invoice_docs x where x.merged_into=d.id);
 perform public.invoice_event(d.id, d.file_id, who, 'posted', jsonb_build_object('mode', mode, 'price_rows', n, 'price_skipped', skipped,
  'reason', p->>'reason', 'ack', p->'ack', 'supersedes', p->>'supersedes'));
 perform public.invoice_file_settle(jsonb_build_object('file_id', d.file_id));
 perform public.invoice_file_settle(jsonb_build_object('file_id', x.file_id)) from public.invoice_docs x where x.merged_into=d.id;
 -- file_ids: every original of the invoice (the pages merged into it too), in page order, to rename and file.
 return jsonb_build_object('ok', true, 'price_rows', n, 'price_skipped', skipped, 'version', d.version + 1, 'file_id', d.file_id,
  'file_ids', (select jsonb_agg(q.fid order by q.o) from (select d.file_id fid, coalesce(d.part_no, 0) o
   union all select x.file_id, x.part_no from public.invoice_docs x where x.merged_into=d.id) q));
end $$;

-- (replaced) an original named 要確認_… while it waited gets its posted name, also with renaming off or posted before it was turned on.
create or replace function public.invoice_rename_waiting_all() returns table(file_id uuid, doc_id uuid, target_key text)
language sql stable security invoker set search_path=public,pg_temp as $$
 select f.id, d.id, d.id::text || ':' || d.version || case when np.n > 1 then ':p' || coalesce(d0.part_no, 1) else '' end
 from public.invoice_files f
 join public.invoice_docs d0 on d0.file_id=f.id and d0.sha256=f.current_sha256 and d0.doc_index=0 and d0.status in ('posted','merged')
 -- d: the posted invoice the original belongs to (itself, or the invoice it was merged into as one of its pages, UI案50 5).
 join public.invoice_docs d on d.id=coalesce(d0.merged_into, d0.id) and d.status='posted'
 cross join lateral (select 1 + count(*) n from public.invoice_docs x where x.merged_into=d.id) np
 cross join (select public.invoice_setting('mode') m) s
 where f.source='drive' and f.intake_status='posted'
  and ((s.m->>'rename' = 'true' and d.posted_at >= nullif(s.m->>'rename_since', '')::timestamptz)
   -- An original named 要確認_… while it waited (mode.exc_name, Moto 2026-12-08) always gets its posted name before it goes on.
   or f.rename_key like 'exc:%')
  and f.rename_key is distinct from (d.id::text || ':' || d.version || case when np.n > 1 then ':p' || coalesce(d0.part_no, 1) else '' end)
  and not exists(select 1 from public.invoice_docs d2 where d2.file_id=f.id and d2.sha256=f.current_sha256 and d2.doc_index>0)
 union all
 -- Codex 2026-12-09 (#270): an original of several documents still named 要確認_… waits until its name as it was put in Drive is back
 -- (invoice_exc_name_waiting 'restore'). It has no document here, so invoice_rename_due (which needs one) never gives it a posted name.
 select f.id, null::uuid, 'orig:' || f.id::text
 from public.invoice_files f
 where f.source='drive' and f.intake_status='posted' and f.rename_key like 'exc:%'
  and exists(select 1 from public.invoice_docs d2 where d2.file_id=f.id and d2.sha256=f.current_sha256 and d2.doc_index>0);
$$;

create or replace function public.invoice_rename_waiting(p_file uuid) returns boolean
language sql stable security invoker set search_path=public,pg_temp as $$
 select exists(select 1 from public.invoice_files f
  join public.invoice_docs d0 on d0.file_id=f.id and d0.sha256=f.current_sha256 and d0.doc_index=0 and d0.status in ('posted','merged')
  -- d: the posted invoice the original belongs to (itself, or the invoice it was merged into as one of its pages, UI案50 5).
  join public.invoice_docs d on d.id=coalesce(d0.merged_into, d0.id) and d.status='posted'
  cross join lateral (select 1 + count(*) n from public.invoice_docs x where x.merged_into=d.id) np
  cross join (select public.invoice_setting('mode') m) s
  where f.id=p_file and f.source='drive' and f.intake_status='posted'
   and ((s.m->>'rename' = 'true' and d.posted_at >= nullif(s.m->>'rename_since', '')::timestamptz)
    -- An original named 要確認_… while it waited (mode.exc_name, Moto 2026-12-08) always gets its posted name before it goes on.
    or f.rename_key like 'exc:%')
   and f.rename_key is distinct from (d.id::text || ':' || d.version || case when np.n > 1 then ':p' || coalesce(d0.part_no, 1) else '' end)
   and not exists(select 1 from public.invoice_docs d2 where d2.file_id=f.id and d2.sha256=f.current_sha256 and d2.doc_index>0))
  -- Codex 2026-12-09 (#270): an original of several documents named 要確認_… (before 2026-12-09, or replaced by such content) has no
  -- posted name: it waits until its name as it was put in Drive is back (invoice_exc_name_waiting 'restore'), never goes on with that name.
  or exists(select 1 from public.invoice_files f where f.id=p_file and f.source='drive' and f.intake_status='posted' and f.rename_key like 'exc:%'
   and exists(select 1 from public.invoice_docs d2 where d2.file_id=f.id and d2.sha256=f.current_sha256 and d2.doc_index>0));
$$;

-- Moto 2026-12-08 (UI案114 1): with mode.complete_known, invoices already waiting for a person whose store, vendor, date and total are
-- known are completed by the worker too, a few at a time, oldest first (invoice_post checks everything again). One a person corrected
-- (overrides), whose store a person chose, with pages put together by a person, or of a closed month waits for a person as before.
-- p.stores: the stores the run reads (the pilot), as invoice_files_due.
create or replace function public.invoice_auto_due(p jsonb) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select coalesce(jsonb_agg(jsonb_build_object('doc_id', x.id, 'version', x.version, 'file_id', x.file_id) order by x.created_at, x.doc_index), '[]') from (
  select d.id, d.version, d.file_id, d.created_at, d.doc_index
  from public.invoice_docs d
  cross join (select public.invoice_setting('mode') m, public.invoice_setting('rules')->>'closed_through' closed) s
  where s.m->>'intake' = 'true' and s.m->>'auto_post' = 'true' and s.m->>'complete_known' = 'true'
   and nullif(s.m->>'start_at', '')::timestamptz <= now()
   and (jsonb_typeof(p->'stores') is distinct from 'array' or d.store_id in (select jsonb_array_elements_text(case when jsonb_typeof(p->'stores')='array' then p->'stores' else '[]'::jsonb end)))
   and d.status='review' and d.doc_type='invoice' and d.posting_kind='purchase' and d.overrides = '{}'::jsonb
   and d.effective_date is not null and d.vendor_key is not null and d.total_cents is not null
   and (s.closed is null or to_char(coalesce(d.invoice_date, d.effective_date), 'YYYY-MM') > s.closed)
   and exists(select 1 from public.invoice_stores st where st.store_id=d.store_id and st.auto_post and st.active)
   and exists(select 1 from public.invoice_vendor_rules v where v.vendor_key=d.vendor_key)
   and not exists(select 1 from jsonb_array_elements(d.reasons) r where not (r->>'code' = any(public.invoice_auto_codes(true))))
   and not exists(select 1 from public.invoice_lines il, jsonb_array_elements_text(il.reasons) c where il.doc_id=d.id and not (c = any(public.invoice_auto_codes(true))))
   and not exists(select 1 from public.invoice_files f where f.id=d.file_id and f.store_assigned_by is not null)
   and not exists(select 1 from public.invoice_docs x where x.merged_into=d.id)
   -- Codex 2026-12-09 (#270): only the document of the original as it is now (not one replaced, waiting to be read again or being read).
   and exists(select 1 from public.invoice_files f where f.id=d.file_id and f.intake_status='review' and f.current_sha256=d.sha256)
  order by d.created_at, d.doc_index limit least(greatest(coalesce((p->>'limit')::int, 10), 1), 50)) x;
$$;

-- Moto 2026-12-08 (UI案114 1)「不明の場合は何が不明かわかるファイル名」: with mode.exc_name, an original that something holds (held: a
-- reason other than those for reference and, with complete_known, the two it lets pass) is named 要確認_<what>_<date>_<vendor>_<number>.ext
-- in Drive (invoice/naming.mjs exceptionName); not one before the start. target_key 'exc:'… changes when a reading or a correction changes
-- its documents (their versions), so the name follows. Once posted, the posted name replaces it (invoice_rename_waiting_all). 'restore':
-- an original with such a name that nothing holds any more without being posted (rejected, set aside as a duplicate, corrected and waiting
-- for that person, or the switch was turned off): its name as it was put in Drive comes back.
create or replace function public.invoice_exc_name_waiting() returns table(file_id uuid, kind text, target_key text, reasons jsonb,
  invoice_date date, vendor_name text, invoice_no text)
language sql stable security invoker set search_path=public,pg_temp as $$
 with s as (select public.invoice_setting('mode') m),
 c as (
  select f.id, f.rename_key, f.intake_status, f.current_sha256, coalesce(s.m->>'exc_name' = 'true', false) exc_on,
   exists(select 1 from public.invoice_docs d where d.file_id=f.id and d.sha256=f.current_sha256 and d.status in ('posted','merged')) settled,
   -- Codex 2026-12-09 (#270): one name cannot describe several documents (as the posted name): such an original is never named
   -- 要確認_…, and one named so before gets its name as it was put in Drive back, also once posted (before it goes to QuickBooks).
   exists(select 1 from public.invoice_docs d where d.file_id=f.id and d.sha256=f.current_sha256 and d.doc_index>0) multi,
   exists(select 1 from public.invoice_docs d, jsonb_array_elements(d.reasons) r where d.file_id=f.id and d.sha256=f.current_sha256 and d.status='review'
    and not (r->>'code' = any(public.invoice_auto_codes(coalesce((s.m->>'complete_known')::boolean, false))))) held,
   exists(select 1 from public.invoice_docs d where d.file_id=f.id and d.sha256=f.current_sha256 and d.status='review'
    and d.reasons @> '[{"code":"intake_not_started"}]'::jsonb) before_start
  from public.invoice_files f cross join s
  where f.source='drive' and ((f.intake_status in ('review','duplicate') and (s.m->>'exc_name' = 'true' or f.rename_key like 'exc:%'))
   or (f.intake_status='posted' and f.rename_key like 'exc:%')))
 select c.id, 'exc'::text, x.k, x.reasons, d0.invoice_date, d0.vendor_name, d0.invoice_no
 from c
 cross join lateral (select 'exc:' || md5(string_agg(d.id::text || ':' || d.version, ',' order by d.doc_index)) k,
   coalesce((select jsonb_agg(distinct r->'code') from public.invoice_docs dd, jsonb_array_elements(dd.reasons) r
     where dd.file_id=c.id and dd.sha256=c.current_sha256 and dd.status='review'), '[]'::jsonb) reasons
   from public.invoice_docs d where d.file_id=c.id and d.sha256=c.current_sha256 and d.status='review') x
 cross join lateral (select coalesce(d.invoice_date, d.effective_date) invoice_date, coalesce(d.vendor_name, d.vendor_raw) vendor_name, nullif(d.invoice_no, '') invoice_no
   from public.invoice_docs d where d.file_id=c.id and d.sha256=c.current_sha256 and d.status='review' order by d.doc_index limit 1) d0
 where c.exc_on and c.intake_status='review' and not c.settled and not c.multi and c.held and not c.before_start and c.rename_key is distinct from x.k
 union all
 select c.id, 'restore'::text, 'orig:' || c.id::text, null::jsonb, null::date, null::text, null::text
 from c
 where c.rename_key like 'exc:%' and (not c.settled or c.multi)
  and not (c.exc_on and c.intake_status='review' and not c.multi and c.held and not c.before_start);
$$;

-- The originals to name now (as invoice_rename_due): a failed one is tried again later, at most 8 times; p.file_id: that one, now.
create or replace function public.invoice_exc_name_due(p jsonb) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select coalesce(jsonb_agg(to_jsonb(x)), '[]') from (
  select f.id file_id, f.drive_file_id, f.store_id, f.original_name, f.current_name, w.kind, w.target_key, w.reasons,
   w.invoice_date, w.vendor_name, w.invoice_no,
   (select coalesce(jsonb_agg(fo.id), '[]') from public.invoice_folders fo where fo.store_id=f.store_id) store_folder_ids,
   -- A file a person assigned to another store may still sit in a store's 00_Upload; it may be renamed there.
   case when f.store_assigned_by is not null then (select coalesce(jsonb_agg(s2.upload_folder_id), '[]') from public.invoice_stores s2 where s2.upload_folder_id is not null)
        else '[]'::jsonb end upload_folder_ids
  from public.invoice_exc_name_waiting() w
  join public.invoice_files f on f.id=w.file_id
  where f.drive_state='ok'
   and (case when nullif(p->>'file_id', '') is not null then f.id=(p->>'file_id')::uuid
        else (f.rename_state<>'error' or (f.rename_next_at <= now() and f.rename_attempts < 8)) end)
  order by f.updated_at limit least(greatest(coalesce((p->>'limit')::int, 10), 1), 50)) x;
$$;

do $$ declare f text; begin
 foreach f in array array['invoice_auto_codes(boolean)','invoice_post(jsonb)','invoice_rename_waiting_all()','invoice_rename_waiting(uuid)',
   'invoice_auto_due(jsonb)','invoice_exc_name_waiting()','invoice_exc_name_due(jsonb)'] loop
  execute format('revoke all on function public.%s from public, anon, authenticated', f);
  execute format('grant execute on function public.%s to service_role', f);
 end loop;
end $$;
