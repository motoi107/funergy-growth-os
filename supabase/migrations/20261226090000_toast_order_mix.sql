-- v1259（UI案112 の段階 2・Moto さん 12/6 19:31 HST「3 はい」）：注文ごとの行（人数・店内か持ち帰りか・ランチかディナーか・品と数）
--
-- 何のため：メニュー › 出数 › 注文の傾向で、「その料理を注文した人は来店客の何割か」を幅（下限〜上限）で出す。
--   今の取り込み（toast_item_sales・toast_sales）は日 × 商品の数と日の客数だけで、同じ人が 2 杯頼んだのかを分けられない。
--
-- 持つもの：店・営業日・注文の印（Toast の注文 ID を sha-256 にした先頭 32 文字＝元に戻せない）・開いた時刻・L/D・店内か持ち帰り・人数・
--   品（Toast の商品 ID）と数。お客さんの名前・電話・カード・注文の番号・会計の番号・席の番号・金額は持たない。
--   取り消した注文・会計・品、ギフトカード、来店区分（FT・RP・SR）の品は入れない（toast_sales の数え方と同じ）。
-- 書くのは hyper-worker（サーバーの鍵）だけ。公開の鍵では表を読めない。画面は下の 2 つの関数で、期間ごとに足した数だけを読む。
-- 日ごとの印 toast_order_mix_days：その日を取り込んだか（取り込んでいない日を「0」と区別する）。
--
-- 戻すとき：drop function menu_trend_people, menu_trend_seg; drop table toast_order_mix, toast_order_mix_days;
--   （hyper-worker は表が無いと「missing_table」を返すだけで、売上の保存は今までどおり）

create table if not exists public.toast_order_mix (
  restaurant_guid text not null,
  business_date   date not null,
  order_key       text not null,
  opened_at       timestamptz,
  meal            text not null default 'D' check (meal in ('L', 'D')),
  takeout         boolean not null default false,
  guests          numeric not null default 0 check (guests >= 0),
  items           jsonb not null default '[]'::jsonb check (jsonb_typeof(items) = 'array'),
  hw_version      text,
  synced_at       timestamptz not null default now(),
  primary key (restaurant_guid, business_date, order_key)
);
create table if not exists public.toast_order_mix_days (
  restaurant_guid text not null,
  business_date   date not null,
  orders          integer not null default 0,
  guests          numeric not null default 0,
  hw_version      text,
  synced_at       timestamptz not null default now(),
  primary key (restaurant_guid, business_date)
);

alter table public.toast_order_mix enable row level security;
alter table public.toast_order_mix_days enable row level security;
revoke all on public.toast_order_mix from anon, authenticated;
revoke all on public.toast_order_mix_days from anon, authenticated;
grant select, insert, update, delete on public.toast_order_mix to service_role;
grant select, insert, update, delete on public.toast_order_mix_days to service_role;

-- 期間の始まり（週＝月曜はじまり・月＝1 日）
create or replace function public.menu_trend_period(p_d date, p_unit text)
returns date language sql immutable set search_path = pg_catalog as $$
  select case when p_unit = 'm' then date_trunc('month', p_d)::date
              else (p_d - (extract(isodow from p_d)::int - 1))::date end
$$;

