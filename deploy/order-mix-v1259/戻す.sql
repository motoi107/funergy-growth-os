-- v1259 注文ごとの取り込みを戻す（消えるのは注文ごとの行と日の印だけ。売上・客数・出数・料理のまとめ方は残る）
-- hyper-worker v1259 は表が無いと orderMix:{ saved:false, error:'missing_table' } を返すだけで、売上の保存は今までどおり。
begin;
drop function if exists public.menu_trend_people(text, date, date, text, text[]);
drop function if exists public.menu_trend_seg(text, date, date, text, text[]);
drop function if exists public.menu_trend_period(date, text);
drop table if exists public.toast_order_mix;
drop table if exists public.toast_order_mix_days;
commit;
