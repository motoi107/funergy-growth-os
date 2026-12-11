-- FTM → Funergy＋ の経費の受け取り：本番の設定 4（立替・ガソリン代の受付を ON）。共通受付（3）が ON で、フォルダ（2）があるときだけ。
-- Moto さんが「立替・ガソリン代を始める」と決めたあとに流す（通常レシートとは別に決める）。止めるときは 9_立替の受付OFF.sql。
do $$ begin
 if not exists (select 1 from public.invoice_settings where key = 'ftm' and value->>'sha256' ~ '^[0-9a-f]{64}$' and coalesce((value->>'enabled')::boolean, false)) then
  raise exception '先に 3_共通受付ON_通常レシート.sql（共通受付）'; end if;
 if not exists (select 1 from public.invoice_settings where key = 'ftm_reimburse' and coalesce(value->>'folder_id', '') <> '') then
  raise exception '先に 2_立替フォルダの登録_受付OFF.sql'; end if;
 update public.invoice_settings set value = value || '{"enabled": true}'::jsonb, updated_at = now(), updated_by = 'setup: 立替の受付 ON'
  where key = 'ftm_reimburse';
end $$;
