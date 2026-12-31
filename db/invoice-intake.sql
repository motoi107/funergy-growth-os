-- Invoice intake from per-store Google Drive folders.
-- All tables are service-role only. Browsers never read or write them directly;
-- the invoice-intake Edge Function authenticates people (Supabase Auth +
-- manager_auth) and the scheduled worker (a key held in invoice_settings).
-- Originals stay in Google Drive. Nothing here deletes a Drive file.

create table public.invoice_settings(
 key text primary key,
 value jsonb not null,
 updated_at timestamptz not null default now(),
 updated_by text
);

-- Store <-> Drive folder table. The store of an invoice is the store whose
-- 00_Upload folder received it; the printed address can only confirm it.
create table public.invoice_stores(
 store_id text primary key,
 label text not null check (label ~ '^[A-Za-z0-9-]{1,24}$'),
 root_folder_id text unique,
 upload_folder_id text unique,
 active boolean not null default false,
 auto_post boolean not null default false,
 aliases text[] not null default '{}',
 address_group text,
 reviewer text,
 updated_at timestamptz not null default now(),
 updated_by text
);

create table public.invoice_folders(
 id text primary key,
 parent_id text not null,
 name text not null,
 store_id text not null references public.invoice_stores(store_id),
 role text not null check (role in ('year','month','unreconciled','reconciled','reconciled_root','reconciled_month','ftm_receipts')),
 created_by_worker boolean not null default false,
 created_at timestamptz not null default now(),
 unique(parent_id, name)
);

