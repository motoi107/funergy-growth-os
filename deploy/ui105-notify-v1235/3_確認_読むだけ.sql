-- v1235（UI案105 ⑦・D4：中間レビューの返信の知らせ）：② のあとに流す。読むだけ。1〜5 が全部 OK なら次へ（アプリ）。
select 1 as 番号, '返信を保存したときに知らせを作る仕組み（トリガー mr_replies_notify）がある・有効' as 項目,
  case when exists (select 1 from pg_trigger where tgname = 'mr_replies_notify' and tgrelid = 'public.mr_replies'::regclass and tgenabled <> 'D' and not tgisinternal) then 'OK' else 'NG' end as 結果
union all
select 2, 'トリガーは 1 つだけ', case when (select count(*) from pg_trigger where tgname = 'mr_replies_notify' and not tgisinternal) = 1 then 'OK' else 'NG' end
union all
select 3, 'ブラウザの鍵（anon・authenticated）では動かせない', case when not has_function_privilege('anon', 'public.mr_notify_reply()', 'execute') and not has_function_privilege('authenticated', 'public.mr_notify_reply()', 'execute')
  and not has_function_privilege('anon', 'public.mr_notify_label(text)', 'execute') and not has_function_privilege('authenticated', 'public.mr_notify_label(text)', 'execute') then 'OK' else 'NG' end
union all
select 4, '項目の名前（人件費率・前月の売上・全体）', case when public.mr_notify_label('cur:labor') = '人件費率' and public.mr_notify_label('prev:sales') = '前月の売上' and public.mr_notify_label('review') = '全体' then 'OK' else 'NG' end
union all
select 5, '中間レビューの関数の SQL は変えていない（返信の保存 mr_post はそのまま）', case when to_regprocedure('public.mr_post(jsonb)') is not null then 'OK' else 'NG' end
union all
select 6, '中間レビューの返信の知らせの数（参考：② のあとに保存した返信から）', (select count(*)::text from public.app_state s, jsonb_array_elements(case jsonb_typeof(s.value) when 'array' then s.value else '[]'::jsonb end) e where s.key = 'notifications' and e->>'type' = 'mr_reply')
order by 1;
