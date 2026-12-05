-- 戻す（2026-12-04 の hotfix-20261204-fin-conflict-no-retry.sql を元に戻す）
-- 3 つの関数の errcode 'PT409' を '40001' に戻す。ほかの中身は変えない。
-- 注意：戻すと、版の食い違いのたびに PostgREST が同じ取引をやり直し続ける元の問題も戻る。
do $undo$
declare
  f regprocedure;
  d text;
begin
  foreach f in array array[
    'financial_web_private.prepare(uuid,text,text,jsonb,jsonb)'::regprocedure,
    'public.financial_web_commit(uuid,text,text,jsonb,jsonb)'::regprocedure,
    'financial_web_private.finish(uuid)'::regprocedure
  ] loop
    d := pg_catalog.pg_get_functiondef(f);
    if strpos(d, 'errcode = ''PT409''') = 0 then
      raise exception 'STOP: % has no errcode PT409', f;
    end if;
    execute replace(d, 'errcode = ''PT409''', 'errcode = ''40001''');
  end loop;
end
$undo$;
