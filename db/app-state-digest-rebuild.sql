-- 印（app_state_private.digest）を作り直す。db/sync-save-cost-check.sql の 3 が NG のときだけ。
-- 見張りを止めて app_state を書いた（session_replication_role = replica・trigger の無効化・復元）あとに使う。
-- 作り直すあいだ（1〜2 秒）app_state への書き込みを待たせる（そのあいだの書き込みを取りこぼさないため）。読み込みは止めない。
-- 印が古くても一覧は updated_at が違えばその場で計算するので、アプリが古い中身を新しいと思うことはない。
-- 作り直しが要るのは「見張りを止めて、updated_at を変えずに中身だけ変えた」ときだけ。
begin;
set local lock_timeout = '5s';
lock table public.app_state in share row exclusive mode;
-- 押さえたあとで確かめる（片づけの SQL が先に流れて印の表が無ければ、何も変えずに止まる）
do $$ begin
  if to_regclass('app_state_private.digest') is null then
    raise exception 'STOP: app_state_private.digest does not exist (cleaned up, or the migration is not in). Nothing to rebuild.';
  end if;
end $$;
delete from app_state_private.digest;
insert into app_state_private.digest (key, at, h, n)
select s.key::text, s.updated_at, md5(s.value::text), octet_length(s.value::text) from public.app_state s;
commit;
