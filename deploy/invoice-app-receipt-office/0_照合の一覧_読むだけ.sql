-- OFFICE と店舗の指定なしのレシートも送る（20270106090000）：照合の一覧（読むだけ・何も書き換えない）。経理と 1 件ずつ照らし合わせるためのもの。
-- 結果（店・業者・金額・社員）は本番の SQL エディタの中だけで見る。リポジトリ・PR・チャットの記録には件数も中身も書かない。
-- 入れる前：経理に「送れていません（必要なら写真を手で送って）」と知らせたもののうち、まだ自動で送れるもの・送ったもの（Codex 2026-12-20 #292 P1）。
--   写真の置き場所が店の名前と違うもの（other_store_upload：OFFICE のレシートなど）と、2 時間以上読めていないもの（知らせ「2 時間以上」）。
--   知らせのあとに読めて台帳に積んだもの（送る待ち・失敗してやり直し待ち・送信中・結果不明・送った）も出す。「すること」に、入れたときに
--   どうなるかを書く（照合待ちに・止める合図・二重かを確かめる）。
-- 入れたあと・戻したあと：照合を待つもの（照合待ち held・止める合図を付けたもの・知らせのあとに送ったもの）と、2 時間以上読めていないもの
--   （retry。読めたら自動で送る。経理が手で送る前に止められる）。
-- 経理と確かめて、原本ごとに「手で送った（manual_sent）・送っていない（not_sent）・分からない（unknown）」を決め、4_照合の結果_ひな形.sql で入れる。
-- 送っていないものだけが、入れた次の回（5 分以内）に送られる（写真の置き場所が店の名前と違うままのものは、また照合待ちに戻る）。
-- 台帳が送信中（sending）・結果不明（unknown）のものは、決まってから（止まって cancelled か、送って sent に）照合する。
with m as (select coalesce((select md5(prosrc) from pg_proc where oid = to_regprocedure('public.invoice_app_receipt_put(jsonb)')), '')
  = '9910e483035899cdf2be787e52cd63f4' as before)
select r.store_id as "店（ID）",
  case when r.store_id = '' then coalesce(r.note->>'store_label', '（店舗の指定なし）') else coalesce(i.label, r.store_id) end as "店",
  to_char(r.registered_at at time zone 'Pacific/Honolulu', 'MM/DD HH24:MI') as "登録（ハワイ時間）", r.entry_id as "番号", r.drive_file_id as "Drive の写真",
  coalesce(x.e->>'vendor', r.note->>'vendor') as "業者", coalesce(x.e->>'total', r.note->>'total') as "金額", coalesce(x.e->>'empName', r.note->>'emp') as "社員",
  r.state as "状態", r.why as "理由",
  coalesce(o.state || case when o.state = 'cancelled' then '（' || coalesce(o.last_error, '') || '）' else '' end
    || case when o.stop_requested_at is not null and o.state in ('sending', 'unknown') then '・止める合図' else '' end, '—') as "台帳",
  al.made as "経理への知らせ（作った時刻）", al.what as "知らせ（メール）",
  -- 人が決めたこと（新しい列 reconcile は入れたあとだけ。入れる前は空）
  (select string_agg(d->>'decision' || ' ' || coalesce(d->>'by', '') || ' ' || to_char((d->>'at')::timestamptz at time zone 'Pacific/Honolulu', 'MM/DD HH24:MI'), '・')
     from jsonb_array_elements(k.rc) d where d->>'decision' in ('manual_sent', 'not_sent', 'unknown')) as "決めたこと",
  case
   when z.w and r.state = 'retry' then 'この SQL で照合待ちに（自動では送らない）。経理と確かめて 4 で決める'
   when z.w and o.state in ('pending', 'error') then 'この SQL で送る待ちから外して照合待ちに（自動では送らない）。経理と確かめて 4 で決める'
   when z.w and o.state in ('sending', 'unknown') then 'この SQL で止める合図（送っていなければ外れる・送っていれば送った）。決まってから 4 で決める'
   when z.w and o.state = 'sent' then 'もう自動で送った：経理も手で送っていたら二重。この SQL のあと 4 で決める'
   when r.state = 'retry' then '2 時間以上読めていない：読めたら自動で送る。経理が手で送る前なら 4 で manual_sent か unknown（止める）'
   when r.state = 'held' then '照合待ち（自動では送らない）：経理と確かめて 4 で決める'
   when o.state = 'sending' then '送信中（止める合図）：決まってから 4 で決める'
   when o.state = 'unknown' then '結果不明（止める合図・送り直さない）：Invoice取込で Gmail の送信済みを調べてから 4 で決める'
   when o.state = 'cancelled' and o.last_error = 'recon_cancelled' then '止めた（送る前に外れた・送っていない）：経理と確かめて 4 で決める（not_sent なら送る）'
   when o.state = 'sent' then '自動で送った：経理も手で送っていたら二重。4 で manual_sent（二重：QuickBooks で 1 つ消す）か not_sent'
   else '照合待ち：経理と確かめて 4 で決める' end as "すること"
from public.invoice_app_receipts r
 cross join m
 left join public.invoice_stores i on i.store_id = r.store_id
 left join public.invoice_qb_outbox o on o.id = r.outbox_id
 left join lateral (select to_char(min(a.created_at) at time zone 'Pacific/Honolulu', 'MM/DD HH24:MI') made,
   string_agg(case when a.key like '%:late' then '2 時間以上' else '送れていません' end || '（' || a.email_state || '）', '・' order by a.created_at) what
   from public.invoice_qb_alerts a where a.key in ('app_receipt_not_sent:' || r.store_id || ':' || r.entry_id || ':' || r.drive_file_id,
    'app_receipt_not_sent:' || r.store_id || ':' || r.entry_id || ':' || r.drive_file_id || ':late')) al on true
 left join lateral (select public.invoice_app_receipt_entry(r.store_id, r.entry_id) e) x on true
 cross join lateral (select case when jsonb_typeof(to_jsonb(r)->'reconcile') = 'array' then to_jsonb(r)->'reconcile' else '[]'::jsonb end rc) k
 cross join lateral (select (select d->>'decision' from jsonb_array_elements(k.rc) with ordinality t(d, n) order by n desc limit 1) last,
   (r.why = 'other_store_upload' or al.made is not null or exists(select 1 from jsonb_array_elements(r.notices_due) n where n->>'kind' = 'app_receipt_not_sent')) told) y
 -- w: what this SQL holds, asks to stop or has checked when it is put in (only while the put is still 20261231110000's version)
 cross join lateral (select m.before and y.told and r.state in ('retry', 'queued') and coalesce(o.state, '') <> 'cancelled'
   and not exists(select 1 from jsonb_array_elements(k.rc) d where d->>'decision' <> 'hold') w) z
where r.state = 'held'
   or (r.state = 'queued' and y.last in ('stop', 'check', 'unknown'))
   or (r.state = 'retry' and y.told)
   or z.w
order by r.registered_at, r.store_id, r.entry_id;
