-- v1278（UI案121・Moto さん 2026-12-23 21:07 HST）：承認の一覧の整理・FTM で承認済みのものは確認なし・予算は承認 1 回で正式な値まで。
-- 前の版：wr_act（20261209090000）・ar_bulk（同）・wr_list・wr_row（20261209090000）・wr_ftm_apply／wr_ftm_withdraw（20261230090000）・wr_ftm_notices（20261227110000）・
-- pe_in_scope（20261218090000）。戻す：db/wr-approval-cleanup-rollback.sql。説明：docs/APPROVAL_CLEANUP_V1278_JA.md。
-- この SQL は決まりだけを変える。今ある申請・予算の記録は 1 行も変えない（11/30 までの記録・修復は deploy/approval-cleanup-v1278/ の別の SQL）。

-- ---------------------------------------------------------------- 1. 予算の額（アプリの dayBudgetFor・s2BudgetDays と同じ計算・セント）
-- parseFloat と同じ読み方。小数の計算もアプリと同じ倍精度で（四捨五入の境目で 1 セントずれないように）
create or replace function public.wr_bg_num(v jsonb) returns double precision
language sql immutable security invoker set search_path = public, pg_temp as $$
 select case jsonb_typeof(v)
  when 'number' then (v #>> '{}')::double precision
  when 'string' then coalesce(substring(v #>> '{}' from '^\s*([+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?)')::double precision, 0)
  else 0 end;
$$;

-- b＝spl_budgets_v2_<店> の 1 店分・da＝daily_actuals_<店>（日ごとの予算の上書きがあれば使う）。
-- 返す：{ days:{ 日付:セント }, total:セント } か、計算できないとき { why }
create or replace function public.wr_bg_days(b jsonb, da jsonb, p_ym text) returns jsonb
language plpgsql stable security invoker set search_path = public, pg_temp as $$
declare m jsonb; dw jsonb; dy jsonb; seg text; v_arr jsonb; v_dow boolean := false; v_seg boolean; d date; k text; ov jsonb; x double precision; v_sum double precision := 0;
 c numeric; o jsonb := '{}'::jsonb; i integer; v_new boolean := p_ym >= '2027-01';
begin
 if p_ym is null or p_ym !~ '^20[0-9]{2}-(0[1-9]|1[0-2])$' then return jsonb_build_object('why', 'format'); end if;
 m := b->'months'->p_ym;
 if jsonb_typeof(m) is distinct from 'object' then return jsonb_build_object('why', 'missing'); end if;
 -- 2027 年から（bq27）：提出した月だけが予算。店の共通の曜日設定・区分の月額は使わない
 if v_new and not (coalesce(jsonb_typeof(m->'sub'), 'null') <> 'null' or coalesce(m->>'status', '') in ('GM承認待ち','承認済み','差し戻し','再提出済み')) then
  return jsonb_build_object('why', 'not_submitted'); end if;
 dw := case when jsonb_typeof(m->'dow') = 'object' then m->'dow' when v_new then null else b->'dow' end;
 dy := case when jsonb_typeof(m->'days') = 'object' then m->'days' end;
 foreach seg in array array['lunch','dinner','takeout'] loop
  if jsonb_typeof(dw->seg) = 'array' then
   for v_arr in select x1 from jsonb_array_elements(dw->seg) x1 loop
    if public.wr_bg_num(v_arr->'guests') > 0 or public.wr_bg_num(v_arr->'orders') > 0 or public.wr_bg_num(v_arr->'spend') > 0 then v_dow := true; end if;
   end loop;
  end if;
 end loop;
 v_seg := not v_new and coalesce(
   coalesce(nullif(public.wr_bg_num(b->'segments'->'lunch'->'sales'), 0), public.wr_bg_num(b->'segments'->'lunch'->'guests') * public.wr_bg_num(b->'segments'->'lunch'->'spend'))
   + coalesce(nullif(public.wr_bg_num(b->'segments'->'dinner'->'sales'), 0), public.wr_bg_num(b->'segments'->'dinner'->'guests') * public.wr_bg_num(b->'segments'->'dinner'->'spend'))
   + public.wr_bg_num(b->'segments'->'takeout'->'orders') * public.wr_bg_num(b->'segments'->'takeout'->'spend'), 0) > 0;
 for d in select g::date from generate_series((p_ym || '-01')::date, ((p_ym || '-01')::date + interval '1 month' - interval '1 day')::date, interval '1 day') g loop
  k := to_char(d, 'YYYY-MM-DD');
  ov := da->k->'budget';
  if coalesce(jsonb_typeof(ov), 'null') <> 'null' then x := public.wr_bg_num(ov);
  elsif coalesce(jsonb_typeof(dy->k), 'null') = 'number' or (jsonb_typeof(dy->k) = 'string' and (dy->>k) ~ '^\s*[+-]?(\.?[0-9])') then x := public.wr_bg_num(dy->k);
  elsif v_dow then
   i := extract(isodow from d)::int - 1;   -- DOW＝月〜日
   x := case when jsonb_typeof(dw->'lunch') = 'array' and jsonb_array_length(dw->'lunch') = 7 then public.wr_bg_num(dw->'lunch'->i->'guests') * public.wr_bg_num(dw->'lunch'->i->'spend') else 0 end
     + case when jsonb_typeof(dw->'dinner') = 'array' and jsonb_array_length(dw->'dinner') = 7 then public.wr_bg_num(dw->'dinner'->i->'guests') * public.wr_bg_num(dw->'dinner'->i->'spend') else 0 end
     + case when jsonb_typeof(dw->'takeout') = 'array' and jsonb_array_length(dw->'takeout') = 7 then public.wr_bg_num(dw->'takeout'->i->'orders') * public.wr_bg_num(dw->'takeout'->i->'spend') else 0 end;
  elsif v_seg then return jsonb_build_object('why', 'format');   -- 区分の月額だけの古い形：定休日の割り方がアプリの中にしかないので、サーバーでは確かめられない
  else x := 0;
  end if;
  v_sum := v_sum + x;
  c := floor(x * 100 + 0.5::double precision)::numeric;
  o := o || jsonb_build_object(k, case when c > 0 then least(c, 10000000000)::bigint else 0 end);
 end loop;
 return jsonb_build_object('days', o, 'total', greatest(floor(v_sum * 100 + 0.5::double precision)::numeric, 0)::bigint);
end $$;

-- ---------------------------------------------------------------- 2. 承認した予算を正式な値に（承認と同じ取引の中で）
-- 店の予算の行を押さえて、今の中身が「承認した版」と日ごとに同じかを確かめてから、その月の状態だけを書く。額・下書き・ほかの月・新しい承認は変えない。
-- 書くのは今の保存と同じ financial_web_commit（版の照合・書いたあとの読み直し・記録）。返す：{ how:'wrote'|'same' } か { why, … }
create or replace function public.wr_budget_commit(r public.wr_requests) returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp set lock_timeout = '2s' as $$
declare k text := 'spl_budgets_v2_' || r.store_id; v_ym text := r.payload->>'ym'; v_val jsonb; v_at timestamptz; b jsonb; m jsonb; da jsonb; n jsonb; v_st text;
 x record; v_stamp text := to_char(timezone('Pacific/Honolulu', coalesce(r.approved_at, now())), 'YYYY/MM/DD HH24:MI'); v_ms bigint; v_ack jsonb; v_how text;
begin
 if r.store_id not in ('F01','F02','F03','F03-G','F04-A','F04-K','F04-P','F05','F06','F07') or coalesce(v_ym, '') !~ '^20[0-9]{2}-(0[1-9]|1[0-2])$' then
  return jsonb_build_object('why', 'format'); end if;
 select s.value, s.updated_at into v_val, v_at from public.app_state s where s.key = k for update;
 if not found or jsonb_typeof(v_val) is distinct from 'array' then return jsonb_build_object('why', 'missing'); end if;
 if jsonb_array_length(v_val) <> 1 or v_val->0->>'storeId' is distinct from r.store_id then return jsonb_build_object('why', 'missing'); end if;
 b := v_val->0; m := b->'months'->v_ym;
 if jsonb_typeof(m) is distinct from 'object' then return jsonb_build_object('why', 'missing'); end if;
 v_st := coalesce(m->>'status', '');
 if v_st = '差し戻し' then return jsonb_build_object('why', 'returned'); end if;
 select s.value into da from public.app_state s where s.key = 'daily_actuals_' || r.store_id;
 n := public.wr_bg_days(b, da, v_ym);
 if n ? 'why' then return jsonb_build_object('why', n->>'why'); end if;
 if jsonb_typeof(r.payload->'days') = 'object' then
  select d.k, public.wr_bg_num(r.payload->'days'->d.k)::bigint as want, public.wr_bg_num(n->'days'->d.k)::bigint as have into x
   from (select jsonb_object_keys(r.payload->'days') as k union select jsonb_object_keys(n->'days')) d
   where public.wr_bg_num(r.payload->'days'->d.k) <> public.wr_bg_num(n->'days'->d.k) order by d.k limit 1;
  if found then return jsonb_build_object('why', case when v_st = '承認済み' then 'newer' else 'differs' end, 'date', x.k, 'want', x.want, 'have', x.have); end if;
 elsif abs((n->>'total')::bigint - coalesce(r.amount_cents, -1)) > 1 then
  return jsonb_build_object('why', case when v_st = '承認済み' then 'newer' else 'differs' end, 'want', r.amount_cents, 'have', (n->>'total')::bigint);
 end if;
 if v_st = '承認済み' then v_how := 'same';
 else
  v_ms := floor(extract(epoch from clock_timestamp()) * 1000)::bigint;
  m := m || jsonb_build_object('status', '承認済み', 'approvedBy', r.approved_by, 'approvedAt', v_stamp, '_ts', v_ms);
  b := jsonb_set(b, array['months', v_ym], m) || jsonb_build_object('approvedBy', r.approved_by, 'approvedAt', v_stamp, 'status', '承認済み', '_statusYm', v_ym, '_ts', v_ms);
  v_ack := public.financial_web_commit(gen_random_uuid(), 'budget-month.save', r.store_id,
   jsonb_build_object(k, jsonb_build_object('value', v_val, 'updated_at', to_char(v_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))),
   jsonb_build_object(k, jsonb_build_array(b)));
  if v_ack->>'status' is distinct from 'committed' then raise exception 'budget_not_committed'; end if;
  v_how := 'wrote';
 end if;
 -- 承認した瞬間の写し（アプリの snapshotApprovedBudget と同じ形）。「同じ」のときは、写しが無いときだけ
 insert into public.app_state(key, value, updated_at) values ('budget_approved_' || r.store_id || '_' || v_ym,
   jsonb_build_object('storeId', r.store_id, 'ym', v_ym, 'by', coalesce(b->'months'->v_ym->>'approvedBy', r.approved_by), 'at', coalesce(b->'months'->v_ym->>'approvedAt', v_stamp),
    'ts', floor(extract(epoch from clock_timestamp()) * 1000)::bigint, 'budget', b), clock_timestamp())
  on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at where v_how = 'wrote';
 return jsonb_build_object('how', v_how);
end $$;

-- 結果を申請に残す。書けた＝acct（経理レビューの「予算」へ）・書けない＝apply_error（承認はそのまま・その月だけやり直せる）。書いた分だけを取り消すので、承認や、ほかの月は戻らない
create or replace function public.wr_budget_write(a jsonb, p_id uuid, p_key text) returns public.wr_requests
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare r public.wr_requests; v_from text; o jsonb; i integer := 0; v_note text; v_now timestamptz;
begin
 select * into r from public.wr_requests x where x.id = p_id for update;
 if r.id is null or r.kind <> 'budget' or r.status not in ('approved','apply_error') then return r; end if;
 v_from := r.status;
 loop
  i := i + 1;
  begin
   o := public.wr_budget_commit(r);
  exception
   when lock_not_available or deadlock_detected then o := jsonb_build_object('why', 'busy');
   when others then o := jsonb_build_object('why', case when sqlerrm like 'financial_guard_version_conflict%' or sqlerrm like 'financial_guard_write%' then 'busy' else 'error' end, 'msg', left(sqlerrm, 120));
  end;
  exit when o->>'why' is distinct from 'busy' or i >= 2;
 end loop;
 v_now := clock_timestamp();
 if o ? 'how' then
  v_note := case when o->>'how' = 'same' then '正式な予算はもう承認済みで、承認した額と同じ（書き直していない）' else '正式な予算に反映した（承認と同時・サーバー）' end;
  update public.wr_requests set status = case when public.wr_s2_acct(r.kind) then 'acct' else 'applied' end, closed_by = a->>'name', closed_at = v_now, close_reason = v_note,
    apply_key = null, apply_emp = null, apply_by = null, apply_at = null, rev = r.rev + 1, updated_at = v_now where id = r.id returning * into r;
 else
  v_note := '正式な予算に反映できなかった（承認は済み・この月だけやり直せる）：' || (o->>'why');
  update public.wr_requests set status = 'apply_error', apply_key = null, apply_emp = null, apply_by = null, apply_at = null, rev = r.rev + 1, updated_at = v_now
   where id = r.id returning * into r;
 end if;
 insert into public.wr_events(request_id, at, action, from_status, to_status, version, rev, by_emp, by_name, by_role, note, client_key, detail)
  values (r.id, v_now, case when o ? 'how' then 'apply_done' else 'apply_fail' end, v_from, r.status, r.version, r.rev, a->>'emp', a->>'name', a->>'role', v_note, p_key, o || jsonb_build_object('server', true));
 return r;
end $$;

-- 反映の結果（画面の「反映完了」「反映エラー」）。サーバーの保存を確かめたときだけ ok
create or replace function public.wr_bg_info(r public.wr_requests) returns jsonb
language sql stable security invoker set search_path = public, pg_temp as $$
 select case when r.kind <> 'budget' then null
  when r.status in ('acct','done','applied') then jsonb_build_object('st', 'ok', 'at', r.closed_at)
  when r.status = 'apply_error' then jsonb_strip_nulls(jsonb_build_object('st', 'error', 'at', e.at, 'why', coalesce(e.detail->>'why', 'error'), 'date', e.detail->>'date',
    'want', (e.detail->>'want')::bigint, 'have', (e.detail->>'have')::bigint))
  when r.status = 'approved' then jsonb_build_object('st', 'wait') end
 from (select 1) one left join lateral (select x.at, x.detail from public.wr_events x where x.request_id = r.id and x.action = 'apply_fail' order by x.id desc limit 1) e on true;
$$;

-- この月だけ反映し直す（画面の操作は今までの apply_start）。再承認はしない
create or replace function public.wr_budget_retry(p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare a jsonb := public.wr_actor(p); v_key text := p->>'client_key'; r public.wr_requests; v_rid uuid; v_act text;
begin
 if v_key is null or v_key !~ '^[A-Za-z0-9_-]{8,80}$' then raise exception 'bad_value'; end if;
 perform pg_advisory_xact_lock(hashtext('wr_key:' || v_key));
 select e.request_id, e.action into v_rid, v_act from public.wr_events e where e.client_key = v_key;
 if v_rid is not null then
  select * into r from public.wr_requests x where x.id = v_rid;
  if not public.wr_visible(a, r) or v_act not in ('apply_done','apply_fail') or not (coalesce(p->>'id', '') = r.id::text or coalesce(p->>'code', '') = r.code) then raise exception 'conflict'; end if;
  return public.wr_row(a, r) || jsonb_build_object('replay', true);
 end if;
 r := public.wr_find(a, p);
 select * into r from public.wr_requests x where x.id = r.id for update;
 if not (jsonb_typeof(p->'expect_rev') = 'number' and (p->>'expect_rev')::int = r.rev) then raise exception 'conflict'; end if;
 if not ('apply_start' = any(public.wr_actions(a, r))) then raise exception 'forbidden'; end if;
 r := public.wr_budget_write(a, r.id, v_key);
 return public.wr_row(a, r);
end $$;

-- ---------------------------------------------------------------- 3. FTM で承認済みの経費：経理の確認を省く（Moto さん 12/23「確認は必要ありません、全て承認として扱う」）
-- 支払い待ち（checked）へ。支払いは今までどおり経理・Payroll。重複の候補が残っているものだけは、二重払いを防ぐため経理の確かめを待つ
create or replace function public.wr_ftm_skip_check(p_id uuid) returns boolean
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare r public.wr_requests; v_now timestamptz := now();
begin
 select * into r from public.wr_requests x where x.id = p_id for update;
 if r.id is null or (r.payload->>'src') is distinct from 'ftm' or r.kind not in ('mileage','reimburse') or r.status <> 'approved' then return false; end if;
 if cardinality(r.dup_codes) > 0 and r.dup_ok_at is null then return false; end if;
 update public.wr_requests set status = 'checked', checked_by = 'FTM で承認済み（自動）', checked_emp = null, checked_at = v_now, rev = r.rev + 1, updated_at = v_now
  where id = r.id returning * into r;
 insert into public.wr_events(request_id, at, action, from_status, to_status, version, rev, by_name, by_role, note)
  values (r.id, v_now, 'check', 'approved', 'checked', r.version, r.rev, 'FTM で承認済み（自動）', 'ftm', 'FTM で承認済みのため、経理の確認を省いて支払い待ちにした');
 return true;
end $$;

-- 自動で支払い待ちにしただけで、まだ Payroll の出力に入っていない（FTM から取り下げられる）
create or replace function public.wr_ftm_auto_open(r public.wr_requests) returns boolean
language sql stable security invoker set search_path = public, pg_temp as $$
 select r.status = 'checked' and r.checked_emp is null and r.checked_by = 'FTM で承認済み（自動）'
  and not exists (select 1 from public.pe_paid_req x where x.request_id = r.id)
  and not exists (select 1 from public.pe_alloc z join public.pe_exports x on x.period = z.period where z.request_id = r.id and z.off_at is null);
$$;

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
 perform public.wr_ftm_skip_check(r.id);   -- v1278：FTM で承認済み＝経理の確認は省く（重複の候補が残るものだけ経理へ）
 perform set_config('wr.ftm_write', '', true);
 return r.id;
end $$;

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
 -- v1278：自動で支払い待ちにしたもの（人の経理の確認が無い）は、Payroll の出力に入る前なら今までどおり取り下げられる
 if r.status = 'paid' or (r.status = 'checked' and not public.wr_ftm_auto_open(r)) then raise exception 'already_checked'; end if;
 if r.status not in ('approved','returned','checked') then raise exception 'closed'; end if;
 v_from := r.status;
 perform set_config('wr.ftm_write', 'on', true);
 update public.wr_requests set status = 'withdrawn', checked_by = null, checked_emp = null, checked_at = null, closed_by = r.requester_name, closed_at = v_now, close_reason = 'FTM で取り下げ：' || v_note,
  rev = r.rev + 1, updated_at = v_now where id = r.id returning * into r;
 update public.pe_alloc set off_at = v_now, off_name = 'auto', off_reason = 'withdrawn' where request_id = r.id and off_at is null;
 insert into public.wr_events(request_id, at, action, from_status, to_status, version, rev, by_emp, by_name, by_role, note)
  values (r.id, v_now, 'withdraw', v_from, 'withdrawn', r.version, r.rev, r.requester_emp, r.requester_name, 'ftm', 'FTM で取り下げ：' || v_note);
 perform set_config('wr.ftm_write', '', true);
 return public.wr_ftm_state(f);
end $$;

-- ---------------------------------------------------------------- 4. 操作の入口（今までの wr_act を wr_act_v1 に残し、予算と FTM だけ続きをする）
create or replace function public.wr_act_v1(p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare v_id uuid; r public.wr_requests;
begin
 if coalesce(p->>'action', '') = 'approve' and public.ar_live() then
  if nullif(p->>'id', '') is not null then
   begin v_id := (p->>'id')::uuid; exception when others then v_id := null; end;
   select * into r from public.wr_requests x where x.id = v_id;
  elsif nullif(p->>'code', '') is not null then
   select * into r from public.wr_requests x where x.code = p->>'code';
  end if;
  if r.id is not null and r.route is not null
     and (r.status = 'pending' or exists (select 1 from public.wr_events e where e.client_key = p->>'client_key' and e.request_id = r.id)) then
   return public.ar_act_approve(p);
  end if;
 end if;
 return public.wr_act_v0(p);
end $$;

create or replace function public.wr_act(p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare v_act text := coalesce(p->>'action', ''); v_id uuid; r public.wr_requests; res jsonb; a jsonb;
begin
 if v_act = 'apply_start' then
  if nullif(p->>'id', '') is not null then
   begin v_id := (p->>'id')::uuid; exception when others then v_id := null; end;
   select * into r from public.wr_requests x where x.id = v_id;
  elsif nullif(p->>'code', '') is not null then
   select * into r from public.wr_requests x where x.code = p->>'code';
  end if;
  if r.kind = 'budget' then return public.wr_budget_retry(p); end if;
 end if;
 res := public.wr_act_v1(p);
 if v_act = 'approve' and res->>'kind' = 'budget' and res->>'status' = 'approved' then
  a := public.wr_actor(p);
  r := public.wr_budget_write(a, (res->>'id')::uuid, null);
  return public.wr_row(a, r) || case when res ? 'replay' then jsonb_build_object('replay', true) else '{}'::jsonb end;
 end if;
 if v_act = 'dup_ok' and res->>'status' = 'approved' and res->'payload'->>'src' = 'ftm' then
  if public.wr_ftm_skip_check((res->>'id')::uuid) then
   a := public.wr_actor(p);
   select * into r from public.wr_requests x where x.id = (res->>'id')::uuid;
   return public.wr_row(a, r);
  end if;
 end if;
 return res;
end $$;

create or replace function public.ar_bulk(p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare a jsonb := public.wr_actor(p); v_id text := p->>'client_key'; b public.ar_bulk; it jsonb; r public.wr_requests; v_res jsonb := '[]'::jsonb;
 v_out text; v_why text; v_key text; res jsonb; v_seen text[] := '{}'::text[]; v_items jsonb := p->'items'; v_base jsonb; v_now timestamptz := now(); v_pre integer;
begin
 if (a->>'role') not in ('ceo','gm') then raise exception 'forbidden'; end if;
 if v_id is null or v_id !~ '^[A-Za-z0-9_-]{8,80}$' then raise exception 'bad_value'; end if;
 if jsonb_typeof(v_items) is distinct from 'array' or jsonb_array_length(v_items) < 1 or jsonb_array_length(v_items) > 200 then raise exception 'bad_value'; end if;
 for it in select x from jsonb_array_elements(v_items) x loop
  if jsonb_typeof(it) <> 'object' or jsonb_typeof(it->'rev') is distinct from 'number' or coalesce(it->>'id', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     or (it->>'id') = any(v_seen) then raise exception 'bad_value'; end if;
  v_seen := v_seen || (it->>'id');
 end loop;
 perform pg_advisory_xact_lock(hashtext('ar_bulk:' || v_id));
 select * into b from public.ar_bulk x where x.id = v_id;
 if b.id is not null then
  if b.by_emp is distinct from a->>'emp' or b.items is distinct from v_items then raise exception 'conflict'; end if;
  return jsonb_build_object('bulk_id', b.id, 'at', b.at, 'results', b.results, 'counts', public.ar_bulk_counts(b.results), 'replay', true);
 end if;
 v_base := p - 'items' - 'client_key' - 'note' - 'action' - 'id' - 'code' - 'expect_rev' - 'bulk_id';
 for it in select x from jsonb_array_elements(v_items) x loop
  v_out := null; v_why := null; res := null;
  select * into r from public.wr_requests x where x.id = (it->>'id')::uuid;
  if r.id is null or not public.wr_visible(a, r) then v_out := 'skip'; v_why := 'not_found'; r := null;
  elsif r.rev <> (it->>'rev')::int then v_out := 'skip'; v_why := 'stale';
  elsif r.status <> 'pending' then v_out := 'skip'; v_why := 'not_pending';
  elsif public.wr_is_mine(a, r) and not (public.ar_on(r) and public.ar_self_ok(r, r.route->>'self')) then v_out := 'skip'; v_why := 'own';
  elsif not public.ar_on(r) and public.wr_is_s2(r.kind) and r.step is distinct from 'gm' then v_out := 'skip'; v_why := 'not_your_stage';
  elsif not ('approve' = any(public.wr_actions(a, r))) then v_out := 'skip'; v_why := case when public.ar_on(r) then 'not_your_stage' else 'not_allowed' end;
  end if;
  if v_out is null then
   v_key := 'bk-' || substr(md5(v_id || ':' || (it->>'id')), 1, 28);
   v_pre := case when r.route is not null and public.ar_on(r) then coalesce((r.route->>'cur')::int, 0) end;
   begin
    res := public.wr_act(v_base || jsonb_build_object('id', it->>'id', 'action', 'approve', 'expect_rev', (it->>'rev')::int, 'client_key', v_key, 'bulk_id', v_id));
    update public.wr_events set bulk_id = v_id where client_key = v_key and bulk_id is null;
    v_out := case when res->>'status' <> 'pending' then 'final' else 'next' end;   -- v1278：予算は承認と同じ取引で反映まで進む（acct／apply_error）
    -- 「全員」の段で、まだほかの枠が残っている（段は進んでいない）＝ stage
    if v_out = 'next' and v_pre is not null then
     select * into r from public.wr_requests x where x.id = (it->>'id')::uuid;
     if r.status = 'pending' and r.route is not null and coalesce((r.route->>'cur')::int, 0) = v_pre then v_out := 'stage'; end if;
    end if;
   exception when others then
    v_why := case when sqlerrm in ('conflict','forbidden','not_found','bad_value') then sqlerrm else 'error' end;
    v_out := case when v_why in ('conflict','forbidden','not_found') then 'skip' else 'failed' end;
    if v_why = 'conflict' then v_why := 'stale'; elsif v_why = 'forbidden' then v_why := 'not_allowed'; end if;
   end;
   select * into r from public.wr_requests x where x.id = (it->>'id')::uuid;
  end if;
  v_res := v_res || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('id', it->>'id', 'code', r.code, 'kind', r.kind, 'outcome', v_out, 'reason', v_why,
    'status', r.status, 'rev', r.rev, 'next', case when v_out in ('next','stage') then public.wr_next(r) end,
    'bg', case when v_out = 'final' and r.kind = 'budget' then public.wr_bg_info(r) end)));
 end loop;
 insert into public.ar_bulk(id, by_emp, by_name, by_role, at, items, results) values (v_id, a->>'emp', a->>'name', a->>'role', v_now, v_items, v_res);
 return jsonb_build_object('bulk_id', v_id, 'at', v_now, 'results', v_res, 'counts', public.ar_bulk_counts(v_res));
end $$;

-- ---------------------------------------------------------------- 5. 一覧の分け方
-- do＝この画面で、いま、この人が決めるもの（承認・差し戻し・却下、反映のやり直し）／open＝まだ決まっていない（ほかの人の番・本人の直し）／log＝決まったもの（過去ログ。経理の確認・支払いが残るものは経理レビューに出る）
create or replace function public.wr_lane(a jsonb, r public.wr_requests) returns text
language sql stable security invoker set search_path = public, pg_temp as $$
 select case
  when r.status = 'pending' then case when 'approve' = any(public.wr_actions(a, r)) then 'do' else 'open' end
  when r.status = 'returned' then 'open'
  when r.status in ('approved','apply_error') and r.kind not in ('mileage','reimburse','expense_pre','lost') then
   case when public.wr_actions(a, r) && array['apply_start','apply_done'] then 'do' else 'open' end
  else 'log' end;
$$;

-- 申請の行に、分け方（lane）と予算の反映の結果（bg）を足す（一覧・明細・操作の答えのどれにも）
create or replace function public.wr_row(a jsonb, r public.wr_requests) returns jsonb
language sql stable security invoker set search_path = public, pg_temp as $$
 select public.wr_row_v0(a, r) || case when public.ar_on(r) then jsonb_build_object('route', public.ar_route_view(a, r)) else '{}'::jsonb end
  || jsonb_strip_nulls(jsonb_build_object('lane', public.wr_lane(a, r), 'bg', public.wr_bg_info(r)));
$$;

create or replace function public.wr_list(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path = public, pg_temp as $$
declare a jsonb := public.wr_actor(p); v_scope text := coalesce(p->>'scope', 'todo'); v_state text := coalesce(p->>'state', 'open');
 v_kind text := nullif(p->>'kind', ''); v_store text := nullif(p->>'store', ''); v_from date; v_to date; v_lim integer;
 v_rows jsonb; v_counts jsonb;
begin
 if v_scope not in ('todo','mine','team') or v_state not in ('open','closed','all') then raise exception 'bad_value'; end if;
 begin v_from := nullif(p->>'from', '')::date; v_to := nullif(p->>'to', '')::date; exception when others then raise exception 'bad_value'; end;
 v_lim := least(greatest(coalesce((p->>'limit')::int, 300), 1), 1000);
 -- open は今までどおり（経理レビューが読む）。closed＝過去ログ：決まったもの全部。todo＝承認するものだけ（経理の確認・支払い・重複の確かめは数えない）
 select coalesce(jsonb_agg(public.wr_row(a, r) order by r.submitted_at desc, r.code desc), '[]'::jsonb) into v_rows from (
  select r.* from public.wr_requests r
   where public.wr_visible(a, r)
    and (v_kind is null or r.kind = v_kind) and (v_store is null or r.store_id = v_store)
    and (v_from is null or timezone('Pacific/Honolulu', r.submitted_at)::date >= v_from)
    and (v_to is null or timezone('Pacific/Honolulu', r.submitted_at)::date <= v_to)
    and case v_state when 'open' then r.status in ('pending','returned','approved','checked','apply_error','acct')
                     when 'closed' then r.status in ('paid','done','rejected','withdrawn','applied','checked','acct')
                       or (r.status = 'approved' and r.kind in ('mileage','reimburse','expense_pre','lost')) else true end
    and case v_scope when 'mine' then public.wr_is_mine(a, r)
                     when 'todo' then r.status in ('pending','approved','apply_error') and public.wr_lane(a, r) = 'do'
                     else true end
   order by r.submitted_at desc, r.code desc limit v_lim) r;
 select jsonb_build_object(
   'todo', count(*) filter (where r.status in ('pending','approved','apply_error') and public.wr_lane(a, r) = 'do'),
   'fix', count(*) filter (where r.status = 'returned' and 'resubmit' = any(public.wr_actions(a, r))),
   'returned', count(*) filter (where r.status = 'returned'),
   'waiting_pay', count(*) filter (where r.status in ('approved','checked') and r.kind in ('mileage','reimburse','expense_pre')),
   'acct2', count(*) filter (where r.status = 'acct'),
   'acct_open', count(*) filter (where r.status in ('checked','acct') or (r.status = 'approved' and r.kind in ('mileage','reimburse','expense_pre','lost'))),
   'stuck7', count(*) filter (where r.updated_at < now() - interval '7 days' and (r.status in ('pending','returned','apply_error') or (r.status = 'approved' and r.kind not in ('mileage','reimburse','expense_pre','lost')))),
   'mine_open', count(*) filter (where public.wr_is_mine(a, r)))
  into v_counts
  from public.wr_requests r where public.wr_visible(a, r) and r.status in ('pending','returned','approved','checked','apply_error','acct');
 return jsonb_build_object('rows', v_rows, 'counts', v_counts, 'me', a, 'live', public.wr_live(), 's2', public.wr_s2_live(), 'lanes', 1);
end $$;

-- FTM の受け箱：承認するのは FTM だけなので、この画面の件数（todo）には数えない。wait＝FTM でまだ承認されていない・stuck＝FTM が送信中のまま 1 日以上（経理に未着）。
-- 履歴には決まったものだけ。Funergy＋ に届いた経費（forwarded）は申請の行に出るので、ここには出さない
create or replace function public.wr_ftm_notices(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path = pg_catalog, pg_temp as $$
declare actor jsonb := public.wr_actor(p); result jsonb;
begin
 if coalesce(actor->>'role', '') not in ('gm','office') then return '{"rows":[],"todo":0,"wait":0,"stuck":0}'::jsonb; end if;
 with allowed as materialized (
  select n.*, e.name as requester_name,
   case when n.state in ('pending','attention') then 'wait'
        when n.state = 'sending' then case when n.changed_ms < extract(epoch from now() - interval '24 hours') * 1000 then 'stuck' else 'wait' end
        when n.state = 'returned' then 'open' else 'log' end as lane
  from ftm_benefits_private.inbox n left join public.employees e on e.id::text = n.employee
  where (actor->>'role' = 'gm' or n.kind = 'receipt') and n.state <> 'forwarded'
   and not (n.kind in ('gas','reimburse') and n.state = 'sending'
        and exists (select 1 from public.wr_ftm f where f.ftm_id = n.ticket and f.wr_id is not null))
 ), page as (
   select * from allowed where case p->>'tab' when 'history' then lane = 'log' when 'team' then true else false end
   order by changed_ms desc, ticket limit 500
 )
 select jsonb_build_object('todo', 0,
   'wait', (select count(*) from allowed where state in ('pending','attention')),
   'stuck', (select count(*) from allowed where lane = 'stuck'),
   'rows', coalesce((select jsonb_agg(jsonb_build_object('code', left(ticket, 8), 'at', changed_ms, 'kind', kind,
    'state', state, 'lane', lane, 'requester_name', requester_name) order by changed_ms desc, ticket) from page), '[]'::jsonb)) into result;
 return result;
end $$;

-- ---------------------------------------------------------------- 6. まとめて「精算済み」と記録したもの（支払った日の記録が無い）は、Payroll の計算に入れない
create table if not exists public.wr_settled (
 request_id uuid primary key references public.wr_requests(id),
 batch text not null check (batch ~ '^[A-Za-z0-9_-]{1,40}$'),
 prev jsonb not null,             -- 前の状態（元に戻すとき）
 at timestamptz not null default now());
alter table public.wr_settled enable row level security;
revoke all on public.wr_settled from public, anon, authenticated;
grant select, insert, update, delete on public.wr_settled to service_role;

create or replace function public.pe_in_scope(r public.wr_requests) returns boolean
language sql stable security invoker set search_path = public, pg_temp as $$
 select r.kind in ('mileage', 'reimburse') and r.status in ('checked', 'paid') and r.amount_cents is not null
  and not (r.status = 'paid' and r.paid_at is null and exists (select 1 from public.wr_settled s where s.request_id = r.id));
$$;

create or replace function public.wr_stage(p jsonb) returns jsonb
language sql stable security invoker set search_path = public, pg_temp as $$ select jsonb_build_object('stage', 10) $$;

do $$ declare f text; begin
 foreach f in array array['wr_bg_num(jsonb)','wr_bg_days(jsonb,jsonb,text)','wr_budget_commit(public.wr_requests)','wr_budget_write(jsonb,uuid,text)','wr_bg_info(public.wr_requests)',
   'wr_budget_retry(jsonb)','wr_ftm_skip_check(uuid)','wr_ftm_auto_open(public.wr_requests)','wr_act(jsonb)','wr_act_v1(jsonb)','ar_bulk(jsonb)','wr_ftm_apply(jsonb,jsonb)',
   'wr_ftm_withdraw(jsonb)','wr_lane(jsonb,public.wr_requests)','wr_row(jsonb,public.wr_requests)','wr_list(jsonb)','wr_ftm_notices(jsonb)','pe_in_scope(public.wr_requests)','wr_stage(jsonb)'] loop
  execute format('revoke all on function public.%s from public, anon, authenticated', f);
  execute format('grant execute on function public.%s to service_role', f);
 end loop;
end $$;
