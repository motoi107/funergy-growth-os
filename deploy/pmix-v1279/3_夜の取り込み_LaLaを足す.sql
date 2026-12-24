-- LaLa（F06）が夜の取り込みに入っていなかった（店が開いたときに予定を足していない）。F05 の予定をそのまま写し、店の ID だけを替える（鍵はここに書かない・表示しない）。
-- 閉店した 2 店（F03・F03-G）の予定は、毎晩呼ばれて何もしていないので外す。
do $$ declare c text; g5 text; g6 text; begin
 select restaurant_guid into g5 from public.store_config where store_id='F05'; select restaurant_guid into g6 from public.store_config where store_id='F06' and active;
 select command into c from cron.job where jobname='toast-sync-F05';
 if c is null or g5 is null or g6 is null or position(g5 in c) = 0 then raise exception '想定と違う（F05 の予定か店の設定）。何も変えずに止めた'; end if;
 perform cron.schedule('toast-sync-F06', '40 15 * * *', replace(c, g5, g6));
 if exists(select 1 from cron.job where jobname='toast-sync-F03') and not coalesce((select active from public.store_config where store_id='F03'), false) then perform cron.unschedule('toast-sync-F03'); end if;
 if exists(select 1 from cron.job where jobname='toast-sync-F03-G') and not coalesce((select active from public.store_config where store_id='F03-G'), false) then perform cron.unschedule('toast-sync-F03-G'); end if;
end $$;
select jobname, schedule, active from cron.job where jobname like 'toast-sync%' order by jobname;
