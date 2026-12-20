-- v1269（UI案117）：利益の入った会計 PL・確定の印・取込の履歴・経営数値計画書（年間 KGI と目標率）を、
-- CEO・GM だけが関数 secure-state を通して読み書きする表に置く（Moto さん 2026-12-16 の 7「はい 保存してください」）。仕様：docs/PL_ANNUAL_UI117_JA.md
-- ・表はブラウザの鍵（anon・authenticated）から見えない・書けない（RLS を入れて権限を外す）。サーバーの鍵（service_role）の関数だけが使う。
-- ・同じ店 × 月は置き換える（足し込まない）＝同じファイルをもう一度取り込んでも二重に数えない。前の中身は pl_month_hist に残す。
-- ・確定の店 × 月（ファイルの暫定の印が無い、または pl_confirms で確定）は、暫定の取り込みで上書きしない（kept）。
-- ・取り込み・確定・計画の保存は、それぞれ pl_imports に 1 行（だれ・いつ・ファイル名・中身の sha256・変わった店 × 月）。
-- ・金額は rec（アプリの pl_actual と同じ形・c はセント）のまま持つ。計画の数は元の精度のまま（丸めない）。

create table if not exists public.pl_months (
  store text not null,
  ym text not null,
  rec jsonb not null,
  prov boolean not null default false,
  ver integer not null default 1,
  file text not null default '',
  sha text not null default '',
  import_id bigint,
  at timestamptz not null default now(),
  by_emp text,
  by_name text,
  by_role text,
  primary key (store, ym),
  constraint pl_months_store check (store ~ '^[A-Za-z0-9_-]{1,20}([+][A-Za-z0-9_-]{1,20}){0,3}$'),
  constraint pl_months_ym check (ym ~ '^20[0-9]{2}-(0[1-9]|1[0-2])$'),
  constraint pl_months_rec check (jsonb_typeof(rec) = 'object')
);
create table if not exists public.pl_month_hist (
  id bigserial primary key,
  store text not null,
  ym text not null,
  ver integer not null,
  rec jsonb not null,
  prov boolean not null,
  file text not null default '',
  sha text not null default '',
  import_id bigint,
  at timestamptz,
  by_name text,
  by_role text,
  replaced_at timestamptz not null default now(),
  replaced_by bigint
);
create index if not exists pl_month_hist_key on public.pl_month_hist (store, ym, id desc);
create table if not exists public.pl_imports (
  id bigserial primary key,
  at timestamptz not null default now(),
  kind text not null,
  file text not null default '',
  sha text not null default '',
  by_emp text,
  by_name text,
  by_role text,
  summary jsonb not null default '{}'::jsonb,
  constraint pl_imports_kind check (kind in ('pl', 'plan', 'confirm'))
);
create table if not exists public.pl_confirms (
  store text not null,
  ym text not null,
  final boolean not null,
  note text not null default '',
  import_id bigint,
  at timestamptz not null default now(),
  by_emp text,
  by_name text,
  by_role text,
  primary key (store, ym),
  constraint pl_confirms_store check (store ~ '^[A-Za-z0-9_-]{1,20}([+][A-Za-z0-9_-]{1,20}){0,3}$'),
  constraint pl_confirms_ym check (ym ~ '^20[0-9]{2}-(0[1-9]|1[0-2])$')
);
create table if not exists public.pl_plans (
  year integer primary key,
  data jsonb not null,
  ver integer not null default 1,
  file text not null default '',
  sha text not null default '',
  import_id bigint,
  at timestamptz not null default now(),
  by_emp text,
  by_name text,
  by_role text,
  constraint pl_plans_year check (year between 2020 and 2100),
  constraint pl_plans_data check (jsonb_typeof(data) = 'object')
);
create table if not exists public.pl_plan_hist (
  id bigserial primary key,
  year integer not null,
  ver integer not null,
  data jsonb not null,
  file text not null default '',
  sha text not null default '',
  at timestamptz,
  by_name text,
  replaced_at timestamptz not null default now(),
  replaced_by bigint
);

alter table public.pl_months enable row level security;
alter table public.pl_month_hist enable row level security;
alter table public.pl_imports enable row level security;
alter table public.pl_confirms enable row level security;
alter table public.pl_plans enable row level security;
alter table public.pl_plan_hist enable row level security;
revoke all on table public.pl_months, public.pl_month_hist, public.pl_imports, public.pl_confirms, public.pl_plans, public.pl_plan_hist
  from public, anon, authenticated;
