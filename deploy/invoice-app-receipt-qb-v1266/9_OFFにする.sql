-- アプリのレシートを送るのを止める。新しく待ちに入れなくなる（もう待ちに入ったものは QuickBooks の台帳のとおり）。いつから（since）は残す。
update public.invoice_settings set value = value || '{"enabled": false}'::jsonb, updated_at = now(), updated_by = 'deploy/invoice-app-receipt-qb-v1266 9_OFFにする'
where key = 'app_receipt_qb';
