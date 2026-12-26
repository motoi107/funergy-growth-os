-- 確認なしの反映（Moto 2026-12-26 02:31 HST「ここも確認なしで反映させてください」「全てアップロードされたフォルダを正として反映させてください　確認作業自体を
-- 無くしてください」）. Run after 20270113090000_invoice_qb_receipts_from.sql. Running it twice is the same as once. Both settings are off until they are
-- turned on (mode.no_review and mode.auto_confirmed, 設定 › 運用 or deploy/invoice-no-review); nothing is posted, set aside or sent by this file.
--  * mode.auto_confirmed (set together with the switch, and kept when it is turned off): what was posted automatically counts as confirmed in
--    the purchases (invoice_purchase_month), like what a person posted. Until then it waits for accounting to reconcile it (Moto 2026-10-29), so
--    posting automatically alone would never have reached the food cost.
--  * mode.no_review: every document that waits is decided by the worker (invoice/settle.mjs) and applied here in one transaction:
--    posted with the values chosen, set aside as a duplicate, or set aside as not counted. What was chosen, from what and why is kept in
--    invoice_docs.auto_result and in the history. A person can still open, correct, set aside or bring back every one of them; one a person
--    brought back is never decided again.
--  * An original the system set aside by itself still goes to QuickBooks as before; one a person set aside does not.
do $$ begin
 if to_regprocedure('public.invoice_qb_ready_all(uuid,uuid)') is null or to_regprocedure('public.invoice_app_receipt_due(jsonb)') is null
    or position('receipts_from' in pg_get_functiondef('public.invoice_qb_ready_all(uuid,uuid)'::regprocedure)) = 0 then
  raise exception '先に 20270113090000_invoice_qb_receipts_from.sql を流してください（この SQL はそのあとに流します）';
 end if;
end $$;

-- What the system decided for a document (planFor in invoice/settle.mjs): {v, action: post|duplicate|exclude|hold, why, of, notes: [{code, how,
-- from, to}], total_cents, estimated, replace, ver}. ver: the version the decision left, so a later change by a person is told apart.
alter table public.invoice_docs add column if not exists auto_result jsonb;

create or replace function public.invoice_no_review_on() returns boolean
language sql stable security invoker set search_path=public,pg_temp as $$
 select coalesce(m->>'no_review','') = 'true' and coalesce(m->>'intake','') = 'true' and coalesce(m->>'auto_post','') = 'true'
  and coalesce(nullif(m->>'start_at','')::timestamptz <= now(), false)
 from (select public.invoice_setting('mode') m) s;
$$;

-- Set aside by the system and not touched since: still an original QuickBooks should have (a page of an invoice, a statement, a receipt, one
-- whose amount cannot be read). The same invoice twice is not.
create or replace function public.invoice_auto_kept(d public.invoice_docs) returns boolean
language sql immutable security invoker set search_path=public,pg_temp as $$
 select coalesce(d.auto_result->>'ver' = d.version::text
  and ((d.status='rejected' and d.auto_result->>'action'='exclude') or (d.status='duplicate' and d.auto_result->>'action'='duplicate' and d.auto_result->>'why'='page')), false);
$$;

-- What waits and may be decided now, oldest first, with its reading (raw.documents[doc_index]). Only a document of the original as it is now in
-- Drive, or one of an earlier content of it (stale: set aside); never one being read, nor one decided before (a person brought it back).
create or replace function public.invoice_auto_waiting(p jsonb) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 with w as (
  select d.*, f.source, f.drive_created_at, f.ingested_at, f.current_sha256 is distinct from d.sha256 stale,
   (select count(*) from public.invoice_docs x where x.merged_into=d.id) parts
  from public.invoice_docs d join public.invoice_files f on f.id=d.file_id
  where public.invoice_no_review_on() and d.status='review' and d.auto_result is null and f.intake_status not in ('pending','processing')
   and exists(select 1 from public.invoice_stores s where s.store_id=d.store_id and s.active and s.auto_post)
   and (jsonb_typeof(p->'stores') is distinct from 'array' or d.store_id in (select jsonb_array_elements_text(case when jsonb_typeof(p->'stores')='array' then p->'stores' else '[]'::jsonb end)))
  order by d.created_at, d.doc_index limit least(greatest(coalesce((p->>'limit')::int, 20), 1), 50))
 select jsonb_build_object(
  'closed', public.invoice_setting('rules')->>'closed_through',
  'uses', case when exists(select 1 from w where w.vendor_key is null) then
    (select coalesce(jsonb_object_agg(u.vendor_key, u.n), '{}') from (select x.vendor_key, count(*) n from public.invoice_docs x where x.status='posted' and x.vendor_key is not null group by 1) u) else '{}'::jsonb end,
  -- How long each vendor's posted invoice numbers usually are.
  'lens', (select coalesce(jsonb_object_agg(u.vendor_key, u.len), '{}') from (select x.vendor_key, mode() within group (order by length(x.invoice_no_norm)) len from public.invoice_docs x
    where x.status='posted' and x.vendor_key is not null and x.invoice_no_norm is not null group by 1 having count(*) >= 10) u),
  'items', coalesce((select jsonb_agg(jsonb_build_object(
    'doc', jsonb_build_object('id', w.id, 'version', w.version, 'file_id', w.file_id, 'store_id', w.store_id, 'doc_type', w.doc_type, 'vendor_key', w.vendor_key,
      'vendor_name', w.vendor_name, 'vendor_raw', w.vendor_raw, 'food_kind', w.food_kind, 'invoice_no_norm', w.invoice_no_norm, 'invoice_date', w.invoice_date,
      'delivery_date', w.delivery_date, 'currency', w.currency, 'subtotal_cents', w.subtotal_cents, 'tax_cents', w.tax_cents, 'shipping_cents', w.shipping_cents,
      'discount_cents', w.discount_cents, 'total_cents', w.total_cents, 'reasons', w.reasons, 'overrides', w.overrides, 'created_at', w.created_at),
    'stale', w.stale, 'parts', w.parts, 'source', w.source, 'up', (coalesce(w.drive_created_at, w.ingested_at) at time zone 'Pacific/Honolulu')::date,
    'raw', (select e.raw->'documents'->w.doc_index from public.invoice_extractions e where e.sha256=w.sha256 order by e.created_at desc limit 1),
    -- The only vendor whose invoice numbers begin and are as long as this one's (for a name that cannot be read).
    'by_number', case when w.vendor_key is null and length(w.invoice_no_norm) >= 5 then (select min(z.vendor_key) from (select x.vendor_key, count(*) n from public.invoice_docs x
       where x.status='posted' and x.vendor_key is not null and left(x.invoice_no_norm, 3)=left(w.invoice_no_norm, 3) and length(x.invoice_no_norm)=length(w.invoice_no_norm) group by 1) z
       having count(*) = 1 and sum(z.n) >= 20) end) order by w.created_at, w.doc_index) from w), '[]'::jsonb));
