-- OFFICE と店舗の指定なしのレシートも送る（20270106090000）：照合の一覧（読むだけ・何も書き換えない）。経理と 1 件ずつ照らし合わせるためのもの。
-- 結果（店・業者・金額・社員）は本番の SQL エディタの中だけで見る。リポジトリ・PR・チャットの記録には件数も中身も書かない。
-- 入れる前：経理に「送れていません（必要なら写真を手で送って）」と知らせたのに、まだ自動で送れるもの（retry）。写真の置き場所が店の名前と
--   違うもの（other_store_upload：OFFICE のレシートなど）と、2 時間以上読めていないもの（知らせ「2 時間以上」）。入れると照合待ち（held）になる。
-- 入れたあと・戻したあと：照合待ち（held。自動では送らない）と、2 時間以上読めていないもの（retry。読めたら自動で送る。経理が手で送る前に止められる）。
-- 経理と確かめて、原本ごとに「手で送った（manual_sent）・送っていない（not_sent）・分からない（unknown）」を決め、4_照合の結果_ひな形.sql で入れる。
-- 送っていないものだけが、入れた次の回（5 分以内）に送られる（写真の置き場所が店の名前と違うままのものは、また照合待ちに戻る）。
select r.store_id as "店（ID）",
  case when r.store_id = '' then coalesce(r.note->>'store_label', '（店舗の指定なし）') else coalesce(i.label, r.store_id) end as "店",
  to_char(r.registered_at at time zone 'Pacific/Honolulu', 'MM/DD HH24:MI') as "登録（ハワイ時間）", r.entry_id as "番号", r.drive_file_id as "Drive の写真",
  coalesce(x.e->>'vendor', r.note->>'vendor') as "業者", coalesce(x.e->>'total', r.note->>'total') as "金額", coalesce(x.e->>'empName', r.note->>'emp') as "社員",
  r.state as "状態", r.why as "理由",
  al.made as "経理への知らせ（作った時刻）", al.what as "知らせ（メール）",
  -- 前に決めたこと（新しい列 reconcile は入れたあとだけ。入れる前は空）
  (select string_agg(d->>'decision' || ' ' || coalesce(d->>'by', '') || ' ' || to_char((d->>'at')::timestamptz at time zone 'Pacific/Honolulu', 'MM/DD HH24:MI'), '・')
     from jsonb_array_elements(case when jsonb_typeof(to_jsonb(r)->'reconcile') = 'array' then to_jsonb(r)->'reconcile' else '[]'::jsonb end) d
     where d->>'decision' <> 'hold') as "決めたこと"
from public.invoice_app_receipts r
 left join public.invoice_stores i on i.store_id = r.store_id
 left join lateral (select to_char(min(a.created_at) at time zone 'Pacific/Honolulu', 'MM/DD HH24:MI') made,
   string_agg(case when a.key like '%:late' then '2 時間以上' else '送れていません' end || '（' || a.email_state || '）', '・' order by a.created_at) what
   from public.invoice_qb_alerts a where a.key in ('app_receipt_not_sent:' || r.store_id || ':' || r.entry_id || ':' || r.drive_file_id,
    'app_receipt_not_sent:' || r.store_id || ':' || r.entry_id || ':' || r.drive_file_id || ':late')) al on true
 left join lateral (select public.invoice_app_receipt_entry(r.store_id, r.entry_id) e) x on true
where r.state = 'held'
   or (r.state = 'retry' and (r.why = 'other_store_upload' or al.made is not null
     or exists(select 1 from jsonb_array_elements(r.notices_due) n where n->>'kind' = 'app_receipt_not_sent')))
order by r.registered_at, r.store_id, r.entry_id;
