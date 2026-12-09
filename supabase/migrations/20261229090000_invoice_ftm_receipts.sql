-- Invoice・レシートの 2 つの経路 段階 2（UI案114・Moto さんの答え 2026-12-08 10:39 HST の 2・7）：FTM の通常レシート。
-- Run after 20261228090000_invoice_complete_known.sql. Running it twice is the same as once. Nothing is read, posted, renamed or sent by
-- this file and no switch is turned on: FTM's key is kept off (only its SHA-256 is stored, set by a person, deploy/).
--  * Two tables: the expense categories FTM and Funergy＋ share, and the receipts FTM sent (one row per evidence ID).
--  * ftm-expense saves a receipt in the store's Drive folder (FTM Receipts) and records it as invoice_files.source 'ftm'. The intake
--    reads it like an invoice (a receipt is a purchase when FTM sent it): the same checks, posting, name and QuickBooks ledger
--    (Moto 2026-12-08 の 7: レシートも追加で転送), so the functions below that took only 'drive' take 'ftm' too.
do $$ begin
 if to_regprocedure('public.invoice_auto_codes(boolean)') is null then
  raise exception '先に 20261228090000_invoice_complete_known.sql を流してください（この SQL はそのあとに流します）';
 end if;
end $$;

alter table public.invoice_files drop constraint if exists invoice_files_source_check;
alter table public.invoice_files add constraint invoice_files_source_check check (source in ('drive','app','backfill','ftm'));
alter table public.invoice_folders drop constraint if exists invoice_folders_role_check;
alter table public.invoice_folders add constraint invoice_folders_role_check
 check (role in ('year','month','unreconciled','reconciled','reconciled_root','reconciled_month','ftm_receipts'));

-- ---------------------------------------------------------------- FTM の通常レシート（UI案114 段階 2・Moto 2026-12-08 の 2・7）
-- The expense categories shared by FTM and Funergy＋ (Funergy＋ keeps them; FTM reads them through ftm-expense). kind decides food or
-- not for a receipt's lines no product decides; receipt: usable for a normal receipt (sent to QuickBooks); reimburse: usable for a
-- reimbursement or gas (段階 3). The first values can be changed.
create table if not exists public.invoice_expense_categories(
 id text primary key check (id ~ '^[a-z0-9_]{1,32}$'),
 name_ja text not null check (length(name_ja) between 1 and 40),
 name_en text not null check (length(name_en) between 1 and 40),
 kind text not null check (kind in ('food','supply','gas','other')),
 receipt boolean not null default true,
 reimburse boolean not null default true,
 active boolean not null default true,
 sort integer not null default 0,
 updated_at timestamptz not null default now(),
 updated_by text
);
insert into public.invoice_expense_categories(id, name_ja, name_en, kind, receipt, reimburse, sort) values
 ('food', '食材', 'Food', 'food', true, true, 10),
 ('supply', '備品・消耗品', 'Supplies', 'supply', true, true, 20),
 ('repair', '修繕・メンテナンス', 'Repairs', 'other', true, true, 30),
 ('gas', 'ガソリン代', 'Gas', 'gas', false, true, 40),
 ('other', 'その他', 'Other', 'other', true, true, 90)
on conflict (id) do nothing;

