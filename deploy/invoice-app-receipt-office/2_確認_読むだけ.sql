-- OFFICE と店舗の指定なしのレシートも送る（20270106090000）：入れる前と入れたあとの確かめ。読むだけ。数は本番で見て、チャットだけで報告する
-- （リポジトリに書かない）。
select '1 新しい版が入った（invoice_app_receipt_put・invoice_app_receipt_sent_notice・照合の invoice_app_receipt_reconcile・照合待ち held）' as check_name,
  (coalesce((select md5(prosrc) from pg_proc where oid = to_regprocedure('public.invoice_app_receipt_put(jsonb)')), '') = 'e6a1297b543bd8fdd263736eba89ab3d'
   and coalesce((select md5(prosrc) from pg_proc where oid = to_regprocedure('public.invoice_app_receipt_sent_notice(uuid)')), '') = '2f16fe79104cbe97fbf90997b2eb3ec0'
   and coalesce((select md5(prosrc) from pg_proc where oid = to_regprocedure('public.invoice_app_receipt_reconcile(jsonb)')), '') = '806c01ff8ca8fcc31acf4d7376d2e7e0'
   and exists(select 1 from pg_constraint where conname = 'invoice_app_receipts_state_check' and pg_get_constraintdef(oid) like '%held%'))::text as result
union all
select '2 ブラウザの鍵で呼べない',
  (not exists(select 1 from pg_proc p where p.oid in (to_regprocedure('public.invoice_app_receipt_put(jsonb)'), to_regprocedure('public.invoice_app_receipt_sent_notice(uuid)'),
     to_regprocedure('public.invoice_app_receipt_reconcile(jsonb)'))
     and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))))::text
union all
select '3 スイッチ（入れても変わらない）', coalesce((select coalesce(value->>'enabled', 'false') from public.invoice_settings where key = 'app_receipt_qb'), 'なし')
union all
-- 今月のアプリのレシート（店ごと・店舗の指定なしは「（店舗の指定なし）」）：写真の置き場所（アップロードの最初のフォルダ）が、この SQL のあとに
-- 送れる場所か（合う/合わない）。送れる場所＝取り込みの店の名前（invoice_stores.label）・店舗マスターの名前をアプリと同じ決まりで変えたもの・
-- 店舗マスターに無い店（OFFICE・店舗の指定なし）は店の ID をアプリと同じ決まりで変えたもの（OFFICE・store。ほかの店が同じフォルダを持っていないとき）。
select '4 今月のアプリのレシート：写真の置き場所が送れる場所（店ごと 合う/合わない）',
  coalesce((select string_agg(coalesce(nullif(store, ''), '（店舗の指定なし）') || ' ' || ok || '/' || ng, '・' order by store) from (
    select y.store, count(*) filter (where y.folder in (y.label, y.mfolder, y.idfolder))::text ok,
      count(*) filter (where y.folder is distinct from y.label and y.folder is distinct from y.mfolder and y.folder is distinct from y.idfolder)::text ng
    from (
     select substring(a.key from 14) store, split_part(x->>'imagePath', '/', 1) folder, s.label, m.folder mfolder,
      case when m.id is null
        and not exists(select 1 from public.invoice_stores o where o.store_id <> substring(a.key from 14) and o.label = i.idf)
        and not exists(select 1 from public.stores st2 where st2.id is distinct from substring(a.key from 14)
          and coalesce(nullif(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(coalesce(st2.name, ''), '[/\\]', ' ', 'g'),
           '^\s+|\s+$', '', 'g'), '\s+', '_', 'g'), '[^A-Za-z0-9_-]', '', 'g'), '_+', '_', 'g'), ''), 'store') = i.idf)
       then i.idf end idfolder
     from public.app_state a
      left join public.invoice_stores s on s.store_id = substring(a.key from 14)
      left join lateral (select st.id, coalesce(nullif(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(coalesce(st.name, ''), '[/\\]', ' ', 'g'),
        '^\s+|\s+$', '', 'g'), '\s+', '_', 'g'), '[^A-Za-z0-9_-]', '', 'g'), '_+', '_', 'g'), ''), 'store') folder
        from public.stores st where st.id = substring(a.key from 14)) m on true
      cross join lateral (select coalesce(nullif(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(substring(a.key from 14), '[/\\]', ' ', 'g'),
        '^\s+|\s+$', '', 'g'), '\s+', '_', 'g'), '[^A-Za-z0-9_-]', '', 'g'), '_+', '_', 'g'), ''), 'store') idf) i,
      lateral (select case when jsonb_typeof(a.value::jsonb) = 'object' and a.value::jsonb->>'__st' = '1' then a.value::jsonb->'v' else a.value::jsonb end v) j,
      lateral jsonb_array_elements(case when jsonb_typeof(j.v) = 'array' then j.v else '[]'::jsonb end) x
     where a.key like 'spl\_invoices\_%' and (s.store_id is not null or substring(a.key from 14) = '')
      and jsonb_typeof(x) = 'object' and x->>'docType' = 'Receipt' and coalesce(x->>'imagePath', '') <> ''
      and coalesce(x->>'id', '') >= 'inv' || (extract(epoch from date_trunc('month', now() at time zone 'Pacific/Honolulu') at time zone 'Pacific/Honolulu') * 1000)::bigint::text
    ) y group by 1) z), '0')
