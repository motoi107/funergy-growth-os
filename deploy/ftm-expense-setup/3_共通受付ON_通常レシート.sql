-- FTM → Funergy＋ の経費の受け取り：本番の設定 3（共通受付を ON。通常レシートの受け取りと config・status が始まる）。
-- 立替・ガソリン代はこれだけでは始まらない（4 が別）。Funergy＋ には店・社員の絞り込みが無いので、最初の店・社員は FTM 側で絞る。
-- Moto さんが「通常レシートを始める」と決めたあとに流す。止めるときは 9_全部の受付OFF.sql。
do $$ begin
 if not exists (select 1 from public.invoice_settings where key = 'ftm' and value->>'sha256' ~ '^[0-9a-f]{64}$') then
  raise exception '先に 1_鍵の登録_受付OFF.sql'; end if;
 update public.invoice_settings set value = value || '{"enabled": true}'::jsonb, updated_at = now(), updated_by = 'setup: 共通受付 ON'
  where key = 'ftm';
end $$;
