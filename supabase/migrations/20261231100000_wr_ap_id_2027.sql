-- 2027 年からの予算の提出（v1245・bq27SubmitMonths）がワークセンターに出なかった（Moto さん 2026-12-09 20:20 HST）。
-- 原因：同じ時刻で 3 か月を出すので、前の承認の番号に「_年月」が付く（ap1796422301549_202701）。ワークセンターの申請は
-- ap＋数字だけを受け付けていて（work-requests・wr_s2_norm・wr_s3_import）、提出のときの登録が 400 で断られていた。
-- 直し：ap＋数字のあとに「_20YYMM」（月は 01〜12）を 1 つだけ認める。ほかは同じ（本番の中身と md5 一致を確かめてから置き換える）。
-- 流し直せる。戻す：db/wr-ap-id-2027-rollback.sql。
do $g$
declare v text;
begin
  select md5(p.prosrc) into v from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='wr_s2_norm';
  if v is distinct from '0b5a2a1411476cba3f265772b6edff73' and v is distinct from '221aa9c389a4805a923e78b33caff2d6' then raise exception 'wr_s2_norm が想定と違う（%）。入れずに止めた', v; end if;
  select md5(p.prosrc) into v from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='wr_s3_import';
  if v is distinct from '474de0b3daf0011fd6f857d214ab1d3e' and v is distinct from 'b5eea8eb788ee855d7ab892e538b43cc' then raise exception 'wr_s3_import が想定と違う（%）。入れずに止めた', v; end if;
end $g$;

create or replace function public.wr_s2_norm(p_kind text, p jsonb) returns jsonb
language plpgsql stable security invoker set search_path = public, pg_temp as $$
declare o jsonb := coalesce(p, '{}'::jsonb); v_cents bigint; v_ym text; k text;
begin
 if jsonb_typeof(o) <> 'object' or not public.wr_is_s2(p_kind) then raise exception 'bad_value'; end if;
 if coalesce(o->>'ap_id', '') !~ '^ap[0-9]{6,20}(_20[0-9]{2}(0[1-9]|1[0-2]))?$' then raise exception 'bad_value'; end if;
 if btrim(coalesce(o->>'title', '')) = '' or length(o->>'title') > 200 then raise exception 'bad_value'; end if;
 v_ym := nullif(o->>'ym', '');
 if v_ym is not null and v_ym !~ '^20[0-9]{2}-(0[1-9]|1[0-2])$' then raise exception 'bad_value'; end if;
 if p_kind in ('budget','plan') and v_ym is null then raise exception 'bad_value'; end if;
 if p_kind = 'budget' then
  -- 整数のセントだけ（小数・指数・負の数は bad_value。cast のエラーにしない・Claude #149 P3）
  if jsonb_typeof(o->'total_cents') <> 'number' or (o->>'total_cents') !~ '^[0-9]{1,12}$' then raise exception 'bad_value'; end if;
  v_cents := (o->>'total_cents')::bigint;
  if v_cents < 0 or v_cents > 100000000000 then raise exception 'bad_value'; end if;
  if o ? 'days' then
   if jsonb_typeof(o->'days') <> 'object' or (select count(*) from jsonb_object_keys(o->'days')) > 31 then raise exception 'bad_value'; end if;
   for k in select jsonb_object_keys(o->'days') loop
    if k !~ ('^' || v_ym || '-(0[1-9]|[12][0-9]|3[01])$') or jsonb_typeof(o->'days'->k) <> 'number'
       or (o->'days'->>k) !~ '^[0-9]{1,11}$' or (o->'days'->>k)::bigint > 10000000000 then raise exception 'bad_value'; end if;
   end loop;
  end if;
 end if;
 return jsonb_build_object('payload', o, 'amount_cents', v_cents);
end $$;

