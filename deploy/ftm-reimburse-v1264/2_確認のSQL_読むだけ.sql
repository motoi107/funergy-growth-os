-- 読むだけ（何も書きません）。Invoice・レシートの 2 つの経路 段階 3（FTM の立替・ガソリン代・UI案114・Moto さんの答え 2026-12-08 の 3・4）が
-- 入ったか、受付の状態、FTM から届いた数を 1 行で見ます。1〜6 がすべて true なら SQL は入っています。
-- フォルダの ID・名前・金額は出しません（入っているか・数だけ）。
select
 (select count(*) = 15 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('wr_ftm_mileage_purposes','wr_ftm_purpose','wr_ftm_setting',
   'wr_ftm_input','wr_ftm_apply','wr_ftm_try','wr_ftm_state','wr_ftm_status','wr_ftm_config','wr_ftm_begin','wr_ftm_done','wr_ftm_fail','wr_ftm_withdraw',
   'wr_ftm_food_month','wr_ftm_food_publish')) as "1_関数がある",
 (to_regclass('public.wr_ftm') is not null and (select c.relrowsecurity from pg_class c where c.oid = 'public.wr_ftm'::regclass)) as "2_表がある",
 (select count(*) = 2 from pg_trigger t where t.tgrelid = 'public.wr_requests'::regclass and not t.tgisinternal and t.tgname in ('wr_ftm_guard_trg','wr_ftm_food')) as "3_申請の表の守りと買い出し",
 (position('wr.ftm_write' in (select prosrc from pg_proc where oid = 'public.wr_actions(jsonb,public.wr_requests)'::regprocedure)) > 0) as "4_ボタンの決まり",
 not exists(select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'wr\_ftm\_%'
  and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')))
 and not (has_table_privilege('anon', 'public.wr_ftm', 'select') or has_table_privilege('authenticated', 'public.wr_ftm', 'select')) as "5_ブラウザから読めない",
 (public.ss_guard_key('wr_food_purchase') and public.ss_guard_key('inv_unlock') and public.ss_guard_key('cs_tab_cfg') and public.ss_guard_key('mileage_config')
  and not public.ss_guard_key('purchases_F01')) as "6_買い出しの行は公開の鍵で書けない",
 coalesce((public.wr_ftm_setting()->>'enabled')::boolean, false) as "7_受付_ON",
 public.wr_ftm_setting()->>'folder_id' is not null as "8_フォルダが入っている",
 public.invoice_setting('ftm')->>'sha256' ~ '^[0-9a-f]{64}$' and coalesce((public.invoice_setting('ftm')->>'enabled')::boolean, false) as "9_FTM_の鍵_ON",
 public.wr_live() and public.ar_live() as "10_申請と承認ルール",
 (select count(*) from public.wr_ftm) as "11_届いた申請",
 (select count(*) from public.wr_ftm where state = 'saving') as "12_保存の途中",
 (select count(*) from public.wr_requests where payload->>'src' = 'ftm' and status = 'approved') as "13_経理の確認待ち",
 (select count(*) from public.app_state where key = 'wr_food_purchase') as "14_食材の立替の買い出しの行",
 -- 12/9・12/10 の直し：原本の Drive の ID を上げる前に決める（pins・wr_ftm_pin）・断られた版の次の版（wr_ftm_refused）・今の版より古い版は受け取らない・
 -- 保存中の同じ版の続き。この版の 4 関数と中身（md5）が同じときだけ true（前の版では false。Codex 2026-12-10T18:18Z P2：入れたあと読み戻して一致するまで「入れた」にしない）
 coalesce(exists(select 1 from information_schema.columns where table_schema = 'public' and table_name = 'wr_ftm' and column_name = 'pins')
  and (select md5(prosrc) from pg_proc where oid = to_regprocedure('public.wr_ftm_begin(jsonb)')) = '29f5191c9c123a1baade68fe7bddf010'
  and (select md5(prosrc) from pg_proc where oid = to_regprocedure('public.wr_ftm_state(public.wr_ftm)')) = '5348de3d267ee2542a5ecd67ce98e970'
  and (select md5(prosrc) from pg_proc where oid = to_regprocedure('public.wr_ftm_refused(public.wr_ftm)')) = '9be7277f6b919dd60f99103c21b3e849'
  and (select md5(prosrc) from pg_proc where oid = to_regprocedure('public.wr_ftm_pin(jsonb)')) = '0db2570ba6c8c4999df46e9c11d54633', false) as "15_12月9日と10日の直し";
