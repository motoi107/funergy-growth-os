-- 止める。これから入るものは要確認に戻る。もう決めたものはそのまま（1 件ずつアプリで直せる・仕入れの確認済みのまま）。
do $$ declare cur jsonb := public.invoice_setting('mode'); begin
 if coalesce(cur->>'no_review','') = 'true' then
  update public.invoice_settings set value = value || '{"no_review": false}'::jsonb, updated_at = now(), updated_by = 'off' where key = 'mode';
  perform public.invoice_event(null, null, 'off', 'settings_mode', jsonb_build_object('old', cur - 'key', 'new', (cur || '{"no_review": false}'::jsonb) - 'key'));
 end if;
end $$;
