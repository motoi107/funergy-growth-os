-- v1269 の直し（Codex のレビュー #287・head 8793541・blocked）。20270103090000_pl_vault（本番の履歴 20261216194148 pl_vault）の上に足す。
-- 仕様：docs/PL_ANNUAL_UI117_JA.md の 14。表の中身は変えない（確定の印に ver の列を足すだけ・前からの行は 1）。
-- 1. 確定・暫定の切り替えは、画面が読んだ版と照らす：items に mver（その店月の PL の版）と cver（確定の印の版・無ければ 0）が要る。
--    1 つでも今の版と違えば、何も書かずに { ok:false, error:'stale', rows } を返す（関数 secure-state が 409 conflict にする）。
-- 2. 取り込む行の形を、欠けたキーでも断る（jsonb_typeof の答えが NULL のときに通っていた）。rec.c の sales・cogs・gp・payroll・opex・netop は数、netinc は数か null（Net Income の行の無いブック）。
--    1 つでも形が違えば何も書かない（取り込みの記録・PL・履歴とも）。
-- 3. 行に base（その店月の今の版・無ければ 0）を付けたときは、版が違えば書かない（stale）。端末の PL をサーバーへ送るときに使う（前からある行を置き換えない）。
-- 4. 確定を守る決まりは「確定の印があればそれ、無ければファイルの印」。画面で暫定に戻した月（確定の印 false）は暫定のファイルで置き換えられる。
--    確定のファイルで書いたら、暫定に戻した印（false）は外す（ファイルの確定に従う）。外したことは行の cleared に残る。
-- 5. 計画の形の確かめも、欠けたキーで通らないように。
-- 6. 読むとき、確定の印の版（ver）も返す。
-- 7. 書く関数の名前を変える（pl_put2・pl_confirm2・pl_plan_put2）。前の名前（pl_put・pl_confirm・pl_plan_put）は何も書かずに断る（pl_old_protocol）。
--    前の関数 secure-state（v22）に戻しても、版を確かめない書き込みは通らない。新しい関数を前の SQL につないでも、新しい名前が無いので何も書かない（404）（Codex #287 2d5fec6 の P1）。
-- 8. 取り込みの行の答えに、その店月の今の版（ver）を返す（端末が続けて取り込んだときの base に使う）。
-- 9. 計画は画面が読んだ版（base・無ければ 0）と照らす（違えば何も書かずに stale）。どの店にも KGI の数が 1 つ以上要る（空の計画で前の計画を置き換えない）。
--    2027 年からは until を受け取らない（予算は提出した予算だけ）。

alter table public.pl_confirms add column if not exists ver integer not null default 1;
grant delete on table public.pl_confirms to service_role;

-- 店 × 月の記録の形（取り込みと端末からの送り）
create or replace function public.pl_rec_ok(r jsonb) returns boolean
language sql immutable set search_path = public, pg_temp
as $$ select jsonb_typeof(r) is not distinct from 'object'
  and jsonb_typeof(r->'c') is not distinct from 'object'
  and (select bool_and(jsonb_typeof(r->'c'->k) is not distinct from 'number') from unnest(array['sales', 'cogs', 'gp', 'payroll', 'opex', 'netop']) as k)
  and (not ((r->'c') ? 'netinc') or jsonb_typeof(r->'c'->'netinc') in ('number', 'null'))
  and (not (r ? 'ln') or jsonb_typeof(r->'ln') is not distinct from 'array')
  and (not (r ? 'zero') or jsonb_typeof(r->'zero') is not distinct from 'boolean') $$;

