-- 2026-12-04 至急：ログインできない（全部の API が 504）の直し
-- 本番には 12/4 11:41 HST に Claude が入れた（Moto さんの OK・migration 履歴 20261204214103 financial_web_conflict_no_retry）。
-- 同じ中身：supabase/migrations/20261204214103_financial_web_conflict_no_retry.sql。詳しく：docs/FIN_CONFLICT_NO_RETRY_V1253_JA.md
--
-- 原因：売上・予算の保存（Web）の関数が「版の食い違い」などを SQLSTATE 40001 で返していた。
-- PostgREST は 40001 を serialization_failure として同じ取引を自動でやり直す。版がずれたままなので
-- 何度やり直しても同じエラーになり、1 回の保存が接続を 1 本ずっと使い続ける。
-- 12/4 11:17 HST から接続 10 本がすべてふさがり、ログインを含むほかの要求が時間切れ（504）になった。
--
-- 直し：Web の保存の 3 つの関数の errcode '40001' だけを 'PT409' に置き換える
-- （PostgREST はやり直さず HTTP 409 で返す）。ほかの中身は元の定義のまま（今の定義から置き換えて作り直す）。
-- iPhone 版の経路（native_*）と app_state の見張り（financial_web_private.enforce）は変えない。
--
-- 流すと、ふさがっている接続も次のやり直しで 409 になって空く（関数の定義は次の取引から使われる）。
-- 1 つの取引。どれかが合わなければ STOP で何も変えない。
do $fix$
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
    if strpos(d, 'errcode = ''40001''') = 0 then
      raise exception 'STOP: % has no errcode 40001', f;
    end if;
    if strpos(d, 'PT409') > 0 then
      raise exception 'STOP: % already has PT409', f;
    end if;
    execute replace(d, 'errcode = ''40001''', 'errcode = ''PT409''');
  end loop;
end
$fix$;

-- 確かめ（3 行とも ok_40001=0・ok_pt409>0 なら直っている）
select p.oid::regprocedure as fn,
       (select count(*) from regexp_matches(pg_get_functiondef(p.oid), 'errcode = ''40001''', 'g')) as ok_40001,
       (select count(*) from regexp_matches(pg_get_functiondef(p.oid), 'errcode = ''PT409''', 'g')) as ok_pt409
  from pg_proc p
 where p.oid in ('financial_web_private.prepare(uuid,text,text,jsonb,jsonb)'::regprocedure,
                 'public.financial_web_commit(uuid,text,text,jsonb,jsonb)'::regprocedure,
                 'financial_web_private.finish(uuid)'::regprocedure);
