-- 止める：前の決まり（経理レビューで反映したものだけ送る）に戻る。台帳で待っている要確認の原本は外す（もう一度 ON にすると自分で戻る）。送ったものは取り消せない。
do $$ begin
 update public.invoice_settings set value = value || '{"enabled": false}'::jsonb, updated_at = now(), updated_by = 'deploy/invoice-qb-all 9_OFFにする' where key = 'qb_all';
 update public.invoice_qb_outbox o set state = 'cancelled', last_error = 'qb_all_rollback', next_at = null, updated_at = now()
  from public.invoice_files f where f.id = o.file_id and f.source in ('drive','ftm') and f.intake_status <> 'posted' and o.state in ('pending','error') and o.route = 'invoice-intake';
end $$;
