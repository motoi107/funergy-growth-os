-- 2026-12-03（財務の保存・同期のタイムアウト）：同期の一覧と「変わった項目」の計算を軽くする。読み書きの決まりは変えない。
-- 調べたこと：docs/FIN_SYNC_TIMEOUT_JA.md。
--
-- ① app_state_index（v1098）は呼ばれるたびに全部の行（本番 958 行・約 28MB）の value を文字にして md5 を計算していた。
--    1 回の同期でアプリから 1 回・secure-state から 2 回呼ばれ、1 回 0.8〜1.4 秒（混んでいると 3 秒を超えて 57014）。
--    → 書いたときに 1 回だけ印（md5(value::text)・バイト数）を作って app_state_private.digest に置き、一覧はそれを読む。
--      返す印・行・列・権限は今までと同じ（md5(value::text)・octet_length(value::text)）。端末に記録してある印もそのまま使える。
--      印が無い行・印を作ったあとに updated_at が変わった行は、今までどおりその場で計算する（見張りを外して書いた行でも違う印を返さない）。
-- ② fp_parts（v1151・変わった項目の記録）は、オブジェクトの値で項目ごとに (o -> k) と (n -> k) を引いていた。
--    o・n は大きな値（daily_actuals_*：350 日分・約 240KB）だと圧縮されたまま渡り、項目を引くたびに全体を解いていた（2 × 350 回）。
--    → jsonb_each を両方 1 回ずつ並べて比べる（同じ答え：項目の名前の並び・最大 51・null の扱い）。
--
-- 変えないもの：財務の保存（financial_web_commit・prepare・finish・enforce）・版の照らし合わせ・監査の記録（ledger）・
--   app_state の RLS・ほかの見張り（trigger）・「変わった」の合図（sync_signal・change_log）の書き方・アプリ・関数。
--
-- 入れ方（Codex の事前レビュー 12/3 の 3）：ファイル全体が 1 つの取引（begin … commit）。途中で止まれば何も変わらない。
--   app_state には「書き込みだけを待たせる」ロック（share row exclusive）しか取らない＝読み込み・同期の一覧は止まらない。
--   drop trigger・drop policy・RLS の切り替えは使わない（app_state・印の表の読み込みまで止める強いロックになる）。
--   見張りは create or replace trigger（書き込みを待たせるだけ）。印の表の RLS と決まりは、無いときだけ作る。
--   印を作り直すのは、印が無い行と updated_at が違う行だけ（初めて入れるときは全部の行で 1〜2 秒。流し直しはほぼ 0 行）。
-- 2 回流しても同じ。戻すとき：db/sync-save-cost-rollback.sql（読み込み・書き込みとも止めない）。
--   印の表と見張りを消すのは db/sync-save-cost-cleanup.sql（空いている時間に・数ミリ秒だけ app_state を止める）。
-- 確かめ：db/sync-save-cost-check.sql（読むだけ）。

begin;
set local lock_timeout = '5s';   -- 書き込みが終わるのを最大 5 秒待つ。待てなければ止まる（何も変わらない・もう一度流せばよい）
-- 書き込みだけを待たせる（読み込みは通す）。この取引のあいだの書き込みを取りこぼさないため、最初に 1 回だけ取る
lock table public.app_state in share row exclusive mode;

-- ---------------------------------------------------------------- ① 印の表
create schema if not exists app_state_private;
revoke all on schema app_state_private from public;
grant usage on schema app_state_private to anon, authenticated, service_role;

create table if not exists app_state_private.digest (
  key text primary key,
  at  timestamptz,   -- 印を作ったときの app_state.updated_at（違えば一覧はその場で計算する）
  h   text,          -- md5(value::text)（value が null なら null：今までの一覧と同じ）
  n   integer        -- octet_length(value::text)
);
comment on table app_state_private.digest is
  '2026-12-03: app_state の印（md5(value::text)・バイト数）。app_state の見張り app_state_digest だけが書く。app_state_index が読む。';

revoke all on app_state_private.digest from public, anon, authenticated, service_role;
grant select on app_state_private.digest to anon, authenticated, service_role;
-- RLS と決まりは無いときだけ（あるときに触ると印の表の読み込みまで止める）。
-- 印は、その人が app_state で見られる行の分だけ（app_state の RLS をそのまま使う。秘密の行の印は anon に見えない）
do $$
begin
  if not (select relrowsecurity from pg_class where oid = 'app_state_private.digest'::regclass) then
    alter table app_state_private.digest enable row level security;
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'app_state_private' and tablename = 'digest' and policyname = 'digest_read') then
    create policy digest_read on app_state_private.digest for select to anon, authenticated
      using (exists (select 1 from public.app_state s where s.key = digest.key));
  end if;
end
$$;

