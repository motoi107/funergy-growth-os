-- レシートの名前を 1 つの形に（Moto 2026-12-26 11:54 HST「ファイル名を今までと同じ 担当者、日付、該当店舗、内容の順に自動で変更するようにしてください…統一されてる事が
-- 重要です」）. Run after 20270114090000_invoice_no_review.sql. Running it twice is the same as once.
--  * A receipt an employee sent through FTM is named as the app has always named its receipts, 担当者_日付_店舗_内容_金額 (invoice/naming.mjs
--    receiptName), when it is saved, in Drive once it is posted (until now 日付_業者名_番号), and as the attachment QuickBooks gets.
--  * The receipts FTM sent before this file get the new name on the worker's next run, once invoice-intake of the same package is in: with the
--    function before it they would be given their old name again. So the function goes in first, then this file (deploy/receipt-names).
--  * A receipt of the app gets another name only when rename_key asks for it ('want:<name>'); this file asks for none.
--  * Nothing is posted, sent or moved here, and what QuickBooks already has keeps its name.
do $$ begin
 if to_regprocedure('public.invoice_auto_decide(jsonb)') is null then
  raise exception '先に 20270114090000_invoice_no_review.sql を流してください（この SQL はそのあとに流します）';
 end if;
end $$;

-- What the name of a receipt from FTM is made of. The date is the day it reached Funergy＋ in Hawaii (the app: the day it was registered).
create or replace function public.invoice_receipt_named(r public.invoice_ftm_receipts, p_store text, p_cents bigint) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select jsonb_build_object('person', r.emp_name, 'date', to_char(r.created_at at time zone 'Pacific/Honolulu', 'YYYY-MM-DD'),
  'store', (select case when s.store_id='OFFICE' then 'OFFICE' else s.label end from public.invoice_stores s where s.store_id=p_store),
  'category', r.category_id, 'purpose', r.purpose, 'amount_cents', p_cents);
$$;

-- The same for an original (null: not from FTM): the store it belongs to now, and the total of its document (one of several pages: the
-- invoice it is part of), else the amount the employee entered.
create or replace function public.invoice_receipt_parts(p_file uuid) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select public.invoice_receipt_named(r, f.store_id, coalesce(
   (select coalesce((select m.total_cents from public.invoice_docs m where m.id=x.merged_into), x.total_cents) from public.invoice_docs x
     where x.file_id=f.id and x.sha256=f.current_sha256 order by (x.status in ('posted','merged')) desc, x.doc_index limit 1), r.amount_cents))
 from public.invoice_files f join public.invoice_ftm_receipts r on r.file_id=f.id
 where f.id=p_file and f.source='ftm';
$$;

