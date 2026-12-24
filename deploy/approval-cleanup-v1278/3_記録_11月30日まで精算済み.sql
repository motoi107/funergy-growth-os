-- 1 回だけ。Moto さん 2026-12-23 21:07 HST「11月末までのものは全て精算が終わっています、記録して過去ログに入れてください」
-- 11/30 まで（対象の日・ハワイの日付）のガソリン代・立替で、まだ「承認済み」「支払い待ち」のものを「精算済み」と記録する。
-- 変えるのは状態だけ。申請・添付・金額・承認した人・日時・履歴はそのまま。支払った日は記録に無いので空のまま。お金は動かない・Payroll にも QuickBooks にも出さない。
-- Payroll の出力にもう入っているものは変えない（その期間を「支給済み」にすると精算済みになる）。FTM から来たものは対象外。
-- 使い方：下の expect に 0_ で確かめた件数を入れて流す。件数が違えば何も書かずに止まる。もう一度流しても同じ（書くものが無い → expect 0）。
do $$
declare v_expect integer := nullif(current_setting('appr.expect', true), '')::integer; v_ids uuid[]; r public.wr_requests; v_now timestamptz := now();
begin
 if v_expect is null then raise exception 'expect を入れてください（0_ の件数）'; end if;
 perform set_config('role', 'service_role', true);
 perform pg_advisory_xact_lock(hashtext('pe_alloc'));
 select coalesce(array_agg(q.id), '{}') into v_ids from public.wr_requests q
  where q.kind in ('mileage','reimburse') and q.status in ('approved','checked') and q.use_date <= date '2026-11-30' and (q.payload->>'src') is distinct from 'ftm'
   and not exists (select 1 from public.pe_paid_req x where x.request_id = q.id)
   and not exists (select 1 from public.pe_alloc z join public.pe_exports x on x.period = z.period, jsonb_array_elements(x.lines) l where z.request_id = q.id and z.off_at is null and l->>'id' = q.id::text);
 if cardinality(v_ids) <> v_expect then raise exception '件数が違います（ある % ／ 入れた %）。何も書いていません', cardinality(v_ids), v_expect; end if;
 for r in select * from public.wr_requests q where q.id = any(v_ids) order by q.code for update loop
  insert into public.wr_settled(request_id, batch, prev, at) values (r.id, '2026-11-30', to_jsonb(r) - 'payload' - 'route', v_now)
   on conflict (request_id) do update set batch = excluded.batch, prev = excluded.prev, at = excluded.at;
  update public.pe_alloc set off_at = v_now, off_name = 'auto', off_reason = '11/30 まで精算済み（まとめて記録）' where request_id = r.id and off_at is null;
  update public.wr_requests set status = 'paid', paid_by = '11/30 まで精算済み（まとめて記録）', paid_emp = null, paid_at = null, pay_date = null, pay_method = '精算済み',
   rev = r.rev + 1, updated_at = v_now where id = r.id;
  insert into public.wr_events(request_id, at, action, from_status, to_status, version, rev, by_name, by_role, note)
   values (r.id, v_now, 'pay', r.status, 'paid', r.version, r.rev + 1, '11/30 まで精算済み（まとめて記録）', 'system',
    'Moto さん 2026-12-23 21:07 HST「11月末までのものは全て精算が終わっています」。支払った日は記録に無い');
 end loop;
end $$;
