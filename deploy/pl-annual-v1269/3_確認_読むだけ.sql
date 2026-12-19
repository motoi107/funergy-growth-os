-- v1269（UI案117）：会計 PL の置き場所を入れたあとの確認。読むだけ（何も変えない）。Supabase › SQL Editor で Run。
-- 1〜5 がすべて true なら OK。6〜7 は数だけ（金額は出さない）。

-- 1. 表が 6 つあり、すべて RLS が有効
select '1 表と RLS' as chk,
  (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and c.relname in ('pl_months','pl_month_hist','pl_imports','pl_confirms','pl_plans','pl_plan_hist') and c.relrowsecurity) = 6 as ok;

-- 2. ブラウザの鍵（anon・authenticated）からは表を読めない・書けない
select '2 表の権限' as chk, not exists (
  select 1 from unnest(array['pl_months','pl_month_hist','pl_imports','pl_confirms','pl_plans','pl_plan_hist']) t
    cross join unnest(array['anon','authenticated']) r
  where to_regclass('public.' || t) is null
     or has_table_privilege(r, 'public.' || t, 'select') or has_table_privilege(r, 'public.' || t, 'insert')
     or has_table_privilege(r, 'public.' || t, 'update') or has_table_privilege(r, 'public.' || t, 'delete')) as ok;

-- 3. 関数が 6 つ（中身はリポジトリのファイルと同じ：本体の md5）・どれも security invoker
select '3 関数の中身' as chk, (
  select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and not p.prosecdef and (p.proname, md5(p.prosrc)) in (
    ('pl_amounts',  '924823e23319902f5662178d6e5a1b1f'),
    ('pl_by_ok',    'fd582092821c28abdfae641eaabb2445'),
    ('pl_confirm',  '40f82635827c45243460fcebba99dde0'),
    ('pl_plan_put', '3d1f69b16aec8bd233af21f90ce03254'),
    ('pl_put',      'f63a1fc66a671d746295bd4e8f62a4a8'),
    ('pl_year',     'c17115ab0a4e8fc14e75e5c15d15ea71'))) = 6 as ok;

-- 4. 関数はサーバーの鍵（service_role）だけが呼べる（関数 secure-state から）。無い関数があれば false
select '4 関数の権限' as chk, coalesce(bool_and(case when to_regprocedure(f.sig) is null then false
    else not has_function_privilege('anon', to_regprocedure(f.sig), 'execute') and not has_function_privilege('authenticated', to_regprocedure(f.sig), 'execute')
         and has_function_privilege('service_role', to_regprocedure(f.sig), 'execute') end), false) as ok
from (values ('public.pl_year(integer)'), ('public.pl_put(jsonb,text,text,text,text,text)'), ('public.pl_confirm(jsonb,text,text,text,text)'),
             ('public.pl_plan_put(integer,jsonb,text,text,text,text,text)'), ('public.pl_by_ok(text,text,text)'), ('public.pl_amounts(jsonb)')) f(sig);

-- 5. 前からある共有の印（app_settings の pl_public）はそのまま。見張り fp_pl_public_keep_final（リポジトリの 20261202090000）は本番に無い（12/16 に確かめた）ので、有無は guard に出すだけ
select '5 pl_public' as chk,
  exists (select 1 from public.app_settings where key = 'pl_public') as ok,
  exists (select 1 from pg_trigger where tgname = 'fp_pl_public_keep_final' and not tgisinternal) as guard;

-- 6. 入っている数（年 × 店月・暫定・計上なし・確定の印・計画の版・取り込みの回数）。金額は出さない
select '6 数' as chk, s.year, s.store_months, s.prov_in_file, s.zero_months,
  (select count(*) from public.pl_confirms c where left(c.ym, 4) = s.year and c.final) as confirmed_marks,
  (select max(ver) from public.pl_plans p where p.year::text = s.year) as plan_ver,
  (select count(*) from public.pl_imports) as imports
from (select left(ym, 4) as year, count(*) as store_months, count(*) filter (where prov) as prov_in_file,
        count(*) filter (where (rec->>'zero')::boolean is true) as zero_months
      from public.pl_months group by left(ym, 4)) s
order by s.year;

-- 7. 共有の印（pl_public）で暫定の印の残っている店月（会議タブなどが「暫定」と出す）
select '7 pl_public の暫定' as chk, ym, string_agg(store, ', ' order by store) as stores
from public.app_settings s, jsonb_each(s.value) as m(ym, v), jsonb_each(case when jsonb_typeof(m.v) = 'object' then m.v else '{}'::jsonb end) as x(store, r)
where s.key = 'pl_public' and ym ~ '^[0-9]{4}-[0-9]{2}$' and jsonb_typeof(r) = 'object' and r ? 'prov' and r->'prov' not in ('null'::jsonb, 'false'::jsonb, '0'::jsonb, '""'::jsonb)
group by ym order by ym;
