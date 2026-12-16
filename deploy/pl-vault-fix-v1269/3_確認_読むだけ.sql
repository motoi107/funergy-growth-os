-- v1269 の直し（Codex #287）を入れる前とあとの確認。読むだけ（何も変えない）。Supabase › SQL Editor で Run。
-- 入れたあと 1〜5 がすべて true なら OK。6 は数だけ（金額は出さない）。入れる前は 1〜3 が false（2 は前の 6 つの関数の版なら false）。

-- 1. 確定の印に版（ver）の列がある（整数・空にならない）。前からの印は 1
select '1 確定の印の版' as chk, exists (
  select 1 from information_schema.columns
  where table_schema = 'public' and table_name = 'pl_confirms' and column_name = 'ver' and data_type = 'integer' and is_nullable = 'NO') as ok;

-- 2. 関数が 7 つ（中身はリポジトリのファイルと同じ：本体の md5）・どれも security invoker。pl_amounts・pl_by_ok は前のまま
select '2 関数の中身' as chk, (
  select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and not p.prosecdef and (p.proname, md5(p.prosrc)) in (
    ('pl_amounts',  '924823e23319902f5662178d6e5a1b1f'),
    ('pl_by_ok',    'fd582092821c28abdfae641eaabb2445'),
    ('pl_confirm',  'e4f97500384903ba78cb9dd2d2d0adb2'),
    ('pl_plan_put', 'bf6a6679f0eb853f90a75462a6a38263'),
    ('pl_put',      '4839f3a167d9b4b3a62e58fe0f5db88e'),
    ('pl_rec_ok',   '6ef19155971972e0689c6bee4362f039'),
    ('pl_year',     'e9060d315a0639c95d2c154aea1c7fb4'))) = 7 as ok;

-- 3. 関数はサーバーの鍵（service_role）だけが呼べる。無い関数があれば false
select '3 関数の権限' as chk, coalesce(bool_and(case when to_regprocedure(f.sig) is null then false
    else not has_function_privilege('anon', to_regprocedure(f.sig), 'execute') and not has_function_privilege('authenticated', to_regprocedure(f.sig), 'execute')
         and has_function_privilege('service_role', to_regprocedure(f.sig), 'execute') end), false) as ok
from (values ('public.pl_year(integer)'), ('public.pl_put(jsonb,text,text,text,text,text)'), ('public.pl_confirm(jsonb,text,text,text,text)'),
             ('public.pl_plan_put(integer,jsonb,text,text,text,text,text)'), ('public.pl_by_ok(text,text,text)'), ('public.pl_amounts(jsonb)'), ('public.pl_rec_ok(jsonb)')) f(sig);

-- 4. ブラウザの鍵（anon・authenticated）からは表を読めない・書けない（前と同じ）
select '4 表の権限' as chk, not exists (
  select 1 from unnest(array['pl_months','pl_month_hist','pl_imports','pl_confirms','pl_plans','pl_plan_hist']) t
    cross join unnest(array['anon','authenticated']) r
  where to_regclass('public.' || t) is null
     or has_table_privilege(r, 'public.' || t, 'select') or has_table_privilege(r, 'public.' || t, 'insert')
     or has_table_privilege(r, 'public.' || t, 'update') or has_table_privilege(r, 'public.' || t, 'delete')) as ok;

-- 5. 今ある行はどれも新しい形の確かめを通る（取り込み直し・確定で断られない）・確定の印の版はどれも 1 以上
select '5 今の行の形' as chk,
  (to_regprocedure('public.pl_rec_ok(jsonb)') is not null
   and not exists (select 1 from public.pl_months m where not public.pl_rec_ok(m.rec))
   and not exists (select 1 from public.pl_confirms c where c.ver is null or c.ver < 1)) as ok;

-- 6. 入っている数（年 × 店月・暫定・計上なし・確定の印・計画の版・取り込みの回数）。金額は出さない。入れる前とあとで同じ
select '6 数' as chk, s.year, s.store_months, s.prov_in_file, s.zero_months,
  (select count(*) from public.pl_confirms c where left(c.ym, 4) = s.year and c.final) as confirmed_marks,
  (select max(ver) from public.pl_plans p where p.year::text = s.year) as plan_ver,
  (select count(*) from public.pl_imports) as imports
from (select left(ym, 4) as year, count(*) as store_months, count(*) filter (where prov) as prov_in_file,
        count(*) filter (where (rec->>'zero')::boolean is true) as zero_months
      from public.pl_months group by left(ym, 4)) s
order by s.year;
