-- v1267 使われ方の記録：② のあとに確かめる（読むだけ）。1〜5・9・10 が OK。6 はスイッチ（入れた直後は OFF＝まだ記録しない）。
-- 名前・社員 ID は出ません（表にその列がありません）。
select * from (
 select 1 as no, '表 8 つ（settings・periods・salts・weeks_done・seen・segs・daily・weekly）' as item,
  case when (select count(*) from pg_tables where schemaname = 'usage_private' and tablename in ('settings','periods','salts','weeks_done','seen','segs','daily','weekly')) = 8 then 'OK' else 'NG' end as result,
  '' as detail
 union all
 select 2, '関数（受け取る・集計・夜中）',
  case when to_regprocedure('public.usage_beat(jsonb)') is not null and to_regprocedure('public.usage_on()') is not null
   and to_regprocedure('usage_private.beat_at(jsonb,timestamptz)') is not null and to_regprocedure('usage_private.facts(date,date)') is not null
   and to_regprocedure('usage_private.roll_days(date,date)') is not null and to_regprocedure('usage_private.roll_week(date)') is not null
   and to_regprocedure('usage_private.nightly(date)') is not null and to_regprocedure('usage_private.set_enabled(boolean,timestamptz)') is not null
   and to_regprocedure('usage_private.min_secs()') is not null then 'OK' else 'NG' end, ''
 union all
 select 3, 'ブラウザの役割（anon・authenticated）は表を読めない',
  case when not has_table_privilege('anon', 'usage_private.segs', 'select') and not has_table_privilege('authenticated', 'usage_private.segs', 'select')
   and not has_table_privilege('anon', 'usage_private.daily', 'select') and not has_table_privilege('authenticated', 'usage_private.daily', 'select')
   and not has_table_privilege('anon', 'usage_private.salts', 'select') and not has_table_privilege('authenticated', 'usage_private.salts', 'select')
   and not has_schema_privilege('anon', 'usage_private', 'usage') and not has_schema_privilege('authenticated', 'usage_private', 'usage') then 'OK' else 'NG' end, ''
 union all
 select 4, 'ブラウザの役割は受け取る関数を呼べない',
  case when not has_function_privilege('anon', 'public.usage_beat(jsonb)', 'execute') and not has_function_privilege('authenticated', 'public.usage_beat(jsonb)', 'execute')
   and not has_function_privilege('anon', 'public.usage_on()', 'execute') and not has_function_privilege('authenticated', 'public.usage_on()', 'execute') then 'OK' else 'NG' end, ''
 union all
 select 5, '関数 usage-beat（service_role）は受け取るだけ（集計を読めない・消せない）',
  case when has_function_privilege('service_role', 'public.usage_beat(jsonb)', 'execute') and has_table_privilege('service_role', 'usage_private.segs', 'insert')
   and not has_table_privilege('service_role', 'usage_private.segs', 'delete') and not has_table_privilege('service_role', 'usage_private.daily', 'select')
   and not has_table_privilege('service_role', 'usage_private.settings', 'update')
   and not has_function_privilege('service_role', 'usage_private.nightly(date)', 'execute')
   and not has_function_privilege('service_role', 'usage_private.set_enabled(boolean,timestamptz)', 'execute')
   and not has_table_privilege('service_role', 'usage_private.periods', 'insert')
   and has_table_privilege('service_role', 'usage_private.seen', 'insert') and not has_table_privilege('service_role', 'usage_private.seen', 'delete') then 'OK' else 'NG' end, ''
 union all
 select 6, 'スイッチ',
  case when coalesce((select s.enabled from usage_private.settings s where s.id = 1), false) then 'ON（記録している）' else 'OFF（記録しない）' end,
  coalesce('始めた時刻 ' || (select to_char(max(pr.started_at) at time zone 'Pacific/Honolulu', 'YYYY-MM-DD HH24:MI') || ' HST' from usage_private.periods pr where pr.stopped_at is null), '記録していた期間なし（開いた期間なし）')
 union all
 select 9, 'スイッチと記録していた期間が合っている（ON なら開いた期間が 1 つ・OFF なら 0）',
  case when coalesce((select s.enabled from usage_private.settings s where s.id = 1), false) = exists (select 1 from usage_private.periods pr where pr.stopped_at is null) then 'OK' else 'NG' end,
  'NG なら set_enabled で入れ直す（直接 update しない）'
 union all
 select 10, '区間の時刻の不確かさ（u）と、確かに使った時間（cs）で人数を数える版（Codex #284 の 5 回目）',
  case when exists (select 1 from information_schema.columns where table_schema = 'usage_private' and table_name = 'segs' and column_name = 'u')
   and exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'usage_private' and p.proname = 'facts' and 'cs' = any (p.proargnames))
   and pg_get_functiondef('usage_private.beat_at(jsonb,timestamptz)'::regprocedure) not like '%v_skew%' then 'OK' else 'NG' end,
  'NG なら ② を流し直す'
 union all
 select 7, '明細・乱数・集計の数',
  'info', format('明細 %s・乱数 %s・日ごと %s・週ごと %s・集計した週 %s',
   (select count(*) from usage_private.segs), (select count(*) from usage_private.salts), (select count(*) from usage_private.daily),
   (select count(*) from usage_private.weekly), (select count(*) from usage_private.weeks_done))
 union all
 select 8, 'いちばん古い明細（8 日より前なら夜中の集計が動いていない）',
  'info', coalesce((select min((g.s at time zone 'Pacific/Honolulu')::date)::text from usage_private.segs g), '—')
) c order by no;
