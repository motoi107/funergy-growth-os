-- アプリのレシート → QuickBooks（v1266）：入れたあとの確かめ。読むだけ。数は本番で見て、チャットだけで報告する（リポジトリに書かない）。
select '1 関数 9 つと表がある・送る前の確かめが新しい形（レシートが今もその原本か）・訂正の知らせは「送った」になったときだけ（トリガー）・版と知らせの待ち（Codex 2026-12-18）' as check_name,
  (to_regprocedure('public.invoice_app_receipt_due(jsonb)') is not null and to_regprocedure('public.invoice_app_receipt_put(jsonb)') is not null
   and to_regprocedure('public.invoice_app_receipt_notice(jsonb)') is not null
   and to_regprocedure('public.invoice_app_receipt_entry(text,text)') is not null and to_regprocedure('public.invoice_app_receipt_set_aside(jsonb)') is not null
   and to_regprocedure('public.invoice_app_receipt_chain(text,text)') is not null and to_regprocedure('public.invoice_app_receipt_sent_notice(uuid)') is not null
   and to_regprocedure('public.invoice_app_receipt_notice_flush(jsonb)') is not null
   and to_regclass('public.invoice_app_receipts') is not null
   and exists(select 1 from information_schema.columns c where c.table_schema = 'public' and c.table_name = 'invoice_app_receipts' and c.column_name = 'notices_due')
   and exists(select 1 from pg_trigger t where t.tgrelid = 'public.invoice_qb_outbox'::regclass and t.tgname = 'invoice_app_receipt_on_sent' and not t.tgisinternal
     and t.tgenabled = 'O' and t.tgfoid = to_regprocedure('public.invoice_app_receipt_on_sent()'))
   and not exists(select 1 from pg_proc p where p.oid = to_regprocedure('public.invoice_app_receipt_put(jsonb)') and p.prosrc like '%''app_receipt_correction''%')
   and exists(select 1 from pg_proc p where p.oid = to_regprocedure('public.invoice_qb_send_context(jsonb)') and p.prosrc like '%then ''archived'' else ''posted''%'
     and p.prosrc like '%when v_app is not null then v_app%'))::text as result
union all
select '2 ブラウザの鍵で呼べない・読めない',
  (not exists(select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('invoice_app_receipt_entry','invoice_app_receipt_notice','invoice_app_receipt_due','invoice_app_receipt_put','invoice_app_receipt_set_aside','invoice_app_receipt_on_sent',
     'invoice_app_receipt_chain','invoice_app_receipt_sent_notice','invoice_app_receipt_notice_flush')
     and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')))
   and (select relrowsecurity from pg_class where oid = 'public.invoice_app_receipts'::regclass)
   and not has_table_privilege('anon', 'public.invoice_app_receipts', 'select') and not has_table_privilege('authenticated', 'public.invoice_app_receipts', 'select'))::text
union all
select '3 スイッチ（入れた直後は false）', coalesce((select value->>'enabled' from public.invoice_settings where key = 'app_receipt_qb'), 'なし')
union all
select '4 いつから（ハワイ時間）', coalesce((select to_char((value->>'since')::timestamptz at time zone 'Pacific/Honolulu', 'YYYY-MM-DD HH24:MI') from public.invoice_settings where key = 'app_receipt_qb' and nullif(value->>'since', '') is not null), 'まだ')
union all
select '5 いつまで（ハワイ時間・この時刻より前に登録した分）', coalesce((select to_char((value->>'until')::timestamptz at time zone 'Pacific/Honolulu', 'YYYY-MM-DD HH24:MI') from public.invoice_settings where key = 'app_receipt_qb'), 'なし')
union all
select '6 送る担当が Funergy＋ の Gmail', (coalesce((select value->>'route' from public.invoice_settings where key = 'qb'), '') = 'invoice-intake')::text
union all
select '7 アプリのレシート：原本ごと（queued 送る待ちに入れた・skipped 送らない・retry もう一度読む・superseded 差し替え）と理由',
  coalesce((select string_agg(k || ' ' || n, '・' order by k) from (select state || coalesce(':' || why, '') k, count(*)::text n from public.invoice_app_receipts group by 1) x), '0')
union all
select '8 アプリのレシートの送信（状態ごと）',
  coalesce((select string_agg(state || ' ' || n, '・' order by state) from (select o.state, count(*)::text n from public.invoice_qb_outbox o join public.invoice_files f on f.id = o.file_id
    where f.source = 'app' group by 1) x), '0')
union all
select '11 作れていない知らせ（Codex 2026-12-18：次の回にもう一度作る・ずっと残るなら理由を見る）',
  coalesce((select sum(jsonb_array_length(notices_due))::text || ' 件・' || coalesce(max(notice_error), '') from public.invoice_app_receipts where notices_due <> '[]'::jsonb), '0')
union all
select '10 アプリのレシートの知らせ：LINE にも送る（入れた直後は false＝メールだけ）', coalesce((select coalesce(value->>'line', 'false') from public.invoice_settings where key = 'app_receipt_qb'), 'なし')
union all
-- ON の前に：店舗ごとに、今月のアプリのレシートの写真の置き場所（アップロードの最初のフォルダ）が店の名前（invoice_stores.label、または
-- 店舗マスター public.stores の名前をアプリと同じ決まりで変えたもの）と合うか。合わない店のレシートは止まる（other_store_upload・名前が直れば送る）。
select '9 今月のアプリのレシート：写真の置き場所＝店の名前（店ごと 合う/合わない）',
  coalesce((select string_agg(store || ' ' || ok || '/' || ng, '・' order by store) from (
    select substring(a.key from 14) store,
      count(*) filter (where split_part(x->>'imagePath', '/', 1) in (s.label, m.folder))::text ok,
      count(*) filter (where split_part(x->>'imagePath', '/', 1) not in (s.label, coalesce(m.folder, s.label)))::text ng
    from public.app_state a join public.invoice_stores s on s.store_id = substring(a.key from 14)
     left join lateral (select coalesce(nullif(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(coalesce(st.name, ''), '[/\\]', ' ', 'g'),
       '^\s+|\s+$', '', 'g'), '\s+', '_', 'g'), '[^A-Za-z0-9_-]', '', 'g'), '_+', '_', 'g'), ''), 'store') folder
      from public.stores st where st.id = s.store_id) m on true,
     lateral (select case when jsonb_typeof(a.value::jsonb) = 'object' and a.value::jsonb->>'__st' = '1' then a.value::jsonb->'v' else a.value::jsonb end v) j,
     lateral jsonb_array_elements(case when jsonb_typeof(j.v) = 'array' then j.v else '[]'::jsonb end) x
    where a.key like 'spl\_invoices\_%' and jsonb_typeof(x) = 'object' and x->>'docType' = 'Receipt' and coalesce(x->>'imagePath', '') <> ''
     and coalesce(x->>'id', '') >= 'inv' || (extract(epoch from date_trunc('month', now() at time zone 'Pacific/Honolulu') at time zone 'Pacific/Honolulu') * 1000)::bigint::text
    group by 1) y), '0');
