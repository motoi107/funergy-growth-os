-- FTM からの受付を全部 OFF（鍵の SHA-256・フォルダ・受け取ったもの・Invoice の流れはそのまま）。FTM の config・status も 401 になる。
update public.invoice_settings set value = value || '{"enabled": false}'::jsonb, updated_at = now(), updated_by = 'setup: 受付を全部 OFF'
 where key in ('ftm', 'ftm_reimburse');