revoke all on sequence public.pl_month_hist_id_seq, public.pl_imports_id_seq, public.pl_plan_hist_id_seq from public, anon, authenticated;
grant select, insert, update on table public.pl_months, public.pl_confirms, public.pl_plans to service_role;
grant select, insert on table public.pl_month_hist, public.pl_imports, public.pl_plan_hist to service_role;
grant update on table public.pl_imports to service_role;
grant usage, select on sequence public.pl_month_hist_id_seq, public.pl_imports_id_seq, public.pl_plan_hist_id_seq to service_role;

-- だれが書いたかの形（関数 secure-state が確かめた人）
create or replace function public.pl_by_ok(p_by_emp text, p_by_name text, p_by_role text) returns boolean
language sql immutable set search_path = public, pg_temp
as $$ select coalesce(char_length(p_by_emp), 0) <= 64 and coalesce(char_length(p_by_name), 0) <= 120 and coalesce(char_length(p_by_role), 0) <= 20 $$;

-- 金額の部分（同じ PL の取り込み直しを「同じ」と見る）。取り込んだ時刻 imp・ファイル名 file・セルの場所 at は比べない
create or replace function public.pl_amounts(r jsonb) returns jsonb
language sql immutable set search_path = public, pg_temp
as $$ select r - 'imp' - 'file' - 'at' $$;

-- 1 年分を読む（その年の店 × 月の PL・確定の印・計画、新しい順に 50 件の履歴、データのある年）
create or replace function public.pl_year(p_year integer) returns jsonb
language plpgsql stable security invoker set search_path = public, pg_temp
as $$
declare y text;
begin
  if p_year is null or p_year < 2020 or p_year > 2100 then raise exception 'pl_bad_year' using errcode = '22023'; end if;
  y := p_year::text || '-%';
  return jsonb_build_object('ok', true, 'year', p_year,
    'months', coalesce((select jsonb_agg(jsonb_build_object('store', store, 'ym', ym, 'rec', rec, 'prov', prov, 'ver', ver, 'file', file,
        'sha', sha, 'import_id', import_id, 'at', at, 'by', by_name, 'role', by_role) order by ym, store) from public.pl_months where ym like y), '[]'::jsonb),
    'confirms', coalesce((select jsonb_agg(jsonb_build_object('store', store, 'ym', ym, 'final', final, 'note', note, 'at', at, 'by', by_name, 'role', by_role)
        order by ym, store) from public.pl_confirms where ym like y), '[]'::jsonb),
    'plan', (select jsonb_build_object('data', data, 'ver', ver, 'file', file, 'sha', sha, 'at', at, 'by', by_name) from public.pl_plans where year = p_year),
    'imports', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'at', at, 'kind', kind, 'file', file, 'sha', sha, 'by', by_name, 'role', by_role, 'summary', summary)
        order by id desc) from (select * from public.pl_imports order by id desc limit 50) i), '[]'::jsonb),
    'years', coalesce((select jsonb_agg(v order by v) from (select distinct left(ym, 4)::integer v from public.pl_months
        union select year from public.pl_plans) yy), '[]'::jsonb));
end $$;

-- 取り込み。p_rows：[{ store, ym, prov, rec }]（1〜400）。1 つでも形が違えば何も書かない。
-- 種類：new（初めて）・same（中身も暫定の印も同じ）・kept（確定の店 × 月に暫定が来た＝書かない）・p2f（暫定 → 確定）・finChg（確定で額が変わる）・provChg（暫定のまま変わる）
create or replace function public.pl_put(p_rows jsonb, p_file text, p_sha text, p_by_emp text, p_by_name text, p_by_role text) returns jsonb
language plpgsql security invoker set search_path = public, pg_temp
as $$
declare
  it jsonb; s text; m text; pv boolean; r jsonb;
  cur public.pl_months%rowtype; had boolean; conf boolean;
  seen text[] := array[]::text[];
  t timestamptz := now();
  iid bigint; k text;
  out jsonb := '[]'::jsonb;
  cnt jsonb := jsonb_build_object('new', 0, 'same', 0, 'kept', 0, 'p2f', 0, 'finChg', 0, 'provChg', 0);
