-- 至急の応急処置（hotfix-20261204-fin-conflict-no-retry.sql を流したあと、まだ接続がふさがっているときだけ）
-- financial_web_commit をやり直し続けている PostgREST の接続を切る。PostgREST はすぐに接続を作り直す。
-- 切られた保存は書かれない（取引ごと取り消し）。端末の入力は残り、アプリが間をあけて確かめ直す。
-- 関数を直す前にこれだけ流しても、同じ端末が送り直すとまたふさがる。
select pid, pg_terminate_backend(pid) as stopped
  from pg_stat_activity
 where usename = 'authenticator'
   and application_name = 'postgrest'
   and query like '%financial_web_commit%'
   and state <> 'idle';
