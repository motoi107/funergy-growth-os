-- v1260 の確認（読むだけ・何も変えない）。① の SQL・② の関数のあとに流す。1〜3 が OK なら入っている。
-- 1：inv_unlock（棚卸しの前倒し）は公開の鍵で書けない（ss_guard_key）
-- 2：v1248 までのキーもそのまま守られている
-- 3：全店を見る AM の写し（v1192）の守りもそのまま
-- 4：inv_unlock の行（まだ無ければ「無し（どの店・月も 25 日から）」・あれば前倒し中の 店|年月 の数と記録の数）
select '1 inv_unlock を守る' as what, case when to_regprocedure('public.ss_guard_key(text)') is not null and public.ss_guard_key('inv_unlock') then 'OK' else 'NG（① の SQL を）' end as ok
union all
select '2 前のキー', case when public.ss_guard_key('cs_tab_cfg') and public.ss_guard_key('md_all_viewers_gm') and public.ss_guard_key('grade_hist') and public.ss_guard_key('prep_certs') and public.ss_guard_key('spl_tip_requests_F01') then 'OK' else 'NG' end
union all
select '3 v1192 の守り', case when to_regprocedure('public.md_all_viewers_gm_trusted()') is not null and public.md_all_viewers_gm_trusted() then 'OK' else 'NG' end
union all
select '4 inv_unlock の行', coalesce((
  select 'あり（前倒し中 ' || (select count(*) from jsonb_each(value::jsonb) e where e.key !~ '^log:' and jsonb_typeof(e.value) = 'object' and (e.value->>'on') = 'true')
      || '・記録 ' || (select count(*) from jsonb_object_keys(value::jsonb) k where k ~ '^log:') || '）'
  from public.app_state where key = 'inv_unlock'), '無し（どの店・月も 25 日から）');
