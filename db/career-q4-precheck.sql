-- v1246 の前に（読むだけ・何も変えない）。1 が OK なら次へ。2〜4 は参考（人の名前は出さない・数だけ。表がまだ無ければ「—」）。
select '1 Career Score Q4 の表（20261214090000）が入っている' as check,
  case when to_regclass('public.csq4_evals') is not null and to_regclass('public.csq4_assign') is not null and to_regprocedure('public.csq4_eval_act(bigint,integer,text,text,jsonb,boolean,text,text,text)') is not null then 'OK' else 'NG：先に Career Score Q4 の SQL' end as result
union all
select '2 参考：入れ直しか（はい＝前に入れた）', case when to_regclass('public.career_settings') is not null then 'はい' else 'いいえ' end
union all
select '3 参考：2026 Q4 の開いている評価（入力中・確認待ち・差戻し）の数', case when to_regclass('public.csq4_evals') is null then '—' else (xpath('/row/n/text()', query_to_xml($q$select count(*) n from public.csq4_evals where period = '2026-Q4' and status in ('draft','submitted','returned')$q$, false, true, '')))[1]::text end
union all
select '4 参考：2026 Q4 の確認待ち（本人評価の前に出したもの）の数', case when to_regclass('public.csq4_evals') is null then '—' else (xpath('/row/n/text()', query_to_xml($q$select count(*) n from public.csq4_evals where period = '2026-Q4' and status = 'submitted'$q$, false, true, '')))[1]::text end;
