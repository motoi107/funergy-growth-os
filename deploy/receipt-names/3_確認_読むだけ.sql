-- 読むだけ。入れる前・入れたあと・名前が変わったあとに流す（件数だけ。名前・店・金額は出さない）。
select '1 SQL（レシートの名前の関数 2 つ・差し替え 5 つ）' check_name, (to_regprocedure('public.invoice_receipt_parts(uuid)') is not null
 and to_regprocedure('public.invoice_receipt_named(public.invoice_ftm_receipts,text,bigint)') is not null
 and (select count(*) = 5 from pg_proc p where p.pronamespace='public'::regnamespace and p.proname in ('invoice_rename_waiting','invoice_rename_waiting_all','invoice_rename_due','invoice_qb_send_context','invoice_ftm_receipt_begin')
   and (p.prosrc like '%:rcpt%' or p.prosrc like '%invoice_receipt_%')))::text result
union all select '2 FTM のレシート：全部・新しい形の名前・まだ', concat_ws('・', count(*), count(*) filter (where f.current_name ~ '^.+_\d{4}-\d{2}-\d{2}_[^_]+_.+\.[a-z]+$' and f.current_name !~ '^(FTM|\d{4}-)'),
  count(*) filter (where f.current_name ~ '^(FTM|\d{4}-)')) from public.invoice_files f where f.source='ftm'
union all select '3 アプリのレシート：名前を直す待ち・直した', concat_ws('・', count(*) filter (where rename_key like 'want:%'), count(*) filter (where rename_key like 'named:%')) from public.invoice_files where source='app'
union all select '4 アプリのレシート：店舗が空の名前', count(*)::text from public.invoice_files where source='app' and current_name ~ '_\d{4}-\d{2}-\d{2}__'
union all select '5 名前を変えられなかったもの', count(*)::text from public.invoice_files where source in ('ftm','app') and rename_state='error'
union all select '6 ブラウザから使えない', (not exists(select 1 from pg_proc p where p.pronamespace='public'::regnamespace
  and p.proname in ('invoice_receipt_parts','invoice_receipt_named','invoice_rename_waiting','invoice_rename_waiting_all','invoice_rename_due','invoice_qb_send_context','invoice_ftm_receipt_begin')
  and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))))::text
order by 1;
