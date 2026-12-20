-- FTM の棚卸し（F04-K）：入れたあとの確認（読むだけ・何も書かない）。true／false と数だけ（名前・数量・金額は出さない）。
with
 t as (select count(*) n from information_schema.tables where table_schema = 'ftm_stocktake'
        and table_name in ('settings','store_cfg','mappings','mapping_log','sessions','counts','cells','events','log')),
 rls as (select bool_and(c.relrowsecurity) ok from pg_class c join pg_namespace s on s.oid = c.relnamespace where s.nspname = 'ftm_stocktake' and c.relkind = 'r'),
 open_tables as (select count(*) n from information_schema.role_table_grants where table_schema = 'ftm_stocktake' and grantee in ('anon','authenticated','PUBLIC')),
 fns as (select p.oid from pg_proc p join pg_namespace s on s.oid = p.pronamespace
          where s.nspname = 'ftm_stocktake' or (s.nspname = 'public' and p.proname in ('ftm_stocktake_rpc','ftm_stocktake_key'))),
 open_fns as (select count(*) n from fns where has_function_privilege('anon', oid, 'execute') or has_function_privilege('authenticated', oid, 'execute')),
 svc as (select bool_and(has_function_privilege('service_role', oid, 'execute')) ok from fns),
 st as (select enabled, finalize_on, stores from ftm_stocktake.settings where id = 1),
 key as (select count(*) n from public.invoice_settings where key = 'ftm' and value->>'sha256' ~ '^[0-9a-f]{64}$'),
 wr as (select count(*) n from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname = 'wr_actor')
select '1 tables 9' item, ((select n from t) = 9)::text ok
union all select '2 RLS on every table', coalesce((select ok from rls), false)::text
union all select '3 tables closed to anon/authenticated', ((select n from open_tables) = 0)::text
union all select '4 functions (50)', ((select count(*) from fns) = 50)::text
union all select '5 functions closed to anon/authenticated', ((select n from open_fns) = 0)::text
union all select '6 service_role can call them', coalesce((select ok from svc), false)::text
union all select '7 switches (enabled / finalize_on)', (select enabled::text || ' / ' || finalize_on::text from st)
union all select '8 stores = F04-K only', (select (stores = array['F04-K'])::text from st)
union all select '9 the FTM key (the same as expenses) is there', ((select n from key) = 1)::text
union all select '10 wr_actor is there (who may count / confirm)', ((select n from wr) = 1)::text
union all select '11 sessions / events (counts)', (select count(*) from ftm_stocktake.sessions)::text || ' / ' || (select count(*) from ftm_stocktake.events)::text;
