-- FTM → Funergy＋ の経費の受け取り：本番の設定 2（立替・ガソリン代の原本を置く Reimbursements のフォルダを登録する。受付は OFF のまま）。
-- 流す前に、下の declare の値を Drive のフォルダの URL の folders/ のあとの ID に置き換える。
-- そのフォルダは Funergy＋ の Invoice の Drive の接続（Google アカウント）が書けて、どの店のフォルダの中にも無いこと（Invoice の取込が読まない）。
-- このファイルが断るのは、店のフォルダ・取込が覚えているフォルダそのもの。入れ子かどうかは Drive で確かめる（docs/FTM_EXPENSE_SETUP_CHECK_JA.md）。
-- enabled（立替の受付）は変えない。2 回流しても同じ。Moto さんの OK のあとに流す。
do $$
declare f text := 'PUT_FOLDER_ID_HERE';
begin
 if f !~ '^[A-Za-z0-9_-]{10,200}$' or f like 'PUT%HERE' then raise exception 'Drive のフォルダ ID（URL の folders/ のあと）に置き換えてから流してください'; end if;
 if not exists (select 1 from public.invoice_settings where key = 'ftm_reimburse') then
  raise exception '先に supabase/migrations/20261230090000_ftm_reimburse.sql'; end if;
 if exists (select 1 from public.invoice_stores s where s.root_folder_id = f) or exists (select 1 from public.invoice_folders x where x.id = f) then
  raise exception '店のフォルダ・Invoice の取込が使うフォルダは使えない（取込が読んでしまう）'; end if;
 if exists (select 1 from public.invoice_settings where key = 'ftm_reimburse' and coalesce((value->>'enabled')::boolean, false)) then
  raise exception '立替の受付が ON のあいだはフォルダを変えない（先に 9_立替の受付OFF.sql）'; end if;
 update public.invoice_settings set value = value || jsonb_build_object('folder_id', f), updated_at = now(), updated_by = 'setup: 立替のフォルダ（受付 OFF）'
  where key = 'ftm_reimburse';
end $$;
