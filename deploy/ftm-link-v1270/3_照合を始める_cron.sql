-- v1270 FTM連携管理：5 分ごとに FTM へ聞く（同じ名前の予定は置き換え）。止めるときは 戻す.sql の 1 行目。
select cron.schedule('ftm-link-tick', '*/5 * * * *', 'select ftm_link.tick()');
