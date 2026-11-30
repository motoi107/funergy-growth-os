-- v1243 の前に（読むだけ・何も変えない）。1・2 が OK なら次へ。
select '1 承認ルールの SQL（20261209090000）が入っている' as check,
  case when to_regprocedure('public.ar_role_rows()') is not null and to_regprocedure('public.ar_holders(text,text,text,text[])') is not null then 'OK' else 'NG：先に承認ルールの SQL' end as result
union all
select '2 Career Score Q4 の表（20261214090000）が入っている',
  case when to_regclass('public.csq4_assign') is not null and to_regclass('public.csq4_periods') is not null then 'OK' else 'NG：先に Career Score Q4 の SQL' end
union all
select '3 参考：今の期間（ハワイの今日で始まっている期間）',
  coalesce((select p.period from public.csq4_periods p where p.starts <= timezone('Pacific/Honolulu', now())::date order by p.starts desc limit 1), '（なし）')
union all
select '4 参考：S Office／S Chef の評価表の人数（今の期間）',
  coalesce((select count(*)::text from public.csq4_assign a where a.system in ('S_OFFICE','S_CHEF')
    and a.period = (select p.period from public.csq4_periods p where p.starts <= timezone('Pacific/Honolulu', now())::date order by p.starts desc limit 1)), '0')
union all
select '5 参考：入れ直しか（はい＝前に入れた）', case when to_regprocedure('public.ar_s_role_rows()') is not null then 'はい' else 'いいえ' end;
