-- v1243 のあとに（読むだけ・何も変えない）。1〜4 が OK なら終わり。5 は参考（人の名前は出さない・数だけ）。
select '1 S の役割の関数' as check, case when to_regprocedure('public.ar_s_role_rows()') is not null and to_regprocedure('public.ar_s_period()') is not null then 'OK' else 'NG' end as result
union all
select '2 S の役割の名前', case when public.ar_role_label('so3+') = 'S Office S3 以上' and public.ar_role_label('sc2') = 'S Chef S2 だけ' and public.ar_role_label('gm') = 'GM' then 'OK' else 'NG' end
union all
select '3 枠の形（S の役割を受け、S7 は断る）', case when cardinality(public.ar_slot_errors('{"t":"role","role":"so3+","scope":"all"}'::jsonb, false)) = 0
  and cardinality(public.ar_slot_errors('{"t":"role","role":"so7+","scope":"all"}'::jsonb, false)) > 0 then 'OK' else 'NG' end
union all
select '4 公開の鍵では呼べない', case when not has_function_privilege('anon', 'public.ar_s_role_rows()', 'execute') and not has_function_privilege('authenticated', 'public.ar_s_period()', 'execute') then 'OK' else 'NG' end
union all
select '5 参考：S の「だけ」の役割を持つ人の数', (select count(*)::text from public.ar_s_role_rows() s where s.role !~ '\+$');
