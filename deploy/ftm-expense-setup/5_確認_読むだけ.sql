-- FTM → Funergy＋ の経費の受け取り：今の設定を読むだけ（鍵の値は出さない）。どの段の前後でも流せる。
select
 (select coalesce(value->>'sha256' ~ '^[0-9a-f]{64}$', false) from public.invoice_settings where key = 'ftm')     as "1_鍵の登録",
 (select coalesce((value->>'enabled')::boolean, false) from public.invoice_settings where key = 'ftm')             as "2_共通受付_ON",
 (select coalesce(value->>'folder_id', '') <> '' from public.invoice_settings where key = 'ftm_reimburse')         as "3_立替フォルダ",
 (select coalesce((value->>'enabled')::boolean, false) from public.invoice_settings where key = 'ftm_reimburse')   as "4_立替の受付_ON",
 (select count(*) from public.invoice_ftm_receipts)                                                                 as "5_通常レシート_受け取った",
 (select count(*) from public.wr_ftm)                                                                               as "6_立替_受け取った",
 (select count(*) from public.invoice_folders where role = 'ftm_receipts')                                          as "7_FTM_Receipts_フォルダ",
 (select count(*) from public.invoice_stores where active and root_folder_id is not null)                          as "8_受け取れる店";
