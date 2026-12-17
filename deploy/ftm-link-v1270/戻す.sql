-- v1270 FTM連携管理を止める・戻す。
-- 1) 止める（照合と GM への知らせが止まる。表と記録は残る）
select cron.unschedule('ftm-link-tick') where exists (select 1 from cron.job where jobname = 'ftm-link-tick');
-- 2) 画面からの入り口も閉じる（アプリ 1270 の「FTM連携管理」は「サーバーの準備がまだです」と出す。前の流れは「入社履歴」タブにある）
revoke execute on function public.ftm_link_view(), public.ftm_link_history(text, text), public.ftm_link_sync_now(boolean),
  public.ftm_link_resolve(text, text, text), public.ftm_link_settings_save(boolean, boolean, integer) from authenticated;
-- 3) （任意・記録ごと消すとき）作った社員は従業員マスターに残る（消さない）。FTM の紐付けは FTM 側に残る。
-- drop function public.ftm_link_view(), public.ftm_link_history(text, text), public.ftm_link_sync_now(boolean), public.ftm_link_resolve(text, text, text), public.ftm_link_settings_save(boolean, boolean, integer);
-- drop schema ftm_link cascade;
