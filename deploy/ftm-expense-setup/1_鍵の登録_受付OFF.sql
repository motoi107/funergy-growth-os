-- FTM → Funergy＋ の経費の受け取り：本番の設定 1（FTM の鍵の SHA-256 を登録する。受付は OFF のまま）。
-- 流す前に、下の declare の値を FTM 側の手順書の「本番用」の 64 文字に置き換える（検証用は本番に入れない）。
-- 値はリポジトリにもチャットにも書かない（置き換えたこのファイルは保存しない）。enabled（共通受付）は変えない。2 回流しても同じ。
-- 受付が ON のあいだは流せない（鍵を変えるときは先に 9_全部の受付OFF.sql）。Moto さんの OK のあとに流す。
do $$
declare h text := 'PUT_PROD_SHA256_HERE';
begin
 if h !~ '^[0-9a-f]{64}$' then raise exception '本番用の SHA-256（16 進 64 文字・小文字）に置き換えてから流してください'; end if;
 if not exists (select 1 from public.invoice_settings where key = 'ftm') then
  raise exception '先に supabase/migrations/20261229090000_invoice_ftm_receipts.sql'; end if;
 if exists (select 1 from public.invoice_settings where key = 'ftm' and coalesce((value->>'enabled')::boolean, false)) then
  raise exception '共通受付が ON のあいだは鍵を変えない（先に 9_全部の受付OFF.sql）'; end if;
 update public.invoice_settings set value = value || jsonb_build_object('sha256', h), updated_at = now(), updated_by = 'setup: FTM の鍵（受付 OFF）'
  where key = 'ftm';
end $$;
