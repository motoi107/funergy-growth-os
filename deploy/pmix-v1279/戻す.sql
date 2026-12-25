-- 予定を戻す：select cron.unschedule('toast-sync-F06'); 過去分を入れている途中なら select cron.unschedule('toast-pmix-backfill');
-- 関数 hyper-worker は前の版（v95・sha256 617ef74d…6c9fa5）で Deploy し直す。表と関数は残しても何も起きない。消すときだけ下を流す。
drop function if exists public.menu_pmix(text, date, date);
drop table if exists public.toast_pmix_days;