$$;

-- What the decision is compared with, once the vendor and the date are known: how large the vendor's invoices get, the posted ones with the same
-- number (every store), those of the same store within two days whose number is as long (the other page, a digit of its number misread) and
-- the posted ones of the same store and day.
create or replace function public.invoice_auto_scope(p jsonb) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 with x as (
  select d.id, d.store_id, d.total_cents, d.invoice_date, d.invoice_no_norm, d.created_at, coalesce((d.auto_result->>'estimated')::boolean, false) estimated,
   d.lines_sum_cents lines_cents, substring(d.pages_marked[1] from '\d+')::int page,
   d.reasons @> '[{"code":"packing_list"}]'::jsonb packing, exists(select 1 from public.invoice_docs c where c.merged_into=d.id) parts
  from public.invoice_docs d where d.status='posted' and d.posting_kind='purchase' and d.doc_type in ('invoice','receipt') and d.total_cents is not null
   and d.vendor_key=p->>'vendor_key' and d.id::text is distinct from p->>'doc_id')
 select jsonb_build_object(
  'hist', (select jsonb_build_object('n', count(*), 'max', coalesce(max(total_cents), 0)) from x),
  'same', (select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at, x.id), '[]') from x where nullif(p->>'invoice_no_norm','') is not null and split_part(x.invoice_no_norm, '~', 1)=p->>'invoice_no_norm'),
  'near', (select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at, x.id), '[]') from x where nullif(p->>'invoice_no_norm','') is not null and x.store_id=p->>'store_id'
    and abs(x.invoice_date - (p->>'invoice_date')::date) <= 2 and x.invoice_no_norm <> p->>'invoice_no_norm' and length(x.invoice_no_norm)=length(p->>'invoice_no_norm')),
  'day', (select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at, x.id), '[]') from x where x.store_id=p->>'store_id' and x.invoice_date=(p->>'invoice_date')::date));
$$;