union all
select '5 アプリのレシート：原本ごと（queued 送る待ちに入れた・skipped 送らない・retry もう一度読む・superseded 差し替え・held 照合待ち）と理由・店ごと',
  coalesce((select string_agg(k || ' ' || n, '・' order by k) from (select coalesce(nullif(store_id, ''), '（店舗の指定なし）') || ' ' || state || coalesce(':' || why, '') k, count(*)::text n
    from public.invoice_app_receipts group by 1) x), '0') 
union all
-- 照合待ち（自動では送らない）：入れる前に「送れていません」と知らせたもの（other_store_upload・2 時間以上読めていないもの・そのあと読めて
-- 送る待ちにあったもの＝「送る待ちから外した」）、これから写真の置き場所が店の名前と違うもの、戻すときに止めたもの（office_rollback）。
-- 理由は止めたときのもの。照合は 0 の一覧と 4 のひな形
select '6 照合待ち（held：手で送ったかを経理と確かめるまで自動では送らない）：理由ごと',
  coalesce((select string_agg(w || ' ' || n, '・' order by w) from (select coalesce(why, '送る待ちから外した') w, count(*)::text n
    from public.invoice_app_receipts where state = 'held' group by 1) x), '0')
union all
-- 送る待ち（queued）で照合を待つもの（Codex 2026-12-20 #292）：送信中・結果不明で止める合図を付けたもの（stop）、知らせのあとに自動で送った
-- もの（check）、人が「分からない」としたもの（unknown）。決めた印：今の台帳の状態ごと。sending・unknown は決まってから照合する
select '7 送る待ちで照合を待つもの（止める合図 stop・送ったあとの確かめ check・分からない unknown）：印:台帳ごと',
  coalesce((select string_agg(k || ' ' || n, '・' order by k) from (
    select (select d->>'decision' from jsonb_array_elements(case when jsonb_typeof(to_jsonb(r)->'reconcile') = 'array' then to_jsonb(r)->'reconcile' else '[]'::jsonb end)
      with ordinality t(d, i) order by i desc limit 1) || ':' || coalesce(o.state, '—') k, count(*)::text n
    from public.invoice_app_receipts r left join public.invoice_qb_outbox o on o.id = r.outbox_id
    where r.state = 'queued' and (select d->>'decision' from jsonb_array_elements(case when jsonb_typeof(to_jsonb(r)->'reconcile') = 'array' then to_jsonb(r)->'reconcile'
      else '[]'::jsonb end) with ordinality t(d, i) order by i desc limit 1) in ('stop', 'check', 'unknown')
    group by 1) x), '0');
