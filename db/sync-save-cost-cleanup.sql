-- 印の表と見張りを消す（2026-12-03 の変更を戻したあと・使うときだけ）。1 つの取引・2 回流しても同じ。行（app_state）は触らない。
-- 先に db/sync-save-cost-rollback.sql を流しておく（一覧が印の表を読まない形に戻っていること）。戻していなければ何も変えずに止まる。
--
-- 順番が大事（Codex の再レビュー 12/3 の高 1）：
--   1. 先に app_state を一番強いロックで押さえる（drop trigger に要るのと同じ強さ）。
--      入れる SQL（migration）も最初に app_state を押さえるので、2 つは必ず 1 つずつ流れる。
--   2. 押さえたあとで「印の表を読む関数が無いか」を確かめる。押さえる前に確かめると、そのあいだに入れ直しが終わって
--      一覧が印の表を読む形に戻り、ここで表を消すと一覧が 42P01（表が無い）で動かなくなる。
--   3. 確かめに通ったら消す。
-- 押さえているあいだ（数ミリ秒）app_state の読み込みと書き込みは待つ。ロックを待つあいだ（長い読み込みが終わるまで）
-- あとから来た読み込み・書き込みも並んで待つ。だから待つのは 2 秒まで（待てなければ何も変えずに止まる）。
-- 空いている時間に流す。止まったら時間をおいてもう一度。接続を持ち続ける道具で止まったときは rollback; を流してから次へ。

begin;
set local lock_timeout = '2s';
lock table public.app_state in access exclusive mode;
do $$
declare
  readers text;
begin
  -- 印の表の見張り（digest_write）のほかに、印の表を読む関数があれば止まる（一覧 app_state_index が戻っていない・ほかの所が使い始めた）
  select string_agg(p.oid::regprocedure::text, ', ' order by p.oid::regprocedure::text) into readers
    from pg_proc p
   where position('app_state_private.digest' in p.prosrc) > 0
     and p.oid <> coalesce(to_regprocedure('app_state_private.digest_write()')::oid, 0::oid);
  if readers is not null then
    raise exception 'STOP: % still reads app_state_private.digest. Run db/sync-save-cost-rollback.sql first.', readers;
  end if;
end
$$;
drop trigger if exists app_state_digest on public.app_state;
drop function if exists app_state_private.digest_write();
drop table if exists app_state_private.digest;
drop schema if exists app_state_private;
commit;
