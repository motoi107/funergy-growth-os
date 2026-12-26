-- 確認なしの反映を ON（Moto 2026-12-26 02:31 HST「確認作業自体を無くしてください」）. アプリの 設定 › 運用「確認なしで反映する」と同じ。
-- 自動で反映したものを、照合を待たずに仕入れ（原価）の確認済みに入れる設定（auto_confirmed）も一緒に入る。2 回流しても同じ。
do $$ declare cur jsonb := public.invoice_setting('mode'); begin
 if to_regprocedure('public.invoice_auto_decide(jsonb)') is null then raise exception '先に 1_SQL_確認なしの反映.sql を流し、関数 invoice-intake を入れ替えてください'; end if;
 if coalesce(cur->>'auto_post','') <> 'true' or coalesce(cur->>'intake','') <> 'true' then raise exception '取込か「自動で反映する」が OFF です'; end if;
 if coalesce(cur->>'no_review','') <> 'true' or coalesce(cur->>'auto_confirmed','') <> 'true' then
  update public.invoice_settings set value = value || '{"no_review": true, "auto_confirmed": true}'::jsonb, updated_at = now(), updated_by = 'Moto 2026-12-26' where key = 'mode';
  perform public.invoice_event(null, null, 'Moto 2026-12-26', 'settings_mode', jsonb_build_object('old', cur - 'key', 'new', (cur || '{"no_review": true, "auto_confirmed": true}'::jsonb) - 'key'));
 end if;
end $$;
