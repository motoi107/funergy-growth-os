-- v1248（UI案110 の 1B・Moto さん 12/1）：Career Score のタブを出す対象区分（app_state の cs_tab_cfg）を、公開の鍵で書けないようにする。
-- 仕様：docs/CAREER_TAB_ACCT_V1248_JA.md。入れる順番：deploy/career-tab-acct-v1248/手順.md（この SQL → 関数 secure-state → アプリ 1248）。
--
-- ・cs_tab_cfg：'G:G2'〜'PREP:P6' の 23 区分 → {show, _at, by, reason}、変更の記録 'log:<時刻>' → {changes, by, reason, _at}。
--   アプリはこれでタブとメニューの表示だけを決める（評価・本人の下書き・承認の権限は関数 secure-state の cs4_* のまま・この SQL は触らない）。
--   書くのは関数 secure-state だけ（GM・CEO）。読むのは今までどおり（どの端末も自分のメニューを決めるので）。
-- ・ss_guard_key の中身は v1192 の SQL（20261210090000）と同じで、cs_tab_cfg が増えただけ。v1192 の SQL が無ければ何も変えずに止まる。
-- ・この SQL の前に cs_tab_cfg の行があれば消す（守られていない＝公開の鍵で作られた行。消すと 23 区分ぜんぶ「表示」に戻るだけ・評価は消えない）。
--   アプリ 1248 は関数の答えに cstab:1 があるときだけ保存するので、ふつうは行がない。
-- ・2 回流しても同じ（2 回目は守られた行を消さない）。戻すとき：先に関数を v1247 に戻してから db/cs-tab-cfg-rollback.sql（守りを外す・行は残す）。
-- ・あとで v1141〜v1146・v1192 の SQL を流し直すと ss_guard_key が前の形に戻り、cs_tab_cfg をまた公開の鍵で書ける（そのときはこの SQL をもう一度）。

do $$
declare ok boolean; guarded boolean := false;
begin
  if to_regclass('public.app_state') is null then raise exception 'STOP: public.app_state がありません（何も変えていません）'; end if;
  if to_regprocedure('public.ss_guard_key(text)') is null then
    raise exception 'STOP: 先に 20261210090000（v1192 の SQL）を流してください（何も変えていません）';
  end if;
  execute 'select public.ss_guard_key($1)' into ok using 'md_all_viewers_gm';
  if not coalesce(ok, false) then
    raise exception 'STOP: 先に 20261210090000（v1192 の SQL）を流してください（何も変えていません）';
  end if;
  execute 'select public.ss_guard_key($1)' into guarded using 'cs_tab_cfg';
  if not coalesce(guarded, false) and exists (select 1 from public.app_state where key = 'cs_tab_cfg') then
    delete from public.app_state where key = 'cs_tab_cfg';
    raise notice 'cs_tab_cfg の守られていない行を消しました（23 区分ぜんぶ「表示」に戻ります。評価・下書き・承認は消えていません）';
  end if;
end $$;

create or replace function public.ss_guard_key(k text) returns boolean
language sql immutable parallel safe set search_path = public, pg_temp as $$
  select coalesce(k in ('mileage_config', 'career_cfg',
                        'cs_criteria', 'bonus_coef', 'bonus_coef_rng', 'bonus_track', 'bonus_eval_rule', 'bonus_eval_ovr', 'cs_strength_rule', 'cs_guide',
                        'grade_hist',
                        'tip_requests', 'prep_tables', 'prep_certs',
                        'md_all_viewers_gm',
                        'cs_tab_cfg')
                  or (char_length(k) > 17 and left(k, 17) = 'spl_tip_requests_'), false)
$$;
comment on function public.ss_guard_key(text) is
  'v1248: app_state の、公開の鍵で書けないキー（読むのは今までどおり）。関数 secure-state の swIsKey・tpIsKey と同じ決まり（v1141 の 2 つ＋v1143 の 8 つ＋v1145 のグレード履歴＋v1146 の Tip Rate・プレップ＋v1192 の md_all_viewers_gm＋v1248 の cs_tab_cfg）。';
revoke all on function public.ss_guard_key(text) from public;
grant execute on function public.ss_guard_key(text) to anon, authenticated, service_role;
