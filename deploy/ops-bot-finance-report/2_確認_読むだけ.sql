-- 読むだけ。鍵や command の中身は出さない。
-- 1 予定があるか・時刻・有効か
select jobname, schedule, active from cron.job where jobname in ('ops-bot-morning-summary','ops-bot-morning-finance') order by jobname;
-- 2 今日の取得がそろっているか（そろっていなければ会計管理レポートは呼ばれない）
select v->>'day' as day, v->>'expected' as expected, v->>'ok' as ok, v->>'failed' as failed, v->>'finance_ok' as finance_ok, v->'counts' as counts
from (select public.bot_morning_snapshot(now()) as v) s;
-- 3 送った記録（翌朝 08:15 HST 以降に見る）
select created_at at time zone 'Pacific/Honolulu' as hst, event_key
from public.bot_events where kind = 'morning_summary' and event_key like 'morning-report:finance:%'
order by created_at desc limit 5;
-- 4 予定の実行（失敗が無いか）
select d.start_time at time zone 'Pacific/Honolulu' as hst, d.status, left(d.return_message, 60) as msg
from cron.job_run_details d join cron.job j on j.jobid = d.jobid
where j.jobname = 'ops-bot-morning-finance' order by d.start_time desc limit 6;