-- 1 年分を読む（確定の印の版も）
create or replace function public.pl_year(p_year integer) returns jsonb
language plpgsql stable security invoker set search_path = public, pg_temp
as $$
declare y text;
begin
  if p_year is null or p_year < 2020 or p_year > 2100 then raise exception 'pl_bad_year' using errcode = '22023'; end if;
  y := p_year::text || '-%';
  return jsonb_build_object('ok', true, 'year', p_year, 'v', 2,
    'months', coalesce((select jsonb_agg(jsonb_build_object('store', store, 'ym', ym, 'rec', rec, 'prov', prov, 'ver', ver, 'file', file,
        'sha', sha, 'import_id', import_id, 'at', at, 'by', by_name, 'role', by_role) order by ym, store) from public.pl_months where ym like y), '[]'::jsonb),
    'confirms', coalesce((select jsonb_agg(jsonb_build_object('store', store, 'ym', ym, 'final', final, 'note', note, 'ver', ver, 'at', at, 'by', by_name, 'role', by_role)
        order by ym, store) from public.pl_confirms where ym like y), '[]'::jsonb),
    'plan', (select jsonb_build_object('data', data, 'ver', ver, 'file', file, 'sha', sha, 'at', at, 'by', by_name) from public.pl_plans where year = p_year),
    'imports', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'at', at, 'kind', kind, 'file', file, 'sha', sha, 'by', by_name, 'role', by_role, 'summary', summary)
        order by id desc) from (select * from public.pl_imports order by id desc limit 50) i), '[]'::jsonb),
    'years', coalesce((select jsonb_agg(v order by v) from (select distinct left(ym, 4)::integer v from public.pl_months
        union select year from public.pl_plans) yy), '[]'::jsonb));
end $$;

-- 取り込み。p_rows：[{ store, ym, prov, rec, base? }]（1〜400）。1 つでも形が違えば何も書かない。
-- 種類：new・same（金額も暫定の印も同じ）・kept（確定の月に暫定が来た＝書かない）・stale（base が今の版と違う＝書かない）・
--       p2f（暫定 → 確定）・finChg（確定のまま額が変わる）・provChg（暫定のまま変わる）
create or replace function public.pl_put2(p_rows jsonb, p_file text, p_sha text, p_by_emp text, p_by_name text, p_by_role text) returns jsonb
language plpgsql security invoker set search_path = public, pg_temp
as $$
declare
  it jsonb; s text; m text; pv boolean; r jsonb; bs integer;
  cur public.pl_months%rowtype; had boolean; cf boolean; hasc boolean; efin boolean; clr boolean;
  seen text[] := array[]::text[];
  t timestamptz := now();
  iid bigint; k text;
  out jsonb := '[]'::jsonb;
  cnt jsonb := jsonb_build_object('new', 0, 'same', 0, 'kept', 0, 'stale', 0, 'p2f', 0, 'finChg', 0, 'provChg', 0);
