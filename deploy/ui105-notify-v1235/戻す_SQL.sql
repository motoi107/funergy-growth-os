-- v1235 を戻す（中間レビューの返信の知らせ を外す）。返信の保存はそのまま。もう作った知らせは消さない（ベルに残り、押すと中間レビューを開く）。
drop trigger if exists mr_replies_notify on public.mr_replies;
drop function if exists public.mr_notify_reply();
drop function if exists public.mr_notify_label(text);
