-- Invoice・レシートの 2 つの経路 段階 3（UI案114・Moto さんの答え 2026-12-08 10:39 HST の 3・4）：立替・ガソリン代を FTM で承認した版だけ受け取る。
-- 仕様：docs/RECEIPT_FLOW_STAGE3_V1264_JA.md。FTM との約束：docs/FTM_EXPENSE_API_JA.md。入れる順：deploy/ftm-reimburse-v1264/手順.md。
-- Run after 20261229090000_invoice_ftm_receipts.sql (段階 2) and 20261227090000_inv_unlock_guard.sql (v1260). Running it twice is the same
-- as once. Nothing is turned on: FTM's reimbursements stay refused until a person sets invoice_settings 'ftm_reimburse' (enabled and
-- the Drive folder), and FTM's key is the one 段階 2 keeps (only its SHA-256).
--  * 3「承認は FTM だけ」: FTM sends a reimbursement or a gas claim once its approver approved it. Funergy＋ records it in the same
--    request table (wr_requests) through the same functions a person uses (submit / resubmit as the applicant, approve as each FTM
--    approver), so the applicant, the store, the approver and the amount are checked by Funergy＋'s own rules (approval_rules). When
--    the rules would not let those people do it the claim is refused and nothing is kept. It arrives as 承認済み＝経理の確認待ち.
--  * Funergy＋ keeps the claim as FTM's: in Funergy＋ nobody edits, resubmits, withdraws or approves it (FTM does), and it never goes
--    back to 承認待ち. 経理 checks, returns, pays and undoes a check or a payment as for any claim (経理出力 unchanged).
--  * 4「経理の確認で店の仕入を 1 回」: a food reimbursement (category kind food) counts as the store's 買い出し once it is checked
--    (確認済み・未払い or 支払済み), on its date of use. It is worked out from the claims every time one changes (app_state
--    wr_food_purchase, written only here), so it is counted once, comes off again when the check is undone, and never on payment.
--  * The originals go to Drive under the folder set in 'ftm_reimburse' (QuickBooks 対象外: the intake never reads that folder).
do $$
declare ok boolean;
begin
 if to_regclass('public.invoice_expense_categories') is null or to_regprocedure('public.invoice_ftm_key(jsonb)') is null then
  raise exception 'STOP: 先に 20261229090000_invoice_ftm_receipts.sql（段階 2）を流してください（何も変えていません）';
 end if;
 if to_regprocedure('public.wr_submit_exp(jsonb)') is null or to_regprocedure('public.wr_act(jsonb)') is null
    or to_regprocedure('public.wr_actor(jsonb)') is null or to_regprocedure('public.wr_actions_v0(jsonb,public.wr_requests)') is null
    or to_regprocedure('public.ar_can_approve(jsonb,public.wr_requests)') is null then
  raise exception 'STOP: 申請（work-requests・承認ルール）の SQL が足りません（何も変えていません）';
 end if;
 if to_regprocedure('public.ss_guard_key(text)') is null then
  raise exception 'STOP: 先に 20261227090000_inv_unlock_guard.sql（v1260）を流してください（何も変えていません）';
 end if;
 execute 'select public.ss_guard_key($1)' into ok using 'inv_unlock';
 if not coalesce(ok, false) then
  raise exception 'STOP: 先に 20261227090000_inv_unlock_guard.sql（v1260）を流してください（何も変えていません）';
 end if;
end $$;

