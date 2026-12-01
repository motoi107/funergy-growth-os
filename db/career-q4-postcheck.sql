-- v1246 のあとに（読むだけ・何も変えない）。1〜5 が OK なら終わり。6・7 は参考（数だけ）。入っていない物があっても止まらずに NG／「—」と出す。
select '1 本人評価の列と関数' as check, case when exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'csq4_evals' and column_name = 'self_entries')
  and to_regprocedure('public.csq4_self_submit(bigint,integer,boolean,text,text)') is not null then 'OK' else 'NG' end as result
union all
select '2 キャリア設定の表と関数', case when to_regclass('public.career_settings') is not null and to_regclass('public.career_settings_log') is not null
  and to_regprocedure('public.career_settings_save(jsonb,text,text,text,text)') is not null and to_regprocedure('public.career_settings_import(jsonb,text,text,text)') is not null then 'OK' else 'NG' end
union all
select '3 本人評価が要る評価表（G2〜G6・S）と要らない評価表（G1・Prep）', case when to_regprocedure('public.csq4_self_need(text,text)') is null then 'NG'
  else (xpath('/row/r/text()', query_to_xml($q$select case when public.csq4_self_need('G', 'G2') and public.csq4_self_need('S_OFFICE', 'S1') and not public.csq4_self_need('G', 'G1') and not public.csq4_self_need('PREP', null) then 'OK' else 'NG' end r$q$, false, true, '')))[1]::text end
union all
select '4 公開の鍵では使えない', case when to_regclass('public.career_settings') is null or to_regprocedure('public.career_settings_save(jsonb,text,text,text,text)') is null
    or to_regprocedure('public.csq4_self_submit(bigint,integer,boolean,text,text)') is null then 'NG'
  when not has_table_privilege('anon', 'public.career_settings', 'select') and not has_table_privilege('authenticated', 'public.career_settings', 'select')
    and not has_function_privilege('anon', 'public.career_settings_save(jsonb,text,text,text,text)', 'execute')
    and not has_function_privilege('authenticated', 'public.csq4_self_submit(bigint,integer,boolean,text,text)', 'execute') then 'OK' else 'NG' end
union all
select '5 承認の依頼・承認は本人の提出のあと（self_missing）', case when to_regprocedure('public.csq4_eval_act(bigint,integer,text,text,jsonb,boolean,text,text,text)') is null then 'NG'
  when pg_get_functiondef(to_regprocedure('public.csq4_eval_act(bigint,integer,text,text,jsonb,boolean,text,text,text)')) like '%self_missing%' then 'OK' else 'NG' end
union all
select '6 参考：キャリア設定の行の数（有効）', case when to_regclass('public.career_settings') is null then '—'
  else (xpath('/row/n/text()', query_to_xml($q$select count(*) n from public.career_settings where status = 'active'$q$, false, true, '')))[1]::text end
union all
select '7 参考：写した人の数', case when to_regclass('public.career_settings_migrated') is null then '—'
  else (xpath('/row/n/text()', query_to_xml($q$select count(*) n from public.career_settings_migrated$q$, false, true, '')))[1]::text end;
