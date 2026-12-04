-- 読むだけ（2026-12-03 の supabase/migrations/20261225090000_sync_save_cost.sql を入れたあと）。何も書き換えない。
-- すべて OK なら入っています。NG があれば表をそのまま貼ってください（中身・キーの名前は出ません）。
-- 「印が今の中身と同じ」は全部の行の md5 を 1 回計算するので 1〜2 秒かかります。
with
f_idx as (select p.oid, p.prosecdef, pg_get_functiondef(p.oid) d from pg_proc p where p.oid = to_regprocedure('public.app_state_index(text[])')),
f_parts as (select pg_get_functiondef(p.oid) d from pg_proc p where p.oid = to_regprocedure('public.fp_parts(jsonb,jsonb)')),
trg as (select t.tgname, t.tgenabled, t.tgtype from pg_trigger t where t.tgrelid = 'public.app_state'::regclass and t.tgname = 'app_state_digest'),
dg as (select to_regclass('app_state_private.digest') as rel),
mism as (
  select count(*) filter (where d.key is null) as missing,
         count(*) filter (where d.key is not null and (d.at is distinct from s.updated_at or d.h is distinct from md5(s.value::text) or d.n is distinct from octet_length(s.value::text))) as differ
    from public.app_state s left join app_state_private.digest d on d.key = s.key),
extra as (select count(*) as n from app_state_private.digest d where not exists (select 1 from public.app_state s where s.key = d.key)),
idx as (select * from public.app_state_index(array['invoice_purchase_', 'lunch_photo_']::text[])),
base as (select key from public.app_state where left(key, 17) <> 'invoice_purchase_' and left(key, 12) <> 'lunch_photo_'),
-- 財務の保存の関数（この変更では触らない）。コメントと空白を除いた md5 が本番と同じか
-- 2026-12-04：3 つ（enforce 以外）は errcode を 40001 → PT409 にした（db/hotfix-20261204-fin-conflict-no-retry.sql）。
-- 下の 3 つの値はその後の本番。PT409 を 40001 に戻すと 12/3 の値（commit 05522dd7…・prepare df71a07c…・finish 9b3e1f13…）と同じになることを確かめた
fin as (
  select p.oid::regprocedure::text as f, md5(regexp_replace(regexp_replace(pg_get_functiondef(p.oid), '--[^\n]*', '', 'g'), '\s+', '', 'g')) as h
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where (n.nspname, p.proname) in (('public', 'financial_web_commit'), ('financial_web_private', 'prepare'), ('financial_web_private', 'finish'), ('financial_web_private', 'enforce'))),
fin_ok as (
  select count(*) filter (where (f, h) in (('financial_web_commit(uuid,text,text,jsonb,jsonb)', 'ee893b428887e63892e81a3df80d8e8f'),
                                            ('financial_web_private.prepare(uuid,text,text,jsonb,jsonb)', '916c7e0638e515ff5c8de587d646a792'),
                                            ('financial_web_private.finish(uuid)', '0436d5a03aba74397076a7acf26f668c'),
                                            ('financial_web_private.enforce()', '2c5910126d1bd8d0ed4dc4b8a76207f9'))) as same, count(*) as n from fin),
samples(o, nv, want) as (values
  ('{"a":1,"b":{"x":1},"c":null}'::jsonb, '{"a":1,"b":{"x":2},"d":0}'::jsonb, '["b","c","d"]'::jsonb),
  ('{"__st":"1","v":{"k":1}}'::jsonb, '{"__st":"1","v":{"k":2,"m":3}}'::jsonb, '["k","m"]'::jsonb),
  (null::jsonb, '{"z":1,"y":2}'::jsonb, '["y","z"]'::jsonb),
  ('[{"id":"1","q":1},{"id":"2"}]'::jsonb, '[{"id":"1","q":2},{"id":"3"}]'::jsonb, '["1","2","3"]'::jsonb),
  ('{"a":1}'::jsonb, '{"a":1}'::jsonb, '[]'::jsonb))
select '1 印の表 app_state_private.digest' as what, coalesce((select rel::text from dg), 'なし') as value,
       case when (select rel from dg) is not null then 'OK' else 'NG' end as ok
