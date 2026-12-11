-- アプリのレシートを QuickBooks へ送り始める（Moto さんの OK のあと）。いまから登録したものだけ（since を今に・流し直しても最初の時刻のまま）。
-- 送る担当が Funergy＋ の Gmail でなければ、何も変えずに止まる。
do $$ declare q jsonb := public.invoice_setting('qb'); begin
 if to_regprocedure('public.invoice_app_receipt_put(jsonb)') is null then raise exception '先に 1_追加のSQL_アプリのレシート.sql を流してください'; end if;
 if coalesce(q->>'route', '') <> 'invoice-intake' or not coalesce((q->>'enabled')::boolean, false) then
  raise exception 'QuickBooks の送る担当が Funergy＋ の Gmail ではありません（または台帳が OFF）。何も変えずに止めた';
 end if;
 update public.invoice_settings set value = value || jsonb_build_object('enabled', true,
   'since', coalesce(nullif(value->>'since', ''), to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))),
  updated_at = now(), updated_by = 'deploy/invoice-app-receipt-qb-v1266 4_ONにする'
 where key = 'app_receipt_qb';
 perform public.invoice_event(null, null, 'deploy 4_ONにする', 'app_receipt_qb_on', (select value from public.invoice_settings where key = 'app_receipt_qb'));
end $$;