-- Applies one decision, all of it or nothing. p: {doc_id, version, plan, header}. header: what the plan chose {vendor_key | vendor: {display_name,
-- food_kind}, invoice_no_norm, invoice_date, delivery_date, effective_date, effective_basis, total_cents}.
create or replace function public.invoice_auto_decide(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare d public.invoice_docs; o public.invoice_docs; v public.invoice_vendor_rules; plan jsonb := p->'plan'; h jsonb := coalesce(p->'header', '{}'::jsonb);
 a text := p->'plan'->>'action'; res jsonb; r jsonb; v_key text; v_name text; v_kind text; v_no text; v_words text; v_closed text := public.invoice_setting('rules')->>'closed_through'; v_new boolean := false;
begin
 if not public.invoice_no_review_on() then raise exception 'auto_off'; end if;
 if a is null or a not in ('post','duplicate','exclude','hold') then raise exception 'bad_action'; end if;
 select * into d from public.invoice_docs where id=(p->>'doc_id')::uuid for update;
 if d.id is null then raise exception 'not_found'; end if;
 if d.version <> (p->>'version')::int then raise exception 'conflict'; end if;
 if d.status <> 'review' or d.auto_result is not null then raise exception 'invalid_state'; end if;
 if not exists(select 1 from public.invoice_stores s where s.store_id=d.store_id and s.active and s.auto_post) then raise exception 'not_eligible'; end if;
 res := plan || jsonb_build_object('ver', d.version + 1, 'at', now());
 -- It could not be applied: it stays for a person and is not tried again.
 if a = 'hold' then
  update public.invoice_docs set auto_result=res || jsonb_build_object('ver', d.version), updated_at=now() where id=d.id;
  perform public.invoice_event(d.id, d.file_id, 'auto', 'auto_hold', jsonb_build_object('why', plan->>'why'));
  return jsonb_build_object('ok', true, 'action', a);
 end if;
 if a = 'exclude' then
  update public.invoice_docs set status='rejected', auto_result=res, version=version+1, updated_at=now() where id=d.id;
  perform public.invoice_event(d.id, d.file_id, 'auto', 'marked_reject', jsonb_build_object('reason', '自動：' || coalesce(nullif(plan->>'text',''), plan->>'why'), 'why', plan->>'why', 'notes', plan->'notes'));
  perform public.invoice_file_settle(jsonb_build_object('file_id', d.file_id));
  return jsonb_build_object('ok', true, 'action', a, 'version', d.version + 1);
 end if;
 if a = 'duplicate' then
  select * into o from public.invoice_docs where id=(plan->>'of')::uuid;
  if o.id is null or o.status <> 'posted' or o.id = d.id then raise exception 'bad_duplicate'; end if;
  update public.invoice_docs set status='duplicate', duplicate_of=o.id, auto_result=res, version=version+1, updated_at=now() where id=d.id;
  perform public.invoice_event(d.id, d.file_id, 'auto', 'marked_duplicate', jsonb_build_object('reason', '自動：' || coalesce(nullif(plan->>'text',''), plan->>'why'), 'why', plan->>'why', 'duplicate_of', o.id, 'notes', plan->'notes'));
  perform public.invoice_file_settle(jsonb_build_object('file_id', d.file_id));
  return jsonb_build_object('ok', true, 'action', a, 'version', d.version + 1);
 end if;
 -- post. The vendor: one of the master, or the printed name as a new one (two originals at once make one vendor).
 if nullif(h->>'vendor_key','') is not null then
  select * into v from public.invoice_vendor_rules where vendor_key=public.invoice_vendor_final(h->>'vendor_key');
  if v.vendor_key is null then raise exception 'vendor_not_found'; end if;
 else
  v_name := left(btrim(regexp_replace(coalesce(h->'vendor'->>'display_name',''), '\s+', ' ', 'g')), 200); v_kind := h->'vendor'->>'food_kind';
  if v_name = '' or v_kind is null or v_kind not in ('food','nonfood') then raise exception 'bad_value'; end if;
  v_words := btrim(regexp_replace(lower(normalize(v_name, NFKC)), '\s+', ' ', 'g'));
  perform pg_advisory_xact_lock(hashtext('invoice_vendor_rules'));
  select x.* into v from public.invoice_vendor_rules x, unnest(array[x.display_name] || x.aliases) n
   where x.merged_into is null and btrim(regexp_replace(lower(normalize(n, NFKC)), '\s+', ' ', 'g')) = v_words order by x.vendor_key limit 1;
  if v.vendor_key is null then
   v_key := 'auto-' || left(md5(v_words), 16);
   insert into public.invoice_vendor_rules(vendor_key, display_name, food_kind, auto_post, verified_by, verified_at) values(v_key, v_name, v_kind, true, 'auto', now()) on conflict (vendor_key) do nothing;
   select * into v from public.invoice_vendor_rules where vendor_key=public.invoice_vendor_final(v_key);
   v_new := true;
  end if;
 end if;
 v_kind := coalesce(d.food_kind, v.food_kind, h->>'food_kind');
 if (h->>'total_cents')::bigint is null or (h->>'total_cents')::bigint = 0 or (h->>'invoice_date')::date is null or (h->>'effective_date')::date is null or v_kind is null then raise exception 'header_incomplete'; end if;
 -- The invoices this one takes the place of (its first page counted from the lines, an earlier version, the same paper put in another store's folder).
 for r in select * from jsonb_array_elements(coalesce(plan->'replace', '[]'::jsonb)) loop
  select * into o from public.invoice_docs where id=(r->>'id')::uuid for update;
  if o.id is null or o.status <> 'posted' or o.vendor_key is distinct from v.vendor_key or exists(select 1 from public.invoice_docs c where c.merged_into=o.id) then raise exception 'bad_supersede'; end if;
  if v_closed is not null and to_char(coalesce(o.invoice_date, o.effective_date),'YYYY-MM') <= v_closed then raise exception 'closed_month'; end if;
  update public.invoice_price_history set status='voided', voided_by='auto', voided_at=now(), void_reason='superseded' where doc_id=o.id and status='active';
  update public.invoice_docs set status='superseded', version=version+1, updated_at=now() where id=o.id;
  update public.invoice_docs set related_doc_id=o.id, relation='correction_of' where id=d.id;
  perform public.invoice_event(o.id, o.file_id, 'auto', 'superseded', jsonb_build_object('by', d.id, 'why', r->>'why'));
  perform public.invoice_file_settle(jsonb_build_object('file_id', o.file_id));
 end loop;
 -- Another invoice of this store and vendor has the same number (a number misread): both stay, this one's key is marked.
 v_no := coalesce(nullif(h->>'invoice_no_norm',''), d.invoice_no_norm);
 if v_no is not null and exists(select 1 from public.invoice_docs x where x.status='posted' and x.store_id=d.store_id and x.vendor_key=v.vendor_key and x.invoice_no_norm=v_no and x.id<>d.id
    and x.doc_type=case when d.doc_type='receipt' then 'receipt' else 'invoice' end) then v_no := v_no || '~' || left(d.id::text, 8); end if;
 update public.invoice_docs set vendor_key=v.vendor_key, vendor_name=v.display_name, food_kind=v_kind, invoice_no_norm=v_no,
  doc_type=case when doc_type='receipt' then doc_type else 'invoice' end, posting_kind='purchase', currency='USD', total_cents=(h->>'total_cents')::bigint,
  invoice_date=(h->>'invoice_date')::date, delivery_date=(h->>'delivery_date')::date, effective_date=(h->>'effective_date')::date, posting_date=(h->>'effective_date')::date,
  effective_basis=case when h->>'effective_basis'='delivery' then 'delivery' else 'invoice' end, auto_result=res, version=version+1, updated_at=now()
 where id=d.id;
 if jsonb_array_length(coalesce(plan->'notes','[]'::jsonb)) > 0 or v_new then
  perform public.invoice_event(d.id, d.file_id, 'auto', 'auto_decided', jsonb_build_object('notes', plan->'notes', 'new_vendor', v_new, 'estimated', plan->'estimated'));
 end if;
 r := public.invoice_post(jsonb_build_object('doc_id', d.id, 'version', d.version + 1));
 return r || jsonb_build_object('action', a);
end $$;

-- ---------------------------------------------------------------- replaced

-- (replaced) a document invoice_auto_decide decided to post is posted, whatever it waited for.
create or replace function public.invoice_post(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare d public.invoice_docs; old public.invoice_docs; actor uuid := nullif(p->>'actor','')::uuid; who text; mode text; rules jsonb; m jsonb;
 closed text; n int := 0; l public.invoice_lines; skipped int := 0; blocking text; ack text[]; known boolean := false; settled boolean := false; fl public.invoice_files;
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
 -- 確認なしの反映（20270114090000）: invoice_auto_decide has written what it chose for every reason this document waited for (auto_result), in
 -- this transaction. The reasons stay on the document as a record; none of them holds it any more.
 settled := actor is null and coalesce(d.auto_result->>'action','') = 'post' and coalesce(d.auto_result->>'ver','') = d.version::text and public.invoice_no_review_on();
 select r->>'code' into blocking from jsonb_array_elements(d.reasons) r where r->>'code' = any(must_fix) and not settled limit 1;
 if blocking is not null then raise exception 'blocked:%', blocking; end if;
 select r->>'code' into blocking from jsonb_array_elements(d.reasons) r where r->>'code' = any(may_ack) and not settled and not (r->>'code' = any(ack))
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
  -- A receipt an employee sent through FTM is a purchase like an invoice (UI案114 段階 2); one put in Drive never is (receipt_route).
  if not (d.auto_eligible or known or settled) or d.doc_type not in ('invoice','receipt') then raise exception 'not_eligible'; end if;
  -- Codex 2026-12-09 (#270): only the document of the original as it is now in Drive. One whose original was replaced (read again with
  -- other content), waits to be read again or is being read by another run waits for a person. The file is locked so it cannot change
  -- meanwhile; p.owner: the run that is reading it now (a document it has just read, before the file settles).
  select * into fl from public.invoice_files where id=d.file_id for update;
  if fl.id is null or fl.current_sha256 is distinct from d.sha256
     or not (fl.intake_status='review' or (fl.intake_status='processing' and coalesce(fl.lease_owner=p->>'owner', false))) then
   raise exception 'not_current';
  end if;
  if exists(select 1 from public.invoice_docs x join public.invoice_files xf on xf.id=x.file_id
            where x.merged_into=d.id and xf.current_sha256 is distinct from x.sha256) then raise exception 'not_current'; end if;
  if not settled and exists(select 1 from jsonb_array_elements(d.reasons) r where not (r->>'code' = any(info))) then raise exception 'not_eligible'; end if;
  if not settled and exists(select 1 from public.invoice_lines il, jsonb_array_elements_text(il.reasons) c where il.doc_id=d.id and not (c = any(info))) then raise exception 'not_eligible'; end if;
  if not exists(select 1 from public.invoice_stores where store_id=d.store_id and auto_post and active) then raise exception 'not_eligible'; end if;
  if not exists(select 1 from public.invoice_vendor_rules where vendor_key=d.vendor_key and (auto_post or known or settled)) then raise exception 'not_eligible'; end if;
  -- A file whose store a person chose waits for a person (UI案50).
  if not settled and exists(select 1 from public.invoice_files where id=d.file_id and store_assigned_by is not null) then raise exception 'not_eligible'; end if;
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

-- (replaced) with mode.auto_confirmed what was posted automatically is counted as confirmed, like what a person posted (Moto 2026-12-26).
create or replace function public.invoice_purchase_month(p_ym text, p_cls jsonb default null) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare v_start timestamptz; v_since timestamptz := public.invoice_qb_since_at();
 v_closed text := public.invoice_setting('rules')->>'closed_through'; v_cls jsonb := p_cls; v_names jsonb := '{}'; v_res jsonb;
 -- The ledger is kept per content and destination: a send to the QuickBooks address in use counts (as the ledger itself checks).
 v_to text := public.invoice_setting('qb')->>'to';
 v_mirror boolean := coalesce((public.invoice_setting('mode')->>'mirror')::boolean, false);
begin
 if p_ym is null or p_ym !~ '^\d{4}-(0[1-9]|1[0-2])$' then raise exception 'bad_value'; end if;
 begin v_start := (public.invoice_setting('mode')->>'start_at')::timestamptz; exception when others then v_start := null; end;
 if v_cls is null then
  select public.invoice_purchase_classes(coalesce(array_agg(distinct l.ingredient_code), '{}')) into v_cls
  from public.invoice_lines l join public.invoice_docs d on d.id=l.doc_id join public.invoice_files f on f.id=d.file_id
  where l.ingredient_code is not null
   and to_char(coalesce(d.invoice_date, d.effective_date, (f.ingested_at at time zone 'Pacific/Honolulu')::date), 'YYYY-MM') = p_ym;
 end if;
 -- Who reconciled or checked: the employee's name when the account is linked to one (manager_auth.emp_id).
 if to_regclass('public.employees') is not null then
  begin
   execute $q$ select coalesce(jsonb_object_agg(a.user_id::text, e.name), '{}'::jsonb) from public.manager_auth a
    join public.employees e on e.id::text = a.emp_id where coalesce(e.name, '') <> '' $q$ into v_names;
  exception when others then v_names := '{}';
  end;
 end if;
 with
 d0 as (
  select d.id, d.internal_no, d.store_id, d.doc_type, d.status, d.vendor_key, coalesce(v.display_name, d.vendor_name, d.vendor_raw) vname,
   d.invoice_no, d.invoice_date, d.delivery_date, d.currency, d.total_cents, d.subtotal_cents, d.discount_cents, d.tax_cents, d.shipping_cents,
   d.other_cents, d.food_kind, d.reasons, d.recon_status, d.recon_by, d.recon_at, d.posted_mode, d.posted_at, d.needs_adjustment,
   d.related_doc_id, d.relation, d.duplicate_of, (select x.invoice_no from public.invoice_docs x where x.id=d.related_doc_id) rno,
   f.drive_file_id, f.current_name, f.source fsource, f.drive_created_at, f.ingested_at, m.state mstate,
   -- 'held' (a closed month or an adjustment met when copying): the copy may or may not be in the app. Look at the app's list.
   case when m.state='held' then exists(select 1 from public.app_state a
     cross join lateral jsonb_array_elements(case when jsonb_typeof(a.value::jsonb)='array' then a.value::jsonb else '[]'::jsonb end) e
     where a.key='spl_invoices_' || m.store_id and e->>'id' = m.app_inv_id and coalesce(e->>'_deleted', '') <> 'true') end hcopy,
   (d.invoice_date is null and d.effective_date is null) nodate,
   -- The QuickBooks ledger is kept per original content and address: a send of the same content to the address in use counts,
   -- whatever the file is called now.
   (select o.state from public.invoice_qb_outbox o where o.sha256=d.sha256 and o.to_address=v_to and o.state<>'cancelled'
     order by (o.state='sent') desc, o.updated_at desc, o.id limit 1) qbs,
   (select max(o.sent_at) from public.invoice_qb_outbox o where o.sha256=d.sha256 and o.to_address=v_to and o.state='sent') qbat
  from public.invoice_docs d
  join public.invoice_files f on f.id=d.file_id
  left join public.invoice_app_mirror m on m.doc_id=d.id
  left join public.invoice_vendor_rules v on v.vendor_key=d.vendor_key
  where (d.posting_kind='purchase' or (d.status='review' and d.doc_type='unknown'))
   -- A page merged into another invoice is counted in that invoice (its lines moved there, UI案50 5).
   and d.status <> 'merged'
   and to_char(coalesce(d.invoice_date, d.effective_date, (f.ingested_at at time zone 'Pacific/Honolulu')::date), 'YYYY-MM') = p_ym
 ),
 d1 as (
  select d0.*, (d0.doc_type='credit_memo') credit, case when d0.total_cents < 0 then -1 else 1 end f,
   -- Counted here when the app's cost would have it through the copy (invoice_mirror_apply): copied, or due to be copied.
   -- Taken in before the start or while the copies are off (not copied: the store entered it in the app), or its copy deleted
   -- in the app: the app's own entry counts it, so it is held here (never counted twice).
   case when d0.mstate='mirrored' then true when d0.mstate='tombstoned' then false when d0.mstate='error' then true
    when d0.mstate='held' then coalesce(d0.hcopy, false)
    else v_mirror and coalesce(d0.ingested_at >= v_start, false) end link,
   -- Counted through the store's own app entry instead (not in "not in yet"). A held original with no copy is not: whether the
   -- store entered it is not known (copies may have been off, or the month closed before it was copied), so it stays to check.
   (d0.mstate is distinct from 'held') appentry,
   -- Not a ledger target (put in Drive before qb.since, or not a Drive original): no ledger row is expected.
   (v_since is not null and not (d0.fsource in ('drive','ftm') and coalesce(d0.drive_created_at >= v_since, false))) preledger,
   exists(select 1 from jsonb_array_elements(d0.reasons) r where r->>'code'='multi_store') multi,
   exists(select 1 from jsonb_array_elements(d0.reasons) r where r->>'code'='app_duplicate_candidate') appdup
  from d0
 ),
 l0 as (
  select l.doc_id, l.line_no, l.raw_name, l.qty, l.purchase_unit, l.amount_cents, l.ingredient_code, d1.food_kind,
   d1.f * coalesce(l.amount_cents, 0) a,
   case when l.ingredient_code is not null and (v_cls->>l.ingredient_code) in ('food','liquor','beverage','supply') then v_cls->>l.ingredient_code end mcls
  from public.invoice_lines l join d1 on d1.id=l.doc_id
 ),
 w as (
  select d1.id doc_id, case when d1.total_cents is null then null else abs(d1.total_cents) end tp,
   coalesce(sum(greatest(l0.a, 0)), 0) wpos, coalesce(sum(abs(l0.a)), 0) wabs, coalesce(sum(l0.a), 0) asum
  from d1 left join l0 on l0.doc_id=d1.id group by d1.id, d1.total_cents
 ),
 l1 as (
  select l0.*, w.tp, (w.tp - w.asum) rem, case when w.wpos > 0 then w.wpos else w.wabs end wsum,
   case when w.wpos > 0 then greatest(l0.a, 0) else abs(l0.a) end wt
  from l0 join w on w.doc_id=l0.doc_id
 ),
 l2 as (
  select l1.*, case when l1.tp is null or l1.wsum = 0 then 0::numeric
   else div(l1.rem::numeric * l1.wt, l1.wsum) - case when mod(l1.rem::numeric * l1.wt, l1.wsum) < 0 then 1 else 0 end end fl
  from l1
 ),
 l3 as (
  select l2.*, case when l2.tp is null or l2.wsum = 0 then 0::numeric else l2.rem::numeric * l2.wt - l2.fl * l2.wsum end frn,
   sum(l2.fl) over (partition by l2.doc_id) flsum
  from l2
 ),
 l4 as (select l3.*, row_number() over (partition by l3.doc_id order by l3.frn desc, l3.line_no) rn from l3),
 ls as (
  select l4.doc_id, l4.line_no, l4.raw_name, l4.qty, l4.purchase_unit, l4.amount_cents, l4.ingredient_code,
   case when l4.tp is null then null
    else (l4.a + l4.fl + case when l4.wsum > 0 and l4.rn <= l4.rem - l4.flsum then 1 else 0 end)::bigint end share,
   coalesce(l4.mcls, case l4.food_kind when 'food' then 'food' when 'nonfood' then 'nonfood' end, 'unclass') c,
   case when l4.mcls is not null then 'm' when l4.food_kind in ('food','nonfood') then 'v' else 'u' end b
  from l4
 ),
 da as (
  select d1.id, coalesce(sum(ls.share), 0) alloc,
   coalesce(sum(ls.share) filter (where ls.c='food'), 0) s_food, coalesce(sum(ls.share) filter (where ls.c='liquor'), 0) s_liquor,
   coalesce(sum(ls.share) filter (where ls.c='beverage'), 0) s_beverage, coalesce(sum(ls.share) filter (where ls.c='supply'), 0) s_supply,
   coalesce(sum(ls.share) filter (where ls.c='nonfood'), 0) s_nonfood, coalesce(sum(ls.share) filter (where ls.c='unclass'), 0) s_unclass,
   coalesce(sum(ls.share) filter (where ls.b='v' and ls.c='food'), 0) s_vfood, coalesce(sum(ls.share) filter (where ls.b='v' and ls.c='nonfood'), 0) s_vnon
  from d1 left join ls on ls.doc_id=d1.id group by d1.id
 ),
 dd0 as (
  select d1.*, w.tp, case when d1.credit then -1 else d1.f end mul,
   -- What no line carries (no lines, or only zero lines) goes by the vendor's class.
   case when w.tp is null then 0 else w.tp - da.alloc end ua,
   da.s_food, da.s_liquor, da.s_beverage, da.s_supply, da.s_nonfood, da.s_unclass, da.s_vfood, da.s_vnon
  from d1 join w on w.doc_id=d1.id join da on da.id=d1.id
 ),
 dd1 as (
  select dd0.*,
   s_food + case when food_kind='food' then ua else 0 end food_m, s_liquor liquor_m, s_beverage beverage_m, s_supply supply_m,
   s_nonfood + case when food_kind='nonfood' then ua else 0 end nonfood_m,
   s_unclass + case when coalesce(food_kind,'') not in ('food','nonfood') then ua else 0 end unclass_m,
   s_vfood + case when food_kind='food' then ua else 0 end vfood_m, s_vnon + case when food_kind='nonfood' then ua else 0 end vnon_m
  from dd0
 ),
 dd2 as (
  select dd1.*,
   case
    when status in ('rejected','duplicate','superseded') then 'D'
    when not link then 'E'
    when status='review' then 'C'
    when multi or coalesce(currency,'USD')<>'USD' or needs_adjustment or unclass_m<>0 or tp is null then 'E'
    -- 経理の確認（Moto 2026-10-29）：経理などが人で反映したもの（「この内容で反映する」・まとめて反映＝posted_mode 'manual'）か、
    -- 経理の照合済み。自動で反映したものは照合済みになってから。照合で差異ありにしたもの、アプリでの登録と同じかもしれないもの
    -- （人が反映していても）は照合を待つ。QuickBooks へ送ったかは条件にしない（送っていない分は qbn に別に出す・送り直さない）。
    when recon_status='discrepancy' then 'C'
    when recon_status='reconciled' then 'A'
    when posted_mode='manual' and not appdup then 'A'
    -- 確認なしの反映（Moto 2026-12-26 02:31 HST「確認なしで反映」）: once mode.auto_confirmed is set (with the switch), what was posted automatically
    -- counts too, without waiting to be reconciled.
    when posted_mode='auto' and not appdup and (select public.invoice_setting('mode')->>'auto_confirmed') = 'true' then 'A'
    else 'C' end cat
  from dd1
 ),
 dd as (
  select dd2.*, case when tp is null then null else mul * tp end cents,
   mul * (food_m + liquor_m + beverage_m) cost, mul * (supply_m + nonfood_m) non, mul * unclass_m unc,
   mul * vfood_m pc, mul * vnon_m pn,
   case cat
    when 'D' then array[status]
    when 'E' then case when not link then array[case when mstate='tombstoned' then 'deleted_in_app' when mstate='held' then 'held_no_copy'
      when not v_mirror then 'no_copy' else 'before_start' end]
     else array_remove(array[case when multi then 'multi_store' end, case when coalesce(currency,'USD')<>'USD' then 'currency' end,
      case when needs_adjustment then 'closed_adjustment' end, case when unclass_m<>0 then 'no_class' end, case when tp is null then 'no_amount' end], null) end
    when 'C' then case when status='review' then array_remove(array['review', case when doc_type='unknown' then 'unreadable' end,
      case when nodate then 'no_date' end, case when tp is null then 'no_amount' end], null)
     when recon_status='discrepancy' then array['discrepancy']
     when posted_mode='manual' then array['unreconciled', 'app_dup']
     else array['unreconciled'] end
    when 'B' then array['qb_' || coalesce(qbs, 'none')]
    -- A: how it was confirmed first (the breakdown groups by it), then whether its original was sent to QuickBooks.
    else array_remove(array[case when recon_status='reconciled' then 'reconciled' when posted_mode='auto' then 'posted_auto' else 'posted_manual' end,
      case when qbs is distinct from 'sent' then case when preledger then 'pre_ledger' else 'qb_' || coalesce(qbs, 'none') end end], null) end why
  from dd2
 ),
 sto as (
  select s.store_id from public.invoice_stores s where s.active
  union select dd.store_id from dd
  union select c.store_id from public.invoice_purchase_checks c where c.ym=p_ym
 ),
 ck as (
  select distinct on (c.store_id, c.vendor_key) c.* from public.invoice_purchase_checks c where c.ym=p_ym
  order by c.store_id, c.vendor_key, c.id desc
 ),
 vd as (
  select dd.store_id, coalesce(dd.vendor_key, '?' || lower(coalesce(dd.vname, ''))) gk, max(dd.vendor_key) vk, max(dd.vname) vn,
   count(*) filter (where cat='A') a_n, coalesce(sum(cents) filter (where cat='A'), 0) a_c, coalesce(sum(cost) filter (where cat='A'), 0) a_cost,
   coalesce(sum(non) filter (where cat='A'), 0) a_non, coalesce(sum(pc + pn) filter (where cat='A'), 0) a_prov,
   coalesce(sum(mul * food_m) filter (where cat='A'), 0) a_food, coalesce(sum(mul * liquor_m) filter (where cat='A'), 0) a_liquor,
   coalesce(sum(mul * beverage_m) filter (where cat='A'), 0) a_beverage, coalesce(sum(mul * supply_m) filter (where cat='A'), 0) a_supply,
   coalesce(sum(mul * nonfood_m) filter (where cat='A'), 0) a_nonfood,
   count(*) filter (where cat='A' and credit) cr_n, coalesce(sum(cents) filter (where cat='A' and credit), 0) cr_c,
   -- not in yet: B, C and E, except what the app's own entry counts (E without a copy)
   count(*) filter (where cat in ('B','C') or (cat='E' and not (not link and appentry))) p_n,
   coalesce(sum(cents) filter (where (cat in ('B','C') or (cat='E' and not (not link and appentry))) and cents is not null), 0) p_c,
   count(*) filter (where (cat in ('B','C') or (cat='E' and not (not link and appentry))) and cents is null) p_u, count(*) filter (where cat='D') d_n
  from dd group by 1, 2
 ),
 vj as (
  select vd.store_id, vd.a_c ord, vd.vn, jsonb_build_object('k', vd.vk, 'n', vd.vn,
    'a', jsonb_build_object('n', a_n, 'c', a_c, 'cost', a_cost, 'non', a_non, 'prov', a_prov,
     'cls', jsonb_build_object('food', a_food, 'liquor', a_liquor, 'beverage', a_beverage, 'supply', a_supply, 'nonfood', a_nonfood)),
    'cr', jsonb_build_object('n', cr_n, 'c', cr_c), 'p', jsonb_build_object('n', p_n, 'c', p_c, 'u', p_u), 'dn', d_n,
    'chk', (select jsonb_build_object('s', ck.state, 'at', ck.checked_at, 'by', v_names->>ck.checked_by, 'note', ck.note, 'sc', ck.statement_cents,
       'after', (select count(*) from dd x where x.store_id=vd.store_id and x.vendor_key=vd.vk and x.cat<>'D' and x.ingested_at > ck.checked_at))
      from ck where ck.store_id=vd.store_id and ck.vendor_key=vd.vk and ck.state<>'none')) j
  from vd
  union all
  select ck.store_id, 0, coalesce(v.display_name, ck.vendor_key), jsonb_build_object('k', ck.vendor_key, 'n', coalesce(v.display_name, ck.vendor_key),
    'chk', jsonb_build_object('s', ck.state, 'at', ck.checked_at, 'by', v_names->>ck.checked_by, 'note', ck.note, 'sc', ck.statement_cents, 'after', 0))
  from ck left join public.invoice_vendor_rules v on v.vendor_key=ck.vendor_key
  where ck.state<>'none' and not exists(select 1 from vd where vd.store_id=ck.store_id and vd.vk=ck.vendor_key)
 ),
 dj as (
  select dd.store_id, dd.id, dd.invoice_date, jsonb_build_object('id', dd.id, 'in', internal_no, 'no', invoice_no, 'vk', vendor_key, 'vn', vname,
    't', case when credit then 'c' when doc_type='unknown' then 'u' else 'i' end, 'd', invoice_date, 'dl', delivery_date,
    'cat', cat, 'why', to_jsonb(why), 'c', cents, 'cost', cost, 'non', non, 'unc', unc, 'pc', pc, 'pn', pn,
    'cls', jsonb_build_object('food', mul * food_m, 'liquor', mul * liquor_m, 'beverage', mul * beverage_m, 'supply', mul * supply_m, 'nonfood', mul * nonfood_m),
    'st', status, 'rc', recon_status, 'rat', recon_at, 'rby', v_names->>recon_by, 'qb', qbs, 'qat', qbat, 'pm', posted_mode, 'pat', posted_at,
    'rel', relation, 'rid', related_doc_id, 'rno', rno, 'dup', duplicate_of, 'ad', appdup, 'fn', current_name, 'fid', drive_file_id, 'iat', ingested_at) j
  from dd
 ),
 tj as (
  select g.store_id, g.cat, jsonb_build_object('n', count(*), 'c', coalesce(sum(g.cents) filter (where g.cents is not null), 0),
    'u', count(*) filter (where g.cents is null), 'cost', coalesce(sum(g.cost), 0), 'non', coalesce(sum(g.non), 0), 'unc', coalesce(sum(g.unc), 0),
    'pc', coalesce(sum(g.pc), 0), 'pn', coalesce(sum(g.pn), 0),
    'by', (select coalesce(jsonb_object_agg(z.k, jsonb_build_object('n', z.n, 'c', z.c, 'u', z.u)), '{}'::jsonb) from (
      select coalesce(y.why[1], '-') k, count(*) n, coalesce(sum(y.cents) filter (where y.cents is not null), 0) c, count(*) filter (where y.cents is null) u
      from dd y where y.store_id=g.store_id and y.cat=g.cat group by 1) z)) j
  from dd g group by g.store_id, g.cat
 ),
 lg as (
  select ls.doc_id, jsonb_agg(jsonb_build_array(ls.line_no, ls.raw_name, trim_scale(ls.qty), ls.purchase_unit, ls.amount_cents,
    case when ls.share is null then null else dd.mul * ls.share end, ls.c, ls.b, ls.ingredient_code) order by ls.line_no) l
  from ls join dd on dd.id=ls.doc_id group by ls.doc_id
 ),
 lj as (
  select dd.store_id, dd.id, jsonb_build_object(
    'h', jsonb_build_object('sub', subtotal_cents, 'disc', discount_cents, 'tax', tax_cents, 'ship', shipping_cents, 'oth', other_cents, 'tot', total_cents),
    'u', case when tp is null or ua = 0 then null else mul * ua end,
    'uc', case when food_kind in ('food','nonfood') then food_kind else 'unclass' end,
    'l', coalesce(lg.l, '[]'::jsonb)) j
  from dd left join lg on lg.doc_id=dd.id
 )
 select jsonb_build_object(
  -- rule: what "confirmed" means in this summary (posted by a person or reconciled, 2026-10-29). Older summaries have none.
  'summary', jsonb_build_object('v', 1, 'rule', 'posted_or_reconciled', 'ym', p_ym, 'closed', v_closed is not null and p_ym <= v_closed,
   'start_at', v_start, 'qb_since', v_since,
   'stores', coalesce((select jsonb_object_agg(s.store_id, jsonb_build_object(
     'tot', coalesce((select jsonb_object_agg(tj.cat, tj.j) from tj where tj.store_id=s.store_id), '{}'::jsonb),
     'cls', (select jsonb_build_object('food', coalesce(sum(mul * food_m), 0), 'liquor', coalesce(sum(mul * liquor_m), 0), 'beverage', coalesce(sum(mul * beverage_m), 0),
        'supply', coalesce(sum(mul * supply_m), 0), 'nonfood', coalesce(sum(mul * nonfood_m), 0)) from dd where dd.store_id=s.store_id and dd.cat='A'),
     'cr', (select jsonb_build_object('n', count(*), 'c', coalesce(sum(cents), 0)) from dd where dd.store_id=s.store_id and dd.cat='A' and dd.credit),
     'pre', (select jsonb_build_object('n', count(*), 'c', coalesce(sum(cents), 0)) from dd where dd.store_id=s.store_id and dd.cat='A' and 'pre_ledger' = any(dd.why)),
     -- confirmed (in the cost) but its original not sent to QuickBooks yet: shown apart, never resent from here (Moto 2026-10-29)
     'qbn', (select jsonb_build_object('n', count(*), 'c', coalesce(sum(cents) filter (where cents is not null), 0), 'u', count(*) filter (where cents is null),
        'by', coalesce((select jsonb_object_agg(z.k, jsonb_build_object('n', z.n, 'c', z.c)) from (
          select 'qb_' || coalesce(y.qbs, 'none') k, count(*) n, coalesce(sum(y.cents) filter (where y.cents is not null), 0) c
          from dd y where y.store_id=s.store_id and y.cat='A' and y.qbs is distinct from 'sent' and not y.preledger group by 1) z), '{}'::jsonb))
        from dd where dd.store_id=s.store_id and dd.cat='A' and dd.qbs is distinct from 'sent' and not dd.preledger),
     'ad', (select jsonb_build_object('n', count(*), 'c', coalesce(sum(cents) filter (where cents is not null), 0)) from dd where dd.store_id=s.store_id and dd.cat in ('A','B','C') and dd.appdup),
     -- held because the app's own entry counts them (taken in before the start, no copy, copy deleted): not "not in yet"
     'ap', (select jsonb_build_object('n', count(*), 'c', coalesce(sum(cents) filter (where cents is not null), 0), 'u', count(*) filter (where cents is null))
        from dd where dd.store_id=s.store_id and dd.cat='E' and not dd.link and dd.appentry),
     'last', (select jsonb_build_object('a', max(invoice_date) filter (where cat='A'), 'in', max(ingested_at)) from dd where dd.store_id=s.store_id),
     'vendors', coalesce((select jsonb_agg(vj.j order by vj.ord desc, vj.vn) from vj where vj.store_id=s.store_id), '[]'::jsonb),
     'docs', coalesce((select jsonb_agg(dj.j order by dj.invoice_date desc nulls first, dj.id) from dj where dj.store_id=s.store_id), '[]'::jsonb)))
    from sto s), '{}'::jsonb)),
  'lines', coalesce((select jsonb_object_agg(q.store_id, q.j) from (
    select lj.store_id, jsonb_object_agg(lj.id::text, lj.j) j from lj group by lj.store_id) q), '{}'::jsonb))
 into v_res;
 return v_res;
end $$;

-- (replaced) what the system set aside by itself still goes to QuickBooks.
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
 -- What the system set aside by itself (確認なしの反映・20270114090000) still goes, as while it waited for a person: only a person's 対象外
 -- (or the same invoice twice) keeps an original out. invoice_auto_kept: a page, a statement, one without a legible amount …
 select count(*), count(*) filter (where d.status='duplicate' and not public.invoice_auto_kept(d)), count(*) filter (where d.status='rejected' and not public.invoice_auto_kept(d)), count(*) filter (where d.status='superseded'),
   count(*) filter (where (d.status not in ('duplicate','rejected','superseded') or public.invoice_auto_kept(d)) and d.posting_kind='none' and d.doc_type in ('statement','other')),
   count(*) filter (where d.status not in ('duplicate','rejected','superseded') or public.invoice_auto_kept(d))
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
    and (d.status not in ('duplicate','rejected','superseded') or public.invoice_auto_kept(d))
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

-- (replaced) the list says why the system set one aside.
create or replace function public.invoice_list(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid; r jsonb; total int; sum_cents bigint;
begin
 perform public.invoice_require(actor, array['ceo','gm','office','office_crew']);
 with q as (
  select d.id, d.store_id, d.doc_type, d.vendor_key, d.vendor_name, d.vendor_raw, d.invoice_no, d.invoice_date, d.delivery_date, d.total_cents,
   d.status, d.recon_status, d.reasons, d.needs_adjustment, d.posted_mode, d.version, f.drive_file_id, f.current_name, f.organize_status, f.drive_state,
   f.ingested_at, (select state from public.invoice_qb_outbox o where o.file_id=f.id and o.state<>'cancelled' order by created_at desc limit 1) qb_state,
   (select count(*) from public.invoice_docs x where x.merged_into=d.id) parts, d.part_no, f.source,
   case when d.auto_result->>'ver'=d.version::text then jsonb_build_object('action', d.auto_result->'action', 'why', d.auto_result->'why') end auto_result
  from public.invoice_docs d join public.invoice_files f on f.id=d.file_id
  where (jsonb_typeof(p->'stores') is distinct from 'array' or d.store_id in (select jsonb_array_elements_text(case when jsonb_typeof(p->'stores')='array' then p->'stores' else '[]'::jsonb end)))
   and (p->>'vendor' is null or d.vendor_name ilike '%'||(p->>'vendor')||'%' or d.vendor_raw ilike '%'||(p->>'vendor')||'%')
   and (p->>'from' is null or d.invoice_date >= (p->>'from')::date) and (p->>'to' is null or d.invoice_date <= (p->>'to')::date)
   and (p->>'invoice_no' is null or d.invoice_no ilike '%'||(p->>'invoice_no')||'%')
   and (p->>'min_cents' is null or d.total_cents >= (p->>'min_cents')::bigint) and (p->>'max_cents' is null or d.total_cents <= (p->>'max_cents')::bigint)
   and (p->>'item' is null or exists(select 1 from public.invoice_lines l where l.doc_id=d.id and l.raw_name ilike '%'||(p->>'item')||'%'))
   and (d.status <> 'merged' or p->>'status' = 'merged')
   and (p->>'status' is null or d.status=p->>'status') and (p->>'recon' is null or d.recon_status=p->>'recon'))
 select (select count(*) from q), (select coalesce(sum(total_cents),0) from q),
  coalesce((select jsonb_agg(to_jsonb(x) order by x.invoice_date desc nulls first, x.ingested_at desc, x.id) from
   (select * from q order by invoice_date desc nulls first, ingested_at desc, id
    limit least(coalesce((p->>'limit')::int,50),200) offset coalesce((p->>'offset')::int,0)) x), '[]')
 into total, sum_cents, r;
 return jsonb_build_object('rows', r, 'total', total, 'sum_cents', sum_cents);
end $$;

do $$ declare f text; begin
 foreach f in array array['invoice_no_review_on()','invoice_auto_kept(public.invoice_docs)','invoice_auto_waiting(jsonb)','invoice_auto_scope(jsonb)','invoice_auto_decide(jsonb)',
   'invoice_post(jsonb)','invoice_purchase_month(text,jsonb)','invoice_qb_ready_all(uuid,uuid)','invoice_list(jsonb)'] loop
  execute format('revoke all on function public.%s from public, anon, authenticated', f);
  execute format('grant execute on function public.%s to service_role', f);
 end loop;
end $$;
