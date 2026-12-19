-- 会計管理レポートの予定を外す（FTM に切り替えたとき、または戻すとき）。勤怠の予定は触らない。
select cron.unschedule('ops-bot-morning-finance');
