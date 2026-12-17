-- v1270 FTM連携管理：入れたあとの確認（読むだけ・何も書かない）。名前・社員 ID は出さない（数だけ）。
with
 t as (select count(*) n from information_schema.tables where table_schema = 'ftm_link' and table_name in ('settings','accounts','log','http','runs','reqs','alerts')),
 f as (select count(*) n from pg_proc p join pg_namespace s on s.oid = p.pronamespace
        where (s.nspname = 'ftm_link' and p.proname in ('norm','ts','id_ok','emp_status','issue','apply_sync','due_returns','tick','roster_at','requests_at','people','requests','alerts_tick','notify','actor'))
           or (s.nspname = 'public' and p.proname in ('ftm_link_view','ftm_link_history','ftm_link_sync_now','ftm_link_resolve','ftm_link_settings_save'))),
 rls as (select bool_and(c.relrowsecurity) ok from pg_class c join pg_namespace s on s.oid = c.relnamespace where s.nspname = 'ftm_link' and c.relkind = 'r'),
 open_tables as (select count(*) n from information_schema.role_table_grants where table_schema = 'ftm_link' and grantee in ('anon','authenticated','PUBLIC')),
 open_inner as (select count(*) n from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'ftm_link'
                 and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))),
 anon_rpc as (select count(*) n from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname like 'ftm\_link\_%' and has_function_privilege('anon', p.oid, 'execute')),
 auth_rpc as (select count(*) n from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname like 'ftm\_link\_%' and has_function_privilege('authenticated', p.oid, 'execute')),
 st as (select enabled, auto_create, notify, invite_days, url from ftm_link.settings),
 key as (select count(*) n from vault.decrypted_secrets where name = 'ftm_master_sync_v1'),
 cr as (select count(*) n from cron.job where jobname = 'ftm-link-tick' and schedule = '*/5 * * * *' and command like '%ftm_link.tick()%')
select '1 tables 7' item, ((select n from t) = 7)::text ok
union all select '2 functions 20', ((select n from f) = 20)::text
union all select '3 RLS on every table', coalesce((select ok from rls), false)::text
union all select '4 tables closed to anon/authenticated', ((select n from open_tables) = 0)::text
union all select '5 inner functions closed', ((select n from open_inner) = 0)::text
union all select '6 RPC closed to anon', ((select n from anon_rpc) = 0)::text
union all select '7 RPC open to authenticated (5)', ((select n from auth_rpc) = 5)::text
union all select '8 settings (enabled, auto, notify, 7 days)', (select (enabled and auto_create and notify and invite_days = 7)::text from st)
union all select '9 key for the FTM call (master sync)', ((select n from key) = 1)::text
union all select '10 cron every 5 minutes', ((select n from cr) = 1)::text
union all select '11 accounts / runs / alerts (counts)', (select count(*) from ftm_link.accounts)::text || ' / ' || (select count(*) from ftm_link.runs)::text || ' / ' || (select count(*) from ftm_link.alerts where resolved_at is null)::text
union all select '12 last run', coalesce((select to_char(at at time zone 'Pacific/Honolulu', 'MM-DD HH24:MI') || ' HST ' || case when ok then 'ok' else coalesce(error, 'failed') end from ftm_link.runs order by id desc limit 1), 'none');
