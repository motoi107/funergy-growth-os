-- 読むだけ（2026-12-03 の変更の効き目）。入れる前と、入れて半日〜1 日たってから同じものを流して比べる。何も書き換えない・リセットもしない。
-- pg_stat_statements は前回のリセット（下の 1 行目の reset_at）からの合計。入れる前の値は docs/FIN_SYNC_TIMEOUT_JA.md の「本番の前の値」。
-- 中身・キーの名前は出ません（文の種類ごとの回数と時間だけ）。
with s as (
  select r.rolname as role, s.calls, s.total_exec_time, s.mean_exec_time, s.max_exec_time,
         case
           when s.query ilike '%app_state_index%' then 'index（同期の一覧）'
           when s.query ilike '%financial_web_commit%' then 'financial_web_commit（財務の保存）'
           when s.query ilike '%financial_web_receipt%' then 'financial_web_receipt（保存の確かめ）'
           when s.query ilike '%list_changes%' or (r.rolname = 'supabase_admin' and s.query ilike '%wal->>%') then 'realtime（変更の配信）'
           when s.query ilike 'WITH pgrst_source AS (INSERT INTO "public"."app_state"%' or s.query ilike 'WITH pgrst_source AS (UPDATE "public"."app_state"%' then 'app_state の書き込み（アプリ・関数）'
           when s.query ilike 'WITH pgrst_source AS ( SELECT "public"."app_state"."key", "public"."app_state"."value"%' and s.query ilike '%NOT "public"."app_state"."key" LIKE%' then 'app_state の全部の取り込み（key・value・NOT LIKE）'
           when s.query ilike 'WITH pgrst_source AS ( SELECT "public"."app_state".%' then 'app_state の読み込み（ほか）'
         end as kind
    from pg_stat_statements s join pg_roles r on r.oid = s.userid
)
select (select to_char(stats_reset at time zone 'Pacific/Honolulu', 'YYYY-MM-DD HH24:MI') from pg_stat_statements_info) as reset_at_hst,
       kind, role, sum(calls)::bigint as calls,
       round((sum(total_exec_time) / nullif(sum(calls), 0))::numeric, 1) as mean_ms,
       round(max(max_exec_time)::numeric) as max_ms,
       round((sum(total_exec_time) / 1000)::numeric, 1) as total_s
  from s where kind is not null
 group by kind, role
 order by total_s desc;