union all
select '2 見張り app_state_digest（AFTER 行ごと・挿入・更新・削除・有効）', coalesce((select tgenabled::text || ' / ' || tgtype::text from trg), 'なし'),
       case when (select count(*) from trg where tgenabled = 'O' and tgtype = 29) = 1 then 'OK' else 'NG' end
union all
select '3 印の無い行 / 中身と違う印 / 余分な印', (select missing::text || ' / ' || differ::text from mism) || ' / ' || (select n::text from extra),
       case when (select missing + differ from mism) = 0 and (select n from extra) = 0 then 'OK' else 'NG' end
union all
select '4 一覧は security invoker・印の表を読む', (select case when bool_or(prosecdef) then 'definer' else 'invoker' end from f_idx) || ' / ' ||
       (select (position('app_state_private.digest' in d) > 0)::text from f_idx),
       case when (select not bool_or(prosecdef) from f_idx) and (select position('app_state_private.digest' in d) > 0 from f_idx) then 'OK' else 'NG' end
union all
select '5 一覧の行の数 / app_state の行の数', (select count(*) from idx)::text || ' / ' || (select count(*) from base)::text,
       case when (select count(*) from idx) = (select count(*) from base) then 'OK' else 'NG' end
union all
select '6 一覧の印がその場の md5 と同じ（違う行の数）', (select count(*) from idx i join public.app_state s on s.key = i.key where i.h is distinct from md5(s.value::text) or i.n is distinct from octet_length(s.value::text))::text,
       case when (select count(*) from idx i join public.app_state s on s.key = i.key where i.h is distinct from md5(s.value::text) or i.n is distinct from octet_length(s.value::text)) = 0 then 'OK' else 'NG' end
union all
select '7 権限：anon は一覧を呼べる・印の表は読むだけ・RLS あり',
       has_function_privilege('anon', 'public.app_state_index(text[])', 'execute')::text || ' / ' ||
       has_table_privilege('anon', 'app_state_private.digest', 'select')::text || ' / ' ||
       (has_table_privilege('anon', 'app_state_private.digest', 'insert') or has_table_privilege('anon', 'app_state_private.digest', 'update') or has_table_privilege('anon', 'app_state_private.digest', 'delete'))::text || ' / ' ||
       (select relrowsecurity::text from pg_class where oid = 'app_state_private.digest'::regclass),
       case when has_function_privilege('anon', 'public.app_state_index(text[])', 'execute')
             and has_table_privilege('anon', 'app_state_private.digest', 'select')
             and not (has_table_privilege('anon', 'app_state_private.digest', 'insert') or has_table_privilege('anon', 'app_state_private.digest', 'update') or has_table_privilege('anon', 'app_state_private.digest', 'delete')
                      or has_table_privilege('authenticated', 'app_state_private.digest', 'insert') or has_table_privilege('authenticated', 'app_state_private.digest', 'update') or has_table_privilege('authenticated', 'app_state_private.digest', 'delete'))
             and (select relrowsecurity from pg_class where oid = 'app_state_private.digest'::regclass)
             and exists (select 1 from pg_policies where schemaname = 'app_state_private' and tablename = 'digest' and policyname = 'digest_read')
             and not has_function_privilege('anon', 'app_state_private.digest_write()', 'execute') then 'OK' else 'NG' end
union all
select '8 fp_parts：新しい形・anon は呼べない', (select (position('full join jsonb_each' in d) > 0)::text from f_parts) || ' / ' || has_function_privilege('anon', 'public.fp_parts(jsonb,jsonb)', 'execute')::text,
       case when (select position('full join jsonb_each' in d) > 0 from f_parts) and not has_function_privilege('anon', 'public.fp_parts(jsonb,jsonb)', 'execute') then 'OK' else 'NG' end
union all
select '9 fp_parts の答え（見本 5 つ）', (select count(*) filter (where public.fp_parts(o, nv) = want)::text || ' / 5' from samples),
       case when (select count(*) filter (where public.fp_parts(o, nv) = want) from samples) = 5 then 'OK' else 'NG' end
union all
select '10 財務の保存の関数は 2026-12-03 と同じ（4 つ）', (select same::text || ' / ' || n::text from fin_ok),
       case when (select same = 4 and n = 4 from fin_ok) then 'OK' else 'NG' end;
