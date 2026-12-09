-- 読むだけ（何も書きません）。Invoice・レシートの 2 つの経路 段階 2（FTM の通常レシート・UI案114・Moto さんの答え 2026-12-08 の 2・3・7）が
-- 入ったか、受け付けの状態、FTM から届いた数を 1 行で見ます。1〜6 がすべて true なら SQL は入っています。
-- 鍵（SHA-256）の値そのものは出しません（入っているかどうかだけ）。
select
 (select count(*) = 10 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('invoice_ftm_key','invoice_ftm_employee',
   'invoice_ftm_config','invoice_ftm_receipt_begin','invoice_ftm_folder','invoice_ftm_receipt_done','invoice_ftm_receipt_fail','invoice_ftm_receipt_pin',
   'invoice_ftm_meta','invoice_ftm_status')
   and exists(select 1 from information_schema.columns where table_schema='public' and table_name='invoice_ftm_receipts' and column_name='drive_id')) as "1_関数がある",
 (to_regclass('public.invoice_ftm_receipts') is not null and to_regclass('public.invoice_expense_categories') is not null
  and (select bool_and(c.relrowsecurity) from pg_class c where c.oid in ('public.invoice_ftm_receipts'::regclass, 'public.invoice_expense_categories'::regclass))) as "2_表がある",
 (pg_get_constraintdef((select oid from pg_constraint where conname = 'invoice_files_source_check' and conrelid = 'public.invoice_files'::regclass)) like '%ftm%'
  and pg_get_constraintdef((select oid from pg_constraint where conname = 'invoice_folders_role_check' and conrelid = 'public.invoice_folders'::regclass)) like '%ftm_receipts%') as "3_原本と置き場",
 (position('''ftm''' in (select prosrc from pg_proc where oid = 'public.invoice_rename_waiting_all()'::regprocedure)) > 0
  and position('''ftm''' in (select prosrc from pg_proc where oid = 'public.invoice_qb_ready(uuid)'::regprocedure)) > 0
  and position('''ftm''' in (select prosrc from pg_proc where oid = 'public.invoice_exc_name_waiting()'::regprocedure)) > 0) as "4_名前と_QuickBooks",
 not exists(select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'invoice\_ftm\_%'
  and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')))
 and not (has_table_privilege('anon', 'public.invoice_ftm_receipts', 'select') or has_table_privilege('authenticated', 'public.invoice_ftm_receipts', 'select')
  or has_table_privilege('anon', 'public.invoice_expense_categories', 'select') or has_table_privilege('authenticated', 'public.invoice_expense_categories', 'select')) as "5_ブラウザから読めない",
 exists(select 1 from public.invoice_expense_categories where active and receipt)
 and not exists(select 1 from public.invoice_expense_categories where kind = 'gas' and receipt) as "6_費目",
 coalesce((public.invoice_setting('ftm')->>'enabled')::boolean, false) as "7_受け付け_ON",
 coalesce(public.invoice_setting('ftm')->>'sha256', '') ~ '^[0-9a-f]{64}$' as "8_鍵が入っている",
 (select count(*) from public.invoice_ftm_receipts) as "9_届いたレシート",
 (select count(*) from public.invoice_ftm_receipts where state = 'uploading') as "10_保存の途中",
 (select count(*) from public.invoice_folders where role = 'ftm_receipts') as "11_FTM_Receipts_フォルダ";