begin
  if p_rows is null or jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) < 1 or jsonb_array_length(p_rows) > 400 then
    raise exception 'pl_bad_rows' using errcode = '22023';
  end if;
  if coalesce(char_length(p_file), 0) > 200 then raise exception 'pl_bad_file' using errcode = '22023'; end if;
  if coalesce(p_sha, '') !~ '^([0-9a-f]{64})?$' then raise exception 'pl_bad_sha' using errcode = '22023'; end if;
  if not public.pl_by_ok(p_by_emp, p_by_name, p_by_role) then raise exception 'pl_bad_by' using errcode = '22023'; end if;
  for it in select value from jsonb_array_elements(p_rows) loop
    if jsonb_typeof(it) is distinct from 'object' or jsonb_typeof(it->'prov') is distinct from 'boolean' then
      raise exception 'pl_bad_row' using errcode = '22023';
    end if;
    s := it->>'store'; m := it->>'ym';
    if s is null or s !~ '^[A-Za-z0-9_-]{1,20}([+][A-Za-z0-9_-]{1,20}){0,3}$' or m is null or m !~ '^20[0-9]{2}-(0[1-9]|1[0-2])$' then
      raise exception 'pl_bad_key' using errcode = '22023';
    end if;
    if (s || '|' || m) = any(seen) then raise exception 'pl_dup_key' using errcode = '22023'; end if;
    seen := seen || (s || '|' || m);
    if octet_length((it->'rec')::text) > 300000 then raise exception 'pl_rec_too_large' using errcode = '22023'; end if;
    if not public.pl_rec_ok(it->'rec') then raise exception 'pl_bad_rec' using errcode = '22023'; end if;
    if it ? 'base' and (jsonb_typeof(it->'base') is distinct from 'number' or (it->>'base') !~ '^[0-9]{1,9}$') then
      raise exception 'pl_bad_base' using errcode = '22023';
    end if;
  end loop;
  perform pg_advisory_xact_lock(hashtext('funergy.pl_months'));
  insert into public.pl_imports (at, kind, file, sha, by_emp, by_name, by_role)
    values (t, 'pl', coalesce(p_file, ''), coalesce(p_sha, ''), p_by_emp, p_by_name, p_by_role) returning id into iid;
  for it in select value from jsonb_array_elements(p_rows) loop
    s := it->>'store'; m := it->>'ym'; pv := (it->>'prov')::boolean; r := it->'rec';
    bs := case when it ? 'base' then (it->>'base')::integer end;
    clr := false;
    select * into cur from public.pl_months where store = s and ym = m for update;
    had := found;
    select final into cf from public.pl_confirms where store = s and ym = m for update;
    hasc := found;
    if bs is not null and bs <> (case when had then cur.ver else 0 end) then
      k := 'stale';
    elsif not had then
      insert into public.pl_months (store, ym, rec, prov, ver, file, sha, import_id, at, by_emp, by_name, by_role)
        values (s, m, r, pv, 1, coalesce(p_file, ''), coalesce(p_sha, ''), iid, t, p_by_emp, p_by_name, p_by_role);
      k := 'new';
    else
      efin := case when hasc then cf else not cur.prov end;
      if public.pl_amounts(cur.rec) = public.pl_amounts(r) and cur.prov = pv then
        k := 'same';
      elsif pv and efin then
        k := 'kept';
      else
        insert into public.pl_month_hist (store, ym, ver, rec, prov, file, sha, import_id, at, by_name, by_role, replaced_at, replaced_by)
          values (cur.store, cur.ym, cur.ver, cur.rec, cur.prov, cur.file, cur.sha, cur.import_id, cur.at, cur.by_name, cur.by_role, t, iid);
        update public.pl_months set rec = r, prov = pv, ver = cur.ver + 1, file = coalesce(p_file, ''), sha = coalesce(p_sha, ''), import_id = iid, at = t,
          by_emp = p_by_emp, by_name = p_by_name, by_role = p_by_role where store = s and ym = m;
        k := case when not pv and not efin then 'p2f' when not pv then 'finChg' else 'provChg' end;
        if not pv and hasc and cf = false then
          delete from public.pl_confirms where store = s and ym = m;
          clr := true;
        end if;
      end if;
    end if;
    cnt := jsonb_set(cnt, array[k], to_jsonb((cnt->>k)::integer + 1));
    out := out || (jsonb_build_object('store', s, 'ym', m, 'kind', k,
                     'ver', case when k = 'new' then 1 when k in ('p2f', 'finChg', 'provChg') then cur.ver + 1 when had then cur.ver else 0 end)
                   || case when clr then jsonb_build_object('cleared', true) else '{}'::jsonb end);
  end loop;
  update public.pl_imports set summary = jsonb_build_object('counts', cnt, 'rows', out) where id = iid;
  return jsonb_build_object('ok', true, 'import_id', iid, 'at', t, 'counts', cnt, 'rows', out);
end $$;

