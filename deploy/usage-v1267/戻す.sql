-- v1267 使われ方の記録を戻す：夜中の集計を止めて、表・関数を全部消す（明細・集計とも消える。元に戻せない）。
-- 関数 usage-beat は残っていても 503（usage_missing）を返すだけ。アプリ 1267 はそれを見て 6 時間送らない。
do $$
begin
 if to_regclass('cron.job') is not null then
  perform cron.unschedule(j.jobid) from cron.job j where j.jobname = 'usage-nightly';
 end if;
end $$;
drop function if exists public.usage_beat(jsonb);
drop function if exists public.usage_on();
drop schema if exists usage_private cascade;
select to_regnamespace('usage_private') is null as schema_gone, to_regprocedure('public.usage_beat(jsonb)') is null as function_gone;
