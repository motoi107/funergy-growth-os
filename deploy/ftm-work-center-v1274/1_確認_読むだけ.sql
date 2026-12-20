-- v1274 の確認（読むだけ・何も書かない）。入れる前（手順の ①）と入れたあと（③）に同じものを流す。
--   1〜5・12：関数の版と権限。6〜11：v1274 の画面で GM と経理に出る数（受け取り箱から数える。名前・番号・明細は出さない）。
--   6〜11 の数と時刻は Claude との会話にだけ貼る（リポジトリ・PR に書かない）。
with fn as (
  select p.proname, md5(p.prosrc) as m, p.prosecdef, p.proconfig,
         has_function_privilege('anon', p.oid, 'execute') as anon_x,
         has_function_privilege('authenticated', p.oid, 'execute') as auth_x,
         has_function_privilege('service_role', p.oid, 'execute') as svc_x
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname in ('wr_ftm_notices', 'wr_ftm_notices_put')
), base as (
  select n.kind, n.state, n.changed_ms,
         -- 経理がこの送信の版をもう持っている（FTM が送信にしたあとに受け取った）か、FTM の取下げが届いた（Codex #296 の 1）
         exists (select 1 from public.wr_ftm f join public.wr_requests r on r.id = f.wr_id
                 where f.ftm_id = n.ticket and f.state = 'received'
                   and (r.status = 'withdrawn' or f.updated_at >= to_timestamp(n.changed_ms / 1000.0))) as taken
  from ftm_benefits_private.inbox n
  where n.state <> 'forwarded'
), v as (   -- public.wr_ftm_notices（v1274）と同じ決まり
  select r.role, b.kind, b.state, b.changed_ms,
         case when b.state in ('pending', 'attention') and ((r.role = 'gm' and b.kind <> 'receipt') or (r.role = 'office' and b.kind = 'receipt')) then 'task'
              when b.state in ('sending', 'attention') or (b.kind = 'receipt' and b.state = 'received'
                   and b.changed_ms >= extract(epoch from now() - interval '24 hours') * 1000) then 'link'
              else 'done' end as lane
  from base b cross join (values ('gm'), ('office')) as r(role)
  where (r.role = 'gm' or b.kind = 'receipt')
    and not (b.kind in ('gas', 'reimburse') and b.state = 'sending' and b.taken)
), hst as (
  select role, lane, kind, state, to_char(to_timestamp(changed_ms / 1000.0) at time zone 'Pacific/Honolulu', 'MM-DD HH24:MI') as at_hst, changed_ms from v
)
select '1 wr_ftm_notices の版' as item,
       coalesce((select case m when '7f1af9ee2e85e9eef5470b3e88323512' then 'v1274（入れたあと）'
                               when '34d322c72f5a350f56c8b7f5825ce9d6' then 'v1268（入れる前）'
                               else 'ほかの版 ' || m end from fn where proname = 'wr_ftm_notices'), '無い') as value
union all select '2 wr_ftm_notices_put は変わっていない（新しい版を優先・同じ版の送り直し）',
       coalesce((select (m = '53305e1a8066c4d02ff8ac2826f3418f')::text from fn where proname = 'wr_ftm_notices_put'), '無い')
union all select '3 wr_ftm_notices は security invoker・search_path を決めている',
       coalesce((select (not prosecdef and coalesce(array_to_string(proconfig, ',') like 'search_path=pg_catalog%', false))::text from fn where proname = 'wr_ftm_notices'), '無い')
union all select '4 2 つの関数とも anon・authenticated は呼べない・service_role は呼べる',
       coalesce((select (count(*) = 2 and bool_and(not anon_x and not auth_x and svc_x))::text from fn), '無い')
union all select '5 受け取り箱の表を anon・authenticated が読めない',
       (not has_table_privilege('anon', 'ftm_benefits_private.inbox', 'select')
        and not has_table_privilege('authenticated', 'ftm_benefits_private.inbox', 'select'))::text
union all select '6 GM：要対応（承認待ち・要確認）の数', (select count(*)::text from v where role = 'gm' and lane = 'task')
union all select '7 GM：連携状況（送信待ち・受付から 24 時間のレシート・レシートの要確認）の数', (select count(*)::text from v where role = 'gm' and lane = 'link')
union all select '8 経理：要対応（レシートの要確認）の数', (select count(*)::text from v where role = 'office' and lane = 'task')
union all select '9 経理：連携状況の数', (select count(*)::text from v where role = 'office' and lane = 'link')
union all select '10 GM：要対応のいちばん古い最終更新（HST）', coalesce((select at_hst from hst where role = 'gm' and lane = 'task' order by changed_ms limit 1), '—')
union all select '11 GM：送信待ちのいちばん古い最終更新（HST）', coalesce((select at_hst from hst where role = 'gm' and lane = 'link' and state = 'sending' order by changed_ms limit 1), '—')
union all select '12 service_role が経理への受け渡しの表（wr_ftm・wr_requests）を読める（v1274 の関数が読む）',
       coalesce(has_table_privilege('service_role', to_regclass('public.wr_ftm'), 'select')
                and has_table_privilege('service_role', to_regclass('public.wr_requests'), 'select'), false)::text;