begin
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) < 1 or jsonb_array_length(p_rows) > 400 then
    raise exception 'pl_bad_rows' using errcode = '22023';
  end if;
  if coalesce(char_length(p_file), 0) > 200 then raise exception 'pl_bad_file' using errcode = '22023'; end if;
  if coalesce(p_sha, '') !~ '^([0-9a-f]{64})?$' then raise exception 'pl_bad_sha' using errcode = '22023'; end if;
  if not public.pl_by_ok(p_by_emp, p_by_name, p_by_role) then raise exception 'pl_bad_by' using errcode = '22023'; end if;
  for it in select value from jsonb_array_elements(p_rows) loop
    if jsonb_typeof(it) <> 'object' or jsonb_typeof(it->'rec') <> 'object' or jsonb_typeof(it->'prov') <> 'boolean' then
      raise exception 'pl_bad_row' using errcode = '22023';
    end if;
    s := it->>'store'; m := it->>'ym';
    if s is null or s !~ '^[A-Za-z0-9_-]{1,20}([+][A-Za-z0-9_-]{1,20}){0,3}$' or m is null or m !~ '^20[0-9]{2}-(0[1-9]|1[0-2])$' then
      raise exception 'pl_bad_key' using errcode = '22023';
    end if;
    if (s || '|' || m) = any(seen) then raise exception 'pl_dup_key' using errcode = '22023'; end if;
    seen := seen || (s || '|' || m);
    if octet_length((it->'rec')::text) > 300000 then raise exception 'pl_rec_too_large' using errcode = '22023'; end if;
    if jsonb_typeof(it->'rec'->'c') <> 'object' or jsonb_typeof(it->'rec'->'c'->'sales') <> 'number' then
      raise exception 'pl_bad_rec' using errcode = '22023';
    end if;
  end loop;
  perform pg_advisory_xact_lock(hashtext('funergy.pl_months'));
  insert into public.pl_imports (at, kind, file, sha, by_emp, by_name, by_role)
    values (t, 'pl', coalesce(p_file, ''), coalesce(p_sha, ''), p_by_emp, p_by_name, p_by_role) returning id into iid;
  for it in select value from jsonb_array_elements(p_rows) loop
    s := it->>'store'; m := it->>'ym'; pv := (it->>'prov')::boolean; r := it->'rec';
    select * into cur from public.pl_months where store = s and ym = m for update;
    had := found;
    select coalesce((select final from public.pl_confirms where store = s and ym = m), false) into conf;
    if not had then
      insert into public.pl_months (store, ym, rec, prov, ver, file, sha, import_id, at, by_emp, by_name, by_role)
        values (s, m, r, pv, 1, coalesce(p_file, ''), coalesce(p_sha, ''), iid, t, p_by_emp, p_by_name, p_by_role);
      k := 'new';
    elsif public.pl_amounts(cur.rec) = public.pl_amounts(r) and cur.prov = pv then
      k := 'same';
    elsif pv and (not cur.prov or conf) then
      k := 'kept';
    else
      insert into public.pl_month_hist (store, ym, ver, rec, prov, file, sha, import_id, at, by_name, by_role, replaced_at, replaced_by)
        values (cur.store, cur.ym, cur.ver, cur.rec, cur.prov, cur.file, cur.sha, cur.import_id, cur.at, cur.by_name, cur.by_role, t, iid);
      update public.pl_months set rec = r, prov = pv, ver = cur.ver + 1, file = coalesce(p_file, ''), sha = coalesce(p_sha, ''), import_id = iid, at = t,
        by_emp = p_by_emp, by_name = p_by_name, by_role = p_by_role where store = s and ym = m;
      k := case when cur.prov and not pv then 'p2f' when not cur.prov then 'finChg' else 'provChg' end;
    end if;
    cnt := jsonb_set(cnt, array[k], to_jsonb((cnt->>k)::integer + 1));
    out := out || jsonb_build_object('store', s, 'ym', m, 'kind', k);
  end loop;
  update public.pl_imports set summary = jsonb_build_object('counts', cnt, 'rows', out) where id = iid;
  return jsonb_build_object('ok', true, 'import_id', iid, 'at', t, 'counts', cnt, 'rows', out);
end $$;

