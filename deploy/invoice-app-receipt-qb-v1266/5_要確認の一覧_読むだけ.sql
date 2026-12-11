-- アプリのレシート → QuickBooks：人が見る一覧（読むだけ）。経理が QuickBooks と照らし合わせるためのもの（結果は本番の SQL エディタの中だけで見る）。
-- 出るもの：① 訂正（送った／送る待ち／送れていない／送ったか分からない を分ける。「送った」のときだけ前の写真の取り消しが要る）・
-- ② 自動では送らないもの（理由つき）・③ 止めている／何度も読めていないもの。
-- 店・登録（ハワイ時間）・番号・業者・金額・社員はアプリの今の記録から。送り始める前・2027-01-01 以降・取り込みに無い店・取り込み済み・同じ写真は出さない（決まりどおり）。
select case when r.state = 'queued' then case o.state when 'sent' then '① 訂正を送った（前の写真の取り消しが要る）' when 'unknown' then '① 訂正：送ったか分からない（QuickBooks の台帳で確かめる）'
    when 'error' then '① 訂正：まだ送れていない（もう一度送る）' when 'cancelled' then '① 訂正：送らずに外した' else '① 訂正：送る待ち' end
   when r.state = 'skipped' then '② 送らない' else '③ 止めている・読めていない' end as "区分",
  o.state as "送る状態", to_char(o.sent_at at time zone 'Pacific/Honolulu', 'MM/DD HH24:MI') as "送った時刻",
  r.store_id as "店", to_char(r.registered_at at time zone 'Pacific/Honolulu', 'MM/DD HH24:MI') as "登録", r.entry_id as "番号",
  e->>'vendor' as "業者", e->>'total' as "金額", e->>'empName' as "社員", r.why as "理由", r.tries as "試した回数",
  to_char(r.next_at at time zone 'Pacific/Honolulu', 'MM/DD HH24:MI') as "次に確かめる",
  coalesce(f.current_name, r.drive_file_id) as "写真（Drive）",
  (select string_agg(pf.current_name || '（' || ob.state || coalesce(' ' || to_char(ob.sent_at at time zone 'Pacific/Honolulu', 'MM/DD HH24:MI'), '') || '）', '・' order by ob.created_at)
     from public.invoice_app_receipts p join public.invoice_qb_outbox ob on ob.id = p.outbox_id join public.invoice_files pf on pf.id = p.file_id
     where p.store_id = r.store_id and p.entry_id = r.entry_id and p.drive_file_id <> r.drive_file_id and ob.state in ('sent', 'unknown')) as "前に送った写真"
from public.invoice_app_receipts r
 left join public.invoice_files f on f.id = r.file_id
 left join public.invoice_qb_outbox o on o.id = r.outbox_id
 left join lateral (select public.invoice_app_receipt_entry(r.store_id, r.entry_id) e) x on true
where (r.state = 'queued' and r.why = 'correction' and r.updated_at > now() - interval '31 days')
   or (r.state = 'skipped' and r.why not in ('outside_window', 'store_unknown', 'known_file', 'same_content', 'not_receipt'))
   or (r.state = 'retry' and (r.why = 'other_store_upload' or r.tries >= 6))
order by 1, r.registered_at;
