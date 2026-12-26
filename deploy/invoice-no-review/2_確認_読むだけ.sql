-- 読むだけ。入れる前・入れたあと・ON にしたあとに流す（件数だけ。店・業者・番号は出さない）。
with m as (select public.invoice_setting('mode') v)
select '1 SQL（関数 5 つ・列 1 つ・自動の反映を確認済みに数える）' check_name, (to_regprocedure('public.invoice_auto_decide(jsonb)') is not null and to_regprocedure('public.invoice_auto_waiting(jsonb)') is not null
  and to_regprocedure('public.invoice_auto_scope(jsonb)') is not null and to_regprocedure('public.invoice_no_review_on()') is not null
  and exists(select 1 from information_schema.columns where table_schema='public' and table_name='invoice_docs' and column_name='auto_result')
  and position('posted_auto' in pg_get_functiondef('public.invoice_purchase_month(text,jsonb)'::regprocedure)) > 0)::text result
union all select '2 スイッチ（取込・自動で反映・確認なし・自動も確認済み）', concat_ws('・', coalesce(v->>'intake','false'), coalesce(v->>'auto_post','false'), coalesce(v->>'no_review','false'), coalesce(v->>'auto_confirmed','false')) from m
union all select '3 要確認の件数', count(*)::text from public.invoice_docs where status='review'
union all select '4 確認なしで決めた件数', coalesce((select string_agg(k || ' ' || n, '・' order by k) from (select concat_ws(':', to_jsonb(d)->'auto_result'->>'action', to_jsonb(d)->'auto_result'->>'why') k, count(*) n
  from public.invoice_docs d where jsonb_typeof(to_jsonb(d)->'auto_result')='object' group by 1) z), 'なし')
union all select '5 自動で反映した件数（今まで全部）', count(*)::text from public.invoice_docs where status='posted' and posted_mode='auto'
union all select '6 ブラウザから使えない', (not exists(select 1 from pg_proc p where p.pronamespace='public'::regnamespace and p.proname in ('invoice_auto_decide','invoice_auto_waiting','invoice_auto_scope','invoice_auto_kept','invoice_no_review_on','invoice_post')
  and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))))::text
order by 1;
