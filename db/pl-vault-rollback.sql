-- v1269（UI案117）の戻し方：会計 PL の置き場所の関数を外す。表と中身（取り込んだ PL・確定の印・計画・履歴）は残す。
-- 関数を外すと、関数 secure-state は pl_* に「not_installed」と答え、アプリ（1269）は「この端末の PL」で出す（前の動き）。
-- 前の版の関数 secure-state に戻すときは deploy/inventory-month-v1260/2_関数_secure-state_index.ts を貼る。
-- 表も消すときだけ、いちばん下の 2 行の頭の「-- 」を外して流す（取り込んだ PL・確定の印・計画・履歴が消える。戻せない）。
drop function if exists public.pl_year(integer);
drop function if exists public.pl_put(jsonb, text, text, text, text, text);
drop function if exists public.pl_confirm(jsonb, text, text, text, text);
drop function if exists public.pl_plan_put(integer, jsonb, text, text, text, text, text);
drop function if exists public.pl_amounts(jsonb);
drop function if exists public.pl_by_ok(text, text, text);
drop function if exists public.pl_rec_ok(jsonb);   -- v1269 の直し（20270104090000）から
drop function if exists public.pl_put2(jsonb, text, text, text, text, text);
drop function if exists public.pl_confirm2(jsonb, text, text, text, text);
drop function if exists public.pl_plan_put2(integer, jsonb, integer, text, text, text, text, text);
-- drop table if exists public.pl_month_hist, public.pl_months, public.pl_confirms, public.pl_imports, public.pl_plan_hist, public.pl_plans;
-- （順番：履歴 → 本体）
