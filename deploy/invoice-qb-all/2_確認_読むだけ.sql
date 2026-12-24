-- QuickBooks へ全件（20270111090000）：入れる前・入れたあと・ON にしたあとの確かめ。読むだけ。数は本番で見て、チャットだけで報告する（リポジトリに書かない）。
-- 5〜8 は SQL を入れたあとに出る（ON にする前でも「ON にしたら」の数が出る：判定はスイッチを見ない）。
select '1 新しい関数が入った（13）と、ブラウザの鍵で呼べない' as check_name,
  ((select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('invoice_qb_all_on','invoice_qb_max_tries','invoice_qb_all_resumable',
     'invoice_qb_same_elsewhere','invoice_qb_ready_all','invoice_qb_unknown_auto','invoice_qb_unknown_requeue','invoice_qb_pick','invoice_qb_ack','invoice_qb_coverage','invoice_qb_replies_due','invoice_qb_replies_new','invoice_qb_replies_put')
     and not has_function_privilege('anon', p.oid, 'execute') and not has_function_privilege('authenticated', p.oid, 'execute')) = 13)::text as result
union all
select '2 列が入った（人が選んだ印 2・受け取りの記録 3）',
  ((select count(*) from information_schema.columns where table_schema = 'public' and (table_name, column_name) in (('invoice_files','qb_pick_at'),('invoice_files','qb_pick_by'),
     ('invoice_qb_outbox','ack'),('invoice_qb_outbox','ack_at'),('invoice_qb_outbox','ack_note'))) = 5)::text
union all
select '3 スイッチ（入れただけでは OFF）', coalesce((select value->>'enabled' from public.invoice_settings where key = 'qb_all'), 'なし')
union all
select '4 送る担当は Funergy＋ の Gmail・台帳は ON',
  coalesce((select (value->>'route' = 'invoice-intake' and (value->>'enabled')::boolean)::text from public.invoice_settings where key = 'qb'), 'なし')
union all
select '5 台帳の状態（送信済み・結果不明・失敗・待ち・取消）', coalesce((select string_agg(state || ' ' || n, '・' order by state) from (select state, count(*) n from public.invoice_qb_outbox group by state) x), 'なし')
union all
select '6 送信済みのうち QuickBooks の受け取りが分かったもの（ok／refused／分からない）',
  case when exists(select 1 from information_schema.columns where table_schema = 'public' and table_name = 'invoice_qb_outbox' and column_name = 'ack') then
   (xpath('/row/r/text()', query_to_xml('select count(*) filter (where ack = ''ok'') || ''／'' || count(*) filter (where ack = ''refused'') || ''／'' || count(*) filter (where ack is null) r from public.invoice_qb_outbox where state = ''sent''', false, true, '')))[1]::text
  else '（まだ）' end
union all
select '7 はじめの日からの原本：経路ごとの行き先（sent＝送信済み・waiting＝次の回から送る・rejected などは送らない理由）',
  case when to_regprocedure('public.invoice_qb_coverage(jsonb)') is null then '（まだ）' else
   (xpath('/row/r/text()', query_to_xml('select public.invoice_qb_coverage(''{}''::jsonb)->''by_source'' r', false, true, '')))[1]::text end
union all
select '8 要確認で止まっている原本（反映待ちで、台帳にまだ無い。同じ請求書・請求書でない書類は入れない。ON にして送り終わると 0）',
  (xpath('/row/r/text()', query_to_xml('select count(*) r from public.invoice_files f where f.source in (''drive'',''ftm'') and f.intake_status = ''review''
    and f.drive_created_at >= public.invoice_qb_since_at()
    and not exists(select 1 from public.invoice_qb_outbox o where o.sha256 = f.current_sha256 and o.state <> ''cancelled'')'
    || case when to_regprocedure('public.invoice_qb_ready_all(uuid,uuid)') is null then '' else ' and coalesce(public.invoice_qb_ready_all(f.id)->>''why'', '''') not in (''duplicate'',''not_voucher'',''rejected'',''superseded'')' end, false, true, '')))[1]::text
order by 1;