-- ① 期間 × L/D × 店内／持ち帰りごとの、注文の数・人数・取り込んだ日の数（item_guid が null の行）と、
--    指定した品ごとの数（item_guid の行）。画面の「来店客 100 人あたり」を店内だけ・ランチだけなどで出すのに使う。
create or replace function public.menu_trend_seg(p_guid text, p_from date, p_to date, p_unit text, p_items text[])
returns table (period date, meal text, takeout boolean, item_guid text, qty numeric, orders integer, guests numeric, guests_eff numeric, days integer)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if p_guid is null or p_from is null or p_to is null or p_to < p_from or p_to - p_from > 400 then return; end if;
  if p_unit is null or p_unit not in ('w', 'm') then return; end if;
  if p_items is not null and coalesce(array_length(p_items, 1), 0) > 400 then return; end if;
  return query
  with o as (
    select m.business_date, m.meal, m.takeout, m.guests, m.items
    from toast_order_mix m
    where m.restaurant_guid = p_guid and m.business_date between p_from and p_to
  ), dd as (
    select public.menu_trend_period(d.business_date, p_unit) as per, count(*)::int as n
    from toast_order_mix_days d
    where d.restaurant_guid = p_guid and d.business_date between p_from and p_to
    group by 1
  ), tot as (
    select public.menu_trend_period(o.business_date, p_unit) as per, o.meal, o.takeout,
           count(*)::int as n_orders, sum(o.guests) as g, sum(greatest(o.guests, 1)) as ge
    from o group by 1, 2, 3
  ), it as (
    select public.menu_trend_period(o.business_date, p_unit) as per, o.meal, o.takeout, e->>'g' as g, sum((e->>'q')::numeric) as q
    from o cross join lateral jsonb_array_elements(o.items) e
    where p_items is not null and (e->>'g') = any (p_items)
    group by 1, 2, 3, 4
  )
  select tot.per, tot.meal, tot.takeout, null::text, null::numeric, tot.n_orders, tot.g, tot.ge, coalesce(dd.n, 0) from tot left join dd on dd.per = tot.per
  union all
  select dd.per, null::text, null::boolean, null::text, null::numeric, 0, 0::numeric, 0::numeric, dd.n from dd where not exists (select 1 from tot where tot.per = dd.per)
  union all
  select it.per, it.meal, it.takeout, it.g, it.q, null::int, null::numeric, null::numeric, null::int from it
  order by 1, 2 nulls first, 3, 4 nulls first;
end $$;

-- ② 指定した品（1 つの料理・まとまり）を注文した人の幅：期間 × L/D × 店内／持ち帰りごとに
--    下限 with_orders＝その品が入った注文の数（同じ注文で何杯でも 1）
--    上限 upper_people＝注文ごとに「その品の数（切り上げ・最低 1）」と「人数（0 なら 1）」の小さいほうを足したもの
--    分母 guests_eff＝人数（0 の注文は 1 人）。席の番号は使わない（12/6 の答え 4「いいえ」）。
create or replace function public.menu_trend_people(p_guid text, p_from date, p_to date, p_unit text, p_items text[])
returns table (period date, meal text, takeout boolean, orders integer, guests numeric, guests_eff numeric, zero_guest_orders integer, with_orders integer, upper_people numeric, qty numeric)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if p_guid is null or p_from is null or p_to is null or p_to < p_from or p_to - p_from > 400 then return; end if;
  if p_unit is null or p_unit not in ('w', 'm') then return; end if;
  if p_items is null or coalesce(array_length(p_items, 1), 0) = 0 or array_length(p_items, 1) > 400 then return; end if;
  return query
  with o as (
    select public.menu_trend_period(m.business_date, p_unit) as per, m.meal, m.takeout, m.guests,
           coalesce((select sum((e->>'q')::numeric) from jsonb_array_elements(m.items) e where (e->>'g') = any (p_items)), 0) as qg
    from toast_order_mix m
    where m.restaurant_guid = p_guid and m.business_date between p_from and p_to
  )
  select o.per, o.meal, o.takeout, count(*)::int, sum(o.guests), sum(greatest(o.guests, 1)),
         count(*) filter (where o.guests <= 0)::int,
         count(*) filter (where o.qg > 0)::int,
         coalesce(sum(case when o.qg > 0 then least(greatest(ceil(o.qg), 1), greatest(o.guests, 1)) else 0 end), 0),
         coalesce(sum(o.qg), 0)
  from o group by 1, 2, 3
  order by 1, 2, 3;
end $$;

revoke all on function public.menu_trend_period(date, text) from public;
revoke all on function public.menu_trend_seg(text, date, date, text, text[]) from public;
revoke all on function public.menu_trend_people(text, date, date, text, text[]) from public;
grant execute on function public.menu_trend_period(date, text) to anon, authenticated, service_role;
grant execute on function public.menu_trend_seg(text, date, date, text, text[]) to anon, authenticated, service_role;
grant execute on function public.menu_trend_people(text, date, date, text, text[]) to anon, authenticated, service_role;
