-- v1269 の直しを入れる前と後に流して、同じ数かを比べる。読むだけ（何も変えない）。金額は出さない。
-- 表は v1269 の SQL（20261216194148 pl_vault）からあるので、直しの前でも流せる。
-- 入っている数（年 × 店月・暫定・計上なし・確定の印・計画の版・取り込みの回数）。金額は出さない。入れる前とあとで同じ
select '6 数' as chk, s.year, s.store_months, s.prov_in_file, s.zero_months,
  (select count(*) from public.pl_confirms c where left(c.ym, 4) = s.year and c.final) as confirmed_marks,
  (select max(ver) from public.pl_plans p where p.year::text = s.year) as plan_ver,
  (select count(*) from public.pl_imports) as imports
from (select left(ym, 4) as year, count(*) as store_months, count(*) filter (where prov) as prov_in_file,
        count(*) filter (where (rec->>'zero')::boolean is true) as zero_months
      from public.pl_months group by left(ym, 4)) s
order by s.year;
