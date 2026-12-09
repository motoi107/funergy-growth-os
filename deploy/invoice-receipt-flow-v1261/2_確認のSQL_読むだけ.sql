-- 読むだけ（何も書きません）。Invoice・レシートの 2 つの経路 段階 1（UI案114・Moto さんの答え 2026-12-08 の 1）が入ったか、
-- スイッチの今の状態、ON にすると何件が動くか（目安）を 1 行で見ます。1〜5 がすべて true なら SQL は入っています。
select
 (to_regprocedure('public.invoice_auto_codes(boolean)') is not null and to_regprocedure('public.invoice_auto_due(jsonb)') is not null
  and to_regprocedure('public.invoice_exc_name_waiting()') is not null and to_regprocedure('public.invoice_exc_name_due(jsonb)') is not null) as "1_関数がある",
 (public.invoice_auto_codes(true) @> array['mode_review_vendor','ship_to_unrecognized']
  and not (public.invoice_auto_codes(false) && array['mode_review_vendor','ship_to_unrecognized'])) as "2_分かれば完了の理由",
 position('invoice_auto_codes(true)' in (select prosrc from pg_proc where oid = 'public.invoice_post(jsonb)'::regprocedure)) > 0 as "3_反映の関数",
 (position('exc:%' in (select prosrc from pg_proc where oid = 'public.invoice_rename_waiting_all()'::regprocedure)) > 0
  and position('exc:%' in (select prosrc from pg_proc where oid = 'public.invoice_rename_waiting(uuid)'::regprocedure)) > 0) as "4_反映したら今の名前",
 not exists(select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace
  and p.proname in ('invoice_auto_codes','invoice_auto_due','invoice_exc_name_waiting','invoice_exc_name_due')
  and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))) as "5_ブラウザから呼べない",
 coalesce((public.invoice_setting('mode')->>'complete_known')::boolean, false) as "6_分かれば完了_ON",
 coalesce((public.invoice_setting('mode')->>'exc_name')::boolean, false) as "7_要確認の名前_ON",
 (select count(*) from public.invoice_docs where status = 'review') as "8_要確認の書類",
 -- invoice_auto_due と同じ条件（スイッチだけは見ない）。ON にすると 5 分ごとに 10 件ずつ反映される数。
 (select count(*) from public.invoice_docs d
  where d.status = 'review' and d.doc_type = 'invoice' and d.posting_kind = 'purchase' and d.overrides = '{}'::jsonb
   and d.effective_date is not null and d.vendor_key is not null and d.total_cents is not null
   and (public.invoice_setting('rules')->>'closed_through' is null or to_char(coalesce(d.invoice_date, d.effective_date), 'YYYY-MM') > public.invoice_setting('rules')->>'closed_through')
   and exists(select 1 from public.invoice_stores st where st.store_id = d.store_id and st.auto_post and st.active)
   and exists(select 1 from public.invoice_vendor_rules v where v.vendor_key = d.vendor_key)
   and not exists(select 1 from jsonb_array_elements(d.reasons) r where not (r->>'code' = any(public.invoice_auto_codes(true))))
   and not exists(select 1 from public.invoice_lines il, jsonb_array_elements_text(il.reasons) c where il.doc_id = d.id and not (c = any(public.invoice_auto_codes(true))))
   and not exists(select 1 from public.invoice_files f where f.id = d.file_id and f.store_assigned_by is not null)
   and not exists(select 1 from public.invoice_docs x where x.merged_into = d.id)) as "9_分かれば完了で反映される数",
 -- 分かれば完了を ON にしたあとも要確認に残り、要確認の名前になる原本（目安）。
 (select count(distinct f.id) from public.invoice_files f join public.invoice_docs d on d.file_id = f.id and d.sha256 = f.current_sha256 and d.status = 'review'
  cross join lateral jsonb_array_elements(d.reasons) r
  where f.source = 'drive' and f.intake_status = 'review' and not (r->>'code' = any(public.invoice_auto_codes(true)))
   and not (d.reasons @> '[{"code":"intake_not_started"}]'::jsonb)) as "10_要確認の名前になる原本",
 (select count(*) from public.invoice_files where rename_key like 'exc:%') as "11_今_要確認の名前の原本",
 (select count(*) from public.invoice_files where rename_key like 'exc:%' and rename_state = 'error') as "12_名前の変更に失敗中";
