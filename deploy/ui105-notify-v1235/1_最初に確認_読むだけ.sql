-- v1235（UI案105 ⑦・D4：中間レビューの返信の知らせ）：② の前に流す。読むだけ（何も変えない）。
select 1 as 番号, '中間レビュー v1122 の SQL（20261102090000）が入っている' as 項目,
  case when to_regclass('public.mr_replies') is not null and to_regprocedure('public.mr_inputs(jsonb,text)') is not null and to_regprocedure('public.mr_emp_name(text)') is not null
       then 'OK' else 'NG：先に中間レビューの SQL（20261102090000 まで）' end as 結果
union all
select 2, '通知の行（app_state の notifications）がある', case when to_regclass('public.app_state') is null then 'NG：app_state がありません' when exists (select 1 from public.app_state where key = 'notifications') then 'OK' else '参考：まだ無い（② が初めの 1 件で作ります）' end
union all
select 3, '返信の知らせ（②）がもう入っているか（参考：はい なら ② は同じものの入れ直し）', case when exists (select 1 from pg_trigger where tgname = 'mr_replies_notify' and not tgisinternal) then 'はい' else 'いいえ' end
union all
select 4, '本番の店の返信の数（参考：② は前の返信には知らせを作りません）', (select count(*)::text from public.mr_replies x join public.mr_reviews r on r.id = x.review_id where r.env = 'live')
order by 1;
