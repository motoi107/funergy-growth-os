-- アプリで登録したレシートのうち、ファイル名の店舗が「対象店舗」（金額を入れる店）と違うものの名前を直す（Moto さん 12/26「該当店舗」）。
-- 理由：レシートに印刷された買ったお店の住所の地名で、登録の店舗が自動で変わり、名前だけ別の店になっていた（v1285 で直した）。
-- ここでは名前の希望（rename_key 'want:<名前>'）を書くだけ。Drive の名前は invoice-intake の次の回（5 分ごと・10 件ずつ）が変える。人があとから変えた名前は変えない。
-- 金額・仕入れ・QuickBooks の送信は変わらない（QuickBooks に届いた添付の名前は変えられない）。先に 1・2 を入れてから流す。2 回流しても同じ。
do $$ begin
 if to_regprocedure('public.invoice_receipt_parts(uuid)') is null then raise exception '先に 2_SQL_レシートの名前.sql を流してください'; end if;
end $$;
with e as (
 select f.id, f.current_name, regexp_match(f.current_name, '^(.+_\d{4}-\d{2}-\d{2})_([^_]*)_(.+)$') m,
  (select string_agg(coalesce(case when s.store_id='OFFICE' then 'OFFICE' else s.label end, t.v), '・' order by t.o)
    from jsonb_array_elements_text(case when jsonb_typeof(x.e->'splitStores')='array' then x.e->'splitStores' else '[]'::jsonb end) with ordinality t(v, o) left join public.invoice_stores s on s.store_id=t.v) want_store
 from public.invoice_app_receipts a join public.invoice_files f on f.id=a.file_id and f.source='app'
 cross join lateral (select public.invoice_app_receipt_entry(a.store_id, a.entry_id) e) x
 where a.state='queued' and f.rename_key is null and x.e is not null)
update public.invoice_files f set rename_key='want:' || e.m[1] || '_' || e.want_store || '_' || e.m[3], rename_state='none', rename_attempts=0, rename_error=null, rename_next_at=null, updated_at=now()
from e where f.id=e.id and e.m is not null and e.want_store is not null and e.want_store <> e.m[2];
