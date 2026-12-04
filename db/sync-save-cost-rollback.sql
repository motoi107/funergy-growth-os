-- 戻す（2026-12-03 の supabase/migrations/20261225090000_sync_save_cost.sql）。2 回流しても同じ。行（app_state）は触らない。
-- 戻したあとは前と同じ：一覧は毎回その場で md5 を計算し、fp_parts は項目ごとに引く。
-- 順番：一覧を前の形に戻す（印の表を読まなくする）→ 見張りを外す → 表・関数・スキーマを消す → fp_parts を前の形に戻す。

set local lock_timeout = '5s';

create or replace function public.app_state_index(p_skip_prefix text[] default '{}'::text[])
returns table(key text, updated_at timestamptz, h text, n integer)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select s.key::text,
         s.updated_at::timestamptz,
         md5(s.value::text),
         octet_length(s.value::text)
    from public.app_state s
   where not exists (
           select 1
             from unnest(coalesce(p_skip_prefix, '{}'::text[])) as p(x)
            where length(p.x) > 0 and left(s.key::text, length(p.x)) = p.x
         )
$$;
comment on function public.app_state_index(text[]) is
  'v1098: app_state の key・updated_at・md5(value::text)・バイト数（読むだけ）。アプリが変わった行だけを取るために使う。p_skip_prefix の接頭辞の行は返さない。';

drop trigger if exists app_state_digest on public.app_state;
drop function if exists app_state_private.digest_write();
drop table if exists app_state_private.digest;
drop schema if exists app_state_private;

create or replace function public.fp_parts(ov jsonb, nv jsonb) returns jsonb
language plpgsql immutable set search_path = public, pg_temp as $$
declare o jsonb := ov; n jsonb := nv; r jsonb;
begin
  if jsonb_typeof(o) = 'object' and o ->> '__st' = '1' and o ? 'v' then o := o -> 'v'; end if;
  if jsonb_typeof(n) = 'object' and n ->> '__st' = '1' and n ? 'v' then n := n -> 'v'; end if;
  if coalesce(pg_column_size(o), 0) + coalesce(pg_column_size(n), 0) > 1000000 then return null; end if;
  if (o is null or jsonb_typeof(o) = 'object') and (n is null or jsonb_typeof(n) = 'object') then
    select coalesce(jsonb_agg(x.k order by x.k), '[]'::jsonb) into r from (
      select u.k from (
        select e.key as k from jsonb_each(coalesce(o, '{}'::jsonb)) e
        union select e.key from jsonb_each(coalesce(n, '{}'::jsonb)) e
      ) u
      where (o -> u.k) is distinct from (n -> u.k)
      order by u.k limit 51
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
end $$;