-- ---------------------------------------------------------------- 受け取った申請（FTM の申請 ID ごとに 1 行）
-- body: the claim as FTM sent it, checked and in one shape (wr_ftm_input). files: this version's originals in Drive. taken: each version
-- Funergy＋ took ({"1": body_hash, …}); a version is taken once (the same body again is the same answer, another body is refused).
-- state 'saving' with a lease: one try at a time saves the originals in Drive (10 minutes, longer than an Edge Function runs).
create table if not exists public.wr_ftm(
 ftm_id text primary key check (ftm_id ~ '^[A-Za-z0-9_-]{4,64}$'),
 kind text not null check (kind in ('reimburse','mileage')),
 emp_id text not null check (length(emp_id) between 1 and 64),
 store_id text not null check (length(store_id) between 1 and 30),
 wr_id uuid unique references public.wr_requests(id),
 version integer not null check (version between 1 and 1000),
 body jsonb not null,
 body_hash text not null check (body_hash ~ '^[0-9a-f]{64}$'),
 state text not null default 'saving' check (state in ('saving','received')),
 lease_token uuid,
 lease_until timestamptz,
 attempts integer not null default 0,
 last_error text,
 files jsonb not null default '[]'::jsonb,
 taken jsonb not null default '{}'::jsonb,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
-- pins (2026-12-09・受付を入れる前の直し・通常レシートと同じ)：版ごとに、原本の sha256 → 上げる前に決めた Drive の ID
-- ({"1": {"<sha256>": "<Drive ID>"}, …})。止まった試し・リースが切れたあとの試し・人がフォルダを動かしたあとも、その 1 つの原本を ID で見つける。
alter table public.wr_ftm add column if not exists pins jsonb not null default '{}'::jsonb;
alter table public.wr_ftm enable row level security;
revoke all on public.wr_ftm from public, anon, authenticated;
grant select, insert, update on public.wr_ftm to service_role;

-- The switch and the Drive folder (the existing Reimbursements folder, or another a person chooses). Off until a person sets both.
insert into public.invoice_settings(key, value) values ('ftm_reimburse', jsonb_build_object('enabled', false, 'folder_id', null))
on conflict (key) do nothing;

-- ---------------------------------------------------------------- 決まりの小さな関数
-- The gas purposes the app offers (index.html MILEAGE_PURPOSES) and a category's purpose in the app's words (RB_PURPOSES).
create or replace function public.wr_ftm_mileage_purposes() returns text[]
language sql immutable security invoker set search_path = public, pg_temp as $$
 select array['買い出し','ミーティング','銀行・郵便','店舗間移動','その他']::text[];
$$;

create or replace function public.wr_ftm_purpose(c public.invoice_expense_categories) returns text
language sql immutable security invoker set search_path = public, pg_temp as $$
 select case when c.kind = 'food' then '仕入れ' when c.kind = 'supply' then '消耗品' when c.id = 'repair' then '修理' else 'その他' end;
$$;

create or replace function public.wr_ftm_setting() returns jsonb
language sql stable security invoker set search_path = public, pg_temp as $$
 select jsonb_build_object('enabled', coalesce((value->>'enabled')::boolean, false), 'folder_id', nullif(value->>'folder_id', ''))
 from public.invoice_settings where key = 'ftm_reimburse';
$$;

-- The claim as FTM sent it, checked and in one shape. Every error is bad_value. The money comes from Funergy＋'s own rules later
-- (wr_norm: gas is miles × the rate). approvals: who approved in FTM, in order (one for each stage of Funergy＋'s rule).
create or replace function public.wr_ftm_input(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path = public, pg_temp as $$
declare o jsonb; v_kind text; ap jsonb; aps jsonb := '[]'::jsonb; v_seen text[] := '{}'::text[]; v_at timestamptz; v_date date; f jsonb; fs jsonb := '[]'::jsonb;
 c public.invoice_expense_categories; v_n integer := 0;
 str constant text := 'string';
begin
 if p is null or jsonb_typeof(p) <> 'object' then raise exception 'bad_value'; end if;
 if jsonb_typeof(p->'request_id') is distinct from str or (p->>'request_id') !~ '^[A-Za-z0-9_-]{4,64}$' then raise exception 'bad_value'; end if;
 if jsonb_typeof(p->'version') is distinct from 'number' or (p->>'version') !~ '^[0-9]{1,4}$' or (p->>'version')::int not between 1 and 1000 then raise exception 'bad_value'; end if;
 v_kind := case p->>'kind' when 'reimburse' then 'reimburse' when 'gas' then 'mileage' end;
 if v_kind is null then raise exception 'bad_value'; end if;
 if jsonb_typeof(p->'emp_id') is distinct from str or length(p->>'emp_id') not between 1 and 64 then raise exception 'bad_value'; end if;
 if jsonb_typeof(p->'store_id') is distinct from str or length(p->>'store_id') not between 1 and 30 then raise exception 'bad_value'; end if;
 if jsonb_typeof(p->'used_on') is distinct from str or (p->>'used_on') !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'bad_value'; end if;
 begin v_date := (p->>'used_on')::date; exception when others then raise exception 'bad_value'; end;
 -- approvals, or the one approver as approver_emp_id and approved_at
 if p ? 'approvals' then
  if jsonb_typeof(p->'approvals') <> 'array' or jsonb_array_length(p->'approvals') not between 1 and 5 then raise exception 'bad_value'; end if;
  aps := p->'approvals';
 else
  aps := jsonb_build_array(jsonb_build_object('emp_id', p->'approver_emp_id', 'at', p->'approved_at'));
 end if;
 o := '[]'::jsonb;
 for ap in select x from jsonb_array_elements(aps) x loop
  if jsonb_typeof(ap) <> 'object' or jsonb_typeof(ap->'emp_id') is distinct from str or length(ap->>'emp_id') not between 1 and 64
     or jsonb_typeof(ap->'at') is distinct from str or length(ap->>'at') > 40 or (ap->>'emp_id') = any(v_seen) then raise exception 'bad_value'; end if;
  begin v_at := (ap->>'at')::timestamptz; exception when others then raise exception 'bad_value'; end;
  if (ap->>'at') !~ '(Z|[+-]\d{2}:?\d{2})$' or v_at > now() + interval '10 minutes' or v_at < timestamptz '2026-01-01' then raise exception 'bad_value'; end if;
  v_seen := v_seen || (ap->>'emp_id');
  o := o || jsonb_build_array(jsonb_build_object('emp_id', ap->>'emp_id', 'at', to_char(v_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')));
 end loop;
 aps := o;
 -- the originals (sha256 and type; the file itself goes to Drive, not here)
 if p ? 'files' then
  if jsonb_typeof(p->'files') <> 'array' or jsonb_array_length(p->'files') > 5 then raise exception 'bad_value'; end if;
  for f in select x from jsonb_array_elements(p->'files') x loop
   if jsonb_typeof(f) <> 'object' or (f->>'sha256') !~ '^[0-9a-f]{64}$' or coalesce(f->>'mime', '') not in ('application/pdf','image/jpeg','image/png')
      or jsonb_typeof(f->'size') is distinct from 'number' or (f->>'size') !~ '^[0-9]{1,9}$' or (f->>'size')::bigint not between 1 and 10485760 then raise exception 'bad_value'; end if;
   v_n := v_n + (f->>'size')::int;
   fs := fs || jsonb_build_array(jsonb_build_object('sha256', f->>'sha256', 'mime', f->>'mime', 'size', (f->>'size')::bigint));
  end loop;
  if v_n > 10485760 or (select count(distinct x->>'sha256') from jsonb_array_elements(fs) x) <> jsonb_array_length(fs) then raise exception 'bad_value'; end if;
 end if;
 o := jsonb_build_object('request_id', p->>'request_id', 'version', (p->>'version')::int, 'kind', v_kind, 'emp_id', p->>'emp_id', 'store_id', p->>'store_id',
  'used_on', v_date::text, 'approvals', aps, 'files', fs);
 if p ? 'amount_cents' then
  if jsonb_typeof(p->'amount_cents') <> 'number' or (p->>'amount_cents') !~ '^[0-9]{1,9}$' or (p->>'amount_cents')::bigint not between 1 and 100000000 then raise exception 'bad_value'; end if;
  o := o || jsonb_build_object('amount_cents', (p->>'amount_cents')::bigint);
 end if;
 if (p ? 'memo') and (jsonb_typeof(p->'memo') is distinct from str or length(p->>'memo') > 600) then raise exception 'bad_value'; end if;
 o := o || jsonb_build_object('memo', btrim(coalesce(p->>'memo', '')));
 if v_kind = 'reimburse' then
  if not (o ? 'amount_cents') or jsonb_array_length(fs) < 1 then raise exception 'bad_value'; end if;
  if jsonb_typeof(p->'category_id') is distinct from str then raise exception 'bad_value'; end if;
  select * into c from public.invoice_expense_categories x where x.id = p->>'category_id';
  if c.id is null then raise exception 'bad_value'; end if;
  if jsonb_typeof(p->'vendor') is distinct from str or length(btrim(p->>'vendor')) not between 1 and 200 then raise exception 'bad_value'; end if;
  if (p ? 'purpose') and (jsonb_typeof(p->'purpose') is distinct from str or length(p->>'purpose') > 600) then raise exception 'bad_value'; end if;
  o := o || jsonb_build_object('category_id', c.id, 'vendor', btrim(p->>'vendor'), 'purpose', btrim(coalesce(p->>'purpose', '')));
 else
  if jsonb_typeof(p->'one_way_miles') is distinct from 'number' then raise exception 'bad_value'; end if;
  if (p ? 'round_trip') and jsonb_typeof(p->'round_trip') <> 'boolean' then raise exception 'bad_value'; end if;
  if coalesce(p->>'mileage_purpose', '') <> all(public.wr_ftm_mileage_purposes()) then raise exception 'bad_value'; end if;
  if jsonb_typeof(p->'origin') is distinct from str or length(btrim(p->>'origin')) not between 1 and 200
     or jsonb_typeof(p->'destination') is distinct from str or length(btrim(p->>'destination')) not between 1 and 200 then raise exception 'bad_value'; end if;
  o := o || jsonb_build_object('one_way_miles', (p->>'one_way_miles')::numeric, 'round_trip', coalesce((p->>'round_trip')::boolean, false),
   'mileage_purpose', p->>'mileage_purpose', 'origin', btrim(p->>'origin'), 'destination', btrim(p->>'destination'));
 end if;
 return o;
end $$;

-- ---------------------------------------------------------------- Funergy＋ の申請に入れる（人と同じ関数で）
-- Runs as the people FTM named: the applicant submits (the first version) or resubmits (after 経理 returned it), then each approver
-- approves, through wr_submit_exp / wr_act. Anything the rules do not allow raises, and the caller's whole try is undone.
-- p_c: wr_ftm_input; p_files: the originals in Drive ([{sha256, drive_file_id, name, mime, size}]). Answers the request's id.
create or replace function public.wr_ftm_apply(p_c jsonb, p_files jsonb) returns uuid
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare a jsonb; f public.wr_ftm; r public.wr_requests; c public.invoice_expense_categories; pl jsonb; res jsonb; ap jsonb; i integer := 0;
 v_kind text := p_c->>'kind'; v_ftm jsonb; v_key text; n jsonb; v_reason constant text := 'FTM で承認済み・重複の候補は経理が確かめる';
begin
 perform set_config('wr.ftm_write', 'on', true);
 begin
  a := public.wr_actor(jsonb_build_object('emp_id', p_c->>'emp_id'));
 exception when others then
  if sqlerrm = 'forbidden' then raise exception 'employee_not_active'; end if;
  raise;
 end;
 -- 店は今の店（有効なもの）か、本部（'---'）を出せる人の本部だけ（Codex #274 P1：設定に無い店の食材が経理を通り、店の原価から漏れた）
 if p_c->>'store_id' = '---' then
  if not public.wr_exp_hq(a) then raise exception 'not_allowed'; end if;
 elsif not exists (select 1 from public.stores st where st.id = p_c->>'store_id' and coalesce(st.active, true)) then
  raise exception 'store_not_usable';
 end if;
 v_ftm := jsonb_build_object('request_id', p_c->>'request_id', 'version', (p_c->>'version')::int, 'approvals', p_c->'approvals');
 if v_kind = 'reimburse' then
  select * into c from public.invoice_expense_categories x where x.id = p_c->>'category_id';
  if c.id is null or not c.reimburse or not c.active then raise exception 'category_not_usable'; end if;
  v_ftm := v_ftm || jsonb_build_object('category_id', c.id, 'cat_kind', c.kind, 'category', c.name_ja);
  pl := jsonb_build_object('date', p_c->>'used_on', 'payer', a->>'name', 'payer_is_employee', true, 'vendor', p_c->>'vendor',
   'purpose', public.wr_ftm_purpose(c), 'purpose_memo', btrim(c.name_ja || case when coalesce(p_c->>'purpose', '') <> '' then '・' || (p_c->>'purpose') else '' end),
   'amount_cents', (p_c->>'amount_cents')::bigint, 'memo', p_c->>'memo',
   'receipt', jsonb_build_object('drive_file_id', p_files->0->>'drive_file_id',
     'drive_url', 'https://drive.google.com/file/d/' || (p_files->0->>'drive_file_id') || '/view',
     'files', (select coalesce(jsonb_agg(jsonb_build_object('drive_file_id', x->>'drive_file_id', 'name', x->>'name', 'mime', x->>'mime', 'sha256', x->>'sha256')), '[]'::jsonb)
       from jsonb_array_elements(coalesce(p_files, '[]'::jsonb)) x)));
  if coalesce(p_files->0->>'drive_file_id', '') = '' then raise exception 'bad_value'; end if;
 else
  pl := jsonb_build_object('date', p_c->>'used_on', 'purpose', p_c->>'mileage_purpose', 'origin', p_c->>'origin', 'destination', p_c->>'destination',
   'one_way_miles', (p_c->>'one_way_miles')::numeric, 'round_trip', (p_c->>'round_trip')::boolean, 'memo', p_c->>'memo');
  if jsonb_array_length(coalesce(p_files, '[]'::jsonb)) > 0 then
   pl := pl || jsonb_build_object('receipt', jsonb_build_object('drive_file_id', p_files->0->>'drive_file_id',
     'drive_url', 'https://drive.google.com/file/d/' || (p_files->0->>'drive_file_id') || '/view',
     'files', (select jsonb_agg(jsonb_build_object('drive_file_id', x->>'drive_file_id', 'name', x->>'name', 'mime', x->>'mime', 'sha256', x->>'sha256')) from jsonb_array_elements(p_files) x)));
  end if;
  -- the amount is Funergy＋'s (miles × the rate today); FTM's own figure must be the same
  n := public.wr_norm('mileage', pl);
  if p_c ? 'amount_cents' and (p_c->>'amount_cents')::bigint <> (n->>'amount_cents')::bigint then raise exception 'amount_differs'; end if;
 end if;
 pl := pl || jsonb_build_object('src', 'ftm', 'ftm', v_ftm);
 select * into f from public.wr_ftm x where x.ftm_id = p_c->>'request_id';
 v_key := 'ftm-' || md5((p_c->>'request_id') || ':' || (p_c->>'version'));
 if f.wr_id is null then
  begin
   res := public.wr_submit_exp(jsonb_build_object('emp_id', a->>'emp', 'name', a->>'name', 'kind', v_kind, 'store_id', p_c->>'store_id',
     'client_key', v_key || '-s', 'payload', pl, 'dup_reason', v_reason));
  exception when others then
   if sqlerrm = 'forbidden' then raise exception 'not_allowed'; end if;
   raise;
  end;
  select * into r from public.wr_requests x where x.id = (res->>'id')::uuid;
 else
  select * into r from public.wr_requests x where x.id = f.wr_id;
  begin
   res := public.wr_act(jsonb_build_object('emp_id', a->>'emp', 'name', a->>'name', 'id', r.id, 'action', 'resubmit', 'expect_rev', r.rev,
     'client_key', v_key || '-r', 'payload', pl, 'dup_reason', v_reason, 'note', 'FTM で直して承認（版 ' || (p_c->>'version') || '）'));
  exception when others then
   if sqlerrm in ('forbidden','conflict') then raise exception 'not_allowed'; end if;
   raise;
  end;
  select * into r from public.wr_requests x where x.id = f.wr_id;
 end if;
 if r.id is null or r.status <> 'pending' then raise exception 'not_allowed'; end if;
 for ap in select x from jsonb_array_elements(p_c->'approvals') x loop
  i := i + 1;
  select * into r from public.wr_requests x where x.id = r.id;
  if r.status <> 'pending' then raise exception 'approval_incomplete'; end if;   -- more approvers than the rule has stages
  begin
   res := public.wr_act(jsonb_build_object('emp_id', ap->>'emp_id', 'id', r.id, 'action', 'approve', 'expect_rev', r.rev,
     'client_key', v_key || '-a' || i, 'note', 'FTM で承認 ' || (ap->>'at')));
  exception when others then
   if sqlerrm in ('forbidden','conflict','not_found') then raise exception 'approver_not_allowed'; end if;
   raise;
  end;
 end loop;
 select * into r from public.wr_requests x where x.id = r.id;
 if r.status <> 'approved' then raise exception 'approval_incomplete'; end if;   -- the rule wants more stages than FTM sent
 perform set_config('wr.ftm_write', '', true);
 return r.id;
end $$;

-- The same, then undone: used before anything is saved in Drive, so that a claim the rules refuse leaves nothing anywhere.
create or replace function public.wr_ftm_try(p_c jsonb) returns void
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare v_files jsonb := '[]'::jsonb; i integer;
begin
 for i in 1 .. jsonb_array_length(coalesce(p_c->'files', '[]'::jsonb)) loop
  v_files := v_files || jsonb_build_array((p_c->'files'->(i - 1)) || jsonb_build_object('drive_file_id', 'try' || i, 'name', 'try'));
 end loop;
 begin
  perform public.wr_ftm_apply(p_c, v_files);
  raise exception 'wr_ftm_try_ok';
 exception when others then
  if sqlerrm = 'wr_ftm_try_ok' then return; end if;
  raise;
 end;
end $$;

-- ---------------------------------------------------------------- FTM の状態（ftm-expense の status が返すもの）
-- The version Funergy＋ refused while its originals were being saved (a category or store stopped, the employee or the approvers no
-- longer allowed…), and why: that version was never taken. Null when the claim is not in that state.
create or replace function public.wr_ftm_refused(f public.wr_ftm) returns text
language sql immutable set search_path = public, pg_temp as $$
 select case when f.state = 'saving' and f.lease_token is null and not (f.taken ? f.version::text)
   and f.last_error ~ '^record:(category_not_usable|store_not_usable|not_allowed|employee_not_active|approver_not_allowed|approval_incomplete|amount_differs|no_rate|no_route|not_live|reimburse_off)$'
  then substr(f.last_error, 8) end;
$$;

create or replace function public.wr_ftm_state(f public.wr_ftm) returns jsonb
language plpgsql stable security invoker set search_path = public, pg_temp as $$
declare r public.wr_requests; v_last integer; v_ref text := public.wr_ftm_refused(f);
begin
 select max(k::int) into v_last from jsonb_object_keys(f.taken) k;
 if f.wr_id is null then
  -- Decided 2026-12-09 (#275・Moto「任せます」): the refusal is the answer, not "saving": FTM shows it and does not send the same body
  -- again by itself (once fixed in Funergy＋ the same body is taken, using the originals already saved; fixed in FTM, it is the next version).
  if v_ref is not null then
   return jsonb_build_object('request_id', f.ftm_id, 'state', 'refused', 'version', f.version, 'reason', v_ref, 'retry', false);
  end if;
  return jsonb_build_object('request_id', f.ftm_id, 'state', 'saving', 'version', f.version, 'retry', true);
 end if;
 select * into r from public.wr_requests x where x.id = f.wr_id;
 return jsonb_strip_nulls(jsonb_build_object('request_id', f.ftm_id, 'code', r.code, 'version', v_last,
  'saving_version', case when f.state = 'saving' and f.version > coalesce(v_last, 0) and v_ref is null then f.version end,
  -- a version sent after 経理 returned the claim that Funergy＋ refused while saving it (2026-12-09): the claim stays returned
  'refused_version', case when v_ref is not null then f.version end, 'reason', v_ref, 'retry', case when v_ref is not null then false end,
  'state', case r.status when 'approved' then 'accounting' when 'returned' then 'returned' when 'checked' then 'checked_unpaid' when 'paid' then 'paid'
    when 'withdrawn' then 'withdrawn' when 'rejected' then 'rejected' else 'processing' end,
  'amount_cents', r.amount_cents, 'used_on', r.use_date::text, 'store_id', r.store_id,
  'note', case r.status when 'returned' then r.return_reason when 'rejected' then r.close_reason when 'withdrawn' then r.close_reason end,
  'returned_at', case when r.status = 'returned' then r.returned_at end, 'checked_at', r.checked_at, 'paid_at', r.paid_at, 'pay_date', r.pay_date::text,
  'dup_wait', case when cardinality(r.dup_codes) > 0 and r.dup_ok_at is null and r.status in ('approved','checked') then true end,
  'drive_file_ids', (select jsonb_agg(x->>'drive_file_id') from jsonb_array_elements(f.files) x where coalesce(x->>'drive_file_id', '') <> '')));
end $$;

create or replace function public.wr_ftm_status(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path = public, pg_temp as $$
declare ids text[];
begin
 if jsonb_typeof(p->'request_ids') <> 'array' or jsonb_array_length(p->'request_ids') > 100 then raise exception 'bad_value'; end if;
 ids := array(select x from jsonb_array_elements_text(p->'request_ids') x);
 if exists (select 1 from unnest(ids) x where x !~ '^[A-Za-z0-9_-]{4,64}$') then raise exception 'bad_value'; end if;
 return (select coalesce(jsonb_agg(coalesce((select public.wr_ftm_state(f) from public.wr_ftm f where f.ftm_id = x),
   jsonb_build_object('request_id', x, 'state', 'unknown')) order by o), '[]'::jsonb) from unnest(ids) with ordinality u(x, o));
end $$;

-- What FTM shows for these claims (with emp_id: what that employee may claim and for which stores).
create or replace function public.wr_ftm_config(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path = public, pg_temp as $$
declare s jsonb := public.wr_ftm_setting(); a jsonb; v_kinds text[];
begin
 if nullif(p->>'emp_id', '') is not null then
  begin a := public.wr_actor(jsonb_build_object('emp_id', p->>'emp_id')); exception when others then a := null; end;
 end if;
 if a is not null then v_kinds := array(select x from unnest(public.wr_exp_kinds(a)) x where x in ('reimburse','mileage') order by x); end if;
 return jsonb_build_object('enabled', coalesce((s->>'enabled')::boolean, false) and s->>'folder_id' is not null and public.wr_live(),
  'mileage_rate', public.wr_mileage_rate(), 'mileage_purposes', to_jsonb(public.wr_ftm_mileage_purposes()),
  'max_files', 5, 'max_bytes', 10485760,
  'employee', case when nullif(p->>'emp_id', '') is null then null when a is null then jsonb_build_object('ok', false)
   else jsonb_build_object('ok', true, 'kinds', to_jsonb(array(select case x when 'mileage' then 'gas' else x end from unnest(v_kinds) x)),
    'stores', (select coalesce(jsonb_agg(s2.id order by s2.id), '[]'::jsonb) from (select st.id from public.stores st where coalesce(st.active, true)
       union select '---' where public.wr_exp_hq(a)) s2 where exists (select 1 from unnest(v_kinds) k where public.wr_can_submit(a, k, s2.id)))) end);
end $$;

-- ---------------------------------------------------------------- 受け取る（ftm-expense の expense_approved）
-- Starts (or resumes) taking one version of a claim. Checked through Funergy＋'s rules first (and undone), so a refused claim saves
-- nothing in Drive. The same version with the same body again is the same answer; with another body it is refused (version_conflict);
-- an older version than one taken is stale_version. A new version is taken only after 経理 returned the claim (in_review while it waits
-- for 経理, already_checked once checked or paid, closed once withdrawn or rejected).
create or replace function public.wr_ftm_begin(p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare c jsonb; s jsonb := public.wr_ftm_setting(); f public.wr_ftm; r public.wr_requests; v_h text := p->>'body_hash'; v_ver integer; v_last integer;
 v_ref integer; v_tok uuid := gen_random_uuid(); v_now timestamptz := now(); v_name text; v_label text;
begin
 if v_h is null or v_h !~ '^[0-9a-f]{64}$' then raise exception 'bad_value'; end if;
 c := public.wr_ftm_input(p);
 v_ver := (c->>'version')::int;
 perform pg_advisory_xact_lock(hashtext('wr_ftm:' || (c->>'request_id')));
 select * into f from public.wr_ftm x where x.ftm_id = c->>'request_id' for update;
 if f.ftm_id is not null then
  if f.kind <> c->>'kind' or f.emp_id <> c->>'emp_id' or f.store_id <> c->>'store_id' then raise exception 'version_conflict'; end if;
  if f.taken ? v_ver::text then
   if f.taken->>(v_ver::text) = v_h then return public.wr_ftm_state(f) || jsonb_build_object('replay', true); end if;
   raise exception 'version_conflict';
  end if;
  if f.state = 'saving' and f.version = v_ver then
   -- 保存中の同じ版：同じ本文なら続きから（一時障害のあとの送り直し・保存中に断った版の同じ本文）。この版は始めたときに版の順を
   -- 確かめてある（Codex の再レビュー 2026-12-10T17:16Z の P1-1：断った版の次の版が一時障害で止まると、送り直しが version_gap になっていた）。
   if f.body_hash <> v_h then raise exception 'version_conflict'; end if;
   if f.lease_until > v_now then raise exception 'busy'; end if;
  else
   -- 受け取っていない版は、今の版（保存中か、保存中に断った版）より古ければ受け取らない（#278 のルーティンのレビュー P2・2026-12-10：
   -- 断った版の次の版を受け取るようにしたので、古い画面からの版 1 の送り直しが版 2 のあとに受け取られて版が戻る道があった）。
   if v_ver < f.version then raise exception 'stale_version'; end if;
   select max(k::int) into v_last from jsonb_object_keys(f.taken) k;
   -- 版は 1 から 1 つずつ（Codex #274 の 3：初めの版が 1000 だと次の版が作れない）。保存中に断った版（refused・受け取っていない）の
   -- 次の版も受け取る（API の約束「FTM で直すなら次の版で」・2026-12-09 の本番前の確認）。
   if public.wr_ftm_refused(f) is not null then v_ref := f.version; end if;
   if v_ver <= coalesce(v_last, 0) then raise exception 'stale_version'; end if;
   if v_ver > greatest(coalesce(v_last, 0), coalesce(v_ref, 0)) + 1 then raise exception 'version_gap'; end if;
   if f.state = 'saving' and f.lease_until > v_now then raise exception 'busy'; end if;
  end if;
  if f.wr_id is not null then
   select * into r from public.wr_requests x where x.id = f.wr_id;
   if r.status in ('checked','paid') then raise exception 'already_checked'; end if;
   if r.status in ('withdrawn','rejected') then raise exception 'closed'; end if;
   if r.status <> 'returned' then raise exception 'in_review'; end if;
  end if;
 end if;
 if f.ftm_id is null and v_ver <> 1 then raise exception 'version_gap'; end if;
 -- 受け付けるのは config の enabled と同じとき（受付 ON・フォルダあり・申請が使える）。添付の無いガソリン代も同じ（Codex #274 の 3）
 if not coalesce((s->>'enabled')::boolean, false) or s->>'folder_id' is null or not public.wr_live() then raise exception 'reimburse_off'; end if;
 perform public.wr_ftm_try(c);
 if f.ftm_id is null then
  insert into public.wr_ftm(ftm_id, kind, emp_id, store_id, version, body, body_hash, state, lease_token, lease_until, attempts)
  values (c->>'request_id', c->>'kind', c->>'emp_id', c->>'store_id', v_ver, c, v_h, 'saving', v_tok, v_now + interval '10 minutes', 1)
  returning * into f;
 else
  update public.wr_ftm set version = v_ver, body = c, body_hash = v_h, state = 'saving', lease_token = v_tok, lease_until = v_now + interval '10 minutes',
   attempts = case when state = 'saving' and version = v_ver then attempts + 1 else 1 end,
   files = case when state = 'saving' and version = v_ver then files else '[]'::jsonb end, updated_at = v_now
  where ftm_id = f.ftm_id returning * into f;
 end if;
 select btrim(coalesce(e.name, '')) into v_name from public.employees e where e.id::text = c->>'emp_id';
 select st.name into v_label from public.stores st where st.id = c->>'store_id';
 return jsonb_build_object('state', 'save', 'lease', v_tok, 'folder_id', s->>'folder_id', 'person', coalesce(nullif(v_name, ''), c->>'emp_id'),
  'store_label', coalesce(v_label, case when c->>'store_id' = '---' then 'HQ' else c->>'store_id' end), 'ym', left(c->>'used_on', 7),
  'used_on', c->>'used_on', 'amount_cents', c->'amount_cents', 'files', c->'files', 'saved', f.files,
  'pins', coalesce(f.pins->(v_ver::text), '{}'::jsonb));
end $$;

-- After the originals are in Drive: takes the claim (the same functions a person uses) and remembers the version. A try whose lease
-- ran out answers busy (the next try resumes); the version already taken answers as taken.
create or replace function public.wr_ftm_done(p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare f public.wr_ftm; v_id uuid; fs jsonb := coalesce(p->'files', '[]'::jsonb); x jsonb; v_now timestamptz := now();
begin
 if coalesce(p->>'request_id', '') !~ '^[A-Za-z0-9_-]{4,64}$' or jsonb_typeof(fs) <> 'array' then raise exception 'bad_value'; end if;
 perform pg_advisory_xact_lock(hashtext('wr_ftm:' || (p->>'request_id')));
 select * into f from public.wr_ftm x where x.ftm_id = p->>'request_id' for update;
 if f.ftm_id is null then raise exception 'not_found'; end if;
 if f.state <> 'saving' or f.lease_token is distinct from (p->>'lease')::uuid then
  if f.taken ? f.version::text then return public.wr_ftm_state(f); end if;
  raise exception 'busy';
 end if;
 -- the originals Drive holds for this version, in the order FTM sent them (each one sha256 of the body)
 if jsonb_array_length(fs) <> jsonb_array_length(f.body->'files') then raise exception 'bad_value'; end if;
 for x in select y from jsonb_array_elements(fs) y loop
  if coalesce(x->>'drive_file_id', '') !~ '^[A-Za-z0-9_-]{1,200}$' or not exists (select 1 from jsonb_array_elements(f.body->'files') b where b->>'sha256' = x->>'sha256') then
   raise exception 'bad_value';
  end if;
 end loop;
 v_id := public.wr_ftm_apply(f.body, fs);
 update public.wr_ftm set wr_id = v_id, state = 'received', lease_token = null, lease_until = null, last_error = null,
  files = (select coalesce(jsonb_agg(jsonb_build_object('sha256', y->>'sha256', 'drive_file_id', y->>'drive_file_id', 'name', left(coalesce(y->>'name', ''), 300),
    'mime', y->>'mime', 'folder_id', y->>'folder_id')), '[]'::jsonb) from jsonb_array_elements(fs) y),
  taken = taken || jsonb_build_object(f.version::text, f.body_hash), updated_at = v_now
 where ftm_id = f.ftm_id returning * into f;
 return public.wr_ftm_state(f);
end $$;

create or replace function public.wr_ftm_fail(p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
begin
 update public.wr_ftm set lease_token = null, lease_until = null, last_error = left(coalesce(p->>'error', 'error'), 200), updated_at = now()
 where ftm_id = p->>'request_id' and state = 'saving' and lease_token is not distinct from (p->>'lease')::uuid;
 return jsonb_build_object('ok', true);
end $$;

-- The Drive ID of one original of the version being saved, decided before it is uploaded (2026-12-09・通常レシートと同じ):
-- the first ID recorded for that version and sha256 stays; a later try gets that one back (and looks for it in Drive by its ID).
create or replace function public.wr_ftm_pin(p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare f public.wr_ftm; v text := p->>'version'; h text := p->>'sha256'; d text := p->>'drive_id';
begin
 if coalesce(p->>'request_id', '') !~ '^[A-Za-z0-9_-]{4,64}$' or coalesce(v, '') !~ '^[0-9]{1,4}$' or coalesce(h, '') !~ '^[0-9a-f]{64}$'
    or coalesce(d, '') !~ '^[A-Za-z0-9_-]{10,200}$' then raise exception 'bad_value'; end if;
 perform pg_advisory_xact_lock(hashtext('wr_ftm:' || (p->>'request_id')));
 select * into f from public.wr_ftm x where x.ftm_id = p->>'request_id' for update;
 if f.ftm_id is null or f.state <> 'saving' or f.version::text <> v or f.lease_token is distinct from (p->>'lease')::uuid then raise exception 'busy'; end if;
 if not exists (select 1 from jsonb_array_elements(f.body->'files') b where b->>'sha256' = h) then raise exception 'bad_value'; end if;
 if f.pins->v ? h then return jsonb_build_object('drive_id', f.pins->v->>h); end if;
 update public.wr_ftm set pins = jsonb_set(pins, array[v], coalesce(pins->v, '{}'::jsonb) || jsonb_build_object(h, d)), updated_at = now()
 where ftm_id = f.ftm_id;
 return jsonb_build_object('drive_id', d);
end $$;

-- 取り下げ（ftm-expense の expense_withdraw）：経理が確認する前だけ。the version must be the last one taken (FTM shows what it withdraws).
create or replace function public.wr_ftm_withdraw(p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare f public.wr_ftm; r public.wr_requests; v_last integer; v_note text := btrim(coalesce(p->>'reason', '')); v_now timestamptz := now(); v_from text;
begin
 if coalesce(p->>'request_id', '') !~ '^[A-Za-z0-9_-]{4,64}$' or jsonb_typeof(p->'version') is distinct from 'number' or (p->>'version') !~ '^[0-9]{1,4}$'
    or v_note = '' or length(v_note) > 400 then raise exception 'bad_value'; end if;
 perform pg_advisory_xact_lock(hashtext('wr_ftm:' || (p->>'request_id')));
 select * into f from public.wr_ftm x where x.ftm_id = p->>'request_id' for update;
 if f.wr_id is null then raise exception 'not_found'; end if;
 select max(k::int) into v_last from jsonb_object_keys(f.taken) k;
 if (p->>'version')::int < v_last then raise exception 'stale_version'; end if;
 if (p->>'version')::int <> v_last then raise exception 'version_conflict'; end if;
 select * into r from public.wr_requests x where x.id = f.wr_id for update;
 if r.status = 'withdrawn' then return public.wr_ftm_state(f) || jsonb_build_object('replay', true); end if;
 if r.status in ('checked','paid') then raise exception 'already_checked'; end if;
 if r.status not in ('approved','returned') then raise exception 'closed'; end if;
 v_from := r.status;
 perform set_config('wr.ftm_write', 'on', true);
 update public.wr_requests set status = 'withdrawn', closed_by = r.requester_name, closed_at = v_now, close_reason = 'FTM で取り下げ：' || v_note,
  rev = r.rev + 1, updated_at = v_now where id = r.id returning * into r;
 insert into public.wr_events(request_id, at, action, from_status, to_status, version, rev, by_emp, by_name, by_role, note)
  values (r.id, v_now, 'withdraw', v_from, 'withdrawn', r.version, r.rev, r.requester_emp, r.requester_name, 'ftm', 'FTM で取り下げ：' || v_note);
 perform set_config('wr.ftm_write', '', true);
 return public.wr_ftm_state(f);
end $$;

-- ---------------------------------------------------------------- Funergy＋ では FTM の申請を直さない・承認しない
-- The buttons: an FTM claim offers no edit, resubmit, withdraw or approve in Funergy＋, and no undo that would put it back to 承認待ち
-- (経理's check, return, payment, duplicate check and undoing a check or a payment stay). Same as 20261213090000 otherwise.
create or replace function public.wr_actions(a jsonb, r public.wr_requests) returns text[]
language plpgsql stable security invoker set search_path = public, pg_temp as $$
declare o text[] := public.wr_actions_v0(a, r); c boolean; v_gm boolean := (a->>'role') in ('ceo','gm'); v_mine boolean;
begin
 if public.ar_on(r) and r.status = 'pending' then
  -- 承認待ちの承認・差し戻し・却下・重複の確認は、ルートで決める（今までの「GM が残りの段を代わりに」はしない）
  o := array(select x from unnest(o) x where x not in ('approve','return','reject','dup_ok'));
  v_mine := public.wr_is_mine(a, r);
  c := public.ar_can_approve(a, r) is not null;
  if c then o := o || 'approve'::text; end if;
  if (c or v_gm) and not v_mine then
   if public.ar_can_return(r) then o := o || 'return'::text; end if;
   o := o || 'reject'::text;
  end if;
  if cardinality(r.dup_codes) > 0 and r.dup_ok_at is null and not v_mine and r.kind in ('mileage','reimburse','expense_pre','lost')
     and (c or v_gm or public.wr_is_acct(a)) then o := o || 'dup_ok'::text; end if;
 end if;
 -- v1264：FTM の申請（段階 3）
 if (r.payload->>'src') = 'ftm' and coalesce(current_setting('wr.ftm_write', true), '') <> 'on' then
  o := array(select x from unnest(o) x where x not in ('edit','resubmit','withdraw','approve') and not (x = 'undo' and r.status in ('approved','pending')));
 end if;
 return o;
end $$;

-- The same rule in the table, whatever function writes: an FTM claim is made and changed (its body, version, amount, store, people)
-- and put back to 承認待ち only by ftm-expense (wr_ftm_apply); a claim not from FTM cannot be made to look like one.
-- It answers 'forbidden: ftm_only …' so that work-requests shows its usual「この操作はできません」(for example 経理 linking an FTM
-- reimbursement to a smaller pre-approval, which would put it back to the GM, or the applicant using a chat photo as its receipt).
create or replace function public.wr_ftm_guard() returns trigger
language plpgsql security invoker set search_path = public, pg_temp as $$
begin
 if coalesce(current_setting('wr.ftm_write', true), '') = 'on' then return new; end if;
 if tg_op = 'INSERT' then
  if (new.payload->>'src') = 'ftm' then raise exception 'forbidden: ftm_only (FTM の申請は ftm-expense だけが作る)'; end if;
  return new;
 end if;
 if (old.payload->>'src') is distinct from 'ftm' and (new.payload->>'src') is distinct from 'ftm' then return new; end if;
 if (new.payload->>'src') is distinct from (old.payload->>'src') or new.payload is distinct from old.payload or new.version <> old.version
    or new.amount_cents is distinct from old.amount_cents or new.use_date is distinct from old.use_date or new.store_id <> old.store_id
    or new.kind <> old.kind or new.requester_emp is distinct from old.requester_emp
    or (new.status = 'pending' and old.status is distinct from 'pending') then
  raise exception 'forbidden: ftm_only (FTM の申請は FTM で直す・承認する)';
 end if;
 return new;
end $$;
drop trigger if exists wr_ftm_guard_trg on public.wr_requests;
create trigger wr_ftm_guard_trg before insert or update on public.wr_requests for each row execute function public.wr_ftm_guard();

-- ---------------------------------------------------------------- 食材の立替 → 店の買い出し（経理の確認で 1 回）
-- app_state wr_food_purchase = {v:1, at, months:{"YYYY-MM":{store:{c:cents, n:count, d:{"YYYY-MM-DD":cents}}}}}: FTM's food
-- reimbursements that 経理 checked (確認済み・未払い・支払済み), on their date of use. Worked out again for the months a change touches.
create or replace function public.wr_ftm_food_month(p_ym text) returns jsonb
language sql stable security invoker set search_path = public, pg_temp as $$
 select jsonb_object_agg(s.store_id, jsonb_build_object('c', s.c, 'n', s.n, 'd', s.d)) from (
  select x.store_id, sum(x.c)::bigint as c, sum(x.n)::int as n, jsonb_object_agg(x.use_day, x.c) as d from (
   select r.store_id, r.use_date::text as use_day, sum(r.amount_cents) as c, count(*) as n from public.wr_requests r
   where r.kind = 'reimburse' and (r.payload->>'src') = 'ftm' and (r.payload->'ftm'->>'cat_kind') = 'food' and r.status in ('checked','paid')
    and r.use_date is not null and to_char(r.use_date, 'YYYY-MM') = p_ym
   group by r.store_id, r.use_date) x group by x.store_id) s;
$$;

create or replace function public.wr_ftm_food_publish(p_months text[]) returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare cur jsonb; ms jsonb; v_ym text; m jsonb; v_now timestamptz := now();
begin
 perform pg_advisory_xact_lock(hashtext('wr_food_purchase'));
 select value::jsonb into cur from public.app_state where key = 'wr_food_purchase' for update;
 ms := case when jsonb_typeof(cur->'months') = 'object' then cur->'months' else '{}'::jsonb end;
 foreach v_ym in array p_months loop
  if v_ym is null or v_ym !~ '^\d{4}-(0[1-9]|1[0-2])$' then continue; end if;
  m := public.wr_ftm_food_month(v_ym);
  ms := case when m is null then ms - v_ym else ms || jsonb_build_object(v_ym, m) end;
 end loop;
 cur := jsonb_build_object('v', 1, 'at', to_char(v_now at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'months', ms);
 insert into public.app_state(key, value, updated_at) values ('wr_food_purchase', cur, v_now)
 on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at;
 return cur;
end $$;

create or replace function public.wr_ftm_food_trg() returns trigger
language plpgsql security invoker set search_path = public, pg_temp as $$
declare v_old boolean := false; v_new boolean;
begin
 -- FTM でない申請（src が無い＝NULL）は false（12/9 のレビュー：NULL のまま進んで通常の立替でも集計を書いていた）
 v_new := coalesce(new.kind = 'reimburse' and (new.payload->>'src') = 'ftm' and (new.payload->'ftm'->>'cat_kind') = 'food', false);
 if tg_op = 'UPDATE' then v_old := coalesce(old.kind = 'reimburse' and (old.payload->>'src') = 'ftm' and (old.payload->'ftm'->>'cat_kind') = 'food', false); end if;
 if not (v_old or v_new) then return null; end if;
 if tg_op = 'UPDATE' and old.status is not distinct from new.status and old.use_date is not distinct from new.use_date and old.store_id is not distinct from new.store_id
    and old.amount_cents is not distinct from new.amount_cents and old.payload is not distinct from new.payload then return null; end if;
 -- only checked or paid claims count: a change that leaves a claim outside them on both sides moves nothing
 if not ((v_new and new.status in ('checked','paid')) or (v_old and old.status in ('checked','paid'))) then return null; end if;
 perform public.wr_ftm_food_publish(array(select distinct x from unnest(array[to_char(new.use_date, 'YYYY-MM'),
   case when tg_op = 'UPDATE' then to_char(old.use_date, 'YYYY-MM') end]) x where x is not null));
 return null;
end $$;
drop trigger if exists wr_ftm_food on public.wr_requests;
create trigger wr_ftm_food after insert or update on public.wr_requests for each row execute function public.wr_ftm_food_trg();

-- wr_food_purchase is written only here (not with the public key). Same as 20261227090000 with one key more.
create or replace function public.ss_guard_key(k text) returns boolean
language sql immutable parallel safe set search_path = public, pg_temp as $$
  select coalesce(k in ('mileage_config', 'career_cfg',
                        'cs_criteria', 'bonus_coef', 'bonus_coef_rng', 'bonus_track', 'bonus_eval_rule', 'bonus_eval_ovr', 'cs_strength_rule', 'cs_guide',
                        'grade_hist',
                        'tip_requests', 'prep_tables', 'prep_certs',
                        'md_all_viewers_gm',
                        'cs_tab_cfg',
                        'inv_unlock',
                        'wr_food_purchase')
                  or (char_length(k) > 17 and left(k, 17) = 'spl_tip_requests_'), false)
$$;
comment on function public.ss_guard_key(text) is
  'v1264: app_state の、公開の鍵で書けないキー（読むのは今までどおり）。v1260 の 17 個＋spl_tip_requests_＋wr_food_purchase（段階 3・SQL だけが書く）。';
revoke all on function public.ss_guard_key(text) from public;
grant execute on function public.ss_guard_key(text) to anon, authenticated, service_role;

do $$ declare f text; begin
 foreach f in array array['wr_ftm_mileage_purposes()','wr_ftm_purpose(public.invoice_expense_categories)','wr_ftm_setting()','wr_ftm_input(jsonb)',
   'wr_ftm_apply(jsonb,jsonb)','wr_ftm_try(jsonb)','wr_ftm_state(public.wr_ftm)','wr_ftm_status(jsonb)','wr_ftm_config(jsonb)','wr_ftm_begin(jsonb)',
   'wr_ftm_done(jsonb)','wr_ftm_fail(jsonb)','wr_ftm_withdraw(jsonb)','wr_ftm_food_month(text)','wr_ftm_food_publish(text[])',
   'wr_ftm_refused(public.wr_ftm)','wr_ftm_pin(jsonb)'] loop
  execute format('revoke all on function public.%s from public, anon, authenticated', f);
  execute format('grant execute on function public.%s to service_role', f);
 end loop;
 revoke all on function public.wr_ftm_guard(), public.wr_ftm_food_trg() from public, anon, authenticated;
end $$;