-- A receipt FTM sent: one row per evidence ID (FTM makes it and never uses it again). The original is saved in the store's Drive
-- folder (FTM Receipts) by ftm-expense and read by the intake like an invoice (invoice_files.source 'ftm'). body_hash: the same ID
-- with the same content is the same receipt (a retry); with other content it is refused. lease_*: one upload at a time.
create table if not exists public.invoice_ftm_receipts(
 evidence_id text primary key check (evidence_id ~ '^EV-[A-Za-z0-9_-]{4,60}$'),
 emp_id text not null check (length(emp_id) between 1 and 64),
 emp_name text,
 store_id text not null references public.invoice_stores(store_id),
 category_id text not null references public.invoice_expense_categories(id),
 purpose text check (purpose is null or length(purpose) <= 200),
 amount_cents bigint check (amount_cents is null or amount_cents between 0 and 100000000),
 file_name text,
 mime_type text not null check (mime_type in ('application/pdf','image/jpeg','image/png')),
 size_bytes bigint not null check (size_bytes between 1 and 10485760),
 sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
 body_hash text not null check (body_hash ~ '^[0-9a-f]{64}$'),
 state text not null default 'uploading' check (state in ('uploading','received')),
 lease_token uuid,
 lease_until timestamptz,
 attempts integer not null default 0,
 last_error text,
 file_id uuid unique references public.invoice_files(id),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
create index if not exists invoice_ftm_receipts_emp on public.invoice_ftm_receipts(emp_id, created_at desc);
-- Codex 2026-12-09 (#272): the original's Drive ID, made before the upload, and the folder it went to (invoice_ftm_receipt_pin). Added
-- here too for a database that has the table from before (production since 2026-12-09 07:34 HST).
alter table public.invoice_ftm_receipts add column if not exists drive_id text unique, add column if not exists drive_folder_id text;

do $$ declare t text; begin
 foreach t in array array['invoice_expense_categories','invoice_ftm_receipts'] loop
  execute format('alter table public.%I enable row level security', t);
  execute format('revoke all on public.%I from public, anon, authenticated', t);
  execute format('grant select, insert, update on public.%I to service_role', t);
 end loop;
end $$;

-- The key FTM's server presents (Authorization: Bearer …). Only its SHA-256 is kept here; off until a person sets it.
insert into public.invoice_settings(key, value) values ('ftm', jsonb_build_object('sha256', null, 'enabled', false))
on conflict (key) do nothing;

create or replace function public.invoice_ftm_key(p jsonb) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select jsonb_build_object('sha256', value->>'sha256', 'enabled', coalesce((value->>'enabled')::boolean, false)) from public.invoice_settings where key='ftm';
$$;

-- An employee as the employee master has them (null when not there). Read as a row (no column is assumed beyond id).
create or replace function public.invoice_ftm_employee(p_emp text) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare e jsonb; blocked boolean;
begin
 if coalesce(p_emp, '') = '' or to_regclass('public.employees') is null then return null; end if;
 execute 'select to_jsonb(x) from public.employees x where x.id::text = $1 limit 1' into e using p_emp;
 if e is null then return null; end if;
 -- Codex 2026-12-09 (#271): stopped as the employee master stops a person (emp_blocked_of, 20261023090000): the status in data first,
 -- 退職, or the OS account turned off (osDisabled). The same reading inline where that function is not there (it is in production).
 if to_regprocedure('public.emp_blocked_of(text,jsonb)') is not null then
  execute 'select public.emp_blocked_of($1, $2)' into blocked using e->>'status', e->'data';
 else
  blocked := coalesce(nullif(e->'data'->>'status', ''), e->>'status', '') = '退職' or coalesce(e->'data'->'osDisabled' = 'true'::jsonb, false);
 end if;
 return jsonb_build_object('emp_id', e->>'id', 'name', btrim(coalesce(e->>'name', '')), 'store', e->>'store', 'active', not coalesce(blocked, false));
end $$;

-- What FTM shows: the stores a receipt can be for, the categories and (with p.emp_id) whether that employee can send.
create or replace function public.invoice_ftm_config(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare e jsonb := public.invoice_ftm_employee(p->>'emp_id');
begin
 return jsonb_build_object(
  'employee', case when nullif(p->>'emp_id', '') is null then null when e is null then jsonb_build_object('ok', false)
   else jsonb_build_object('ok', (e->>'active')::boolean, 'name', e->>'name', 'store', e->>'store') end,
  'stores', (select coalesce(jsonb_agg(jsonb_build_object('store_id', s.store_id, 'label', s.label, 'ready', s.root_folder_id is not null) order by s.store_id), '[]')
   from public.invoice_stores s where s.active),
  'categories', (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name_ja', c.name_ja, 'name_en', c.name_en, 'kind', c.kind,
    'receipt', c.receipt, 'reimburse', c.reimburse) order by c.sort, c.id), '[]') from public.invoice_expense_categories c where c.active),
  'receipt', jsonb_build_object('max_bytes', 10485760, 'mime', jsonb_build_array('application/pdf', 'image/jpeg', 'image/png')));
end $$;

-- Starts (or resumes) saving one receipt. A new evidence ID is checked (store, category, employee) and recorded; the same ID with
-- the same content again is the same receipt: done already ('received'), or resumed when the earlier try stopped; with other content
-- it is refused (evidence_conflict). Answers the lease the upload must show and the store's FTM Receipts folder when known.
create or replace function public.invoice_ftm_receipt_begin(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare r public.invoice_ftm_receipts; s public.invoice_stores; c public.invoice_expense_categories; e jsonb; tok uuid := gen_random_uuid();
 v_folder text; v_amount bigint;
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
 select fo.id into v_folder from public.invoice_folders fo where fo.store_id=s.store_id and fo.role='ftm_receipts' and fo.parent_id=s.root_folder_id
 order by fo.created_at limit 1;
 return jsonb_build_object('state', 'uploading', 'lease', tok, 'store_id', s.store_id, 'root_folder_id', s.root_folder_id, 'folder_id', v_folder,
  'resumed', r.evidence_id is not null, 'drive_id', r.drive_id);
end $$;

-- The store's FTM Receipts folder, right in the store folder (found or made by ftm-expense). The intake's own checks then treat it as
-- one of the store's folders (a posted receipt is renamed and filed like an invoice).
create or replace function public.invoice_ftm_folder(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare s public.invoice_stores; v_folder text;
begin
 select * into s from public.invoice_stores where store_id=p->>'store_id' for update;
 if s.store_id is null or s.root_folder_id is null or s.root_folder_id is distinct from p->>'parent_id' or coalesce(p->>'folder_id', '') = '' then
  raise exception 'bad_value'; end if;
 -- Codex 2026-12-09 (#271): two receipts of a store sent at the same time may each find no folder and make one. The store's row is
 -- locked and the folder recorded for the store is the one every try uses (folder_id in the answer), never its own. A folder found or made
 -- again takes the place of the one remembered only when that is the one the caller found removed or moved (p.replaces, PR #271 review
 -- P3-3); a try that replaced it first is followed by the others.
 select fo.id into v_folder from public.invoice_folders fo where fo.store_id=s.store_id and fo.role='ftm_receipts' and fo.parent_id=s.root_folder_id
 order by fo.created_at limit 1;
 if v_folder is null then
  select fo.id into v_folder from public.invoice_folders fo where fo.store_id=s.store_id and fo.role='ftm_receipts' order by fo.created_at limit 1;
  if v_folder is not null and v_folder is distinct from nullif(p->>'replaces', '') then v_folder := null; end if;
  if v_folder is not null then
   update public.invoice_folders set id=p->>'folder_id', parent_id=s.root_folder_id, name=coalesce(nullif(p->>'name', ''), 'FTM Receipts'),
    created_by_worker=coalesce((p->>'created')::boolean, false), created_at=now()
   where store_id=s.store_id and role='ftm_receipts' and id=v_folder;
  else
   insert into public.invoice_folders(id, parent_id, name, store_id, role, created_by_worker)
   values(p->>'folder_id', s.root_folder_id, coalesce(nullif(p->>'name', ''), 'FTM Receipts'), s.store_id, 'ftm_receipts', coalesce((p->>'created')::boolean, false))
   on conflict do nothing;
  end if;
  v_folder := p->>'folder_id';
 elsif v_folder = nullif(p->>'replaces', '') and v_folder <> p->>'folder_id' then
  update public.invoice_folders set id=p->>'folder_id', parent_id=s.root_folder_id, name=coalesce(nullif(p->>'name', ''), 'FTM Receipts'),
   created_by_worker=coalesce((p->>'created')::boolean, false), created_at=now()
  where store_id=s.store_id and role='ftm_receipts' and id=v_folder;
  v_folder := p->>'folder_id';
 end if;
 return jsonb_build_object('ok', true, 'folder_id', v_folder);
end $$;

-- The original is in Drive: it is recorded for the intake (read on its next run like a file put in 00_Upload) with the same lease.
create or replace function public.invoice_ftm_receipt_done(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare r public.invoice_ftm_receipts; f public.invoice_files;
begin
 select * into r from public.invoice_ftm_receipts where evidence_id=p->>'evidence_id' for update;
 if r.evidence_id is null then raise exception 'not_found'; end if;
 if r.state = 'received' then
  return jsonb_build_object('state', 'received', 'existing', true, 'file_id', r.file_id,
   'drive_file_id', (select x.drive_file_id from public.invoice_files x where x.id=r.file_id));
 end if;
 if r.lease_token is distinct from nullif(p->>'lease', '')::uuid then raise exception 'busy'; end if;
 if coalesce(p->>'drive_file_id', '') = '' then raise exception 'bad_value'; end if;
 -- Only the original under the ID recorded for the receipt (Codex 2026-12-09 #272).
 if r.drive_id is not null and r.drive_id <> p->>'drive_file_id' then raise exception 'drive_file_conflict'; end if;
 select * into f from public.invoice_files where drive_file_id=p->>'drive_file_id' for update;
 if f.id is null then
  insert into public.invoice_files(drive_file_id, store_id, source, original_name, current_name, mime_type, size_bytes,
   drive_created_at, drive_modified_at, drive_md5, parent_ids, submitter)
  values(p->>'drive_file_id', r.store_id, 'ftm', coalesce(nullif(p->>'name', ''), r.evidence_id), coalesce(nullif(p->>'name', ''), r.evidence_id),
   coalesce(nullif(p->>'mime_type', ''), r.mime_type), coalesce((p->>'size')::bigint, r.size_bytes),
   coalesce((p->>'created_time')::timestamptz, now()), (p->>'modified_time')::timestamptz, p->>'md5',
   coalesce(array(select jsonb_array_elements_text(p->'parents')), '{}'), r.emp_name)
  returning * into f;
 elsif f.source <> 'ftm' or f.store_id <> r.store_id or exists(select 1 from public.invoice_ftm_receipts x where x.file_id=f.id and x.evidence_id<>r.evidence_id) then
  raise exception 'drive_file_conflict';
 end if;
 update public.invoice_ftm_receipts set state='received', file_id=f.id, lease_token=null, lease_until=null, last_error=null, updated_at=now()
 where evidence_id=r.evidence_id;
 perform public.invoice_event(null, f.id, 'ftm', 'ftm_received', jsonb_build_object('evidence_id', r.evidence_id, 'emp_id', r.emp_id, 'category', r.category_id));
 return jsonb_build_object('state', 'received', 'file_id', f.id, 'drive_file_id', f.drive_file_id);
end $$;

-- A try that could not save the original (Drive): kept for the next try of the same content, which may start at once.
create or replace function public.invoice_ftm_receipt_fail(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
begin
 update public.invoice_ftm_receipts set lease_token=null, lease_until=null, last_error=left(p->>'error', 200), updated_at=now()
 where evidence_id=p->>'evidence_id' and state='uploading' and lease_token is not distinct from nullif(p->>'lease', '')::uuid;
 return jsonb_build_object('ok', found);
end $$;

-- Codex 2026-12-09 (#272): the Drive ID of the receipt's original, made before it is uploaded and kept with the receipt (and the folder it
-- went to first). Every later try uploads under that ID or finds the file under it, wherever a person moved it: never a second original.
create or replace function public.invoice_ftm_receipt_pin(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare r public.invoice_ftm_receipts;
begin
 select * into r from public.invoice_ftm_receipts where evidence_id=p->>'evidence_id' for update;
 if r.evidence_id is null then raise exception 'not_found'; end if;
 if r.state <> 'uploading' or r.lease_token is distinct from nullif(p->>'lease', '')::uuid then raise exception 'busy'; end if;
 if coalesce(p->>'drive_id', '') !~ '^[A-Za-z0-9_-]{10,200}$' then raise exception 'bad_value'; end if;
 if r.drive_id is null then
  update public.invoice_ftm_receipts set drive_id=p->>'drive_id', drive_folder_id=nullif(p->>'folder_id', ''), updated_at=now() where evidence_id=r.evidence_id
  returning * into r;
 end if;
 return jsonb_build_object('drive_id', r.drive_id, 'folder_id', r.drive_folder_id);
end $$;

-- What the intake and the review screen know of an original FTM sent (null for any other original). kind: the category's food or not.
create or replace function public.invoice_ftm_meta(p jsonb) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select jsonb_build_object('evidence_id', r.evidence_id, 'emp_id', r.emp_id, 'emp_name', r.emp_name, 'store_id', r.store_id,
  'category_id', r.category_id, 'category', c.name_ja, 'category_en', c.name_en, 'category_kind', c.kind,
  'kind', case when c.kind = 'food' then 'food' else 'nonfood' end, 'purpose', r.purpose, 'amount_cents', r.amount_cents, 'received_at', r.created_at)
 from public.invoice_ftm_receipts r join public.invoice_expense_categories c on c.id=r.category_id
 where r.file_id = nullif(p->>'file_id', '')::uuid;
$$;

-- Where the receipts FTM sent stand (FTM shows it; Moto 2026-12-08 の 6: up to 送信済み, nothing about QuickBooks' receipt).
--  received: saved, not read yet / reading / exception (reasons: what holds it) / duplicate / rejected (set aside by a person) /
--  failed (the original cannot be read or is gone) / posted / qb_queued / qb_sent / qb_unknown (whether it went is being checked) /
--  qb_failed / not_found.
create or replace function public.invoice_ftm_status(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare ids text[]; v_id text; r public.invoice_ftm_receipts; f public.invoice_files; st text; rs jsonb; qs text; qn int; qat timestamptz; pat timestamptz;
 v_out jsonb := '[]'; v_to text := public.invoice_setting('qb')->>'to';
 v_known boolean := coalesce((public.invoice_setting('mode')->>'complete_known')::boolean, false);
begin
 if jsonb_typeof(p->'evidence_ids') is distinct from 'array' then raise exception 'bad_value'; end if;
 ids := array(select distinct x from jsonb_array_elements_text(p->'evidence_ids') x order by 1);
 if cardinality(ids) > 100 then raise exception 'bad_value'; end if;
 foreach v_id in array ids loop
  r := null; f := null; st := null; rs := null; qs := null; qn := null; qat := null; pat := null;
  select * into r from public.invoice_ftm_receipts where evidence_id=v_id;
  if r.evidence_id is null then st := 'not_found';
  -- Not recorded yet (a try stopped before or after its upload): nothing is saved for good until FTM sends the same request again.
  elsif r.file_id is null then st := 'saving';
  else
   select * into f from public.invoice_files where id=r.file_id;
   if f.drive_state <> 'ok' then st := 'failed'; rs := jsonb_build_array('original_' || f.drive_state);
   -- Codex 2026-12-09 (#272): a person moved the original (or its folder) out of the store's folders. It is never renamed, filed or
   -- sent from there (the store's folders only); it is held until a person puts it back, and FTM is told so.
   elsif (f.rename_state = 'error' and f.rename_error like 'outside_store_folders%') or (f.organize_status = 'error' and f.organize_error like 'outside_store_folders%') then
    st := 'held'; rs := jsonb_build_array('outside_store_folders');
   elsif f.intake_status in ('pending', 'processing') or (f.intake_status = 'error' and f.attempts < 6) then st := 'reading';
   elsif f.intake_status in ('error', 'unsupported') then st := 'failed'; rs := jsonb_build_array(coalesce(nullif(split_part(f.last_error, ':', 1), ''), 'error'));
   elsif f.intake_status = 'duplicate' then st := 'duplicate';
   elsif f.intake_status = 'posted' then
    select max(d.posted_at) into pat from public.invoice_docs d where d.file_id=f.id and d.sha256=f.current_sha256 and d.status='posted';
    select o.state, o.attempts, o.sent_at into qs, qn, qat from public.invoice_qb_outbox o
    where o.sha256=f.current_sha256 and o.to_address=v_to and o.state<>'cancelled' order by (o.state='sent') desc, o.updated_at desc, o.id limit 1;
    st := case when qs = 'sent' then 'qb_sent' when qs = 'unknown' then 'qb_unknown' when qs in ('pending', 'sending') then 'qb_queued'
     when qs = 'error' and qn < 5 then 'qb_queued' when qs = 'error' then 'qb_failed' else 'posted' end;
   else
    rs := (select coalesce(jsonb_agg(distinct x->>'code'), '[]') from public.invoice_docs d, jsonb_array_elements(d.reasons) x
     where d.file_id=f.id and d.sha256=f.current_sha256 and d.status='review' and not (x->>'code' = any(public.invoice_auto_codes(v_known))));
    st := case when exists(select 1 from public.invoice_docs d where d.file_id=f.id and d.sha256=f.current_sha256 and d.status='review') then 'exception'
     when exists(select 1 from public.invoice_docs d where d.file_id=f.id and d.sha256=f.current_sha256) then 'rejected' else 'reading' end;
    if st <> 'exception' then rs := null; end if;
   end if;
  end if;
  v_out := v_out || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('evidence_id', v_id, 'state', st, 'reasons', rs, 'posted_at', pat, 'sent_at', qat,
   'retry', case when st = 'saving' then true end)));
 end loop;
 return v_out;
end $$;

do $$ declare f text; begin
 foreach f in array array['invoice_ftm_key(jsonb)','invoice_ftm_employee(text)','invoice_ftm_config(jsonb)','invoice_ftm_receipt_begin(jsonb)',
   'invoice_ftm_folder(jsonb)','invoice_ftm_receipt_done(jsonb)','invoice_ftm_receipt_fail(jsonb)','invoice_ftm_receipt_pin(jsonb)','invoice_ftm_meta(jsonb)','invoice_ftm_status(jsonb)'] loop
  execute format('revoke all on function public.%s from public, anon, authenticated', f);
  execute format('grant execute on function public.%s to service_role', f);
 end loop;
end $$;

-- ---------------------------------------------------------------- replaced: 'ftm' with 'drive'; a receipt FTM sent posts like an invoice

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
  -- A receipt an employee sent through FTM is a purchase like an invoice (UI案114 段階 2); one put in Drive never is (receipt_route).
  if not (d.auto_eligible or known) or d.doc_type not in ('invoice','receipt') then raise exception 'not_eligible'; end if;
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

create or replace function public.invoice_auto_due(p jsonb) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select coalesce(jsonb_agg(jsonb_build_object('doc_id', x.id, 'version', x.version, 'file_id', x.file_id) order by x.created_at, x.doc_index), '[]') from (
  select d.id, d.version, d.file_id, d.created_at, d.doc_index
  from public.invoice_docs d
  cross join (select public.invoice_setting('mode') m, public.invoice_setting('rules')->>'closed_through' closed) s
  where s.m->>'intake' = 'true' and s.m->>'auto_post' = 'true' and s.m->>'complete_known' = 'true'
   and nullif(s.m->>'start_at', '')::timestamptz <= now()
   and (jsonb_typeof(p->'stores') is distinct from 'array' or d.store_id in (select jsonb_array_elements_text(case when jsonb_typeof(p->'stores')='array' then p->'stores' else '[]'::jsonb end)))
   and d.status='review' and d.doc_type in ('invoice','receipt') and d.posting_kind='purchase' and d.overrides = '{}'::jsonb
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

create or replace function public.invoice_rename_waiting_all() returns table(file_id uuid, doc_id uuid, target_key text)
language sql stable security invoker set search_path=public,pg_temp as $$
 select f.id, d.id, d.id::text || ':' || d.version || case when np.n > 1 then ':p' || coalesce(d0.part_no, 1) else '' end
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
  and f.rename_key is distinct from (d.id::text || ':' || d.version || case when np.n > 1 then ':p' || coalesce(d0.part_no, 1) else '' end)
  and not exists(select 1 from public.invoice_docs d2 where d2.file_id=f.id and d2.sha256=f.current_sha256 and d2.doc_index>0)
 union all
 -- Codex 2026-12-09 (#270): an original of several documents still named 要確認_… waits until its name as it was put in Drive is back
 -- (invoice_exc_name_waiting 'restore'). It has no document here, so invoice_rename_due (which needs one) never gives it a posted name.
 select f.id, null::uuid, 'orig:' || f.id::text
 from public.invoice_files f
 where f.source in ('drive','ftm') and f.intake_status='posted' and f.rename_key like 'exc:%'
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
  where f.id=p_file and f.source in ('drive','ftm') and f.intake_status='posted'
   and ((s.m->>'rename' = 'true' and d.posted_at >= nullif(s.m->>'rename_since', '')::timestamptz)
    -- An original named 要確認_… while it waited (mode.exc_name, Moto 2026-12-08) always gets its posted name before it goes on.
    or f.rename_key like 'exc:%')
   and f.rename_key is distinct from (d.id::text || ':' || d.version || case when np.n > 1 then ':p' || coalesce(d0.part_no, 1) else '' end)
   and not exists(select 1 from public.invoice_docs d2 where d2.file_id=f.id and d2.sha256=f.current_sha256 and d2.doc_index>0))
  -- Codex 2026-12-09 (#270): an original of several documents named 要確認_… (before 2026-12-09, or replaced by such content) has no
  -- posted name: it waits until its name as it was put in Drive is back (invoice_exc_name_waiting 'restore'), never goes on with that name.
  or exists(select 1 from public.invoice_files f where f.id=p_file and f.source in ('drive','ftm') and f.intake_status='posted' and f.rename_key like 'exc:%'
   and exists(select 1 from public.invoice_docs d2 where d2.file_id=f.id and d2.sha256=f.current_sha256 and d2.doc_index>0));
$$;

create or replace function public.invoice_qb_candidates(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare q jsonb := public.invoice_setting('qb');
begin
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

create or replace function public.invoice_qb_ready(p_file uuid) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare q jsonb := public.invoice_setting('qb'); f public.invoice_files; m record; v_doc uuid;
begin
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
  where f.source in ('drive','ftm') and ((f.intake_status in ('review','duplicate') and (s.m->>'exc_name' = 'true' or f.rename_key like 'exc:%'))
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
    else array_remove(array[case when recon_status='reconciled' then 'reconciled' else 'posted_manual' end,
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

create or replace function public.invoice_files_due(p jsonb) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select coalesce(jsonb_agg(to_jsonb(x)), '[]') from (
  select f.id, f.drive_file_id, f.store_id, f.original_name, f.mime_type, f.store_assigned_by is not null store_assigned, f.source from public.invoice_files f
  where f.drive_state='ok' and f.attempts < 6
   and (f.intake_status in ('pending','error') or (f.intake_status='processing' and f.lease_until < now()))
   and (f.next_attempt_at is null or f.next_attempt_at <= now()) and (f.lease_until is null or f.lease_until < now())
   and (jsonb_typeof(p->'stores') is distinct from 'array' or f.store_id in (select jsonb_array_elements_text(case when jsonb_typeof(p->'stores')='array' then p->'stores' else '[]'::jsonb end)))
  order by f.ingested_at limit coalesce((p->>'limit')::int, 3)) x;
$$;

create or replace function public.invoice_list(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid; r jsonb; total int; sum_cents bigint;
begin
 perform public.invoice_require(actor, array['ceo','gm','office','office_crew']);
 with q as (
  select d.id, d.store_id, d.doc_type, d.vendor_key, d.vendor_name, d.vendor_raw, d.invoice_no, d.invoice_date, d.delivery_date, d.total_cents,
   d.status, d.recon_status, d.reasons, d.needs_adjustment, d.posted_mode, d.version, f.drive_file_id, f.current_name, f.organize_status, f.drive_state,
   f.ingested_at, (select state from public.invoice_qb_outbox o where o.file_id=f.id and o.state<>'cancelled' order by created_at desc limit 1) qb_state,
   (select count(*) from public.invoice_docs x where x.merged_into=d.id) parts, d.part_no, f.source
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
