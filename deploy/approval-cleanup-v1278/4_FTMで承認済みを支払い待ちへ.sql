-- 1 回だけ。Moto さん 2026-12-23 21:07 HST「FTMで承認された案件の確認は必要ありません、全て承認として扱う」
-- もう届いている FTM の承認済みの経費を、経理の確認を省いて「支払い待ち」にする（1_ のあとに届くものは自動）。重複の候補が残っているものは変えない。支払いはしない。
do $$
declare r record; n integer := 0; v_expect integer := nullif(current_setting('appr.expect_ftm', true), '')::integer; v_have integer;
begin
 if v_expect is null then raise exception 'expect を入れてください（0_ の件数）'; end if;
 perform set_config('role', 'service_role', true);
 select count(*) into v_have from public.wr_requests q where q.payload->>'src' = 'ftm' and q.kind in ('mileage','reimburse') and q.status = 'approved' and not (cardinality(q.dup_codes) > 0 and q.dup_ok_at is null);
 if v_have <> v_expect then raise exception '件数が違います（ある % ／ 入れた %）。何も書いていません', v_have, v_expect; end if;
 for r in select q.id from public.wr_requests q where q.payload->>'src' = 'ftm' and q.kind in ('mileage','reimburse') and q.status = 'approved' order by q.code loop
  if public.wr_ftm_skip_check(r.id) then n := n + 1; end if;
 end loop;
 if n <> v_expect then raise exception '件数が違います（書いた % ／ 入れた %）。何も書いていません', n, v_expect; end if;
end $$;
