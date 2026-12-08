-- v1260（UI案113・Moto さん 12/7 12:48 HST）：棚卸しの前倒し（app_state の inv_unlock）を、公開の鍵で書けないようにする。
-- 仕様：docs/INVENTORY_MONTH_V1260_JA.md。入れる順番：deploy/inventory-month-v1260/手順.md（この SQL → 関数 secure-state → アプリ 1260）。
--
-- ・inv_unlock：'店|年月' → {on, _at, at, by, emp, role, reason}、記録 'log:<時刻>:<印>' → {k, on, at, by, emp, role, reason}。
--   アプリはこれで「25 日より前でもその店のその月に入力できるか」を決める。書くのは関数 secure-state の inv_unlock だけ（GM だけ・だれ・いつは関数が書く）。
--   読むのは今までどおり（どの端末もロックを決めるので）。
-- ・ss_guard_key の中身は v1248 の SQL（20261223090000）と同じで、inv_unlock が増えただけ。v1248 の SQL が無ければ何も変えずに止まる。
-- ・この SQL の前に inv_unlock の行があれば消す（守られていない＝公開の鍵で作られた行。消すと前倒しがぜんぶ外れて、25 日からの入力に戻るだけ・入力した数は消えない）。
--   入れる順番どおり（関数より先）なら、ふつうは行がない。
-- ・2 回流しても同じ（2 回目は守られた行を消さない）。戻すとき：先に関数を v1248 の版に戻してから db/inv-unlock-guard-rollback.sql（守りを外す・行は残す）。
-- ・あとで前の版の ss_guard_key の SQL を流し直すと、inv_unlock をまた公開の鍵で書ける（そのときはこの SQL をもう一度）。

do $$
declare ok boolean; guarded boolean := false;
begin
  if to_regclass('public.app_state') is null then raise exception 'STOP: public.app_state がありません（何も変えていません）'; end if;
  if to_regprocedure('public.ss_guard_key(text)') is null then
    raise exception 'STOP: 先に 20261223090000（v1248 の SQL）を流してください（何も変えていません）';
  end if;
  execute 'select public.ss_guard_key($1)' into ok using 'cs_tab_cfg';
  if not coalesce(ok, false) then
    raise exception 'STOP: 先に 20261223090000（v1248 の SQL）を流してください（何も変えていません）';
  end if;
  execute 'select public.ss_guard_key($1)' into guarded using 'inv_unlock';
  if not coalesce(guarded, false) and exists (select 1 from public.app_state where key = 'inv_unlock') then
    delete from public.app_state where key = 'inv_unlock';
    raise notice 'inv_unlock の守られていない行を消しました（前倒しが外れ、25 日からの入力に戻ります。入力した数は消えていません）';
  end if;
end $$;

create or replace function public.ss_guard_key(k text) returns boolean
language sql immutable parallel safe set search_path = public, pg_temp as $$
  select coalesce(k in ('mileage_config', 'career_cfg',
                        'cs_criteria', 'bonus_coef', 'bonus_coef_rng', 'bonus_track', 'bonus_eval_rule', 'bonus_eval_ovr', 'cs_strength_rule', 'cs_guide',
                        'grade_hist',
                        'tip_requests', 'prep_tables', 'prep_certs',
                        'md_all_viewers_gm',
                        'cs_tab_cfg',
                        'inv_unlock')
                  or (char_length(k) > 17 and left(k, 17) = 'spl_tip_requests_'), false)
$$;
comment on function public.ss_guard_key(text) is
  'v1260: app_state の、公開の鍵で書けないキー（読むのは今までどおり）。関数 secure-state の swIsKey・tpIsKey と同じ決まり（v1141 の 2 つ＋v1143 の 8 つ＋v1145 のグレード履歴＋v1146 の Tip Rate・プレップ＋v1192 の md_all_viewers_gm＋v1248 の cs_tab_cfg＋v1260 の inv_unlock）。';
revoke all on function public.ss_guard_key(text) from public;
grant execute on function public.ss_guard_key(text) to anon, authenticated, service_role;
