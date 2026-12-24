-- 要確認を待たずに QuickBooks へ送り始める（Moto さんの OK のあと）。次の回（5 分以内）から、2_確認 の 7 の waiting の分が 20 件ずつ台帳に入り、順に送られる。
-- もう送ったもの・同じ請求書は送らない（原本の中身で 1 回だけ）。流し直しても同じ。
do $$ declare q jsonb := public.invoice_setting('qb'); begin
 if to_regprocedure('public.invoice_qb_ready_all(uuid,uuid)') is null then raise exception '先に 1_SQL_全件.sql を流してください'; end if;
 if coalesce(q->>'route', '') <> 'invoice-intake' or not coalesce((q->>'enabled')::boolean, false) then
  raise exception 'QuickBooks の送る担当が Funergy＋ の Gmail ではありません（または台帳が OFF）。何も変えずに止めた';
 end if;
 if public.invoice_qb_all_on() then return; end if;
 update public.invoice_settings set value = value || jsonb_build_object('enabled', true, 'at', now()), updated_at = now(), updated_by = 'deploy/invoice-qb-all 4_ONにする' where key = 'qb_all';
 perform public.invoice_event(null, null, 'deploy 4_ONにする', 'qb_all_on', (select value from public.invoice_settings where key = 'qb_all'));
end $$;
