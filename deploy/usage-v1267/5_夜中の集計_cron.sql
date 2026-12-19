-- v1267 使われ方の記録：夜中の集計（毎日 3:07 HST＝13:07 UTC）。明細のある日の日ごとの集計を作り直し、
-- 翌週の日曜が終わった週（＝月曜の回）を週ごとに集計して、その週の明細と乱数を消す。13 か月より古い集計も消す。
select cron.unschedule(jobid) from cron.job where jobname = 'usage-nightly';
select cron.schedule('usage-nightly', '7 13 * * *', $cron$ select usage_private.nightly(); $cron$);

-- 確認（期待：1 行・active true）
select jobname, schedule, active from cron.job where jobname = 'usage-nightly';
