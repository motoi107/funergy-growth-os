-- FTM 案件連携（Funergy＋ 側）を入れたあとの確認。読むだけ。鍵の中身は読まない。
-- 1〜8 がすべて true なら「直した版が入っていて、止まっている」状態。
-- 7 の値は tests/ftm-support-bridge.test.mjs が 2 つの SQL ファイルから計算して照合する（ずれたら試験が落ちる）。
select
  -- 1 関数を 1 つずつ型まで（同じ名前の別の形があっても数で通らない）
  to_regprocedure('ftm_support_int.tick()') is not null
    and to_regprocedure('ftm_support_int.set_enabled(boolean)') is not null
    and to_regprocedure('ftm_support_int.set_trial_cases(uuid[])') is not null
    and to_regprocedure('ftm_support_int.store_room(text)') is not null
    and to_regprocedure('ftm_support_int.complete_report(text,text,text,text,uuid[],text,text,text,text,integer)') is not null
    -- 案件の版を持たない古い形は消えている（版の分からない報告を受け付けない）
    and to_regprocedure('ftm_support_int.complete_report(text,text,text,text,uuid[],text,text)') is null
    and to_regprocedure('ftm_support_int.complete_report(text,text,text,text,uuid[],text,text,text,text)') is null
    and to_regprocedure('ftm_support_int.case_basis(integer,jsonb)') is not null
    and to_regprocedure('ftm_support_int.in_scope(uuid)') is not null
    and to_regprocedure('ftm_support_int.response_mark(jsonb)') is not null
    and to_regprocedure('ftm_support_int.reject(jsonb,text,text,text)') is not null
    and to_regprocedure('ftm_support_int.hold_trial_notice()') is not null as "1_関数がある",
  -- 2 スイッチは OFF・一度も ON にしていない・試しの案件の指定なし
  coalesce((select not enabled and activated_at is null and case_ids is null from ftm_support_int.settings where singleton),false) as "2_止まっている",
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
  exists(select 1 from vault.secrets where name='ftm_support_transport_v1') as "6_鍵がある",
  -- 7 関数の中身がリポジトリの 2 つの SQL と同じ（全部の関数の本体の md5 をまとめたもの）
  (select md5(string_agg(p.oid::regprocedure::text||':'||md5(p.prosrc),',' order by p.oid::regprocedure::text))
     from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='ftm_support_int')
    = '7db7089e379c83e93df015be2b8681a9' as "7_直した版",
  -- 8 試しの案件の LINE の知らせを止める仕掛けと、直した版の列
  to_regclass('ftm_support_int.rejected') is not null
    and exists(select 1 from pg_trigger g where g.tgname='ftm_trial_notice_hold' and g.tgrelid='public.bot_events'::regclass
           and g.tgenabled='O' and g.tgfoid=to_regprocedure('ftm_support_int.hold_trial_notice()'))
    and exists(select 1 from information_schema.columns where table_schema='ftm_support_int' and table_name='outbox' and column_name='seq')
    and exists(select 1 from information_schema.columns where table_schema='ftm_support_int' and table_name='case_versions' and column_name='trial')
    and exists(select 1 from information_schema.columns where table_schema='ftm_support_int' and table_name='case_versions' and column_name='revision')
    and exists(select 1 from information_schema.columns where table_schema='ftm_support_int' and table_name='case_versions' and column_name='basis')
    and exists(select 1 from information_schema.columns where table_schema='ftm_support_int' and table_name='reports' and column_name='response_mark') as "8_仕掛けと列";

-- ON にしたあと（Moto さんの OK のあと）に見るもの：
-- select enabled, activated_at, start_at, verified_at, cardinality(case_ids) as 試しの件数 from ftm_support_int.settings;
-- select count(*) filter (where delivered_at is null) as 未達, count(*) as 全部 from ftm_support_int.outbox;
-- select count(*) filter (where settled_at is null) as 結果待ちの完了報告, count(*) as 全部 from ftm_support_int.reports;
-- select reason, count(*), sum(seen) from ftm_support_int.rejected group by reason;  -- 照合できない・対象外・案件の版が無い（revision_missing＝FTM が baseRevision を送るまで保留）の報告（中身は残さない）
-- select data->>'skipped_reason', count(*) from bot_events where kind='lifecycle_notice' and data->>'state'='skipped' group by 1;  -- 止めた LINE の知らせ
