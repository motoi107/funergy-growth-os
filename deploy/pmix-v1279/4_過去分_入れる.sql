-- 過去分（2026-06-25〜）を Toast の元の注文から入れる。2 分ごとに、まだ入っていない店の新しい 7 日から 2 店ずつ頼む（出数だけ・売上と勤怠は触らない）。
-- 全部入ると何も頼まなくなる。終わったら最後の 1 文で予定を外す。何度頼んでも同じ（1 日ずつ書き直す）。
select cron.schedule('toast-pmix-backfill', '*/2 * * * *', format($job$
with t as (select (now() at time zone 'Pacific/Honolulu')::date today),
m as (select c.restaurant_guid rg, max(s.business_date) d from public.store_config c join public.toast_sales s on lower(s.restaurant_guid)=lower(c.restaurant_guid), t
  where c.active and s.net_sales > 0 and s.business_date between date '2026-06-25' and t.today - 1
   and not exists(select 1 from public.toast_pmix_days p where p.restaurant_guid=lower(c.restaurant_guid) and p.business_date=s.business_date) group by 1 order by 2 desc limit 2)
select net.http_post(url := %L, headers := %s, body := jsonb_build_object('mode','cronSync','only','items','days',7,'offsetDays', t.today - 1 - m.d, 'restaurantGuid', m.rg), timeout_milliseconds := 150000) from m, t
$job$, (select substring(command from 'url := ''([^'']+)''') from cron.job where jobname='toast-sync-F05'), (select substring(command from 'headers := (jsonb_build_object\([^)]*\))') from cron.job where jobname='toast-sync-F05')));
-- 進み具合：select restaurant_guid, count(*), min(business_date), max(business_date) from public.toast_pmix_days group by 1;
-- 終わったら：select cron.unschedule('toast-pmix-backfill');
