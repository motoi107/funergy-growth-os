-- 1 回だけ。承認済みの予算の照合（docs/APPROVAL_CLEANUP_UI121_JA.md の 3）で見つかった 2 つ。額は 1 日も変えない。
--  A：F03 の 2026-07 は承認の記録と写しがあるのに、状態だけ「GM承認待ち」に戻っている → 承認した時の写しと日ごとに同じことを確かめてから「承認済み」に戻す（承認した人・日時は写しのまま）。
--  B：F04-P の 2026-11 は出し直し（10/01）の記録が承認の一覧に無い → 今の中身のまま「承認する」に 1 件出す（承認はしない。GM が 1 回承認する）。
do $$
declare k text; v_val jsonb; v_at timestamptz; b jsonb; m jsonb; sn jsonb; da jsonb; n1 jsonb; n2 jsonb; v_ack jsonb; v_emp text; v_nm text; v_store text; res jsonb;
begin
 perform set_config('role', 'service_role', true);
 -- A
 k := 'spl_budgets_v2_F03';
 select value, updated_at into v_val, v_at from public.app_state where key = k for update;
 b := v_val->0; m := b->'months'->'2026-07';
 select value into sn from public.app_state where key = 'budget_approved_F03_2026-07';
 select value into da from public.app_state where key = 'daily_actuals_F03';
 if m->>'status' = '承認済み' then raise notice 'A：もう承認済み（何もしない）';
 else
  if m->>'status' is distinct from 'GM承認待ち' or sn is null or jsonb_array_length(v_val) <> 1 then raise exception 'A：前に見たときと違います。何も書いていません'; end if;
  n1 := public.wr_bg_days(b, da, '2026-07'); n2 := public.wr_bg_days(sn->'budget', da, '2026-07');
  if n1 ? 'why' or n2 ? 'why' or n1->'days' is distinct from n2->'days' then raise exception 'A：承認した時の写しと額が違います。何も書いていません'; end if;
  m := m || jsonb_build_object('status', '承認済み', 'approvedBy', sn->>'by', 'approvedAt', sn->>'at', '_ts', floor(extract(epoch from clock_timestamp()) * 1000)::bigint);
  b := jsonb_set(b, array['months','2026-07'], m) || jsonb_build_object('_ts', floor(extract(epoch from clock_timestamp()) * 1000)::bigint);
  v_ack := public.financial_web_commit(gen_random_uuid(), 'budget-month.save', 'F03',
   jsonb_build_object(k, jsonb_build_object('value', v_val, 'updated_at', to_char(v_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))), jsonb_build_object(k, jsonb_build_array(b)));
  if v_ack->>'status' is distinct from 'committed' then raise exception 'A：保存できませんでした'; end if;
 end if;
 -- B
 select value->0 into b from public.app_state where key = 'spl_budgets_v2_F04-P';
 select value into da from public.app_state where key = 'daily_actuals_F04-P';
 m := b->'months'->'2026-11';
 if exists (select 1 from public.wr_requests q where q.kind = 'budget' and q.store_id = 'F04-P' and q.payload->>'ym' = '2026-11' and q.status not in ('withdrawn','rejected')) then raise notice 'B：もう申請がある（何もしない）';
 else
  if m->>'status' is distinct from 'GM承認待ち' then raise exception 'B：前に見たときと違います。何も書いていません'; end if;
  n1 := public.wr_bg_days(b, da, '2026-11'); if n1 ? 'why' then raise exception 'B：額を計算できません（%）', n1->>'why'; end if;
  v_nm := m->>'submittedBy';
  select e.id::text into strict v_emp from public.employees e where e.name = v_nm and coalesce(e.status, '在籍') = '在籍';
  select s.name into v_store from public.stores s where s.id = 'F04-P';
  res := public.wr_submit(jsonb_build_object('emp_id', v_emp, 'name', v_nm, 'kind', 'budget', 'store_id', 'F04-P', 'client_key', 'fix-f04p-202611-v1278',
   'payload', jsonb_strip_nulls(jsonb_build_object('ap_id', 'ap' || floor(extract(epoch from clock_timestamp()) * 1000)::bigint, 'title', '予算承認依頼 — ' || coalesce(v_store, 'F04-P') || '（2026-11）',
    'store_name', v_store, 'from_name', v_nm, 'ref', 'F04-P', 'ym', '2026-11', 'total_cents', (n1->>'total')::bigint, 'days', n1->'days',
    'basis', nullif(left(btrim(coalesce(m->'rationale'->>'basis', '')), 200), ''), 'focus', nullif(left(btrim(coalesce(m->'rationale'->>'focus', '')), 600), '')))));
  if res->>'status' is distinct from 'pending' then raise exception 'B：申請にできませんでした'; end if;
 end if;
end $$;
