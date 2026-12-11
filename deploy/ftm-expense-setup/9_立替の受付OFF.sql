-- 立替・ガソリン代の受付だけを OFF（フォルダ・通常レシート・受け取った申請はそのまま）。FTM には 409 reimburse_off が返る。
update public.invoice_settings set value = value || '{"enabled": false}'::jsonb, updated_at = now(), updated_by = 'setup: 立替の受付 OFF'
 where key = 'ftm_reimburse';
