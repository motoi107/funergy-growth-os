-- FTM の棚卸しを消す（一度も使っていないときだけ）。セッション・紐づけ・置き場・記録が 1 つでもあれば STOP（消さずに 9_止める.sql）。
-- 下書き・確定・原価の行（app_state）はこの SQL では触らない。
do $$ begin
 if exists (select 1 from ftm_stocktake.sessions) or exists (select 1 from ftm_stocktake.events) or exists (select 1 from ftm_stocktake.mappings)
    or exists (select 1 from ftm_stocktake.store_cfg) or exists (select 1 from ftm_stocktake.log) then
  raise exception 'STOP: 棚卸しの連携は使われています（セッション・紐づけ・置き場・記録がある）。消さずに 9_止める.sql で止めてください';
 end if;
end $$;
drop function if exists public.ftm_stocktake_rpc(jsonb);
drop function if exists public.ftm_stocktake_key(jsonb);
drop schema if exists ftm_stocktake cascade;