create or replace function public.wr_s3_import(p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare a jsonb := public.wr_actor(p); it jsonb; x jsonb; v_ap text; v_kind text; v_store text; v_st text; v_res text; v_day date; n jsonb; v_pl jsonb;
 v_cents bigint; v_name text; v_emp text; v_steps text[]; v_at timestamptz; v_now timestamptz := now(); r public.wr_requests; v_hist boolean;
 o jsonb := '[]'::jsonb; v_known jsonb; v_marks jsonb; v_kcode text; v_bg text[] := '{}'::text[]; v_k text;
begin
 if (a->>'role') not in ('ceo','gm') then raise exception 'forbidden'; end if;
 if not public.wr_s2_live() then raise exception 'not_live'; end if;
 if jsonb_typeof(p->'items') <> 'array' or jsonb_array_length(p->'items') > 100 then raise exception 'bad_value'; end if;
 perform pg_advisory_xact_lock(hashtext('wr_s3_import'));
 -- #153 の Codex（6880375329）：予算は、通常の予算の申請（wr_submit_s2）と同じ店・月の鍵（wr_bg:<店>:<月>）を取ってから
 --   「同じ店・同じ月の申請があるか」を確かめる（取らないと、同時に来たとき両方が「無い」と見て承認待ちが 2 件になる）。
 --   鍵は何も書く前に、予算の行の分を全部、決まった順（文字の順）で取る（途中で取ると、番号（wr_counters）の行の鍵と待ち合って止まりうる）。
 --   wr_s2_norm は ym を変えないので、ここで取る鍵とあとで確かめる店・月は同じ（違えば bad_value）。
 for v_k in select distinct 'wr_bg:' || (e->>'store_id') || ':' || (e->'payload'->>'ym') from jsonb_array_elements(p->'items') e
   where jsonb_typeof(e) = 'object' and e->>'kind' = 'budget' and coalesce(e->>'store_id', '') ~ '^[A-Za-z0-9_-]{1,30}$'
     and jsonb_typeof(e->'payload') = 'object' and coalesce(e->'payload'->>'ym', '') ~ '^20[0-9]{2}-(0[1-9]|1[0-2])$' order by 1 loop
  perform pg_advisory_xact_lock(hashtext(v_k));
  v_bg := v_bg || v_k;
 end loop;
 for it in select jsonb_array_elements(p->'items') loop
  if jsonb_typeof(it) <> 'object' then raise exception 'bad_value'; end if;
  v_ap := it->>'ap_id';
  if coalesce(v_ap, '') !~ '^ap[0-9]{6,20}(_20[0-9]{2}(0[1-9]|1[0-2]))?$' then raise exception 'bad_value'; end if;
  v_res := null; v_hist := false; r := null; v_kcode := null;
  x := public.wr_s3_src(v_ap);
  v_kind := public.wr_s3_kind(x->>'type');
  v_store := it->>'store_id';
  if x is null then v_res := 'missing';
  elsif coalesce(x->'_deleted' = 'true'::jsonb, false) then v_res := 'deleted';
  elsif v_kind is null or v_kind is distinct from (it->>'kind') then v_res := 'kind';
  elsif coalesce(x->>'wrq', '') in ('1', 'true') then v_res := 'in_wc';
  elsif exists (select 1 from public.wr_requests q where q.ap_id = v_ap or q.legacy_ref = 'ap:' || v_ap) then
   v_res := 'known';
   select q.code into v_kcode from public.wr_requests q where (q.ap_id = v_ap or q.legacy_ref = 'ap:' || v_ap) and not public.wr_s3_hist(q) order by q.created_at limit 1;
  elsif coalesce(v_store, '') !~ '^[A-Za-z0-9_-]{1,30}$' or not public.wr_s3_store_ok(v_store, x->>'store') then v_res := 'store';
  else
   v_st := case x->>'status' when 'pending' then 'pending' when 'approved' then 'applied' when 'rejected' then 'rejected' when 'withdrawn' then 'withdrawn' end;
   if v_st is null then v_res := 'status';
   elsif v_st <> 'pending' then
    v_day := public.wr_s3_day(x);
    if v_day is null or v_day < date '2026-01-01' then v_res := 'old'; else v_hist := true; end if;
   end if;
  end if;
  if v_res is null then
   n := public.wr_s2_norm(v_kind, it->'payload');
   v_pl := n->'payload'; v_cents := (n->>'amount_cents')::bigint;
   if v_pl->>'ap_id' is distinct from v_ap then raise exception 'bad_value'; end if;
   -- 履歴の予算：いまの予算の額は承認したときの額と違うことがある → 額と日ごとは残さない
   if v_hist then v_pl := v_pl - 'days' - 'total_cents' - 'basis' - 'focus'; v_cents := null; end if;
   -- 承認待ちの予算：同じ店・同じ月にもう申請があれば、そちら（段階 2 で出た新しい版）を使う（店・月の鍵は最初に取った）
   if v_kind = 'budget' and not v_hist and not (('wr_bg:' || v_store || ':' || (v_pl->>'ym')) = any(v_bg)) then raise exception 'bad_value'; end if;
   if v_kind = 'budget' and not v_hist and exists (select 1 from public.wr_requests q where q.kind = 'budget' and q.store_id = v_store
       and q.payload->>'ym' = v_pl->>'ym' and q.status not in ('withdrawn','rejected') and not public.wr_s3_hist(q)) then v_res := 'known'; end if;
  end if;
  if v_res is null then
   v_name := coalesce(nullif(btrim(coalesce(x->>'from', '')), ''), nullif(v_pl->>'from_name', ''), '（記録なし）');
   v_emp := public.wr_emp_by_name(v_name);
   v_steps := case when v_hist then null else public.wr_s2_steps(v_kind, v_store, v_emp) end;
   v_at := coalesce(public.wr_ms_time(v_ap), v_now);
   insert into public.wr_requests(code, kind, status, store_id, requester_emp, requester_name, target_name, payload, amount_cents, use_date,
     steps, step, ap_id, approved_by, closed_by, close_reason, legacy, legacy_ref, legacy_info, submitted_at, created_at, updated_at)
    values (public.wr_new_code(v_kind, v_at), v_kind, v_st, v_store, v_emp, v_name, nullif(btrim(coalesce(v_pl->>'target_name', '')), ''), v_pl, v_cents,
     (timezone('Pacific/Honolulu', v_at))::date, v_steps, v_steps[1], case when v_kind = 'budget' and v_hist then null else v_ap end,
     case when v_st = 'applied' then nullif(x->>'decidedBy', '') end,
     case when v_st in ('rejected','withdrawn') then nullif(x->>'decidedBy', '') end,
     case when v_st = 'rejected' then nullif(left(coalesce(x->>'rejectReason', ''), 400), '') end,
     true, 'ap:' || v_ap,
     jsonb_strip_nulls(jsonb_build_object('src', 'approvals', 'id', v_ap, 'type', x->>'type', 'status', x->>'status', 'hist', case when v_hist then 'true' end,
      'from', x->>'from', 'date', x->>'date', 'decidedBy', x->>'decidedBy', 'decidedAt', x->>'decidedAt', 'decidedDay', v_day, 'rejectReason', left(coalesce(x->>'rejectReason', ''), 400),
      'via', x->>'via', 'by', a->>'name', 'at', v_now)),
     v_at, v_now, v_now)
    returning * into r;
   insert into public.wr_versions(request_id, version, payload, amount_cents, use_date, by_emp, by_name, at, note)
    values (r.id, 1, r.payload, r.amount_cents, r.use_date, v_emp, v_name, v_at, '前の承認タブの記録を写した');
   insert into public.wr_events(request_id, at, action, from_status, to_status, version, rev, by_emp, by_name, by_role, note)
    values (r.id, v_now, 'legacy_import', null, v_st, 1, 1, a->>'emp', a->>'name', a->>'role',
     '前の承認タブの記録（' || case x->>'status' when 'pending' then '承認待ち' when 'approved' then '承認' when 'rejected' then '却下' else '取り下げ' end || '）を写した');
   v_res := case when v_hist then 'history' else 'pending' end;
  end if;
  o := o || jsonb_strip_nulls(jsonb_build_object('ap_id', v_ap, 'result', v_res, 'code', coalesce(r.code, v_kcode)));
 end loop;
 select coalesce(jsonb_agg(q.legacy_info->>'id' order by q.legacy_info->>'id'), '[]'::jsonb),
        coalesce(jsonb_agg(jsonb_build_object('ap_id', q.legacy_info->>'id', 'code', q.code) order by q.legacy_info->>'id')
                   filter (where coalesce(q.legacy_info->>'hist', '') <> 'true'), '[]'::jsonb)
   into v_known, v_marks
  from public.wr_requests q where q.legacy and q.legacy_info->>'src' = 'approvals';
 return jsonb_build_object('items', o, 'known', v_known, 'marks', v_marks);
end $$;

