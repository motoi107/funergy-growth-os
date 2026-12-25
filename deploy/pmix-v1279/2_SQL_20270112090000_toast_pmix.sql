-- 出数分析（全商品・モディファイヤー）（Moto さん 2026-12-24）: Toast の 1 日の売れた商品とモディファイヤーを、売れたときの名前・単価のまま持つ。
-- 1 店 1 日 1 行（hyper-worker が夜の取り込みで前の 31 日を書き直す）。お客さんの名前・注文の番号・自由入力の文字は入らない（toast/pmix.mjs）。
-- 前からの表（toast_item_sales・toast_menu_items・toast_item_modifier_sales・toast_order_mix）は変えない。2 回流しても同じ。
create table if not exists public.toast_pmix_days(
 restaurant_guid text not null check (restaurant_guid = lower(restaurant_guid)),
 business_date date not null,
 items jsonb not null default '[]'::jsonb check (jsonb_typeof(items) = 'array'),
 mods jsonb not null default '[]'::jsonb check (jsonb_typeof(mods) = 'array'),
 totals jsonb not null default '{}'::jsonb check (jsonb_typeof(totals) = 'object'),
 hw_version text,
 synced_at timestamptz not null default now(),
 primary key (restaurant_guid, business_date));
alter table public.toast_pmix_days enable row level security;
revoke all on public.toast_pmix_days from public, anon, authenticated;
grant select, insert, update, delete on public.toast_pmix_days to service_role;

-- 店 × 期間：商品（種類・商品 ID・名前・単価ごと）とモディファイヤー（どの商品に・どの段で）に足す。照合のための合計と、売上があるのに取り込めていない日も返す。
-- 額はセント。a=値引きの後の売上（追加料金を含む）・d=値引き・x=うち追加料金（値引きの前）・r=返金・vq=取消の数。mods.a は「うち追加料金」で、売上に足さない。
create or replace function public.menu_pmix(p_guid text, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
declare g text := lower(p_guid); v jsonb;
begin
 if g is null or p_from is null or p_to is null or p_to < p_from or p_to - p_from > 400 then raise exception 'bad_range'; end if;
 with d as (select * from public.toast_pmix_days t where t.restaurant_guid=g and t.business_date between p_from and p_to),
 it as (select d.business_date bd, x.* from d cross join lateral jsonb_to_recordset(d.items) x(k text, g text, gr text, n text, u bigint, q numeric, a bigint, d bigint, x bigint, r bigint, vq numeric)),
 md as (select d.business_date bd, x.* from d cross join lateral jsonb_to_recordset(d.mods) x(p text, pn text, path text, k text, g text, n text, u bigint, og text, q numeric, a bigint)),
 mi as (select distinct on (m.guid) m.guid, m.category, m.name, m.active from public.toast_menu_items m where lower(m.restaurant_guid)=g order by m.guid, m.synced_at desc),
 -- a product that is not on the menu list any more (or not yet): the category of the others sold from the same Toast group
 gc as (select distinct on (x.gr) x.gr, mi.category from it x join mi on mi.guid=x.g where x.gr is not null and coalesce(mi.category, '') <> '' order by x.gr, x.bd desc),
 sale as (select s.business_date bd, max(s.net_sales) net from public.toast_sales s where lower(s.restaurant_guid)=g and s.business_date between p_from and p_to group by 1)
 select jsonb_build_object(
  'items', (select coalesce(jsonb_agg(to_jsonb(z) order by z.q desc, z.n), '[]') from (
     select x.k, x.g, x.n, x.u, sum(x.q) q, sum(x.a) a, sum(x.d) d, sum(x.x) x, sum(x.r) r, sum(x.vq) vq, min(x.bd) d1, max(x.bd) d2,
      coalesce(max(mi.category), max(gc.category)) c, max(mi.name) now_name, bool_or(mi.guid is not null and mi.active is not false) on_menu
     from it x left join mi on mi.guid=x.g left join gc on gc.gr=x.gr group by x.k, x.g, x.n, x.u) z),
  'mods', (select coalesce(jsonb_agg(to_jsonb(z) order by z.q desc, z.n), '[]') from (
     select m.p, m.pn, m.path, m.k, m.g, m.n, m.u, sum(m.q) q, sum(m.a) a from md m group by 1, 2, 3, 4, 5, 6, 7) z),
  'totals', (select jsonb_object_agg(k, s) from (select e.key k, sum(e.value::numeric) s from d cross join lateral jsonb_each_text(d.totals) e group by e.key) t),
  'days', (select coalesce(jsonb_agg(d.business_date order by d.business_date), '[]') from d),
  'synced_at', (select max(d.synced_at) from d),
  -- what toast_sales has for the same days (net, dollars) and the days with sales that have no items yet
  'sales_net', (select coalesce(sum(s.net), 0) from sale s join d on d.business_date=s.bd),
  'diff_days', (select coalesce(jsonb_agg(jsonb_build_object('d', s.bd, 'sales', s.net, 'items', round((((d.totals->>'check_net')::numeric - (d.totals->>'gift')::numeric) / 100), 2)) order by s.bd), '[]')
     from sale s join d on d.business_date=s.bd where abs(s.net - (((d.totals->>'check_net')::numeric - (d.totals->>'gift')::numeric) / 100)) >= 0.01),
  'missing', (select coalesce(jsonb_agg(s.bd order by s.bd), '[]') from sale s where s.net > 0 and not exists(select 1 from d where d.business_date=s.bd)))
 into v;
 return v;
end $$;
revoke all on function public.menu_pmix(text, date, date) from public;
grant execute on function public.menu_pmix(text, date, date) to anon, authenticated, service_role;