create or replace function app_state_private.digest_write() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    delete from app_state_private.digest d where d.key = old.key::text;
    return null;
  end if;
  if tg_op = 'UPDATE' and old.key is distinct from new.key then
    delete from app_state_private.digest d where d.key = old.key::text;
  end if;
  insert into app_state_private.digest as d (key, at, h, n)
    values (new.key::text, new.updated_at, md5(new.value::text), octet_length(new.value::text))
  on conflict (key) do update set at = excluded.at, h = excluded.h, n = excluded.n;
  return null;
end
$$;
revoke all on function app_state_private.digest_write() from public, anon, authenticated, service_role;

-- 見張り：create or replace（drop はしない＝読み込みを止めない）
create or replace trigger app_state_digest after insert or update or delete on public.app_state
  for each row execute function app_state_private.digest_write();

-- 印の無い行・updated_at が違う行だけ作る（書き込みは上のロックで止めているので、あいだの書き込みを取りこぼさない）
insert into app_state_private.digest as d (key, at, h, n)
select s.key::text, s.updated_at, md5(s.value::text), octet_length(s.value::text)
  from public.app_state s
  left join app_state_private.digest x on x.key = s.key::text
 where x.key is null or x.at is distinct from s.updated_at
on conflict (key) do update set at = excluded.at, h = excluded.h, n = excluded.n;
delete from app_state_private.digest d where not exists (select 1 from public.app_state s where s.key = d.key);

-- ---------------------------------------------------------------- ① 一覧（形・権限・security invoker は今までどおり）
create or replace function public.app_state_index(p_skip_prefix text[] default '{}'::text[])
returns table(key text, updated_at timestamptz, h text, n integer)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select s.key::text,
         s.updated_at::timestamptz,
         case when d.key is not null and d.at is not distinct from s.updated_at then d.h else md5(s.value::text) end,
         case when d.key is not null and d.at is not distinct from s.updated_at then d.n else octet_length(s.value::text) end
    from public.app_state s
    left join app_state_private.digest d on d.key = s.key::text
   where not exists (
           select 1
             from unnest(coalesce(p_skip_prefix, '{}'::text[])) as p(x)
            where length(p.x) > 0 and left(s.key::text, length(p.x)) = p.x
         )
$$;
comment on function public.app_state_index(text[]) is
  'v1098 / 2026-12-03: app_state の key・updated_at・md5(value::text)・バイト数（読むだけ）。印は app_state_private.digest から（無い・古い行はその場で計算）。p_skip_prefix の接頭辞の行は返さない。';
grant execute on function public.app_state_index(text[]) to anon, authenticated, service_role;

-- ---------------------------------------------------------------- ② 変わった項目（答えは今までと同じ）
create or replace function public.fp_parts(ov jsonb, nv jsonb) returns jsonb
language plpgsql
immutable
set search_path = public, pg_temp
as $$
declare o jsonb := ov; n jsonb := nv; r jsonb;
begin
  if jsonb_typeof(o) = 'object' and o ->> '__st' = '1' and o ? 'v' then o := o -> 'v'; end if;
  if jsonb_typeof(n) = 'object' and n ->> '__st' = '1' and n ? 'v' then n := n -> 'v'; end if;
  if coalesce(pg_column_size(o), 0) + coalesce(pg_column_size(n), 0) > 1000000 then return null; end if;
  if (o is null or jsonb_typeof(o) = 'object') and (n is null or jsonb_typeof(n) = 'object') then
    -- 2026-12-03：項目ごとに o -> k・n -> k を引かない（大きな値だと引くたびに全体を解いていた）。両方を 1 回ずつ並べて比べる
    select coalesce(jsonb_agg(x.k order by x.k), '[]'::jsonb) into r from (
      select coalesce(a.key, b.key) as k
        from jsonb_each(coalesce(o, '{}'::jsonb)) a
        full join jsonb_each(coalesce(n, '{}'::jsonb)) b on a.key = b.key
       where a.value is distinct from b.value
       order by 1 limit 51
    ) x;
    return r;
  end if;
  if (o is null or jsonb_typeof(o) = 'array') and (n is null or jsonb_typeof(n) = 'array') then
    select coalesce(jsonb_agg(x.id order by x.id), '[]'::jsonb) into r from (
      select coalesce(a.id, b.id) as id
      from (select coalesce(e ->> 'id', e ->> 'code', e ->> 'key', e ->> 'aid') as id, e from jsonb_array_elements(coalesce(o, '[]'::jsonb)) e) a
      full join (select coalesce(e ->> 'id', e ->> 'code', e ->> 'key', e ->> 'aid') as id, e from jsonb_array_elements(coalesce(n, '[]'::jsonb)) e) b on a.id = b.id
      where coalesce(a.id, b.id) is not null and a.e is distinct from b.e
      group by 1 order by 1 limit 51
    ) x;
    return r;
  end if;
  return '[]'::jsonb;
end
$$;
-- 権限は v1151 と同じ（アプリの鍵では呼べない。create or replace は今の権限を残すが、念のため）
revoke all on function public.fp_parts(jsonb, jsonb) from public, anon, authenticated;

commit;
