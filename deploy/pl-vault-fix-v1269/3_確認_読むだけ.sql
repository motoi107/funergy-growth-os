-- v1269 の直し（Codex #287）を入れたあとの確認。読むだけ（何も変えない）。Supabase › SQL Editor で Run。
-- 入れたあと 1〜5 がすべて true なら OK。入れる前は 1〜3 が false で、5 は pl_rec_ok が無いので止まる（入れる前と後の数は 0_数_読むだけ.sql で）。

-- 1. 確定の印に版（ver）の列がある（整数・空にならない）。前からの印は 1
select '1 確定の印の版' as chk, exists (
  select 1 from information_schema.columns
  where table_schema = 'public' and table_name = 'pl_confirms' and column_name = 'ver' and data_type = 'integer' and is_nullable = 'NO') as ok;

-- 2. 関数が 10（中身はリポジトリのファイルと同じ：本体の md5）・どれも security invoker。pl_amounts・pl_by_ok は前のまま。
--    書くのは pl_put2・pl_confirm2・pl_plan_put2。前の名前（pl_put・pl_confirm・pl_plan_put）は何も書かずに断る（中身は 3 つとも同じ）
select '2 関数の中身' as chk, (
  select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and not p.prosecdef and (p.proname, md5(p.prosrc)) in (
    ('pl_amounts',   '924823e23319902f5662178d6e5a1b1f'),
    ('pl_by_ok',     'fd582092821c28abdfae641eaabb2445'),
    ('pl_confirm',   '22a4727d682e706427ef9e487d386b5f'),
    ('pl_confirm2',  'e4f97500384903ba78cb9dd2d2d0adb2'),
    ('pl_plan_put',  '22a4727d682e706427ef9e487d386b5f'),
    ('pl_plan_put2', '49b483097d3909734caeebc9aba991d1'),
    ('pl_put',       '22a4727d682e706427ef9e487d386b5f'),
    ('pl_put2',      'd837bea3d0223005d747ca12e5820ab9'),
    ('pl_rec_ok',    '6ef19155971972e0689c6bee4362f039'),
    ('pl_year',      'e9060d315a0639c95d2c154aea1c7fb4'))) = 10 as ok;

-- 3. 関数はサーバーの鍵（service_role）だけが呼べる。無い関数があれば false
select '3 関数の権限' as chk, coalesce(bool_and(case when to_regprocedure(f.sig) is null then false
    else not has_function_privilege('anon', to_regprocedure(f.sig), 'execute') and not has_function_privilege('authenticated', to_regprocedure(f.sig), 'execute')
         and has_function_privilege('service_role', to_regprocedure(f.sig), 'execute') end), false) as ok
from (values ('public.pl_year(integer)'), ('public.pl_put(jsonb,text,text,text,text,text)'), ('public.pl_confirm(jsonb,text,text,text,text)'),
             ('public.pl_plan_put(integer,jsonb,text,text,text,text,text)'), ('public.pl_by_ok(text,text,text)'), ('public.pl_amounts(jsonb)'), ('public.pl_rec_ok(jsonb)'),
             ('public.pl_put2(jsonb,text,text,text,text,text)'), ('public.pl_confirm2(jsonb,text,text,text,text)'), ('public.pl_plan_put2(integer,jsonb,integer,text,text,text,text,text)')) f(sig);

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
