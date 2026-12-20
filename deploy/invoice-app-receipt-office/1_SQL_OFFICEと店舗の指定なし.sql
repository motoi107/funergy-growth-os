-- アプリのレシート → QuickBooks：OFFICE のレシートと、店舗の指定なしで保存されたレシートも送る（Moto さん 2026-12-19 01:15 HST
-- 「オフィスのレシートもお願いします」）。Run after 20261231110000_invoice_app_receipt_qb.sql. Running it twice is the same as once.
-- Nothing is sent by this file; the switch (app_receipt_qb) is not touched.
--  * OFFICE: the intake has the store (invoice_stores, label Office) but the store master (public.stores) has no row for it, so the app
--    puts its pictures in a folder named after the store's id (uploadInvoiceImage(…, storeObj ? storeObj.name : storeId) → OFFICE/…).
--    That folder now counts as the store's own (it was held as other_store_upload and accounting was told to send it by hand).
--  * A receipt the app saved without a store (its list spl_invoices_, storeId '', the stores it is shared between in splitStores; its
--    picture in store/…): it was refused at every run (bad_value), never sent and never told. Now it goes like the others: its folder is
--    store (the app's name for no store), it is filed under the first of its stores the intake has (invoice_files.store_id), and accounting
--    is told the stores it is shared between (店舗の指定なし). With none of its stores in the intake it is not sent (store_unknown).
--  * A folder named after a store's id is taken only when no other store has that folder (another store's label, or another store's name
--    in the store master as the app writes it): a folder never belongs to two stores.
--  * Codex 2026-12-19 #292 P1: what accounting was told is not sent (and may have sent by hand) never goes by itself. A receipt held so is
--    held (state held) until a person records what accounting says (invoice_app_receipt_reconcile: sent by hand / not sent / not known);
--    only "not sent" lets it go. The receipts told so before this file are held once, the first time it replaces 20261231110000's version
--    (Codex 2026-12-20 #292 P1: whatever became of them since — read and queued, its mail failed, being sent, not known, or sent).
--  * Codex 2026-12-20 #292 P2: a send asked to stop (by this file, the rollback or a person) that stopped before it went can be found not
--    sent and go; one that went, or that is not known yet, is not sent again.
--  * Codex 2026-12-19 #292 P2: a receipt saved without a store keeps all its stores on its row (note.store_label) for the notices and lists.
-- invoice_app_receipt_put and invoice_app_receipt_sent_notice are replaced only when they are the versions of 20261231110000 (or already
-- these): otherwise nothing is changed. Back: db/invoice-app-receipt-office-rollback.sql (it also stops what the old rules would not send).
do $$ declare v text; w text; begin
 if to_regprocedure('public.invoice_app_receipt_put(jsonb)') is null or to_regprocedure('public.invoice_app_receipt_sent_notice(uuid)') is null then
  raise exception '先に 20261231110000_invoice_app_receipt_qb.sql を流してください（この SQL はそのあとに流します）';
 end if;
 select md5(prosrc) into v from pg_proc where oid = to_regprocedure('public.invoice_app_receipt_put(jsonb)');
 select md5(prosrc) into w from pg_proc where oid = to_regprocedure('public.invoice_app_receipt_sent_notice(uuid)');
 if v not in ('9910e483035899cdf2be787e52cd63f4', 'e6a1297b543bd8fdd263736eba89ab3d') or w not in ('295e64d80c5c8e12e28a10cf3558f7ce', '2f16fe79104cbe97fbf90997b2eb3ec0') then
  raise exception 'invoice_app_receipt_put / invoice_app_receipt_sent_notice が想定と違う（%・%）。何も変えずに止めた', v, w;
 end if;
end $$;

-- Codex 2026-12-19 #292 P1: a receipt that accounting was told is not sent (and may have been sent by hand) never goes by itself; it waits
-- held until a person decides (invoice_app_receipt_reconcile). Each decision is kept on the row (reconcile).
alter table public.invoice_app_receipts drop constraint if exists invoice_app_receipts_state_check;
alter table public.invoice_app_receipts add constraint invoice_app_receipts_state_check check (state in ('retry','queued','skipped','superseded','held'));
alter table public.invoice_app_receipts add column if not exists reconcile jsonb;

-- The receipts accounting was told are not sent before this file (Codex 2026-12-19 #292 P1): the ones held because their picture is in
-- another folder (other_store_upload, OFFICE's among them; looked at again every hour) and the ones not read for two hours (late). Both
-- notices said "send it by hand if needed" while they could still go by themselves, so accounting may have sent them by hand. Whatever
-- became of each since (Codex 2026-12-20 #292 P1: read and queued later, its mail failed, being sent, not known, or sent), none goes by
-- itself again before a person records what accounting says (4_照合の結果_ひな形.sql; the list before: 0_照合の一覧_読むだけ.sql):
--  * not queued yet (retry), or waiting in the ledger (pending, error): held; its send is set aside (cancelled 'held');
--  * being sent, or sent with the answer lost (sending, unknown): asked to stop (stop_requested_at): set aside if it has not gone (cancelled
--    'recon_cancelled'), sent if it has; never sent again before that is known. It waits for a person on its row (reconcile 'stop');
--  * sent already: accounting checks it was not sent twice (reconcile 'check');
--  * set aside by the ledger (cancelled): it does not go by itself.
-- Each is recorded on its row (reconcile) and as an event. One a person has already decided (or this already looked at) is left as it is.
-- Done only while invoice_app_receipt_put is still 20261231110000's version (the first time this file is run, or again after the rollback):
-- run again, nothing more is held (what is told after it says not to send by hand what can still go by itself).
do $$ declare r public.invoice_app_receipts; o public.invoice_qb_outbox; v_e jsonb; begin
 -- (the worker's put takes the same lock before it reads the row: one running now finds the row held once this is done)
 perform pg_advisory_xact_lock(hashtext('invoice_app_receipt'));
 if (select md5(prosrc) from pg_proc where oid = to_regprocedure('public.invoice_app_receipt_put(jsonb)')) = '9910e483035899cdf2be787e52cd63f4' then
  for r in select e.* from public.invoice_app_receipts e
    where e.state in ('retry', 'queued')
     and not exists(select 1 from jsonb_array_elements(coalesce(e.reconcile, '[]'::jsonb)) x where x->>'decision' <> 'hold')
     and (e.why = 'other_store_upload'
      or exists(select 1 from public.invoice_qb_alerts a where a.key in ('app_receipt_not_sent:' || e.store_id || ':' || e.entry_id || ':' || e.drive_file_id,
       'app_receipt_not_sent:' || e.store_id || ':' || e.entry_id || ':' || e.drive_file_id || ':late'))
      or exists(select 1 from jsonb_array_elements(e.notices_due) n where n->>'kind' = 'app_receipt_not_sent'))
    order by e.store_id, e.entry_id, e.drive_file_id
  loop
   o := null;
   if r.outbox_id is not null then select * into o from public.invoice_qb_outbox where id = r.outbox_id for update; end if;
   v_e := jsonb_build_object('by', '20270106090000', 'at', now(), 'why', r.why, 'why_before', r.why, 'state_before', r.state, 'outbox_id', o.id, 'outbox_state', o.state);
   if o.id is null or o.state in ('pending', 'error') then
    if o.id is not null then
     update public.invoice_qb_outbox set state = 'cancelled', last_error = 'held', next_at = null, reserved_by = null, reserved_at = null, updated_at = now() where id = o.id;
    end if;
    update public.invoice_app_receipts set state = 'held', next_at = null, reconcile = coalesce(reconcile, '[]'::jsonb) || jsonb_build_array(v_e || '{"decision": "hold"}'::jsonb),
     updated_at = now() where store_id = r.store_id and entry_id = r.entry_id and drive_file_id = r.drive_file_id;
    perform public.invoice_event(null, r.file_id, 'system', 'app_receipt_held', jsonb_build_object('store', r.store_id, 'entry', r.entry_id, 'drive_file_id', r.drive_file_id,
     'why', r.why, 'outbox_state', o.state));
   elsif o.state in ('sending', 'unknown') then
    update public.invoice_qb_outbox set stop_requested_at = coalesce(stop_requested_at, now()), updated_at = now() where id = o.id;
    update public.invoice_app_receipts set reconcile = coalesce(reconcile, '[]'::jsonb) || jsonb_build_array(v_e || '{"decision": "stop"}'::jsonb), updated_at = now()
     where store_id = r.store_id and entry_id = r.entry_id and drive_file_id = r.drive_file_id;
    perform public.invoice_event(null, r.file_id, 'system', 'app_receipt_stop_requested', jsonb_build_object('store', r.store_id, 'entry', r.entry_id,
     'drive_file_id', r.drive_file_id, 'outbox_state', o.state));
   elsif o.state = 'sent' then
    update public.invoice_app_receipts set reconcile = coalesce(reconcile, '[]'::jsonb) || jsonb_build_array(v_e || '{"decision": "check"}'::jsonb), updated_at = now()
     where store_id = r.store_id and entry_id = r.entry_id and drive_file_id = r.drive_file_id;
    perform public.invoice_event(null, r.file_id, 'system', 'app_receipt_check', jsonb_build_object('store', r.store_id, 'entry', r.entry_id,
     'drive_file_id', r.drive_file_id, 'outbox_state', o.state));
   end if;
  end loop;
 end if;
end $$;

create or replace function public.invoice_app_receipt_put(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare s jsonb := public.invoice_setting('app_receipt_qb'); q jsonb := public.invoice_setting('qb'); r public.invoice_app_receipts;
 f public.invoice_files; o public.invoice_qb_outbox; x jsonb; v_entry text := p->>'entry_id'; v_drive text := p->>'drive_file_id'; v_store text := p->>'store_id';
 v_path text := nullif(p->>'image_path', ''); v_sha text := nullif(p->>'sha256', ''); v_skip text := nullif(p->>'skip', ''); v_retry text := nullif(p->>'retry', '');
 v_reg timestamptz; v_why text; v_label text; v_sname text; v_sfolder text; v_obj_at timestamptz; v_found boolean := false; v_refs bigint; v_prev text;
 v_fix boolean := false; k text; v_note jsonb; v_row jsonb := jsonb_build_object('store_id', p->>'store_id', 'entry_id', p->>'entry_id', 'drive_file_id', p->>'drive_file_id');
 v_gen integer; v_replaces jsonb; v_master boolean; v_fstore text; v_slabel text; v_keep jsonb;
begin
 if coalesce(v_entry, '') !~ '^inv[0-9]{13}' or coalesce(v_drive, '') !~ '^[A-Za-z0-9_-]{10,200}$' or v_store is null then raise exception 'bad_value'; end if;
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
  select true, st.name into v_master, v_sname from public.stores st where st.id = v_store;
  v_sfolder := coalesce(nullif(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(coalesce(v_sname, ''), '[/\\]', ' ', 'g'),
   '^\s+|\s+$', '', 'g'), '\s+', '_', 'g'), '[^A-Za-z0-9_-]', '', 'g'), '_+', '_', 'g'), ''), case when v_sname is not null then 'store' end);
 end if;
 -- A store with no row in the store master (OFFICE; a receipt the app saved without a store, ''): the app names the folder after the
 -- store's id instead (uploadInvoiceImage(…, storeObj ? storeObj.name : storeId) → saniStore: OFFICE/…, store/…; Moto 2026-12-19
 -- 「オフィスのレシートもお願いします」). Taken only when no other store has that folder (another store's label, or another store's name in
 -- the store master as the app writes it), so a folder never belongs to two stores.
 if not coalesce(v_master, false) then
  v_sfolder := coalesce(nullif(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(v_store, '[/\\]', ' ', 'g'),
   '^\s+|\s+$', '', 'g'), '\s+', '_', 'g'), '[^A-Za-z0-9_-]', '', 'g'), '_+', '_', 'g'), ''), 'store');
  if exists(select 1 from public.invoice_stores i where i.store_id <> v_store and i.label = v_sfolder) then v_sfolder := null; end if;
  if v_sfolder is not null and to_regclass('public.stores') is not null then
   if exists(select 1 from public.stores st where st.id is distinct from v_store and coalesce(nullif(regexp_replace(regexp_replace(regexp_replace(regexp_replace(
      regexp_replace(coalesce(st.name, ''), '[/\\]', ' ', 'g'), '^\s+|\s+$', '', 'g'), '\s+', '_', 'g'), '[^A-Za-z0-9_-]', '', 'g'), '_+', '_', 'g'), ''), 'store') = v_sfolder)
   then v_sfolder := null; end if;
  end if;
 end if;
 -- The store the original is filed under (invoice_files.store_id): the receipt's own store; for a receipt the app saved without a store
 -- (its list spl_invoices_, storeId ''), the first of the stores it is shared between (splitStores, 対象店舗) that the intake has.
 -- Accounting is told the stores it is shared between.
 v_fstore := case when v_store <> '' then v_store else (select t.s from jsonb_array_elements_text(case when jsonb_typeof(x->'splitStores') = 'array'
   then x->'splitStores' else '[]'::jsonb end) with ordinality t(s, o) where exists(select 1 from public.invoice_stores i where i.store_id = t.s) order by t.o limit 1) end;
 v_slabel := case when v_store <> '' then coalesce(v_label, v_store) else coalesce((select string_agg(coalesce(i.label, t.s), '・' order by t.o)
   from jsonb_array_elements_text(case when jsonb_typeof(x->'splitStores') = 'array' then x->'splitStores' else '[]'::jsonb end) with ordinality t(s, o)
   left join public.invoice_stores i on i.store_id = t.s where t.s <> ''), '') || '（店舗の指定なし）' end;
 -- What a person sees about this receipt in a notice (the app's own record: names, amounts and times only).
 v_note := jsonb_build_object('store', v_store, 'store_label', v_slabel, 'entry', v_entry, 'registered_at', v_reg,
  'vendor', left(x->>'vendor', 60), 'total', left(x->>'total', 20), 'emp', left(x->>'empName', 40), 'name', nullif(left(coalesce(p->>'name', ''), 120), ''));
 -- What is kept on the row (Codex 2026-12-19 #292 P2: accounting's list shows a receipt saved without a store with all its stores, whatever
 -- became of it): the app's record at this time, and for a receipt saved without a store the stores it is shared between.
 v_keep := jsonb_build_object('vendor', v_note->>'vendor', 'total', v_note->>'total', 'emp', v_note->>'emp')
  || case when v_store = '' then jsonb_build_object('store_label', v_slabel) else '{}'::jsonb end;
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
  when not exists(select 1 from public.invoice_stores where store_id = v_fstore) then 'store_unknown'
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
 -- An upload in a folder that is not this store's name: held for a person (Codex 2026-12-19 #292 P1). Accounting is told once that it is not
 -- sent and may send it by hand, so it never goes by itself afterwards — not even when the store master or the label is put right: it goes
 -- only when a person, having checked with accounting that it was not sent, releases it (invoice_app_receipt_reconcile 'not_sent').
 if v_why = 'other_store_upload' then
  insert into public.invoice_app_receipts(store_id, entry_id, drive_file_id, image_path, registered_at, state, why, tries, next_at, note)
  values (v_store, v_entry, v_drive, v_path, v_reg, 'held', v_why, 1, null, v_keep)
  on conflict (store_id, entry_id, drive_file_id) do update set state = 'held', why = excluded.why, tries = invoice_app_receipts.tries + 1,
   next_at = null, image_path = excluded.image_path, note = excluded.note, updated_at = now()
  returning * into r;
  perform public.invoice_app_receipt_notice(jsonb_build_object('kind', 'app_receipt_not_sent', 'key', 'app_receipt_not_sent:' || v_store || ':' || v_entry || ':' || v_drive,
   'data', v_note || jsonb_build_object('why', v_why, 'held', true, 'hold', 'person'), 'row', v_row));
  return jsonb_build_object('state', 'held', 'why', v_why, 'tries', r.tries);
 end if;
 v_why := coalesce(v_why, v_skip);
 if v_why is not null then
  insert into public.invoice_app_receipts(store_id, entry_id, drive_file_id, image_path, registered_at, state, why, note)
  values (v_store, v_entry, v_drive, v_path, v_reg, 'skipped', v_why, v_keep)
  on conflict (store_id, entry_id, drive_file_id) do update set state = 'skipped', why = excluded.why, image_path = excluded.image_path, next_at = null,
   note = excluded.note, updated_at = now();
  perform public.invoice_event(null, null, 'worker', 'app_receipt_skipped', jsonb_build_object('entry', v_entry, 'store', v_store, 'why', v_why));
  -- A receipt that will not go by itself and that a person can do something about: told once (accounting sends it by hand if needed).
  if v_why not in ('outside_window', 'store_unknown', 'known_file', 'same_content', 'not_receipt') then
   perform public.invoice_app_receipt_notice(jsonb_build_object('kind', 'app_receipt_not_sent', 'key', 'app_receipt_not_sent:' || v_store || ':' || v_entry || ':' || v_drive,
    'data', v_note || jsonb_build_object('why', v_why), 'row', v_row));
  end if;
  return jsonb_build_object('state', 'skipped', 'why', v_why);
 end if;
 if v_retry is not null then
  insert into public.invoice_app_receipts(store_id, entry_id, drive_file_id, image_path, registered_at, state, why, tries, next_at, note)
  values (v_store, v_entry, v_drive, v_path, v_reg, 'retry', v_retry, 1, now() + interval '5 minutes', v_keep)
  -- 10, 20, 40, then 60 minutes: the power is capped before it is taken (Codex 2026-12-10T18:18Z P2: 5 min × 2^35 is out of range)
  on conflict (store_id, entry_id, drive_file_id) do update set why = excluded.why, tries = invoice_app_receipts.tries + 1,
   next_at = now() + interval '1 minute' * least(60, 5 * power(2, least(invoice_app_receipts.tries, 4))), note = excluded.note, updated_at = now()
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
  insert into public.invoice_app_receipts(store_id, entry_id, drive_file_id, image_path, registered_at, state, why, note)
  values (v_store, v_entry, v_drive, v_path, v_reg, 'skipped', 'same_content', v_keep)
  on conflict (store_id, entry_id, drive_file_id) do update set state = 'skipped', why = 'same_content', next_at = null, note = excluded.note, updated_at = now();
  perform public.invoice_event(null, null, 'worker', 'app_receipt_skipped', jsonb_build_object('entry', v_entry, 'store', v_store, 'why', 'same_content'));
  return jsonb_build_object('state', 'skipped', 'why', 'same_content');
 end if;
 insert into public.invoice_files(drive_file_id, store_id, source, original_name, current_name, mime_type, size_bytes, drive_created_at,
  drive_modified_at, drive_md5, parent_ids, submitter, current_sha256, intake_status)
 values (v_drive, v_fstore, 'app', coalesce(nullif(p->>'name', ''), v_drive), case when v_fix then '訂正_' else '' end || coalesce(nullif(p->>'name', ''), v_drive), nullif(p->>'mime_type', ''),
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
  v_keep, v_replaces)
 on conflict (store_id, entry_id, drive_file_id) do update set state = 'queued', why = excluded.why, file_id = excluded.file_id, outbox_id = excluded.outbox_id,
  image_path = excluded.image_path, next_at = null, gen = excluded.gen, note = excluded.note, replaces = excluded.replaces, updated_at = now();
 perform public.invoice_event(null, f.id, 'worker', 'qb_queued', jsonb_build_object('to', q->>'to', 'app_receipt', v_entry, 'store', v_store, 'correction', v_fix));
 -- A correction: accounting is told once it has gone (invoice_app_receipt_on_sent, when its row becomes sent), not now (Codex 2026-12-10T23:23Z).
 return jsonb_build_object('state', 'queued', 'file_id', f.id, 'outbox_id', o.id);
end $$;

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
 d := jsonb_build_object('store', r.store_id, 'store_label', case when r.store_id = '' then coalesce(r.note->>'store_label', '（店舗の指定なし）')
   else coalesce(v_label, r.store_id) end, 'entry', r.entry_id, 'registered_at', r.registered_at,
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

-- A receipt waiting for a person, decided (Codex 2026-12-19/20 #292 P1/P2). Accounting was told it was not sent and may have sent it by hand
-- (other_store_upload, or not read for two hours before this file), or the rollback stopped it after it was queued (office_rollback). After
-- checking with accounting, a person (the service role: the SQL editor, deploy/invoice-app-receipt-office/手順.md) records for each original
-- one of:
--  * manual_sent: sent by hand → never sent by this system (skipped 'manual_sent'; its send stays set aside). One that went by itself too
--    (sent) stays as it was sent, and the answer says QuickBooks has it twice (double: accounting removes one);
--  * not_sent: not sent → it goes: one never queued is looked at again at the next run (retry 'released'); one set aside by this (held) or
--    asked to stop and stopped before it went (cancelled 'recon_cancelled') goes back to the ledger as it was (when nothing else of the same
--    picture and address waits there); one that went (sent) or that the ledger set aside for a reason of its own stays as it is;
--  * unknown: not known yet → it waits (held; a send in the ledger is set aside, one being sent or not known is asked to stop).
-- Waiting for a person: held, or queued with its send asked to stop (stop), found sent after accounting was told (check) or not known yet
-- (unknown). One still read again (retry: it goes by itself once it can be read; accounting is told not to send it by hand) or waiting in the
-- ledger can be stopped the same way before accounting sends it by hand: manual_sent or unknown.
-- A send being sent or whose answer was lost (sending, unknown) is decided only once it is known (not_settled): a person first records
-- unknown (it is asked to stop), then decides once the ledger shows it stopped (cancelled) or sent.
-- Each decision is kept on the row (reconcile: decision, by, at, the send's state, note) and recorded as an event. Anything else is refused
-- (not_held).
create or replace function public.invoice_app_receipt_reconcile(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare r public.invoice_app_receipts; o public.invoice_qb_outbox; v_dec text := p->>'decision';
 v_by text := nullif(left(btrim(coalesce(p->>'by', '')), 60), ''); v_rec jsonb; v_back text; v_last text; v_open boolean; v_ours boolean;
 v_double boolean := false; v_os text;
begin
 if v_dec is null or v_dec not in ('manual_sent', 'not_sent', 'unknown') or v_by is null or p->>'store_id' is null
    or coalesce(p->>'entry_id', '') !~ '^inv[0-9]{13}' or coalesce(p->>'drive_file_id', '') !~ '^[A-Za-z0-9_-]{10,200}$' then
  raise exception 'bad_value';
 end if;
 perform pg_advisory_xact_lock(hashtext('invoice_app_receipt'));
 select * into r from public.invoice_app_receipts where store_id = p->>'store_id' and entry_id = p->>'entry_id' and drive_file_id = p->>'drive_file_id' for update;
 if r.store_id is null then raise exception 'not_found'; end if;
 if r.outbox_id is not null then select * into o from public.invoice_qb_outbox where id = r.outbox_id for update; end if;
 v_os := coalesce(o.state, '');
 select x->>'decision' into v_last from jsonb_array_elements(coalesce(r.reconcile, '[]'::jsonb)) with ordinality t(x, n) order by n desc limit 1;
 v_open := r.state = 'held' or (r.state = 'queued' and coalesce(v_last, '') in ('stop', 'check', 'unknown'));
 if not (v_open or (v_dec <> 'not_sent' and (r.state = 'retry' or (r.state = 'queued' and v_os in ('pending', 'error', 'sending', 'unknown'))))) then
  raise exception 'not_held';
 end if;
 if v_dec <> 'unknown' and v_os in ('sending', 'unknown') then raise exception 'not_settled'; end if;
 -- a send this (or the rollback, or a person's "unknown") set aside or asked to stop
 v_ours := o.id is not null and exists(select 1 from jsonb_array_elements(coalesce(r.reconcile, '[]'::jsonb)) x
  where x->>'decision' in ('hold', 'stop', 'unknown') and x->>'outbox_id' = o.id::text);
 select x->>'why_before' into v_back from jsonb_array_elements(coalesce(r.reconcile, '[]'::jsonb)) with ordinality t(x, n) where x ? 'why_before' order by n desc limit 1;
 v_rec := jsonb_build_object('decision', v_dec, 'by', v_by, 'at', now(), 'state', r.state, 'why', r.why, 'outbox_id', o.id, 'outbox_state', o.state,
  'note', nullif(left(coalesce(p->>'note', ''), 200), '')) || case when r.state <> 'held' then jsonb_build_object('why_before', r.why) else '{}'::jsonb end;
 if v_dec = 'unknown' then
  if v_os in ('pending', 'error') then
   update public.invoice_qb_outbox set state = 'cancelled', last_error = 'held', next_at = null, reserved_by = null, reserved_at = null, updated_at = now() where id = o.id;
  elsif v_os in ('sending', 'unknown') then
   update public.invoice_qb_outbox set stop_requested_at = coalesce(stop_requested_at, now()), updated_at = now() where id = o.id;
  end if;
  -- held (a retry one stops being read again; a send in the ledger is set aside); one asked to stop, sent or set aside waits on its row
  update public.invoice_app_receipts set state = case when o.id is null or v_os in ('pending', 'error') then 'held' else r.state end, next_at = null,
   reconcile = coalesce(reconcile, '[]'::jsonb) || jsonb_build_array(v_rec), updated_at = now()
   where store_id = r.store_id and entry_id = r.entry_id and drive_file_id = r.drive_file_id returning * into r;
 elsif v_dec = 'manual_sent' and v_os = 'sent' then
  -- it went by itself too: QuickBooks has it twice (accounting removes one); the row stays as it was sent
  v_double := true;
  update public.invoice_app_receipts set state = 'queued', why = case when r.state = 'held' then v_back else r.why end, next_at = null,
   reconcile = coalesce(reconcile, '[]'::jsonb) || jsonb_build_array(v_rec || '{"double": true}'::jsonb), updated_at = now()
   where store_id = r.store_id and entry_id = r.entry_id and drive_file_id = r.drive_file_id returning * into r;
 elsif v_dec = 'manual_sent' then
  -- (a held one's send is already set aside; never leave one waiting)
  if v_os in ('pending', 'error') then
   update public.invoice_qb_outbox set state = 'cancelled', last_error = 'manual_sent', next_at = null, reserved_by = null, reserved_at = null, updated_at = now() where id = o.id;
  end if;
  update public.invoice_app_receipts set state = 'skipped', why = 'manual_sent', next_at = null, reconcile = coalesce(reconcile, '[]'::jsonb) || jsonb_build_array(v_rec),
   updated_at = now() where store_id = r.store_id and entry_id = r.entry_id and drive_file_id = r.drive_file_id returning * into r;
 elsif o.id is null then
  update public.invoice_app_receipts set state = 'retry', why = 'released', tries = 0, next_at = now(), reconcile = coalesce(reconcile, '[]'::jsonb) || jsonb_build_array(v_rec),
   updated_at = now() where store_id = r.store_id and entry_id = r.entry_id and drive_file_id = r.drive_file_id returning * into r;
 elsif v_os = 'cancelled' and (o.last_error = 'held' or (o.last_error = 'recon_cancelled' and o.stop_requested_at is not null and v_ours)) then
  -- set aside by this, or asked to stop and stopped before it went: back to the ledger as it was
  if exists(select 1 from public.invoice_qb_outbox x where x.sha256 = o.sha256 and x.to_address = o.to_address and x.state <> 'cancelled' and x.id <> o.id) then
   raise exception 'conflict';
  end if;
  update public.invoice_qb_outbox set state = 'pending', attempts = 0, next_at = null, last_error = null, stop_requested_at = null, reserved_by = null, reserved_at = null,
   updated_at = now() where id = o.id;
  update public.invoice_app_receipts set state = 'queued', why = case when r.state = 'held' then v_back else r.why end, next_at = null,
   reconcile = coalesce(reconcile, '[]'::jsonb) || jsonb_build_array(v_rec), updated_at = now()
   where store_id = r.store_id and entry_id = r.entry_id and drive_file_id = r.drive_file_id returning * into r;
 else
  -- went (not sent twice), or set aside by the ledger for a reason of its own (it stays so): nothing changes on its send
  update public.invoice_app_receipts set state = 'queued', why = case when r.state = 'held' then v_back else r.why end, next_at = null,
   reconcile = coalesce(reconcile, '[]'::jsonb) || jsonb_build_array(v_rec), updated_at = now()
   where store_id = r.store_id and entry_id = r.entry_id and drive_file_id = r.drive_file_id returning * into r;
 end if;
 perform public.invoice_event(null, r.file_id, 'person', 'app_receipt_reconciled', jsonb_build_object('store', r.store_id, 'entry', r.entry_id,
  'drive_file_id', r.drive_file_id, 'decision', v_dec, 'by', v_by, 'state', r.state, 'outbox_state', o.state, 'double', v_double));
 return jsonb_build_object('state', r.state, 'why', r.why, 'decision', v_dec) || case when v_double then '{"double": true}'::jsonb else '{}'::jsonb end;
end $$;

revoke all on function public.invoice_app_receipt_put(jsonb) from public, anon, authenticated;
revoke all on function public.invoice_app_receipt_sent_notice(uuid) from public, anon, authenticated;
grant execute on function public.invoice_app_receipt_put(jsonb) to service_role;
grant execute on function public.invoice_app_receipt_sent_notice(uuid) to service_role;
revoke all on function public.invoice_app_receipt_reconcile(jsonb) from public, anon, authenticated;
grant execute on function public.invoice_app_receipt_reconcile(jsonb) to service_role;