-- 確定の印。p_items：[{ store, ym, final, mver, cver, note? }]（1〜200）。mver＝画面が読んだ PL の版、cver＝確定の印の版（無ければ 0）。
-- 1 つでも今の版と違えば何も書かない（{ ok:false, error:'stale', rows }）。同じなら書かない（same）。記録は pl_imports（kind confirm）
create or replace function public.pl_confirm2(p_items jsonb, p_reason text, p_by_emp text, p_by_name text, p_by_role text) returns jsonb
language plpgsql security invoker set search_path = public, pg_temp
as $$
declare
  it jsonb; s text; m text; f boolean; n text; cur public.pl_confirms%rowtype; had boolean; mv integer; cv integer;
  seen text[] := array[]::text[];
  t timestamptz := now(); iid bigint;
  out jsonb := '[]'::jsonb; bad jsonb := '[]'::jsonb; nsame integer := 0;
begin
  if p_items is null or jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) < 1 or jsonb_array_length(p_items) > 200 then
    raise exception 'pl_bad_items' using errcode = '22023';
  end if;
  if coalesce(char_length(p_reason), 0) > 300 then raise exception 'pl_bad_reason' using errcode = '22023'; end if;
  if not public.pl_by_ok(p_by_emp, p_by_name, p_by_role) then raise exception 'pl_bad_by' using errcode = '22023'; end if;
  for it in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(it) is distinct from 'object' or jsonb_typeof(it->'final') is distinct from 'boolean'
       or jsonb_typeof(it->'mver') is distinct from 'number' or (it->>'mver') !~ '^[1-9][0-9]{0,8}$'
       or jsonb_typeof(it->'cver') is distinct from 'number' or (it->>'cver') !~ '^[0-9]{1,9}$' then
      raise exception 'pl_bad_item' using errcode = '22023';
    end if;
    s := it->>'store'; m := it->>'ym';
    if s is null or s !~ '^[A-Za-z0-9_-]{1,20}([+][A-Za-z0-9_-]{1,20}){0,3}$' or m is null or m !~ '^20[0-9]{2}-(0[1-9]|1[0-2])$' then
      raise exception 'pl_bad_key' using errcode = '22023';
    end if;
    if (s || '|' || m) = any(seen) then raise exception 'pl_dup_key' using errcode = '22023'; end if;
    seen := seen || (s || '|' || m);
    if it ? 'note' and jsonb_typeof(it->'note') is distinct from 'string' then raise exception 'pl_bad_note' using errcode = '22023'; end if;
    if coalesce(char_length(it->>'note'), 0) > 300 then raise exception 'pl_bad_note' using errcode = '22023'; end if;
  end loop;
  perform pg_advisory_xact_lock(hashtext('funergy.pl_months'));
  -- 先に全部の版を照らす（1 つでも違えば何も書かない）
  for it in select value from jsonb_array_elements(p_items) loop
    s := it->>'store'; m := it->>'ym';
    select ver into mv from public.pl_months where store = s and ym = m;
    if not found then mv := 0; end if;
    select ver into cv from public.pl_confirms where store = s and ym = m;
    if not found then cv := 0; end if;
    if mv <> (it->>'mver')::integer or cv <> (it->>'cver')::integer then
      bad := bad || jsonb_build_object('store', s, 'ym', m, 'mver', mv, 'cver', cv);
    end if;
  end loop;
  if jsonb_array_length(bad) > 0 then
    return jsonb_build_object('ok', false, 'error', 'stale', 'rows', bad);
  end if;
  insert into public.pl_imports (at, kind, file, by_emp, by_name, by_role) values (t, 'confirm', '', p_by_emp, p_by_name, p_by_role) returning id into iid;
  for it in select value from jsonb_array_elements(p_items) loop
    s := it->>'store'; m := it->>'ym'; f := (it->>'final')::boolean; n := coalesce(it->>'note', coalesce(p_reason, ''));
    select * into cur from public.pl_confirms where store = s and ym = m for update;
    had := found;
    if had and cur.final = f and cur.note = n then
      nsame := nsame + 1;
      out := out || jsonb_build_object('store', s, 'ym', m, 'final', f, 'same', true, 'cver', cur.ver);
      continue;
    end if;
    if had then
      update public.pl_confirms set final = f, note = n, ver = cur.ver + 1, import_id = iid, at = t, by_emp = p_by_emp, by_name = p_by_name, by_role = p_by_role
        where store = s and ym = m;
    else
      insert into public.pl_confirms (store, ym, final, note, ver, import_id, at, by_emp, by_name, by_role) values (s, m, f, n, 1, iid, t, p_by_emp, p_by_name, p_by_role);
    end if;
    out := out || jsonb_build_object('store', s, 'ym', m, 'final', f, 'before', case when had then to_jsonb(cur.final) else null end,
      'cver', case when had then cur.ver + 1 else 1 end);
  end loop;
  update public.pl_imports set summary = jsonb_build_object('reason', coalesce(p_reason, ''), 'rows', out, 'same', nsame) where id = iid;
  return jsonb_build_object('ok', true, 'import_id', iid, 'at', t, 'rows', out, 'same', nsame);
