-- 2026-12-04（至急・ログインできない）：Web の売上・予算の保存が「版の食い違い」などを SQLSTATE 40001 で返していた。
-- PostgREST は 40001 を serialization_failure として同じ取引を自動でやり直すので、版がずれたままの保存は永久にやり直され、
-- 接続 10 本がふさがって全部の API が 504 になった（11:17〜11:41 HST）。
-- 3 つの関数の errcode '40001' だけを 'PT409'（PostgREST はやり直さず HTTP 409）に置き換える。ほかの中身は今の定義のまま。
-- 本番の migration 履歴（version 20261204214103・name financial_web_conflict_no_retry）と同じ中身。Claude が Moto さんの OK（12/4 11:4x HST）で入れた。
-- 関数の元の定義はこのリポジトリに無い。無い環境では regprocedure の変換で止まる（何も変えない）。
-- 確かめる・戻す：db/hotfix-20261204-fin-conflict-no-retry.sql の後半・db/hotfix-20261204-fin-conflict-no-retry-rollback.sql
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
