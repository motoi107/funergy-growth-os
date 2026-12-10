-- 今回の切替（2026-12-10・#278：原本の Drive の ID の先決め・断られた版の次の版・古い版・保存中の同じ版の続き）だけを戻す。
-- 段階 3 全体を外す db/ftm-reimburse-rollback.sql とは別（あれは受付の設定・申請の記録・関数をすべて消すので、切替の前の v2 の受付も止まる）。
-- 戻すのは wr_ftm_begin・wr_ftm_state を切替の前（v2 が使っていた中身・main 3c5898bc の 20261230090000）にするだけ。pins の列・wr_ftm_pin・
-- wr_ftm_refused は残す（前の関数 v2 は使わない）。保存の途中の立替があれば止まる（新しい関数が始めた保存を前の関数で続けると、原本が 2 つに
-- なりうる）。受付の設定・申請の記録は変えない。2 回流しても同じ。
-- 順番（Codex 2026-12-10T18:18Z の 3：表を押さえるのはこの取引のあいだだけなので、送る側を止めてから切り替える）：
-- ⓪ FTM の送る側で新しい送信・再送を止めてもらう → ① この SQL（SQL エディタで全部を 1 回で流す＝1 つの取引。最初に wr_ftm を押さえ、
-- 保存の途中があれば何も変えずに止まる）→ ② 関数 ftm-expense を v2 に（コミットで固定：3c5898bc:deploy/ftm-reimburse-v1264/3_関数_ftm-expense_index.ts・
-- 一式 fbc635c1…）→ ③ 読み戻して確かめる（関数の sha256・この SQL の 2 関数の md5）→ ④ 送る側を再開。② のあとは 12/10 07:17 HST より前と同じ。
do $$ begin
 lock table public.wr_ftm in share row exclusive mode;
 -- 止まるのは「保存の途中」すべて：正式に断った版（wr_ftm_refused＝業務の理由で断ったもの）だけは途中ではない。
 -- 一時的な失敗（DB の接続が切れた・Drive が答えないなど。record: で始まっても業務の理由でないもの）も途中として止まる（Codex 2026-12-10T18:18Z P1）。
 if exists (select 1 from public.wr_ftm w where w.state = 'saving' and not (w.taken ? w.version::text) and public.wr_ftm_refused(w) is null) then
  raise exception '保存の途中の立替があります（wr_ftm.state = saving・断ったもの以外）。終わるまで待ってから戻してください。何も変えずに止めた';
 end if;
end $$;

create or replace function public.wr_ftm_state(f public.wr_ftm) returns jsonb
language plpgsql stable security invoker set search_path = public, pg_temp as $$
declare r public.wr_requests; v_last integer;
begin
 select max(k::int) into v_last from jsonb_object_keys(f.taken) k;
 if f.wr_id is null then
  -- Decided 2026-12-09 (#275・Moto「任せます」): Funergy＋ refused the claim while its originals were being saved (a category or store
  -- stopped, the employee or the approvers no longer allowed…). The refusal is the answer, not "saving": FTM shows it and does not send
  -- the same body again (once fixed in Funergy＋ the same body is taken, using the originals already saved; or FTM sends a new version).
  if f.lease_token is null and f.last_error ~ '^record:(category_not_usable|store_not_usable|not_allowed|employee_not_active|approver_not_allowed|approval_incomplete|amount_differs|no_rate|no_route|not_live|reimburse_off)$' then
   return jsonb_build_object('request_id', f.ftm_id, 'state', 'refused', 'version', f.version, 'reason', substr(f.last_error, 8), 'retry', false);
  end if;
  return jsonb_build_object('request_id', f.ftm_id, 'state', 'saving', 'version', f.version, 'retry', true);
 end if;
 select * into r from public.wr_requests x where x.id = f.wr_id;
 return jsonb_strip_nulls(jsonb_build_object('request_id', f.ftm_id, 'code', r.code, 'version', v_last,
  'saving_version', case when f.state = 'saving' and f.version > coalesce(v_last, 0) then f.version end,
  'state', case r.status when 'approved' then 'accounting' when 'returned' then 'returned' when 'checked' then 'checked_unpaid' when 'paid' then 'paid'
    when 'withdrawn' then 'withdrawn' when 'rejected' then 'rejected' else 'processing' end,
  'amount_cents', r.amount_cents, 'used_on', r.use_date::text, 'store_id', r.store_id,
  'note', case r.status when 'returned' then r.return_reason when 'rejected' then r.close_reason when 'withdrawn' then r.close_reason end,
  'returned_at', case when r.status = 'returned' then r.returned_at end, 'checked_at', r.checked_at, 'paid_at', r.paid_at, 'pay_date', r.pay_date::text,
  'dup_wait', case when cardinality(r.dup_codes) > 0 and r.dup_ok_at is null and r.status in ('approved','checked') then true end,
  'drive_file_ids', (select jsonb_agg(x->>'drive_file_id') from jsonb_array_elements(f.files) x where coalesce(x->>'drive_file_id', '') <> '')));
end $$;

create or replace function public.wr_ftm_begin(p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare c jsonb; s jsonb := public.wr_ftm_setting(); f public.wr_ftm; r public.wr_requests; v_h text := p->>'body_hash'; v_ver integer; v_last integer;
 v_tok uuid := gen_random_uuid(); v_now timestamptz := now(); v_name text; v_label text;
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
  select max(k::int) into v_last from jsonb_object_keys(f.taken) k;
  -- 版は 1 から 1 つずつ（Codex #274 の 3：初めの版が 1000 だと次の版が作れない）
  if v_ver <= coalesce(v_last, 0) then raise exception 'stale_version'; end if;
  if v_ver > coalesce(v_last, 0) + 1 then raise exception 'version_gap'; end if;
  if f.state = 'saving' and f.version = v_ver and f.body_hash <> v_h then raise exception 'version_conflict'; end if;
  if f.state = 'saving' and f.lease_until > v_now then raise exception 'busy'; end if;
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
  'used_on', c->>'used_on', 'amount_cents', c->'amount_cents', 'files', c->'files', 'saved', f.files);
end $$;