end $$;

-- 計画。p_base＝画面が読んだその年の計画の版（無ければ 0）。違えば何も書かない（{ ok:false, error:'stale', ver }）。
-- 形の確かめで欠けたキーを通さない。どの店にも KGI の数が 1 つ以上（店のキーだけの計画で前の計画を空にしない）。2027 年からは until は null だけ
create or replace function public.pl_plan_put2(p_year integer, p_data jsonb, p_base integer, p_file text, p_sha text, p_by_emp text, p_by_name text, p_by_role text) returns jsonb
language plpgsql security invoker set search_path = public, pg_temp
as $$
declare
  st record; a jsonb; x jsonb; fld text;
  cur public.pl_plans%rowtype; had boolean; t timestamptz := now(); iid bigint; nst integer := 0;
begin
  if p_year is null or p_year < 2020 or p_year > 2100 then raise exception 'pl_bad_year' using errcode = '22023'; end if;
  if p_base is null or p_base < 0 then raise exception 'pl_bad_base' using errcode = '22023'; end if;
  if jsonb_typeof(p_data) is distinct from 'object' or jsonb_typeof(p_data->'stores') is distinct from 'object' then raise exception 'pl_bad_plan' using errcode = '22023'; end if;
  if octet_length(p_data::text) > 200000 then raise exception 'pl_plan_too_large' using errcode = '22023'; end if;
  if coalesce(char_length(p_file), 0) > 200 then raise exception 'pl_bad_file' using errcode = '22023'; end if;
  if coalesce(p_sha, '') !~ '^([0-9a-f]{64})?$' then raise exception 'pl_bad_sha' using errcode = '22023'; end if;
  if not public.pl_by_ok(p_by_emp, p_by_name, p_by_role) then raise exception 'pl_bad_by' using errcode = '22023'; end if;
  if p_data ? 'until' and jsonb_typeof(p_data->'until') is distinct from 'null'
     and (p_year >= 2027 or jsonb_typeof(p_data->'until') is distinct from 'string' or (p_data->>'until') !~ ('^' || p_year::text || '-(0[1-9]|1[0-2])$')) then
    raise exception 'pl_bad_until' using errcode = '22023';
  end if;
  for st in select e.key k, e.value v from jsonb_each(p_data->'stores') e loop
    nst := nst + 1;
    if st.k !~ '^[A-Za-z0-9_-]{1,20}([+][A-Za-z0-9_-]{1,20}){0,3}$' or jsonb_typeof(st.v) is distinct from 'object' then raise exception 'pl_bad_plan_store' using errcode = '22023'; end if;
    foreach fld in array array['kgi', 'fc', 'lab'] loop
      a := st.v->fld;
      if a is null then continue; end if;
      if jsonb_typeof(a) is distinct from 'array' or jsonb_array_length(a) <> 12 then raise exception 'pl_bad_plan_array' using errcode = '22023'; end if;
      for x in select value from jsonb_array_elements(a) loop
        if jsonb_typeof(x) not in ('number', 'null') then raise exception 'pl_bad_plan_value' using errcode = '22023'; end if;
        if jsonb_typeof(x) = 'number' and ((fld = 'kgi' and (x::text)::numeric < 0) or (fld <> 'kgi' and ((x::text)::numeric < 0 or (x::text)::numeric > 1))) then
          raise exception 'pl_bad_plan_value' using errcode = '22023';
        end if;
      end loop;
    end loop;
    if st.v ? 'annual' and jsonb_typeof(st.v->'annual') not in ('number', 'null') then raise exception 'pl_bad_plan_value' using errcode = '22023'; end if;
    if jsonb_typeof(st.v->'kgi') is distinct from 'array'
       or not exists (select 1 from jsonb_array_elements(st.v->'kgi') e where jsonb_typeof(e) = 'number') then
      raise exception 'pl_plan_store_empty' using errcode = '22023';
    end if;
  end loop;
  if nst < 1 or nst > 30 then raise exception 'pl_bad_plan' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtext('funergy.pl_months'));
  select * into cur from public.pl_plans where year = p_year for update;
  had := found;
  if had and cur.data = p_data then
    return jsonb_build_object('ok', true, 'same', true, 'ver', cur.ver, 'at', cur.at);
  end if;
  if p_base <> (case when had then cur.ver else 0 end) then
    return jsonb_build_object('ok', false, 'error', 'stale', 'ver', case when had then cur.ver else 0 end);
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

