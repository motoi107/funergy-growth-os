-- 印の表と見張りを消す（2026-12-03 の変更を戻したあと・使うときだけ）。1 つの取引・2 回流しても同じ。行（app_state）は触らない。
-- 先に db/sync-save-cost-rollback.sql を流しておく（一覧が印の表を読まない形に戻っていること）。戻していなければ何も変えずに止まる。
-- drop trigger は app_state の読み込みと書き込みを止める強いロックを取る。止まるのは数ミリ秒だが、ロックを待つあいだ
-- （長い読み込みが終わるまで）あとから来た読み込み・書き込みも並んで待つ。だから待つのは 2 秒まで（待てなければ何も変えずに止まる）。
-- 空いている時間に流す。止まったら時間をおいてもう一度。

begin;
set local lock_timeout = '2s';
do $$
begin
  if position('app_state_private.digest' in pg_get_functiondef('public.app_state_index(text[])'::regprocedure)) > 0 then
    raise exception 'STOP: app_state_index still reads app_state_private.digest. Run db/sync-save-cost-rollback.sql first.';
  end if;
end
$$;
drop trigger if exists app_state_digest on public.app_state;
drop function if exists app_state_private.digest_write();
drop table if exists app_state_private.digest;
drop schema if exists app_state_private;
commit;
