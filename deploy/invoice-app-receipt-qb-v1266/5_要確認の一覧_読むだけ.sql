-- アプリのレシート → QuickBooks：人が見る一覧（読むだけ）。経理が QuickBooks と照らし合わせるためのもの（結果は本番の SQL エディタの中だけで見る）。
-- 出るもの：① 訂正（写真を差し替えたレシートの訂正の写真ごと。版・その写真を送り始めたときの金額・残す写真・それより前に送った写真）・
-- ② 自動では送らないもの（理由つき）・③ 照合待ち（手で送ったかを確かめるまで自動では送らない・20270106090000 から。送信中・結果不明で止める合図を
-- 付けたもの、止めたもの、知らせのあとに自動で送って二重かを確かめるものも：Codex 2026-12-20 #292）・
-- ④ 止めている／何度も読めていないもの。
-- ① の「残す写真」は、そのレシートで QuickBooks に届いたいちばん新しい版（知らせのメールと同じ決まり：invoice_app_receipt_chain）。
-- 「残す（前の写真の取り消しが要る）」の行の「前に送った写真」を QuickBooks で取り消す。古い版の行は、それ自体を取り消す（残すのは新しい版）。
-- 店・登録（ハワイ時間）・番号・社員・業者・金額は ① ではその写真を送り始めたときのアプリの記録、②③ ではアプリの今の記録。
-- 送り始める前・2027-01-01 以降・取り込みに無い店・取り込み済み・同じ写真は出さない（決まりどおり）。
-- 店：店舗の指定なしで保存されたレシートは、按分の店を最後の店まで「（店舗の指定なし）」つきで出す（Codex 2026-12-19 #292 P2：前は空）。
select case when wq.open then '③ 照合待ち（' || case o.state when 'sending' then '送信中・止める合図' when 'unknown' then '結果不明・止める合図'
     when 'sent' then '自動で送った・二重かを確かめる' when 'cancelled' then '止めた・送っていない' else coalesce(o.state, '') end || '）'
   when r.state = 'queued' then case
     when v->>'role' = 'old' then '① 訂正の古い版（QuickBooks では取り消す・残すのは版 ' || (c->>'keep') || '）'
     when o.state = 'sent' then '① 訂正を送った（前の写真の取り消しが要る）'
     when o.state = 'unknown' then '① 訂正：送ったか分からない（QuickBooks の台帳で確かめる）'
     when o.state = 'error' then '① 訂正：まだ送れていない（もう一度送る）' when o.state = 'cancelled' then '① 訂正：送らずに外した' else '① 訂正：送る待ち' end
   when r.state = 'skipped' then '② 送らない' when r.state = 'held' then '③ 照合待ち（自動では送らない）' else '④ 止めている・読めていない' end as "区分",
  r.gen as "版", o.state as "送る状態", to_char(o.sent_at at time zone 'Pacific/Honolulu', 'MM/DD HH24:MI') as "送った時刻",
  case when r.store_id = '' then coalesce(r.note->>'store_label', '（店舗の指定なし）') else coalesce(i.label, r.store_id) end as "店", to_char(r.registered_at at time zone 'Pacific/Honolulu', 'MM/DD HH24:MI') as "登録", r.entry_id as "番号",
  case when r.state = 'queued' then r.note->>'vendor' else e->>'vendor' end as "業者",
  case when r.state = 'queued' then r.note->>'total' else e->>'total' end as "金額",
  case when r.state = 'queued' then r.note->>'emp' else e->>'empName' end as "社員", r.why as "理由", r.tries as "試した回数",
  to_char(r.next_at at time zone 'Pacific/Honolulu', 'MM/DD HH24:MI') as "次に確かめる",
  coalesce(f.current_name, r.drive_file_id) as "写真（Drive）",
  (select k->>'name' || '（版 ' || (k->>'gen') || coalesce('・$' || (k->>'total'), '') || '）' from jsonb_array_elements(c->'versions') k where k->>'role' = 'keep') as "残す写真",
  -- この写真より前の版で、QuickBooks に届いた（か分からない）もの。新しい版から
  (select string_agg(x->>'name' || '（版 ' || (x->>'gen') || '・' || (x->>'state') || coalesce(' ' || to_char((x->>'sent_at')::timestamptz at time zone 'Pacific/Honolulu', 'MM/DD HH24:MI'), '') || '）',
      '・' order by (x->>'gen')::int desc)
     from jsonb_array_elements(c->'versions') x where (x->>'gen')::int < r.gen and x->>'state' in ('sent', 'unknown')) as "前に送った写真",
  r.notice_error as "知らせを作れていない理由"
from public.invoice_app_receipts r
 left join public.invoice_files f on f.id = r.file_id
 left join public.invoice_stores i on i.store_id = r.store_id
 left join public.invoice_qb_outbox o on o.id = r.outbox_id
 left join lateral (select public.invoice_app_receipt_entry(r.store_id, r.entry_id) e) x on true
 left join lateral (select case when r.state = 'queued' then public.invoice_app_receipt_chain(r.store_id, r.entry_id) end c) ch on true
 left join lateral (select y v from jsonb_array_elements(coalesce(ch.c->'versions', '[]'::jsonb)) y where y->>'drive_file_id' = r.drive_file_id) me on true
 -- (20270106090000) the last thing recorded on the row for a person: a queued one waits for a person when its send was asked to stop (stop), it
 -- went after accounting was told to send it by hand (check), or it is not known yet (unknown). Before that file the column is not there.
 left join lateral (select (select d->>'decision' from jsonb_array_elements(case when jsonb_typeof(to_jsonb(r)->'reconcile') = 'array' then to_jsonb(r)->'reconcile'
   else '[]'::jsonb end) with ordinality t(d, n) order by n desc limit 1) last) rc on true
 left join lateral (select r.state = 'queued' and coalesce(rc.last, '') in ('stop', 'check', 'unknown') open) wq on true
where (r.state = 'queued' and r.why = 'correction' and r.updated_at > now() - interval '31 days')
   or (r.state = 'skipped' and r.why not in ('outside_window', 'store_unknown', 'known_file', 'same_content', 'not_receipt'))
   or r.state = 'held' or wq.open
   or (r.state = 'retry' and (r.why = 'other_store_upload' or r.tries >= 6))
   or r.notices_due <> '[]'::jsonb
-- ① ② ③ ④ の順。① は同じレシートの写真を新しい版から
order by case when r.state = 'held' or wq.open then 3 when r.state = 'queued' then 1 when r.state = 'skipped' then 2 else 4 end, r.registered_at, r.store_id, r.entry_id, r.gen desc nulls last;
