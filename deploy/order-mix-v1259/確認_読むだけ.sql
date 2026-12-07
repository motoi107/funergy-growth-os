-- v1259 注文ごとの取り込み：確かめる（読むだけ・何も変えない）

-- ===== 入れたあと（関数を入れる前） =====
-- 1 表が 2 つある・RLS が ON
select '1 tables + RLS' as chk,
       case when count(*) = 2 and bool_and(c.relrowsecurity) then 'ok' else 'NG' end as result
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname in ('toast_order_mix', 'toast_order_mix_days');

-- 2 公開の鍵（anon・authenticated）は表に何の権限も無い
select '2 no table grants for anon/authenticated' as chk,
       case when count(*) = 0 then 'ok' else 'NG: ' || string_agg(grantee || ' ' || privilege_type || ' ' || table_name, ', ') end as result
from information_schema.role_table_grants
where table_schema = 'public' and table_name in ('toast_order_mix', 'toast_order_mix_days') and grantee in ('anon', 'authenticated', 'PUBLIC');

-- 3 読む関数が 2 つ・security definer・stable・search_path を決めている
select '3 functions' as chk,
       case when count(*) = 2 and bool_and(p.prosecdef) and bool_and(p.provolatile = 's') and bool_and(array_to_string(p.proconfig, ',') like 'search_path=%') then 'ok' else 'NG' end as result
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname in ('menu_trend_seg', 'menu_trend_people');

-- 4 アプリ（anon）が関数を呼べる
select '4 anon can execute' as chk,
       case when has_function_privilege('anon', 'public.menu_trend_seg(text, date, date, text, text[])', 'execute')
             and has_function_privilege('anon', 'public.menu_trend_people(text, date, date, text, text[])', 'execute') then 'ok' else 'NG' end as result;

-- 5 おかしな引数は何も返さない（期間が逆・単位が違う）
select '5 bad args return nothing' as chk,
       case when (select count(*) from public.menu_trend_seg('x', '2026-12-01', '2026-11-01', 'w', array['a'])) = 0
             and (select count(*) from public.menu_trend_people('x', '2026-11-01', '2026-12-01', 'y', array['a'])) = 0 then 'ok' else 'NG' end as result;

-- ===== 取り込んだあと（hyper-worker v1259 を入れて、次の取り込みのあと） =====
-- 6 店 × 日の印（その日を取り込んだか）と行の数。休業日は orders 0 でよい
select d.restaurant_guid, d.business_date, d.orders, d.guests, d.hw_version, d.synced_at,
       (select count(*) from public.toast_order_mix m where m.restaurant_guid = d.restaurant_guid and m.business_date = d.business_date) as rows_
from public.toast_order_mix_days d
where d.business_date >= (now() at time zone 'Pacific/Honolulu')::date - 3
order by d.business_date desc, d.restaurant_guid;

-- 7 印と行の数が合う（合わない日は 0 行）
select '7 days match rows' as chk, count(*) as mismatched_days
from public.toast_order_mix_days d
where d.orders <> (select count(*) from public.toast_order_mix m where m.restaurant_guid = d.restaurant_guid and m.business_date = d.business_date);

-- 8 人数の合計と toast_sales の客数（同じ数え方なので、ほぼ同じになるはず。違う日を出す）
select d.restaurant_guid, d.business_date, d.guests as mix_guests, s.guest_count as sales_guests
from public.toast_order_mix_days d
join public.toast_sales s on s.restaurant_guid = d.restaurant_guid and s.business_date = d.business_date
where d.business_date >= (now() at time zone 'Pacific/Honolulu')::date - 7 and abs(d.guests - s.guest_count) > 0.5
order by d.business_date desc;