-- 前の名前は何も書かずに断る（前の関数 secure-state v22 から呼ばれても書かない）
create or replace function public.pl_put(p_rows jsonb, p_file text, p_sha text, p_by_emp text, p_by_name text, p_by_role text) returns jsonb
language plpgsql security invoker set search_path = public, pg_temp
as $$ begin raise exception 'pl_old_protocol' using errcode = '22023'; end $$;
create or replace function public.pl_confirm(p_items jsonb, p_reason text, p_by_emp text, p_by_name text, p_by_role text) returns jsonb
language plpgsql security invoker set search_path = public, pg_temp
as $$ begin raise exception 'pl_old_protocol' using errcode = '22023'; end $$;
create or replace function public.pl_plan_put(p_year integer, p_data jsonb, p_file text, p_sha text, p_by_emp text, p_by_name text, p_by_role text) returns jsonb
language plpgsql security invoker set search_path = public, pg_temp
as $$ begin raise exception 'pl_old_protocol' using errcode = '22023'; end $$;

revoke all on function public.pl_rec_ok(jsonb) from public, anon, authenticated;
revoke all on function public.pl_year(integer) from public, anon, authenticated;
revoke all on function public.pl_put(jsonb, text, text, text, text, text) from public, anon, authenticated;
revoke all on function public.pl_confirm(jsonb, text, text, text, text) from public, anon, authenticated;
revoke all on function public.pl_plan_put(integer, jsonb, text, text, text, text, text) from public, anon, authenticated;
revoke all on function public.pl_put2(jsonb, text, text, text, text, text) from public, anon, authenticated;
revoke all on function public.pl_confirm2(jsonb, text, text, text, text) from public, anon, authenticated;
revoke all on function public.pl_plan_put2(integer, jsonb, integer, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.pl_rec_ok(jsonb) to service_role;
grant execute on function public.pl_year(integer) to service_role;
grant execute on function public.pl_put(jsonb, text, text, text, text, text) to service_role;
grant execute on function public.pl_confirm(jsonb, text, text, text, text) to service_role;
grant execute on function public.pl_plan_put(integer, jsonb, text, text, text, text, text) to service_role;
grant execute on function public.pl_put2(jsonb, text, text, text, text, text) to service_role;
grant execute on function public.pl_confirm2(jsonb, text, text, text, text) to service_role;
grant execute on function public.pl_plan_put2(integer, jsonb, integer, text, text, text, text, text) to service_role;
