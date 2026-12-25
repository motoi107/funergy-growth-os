-- QuickBooks へ送るレシートは 12 月のものから（20270113090000）：入れる前・入れたあと・ON にしたあとの確かめ。読むだけ。数は本番で見て、チャットだけで報告する。
select '1 2 つの関数に「この日からのレシートだけ」が入った・ブラウザの鍵で呼べない' as check_name,
  ((select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('invoice_qb_ready_all','invoice_app_receipt_due') and p.prosrc like '%receipts_from%'
     and not has_function_privilege('anon', p.oid, 'execute') and not has_function_privilege('authenticated', p.oid, 'execute')) = 2)::text as result
union all
select '2 全件のスイッチと、レシートの始めの日（Drive・FTM／アプリ）',
  coalesce((select value->>'enabled' || '・' || coalesce(value->>'receipts_from', '日なし') from public.invoice_settings where key = 'qb_all'), 'なし') || '／'
  || coalesce((select value->>'enabled' || '・' || coalesce(value->>'receipts_from', '日なし') || '・登録 ' || coalesce(value->>'since', 'なし') from public.invoice_settings where key = 'app_receipt_qb'), 'なし')
union all
select '3 これから送る・送らない（経路ごと・理由ごと。before_since＝始めの日より前のレシートと、転送を始める前の原本）', (public.invoice_qb_coverage('{}'::jsonb)->'by_source')::text
union all
select '4 台帳の状態', coalesce((select string_agg(state || ' ' || n, '・' order by state) from (select state, count(*) n from public.invoice_qb_outbox group by state) x), 'なし')
union all
select '5 アプリのレシートの状態', coalesce((select string_agg(state || coalesce(' ' || why, '') || ' ' || n, '・' order by state, why) from (select state, why, count(*) n from public.invoice_app_receipts group by state, why) x), 'なし')
order by 1;
