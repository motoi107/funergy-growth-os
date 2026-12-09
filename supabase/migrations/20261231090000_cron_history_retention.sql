-- DB の負荷を減らす 1（Claude 2026-12-09・Moto さんの依頼「Supabase が Unhealthy になる原因」）：pg_cron の実行記録
-- （cron.job_run_details）を 7 日分だけ残す。
-- 2026-06-11 から一度も消しておらず、12/9 の本番で約 18 万行・135 MB（DB 1.1 GB のうち）。調べたときの読み取りでは、この表を
-- ほぼすべてディスクから読んでいた（メモリに載らない）。定期実行の結果を見るのは直近だけなので、古い記録は要らない。
--
-- 15 分ごと（毎時 3・18・33・48 分。5 分ごとの Invoice の取り込みや 15 分ごとの通知と重ならない時刻）に、終わってから 7 日より前の
-- 記録を古い順に 5,000 行ずつ消す。一度に全部を消すとディスクの読み書きがまとまって出るため、少しずつにしている
-- （最初の 9 時間ほどで追いつき、そのあとは 1 回 20 行ほど）。
-- 定期実行の予定そのもの（cron.job）・アプリの記録・業務のデータには触れない。走っている途中の記録（end_time が空）も消さない。
-- 2 回流しても同じ（同じ名前の予定を置き換える）。
-- 戻す：select cron.unschedule('cron-history-retention');（消した記録は戻らない。消えるのは実行の記録だけ）
do $$ begin
 if not exists(select 1 from pg_extension where extname = 'pg_cron') then raise exception 'pg_cron is not installed'; end if;
end $$;

select cron.schedule('cron-history-retention', '3,18,33,48 * * * *', $job$
 delete from cron.job_run_details where runid in (
  select runid from cron.job_run_details where end_time < now() - interval '7 days' order by runid limit 5000)
$job$);
