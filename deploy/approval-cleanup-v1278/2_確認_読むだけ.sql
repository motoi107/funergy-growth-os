-- 読むだけ。1_ を入れたあと。全部 true なら正しく入っている（中身の指紋は 1_ の SQL から作った）
with f(name, md5) as (values
 ('ar_bulk','1fe7a6eb4789f099999086f7ee6a8a59'),
 ('pe_in_scope','706440207c14163cf74ba571b15d7fcc'),
 ('wr_act','cbaf06b341375ef0582de3678949ea7f'),
 ('wr_act_v1','97b103883b4fe1546feac96370f91bfa'),
 ('wr_bg_days','f051a82eb379bf9cf25ddccd6bd67cfd'),
 ('wr_bg_info','a9c780b0d6d142752ccf5465bf0affbb'),
 ('wr_bg_num','ac7868b6937e8c70b224ce418e048488'),
 ('wr_budget_commit','b05a59a51689eb87e0deeeeb9452038c'),
 ('wr_budget_retry','458156445ec639c1c9b36682221a7efb'),
 ('wr_budget_write','029d8e2eb3d84fd7ecec92e399a3c431'),
 ('wr_ftm_apply','64583a365729684351a0f48df4f7a22b'),
 ('wr_ftm_auto_open','c4db658e833d3957bf31624636e6b727'),
 ('wr_ftm_notices','4a7732cdbbedf080107f07fbd4900841'),
 ('wr_ftm_skip_check','40f24f6a2b7f16fac10d31a08707372d'),
 ('wr_ftm_withdraw','73f324bc0110cb37d7770f437f56201a'),
 ('wr_lane','178329e8c79318bdfb5d8992f56f69de'),
 ('wr_list','f1efb0569d6e3779f928c4de71b09ffc'),
 ('wr_row','6b4b408858ed9e97b43732d8b1d6d739'),
 ('wr_stage','0e142d82827cc37acfec7463251cb633')
), p as (select x.proname, md5(x.prosrc) m, x.prosecdef, has_function_privilege('anon', x.oid, 'execute') an, has_function_privilege('authenticated', x.oid, 'execute') au,
  has_function_privilege('service_role', x.oid, 'execute') sr from pg_proc x join pg_namespace n on n.oid = x.pronamespace where n.nspname = 'public')
select '1 関数の中身が 1_ の SQL と同じ' as what, (select count(*) from f join p on p.proname = f.name and p.m = f.md5) = (select count(*) from f) as ok
union all select '2 呼べるのはサーバーの鍵だけ', not exists (select 1 from f join p on p.proname = f.name where p.an or p.au or not p.sr or p.prosecdef)
union all select '3 記録の表は公開の鍵で読めない・書けない', not has_table_privilege('anon', 'public.wr_settled', 'select') and not has_table_privilege('authenticated', 'public.wr_settled', 'select')
  and not has_table_privilege('anon', 'public.wr_settled', 'insert') and (select relrowsecurity from pg_class where oid = 'public.wr_settled'::regclass)
union all select '4 SQL の段', (public.wr_stage('{}'::jsonb)->>'stage')::int = 10
union all select '5 予算の保存の守りはそのまま', (select bool_and(enabled) from financial_web_private.protected_keys)
order by 1;
