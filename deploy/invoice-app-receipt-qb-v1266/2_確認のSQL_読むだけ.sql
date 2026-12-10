-- アプリのレシート → QuickBooks（v1266）：入れたあとの確かめ。読むだけ。数は本番で見て、チャットだけで報告する（リポジトリに書かない）。
select '1 関数 2 つと表がある・送る前の確かめが新しい形' as check_name,
  (to_regprocedure('public.invoice_app_receipt_due(jsonb)') is not null and to_regprocedure('public.invoice_app_receipt_put(jsonb)') is not null
   and to_regclass('public.invoice_app_receipts') is not null
   and exists(select 1 from pg_proc p where p.oid = to_regprocedure('public.invoice_qb_send_context(jsonb)') and p.prosrc like '%then ''archived'' else ''posted''%'))::text as result
union all
select '2 ブラウザの鍵で呼べない・読めない',
  (not exists(select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('invoice_app_receipt_due','invoice_app_receipt_put')
     and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')))
   and (select relrowsecurity from pg_class where oid = 'public.invoice_app_receipts'::regclass)
   and not has_table_privilege('anon', 'public.invoice_app_receipts', 'select') and not has_table_privilege('authenticated', 'public.invoice_app_receipts', 'select'))::text
union all
select '3 スイッチ（入れた直後は false）', coalesce((select value->>'enabled' from public.invoice_settings where key = 'app_receipt_qb'), 'なし')
union all
select '4 いつから（ハワイ時間）', coalesce((select to_char((value->>'since')::timestamptz at time zone 'Pacific/Honolulu', 'YYYY-MM-DD HH24:MI') from public.invoice_settings where key = 'app_receipt_qb' and nullif(value->>'since', '') is not null), 'まだ')
union all
select '5 いつまで（ハワイ時間・この時刻より前に登録した分）', coalesce((select to_char((value->>'until')::timestamptz at time zone 'Pacific/Honolulu', 'YYYY-MM-DD HH24:MI') from public.invoice_settings where key = 'app_receipt_qb'), 'なし')
union all
select '6 送る担当が Funergy＋ の Gmail', (coalesce((select value->>'route' from public.invoice_settings where key = 'qb'), '') = 'invoice-intake')::text
union all
select '7 アプリのレシート：送る待ちに入れた／入れなかった（理由ごと）',
  coalesce((select string_agg(k || ' ' || n, '・' order by k) from (select state || coalesce(':' || why, '') k, count(*)::text n from public.invoice_app_receipts group by 1) x), '0')
union all
select '8 アプリのレシートの送信（状態ごと）',
  coalesce((select string_agg(state || ' ' || n, '・' order by state) from (select o.state, count(*)::text n from public.invoice_qb_outbox o join public.invoice_files f on f.id = o.file_id
    where f.source = 'app' group by 1) x), '0');
