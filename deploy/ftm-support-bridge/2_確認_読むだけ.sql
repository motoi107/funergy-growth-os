-- FTM 案件連携（Funergy＋ 側）を入れたあとの確認。読むだけ。鍵の中身は読まない。
-- 1〜6 がすべて true なら「入れたが止まっている」状態。
select
  -- 1 スキーマと 5 つの関数がある
  (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='ftm_support_int' and p.proname in ('tick','complete_report','set_enabled','set_trial_cases','store_room'))>=5 as "1_関数がある",
  -- 2 スイッチは OFF・一度も ON にしていない・試しの案件の指定なし
  (select not enabled and activated_at is null and case_ids is null from ftm_support_int.settings where singleton) as "2_止まっている",
  -- 3 送る予定（cron）が無い（案件の連携も、FTM の通知時計も）
  not exists(select 1 from cron.job where command ilike '%ftm_support_int%' or command ilike '%/api/support/%') as "3_予定なし",
  -- 4 ブラウザの役割から見えない
  not has_schema_privilege('anon','ftm_support_int','usage')
    and not has_schema_privilege('authenticated','ftm_support_int','usage')
    and not has_schema_privilege('service_role','ftm_support_int','usage') as "4_外から見えない",
  -- 5 まだ何も積んでいない・送っていない・受けていない
  (select count(*) from ftm_support_int.outbox)=0
    and (select count(*) from ftm_support_int.requests)=0
    and (select count(*) from ftm_support_int.reports)=0 as "5_空",
  -- 6 既存の連携の鍵（名前だけ）がある
  exists(select 1 from vault.secrets where name='ftm_support_transport_v1') as "6_鍵がある";

-- ON にしたあと（Moto さんの OK のあと）に見るもの：
-- select enabled, activated_at, start_at, verified_at, case_ids from ftm_support_int.settings;
-- select count(*) filter (where delivered_at is null) as 未達, count(*) as 全部 from ftm_support_int.outbox;
-- select count(*) filter (where settled_at is null) as 結果待ちの完了報告, count(*) as 全部 from ftm_support_int.reports;
