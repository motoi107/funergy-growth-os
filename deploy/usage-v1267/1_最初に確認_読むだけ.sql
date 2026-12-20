-- v1267 使われ方の記録（UI案116 の段階①）：入れる前に確かめる（読むだけ・何も変えない）。
-- result に STOP があれば、ここで止めて表を Claude に。名前・社員 ID は出ません。
select * from (
 select 1 as no, 'employees・manager_auth・stores がある' as item,
  case when to_regclass('public.employees') is not null and to_regclass('public.manager_auth') is not null and to_regclass('public.stores') is not null then 'OK' else 'STOP' end as result,
  '' as detail
 union all
 select 2, '申請の SQL（wr_grade・wr_emp_out）がある',
  case when to_regprocedure('public.wr_grade(text,text)') is not null and to_regprocedure('public.wr_emp_out(public.employees)') is not null then 'OK' else 'STOP' end, ''
 union all
 select 3, 'PostgreSQL 14 以上（重なりの計算に使う）',
  case when current_setting('server_version_num')::int >= 140000 then 'OK' else 'STOP' end, current_setting('server_version')
 union all
 select 4, 'pg_cron（夜中の集計）',
  case when exists (select 1 from pg_extension where extname = 'pg_cron') then 'OK' else '注意' end, '無いと ⑤ を流せない（記録はできるが集計されない）'
 union all
 select 5, 'usage_private（前に入れたか）',
  case when to_regnamespace('usage_private') is null then 'まだ' else 'もう入っています（② はもう一度流してよい・スイッチと記録は残る）' end, ''
 union all
 select 6, '関数 usage_beat（前に入れたか）',
  case when to_regprocedure('public.usage_beat(jsonb)') is null then 'まだ' else 'もう入っています' end, ''
) c order by no;