-- 確定の印。p_items：[{ store, ym, final, note }]（1〜200）。同じなら書かない（same）。記録は pl_imports（kind confirm）に before と after
create or replace function public.pl_confirm(p_items jsonb, p_reason text, p_by_emp text, p_by_name text, p_by_role text) returns jsonb
language plpgsql security invoker set search_path = public, pg_temp
as $$
declare
  it jsonb; s text; m text; f boolean; n text; cur public.pl_confirms%rowtype; had boolean;
  seen text[] := array[]::text[];
  t timestamptz := now(); iid bigint;
  out jsonb := '[]'::jsonb; nsame integer := 0;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) < 1 or jsonb_array_length(p_items) > 200 then
    raise exception 'pl_bad_items' using errcode = '22023';
  end if;
  if coalesce(char_length(p_reason), 0) > 300 then raise exception 'pl_bad_reason' using errcode = '22023'; end if;
  if not public.pl_by_ok(p_by_emp, p_by_name, p_by_role) then raise exception 'pl_bad_by' using errcode = '22023'; end if;
  for it in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(it) <> 'object' or jsonb_typeof(it->'final') <> 'boolean' then raise exception 'pl_bad_item' using errcode = '22023'; end if;
    s := it->>'store'; m := it->>'ym';
    if s is null or s !~ '^[A-Za-z0-9_-]{1,20}([+][A-Za-z0-9_-]{1,20}){0,3}$' or m is null or m !~ '^20[0-9]{2}-(0[1-9]|1[0-2])$' then
      raise exception 'pl_bad_key' using errcode = '22023';
    end if;
    if (s || '|' || m) = any(seen) then raise exception 'pl_dup_key' using errcode = '22023'; end if;
    seen := seen || (s || '|' || m);
    if coalesce(char_length(it->>'note'), 0) > 300 then raise exception 'pl_bad_note' using errcode = '22023'; end if;
  end loop;
  perform pg_advisory_xact_lock(hashtext('funergy.pl_months'));
  insert into public.pl_imports (at, kind, file, by_emp, by_name, by_role) values (t, 'confirm', '', p_by_emp, p_by_name, p_by_role) returning id into iid;
  for it in select value from jsonb_array_elements(p_items) loop
    s := it->>'store'; m := it->>'ym'; f := (it->>'final')::boolean; n := coalesce(it->>'note', coalesce(p_reason, ''));
    select * into cur from public.pl_confirms where store = s and ym = m for update;
    had := found;
    if had and cur.final = f and cur.note = n then
      nsame := nsame + 1;
      out := out || jsonb_build_object('store', s, 'ym', m, 'final', f, 'same', true);
      continue;
    end if;
    if had then
      update public.pl_confirms set final = f, note = n, import_id = iid, at = t, by_emp = p_by_emp, by_name = p_by_name, by_role = p_by_role
        where store = s and ym = m;
    else
      insert into public.pl_confirms (store, ym, final, note, import_id, at, by_emp, by_name, by_role) values (s, m, f, n, iid, t, p_by_emp, p_by_name, p_by_role);
    end if;
    out := out || jsonb_build_object('store', s, 'ym', m, 'final', f, 'before', case when had then to_jsonb(cur.final) else null end);
  end loop;
  update public.pl_imports set summary = jsonb_build_object('reason', coalesce(p_reason, ''), 'rows', out, 'same', nsame) where id = iid;
  return jsonb_build_object('ok', true, 'import_id', iid, 'at', t, 'rows', out, 'same', nsame);
end $$;

-- 計画（経営数値計画書の年間 KGI・月の売上目標・目標率）。p_data の形：
-- { stores: { <店>: { name, kgi:[12 個：数か null], annual:数か null, fc:[12 個：0〜1 か null], lab:[12 個：0〜1 か null] } },
--   until:'YYYY-MM'（この月までを KGI の予算にする）, total:{ h1, annual }, ref:{ f5 }, src:{ sheet, rows } }
create or replace function public.pl_plan_put(p_year integer, p_data jsonb, p_file text, p_sha text, p_by_emp text, p_by_name text, p_by_role text) returns jsonb
language plpgsql security invoker set search_path = public, pg_temp
as $$
declare
  st record; a jsonb; x jsonb; fld text;
  cur public.pl_plans%rowtype; had boolean; t timestamptz := now(); iid bigint; nst integer := 0;
