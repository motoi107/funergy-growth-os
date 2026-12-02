-- v1248 の確認（読むだけ・何も変えない）。① の SQL・② の関数のあとに流す。どの行も OK になれば入っている。
-- 1：cs_tab_cfg は公開の鍵で書けない（ss_guard_key）
-- 2：v1192 までのキーもそのまま守られている
-- 3：全店を見る AM の写し（v1192）の守りもそのまま
-- 4：cs_tab_cfg の行（まだ無ければ「無し（23 区分ぜんぶ表示）」・あれば保存した区分の数）
select '1 cs_tab_cfg を守る' as what, case when to_regprocedure('public.ss_guard_key(text)') is not null and public.ss_guard_key('cs_tab_cfg') then 'OK' else 'NG（① の SQL を）' end as ok
union all
select '2 前のキー', case when public.ss_guard_key('md_all_viewers_gm') and public.ss_guard_key('grade_hist') and public.ss_guard_key('cs_guide') and public.ss_guard_key('prep_certs') then 'OK' else 'NG' end
union all
select '3 v1192 の守り', case when to_regprocedure('public.md_all_viewers_gm_trusted()') is not null and public.md_all_viewers_gm_trusted() then 'OK' else 'NG' end
union all
select '4 cs_tab_cfg の行', coalesce((select 'あり（保存した区分 ' || (select count(*) from jsonb_object_keys(value::jsonb) k where k !~ '^log:') || '）' from public.app_state where key = 'cs_tab_cfg'), '無し（23 区分ぜんぶ表示）');