-- ---------------------------------------------------------------- replaced
-- (replaced) a receipt from FTM waits for its name in the new form (':rcpt').
create or replace function public.invoice_rename_waiting(p_file uuid) returns boolean
language sql stable security invoker set search_path=public,pg_temp as $$
 select exists(select 1 from public.invoice_files f
  join public.invoice_docs d0 on d0.file_id=f.id and d0.sha256=f.current_sha256 and d0.doc_index=0 and d0.status in ('posted','merged')
  -- d: the posted invoice the original belongs to (itself, or the invoice it was merged into as one of its pages, UI案50 5).
  join public.invoice_docs d on d.id=coalesce(d0.merged_into, d0.id) and d.status='posted'
  cross join lateral (select 1 + count(*) n from public.invoice_docs x where x.merged_into=d.id) np
  cross join (select public.invoice_setting('mode') m) s
  where f.id=p_file and f.source in ('drive','ftm') and f.intake_status='posted'
   and ((s.m->>'rename' = 'true' and d.posted_at >= nullif(s.m->>'rename_since', '')::timestamptz)
    -- An original named 要確認_… while it waited (mode.exc_name, Moto 2026-12-08) always gets its posted name before it goes on.
    or f.rename_key like 'exc:%')
   and f.rename_key is distinct from (d.id::text || ':' || d.version || case when np.n > 1 then ':p' || coalesce(d0.part_no, 1) else '' end || case when f.source='ftm' then ':rcpt' else '' end)
   and not exists(select 1 from public.invoice_docs d2 where d2.file_id=f.id and d2.sha256=f.current_sha256 and d2.doc_index>0))
  -- Codex 2026-12-09 (#270): an original of several documents named 要確認_… (before 2026-12-09, or replaced by such content) has no
  -- posted name: it waits until its name as it was put in Drive is back (invoice_exc_name_waiting 'restore'), never goes on with that name.
  or exists(select 1 from public.invoice_files f where f.id=p_file and f.source in ('drive','ftm') and f.intake_status='posted' and f.rename_key like 'exc:%'
   and exists(select 1 from public.invoice_docs d2 where d2.file_id=f.id and d2.sha256=f.current_sha256 and d2.doc_index>0));
$$;

-- (replaced) the same for all originals at once.
create or replace function public.invoice_rename_waiting_all() returns table(file_id uuid, doc_id uuid, target_key text)
language sql stable security invoker set search_path=public,pg_temp as $$
 select f.id, d.id, d.id::text || ':' || d.version || case when np.n > 1 then ':p' || coalesce(d0.part_no, 1) else '' end || case when f.source='ftm' then ':rcpt' else '' end
 from public.invoice_files f
 join public.invoice_docs d0 on d0.file_id=f.id and d0.sha256=f.current_sha256 and d0.doc_index=0 and d0.status in ('posted','merged')
 -- d: the posted invoice the original belongs to (itself, or the invoice it was merged into as one of its pages, UI案50 5).
 join public.invoice_docs d on d.id=coalesce(d0.merged_into, d0.id) and d.status='posted'
 cross join lateral (select 1 + count(*) n from public.invoice_docs x where x.merged_into=d.id) np
 cross join (select public.invoice_setting('mode') m) s
 where f.source in ('drive','ftm') and f.intake_status='posted'
  and ((s.m->>'rename' = 'true' and d.posted_at >= nullif(s.m->>'rename_since', '')::timestamptz)
   -- An original named 要確認_… while it waited (mode.exc_name, Moto 2026-12-08) always gets its posted name before it goes on.
   or f.rename_key like 'exc:%')
  and f.rename_key is distinct from (d.id::text || ':' || d.version || case when np.n > 1 then ':p' || coalesce(d0.part_no, 1) else '' end || case when f.source='ftm' then ':rcpt' else '' end)
  and not exists(select 1 from public.invoice_docs d2 where d2.file_id=f.id and d2.sha256=f.current_sha256 and d2.doc_index>0)
 union all
 -- Codex 2026-12-09 (#270): an original of several documents still named 要確認_… waits until its name as it was put in Drive is back
 -- (invoice_exc_name_waiting 'restore'). It has no document here, so invoice_rename_due (which needs one) never gives it a posted name.
 select f.id, null::uuid, 'orig:' || f.id::text
 from public.invoice_files f
 where f.source in ('drive','ftm') and f.intake_status='posted' and f.rename_key like 'exc:%'
  and exists(select 1 from public.invoice_docs d2 where d2.file_id=f.id and d2.sha256=f.current_sha256 and d2.doc_index>0);
$$;

-- (replaced) with what a receipt's name is made of, and the app's receipts whose name is put right.
create or replace function public.invoice_rename_due(p jsonb) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select coalesce(jsonb_agg(to_jsonb(x)), '[]') from (
  select f.id file_id, f.drive_file_id, f.store_id, f.original_name, f.current_name, w.target_key,
   coalesce(d.invoice_date, d.effective_date) invoice_date, coalesce(d.vendor_name, d.vendor_raw) vendor_name, d.doc_type,
   nullif(d.invoice_no, '') invoice_no, d.internal_no, (select count(*) from public.invoice_file_versions v where v.file_id=f.id) version_no,
   -- An invoice of several originals: which page this original is and how many there are (named _p1, _p2, UI案50).
   (select x.part_no from public.invoice_docs x where x.file_id=f.id and x.sha256=f.current_sha256 and x.doc_index=0 and (x.id=d.id or x.merged_into=d.id)) part_no,
   (select 1 + count(*) from public.invoice_docs x where x.merged_into=d.id) parts,
   (select coalesce(jsonb_agg(fo.id), '[]') from public.invoice_folders fo where fo.store_id=f.store_id) store_folder_ids,
   -- A file a person assigned to another store may still sit in a store's 00_Upload; it may be renamed there.
   case when f.store_assigned_by is not null then (select coalesce(jsonb_agg(s2.upload_folder_id), '[]') from public.invoice_stores s2 where s2.upload_folder_id is not null)
        else '[]'::jsonb end upload_folder_ids,
   -- A receipt from FTM is named as the app names its receipts (担当者_日付_店舗_内容_金額, Moto 2026-12-26).
   public.invoice_receipt_parts(f.id) receipt, null::text want, f.updated_at u
  from public.invoice_rename_waiting_all() w
  join public.invoice_files f on f.id=w.file_id
  join public.invoice_docs d on d.id=w.doc_id
  where f.drive_state='ok'
   and (case when nullif(p->>'file_id', '') is not null then f.id=(p->>'file_id')::uuid
        else f.rename_state<>'error' or (f.rename_next_at <= now() and f.rename_attempts < 8) end)
  union all
  -- A receipt of the app whose name is put right once (rename_key 'want:<name>', deploy/receipt-names): where it is, nothing else changes.
  select f.id, f.drive_file_id, f.store_id, f.original_name, f.current_name, 'named:' || md5(substr(f.rename_key, 6)), null, null, null, null, null, 1, null, 1,
   '[]'::jsonb, '[]'::jsonb, null, substr(f.rename_key, 6), f.updated_at
  from public.invoice_files f
  where f.source='app' and f.rename_key like 'want:_%' and f.drive_state='ok' and nullif(p->>'file_id', '') is null
   and (f.rename_state<>'error' or (f.rename_next_at <= now() and f.rename_attempts < 8))
  order by u limit coalesce((p->>'limit')::int, 10)) x;
$$;

-- (replaced) what the attachment of a receipt from FTM is named with.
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
  'known', case when v_rd is not null then jsonb_build_object('invoice_date', d0.invoice_date, 'vendor', d0.vendor, 'invoice_no', d0.invoice_no, 'doc_type', d0.doc_type, 'original_name', f.original_name,
   'receipt', public.invoice_receipt_parts(f.id)) end,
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

-- (replaced) what a receipt from FTM is named with when it is saved.
create or replace function public.invoice_ftm_receipt_begin(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare r public.invoice_ftm_receipts; s public.invoice_stores; c public.invoice_expense_categories; e jsonb; tok uuid := gen_random_uuid();
 v_folder text; v_amount bigint; n public.invoice_ftm_receipts;
begin
 if coalesce(p->>'evidence_id', '') !~ '^EV-[A-Za-z0-9_-]{4,60}$' or coalesce(p->>'body_hash', '') !~ '^[0-9a-f]{64}$'
  or coalesce(p->>'sha256', '') !~ '^[0-9a-f]{64}$' then raise exception 'bad_value'; end if;
 select * into r from public.invoice_ftm_receipts where evidence_id=p->>'evidence_id' for update;
 if r.evidence_id is not null then
  if r.body_hash <> p->>'body_hash' then raise exception 'evidence_conflict'; end if;
  if r.state = 'received' then
   return jsonb_build_object('state', 'received', 'existing', true, 'file_id', r.file_id, 'store_id', r.store_id,
    'drive_file_id', (select f.drive_file_id from public.invoice_files f where f.id=r.file_id),
    'folder_id', (select fo.id from public.invoice_folders fo join public.invoice_stores s2 on s2.store_id=r.store_id
                  where fo.store_id=r.store_id and fo.role='ftm_receipts' and fo.parent_id=s2.root_folder_id order by fo.created_at limit 1));
  end if;
  if r.lease_until > now() then raise exception 'busy'; end if;
  -- The lease is longer than an Edge Function can run (400 s on paid plans, 150 s free): a try still uploading is never overlapped
  -- by another (PR #271 review P3-2); after it, the original either is in Drive (found by its evidence ID and used) or never came.
  update public.invoice_ftm_receipts set lease_token=tok, lease_until=now() + interval '10 minutes', attempts=attempts + 1, updated_at=now()
  where evidence_id=r.evidence_id;
  select * into s from public.invoice_stores where store_id=r.store_id;
 else
  select * into s from public.invoice_stores where store_id=p->>'store_id' and active;
  if s.store_id is null or s.root_folder_id is null then raise exception 'store_not_ready'; end if;
  select * into c from public.invoice_expense_categories where id=p->>'category_id' and active and receipt;
  if c.id is null then raise exception 'category_not_usable'; end if;
  e := public.invoice_ftm_employee(p->>'emp_id');
  if e is null or not (e->>'active')::boolean then raise exception 'employee_not_active'; end if;
  if coalesce(p->>'mime_type', '') not in ('application/pdf', 'image/jpeg', 'image/png')
   or coalesce(p->>'size', '') !~ '^\d{1,9}$' or (p->>'size')::bigint not between 1 and 10485760
   or length(coalesce(p->>'purpose', '')) > 200 then raise exception 'bad_value'; end if;
  if nullif(p->>'amount_cents', '') is not null then
   if p->>'amount_cents' !~ '^\d{1,9}$' then raise exception 'bad_value'; end if;
   v_amount := (p->>'amount_cents')::bigint;
   if v_amount > 100000000 then raise exception 'bad_value'; end if;
  end if;
  insert into public.invoice_ftm_receipts(evidence_id, emp_id, emp_name, store_id, category_id, purpose, amount_cents, file_name, mime_type,
   size_bytes, sha256, body_hash, lease_token, lease_until, attempts)
  values(p->>'evidence_id', p->>'emp_id', nullif(e->>'name', ''), s.store_id, c.id, nullif(btrim(coalesce(p->>'purpose', '')), ''), v_amount,
   left(nullif(p->>'file_name', ''), 200), p->>'mime_type', (p->>'size')::bigint, p->>'sha256', p->>'body_hash', tok, now() + interval '10 minutes', 1)
  on conflict (evidence_id) do nothing;
  -- Another try of the same ID came first: it is saving the receipt now (FTM asks again a little later).
  if not found then raise exception 'busy'; end if;
 end if;
 select * into n from public.invoice_ftm_receipts where evidence_id=p->>'evidence_id';
 select fo.id into v_folder from public.invoice_folders fo where fo.store_id=s.store_id and fo.role='ftm_receipts' and fo.parent_id=s.root_folder_id
 order by fo.created_at limit 1;
 return jsonb_build_object('state', 'uploading', 'lease', tok, 'store_id', s.store_id, 'root_folder_id', s.root_folder_id, 'folder_id', v_folder,
  'resumed', r.evidence_id is not null, 'drive_id', r.drive_id,
  -- What the original is named with when it is saved (the same on every try, Moto 2026-12-26).
  'receipt', public.invoice_receipt_named(n, s.store_id, n.amount_cents));
end $$;

do $$ declare f text; begin
 foreach f in array array['invoice_receipt_named(public.invoice_ftm_receipts,text,bigint)',
   'invoice_receipt_parts(uuid)',
   'invoice_rename_waiting(uuid)',
   'invoice_rename_waiting_all()',
   'invoice_rename_due(jsonb)',
   'invoice_qb_send_context(jsonb)',
   'invoice_ftm_receipt_begin(jsonb)'] loop
  execute format('revoke all on function public.%s from public, anon, authenticated', f);
  execute format('grant execute on function public.%s to service_role', f);
 end loop;
end $$;