begin
  if p_year is null or p_year < 2020 or p_year > 2100 then raise exception 'pl_bad_year' using errcode = '22023'; end if;
  if p_data is null or jsonb_typeof(p_data) <> 'object' or jsonb_typeof(p_data->'stores') <> 'object' then raise exception 'pl_bad_plan' using errcode = '22023'; end if;
  if octet_length(p_data::text) > 200000 then raise exception 'pl_plan_too_large' using errcode = '22023'; end if;
  if coalesce(char_length(p_file), 0) > 200 then raise exception 'pl_bad_file' using errcode = '22023'; end if;
  if coalesce(p_sha, '') !~ '^([0-9a-f]{64})?$' then raise exception 'pl_bad_sha' using errcode = '22023'; end if;
  if not public.pl_by_ok(p_by_emp, p_by_name, p_by_role) then raise exception 'pl_bad_by' using errcode = '22023'; end if;
  if p_data ? 'until' and (jsonb_typeof(p_data->'until') <> 'string' or (p_data->>'until') !~ ('^' || p_year::text || '-(0[1-9]|1[0-2])$')) then
    raise exception 'pl_bad_until' using errcode = '22023';
  end if;
  for st in select e.key k, e.value v from jsonb_each(p_data->'stores') e loop
    nst := nst + 1;
    if st.k !~ '^[A-Za-z0-9_-]{1,20}([+][A-Za-z0-9_-]{1,20}){0,3}$' or jsonb_typeof(st.v) <> 'object' then raise exception 'pl_bad_plan_store' using errcode = '22023'; end if;
    foreach fld in array array['kgi', 'fc', 'lab'] loop
      a := st.v->fld;
      if a is null then continue; end if;
      if jsonb_typeof(a) <> 'array' or jsonb_array_length(a) <> 12 then raise exception 'pl_bad_plan_array' using errcode = '22023'; end if;
      for x in select value from jsonb_array_elements(a) loop
        if jsonb_typeof(x) not in ('number', 'null') then raise exception 'pl_bad_plan_value' using errcode = '22023'; end if;
        if jsonb_typeof(x) = 'number' and ((fld = 'kgi' and (x::text)::numeric < 0) or (fld <> 'kgi' and ((x::text)::numeric < 0 or (x::text)::numeric > 1))) then
          raise exception 'pl_bad_plan_value' using errcode = '22023';
        end if;
      end loop;
    end loop;
    if st.v ? 'annual' and jsonb_typeof(st.v->'annual') not in ('number', 'null') then raise exception 'pl_bad_plan_value' using errcode = '22023'; end if;
  end loop;
  if nst < 1 or nst > 30 then raise exception 'pl_bad_plan' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtext('funergy.pl_months'));
  select * into cur from public.pl_plans where year = p_year for update;
  had := found;
  if had and cur.data = p_data then
    return jsonb_build_object('ok', true, 'same', true, 'ver', cur.ver, 'at', cur.at);
  end if;
  insert into public.pl_imports (at, kind, file, sha, by_emp, by_name, by_role, summary)
    values (t, 'plan', coalesce(p_file, ''), coalesce(p_sha, ''), p_by_emp, p_by_name, p_by_role,
            jsonb_build_object('year', p_year, 'stores', nst, 'before', case when had then cur.ver else null end)) returning id into iid;
  if had then
    insert into public.pl_plan_hist (year, ver, data, file, sha, at, by_name, replaced_at, replaced_by)
      values (cur.year, cur.ver, cur.data, cur.file, cur.sha, cur.at, cur.by_name, t, iid);
    update public.pl_plans set data = p_data, ver = cur.ver + 1, file = coalesce(p_file, ''), sha = coalesce(p_sha, ''), import_id = iid, at = t,
      by_emp = p_by_emp, by_name = p_by_name, by_role = p_by_role where year = p_year;
  else
    insert into public.pl_plans (year, data, ver, file, sha, import_id, at, by_emp, by_name, by_role)
      values (p_year, p_data, 1, coalesce(p_file, ''), coalesce(p_sha, ''), iid, t, p_by_emp, p_by_name, p_by_role);
  end if;
  return jsonb_build_object('ok', true, 'import_id', iid, 'ver', case when had then cur.ver + 1 else 1 end, 'at', t);
end $$;

comment on table public.pl_months is 'v1269: 店 × 月の会計 PL（利益・科目の行を含む・アプリの pl_actual と同じ形）。CEO・GM だけが関数 secure-state を通して読み書きする';
comment on table public.pl_confirms is 'v1269: 店 × 月の確定の印（Moto さん 12/16 の 1：1〜11 月を確定として扱う）';
comment on table public.pl_plans is 'v1269: 経営数値計画書（年間 KGI・月の売上目標・目標率）。元の精度のまま';
comment on table public.pl_imports is 'v1269: 取り込み・確定・計画の保存の履歴（だれ・いつ・ファイル名・sha256・変わった店 × 月）';

revoke all on function public.pl_by_ok(text, text, text) from public, anon, authenticated;
revoke all on function public.pl_amounts(jsonb) from public, anon, authenticated;
revoke all on function public.pl_year(integer) from public, anon, authenticated;
revoke all on function public.pl_put(jsonb, text, text, text, text, text) from public, anon, authenticated;
revoke all on function public.pl_confirm(jsonb, text, text, text, text) from public, anon, authenticated;
revoke all on function public.pl_plan_put(integer, jsonb, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.pl_by_ok(text, text, text) to service_role;
grant execute on function public.pl_amounts(jsonb) to service_role;
grant execute on function public.pl_year(integer) to service_role;
grant execute on function public.pl_put(jsonb, text, text, text, text, text) to service_role;
grant execute on function public.pl_confirm(jsonb, text, text, text, text) to service_role;
grant execute on function public.pl_plan_put(integer, jsonb, text, text, text, text, text) to service_role;