create table public.invoice_files(
 id uuid primary key default gen_random_uuid(),
 drive_file_id text not null unique,
 store_id text not null references public.invoice_stores(store_id),
 source text not null default 'drive' check (source in ('drive','app','backfill','ftm')),
 original_name text not null,
 current_name text not null,
 mime_type text,
 size_bytes bigint,
 drive_created_at timestamptz,
 drive_modified_at timestamptz,
 drive_md5 text,
 parent_ids text[] not null default '{}',
 submitter text,                 -- only what Drive reports; never guessed
 submitter_note text,            -- added by a manager when the submitter is unknown
 current_sha256 text,
 intake_status text not null default 'pending'
  check (intake_status in ('pending','processing','review','posted','error','duplicate','unsupported','archived')),
 organize_status text not null default 'none' check (organize_status in ('none','pending','done','error','hold')),
 organize_target text check (organize_target in ('unreconciled','reconciled')),
 organized_folder_id text,
 organize_attempts integer not null default 0,
 organize_error text,
 organize_next_at timestamptz,
 drive_state text not null default 'ok' check (drive_state in ('ok','missing','trashed','permission_lost','moved_store')),
 store_assigned_by text,         -- set when a person assigned the store (the file may still sit in another store's folder)
 drive_checked_at timestamptz,
 lease_owner text,
 lease_until timestamptz,
 attempts integer not null default 0,
 last_error text,
 next_attempt_at timestamptz,
 ingested_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 -- Moto 2026-10-12: a posted original is renamed 日付_業者名_番号 where it is, and only then sent to QuickBooks.
 rename_state text not null default 'none' check (rename_state in ('none','done','error')),
 rename_key text,                -- the values the name was made from (a later correction asks again)
 rename_attempts integer not null default 0,
 rename_error text,
 rename_next_at timestamptz,
 renamed_at timestamptz
);
create index invoice_files_status on public.invoice_files(intake_status, next_attempt_at);

create table public.invoice_file_versions(
 file_id uuid not null references public.invoice_files(id),
 sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
 drive_md5 text,
 size_bytes bigint,
 seen_at timestamptz not null default now(),
 primary key(file_id, sha256)
);
create index invoice_file_versions_sha on public.invoice_file_versions(sha256);

-- One AI reading per content hash and prompt version: unchanged files are never read twice.
create table public.invoice_extractions(
 sha256 text not null,
 prompt_version text not null,
 model text,
 raw jsonb not null,
 created_at timestamptz not null default now(),
 primary key(sha256, prompt_version)
);

create table public.invoice_vendor_rules(
 vendor_key text primary key,
 display_name text not null,
 aliases text[] not null default '{}',
 food_kind text check (food_kind in ('food','nonfood')),
 auto_post boolean not null default false,
 verified_by text,
 verified_at timestamptz,
 updated_at timestamptz not null default now(),
 -- 業者の統合 (Moto 2026-10-15・UI案51): a vendor merged into another one; its names went to that vendor
 merged_into text references public.invoice_vendor_rules(vendor_key),
 merged_at timestamptz,
 merged_by text
);

create table public.invoice_docs(
 id uuid primary key default gen_random_uuid(),
 source_key text not null unique,
 file_id uuid not null references public.invoice_files(id),
 sha256 text not null,
 doc_index integer not null default 0,
 internal_no text not null unique,
 store_id text not null references public.invoice_stores(store_id),
 doc_type text not null check (doc_type in ('invoice','credit_memo','statement','receipt','other','unknown')),
 posting_kind text not null check (posting_kind in ('purchase','none')),
 vendor_key text, vendor_name text, vendor_raw text, vendor_code text,
 food_kind text,
 invoice_no text, invoice_no_norm text,
 invoice_date date, delivery_date date, due_date date, posting_date date, effective_date date,
 effective_basis text check (effective_basis in ('delivery','invoice')),
 currency text,
 subtotal_cents bigint, discount_cents bigint, tax_cents bigint, shipping_cents bigint, other_cents bigint, total_cents bigint,
 lines_sum_cents bigint,
 other_charges jsonb not null default '[]',
 ship_to_raw text,
 pages integer[] not null default '{}',
 pages_marked text[] not null default '{}',
 references_raw jsonb not null default '[]',
 content_sig text,
 status text not null default 'review' check (status in ('review','posted','rejected','superseded','duplicate','merged')),
 reasons jsonb not null default '[]',
 auto_eligible boolean not null default false,
 posted_at timestamptz, posted_by text, posted_mode text check (posted_mode in ('auto','manual')),
 duplicate_of uuid references public.invoice_docs(id),
 related_doc_id uuid references public.invoice_docs(id),
 relation text check (relation in ('credit_for','payment_for','correction_of','statement_covers')),
 recon_status text not null default 'unreconciled' check (recon_status in ('unreconciled','discrepancy','reconciled')),
 recon_by text, recon_at timestamptz, recon_note text, recon_diff jsonb,
 needs_adjustment boolean not null default false,
 ai jsonb,                         -- what the AI transcribed (never changed)
 overrides jsonb not null default '{}',   -- what people changed, with who/when/why
 version integer not null default 1,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 -- Several originals are one invoice (Moto 2026-10-14・UI案50 5): a page merged into another invoice points to it (status 'merged',
 -- its lines moved there) and part_no is its place; merge_base keeps the invoice as it was before, to take the merge back in review.
 merged_into uuid references public.invoice_docs(id),
 part_no integer,
 merge_base jsonb
);
-- A posted purchase can exist once per store, vendor, type and number, and once per content hash.
create unique index invoice_docs_posted_number on public.invoice_docs(store_id, vendor_key, doc_type, invoice_no_norm)
 where status='posted' and invoice_no_norm is not null;
create unique index invoice_docs_posted_sha on public.invoice_docs(sha256, doc_index) where status='posted' and posting_kind='purchase';
create index invoice_docs_lookup on public.invoice_docs(vendor_key, invoice_no_norm);
create index invoice_docs_date on public.invoice_docs(store_id, invoice_date);
-- The documents of a file's current content are looked up per file (rename, QuickBooks, filing): an index for that.
create index if not exists invoice_docs_file on public.invoice_docs(file_id, sha256);
create index if not exists invoice_docs_merged on public.invoice_docs(merged_into) where merged_into is not null;

create table public.invoice_lines(
 id uuid primary key default gen_random_uuid(),
 doc_id uuid not null references public.invoice_docs(id),
 line_no integer not null,
 page integer,
 item_code text,
 raw_name text not null,
 raw jsonb not null,                  -- the transcription exactly as returned
 qty numeric(18,6),
 purchase_unit text,
 spec text, spec_key text not null default '',
 unit_price numeric(18,6),
 line_discount_cents bigint,
 amount_cents bigint,
 weight text, weight_unit text, price_unit text,
 taxable boolean,
 map_id uuid,
 ingredient_code text,
 count_unit text, count_per_purchase numeric(18,6),
 base_unit text, base_per_purchase numeric(18,6),
 price_per_purchase numeric(18,6),
 price_per_count numeric(24,10),
 price_per_base numeric(24,10),
 prev_price jsonb,
 reasons jsonb not null default '[]',
 overrides jsonb not null default '{}',
 unique(doc_id, line_no)
);
create index invoice_lines_name on public.invoice_lines(ingredient_code);

-- Vendor product code / alias / spec / purchase unit -> existing product master code.
create table public.invoice_item_maps(
 id uuid primary key default gen_random_uuid(),
 vendor_key text not null,
 store_id text,
 vendor_item_code text,
 alias_key text,
 spec_key text not null default '',
 purchase_unit text not null default '',
 ingredient_code text not null,
 count_unit text,
 count_per_purchase numeric(18,6) check (count_per_purchase is null or count_per_purchase > 0),
 base_unit text check (base_unit is null or base_unit in ('g','ml','ea')),
 base_per_purchase numeric(18,6) check (base_per_purchase is null or base_per_purchase > 0),
 verified boolean not null default false,
 verified_by text, verified_at timestamptz,
 auto_post boolean not null default false,
 source text not null default 'manual' check (source in ('manual','master_seed','review')),
 note text,
 version integer not null default 1,
 updated_at timestamptz not null default now(),
 -- a link taken back (紐づけを戻した, 2026-10-18): kept as a record, not used by the intake or for prices
 retired_at timestamptz,
 retired_by text,
 check (vendor_item_code is not null or alias_key is not null),
 check (not auto_post or verified)
);
create unique index invoice_item_maps_key on public.invoice_item_maps(vendor_key, coalesce(store_id,''), coalesce(vendor_item_code,''), coalesce(alias_key,''), spec_key, purchase_unit);

create table public.invoice_price_history(
 id bigint generated always as identity primary key,
 store_id text not null,
 vendor_key text not null,
 ingredient_code text not null,
 spec_key text not null default '',
 purchase_unit text not null default '',
 doc_id uuid not null references public.invoice_docs(id),
 line_id uuid not null references public.invoice_lines(id),
 effective_date date not null,
 effective_basis text not null,
 invoice_date date,
 invoice_no_norm text,
 price_per_purchase numeric(18,6) not null,
 price_per_count numeric(24,10),
 count_unit text,
 price_per_base numeric(24,10),
 base_unit text,
 conversion jsonb not null default '{}',
 status text not null default 'active' check (status in ('active','voided')),
 created_by text not null,
 reason text,
 voided_by text, voided_at timestamptz, void_reason text,
 created_at timestamptz not null default now()
);
create unique index invoice_price_history_line on public.invoice_price_history(line_id) where status='active';
create index invoice_price_history_key on public.invoice_price_history(store_id, vendor_key, ingredient_code, spec_key, purchase_unit, effective_date);

create table public.invoice_events(
 id bigint generated always as identity primary key,
 doc_id uuid references public.invoice_docs(id),
 file_id uuid references public.invoice_files(id),
 actor text not null,
 kind text not null,
 data jsonb not null default '{}',
 created_at timestamptz not null default now()
);
create index invoice_events_doc on public.invoice_events(doc_id, id);

-- QuickBooks forwarding ledger: one row per original content and destination.
create table public.invoice_qb_outbox(
 id uuid primary key default gen_random_uuid(),
 file_id uuid not null references public.invoice_files(id),
 sha256 text not null,
 to_address text not null,
 route text not null,
 state text not null default 'pending' check (state in ('pending','sending','sent','error','unknown','cancelled')),
 attempt_key text not null unique,
 attempts integer not null default 0,
 reserved_by text, reserved_at timestamptz,
 sent_at timestamptz,
 message_id text,
 result jsonb,
 last_error text,
 next_at timestamptz,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
create unique index invoice_qb_outbox_once on public.invoice_qb_outbox(sha256, to_address) where state<>'cancelled';

create table public.invoice_leases(name text primary key, owner text not null, until timestamptz not null);

create table public.invoice_runs(
 id bigint generated always as identity primary key,
 kind text not null,
 store_id text,
 started_at timestamptz not null,
 finished_at timestamptz not null default now(),
 ok boolean not null,
 stats jsonb not null default '{}',
 error text
);
create index invoice_runs_kind on public.invoice_runs(kind, store_id, finished_at desc);

create table public.invoice_app_mirror(
 doc_id uuid primary key references public.invoice_docs(id),
 app_inv_id text not null unique,
 store_id text not null,
 state text not null check (state in ('mirrored','tombstoned','held','error')),
 hash text,
 error text,
 updated_at timestamptz not null default now()
);

do $$ declare t text; begin
 foreach t in array array['invoice_settings','invoice_stores','invoice_folders','invoice_files','invoice_file_versions','invoice_extractions',
  'invoice_vendor_rules','invoice_docs','invoice_lines','invoice_item_maps','invoice_price_history','invoice_events','invoice_qb_outbox',
  'invoice_leases','invoice_runs','invoice_app_mirror'] loop
  execute format('alter table public.%I enable row level security', t);
  execute format('revoke all on public.%I from public, anon, authenticated', t);
  execute format('grant select, insert, update on public.%I to service_role', t);
 end loop;
end $$;
-- Nothing is ever deleted by the worker or the API; corrections are new rows or state changes.

insert into public.invoice_settings(key, value) values
 ('worker', jsonb_build_object('key', replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-',''), 'enabled', false)),
 ('mode', jsonb_build_object('intake', false, 'auto_post', false, 'organize', false, 'mirror', false, 'start_at', null, 'pilot_stores', '[]'::jsonb)),
 ('rules', jsonb_build_object('price_jump_pct', 15, 'total_tolerance_cents', 0, 'line_tolerance_cents', 0,
   'currency_when_absent', null, 'discount_allocation', null, 'closed_through', null, 'max_file_mb', 20, 'batch', 5)),
 ('qb', jsonb_build_object('to', 'funergy+expenses@assist.intuit.com', 'since', '2026-09-29', 'route', null, 'enabled', false)),
 -- The existing forwarding (run outside this system) reads and records through this key when qb.route = 'external'.
 ('qb_external', jsonb_build_object('key', replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-',''), 'enabled', false))
on conflict (key) do nothing;

-- ---------------------------------------------------------------- helpers
create function public.invoice_actor_role(p_actor uuid) returns text
language sql stable security invoker set search_path=public,pg_temp as $$
 select role from public.manager_auth where user_id=p_actor and role in ('ceo','gm','office','office_crew');
$$;

create function public.invoice_require(p_actor uuid, p_roles text[]) returns text
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare r text;
begin
 if p_actor is null then raise exception 'actor_required'; end if;
 r := public.invoice_actor_role(p_actor);
 if r is null or not (r = any(p_roles)) then raise exception 'forbidden'; end if;
 return r;
end $$;

create function public.invoice_setting(p_key text) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select coalesce((select value from public.invoice_settings where key=p_key), '{}'::jsonb);
$$;
-- QuickBooks へ全件（20270111090000）: the switch and what hangs on it (used below).
create function public.invoice_qb_all_on() returns boolean
language sql stable security invoker set search_path=public,pg_temp as $$
 select coalesce(public.invoice_setting('qb_all')->>'enabled', '') = 'true' and coalesce(public.invoice_setting('qb')->>'route', '') = 'invoice-intake';
$$;
create function public.invoice_qb_max_tries() returns integer
language sql stable security invoker set search_path=public,pg_temp as $$
 select case when public.invoice_qb_all_on() then 60 else 5 end;
$$;
create function public.invoice_qb_all_resumable() returns text[]
language sql immutable security invoker set search_path=public,pg_temp as $$
 select array['multi_file','merge_changed','duplicate','rejected','superseded','not_voucher','qb_all_rollback'];
$$;

create function public.invoice_event(p_doc uuid, p_file uuid, p_actor text, p_kind text, p_data jsonb) returns void
language sql security invoker set search_path=public,pg_temp as $$
 insert into public.invoice_events(doc_id, file_id, actor, kind, data) values(p_doc, p_file, coalesce(p_actor,'system'), p_kind, coalesce(p_data,'{}'));
$$;

-- ---------------------------------------------------------------- worker steps
create function public.invoice_lease(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare o text;
begin
 if coalesce((p->>'release')::boolean,false) then
  update public.invoice_leases set until=now() - interval '1 second' where name=p->>'name' and owner=p->>'owner';
  return jsonb_build_object('ok', true);
 end if;
 insert into public.invoice_leases(name, owner, until)
 values(p->>'name', p->>'owner', now() + make_interval(secs => coalesce((p->>'seconds')::int, 300)))
 on conflict(name) do update set owner=excluded.owner, until=excluded.until
  where public.invoice_leases.until < now() or public.invoice_leases.owner = excluded.owner
 returning owner into o;
 return jsonb_build_object('ok', o is not null);
end $$;

-- A file listed in a store's 00_Upload folder. Renames and moves never cause a new reading.
create function public.invoice_file_seen(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare s public.invoice_stores; f public.invoice_files; act text; start_at timestamptz;
begin
 -- A store's 00_Upload, or (Moto 2026-10-08) the store folder itself: staff also put invoices right in it.
 select * into s from public.invoice_stores where active and (upload_folder_id=p->>'folder_id' or root_folder_id=p->>'folder_id')
 order by (upload_folder_id is not distinct from p->>'folder_id') desc limit 1;
 if s.store_id is null then raise exception 'folder_not_configured'; end if;
 select * into f from public.invoice_files where drive_file_id=p->>'drive_file_id' for update;
 if f.id is null then
  -- The store folder also keeps older invoices: from it, only files put there at or after the start are taken in.
  if s.upload_folder_id is distinct from p->>'folder_id' then
   start_at := nullif(public.invoice_setting('mode')->>'start_at', '')::timestamptz;
   if start_at is null or nullif(p->>'created_time', '') is null or (p->>'created_time')::timestamptz < start_at then
    return jsonb_build_object('file_id', null, 'action', 'before_start', 'status', null);
   end if;
  end if;
  insert into public.invoice_files(drive_file_id, store_id, source, original_name, current_name, mime_type, size_bytes,
   drive_created_at, drive_modified_at, drive_md5, parent_ids, submitter)
  values(p->>'drive_file_id', s.store_id, coalesce(p->>'source','drive'), p->>'name', p->>'name', p->>'mime_type', (p->>'size')::bigint,
   (p->>'created_time')::timestamptz, (p->>'modified_time')::timestamptz, p->>'md5',
   coalesce(array(select jsonb_array_elements_text(p->'parents')), '{}'), nullif(p->>'submitter',''))
  returning * into f;
  perform public.invoice_event(null, f.id, 'worker', 'file_seen', jsonb_build_object('name', f.original_name, 'store', s.store_id));
  return jsonb_build_object('file_id', f.id, 'action', 'new', 'status', f.intake_status);
 end if;
 if f.store_id <> s.store_id and f.store_assigned_by is null then
  -- Moved into another store's folder: never reassign. Flag it for a person.
  update public.invoice_files set drive_state='moved_store', updated_at=now() where id=f.id;
  perform public.invoice_event(null, f.id, 'worker', 'moved_between_stores', jsonb_build_object('from', f.store_id, 'to', s.store_id));
  return jsonb_build_object('file_id', f.id, 'action', 'store_conflict', 'status', f.intake_status);
 end if;
 act := case when f.drive_md5 is distinct from (p->>'md5') then 'content_changed'
             when f.current_name is distinct from (p->>'name') then 'renamed' else 'same' end;
 update public.invoice_files set current_name=coalesce(p->>'name', current_name), drive_modified_at=(p->>'modified_time')::timestamptz,
  drive_md5=coalesce(p->>'md5', drive_md5), size_bytes=coalesce((p->>'size')::bigint, size_bytes),
  parent_ids=coalesce(array(select jsonb_array_elements_text(p->'parents')), parent_ids),
  drive_state=case when drive_state in ('missing','trashed','permission_lost') then 'ok' else drive_state end,
  intake_status=case when act='content_changed' and intake_status not in ('processing') then 'pending' else intake_status end,
  updated_at=now()
 where id=f.id;
 if act<>'same' then perform public.invoice_event(null, f.id, 'worker', 'file_'||act, jsonb_build_object('name', p->>'name')); end if;
 return jsonb_build_object('file_id', f.id, 'action', act, 'status', f.intake_status, 'sha256', f.current_sha256);
end $$;

-- Claims a file for processing. Several workers can run; only one holds a file.
create function public.invoice_file_claim(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare f public.invoice_files;
begin
 update public.invoice_files set lease_owner=p->>'owner', lease_until=now()+interval '10 minutes', intake_status='processing',
  attempts=attempts+1, updated_at=now()
 where id=(p->>'file_id')::uuid and intake_status in ('pending','error','processing')
  and (lease_until is null or lease_until < now() or lease_owner=p->>'owner')
  and (next_attempt_at is null or next_attempt_at <= now())
 returning * into f;
 return jsonb_build_object('ok', f.id is not null, 'attempts', f.attempts);
end $$;

create function public.invoice_file_fail(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare f public.invoice_files; st text := coalesce(p->>'status','error');
begin
 if st not in ('error','unsupported') then raise exception 'bad_status'; end if;
 update public.invoice_files set intake_status=st, last_error=left(p->>'error',300), lease_owner=null, lease_until=null,
  next_attempt_at=case when st='error' then now() + make_interval(mins => least(240, 5 * power(2, least(attempts,6))::int)) end, updated_at=now()
 where id=(p->>'file_id')::uuid and lease_owner=p->>'owner' returning * into f;
 if f.id is null then return jsonb_build_object('ok', false); end if;
 perform public.invoice_event(null, f.id, 'worker', 'file_'||st, jsonb_build_object('error', left(p->>'error',300)));
 return jsonb_build_object('ok', true);
end $$;

create function public.invoice_file_version(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare n int; others jsonb;
begin
 insert into public.invoice_file_versions(file_id, sha256, drive_md5, size_bytes)
 values((p->>'file_id')::uuid, p->>'sha256', p->>'md5', (p->>'size')::bigint) on conflict do nothing;
 get diagnostics n = row_count;
 update public.invoice_files set current_sha256=p->>'sha256', updated_at=now() where id=(p->>'file_id')::uuid;
 select coalesce(jsonb_agg(distinct v.file_id), '[]') into others from public.invoice_file_versions v
  where v.sha256=p->>'sha256' and v.file_id<>(p->>'file_id')::uuid;
 return jsonb_build_object('new_version', n>0, 'same_bytes_files', others);
end $$;

create function public.invoice_extraction(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare r jsonb;
begin
 if p ? 'raw' then
  insert into public.invoice_extractions(sha256, prompt_version, model, raw) values(p->>'sha256', p->>'prompt_version', p->>'model', p->'raw')
  on conflict do nothing;
 end if;
 select raw into r from public.invoice_extractions where sha256=p->>'sha256' and prompt_version=p->>'prompt_version';
 return r;   -- first stored reading wins; a retry never replaces it
end $$;

-- Documents already stored that a new one must be compared with.
create function public.invoice_dup_scope(p jsonb) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',d.id,'file_id',d.file_id,'status',d.status,'store_id',d.store_id,'vendor_key',d.vendor_key,
  'invoice_no_norm',d.invoice_no_norm,'invoice_date',d.invoice_date,'total_cents',d.total_cents,'content_sig',d.content_sig,'sha256',d.sha256,'duplicate_of',d.duplicate_of,
  'packing', d.reasons @> '[{"code":"packing_list"}]'::jsonb)), '[]')
 from public.invoice_docs d
 where d.status in ('review','posted','duplicate')
  and (d.sha256=p->>'sha256'
   or (d.vendor_key=p->>'vendor_key' and d.invoice_no_norm=p->>'invoice_no_norm')
   or (d.vendor_key=p->>'vendor_key' and d.store_id=p->>'store_id' and d.invoice_date=(p->>'invoice_date')::date and d.total_cents=(p->>'total_cents')::bigint));
$$;

-- Nearest earlier verified price for the same store, vendor, product, spec and unit.
create function public.invoice_price_ref(p jsonb) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select to_jsonb(x) from (
  select h.price_per_purchase::text price_per_purchase, h.price_per_base::text price_per_base, h.base_unit, h.effective_date, h.doc_id, h.invoice_no_norm
  from public.invoice_price_history h
  where h.status='active' and h.store_id=p->>'store_id' and h.vendor_key=p->>'vendor_key' and h.ingredient_code=p->>'ingredient_code'
   and h.spec_key=coalesce(p->>'spec_key','') and h.purchase_unit=coalesce(p->>'purchase_unit','')
   and h.effective_date < (p->>'before')::date
  order by h.effective_date desc, h.invoice_date desc nulls last, lpad(h.invoice_no_norm, 40, '0') desc nulls last, h.id desc limit 1) x;
$$;

create function public.invoice_stage(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare d public.invoice_docs; h jsonb := p->'header'; l jsonb; i int := 0; dup uuid; st text; prior text;
 rs jsonb := coalesce(p->'reasons','[]'); auto boolean := coalesce((p->>'auto_eligible')::boolean,false);
begin
 select * into d from public.invoice_docs where source_key=p->>'source_key';
 if d.id is not null then return jsonb_build_object('doc_id', d.id, 'existed', true, 'version', d.version, 'status', d.status); end if;
 -- The same Drive file read before with other content (overwritten in Drive): the new version always waits for a person,
 -- who supersedes the earlier version, marks this one as a duplicate, or confirms that both stand.
 select string_agg(o.id::text, ',' order by o.created_at, o.doc_index) into prior from public.invoice_docs o
 -- A page merged into an invoice counts too (its lines are in that invoice, UI案50 5).
 where o.file_id=(p->>'file_id')::uuid and o.sha256 is distinct from p->>'sha256' and o.status in ('posted','review','merged');
 if prior is not null then
  rs := rs || jsonb_build_array(jsonb_build_object('code', 'original_replaced', 'detail', prior)); auto := false;
 end if;
 dup := nullif(p->>'duplicate_of','')::uuid;
 st := case when dup is not null then 'duplicate' else 'review' end;
 insert into public.invoice_docs(source_key, file_id, sha256, doc_index, internal_no, store_id, doc_type, posting_kind,
  vendor_key, vendor_name, vendor_raw, vendor_code, food_kind, invoice_no, invoice_no_norm,
  invoice_date, delivery_date, due_date, posting_date, effective_date, effective_basis, currency,
  subtotal_cents, discount_cents, tax_cents, shipping_cents, other_cents, total_cents, lines_sum_cents, other_charges,
  ship_to_raw, pages, pages_marked, references_raw, content_sig, status, reasons, auto_eligible, duplicate_of, ai)
 values(p->>'source_key', (p->>'file_id')::uuid, p->>'sha256', coalesce((p->>'doc_index')::int,0),
  upper(substr(md5(p->>'source_key'),1,10)), p->>'store_id', h->>'doc_type', h->>'posting_kind',
  h->>'vendor_key', h->>'vendor_name', h->>'vendor_raw', h->>'vendor_code', h->>'food_kind', h->>'invoice_no', h->>'invoice_no_norm',
  (h->>'invoice_date')::date, (h->>'delivery_date')::date, (h->>'due_date')::date, (h->>'posting_date')::date, (h->>'effective_date')::date,
  h->>'effective_basis', h->>'currency',
  (h->>'subtotal_cents')::bigint, (h->>'discount_cents')::bigint, (h->>'tax_cents')::bigint, (h->>'shipping_cents')::bigint,
  (h->>'other_cents')::bigint, (h->>'total_cents')::bigint, (h->>'lines_sum_cents')::bigint, coalesce(h->'other_charges','[]'),
  h->>'ship_to_raw', coalesce(array(select (jsonb_array_elements_text(h->'pages'))::int), '{}'),
  coalesce(array(select jsonb_array_elements_text(h->'pages_marked')), '{}'), coalesce(h->'references','[]'),
  p->>'content_sig', st, rs, auto, dup, p->'ai')
 returning * into d;
 for l in select * from jsonb_array_elements(coalesce(p->'lines','[]')) loop
  i := i + 1;
  insert into public.invoice_lines(doc_id, line_no, page, item_code, raw_name, raw, qty, purchase_unit, spec, spec_key, unit_price,
   line_discount_cents, amount_cents, weight, weight_unit, price_unit, taxable, map_id, ingredient_code, count_unit, count_per_purchase,
   base_unit, base_per_purchase, price_per_purchase, price_per_count, price_per_base, prev_price, reasons)
  values(d.id, coalesce((l->>'line_no')::int, i), (l->>'page')::int, l->>'item_code', coalesce(l->>'raw_name',''), coalesce(l->'raw','{}'),
   (l->>'qty')::numeric, l->>'purchase_unit', l->>'spec', coalesce(l->>'spec_key',''), (l->>'unit_price')::numeric,
   (l->>'line_discount_cents')::bigint, (l->>'amount_cents')::bigint, l->>'weight', l->>'weight_unit', l->>'price_unit', (l->>'taxable')::boolean,
   (l->>'map_id')::uuid, l->>'ingredient_code', l->>'count_unit', (l->>'count_per_purchase')::numeric, l->>'base_unit', (l->>'base_per_purchase')::numeric,
   (l->>'price_per_purchase')::numeric, (l->>'price_per_count')::numeric, (l->>'price_per_base')::numeric, l->'prev_price', coalesce(l->'reasons','[]'));
 end loop;
 perform public.invoice_event(d.id, d.file_id, 'worker', 'staged', jsonb_build_object('reasons', d.reasons, 'auto', d.auto_eligible));
 return jsonb_build_object('doc_id', d.id, 'existed', false, 'version', d.version, 'status', d.status);
end $$;

-- Sets the file's intake status from its documents once staging is complete.
create function public.invoice_file_settle(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare f uuid := (p->>'file_id')::uuid; st text;
begin
 select case
   when bool_or(status='review') then 'review'
   when bool_and(status='duplicate') then 'duplicate'
   when bool_and(status in ('posted','duplicate','rejected','superseded')) and bool_or(status='posted') then 'posted'
   else 'review' end into st
 -- A page merged into another invoice (Moto 2026-10-14・UI案50 5) counts as that invoice does.
 from (select case when d.status='merged' then coalesce((select m.status from public.invoice_docs m where m.id=d.merged_into), 'review') else d.status end status
       from public.invoice_docs d where d.file_id=f and d.sha256=(select current_sha256 from public.invoice_files where id=f)) x;
 if p ? 'status' then st := p->>'status'; end if;
 update public.invoice_files set intake_status=coalesce(st,'review'), lease_owner=null, lease_until=null, last_error=null, next_attempt_at=null, updated_at=now()
 where id=f and (lease_owner=p->>'owner' or (p->>'owner' is null and intake_status not in ('pending','processing')));
 return jsonb_build_object('status', st);
end $$;

-- Price history row for one line, only from a verified mapping and clean values.
-- Credit memos, statements and receipts never set prices.
create function public.invoice_price_insert(p_doc uuid, p_line uuid, p_who text, p_reason text) returns boolean
language plpgsql security invoker set search_path=public,pg_temp as $$
declare d public.invoice_docs; l public.invoice_lines; im public.invoice_item_maps;
begin
 select * into d from public.invoice_docs where id=p_doc;
 select * into l from public.invoice_lines where id=p_line and doc_id=p_doc;
 if d.doc_type<>'invoice' or l.id is null or l.ingredient_code is null or l.price_per_purchase is null or d.effective_date is null then return false; end if;
 -- A link taken back (紐づけを戻した, 2026-10-18) is never a source of prices.
 select * into im from public.invoice_item_maps where id=l.map_id and verified and retired_at is null and vendor_key=d.vendor_key and (store_id is null or store_id=d.store_id);
 if im.id is null or im.ingredient_code<>l.ingredient_code then return false; end if;
 if l.reasons ?| array['catch_weight','line_math','zero_price','negative_line','line_value_missing','line_qty_price_missing','line_amount_missing','unit_mismatch','unit_unverified','spec_changed','map_ambiguous','unmapped'] then return false; end if;
 insert into public.invoice_price_history(store_id, vendor_key, ingredient_code, spec_key, purchase_unit, doc_id, line_id, effective_date,
  effective_basis, invoice_date, invoice_no_norm, price_per_purchase, price_per_count, count_unit, price_per_base, base_unit, conversion, created_by, reason)
 values(d.store_id, d.vendor_key, l.ingredient_code, coalesce(nullif(im.spec_key,''), l.spec_key, ''), coalesce(nullif(im.purchase_unit,''), l.purchase_unit, ''),
  d.id, l.id, d.effective_date, d.effective_basis, d.invoice_date, d.invoice_no_norm, l.price_per_purchase, l.price_per_count, im.count_unit,
  l.price_per_base, im.base_unit, jsonb_build_object('map_id', im.id, 'count_per_purchase', im.count_per_purchase, 'base_per_purchase', im.base_per_purchase,
   'count_unit', im.count_unit, 'base_unit', im.base_unit), p_who, p_reason);
 return true;
end $$;

-- Posts one document as a whole: purchase and price history in one transaction, or nothing.
create function public.invoice_post(p jsonb) returns jsonb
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

-- A person's correction. The AI value stays in ai/raw; overrides keep old and new values with who and why.
create function public.invoice_edit(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare d public.invoice_docs; actor uuid := nullif(p->>'actor','')::uuid; e jsonb; f text; v jsonb; ov jsonb; lid uuid;
 lrow public.invoice_lines; closed text; touched_price boolean := false; affects boolean := false; chg jsonb := '[]';
 money_fields text[] := array['invoice_date','delivery_date','total_cents','subtotal_cents','tax_cents','shipping_cents','discount_cents','other_cents',
  'vendor_key','invoice_no','doc_type','effective_date','currency'];
 -- Values a mismatch is computed from: when one of these (or a line) changes, an earlier acknowledgement no longer covers it.
 amount_fields text[] := array['total_cents','subtotal_cents','tax_cents','shipping_cents','discount_cents','other_cents','currency','doc_type'];
 amounts boolean := false;
 -- Accounting checks the vendor, the invoice number, the amount and the store (Moto 2026-10-07). Products and unit prices
 -- are kept for reference only: they never stop posting (info), and a line that cannot be matched is not price history.
 must_fix text[] := array['duplicate_certain','total_missing','date_missing','date_unreadable','date_disagree','vendor_unknown',
  'currency','doc_type_unknown','receipt_route','statement','unreadable','ai_failed','ai_truncated'];
 may_ack text[] := array['total_mismatch','line_amount_missing','line_value_missing'];
 ack text[] := coalesce(array(select jsonb_array_elements_text(p->'ack')), '{}'); blocking text;
 learned text; akey text;
begin
 -- 事務Crew (office_crew) does the invoice work like accounting (Moto 2026-10-09: 事務Crew completes it on their own).
 perform public.invoice_require(actor, array['ceo','gm','office','office_crew']);
 if length(coalesce(p->>'reason','')) = 0 then raise exception 'reason_required'; end if;
 select * into d from public.invoice_docs where id=(p->>'doc_id')::uuid for update;
 if d.id is null then raise exception 'not_found'; end if;
 if d.version <> (p->>'version')::int then raise exception 'conflict'; end if;
 if d.status not in ('review','posted') then raise exception 'invalid_state'; end if;
 closed := public.invoice_setting('rules')->>'closed_through';
 ov := d.overrides;
 for f, v in select * from jsonb_each(coalesce(p->'header','{}')) loop
  if not (f = any(array['vendor_key','vendor_name','invoice_no','invoice_no_norm','invoice_date','delivery_date','due_date','doc_type','posting_kind',
     'currency','subtotal_cents','discount_cents','tax_cents','shipping_cents','other_cents','total_cents','food_kind','effective_date','effective_basis','posting_date'])) then
   raise exception 'field_not_editable'; end if;
  if f = any(money_fields) then affects := true; end if;
  if f = any(amount_fields) then amounts := true; end if;
  ov := ov || jsonb_build_object(f, jsonb_build_object('old', to_jsonb(d)->f, 'new', v, 'by', actor, 'at', now(), 'reason', p->>'reason'));
  chg := chg || jsonb_build_array(jsonb_build_object('field', f, 'old', to_jsonb(d)->f, 'new', v));
 end loop;
 touched_price := exists(select 1 from jsonb_array_elements(coalesce(p->'lines','[]')) ln where jsonb_typeof(ln->'set')='object' and ln->'set' <> '{}'::jsonb);
 -- A posted document stays posted only if the corrected values would pass posting. This applies to every correction of a
 -- posted document (a currency change alone must not slip through). A mismatch needs the person's acknowledgement again
 -- whenever an amount, the currency, the document type or a line changes; only a correction that touches none of these
 -- keeps a mismatch that was acknowledged when it was posted.
 if d.status='posted' then
  select r->>'code' into blocking from jsonb_array_elements(coalesce(p->'reasons', d.reasons)) r where r->>'code' = any(must_fix) limit 1;
  if blocking is not null then raise exception 'blocked:%', blocking; end if;
  select r->>'code' into blocking from jsonb_array_elements(coalesce(p->'reasons', d.reasons)) r
  where r->>'code' = any(may_ack) and not (r->>'code' = any(ack)) and (amounts or touched_price or not (d.reasons @> jsonb_build_array(r))) limit 1;
  if blocking is not null then raise exception 'blocked:%', blocking; end if;
 end if;
 if d.status='posted' and (affects or touched_price) and closed is not null
    and (to_char(d.invoice_date,'YYYY-MM') <= closed or coalesce((p->'header'->>'invoice_date'),'9999') <= closed||'-31') then
  if not coalesce((p->>'adjustment_ack')::boolean,false) then raise exception 'closed_month'; end if;
 end if;
 update public.invoice_docs x set
  vendor_key=coalesce(p->'header'->>'vendor_key', x.vendor_key), vendor_name=coalesce(p->'header'->>'vendor_name', x.vendor_name),
  invoice_no=coalesce(p->'header'->>'invoice_no', x.invoice_no), invoice_no_norm=coalesce(p->'header'->>'invoice_no_norm', x.invoice_no_norm),
  invoice_date=coalesce((p->'header'->>'invoice_date')::date, x.invoice_date), delivery_date=case when p->'header' ? 'delivery_date' then (p->'header'->>'delivery_date')::date else x.delivery_date end,
  due_date=case when p->'header' ? 'due_date' then (p->'header'->>'due_date')::date else x.due_date end, doc_type=coalesce(p->'header'->>'doc_type', x.doc_type),
  posting_kind=coalesce(p->'header'->>'posting_kind', x.posting_kind), currency=coalesce(p->'header'->>'currency', x.currency),
  subtotal_cents=coalesce((p->'header'->>'subtotal_cents')::bigint, x.subtotal_cents), discount_cents=coalesce((p->'header'->>'discount_cents')::bigint, x.discount_cents),
  tax_cents=coalesce((p->'header'->>'tax_cents')::bigint, x.tax_cents), shipping_cents=coalesce((p->'header'->>'shipping_cents')::bigint, x.shipping_cents),
  other_cents=coalesce((p->'header'->>'other_cents')::bigint, x.other_cents), total_cents=coalesce((p->'header'->>'total_cents')::bigint, x.total_cents),
  food_kind=coalesce(p->'header'->>'food_kind', x.food_kind), effective_date=coalesce((p->'header'->>'effective_date')::date, x.effective_date),
  effective_basis=coalesce(p->'header'->>'effective_basis', x.effective_basis), posting_date=coalesce((p->'header'->>'posting_date')::date, x.posting_date),
  overrides=ov,
  reasons=coalesce(p->'reasons', x.reasons), auto_eligible=false, content_sig=coalesce(p->>'content_sig', x.content_sig),
  lines_sum_cents=coalesce((p->>'lines_sum_cents')::bigint, x.lines_sum_cents),
  recon_status=case when x.status='posted' and affects and x.recon_status<>'unreconciled' then 'unreconciled' else x.recon_status end,
  needs_adjustment=x.needs_adjustment or (x.status='posted' and (affects or touched_price) and closed is not null
   and (to_char(x.invoice_date,'YYYY-MM') <= closed or coalesce(p->'header'->>'invoice_date','9999') <= closed||'-31')),
  version=x.version+1, updated_at=now()
 where x.id=d.id;
 for e in select * from jsonb_array_elements(coalesce(p->'lines','[]')) loop
  lid := (e->>'line_id')::uuid;
  select * into lrow from public.invoice_lines where id=lid and doc_id=d.id for update;
  if lrow.id is null then raise exception 'line_not_found'; end if;
  ov := lrow.overrides;
  for f, v in select * from jsonb_each(coalesce(e->'set','{}')) loop
   if not (f = any(array['qty','unit_price','amount_cents','line_discount_cents','purchase_unit','spec_key','map_id','ingredient_code','count_unit',
      'count_per_purchase','base_unit','base_per_purchase','price_per_purchase','price_per_count','price_per_base','taxable','prev_price'])) then
    raise exception 'field_not_editable'; end if;
   ov := ov || jsonb_build_object(f, jsonb_build_object('old', to_jsonb(lrow)->f, 'new', v, 'by', actor, 'at', now(), 'reason', p->>'reason'));
   chg := chg || jsonb_build_array(jsonb_build_object('line', lrow.line_no, 'field', f, 'old', to_jsonb(lrow)->f, 'new', v));
   touched_price := true;
  end loop;
  update public.invoice_lines x set
   qty=coalesce((e->'set'->>'qty')::numeric, x.qty), unit_price=coalesce((e->'set'->>'unit_price')::numeric, x.unit_price),
   amount_cents=coalesce((e->'set'->>'amount_cents')::bigint, x.amount_cents), line_discount_cents=coalesce((e->'set'->>'line_discount_cents')::bigint, x.line_discount_cents),
   purchase_unit=coalesce(e->'set'->>'purchase_unit', x.purchase_unit), spec_key=coalesce(e->'set'->>'spec_key', x.spec_key),
   map_id=coalesce((e->'set'->>'map_id')::uuid, x.map_id), ingredient_code=coalesce(e->'set'->>'ingredient_code', x.ingredient_code),
   count_unit=coalesce(e->'set'->>'count_unit', x.count_unit), count_per_purchase=coalesce((e->'set'->>'count_per_purchase')::numeric, x.count_per_purchase),
   base_unit=coalesce(e->'set'->>'base_unit', x.base_unit), base_per_purchase=coalesce((e->'set'->>'base_per_purchase')::numeric, x.base_per_purchase),
   price_per_purchase=coalesce((e->'set'->>'price_per_purchase')::numeric, x.price_per_purchase),
   price_per_count=coalesce((e->'set'->>'price_per_count')::numeric, x.price_per_count), price_per_base=coalesce((e->'set'->>'price_per_base')::numeric, x.price_per_base),
   taxable=coalesce((e->'set'->>'taxable')::boolean, x.taxable), prev_price=coalesce(e->'set'->'prev_price', x.prev_price),
   reasons=coalesce(e->'reasons', x.reasons), overrides=ov
  where x.id=lid;
 end loop;
 if d.status='posted' and (affects or touched_price) then
  -- Earlier price rows are voided (kept, with who and why) and rebuilt from the corrected values.
  update public.invoice_price_history set status='voided', voided_by=actor::text, voided_at=now(), void_reason=p->>'reason'
  where doc_id=d.id and status='active';
  perform public.invoice_price_insert(d.id, l2.id, actor::text, p->>'reason') from public.invoice_lines l2 where l2.doc_id=d.id;
  -- A reconciled original whose key values changed is reconciled again and goes back to 未照合.
  update public.invoice_docs set recon_status='unreconciled' where id=d.id and recon_status<>'unreconciled';
  update public.invoice_files set organize_target='unreconciled', organize_status='pending', organize_attempts=0, organize_next_at=null
  where (id=d.file_id or id in (select x.file_id from public.invoice_docs x where x.merged_into=d.id)) and organize_target='reconciled';
  update public.invoice_app_mirror set state='held', error='edited_after_post', updated_at=now() where doc_id=d.id and state='mirrored';
 end if;
 -- Every earlier value is kept in the event log, so repeated corrections never lose history.
 perform public.invoice_event(d.id, d.file_id, actor::text, 'edited', jsonb_build_object('changes', chg, 'reason', p->>'reason'));
 -- A person picked the vendor for a printed name that matched no vendor: teach that name, in this transaction, on the
 -- latest vendor row. Only the name is appended (the vendor's switches and other names stay as they are now), and only
 -- when no vendor has the name yet (same normalisation as invoice/dedupe.mjs aliasKey), so a name never becomes ambiguous.
 akey := nullif(btrim(regexp_replace(lower(normalize(coalesce(d.vendor_raw,''), NFKC)), '\s+', ' ', 'g')), '');
 if coalesce((p->>'learn_alias')::boolean,false) and d.vendor_key is null and akey is not null
    and coalesce(p->'header'->>'vendor_key','') <> '' then
  perform pg_advisory_xact_lock(hashtext('invoice_vendor_rules'));
  if not exists(select 1 from public.invoice_vendor_rules v, unnest(array[v.display_name] || v.aliases) a(name)
                where nullif(btrim(regexp_replace(lower(normalize(a.name, NFKC)), '\s+', ' ', 'g')), '') = akey) then
   update public.invoice_vendor_rules set aliases=aliases || d.vendor_raw, updated_at=now() where vendor_key=p->'header'->>'vendor_key';
   if found then
    learned := d.vendor_raw;
    perform public.invoice_event(d.id, d.file_id, actor::text, 'vendor_alias_learned', jsonb_build_object('vendor_key', p->'header'->>'vendor_key', 'alias', learned));
   end if;
  end if;
 end if;
 return jsonb_build_object('ok', true, 'version', d.version + 1) || case when learned is not null then jsonb_build_object('alias_learned', learned) else '{}'::jsonb end;
end $$;

create function public.invoice_mark(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare d public.invoice_docs; actor uuid := nullif(p->>'actor','')::uuid; a text := p->>'action';
begin
 -- 事務Crew (office_crew) does the invoice work like accounting (Moto 2026-10-09: 事務Crew completes it on their own).
 perform public.invoice_require(actor, array['ceo','gm','office','office_crew']);
 if length(coalesce(p->>'reason','')) = 0 then raise exception 'reason_required'; end if;
 select * into d from public.invoice_docs where id=(p->>'doc_id')::uuid for update;
 if d.id is null then raise exception 'not_found'; end if;
 if d.version <> (p->>'version')::int then raise exception 'conflict'; end if;
 if d.status = 'posted' then raise exception 'posted_use_correction'; end if;
 -- A page merged into an invoice, or an invoice made of several originals, changes through the merge (take it back first).
 if d.status = 'merged' then raise exception 'invalid_state'; end if;
 if exists(select 1 from public.invoice_docs c where c.merged_into=d.id) then raise exception 'has_parts'; end if;
 if a = 'duplicate' then
  if nullif(p->>'duplicate_of','') is null then raise exception 'duplicate_of_required'; end if;
  update public.invoice_docs set status='duplicate', duplicate_of=(p->>'duplicate_of')::uuid, version=version+1, updated_at=now() where id=d.id;
 elsif a = 'reject' then
  update public.invoice_docs set status='rejected', version=version+1, updated_at=now() where id=d.id;
 elsif a = 'reopen' then
  update public.invoice_docs set status='review', version=version+1, updated_at=now() where id=d.id;
 else raise exception 'bad_action'; end if;
 perform public.invoice_event(d.id, d.file_id, actor::text, 'marked_'||a, jsonb_build_object('reason', p->>'reason', 'duplicate_of', p->>'duplicate_of'));
 perform public.invoice_file_settle(jsonb_build_object('file_id', d.file_id));
 return jsonb_build_object('ok', true, 'version', d.version + 1);
end $$;

create function public.invoice_relate(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare d public.invoice_docs; actor uuid := nullif(p->>'actor','')::uuid;
begin
 -- 事務Crew (office_crew) does the invoice work like accounting (Moto 2026-10-09: 事務Crew completes it on their own).
 perform public.invoice_require(actor, array['ceo','gm','office','office_crew']);
 select * into d from public.invoice_docs where id=(p->>'doc_id')::uuid for update;
 if d.id is null or not exists(select 1 from public.invoice_docs where id=(p->>'related_doc_id')::uuid) then raise exception 'not_found'; end if;
 if d.version <> (p->>'version')::int then raise exception 'conflict'; end if;
 if (p->>'relation') not in ('credit_for','payment_for','correction_of','statement_covers') then raise exception 'bad_relation'; end if;
 update public.invoice_docs set related_doc_id=(p->>'related_doc_id')::uuid, relation=p->>'relation', version=version+1, updated_at=now() where id=d.id;
 perform public.invoice_event(d.id, d.file_id, actor::text, 'related', jsonb_build_object('to', p->>'related_doc_id', 'relation', p->>'relation'));
 return jsonb_build_object('ok', true, 'version', d.version + 1);
end $$;

-- Accounting reconciliation. Independent of posting; payment, bank and QuickBooks booking are separate.
create function public.invoice_reconcile(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare d public.invoice_docs; actor uuid := nullif(p->>'actor','')::uuid; r text := p->>'result'; nq int := 0; nb int := 0; ns int := 0; nx int := 0; nm int := 0;
 q jsonb := public.invoice_setting('qb'); rd jsonb; k text; v_parts jsonb;
begin
 perform public.invoice_require(actor, array['ceo','gm','office','office_crew']);
 if r not in ('reconciled','discrepancy','unreconciled') then raise exception 'bad_result'; end if;
 select * into d from public.invoice_docs where id=(p->>'doc_id')::uuid for update;
 if d.id is null then raise exception 'not_found'; end if;
 if d.version <> (p->>'version')::int then raise exception 'conflict'; end if;
 if d.status not in ('posted') and not (d.posting_kind='none' and d.status='review') then raise exception 'invalid_state'; end if;
 if r = 'discrepancy' and length(coalesce(p->>'note','')) = 0 then raise exception 'note_required'; end if;
 update public.invoice_docs set recon_status=r, recon_by=actor::text, recon_at=now(), recon_note=nullif(p->>'note',''), recon_diff=p->'diff',
  version=version+1, updated_at=now() where id=d.id;
 if r = 'reconciled' then
  -- Every original of the invoice (the pages merged into it too, UI案50 5) goes with it.
  update public.invoice_files set organize_target='reconciled', organize_status='pending', organize_attempts=0, organize_error=null, organize_next_at=null
  where id=d.file_id or id in (select x.file_id from public.invoice_docs x where x.merged_into=d.id);
  -- reconciled again: a send asked to stop when it was taken back goes on (a row set aside is queued again by invoice_qb_enqueue)
  update public.invoice_qb_outbox set stop_requested_at=null, updated_at=now()
  where (file_id=d.file_id or file_id in (select x.file_id from public.invoice_docs x where x.merged_into=d.id)) and stop_requested_at is not null;
 else
  update public.invoice_files set organize_target='unreconciled', organize_status='pending', organize_attempts=0, organize_error=null, organize_next_at=null
  where (id=d.file_id or id in (select x.file_id from public.invoice_docs x where x.merged_into=d.id)) and organize_target='reconciled';
 end if;
 perform public.invoice_event(d.id, d.file_id, actor::text, 'reconcile_'||r, jsonb_build_object('note', p->>'note', 'diff', p->'diff'));
 -- 照合取消 only (a reconciliation taken back): an invoice never reconciled keeps the send its posting asked for (Moto 2026-10-12).
 if r <> 'reconciled' and d.recon_status = 'reconciled' and coalesce((p->>'stop_qb')::boolean, false) then
  with c as (update public.invoice_qb_outbox set state='cancelled', last_error='recon_cancelled', next_at=null, updated_at=now()
             where (file_id=d.file_id or file_id in (select x.file_id from public.invoice_docs x where x.merged_into=d.id)) and state in ('pending','error')
             returning id)
  select count(*) into nq from c;
  -- #217 の Codex（7134071689）の P3: the old route (external) sends a row it reserved without asking here first, so the mark cannot
  -- stop it: it is still marked (a failure it reports is set aside, not waited again) but counted apart (qb_stop_external), and
  -- qb_stop_requested counts only the rows that do stop if they have not gone (this system's sends, and unknown outcomes a person settles).
  with c as (update public.invoice_qb_outbox set stop_requested_at=now(), updated_at=now()
             where (file_id=d.file_id or file_id in (select x.file_id from public.invoice_docs x where x.merged_into=d.id)) and state in ('sending','unknown')
             returning id, route, state)
  select count(*) filter (where not (route='external' and state='sending')), count(*) filter (where route='external' and state='sending') into ns, nx from c;
  -- nothing for this invoice in the ledger yet (its name was still being made, or it was queued and is now ready): a row taken back
  -- keeps the key out (invoice_qb_candidates) until it is reconciled again; a row of the key already there (sent, too) is left.
  if coalesce(q->>'to', '') <> '' and d.merged_into is null then
   rd := public.invoice_qb_ready(d.file_id);
   if rd ? 'sha256' then k := rd->>'sha256'; v_parts := rd->'parts';
   elsif rd->>'why' = 'rename_waiting' then
    select x.composite, x.parts into k, v_parts from public.invoice_qb_merges_of(array[d.file_id]) x where x.head_file=d.file_id;
    if k is null then select f.current_sha256 into k from public.invoice_files f where f.id=d.file_id; end if;
   end if;
   if k is not null and rd->>'doc_id' = d.id::text then
    insert into public.invoice_qb_outbox(file_id, sha256, to_address, route, state, attempt_key, parts, last_error)
    values(d.file_id, k, q->>'to', q->>'route', 'cancelled', 'qb-' || k || '-' || md5(q->>'to'), v_parts, 'recon_cancelled')
    on conflict do nothing;
    get diagnostics nm = row_count;
   end if;
  end if;
  if nq + ns + nx + nm > 0 then perform public.invoice_event(d.id, d.file_id, actor::text, 'qb_cancelled', jsonb_build_object('rows', nq, 'stop_requested', ns, 'external_sending', nx, 'kept_out', nm, 'why', 'recon_cancelled')); end if;
 end if;
 select count(*) into nb from public.invoice_qb_outbox
 where (file_id=d.file_id or file_id in (select x.file_id from public.invoice_docs x where x.merged_into=d.id)) and state in ('sending','unknown');
 -- file_ids: every original of the invoice in page order (the answer renames them for the new version, as a posting does:
 -- the name is made for the document's id and version, so a reconciliation asks for it again; the name itself does not change).
 return jsonb_build_object('ok', true, 'version', d.version + 1, 'file_id', d.file_id, 'qb_stopped', nq, 'qb_busy', nb, 'qb_stop_requested', ns, 'qb_stop_external', nx, 'qb_kept_out', nm,
  'file_ids', (select jsonb_agg(q.fid order by q.o) from (select d.file_id fid, coalesce(d.part_no, 0) o
   union all select x.file_id, x.part_no from public.invoice_docs x where x.merged_into=d.id) q));
end $$;

-- Result of a rename/move in Drive. Failure keeps the reconciliation and is retried.
create function public.invoice_organize_result(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare f public.invoice_files;
begin
 select * into f from public.invoice_files where id=(p->>'file_id')::uuid for update;
 if f.id is null then raise exception 'not_found'; end if;
 if coalesce((p->>'ok')::boolean,false) then
  update public.invoice_files set organize_status=case when organize_target=(p->>'target') then 'done' else organize_status end,
   organized_folder_id=p->>'folder_id', current_name=coalesce(p->>'name', current_name),
   parent_ids=array[p->>'folder_id'], organize_error=null, organize_next_at=null, updated_at=now()
  where id=f.id;
 else
  update public.invoice_files set organize_status='error', organize_attempts=organize_attempts+1, organize_error=left(p->>'error',300),
   organize_next_at=now() + make_interval(mins => least(720, 10 * power(2, least(organize_attempts,6))::int)), updated_at=now()
  where id=f.id;
 end if;
 perform public.invoice_event(null, f.id, 'worker', case when coalesce((p->>'ok')::boolean,false) then 'organized' else 'organize_failed' end,
  jsonb_build_object('target', p->>'target', 'name', p->>'name', 'error', left(p->>'error',300)));
 return jsonb_build_object('ok', true);
end $$;

-- Compare one Drive listing page without taking row locks or rewriting unchanged files.
-- File discovery, recovery and conflicts still go through invoice_file_seen individually.
create function public.invoice_scan_unchanged(p jsonb) returns jsonb
language sql stable security invoker set search_path = public, pg_temp as $$
  with store as (
    select store_id from public.invoice_stores
    where active and (upload_folder_id = p->>'folder_id' or root_folder_id = p->>'folder_id')
    order by (upload_folder_id is not distinct from p->>'folder_id') desc limit 1
  )
  select coalesce(jsonb_agg(x.ord - 1), '[]'::jsonb)
  from jsonb_array_elements(p->'files') with ordinality as x(item, ord)
  join public.invoice_files f on f.drive_file_id = x.item->>'drive_file_id'
  join store s on s.store_id = f.store_id
  where f.drive_state = 'ok'
    and f.current_name = x.item->>'name'
    and f.drive_md5 is not distinct from (x.item->>'md5')
    and f.drive_modified_at is not distinct from (x.item->>'modified_time')::timestamptz
    and (x.item->>'size' is null or f.size_bytes = (x.item->>'size')::bigint)
    and to_jsonb(f.parent_ids) = x.item->'parents'
$$;

revoke all on function public.invoice_scan_unchanged(jsonb) from public, anon, authenticated;
grant execute on function public.invoice_scan_unchanged(jsonb) to service_role;

create function public.invoice_drive_status(p jsonb) returns jsonb
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  f public.invoice_files;
  s text := p->>'drive_state';
begin
  if s is null or s not in ('ok','missing','trashed','permission_lost') then
    raise exception 'bad_state';
  end if;
  if p ? 'parents' and jsonb_typeof(p->'parents') not in ('null','array') then
    raise exception 'bad_parents';
  end if;
  select * into f from public.invoice_files where id=(p->>'file_id')::uuid for update;
  if f.id is null then raise exception 'not_found'; end if;
  update public.invoice_files set drive_state=s, drive_checked_at=now(),
    current_name=coalesce(p->>'name', current_name),
    parent_ids=case when jsonb_typeof(p->'parents')='array'
      then array(select jsonb_array_elements_text(p->'parents')) else parent_ids end,
    updated_at=now()
  where id=f.id;
  if s <> f.drive_state then perform public.invoice_event(null, f.id, 'worker', 'drive_'||s, '{}'); end if;
  return jsonb_build_object('ok', true, 'changed', s <> f.drive_state);
end $$;

-- ---------------------------------------------------------------- QuickBooks forwarding ledger
create function public.invoice_qb_enqueue(p jsonb) returns jsonb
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

create function public.invoice_qb_reserve(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare o public.invoice_qb_outbox;
begin
 update public.invoice_qb_outbox set state='sending', attempts=attempts+1, reserved_by=p->>'owner', reserved_at=now(), updated_at=now()
 where id=(select id from public.invoice_qb_outbox where state in ('pending','error') and (next_at is null or next_at<=now())
            and attempts < public.invoice_qb_max_tries() and route='invoice-intake' order by created_at limit 1 for update skip locked)
 returning * into o;
 return case when o.id is null then null else to_jsonb(o) end;
end $$;

-- A send whose outcome is unknown stays "unknown" until the sender's records are checked; it is never resent blindly. A send asked to
-- stop because its reconciliation was taken back (stop_requested_at, B-3) is set aside instead of waiting again; one that went is sent.
create function public.invoice_qb_result(p jsonb) returns jsonb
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

-- (replaced, B-3) a reserved row let go without a try (as before); one asked to stop because its reconciliation was taken back is set
-- aside (cancelled 'recon_cancelled') instead of waiting again.

-- ---------------------------------------------------------------- reading
create function public.invoice_list(p jsonb) returns jsonb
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

create function public.invoice_get(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid; d public.invoice_docs;
begin
 perform public.invoice_require(actor, array['ceo','gm','office','office_crew']);
 select * into d from public.invoice_docs where id=(p->>'doc_id')::uuid;
 if d.id is null then raise exception 'not_found'; end if;
 return jsonb_build_object('doc', to_jsonb(d),
  'file', (select to_jsonb(f) - 'lease_owner' - 'lease_until' from public.invoice_files f where f.id=d.file_id),
  'lines', (select coalesce(jsonb_agg(to_jsonb(l) order by l.line_no),'[]') from public.invoice_lines l where l.doc_id=d.id),
  'events', (select coalesce(jsonb_agg(to_jsonb(e) order by e.id),'[]') from public.invoice_events e where e.doc_id=d.id or (e.file_id=d.file_id and e.doc_id is null)),
  'related', (select coalesce(jsonb_agg(jsonb_build_object('id',x.id,'doc_type',x.doc_type,'invoice_no',x.invoice_no,'relation',x.relation,'status',x.status)),'[]')
              from public.invoice_docs x where x.related_doc_id=d.id or x.id=d.related_doc_id or x.duplicate_of=d.id or x.id=d.duplicate_of),
  'qb', (select coalesce(jsonb_agg(to_jsonb(o) - 'reserved_by'),'[]') from public.invoice_qb_outbox o where o.file_id=d.file_id),
  -- Several originals are one invoice (UI案50 5): its other pages, and for a page the invoice it was merged into.
  'parts', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'part_no', x.part_no, 'version', x.version, 'file_id', x.file_id,
     'drive_file_id', f.drive_file_id, 'current_name', f.current_name, 'ingested_at', f.ingested_at, 'pages_marked', x.pages_marked,
     'invoice_no', x.invoice_no, 'total_cents', x.total_cents, 'tax_cents', x.tax_cents, 'shipping_cents', x.shipping_cents, 'lines_sum_cents', x.lines_sum_cents,
     'qb_state', (select o.state from public.invoice_qb_outbox o where o.file_id=f.id and o.state<>'cancelled' order by o.created_at desc limit 1)) order by x.part_no), '[]')
    from public.invoice_docs x join public.invoice_files f on f.id=x.file_id where x.merged_into=d.id),
  'main', (select jsonb_build_object('id', m.id, 'invoice_no', m.invoice_no, 'vendor_name', m.vendor_name, 'status', m.status, 'part_no', m.part_no)
    from public.invoice_docs m where m.id=d.merged_into),
  -- How many documents the original holds (one original with several documents is not merged).
  'file_docs', (select count(distinct x.doc_index) from public.invoice_docs x where x.file_id=d.file_id and x.sha256=d.sha256),
  -- The AI's transcription of this document, shown beside the values in use (never changed).
  'ai_doc', (select e.raw->'documents'->d.doc_index from public.invoice_extractions e
             where e.sha256=d.sha256 and e.prompt_version=d.ai->>'prompt_version' limit 1));
end $$;

-- Latest verified price per store/vendor/product/spec/unit. Order: delivery date (or invoice
-- date when no delivery date), then invoice date, then invoice number, then posting order.
-- Upload time is never used.
create function public.invoice_latest_prices(p jsonb) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select coalesce(jsonb_agg(to_jsonb(x)), '[]') from (
  select distinct on (h.store_id, h.vendor_key, h.ingredient_code, h.spec_key, h.purchase_unit)
   h.store_id, h.vendor_key, h.ingredient_code, h.spec_key, h.purchase_unit, h.price_per_purchase::text price_per_purchase,
   h.price_per_count::text price_per_count, h.count_unit, h.price_per_base::text price_per_base, h.base_unit, h.effective_date, h.effective_basis,
   h.doc_id, h.line_id, h.invoice_no_norm, h.invoice_date
  from public.invoice_price_history h
  where h.status='active' and (jsonb_typeof(p->'stores') is distinct from 'array' or h.store_id in (select jsonb_array_elements_text(case when jsonb_typeof(p->'stores')='array' then p->'stores' else '[]'::jsonb end)))
   and (jsonb_typeof(p->'codes') is distinct from 'array' or h.ingredient_code in (select jsonb_array_elements_text(case when jsonb_typeof(p->'codes')='array' then p->'codes' else '[]'::jsonb end)))
  order by h.store_id, h.vendor_key, h.ingredient_code, h.spec_key, h.purchase_unit,
   h.effective_date desc, h.invoice_date desc nulls last, lpad(h.invoice_no_norm, 40, '0') desc nulls last, h.id desc) x;
$$;

create function public.invoice_health(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid;
begin
 if actor is not null then perform public.invoice_require(actor, array['ceo','gm','office','office_crew']); end if;
 return jsonb_build_object(
  'last_ok', (select max(finished_at) from public.invoice_runs where kind='intake' and ok),
  'last_run', (select to_jsonb(r) from public.invoice_runs r where kind='intake' order by id desc limit 1),
  'stores', (select coalesce(jsonb_agg(jsonb_build_object('store_id', s.store_id, 'label', s.label, 'active', s.active, 'auto_post', s.auto_post,
     'root_folder_id', s.root_folder_id, 'upload_folder_id', s.upload_folder_id, 'aliases', s.aliases, 'reviewer', s.reviewer,
     'last_ok', (select max(finished_at) from public.invoice_runs r where r.kind='scan' and r.store_id=s.store_id and r.ok),
     'last_error', (select error from public.invoice_runs r where r.kind='scan' and r.store_id=s.store_id order by id desc limit 1),
     'today', (select count(*) from public.invoice_files f where f.store_id=s.store_id
               and (f.ingested_at at time zone 'Pacific/Honolulu')::date = (now() at time zone 'Pacific/Honolulu')::date),
     'review', (select count(*) from public.invoice_docs d where d.store_id=s.store_id and d.status='review'),
     'errors', (select count(*) from public.invoice_files f where f.store_id=s.store_id
                and (f.intake_status in ('error','unsupported') or f.organize_status='error' or f.rename_state='error')))), '[]')
     from public.invoice_stores s),
  'pending', (select count(*) from public.invoice_files where intake_status='pending'),
  'processing', (select count(*) from public.invoice_files where intake_status='processing'),
  'stuck', (select count(*) from public.invoice_files where intake_status='processing' and lease_until < now()),
  'review', (select count(*) from public.invoice_docs where status='review'),
  'errors', (select count(*) from public.invoice_files where intake_status='error'),
  'unsupported', (select count(*) from public.invoice_files where intake_status='unsupported'),
  'organize_errors', (select count(*) from public.invoice_files where organize_status='error'),
  -- Moto 2026-10-12: posted originals are renamed before they go to QuickBooks.
  'rename_errors', (select count(*) from public.invoice_files where rename_state='error'),
  'rename_waiting', (select count(*) from public.invoice_rename_waiting_all()),
  'drive_problems', (select count(*) from public.invoice_files where drive_state<>'ok'),
  'qb', (select coalesce(jsonb_object_agg(state, n), '{}') from (select state, count(*) n from public.invoice_qb_outbox group by state) q),
  'drive', public.invoice_setting('drive_conn'),
  'mode', public.invoice_setting('mode'),
  'rules', public.invoice_setting('rules'),
  'qb_settings', public.invoice_setting('qb'),
  'qb_external_enabled', coalesce((public.invoice_setting('qb_external')->>'enabled')::boolean, false),
  'oldest_pending', (select min(ingested_at) from public.invoice_files where intake_status in ('pending','processing','error')));
end $$;

create function public.invoice_run_log(p jsonb) returns void
language sql security invoker set search_path=public,pg_temp as $$
 insert into public.invoice_runs(kind, store_id, started_at, ok, stats, error)
 values(p->>'kind', p->>'store_id', coalesce((p->>'started_at')::timestamptz, now()), coalesce((p->>'ok')::boolean,false), coalesce(p->'stats','{}'), left(p->>'error',300));
$$;

-- ---------------------------------------------------------------- settings (people)
create function public.invoice_settings_save(p jsonb) returns jsonb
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

create function public.invoice_store_save(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid; s jsonb := p->'store'; cur public.invoice_stores;
 k text; known text[] := array['store_id','label','root_folder_id','upload_folder_id','active','auto_post','aliases','address_group','reviewer','expect_updated_at'];
begin
 perform public.invoice_require(actor, array['ceo','gm']);
 if coalesce(s->>'store_id','') !~ '^[A-Za-z0-9_-]{1,24}$' then raise exception 'bad_value'; end if;
 for k in select jsonb_object_keys(s) loop if not (k = any(known)) then raise exception 'bad_value'; end if; end loop;
 select * into cur from public.invoice_stores where store_id=s->>'store_id' for update;
 -- A screen sends the time it read the store; if someone saved it since, nothing is overwritten.
 if s ? 'expect_updated_at' and (cur.store_id is null or cur.updated_at is distinct from (s->>'expect_updated_at')::timestamptz) then raise exception 'conflict'; end if;
 if cur.store_id is null then
  insert into public.invoice_stores(store_id, label, root_folder_id, upload_folder_id, active, auto_post, aliases, address_group, reviewer, updated_by)
  values(s->>'store_id', s->>'label', s->>'root_folder_id', s->>'upload_folder_id', coalesce((s->>'active')::boolean,false),
   coalesce((s->>'auto_post')::boolean,false), coalesce(array(select jsonb_array_elements_text(s->'aliases')),'{}'), s->>'address_group', s->>'reviewer', actor::text);
 else
  -- Only the keys that were sent change (a switch on its own leaves the folders, names and reviewer as they are now).
  update public.invoice_stores x set
   label=case when s ? 'label' then s->>'label' else x.label end,
   root_folder_id=case when s ? 'root_folder_id' then s->>'root_folder_id' else x.root_folder_id end,
   upload_folder_id=case when s ? 'upload_folder_id' then s->>'upload_folder_id' else x.upload_folder_id end,
   active=case when s ? 'active' then coalesce((s->>'active')::boolean,false) else x.active end,
   auto_post=case when s ? 'auto_post' then coalesce((s->>'auto_post')::boolean,false) else x.auto_post end,
   aliases=case when s ? 'aliases' then coalesce(array(select jsonb_array_elements_text(s->'aliases')),'{}') else x.aliases end,
   address_group=case when s ? 'address_group' then s->>'address_group' else x.address_group end,
   reviewer=case when s ? 'reviewer' then s->>'reviewer' else x.reviewer end,
   updated_at=now(), updated_by=actor::text
  where x.store_id=cur.store_id;
 end if;
 perform public.invoice_event(null, null, actor::text, 'store_saved', s);
 return (select to_jsonb(x) from public.invoice_stores x where store_id=s->>'store_id');
end $$;

create function public.invoice_vendor_save(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid; v jsonb := p->'vendor'; cur public.invoice_vendor_rules;
 k text; known text[] := array['vendor_key','display_name','aliases','food_kind','auto_post','expect_updated_at'];
begin
 perform public.invoice_require(actor, array['ceo','gm','office','office_crew']);
 if coalesce(v->>'vendor_key','') !~ '^[A-Za-z0-9_.:@-]{1,80}$' then raise exception 'bad_value'; end if;
 if v ? 'display_name' and length(coalesce(v->>'display_name','')) = 0 then raise exception 'bad_value'; end if;
 for k in select jsonb_object_keys(v) loop if not (k = any(known)) then raise exception 'bad_value'; end if; end loop;
 -- One writer at a time with the alias learning in invoice_edit (no name is taught twice or lost between a read and a write).
 perform pg_advisory_xact_lock(hashtext('invoice_vendor_rules'));
 select * into cur from public.invoice_vendor_rules where vendor_key=v->>'vendor_key' for update;
 -- A vendor merged into another one (業者の統合, Moto 2026-10-15) is not edited: its names live in the kept vendor now.
 if cur.merged_into is not null then raise exception 'merged'; end if;
 -- A screen sends the time it read the vendor; if someone saved it since (or a name was learned), nothing is overwritten.
 if v ? 'expect_updated_at' and (cur.vendor_key is null or cur.updated_at is distinct from (v->>'expect_updated_at')::timestamptz) then raise exception 'conflict'; end if;
 if coalesce((v->>'auto_post')::boolean,false) and public.invoice_actor_role(actor) not in ('ceo','gm')
    and not coalesce(cur.auto_post, false) then raise exception 'forbidden'; end if;
 if cur.vendor_key is null then
  if length(coalesce(v->>'display_name','')) = 0 then raise exception 'bad_value'; end if;
  insert into public.invoice_vendor_rules(vendor_key, display_name, aliases, food_kind, auto_post, verified_by, verified_at)
  values(v->>'vendor_key', v->>'display_name', coalesce(array(select jsonb_array_elements_text(v->'aliases')),'{}'), v->>'food_kind',
   coalesce((v->>'auto_post')::boolean,false), actor::text, now());
 else
  -- Only the keys that were sent change (a switch on its own leaves the names and the kind as they are now).
  update public.invoice_vendor_rules x set
   display_name=case when v ? 'display_name' then v->>'display_name' else x.display_name end,
   aliases=case when v ? 'aliases' then coalesce(array(select jsonb_array_elements_text(v->'aliases')),'{}') else x.aliases end,
   food_kind=case when v ? 'food_kind' then v->>'food_kind' else x.food_kind end,
   auto_post=case when v ? 'auto_post' then coalesce((v->>'auto_post')::boolean,false) else x.auto_post end,
   verified_by=actor::text, verified_at=now(), updated_at=now()
  where x.vendor_key=cur.vendor_key;
 end if;
 perform public.invoice_event(null, null, actor::text, 'vendor_saved', v);
 return (select to_jsonb(x) from public.invoice_vendor_rules x where vendor_key=v->>'vendor_key');
end $$;

create function public.invoice_map_save(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid; m jsonb := p->'map'; r public.invoice_item_maps; rl text; old public.invoice_item_maps;
 v_reuse boolean := false;
begin
 rl := public.invoice_require(actor, array['ceo','gm','office','office_crew']);
 if coalesce((m->>'auto_post')::boolean,false) and not coalesce((m->>'verified')::boolean,false) then raise exception 'bad_value'; end if;
 if coalesce((m->>'auto_post')::boolean,false) and rl not in ('ceo','gm')
    and not (m ? 'id' and coalesce((select auto_post from public.invoice_item_maps where id=(m->>'id')::uuid), false)) then raise exception 'forbidden'; end if;
 -- the same lock as linking (one change of the mapping table at a time: a link taken back is used again by one of them only)
 perform pg_advisory_xact_lock(hashtext('invoice_vendor_rules'));
 -- A link taken back (2026-10-18) is changed only by linking it again: here it is refused, or (a new mapping with the same key)
 -- used again with the values given.
 if not (m ? 'id') then
  select * into old from public.invoice_item_maps x where x.vendor_key=m->>'vendor_key' and x.retired_at is not null
   and coalesce(x.store_id,'')=coalesce(m->>'store_id','') and coalesce(x.vendor_item_code,'')=coalesce(m->>'vendor_item_code','')
   and coalesce(x.alias_key,'')=coalesce(m->>'alias_key','') and x.spec_key=coalesce(m->>'spec_key','') and x.purchase_unit=coalesce(m->>'purchase_unit','') for update;
  if old.id is not null then m := m || jsonb_build_object('id', old.id, 'version', old.version); v_reuse := true; end if;
 end if;
 if m ? 'id' then
  update public.invoice_item_maps set ingredient_code=m->>'ingredient_code', count_unit=m->>'count_unit', count_per_purchase=(m->>'count_per_purchase')::numeric,
   base_unit=m->>'base_unit', base_per_purchase=(m->>'base_per_purchase')::numeric, verified=coalesce((m->>'verified')::boolean,false),
   verified_by=case when coalesce((m->>'verified')::boolean,false) then actor::text end, verified_at=case when coalesce((m->>'verified')::boolean,false) then now() end,
   auto_post=coalesce((m->>'auto_post')::boolean,false), note=m->>'note', version=version+1, updated_at=now(), retired_at=null, retired_by=null,
   -- a link made by linking that accounting changes here becomes accounting's own (a Head Chef / AM no longer changes it)
   source=case when source='review' then 'manual' else source end
  where id=(m->>'id')::uuid and version=(m->>'version')::int and (retired_at is null or v_reuse) returning * into r;
  if r.id is null then raise exception 'conflict'; end if;
 else
  insert into public.invoice_item_maps(vendor_key, store_id, vendor_item_code, alias_key, spec_key, purchase_unit, ingredient_code, count_unit,
   count_per_purchase, base_unit, base_per_purchase, verified, verified_by, verified_at, auto_post, source, note)
  values(m->>'vendor_key', m->>'store_id', m->>'vendor_item_code', m->>'alias_key', coalesce(m->>'spec_key',''), coalesce(m->>'purchase_unit',''),
   m->>'ingredient_code', m->>'count_unit', (m->>'count_per_purchase')::numeric, m->>'base_unit', (m->>'base_per_purchase')::numeric,
   coalesce((m->>'verified')::boolean,false), case when coalesce((m->>'verified')::boolean,false) then actor::text end,
   case when coalesce((m->>'verified')::boolean,false) then now() end, coalesce((m->>'auto_post')::boolean,false), coalesce(m->>'source','manual'), m->>'note')
  returning * into r;
 end if;
 perform public.invoice_event(null, null, actor::text, 'map_saved', to_jsonb(r));
 return to_jsonb(r);
end $$;

-- ---------------------------------------------------------------- app mirror
-- Copies a posted purchase into the app's existing invoice list (app_state spl_invoices_<store>)
-- so that Food Cost and purchase lists keep using their current calculation. Off by default.
-- A record deleted in the app (tombstone) is never brought back.
create function public.invoice_mirror_apply(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare d public.invoice_docs; k text; cur jsonb; rec jsonb := p->'record'; app_id text := p->'record'->>'id'; ex jsonb; mm public.invoice_app_mirror;
begin
 select * into d from public.invoice_docs where id=(p->>'doc_id')::uuid;
 if d.id is null or d.status not in ('posted','superseded') then raise exception 'invalid_state'; end if;
 if d.status='superseded' and not coalesce((p->>'tombstone')::boolean,false) then raise exception 'invalid_state'; end if;
 -- A closed month in the app is never changed (neither a new copy nor removing a replaced one).
 if d.needs_adjustment or (public.invoice_setting('rules')->>'closed_through' is not null
     and to_char(coalesce(d.invoice_date, d.effective_date),'YYYY-MM') <= public.invoice_setting('rules')->>'closed_through') then
  insert into public.invoice_app_mirror(doc_id, app_inv_id, store_id, state, error) values(d.id, app_id, d.store_id, 'held', 'closed_month')
  on conflict(doc_id) do update set state='held', error='closed_month', updated_at=now();
  return jsonb_build_object('state','held');
 end if;
 select * into mm from public.invoice_app_mirror where doc_id=d.id;
 if mm.state = 'held' and not coalesce((p->>'replace')::boolean,false) then return jsonb_build_object('state','held'); end if;
 if mm.state = 'tombstoned' then return jsonb_build_object('state','tombstoned'); end if;
 k := 'spl_invoices_' || d.store_id;
 select value::jsonb into cur from public.app_state where key=k for update;
 if cur is null then
  insert into public.app_state(key, value, updated_at) values(k, jsonb_build_array(rec), now()) on conflict(key) do nothing;
  if not found then select value::jsonb into cur from public.app_state where key=k for update; end if;
 end if;
 if cur is not null then
  select e into ex from jsonb_array_elements(cur) e where e->>'id' = app_id limit 1;
  if ex is not null and coalesce((ex->>'_deleted')::boolean, false) then
   insert into public.invoice_app_mirror(doc_id, app_inv_id, store_id, state, hash) values(d.id, app_id, d.store_id, 'tombstoned', p->>'hash')
   on conflict(doc_id) do update set state='tombstoned', updated_at=now();
   return jsonb_build_object('state','tombstoned');
  end if;
  if coalesce((p->>'tombstone')::boolean,false) then
   -- The posted document was replaced by a corrected version: the app copy is marked deleted, never removed.
   if ex is not null then
    update public.app_state set value=(select jsonb_agg(case when e->>'id'=app_id then e || jsonb_build_object('_deleted', true, '_mut', (extract(epoch from clock_timestamp())*1000)::bigint) else e end)
     from jsonb_array_elements(cur) e), updated_at=now() where key=k;
   end if;
   insert into public.invoice_app_mirror(doc_id, app_inv_id, store_id, state, hash) values(d.id, app_id, d.store_id, 'tombstoned', p->>'hash')
   on conflict(doc_id) do update set state='tombstoned', updated_at=now();
   return jsonb_build_object('state','tombstoned');
  end if;
  if ex is null then
   update public.app_state set value = cur || jsonb_build_array(rec), updated_at=now() where key=k;
  elsif coalesce((p->>'replace')::boolean,false) then
   update public.app_state set value=(select jsonb_agg(case when e->>'id'=app_id then rec else e end) from jsonb_array_elements(cur) e), updated_at=now() where key=k;
  end if;
 end if;
 insert into public.invoice_app_mirror(doc_id, app_inv_id, store_id, state, hash) values(d.id, app_id, d.store_id, 'mirrored', p->>'hash')
 on conflict(doc_id) do update set state='mirrored', hash=excluded.hash, error=null, updated_at=now();
 return jsonb_build_object('state','mirrored', 'existed', ex is not null);
end $$;

-- ---------------------------------------------------------------- worker reads
create function public.invoice_worker_key(p jsonb) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select jsonb_build_object('key', value->>'key', 'enabled', coalesce((value->>'enabled')::boolean,false)) from public.invoice_settings where key='worker';
$$;

create function public.invoice_whoami(p jsonb) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select jsonb_build_object('role', public.invoice_actor_role(nullif(p->>'actor','')::uuid));
$$;

create function public.invoice_worker_context(p jsonb) returns jsonb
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

create function public.invoice_files_due(p jsonb) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select coalesce(jsonb_agg(to_jsonb(x)), '[]') from (
  select f.id, f.drive_file_id, f.store_id, f.original_name, f.mime_type, f.store_assigned_by is not null store_assigned, f.source from public.invoice_files f
  where f.drive_state='ok' and f.attempts < 6
   and (f.intake_status in ('pending','error') or (f.intake_status='processing' and f.lease_until < now()))
   and (f.next_attempt_at is null or f.next_attempt_at <= now()) and (f.lease_until is null or f.lease_until < now())
   and (jsonb_typeof(p->'stores') is distinct from 'array' or f.store_id in (select jsonb_array_elements_text(case when jsonb_typeof(p->'stores')='array' then p->'stores' else '[]'::jsonb end)))
  order by f.ingested_at limit coalesce((p->>'limit')::int, 3)) x;
$$;

-- Invoices already registered in the app (no invoice number there): used only to raise candidates.
create function public.invoice_app_records(p jsonb) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select coalesce(jsonb_agg(jsonb_build_object('id', e->>'id', 'storeId', e->>'storeId', 'vendor', e->>'vendor', 'docDate', e->>'docDate',
   'total', e->'total', '_deleted', coalesce((e->>'_deleted')::boolean,false))), '[]')
 from public.app_state a, jsonb_array_elements(case when jsonb_typeof(a.value::jsonb)='array' then a.value::jsonb else '[]'::jsonb end) e   -- ::jsonb: the column may be json or jsonb
 where a.key in ('spl_invoices_' || (p->>'store_id'), 'invoices') and e->>'storeId' = p->>'store_id' and coalesce(e->>'src','') <> 'drive-intake';
$$;

create function public.invoice_folder(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare r public.invoice_folders;
begin
 if p ? 'id' then
  -- replace=true: the worker found the remembered folder moved, renamed or trashed in Drive; the record now points to the folder in place.
  if coalesce((p->>'replace')::boolean,false) then
   if exists(select 1 from public.invoice_folders where id=p->>'id' and not (parent_id=p->>'parent_id' and name=p->>'name')) then raise exception 'folder_conflict'; end if;
   select * into r from public.invoice_folders where parent_id=p->>'parent_id' and name=p->>'name';
   if r.id is not null and r.id <> p->>'id' then
    update public.invoice_folders set id=p->>'id', store_id=p->>'store_id', role=p->>'role', created_by_worker=coalesce((p->>'created_by_worker')::boolean,false), created_at=now()
    where parent_id=p->>'parent_id' and name=p->>'name';
    perform public.invoice_event(null, null, 'worker', 'folder_replaced', jsonb_build_object('parent_id', p->>'parent_id', 'name', p->>'name', 'old_id', r.id, 'new_id', p->>'id'));
   end if;
  end if;
  insert into public.invoice_folders(id, parent_id, name, store_id, role, created_by_worker)
  values(p->>'id', p->>'parent_id', p->>'name', p->>'store_id', p->>'role', coalesce((p->>'created_by_worker')::boolean,false))
  on conflict(parent_id, name) do nothing;
 end if;
 select * into r from public.invoice_folders where parent_id=p->>'parent_id' and name=p->>'name';
 return case when r.id is null then null else to_jsonb(r) end;
end $$;

create function public.invoice_organize_request(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare t text := p->>'target';
begin
 if t not in ('unreconciled','reconciled') then raise exception 'bad_target'; end if;
 update public.invoice_files set organize_target=t, organize_status='pending', organize_next_at=null, organize_attempts=0, organize_error=null
 where id=(p->>'file_id')::uuid and not (coalesce(organize_target,'')='reconciled' and t='unreconciled')
  and not (organize_status='done' and coalesce(organize_target,'')=t);
 return jsonb_build_object('ok', found);
end $$;

create function public.invoice_organize_due(p jsonb) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select coalesce(jsonb_agg(to_jsonb(x)), '[]') from (
  select f.id file_id, f.drive_file_id, f.store_id, f.original_name, f.organize_target target, d.invoice_date, d.vendor_name, d.doc_type,
   d.invoice_no, d.internal_no, (select count(*) from public.invoice_file_versions v where v.file_id=f.id) version_no,
   (select coalesce(jsonb_agg(fo.id), '[]') from public.invoice_folders fo where fo.store_id=f.store_id) store_folder_ids,
   -- A file a person assigned to another store may still sit in a store's 00_Upload; it may be filed from there.
   case when f.store_assigned_by is not null then (select coalesce(jsonb_agg(s2.upload_folder_id), '[]') from public.invoice_stores s2 where s2.upload_folder_id is not null)
        else '[]'::jsonb end upload_folder_ids
  from public.invoice_files f
  join public.invoice_docs d0 on d0.file_id=f.id and d0.sha256=f.current_sha256 and d0.doc_index=0
  -- A page merged into another invoice (UI案50 5) is filed with that invoice: its date, vendor and state.
  join public.invoice_docs d on d.id=coalesce(d0.merged_into, d0.id)
  where f.drive_state='ok' and f.organize_target is not null
   -- targets: the filings that are switched on (00_Upload filing and moving reconciled originals are two switches, Moto 2026-10-14).
   and (jsonb_typeof(p->'targets') is distinct from 'array' or f.organize_target in (select jsonb_array_elements_text(case when jsonb_typeof(p->'targets')='array' then p->'targets' else '[]'::jsonb end))
    -- back: an original whose reconciliation was taken back leaves 照合済み/年-月 under the reconciled switch too.
    or (coalesce((p->>'back')::boolean,false) and f.organize_target='unreconciled'
     and exists(select 1 from public.invoice_folders fo where fo.id=f.organized_folder_id and fo.role='reconciled_month')))
   and (f.organize_status='pending' or (f.organize_status='error' and f.organize_next_at <= now() and f.organize_attempts < 8))
   and d.status in ('review','posted') and d.vendor_name is not null and d.invoice_date is not null
   and not exists(select 1 from public.invoice_docs d2 where d2.file_id=f.id and d2.sha256=f.current_sha256 and d2.doc_index>0)
  order by f.updated_at limit coalesce((p->>'limit')::int, 10)) x;
$$;

-- True while a posted original still waits for its name: it goes to QuickBooks only after the rename (Moto 2026-10-12).
-- The name is made for the posted document of the file's current content, as it is now (its id and version: rename_key);
-- a later change of that document (a correction, a replacing version) asks again. Only an original that came in through
-- Drive (not a past original), holds one document (one name cannot describe several) and was posted after renaming was
-- first turned on. invoice_rename_waiting_all is the same for all files at once (the tests check the two agree).
create function public.invoice_rename_waiting(p_file uuid) returns boolean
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

-- Every posted original still waiting for its name, with its posted document and the key the name is made for: the
-- conditions of invoice_rename_waiting for all files at once (renaming, QuickBooks and the count on the screen use it).
create function public.invoice_rename_waiting_all() returns table(file_id uuid, doc_id uuid, target_key text)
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

-- Originals to rename now (from invoice_rename_waiting_all), with what the name is made of. The worker takes them on every
-- run; the posting (and a correction of a posted invoice) asks for its own file at once (file_id). A failed rename is tried
-- again later, 8 times at most, then waits for a person's retry. A missing, trashed or moved original is not touched (the
-- problem is shown instead).
set check_function_bodies = off;   -- invoice_receipt_parts (レシートの名前) comes later in this file
create function public.invoice_rename_due(p jsonb) returns jsonb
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
set check_function_bodies = on;

-- Result of a rename in Drive. It is recorded for the values the name was made from: a correction made meanwhile asks again.
create function public.invoice_rename_result(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare f public.invoice_files; ok boolean := coalesce((p->>'ok')::boolean, false);
begin
 select * into f from public.invoice_files where id=(p->>'file_id')::uuid for update;
 if f.id is null then raise exception 'not_found'; end if;
 if ok then
  if nullif(p->>'key', '') is null or nullif(p->>'name', '') is null then raise exception 'bad_value'; end if;
  update public.invoice_files set rename_state='done', rename_key=p->>'key', current_name=p->>'name', rename_attempts=0, rename_error=null,
   rename_next_at=null, renamed_at=now(), updated_at=now()
  where id=f.id;
 else
  update public.invoice_files set rename_state='error', rename_attempts=rename_attempts+1, rename_error=left(p->>'error', 300),
   rename_next_at=now() + make_interval(mins => least(720, 10 * power(2, least(rename_attempts, 6))::int)), updated_at=now()
  where id=f.id;
 end if;
 perform public.invoice_event(null, f.id, coalesce(nullif(p->>'actor', ''), 'worker'), case when ok then 'renamed' else 'rename_failed' end,
  jsonb_build_object('from', f.current_name, 'name', p->>'name', 'error', left(p->>'error', 300)));
 return jsonb_build_object('ok', true);
end $$;

-- qb.since as a moment: a Hawaii date (YYYY-MM-DD: originals saved on or after that day in Hawaii, as before) or a moment
-- with its offset (the time the forwarding switched to this ledger, Moto 2026-10-12). Anything else, or none, gives null:
-- then nothing is forwarded.
create function public.invoice_qb_since_at() returns timestamptz
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare s text := public.invoice_setting('qb')->>'since';
begin
 if s ~ '^\d{4}-\d{2}-\d{2}$' then return s::date::timestamp at time zone 'Pacific/Honolulu'; end if;
 if s ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$' then return s::timestamptz; end if;
 return null;
exception when others then return null;
end $$;

create function public.invoice_integrity_due(p jsonb) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select coalesce(jsonb_agg(to_jsonb(x)), '[]') from (
  select f.id, f.drive_file_id, f.drive_md5 from public.invoice_files f
  where f.intake_status in ('posted','review','duplicate') and (f.drive_checked_at is null or f.drive_checked_at < now() - interval '6 hours')
  order by f.drive_checked_at nulls first limit coalesce((p->>'limit')::int, 10)) x;
$$;

create function public.invoice_file_content_changed(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
begin
 update public.invoice_files set drive_md5=p->>'md5', intake_status='pending', attempts=0, next_attempt_at=null, updated_at=now()
 where id=(p->>'file_id')::uuid and drive_md5 is distinct from p->>'md5';
 if found then perform public.invoice_event(null, (p->>'file_id')::uuid, 'worker', 'file_content_changed', '{}'); end if;
 return jsonb_build_object('ok', found);
end $$;

create function public.invoice_file_retry(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid;
begin
 perform public.invoice_require(actor, array['ceo','gm','office','office_crew']);
 update public.invoice_files set intake_status=case when intake_status='error' then 'pending' else intake_status end, attempts=0, next_attempt_at=null,
  organize_status=case when organize_status='error' then 'pending' else organize_status end, organize_attempts=0, organize_next_at=null,
  rename_state=case when rename_state='error' then 'none' else rename_state end, rename_attempts=0, rename_next_at=null, updated_at=now()
 where id=(p->>'file_id')::uuid;
 if not found then raise exception 'not_found'; end if;
 perform public.invoice_event(null, (p->>'file_id')::uuid, actor::text, 'retry', '{}');
 return jsonb_build_object('ok', true);
end $$;

create function public.invoice_drive_conn(p jsonb) returns void
language sql security invoker set search_path=public,pg_temp as $$
 insert into public.invoice_settings(key, value) values('drive_conn', jsonb_build_object('ok', coalesce((p->>'ok')::boolean,false), 'at', now(), 'error', left(p->>'error',200)))
 on conflict(key) do update set value=jsonb_build_object('ok', coalesce((p->>'ok')::boolean,false), 'at', now(),
  'last_ok', case when coalesce((p->>'ok')::boolean,false) then now() else (public.invoice_settings.value->>'last_ok')::timestamptz end, 'error', left(p->>'error',200)), updated_at=now();
$$;

-- Sends that were reserved but never answered become "unknown" (not failed, not sent).
create function public.invoice_qb_sweep(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare n int;
begin
 update public.invoice_qb_outbox set state='unknown', last_error='no_result_recorded', updated_at=now()
 where state='sending' and reserved_at < now() - interval '15 minutes';
 get diagnostics n = row_count;
 return jsonb_build_object('unknown', n);
end $$;

create function public.invoice_qb_candidates(p jsonb) returns jsonb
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

create function public.invoice_file_brief(p jsonb) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select jsonb_build_object('drive_file_id', drive_file_id, 'current_name', current_name, 'mime_type', mime_type) from public.invoice_files where id=(p->>'file_id')::uuid;
$$;

create function public.invoice_mirror_due(p jsonb) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select coalesce(jsonb_agg(to_jsonb(x)), '[]') from (
  select d.id, d.internal_no, d.store_id, d.vendor_name, d.invoice_no, d.invoice_date, d.total_cents, d.food_kind, d.status, f.drive_file_id, f.ingested_at,
   m.state mirror_state, m.error mirror_error,
   (select coalesce(jsonb_agg(jsonb_build_object('raw_name', l.raw_name, 'qty', l.qty, 'unit_price', l.unit_price, 'amount_cents', l.amount_cents,
     'ingredient_code', l.ingredient_code) order by l.line_no), '[]') from public.invoice_lines l where l.doc_id=d.id) lines
  from public.invoice_docs d join public.invoice_files f on f.id=d.file_id
  left join public.invoice_app_mirror m on m.doc_id=d.id
  where d.posting_kind='purchase'
   -- Documents received before the start date (the pilot) are not copied: stores still entered them in the app.
   and (public.invoice_setting('mode')->>'start_at') is not null and f.ingested_at >= (public.invoice_setting('mode')->>'start_at')::timestamptz
   and (
   (d.status='posted' and (m.doc_id is null or m.state='error' or (m.state='held' and m.error='edited_after_post' and not d.needs_adjustment)))
   or (d.status='superseded' and m.state='mirrored'))
  order by d.posted_at limit coalesce((p->>'limit')::int, 20)) x;
$$;

-- Past originals: registered for the ledger only. Never read, posted or forwarded by this job.
create function public.invoice_backfill_register(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid; f jsonb; n int := 0; k int := 0;
begin
 perform public.invoice_require(actor, array['ceo','gm']);
 if not exists(select 1 from public.invoice_stores where store_id=p->>'store_id') then raise exception 'not_found'; end if;
 for f in select * from jsonb_array_elements(coalesce(p->'files','[]')) loop
  insert into public.invoice_files(drive_file_id, store_id, source, original_name, current_name, mime_type, size_bytes, drive_created_at,
   drive_modified_at, drive_md5, parent_ids, intake_status)
  values(f->>'drive_file_id', p->>'store_id', 'backfill', f->>'name', f->>'name', f->>'mime_type', (f->>'size')::bigint,
   (f->>'created_time')::timestamptz, (f->>'modified_time')::timestamptz, f->>'md5', coalesce(array(select jsonb_array_elements_text(f->'parents')),'{}'), 'archived')
  on conflict(drive_file_id) do nothing;
  if found then n := n + 1; else k := k + 1; end if;
 end loop;
 perform public.invoice_event(null, null, actor::text, 'backfill_registered', jsonb_build_object('store', p->>'store_id', 'registered', n, 'already', k));
 return jsonb_build_object('registered', n, 'already', k);
end $$;

-- Drive file IDs the existing app already recorded for its invoices (exact match only).
create function public.invoice_app_drive_ids(p jsonb) returns jsonb
language sql stable security invoker set search_path = public, pg_temp as $$
 select coalesce(jsonb_agg(distinct id #>> '{}'), '[]'::jsonb)
 from public.app_state a
 cross join lateral jsonb_path_query(
   case when jsonb_typeof(a.value::jsonb)='array' then a.value::jsonb else '[]'::jsonb end,
   'strict $[*] ? (@.type() == "object" && exists (@."driveFileId"))."driveFileId"'
 ) as ids(id)
 where a.key in ('spl_invoices_' || (p->>'store_id'), 'invoices') and coalesce(id #>> '{}', '') <> '';
$$;

create function public.invoice_registered(p jsonb) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select coalesce(jsonb_agg(drive_file_id), '[]') from public.invoice_files where drive_file_id in (select jsonb_array_elements_text(p->'ids'));
$$;

-- A person moves a file to the store it really belongs to. Only before anything was posted from it;
-- earlier readings are kept (rejected, with the reason) and the stored AI reading is reused.
create function public.invoice_reassign(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid; f public.invoice_files;
begin
 perform public.invoice_require(actor, array['ceo','gm','office','office_crew']);
 if length(coalesce(p->>'reason','')) = 0 then raise exception 'reason_required'; end if;
 select * into f from public.invoice_files where id=(p->>'file_id')::uuid for update;
 if f.id is null or not exists(select 1 from public.invoice_stores where store_id=p->>'store_id') then raise exception 'not_found'; end if;
 if exists(select 1 from public.invoice_docs where file_id=f.id and status='posted') then raise exception 'posted_use_correction'; end if;
 -- A page merged into an invoice, or an invoice made of several originals: take the merge back first (UI案50 5).
 if exists(select 1 from public.invoice_docs d where d.file_id=f.id and (d.status='merged' or exists(select 1 from public.invoice_docs c where c.merged_into=d.id))) then
  raise exception 'has_parts'; end if;
 update public.invoice_docs set status='rejected', version=version+1, updated_at=now() where file_id=f.id and status in ('review','duplicate');
 update public.invoice_files set store_id=p->>'store_id', store_assigned_by=actor::text, drive_state=case when drive_state='moved_store' then 'ok' else drive_state end,
  intake_status='pending', attempts=0, next_attempt_at=null, organize_status='none', organize_target=null, updated_at=now() where id=f.id;
 perform public.invoice_event(null, f.id, actor::text, 'reassigned', jsonb_build_object('from', f.store_id, 'to', p->>'store_id', 'reason', p->>'reason'));
 return jsonb_build_object('ok', true);
end $$;

-- Onboarding helpers. They only propose: vendors start in review mode and mappings start unverified.
-- Vendor master -> vendor rules (food / non-food copied when the master says so).
create function public.invoice_vendor_seed(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid; rows jsonb; n int := 0;
begin
 perform public.invoice_require(actor, array['ceo','gm']);
 -- A card whose name a vendor already has (its own name or one of its names, also a vendor merged into another one) is not
 -- added again (業者の統合, Moto 2026-10-15): the name would belong to two vendors and match neither.
 -- A card deleted in the vendor master (data.vst = 'deleted', v1121) is not offered either: it would come back through the intake.
 select coalesce(jsonb_agg(jsonb_build_object('vendor_key', v.id::text, 'display_name', v.name,
   'food_kind', case when v.data->>'kind' in ('food','nonfood') then v.data->>'kind' end,
   'exists', exists(select 1 from public.invoice_vendor_rules r where r.vendor_key=v.id::text
     or exists(select 1 from unnest(array[r.display_name] || r.aliases) a(n)
       where nullif(btrim(regexp_replace(lower(normalize(a.n, NFKC)), '\s+', ' ', 'g')), '') = nullif(btrim(regexp_replace(lower(normalize(v.name, NFKC)), '\s+', ' ', 'g')), '')))) order by v.name), '[]')
 into rows from public.vendors v where coalesce(v.name,'') <> '' and coalesce(v.data->>'vst','') <> 'deleted' and v.id::text ~ '^[A-Za-z0-9_.:@-]{1,80}$';
 if coalesce((p->>'apply')::boolean,false) then
  insert into public.invoice_vendor_rules(vendor_key, display_name, food_kind, auto_post)
  select x->>'vendor_key', x->>'display_name', x->>'food_kind', false from jsonb_array_elements(rows) x
  where not coalesce((x->>'exists')::boolean, false)
  on conflict(vendor_key) do nothing;
  get diagnostics n = row_count;
  perform public.invoice_event(null, null, actor::text, 'vendor_seed', jsonb_build_object('added', n));
 end if;
 return jsonb_build_object('vendors', rows, 'added', n);
end $$;

-- Product master rows that carry a vendor product code (LaLa's imported items do) -> unverified mappings.
-- Case vs bag/bottle comes from the master's own "qty per purchase unit"; grams only where the master counts in g.
create function public.invoice_map_seed(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid; rows jsonb; n int := 0;
begin
 perform public.invoice_require(actor, array['ceo','gm']);
 with src as (
  select i.code::text code, coalesce(i.data->>'name', i.name) name, coalesce(i.data->>'vendor', i.vendor) vendor, i.data->>'sku' sku,
   upper(regexp_replace(coalesce(i.data->>'orderUnit',''), '[\s.]', '', 'g')) order_unit, coalesce(i.data->>'unit', i.unit) count_unit,
   coalesce(nullif(i.data->>'qty','')::numeric, i.qty) qty, i.data->>'pack' pack
  from public.ingredients i
  where coalesce(i.data->>'sku','') <> '' and (not coalesce((p->>'only_ext')::boolean,true) or coalesce(i.data->>'extId','') <> '')),
 cand as (
  -- a vendor merged into another one is found through the kept vendor, which has its names (業者の統合, Moto 2026-10-15)
  select s.*, (select r.vendor_key from public.invoice_vendor_rules r where r.merged_into is null and (lower(r.display_name)=lower(s.vendor)
     or lower(s.vendor) in (select lower(a) from unnest(r.aliases) a)) limit 1) vendor_key from src s)
 select coalesce(jsonb_agg(jsonb_build_object('ingredient_code', code, 'name', name, 'vendor', vendor, 'vendor_key', vendor_key, 'vendor_item_code', sku,
   'purchase_unit', order_unit, 'count_unit', count_unit, 'count_per_purchase', case when qty > 0 then qty end,
   'base_unit', case when lower(count_unit) in ('g','ml') then lower(count_unit) end,
   'base_per_purchase', case when lower(count_unit) in ('g','ml') and qty > 0 then qty end, 'pack', pack) order by vendor, name), '[]')
 into rows from cand;
 if coalesce((p->>'apply')::boolean,false) then
  insert into public.invoice_item_maps(vendor_key, store_id, vendor_item_code, spec_key, purchase_unit, ingredient_code, count_unit, count_per_purchase,
   base_unit, base_per_purchase, verified, auto_post, source, note)
  select x->>'vendor_key', p->>'store_id', x->>'vendor_item_code', '', coalesce(x->>'purchase_unit',''), x->>'ingredient_code', x->>'count_unit',
   (x->>'count_per_purchase')::numeric, x->>'base_unit', (x->>'base_per_purchase')::numeric, false, false, 'master_seed', x->>'pack'
  from jsonb_array_elements(rows) x where x->>'vendor_key' is not null
   and not exists(select 1 from public.invoice_item_maps m where m.vendor_key=x->>'vendor_key' and m.vendor_item_code=x->>'vendor_item_code')
  on conflict do nothing;
  get diagnostics n = row_count;
  perform public.invoice_event(null, null, actor::text, 'map_seed', jsonb_build_object('added', n, 'store', p->>'store_id'));
 end if;
 return jsonb_build_object('candidates', rows, 'added', n,
  'vendor_unmatched', (select coalesce(jsonb_agg(distinct x->>'vendor'), '[]') from jsonb_array_elements(rows) x where x->>'vendor_key' is null));
end $$;

-- Drive credentials already saved by drive-sync (service role only). Never returned to a browser.
create function public.invoice_drive_credentials(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare r jsonb;
begin
 if to_regclass('public.drive_oauth') is null then return null; end if;
 execute 'select jsonb_build_object(''client_id'', client_id, ''client_secret'', client_secret, ''refresh_token'', refresh_token) from public.drive_oauth where id=1' into r;
 return r;
end $$;

-- QuickBooks forwarding done outside this system (qb.route = 'external') uses the same ledger:
-- it lists what to send, reserves one row, and records the result. Nothing is sent from here.
create function public.invoice_qb_external_key(p jsonb) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select jsonb_build_object('key', value->>'key', 'enabled', coalesce((value->>'enabled')::boolean,false)) from public.invoice_settings where key='qb_external';
$$;

create function public.invoice_qb_external_list(p jsonb) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at), '[]') from (
  select o.id, o.state, o.attempt_key, o.sha256, o.to_address, o.attempts, o.created_at, f.drive_file_id, f.current_name, f.mime_type, f.store_id, f.drive_created_at
  from public.invoice_qb_outbox o join public.invoice_files f on f.id=o.file_id
  where o.route='external' and o.state in ('pending','error') and (o.next_at is null or o.next_at<=now()) and o.attempts < 5
  order by o.created_at limit least(coalesce((p->>'limit')::int,20),100)) x;
$$;

create function public.invoice_qb_external_reserve(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare o public.invoice_qb_outbox;
begin
 update public.invoice_qb_outbox set state='sending', attempts=attempts+1, reserved_by='external', reserved_at=now(), updated_at=now()
 where id=(p->>'id')::uuid and route='external' and state in ('pending','error') and (next_at is null or next_at<=now()) and attempts < 5
 returning * into o;
 if o.id is null then raise exception 'invalid_state'; end if;
 perform public.invoice_event(null, o.file_id, 'external', 'qb_reserved', '{}');
 return to_jsonb(o);
end $$;

-- 00_Upload of a store: found by name under the store folder, created only on request.
create function public.invoice_store_folder(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid;
begin
 perform public.invoice_require(actor, array['ceo','gm']);
 update public.invoice_stores set upload_folder_id=p->>'upload_folder_id', updated_at=now(), updated_by=actor::text
 where store_id=p->>'store_id' and root_folder_id is not null;
 if not found then raise exception 'not_found'; end if;
 perform public.invoice_event(null, null, actor::text, 'upload_folder_set', jsonb_build_object('store', p->>'store_id', 'folder', p->>'upload_folder_id'));
 return (select to_jsonb(x) from public.invoice_stores x where store_id=p->>'store_id');
end $$;

-- Purchase price history of one product, with the original and the page of each line.
create function public.invoice_price_history_list(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid;
begin
 perform public.invoice_require(actor, array['ceo','gm','office','office_crew']);
 return (select coalesce(jsonb_agg(to_jsonb(x) - 'no_key' order by x.effective_date desc, x.invoice_date desc nulls last, x.no_key desc nulls last, x.id desc), '[]') from (
  select h.id, h.store_id, h.vendor_key, d.vendor_name, h.ingredient_code, h.spec_key, h.purchase_unit, h.effective_date, h.effective_basis, h.invoice_date,
   d.invoice_no, h.price_per_purchase::text price_per_purchase, h.price_per_count::text price_per_count, h.count_unit,
   h.price_per_base::text price_per_base, h.base_unit, h.status, h.created_by, h.doc_id, l.page, f.drive_file_id, d.posted_mode, lpad(h.invoice_no_norm, 40, '0') no_key
  from public.invoice_price_history h join public.invoice_docs d on d.id=h.doc_id join public.invoice_lines l on l.id=h.line_id
  join public.invoice_files f on f.id=d.file_id
  where h.ingredient_code=p->>'code' and (coalesce((p->>'include_voided')::boolean,false) or h.status='active')
   and (jsonb_typeof(p->'stores') is distinct from 'array' or h.store_id in (select jsonb_array_elements_text(case when jsonb_typeof(p->'stores')='array' then p->'stores' else '[]'::jsonb end)))
  order by h.effective_date desc, h.invoice_date desc nulls last, lpad(h.invoice_no_norm, 40, '0') desc nulls last, h.id desc limit 200) x);
end $$;

-- What the settings and review screens need to show (no keys).
create function public.invoice_config(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid; rl text;
begin
 rl := public.invoice_require(actor, array['ceo','gm','office','office_crew']);
 return jsonb_build_object('role', rl,
  'stores', (select coalesce(jsonb_agg(to_jsonb(s) order by s.store_id), '[]') from public.invoice_stores s),
  'vendors', (select coalesce(jsonb_agg(to_jsonb(v) order by v.display_name), '[]') from public.invoice_vendor_rules v),
  'maps', (select coalesce(jsonb_agg(to_jsonb(m) order by m.vendor_key, m.vendor_item_code nulls last, m.alias_key), '[]')
           from (select * from public.invoice_item_maps order by verified, updated_at desc limit 5000) m),
  'settings', jsonb_build_object('mode', public.invoice_setting('mode'), 'rules', public.invoice_setting('rules'), 'qb', public.invoice_setting('qb'),
   'qb_external_enabled', coalesce((public.invoice_setting('qb_external')->>'enabled')::boolean, false),
   'qb_notify', public.invoice_setting('qb_notify'), 'gmail', public.invoice_gmail_public('{}'::jsonb)));
end $$;

-- Files that need a person (read errors, unsupported files, filing and renaming errors, originals gone) and forwarding rows to check.
create function public.invoice_problems(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid;
begin
 perform public.invoice_require(actor, array['ceo','gm','office','office_crew']);
 return jsonb_build_object(
  'files', (select coalesce(jsonb_agg(to_jsonb(x) order by x.updated_at desc), '[]') from (
    select f.id, f.store_id, f.current_name, f.mime_type, f.drive_file_id, f.intake_status, f.last_error, f.organize_status, f.organize_error,
     f.organize_attempts, f.drive_state, f.rename_state, f.rename_error, f.rename_attempts, f.updated_at
    from public.invoice_files f
    where f.intake_status in ('error','unsupported') or f.organize_status='error' or f.rename_state='error' or f.drive_state<>'ok'
    order by f.updated_at desc limit 100) x),
  'qb', (select coalesce(jsonb_agg(to_jsonb(x) order by x.updated_at desc), '[]') from (
    select o.id, o.state, o.route, o.attempts, o.last_error, o.updated_at, o.created_at, f.store_id, f.current_name, f.drive_file_id
    from public.invoice_qb_outbox o join public.invoice_files f on f.id=o.file_id
    where o.state in ('unknown','error') order by o.updated_at desc limit 50) x));
end $$;

do $$ declare f text; begin
 foreach f in array array['invoice_actor_role(uuid)','invoice_require(uuid,text[])','invoice_setting(text)','invoice_event(uuid,uuid,text,text,jsonb)',
  'invoice_lease(jsonb)','invoice_file_seen(jsonb)','invoice_file_claim(jsonb)','invoice_file_fail(jsonb)','invoice_file_version(jsonb)',
  'invoice_extraction(jsonb)','invoice_dup_scope(jsonb)','invoice_price_ref(jsonb)','invoice_stage(jsonb)','invoice_file_settle(jsonb)',
  'invoice_price_insert(uuid,uuid,text,text)','invoice_post(jsonb)','invoice_edit(jsonb)','invoice_mark(jsonb)','invoice_relate(jsonb)','invoice_reconcile(jsonb)','invoice_organize_result(jsonb)',
  'invoice_drive_status(jsonb)','invoice_qb_enqueue(jsonb)','invoice_qb_reserve(jsonb)','invoice_qb_result(jsonb)','invoice_list(jsonb)','invoice_get(jsonb)',
  'invoice_latest_prices(jsonb)','invoice_health(jsonb)','invoice_run_log(jsonb)','invoice_settings_save(jsonb)','invoice_store_save(jsonb)',
  'invoice_vendor_save(jsonb)','invoice_map_save(jsonb)','invoice_mirror_apply(jsonb)','invoice_worker_key(jsonb)','invoice_whoami(jsonb)',
  'invoice_worker_context(jsonb)','invoice_files_due(jsonb)','invoice_app_records(jsonb)','invoice_folder(jsonb)','invoice_organize_request(jsonb)',
  'invoice_organize_due(jsonb)','invoice_integrity_due(jsonb)','invoice_file_content_changed(jsonb)','invoice_file_retry(jsonb)','invoice_drive_conn(jsonb)',
  'invoice_qb_sweep(jsonb)','invoice_qb_candidates(jsonb)','invoice_file_brief(jsonb)','invoice_mirror_due(jsonb)',
  'invoice_backfill_register(jsonb)','invoice_app_drive_ids(jsonb)','invoice_registered(jsonb)','invoice_reassign(jsonb)','invoice_vendor_seed(jsonb)','invoice_map_seed(jsonb)','invoice_drive_credentials(jsonb)','invoice_qb_external_key(jsonb)',
  'invoice_qb_external_list(jsonb)','invoice_qb_external_reserve(jsonb)','invoice_store_folder(jsonb)','invoice_price_history_list(jsonb)',
  'invoice_config(jsonb)','invoice_problems(jsonb)','invoice_rename_waiting(uuid)','invoice_rename_waiting_all()','invoice_rename_due(jsonb)',
  'invoice_rename_result(jsonb)','invoice_qb_since_at()'] loop
  execute format('revoke all on function public.%s from public, anon, authenticated', f);
  execute format('grant execute on function public.%s to service_role', f);
 end loop;
end $$;

-- 確認済み invoice の全店仕入れ集計（Moto 2026-10-14・UI案48）。
-- 確認済み仕入れ＝反映済みで、経理などが人で反映したもの（「この内容で反映する」・まとめて反映）か、経理の照合済み（recon_status='reconciled'）。
-- 自動で反映したものは照合済みになってから。QuickBooks へ送ったかは条件にしない（Moto 2026-10-29・20261029100000。それまでは照合済みかつ送信済み）。
-- 予実管理の原価率は 2026 年 10 月から、この確認済みの数字で出す（アプリ v1077。Moto 10/14「① B」「10 月から」）。
--
-- What this adds (service_role only, like every other invoice_ object):
--   invoice_purchase_checks     : per store, vendor and month, "the vendor's statement was compared: everything is here" (or
--                                 what is missing). Insert-only; the latest row is the current state.
--   invoice_purchase_published  : which month was published with which content (hash, and the content itself, to write rows
--                                 changed from outside again), whether it was written as closed, and when it was last checked.
--   invoice_purchase_classes    : the class (food / liquor / beverage / supply) of product master codes, the way the app reads it.
--   invoice_purchase_month      : one month's summary per store, vendor and invoice, and each invoice's lines with their share
--                                 of tax, shipping and discounts (prorated by line amount, in whole cents, nothing lost).
--   invoice_purchase_publish    : writes the summaries to app_state (invoice_purchase_<YYYY-MM>, invoice_purchase_lines_<YYYY-MM>_<store>,
--                                 invoice_purchase_status) for the app to read without signing in (Moto 10/14: anyone using the
--                                 app may see it). A closed month (rules.closed_through) is written again only when its
--                                 invoices change (for example reconciled or sent after closing), not when a master changes.
--   invoice_purchase_check      : records the statement check (accounting, 事務Crew, GM, CEO).
-- Nothing here changes an invoice, a line, the QuickBooks ledger, the app's invoice copies or a Drive file.
-- To stop it (the app goes back to its own count): db/invoice-purchase-stop.sql. Running this file twice changes nothing.

do $$ begin
 if to_regprocedure('public.invoice_qb_since_at()') is null then
  raise exception '先に 20261012120000_invoice_rename_after_post.sql を流してください（この SQL はそのあとに流します）';
 end if;
end $$;

create table public.invoice_purchase_checks(
 id bigint generated always as identity primary key,
 store_id text not null references public.invoice_stores(store_id),
 vendor_key text not null,
 ym text not null check (ym ~ '^\d{4}-(0[1-9]|1[0-2])$'),
 state text not null check (state in ('complete','missing','none')),
 note text,
 statement_cents bigint,
 checked_by text not null,
 checked_at timestamptz not null default now()
);
create index if not exists invoice_purchase_checks_key on public.invoice_purchase_checks(store_id, ym, vendor_key, id desc);

create table public.invoice_purchase_published(
 ym text primary key check (ym ~ '^\d{4}-(0[1-9]|1[0-2])$'),
 hash text not null,
 published_at timestamptz not null,
 checked_at timestamptz not null,
 closed boolean not null default false,   -- written as a closed month
 summary jsonb,                           -- what was written: rows changed or removed from outside are written again from this
 lines jsonb,
 inputs text                              -- what the month's invoices were (versions, states, ledger, copies) when it was written
);

do $$ declare t text; begin
 foreach t in array array['invoice_purchase_checks','invoice_purchase_published'] loop
  execute format('alter table public.%I enable row level security', t);
  execute format('revoke all on public.%I from public, anon, authenticated', t);
  execute format('grant select, insert, update on public.%I to service_role', t);
 end loop;
end $$;

-- The class of product master codes (public.ingredients, the app's m_ingredients): the item's own class when it has one,
-- otherwise its category's class (public.categories; the app's default categories when that table is empty or missing).
-- Codes not in the master are left out (their lines are classed by the vendor, provisionally).
create function public.invoice_purchase_classes(p_codes text[]) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare v_cats jsonb := '{}'; v_out jsonb := '{}';
begin
 if p_codes is null or cardinality(p_codes) = 0 or to_regclass('public.ingredients') is null then return v_out; end if;
 if to_regclass('public.categories') is not null then
  begin
   execute $q$ select coalesce(jsonb_object_agg(x->>'code', lower(coalesce(nullif(x->>'cls',''), x->'data'->>'cls', ''))), '{}'::jsonb)
    from (select to_jsonb(c) x from public.categories c) q where coalesce(x->>'code','') <> '' $q$ into v_cats;
  exception when others then v_cats := '{}';
  end;
 end if;
 execute $q$
  select coalesce(jsonb_object_agg(z.code, z.cls), '{}'::jsonb) from (
   select q.code,
    case when q.own in ('food','liquor','beverage','supply') then q.own
     when $3 then case when lower($2->>q.cat) in ('food','liquor','beverage','supply') then lower($2->>q.cat) else 'food' end
     when q.cat in ('20000','21000','22000','23000','24000') then 'liquor'
     when q.cat in ('30000','31000') then 'beverage'
     when q.cat = '40000' then 'supply'
     else 'food' end cls
   from (select x->>'code' code, lower(coalesce(x->'data'->>'cls', x->>'cls', '')) own,
          case coalesce(nullif(x->'data'->>'cat',''), nullif(x->>'cat',''))
           when '6100' then '6000' when '6200' then '6000' when '6300' then '6000' when '14000' then '11000'
           else coalesce(nullif(x->'data'->>'cat',''), nullif(x->>'cat','')) end cat
         from (select to_jsonb(i) x from public.ingredients i) r where x->>'code' = any($1)) q) z $q$
  using p_codes, v_cats, v_cats <> '{}'::jsonb into v_out;
 return coalesce(v_out, '{}');
end $$;

-- One month (the invoice date's month, Hawaii) of purchase documents, put in one place each:
--   A 確認済み：posted, reconciled, and the original's content sent to QuickBooks (or it came in before the ledger started)
--   B 確認済み・未転送：the same, not sent yet (pending / sending / error / unknown / not queued yet)
--   C 確認待ち：not posted yet (review), or posted and not reconciled (unreconciled / discrepancy)
--   D 除外：rejected / duplicate / superseded (kept for the history)
--   E 集計保留：taken in before the start (the app's own entry counts it), its app copy deleted in the app, several stores on one
--     page (no allocation), not USD, a closed-month adjustment, an amount with no class (vendor class not set)
-- Amounts are whole cents; a credit memo counts negative. Lines take tax, shipping, discounts and other charges in proportion
-- to their amounts (largest remainder, so the shares add up to the total exactly).
create function public.invoice_purchase_month(p_ym text, p_cls jsonb default null) returns jsonb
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
-- Writes the months whose content changed: every month that has purchase documents, a statement check or an earlier summary
-- (the worker, on every run), or only the months of the invoices, file or ledger row a person's action touched (p.doc_ids,
-- p.file_id, p.outbox_id, p.months). A closed month (rules.closed_through) is written once more when it is closed; after that
-- only when its invoices change (reconciled or sent to QuickBooks after closing, corrected, marked), not for a change of the
-- masters or settings alone (p.force writes it again anyway). Rows changed or removed from outside (app_state can be written
-- from a browser) are written again from what was written here, as a new version.
create function public.invoice_purchase_publish(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare v_closed text := public.invoice_setting('rules')->>'closed_through'; v_months text[]; v_ym text; v_j jsonb; v_h text;
 v_pub public.invoice_purchase_published; v_changed text[] := '{}'; v_frozen text[] := '{}'; v_repaired text[] := '{}';
 v_now timestamptz := now(); v_sid text; v_cls jsonb; v_closedm boolean; v_sum jsonb; v_lines jsonb; v_exp jsonb; v_in text; v_bad boolean;
 v_uuid text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'; v_ids text[] := '{}';
begin
 -- One at a time: a later run starts after an earlier one ends and sees what was saved meanwhile.
 perform pg_advisory_xact_lock(hashtext('invoice_purchase_publish'));
 -- Stopped (db/invoice-purchase-stop.sql): the app is told so and goes back to its own count everywhere.
 if coalesce((public.invoice_setting('purchase')->>'off')::boolean, false) then
  insert into public.app_state(key, value, updated_at) values('invoice_purchase_status', jsonb_build_object('v', 1, 'off', true, 'checked_at', v_now), v_now)
  on conflict(key) do update set value=excluded.value, updated_at=excluded.updated_at;
  return jsonb_build_object('ok', true, 'off', true, 'changed', '[]'::jsonb, 'frozen', '[]'::jsonb, 'repaired', '[]'::jsonb);
 end if;
 if p ? 'months' or p ? 'doc_ids' or p ? 'file_id' or p ? 'outbox_id' then
  -- the invoices the action touched: their month now, and every month an earlier summary showed them in (a changed date moves one)
  v_ids := array(select d.id::text from public.invoice_docs d
    where d.id::text in (select x from jsonb_array_elements_text(case when jsonb_typeof(p->'doc_ids') = 'array' then p->'doc_ids' else '[]'::jsonb end) x where x ~ v_uuid)
     or d.file_id = case when p->>'file_id' ~ v_uuid then (p->>'file_id')::uuid end
     or d.sha256 in (select o.sha256 from public.invoice_qb_outbox o where o.id = case when p->>'outbox_id' ~ v_uuid then (p->>'outbox_id')::uuid end));
  v_months := array(select distinct q.m from (
    select x m from jsonb_array_elements_text(case when jsonb_typeof(p->'months') = 'array' then p->'months' else '[]'::jsonb end) x
    union
    select to_char(coalesce(d.invoice_date, d.effective_date, (f.ingested_at at time zone 'Pacific/Honolulu')::date), 'YYYY-MM')
    from public.invoice_docs d join public.invoice_files f on f.id=d.file_id
    where d.id::text = any(v_ids) and (d.posting_kind='purchase' or (d.status='review' and d.doc_type='unknown'))
    union
    select x.ym from public.invoice_purchase_published x
    where cardinality(v_ids) > 0 and exists (select 1 from jsonb_each(coalesce(x.summary->'stores', '{}'::jsonb)) st,
      jsonb_array_elements(case when jsonb_typeof(st.value->'docs') = 'array' then st.value->'docs' else '[]'::jsonb end) e where e->>'id' = any(v_ids))
   ) q where q.m ~ '^\d{4}-(0[1-9]|1[0-2])$' order by 1);
 else
  v_months := array(select distinct q.m from (
    select to_char(coalesce(d.invoice_date, d.effective_date, (f.ingested_at at time zone 'Pacific/Honolulu')::date), 'YYYY-MM') m
    from public.invoice_docs d join public.invoice_files f on f.id=d.file_id
    where d.posting_kind='purchase' or (d.status='review' and d.doc_type='unknown')
    union select c.ym from public.invoice_purchase_checks c
    union select x.ym from public.invoice_purchase_published x) q where q.m is not null order by 1);
 end if;
 -- The classes of every product any line maps to, once for all months.
 select public.invoice_purchase_classes(coalesce(array_agg(distinct l.ingredient_code), '{}')) into v_cls from public.invoice_lines l where l.ingredient_code is not null;
 foreach v_ym in array v_months loop
  select * into v_pub from public.invoice_purchase_published x where x.ym=v_ym;
  v_closedm := v_closed is not null and v_ym <= v_closed;
  -- What the month's invoices are now: every version (a reconcile, a correction, a mark), state, store, QuickBooks ledger row and
  -- app copy. A closed month is written again when this changed (an invoice reconciled or sent after closing reaches its cost),
  -- but not for a change of the masters or settings alone (classes, vendor names): those leave a closed month as it was.
  select md5(coalesce(string_agg(q.x, '|' order by q.x), '')) into v_in from (
   select d.id::text || ':' || d.version || ':' || d.status || ':' || d.recon_status || ':' || f.store_id || ':' || coalesce(m.state, '') || ':'
     || coalesce((select string_agg(o.to_address || '/' || o.state, ',' order by o.id) from public.invoice_qb_outbox o where o.sha256=d.sha256), '') x
   from public.invoice_docs d join public.invoice_files f on f.id=d.file_id left join public.invoice_app_mirror m on m.doc_id=d.id
   where (d.posting_kind='purchase' or (d.status='review' and d.doc_type='unknown'))
    and to_char(coalesce(d.invoice_date, d.effective_date, (f.ingested_at at time zone 'Pacific/Honolulu')::date), 'YYYY-MM') = v_ym) q;
  if v_closedm and v_pub.ym is not null and v_pub.closed and v_pub.inputs is not distinct from v_in and not coalesce((p->>'force')::boolean, false) then
   v_frozen := v_frozen || v_ym;
   v_sum := v_pub.summary; v_lines := v_pub.lines;
   update public.invoice_purchase_published x set checked_at=v_now where x.ym=v_ym;
  else
   v_j := public.invoice_purchase_month(v_ym, v_cls);
   v_h := md5(v_j::text);
   if v_pub.ym is null or v_pub.hash <> v_h or v_pub.closed is distinct from v_closedm or v_pub.summary is null then
    insert into public.app_state(key, value, updated_at) values('invoice_purchase_' || v_ym, (v_j->'summary') || jsonb_build_object('generated_at', v_now), v_now)
    on conflict(key) do update set value=excluded.value, updated_at=excluded.updated_at;
    for v_sid in select jsonb_object_keys(v_j->'lines') union select jsonb_object_keys(coalesce(v_pub.lines, '{}'::jsonb)) loop
     -- a store whose last invoice of the month moved elsewhere gets an empty row (never the old invoices)
     insert into public.app_state(key, value, updated_at) values('invoice_purchase_lines_' || v_ym || '_' || v_sid,
       jsonb_build_object('v', 1, 'ym', v_ym, 'store', v_sid, 'generated_at', v_now, 'docs', coalesce(v_j->'lines'->v_sid, '{}'::jsonb)), v_now)
     on conflict(key) do update set value=excluded.value, updated_at=excluded.updated_at;
    end loop;
    insert into public.invoice_purchase_published(ym, hash, published_at, checked_at, closed, summary, lines, inputs)
    values(v_ym, v_h, v_now, v_now, v_closedm, v_j->'summary', v_j->'lines', v_in)
    on conflict(ym) do update set hash=excluded.hash, published_at=excluded.published_at, checked_at=excluded.checked_at,
     closed=excluded.closed, summary=excluded.summary, lines=excluded.lines, inputs=excluded.inputs;
    v_changed := v_changed || v_ym;
    continue;
   end if;
   v_sum := v_pub.summary; v_lines := v_pub.lines;
   update public.invoice_purchase_published x set checked_at=v_now, inputs=v_in where x.ym=v_ym;
  end if;
  -- Unchanged here: the rows the app reads must still be what was written. If any row of the month is not (app_state can be
  -- written from a browser), every row of the month is written again with a NEW version (generated_at, and the list's "at"),
  -- so that devices which took a changed row see a newer version and take the rows again (Codex PR #58 P2-1).
  if v_sum is not null then
   v_bad := coalesce((select md5((a.value::jsonb - 'generated_at')::text) from public.app_state a where a.key='invoice_purchase_' || v_ym), '') <> md5(v_sum::text);
   for v_sid in select jsonb_object_keys(coalesce(v_lines, '{}'::jsonb)) loop
    exit when v_bad;
    v_exp := jsonb_build_object('v', 1, 'ym', v_ym, 'store', v_sid, 'docs', v_lines->v_sid);
    v_bad := coalesce((select md5((a.value::jsonb - 'generated_at')::text) from public.app_state a where a.key='invoice_purchase_lines_' || v_ym || '_' || v_sid), '') <> md5(v_exp::text);
   end loop;
   if v_bad then
    insert into public.app_state(key, value, updated_at) values('invoice_purchase_' || v_ym, v_sum || jsonb_build_object('generated_at', v_now), v_now)
    on conflict(key) do update set value=excluded.value, updated_at=excluded.updated_at;
    for v_sid in select jsonb_object_keys(coalesce(v_lines, '{}'::jsonb)) loop
     insert into public.app_state(key, value, updated_at) values('invoice_purchase_lines_' || v_ym || '_' || v_sid,
       jsonb_build_object('v', 1, 'ym', v_ym, 'store', v_sid, 'docs', v_lines->v_sid, 'generated_at', v_now), v_now)
     on conflict(key) do update set value=excluded.value, updated_at=excluded.updated_at;
    end loop;
    update public.invoice_purchase_published x set published_at=v_now where x.ym=v_ym;
    v_repaired := v_repaired || v_ym;
   end if;
  end if;
 end loop;
 -- The app shows when the summaries were last checked (and warns when that is old: the worker may have stopped).
 insert into public.app_state(key, value, updated_at) values('invoice_purchase_status', jsonb_build_object('v', 1, 'checked_at', v_now,
   'closed_through', v_closed, 'months', coalesce((select jsonb_object_agg(x.ym, jsonb_build_object('at', x.published_at, 'checked', x.checked_at,
     'closed', x.closed)) from public.invoice_purchase_published x), '{}'::jsonb)), v_now)
 on conflict(key) do update set value=excluded.value, updated_at=excluded.updated_at;
 return jsonb_build_object('ok', true, 'changed', to_jsonb(v_changed), 'frozen', to_jsonb(v_frozen), 'repaired', to_jsonb(v_repaired));
end $$;

-- "This month of this vendor is all here" (compared with the vendor's statement), or what is missing. Accounting, 事務Crew,
-- GM and CEO, like reconciling. Never for a closed month. Kept as history: the latest row is the current state ('none' clears it).
-- A screen opened before a merge may still name a merged vendor: the check is kept for the vendor it ended at (業者の統合).
create function public.invoice_purchase_check(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare v_actor uuid := nullif(p->>'actor','')::uuid; v_state text := p->>'state'; v_ym text := p->>'ym';
 v_closed text := public.invoice_setting('rules')->>'closed_through'; v_sc bigint; v_row public.invoice_purchase_checks;
 v_vk text := public.invoice_vendor_final(p->>'vendor_key');
begin
 perform public.invoice_require(v_actor, array['ceo','gm','office','office_crew']);
 if v_state is null or v_state not in ('complete','missing','none') then raise exception 'bad_value'; end if;
 if v_ym is null or v_ym !~ '^\d{4}-(0[1-9]|1[0-2])$' or v_ym > to_char(now() at time zone 'Pacific/Honolulu', 'YYYY-MM') then raise exception 'bad_value'; end if;
 if not exists(select 1 from public.invoice_stores where store_id=p->>'store_id') then raise exception 'not_found'; end if;
 if v_vk is null then raise exception 'not_found'; end if;
 if v_closed is not null and v_ym <= v_closed then raise exception 'closed_month'; end if;
 if v_state='missing' and length(btrim(coalesce(p->>'note',''))) = 0 then raise exception 'note_required'; end if;
 if jsonb_typeof(p->'statement_cents') = 'number' then
  if (p->>'statement_cents')::numeric <> trunc((p->>'statement_cents')::numeric) or abs((p->>'statement_cents')::numeric) > 100000000000 then raise exception 'bad_value'; end if;
  v_sc := (p->>'statement_cents')::bigint;
 elsif p->'statement_cents' is not null and jsonb_typeof(p->'statement_cents') <> 'null' then raise exception 'bad_value';
 end if;
 insert into public.invoice_purchase_checks(store_id, vendor_key, ym, state, note, statement_cents, checked_by)
 values(p->>'store_id', v_vk, v_ym, v_state, nullif(left(btrim(coalesce(p->>'note','')), 500), ''), v_sc, v_actor::text)
 returning * into v_row;
 perform public.invoice_event(null, null, v_actor::text, 'purchase_check', jsonb_build_object('store_id', v_row.store_id, 'vendor_key', v_row.vendor_key,
  'ym', v_ym, 'state', v_state, 'note', v_row.note, 'statement_cents', v_sc));
 return jsonb_build_object('ok', true, 'id', v_row.id, 'checked_at', v_row.checked_at);
end $$;

do $$ declare f text; begin
 foreach f in array array['invoice_purchase_classes(text[])','invoice_purchase_month(text,jsonb)','invoice_purchase_publish(jsonb)','invoice_purchase_check(jsonb)'] loop
  execute format('revoke all on function public.%s from public, anon, authenticated', f);
  execute format('grant execute on function public.%s to service_role', f);
 end loop;
end $$;

-- 複数枚で 1 つの invoice（Moto 2026-10-14「経理のinvoice処理追加変更点」5・UI案50 決めてほしいこと 6A・7A・8A・段階 3）。
-- 同じ invoice 番号の原本を 1 つの invoice にまとめる（重複は外す）。QuickBooks へは、転送側が 1 件にまとめて送れるようになるまで台帳に出さない。

-- Several originals are one invoice (Moto 2026-10-14「同じinvoice#で続いてるパターンもあるので、重複か複数枚で１つのinvoiceか選択して
-- 処理できる様に」・UI案50 5・7A・8A). Accounting picks the pages of one invoice number in page order. The main invoice keeps its id
-- (a posted one keeps its posting, now corrected); every line of the other pages moves to it, in page order, and those pages wait
-- as 'merged' (their originals stay in Drive). The reasons, the totals and the products are worked out again for the whole invoice
-- by the caller from the current values (header, lines, reasons). Pages marked as duplicates in the same step are set aside (Drive
-- is never touched). A merge of an invoice still waiting for review can be taken back (invoice_unmerge).
create function public.invoice_merge(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid; m public.invoice_docs; x public.invoice_docs; l public.invoice_lines; e jsonb; h jsonb := p->'header';
 ids uuid[]; files uuid[]; dups uuid[] := '{}'; mx int; k int := 0; nq int := 0; base jsonb; closed text; blocking text;
 must_fix text[] := array['duplicate_certain','total_missing','date_missing','date_unreadable','date_disagree','vendor_unknown',
  'currency','doc_type_unknown','receipt_route','statement','unreadable','ai_failed','ai_truncated'];
 may_ack text[] := array['total_mismatch','original_replaced','line_amount_missing','line_value_missing'];
 ack text[] := coalesce(array(select jsonb_array_elements_text(p->'ack')), '{}');
begin
 perform public.invoice_require(actor, array['ceo','gm','office','office_crew']);
 if jsonb_typeof(p->'parts') is distinct from 'array' or jsonb_array_length(p->'parts') not between 1 and 9
    or jsonb_typeof(p->'lines') is distinct from 'array' or jsonb_typeof(h) is distinct from 'object' or jsonb_typeof(p->'reasons') is distinct from 'array' then
  raise exception 'bad_merge'; end if;
 -- Every document of the merge is locked first, in one order (two people merging the same pages in another order wait, never deadlock).
 perform 1 from public.invoice_docs where id in (select (p->>'doc_id')::uuid
   union select (e2->>'id')::uuid from jsonb_array_elements(p->'parts') e2
   union select (e2->>'id')::uuid from jsonb_array_elements(coalesce(p->'duplicates','[]')) e2) order by id for update;
 select * into m from public.invoice_docs where id=(p->>'doc_id')::uuid for update;
 if m.id is null then raise exception 'not_found'; end if;
 if m.version is distinct from (p->>'version')::int then raise exception 'conflict'; end if;
 if m.status not in ('review','posted') then raise exception 'invalid_state'; end if;
 -- One document per original, read from what the original holds now (a file with several documents is never merged; the
 -- reading set aside when a person chose another store is not another document).
 if m.doc_index > 0 or exists(select 1 from public.invoice_docs o where o.file_id=m.file_id and o.sha256=m.sha256 and o.doc_index > 0)
    or not exists(select 1 from public.invoice_files f where f.id=m.file_id and f.current_sha256=m.sha256) then raise exception 'bad_merge'; end if;
 -- Files already in the invoice (its pages merged before): a new reading of one of them is not another page of it.
 ids := array[m.id]; files := array[m.file_id] || array(select c.file_id from public.invoice_docs c where c.merged_into=m.id order by c.part_no);
 for e in select * from jsonb_array_elements(p->'parts') loop
  select * into x from public.invoice_docs where id=(e->>'id')::uuid for update;
  if x.id is null then raise exception 'not_found'; end if;
  if x.version is distinct from (e->>'version')::int then raise exception 'conflict'; end if;
  if x.status <> 'review' or exists(select 1 from public.invoice_docs c where c.merged_into=x.id) then raise exception 'invalid_state'; end if;
  if x.id = any(ids) or x.file_id = any(files) or (e->>'part_no')::int is null then raise exception 'bad_merge'; end if;
  -- The same store, vendor, invoice number, kind of document and currency (a page whose vendor, number, kind or currency could
  -- not be read may join; a statement or a credit memo never joins an invoice).
  if x.store_id <> m.store_id or x.vendor_key <> coalesce(h->>'vendor_key', m.vendor_key) or x.invoice_no_norm <> coalesce(h->>'invoice_no_norm', m.invoice_no_norm)
     or (x.doc_type <> coalesce(h->>'doc_type', m.doc_type) and 'unknown' <> all(array[x.doc_type, coalesce(h->>'doc_type', m.doc_type)]))
     or x.currency <> coalesce(h->>'currency', m.currency) then
   raise exception 'bad_merge'; end if;
  if x.doc_index > 0 or exists(select 1 from public.invoice_docs o where o.file_id=x.file_id and o.sha256=x.sha256 and o.doc_index > 0)
     or not exists(select 1 from public.invoice_files f where f.id=x.file_id and f.current_sha256=x.sha256) then raise exception 'bad_merge'; end if;
  ids := ids || x.id; files := files || x.file_id;
 end loop;
 for e in select * from jsonb_array_elements(coalesce(p->'duplicates','[]')) loop
  select * into x from public.invoice_docs where id=(e->>'id')::uuid for update;
  if x.id is null then raise exception 'not_found'; end if;
  if x.version is distinct from (e->>'version')::int then raise exception 'conflict'; end if;
  if x.status <> 'review' or x.id = any(ids) or x.id = any(dups) or exists(select 1 from public.invoice_docs c where c.merged_into=x.id) then raise exception 'invalid_state'; end if;
  dups := dups || x.id;
 end loop;
 closed := public.invoice_setting('rules')->>'closed_through';
 if m.status='posted' then
  -- A page added to a posted invoice is a correction of it (UI案50 8A): it passes what posting passes, and the invoice stays itself.
  if h->>'vendor_key' is distinct from m.vendor_key or h->>'invoice_no_norm' is distinct from m.invoice_no_norm or h->>'doc_type' is distinct from m.doc_type
     or (h->>'invoice_date')::date is distinct from m.invoice_date then raise exception 'bad_merge'; end if;
  select r->>'code' into blocking from jsonb_array_elements(p->'reasons') r where r->>'code' = any(must_fix) limit 1;
  if blocking is not null then raise exception 'blocked:%', blocking; end if;
  select r->>'code' into blocking from jsonb_array_elements(p->'reasons') r where r->>'code' = any(may_ack) and not (r->>'code' = any(ack)) limit 1;
  if blocking is not null then raise exception 'blocked:%', blocking; end if;
  if closed is not null and to_char(m.invoice_date,'YYYY-MM') <= closed and not coalesce((p->>'adjustment_ack')::boolean,false) then raise exception 'closed_month'; end if;
  -- QuickBooks (6A・「台帳に出さずに作る」): an invoice of several originals waits out of the ledger. A send of the posted invoice
  -- that is under way or whose outcome is unknown is settled first (取込状況); one still waiting is taken back below.
  perform 1 from public.invoice_qb_outbox where file_id=m.file_id for update;
  if exists(select 1 from public.invoice_qb_outbox where file_id=m.file_id and state in ('sending','unknown')) then raise exception 'qb_in_progress'; end if;
 end if;
 select coalesce(max(line_no), 0) into mx from public.invoice_lines where doc_id=m.id;
 -- What the invoice was before its first merge, while it waits for review: what invoice_unmerge puts back.
 base := m.merge_base;
 if m.status='review' and base is null then
  base := jsonb_build_object('doc', to_jsonb(m) - 'merge_base' - 'ai', 'moved', '[]'::jsonb,
   'own', (select coalesce(jsonb_agg(to_jsonb(o) order by o.line_no), '[]'::jsonb) from public.invoice_lines o where o.doc_id=m.id));
 end if;
 -- Every line of the invoice, in order: its own lines (their reasons worked out again), then each page's lines, moved to it.
 for e in select * from jsonb_array_elements(p->'lines') loop
  select * into l from public.invoice_lines where id=(e->>'line_id')::uuid for update;
  if l.id is null or not (l.doc_id = any(ids)) then raise exception 'line_not_found'; end if;
  if l.doc_id <> m.id then
   k := k + 1;
   if m.status='review' then base := jsonb_set(base, '{moved}', (base->'moved') || jsonb_build_array(to_jsonb(l))); end if;
   update public.invoice_lines y set doc_id=m.id, line_no=mx+k, page=coalesce((e->>'page')::int, y.page),
    map_id=(e->>'map_id')::uuid, ingredient_code=e->>'ingredient_code', count_unit=e->>'count_unit', count_per_purchase=(e->>'count_per_purchase')::numeric,
    base_unit=e->>'base_unit', base_per_purchase=(e->>'base_per_purchase')::numeric, price_per_purchase=(e->>'price_per_purchase')::numeric,
    price_per_count=(e->>'price_per_count')::numeric, price_per_base=(e->>'price_per_base')::numeric, prev_price=e->'prev_price'
   where y.id=l.id;
  end if;
  update public.invoice_lines y set reasons=coalesce(e->'reasons', y.reasons) where y.id=l.id;
 end loop;
 -- No line of a page is left behind (the caller sent every line).
 if exists(select 1 from public.invoice_lines o where o.doc_id = any(ids) and o.doc_id <> m.id) then raise exception 'bad_merge'; end if;
 update public.invoice_docs y set vendor_key=h->>'vendor_key', vendor_name=h->>'vendor_name', food_kind=h->>'food_kind',
  invoice_no=h->>'invoice_no', invoice_no_norm=h->>'invoice_no_norm', invoice_date=(h->>'invoice_date')::date, delivery_date=(h->>'delivery_date')::date,
  due_date=(h->>'due_date')::date, posting_date=(h->>'posting_date')::date, effective_date=(h->>'effective_date')::date, effective_basis=h->>'effective_basis',
  currency=h->>'currency', doc_type=coalesce(h->>'doc_type', y.doc_type), posting_kind=coalesce(h->>'posting_kind', y.posting_kind),
  subtotal_cents=(h->>'subtotal_cents')::bigint, discount_cents=(h->>'discount_cents')::bigint, tax_cents=(h->>'tax_cents')::bigint,
  shipping_cents=(h->>'shipping_cents')::bigint, other_cents=(h->>'other_cents')::bigint, total_cents=(h->>'total_cents')::bigint,
  lines_sum_cents=(h->>'lines_sum_cents')::bigint, other_charges=coalesce(h->'other_charges', '[]'::jsonb),
  pages=coalesce(array(select (jsonb_array_elements_text(h->'pages'))::int), '{}'), pages_marked=coalesce(array(select jsonb_array_elements_text(h->'pages_marked')), '{}'),
  content_sig=h->>'content_sig', reasons=p->'reasons', auto_eligible=false, part_no=coalesce(y.part_no, (p->>'part_no')::int, 1), merge_base=base,
  recon_status=case when y.status='posted' then 'unreconciled' else y.recon_status end,
  needs_adjustment=y.needs_adjustment or (y.status='posted' and closed is not null and to_char(y.invoice_date,'YYYY-MM') <= closed),
  version=y.version+1, updated_at=now()
 where y.id=m.id;
 for e in select * from jsonb_array_elements(p->'parts') loop
  update public.invoice_docs set status='merged', merged_into=m.id, part_no=(e->>'part_no')::int, version=version+1, updated_at=now() where id=(e->>'id')::uuid;
  perform public.invoice_event(x2.id, x2.file_id, actor::text, 'merged_into', jsonb_build_object('into', m.id, 'part_no', x2.part_no, 'reason', p->>'reason'))
  from public.invoice_docs x2 where x2.id=(e->>'id')::uuid;
 end loop;
 -- One place per page.
 if (select count(*) from public.invoice_docs where id=m.id or merged_into=m.id) <> (select count(distinct part_no) from public.invoice_docs where id=m.id or merged_into=m.id) then
  raise exception 'bad_merge'; end if;
 update public.invoice_docs set status='duplicate', duplicate_of=m.id, version=version+1, updated_at=now() where id = any(dups);
 perform public.invoice_event(x2.id, x2.file_id, actor::text, 'marked_duplicate', jsonb_build_object('reason', p->>'reason', 'duplicate_of', m.id))
 from public.invoice_docs x2 where x2.id = any(dups);
 if m.status='posted' then
  -- Price history is rebuilt from the whole invoice, the reconciliation starts again and the app's copy is written again.
  update public.invoice_price_history set status='voided', voided_by=actor::text, voided_at=now(), void_reason=coalesce(nullif(p->>'reason',''), 'merged')
  where doc_id=m.id and status='active';
  perform public.invoice_price_insert(m.id, l2.id, actor::text, p->>'reason') from public.invoice_lines l2 where l2.doc_id=m.id;
  update public.invoice_files set organize_target='unreconciled', organize_status='pending', organize_attempts=0, organize_next_at=null
  where id = any(files) and organize_target='reconciled';
  update public.invoice_files set organize_target='unreconciled' where id = any(files) and organize_target is null;
  update public.invoice_app_mirror set state='held', error='edited_after_post', updated_at=now() where doc_id=m.id and state='mirrored';
  -- The posted invoice's own row that waits to be sent alone is taken back (it goes with its pages, or by hand: invoice_qb_manual).
  with c as (update public.invoice_qb_outbox set state='cancelled', next_at=null, last_error='multi_file', updated_at=now()
             where file_id=m.file_id and state in ('pending','error') returning id)
  select count(*) into nq from c;
  if nq > 0 then perform public.invoice_event(m.id, m.file_id, actor::text, 'qb_cancelled', jsonb_build_object('rows', nq, 'why', 'multi_file')); end if;
 end if;
 perform public.invoice_file_settle(jsonb_build_object('file_id', fid)) from unnest(files || array(select x3.file_id from public.invoice_docs x3 where x3.id = any(dups))) fid;
 perform public.invoice_event(m.id, m.file_id, actor::text, 'merged', jsonb_build_object('parts', to_jsonb(ids[2:]), 'duplicates', to_jsonb(dups),
  'reason', p->>'reason', 'posted', m.status='posted', 'ack', p->'ack'));
 return jsonb_build_object('ok', true, 'version', m.version + 1, 'file_ids', to_jsonb(files), 'posted', m.status='posted');
end $$;

-- Takes a merge back while the invoice waits for review: the invoice is as it was before its first merge (values corrected since
-- then are gone too), each page gets its own lines back and waits for review again.
create function public.invoice_unmerge(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid; m public.invoice_docs; b jsonb; l jsonb; files uuid[];
begin
 perform public.invoice_require(actor, array['ceo','gm','office','office_crew']);
 select * into m from public.invoice_docs where id=(p->>'doc_id')::uuid for update;
 if m.id is null then raise exception 'not_found'; end if;
 if m.version <> (p->>'version')::int then raise exception 'conflict'; end if;
 if m.status <> 'review' or m.merge_base is null then raise exception 'invalid_state'; end if;
 perform 1 from public.invoice_docs where merged_into=m.id for update;
 b := m.merge_base;
 for l in select * from jsonb_array_elements(b->'moved') loop
  update public.invoice_lines y set (doc_id, line_no, page, qty, purchase_unit, spec_key, unit_price, line_discount_cents, amount_cents, map_id, ingredient_code,
    count_unit, count_per_purchase, base_unit, base_per_purchase, price_per_purchase, price_per_count, price_per_base, prev_price, reasons, overrides)
   = (select r.doc_id, r.line_no, r.page, r.qty, r.purchase_unit, r.spec_key, r.unit_price, r.line_discount_cents, r.amount_cents, r.map_id, r.ingredient_code,
      r.count_unit, r.count_per_purchase, r.base_unit, r.base_per_purchase, r.price_per_purchase, r.price_per_count, r.price_per_base, r.prev_price, r.reasons, r.overrides
      from jsonb_populate_record(null::public.invoice_lines, l) r)
  where y.id=(l->>'id')::uuid and y.doc_id=m.id;
 end loop;
 for l in select * from jsonb_array_elements(b->'own') loop
  update public.invoice_lines y set (page, qty, purchase_unit, spec_key, unit_price, line_discount_cents, amount_cents, map_id, ingredient_code,
    count_unit, count_per_purchase, base_unit, base_per_purchase, price_per_purchase, price_per_count, price_per_base, prev_price, reasons, overrides)
   = (select r.page, r.qty, r.purchase_unit, r.spec_key, r.unit_price, r.line_discount_cents, r.amount_cents, r.map_id, r.ingredient_code,
      r.count_unit, r.count_per_purchase, r.base_unit, r.base_per_purchase, r.price_per_purchase, r.price_per_count, r.price_per_base, r.prev_price, r.reasons, r.overrides
      from jsonb_populate_record(null::public.invoice_lines, l) r)
  where y.id=(l->>'id')::uuid and y.doc_id=m.id;
 end loop;
 -- Only the invoice's own lines are left on it.
 if (select count(*) from public.invoice_lines where doc_id=m.id) <> jsonb_array_length(b->'own') then raise exception 'bad_merge'; end if;
 update public.invoice_docs y set (vendor_key, vendor_name, food_kind, invoice_no, invoice_no_norm, invoice_date, delivery_date, due_date, posting_date,
   effective_date, effective_basis, currency, doc_type, posting_kind, subtotal_cents, discount_cents, tax_cents, shipping_cents, other_cents, total_cents,
   lines_sum_cents, other_charges, pages, pages_marked, content_sig, reasons, overrides)
  = (select r.vendor_key, r.vendor_name, r.food_kind, r.invoice_no, r.invoice_no_norm, r.invoice_date, r.delivery_date, r.due_date, r.posting_date,
     r.effective_date, r.effective_basis, r.currency, r.doc_type, r.posting_kind, r.subtotal_cents, r.discount_cents, r.tax_cents, r.shipping_cents, r.other_cents, r.total_cents,
     r.lines_sum_cents, r.other_charges, r.pages, r.pages_marked, r.content_sig, r.reasons, r.overrides
     from jsonb_populate_record(null::public.invoice_docs, b->'doc') r)
 where y.id=m.id;
 update public.invoice_docs set auto_eligible=false, part_no=null, merge_base=null, version=version+1, updated_at=now() where id=m.id;
 select array_agg(file_id order by part_no) into files from public.invoice_docs where merged_into=m.id;
 perform public.invoice_event(x.id, x.file_id, actor::text, 'unmerged_from', jsonb_build_object('from', m.id, 'reason', p->>'reason'))
 from public.invoice_docs x where x.merged_into=m.id;
 update public.invoice_docs set status='review', merged_into=null, part_no=null, version=version+1, updated_at=now() where merged_into=m.id;
 perform public.invoice_file_settle(jsonb_build_object('file_id', fid)) from unnest(array[m.file_id] || coalesce(files, '{}')) fid;
 perform public.invoice_event(m.id, m.file_id, actor::text, 'unmerged', jsonb_build_object('reason', p->>'reason', 'files', to_jsonb(files)));
 return jsonb_build_object('ok', true, 'version', m.version + 1, 'file_ids', to_jsonb(array[m.file_id] || coalesce(files, '{}')));
end $$;

-- An invoice of several originals waits out of the QuickBooks ledger until the forwarder can send them as one (Moto 2026-10-14).
-- Meanwhile accounting enters it in QuickBooks by hand and records that here: each original's ledger row is written as sent (route
-- 'manual'), so it counts as in QuickBooks and is never sent again.
create function public.invoice_qb_manual(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid; m public.invoice_docs; q jsonb := public.invoice_setting('qb'); n int := 0; fr record;
 o public.invoice_qb_outbox; key text; res jsonb;
begin
 perform public.invoice_require(actor, array['ceo','gm','office','office_crew']);
 select * into m from public.invoice_docs where id=(p->>'doc_id')::uuid for update;
 if m.id is null then raise exception 'not_found'; end if;
 if m.version is distinct from (p->>'version')::int then raise exception 'conflict'; end if;
 if m.status <> 'posted' or not exists(select 1 from public.invoice_docs c where c.merged_into=m.id) then raise exception 'invalid_state'; end if;
 if coalesce(q->>'to', '') = '' then raise exception 'route_not_assigned'; end if;
 res := jsonb_build_object('manual', true, 'by', actor, 'note', nullif(left(coalesce(p->>'note', ''), 300), ''));
 perform 1 from public.invoice_qb_outbox ob where ob.file_id in (select x.file_id from public.invoice_docs x where x.id=m.id or x.merged_into=m.id) for update;
 for o in select * from public.invoice_qb_outbox ob where ob.file_id=m.file_id and ob.parts is not null and ob.to_address=q->>'to' and ob.state <> 'cancelled' loop
  if o.state in ('sending','unknown') then raise exception 'qb_in_progress'; end if;
  if o.state in ('pending','error') then
   update public.invoice_qb_outbox set state='cancelled', last_error='manual', next_at=null, updated_at=now() where id=o.id;
  end if;
 end loop;
 -- Each page as it is in the invoice (its content when it was read), whatever its original holds now. A row that waits (or was
 -- taken back when the page was added) becomes the manual entry; a send under way or with an unknown outcome is settled first.
 for fr in select x.file_id, x.sha256 from public.invoice_docs x where x.id=m.id or x.merged_into=m.id order by coalesce(x.part_no, 0) loop
  if exists(select 1 from public.invoice_qb_outbox s where s.state='sent' and s.to_address=q->>'to' and s.parts @> jsonb_build_array(jsonb_build_object('sha256', fr.sha256))) then
   continue;
  end if;
  key := 'qb-' || fr.sha256 || '-' || md5(q->>'to');
  select * into o from public.invoice_qb_outbox where attempt_key=key;
  if o.id is null then
   insert into public.invoice_qb_outbox(file_id, sha256, to_address, route, state, attempt_key, sent_at, result)
   values(fr.file_id, fr.sha256, q->>'to', 'manual', 'sent', key, now(), res);
   n := n + 1;
  elsif o.state in ('sending','unknown') then raise exception 'qb_in_progress';
  elsif o.state <> 'sent' then
   update public.invoice_qb_outbox set state='sent', route='manual', sent_at=now(), next_at=null, last_error=null, result=res, updated_at=now() where id=o.id;
   n := n + 1;
  end if;
 end loop;
 perform public.invoice_event(m.id, m.file_id, actor::text, 'qb_manual', jsonb_build_object('added', n, 'note', nullif(left(coalesce(p->>'note', ''), 300), '')));
 return jsonb_build_object('ok', true, 'added', n);
end $$;

do $$ declare f text; begin
 foreach f in array array['invoice_merge(jsonb)','invoice_unmerge(jsonb)','invoice_qb_manual(jsonb)'] loop
  execute format('revoke all on function public.%s from public, anon, authenticated', f);
  execute format('grant execute on function public.%s to service_role', f);
 end loop;
end $$;

-- 業者の統合（Moto 2026-10-15「アプリでインボイスを取り込んでいた時や今も複数の業者名（同じ業者なのに読み取りで若干違う）この複数いる
-- 同じ業者を統合したいです」・UI案51 決めてほしいこと 1〜7 はすべて A）。同じ業者の名前を 1 つにまとめる（アプリと Invoice取込を一度に）。
-- invoice_vendor_rules.merged_into (above), the merge record, and the functions that merge, take back and count.

create table public.invoice_vendor_merges(
 id uuid primary key default gen_random_uuid(),
 to_key text not null references public.invoice_vendor_rules(vendor_key),
 from_keys text[] not null default '{}',
 names text[] not null default '{}',
 group_id text,                         -- the app's record of the same merge
 before jsonb not null default '{}',    -- the kept vendor before (display_name, food_kind) and what the merge set (name, kind)
 added_aliases text[] not null default '{}',
 moved jsonb not null default '{}',     -- {docs:[{id,k,n}], unknown:[{id,n,f,fk}], maps:[{id,k}], prices:[{id,k}], checks:[{id,k}]}: where each one was
 kept jsonb not null default '[]',      -- posted invoices left with their vendor (the kept vendor has one with the same number)
 merged_by text not null,
 merged_at timestamptz not null default now(),
 undone_by text,
 undone_at timestamptz
);
create index if not exists invoice_vendor_merges_to on public.invoice_vendor_merges(to_key, merged_at desc);

do $$ begin
 alter table public.invoice_vendor_merges enable row level security;
 revoke all on public.invoice_vendor_merges from public, anon, authenticated;
 grant select, insert, update on public.invoice_vendor_merges to service_role;
end $$;

-- The vendor a key ends at: itself, or the vendor it was merged into (and so on). Null for a key no vendor has.
create function public.invoice_vendor_final(p_key text) returns text
language sql stable security invoker set search_path=public,pg_temp as $$
 with recursive c(k, n) as (
  select r.vendor_key, 0 from public.invoice_vendor_rules r where r.vendor_key=p_key
  union all
  select r.merged_into, c.n + 1 from c join public.invoice_vendor_rules r on r.vendor_key=c.k where r.merged_into is not null and c.n < 20)
 select k from c order by n desc limit 1;
$$;

-- For the vendor master's 業者の統合 (accounting, 事務Crew, GM, CEO): every vendor with its names and how many invoices it has,
-- the printed names no vendor has yet (invoices waiting for a person), and the merges in force.
create function public.invoice_vendor_usage(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid;
begin
 perform public.invoice_require(actor, array['ceo','gm','office','office_crew']);
 return jsonb_build_object(
  'vendors', (select coalesce(jsonb_agg(jsonb_build_object('vendor_key', v.vendor_key, 'display_name', v.display_name, 'aliases', to_jsonb(v.aliases),
     'merged_into', v.merged_into, 'food_kind', v.food_kind, 'auto_post', v.auto_post,
     'docs', (select count(*) from public.invoice_docs d where d.vendor_key=v.vendor_key and d.status <> 'merged')) order by v.display_name, v.vendor_key), '[]')
   from public.invoice_vendor_rules v),
  'unknown', (select coalesce(jsonb_agg(jsonb_build_object('name', q.name, 'docs', q.n) order by q.n desc, q.name), '[]') from (
    select min(d.vendor_raw) name, count(*) n from public.invoice_docs d
    where d.vendor_key is null and d.status='review' and coalesce(btrim(d.vendor_raw), '') <> ''
    group by nullif(btrim(regexp_replace(lower(normalize(d.vendor_raw, NFKC)), '\s+', ' ', 'g')), '')) q),
  'merges', (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'to_key', m.to_key, 'from_keys', to_jsonb(m.from_keys), 'names', to_jsonb(m.names),
     'group_id', m.group_id, 'merged_at', m.merged_at) order by m.merged_at desc), '[]')
   from public.invoice_vendor_merges m where m.undone_at is null));
end $$;

-- 業者の統合 (Moto 2026-10-15・UI案51 1A・2A・3A): the vendors any of the names belongs to become one. The kept vendor is the one
-- called by the name to keep (p.to), else the one that has it as a name, else the one with the most invoices; it is called p.to
-- from now on and takes every other name (its old name too), so a later invoice printed with any of them is that vendor. The
-- others are marked merged into it (not removed: the merge can be taken back). In months not closed (rules.closed_through) their
-- invoices (each page too), statement checks and product mappings (where the kept vendor has none for the same key) go to the
-- kept vendor, with its name; their price history goes to it in every month (it is what later prices are compared with). A
-- posted invoice whose number the kept vendor already has posted in the same store stays where it is and is listed (a double
-- posting for a person to look at). Invoices keep their version: no original is renamed again in Drive and nothing is sent to
-- QuickBooks again. Invoices waiting for a person because their printed name was no vendor's (in months not closed) get the kept
-- vendor here, and the merge records them (moved.unknown: taking it back makes them wait for a vendor again). Invoices waiting
-- for review are returned for the caller to work out again with the kept vendor (those that had no vendor first). p.food_kind
-- sets the kept vendor's kind (for invoices read from now on). p.preview: nothing is changed; what would change is returned.
create function public.invoice_vendor_merge(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid; v_to text := btrim(coalesce(p->>'to','')); v_prev boolean := coalesce((p->>'preview')::boolean, false);
 v_kind text := nullif(p->>'food_kind', ''); v_gid text := nullif(btrim(coalesce(p->>'group_id', '')), '');
 v_closed text := public.invoice_setting('rules')->>'closed_through';
 v_names text[]; v_keys text[]; v_tok text; v_match text[]; v_tk text; v_from text[]; tgt public.invoice_vendor_rules;
 v_have text[]; v_added text[] := '{}'; v_name text; v_k text; v_rename boolean; r record; v_id uuid;
 v_docs jsonb := '[]'; v_kept jsonb := '[]'; v_maps jsonb := '[]'; v_prices jsonb := '[]'; v_checks jsonb := '[]';
 v_review uuid[] := '{}'; v_unknown uuid[] := '{}'; v_unk jsonb := '[]'; v_months text[] := '{}'; v_pk text[] := '{}'; v_posted int := 0; v_left int := 0;
begin
 perform public.invoice_require(actor, array['ceo','gm','office','office_crew']);
 if jsonb_typeof(p->'names') is distinct from 'array' then raise exception 'bad_value'; end if;
 v_names := array(select n from (select distinct on (btrim(x)) btrim(x) n, i from jsonb_array_elements_text(p->'names') with ordinality q(x, i)
   where btrim(x) <> '' order by btrim(x), i) z order by i);
 if length(v_to) = 0 or length(v_to) > 200 or cardinality(v_names) = 0 or cardinality(v_names) > 50
    or exists(select 1 from unnest(v_names) n where length(n) > 200) then raise exception 'bad_value'; end if;
 if v_kind is not null and v_kind not in ('food','nonfood') then raise exception 'bad_value'; end if;
 if v_gid is not null and v_gid !~ '^[A-Za-z0-9_.:-]{1,80}$' then raise exception 'bad_value'; end if;
 v_tok := nullif(btrim(regexp_replace(lower(normalize(v_to, NFKC)), '\s+', ' ', 'g')), '');
 v_keys := array(select distinct k from (select nullif(btrim(regexp_replace(lower(normalize(x, NFKC)), '\s+', ' ', 'g')), '') k
   from unnest(v_names || v_to) x) q where k is not null);
 -- One writer at a time with the vendor edits and the name learning (invoice_vendor_save, invoice_edit) and other merges.
 perform pg_advisory_xact_lock(hashtext('invoice_vendor_rules'));
 v_match := array(select v.vendor_key from public.invoice_vendor_rules v where v.merged_into is null
   and exists(select 1 from unnest(array[v.display_name] || v.aliases) a(n)
     where nullif(btrim(regexp_replace(lower(normalize(a.n, NFKC)), '\s+', ' ', 'g')), '') = any(v_keys)) order by v.vendor_key);
 if cardinality(v_match) = 0 then
  -- No vendor of invoice intake has any of these names: nothing to merge here (the app merges its own records).
  return jsonb_build_object('ok', true, 'preview', v_prev, 'matched', 0, 'merge_id', null, 'target', null, 'from', '[]'::jsonb,
   'unknown', (select count(*) from public.invoice_docs d where d.vendor_key is null and d.status='review'
     and nullif(btrim(regexp_replace(lower(normalize(coalesce(d.vendor_raw, ''), NFKC)), '\s+', ' ', 'g')), '') = any(v_keys)));
 end if;
 select v.vendor_key into v_tk from public.invoice_vendor_rules v where v.vendor_key = any(v_match)
 order by (v.display_name = v_to) desc,
  (nullif(btrim(regexp_replace(lower(normalize(v.display_name, NFKC)), '\s+', ' ', 'g')), '') = v_tok) desc,
  exists(select 1 from unnest(v.aliases) a(n) where nullif(btrim(regexp_replace(lower(normalize(a.n, NFKC)), '\s+', ' ', 'g')), '') = v_tok) desc,
  (select count(*) from public.invoice_docs d where d.vendor_key=v.vendor_key) desc, v.vendor_key
 limit 1;
 perform 1 from public.invoice_vendor_rules where vendor_key = any(v_match) for update;
 select * into tgt from public.invoice_vendor_rules where vendor_key=v_tk;
 v_from := array(select x from unnest(v_match) x where x <> v_tk order by x);
 v_rename := tgt.display_name is distinct from v_to;
 -- Invoices: the other vendors' (and the kept vendor's when it is called by another name now), month by month.
 for r in select d.id, d.file_id, d.vendor_key, d.vendor_name, d.status, d.store_id, d.doc_type, d.invoice_no_norm, d.invoice_no, d.internal_no,
   to_char(coalesce(d.invoice_date, d.effective_date, (f.ingested_at at time zone 'Pacific/Honolulu')::date), 'YYYY-MM') ym
  from public.invoice_docs d join public.invoice_files f on f.id=d.file_id
  where d.vendor_key = any(v_from) or (d.vendor_key = v_tk and d.vendor_name is distinct from v_to)
  order by (d.status='posted') desc, d.posted_at nulls last, d.created_at, d.id
 loop
  if v_closed is not null and r.ym <= v_closed then
   if r.vendor_key <> v_tk then v_left := v_left + 1; end if;
   continue;
  end if;
  if r.status='posted' and r.vendor_key <> v_tk and r.invoice_no_norm is not null
     and (r.store_id || '|' || r.doc_type || '|' || r.invoice_no_norm = any(v_pk)
      or exists(select 1 from public.invoice_docs x where x.status='posted' and x.id<>r.id and x.store_id=r.store_id and x.vendor_key=v_tk
       and x.doc_type=r.doc_type and x.invoice_no_norm=r.invoice_no_norm)) then
   v_kept := v_kept || jsonb_build_object('id', r.id, 'internal_no', r.internal_no, 'invoice_no', r.invoice_no, 'store_id', r.store_id, 'vendor_key', r.vendor_key);
   continue;
  end if;
  if not v_prev then
   update public.invoice_docs set vendor_key=v_tk, vendor_name=v_to, updated_at=now() where id=r.id;
   perform public.invoice_event(r.id, r.file_id, actor::text, 'vendor_merged', jsonb_build_object('from', r.vendor_key, 'to', v_tk, 'name', v_to));
  end if;
  v_docs := v_docs || jsonb_build_object('id', r.id, 'k', r.vendor_key, 'n', r.vendor_name);
  if r.status='review' then v_review := v_review || r.id; end if;
  if r.status='posted' then
   v_posted := v_posted + 1;
   if r.invoice_no_norm is not null then v_pk := v_pk || (r.store_id || '|' || r.doc_type || '|' || r.invoice_no_norm); end if;
  end if;
  v_months := v_months || r.ym;
 end loop;
 -- Invoices waiting for a person because their printed name was no vendor's: they get the kept vendor (and its kind when they
 -- have none, as choosing the vendor would give), and what they had is kept in the record (moved.unknown: name, kind, the kind
 -- given) so that taking the merge back makes them wait for a vendor again (Codex P2 on PR #72). One a person is saving right now
 -- is passed over (it is being decided; waiting for it could deadlock with the name learning).
 for r in select d.id, d.file_id, d.vendor_name, d.food_kind, to_char(coalesce(d.invoice_date, d.effective_date, (f.ingested_at at time zone 'Pacific/Honolulu')::date), 'YYYY-MM') ym
  from public.invoice_docs d join public.invoice_files f on f.id=d.file_id
  where d.vendor_key is null and d.status='review'
   and nullif(btrim(regexp_replace(lower(normalize(coalesce(d.vendor_raw, ''), NFKC)), '\s+', ' ', 'g')), '') = any(v_keys)
  order by d.created_at, d.id
  for update of d skip locked
 loop
  if v_closed is not null and r.ym <= v_closed then continue; end if;
  if not v_prev then
   update public.invoice_docs set vendor_key=v_tk, vendor_name=v_to, food_kind=coalesce(food_kind, v_kind, tgt.food_kind), updated_at=now()
   where id=r.id and vendor_key is null and status='review';
   if not found then continue; end if;
   perform public.invoice_event(r.id, r.file_id, actor::text, 'vendor_merged', jsonb_build_object('from', null, 'to', v_tk, 'name', v_to));
  end if;
  v_unk := v_unk || jsonb_build_object('id', r.id, 'n', r.vendor_name, 'f', r.food_kind, 'fk', coalesce(r.food_kind, v_kind, tgt.food_kind));
  v_unknown := v_unknown || r.id; v_months := v_months || r.ym;
 end loop;
 -- Product mappings: to the kept vendor, unless it has one for the same product code, name, spec and unit (that one stays).
 for r in select m.id, m.vendor_key, m.store_id, m.vendor_item_code, m.alias_key, m.spec_key, m.purchase_unit from public.invoice_item_maps m
  where m.vendor_key = any(v_from) order by m.updated_at, m.id
 loop
  if exists(select 1 from public.invoice_item_maps x where x.vendor_key=v_tk and coalesce(x.store_id,'')=coalesce(r.store_id,'')
     and coalesce(x.vendor_item_code,'')=coalesce(r.vendor_item_code,'') and coalesce(x.alias_key,'')=coalesce(r.alias_key,'')
     and x.spec_key=r.spec_key and x.purchase_unit=r.purchase_unit) then continue; end if;
  if not v_prev then update public.invoice_item_maps set vendor_key=v_tk, updated_at=now() where id=r.id; end if;
  v_maps := v_maps || jsonb_build_object('id', r.id, 'k', r.vendor_key);
 end loop;
 -- The kept vendor's names: its own (also the old one when it is called by another name now), the merged vendors' and the given ones.
 v_have := array(select nullif(btrim(regexp_replace(lower(normalize(a.n, NFKC)), '\s+', ' ', 'g')), '') from unnest(tgt.aliases || v_to) a(n));
 for v_name in
  select x.n from (
   select tgt.display_name n, 0 o, ''::text kk, 0::bigint i where v_rename
   union all
   select a.n, 1, v.vendor_key, a.i from public.invoice_vendor_rules v, unnest(array[v.display_name] || v.aliases) with ordinality a(n, i) where v.vendor_key = any(v_from)
   union all
   select u.n, 2, '', u.i from unnest(v_names) with ordinality u(n, i)) x
  order by x.o, x.kk, x.i
 loop
  v_k := nullif(btrim(regexp_replace(lower(normalize(coalesce(v_name, ''), NFKC)), '\s+', ' ', 'g')), '');
  if v_k is null or v_k = any(v_have) then continue; end if;
  v_added := v_added || v_name; v_have := v_have || v_k;
 end loop;
 if cardinality(v_from) = 0 and not v_rename and cardinality(v_added) = 0 and cardinality(v_unknown) = 0 then
  -- The names are already the kept vendor's, as it is called: nothing to merge here (no record either).
  return jsonb_build_object('ok', true, 'preview', v_prev, 'matched', cardinality(v_match), 'merge_id', null,
   'target', jsonb_build_object('vendor_key', v_tk, 'display_name', v_to, 'before', tgt.display_name, 'auto_post', tgt.auto_post, 'food_kind', tgt.food_kind),
   'from', '[]'::jsonb, 'docs', 0, 'review', 0, 'posted', 0, 'kept', '[]'::jsonb, 'closed_left', 0, 'unknown', 0, 'maps', 0, 'prices', 0, 'checks', 0,
   'added_aliases', '[]'::jsonb, 'months', '[]'::jsonb);
 end if;
 if v_prev then
  return jsonb_build_object('ok', true, 'preview', true, 'merge_id', null, 'matched', cardinality(v_match),
   'target', jsonb_build_object('vendor_key', v_tk, 'display_name', v_to, 'before', tgt.display_name, 'auto_post', tgt.auto_post,
     'food_kind', coalesce(v_kind, tgt.food_kind), 'kind_before', tgt.food_kind),
   'from', (select coalesce(jsonb_agg(jsonb_build_object('vendor_key', v.vendor_key, 'display_name', v.display_name, 'food_kind', v.food_kind,
     'auto_post', v.auto_post) order by v.vendor_key), '[]') from public.invoice_vendor_rules v where v.vendor_key = any(v_from)),
   'docs', jsonb_array_length(v_docs), 'review', cardinality(v_review), 'posted', v_posted, 'kept', v_kept, 'closed_left', v_left,
   'unknown', cardinality(v_unknown), 'maps', jsonb_array_length(v_maps),
   'prices', (select count(*) from public.invoice_price_history h where h.vendor_key = any(v_from)),
   'checks', (select count(*) from public.invoice_purchase_checks c where c.vendor_key = any(v_from) and (v_closed is null or c.ym > v_closed)),
   'added_aliases', to_jsonb(v_added), 'months', to_jsonb(array(select distinct m from unnest(v_months) m order by 1)));
 end if;
 with s as (select h.id, h.vendor_key k from public.invoice_price_history h where h.vendor_key = any(v_from)),
 u as (update public.invoice_price_history h set vendor_key=v_tk from s where h.id=s.id returning h.id, s.k)
 select coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'k', u.k) order by u.id), '[]') into v_prices from u;
 with s as (select c.id, c.vendor_key k, c.ym from public.invoice_purchase_checks c where c.vendor_key = any(v_from) and (v_closed is null or c.ym > v_closed)),
 u as (update public.invoice_purchase_checks c set vendor_key=v_tk from s where c.id=s.id returning c.id, s.k, s.ym)
 select coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'k', u.k, 'ym', u.ym) order by u.id), '[]') into v_checks from u;
 v_months := v_months || array(select e->>'ym' from jsonb_array_elements(v_checks) e);
 update public.invoice_vendor_rules set display_name=v_to, aliases=aliases || v_added, food_kind=coalesce(v_kind, food_kind), updated_at=now() where vendor_key=v_tk;
 update public.invoice_vendor_rules set merged_into=v_tk, merged_at=now(), merged_by=actor::text, updated_at=now() where vendor_key = any(v_from);
 insert into public.invoice_vendor_merges(to_key, from_keys, names, group_id, before, added_aliases, moved, kept, merged_by)
 values(v_tk, v_from, v_names, v_gid, jsonb_build_object('display_name', tgt.display_name, 'food_kind', tgt.food_kind, 'name', v_to, 'kind', v_kind), v_added,
  jsonb_build_object('docs', v_docs, 'unknown', v_unk, 'maps', v_maps, 'prices', v_prices, 'checks', v_checks), v_kept, actor::text)
 returning id into v_id;
 perform public.invoice_event(null, null, actor::text, 'vendors_merged', jsonb_build_object('merge_id', v_id, 'to', v_tk, 'name', v_to, 'from', to_jsonb(v_from),
  'names', to_jsonb(v_names), 'docs', jsonb_array_length(v_docs), 'kept', v_kept, 'group_id', v_gid));
 return jsonb_build_object('ok', true, 'preview', false, 'merge_id', v_id, 'matched', cardinality(v_match),
  'target', jsonb_build_object('vendor_key', v_tk, 'display_name', v_to, 'before', tgt.display_name, 'auto_post', tgt.auto_post, 'food_kind', coalesce(v_kind, tgt.food_kind)),
  'from', to_jsonb(v_from), 'docs', jsonb_array_length(v_docs), 'review', cardinality(v_review), 'posted', v_posted, 'kept', v_kept, 'closed_left', v_left,
  'unknown', cardinality(v_unknown), 'maps', jsonb_array_length(v_maps), 'prices', jsonb_array_length(v_prices), 'checks', jsonb_array_length(v_checks),
  'added_aliases', to_jsonb(v_added), 'review_doc_ids', to_jsonb(v_unknown || v_review),
  'months', to_jsonb(array(select distinct m from unnest(v_months) m order by 1)));
end $$;

-- Takes a merge back: the merged vendors are vendors of their own again with their names, and what the merge moved goes back
-- where it was, as long as it is still with the kept vendor (an invoice corrected since stays). An invoice the merge gave the kept
-- vendor because its printed name was no vendor's waits for a vendor again, as long as it still waits for review with the kept
-- vendor and no person chose its vendor since (one posted, given another vendor or whose vendor a person chose stays; the rest
-- of what people corrected stays either way). Invoices read after the merge stay with the kept vendor. The latest merge of a
-- vendor is taken back first (a later one could rest on the names this one added). p.preview: nothing is changed; what would
-- change is returned.
create function public.invoice_vendor_unmerge(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid; v_prev boolean := coalesce((p->>'preview')::boolean, false);
 m public.invoice_vendor_merges; tgt public.invoice_vendor_rules; e jsonb; d public.invoice_docs;
 v_back int := 0; v_stay int := 0; v_unk int := 0; v_review uuid[] := '{}'; v_rev_u uuid[] := '{}'; v_months text[] := '{}';
begin
 perform public.invoice_require(actor, array['ceo','gm','office','office_crew']);
 if coalesce(p->>'merge_id', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then raise exception 'bad_value'; end if;
 perform pg_advisory_xact_lock(hashtext('invoice_vendor_rules'));
 select * into m from public.invoice_vendor_merges where id=(p->>'merge_id')::uuid for update;
 if m.id is null then raise exception 'not_found'; end if;
 if m.undone_at is not null then raise exception 'invalid_state'; end if;
 select * into tgt from public.invoice_vendor_rules where vendor_key=m.to_key for update;
 if tgt.merged_into is not null or exists(select 1 from public.invoice_vendor_merges x where x.undone_at is null and x.id<>m.id
    and x.to_key=m.to_key and x.merged_at > m.merged_at) then raise exception 'later_merge'; end if;
 for e in select x from jsonb_array_elements(coalesce(m.moved->'docs', '[]'::jsonb)) x loop
  select * into d from public.invoice_docs where id=(e->>'id')::uuid for update;
  if d.id is null or d.vendor_key is distinct from m.to_key then v_stay := v_stay + 1; continue; end if;
  if d.status='posted' and d.invoice_no_norm is not null and (e->>'k') is distinct from m.to_key and exists(select 1 from public.invoice_docs x
     where x.status='posted' and x.id<>d.id and x.store_id=d.store_id and x.vendor_key=e->>'k' and x.doc_type=d.doc_type and x.invoice_no_norm=d.invoice_no_norm) then
   v_stay := v_stay + 1; continue;
  end if;
  if not v_prev then
   update public.invoice_docs set vendor_key=e->>'k', vendor_name=e->>'n', updated_at=now() where id=d.id;
   perform public.invoice_event(d.id, d.file_id, actor::text, 'vendor_unmerged', jsonb_build_object('from', m.to_key, 'to', e->>'k'));
  end if;
  v_back := v_back + 1;
  if d.status='review' then v_review := v_review || d.id; end if;
  v_months := v_months || to_char(coalesce(d.invoice_date, d.effective_date,
   (select (f.ingested_at at time zone 'Pacific/Honolulu')::date from public.invoice_files f where f.id=d.file_id)), 'YYYY-MM');
 end loop;
 for e in select x from jsonb_array_elements(coalesce(m.moved->'unknown', '[]'::jsonb)) x loop
  select * into d from public.invoice_docs where id=(e->>'id')::uuid for update;
  if d.id is null or d.vendor_key is distinct from m.to_key or d.status <> 'review'
     or coalesce((d.overrides->'vendor_key'->>'at')::timestamptz > m.merged_at, false) then v_stay := v_stay + 1; continue; end if;
  if not v_prev then
   -- Waiting for a vendor again right away (also when it is not worked out again in this call): no vendor, the kind it had (unless
   -- a person set the kind since), and "vendor not in the master" among its reasons.
   update public.invoice_docs set vendor_key=null, vendor_name=e->>'n',
    food_kind=case when e ? 'fk' and food_kind is not distinct from e->>'fk'
      and not coalesce((overrides->'food_kind'->>'at')::timestamptz > m.merged_at, false) then e->>'f' else food_kind end,
    reasons=case when coalesce(reasons, '[]'::jsonb) @> '[{"code":"vendor_unknown"}]'::jsonb then reasons
      else coalesce(reasons, '[]'::jsonb) || '[{"code":"vendor_unknown"}]'::jsonb end,
    auto_eligible=false, updated_at=now() where id=d.id;
   perform public.invoice_event(d.id, d.file_id, actor::text, 'vendor_unmerged', jsonb_build_object('from', m.to_key, 'to', null));
  end if;
  v_unk := v_unk + 1;
  v_rev_u := v_rev_u || d.id;
  v_months := v_months || to_char(coalesce(d.invoice_date, d.effective_date,
   (select (f.ingested_at at time zone 'Pacific/Honolulu')::date from public.invoice_files f where f.id=d.file_id)), 'YYYY-MM');
 end loop;
 v_months := v_months || array(select y->>'ym' from jsonb_array_elements(coalesce(m.moved->'checks', '[]'::jsonb)) y);
 if v_prev then
  return jsonb_build_object('ok', true, 'preview', true, 'merge_id', m.id, 'docs', v_back, 'unknown', v_unk, 'stay', v_stay, 'review', cardinality(v_rev_u || v_review),
   'from', to_jsonb(m.from_keys), 'months', to_jsonb(array(select distinct x from unnest(v_months) x where x is not null order by 1)));
 end if;
 update public.invoice_item_maps x set vendor_key=q.k, updated_at=now()
 from (select (y->>'id')::uuid id, y->>'k' k from jsonb_array_elements(coalesce(m.moved->'maps', '[]'::jsonb)) y) q
 where x.id=q.id and x.vendor_key=m.to_key and not exists(select 1 from public.invoice_item_maps z where z.vendor_key=q.k and z.id<>x.id
  and coalesce(z.store_id,'')=coalesce(x.store_id,'') and coalesce(z.vendor_item_code,'')=coalesce(x.vendor_item_code,'')
  and coalesce(z.alias_key,'')=coalesce(x.alias_key,'') and z.spec_key=x.spec_key and z.purchase_unit=x.purchase_unit);
 update public.invoice_price_history x set vendor_key=q.k
 from (select (y->>'id')::bigint id, y->>'k' k from jsonb_array_elements(coalesce(m.moved->'prices', '[]'::jsonb)) y) q
 where x.id=q.id and x.vendor_key=m.to_key;
 update public.invoice_purchase_checks x set vendor_key=q.k
 from (select (y->>'id')::bigint id, y->>'k' k from jsonb_array_elements(coalesce(m.moved->'checks', '[]'::jsonb)) y) q
 where x.id=q.id and x.vendor_key=m.to_key;
 update public.invoice_vendor_rules set merged_into=null, merged_at=null, merged_by=null, updated_at=now()
 where vendor_key = any(m.from_keys) and merged_into=m.to_key;
 update public.invoice_vendor_rules set
  aliases=array(select a from unnest(aliases) with ordinality u(a, i) where not (a = any(m.added_aliases)) order by i),
  display_name=case when display_name = m.before->>'name' then m.before->>'display_name' else display_name end,
  food_kind=case when m.before->>'kind' is not null and food_kind is not distinct from m.before->>'kind' then m.before->>'food_kind' else food_kind end,
  updated_at=now()
 where vendor_key=m.to_key;
 update public.invoice_vendor_merges set undone_by=actor::text, undone_at=now() where id=m.id;
 perform public.invoice_event(null, null, actor::text, 'vendors_unmerged', jsonb_build_object('merge_id', m.id, 'to', m.to_key, 'from', to_jsonb(m.from_keys),
  'docs', v_back, 'unknown', v_unk, 'stayed', v_stay));
 return jsonb_build_object('ok', true, 'preview', false, 'merge_id', m.id, 'docs', v_back, 'unknown', v_unk, 'stay', v_stay, 'review', cardinality(v_rev_u || v_review),
  'from', to_jsonb(m.from_keys), 'review_doc_ids', to_jsonb(v_rev_u || v_review),
  'months', to_jsonb(array(select distinct x from unnest(v_months) x where x is not null order by 1)));
end $$;

do $$ declare f text; begin
 foreach f in array array['invoice_vendor_final(text)','invoice_vendor_usage(jsonb)','invoice_vendor_merge(jsonb)','invoice_vendor_unmerge(jsonb)'] loop
  execute format('revoke all on function public.%s from public, anon, authenticated', f);
  execute format('grant execute on function public.%s to service_role', f);
 end loop;
end $$;

-- 新しい業者を決める (Moto 2026-10-16・UI案52 ③ 9A・10A・11A): an invoice whose printed vendor name is no vendor's becomes a new
-- vendor's (accounting, 事務Crew, GM, CEO). The vendor is called p.vendor.display_name (the printed name, or the name a person
-- typed) and takes the printed name (p.printed) as one of its names when it differs, so a later invoice printed with it is this
-- vendor; it starts in review mode like every new vendor. A name some vendor has already (its own or one of its names; also a
-- key in use) is not registered: { ok:false, taken } names that vendor, for the screen to offer the merge instead (業者の統合).
-- One writer at a time with the other vendor writes (invoice_vendor_save, invoice_edit's name learning, invoice_vendor_merge).
-- The invoices waiting for a person with either name (vendor not chosen, in review), in months not closed, and the one on screen
-- (p.doc_id, if it is waiting) are returned for the caller to work out again with the new vendor (as a person's correction would).
create function public.invoice_vendor_register(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid; v jsonb := p->'vendor';
 v_key text; v_name text; v_kind text; v_printed text; v_doc uuid; v_keys text[]; v_aliases text[] := '{}';
 v_closed text := public.invoice_setting('rules')->>'closed_through';
 t record; r record; v_ids uuid[] := '{}'; v_months text[] := '{}'; v_left int := 0;
begin
 perform public.invoice_require(actor, array['ceo','gm','office','office_crew']);
 if jsonb_typeof(v) is distinct from 'object' then raise exception 'bad_value'; end if;
 v_key := v->>'vendor_key'; v_name := btrim(coalesce(v->>'display_name', '')); v_kind := v->>'food_kind';
 v_printed := nullif(btrim(coalesce(p->>'printed', '')), '');
 if coalesce(v_key, '') !~ '^[A-Za-z0-9_.:@-]{1,80}$' or length(v_name) = 0 or length(v_name) > 200 or length(coalesce(v_printed, '')) > 200
    or v_kind is null or v_kind not in ('food','nonfood') then raise exception 'bad_value'; end if;
 if coalesce(p->>'doc_id', '') <> '' then
  if p->>'doc_id' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then raise exception 'bad_value'; end if;
  v_doc := (p->>'doc_id')::uuid;
 end if;
 v_keys := array(select distinct k from (select nullif(btrim(regexp_replace(lower(normalize(x, NFKC)), '\s+', ' ', 'g')), '') k
   from unnest(array[v_name, v_printed]) x) q where k is not null);
 perform pg_advisory_xact_lock(hashtext('invoice_vendor_rules'));
 select x.vendor_key, x.display_name, x.merged_into into t from public.invoice_vendor_rules x where x.vendor_key=v_key;
 if found then
  return jsonb_build_object('ok', false, 'taken', jsonb_build_object('why', 'key', 'vendor_key', coalesce(public.invoice_vendor_final(t.vendor_key), t.vendor_key),
   'display_name', (select y.display_name from public.invoice_vendor_rules y where y.vendor_key=coalesce(public.invoice_vendor_final(t.vendor_key), t.vendor_key)),
   'name', t.display_name));
 end if;
 select x.vendor_key, x.display_name, a.n into t from public.invoice_vendor_rules x, unnest(array[x.display_name] || x.aliases) a(n)
 where x.merged_into is null and nullif(btrim(regexp_replace(lower(normalize(a.n, NFKC)), '\s+', ' ', 'g')), '') = any(v_keys)
 order by (a.n = x.display_name) desc, x.display_name, x.vendor_key limit 1;
 if found then
  return jsonb_build_object('ok', false, 'taken', jsonb_build_object('why', 'name', 'vendor_key', t.vendor_key, 'display_name', t.display_name, 'name', t.n));
 end if;
 if v_printed is not null and nullif(btrim(regexp_replace(lower(normalize(v_printed, NFKC)), '\s+', ' ', 'g')), '')
    is distinct from nullif(btrim(regexp_replace(lower(normalize(v_name, NFKC)), '\s+', ' ', 'g')), '') then v_aliases := array[v_printed]; end if;
 insert into public.invoice_vendor_rules(vendor_key, display_name, aliases, food_kind, auto_post, verified_by, verified_at)
 values(v_key, v_name, v_aliases, v_kind, false, actor::text, now());
 for r in select d.id, (d.id = v_doc) here, to_char(coalesce(d.invoice_date, d.effective_date, (f.ingested_at at time zone 'Pacific/Honolulu')::date), 'YYYY-MM') ym
  from public.invoice_docs d join public.invoice_files f on f.id=d.file_id
  where d.vendor_key is null and d.status='review'
   and (d.id = v_doc or nullif(btrim(regexp_replace(lower(normalize(coalesce(d.vendor_raw, ''), NFKC)), '\s+', ' ', 'g')), '') = any(v_keys))
  order by (d.id = v_doc) desc, d.created_at, d.id
 loop
  if not coalesce(r.here, false) and v_closed is not null and r.ym <= v_closed then v_left := v_left + 1; continue; end if;
  v_ids := v_ids || r.id; v_months := v_months || r.ym;
 end loop;
 perform public.invoice_event(v_doc, null, actor::text, 'vendor_registered', jsonb_build_object('vendor_key', v_key, 'display_name', v_name,
  'printed', v_printed, 'food_kind', v_kind, 'docs', cardinality(v_ids), 'closed_left', v_left));
 return jsonb_build_object('ok', true, 'vendor', (select to_jsonb(x) from public.invoice_vendor_rules x where x.vendor_key=v_key),
  'doc_ids', to_jsonb(v_ids), 'closed_left', v_left, 'months', to_jsonb(array(select distinct m from unnest(v_months) m where m is not null order by 1)));
end $$;

-- The vendors a printed name belongs to now (vendors not merged into another one), and the invoices waiting for a person with
-- that name (vendor not chosen, in review; also one a merge gave the vendor that was not worked out again yet, beyond what one
-- call works out: it still says no vendor has its name), in months not closed, and the one on screen (p.doc_id, if it is
-- waiting). For an invoice read before its name became a vendor's (a name added in the settings, or merged or registered on
-- another screen): the caller gives them the vendor when exactly one has the name. Nothing is changed here.
create function public.invoice_vendor_waiting(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid; v_name text := btrim(coalesce(p->>'name', '')); v_k text; v_doc uuid;
 v_closed text := public.invoice_setting('rules')->>'closed_through'; r record; v_ids uuid[] := '{}'; v_months text[] := '{}'; v_left int := 0;
begin
 perform public.invoice_require(actor, array['ceo','gm','office','office_crew']);
 if length(v_name) = 0 or length(v_name) > 200 then raise exception 'bad_value'; end if;
 if coalesce(p->>'doc_id', '') <> '' then
  if p->>'doc_id' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then raise exception 'bad_value'; end if;
  v_doc := (p->>'doc_id')::uuid;
 end if;
 v_k := nullif(btrim(regexp_replace(lower(normalize(v_name, NFKC)), '\s+', ' ', 'g')), '');
 for r in select d.id, (d.id = v_doc) here, to_char(coalesce(d.invoice_date, d.effective_date, (f.ingested_at at time zone 'Pacific/Honolulu')::date), 'YYYY-MM') ym
  from public.invoice_docs d join public.invoice_files f on f.id=d.file_id
  where ((d.vendor_key is null and d.status='review') or (d.status='review' and d.reasons @> '[{"code":"vendor_unknown"}]'::jsonb))
   and (d.id = v_doc or nullif(btrim(regexp_replace(lower(normalize(coalesce(d.vendor_raw, ''), NFKC)), '\s+', ' ', 'g')), '') = v_k)
  order by (d.id = v_doc) desc, d.created_at, d.id
 loop
  if not coalesce(r.here, false) and v_closed is not null and r.ym <= v_closed then v_left := v_left + 1; continue; end if;
  v_ids := v_ids || r.id; v_months := v_months || r.ym;
 end loop;
 return jsonb_build_object(
  'vendors', (select coalesce(jsonb_agg(jsonb_build_object('vendor_key', x.vendor_key, 'display_name', x.display_name, 'food_kind', x.food_kind) order by x.display_name, x.vendor_key), '[]')
   from public.invoice_vendor_rules x where x.merged_into is null
    and exists(select 1 from unnest(array[x.display_name] || x.aliases) a(n) where nullif(btrim(regexp_replace(lower(normalize(a.n, NFKC)), '\s+', ' ', 'g')), '') = v_k)),
  'doc_ids', to_jsonb(v_ids), 'closed_left', v_left, 'months', to_jsonb(array(select distinct m from unnest(v_months) m where m is not null order by 1)));
end $$;

-- 今の業者に統合 from an invoice (業者を決める): the printed name (p.name) joins the vendor p.vendor_key through 業者の統合
-- (invoice_vendor_merge: its record can be taken back from the vendor master). Under the lock of the vendor writes it is first
-- checked that nothing else is merged: the vendor is called by its name as it is now (a screen that read an older name never
-- renames it back), no other vendor has that name, and the printed name is no vendor's yet (if it is, the waiting invoices are
-- given that vendor instead: vendor_apply). Refused: { ok:false, why, vendors }. The invoice on screen (p.doc_id, if it is
-- waiting) gets the vendor and comes first among the invoices to work out again, also in a closed month (the merge records it,
-- like the others it gives the vendor, so taking it back makes it wait again); the waiting ones with the name in closed months
-- are counted (closed_left) and left as they are. p.preview: nothing is changed.
create function public.invoice_vendor_merge_into(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid; v_key text := p->>'vendor_key'; v_name text := btrim(coalesce(p->>'name', ''));
 v_prev boolean := coalesce((p->>'preview')::boolean, false); v_doc uuid; v_k text; v_tk text; tgt public.invoice_vendor_rules;
 v_closed text := public.invoice_setting('rules')->>'closed_through'; r jsonb; v_ids jsonb; v_left int := 0; v_here boolean := false; v_extra int := 0;
 hd public.invoice_docs;
begin
 perform public.invoice_require(actor, array['ceo','gm','office','office_crew']);
 if coalesce(v_key, '') !~ '^[A-Za-z0-9_.:@-]{1,80}$' or length(v_name) = 0 or length(v_name) > 200 then raise exception 'bad_value'; end if;
 if coalesce(p->>'doc_id', '') <> '' then
  if p->>'doc_id' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then raise exception 'bad_value'; end if;
  v_doc := (p->>'doc_id')::uuid;
 end if;
 v_k := nullif(btrim(regexp_replace(lower(normalize(v_name, NFKC)), '\s+', ' ', 'g')), '');
 perform pg_advisory_xact_lock(hashtext('invoice_vendor_rules'));
 select * into tgt from public.invoice_vendor_rules where vendor_key=v_key;
 if tgt.vendor_key is null or tgt.merged_into is not null then
  return jsonb_build_object('ok', false, 'why', 'gone', 'vendors', '[]'::jsonb);
 end if;
 if exists(select 1 from public.invoice_vendor_rules x, unnest(array[x.display_name] || x.aliases) a(n) where x.merged_into is null and nullif(btrim(regexp_replace(lower(normalize(a.n, NFKC)), '\s+', ' ', 'g')), '') = v_k) then
  return jsonb_build_object('ok', false, 'why', 'owned', 'vendors', (select coalesce(jsonb_agg(jsonb_build_object('vendor_key', x.vendor_key, 'display_name', x.display_name)
   order by x.display_name, x.vendor_key), '[]') from public.invoice_vendor_rules x where x.merged_into is null
    and exists(select 1 from unnest(array[x.display_name] || x.aliases) a(n) where nullif(btrim(regexp_replace(lower(normalize(a.n, NFKC)), '\s+', ' ', 'g')), '') = v_k)));
 end if;
 v_tk := nullif(btrim(regexp_replace(lower(normalize(tgt.display_name, NFKC)), '\s+', ' ', 'g')), '');
 if exists(select 1 from public.invoice_vendor_rules x, unnest(array[x.display_name] || x.aliases) a(n) where x.merged_into is null and x.vendor_key <> tgt.vendor_key and nullif(btrim(regexp_replace(lower(normalize(a.n, NFKC)), '\s+', ' ', 'g')), '') = v_tk) then
  return jsonb_build_object('ok', false, 'why', 'shared', 'vendors', (select coalesce(jsonb_agg(jsonb_build_object('vendor_key', x.vendor_key, 'display_name', x.display_name)
   order by x.display_name, x.vendor_key), '[]') from public.invoice_vendor_rules x where x.merged_into is null and x.vendor_key <> tgt.vendor_key
    and exists(select 1 from unnest(array[x.display_name] || x.aliases) a(n) where nullif(btrim(regexp_replace(lower(normalize(a.n, NFKC)), '\s+', ' ', 'g')), '') = v_tk)));
 end if;
 select count(*) into v_left from public.invoice_docs d join public.invoice_files f on f.id=d.file_id
 where d.vendor_key is null and d.status='review' and d.id is distinct from v_doc and nullif(btrim(regexp_replace(lower(normalize(coalesce(d.vendor_raw, ''), NFKC)), '\s+', ' ', 'g')), '') = v_k and v_closed is not null
  and to_char(coalesce(d.invoice_date, d.effective_date, (f.ingested_at at time zone 'Pacific/Honolulu')::date), 'YYYY-MM') <= v_closed;
 v_here := v_doc is not null and exists(select 1 from public.invoice_docs d where d.id=v_doc and d.vendor_key is null and d.status='review');
 -- The one on screen is given the vendor even when the merge would not reach it (a closed month): counted on top.
 if v_here and not exists(select 1 from public.invoice_docs d join public.invoice_files f on f.id=d.file_id where d.id=v_doc and nullif(btrim(regexp_replace(lower(normalize(coalesce(d.vendor_raw, ''), NFKC)), '\s+', ' ', 'g')), '') = v_k
    and not (v_closed is not null and to_char(coalesce(d.invoice_date, d.effective_date, (f.ingested_at at time zone 'Pacific/Honolulu')::date), 'YYYY-MM') <= v_closed)) then v_extra := 1; end if;
 r := public.invoice_vendor_merge(jsonb_build_object('actor', p->>'actor', 'to', tgt.display_name, 'names', jsonb_build_array(tgt.display_name, v_name),
  'preview', v_prev, 'group_id', p->'group_id'));
 if v_prev then return r || jsonb_build_object('ok', true, 'closed_left', v_left, 'here', v_here, 'waiting', coalesce((r->>'unknown')::int, 0) + v_extra); end if;
 -- The one on screen that the merge did not reach gets the vendor here, in the merge's record.
 if v_extra = 1 and r->>'merge_id' is not null then
  select * into hd from public.invoice_docs where id=v_doc and vendor_key is null and status='review' for update skip locked;
  if hd.id is not null then
   update public.invoice_docs set vendor_key=tgt.vendor_key, vendor_name=tgt.display_name, food_kind=coalesce(food_kind, tgt.food_kind), updated_at=now() where id=hd.id;
   perform public.invoice_event(hd.id, hd.file_id, actor::text, 'vendor_merged', jsonb_build_object('from', null, 'to', tgt.vendor_key, 'name', tgt.display_name));
   update public.invoice_vendor_merges set moved=jsonb_set(moved, '{unknown}', coalesce(moved->'unknown', '[]'::jsonb) || jsonb_build_array(jsonb_build_object('id', hd.id,
     'n', hd.vendor_name, 'f', hd.food_kind, 'fk', coalesce(hd.food_kind, tgt.food_kind))))
   where id=(r->>'merge_id')::uuid;
  end if;
 end if;
 -- The invoices waiting for a vendor come first in what the merge returns (the vendor's own invoices whose name the merge brought
 -- up to date come after them), so they are the ones worked out within the limit of one call.
 v_ids := coalesce(r->'review_doc_ids', '[]'::jsonb);
 if v_here then
  v_ids := jsonb_build_array(v_doc::text) || coalesce((select jsonb_agg(e) from jsonb_array_elements(v_ids) e where e #>> '{}' <> v_doc::text), '[]'::jsonb);
 end if;
 return r || jsonb_build_object('ok', true, 'review_doc_ids', v_ids, 'closed_left', v_left, 'here', v_here, 'waiting', coalesce((r->>'unknown')::int, 0) + v_extra);
end $$;

do $$ declare f text; begin
 foreach f in array array['invoice_vendor_register(jsonb)','invoice_vendor_waiting(jsonb)','invoice_vendor_merge_into(jsonb)'] loop
  execute format('revoke all on function public.%s from public, anon, authenticated', f);
  execute format('grant execute on function public.%s to service_role', f);
 end loop;
end $$;

-- ================================================================ 紐づけ 段階 1（20261025090000, Moto 2026-10-18・UI案55）
-- ---------------------------------------------------------------- 1) tables
alter table public.invoice_item_maps add column if not exists retired_at timestamptz;
alter table public.invoice_item_maps add column if not exists retired_by text;

create table if not exists public.invoice_link_members(
 user_id uuid primary key,
 emp_id text not null check (length(emp_id) between 1 and 64),
 role text not null check (role in ('am','chef')),
 enabled boolean not null default true,
 note text,
 added_by text,
 added_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
create unique index if not exists invoice_link_members_emp on public.invoice_link_members(emp_id) where enabled;

create table if not exists public.invoice_link_marks(
 id uuid primary key default gen_random_uuid(),
 vendor_key text not null,
 vendor_item_code text,
 alias_key text,
 spec_key text not null default '',
 state text not null check (state in ('excluded','new_item','later','included','none')),
 note text,
 version integer not null default 1,
 by_actor text not null,
 by_role text not null,
 at timestamptz not null default now(),
 check (vendor_item_code is not null or alias_key is not null)
);
create unique index if not exists invoice_link_marks_key on public.invoice_link_marks(vendor_key, coalesce(vendor_item_code,''), coalesce(alias_key,''), spec_key);

do $$ declare t text; begin
 foreach t in array array['invoice_link_members','invoice_link_marks'] loop
  execute format('alter table public.%I enable row level security', t);
  execute format('revoke all on public.%I from public, anon, authenticated', t);
  execute format('grant select, insert, update on public.%I to service_role', t);
 end loop;
end $$;

-- ---------------------------------------------------------------- 3) who may link
-- A vendor item code as the intake compares it (invoice/dedupe.mjs codeKey: NFKC, trimmed, upper case). Null for none.
create function public.invoice_code_key(p text) returns text
language sql immutable security invoker set search_path=public,pg_temp as $$
 select nullif(upper(btrim(normalize(coalesce(p,''), NFKC), E' \t\n\r\f\v')), '');
$$;

-- Still an AM / a Head Chef (or Corporate Chef), and in service, in the employee master (退職 or OS off: refused). Read only.
create function public.invoice_link_hr_ok(p_emp text, p_role text) returns boolean
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare x jsonb; v_role text; v_title text;
begin
 if coalesce(p_emp,'') = '' or to_regclass('public.employees') is null then return false; end if;
 execute 'select to_jsonb(e) from public.employees e where e.id::text = $1 limit 1' into x using p_emp;
 if x is null then return false; end if;
 if coalesce(nullif(x->'data'->>'status',''), x->>'status', '') = '退職' then return false; end if;
 if coalesce(x->'data'->'osDisabled' = 'true'::jsonb, false) then return false; end if;
 v_role := coalesce(nullif(x->>'role',''), x->'data'->>'role', '');
 v_title := btrim(coalesce(nullif(x->>'title',''), x->'data'->>'title', ''));
 if p_role = 'am' then return v_role = 'am' or v_title = 'Area Manager'; end if;
 if p_role = 'chef' then return v_role = 'chef' or v_title in ('Head Chef','Corporate Chef'); end if;
 return false;
end $$;

-- The role a signed-in person links with, or null: accounting, 事務Crew, GM, CEO (manager_auth, as the rest of the intake), or a
-- Head Chef / AM account (invoice_link_members) that the employee master still says is one.
create function public.invoice_link_role(p_actor uuid) returns text
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare r text; m public.invoice_link_members;
begin
 if p_actor is null then return null; end if;
 r := public.invoice_actor_role(p_actor);
 if r is not null then return r; end if;
 select * into m from public.invoice_link_members where user_id=p_actor and enabled;
 if m.user_id is null or not public.invoice_link_hr_ok(m.emp_id, m.role) then return null; end if;
 return m.role;
end $$;

-- Who the signed-in person is here (the screen keeps the sign-in on the device only for the employee it belongs to).
create function public.invoice_link_whoami(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid; rl text; v_emp text;
begin
 rl := public.invoice_link_role(actor);
 if rl is null then return jsonb_build_object('role', null, 'emp_id', null); end if;
 if rl in ('am','chef') then select emp_id into v_emp from public.invoice_link_members where user_id=actor and enabled;
 else select emp_id::text into v_emp from public.manager_auth where user_id=actor; end if;
 return jsonb_build_object('role', rl, 'emp_id', v_emp);
end $$;

-- ---------------------------------------------------------------- 4) what the screen shows
-- The lines of the invoices and credit memos (to check and posted; purchases with a vendor), newest first, and of some vendors only
-- when p.vendor_keys is given. Values as text, as stored. A page of p.limit (20000 at most) from p.offset: the function reads page
-- by page until a page is not full, so no line is left out without saying so.
create function public.invoice_link_lines(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid; v_keys text[];
begin
 if actor is null then raise exception 'actor_required'; end if;
 if public.invoice_link_role(actor) is null then raise exception 'forbidden'; end if;
 if jsonb_typeof(p->'vendor_keys') = 'array' then v_keys := array(select jsonb_array_elements_text(p->'vendor_keys')); end if;
 return (select coalesce(jsonb_agg(to_jsonb(x)), '[]') from (
  select l.id, l.doc_id, l.line_no, l.item_code, l.raw_name, l.spec, l.spec_key, l.purchase_unit, l.qty::text qty, l.unit_price::text unit_price,
   l.amount_cents, l.map_id, l.ingredient_code, l.count_unit, l.count_per_purchase::text count_per_purchase, l.base_unit,
   l.base_per_purchase::text base_per_purchase, l.reasons, d.store_id, d.vendor_key, d.status, d.doc_type,
   coalesce(d.effective_date, d.invoice_date) as day
  from public.invoice_lines l join public.invoice_docs d on d.id=l.doc_id
  where d.status in ('review','posted') and d.doc_type in ('invoice','credit_memo') and d.posting_kind='purchase' and d.vendor_key is not null
   and (v_keys is null or d.vendor_key = any(v_keys))
  order by coalesce(d.effective_date, d.invoice_date) desc nulls last, l.doc_id, l.line_no
  limit least(greatest(coalesce((p->>'limit')::int, 20000), 1), 20000) offset greatest(coalesce((p->>'offset')::int, 0), 0)) x);
end $$;

-- What the screen shows besides the lines (the function reads those page by page with invoice_link_lines).
create function public.invoice_link_data(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid; rl text; v_people jsonb := '{}';
begin
 if actor is null then raise exception 'actor_required'; end if;
 rl := public.invoice_link_role(actor);
 if rl is null then raise exception 'forbidden'; end if;
 -- The names of the people who linked or marked (the employee whose account it is). Nothing else of the employee master.
 if to_regclass('public.employees') is not null then
  begin
   execute $q$ select coalesce(jsonb_object_agg(q.u, q.nm), '{}'::jsonb) from (
     select a.user_id::text u, to_jsonb(e)->>'name' nm from public.manager_auth a join public.employees e on e.id::text = a.emp_id::text
     union all select m.user_id::text, to_jsonb(e)->>'name' from public.invoice_link_members m join public.employees e on e.id::text = m.emp_id) q
     where coalesce(q.nm, '') <> '' $q$ into v_people;
  exception when others then v_people := '{}';
  end;
 end if;
 return jsonb_build_object('role', rl,
  'maps', (select coalesce(jsonb_agg(to_jsonb(m) order by m.vendor_key, m.updated_at desc), '[]') from (select * from public.invoice_item_maps order by updated_at desc limit 20000) m),
  'marks', (select coalesce(jsonb_agg(to_jsonb(k)), '[]') from public.invoice_link_marks k where k.state <> 'none'),
  'vendors', (select coalesce(jsonb_agg(jsonb_build_object('vendor_key', v.vendor_key, 'display_name', v.display_name, 'food_kind', v.food_kind,
     'merged_into', v.merged_into) order by v.display_name), '[]') from public.invoice_vendor_rules v),
  'people', coalesce(v_people, '{}'));
end $$;

-- ---------------------------------------------------------------- 5) link, take back, mark
-- p.links: [{ vendor_key, vendor_item_code | alias_key (+ spec_key), ingredient_code, map_id, version, note }], 300 at most.
-- One item = the vendor-wide links of the vendor's item code, or else of the printed name with its pack (as the intake finds them).
-- map_id/version: the link the screen showed (changed in place); none: the item had no link (a new one, or the item's link taken
-- back before, used again). The screen being out of date is a conflict. A Head Chef / AM changes only links made by linking or not
-- verified yet (accounting's own verified mappings stay as they are). The master codes must be in the current master.
create function public.invoice_link_save(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid; rl text; e jsonb; v public.invoice_vendor_rules; m public.invoice_item_maps; r public.invoice_item_maps;
 v_codes text[]; n int; v_code text; v_alias text; v_spec text; v_ing text; v_prev jsonb; out jsonb := '[]';
begin
 if actor is null then raise exception 'actor_required'; end if;
 rl := public.invoice_link_role(actor);
 if rl is null then raise exception 'forbidden'; end if;
 if jsonb_typeof(p->'links') is distinct from 'array' or jsonb_array_length(p->'links') = 0 or jsonb_array_length(p->'links') > 300 then raise exception 'bad_value'; end if;
 -- the same lock as the other writes of vendors and their names (one change of the mapping table at a time)
 perform pg_advisory_xact_lock(hashtext('invoice_vendor_rules'));
 v_codes := array(select distinct x->>'ingredient_code' from jsonb_array_elements(p->'links') x);
 if exists(select 1 from unnest(v_codes) c where coalesce(c,'') = '' or length(c) > 64) then raise exception 'bad_value'; end if;
 if to_regclass('public.ingredients') is null then raise exception 'not_found'; end if;
 execute 'select count(distinct q.c) from (select to_jsonb(i)->>''code'' c from public.ingredients i) q where q.c = any($1)' into n using v_codes;
 if n <> cardinality(v_codes) then raise exception 'unknown_ingredient'; end if;
 for e in select * from jsonb_array_elements(p->'links') loop
  v_code := public.invoice_code_key(e->>'vendor_item_code');
  v_alias := nullif(e->>'alias_key', '');
  v_spec := case when v_code is null then coalesce(e->>'spec_key', '') else '' end;
  v_ing := e->>'ingredient_code';
  if (v_code is null) = (v_alias is null) or length(coalesce(v_alias,'')) > 300 or length(v_spec) > 200 or length(coalesce(v_code,'')) > 100 then raise exception 'bad_value'; end if;
  select * into v from public.invoice_vendor_rules where vendor_key=e->>'vendor_key';
  if v.vendor_key is null then raise exception 'not_found'; end if;
  if v.merged_into is not null then raise exception 'merged'; end if;
  m := null;
  if nullif(e->>'map_id','') is not null then
   select * into m from public.invoice_item_maps where id=(e->>'map_id')::uuid for update;
   if m.id is null or m.version is distinct from (e->>'version')::int or m.retired_at is not null or m.vendor_key <> v.vendor_key or m.store_id is not null
      or not (case when v_code is not null then public.invoice_code_key(m.vendor_item_code) = v_code
               else m.alias_key = v_alias and m.spec_key = v_spec end) then raise exception 'conflict'; end if;
   if rl in ('am','chef') and m.verified and m.source <> 'review' then raise exception 'forbidden'; end if;
  else
   -- the screen showed no link: there must still be none
   if exists(select 1 from public.invoice_item_maps x where x.vendor_key=v.vendor_key and x.store_id is null and x.retired_at is null
      and (case when v_code is not null then public.invoice_code_key(x.vendor_item_code) = v_code else x.alias_key = v_alias and x.spec_key = v_spec end)) then
    raise exception 'conflict';
   end if;
   -- the item's link taken back before is used again (the same row: the mapping table keeps one row per key)
   select * into m from public.invoice_item_maps x where x.vendor_key=v.vendor_key and x.store_id is null and x.retired_at is not null
    and coalesce(x.vendor_item_code,'') = coalesce(v_code,'') and coalesce(x.alias_key,'') = coalesce(v_alias,'') and x.spec_key = v_spec and x.purchase_unit = ''
    for update;
  end if;
  v_prev := case when m.id is null then null else to_jsonb(m) end;
  if m.id is not null then
   update public.invoice_item_maps set ingredient_code=v_ing, verified=true, verified_by=actor::text, verified_at=now(),
    auto_post=case when m.ingredient_code = v_ing and m.retired_at is null then m.auto_post else false end, source='review',
    note=coalesce(nullif(e->>'note',''), m.note), retired_at=null, retired_by=null, version=version+1, updated_at=now()
   where id=m.id returning * into r;
  else
   insert into public.invoice_item_maps(vendor_key, store_id, vendor_item_code, alias_key, spec_key, purchase_unit, ingredient_code, verified, verified_by, verified_at,
    auto_post, source, note)
   values(v.vendor_key, null, v_code, case when v_code is null then v_alias end, v_spec, '', v_ing, true, actor::text, now(), false, 'review', nullif(e->>'note',''))
   returning * into r;
  end if;
  perform public.invoice_event(null, null, actor::text, 'map_linked', jsonb_build_object('map', to_jsonb(r), 'prev', v_prev, 'role', rl));
  out := out || jsonb_build_array(to_jsonb(r));
 end loop;
 return jsonb_build_object('maps', out, 'role', rl);
end $$;

-- p.maps: [{ id, version }], 300 at most. A Head Chef / AM takes back only links made by linking or not verified yet.
create function public.invoice_link_retire(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid; rl text; e jsonb; m public.invoice_item_maps; r public.invoice_item_maps; out jsonb := '[]';
begin
 if actor is null then raise exception 'actor_required'; end if;
 rl := public.invoice_link_role(actor);
 if rl is null then raise exception 'forbidden'; end if;
 if jsonb_typeof(p->'maps') is distinct from 'array' or jsonb_array_length(p->'maps') = 0 or jsonb_array_length(p->'maps') > 300 then raise exception 'bad_value'; end if;
 perform pg_advisory_xact_lock(hashtext('invoice_vendor_rules'));
 for e in select * from jsonb_array_elements(p->'maps') loop
  select * into m from public.invoice_item_maps where id=(e->>'id')::uuid for update;
  if m.id is null or m.version is distinct from (e->>'version')::int or m.retired_at is not null then raise exception 'conflict'; end if;
  if rl in ('am','chef') and m.verified and m.source <> 'review' then raise exception 'forbidden'; end if;
  update public.invoice_item_maps set retired_at=now(), retired_by=actor::text, auto_post=false, version=version+1, updated_at=now()
  where id=m.id returning * into r;
  perform public.invoice_event(null, null, actor::text, 'map_retired', jsonb_build_object('map', to_jsonb(r), 'prev', to_jsonb(m), 'role', rl));
  out := out || jsonb_build_array(to_jsonb(r));
 end loop;
 return jsonb_build_object('maps', out, 'role', rl);
end $$;

-- p.marks: [{ vendor_key, vendor_item_code | alias_key (+ spec_key), state, version, note }], 300 at most. version: the mark the
-- screen showed (none: the item had none). 'none' clears a mark (the row stays as a record).
create function public.invoice_link_mark(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid; rl text; e jsonb; k public.invoice_link_marks; r public.invoice_link_marks;
 v_code text; v_alias text; v_spec text; out jsonb := '[]';
begin
 if actor is null then raise exception 'actor_required'; end if;
 rl := public.invoice_link_role(actor);
 if rl is null then raise exception 'forbidden'; end if;
 if jsonb_typeof(p->'marks') is distinct from 'array' or jsonb_array_length(p->'marks') = 0 or jsonb_array_length(p->'marks') > 300 then raise exception 'bad_value'; end if;
 perform pg_advisory_xact_lock(hashtext('invoice_vendor_rules'));
 for e in select * from jsonb_array_elements(p->'marks') loop
  v_code := public.invoice_code_key(e->>'vendor_item_code');
  v_alias := nullif(e->>'alias_key', '');
  v_spec := case when v_code is null then coalesce(e->>'spec_key', '') else '' end;
  if (v_code is null) = (v_alias is null) or coalesce(e->>'state','') not in ('excluded','new_item','later','included','none')
     or length(coalesce(e->>'note','')) > 300 or length(coalesce(v_alias,'')) > 300 or length(v_spec) > 200 then raise exception 'bad_value'; end if;
  if not exists(select 1 from public.invoice_vendor_rules where vendor_key=e->>'vendor_key') then raise exception 'not_found'; end if;
  select * into k from public.invoice_link_marks x where x.vendor_key=e->>'vendor_key' and coalesce(x.vendor_item_code,'') = coalesce(v_code,'')
   and coalesce(x.alias_key,'') = coalesce(case when v_code is null then v_alias end,'') and x.spec_key = v_spec for update;
  if k.id is not null then
   if k.version is distinct from coalesce((e->>'version')::int, case when k.state = 'none' then k.version end) then raise exception 'conflict'; end if;
   update public.invoice_link_marks set state=e->>'state', note=nullif(e->>'note',''), version=version+1, by_actor=actor::text, by_role=rl, at=now()
   where id=k.id returning * into r;
  else
   if nullif(e->>'version','') is not null then raise exception 'conflict'; end if;
   insert into public.invoice_link_marks(vendor_key, vendor_item_code, alias_key, spec_key, state, note, by_actor, by_role)
   values(e->>'vendor_key', v_code, case when v_code is null then v_alias end, v_spec, e->>'state', nullif(e->>'note',''), actor::text, rl)
   returning * into r;
  end if;
  perform public.invoice_event(null, null, actor::text, 'link_marked', jsonb_build_object('mark', to_jsonb(r), 'prev', case when k.id is null then null else to_jsonb(k) end));
  out := out || jsonb_build_array(to_jsonb(r));
 end loop;
 return jsonb_build_object('marks', out, 'role', rl);
end $$;

-- ---------------------------------------------------------------- 6) the lines follow the links
-- p.updates: [{ line_id, from_map, unit_price, purchase_unit, map_id, ingredient_code, count_unit, count_per_purchase, base_unit,
--   base_per_purchase, price_per_count, price_per_base, reasons }], 1000 at most, as the function worked them out with the links in use
-- (invoice/link.mjs: the intake's own mapping step), and maps_fp: the vendor's links in use as the function read them (their ids and
-- versions). Under the lock of the mapping table, a line whose vendor's links changed since (linked again, taken back, a conversion
-- changed: Codex P2 on PR #77), or that changed since it was read (its link, unit price, purchase unit or any other reason), or whose
-- invoice is being changed now, is passed over, never fails the others: the next action or そろえる does it with the links as they are.
-- Only the link and the reasons about it change. The line's price per purchase unit is its unit price when it has a
-- link. A posted line's active price history row is voided and a new one written when the line is clean (invoice_price_insert).
-- No amount, version, posting, reconciliation or QuickBooks row of an invoice changes.
create function public.invoice_link_apply(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid; rl text; u jsonb; l public.invoice_lines; d public.invoice_docs; mp public.invoice_item_maps;
 map_codes text[] := array['unmapped','map_ambiguous','map_unverified','mode_review_item','spec_changed','unit_mismatch','unit_unverified','no_price_ref','price_jump'];
 v_new_map uuid; v_new_code text; v_same boolean; v_fps jsonb := '{}'; v_fp text; n int := 0; v_prices int := 0; v_skipped int := 0; v_voided int := 0; v_docs jsonb := '{}';
 v_months text[] := '{}'; v_doc uuid;
 -- the line reasons that keep a line from giving a price (the same list as invoice_price_insert)
 no_price text[] := array['catch_weight','line_math','zero_price','negative_line','line_value_missing','line_qty_price_missing','line_amount_missing',
  'unit_mismatch','unit_unverified','spec_changed','map_ambiguous','unmapped'];
begin
 if actor is null then raise exception 'actor_required'; end if;
 rl := public.invoice_link_role(actor);
 if rl is null then raise exception 'forbidden'; end if;
 if jsonb_typeof(p->'updates') is distinct from 'array' or jsonb_array_length(p->'updates') > 1000 then raise exception 'bad_value'; end if;
 -- the lock of the mapping table first (nothing else is held yet): no link changes until this is done
 perform pg_advisory_xact_lock(hashtext('invoice_vendor_rules'));
 -- invoices locked in one order (the invoice, then its line); an invoice someone is changing now is passed over (never waited for while
 -- this holds the lock of the mapping table)
 for u in select e.value from jsonb_array_elements(p->'updates') e
   left join public.invoice_lines il on il.id = nullif(e.value->>'line_id','')::uuid
   order by il.doc_id, il.line_no loop
  select doc_id into v_doc from public.invoice_lines where id=nullif(u->>'line_id','')::uuid;
  if v_doc is null then v_skipped := v_skipped + 1; continue; end if;
  d := null;
  select * into d from public.invoice_docs where id=v_doc for update skip locked;
  if d.id is null then v_skipped := v_skipped + 1; continue; end if;
  select * into l from public.invoice_lines where id=(u->>'line_id')::uuid for update;
  if jsonb_typeof(u->'reasons') is distinct from 'array' then raise exception 'bad_value'; end if;
  -- an invoice left on a vendor merged into another (a closed month's, or one kept apart) is not linked here: its vendor's links moved
  if d.status not in ('review','posted') or d.doc_type not in ('invoice','credit_memo') or d.posting_kind <> 'purchase' or d.vendor_key is null
     or exists(select 1 from public.invoice_vendor_rules v where v.vendor_key=d.vendor_key and v.merged_into is not null)
     or l.map_id is distinct from nullif(u->>'from_map','')::uuid
     or l.unit_price::text is distinct from (u->>'unit_price') or l.purchase_unit is distinct from (u->>'purchase_unit') then
   v_skipped := v_skipped + 1; continue;
  end if;
  -- the vendor's links in use are the ones the function worked the update out with
  if not (v_fps ? d.vendor_key) then
   select encode(sha256(convert_to(coalesce(string_agg(m.id::text || ':' || m.version, ',' order by m.id::text collate "C"), ''), 'UTF8')), 'hex') into v_fp
   from public.invoice_item_maps m where m.vendor_key=d.vendor_key and m.retired_at is null;
   v_fps := v_fps || jsonb_build_object(d.vendor_key, v_fp);
  end if;
  if (v_fps->>d.vendor_key) is distinct from (u->>'maps_fp') then v_skipped := v_skipped + 1; continue; end if;
  -- only the reasons about the link change: a line whose other reasons changed meanwhile (a correction) is passed over
  if (select coalesce(array_agg(distinct c order by c), '{}') from jsonb_array_elements_text(l.reasons) c where not (c = any(map_codes)))
     is distinct from (select coalesce(array_agg(distinct c order by c), '{}') from jsonb_array_elements_text(u->'reasons') c where not (c = any(map_codes))) then
   v_skipped := v_skipped + 1; continue;
  end if;
  v_new_map := nullif(u->>'map_id','')::uuid;
  if v_new_map is not null then
   select * into mp from public.invoice_item_maps where id=v_new_map;
   if mp.id is null or mp.retired_at is not null or mp.vendor_key <> d.vendor_key or (mp.store_id is not null and mp.store_id <> d.store_id)
      or mp.ingredient_code is distinct from u->>'ingredient_code' then v_skipped := v_skipped + 1; continue; end if;
  end if;
  v_new_code := case when v_new_map is null then null else mp.ingredient_code end;
  -- the price history is written again only when what it records changes (the link, its code or its conversion); a change of the
  -- reasons alone keeps a posted line's row, voids it when the line may no longer give a price, or writes one when it now may
  v_same := l.map_id is not distinct from v_new_map and l.ingredient_code is not distinct from v_new_code
   and l.count_unit is not distinct from (case when v_new_map is null then null else u->>'count_unit' end)
   and l.base_unit is not distinct from (case when v_new_map is null then null else u->>'base_unit' end)
   and l.count_per_purchase is not distinct from (case when v_new_map is null then null else (u->>'count_per_purchase')::numeric end)
   and l.base_per_purchase is not distinct from (case when v_new_map is null then null else (u->>'base_per_purchase')::numeric end);
  if d.status = 'posted' and (not v_same or (u->'reasons') ?| no_price or (v_new_map is not null and not mp.verified)) then
   update public.invoice_price_history set status='voided', voided_by=actor::text, voided_at=now(), void_reason='link'
   where line_id=l.id and status='active';
   get diagnostics n = row_count; v_voided := v_voided + n;
  end if;
  update public.invoice_lines set map_id=v_new_map,
   ingredient_code=case when v_new_map is null then null else mp.ingredient_code end,
   count_unit=case when v_new_map is null then null else u->>'count_unit' end,
   count_per_purchase=case when v_new_map is null then null else (u->>'count_per_purchase')::numeric end,
   base_unit=case when v_new_map is null then null else u->>'base_unit' end,
   base_per_purchase=case when v_new_map is null then null else (u->>'base_per_purchase')::numeric end,
   price_per_purchase=case when v_new_map is null then null else l.unit_price end,
   price_per_count=case when v_new_map is null then null else (u->>'price_per_count')::numeric end,
   price_per_base=case when v_new_map is null then null else (u->>'price_per_base')::numeric end,
   prev_price=case when v_same then l.prev_price end,
   reasons=(select coalesce(jsonb_agg(distinct c), '[]') from jsonb_array_elements_text(u->'reasons') c)
  where id=l.id;
  -- the invoice's own list of reasons follows the line's (the reasons about the link of this line only)
  update public.invoice_docs set reasons=(
    select coalesce(jsonb_agg(r), '[]') from jsonb_array_elements(d.reasons) r
    where not ((r->>'code') = any(map_codes) and r->>'line_no' = l.line_no::text))
   || (select coalesce(jsonb_agg(jsonb_build_object('code', c, 'line_no', l.line_no)), '[]')
       from (select distinct c from jsonb_array_elements_text(u->'reasons') c where c = any(map_codes)) q)
  where id=d.id;
  if d.status = 'posted' and v_new_map is not null and not exists(select 1 from public.invoice_price_history h where h.line_id=l.id and h.status='active')
     and public.invoice_price_insert(d.id, l.id, actor::text, 'link') then v_prices := v_prices + 1; end if;
  v_docs := jsonb_set(v_docs, array[d.id::text], coalesce(v_docs->d.id::text, '[]'::jsonb) || to_jsonb(l.line_no));
  v_months := v_months || to_char(coalesce(d.invoice_date, d.effective_date), 'YYYY-MM');
 end loop;
 for v_doc in select k::uuid from jsonb_object_keys(v_docs) k loop
  perform public.invoice_event(v_doc, null, actor::text, 'link_applied', jsonb_build_object('lines', v_docs->v_doc::text, 'role', rl));
 end loop;
 return jsonb_build_object('lines', (select count(*) from jsonb_each(v_docs) e, jsonb_array_elements(e.value)), 'prices', v_prices, 'voided', v_voided,
  'skipped', v_skipped, 'doc_ids', (select coalesce(jsonb_agg(k), '[]') from jsonb_object_keys(v_docs) k),
  'months', (select coalesce(jsonb_agg(distinct m), '[]') from unnest(v_months) m where m is not null));
end $$;

do $$ declare f text; begin
 foreach f in array array['invoice_code_key(text)','invoice_link_hr_ok(text,text)','invoice_link_role(uuid)','invoice_link_whoami(jsonb)',
   'invoice_link_lines(jsonb)','invoice_link_data(jsonb)','invoice_link_save(jsonb)','invoice_link_retire(jsonb)','invoice_link_mark(jsonb)',
   'invoice_link_apply(jsonb)'] loop
  execute format('revoke all on function public.%s from public, anon, authenticated', f);
  execute format('grant execute on function public.%s to service_role', f);
 end loop;
end $$;

-- ================================================================ QuickBooks からすぐ（20261026090000・Moto 2026-10-18・UI案56）
-- The originals of this system's route are sent by the function from the connected Gmail right after they are queued (see the
-- migration for the whole description). invoice_settings_save and invoice_config above are the versions it leaves.

-- ---------------------------------------------------------------- 1) tables
create table if not exists public.invoice_gmail_auth(
 id integer primary key default 1 check (id = 1),
 account text,
 refresh_token text,
 scopes text[] not null default '{}',
 status text not null default 'none' check (status in ('none','ok','expired','denied','disconnected')),
 connected_at timestamptz,
 connected_by text,
 checked_at timestamptz,
 checked_by text,
 check_result jsonb,
 last_error text,
 problem_at timestamptz,
 updated_at timestamptz not null default now()
);

create table if not exists public.invoice_gmail_oauth(
 state_hash text primary key,
 verifier text not null,
 actor text not null,
 created_at timestamptz not null default now(),
 used_at timestamptz
);

create table if not exists public.invoice_qb_alerts(
 id uuid primary key default gen_random_uuid(),
 key text not null unique,
 kind text not null check (kind in ('first_sent','unknown','error_final','content_changed','backlog','auth','intake_error','rename_error','app_receipt_correction','app_receipt_not_sent')),
 data jsonb not null default '{}',
 app boolean not null default true,
 email_state text not null default 'pending' check (email_state in ('pending','sending','sent','failed','skipped','off')),
 email_tries integer not null default 0,
 email_at timestamptz,
 line_state text not null default 'pending' check (line_state in ('pending','sending','sent','failed','skipped','off')),
 line_tries integer not null default 0,
 line_at timestamptz,
 created_at timestamptz not null default now()
);
create index if not exists invoice_qb_alerts_created on public.invoice_qb_alerts(created_at desc);

alter table public.invoice_qb_outbox add column if not exists gmail_checked_at timestamptz;
alter table public.invoice_qb_outbox add column if not exists gmail_checks integer not null default 0;

do $$ declare t text; begin
 foreach t in array array['invoice_gmail_auth','invoice_gmail_oauth','invoice_qb_alerts'] loop
  execute format('alter table public.%I enable row level security', t);
  execute format('revoke all on public.%I from public, anon, authenticated', t);
  execute format('grant select, insert, update on public.%I to service_role', t);
 end loop;
end $$;
grant delete on public.invoice_gmail_oauth to service_role;

insert into public.invoice_settings(key, value) values ('qb_notify', jsonb_build_object('app', true, 'email', true, 'line', true))
on conflict (key) do nothing;



-- ---------------------------------------------------------------- 3) the Gmail connection
-- What a screen may know about the connection: never the token.
create function public.invoice_gmail_public(p jsonb) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select jsonb_build_object('status', coalesce(g.status, 'none'), 'account', g.account,
  'from', nullif(public.invoice_setting('qb')->>'from', ''),
  'from_ok', g.account is not null and lower(g.account) = lower(coalesce(public.invoice_setting('qb')->>'from', '')),
  'send_scope', coalesce(g.scopes @> array['https://www.googleapis.com/auth/gmail.send'], false),
  'read_scope', coalesce(g.scopes @> array['https://www.googleapis.com/auth/gmail.readonly'], false),
  'connected_at', g.connected_at, 'connected_by', g.connected_by, 'checked_at', g.checked_at, 'checked_by', g.checked_by,
  'check_result', g.check_result, 'last_error', g.last_error, 'problem_at', g.problem_at)
 from (select 1) one left join public.invoice_gmail_auth g on g.id = 1;
$$;

-- A connection begins (CEO・GM, decision 3A): the state's hash and the PKCE verifier are kept ten minutes, for one use.
create function public.invoice_gmail_start(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid; v_from text := nullif(public.invoice_setting('qb')->>'from', '');
begin
 perform public.invoice_require(actor, array['ceo','gm']);
 if v_from is null then raise exception 'from_not_set'; end if;
 if coalesce(p->>'state_hash','') !~ '^[0-9a-f]{64}$' or length(coalesce(p->>'verifier','')) not between 43 and 128 then raise exception 'bad_value'; end if;
 delete from public.invoice_gmail_oauth where created_at < now() - interval '1 day';
 insert into public.invoice_gmail_oauth(state_hash, verifier, actor) values(p->>'state_hash', p->>'verifier', actor::text);
 return jsonb_build_object('from', v_from);
end $$;

-- Google came back with the state: it is taken (once, within ten minutes) and gives the verifier and who began.
create function public.invoice_gmail_take(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare o public.invoice_gmail_oauth;
begin
 update public.invoice_gmail_oauth set used_at=now()
 where state_hash=p->>'state_hash' and used_at is null and created_at > now() - interval '10 minutes'
 returning * into o;
 if o.state_hash is null then raise exception 'bad_state'; end if;
 return jsonb_build_object('actor', o.actor, 'verifier', o.verifier);
end $$;

-- The connection is kept only for the account named qb.from, with both scopes; the one who began must still be CEO or GM.
create function public.invoice_gmail_save(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid; v_from text := nullif(public.invoice_setting('qb')->>'from', '');
 v_scopes text[] := coalesce(array(select jsonb_array_elements_text(case when jsonb_typeof(p->'scopes')='array' then p->'scopes' else '[]'::jsonb end)), '{}');
begin
 perform public.invoice_require(actor, array['ceo','gm']);
 if v_from is null then raise exception 'from_not_set'; end if;
 if lower(coalesce(p->>'account','')) <> lower(v_from) then raise exception 'wrong_account'; end if;
 if not (v_scopes @> array['https://www.googleapis.com/auth/gmail.send','https://www.googleapis.com/auth/gmail.readonly']) then raise exception 'scope_missing'; end if;
 if coalesce(p->>'refresh_token','') = '' then raise exception 'bad_value'; end if;
 insert into public.invoice_gmail_auth(id, account, refresh_token, scopes, status, connected_at, connected_by, checked_at, checked_by, check_result, last_error, problem_at, updated_at)
 values(1, p->>'account', p->>'refresh_token', v_scopes, 'ok', now(), actor::text, now(), actor::text, p->'check_result', null, null, now())
 on conflict(id) do update set account=excluded.account, refresh_token=excluded.refresh_token, scopes=excluded.scopes, status='ok',
  connected_at=now(), connected_by=excluded.connected_by, checked_at=now(), checked_by=excluded.checked_by, check_result=excluded.check_result,
  last_error=null, problem_at=null, updated_at=now();
 perform public.invoice_event(null, null, actor::text, 'gmail_connected', jsonb_build_object('account', p->>'account'));
 return public.invoice_gmail_public('{}'::jsonb);
end $$;

-- For the function only (service role): the token to send with.
create function public.invoice_gmail_creds(p jsonb) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select jsonb_build_object('account', g.account, 'refresh_token', g.refresh_token, 'status', g.status, 'scopes', to_jsonb(g.scopes),
  'from', nullif(public.invoice_setting('qb')->>'from', ''))
 from public.invoice_gmail_auth g where g.id = 1 and g.refresh_token is not null;
$$;

-- A check's result (a person's 確かめる) or a problem the function met (the permission taken back, a scope refused).
create function public.invoice_gmail_mark(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare g public.invoice_gmail_auth; s text := p->>'status';
begin
 select * into g from public.invoice_gmail_auth where id=1 for update;
 if g.id is null or g.refresh_token is null then return jsonb_build_object('ok', false); end if;
 if s is not null and s not in ('ok','expired','denied') then raise exception 'bad_state'; end if;
 if nullif(p->>'actor','') is not null then perform public.invoice_require((p->>'actor')::uuid, array['ceo','gm']); end if;
 update public.invoice_gmail_auth set status=coalesce(s, status), last_error=case when p ? 'error' then left(p->>'error', 200) else last_error end,
  problem_at=case when s in ('expired','denied') and g.status = 'ok' then now() when s = 'ok' then null else problem_at end,
  checked_at=case when p ? 'check_result' then now() else checked_at end, checked_by=case when p ? 'check_result' then coalesce(p->>'actor', 'worker') else checked_by end,
  check_result=case when p ? 'check_result' then p->'check_result' else check_result end, updated_at=now()
 where id=1;
 if s is not null and s <> g.status then perform public.invoice_event(null, null, coalesce(nullif(p->>'actor',''), 'worker'), 'gmail_'||s, jsonb_build_object('error', left(p->>'error', 200))); end if;
 return jsonb_build_object('ok', true, 'changed', s is not null and s <> g.status);
end $$;

-- 切る (CEO・GM): the token is forgotten here. Nothing asks Google to take it back (the Drive connection may share the grant).
create function public.invoice_gmail_disconnect(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid;
begin
 perform public.invoice_require(actor, array['ceo','gm']);
 update public.invoice_gmail_auth set refresh_token=null, status='disconnected', last_error=null, updated_at=now() where id=1;
 perform public.invoice_event(null, null, actor::text, 'gmail_disconnected', '{}');
 return public.invoice_gmail_public('{}'::jsonb);
end $$;

-- ---------------------------------------------------------------- 4) one send
-- Rows of this system ready to be reserved (the function starts Gmail only when there is one), while this system is the sender and
-- the Gmail connection is good: with the route given back or the permission taken back, nothing is reserved and the rows wait
-- (their tries are not used up). A person's つなぎ直す or 確かめる sets the connection good again.
create function public.invoice_qb_has_due(p jsonb) returns boolean
language sql stable security invoker set search_path=public,pg_temp as $$
 select coalesce(public.invoice_setting('qb')->>'route', '') = 'invoice-intake'
  and exists(select 1 from public.invoice_gmail_auth where id=1 and status='ok' and refresh_token is not null)
  and exists(select 1 from public.invoice_qb_outbox where route='invoice-intake' and state in ('pending','error') and (next_at is null or next_at<=now()) and attempts < public.invoice_qb_max_tries());
$$;

-- What a reserved row is sent as, with the settings read again (enabled, the address, the start, the rename, the sender).
-- why: not_reserved (another sender has it, or the reservation is gone) · qb_off · route_changed · to_changed · before_since ·
-- not_posted · rename_waiting · content_changed (the database already knows a new content) · gmail_not_ok · sender_mismatch.
-- route_changed and gmail_not_ok let the row go (invoice_qb_release: it waits, the try is not counted).
create function public.invoice_qb_send_context(p jsonb) returns jsonb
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

-- Just before sending: the reservation is still this sender's and young enough to send and record within the 15 minutes
-- (13 minutes are left at most for the reading before), and the row, the original and the settings are what was read.
create function public.invoice_qb_send_check(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare o public.invoice_qb_outbox; f public.invoice_files; c jsonb;
begin
 select * into o from public.invoice_qb_outbox where id=(p->>'id')::uuid;
 if o.id is null or o.state <> 'sending' or o.reserved_by is distinct from p->>'owner' then return jsonb_build_object('ok', false, 'why', 'not_reserved'); end if;
 if o.reserved_at < now() - interval '13 minutes' then return jsonb_build_object('ok', false, 'why', 'reservation_expired'); end if;
 select * into f from public.invoice_files where id=o.file_id;
 if o.sha256 is distinct from p->>'sha256' or o.attempt_key is distinct from p->>'attempt_key' or f.drive_file_id is distinct from p->>'drive_file_id' then
  return jsonb_build_object('ok', false, 'why', 'row_changed');
 end if;
 c := public.invoice_qb_send_context(jsonb_build_object('id', o.id, 'owner', p->>'owner'));
 if not (c->>'ok')::boolean then return c; end if;
 return jsonb_build_object('ok', true);
end $$;

-- A reserved row let go without a try (the route was given back, the connection is no longer good, Gmail refused the permission):
-- it waits as before, its try is not counted. Only the sender that holds the reservation lets it go. One asked to stop because its
-- reconciliation was taken back (B-3) is set aside (cancelled 'recon_cancelled') instead.
create function public.invoice_qb_release(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare o public.invoice_qb_outbox;
begin
 update public.invoice_qb_outbox set state=case when stop_requested_at is not null then 'cancelled' else 'pending' end,
  attempts=greatest(attempts-1, 0), reserved_by=null, reserved_at=null,
  last_error=case when stop_requested_at is not null then 'recon_cancelled' else left(p->>'error', 300) end, next_at=null, updated_at=now()
 where id=(p->>'id')::uuid and state='sending' and reserved_by is not distinct from p->>'owner'
 returning * into o;
 if o.id is null then return jsonb_build_object('ok', false); end if;
 if o.state = 'cancelled' then
  perform public.invoice_event(null, o.file_id, 'worker', 'qb_cancelled', jsonb_build_object('why', 'recon_cancelled', 'outbox_id', o.id, 'error', left(p->>'error', 300)));
 else
  perform public.invoice_event(null, o.file_id, 'worker', 'qb_released', jsonb_build_object('error', left(p->>'error', 300)));
 end if;
 return jsonb_build_object('ok', true);
end $$;

-- For 確かめる: the newest original already sent to this address (the forwarder before's first; with or without a Gmail ID),
-- to look it up in the sent mail the way every send does before sending (the search is checked on real mail before the switch).
create function public.invoice_qb_probe_row(p jsonb) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select to_jsonb(x) from (
  select o.id, o.route, o.sha256, o.to_address, o.attempt_key, o.message_id, o.sent_at, f.drive_file_id, f.current_name,
   (select v.size_bytes from public.invoice_file_versions v where v.file_id=f.id and v.sha256=o.sha256 limit 1) size
  from public.invoice_qb_outbox o join public.invoice_files f on f.id=o.file_id
  where o.state='sent' and o.route in ('external','invoice-intake') and o.to_address = public.invoice_setting('qb')->>'to'
  order by (o.route = 'external') desc, o.sent_at desc nulls last limit 1) x;
$$;

-- The Drive bytes are not the content that was posted and queued: the row is set aside (nothing was sent) and the original is
-- checked again soon (a new content goes to review as before). A person is told (content_changed).
create function public.invoice_qb_content_changed(p jsonb) returns jsonb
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

-- Unknown sends of this system looked for in the sent mail: after 15 minutes, then 30, 60 … (six times at most).
create function public.invoice_qb_unknown_due(p jsonb) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select coalesce(jsonb_agg(to_jsonb(x)), '[]') from (
  select o.id, o.sha256, o.to_address, o.attempt_key, f.drive_file_id, f.current_name,
   (select v.size_bytes from public.invoice_file_versions v where v.file_id=f.id and v.sha256=o.sha256 limit 1) size
  from public.invoice_qb_outbox o join public.invoice_files f on f.id=o.file_id
  where o.route='invoice-intake' and o.state='unknown' and o.gmail_checks < 6
   and coalesce(o.gmail_checked_at, o.updated_at) < now() - make_interval(mins => 15 * power(2, o.gmail_checks)::int)
  order by o.updated_at limit least(coalesce((p->>'limit')::int, 5), 20)) x;
$$;

create function public.invoice_qb_gmail_checked(p jsonb) returns void
language sql security invoker set search_path=public,pg_temp as $$
 update public.invoice_qb_outbox set gmail_checked_at=now(), gmail_checks=gmail_checks+1 where id=(p->>'id')::uuid and state='unknown';
$$;

-- One row for a person's 「Gmail の送信済みを調べる」 (accounting, 事務Crew, GM, CEO; decision 4A).
create function public.invoice_qb_row(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid;
begin
 perform public.invoice_require(actor, array['ceo','gm','office','office_crew']);
 return (select jsonb_build_object('id', o.id, 'state', o.state, 'route', o.route, 'sha256', o.sha256, 'to_address', o.to_address, 'attempt_key', o.attempt_key,
   'drive_file_id', f.drive_file_id, 'current_name', f.current_name,
   'size', (select v.size_bytes from public.invoice_file_versions v where v.file_id=f.id and v.sha256=o.sha256 limit 1))
  from public.invoice_qb_outbox o join public.invoice_files f on f.id=o.file_id where o.id=(p->>'id')::uuid);
end $$;

-- ---------------------------------------------------------------- 5) the 取込状況 card
-- monitor: the forwarder before reads it with its own key (the function decides that; a person's call is always checked).
create function public.invoice_qb_status(p jsonb) returns jsonb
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

-- ---------------------------------------------------------------- 6) notices to Moto
-- The app's copy: the 50 latest notices meant for the app (the app only reads it; app_state is readable with the app's key, so it
-- carries names, counts and times only).
create function public.invoice_qb_alerts_publish(p jsonb) returns void
language sql security invoker set search_path=public,pg_temp as $$
 insert into public.app_state(key, value, updated_at)
 values('invoice_qb_alerts', jsonb_build_object('v', 1, 'at', now(), 'rows', (select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'kind', a.kind, 'data', a.data, 'at', a.created_at) order by a.created_at desc), '[]')
   from (select * from public.invoice_qb_alerts where app order by created_at desc limit 50) a)), now())
 on conflict(key) do update set value=excluded.value, updated_at=excluded.updated_at;
$$;

-- A notice, made once (its key). A channel turned off is marked so and never delivered.
create function public.invoice_qb_alert_put(p jsonb) returns boolean
language plpgsql security invoker set search_path=public,pg_temp as $$
declare n jsonb := public.invoice_setting('qb_notify'); v_id uuid;
begin
 insert into public.invoice_qb_alerts(key, kind, data, app, email_state, line_state)
 values(p->>'key', p->>'kind', coalesce(p->'data', '{}'), coalesce((n->>'app')::boolean, true),
  case when coalesce((n->>'email')::boolean, true) then 'pending' else 'off' end, case when coalesce((n->>'line')::boolean, true) then 'pending' else 'off' end)
 on conflict(key) do nothing returning id into v_id;
 if v_id is null then return false; end if;
 perform public.invoice_qb_alerts_publish('{}'::jsonb);
 return true;
end $$;

-- Looks for what to tell, from the moment this system took over (qb.route_since). Each notice once:
-- first_sent (the first mail this system sent itself), unknown (each time a row becomes unknown), error_final (a row that used its
-- five tries), backlog (once a Hawaii day: something of this system waiting more than 30 minutes, or unknown or stopped for 12 hours,
-- or the forwarder before still has rows after 3 hours), intake_error and rename_error (an original that failed three times).
create function public.invoice_qb_alert_scan(p jsonb) returns jsonb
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

-- Notices to deliver on one channel (each claimed by one run; three tries).
create function public.invoice_qb_alert_claim(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare ch text := p->>'channel'; r jsonb;
begin
 if ch = 'email' then
  with c as (select id from public.invoice_qb_alerts where email_state='pending' or (email_state='sending' and email_at < now() - interval '10 minutes' and email_tries < 3)
             order by created_at limit least(coalesce((p->>'limit')::int, 10), 20) for update skip locked),
   u as (update public.invoice_qb_alerts a set email_state='sending', email_tries=email_tries+1, email_at=now() from c where a.id=c.id
         returning a.id, a.kind, a.data, a.created_at, a.email_tries tries)
  select coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'kind', u.kind, 'data', u.data, 'created_at', u.created_at, 'tries', u.tries) order by u.created_at), '[]') into r from u;
 elsif ch = 'line' then
  with c as (select id from public.invoice_qb_alerts where line_state='pending' or (line_state='sending' and line_at < now() - interval '10 minutes' and line_tries < 3)
             order by created_at limit least(coalesce((p->>'limit')::int, 10), 20) for update skip locked),
   u as (update public.invoice_qb_alerts a set line_state='sending', line_tries=line_tries+1, line_at=now() from c where a.id=c.id
         returning a.id, a.kind, a.data, a.created_at, a.line_tries tries)
  select coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'kind', u.kind, 'data', u.data, 'created_at', u.created_at, 'tries', u.tries) order by u.created_at), '[]') into r from u;
 else raise exception 'bad_value';
 end if;
 return r;
end $$;

create function public.invoice_qb_alert_done(p jsonb) returns void
language plpgsql security invoker set search_path=public,pg_temp as $$
declare s text := p->>'state';
begin
 if s not in ('sent','failed','skipped','pending') then raise exception 'bad_state'; end if;
 if p->>'channel' = 'email' then
  update public.invoice_qb_alerts set email_state=case when s='pending' and email_tries >= 3 then 'failed' else s end, email_at=now() where id=(p->>'id')::uuid and email_state='sending';
 elsif p->>'channel' = 'line' then
  update public.invoice_qb_alerts set line_state=case when s='pending' and line_tries >= 3 then 'failed' else s end, line_at=now() where id=(p->>'id')::uuid and line_state='sending';
 else raise exception 'bad_value';
 end if;
end $$;

-- The LINE group of 本部業務連絡 (the operations bot's finance route, decision 1A), when the bot is set up and the group enabled.
create function public.invoice_line_route(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare cfg jsonb; ok boolean;
begin
 if to_regclass('public.bot_settings') is null or to_regclass('public.bot_groups') is null then return null; end if;
 execute 'select value from public.bot_settings where key = $1' into cfg using 'morning_summary';
 if cfg is null or coalesce(cfg->'routes'->'finance'->>'group_id', '') !~* '^C[a-f0-9]{32}$' then return null; end if;
 execute 'select exists(select 1 from public.bot_groups where group_id = $1 and enabled)' into ok using cfg->'routes'->'finance'->>'group_id';
 if not ok then return null; end if;
 return jsonb_build_object('group_id', cfg->'routes'->'finance'->>'group_id', 'label', cfg->'routes'->'finance'->>'label');
end $$;

do $$ declare f text; begin
 foreach f in array array['invoice_gmail_public(jsonb)','invoice_gmail_start(jsonb)','invoice_gmail_take(jsonb)','invoice_gmail_save(jsonb)',
   'invoice_gmail_creds(jsonb)','invoice_gmail_mark(jsonb)','invoice_gmail_disconnect(jsonb)','invoice_qb_has_due(jsonb)','invoice_qb_send_context(jsonb)',
   'invoice_qb_send_check(jsonb)','invoice_qb_content_changed(jsonb)','invoice_qb_unknown_due(jsonb)','invoice_qb_gmail_checked(jsonb)','invoice_qb_row(jsonb)',
   'invoice_qb_status(jsonb)','invoice_qb_alerts_publish(jsonb)','invoice_qb_alert_put(jsonb)','invoice_qb_alert_scan(jsonb)','invoice_qb_alert_claim(jsonb)',
   'invoice_qb_alert_done(jsonb)','invoice_line_route(jsonb)','invoice_qb_release(jsonb)','invoice_qb_probe_row(jsonb)'] loop
  execute format('revoke all on function public.%s from public, anon, authenticated', f);
  execute format('grant execute on function public.%s to service_role', f);
 end loop;
end $$;

-- ================================================================ 確認済み＝人の反映か照合済み（20261029100000・Moto 2026-10-29）
-- invoice_purchase_month は上で置き換え済み（経理の確認＝人が反映したもの・または照合済み。QuickBooks は条件にしない）。
-- 置き換える前の集計を残す表（サーバーだけ）。本番では migration が今の invoice_purchase_published を 1 回だけ写す。
create table if not exists public.invoice_purchase_snapshots(
 id bigint generated always as identity primary key,
 taken_at timestamptz not null default now(),
 reason text not null,
 ym text not null,
 hash text,
 published_at timestamptz,
 checked_at timestamptz,
 closed boolean,
 summary jsonb,
 lines jsonb,
 inputs text
);
alter table public.invoice_purchase_snapshots enable row level security;
revoke all on public.invoice_purchase_snapshots from public, anon, authenticated;
grant select, insert on public.invoice_purchase_snapshots to service_role;
revoke update, delete, truncate on public.invoice_purchase_snapshots from service_role;

-- ================================================================ 仕入れの単価を比べる（20261103090000・10/30 の依頼 ②）
-- 経理が確認した invoice の明細の単価を、同じ店・業者・食材・規格・仕入単位で、1 LB・1 L・1 個（または入数の単位）あたりに直して比べる。
-- アプリが読む行（app_state 'invoice_purchase_prices'・'invoice_purchase_prices_alerts'）を書くだけ（invoice・明細・単価の記録は変えない）。
-- (CT is not taken as a piece: on food invoices it is often a carton. FL OZ and DZ are not measures here.)
-- One line's unit price per a common unit: {"v": price, "u": "LB" | "L" | "EA" | count unit, "by": "base" | "count" | "unit"}, or null.
create function public.invoice_price_cmp(p_ppp numeric, p_pc numeric, p_cu text, p_pb numeric, p_bu text, p_pu text) returns jsonb
language plpgsql immutable security invoker set search_path=public,pg_temp as $$
declare u text := lower(btrim(normalize(coalesce(p_pu, ''), NFKC))); cu text := btrim(coalesce(p_cu, ''));
begin
 -- the mapping's spec gives a base unit (g, ml, ea): per 1 LB, 1 L or 1 piece
 if p_pb is not null and p_pb > 0 then
  if p_bu = 'g' then return jsonb_build_object('v', round(p_pb * 453.59237, 6), 'u', 'LB', 'by', 'base'); end if;
  if p_bu = 'ml' then return jsonb_build_object('v', round(p_pb * 1000, 6), 'u', 'L', 'by', 'base'); end if;
  if p_bu = 'ea' then return jsonb_build_object('v', round(p_pb, 6), 'u', 'EA', 'by', 'base'); end if;
 end if;
 -- the mapping says how many count units a purchase unit holds (12 bags a case): per one of them
 if p_pc is not null and p_pc > 0 and cu <> '' then
  return jsonb_build_object('v', round(p_pc, 6), 'u', upper(cu), 'by', 'count');
 end if;
 if p_ppp is null or p_ppp <= 0 then return null; end if;
 -- no spec: the purchase unit itself, when it is a measure
 u := rtrim(u, '.');
 if u in ('lb','lbs','#','pound','pounds') then return jsonb_build_object('v', round(p_ppp, 6), 'u', 'LB', 'by', 'unit'); end if;
 if u in ('kg','kgs','kilo') then return jsonb_build_object('v', round(p_ppp * 0.45359237, 6), 'u', 'LB', 'by', 'unit'); end if;
 if u in ('g','gr','gram','grams') then return jsonb_build_object('v', round(p_ppp * 453.59237, 6), 'u', 'LB', 'by', 'unit'); end if;
 if u in ('oz','ounce') then return jsonb_build_object('v', round(p_ppp * 16, 6), 'u', 'LB', 'by', 'unit'); end if;
 if u in ('l','lt','ltr','liter','litre') then return jsonb_build_object('v', round(p_ppp, 6), 'u', 'L', 'by', 'unit'); end if;
 if u in ('ml','cc') then return jsonb_build_object('v', round(p_ppp * 1000, 6), 'u', 'L', 'by', 'unit'); end if;
 if u in ('gal','gallon') then return jsonb_build_object('v', round(p_ppp / 3.785411784, 6), 'u', 'L', 'by', 'unit'); end if;
 if u in ('qt','quart') then return jsonb_build_object('v', round(p_ppp / 0.946352946, 6), 'u', 'L', 'by', 'unit'); end if;
 if u in ('ea','each','pc','pcs','piece','count','個','本') then return jsonb_build_object('v', round(p_ppp, 6), 'u', 'EA', 'by', 'unit'); end if;
 return null;
end $$;

-- What the app shows (read only). One group = store × vendor × product × spec × purchase unit; its last 6 confirmed prices (newest
-- first) and the comparison of the newest invoice with the one before it. Window functions only (one pass over the rows, no
-- per-group scans), so it stays quick as the history grows.
-- Confirmed lines with a product but no price record (catch weight, quantity / price unreadable, a quantity × price difference that
-- was accepted, a link not checked, ...) are not compared: a group made only of them is 「記録なし」(比較不可), and a group whose
-- newest purchase is such a line says so (nr / nrd), so an older price is never shown as the latest without a word.
create function public.invoice_price_compare_data() returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 with conf as materialized (
  -- accounting-confirmed invoices (the purchase summary's rule, 2026-10-29)
  select d.id, d.store_id, d.vendor_key, d.effective_date, d.invoice_no, d.vendor_name, f.drive_file_id
  from public.invoice_docs d join public.invoice_files f on f.id=d.file_id
  where d.status='posted' and d.doc_type='invoice' and d.recon_status<>'discrepancy'
   and (d.recon_status='reconciled' or (d.posted_mode='manual'
        and not exists(select 1 from jsonb_array_elements(d.reasons) r where r->>'code'='app_duplicate_candidate')))
 ),
 allr as (
  -- p: a confirmed price record
  select 'p'::text kind, h.id, h.store_id, h.vendor_key, h.ingredient_code, h.spec_key, h.purchase_unit, h.effective_date, h.invoice_no_norm, h.doc_id,
   h.price_per_purchase ppp, c.invoice_no, c.drive_file_id, c.vendor_name, l.page, l.qty, l.amount_cents,
   public.invoice_price_cmp(h.price_per_purchase, h.price_per_count, h.count_unit, h.price_per_base, h.base_unit, h.purchase_unit) cmp,
   h.store_id || '|' || h.vendor_key || '|' || h.ingredient_code || '|' || h.spec_key || '|' || h.purchase_unit k
  from public.invoice_price_history h join conf c on c.id=h.doc_id join public.invoice_lines l on l.id=h.line_id
  where h.status='active'
  union all
  -- u: a confirmed line with a product and no price record (catch weight, quantity or price unreadable, an accepted
  --    quantity × price difference, a link to check, ...): never compared, but never hidden either
  select 'u', null::bigint, c.store_id, c.vendor_key, l.ingredient_code, coalesce(nullif(im.spec_key, ''), l.spec_key, ''),
   coalesce(nullif(im.purchase_unit, ''), l.purchase_unit, ''), c.effective_date, null, c.id, l.unit_price, c.invoice_no, c.drive_file_id, c.vendor_name,
   l.page, l.qty, l.amount_cents, null::jsonb,
   c.store_id || '|' || c.vendor_key || '|' || l.ingredient_code || '|' || coalesce(nullif(im.spec_key, ''), l.spec_key, '') || '|'
    || coalesce(nullif(im.purchase_unit, ''), l.purchase_unit, '')
  from conf c join public.invoice_lines l on l.doc_id=c.id
  left join public.invoice_item_maps im on im.id=l.map_id and im.verified and im.retired_at is null
  where coalesce(l.ingredient_code, '') <> '' and coalesce(l.amount_cents, 0) > 0 and c.effective_date is not null and c.vendor_key is not null
   and c.effective_date >= (now() at time zone 'Pacific/Honolulu')::date - 400
   and not exists(select 1 from public.invoice_price_history h where h.line_id=l.id and h.status='active')
 ),
 r as (
  select a.*,
   row_number() over w rn,
   first_value(a.doc_id) over w last_doc,
   max(a.effective_date) filter (where a.kind='p') over (partition by a.k) last_p,
   -- the same product and spec twice on one invoice at different prices: the link is checked first
   (min(a.ppp) over (partition by a.k, a.kind, a.doc_id) <> max(a.ppp) over (partition by a.k, a.kind, a.doc_id)) two
  from allr a
  window w as (partition by a.k, a.kind order by a.effective_date desc, lpad(coalesce(a.invoice_no_norm, ''), 40, '0') desc, a.id desc nulls last, a.invoice_no desc)
 ),
 r2 as (   -- prn = 1: the newest row of another invoice than the newest (the price before)
  select r.*, row_number() over (partition by r.k, r.kind, r.doc_id <> r.last_doc order by r.rn) prn from r
 ),
 g as (   -- one pass: every group's newest price, the price before, its last 6 prices and the lines without a record
  select r2.k, bool_or(r2.kind='p') has_p,
   max(r2.effective_date) filter (where r2.kind='p') last_d, max(r2.effective_date) filter (where r2.kind='u') u_d,
   min(r2.store_id) store_id, min(r2.vendor_key) vendor_key, min(r2.ingredient_code) ingredient_code, min(r2.spec_key) spec_key, min(r2.purchase_unit) purchase_unit,
   (array_agg(r2.vendor_name order by r2.kind, r2.rn))[1] vendor_name,
   (array_agg(r2.cmp) filter (where r2.kind='p' and r2.rn=1))[1] ac,
   coalesce(bool_or(r2.two) filter (where r2.kind='p' and r2.rn=1), false) a_two,
   (array_agg(r2.id) filter (where r2.kind='p' and r2.doc_id<>r2.last_doc and r2.prn=1))[1] b_id,
   (array_agg(r2.effective_date) filter (where r2.kind='p' and r2.doc_id<>r2.last_doc and r2.prn=1))[1] b_d,
   (array_agg(r2.cmp) filter (where r2.kind='p' and r2.doc_id<>r2.last_doc and r2.prn=1))[1] bc,
   coalesce(bool_or(r2.two) filter (where r2.kind='p' and r2.doc_id<>r2.last_doc and r2.prn=1), false) b_two,
   count(*) filter (where r2.kind='u' and r2.effective_date >= r2.last_p) nr_n,
   max(r2.effective_date) filter (where r2.kind='u' and r2.effective_date >= r2.last_p) nr_d,
   count(*) filter (where r2.kind='u') u_n,
   jsonb_agg(jsonb_build_object('d', r2.effective_date, 'inv', r2.invoice_no, 'id', r2.doc_id, 'f', r2.drive_file_id, 'pg', r2.page,
     'q', r2.qty, 'amt', r2.amount_cents, 'ppp', r2.ppp, 'v', (r2.cmp->>'v')::numeric, 'u', r2.cmp->>'u', 'two', r2.two) order by r2.rn)
     filter (where r2.kind='p' and r2.rn <= 6) obs,
   jsonb_agg(jsonb_build_object('d', r2.effective_date, 'inv', r2.invoice_no, 'id', r2.doc_id, 'f', r2.drive_file_id, 'pg', r2.page,
     'q', r2.qty, 'amt', r2.amount_cents, 'ppp', r2.ppp, 'nr', true) order by r2.rn)
     filter (where r2.kind='u' and r2.rn <= 6) uobs
  from r2 group by r2.k
 ),
 st as (
  select g.*,
   case
    when not g.has_p then 'not_recorded'
    when g.a_two or g.b_two then 'check_link'
    when g.ac is null then 'no_spec'
    when g.b_id is null then 'first'
    when g.bc is null then 'no_spec'
    when g.bc->>'u' is distinct from g.ac->>'u' then 'unit_changed'
    when abs((g.ac->>'v')::numeric / nullif((g.bc->>'v')::numeric, 0) - 1) > 0.5 then 'check_jump'
    when abs((g.ac->>'v')::numeric - (g.bc->>'v')::numeric) < 0.000001 then 'same'
    when (g.ac->>'v')::numeric > (g.bc->>'v')::numeric then 'up'
    else 'down' end status,
   coalesce(g.last_d, g.u_d) d
  from g
  -- the groups with a confirmed purchase in the last 13 months
  where coalesce(g.last_d, g.u_d) >= (now() at time zone 'Pacific/Honolulu')::date - 400
 )
 select jsonb_build_object('v', 1, 'rule', 'confirmed_unit_price',
  'stats', (select jsonb_build_object('groups', count(*),
    'up', count(*) filter (where status='up'), 'down', count(*) filter (where status='down'),
    'check_jump', count(*) filter (where status='check_jump'), 'check_link', count(*) filter (where status='check_link'),
    'no_spec', count(*) filter (where status in ('no_spec','unit_changed')), 'unit_changed', count(*) filter (where status='unit_changed'),
    'not_recorded', count(*) filter (where status='not_recorded'), 'not_recorded_lines', coalesce(sum(u_n), 0),
    -- prices of posted invoices accounting has not confirmed yet (not compared; they come in once confirmed)
    'waiting', (select count(*) from public.invoice_price_history h join public.invoice_docs d on d.id=h.doc_id
                 where h.status='active' and d.status='posted' and h.doc_id not in (select c.id from conf c))) from st),
  'groups', coalesce((select jsonb_agg(case when st.status='not_recorded' then
       jsonb_build_object('k', st.k, 's', st.store_id, 'vk', st.vendor_key, 'vn', st.vendor_name, 'c', st.ingredient_code,
        'sp', st.spec_key, 'pu', st.purchase_unit, 'st', st.status, 'd', st.d, 'nr', st.u_n, 'nrd', st.u_d, 'obs', st.uobs)
     else jsonb_build_object(
       'k', st.k, 's', st.store_id, 'vk', st.vendor_key, 'vn', st.vendor_name, 'c', st.ingredient_code,
       'sp', st.spec_key, 'pu', st.purchase_unit, 'st', st.status, 'd', st.d,
       'u', st.ac->>'u', 'by', st.ac->>'by', 'v', (st.ac->>'v')::numeric,
       'pd', st.b_d, 'pv', case when st.bc->>'u' = st.ac->>'u' then (st.bc->>'v')::numeric end,
       'dv', case when st.status in ('up','down','same','check_jump') then round((st.ac->>'v')::numeric - (st.bc->>'v')::numeric, 6) end,
       'pct', case when st.status in ('up','down','same','check_jump') then round(100 * ((st.ac->>'v')::numeric / nullif((st.bc->>'v')::numeric, 0) - 1), 1) end,
       'nr', nullif(st.nr_n, 0), 'nrd', st.nr_d, 'obs', st.obs) end
     order by st.d desc, st.k) from st), '[]'::jsonb));
$$;

-- Writes the rows the app reads when what they show changed (or p.force). Never touches anything else. One at a time.
--   invoice_purchase_prices         : every group with its last prices (the 仕入分析 tab reads it when opened)
--   (invoice_purchase_prices_alerts, the small row of the 価格変動アラート, was given up: 20270111090000, Moto 2026-12-24)
create function public.invoice_price_compare_publish(p jsonb) returns jsonb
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

revoke all on function public.invoice_price_cmp(numeric, numeric, text, numeric, text, text) from public, anon, authenticated;
revoke all on function public.invoice_price_compare_data() from public, anon, authenticated;
revoke all on function public.invoice_price_compare_publish(jsonb) from public, anon, authenticated;
grant execute on function public.invoice_price_cmp(numeric, numeric, text, numeric, text, text) to service_role;
grant execute on function public.invoice_price_compare_data() to service_role;
grant execute on function public.invoice_price_compare_publish(jsonb) to service_role;

-- ================================================================ 照合済みの invoice が QuickBooks へ（20261216090000・B-3）
-- 照合の保存で QuickBooks の転送を頼む（同じ条件）。いくつかの原本を 1 つにした invoice は、このシステムが送るとき 1 通・1 つの PDF。
-- 送る前にやめた行は人が「もう一度送る」まで同じ鍵をふさぐ。画面の 6 つの状態・照合済みで未転送の一覧。
alter table public.invoice_qb_outbox add column if not exists parts jsonb;
-- When a reconciliation is taken back while its send is reserved (sending) or its outcome is unknown: the send stops at its next
-- check if it has not gone (invoice_qb_send_context: recon_cancelled), and a failure or a person's "send again" sets it aside
-- instead of waiting it again (invoice_qb_result, invoice_qb_release). Cleared when the invoice is reconciled again.
alter table public.invoice_qb_outbox add column if not exists stop_requested_at timestamptz;
-- Looking an original or a content up in the ledger is one index lookup (the states on the screen ask it for every invoice shown).
create index if not exists invoice_qb_outbox_file on public.invoice_qb_outbox(file_id);
create index if not exists invoice_qb_outbox_sha on public.invoice_qb_outbox(sha256);
create index if not exists invoice_qb_outbox_parts on public.invoice_qb_outbox using gin (parts jsonb_path_ops) where parts is not null;

-- Every posted invoice that has pages merged into it (UI案50 5), with what one send of it is: its pages in order (file, content),
-- the key of their contents, and why it cannot be sent now (null: it can).
--   part_changed      : an original no longer holds the content the page was read from (it is read again first)
--   rename_waiting    : a page still waits for its name (日付_業者名_番号_pN)
--   part_already_sent : a page went to this address already (alone, or in another combination): a person records the rest (manual)
--   part_in_progress  : a page is waiting, being sent, failed or unknown in another row: settled first
-- invoice_qb_merges_of(heads): the same for the given head originals only (null: all). One invoice is read by its own original
-- (ready, send_context, reconcile, doc_states), so the screen and the worker do not read every invoice for each one (#217 routine
-- review: 3,000 invoices took about 25 s for 200 states). Each look into the ledger is one index lookup (sha256, or the pages).
create function public.invoice_qb_merges_of(p_heads uuid[]) returns table(head_file uuid, head_doc uuid, composite text, parts jsonb, why text)
language sql stable security invoker set search_path=public,pg_temp as $$
 with q as (select public.invoice_setting('qb')->>'to' qto),
 h as (
  -- two branches so that the plan of one head reads that head only (a generic plan of "heads is null or id = any(heads)" reads all)
  select f.id head_file, d0.id head_doc from public.invoice_files f
  join public.invoice_docs d0 on d0.file_id=f.id and d0.sha256=f.current_sha256 and d0.status='posted'
  where p_heads is not null and f.id = any(p_heads) and exists(select 1 from public.invoice_docs x where x.merged_into=d0.id)
  union all
  select f.id, d0.id from public.invoice_files f
  join public.invoice_docs d0 on d0.file_id=f.id and d0.sha256=f.current_sha256 and d0.status='posted'
  where p_heads is null and exists(select 1 from public.invoice_docs x where x.merged_into=d0.id)),
 pt as (
  select h.head_file, h.head_doc, x.file_id, x.sha256 psha, coalesce(x.part_no, 0) part_no, pf.current_sha256 fsha,
   public.invoice_rename_waiting(x.file_id) rw
  from h join public.invoice_docs x on x.id=h.head_doc or x.merged_into=h.head_doc
  join public.invoice_files pf on pf.id=x.file_id),
 g as (
  select pt.head_file, pt.head_doc,
   'multi-' || encode(sha256(convert_to(string_agg(pt.psha, ',' order by pt.part_no, pt.file_id), 'UTF8')), 'hex') composite,
   jsonb_agg(jsonb_build_object('file_id', pt.file_id, 'sha256', pt.psha, 'part_no', pt.part_no) order by pt.part_no, pt.file_id) parts,
   bool_or(pt.fsha is distinct from pt.psha) changed, bool_or(pt.rw) waiting, array_agg(pt.psha) shas
  from pt group by pt.head_file, pt.head_doc)
 select g.head_file, g.head_doc, g.composite, g.parts,
  case when g.changed then 'part_changed'
   when g.waiting then 'rename_waiting'
   when exists(select 1 from unnest(g.shas) z join public.invoice_qb_outbox o on o.sha256=z cross join q
       where o.state='sent' and o.to_address=q.qto and o.sha256 <> g.composite)
     or exists(select 1 from unnest(g.shas) z join public.invoice_qb_outbox o on o.parts @> jsonb_build_array(jsonb_build_object('sha256', z)) cross join q
       where o.parts is not null and o.state='sent' and o.to_address=q.qto and o.sha256 <> g.composite) then 'part_already_sent'
   when exists(select 1 from unnest(g.shas) z join public.invoice_qb_outbox o on o.sha256=z cross join q
       where o.state in ('pending','sending','error','unknown') and o.to_address=q.qto and o.sha256 <> g.composite)
     or exists(select 1 from unnest(g.shas) z join public.invoice_qb_outbox o on o.parts @> jsonb_build_array(jsonb_build_object('sha256', z)) cross join q
       where o.parts is not null and o.state in ('pending','sending','error','unknown') and o.to_address=q.qto and o.sha256 <> g.composite) then 'part_in_progress'
  end
 from g;
$$;

create function public.invoice_qb_merges() returns table(head_file uuid, head_doc uuid, composite text, parts jsonb, why text)
language sql stable security invoker set search_path=public,pg_temp as $$
 select * from public.invoice_qb_merges_of(null);
$$;

-- Whether an original can be queued now, and what as: {sha256, parts, doc_id} or {why}. The same conditions for the worker's
-- candidates, a posting, a reconciliation and a person's retry (Moto 2026-10-12: posted, then renamed).
create function public.invoice_qb_ready(p_file uuid) returns jsonb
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

-- For the screen (照合 and the invoice): each invoice's QuickBooks send in six words. A mail Gmail accepted is 'sent' (送信済み),
-- never "registered in QuickBooks" (QuickBooks' own reading is not seen here).
--   not_sent (未転送, with why) · queued (転送待ち) · sending (処理中) · sent (転送成功) · failed (転送失敗) · unknown (結果確認待ち)
create function public.invoice_qb_doc_states(p jsonb) returns jsonb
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

-- 「もう一度送る」 (accounting, 事務Crew, GM, CEO): only a send known not to have gone. A failed try of this system (error, also one
-- stopped at five tries) gets one more; a row taken back before sending (content_changed, merge_changed, recon_cancelled) waits
-- again when the invoice is still the same and ready now. An unknown result is looked up first (qb_lookup / qb_resolve); a sent
-- row is never sent again; the old route's rows are its own.
create function public.invoice_qb_retry(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid; o public.invoice_qb_outbox; rd jsonb; q jsonb := public.invoice_setting('qb');
begin
 perform public.invoice_require(actor, array['ceo','gm','office','office_crew']);
 select * into o from public.invoice_qb_outbox where id=(p->>'id')::uuid for update;
 if o.id is null then raise exception 'not_found'; end if;
 if o.state = 'error' and o.route = 'invoice-intake' then
  update public.invoice_qb_outbox set attempts=least(attempts, 4), next_at=null, updated_at=now() where id=o.id;
 elsif o.state = 'cancelled' and o.last_error in ('content_changed','merge_changed','recon_cancelled') then
  rd := public.invoice_qb_ready(o.file_id);
  -- not sent again now: the answer says why (the screen shows it); nothing is changed
  if rd ? 'why' then return jsonb_build_object('ok', false, 'why', rd->>'why'); end if;
  if 'qb-' || (rd->>'sha256') || '-' || md5(q->>'to') is distinct from o.attempt_key then return jsonb_build_object('ok', false, 'why', 'changed'); end if;
  -- stopped by taking the reconciliation back: sent again only once it is reconciled again (reconciling again also waits it again itself)
  if o.last_error = 'recon_cancelled' and (select x.recon_status from public.invoice_docs x where x.id=(rd->>'doc_id')::uuid) is distinct from 'reconciled' then
   return jsonb_build_object('ok', false, 'why', 'not_reconciled');
  end if;
  update public.invoice_qb_outbox set state='pending', route=q->>'route', attempts=least(attempts, 4), reserved_by=null, reserved_at=null,
   next_at=null, last_error=null, stop_requested_at=null, updated_at=now() where id=o.id;
 else raise exception 'invalid_state';
 end if;
 perform public.invoice_event(null, o.file_id, actor::text, 'qb_retry', jsonb_build_object('outbox_id', o.id, 'from', o.state, 'why', o.last_error));
 return jsonb_build_object('ok', true);
end $$;

-- 照合済みだが未転送 (B-3-4): reconciled invoices with no send recorded to this address, each with its ledger history and why.
-- confirmed: the reason is in the data (the start, the route, waiting, stopped, taken back, merged, a person's check pending).
-- confirmed=false: nothing in the ledger explains it (it may have gone by the forwarder before, outside this ledger): the sent mail is
-- looked up before anything is sent (the regular path does it), never sent again only because no row is here.
create function public.invoice_qb_unsent(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid; q jsonb := public.invoice_setting('qb'); v_from date; v_limit int;
begin
 perform public.invoice_require(actor, array['ceo','gm','office','office_crew']);
 v_from := coalesce(nullif(p->>'from','')::date, (public.invoice_qb_since_at() at time zone 'Pacific/Honolulu')::date, (now() at time zone 'Pacific/Honolulu')::date - 90);
 v_limit := least(greatest(coalesce(nullif(p->>'limit','')::int, 200), 1), 500);
 return (with docs as (
   select d.id, d.file_id, d.store_id, d.vendor_name, d.vendor_raw, d.invoice_no, d.invoice_date, d.total_cents, d.recon_by, d.recon_at, d.version, d.sha256,
    f.drive_file_id, f.current_name, f.source, f.drive_created_at,
    array(select x.sha256 from public.invoice_docs x where x.id=d.id or x.merged_into=d.id) shas,
    (select count(*) from public.invoice_docs x where x.merged_into=d.id) npages
   from public.invoice_docs d join public.invoice_files f on f.id=d.file_id
   where d.status='posted' and d.recon_status='reconciled' and d.recon_at >= (v_from::timestamp at time zone 'Pacific/Honolulu')),
  -- a page is in QuickBooks when a sent row holds its content (alone, or as a page of one PDF); each look is one index lookup
  un0 as (
   select dc.* from docs dc
   where exists(select 1 from unnest(dc.shas) z
     where not exists(select 1 from public.invoice_qb_outbox ob where ob.state='sent' and ob.to_address=q->>'to' and ob.sha256=z)
      and not exists(select 1 from public.invoice_qb_outbox ob where ob.parts is not null and ob.state='sent' and ob.to_address=q->>'to'
       and ob.parts @> jsonb_build_array(jsonb_build_object('sha256', z))))
    and not exists(select 1 from public.invoice_qb_outbox ob where ob.state='sent' and ob.to_address=q->>'to' and ob.parts is not null and ob.file_id=dc.file_id
     and ob.parts @> (select jsonb_agg(jsonb_build_object('sha256', z)) from unnest(dc.shas) z))),
  pg as (select * from un0 order by un0.recon_at, un0.id limit v_limit),
  un as (
   select pg.*, public.invoice_qb_ready(pg.file_id) rd,
    (select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'state', o.state, 'route', o.route, 'attempts', o.attempts, 'last_error', o.last_error,
       'created_at', o.created_at, 'sent_at', o.sent_at, 'combined', o.parts is not null) order by o.created_at), '[]'::jsonb)
     from public.invoice_qb_outbox o where o.to_address=q->>'to' and o.id in (
      select x.id from public.invoice_qb_outbox x where x.file_id=pg.file_id
      union select x.id from public.invoice_qb_outbox x where x.sha256 = any(pg.shas)
      union select x.id from unnest(pg.shas) z join public.invoice_qb_outbox x on x.parts @> jsonb_build_array(jsonb_build_object('sha256', z)) where x.parts is not null)) hist
   from pg),
  cl as (
   select un.*,
    (select h->>'state' from jsonb_array_elements(un.hist) h where h->>'state' <> 'cancelled' order by h->>'created_at' desc limit 1) live,
    (select h->>'last_error' from jsonb_array_elements(un.hist) h where h->>'state' = 'cancelled' order by h->>'created_at' desc limit 1) took
   from un)
  select jsonb_build_object('from', v_from, 'to_set', coalesce(q->>'to', '') <> '', 'enabled', coalesce((q->>'enabled')::boolean, false), 'route', q->>'route',
   'rows', coalesce(jsonb_agg(jsonb_build_object('doc_id', cl.id, 'store_id', cl.store_id, 'vendor', coalesce(cl.vendor_name, cl.vendor_raw), 'invoice_no', cl.invoice_no,
     'invoice_date', cl.invoice_date, 'total_cents', cl.total_cents, 'recon_by', cl.recon_by, 'recon_at', cl.recon_at, 'version', cl.version,
     'drive_file_id', cl.drive_file_id, 'current_name', cl.current_name, 'pages', cl.npages + 1, 'history', cl.hist,
     'reason', case
       when cl.live = 'pending' then 'queued'
       when cl.live = 'sending' then 'sending'
       when cl.live = 'unknown' then 'unknown'
       when cl.live = 'error' then 'failed'
       when cl.took is not null and cl.took in ('content_changed','merge_changed','recon_cancelled','manual','multi_file','part_already_sent') and cl.rd->>'why' is null then 'cancelled_' || cl.took
       when cl.rd->>'why' is not null then cl.rd->>'why'
       when not coalesce((q->>'enabled')::boolean, false) then 'qb_off'
       else 'not_in_ledger' end,
     'confirmed', case when cl.live is not null and cl.live <> 'unknown' then true
       when cl.live = 'unknown' then false
       when cl.took is not null and cl.rd->>'why' is null then true
       when cl.rd->>'why' in ('before_since','not_new_intake') then false
       when cl.rd->>'why' is not null then true
       when not coalesce((q->>'enabled')::boolean, false) then true
       else false end) order by cl.recon_at, cl.id), '[]'::jsonb),
   'count', (select count(*) from un0), 'limit', v_limit, 'more', (select count(*) from un0) > v_limit) from cl);
end $$;

do $$ declare f text; begin
 foreach f in array array['invoice_qb_merges_of(uuid[])','invoice_qb_merges()','invoice_qb_ready(uuid)','invoice_qb_doc_states(jsonb)','invoice_qb_retry(jsonb)','invoice_qb_unsent(jsonb)',
   'invoice_qb_enqueue(jsonb)','invoice_qb_candidates(jsonb)','invoice_qb_send_context(jsonb)','invoice_qb_content_changed(jsonb)','invoice_qb_manual(jsonb)',
   'invoice_reconcile(jsonb)'] loop
  execute format('revoke all on function public.%s from public, anon, authenticated', f);
  execute format('grant execute on function public.%s to service_role', f);
 end loop;
end $$;

-- ---------------------------------------------------------------- Invoice・レシートの 2 つの経路 段階 1 (UI案114, Moto 2026-12-08)
-- supabase/migrations/20261228090000_invoice_complete_known.sql: mode.complete_known and mode.exc_name (both off until turned on).
-- The reasons that do not hold an automatic posting: those for reference (products, unit prices: info in invoice_post) and, with
-- mode.complete_known (Moto 2026-12-08・UI案114 1), a vendor still in its 「確認」 mode and a ship-to that does not match the store's
-- names (the store is the one whose folder the original was put in). invoice/rules.mjs INFO_REASONS and COMPLETE_KNOWN_REASONS are the
-- same two lists (tests/invoice-complete-known keeps them equal).
create function public.invoice_auto_codes(p_known boolean) returns text[]
language sql immutable security invoker set search_path=public,pg_temp as $$
 select array['unmapped','map_ambiguous','map_unverified','unit_mismatch','unit_unverified','spec_changed','no_price_ref','price_jump',
  'mode_review_item','catch_weight','line_math','zero_price','negative_line','line_qty_price_missing','discount_allocation','mixed_tax']
  || case when p_known then array['mode_review_vendor','ship_to_unrecognized'] else array[]::text[] end;
$$;

-- Moto 2026-12-08 (UI案114 1): with mode.complete_known, invoices already waiting for a person whose store, vendor, date and total are
-- known are completed by the worker too, a few at a time, oldest first (invoice_post checks everything again). One a person corrected
-- (overrides), whose store a person chose, with pages put together by a person, or of a closed month waits for a person as before.
-- p.stores: the stores the run reads (the pilot), as invoice_files_due.
create function public.invoice_auto_due(p jsonb) returns jsonb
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

-- Moto 2026-12-08 (UI案114 1)「不明の場合は何が不明かわかるファイル名」: with mode.exc_name, an original that something holds (held: a
-- reason other than those for reference and, with complete_known, the two it lets pass) is named 要確認_<what>_<date>_<vendor>_<number>.ext
-- in Drive (invoice/naming.mjs exceptionName); not one before the start. target_key 'exc:'… changes when a reading or a correction changes
-- its documents (their versions), so the name follows. Once posted, the posted name replaces it (invoice_rename_waiting_all). 'restore':
-- an original with such a name that nothing holds any more without being posted (rejected, set aside as a duplicate, corrected and waiting
-- for that person, or the switch was turned off): its name as it was put in Drive comes back.
create function public.invoice_exc_name_waiting() returns table(file_id uuid, kind text, target_key text, reasons jsonb,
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

-- The originals to name now (as invoice_rename_due): a failed one is tried again later, at most 8 times; p.file_id: that one, now.
create function public.invoice_exc_name_due(p jsonb) returns jsonb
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
 foreach f in array array['invoice_auto_codes(boolean)','invoice_auto_due(jsonb)','invoice_exc_name_waiting()','invoice_exc_name_due(jsonb)'] loop
  execute format('revoke all on function public.%s from public, anon, authenticated', f);
  execute format('grant execute on function public.%s to service_role', f);
 end loop;
end $$;

-- ---------------------------------------------------------------- FTM の通常レシート（UI案114 段階 2・Moto 2026-12-08 の 2・7）
-- The expense categories shared by FTM and Funergy＋ (Funergy＋ keeps them; FTM reads them through ftm-expense). kind decides food or
-- not for a receipt's lines no product decides; receipt: usable for a normal receipt (sent to QuickBooks); reimburse: usable for a
-- reimbursement or gas (段階 3). The first values can be changed.
create table public.invoice_expense_categories(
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
create table public.invoice_ftm_receipts(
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
 updated_at timestamptz not null default now(),
 -- Codex 2026-12-09 (#272): the original's Drive ID, made before the upload, and the folder it went to (invoice_ftm_receipt_pin).
 drive_id text unique,
 drive_folder_id text
);
create index invoice_ftm_receipts_emp on public.invoice_ftm_receipts(emp_id, created_at desc);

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

create function public.invoice_ftm_key(p jsonb) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select jsonb_build_object('sha256', value->>'sha256', 'enabled', coalesce((value->>'enabled')::boolean, false)) from public.invoice_settings where key='ftm';
$$;

-- An employee as the employee master has them (null when not there). Read as a row (no column is assumed beyond id).
create function public.invoice_ftm_employee(p_emp text) returns jsonb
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
create function public.invoice_ftm_config(p jsonb) returns jsonb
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
create function public.invoice_ftm_receipt_begin(p jsonb) returns jsonb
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

-- The store's FTM Receipts folder, right in the store folder (found or made by ftm-expense). The intake's own checks then treat it as
-- one of the store's folders (a posted receipt is renamed and filed like an invoice).
create function public.invoice_ftm_folder(p jsonb) returns jsonb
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
create function public.invoice_ftm_receipt_done(p jsonb) returns jsonb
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
create function public.invoice_ftm_receipt_fail(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
begin
 update public.invoice_ftm_receipts set lease_token=null, lease_until=null, last_error=left(p->>'error', 200), updated_at=now()
 where evidence_id=p->>'evidence_id' and state='uploading' and lease_token is not distinct from nullif(p->>'lease', '')::uuid;
 return jsonb_build_object('ok', found);
end $$;

-- Codex 2026-12-09 (#272): the Drive ID of the receipt's original, made before it is uploaded and kept with the receipt (and the folder it
-- went to first). Every later try uploads under that ID or finds the file under it, wherever a person moved it: never a second original.
create function public.invoice_ftm_receipt_pin(p jsonb) returns jsonb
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
create function public.invoice_ftm_meta(p jsonb) returns jsonb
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
create function public.invoice_ftm_status(p jsonb) returns jsonb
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
create table public.invoice_app_receipts(
 store_id text not null,
 entry_id text not null check (entry_id ~ '^inv[0-9]{13}'),
 drive_file_id text not null,
 image_path text,
 registered_at timestamptz not null,
 state text not null check (state in ('retry','queued','skipped','superseded','held')),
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
 -- Codex 2026-12-19 #292: what a person decided about a held original (20270106090000: invoice_app_receipt_reconcile)
 reconcile jsonb,
 primary key (store_id, entry_id, drive_file_id)
);
create index if not exists invoice_app_receipts_outbox on public.invoice_app_receipts(outbox_id);
alter table public.invoice_app_receipts enable row level security;
revoke all on public.invoice_app_receipts from public, anon, authenticated;
grant select, insert, update on public.invoice_app_receipts to service_role;

-- Off until a person turns it on; since: registered from then on (set when it is turned on); until: 2027-01-01 00:00 HST; line: its notices
-- also by LINE (off: mail only, Moto 2026-12-10 09:20 HST).
insert into public.invoice_settings(key, value) values ('app_receipt_qb', jsonb_build_object('enabled', false, 'since', null, 'until', '2027-01-01T10:00:00Z', 'line', false))
on conflict (key) do nothing;

-- The receipt as the app keeps it now (spl_invoices_<store>, sometimes in a wrapper {__st:'1', v:[…]}): the one element with this
-- number whose own store is this store; null when there is none; {"dup":true} when the list holds the number twice.
create function public.invoice_app_receipt_entry(p_store text, p_entry text) returns jsonb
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
create function public.invoice_app_receipt_notice(p jsonb) returns void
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
create function public.invoice_app_receipt_due(p jsonb) returns jsonb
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
create function public.invoice_app_receipt_put(p jsonb) returns jsonb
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

-- The pictures of one receipt that were queued for QuickBooks (Codex 2026-12-18 P1), oldest version first: each one's version, its picture's
-- name, its state in the ledger, when it went, and the receipt as the app kept it when it was queued (vendor, amount, employee).
-- keep: the newest version QuickBooks has (sent) — the one to use. role: keep; old (older than the one to keep: QuickBooks has it or may
-- have it, cancel it there); next (newer than the one to keep, not gone yet). Pictures set aside before they went are not in it.
-- The notices and accounting's list (deploy/…/5_要確認の一覧_読むだけ.sql) both read this, so they say the same.
create function public.invoice_app_receipt_chain(p_store text, p_entry text) returns jsonb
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
create function public.invoice_app_receipt_sent_notice(p_outbox uuid) returns jsonb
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
create function public.invoice_app_receipt_reconcile(p jsonb) returns jsonb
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

-- One of an app receipt's pictures has gone (its row in the QuickBooks ledger became sent): accounting is told (invoice_app_receipt_sent_notice;
-- Codex 2026-12-10T23:23Z: only once it has gone). The ledger's "sent" is never held back by the notice (Codex 2026-12-18 P2): a notice
-- that cannot be made now waits on the picture's row and is made by invoice_app_receipt_notice_flush (every run).
create function public.invoice_app_receipt_on_sent() returns trigger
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
create function public.invoice_app_receipt_notice_flush(p jsonb) returns jsonb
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
create trigger invoice_app_receipt_on_sent after update of state on public.invoice_qb_outbox
 for each row when (new.state = 'sent' and old.state is distinct from 'sent') execute function public.invoice_app_receipt_on_sent();

-- An app receipt's row that the send check stopped (the receipt is gone or on another original now): set aside, never sent; its
-- original is marked superseded so the receipt's new original can go. Only the sender that holds the reservation does this.
create function public.invoice_app_receipt_set_aside(p jsonb) returns jsonb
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
   'invoice_app_receipt_chain(text,text)','invoice_app_receipt_sent_notice(uuid)','invoice_app_receipt_notice_flush(jsonb)','invoice_app_receipt_reconcile(jsonb)'] loop
  execute format('revoke all on function public.%s from public, anon, authenticated', f);
  execute format('grant execute on function public.%s to service_role', f);
 end loop;
end $$;

-- ================================================================== QuickBooks へ全件（20270111090000・Moto 2026-12-24）
alter table public.invoice_files add column if not exists qb_pick_at timestamptz;
alter table public.invoice_files add column if not exists qb_pick_by text;
alter table public.invoice_qb_outbox add column if not exists ack text;
alter table public.invoice_qb_outbox add column if not exists ack_at timestamptz;
alter table public.invoice_qb_outbox add column if not exists ack_note jsonb;
alter table public.invoice_qb_outbox drop constraint if exists invoice_qb_outbox_ack_check;
alter table public.invoice_qb_outbox add constraint invoice_qb_outbox_ack_check check (ack is null or ack in ('ok','refused'));

insert into public.invoice_settings(key, value) values ('qb_all', jsonb_build_object('enabled', false)) on conflict (key) do nothing;

-- QuickBooks の返事（読んだもの 1 行ずつ）
create table if not exists public.invoice_qb_replies(
 message_id text primary key, kind text not null check (kind in ('ok','refused','other')), subject text, sha256 text, attempt_key text,
 outbox_id uuid references public.invoice_qb_outbox(id) on delete set null, replied_at timestamptz, created_at timestamptz not null default now());
create index if not exists invoice_qb_replies_outbox on public.invoice_qb_replies(outbox_id, replied_at) where outbox_id is not null;
alter table public.invoice_qb_replies enable row level security;
revoke all on table public.invoice_qb_replies from public, anon, authenticated;
grant all on table public.invoice_qb_replies to service_role;

-- Is this document the same invoice as one QuickBooks has, or has queued? (an original's own rows do not count)
--  * marked as a duplicate (by the reading: the same bytes or the same content; or by a person): its original, to the end of the chain
--  * the same store, vendor, invoice number and total as another original (scanned or photographed twice, the lines read differently)
--  * a packing list whose delivery's invoice (possible duplicate: same vendor, store, date and total) is there
create function public.invoice_qb_same_elsewhere(p_doc uuid, p_row uuid) returns uuid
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
create function public.invoice_qb_ready_all(p_file uuid, p_row uuid default null) returns jsonb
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

-- A send whose result is not known goes again by itself when it was looked for and not found, up to three times. Not when the sent mail
-- holds the same marks with something else (a person looks: the reason says so).
create function public.invoice_qb_unknown_auto(p_id uuid) returns boolean
language sql stable security invoker set search_path=public,pg_temp as $$
 select exists(select 1 from public.invoice_qb_outbox o where o.id=p_id and o.route='invoice-intake' and o.state='unknown' and o.stop_requested_at is null
  and coalesce(o.last_error, '') !~ '(same_drive_id_other_content|found_unverified)'
  and coalesce(o.result->>'seen_message', '') = ''
  and (select count(*) from public.invoice_events e where e.file_id=o.file_id and e.kind='qb_requeued' and e.data->>'outbox_id'=o.id::text) < 3);
$$;

-- Every run: the sends whose result is not known, looked for in the sent mail three times and not found, wait again (the sent mail is
-- searched once more just before each send, so what went is recorded, never sent twice).
create function public.invoice_qb_unknown_requeue(p jsonb) returns jsonb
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
create function public.invoice_qb_pick(p jsonb) returns jsonb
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
create function public.invoice_qb_ack(p jsonb) returns jsonb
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


create function public.invoice_qb_replies_due(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare v jsonb;
begin
 if not public.invoice_qb_all_on() then return jsonb_build_object('due', false); end if;
 select value into v from public.invoice_settings where key='qb_all' for update;
 if (v->>'replies_at')::timestamptz > now() - interval '30 minutes' then return jsonb_build_object('due', false); end if;
 update public.invoice_settings set value = value || jsonb_build_object('replies_at', now()) where key='qb_all';
 return jsonb_build_object('due', true, 'days', case when coalesce((v->>'replies_all')::boolean, false) then 4 else 90 end);
end $$;


create function public.invoice_qb_replies_new(p jsonb) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select coalesce(jsonb_agg(x.id), '[]') from jsonb_array_elements_text(coalesce(p->'ids', '[]'::jsonb)) x(id)
  where not exists(select 1 from public.invoice_qb_replies r where r.message_id=x.id);
$$;

-- rows: [{message_id, kind, subject, sha256, attempt_key, at}]. all: every message of the search was read (the next look goes 4 days back only).
create function public.invoice_qb_replies_put(p jsonb) returns jsonb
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
create function public.invoice_qb_coverage(p jsonb) returns jsonb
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

do $$ declare f text; begin
 foreach f in array array['invoice_qb_all_on()','invoice_qb_max_tries()','invoice_qb_all_resumable()','invoice_qb_same_elsewhere(uuid,uuid)','invoice_qb_ready_all(uuid,uuid)','invoice_qb_unknown_auto(uuid)',
   'invoice_qb_unknown_requeue(jsonb)','invoice_qb_pick(jsonb)','invoice_qb_ack(jsonb)','invoice_qb_coverage(jsonb)','invoice_qb_replies_due(jsonb)','invoice_qb_replies_new(jsonb)','invoice_qb_replies_put(jsonb)','invoice_qb_ready(uuid)','invoice_qb_candidates(jsonb)','invoice_qb_enqueue(jsonb)','invoice_qb_send_context(jsonb)',
   'invoice_qb_content_changed(jsonb)','invoice_qb_has_due(jsonb)','invoice_qb_reserve(jsonb)','invoice_qb_status(jsonb)','invoice_qb_doc_states(jsonb)','invoice_qb_result(jsonb)','invoice_qb_alert_scan(jsonb)','invoice_worker_context(jsonb)','invoice_settings_save(jsonb)'] loop
  execute format('revoke all on function public.%s from public, anon, authenticated', f);
  execute format('grant execute on function public.%s to service_role', f);
 end loop;
end $$;

-- ================================================================ 確認なしの反映（20270114090000・Moto 2026-12-26）
alter table public.invoice_docs add column if not exists auto_result jsonb;

create function public.invoice_no_review_on() returns boolean
language sql stable security invoker set search_path=public,pg_temp as $$
 select coalesce(m->>'no_review','') = 'true' and coalesce(m->>'intake','') = 'true' and coalesce(m->>'auto_post','') = 'true'
  and coalesce(nullif(m->>'start_at','')::timestamptz <= now(), false)
 from (select public.invoice_setting('mode') m) s;
$$;

-- Set aside by the system and not touched since: still an original QuickBooks should have (a page of an invoice, a statement, a receipt, one
-- whose amount cannot be read). The same invoice twice is not.
create function public.invoice_auto_kept(d public.invoice_docs) returns boolean
language sql immutable security invoker set search_path=public,pg_temp as $$
 select coalesce(d.auto_result->>'ver' = d.version::text
  and ((d.status='rejected' and d.auto_result->>'action'='exclude') or (d.status='duplicate' and d.auto_result->>'action'='duplicate' and d.auto_result->>'why'='page')), false);
$$;

-- What waits and may be decided now, oldest first, with its reading (raw.documents[doc_index]). Only a document of the original as it is now in
-- Drive, or one of an earlier content of it (stale: set aside); never one being read, nor one decided before (a person brought it back).
create function public.invoice_auto_waiting(p jsonb) returns jsonb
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
create function public.invoice_auto_scope(p jsonb) returns jsonb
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
create function public.invoice_auto_decide(p jsonb) returns jsonb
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

do $$ declare f text; begin
 foreach f in array array['invoice_no_review_on()','invoice_auto_kept(public.invoice_docs)','invoice_auto_waiting(jsonb)','invoice_auto_scope(jsonb)','invoice_auto_decide(jsonb)',
   'invoice_post(jsonb)','invoice_purchase_month(text,jsonb)','invoice_qb_ready_all(uuid,uuid)','invoice_list(jsonb)'] loop
  execute format('revoke all on function public.%s from public, anon, authenticated', f);
  execute format('grant execute on function public.%s to service_role', f);
 end loop;
end $$;

-- ================================================================ レシートの名前（20270115090000・Moto 2026-12-26）
-- What the name of a receipt from FTM is made of. The date is the day it reached Funergy＋ in Hawaii (the app: the day it was registered).
create function public.invoice_receipt_named(r public.invoice_ftm_receipts, p_store text, p_cents bigint) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select jsonb_build_object('person', r.emp_name, 'date', to_char(r.created_at at time zone 'Pacific/Honolulu', 'YYYY-MM-DD'),
  'store', (select case when s.store_id='OFFICE' then 'OFFICE' else s.label end from public.invoice_stores s where s.store_id=p_store),
  'category', r.category_id, 'purpose', r.purpose, 'amount_cents', p_cents);
$$;

-- The same for an original (null: not from FTM): the store it belongs to now, and the total of its document (one of several pages: the
-- invoice it is part of), else the amount the employee entered.
create function public.invoice_receipt_parts(p_file uuid) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select public.invoice_receipt_named(r, f.store_id, coalesce(
   (select coalesce((select m.total_cents from public.invoice_docs m where m.id=x.merged_into), x.total_cents) from public.invoice_docs x
     where x.file_id=f.id and x.sha256=f.current_sha256 order by (x.status in ('posted','merged')) desc, x.doc_index limit 1), r.amount_cents))
 from public.invoice_files f join public.invoice_ftm_receipts r on r.file_id=f.id
 where f.id=p_file and f.source='ftm';
$$;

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
