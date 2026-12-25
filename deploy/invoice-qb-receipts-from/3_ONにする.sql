-- QuickBooks への全件の転送を ON にする（Moto さん 2026-12-24 23:49 HST「２　QBへの転送ONにしてください」「却下したものは転送不要、レシートは12月のものは送ってください、それ以前は不要です」）。
--  ・却下したもの：送らない（20270111090000 の決まりのまま）
--  ・レシート：日付が 2026-12-01 からのものだけ（Drive・FTM・アプリ）。アプリは 12/1 0:00 HST から登録したもの（前は 12/19 から）
--  ・請求書：要確認を待たずに全件
-- 5 分ごとの回で順に送る。送ったメールは取り消せない。もう送ったもの・同じ中身は送らない。流し直しても同じ。
do $$ declare q jsonb := public.invoice_setting('qb'); a jsonb := public.invoice_setting('app_receipt_qb'); begin
 if (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('invoice_qb_ready_all','invoice_app_receipt_due') and p.prosrc like '%receipts_from%') <> 2 then
  raise exception '先に 1_SQL_レシートは12月から.sql を流してください';
 end if;
 if coalesce(q->>'route', '') <> 'invoice-intake' or not coalesce((q->>'enabled')::boolean, false) then
  raise exception 'QuickBooks の送る担当が Funergy＋ の Gmail ではありません（または台帳が OFF）。何も変えずに止めた';
 end if;
 if not coalesce((a->>'enabled')::boolean, false) then raise exception 'アプリのレシートの転送が OFF です。何も変えずに止めた'; end if;
 if public.invoice_qb_all_on() and public.invoice_setting('qb_all')->>'receipts_from' = '2026-12-01' and a->>'receipts_from' = '2026-12-01' then return; end if;
 update public.invoice_settings set value = value || jsonb_build_object('receipts_from', '2026-12-01',
   'since', case when nullif(value->>'since', '') is null or (value->>'since')::timestamptz > '2026-12-01T10:00:00Z' then '2026-12-01T10:00:00Z' else value->>'since' end),
  updated_at = now(), updated_by = 'deploy/invoice-qb-receipts-from 3_ONにする' where key = 'app_receipt_qb';
 update public.invoice_settings set value = value || jsonb_build_object('receipts_from', '2026-12-01', 'enabled', true, 'at', now()),
  updated_at = now(), updated_by = 'deploy/invoice-qb-receipts-from 3_ONにする' where key = 'qb_all';
 perform public.invoice_event(null, null, 'deploy 3_ONにする', 'qb_all_on', jsonb_build_object('receipts_from', '2026-12-01', 'app_since', public.invoice_setting('app_receipt_qb')->>'since'));
end $$;
