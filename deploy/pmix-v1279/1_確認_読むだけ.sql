-- 出数分析（全商品・モディファイヤー）v1279：入れる前と入れたあとの確かめ。読むだけ。数はチャットだけで報告（リポジトリに書かない）。
with s as (select distinct on (lower(restaurant_guid)) lower(restaurant_guid) g, store_id, active from public.store_config order by lower(restaurant_guid)),
d as (select lower(restaurant_guid) g, business_date bd, max(net_sales) net from public.toast_sales where business_date >= date '2026-06-25' group by 1, 2),
i as (select lower(restaurant_guid) g, business_date bd, sum(qty) q from public.toast_item_sales where business_date is not null group by 1, 2),
m as (select distinct lower(restaurant_guid) g, guid from public.toast_menu_items)
select '1 表と関数' k, null::text store, (to_regclass('public.toast_pmix_days') is not null and to_regprocedure('public.menu_pmix(text,date,date)') is not null)::text v
union all select '2 売上があるのに出数が無い日', s.store_id, count(*)::text from d join s using(g) left join i using(g, bd) where d.net > 0 and i.q is null group by s.store_id
union all select '3 名前の分からない商品（数・個数）', s.store_id, count(distinct x.item_guid)::text || '・' || round(sum(x.qty))::text
  from public.toast_item_sales x join s on s.g=lower(x.restaurant_guid) where x.business_date is not null and not exists(select 1 from m where m.g=lower(x.restaurant_guid) and m.guid=x.item_guid) group by s.store_id
union all select '4 商品の一覧を最後に読んだ日', s.store_id, max(x.synced_at)::date::text from public.toast_menu_items x join s on s.g=lower(x.restaurant_guid) group by s.store_id
union all select '5 夜の取り込みの予定', jobname, schedule || case when active then '' else '（止めてある）' end from cron.job where jobname like 'toast-sync%'
order by 1, 2;
