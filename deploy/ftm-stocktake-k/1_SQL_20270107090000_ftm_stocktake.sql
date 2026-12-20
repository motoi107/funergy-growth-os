-- FTM の棚卸し（先行は Totoya Kaimuki・F04-K）。仕様：docs/FTM_STOCKTAKE_JA.md。
-- FTM のサーバーが送るスタッフの実在庫を、同じ棚卸しの月の下書き（inv_count_<店>_<年月>）に 1 回だけ反映し、
-- 責任者の操作で今の確定（画面の saveInventory と同じ計算・同じ保存先）をする。
--
-- 入れても何も動かない：窓口（settings.enabled）も FTM からの確定（settings.finalize_on）も false で入る。
-- 書くのは自分のスキーマ ftm_stocktake の表と、app_state の 3 種類の行だけ：
--   inv_count_<店>_<年月>     反映するセル（<コード>:f / <コード>:r。分けない店は <コード>）と、その _at だけ（端末の合流 mergeInvByKey と同じ形）
--   spl_inv_hist_<店>_<年月>  確定の 1 件（まだ確定していない月だけ）
--   fc_monthly_<店>_<年月>    確定と同じ期末（endInv）と記録（画面の確定と同じ）
-- 価格・食材マスター・店の対象品・前倒し（inv_unlock）・確定済みの月・前の月の記録は読むだけ。
-- 呼べるのは service_role だけ（関数 ftm-stocktake。FTM のサーバーだけが呼ぶ）。ブラウザの鍵では読めない・呼べない。

-- 前提：申請の SQL（呼んだ人を決める public.wr_actor）と経費の申請の権限（事務Crew を決める public.wr_exp_crew）。無ければ何も作らずに止める。
do $$
begin
 if to_regprocedure('public.wr_actor(jsonb)') is null or to_regprocedure('public.wr_exp_crew(text,text)') is null then
  raise exception 'STOP: 先に申請の SQL（public.wr_actor）と 20261204090000_wr_exp_grants.sql（public.wr_exp_crew）を流してください。何も変えていません。';
 end if;
end $$;

create schema if not exists ftm_stocktake;
revoke all on schema ftm_stocktake from public;
do $$ begin
 if exists (select 1 from pg_roles where rolname = 'anon') then execute 'revoke all on schema ftm_stocktake from anon'; end if;
 if exists (select 1 from pg_roles where rolname = 'authenticated') then execute 'revoke all on schema ftm_stocktake from authenticated'; end if;
end $$;
grant usage on schema ftm_stocktake to service_role;

-- 設定（1 行）。enabled：窓口を開く。finalize_on：FTM からの確定を受け付ける（反映を確かめてから別に入れる）。stores：先行する店。
create table if not exists ftm_stocktake.settings(
 id integer primary key default 1 check (id = 1),
 enabled boolean not null default false,
 finalize_on boolean not null default false,
 stores text[] not null default array['F04-K']::text[],
 updated_at timestamptz not null default now(),
 updated_by text
);
insert into ftm_stocktake.settings(id) values (1) on conflict (id) do nothing;

-- 店の置き場の区分（責任者の承認）：置き場 → 'f'（冷凍）・'r'（冷蔵）・'none'（棚卸しの外）。冷凍／冷蔵に分けて入れる店（F04-K）で使う。
create table if not exists ftm_stocktake.store_cfg(
 store_id text primary key,
 buckets jsonb not null default '{}'::jsonb,
 version integer not null default 0,
 by_emp text, by_name text, at timestamptz
);

-- 紐づけ（店ごと）。紐づけ・換算・品目ごとの区分は承認を別々に持つ（だれが・いつ・版）。
--  kind：link（Funergy＋ の品に紐づける）／order_only（発注専用＝棚卸しに入れない）／stocktake_add（棚卸しへ追加＝Funergy＋ に品を作るまで保留）
--        plus_direct（FTM の「棚卸し専用」で Funergy＋ の品を直接数える。item_id は 'plus:<コード>'・単位は Funergy＋ のまま）
create table if not exists ftm_stocktake.mappings(
 store_id text not null,
 item_id text not null,
 kind text not null check (kind in ('link', 'order_only', 'stocktake_add', 'plus_direct')),
 plus_code bigint,
 ftm_vendor text, ftm_name text, ftm_unit text,
 plus_fp text,
 link_by text, link_by_name text, link_at timestamptz,
 factor numeric check (factor is null or factor > 0),
 factor_ftm_unit text, factor_plus_unit text,
 factor_by text, factor_by_name text, factor_at timestamptz,
 buckets jsonb not null default '{}'::jsonb,
 buckets_by text, buckets_by_name text, buckets_at timestamptz,
 version integer not null default 1,
 updated_at timestamptz not null default now(),
 primary key (store_id, item_id),
 check (kind not in ('link', 'plus_direct') or plus_code is not null)
);
create table if not exists ftm_stocktake.mapping_log(
 id bigserial primary key, at timestamptz not null default now(), store_id text, item_id text,
 before jsonb, after jsonb, by_emp text, by_name text, event_id text
);

-- 棚卸しのセッション（店 × 月に開いているのは 1 つ）。as_of はサーバーの時刻。layout：FTM の商品 → その品を数える置き場（並べて重なりを除いた形）。
-- layout_version：構成の版。開いたあとに構成を変えるのは責任者の layout（版つき）だけ（open をもう一度送っても変わらない）。
-- state：open → finalized（確定・ここで終わり）か closed（確定する前の中止）。
create table if not exists ftm_stocktake.sessions(
 session_id text primary key,
 store_id text not null,
 ym text not null,
 as_of timestamptz not null,
 layout jsonb not null default '{}'::jsonb,
 layout_version integer not null default 1,
 state text not null default 'open' check (state in ('open', 'finalized', 'closed')),
 opened_by text, opened_by_name text, opened_at timestamptz not null default now(),
 finalized_at timestamptz, finalized_by text, finalize_event text,
 closed_at timestamptz, closed_by text, close_note text
);
alter table ftm_stocktake.sessions add column if not exists layout_version integer not null default 1;
create unique index if not exists ftm_stocktake_sessions_open on ftm_stocktake.sessions(store_id, ym) where state = 'open';

-- FTM の実測（セッション × 商品 × 置き場の最新）。qty は FTM の単位のまま（換算は承認した係数で毎回）。null は未計数（0 は数）。
create table if not exists ftm_stocktake.counts(
 session_id text not null references ftm_stocktake.sessions(session_id),
 item_id text not null,
 location_id text not null,
 qty numeric,
 unit text,
 bucket text check (bucket is null or bucket in ('f', 'r')),
 line_revision integer not null,
 counted_at timestamptz,
 vendor text, name text, area text,
 event_id text not null,
 actor text,
 updated_at timestamptz not null default now(),
 primary key (session_id, item_id, location_id)
);

-- FTM が下書きに書いたセルの最後の値と時刻（手で直したかを見分ける・取り消しで戻す値）。
create table if not exists ftm_stocktake.cells(
 store_id text not null, ym text not null, cell text not null,
 value numeric, at_ms bigint not null,
 before jsonb, before_at bigint,
 session_id text, event_id text, applied_at timestamptz not null default now(), by_emp text,
 primary key (store_id, ym, cell)
);

-- 受け取った操作（同じ ID・同じ中身は前の答え。同じ ID で中身が違えば断る）と記録（前後・だれ・いつ）。
create table if not exists ftm_stocktake.events(
 event_id text primary key, op text not null, store_id text, ym text, session_id text,
 body_hash text not null, actor text, result jsonb, at timestamptz not null default now()
);
create table if not exists ftm_stocktake.log(
 id bigserial primary key, at timestamptz not null default now(), kind text not null,
 store_id text, ym text, session_id text, event_id text, cell text,
 before jsonb, after jsonb, by_emp text, by_name text, note text
);

do $$ declare t text; begin
 foreach t in array array['settings', 'store_cfg', 'mappings', 'mapping_log', 'sessions', 'counts', 'cells', 'events', 'log'] loop
  execute format('alter table ftm_stocktake.%I enable row level security', t);
  execute format('revoke all on ftm_stocktake.%I from public', t);
  if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on ftm_stocktake.%I from anon', t); end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke all on ftm_stocktake.%I from authenticated', t); end if;
  execute format('grant select, insert, update on ftm_stocktake.%I to service_role', t);
 end loop;
end $$;
grant usage, select on all sequences in schema ftm_stocktake to service_role;

-- ===================== 小さな部品 =====================

-- 今の時刻（試験だけ ftm_stocktake.test_now で決められる。関数 ftm-stocktake はこれを決めない）
create or replace function ftm_stocktake.clock() returns timestamptz
language sql stable security invoker set search_path = ftm_stocktake, public, pg_temp as $$
 select coalesce(nullif(current_setting('ftm_stocktake.test_now', true), '')::timestamptz, now());
$$;
create or replace function ftm_stocktake.hst_day(t timestamptz) returns date
language sql immutable as $$ select (t at time zone 'Pacific/Honolulu')::date $$;
create or replace function ftm_stocktake.ms(t timestamptz) returns bigint
language sql immutable as $$ select floor(extract(epoch from t) * 1000)::bigint $$;
-- 画面の invDefaultYm と同じ：ハワイ時間の 1〜24 日は前月、25 日から当月
create or replace function ftm_stocktake.default_ym(d date) returns text
language sql immutable as $$
 select to_char(case when extract(day from d) >= 25 then d else (date_trunc('month', d) - interval '1 day')::date end, 'YYYY-MM');
$$;
create or replace function ftm_stocktake.ym_shift(ym text, n integer) returns text
language sql immutable as $$ select to_char(to_date(ym || '-01', 'YYYY-MM-DD') + make_interval(months => n), 'YYYY-MM') $$;
-- 照合の表記（NFKC・英字は小文字・前後の空白を除く・続く空白は 1 つ。規格・サイズ・数値は残す）
create or replace function ftm_stocktake.norm(t text) returns text
language sql immutable as $$ select lower(btrim(regexp_replace(normalize(coalesce(t, ''), NFKC), '\s+', ' ', 'g'))) $$;
-- app_state の値（{__st:'1', v:…} で包んだ形も）
create or replace function ftm_stocktake.unwrap(j jsonb) returns jsonb
language sql immutable as $$ select case when jsonb_typeof(j) = 'object' and j->>'__st' = '1' then j->'v' else j end $$;
create or replace function ftm_stocktake.kv(k text) returns jsonb
language sql stable security invoker set search_path = ftm_stocktake, public, pg_temp as $$
 select ftm_stocktake.unwrap(a.value) from public.app_state a where a.key = k;
$$;
-- JS の真偽（!!x）：null・false・0・'' は偽、ほかは真
create or replace function ftm_stocktake.truthy(j jsonb) returns boolean
language sql immutable as $$
 select case when j is null then false
  when jsonb_typeof(j) = 'null' then false
  when jsonb_typeof(j) = 'boolean' then (j #>> '{}')::boolean
  when jsonb_typeof(j) = 'number' then (j #>> '{}')::numeric <> 0
  when jsonb_typeof(j) = 'string' then (j #>> '{}') <> ''
  else true end;
$$;
-- JS の parseFloat（数で始まる文字は先頭の数・数でなければ null）
create or replace function ftm_stocktake.num(j jsonb) returns double precision
language plpgsql immutable as $$
#variable_conflict use_variable
declare t text;
begin
 if j is null or jsonb_typeof(j) = 'null' then return null; end if;
 if jsonb_typeof(j) = 'number' then return (j #>> '{}')::double precision; end if;
 if jsonb_typeof(j) = 'string' then
  t := substring(btrim(j #>> '{}') from '^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?');
  if t is not null then return t::double precision; end if;
 end if;
 return null;
end $$;

-- Totoya 3 店は対象品を共通で持つ（画面の recipeOwnerKey・isTotoyaStore と同じ）
create or replace function ftm_stocktake.owner_key(p_store text) returns text
language sql stable security invoker set search_path = ftm_stocktake, public, pg_temp as $$
 select case when p_store in ('F04-K', 'F04-P', 'F04-A')
   or exists (select 1 from public.stores s where s.id::text = p_store and lower(btrim(coalesce(to_jsonb(s)->>'brand', ''))) = 'totoya')
  then 'TOTOYA' else p_store end;
$$;
-- 冷凍／冷蔵に分けて入れる店（画面の invSplitOn と同じ。いまは Kaimuki だけ）
create or replace function ftm_stocktake.split_on(p_store text) returns boolean
language sql immutable as $$ select p_store = 'F04-K' $$;
-- 酒の免許（画面の storeLiquorLicense と同じ：店が無い・null は「分からない」、Totoya は免許なし）
create or replace function ftm_stocktake.liquor_license(p_store text) returns boolean
language plpgsql stable security invoker set search_path = ftm_stocktake, public, pg_temp as $$
#variable_conflict use_variable
declare s jsonb;
begin
 select to_jsonb(x) into s from public.stores x where x.id::text = p_store;
 if s is null then return null; end if;
 if jsonb_typeof(s->'data'->'liquorLicense') = 'boolean' then return (s->'data'->>'liquorLicense')::boolean; end if;
 if jsonb_typeof(s->'data'->'liquorLicense') = 'null' then return null; end if;
 if p_store in ('F04-K', 'F04-P', 'F04-A') or lower(btrim(coalesce(s->'data'->>'brand', s->>'brand', ''))) = 'totoya' then return false; end if;
 return null;
end $$;

-- 店の対象品（コードの並び。spl_store_ingredients_<店か TOTOYA>、無ければ前の 1 行の store_ingredients）
create or replace function ftm_stocktake.store_codes(p_store text) returns bigint[]
language plpgsql stable security invoker set search_path = ftm_stocktake, public, pg_temp as $$
#variable_conflict use_variable
declare o text := ftm_stocktake.owner_key(p_store); v jsonb;
begin
 v := ftm_stocktake.kv('spl_store_ingredients_' || o);
 if jsonb_typeof(v) = 'object' and v ? 'v' then v := v->'v'; end if;
 if v is null or jsonb_typeof(v) <> 'array' then v := ftm_stocktake.kv('store_ingredients')->o; end if;
 if v is null or jsonb_typeof(v) <> 'array' then return '{}'::bigint[]; end if;
 return coalesce(array(select (x #>> '{}')::bigint from jsonb_array_elements(v) with ordinality t(x, n)
   where jsonb_typeof(x) = 'number' and (x #>> '{}') ~ '^\d{1,15}$' order by n), '{}'::bigint[]);
end $$;

-- 対象品と単価。画面と同じ決め方：getIngredients（CAT_MERGE）・catClass・storeIngredientClass・invBasePrice（その月の手入力 →
-- 店ごとの仕入価格 → マスター）・invUnitValue（内容量で割る）・_invNoPrice。区分が決まらない品は line_cls が null（確定を止める）。
create or replace function ftm_stocktake.items(p_store text, p_ym text)
returns table(ord integer, code bigint, name text, vendor text, unit text, line_cls text, cost_cls text,
 qty double precision, base_price double precision, unit_val double precision, manual boolean, no_price boolean, plus_fp text)
language plpgsql stable security invoker set search_path = ftm_stocktake, public, pg_temp as $$
#variable_conflict use_variable
declare codes bigint[] := ftm_stocktake.store_codes(p_store); lic boolean := ftm_stocktake.liquor_license(p_store);
 ov jsonb := coalesce(ftm_stocktake.kv('inv_price_' || p_store || '_' || p_ym), '{}'::jsonb);
 i jsonb; c bigint; n integer := 0; cat_raw jsonb; cat_code numeric; cat_data jsonb; cat_found boolean;
 p double precision; q double precision; sp jsonb; mp double precision; r jsonb;
begin
 if jsonb_typeof(ov) <> 'object' then ov := '{}'::jsonb; end if;
 foreach c in array codes loop
  n := n + 1;
  i := null;
  select g.data into i from public.ingredients g where g.code = c;
  if i is null or jsonb_typeof(i) <> 'object' or ftm_stocktake.truthy(i->'_deleted') then continue; end if;
  ord := n; code := c; name := i->>'name';
  vendor := case when ftm_stocktake.truthy(i->'vendor') then i->>'vendor' else '未設定' end;
  unit := case when ftm_stocktake.truthy(i->'unit') then i->>'unit' else '' end;
  -- 区分：i.cls || catClass(i.cat)（CAT_MERGE で統合したカテゴリー。見つからなければ food）
  if ftm_stocktake.truthy(i->'cls') and jsonb_typeof(i->'cls') = 'string' then line_cls := i->>'cls';
  else
   cat_raw := i->'cat'; cat_code := null; cat_found := false; cat_data := null;
   if jsonb_typeof(cat_raw) = 'number' then cat_code := (cat_raw #>> '{}')::numeric;
   elsif jsonb_typeof(cat_raw) = 'string' and (cat_raw #>> '{}') in ('6100', '6200', '6300', '14000') then cat_code := (cat_raw #>> '{}')::numeric; end if;
   if cat_code in (6100, 6200, 6300) then cat_code := 6000; elsif cat_code = 14000 then cat_code := 11000; end if;
   if cat_code is not null and cat_code = trunc(cat_code) and abs(cat_code) < 1e15 then
    select true, k.data into cat_found, cat_data from public.categories k where k.code = cat_code::bigint;
   end if;
   if coalesce(cat_found, false) then
    line_cls := case when jsonb_typeof(cat_data->'cls') = 'string' and cat_data->>'cls' <> '' then cat_data->>'cls' end;   -- 区分の無いカテゴリーは決まらない
   else line_cls := 'food'; end if;
  end if;
  cost_cls := case when line_cls = 'liquor' and lic is false then 'food' else line_cls end;
  q := case when jsonb_typeof(i->'qty') = 'number' then (i->>'qty')::double precision else ftm_stocktake.num(i->'qty') end;
  mp := null; r := ov->(c::text);
  if jsonb_typeof(r) = 'object' and jsonb_typeof(r->'p') = 'number' then mp := (r->>'p')::double precision; end if;
  manual := mp is not null;
  if manual then p := mp;
  else
   sp := i->'storePrices'->p_store;
   if jsonb_typeof(sp) = 'object' and jsonb_typeof(sp->'price') not in ('null') and sp ? 'price' then p := coalesce(ftm_stocktake.num(sp->'price'), 0);
   else p := coalesce(ftm_stocktake.num(i->'price'), 0); end if;
  end if;
  base_price := p; qty := q;
  unit_val := case when q is not null and q > 0 then p / q else p end;
  no_price := ftm_stocktake.truthy(i->'noPrice') and not (coalesce(ftm_stocktake.num(i->'price'), 0) > 0);
  plus_fp := md5(jsonb_build_array(c, i->>'name', i->>'vendor', i->>'unit', i->'qty')::text);
  return next;
 end loop;
end $$;

-- 下書き（inv_count_<店>_<年月>）を画面の getInvCounts と同じに読む：内訳（:f / :r）があれば内訳の合計、null は消した印
create or replace function ftm_stocktake.draft_counts(p_store text, p_ym text) returns jsonb
language plpgsql stable security invoker set search_path = ftm_stocktake, public, pg_temp set extra_float_digits = 1 as $$
#variable_conflict use_variable
declare raw jsonb := coalesce(ftm_stocktake.kv('inv_count_' || p_store || '_' || p_ym), '{}'::jsonb); k text; v jsonb;
 outv jsonb := '{}'::jsonb; sums jsonb := '{}'::jsonb; code text; part text; n double precision;
begin
 if jsonb_typeof(raw) <> 'object' then return '{}'::jsonb; end if;
 for k, v in select e.key, e.value from jsonb_each(raw) e loop
  if k = '_at' then continue; end if;
  if position(':' in k) > 1 then
   if jsonb_typeof(v) = 'null' then continue; end if;
   code := split_part(k, ':', 1); part := substr(k, position(':' in k) + 1);
   if part not in ('f', 'r') then continue; end if;
   n := ftm_stocktake.num(v); if n is null then continue; end if;
   sums := jsonb_set(sums, array[code], to_jsonb(coalesce((sums->>code)::double precision, 0) + n));
   continue;
  end if;
  if jsonb_typeof(v) = 'null' then continue; end if;
  outv := jsonb_set(outv, array[k], v);
 end loop;
 for k, v in select e.key, e.value from jsonb_each(sums) e loop outv := jsonb_set(outv, array[k], v); end loop;
 return outv;
end $$;

-- 前倒し（GM・関数 secure-state の inv_unlock）
create or replace function ftm_stocktake.unlock_on(p_store text, p_ym text) returns boolean
language sql stable security invoker set search_path = ftm_stocktake, public, pg_temp as $$
 select coalesce((select jsonb_typeof(u) = 'object' and not ftm_stocktake.truthy(u->'_deleted') and u->'on' = 'true'::jsonb
   from (select ftm_stocktake.kv('inv_unlock')->(p_store || '|' || p_ym) as u) x), false);
$$;
-- 入力できるか（画面の invLockState と同じ：25 日 0:00 から、または GM の前倒し）
create or replace function ftm_stocktake.lock_state(p_store text, p_ym text, p_day date) returns jsonb
language plpgsql stable security invoker set search_path = ftm_stocktake, public, pg_temp as $$
#variable_conflict use_variable
declare st date := to_date(p_ym || '-25', 'YYYY-MM-DD');
begin
 if p_day >= st then return jsonb_build_object('open', true, 'by', 'date', 'start', to_char(st, 'YYYY-MM-DD')); end if;
 if ftm_stocktake.unlock_on(p_store, p_ym) then return jsonb_build_object('open', true, 'by', 'gm', 'start', to_char(st, 'YYYY-MM-DD')); end if;
 return jsonb_build_object('open', false, 'start', to_char(st, 'YYYY-MM-DD'), 'days', st - p_day);
end $$;

-- その月がもう確定しているか（画面の invSnapForYm と同じ：月ごとの行と、前の 1 行の inv_hist_<店> の両方）
create or replace function ftm_stocktake.finalized(p_store text, p_ym text) returns boolean
language sql stable security invoker set search_path = ftm_stocktake, public, pg_temp as $$
 select exists (
  select 1 from (
   select x from jsonb_array_elements(case when jsonb_typeof(ftm_stocktake.kv('spl_inv_hist_' || p_store || '_' || p_ym)) = 'array'
     then ftm_stocktake.kv('spl_inv_hist_' || p_store || '_' || p_ym) else '[]'::jsonb end) x
   union all
   select x from jsonb_array_elements(case when jsonb_typeof(ftm_stocktake.kv('inv_hist_' || p_store)) = 'array'
     then ftm_stocktake.kv('inv_hist_' || p_store) else '[]'::jsonb end) x
  ) h where jsonb_typeof(h.x) = 'object' and (h.x->>'ym' = p_ym
   or (coalesce(h.x->>'ym', '') = '' and substring(coalesce(h.x->>'date', '') from '^(\d{4})[/年-]') || '-'
       || lpad(substring(coalesce(h.x->>'date', '') from '^\d{4}[/年-](\d{1,2})'), 2, '0') = p_ym))
 );
$$;

-- 数える月（サーバーが決める）：画面の決まりの月（invDefaultYm）。1〜24 日で前月が確定済み、当月を GM が前倒ししていれば当月。
create or replace function ftm_stocktake.server_ym(p_store text, p_day date) returns text
language plpgsql stable security invoker set search_path = ftm_stocktake, public, pg_temp as $$
#variable_conflict use_variable
declare d text := ftm_stocktake.default_ym(p_day); cur text := to_char(p_day, 'YYYY-MM');
begin
 if d <> cur and ftm_stocktake.finalized(p_store, d) and ftm_stocktake.unlock_on(p_store, cur) and not ftm_stocktake.finalized(p_store, cur) then return cur; end if;
 return d;
end $$;

-- 呼んだ人（FTM が確かめた社員 ID → 申請と同じ wr_actor：GM・CEO が確かめた写しと今の社員の表の狭いほう）と、この店でできること
--  count：数える（その店のスタッフ・担当の AM・GM・CEO・経理）
--  lead ：置き場・紐づけ・構成の承認・金額を見る・確定・セッションの中止（GM・CEO・経理・担当の AM・その店の G3 以上で GM・CEO が確かめた人）
--  事務Crew は数えない：アカウントの事務Crew（office_crew）と、今の従業員マスターで事務Crew の人（役割 office_crew・肩書き Office Crew／Office Staff。
--  public.wr_exp_crew）。店の所属を見る前に外す（従業員マスターの店が対象の店でも、アカウントや確かめが無くても断る）。
--  GM・CEO・経理のアカウント（manager_auth・サーバーの鍵だけが書ける）の人は、アカウントの役割のまま。
create or replace function ftm_stocktake.actor(p_emp text, p_store text) returns jsonb
language plpgsql stable security invoker set search_path = ftm_stocktake, public, pg_temp as $$
#variable_conflict use_variable
declare a jsonb; r text; g integer; s text[]; am text[]; cnt boolean; lead boolean; e public.employees; crew boolean;
begin
 if coalesce(p_emp, '') = '' or length(p_emp) > 64 then return jsonb_build_object('ok', false, 'why', 'employee_unknown'); end if;
 begin a := public.wr_actor(jsonb_build_object('emp_id', p_emp));
 exception when others then return jsonb_build_object('ok', false, 'why', 'employee_not_active'); end;
 r := coalesce(a->>'role', ''); g := coalesce((a->>'grade')::integer, 0);
 s := coalesce(array(select jsonb_array_elements_text(case when jsonb_typeof(a->'stores') = 'array' then a->'stores' else '[]'::jsonb end)), '{}');
 am := coalesce(array(select jsonb_array_elements_text(case when jsonb_typeof(a->'am_stores') = 'array' then a->'am_stores' else '[]'::jsonb end)), '{}');
 select * into e from public.employees x where x.id::text = coalesce(a->>'emp', p_emp);
 crew := r = 'office_crew' or (r not in ('ceo', 'gm', 'office') and coalesce(public.wr_exp_crew(e.role, e.title), false));
 lead := not crew and (r in ('ceo', 'gm', 'office') or (r = 'am' and p_store = any(am))
  or (r = 'staff' and g >= 3 and coalesce((a->>'confirmed')::boolean, false) and p_store = any(s)));
 cnt := not crew and (lead or (r in ('staff', 'am') and p_store = any(s)));
 return jsonb_build_object('ok', true, 'emp', a->>'emp', 'name', a->>'name', 'role', r, 'grade', g, 'count', coalesce(cnt, false), 'lead', coalesce(lead, false));
end $$;

-- 店の置き場の区分（承認したものだけ）
create or replace function ftm_stocktake.loc_cfg(p_store text) returns jsonb
language sql stable security invoker set search_path = ftm_stocktake, public, pg_temp as $$
 select coalesce((select jsonb_build_object('buckets', c.buckets, 'version', c.version, 'by', c.by_name, 'at', c.at)
   from ftm_stocktake.store_cfg c where c.store_id = p_store), jsonb_build_object('buckets', '{}'::jsonb, 'version', 0));
$$;

-- 品目・マスター・紐づけ・置き場の版（変わったら FTM は読み直す）と、下書きの版
create or replace function ftm_stocktake.catalog_version(p_store text, p_ym text) returns text
language sql stable security invoker set search_path = ftm_stocktake, public, pg_temp set extra_float_digits = 1 as $$
 select md5(jsonb_build_array(
  (select coalesce(jsonb_agg(jsonb_build_array(i.code, i.name, i.vendor, i.unit, i.line_cls, i.cost_cls, i.qty, i.base_price, i.manual, i.no_price) order by i.ord), '[]'::jsonb)
    from ftm_stocktake.items(p_store, p_ym) i),
  (select coalesce(jsonb_agg(jsonb_build_array(m.item_id, m.version) order by m.item_id), '[]'::jsonb) from ftm_stocktake.mappings m where m.store_id = p_store),
  ftm_stocktake.loc_cfg(p_store)->'version',
  ftm_stocktake.split_on(p_store))::text);
$$;
create or replace function ftm_stocktake.draft_revision(p_store text, p_ym text) returns text
language sql stable security invoker set search_path = ftm_stocktake, public, pg_temp as $$
 select md5(coalesce((select a.value::text from public.app_state a where a.key = 'inv_count_' || p_store || '_' || p_ym), 'none'));
$$;

-- ===================== 実測から下書きのセルへ（読むだけ。preview・apply・status・finalize が使う） =====================
-- rows：セッションの実測（保存したもの＋今回の入力。商品 × 置き場ごとに 1 つ）。
-- resolve：apply・preview で責任者が送った解決（[{cell, expect}]）。ここでは分ける前の合計（内訳への移行）だけを見る。
-- 返す：entries（商品 × 置き場ごとの判定）・cells（セルごとの判定と、書くなら action）・items（FTM の商品ごとのまとめ）。
-- セルの判定：hold（保留：紐づけ・換算・区分・品目の変更・分ける前の合計）・multi_source（同じ品に 2 つの商品・区分をまたいでも）
--   ・not_counted・partial（置き場がそろわない）・same（今の値と同じ）・write（書く）・conflict（手で入れた値と違う＝書かない）
--   ・orphan（この計画から外れた FTM の値＝外す）。action：write／withdraw（FTM が書いた値を外す）。
drop function if exists ftm_stocktake.plan(text, text, text, jsonb);   -- 前の形（引数 4 つ）が残っていると呼び分けられない
create or replace function ftm_stocktake.plan(p_store text, p_ym text, p_session text, p_rows jsonb, p_resolve jsonb default null) returns jsonb
language plpgsql stable security invoker set search_path = ftm_stocktake, public, pg_temp as $$
#variable_conflict use_variable
declare
 split boolean := ftm_stocktake.split_on(p_store);
 its jsonb; draft jsonb; layout jsonb; locb jsonb; rowmap jsonb := '{}'::jsonb; r jsonb; item text; ids text[];
 m ftm_stocktake.mappings; rws jsonb; rep jsonb; locs text[]; loc text; row_ jsonb; reasons text[]; lreasons text[];
 code bigint; factor numeric; kind text; cands jsonb; others jsonb; bucket text; counted boolean; c jsonb; cellk text; ck text[];
 entries jsonb := '[]'::jsonb; cells jsonb := '{}'::jsonb; itemsj jsonb := '{}'::jsonb; k text; status text; act text; prop numeric;
 cur jsonb; cur_at bigint; mine ftm_stocktake.cells; nv text; nn text; plusq numeric; owned boolean; ic jsonb; sib text;
 rr jsonb; code_items jsonb := '{}'::jsonb; ct text; codes text[]; orf ftm_stocktake.cells; unsplit jsonb; resolved boolean; its_of jsonb;
begin
 select coalesce(jsonb_object_agg(i.code::text, jsonb_build_object('code', i.code, 'name', i.name, 'vendor', i.vendor, 'unit', i.unit, 'fp', i.plus_fp)), '{}'::jsonb)
  into its from ftm_stocktake.items(p_store, p_ym) i;
 draft := coalesce(ftm_stocktake.kv('inv_count_' || p_store || '_' || p_ym), '{}'::jsonb);
 if jsonb_typeof(draft) <> 'object' then draft := '{}'::jsonb; end if;
 select s.layout into layout from ftm_stocktake.sessions s where s.session_id = p_session;
 layout := coalesce(layout, '{}'::jsonb);
 locb := ftm_stocktake.loc_cfg(p_store)->'buckets';
 for r in select x from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) x loop
  rowmap := jsonb_set(rowmap, array[r->>'item_id'], coalesce(rowmap->(r->>'item_id'), '{}'::jsonb) || jsonb_build_object(r->>'location_id', r));
 end loop;
 ids := array(select distinct u from (select jsonb_object_keys(layout) u union select jsonb_object_keys(rowmap)) z order by u);
 foreach item in array coalesce(ids, '{}'::text[]) loop
  rws := coalesce(rowmap->item, '{}'::jsonb);
  -- その商品の今の名前・業者・単位（いちばん新しい行。紐づけが無いときの候補さがしに使う）
  rep := null;
  select v into rep from jsonb_each(rws) e(kk, v) order by (v->>'line_revision')::integer desc, kk limit 1;
  locs := array(select distinct l from (
    select jsonb_array_elements_text(case when jsonb_typeof(layout->item) = 'array' then layout->item else '[]'::jsonb end) l
    union select jsonb_object_keys(rws)) z order by l);
  reasons := '{}'; code := null; factor := null; kind := null; cands := null; m := null;
  select * into m from ftm_stocktake.mappings x where x.store_id = p_store and x.item_id = item;
  if left(item, 5) = 'plus:' then
   kind := 'plus_direct'; code := substr(item, 6)::bigint; factor := 1;
   if its->(code::text) is null then reasons := reasons || 'plus_not_in_store'::text; end if;
  elsif m.item_id is null then
   -- 紐づけが無い：業者＋商品名が両側で 1 つだけ同じなら自動の候補（換算・区分は承認が要る）。ほかは候補だけ
   if rep is null then reasons := reasons || 'no_link'::text;
   else
    nv := ftm_stocktake.norm(rep->>'vendor'); nn := ftm_stocktake.norm(rep->>'name');
    select coalesce(jsonb_agg(v->'code' order by (v->>'code')::bigint), '[]'::jsonb) into cands from jsonb_each(its) t(kk, v)
     where ftm_stocktake.norm(v->>'vendor') = nv and ftm_stocktake.norm(v->>'name') = nn;
    if jsonb_array_length(cands) = 1 then
     kind := 'link'; code := (cands->>0)::bigint; reasons := reasons || 'factor_unapproved'::text;
    elsif jsonb_array_length(cands) > 1 then reasons := reasons || 'several_candidates'::text;
    else
     select coalesce(jsonb_agg(v->'code' order by (v->>'code')::bigint), '[]'::jsonb) into others from jsonb_each(its) t(kk, v)
      where ftm_stocktake.norm(v->>'name') = nn;
     if jsonb_array_length(others) > 0 then cands := others; reasons := reasons || 'vendor_mismatch'::text;   -- 業者違いは自動にしない
     else reasons := reasons || 'no_link'::text; end if;
    end if;
   end if;
  elsif m.kind = 'order_only' then kind := 'order_only';
  elsif m.kind = 'stocktake_add' then reasons := reasons || 'needs_plus_item'::text;
  elsif m.kind = 'link' then
   kind := 'link'; code := m.plus_code;
   if its->(code::text) is null then reasons := reasons || 'plus_removed'::text;
   elsif m.plus_fp is distinct from its->(code::text)->>'fp' then reasons := reasons || 'plus_changed'::text; end if;
   if m.factor is null or m.factor_at is null then reasons := reasons || 'factor_unapproved'::text;
   elsif its->(code::text) is not null and ftm_stocktake.norm(m.factor_plus_unit) <> ftm_stocktake.norm(its->(code::text)->>'unit') then
    reasons := reasons || 'factor_unit_changed'::text;
   else factor := m.factor; end if;
  else reasons := reasons || 'no_link'::text; end if;
  -- 行ごとに確かめる（代表の 1 行だけでなく、置き場ごとのすべての行）：
  --  棚卸し専用は Funergy＋ の単位か・紐づけた商品は業者・名前・単位が紐づけたときと同じか・換算を承認した単位か。1 行でも違えば品ごと保留（推し量らない）
  for rr in select v from jsonb_each(rws) e(kk, v) order by kk loop
   if kind = 'plus_direct' then
    if its->(code::text) is not null and ftm_stocktake.norm(rr->>'unit') <> ftm_stocktake.norm(its->(code::text)->>'unit') and not ('unit_mismatch' = any(reasons)) then
     reasons := reasons || 'unit_mismatch'::text;
    end if;
   elsif m.item_id is not null and m.kind = 'link' then
    if (ftm_stocktake.norm(m.ftm_vendor) <> ftm_stocktake.norm(rr->>'vendor') or ftm_stocktake.norm(m.ftm_name) <> ftm_stocktake.norm(rr->>'name')
       or ftm_stocktake.norm(m.ftm_unit) <> ftm_stocktake.norm(rr->>'unit')) and not ('ftm_changed' = any(reasons)) then
     reasons := reasons || 'ftm_changed'::text;
    end if;
    if m.factor is not null and m.factor_at is not null and ftm_stocktake.norm(m.factor_ftm_unit) <> ftm_stocktake.norm(rr->>'unit') then
     if not ('factor_unit_changed' = any(reasons)) then reasons := reasons || 'factor_unit_changed'::text; end if;
     factor := null;
    end if;
   end if;
  end loop;
  ic := jsonb_build_object('itemId', item, 'code', code, 'kind', kind, 'reasons', to_jsonb(reasons), 'candidates', cands, 'factor', factor,
   'vendor', rep->>'vendor', 'name', rep->>'name', 'unit', rep->>'unit', 'cells', '[]'::jsonb, 'counted', false);
  foreach loc in array coalesce(locs, '{}'::text[]) loop
   row_ := rws->loc; counted := row_ is not null and jsonb_typeof(row_->'qty') = 'number';
   if counted then ic := jsonb_set(ic, '{counted}', 'true'::jsonb); end if;
   lreasons := '{}'; bucket := null;
   if split then
    -- 置き場の区分：品目ごとの承認 → 店の承認（どちらも無ければ決まらない）
    if m.item_id is not null and m.buckets_at is not null and jsonb_typeof(m.buckets) = 'object' then bucket := coalesce(m.buckets->>loc, m.buckets->>'*'); end if;
    if bucket is null then bucket := locb->>loc; end if;
    if bucket is null or bucket not in ('f', 'r', 'none') then bucket := null; lreasons := lreasons || 'bucket_unset'::text;
    elsif row_ is not null and row_->>'bucket' is not null and bucket <> 'none' and row_->>'bucket' <> bucket then lreasons := lreasons || 'bucket_mismatch'::text; end if;
   end if;
   plusq := case when counted and cardinality(reasons) = 0 and cardinality(lreasons) = 0 and kind is distinct from 'order_only' and bucket is distinct from 'none'
     then (row_->>'qty')::numeric * factor end;
   entries := entries || jsonb_build_array(jsonb_build_object('itemId', item, 'locationId', loc, 'qty', row_->'qty', 'unit', row_->>'unit',
    'lineRevision', (row_->>'line_revision')::integer, 'counted', counted, 'code', code, 'bucket', bucket, 'factor', factor, 'plusQty', plusq,
    'status', case when kind = 'order_only' then 'order_only' when bucket = 'none' then 'excluded'
      when cardinality(reasons) + cardinality(lreasons) > 0 then 'hold' when not counted then 'not_counted' else 'ready' end,
    'reasons', to_jsonb(reasons || lreasons), 'candidates', cands, 'eventId', row_->>'event_id'));
   -- セルへ（発注専用・棚卸しの外・品の決まらない行はセルを作らない）
   if kind = 'order_only' or bucket = 'none' or code is null then continue; end if;
   ck := case when not split then array[code::text] when bucket is null then array[code::text || ':f', code::text || ':r'] else array[code::text || ':' || bucket] end;
   foreach cellk in array ck loop
    c := coalesce(cells->cellk, jsonb_build_object('cell', cellk, 'code', code, 'bucket', case when split then split_part(cellk, ':', 2) end,
      'sum', 0, 'counted', 0, 'uncounted', 0, 'items', '[]'::jsonb, 'hold', '[]'::jsonb));
    if not (c->'items' ? item) then c := jsonb_set(c, '{items}', (c->'items') || to_jsonb(item)); end if;
    if cardinality(reasons) + cardinality(lreasons) > 0 then
     c := jsonb_set(c, '{hold}', (c->'hold') || to_jsonb(reasons || lreasons));
    elsif counted then
     c := jsonb_set(jsonb_set(c, '{sum}', to_jsonb((c->>'sum')::numeric + plusq)), '{counted}', to_jsonb((c->>'counted')::integer + 1));
    else c := jsonb_set(c, '{uncounted}', to_jsonb((c->>'uncounted')::integer + 1)); end if;
    cells := jsonb_set(cells, array[cellk], c);
    if not (ic->'cells' ? cellk) then ic := jsonb_set(ic, '{cells}', (ic->'cells') || to_jsonb(cellk)); end if;
   end loop;
  end loop;
  itemsj := jsonb_set(itemsj, array[item], ic);
 end loop;
 -- 同じ品（Funergy＋ のコード）に FTM の商品が 2 つ以上：冷凍と冷蔵に分かれていても同じ品のセルはすべて保留（足さない）
 for k, c in select e.key, e.value from jsonb_each(cells) e loop
  ct := c->>'code';
  code_items := jsonb_set(code_items, array[ct], (select coalesce(jsonb_agg(distinct z.v), '[]'::jsonb) from (
    select jsonb_array_elements(coalesce(code_items->ct, '[]'::jsonb)) v union select jsonb_array_elements(c->'items') v) z));
 end loop;
 -- セルごとの判定（今の下書き・FTM が前に書いた値と比べる）
 for k, c in select e.key, e.value from jsonb_each(cells) e loop
  status := null; act := null; prop := (c->>'sum')::numeric;
  cur := draft->k; cur_at := case when jsonb_typeof(draft->'_at'->k) = 'number' then (draft->'_at'->>k)::numeric::bigint end;
  mine := null;
  select * into mine from ftm_stocktake.cells x where x.store_id = p_store and x.ym = p_ym and x.cell = k;
  -- 今の値が FTM の書いたままか（値も時刻も同じ）
  owned := mine.cell is not null and cur_at is not distinct from mine.at_ms
   and ((cur is null or jsonb_typeof(cur) = 'null') and mine.value is null
     or (jsonb_typeof(cur) = 'number' and mine.value is not null and (cur #>> '{}')::numeric = mine.value));
  if jsonb_array_length(c->'hold') > 0 then status := 'hold';
  elsif jsonb_array_length(code_items->(c->>'code')) > 1 then status := 'multi_source';
  elsif (c->>'counted')::integer = 0 then status := 'not_counted';
  elsif (c->>'uncounted')::integer > 0 then status := 'partial';
  elsif jsonb_typeof(cur) = 'number' and (cur #>> '{}')::double precision = prop::double precision then status := 'same';
  elsif cur is null or jsonb_typeof(cur) = 'null' then
   -- 空：書く（ただし FTM が書いたあと手で消した印なら競合）
   status := case when mine.cell is not null and not owned and cur_at is not null and cur_at > mine.at_ms then 'conflict' else 'write' end;
  elsif owned then status := 'write';
  elsif mine.cell is not null and coalesce(cur_at, 0) < mine.at_ms then status := 'write';   -- 古い写しで戻された（FTM の値のほうが新しい）：書き直す
  else status := 'conflict'; end if;
  if status = 'write' then act := 'write'; end if;
  -- そろわなくなった：このセッションが書いた値（変わっていないもの）は外す（そろっていないセルを完了に見せない）
  if status in ('hold', 'multi_source', 'not_counted', 'partial') and owned and mine.value is not null and mine.session_id = p_session then act := 'withdraw'; end if;
  cells := jsonb_set(cells, array[k], c || jsonb_build_object('status', status, 'action', act, 'proposed', case when status in ('same', 'write', 'conflict') then prop end,
   'current', cur, 'currentAt', cur_at, 'ftmValue', mine.value, 'ftmAt', mine.at_ms, 'ftmSession', mine.session_id, 'owned', owned));
 end loop;
 -- 冷凍／冷蔵に分ける店：片方の置き場だけ数えた品（もう片方は FTM の置き場にあるのに数も値も無い）は、そろっていない（partial）
 if split then
  for k, c in select e.key, e.value from jsonb_each(cells) e loop
   if c->>'status' = 'not_counted' and jsonb_typeof(c->'current') is distinct from 'number' then
    sib := split_part(k, ':', 1) || ':' || case split_part(k, ':', 2) when 'f' then 'r' else 'f' end;
    if jsonb_typeof(draft->sib) = 'number' or cells->sib->>'action' = 'write' then
     cells := jsonb_set(cells, array[k], c || jsonb_build_object('status', 'partial', 'gap', true));
    end if;
   end if;
  end loop;
 end if;
 -- 冷凍／冷蔵に分ける店で、分ける前の合計だけが手で入っている品（内訳がまだ無い）：内訳を書くと画面と同じく合計が消えるので、
 -- 責任者が内訳への移行を確かめる（resolve でその合計を送る）まで、その品のセルは書かない（保留）。合計は競合として返す。
 if split then
  for ct in select distinct e.value->>'code' from jsonb_each(cells) e order by 1 loop
   unsplit := draft->ct;
   if jsonb_typeof(unsplit) = 'number' and jsonb_typeof(draft->(ct || ':f')) is distinct from 'number' and jsonb_typeof(draft->(ct || ':r')) is distinct from 'number' then
    resolved := exists (select 1 from jsonb_array_elements(case when jsonb_typeof(p_resolve) = 'array' then p_resolve else '[]'::jsonb end) y
      where jsonb_typeof(y) = 'object' and y->>'cell' = ct
        and (case when jsonb_typeof(y->'expect') = 'number' then (y->>'expect')::numeric end) = (unsplit #>> '{}')::numeric);
    -- 移行を確かめた・この回に内訳を書く：保留にしない（書くと合計は消した印になり、記録に残る＝取り消しで戻る）
    if resolved and exists (select 1 from jsonb_each(cells) e where e.value->>'code' = ct and e.value->>'action' = 'write') then continue; end if;
    its_of := '[]'::jsonb;
    for k, c in select e.key, e.value from jsonb_each(cells) e where e.value->>'code' = ct loop
     its_of := its_of || (c->'items');
     cells := jsonb_set(cells, array[k], c || jsonb_build_object('status', 'hold', 'action', null, 'proposed', null,
       'hold', (c->'hold') || '["unsplit_total"]'::jsonb));
    end loop;
    cells := jsonb_set(cells, array[ct], jsonb_build_object('cell', ct, 'code', ct::bigint, 'bucket', null, 'sum', null, 'counted', 0, 'uncounted', 0,
      'items', (select coalesce(jsonb_agg(distinct v), '[]'::jsonb) from jsonb_array_elements(its_of) v), 'hold', '["unsplit_total"]'::jsonb,
      'status', 'conflict', 'action', null, 'proposed', null, 'current', unsplit,
      'currentAt', case when jsonb_typeof(draft->'_at'->ct) = 'number' then (draft->'_at'->>ct)::numeric::bigint end,
      'ftmValue', null, 'ftmAt', null, 'ftmSession', null, 'owned', false, 'unsplit', true));
    for item in select v from jsonb_array_elements_text(its_of) v loop
     if itemsj ? item and not (itemsj->item->'cells' ? ct) then itemsj := jsonb_set(itemsj, array[item, 'cells'], (itemsj->item->'cells') || to_jsonb(ct)); end if;
    end loop;
   end if;
  end loop;
 end if;
 -- この計画から外れた FTM の値（置き場の区分・紐づけ先が変わった・発注専用や棚卸しの外にした）：FTM の書いたままの値・古い写しで戻った値は外す
 -- （二重に数えない）。人が直した値は競合（上書きしない）。ほかのセッションが書いたセルも、この計画で同じ品を数えていれば同じ（区分が変わった品の古い欄）。
 codes := array(select distinct e.value->>'code' from jsonb_each(cells) e);
 for orf in select * from ftm_stocktake.cells z where z.store_id = p_store and z.ym = p_ym and not (cells ? z.cell)
    and (z.session_id = p_session or split_part(z.cell, ':', 1) = any(codes)) order by z.cell loop
  cur := draft->(orf.cell);
  cur_at := case when jsonb_typeof(draft->'_at'->(orf.cell)) = 'number' then (draft->'_at'->>(orf.cell))::numeric::bigint end;
  if cur is null or jsonb_typeof(cur) = 'null' then continue; end if;   -- 空：外すものは無い
  owned := orf.value is not null and cur_at is not distinct from orf.at_ms and jsonb_typeof(cur) = 'number' and (cur #>> '{}')::numeric = orf.value;
  if owned or coalesce(cur_at, 0) < orf.at_ms then status := 'orphan'; act := 'withdraw';
  elsif orf.value is not null then status := 'conflict'; act := null;
  else continue; end if;   -- FTM が外したあとに人が入れた値は人のもの
  cells := jsonb_set(cells, array[orf.cell], jsonb_build_object('cell', orf.cell, 'code', split_part(orf.cell, ':', 1)::bigint,
    'bucket', case when position(':' in orf.cell) > 0 then split_part(orf.cell, ':', 2) end, 'sum', null, 'counted', 0, 'uncounted', 0,
    'items', '[]'::jsonb, 'hold', '[]'::jsonb, 'status', status, 'action', act, 'proposed', null, 'current', cur, 'currentAt', cur_at,
    'ftmValue', orf.value, 'ftmAt', orf.at_ms, 'ftmSession', orf.session_id, 'owned', owned, 'orphan', true));
 end loop;
 return jsonb_build_object('entries', entries, 'cells', cells, 'items', itemsj);
end $$;

-- セッションの保存済みの実測（今回の入力 add で同じ商品・置き場を置き換える）
create or replace function ftm_stocktake.session_rows(p_session text, p_add jsonb) returns jsonb
language sql stable security invoker set search_path = ftm_stocktake, public, pg_temp as $$
 select coalesce(jsonb_agg(x order by x->>'item_id', x->>'location_id'), '[]'::jsonb) from (
  select jsonb_build_object('item_id', c.item_id, 'location_id', c.location_id, 'qty', c.qty, 'unit', c.unit, 'bucket', c.bucket,
    'line_revision', c.line_revision, 'vendor', c.vendor, 'name', c.name, 'area', c.area, 'event_id', c.event_id) x
   from ftm_stocktake.counts c where c.session_id = p_session
    and not exists (select 1 from jsonb_array_elements(coalesce(p_add, '[]'::jsonb)) a where a->>'item_id' = c.item_id and a->>'location_id' = c.location_id)
  union all
  select a from jsonb_array_elements(coalesce(p_add, '[]'::jsonb)) a
 ) q;
$$;

-- 入力を確かめて保存の形にする。返す：{ rows（新しく保存する行）, results（行ごとの結果） }
--  実測（countKind 'physical'）だけ。発注数・目標在庫・入数・固定発注数・メモ・金額は在庫にしない。
--  0 は数・空欄と null は未計数・負の数と数でないものは断る（小数は 4 桁まで）。
--  同じ商品・置き場の前の版より古い版は使わない（stale_line）。同じ版で中身が違えば line_conflict。セッションより前に数えた行は before_session。
create or replace function ftm_stocktake.take_entries(p_session text, p_event text, p_entries jsonb, p_as_of timestamptz) returns jsonb
language plpgsql stable security invoker set search_path = ftm_stocktake, public, pg_temp as $$
#variable_conflict use_variable
declare e jsonb; item text; loc text; q text; rev integer; prev ftm_stocktake.counts; rows jsonb := '[]'::jsonb; res jsonb := '[]'::jsonb;
 st text; seen text[] := '{}'; key text; bucket text; cat timestamptz;
begin
 if p_entries is null then p_entries := '[]'::jsonb; end if;
 -- 形は順に確かめる（型を確かめる前に長さ・数への変換をしない）
 if jsonb_typeof(p_entries) <> 'array' then raise exception 'bad_value'; end if;
 if jsonb_array_length(p_entries) > 300 then raise exception 'bad_value'; end if;
 for e in select x from jsonb_array_elements(p_entries) x loop
  if jsonb_typeof(e) <> 'object' then raise exception 'bad_value'; end if;
  item := case when coalesce(e->>'plusCode', '') ~ '^\d{1,15}$' and e->>'sourceItemId' is null then 'plus:' || (e->>'plusCode')
   when coalesce(e->>'sourceItemId', '') ~ '^[A-Za-z0-9_.-]{1,40}$' and e->>'plusCode' is null then e->>'sourceItemId' end;
  loc := e->>'locationId';
  if item is null or coalesce(loc, '') !~ '^[A-Za-z0-9_.-]{1,40}$' then raise exception 'bad_value'; end if;
  if jsonb_typeof(e->'lineRevision') is distinct from 'number' or coalesce(e->>'lineRevision', '') !~ '^\d{1,9}$' then raise exception 'bad_value'; end if;
  if (e->>'lineRevision')::integer < 1 then raise exception 'bad_value'; end if;
  if length(coalesce(e->>'vendor', '')) > 120 or length(coalesce(e->>'name', '')) > 200 or length(coalesce(e->>'stockUnit', '')) > 30 or length(coalesce(e->>'area', '')) > 20 then raise exception 'bad_value'; end if;
  key := item || '@' || loc;
  if key = any(seen) then raise exception 'bad_value'; end if;   -- 1 回の入力に同じ商品・置き場を 2 回入れない
  seen := seen || key;
  rev := (e->>'lineRevision')::integer;
  if coalesce(e->>'countKind', '') <> 'physical' then
   res := res || jsonb_build_array(jsonb_build_object('itemId', item, 'locationId', loc, 'status', 'not_physical')); continue;
  end if;
  q := case when e->'stockQty' is null or jsonb_typeof(e->'stockQty') = 'null' then null
   when jsonb_typeof(e->'stockQty') = 'string' and btrim(e->>'stockQty') = '' then null
   when jsonb_typeof(e->'stockQty') in ('string', 'number') then btrim(e->>'stockQty')
   else 'bad' end;
  if q is not null and q !~ '^\d{1,7}(\.\d{1,4})?$' then raise exception 'bad_qty'; end if;
  bucket := e->>'bucket';
  if bucket is not null and bucket not in ('f', 'r') then raise exception 'bad_value'; end if;
  cat := null;
  if e->>'countedAt' is not null then
   begin cat := (e->>'countedAt')::timestamptz; exception when others then raise exception 'bad_value'; end;
   if cat > ftm_stocktake.clock() + interval '10 minutes' then raise exception 'bad_value'; end if;
  end if;
  -- セッションより 6 時間以上前（ちょうど 6 時間前を含む）に数えた行は使わない
  if cat is not null and cat <= p_as_of - interval '6 hours' then
   res := res || jsonb_build_array(jsonb_build_object('itemId', item, 'locationId', loc, 'status', 'before_session')); continue;
  end if;
  prev := null;
  select * into prev from ftm_stocktake.counts c where c.session_id = p_session and c.item_id = item and c.location_id = loc;
  st := 'new';
  if prev.session_id is not null then
   if rev < prev.line_revision then st := 'stale_line';
   elsif rev = prev.line_revision then
    st := case when prev.qty is not distinct from q::numeric and ftm_stocktake.norm(prev.unit) = ftm_stocktake.norm(e->>'stockUnit')
      and prev.bucket is not distinct from bucket then 'same_line' else 'line_conflict' end;
   end if;
  end if;
  res := res || jsonb_build_array(jsonb_build_object('itemId', item, 'locationId', loc, 'status', st));
  if st = 'new' then
   rows := rows || jsonb_build_array(jsonb_build_object('item_id', item, 'location_id', loc, 'qty', q::numeric, 'unit', e->>'stockUnit', 'bucket', bucket,
    'line_revision', rev, 'vendor', e->>'vendor', 'name', e->>'name', 'area', e->>'area', 'counted_at', cat, 'event_id', p_event));
  end if;
 end loop;
 return jsonb_build_object('rows', rows, 'results', res);
end $$;

-- ===================== 書く（呼ぶ側の取引の中で） =====================
-- 下書きのセルを書く：そのセル（と、内訳を入れたときの分ける前の合計＝消した印）と _at だけ。時刻は前の時刻より後（画面の _bumpAt と同じ）。
-- value が null のセルは消した印（このセッションが書いた値を外す）。
create or replace function ftm_stocktake.write_cells(p_store text, p_ym text, p_session text, p_event text, p_emp text, p_name text, p_cells jsonb) returns integer
language plpgsql volatile security invoker set search_path = ftm_stocktake, public, pg_temp as $$
#variable_conflict use_variable
declare k text := 'inv_count_' || p_store || '_' || p_ym; v jsonb; c jsonb ; v_cell text; code text; t bigint; prev_at bigint;
 nowms bigint := ftm_stocktake.ms(ftm_stocktake.clock()); v_before jsonb; n integer := 0; newv jsonb; tot jsonb; tot_at bigint; t2 bigint;
begin
 select a.value into v from public.app_state a where a.key = k for update;
 if not found then
  insert into public.app_state(key, value, updated_at) values (k, '{}'::jsonb, now()) on conflict (key) do nothing;
  select a.value into v from public.app_state a where a.key = k for update;
 end if;
 if jsonb_typeof(v) = 'object' and v->>'__st' = '1' then raise exception 'draft_wrapped'; end if;
 if v is null or jsonb_typeof(v) <> 'object' then raise exception 'draft_unreadable'; end if;
 if jsonb_typeof(v->'_at') is distinct from 'object' then v := jsonb_set(v, '{_at}', '{}'::jsonb); end if;
 for c in select x from jsonb_array_elements(p_cells) x loop
  v_cell := c->>'cell'; newv := coalesce(c->'value', 'null'::jsonb);
  prev_at := case when jsonb_typeof(v->'_at'->v_cell) = 'number' then (v->'_at'->>v_cell)::numeric::bigint end;
  t := greatest(nowms, coalesce(prev_at, 0) + 1);
  v_before := v->v_cell;
  v := jsonb_set(v, array[v_cell], newv, true);
  v := jsonb_set(v, array['_at', v_cell], to_jsonb(t), true);
  -- 内訳を入れたら、分ける前の合計は消した印にする（画面の setInvSplit と同じ）。前の合計は記録に残す（取り消しで戻る）。
  -- 合計だけが数として効いているとき（内訳がまだ無い）は、plan が責任者の確かめ（resolve）まで書かせない。
  if position(':' in v_cell) > 1 and jsonb_typeof(newv) <> 'null' then
   code := split_part(v_cell, ':', 1);
   if v ? code and jsonb_typeof(v->code) <> 'null' then
    tot := v->code; tot_at := case when jsonb_typeof(v->'_at'->code) = 'number' then (v->'_at'->>code)::numeric::bigint end;
    t2 := greatest(nowms, coalesce(tot_at, 0) + 1);
    v := jsonb_set(v, array[code], 'null'::jsonb, true);
    v := jsonb_set(v, array['_at', code], to_jsonb(t2), true);
    insert into ftm_stocktake.log(kind, store_id, ym, session_id, event_id, cell, before, after, by_emp, by_name, note)
     values ('withdraw', p_store, p_ym, p_session, p_event, code, jsonb_build_object('value', tot, 'at', tot_at), jsonb_build_object('value', 'null'::jsonb, 'at', t2),
      p_emp, p_name, 'undivided total');
   end if;
  end if;
  insert into ftm_stocktake.cells as x(store_id, ym, cell, value, at_ms, before, before_at, session_id, event_id, by_emp)
   values (p_store, p_ym, v_cell, case when jsonb_typeof(newv) = 'number' then (newv #>> '{}')::numeric end, t, v_before, prev_at, p_session, p_event, p_emp)
   on conflict (store_id, ym, cell) do update set value = excluded.value, at_ms = excluded.at_ms, session_id = excluded.session_id,
    event_id = excluded.event_id, applied_at = now(), by_emp = excluded.by_emp;
  insert into ftm_stocktake.log(kind, store_id, ym, session_id, event_id, cell, before, after, by_emp, by_name)
   values (case when jsonb_typeof(newv) = 'null' then 'withdraw' else 'apply' end, p_store, p_ym, p_session, p_event, v_cell,
    jsonb_build_object('value', v_before, 'at', prev_at), jsonb_build_object('value', newv, 'at', t), p_emp, p_name);
  n := n + 1;
 end loop;
 if n > 0 then update public.app_state set value = v, updated_at = now() where key = k; end if;
 return n;
end $$;

-- ===================== 金額（画面の invComputeTotals と saveInventory と同じ計算） =====================
-- 店の対象品の並びで 数 × 単価 を足す（品目の金額・業者別・区分別・総額）。lines は確定の明細と同じ形。
-- 確定を止める理由も返す：missing（数の無い品）・badCount（数でない値）・classUnknown（区分の決まらない品）・vendorVariants（同じ業者の書き方が 2 つ）。
create or replace function ftm_stocktake.totals(p_store text, p_ym text) returns jsonb
language plpgsql stable security invoker set search_path = ftm_stocktake, public, pg_temp set extra_float_digits = 1 as $$
#variable_conflict use_variable
declare counts jsonb := ftm_stocktake.draft_counts(p_store, p_ym); raw jsonb := coalesce(ftm_stocktake.kv('inv_count_' || p_store || '_' || p_ym), '{}'::jsonb);
 it record; cj jsonb; cnt double precision; val double precision; f double precision; rr double precision; c jsonb;
 lines jsonb := '[]'::jsonb; per_vendor jsonb := '{}'::jsonb; per_class jsonb := jsonb_build_object('food', 0, 'liquor', 0, 'beverage', 0, 'supply', 0);
 grand double precision := 0; missing jsonb := '[]'::jsonb; bad jsonb := '[]'::jsonb; cls_unknown jsonb := '[]'::jsonb; nop jsonb := '[]'::jsonb; vv jsonb;
begin
 if jsonb_typeof(raw) <> 'object' then raw := '{}'::jsonb; end if;
 for it in select * from ftm_stocktake.items(p_store, p_ym) i order by i.ord loop
  cj := counts->(it.code::text);
  if cj is null then missing := missing || to_jsonb(it.code); continue; end if;
  if jsonb_typeof(cj) <> 'number' then bad := bad || to_jsonb(it.code); continue; end if;
  if it.line_cls is null then cls_unknown := cls_unknown || to_jsonb(it.code); continue; end if;
  cnt := (cj #>> '{}')::double precision;
  val := cnt * it.unit_val;
  per_vendor := jsonb_set(per_vendor, array[it.vendor], to_jsonb(coalesce((per_vendor->>it.vendor)::double precision, 0) + val));
  per_class := jsonb_set(per_class, array[it.cost_cls], to_jsonb(coalesce((per_class->>it.cost_cls)::double precision, 0) + val));
  grand := grand + val;
  c := jsonb_build_object('code', it.code)
   || case when it.name is not null then jsonb_build_object('name', it.name) else '{}'::jsonb end
   || jsonb_build_object('cls', it.line_cls, 'vendor', it.vendor, 'unit', it.unit, 'actual', cj, 'unitVal', it.unit_val, 'value', val);
  -- 冷凍／冷蔵で入れた品目は内訳も（画面の invHasSplit・invSplitVal と同じ）
  f := ftm_stocktake.num(raw->(it.code::text || ':f')); rr := ftm_stocktake.num(raw->(it.code::text || ':r'));
  if f is not null or rr is not null then c := c || jsonb_build_object('frz', f, 'rfg', rr); end if;
  if it.manual then c := c || '{"manual":1}'::jsonb; end if;
  if it.no_price then c := c || '{"noPrice":1}'::jsonb; nop := nop || to_jsonb(it.code); end if;
  lines := lines || jsonb_build_array(c);
 end loop;
 -- 画面は業者名の書き方の違い（前後の空白・大文字小文字）を端末でそろえる（_vendorDedupeFix）。マスターに 2 つの書き方があれば確定しない
 select coalesce(jsonb_agg(distinct x.vk), '[]'::jsonb) into vv from (
  select lower(regexp_replace(btrim(coalesce(g.data->>'vendor', '')), '\s+', ' ', 'g')) vk
  from public.ingredients g
  where coalesce(g.data->>'vendor', '') <> '' and not ftm_stocktake.truthy(g.data->'_deleted')
  group by 1 having count(distinct g.data->>'vendor') > 1) x
  where x.vk in (select lower(regexp_replace(btrim(i.vendor), '\s+', ' ', 'g')) from ftm_stocktake.items(p_store, p_ym) i);
 return jsonb_build_object('lines', lines, 'perVendor', per_vendor, 'perClass', per_class, 'grand', to_jsonb(grand),
  'grandCents', round(grand::numeric * 100), 'missing', missing, 'badCount', bad, 'classUnknown', cls_unknown, 'noPrice', nop, 'vendorVariants', vv);
end $$;

-- ===================== 窓口の操作 =====================
-- 呼ぶ人・店・月の確かめは ftm_stocktake_rpc。各操作は x（store・ym・today・actor・session・lock・cfg）を受け取る。

-- 品目・紐づけ・置き場・セッション（count 以上。金額は lead だけ）
create or replace function ftm_stocktake.op_catalog(x jsonb) returns jsonb
language plpgsql stable security invoker set search_path = ftm_stocktake, public, pg_temp set extra_float_digits = 1 as $$
#variable_conflict use_variable
declare store text := x->>'store'; ym text := x->>'ym'; lead boolean := (x->'actor'->>'lead')::boolean; counts jsonb; raw jsonb; its jsonb; mp jsonb; s ftm_stocktake.sessions;
begin
 counts := ftm_stocktake.draft_counts(store, ym);
 raw := coalesce(ftm_stocktake.kv('inv_count_' || store || '_' || ym), '{}'::jsonb);
 if jsonb_typeof(raw) <> 'object' then raw := '{}'::jsonb; end if;
 select coalesce(jsonb_agg(jsonb_build_object('code', i.code, 'name', i.name, 'vendor', i.vendor, 'unit', i.unit, 'cls', i.cost_cls, 'order', i.ord,
    'draft', jsonb_build_object('f', raw->(i.code::text || ':f'), 'r', raw->(i.code::text || ':r'), 'total', counts->(i.code::text)),
    'linked', exists (select 1 from ftm_stocktake.mappings m2 where m2.store_id = store and m2.kind in ('link', 'plus_direct') and m2.plus_code = i.code)) ||
    case when lead then jsonb_build_object('unitVal', i.unit_val, 'noPrice', i.no_price, 'manualPrice', i.manual) else '{}'::jsonb end
    order by i.ord), '[]'::jsonb) into its from ftm_stocktake.items(store, ym) i;
 select coalesce(jsonb_agg(jsonb_build_object('itemId', m.item_id, 'kind', m.kind, 'plusCode', m.plus_code, 'ftmVendor', m.ftm_vendor, 'ftmName', m.ftm_name,
    'ftmUnit', m.ftm_unit, 'factor', m.factor, 'factorUnits', case when m.factor is not null then jsonb_build_array(m.factor_ftm_unit, m.factor_plus_unit) end,
    'buckets', m.buckets, 'approved', jsonb_build_object('link', m.link_at is not null, 'factor', m.factor_at is not null, 'buckets', m.buckets_at is not null),
    'approvedBy', jsonb_build_object('link', m.link_by_name, 'factor', m.factor_by_name, 'buckets', m.buckets_by_name),
    'version', m.version) order by m.item_id), '[]'::jsonb) into mp from ftm_stocktake.mappings m where m.store_id = store;
 select * into s from ftm_stocktake.sessions z where z.store_id = store and z.ym = ym and z.state = 'open';
 return jsonb_build_object('store', store, 'month', ym, 'today', x->>'today', 'lock', x->'lock', 'finalized', ftm_stocktake.finalized(store, ym),
  'split', ftm_stocktake.split_on(store), 'locations', ftm_stocktake.loc_cfg(store),
  'catalogVersion', ftm_stocktake.catalog_version(store, ym), 'draftRevision', ftm_stocktake.draft_revision(store, ym),
  'session', case when s.session_id is not null then jsonb_build_object('sessionId', s.session_id, 'asOf', s.as_of, 'state', s.state, 'layout', s.layout,
    'layoutVersion', s.layout_version, 'openedAt', s.opened_at) end,
  'permissions', jsonb_build_object('count', true, 'lead', lead, 'prices', lead, 'finalize', lead and (x->'cfg'->>'finalize_on')::boolean),
  'items', its, 'mappings', mp);
end $$;

-- FTM の商品と Funergy＋ の品の照らし合わせ（読むだけ。紐づけの画面で使う）
create or replace function ftm_stocktake.op_match(x jsonb, p jsonb) returns jsonb
language plpgsql stable security invoker set search_path = ftm_stocktake, public, pg_temp as $$
#variable_conflict use_variable
declare store text := x->>'store'; ym text := x->>'ym'; its jsonb; e jsonb; m ftm_stocktake.mappings; out_ jsonb := '[]'::jsonb; ex jsonb; nm jsonb; st text;
begin
 if jsonb_typeof(p->'items') is distinct from 'array' then return jsonb_build_object('error', 'bad_value'); end if;
 if jsonb_array_length(p->'items') > 300 then return jsonb_build_object('error', 'bad_value'); end if;
 select coalesce(jsonb_agg(jsonb_build_object('code', i.code, 'name', i.name, 'vendor', i.vendor, 'unit', i.unit)), '[]'::jsonb) into its from ftm_stocktake.items(store, ym) i;
 for e in select y from jsonb_array_elements(p->'items') y loop
  if jsonb_typeof(e) <> 'object' or coalesce(e->>'itemId', '') !~ '^[A-Za-z0-9_.-]{1,40}$' then return jsonb_build_object('error', 'bad_value'); end if;
  m := null; select * into m from ftm_stocktake.mappings z where z.store_id = store and z.item_id = e->>'itemId';
  select coalesce(jsonb_agg(t order by (t->>'code')::bigint), '[]'::jsonb) into ex from jsonb_array_elements(its) t
   where ftm_stocktake.norm(t->>'vendor') = ftm_stocktake.norm(e->>'vendor') and ftm_stocktake.norm(t->>'name') = ftm_stocktake.norm(e->>'name');
  select coalesce(jsonb_agg(t order by (t->>'code')::bigint), '[]'::jsonb) into nm from jsonb_array_elements(its) t
   where ftm_stocktake.norm(t->>'name') = ftm_stocktake.norm(e->>'name') and ftm_stocktake.norm(t->>'vendor') <> ftm_stocktake.norm(e->>'vendor');
  st := case when m.item_id is not null then 'mapped:' || m.kind when jsonb_array_length(ex) = 1 then 'exact' when jsonb_array_length(ex) > 1 then 'several'
   when jsonb_array_length(nm) > 0 then 'vendor_mismatch' else 'none' end;
  out_ := out_ || jsonb_build_array(jsonb_build_object('itemId', e->>'itemId', 'state', st, 'exact', ex, 'otherVendor', nm,
   'mapping', case when m.item_id is not null then jsonb_build_object('kind', m.kind, 'plusCode', m.plus_code, 'version', m.version,
     'factorApproved', m.factor_at is not null) end));
 end loop;
 return jsonb_build_object('store', store, 'month', ym, 'items', out_);
end $$;

-- 計画をセルごと・商品ごとの答えにする（mode：preview／apply／status）
create or replace function ftm_stocktake.plan_out(pl jsonb, p_mode text, p_written jsonb) returns jsonb
language plpgsql immutable as $$
#variable_conflict use_variable
declare k text; c jsonb; cells_out jsonb := '[]'::jsonb; items_out jsonb := '[]'::jsonb; st text; it jsonb; sts text[]; ist text; n jsonb := '{}'::jsonb; fin jsonb := '{}'::jsonb;
begin
 for k, c in select e.key, e.value from jsonb_each(pl->'cells') e order by e.key loop
  st := c->>'status';
  if c->>'action' = 'write' then st := case p_mode when 'preview' then 'will_apply' when 'apply' then case when p_written ? k then 'applied' else 'pending' end else 'pending' end;
  elsif c->>'action' = 'withdraw' then st := case p_mode when 'preview' then 'will_withdraw' when 'apply' then case when p_written ? k then 'withdrawn' else 'pending_withdraw' end else 'pending_withdraw' end;
  elsif st = 'same' then st := case when (c->>'owned')::boolean then 'applied' else 'same' end;
  end if;
  fin := jsonb_set(fin, array[k], to_jsonb(st));
  n := jsonb_set(n, array[st], to_jsonb(coalesce((n->>st)::integer, 0) + 1));
  cells_out := cells_out || jsonb_build_array(jsonb_build_object('cell', k, 'code', c->'code', 'bucket', c->'bucket', 'status', st,
   'proposed', c->'proposed', 'current', case when st = 'applied' and p_written ? k then c->'proposed' when st = 'withdrawn' then 'null'::jsonb else c->'current' end,
   'hold', c->'hold', 'items', c->'items') || case when (c->>'gap')::boolean then '{"gap":true}'::jsonb else '{}'::jsonb end
   || case when (c->>'orphan')::boolean then '{"orphan":true}'::jsonb else '{}'::jsonb end
   || case when (c->>'unsplit')::boolean then '{"unsplit":true}'::jsonb else '{}'::jsonb end);
 end loop;
 -- 商品ごと（FTM の画面の 反映済み・同値・未計数・要確認・競合・再送待ち）
 for k, it in select e.key, e.value from jsonb_each(pl->'items') e order by e.key loop
  sts := array(select fin->>cc from jsonb_array_elements_text(it->'cells') cc);
  -- 要確認（紐づけ・換算・区分・同じ品に 2 つ）＞ 競合 ＞ 再送待ち ＞ 反映の予定 ＞ 未計数（置き場がそろっていないものも）＞ 同値 ＞ 外した ＞ 反映済み
  ist := case
   when it->>'kind' = 'order_only' then 'order_only'
   when jsonb_array_length(it->'reasons') > 0 or 'hold' = any(sts) or 'multi_source' = any(sts) then 'needs_check'
   when 'conflict' = any(sts) then 'conflict'
   when 'pending' = any(sts) or 'pending_withdraw' = any(sts) then 'resend_wait'
   when 'will_apply' = any(sts) or 'will_withdraw' = any(sts) then 'will_apply'
   when cardinality(sts) = 0 or 'not_counted' = any(sts) or 'partial' = any(sts) then 'not_counted'
   when sts <@ array['same']::text[] then 'same'
   when 'withdrawn' = any(sts) then 'withdrawn'
   else 'applied' end;
  items_out := items_out || jsonb_build_array(jsonb_build_object('itemId', k, 'status', ist, 'code', it->'code', 'kind', it->'kind', 'reasons', it->'reasons',
   'candidates', it->'candidates', 'factor', it->'factor', 'cells', it->'cells', 'counted', it->'counted'));
 end loop;
 return jsonb_build_object('cells', cells_out, 'items', items_out, 'counts', n);
end $$;

-- 確定を止めるもの：セル（保留・同じ品に 2 つ・置き場がそろっていない・未計数・競合・再送待ち・外す前の値）と、数えたのに品の決まらない FTM の商品。
-- セッションの構成（layout）にある置き場の実測が欠けているあいだは、前からある下書きの数だけでは確定しない（構成を変えるのは責任者の layout）。
create or replace function ftm_stocktake.blocking(out_ jsonb) returns jsonb
language sql immutable as $$
 select coalesce(jsonb_agg(z.b), '[]'::jsonb) from (
  select c as b from jsonb_array_elements(out_->'cells') c where c->>'status' not in ('same', 'applied')
  union all
  select jsonb_build_object('itemId', i->'itemId', 'status', i->'status', 'reasons', i->'reasons') from jsonb_array_elements(out_->'items') i
   where i->>'status' = 'needs_check' and coalesce((i->>'counted')::boolean, false) and jsonb_array_length(i->'cells') = 0
 ) z;
$$;

-- セッションの構成（layout）：FTM の商品（英数字か plus:<コード>・500 まで）→ 置き場（英数字・1 つの商品に 20 まで）
create or replace function ftm_stocktake.layout_ok(j jsonb) returns boolean
language plpgsql immutable as $$
declare e record; l jsonb;
begin
 if jsonb_typeof(j) is distinct from 'object' then return false; end if;
 if (select count(*) from jsonb_object_keys(j)) > 500 then return false; end if;
 for e in select t.key, t.value from jsonb_each(j) t loop
  if e.key !~ '^([A-Za-z0-9_.-]{1,40}|plus:\d{1,15})$' or jsonb_typeof(e.value) <> 'array' then return false; end if;
  if jsonb_array_length(e.value) > 20 then return false; end if;
  for l in select y from jsonb_array_elements(e.value) y loop
   if jsonb_typeof(l) <> 'string' or (l #>> '{}') !~ '^[A-Za-z0-9_.-]{1,40}$' then return false; end if;
  end loop;
 end loop;
 return true;
end $$;
-- 並べて重なりを除く（同じ構成は送る順が違っても同じ）
create or replace function ftm_stocktake.layout_norm(j jsonb) returns jsonb
language sql immutable as $$
 select coalesce((select jsonb_object_agg(e.key, (select coalesce(jsonb_agg(distinct l order by l), '[]'::jsonb) from jsonb_array_elements_text(e.value) l))
   from jsonb_each(j) e), '{}'::jsonb);
$$;

-- セッションを開く（count 以上）。as_of はサーバーの時刻。
--  同じ ID：同じ構成（構成を送らないときも）なら今のセッションを返す。構成が違えば 409 layout_changed（構成を変えるのは責任者の layout）。
--  確定済みの月・数える月が変わったセッション・入力できない期間は、構成を含めて何も変えずに断る（確かめてから）。
create or replace function ftm_stocktake.op_open(x jsonb, p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path = ftm_stocktake, public, pg_temp as $$
#variable_conflict use_variable
declare store text := x->>'store'; ym text := x->>'ym'; srv text := x->>'serverYm'; sess text := p->>'sessionId'; s ftm_stocktake.sessions; other text; lay jsonb;
begin
 if sess is null then return jsonb_build_object('error', 'bad_value'); end if;
 if p ? 'layout' and not ftm_stocktake.layout_ok(p->'layout') then return jsonb_build_object('error', 'bad_value'); end if;
 lay := case when p ? 'layout' then ftm_stocktake.layout_norm(p->'layout') end;
 select * into s from ftm_stocktake.sessions z where z.session_id = sess for update;
 if s.session_id is not null then
  if s.store_id <> store then return jsonb_build_object('error', 'bad_value'); end if;
  if s.state <> 'open' then return jsonb_build_object('error', 'session_' || s.state, 'sessionId', s.session_id); end if;
  if ftm_stocktake.finalized(store, s.ym) then return jsonb_build_object('error', 'finalized', 'month', s.ym); end if;
  if s.ym is distinct from srv then return jsonb_build_object('error', 'wrong_month', 'month', srv, 'sessionMonth', s.ym); end if;
  if not (x->'lock'->>'open')::boolean then return jsonb_build_object('error', 'locked', 'month', s.ym, 'start', x->'lock'->>'start'); end if;
  if lay is not null and lay is distinct from s.layout then
   return jsonb_build_object('error', 'layout_changed', 'sessionId', s.session_id, 'layout', s.layout, 'layoutVersion', s.layout_version);
  end if;
  return ftm_stocktake.op_catalog(x) || jsonb_build_object('opened', false);
 end if;
 if ftm_stocktake.finalized(store, ym) then return jsonb_build_object('error', 'finalized', 'month', ym); end if;
 if not (x->'lock'->>'open')::boolean then return jsonb_build_object('error', 'locked', 'month', ym, 'start', x->'lock'->>'start'); end if;
 select z.session_id into other from ftm_stocktake.sessions z where z.store_id = store and z.ym = ym and z.state = 'open';
 if other is not null then return jsonb_build_object('error', 'session_open', 'sessionId', other); end if;
 insert into ftm_stocktake.sessions(session_id, store_id, ym, as_of, layout, layout_version, opened_by, opened_by_name)
  values (sess, store, ym, ftm_stocktake.clock(), coalesce(lay, '{}'::jsonb), 1, x->'actor'->>'emp', x->'actor'->>'name');
 insert into ftm_stocktake.log(kind, store_id, ym, session_id, by_emp, by_name) values ('open', store, ym, sess, x->'actor'->>'emp', x->'actor'->>'name');
 return ftm_stocktake.op_catalog(x) || jsonb_build_object('opened', true);
end $$;

-- セッションの構成を変える（lead だけ・版を確かめる）。数えていない置き場を外すと、その置き場の実測なしで確定できる（責任者の判断として記録）。
create or replace function ftm_stocktake.op_layout(x jsonb, p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path = ftm_stocktake, public, pg_temp as $$
#variable_conflict use_variable
declare sess text := x->>'session'; s ftm_stocktake.sessions; lay jsonb;
begin
 if not ftm_stocktake.layout_ok(p->'layout') or jsonb_typeof(p->'expectVersion') is distinct from 'number' or coalesce(p->>'expectVersion', '') !~ '^\d{1,9}$' then
  raise exception 'bad_value';
 end if;
 select * into s from ftm_stocktake.sessions z where z.session_id = sess for update;
 if (p->>'expectVersion')::integer is distinct from s.layout_version then
  return jsonb_build_object('error', 'version_conflict', 'layoutVersion', s.layout_version, 'layout', s.layout);
 end if;
 lay := ftm_stocktake.layout_norm(p->'layout');
 update ftm_stocktake.sessions z set layout = lay, layout_version = s.layout_version + 1 where z.session_id = sess;
 insert into ftm_stocktake.log(kind, store_id, ym, session_id, event_id, before, after, by_emp, by_name)
  values ('layout', x->>'store', x->>'ym', sess, p->>'eventId', jsonb_build_object('layout', s.layout, 'version', s.layout_version),
   jsonb_build_object('layout', lay, 'version', s.layout_version + 1), x->'actor'->>'emp', x->'actor'->>'name');
 return jsonb_build_object('eventId', p->>'eventId', 'sessionId', sess, 'layout', lay, 'layoutVersion', s.layout_version + 1);
end $$;

-- 書かずに見る（preview）・書く（apply）。apply は受け取りの記録と数量を同じ取引で。
--  resolve（lead だけ）：[{cell, expect}]＝手で入れた値（expect）と FTM の値が違うセルで、今も expect のままなら FTM の値にする
--  （この計画から外れたセルは外す）。分ける前の合計（cell＝コード）は、今も expect のままなら内訳への移行を確かめたことにする。
create or replace function ftm_stocktake.op_count(x jsonb, p jsonb, p_apply boolean) returns jsonb
language plpgsql volatile security invoker set search_path = ftm_stocktake, public, pg_temp as $$
#variable_conflict use_variable
declare store text := x->>'store'; ym text := x->>'ym'; sess text := x->>'session'; ev text := p->>'eventId'; emp text := x->'actor'->>'emp';
 nm text := x->'actor'->>'name'; lead boolean := (x->'actor'->>'lead')::boolean; s ftm_stocktake.sessions; take jsonb; pl jsonb; k text; c jsonb;
 wr jsonb := '[]'::jsonb; written jsonb := '{}'::jsonb; res jsonb; rv jsonb; out_ jsonb; rs jsonb;
begin
 select * into s from ftm_stocktake.sessions z where z.session_id = sess;
 -- 競合の解決は責任者だけ（形を先に確かめる）
 if p ? 'resolve' then
  if not lead then return jsonb_build_object('error', 'not_allowed'); end if;
  if jsonb_typeof(p->'resolve') is distinct from 'array' then raise exception 'bad_value'; end if;
  if jsonb_array_length(p->'resolve') > 100
     or exists (select 1 from jsonb_array_elements(p->'resolve') y where jsonb_typeof(y) <> 'object' or coalesce(y->>'cell', '') !~ '^\d{1,19}(:[fr])?$'
       or not (y ? 'expect')) then raise exception 'bad_value'; end if;
  rs := p->'resolve';
 end if;
 -- 書く前に下書きの行を押さえてから読む（読んでから書くまでにほかの端末が書いても上書きしない）
 if p_apply then perform 1 from public.app_state a where a.key = 'inv_count_' || store || '_' || ym for update; end if;
 take := ftm_stocktake.take_entries(sess, coalesce(ev, 'preview'), p->'entries', s.as_of);
 pl := ftm_stocktake.plan(store, ym, sess, ftm_stocktake.session_rows(sess, take->'rows'), rs);
 -- 行が無い月に書くときは、画面と同じ空の下書き {} を作って押さえてから読み直す（書くものが無ければ作らない）
 if p_apply and not exists (select 1 from public.app_state a where a.key = 'inv_count_' || store || '_' || ym)
    and exists (select 1 from jsonb_each(pl->'cells') e where e.value->>'action' is not null) then
  insert into public.app_state(key, value, updated_at) values ('inv_count_' || store || '_' || ym, '{}'::jsonb, now()) on conflict (key) do nothing;
  perform 1 from public.app_state a where a.key = 'inv_count_' || store || '_' || ym for update;
  pl := ftm_stocktake.plan(store, ym, sess, ftm_stocktake.session_rows(sess, take->'rows'), rs);
 end if;
 -- 競合の解決（今も見た値のままのセルだけ。分ける前の合計は plan が見た）
 if rs is not null then
  for rv in select y from jsonb_array_elements(rs) y loop
   c := pl->'cells'->(rv->>'cell');
   if c is not null and c->>'status' = 'conflict' and not coalesce((c->>'unsplit')::boolean, false) and (c->'current' = rv->'expect'
      or (case when jsonb_typeof(c->'current') = 'number' and jsonb_typeof(rv->'expect') = 'number' then (c->>'current')::numeric = (rv->>'expect')::numeric else false end)) then
    pl := jsonb_set(pl, array['cells', rv->>'cell'], c || jsonb_build_object('status', 'write',
      'action', case when coalesce((c->>'orphan')::boolean, false) then 'withdraw' else 'write' end, 'resolved', true));
   end if;
  end loop;
 end if;
 for k, c in select e.key, e.value from jsonb_each(pl->'cells') e loop
  if c->>'action' = 'write' then wr := wr || jsonb_build_array(jsonb_build_object('cell', k, 'value', c->'proposed'));
  elsif c->>'action' = 'withdraw' then wr := wr || jsonb_build_array(jsonb_build_object('cell', k, 'value', 'null'::jsonb)); end if;
 end loop;
 if p_apply then
  -- 実測を保存して（同じ商品・置き場は新しい版で置き換え）、セルを書く
  insert into ftm_stocktake.counts as z(session_id, item_id, location_id, qty, unit, bucket, line_revision, counted_at, vendor, name, area, event_id, actor)
   select sess, r->>'item_id', r->>'location_id', (r->>'qty')::numeric, r->>'unit', r->>'bucket', (r->>'line_revision')::integer,
    nullif(r->>'counted_at', '')::timestamptz, r->>'vendor', r->>'name', r->>'area', ev, emp
   from jsonb_array_elements(take->'rows') r
   on conflict (session_id, item_id, location_id) do update set qty = excluded.qty, unit = excluded.unit, bucket = excluded.bucket,
    line_revision = excluded.line_revision, counted_at = excluded.counted_at, vendor = excluded.vendor, name = excluded.name, area = excluded.area,
    event_id = excluded.event_id, actor = excluded.actor, updated_at = now()
   where excluded.line_revision > z.line_revision;
  if jsonb_array_length(wr) > 0 then
   perform ftm_stocktake.write_cells(store, ym, sess, ev, emp, nm, wr);
   select coalesce(jsonb_object_agg(w->>'cell', true), '{}'::jsonb) into written from jsonb_array_elements(wr) w;
  end if;
 end if;
 out_ := ftm_stocktake.plan_out(pl, case when p_apply then 'apply' else 'preview' end, written);
 res := jsonb_build_object('eventId', ev, 'sessionId', sess, 'store', store, 'month', ym, 'dryRun', not p_apply,
  'written', case when p_apply then jsonb_array_length(wr) else 0 end, 'wouldWrite', case when p_apply then null else jsonb_array_length(wr) end,
  'lines', take->'results', 'items', out_->'items', 'cells', out_->'cells', 'counts', out_->'counts',
  'entries', (select coalesce(jsonb_agg(y), '[]'::jsonb) from jsonb_array_elements(pl->'entries') y
    where exists (select 1 from jsonb_array_elements(take->'results') t where t->>'itemId' = y->>'itemId' and t->>'locationId' = y->>'locationId')),
  'draftRevision', ftm_stocktake.draft_revision(store, ym));
 return res;
end $$;

-- 送った操作の結果のうち、その人に見せる欄（金額は責任者だけ）。数える人に見せるのは自分の apply の数量の欄だけ。
create or replace function ftm_stocktake.event_view(p_op text, p_res jsonb, p_lead boolean) returns jsonb
language sql immutable as $$
 select case when p_lead then p_res
  when p_op = 'apply' then (select coalesce(jsonb_object_agg(t.k, t.v), '{}'::jsonb) from jsonb_each(p_res) t(k, v)
    where t.k in ('eventId', 'sessionId', 'store', 'month', 'written', 'counts', 'items', 'cells', 'lines', 'draftRevision'))
  else jsonb_build_object('eventId', p_res->'eventId') end;
$$;

-- 今の状態（読むだけ）。eventIds（100 まで）：このセッションのその操作が受け付けられたか（eventId・op・時刻）。
-- 結果（result）は本人が送った操作で、今の権限で見られるものだけ（責任者＝全部、数える人＝自分の apply の数量の欄）。ほかの人の操作の結果・金額は返さない。
create or replace function ftm_stocktake.op_status(x jsonb, p jsonb) returns jsonb
language plpgsql stable security invoker set search_path = ftm_stocktake, public, pg_temp as $$
#variable_conflict use_variable
declare store text := x->>'store'; ym text := x->>'ym'; sess text := x->>'session'; s ftm_stocktake.sessions; pl jsonb; out_ jsonb; evs jsonb;
 me text := x->'actor'->>'emp'; lead boolean := coalesce((x->'actor'->>'lead')::boolean, false);
begin
 if p ? 'eventIds' then
  if jsonb_typeof(p->'eventIds') is distinct from 'array' then raise exception 'bad_value'; end if;
  if jsonb_array_length(p->'eventIds') > 100 or exists (select 1 from jsonb_array_elements(p->'eventIds') y where jsonb_typeof(y) <> 'string') then
   raise exception 'bad_value';
  end if;
 end if;
 select * into s from ftm_stocktake.sessions z where z.session_id = sess;
 pl := ftm_stocktake.plan(store, ym, sess, ftm_stocktake.session_rows(sess, null));
 out_ := ftm_stocktake.plan_out(pl, 'status', '{}'::jsonb);
 select coalesce(jsonb_agg(jsonb_build_object('eventId', e.event_id, 'op', e.op, 'at', e.at, 'accepted', true)
    || case when e.actor is not distinct from me and (lead or e.op = 'apply') then jsonb_build_object('result', ftm_stocktake.event_view(e.op, e.result, lead))
       else '{}'::jsonb end
    order by e.at, e.event_id), '[]'::jsonb) into evs
  from ftm_stocktake.events e where e.session_id = sess
   and e.event_id in (select jsonb_array_elements_text(case when jsonb_typeof(p->'eventIds') = 'array' then p->'eventIds' else '[]'::jsonb end));
 return jsonb_build_object('store', store, 'month', ym, 'sessionId', sess, 'state', s.state, 'asOf', s.as_of, 'finalized', ftm_stocktake.finalized(store, ym),
  'finalizedAt', s.finalized_at, 'lock', x->'lock', 'catalogVersion', ftm_stocktake.catalog_version(store, ym), 'draftRevision', ftm_stocktake.draft_revision(store, ym),
  'layoutVersion', s.layout_version, 'items', out_->'items', 'cells', out_->'cells', 'counts', out_->'counts', 'events', evs);
end $$;

-- 紐づけ・換算・品目ごとの区分を保存（lead だけ・品目ごとに版を確かめる）。承認は別々に記録（だれ・いつ）。
create or replace function ftm_stocktake.op_mapping(x jsonb, p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path = ftm_stocktake, public, pg_temp as $$
#variable_conflict use_variable
declare store text := x->>'store'; ym text := x->>'ym'; emp text := x->'actor'->>'emp'; nm text := x->'actor'->>'name'; ev text := p->>'eventId';
 i jsonb; m ftm_stocktake.mappings; res jsonb := '[]'::jsonb; nv integer; pc bigint; v_fp text; v_unit text; kind text; new_factor boolean; new_buckets boolean; same_code boolean;
begin
 if jsonb_typeof(p->'items') is distinct from 'array' then raise exception 'bad_value'; end if;
 if jsonb_array_length(p->'items') = 0 or jsonb_array_length(p->'items') > 100 then raise exception 'bad_value'; end if;
 for i in select y from jsonb_array_elements(p->'items') y loop
  kind := i->>'kind';
  if jsonb_typeof(i) <> 'object' or coalesce(i->>'itemId', '') !~ '^([A-Za-z0-9_.-]{1,40}|plus:\d{1,15})$' or coalesce(kind, '') not in ('link', 'order_only', 'stocktake_add', 'plus_direct') then raise exception 'bad_value'; end if;
  if (kind = 'plus_direct') <> (left(i->>'itemId', 5) = 'plus:') then raise exception 'bad_value'; end if;
  -- 版は必須（無い・数でない・整数でなければ断る。前の版を上書きしない）
  if jsonb_typeof(i->'expectVersion') is distinct from 'number' or coalesce(i->>'expectVersion', '') !~ '^\d{1,9}$' then raise exception 'bad_value'; end if;
  if kind = 'link' and (coalesce(i->>'plusCode', '') !~ '^\d{1,15}$' or coalesce(i->>'ftmVendor', '') = '' or coalesce(i->>'ftmName', '') = '' or coalesce(i->>'ftmUnit', '') = ''
     or length(i->>'ftmVendor') > 120 or length(i->>'ftmName') > 200 or length(i->>'ftmUnit') > 30) then raise exception 'bad_value'; end if;
  if i ? 'factor' then
   if jsonb_typeof(i->'factor') is distinct from 'number' or (i->>'factor') !~ '^\d{1,7}(\.\d{1,6})?$' or kind <> 'link' then raise exception 'bad_value'; end if;
   if (i->>'factor')::numeric <= 0 then raise exception 'bad_value'; end if;
  end if;
  if i ? 'buckets' then
   if jsonb_typeof(i->'buckets') is distinct from 'object' then raise exception 'bad_value'; end if;
   if exists (select 1 from jsonb_each(i->'buckets') b
     where jsonb_typeof(b.value) <> 'string' or (b.value #>> '{}') not in ('f', 'r', 'none') or b.key !~ '^([A-Za-z0-9_.-]{1,40}|\*)$') then raise exception 'bad_value'; end if;
  end if;
  m := null; select * into m from ftm_stocktake.mappings z where z.store_id = store and z.item_id = i->>'itemId' for update;
  if (i->>'expectVersion')::integer is distinct from coalesce(m.version, 0) then
   res := res || jsonb_build_array(jsonb_build_object('itemId', i->>'itemId', 'status', 'version_conflict', 'version', coalesce(m.version, 0))); continue;
  end if;
  pc := case when kind = 'plus_direct' then substr(i->>'itemId', 6)::bigint when kind = 'link' then (i->>'plusCode')::bigint end;
  v_fp := null; v_unit := null;
  if pc is not null then
   select z.plus_fp, z.unit into v_fp, v_unit from ftm_stocktake.items(store, ym) z where z.code = pc;
   if not found then res := res || jsonb_build_array(jsonb_build_object('itemId', i->>'itemId', 'status', 'plus_not_in_store')); continue; end if;
  end if;
  same_code := m.item_id is not null and m.kind = kind and m.plus_code is not distinct from pc;
  new_factor := i ? 'factor' or kind = 'plus_direct';
  new_buckets := i ? 'buckets';
  insert into ftm_stocktake.mapping_log(store_id, item_id, before, after, by_emp, by_name, event_id)
   values (store, i->>'itemId', case when m.item_id is not null then to_jsonb(m) end, i, emp, nm, ev);
  insert into ftm_stocktake.mappings as z(store_id, item_id, kind, plus_code, ftm_vendor, ftm_name, ftm_unit, plus_fp, link_by, link_by_name, link_at,
    factor, factor_ftm_unit, factor_plus_unit, factor_by, factor_by_name, factor_at, buckets, buckets_by, buckets_by_name, buckets_at, version, updated_at)
  values (store, i->>'itemId', kind, pc, i->>'ftmVendor', i->>'ftmName', i->>'ftmUnit', v_fp, emp, nm, now(),
    -- 換算：送ったときだけ承認し直す。品が変われば前の承認は外れる
    case when kind = 'plus_direct' then 1 when i ? 'factor' then (i->>'factor')::numeric when same_code then m.factor end,
    case when kind = 'plus_direct' then v_unit when i ? 'factor' then i->>'ftmUnit' when same_code then m.factor_ftm_unit end,
    case when kind in ('plus_direct') or i ? 'factor' then v_unit when same_code then m.factor_plus_unit end,
    case when new_factor then emp when same_code then m.factor_by end, case when new_factor then nm when same_code then m.factor_by_name end,
    case when new_factor then now() when same_code then m.factor_at end,
    case when new_buckets then i->'buckets' when m.item_id is not null then m.buckets else '{}'::jsonb end,
    case when new_buckets then emp else m.buckets_by end, case when new_buckets then nm else m.buckets_by_name end,
    case when new_buckets then now() else m.buckets_at end,
    coalesce(m.version, 0) + 1, now())
  on conflict (store_id, item_id) do update set kind = excluded.kind, plus_code = excluded.plus_code, ftm_vendor = excluded.ftm_vendor, ftm_name = excluded.ftm_name,
    ftm_unit = excluded.ftm_unit, plus_fp = excluded.plus_fp, link_by = excluded.link_by, link_by_name = excluded.link_by_name, link_at = excluded.link_at,
    factor = excluded.factor, factor_ftm_unit = excluded.factor_ftm_unit, factor_plus_unit = excluded.factor_plus_unit, factor_by = excluded.factor_by,
    factor_by_name = excluded.factor_by_name, factor_at = excluded.factor_at, buckets = excluded.buckets, buckets_by = excluded.buckets_by,
    buckets_by_name = excluded.buckets_by_name, buckets_at = excluded.buckets_at, version = excluded.version, updated_at = now()
  returning z.version into nv;
  res := res || jsonb_build_array(jsonb_build_object('itemId', i->>'itemId', 'status', 'saved', 'version', nv));
 end loop;
 return jsonb_build_object('eventId', ev, 'items', res, 'catalogVersion', ftm_stocktake.catalog_version(store, ym));
end $$;

-- 店の置き場の区分を保存（lead だけ・版を確かめる）
create or replace function ftm_stocktake.op_locations(x jsonb, p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path = ftm_stocktake, public, pg_temp as $$
#variable_conflict use_variable
declare store text := x->>'store'; ym text := x->>'ym'; c ftm_stocktake.store_cfg; nv integer;
begin
 -- 区分と版は必須（無い・型が違えば断る。前の版を上書きしない）。形は順に確かめる
 if jsonb_typeof(p->'buckets') is distinct from 'object' or jsonb_typeof(p->'expectVersion') is distinct from 'number'
    or coalesce(p->>'expectVersion', '') !~ '^\d{1,9}$' then raise exception 'bad_value'; end if;
 if (select count(*) from jsonb_object_keys(p->'buckets')) > 50
    or exists (select 1 from jsonb_each(p->'buckets') b where jsonb_typeof(b.value) <> 'string' or (b.value #>> '{}') not in ('f', 'r', 'none')
      or b.key !~ '^[A-Za-z0-9_.-]{1,40}$') then raise exception 'bad_value'; end if;
 select * into c from ftm_stocktake.store_cfg z where z.store_id = store for update;
 if (p->>'expectVersion')::integer is distinct from coalesce(c.version, 0) then return jsonb_build_object('error', 'version_conflict', 'version', coalesce(c.version, 0)); end if;
 insert into ftm_stocktake.store_cfg as z(store_id, buckets, version, by_emp, by_name, at)
  values (store, p->'buckets', coalesce(c.version, 0) + 1, x->'actor'->>'emp', x->'actor'->>'name', now())
  on conflict (store_id) do update set buckets = excluded.buckets, version = excluded.version, by_emp = excluded.by_emp, by_name = excluded.by_name, at = excluded.at
  returning z.version into nv;
 insert into ftm_stocktake.log(kind, store_id, ym, event_id, before, after, by_emp, by_name)
  values ('locations', store, ym, p->>'eventId', case when c.store_id is not null then c.buckets end, p->'buckets', x->'actor'->>'emp', x->'actor'->>'name');
 return jsonb_build_object('eventId', p->>'eventId', 'version', nv, 'buckets', p->'buckets', 'catalogVersion', ftm_stocktake.catalog_version(store, ym));
end $$;

-- 確定の前に見る金額（lead だけ・書かない）。前の月の確定と比べた差も。
create or replace function ftm_stocktake.op_summary(x jsonb, p jsonb) returns jsonb
language plpgsql stable security invoker set search_path = ftm_stocktake, public, pg_temp set extra_float_digits = 1 as $$
#variable_conflict use_variable
declare store text := x->>'store'; ym text := x->>'ym'; sess text := x->>'session'; t jsonb; prev jsonb; pv jsonb := '{}'::jsonb; l jsonb; rows_ jsonb := '[]'::jsonb;
 pl jsonb; out_ jsonb; blocking jsonb;
begin
 t := ftm_stocktake.totals(store, ym);
 prev := ftm_stocktake.kv('spl_inv_hist_' || store || '_' || ftm_stocktake.ym_shift(ym, -1));
 if jsonb_typeof(prev) = 'array' and jsonb_array_length(prev) > 0 and jsonb_typeof(prev->-1->'lines') = 'array' then
  select coalesce(jsonb_object_agg(z->>'code', jsonb_build_object('qty', z->'actual', 'value', z->'value')), '{}'::jsonb) into pv from jsonb_array_elements(prev->-1->'lines') z;
 end if;
 for l in select y from jsonb_array_elements(t->'lines') y loop
  rows_ := rows_ || jsonb_build_array(jsonb_build_object('code', l->'code', 'name', l->'name', 'vendor', l->'vendor', 'unit', l->'unit', 'qty', l->'actual',
   'frz', l->'frz', 'rfg', l->'rfg', 'unitVal', l->'unitVal', 'amount', l->'value', 'manualPrice', l ? 'manual', 'noPrice', l ? 'noPrice',
   'prevQty', pv->(l->>'code')->'qty', 'prevAmount', pv->(l->>'code')->'value',
   'diffAmount', case when jsonb_typeof(pv->(l->>'code')->'value') = 'number' then to_jsonb((l->>'value')::double precision - (pv->(l->>'code')->>'value')::double precision) end));
 end loop;
 pl := ftm_stocktake.plan(store, ym, sess, ftm_stocktake.session_rows(sess, null));
 out_ := ftm_stocktake.plan_out(pl, 'status', '{}'::jsonb);
 blocking := ftm_stocktake.blocking(out_);
 return jsonb_build_object('store', store, 'month', ym, 'sessionId', sess, 'grand', t->'grand', 'grandCents', t->'grandCents', 'perVendor', t->'perVendor',
  'perClass', t->'perClass', 'lines', rows_, 'missing', t->'missing', 'badCount', t->'badCount', 'classUnknown', t->'classUnknown', 'noPrice', t->'noPrice',
  'vendorVariants', t->'vendorVariants', 'blocking', blocking, 'finalizeOn', (x->'cfg'->>'finalize_on')::boolean,
  'ready', jsonb_array_length(t->'missing') = 0 and jsonb_array_length(t->'badCount') = 0 and jsonb_array_length(t->'classUnknown') = 0
    and jsonb_array_length(t->'vendorVariants') = 0 and jsonb_array_length(blocking) = 0 and jsonb_array_length(t->'lines') > 0,
  'draftRevision', ftm_stocktake.draft_revision(store, ym), 'catalogVersion', ftm_stocktake.catalog_version(store, ym),
  'prevMonth', ftm_stocktake.ym_shift(ym, -1), 'prevGrand', case when jsonb_typeof(prev) = 'array' and jsonb_array_length(prev) > 0 then prev->-1->'grand' end);
end $$;

-- 確定（lead・全品・保留／競合／再送待ちなし・見た金額と版が今と同じときだけ）。今の確定と同じ計算と保存先。
create or replace function ftm_stocktake.op_finalize(x jsonb, p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path = ftm_stocktake, public, pg_temp set extra_float_digits = 1 as $$
#variable_conflict use_variable
declare store text := x->>'store'; ym text := x->>'ym'; sess text := x->>'session'; ev text := p->>'eventId'; nm text := x->'actor'->>'name';
 t jsonb; pl jsonb; out_ jsonb; blocking jsonb; dr text; cv text; nowt timestamptz; snap jsonb; fc jsonb; fc_prev jsonb; legacy jsonb; virt boolean;
 begin_inv double precision; beg_auto jsonb; fc_out jsonb; grand double precision; endinv bigint; ack text[]; nop text[];
begin
 -- 見た値（confirm）は必須：金額（セント・整数）・下書きの版・品目表の版。無い・型が違えば断る（NULL の比べで通さない）。
 -- 単価未設定の品の確かめ（noPriceAck）は送るなら配列（送らなければ空＝単価未設定の品があれば確定しない）。
 if jsonb_typeof(p->'confirm') is distinct from 'object'
    or jsonb_typeof(p->'confirm'->'grandCents') is distinct from 'number' or coalesce(p->'confirm'->>'grandCents', '') !~ '^-?\d{1,15}$'
    or jsonb_typeof(p->'confirm'->'draftRevision') is distinct from 'string' or jsonb_typeof(p->'confirm'->'catalogVersion') is distinct from 'string'
    or (p->'confirm' ? 'noPriceAck' and jsonb_typeof(p->'confirm'->'noPriceAck') is distinct from 'array') then raise exception 'bad_value'; end if;
 if not (x->'cfg'->>'finalize_on')::boolean then return jsonb_build_object('error', 'finalize_off'); end if;
 -- 下書きを押さえる（確かめてから書くまでにほかの端末が変えない）
 perform 1 from public.app_state a where a.key = 'inv_count_' || store || '_' || ym for update;
 if ftm_stocktake.finalized(store, ym) then return jsonb_build_object('error', 'finalized', 'month', ym); end if;
 dr := ftm_stocktake.draft_revision(store, ym); cv := ftm_stocktake.catalog_version(store, ym);
 if p->'confirm'->>'draftRevision' is distinct from dr or p->'confirm'->>'catalogVersion' is distinct from cv then
  return jsonb_build_object('error', 'stale_draft', 'draftRevision', dr, 'catalogVersion', cv);
 end if;
 pl := ftm_stocktake.plan(store, ym, sess, ftm_stocktake.session_rows(sess, null));
 out_ := ftm_stocktake.plan_out(pl, 'status', '{}'::jsonb);
 blocking := ftm_stocktake.blocking(out_);
 if jsonb_array_length(blocking) > 0 then return jsonb_build_object('error', 'not_ready', 'blocking', blocking); end if;
 t := ftm_stocktake.totals(store, ym);
 if jsonb_array_length(t->'missing') > 0 then return jsonb_build_object('error', 'not_all_counted', 'missing', t->'missing'); end if;
 if jsonb_array_length(t->'badCount') > 0 then return jsonb_build_object('error', 'bad_count', 'codes', t->'badCount'); end if;
 if jsonb_array_length(t->'classUnknown') > 0 then return jsonb_build_object('error', 'class_unknown', 'codes', t->'classUnknown'); end if;
 if jsonb_array_length(t->'vendorVariants') > 0 then return jsonb_build_object('error', 'vendor_variants', 'vendors', t->'vendorVariants'); end if;
 if jsonb_array_length(t->'lines') = 0 then return jsonb_build_object('error', 'not_all_counted', 'missing', '[]'::jsonb); end if;
 -- 見た金額（セント）と同じか・単価が未設定の品を知ったうえか（黙って 0 ドルにしない）
 if (p->'confirm'->>'grandCents')::numeric is distinct from (t->>'grandCents')::numeric then
  return jsonb_build_object('error', 'amount_changed', 'grandCents', t->'grandCents');
 end if;
 nop := array(select y from jsonb_array_elements_text(t->'noPrice') y order by 1);
 ack := array(select y from jsonb_array_elements_text(case when jsonb_typeof(p->'confirm'->'noPriceAck') = 'array' then p->'confirm'->'noPriceAck' else '[]'::jsonb end) y order by 1);
 if nop is distinct from ack then return jsonb_build_object('error', 'no_price_unacknowledged', 'noPrice', t->'noPrice'); end if;
 -- 前の 1 行の原価の記録を移していない店は止める（画面が先に移す）
 legacy := ftm_stocktake.kv('fc_monthly_' || store);
 if jsonb_typeof(legacy) = 'object' and not ftm_stocktake.truthy(legacy->'_migrated') then return jsonb_build_object('error', 'legacy_fc'); end if;
 nowt := ftm_stocktake.clock(); grand := (t->>'grand')::double precision;
 endinv := case when grand - floor(grand) >= 0.5 then floor(grand) + 1 else floor(grand) end;   -- JS の Math.round
 snap := jsonb_build_object('date', to_char(nowt at time zone 'Pacific/Honolulu', 'YYYY/MM/DD HH24:MI'), 'ym', ym, 'by', nm, 'via', 'FTM',
  'mode', 'monthly', 'grand', t->'grand', 'perClass', t->'perClass', 'perVendor', t->'perVendor', 'lines', t->'lines', '_mut', ftm_stocktake.ms(nowt));
 insert into public.app_state(key, value, updated_at) values ('spl_inv_hist_' || store || '_' || ym, jsonb_build_array(snap), now())
  on conflict (key) do update set value = excluded.value, updated_at = now()
  where public.app_state.value is null or jsonb_typeof(public.app_state.value) <> 'array' or jsonb_array_length(public.app_state.value) = 0;
 if (select a.value->0->>'_mut' from public.app_state a where a.key = 'spl_inv_hist_' || store || '_' || ym) is distinct from (snap->>'_mut') then raise exception 'finalized'; end if;
 -- 原価（Food Cost）の月の行：画面の getFcMonthly → saveInventory → setFcMonthly と同じ。
 -- 行を押さえてから読む（読んでから書くまでに画面の保存が入っても、その保存を消さない）
 perform 1 from public.app_state a where a.key = 'fc_monthly_' || store || '_' || ym for update;
 fc := ftm_stocktake.kv('fc_monthly_' || store || '_' || ym);
 fc_prev := ftm_stocktake.kv('fc_monthly_' || store || '_' || ftm_stocktake.ym_shift(ym, -1));
 virt := fc is null or not ftm_stocktake.truthy(fc);
 if not virt then
  if fc_prev is not null and ftm_stocktake.truthy(fc_prev) and coalesce(ftm_stocktake.num(fc_prev->'endInv'), 0) > 0
     and coalesce(ftm_stocktake.num(fc->'beginInv'), 0) <> ftm_stocktake.num(fc_prev->'endInv') then
   fc := fc || jsonb_build_object('beginInv', ftm_stocktake.num(fc_prev->'endInv'), 'beginAuto', true);
  end if;
  begin_inv := coalesce(ftm_stocktake.num(fc->'beginInv'), 0);
  beg_auto := case when ftm_stocktake.truthy(fc->'beginAuto') then fc->'beginAuto' when begin_inv > 0 then null else 'false'::jsonb end;
 else
  begin_inv := case when fc_prev is not null and ftm_stocktake.truthy(fc_prev) then coalesce(ftm_stocktake.num(fc_prev->'endInv'), 0) else 0 end;
  beg_auto := to_jsonb(begin_inv > 0);
  fc := '{}'::jsonb;
 end if;
 fc_out := jsonb_build_object('beginInv', begin_inv, 'endInv', endinv, 'invMonth', ym,
  'sales', coalesce(ftm_stocktake.num(fc->'sales'), 0),
  'history', (case when jsonb_typeof(fc->'history') = 'array' then fc->'history' else '[]'::jsonb end)
    || jsonb_build_array(jsonb_build_object('date', to_char(nowt at time zone 'Pacific/Honolulu', 'YYYY/MM/DD'), 'endInv', endinv, 'by', nm, 'redo', false)),
  '_at', ftm_stocktake.ms(nowt), '_by', nm);
 if beg_auto is not null then fc_out := fc_out || jsonb_build_object('beginAuto', beg_auto); end if;
 insert into public.app_state(key, value, updated_at) values ('fc_monthly_' || store || '_' || ym, fc_out, now())
  on conflict (key) do update set value = excluded.value, updated_at = now();
 update ftm_stocktake.sessions z set state = 'finalized', finalized_at = now(), finalized_by = x->'actor'->>'emp', finalize_event = ev where z.session_id = sess;
 insert into ftm_stocktake.log(kind, store_id, ym, session_id, event_id, after, by_emp, by_name)
  values ('finalize', store, ym, sess, ev, jsonb_build_object('grand', t->'grand', 'lines', jsonb_array_length(t->'lines'), 'endInv', endinv), x->'actor'->>'emp', nm);
 return jsonb_build_object('eventId', ev, 'sessionId', sess, 'store', store, 'month', ym, 'finalized', true, 'grand', t->'grand', 'grandCents', t->'grandCents',
  'endInv', endinv, 'lines', jsonb_array_length(t->'lines'), 'perVendor', t->'perVendor', 'perClass', t->'perClass');
end $$;

-- セッションを中止する（lead だけ・確定する前だけ。確定したセッションは finalized で終わり、close は 409 session_finalized で何も書かない）。
-- 書いた数は下書きに残る（取り消すときは手順の undo_event）。FTM の画面を閉じるだけなら送らない。
create or replace function ftm_stocktake.op_close(x jsonb, p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path = ftm_stocktake, public, pg_temp as $$
#variable_conflict use_variable
declare sess text := x->>'session';
begin
 update ftm_stocktake.sessions z set state = 'closed', closed_at = now(), closed_by = x->'actor'->>'emp', close_note = left(p->>'note', 300)
  where z.session_id = sess and z.state = 'open';
 insert into ftm_stocktake.log(kind, store_id, ym, session_id, event_id, by_emp, by_name, note)
  values ('close', x->>'store', x->>'ym', sess, p->>'eventId', x->'actor'->>'emp', x->'actor'->>'name', left(p->>'note', 300));
 return jsonb_build_object('eventId', p->>'eventId', 'sessionId', sess, 'state', 'closed');
end $$;

-- ===================== 入口（service_role だけ。関数 ftm-stocktake が呼ぶ） =====================
-- FTM の連携の鍵は今のもの（invoice_settings 'ftm'・経費と同じ。新しい鍵は作らない）。ここは照合値と、窓口が開いているか（FTM の共通受付と棚卸しの窓口の両方）を返す。
create or replace function public.ftm_stocktake_key(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path = ftm_stocktake, public, pg_temp as $$
#variable_conflict use_variable
declare v jsonb; on_ boolean;
begin
 select s.enabled into on_ from ftm_stocktake.settings s where s.id = 1;
 if to_regclass('public.invoice_settings') is not null then
  execute $q$ select value from public.invoice_settings where key = 'ftm' $q$ into v;
 end if;
 return jsonb_build_object('sha256', v->>'sha256', 'enabled', coalesce(on_, false) and coalesce((v->>'enabled')::boolean, false));
end $$;

create or replace function public.ftm_stocktake_rpc(p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path = ftm_stocktake, public, pg_temp as $$
#variable_conflict use_variable
declare
 op text := p->>'op'; store text := p->>'store'; emp text := p->'actor'->>'employeeId'; sess text := p->>'sessionId'; ev text := p->>'eventId';
 cfg ftm_stocktake.settings; a jsonb; today date; ym text; srv text; s ftm_stocktake.sessions; x jsonb; h text; prior ftm_stocktake.events; res jsonb;
 writes boolean; needs_event boolean;
begin
 if jsonb_typeof(p) is distinct from 'object' then return jsonb_build_object('error', 'bad_value'); end if;
 if op is null or op not in ('catalog', 'open', 'match', 'preview', 'apply', 'status', 'mapping', 'locations', 'layout', 'summary', 'finalize', 'close') then
  return jsonb_build_object('error', 'unknown_op');
 end if;
 select * into cfg from ftm_stocktake.settings where id = 1;
 if not coalesce(cfg.enabled, false) then return jsonb_build_object('error', 'off'); end if;
 if coalesce(store, '') = '' or not (store = any(cfg.stores)) then return jsonb_build_object('error', 'store_not_enabled'); end if;
 -- 試しの画面・見本の送信は棚卸しにしない（FTM のテスト画面と完全に分ける）。dryRun の印には頼らない（書かないのは preview だけ）
 if coalesce(p->>'source', '') <> 'ftm_stocktake' then return jsonb_build_object('error', 'bad_source'); end if;
 if ftm_stocktake.truthy(p->'test') or (p ? 'env' and p->>'env' is distinct from 'production') or sess ~* '^(demo|test|sample)' or ev ~* '^(demo|test|sample)' then
  return jsonb_build_object('error', 'test_origin');
 end if;
 if p ? 'dryRun' then return jsonb_build_object('error', 'bad_value'); end if;
 if sess is not null and sess !~ '^[A-Za-z0-9_.:-]{8,80}$' then return jsonb_build_object('error', 'bad_value'); end if;
 if ev is not null and ev !~ '^[A-Za-z0-9_.:-]{6,100}$' then return jsonb_build_object('error', 'bad_value'); end if;
 writes := op in ('open', 'apply', 'mapping', 'locations', 'layout', 'finalize', 'close');
 needs_event := op in ('apply', 'mapping', 'locations', 'layout', 'finalize', 'close');
 if needs_event and ev is null then return jsonb_build_object('error', 'bad_value'); end if;
 -- 呼んだ人を毎回確かめる（FTM が確かめた社員 ID・在籍・店・役目）
 a := ftm_stocktake.actor(emp, store);
 if (a->>'ok')::boolean is not true then return jsonb_build_object('error', coalesce(a->>'why', 'employee_unknown')); end if;
 if (a->>'count')::boolean is not true then return jsonb_build_object('error', 'not_allowed'); end if;
 if op in ('mapping', 'locations', 'layout', 'summary', 'finalize', 'close') and (a->>'lead')::boolean is not true then return jsonb_build_object('error', 'not_allowed'); end if;
 -- 書く操作は店ごとに 1 つずつ（この先は前の操作が終わったあとの値を読む）
 if writes then perform pg_advisory_xact_lock(hashtext('ftm_stocktake'), hashtext(store)); end if;
 -- 同じ操作の送り直し：同じ ID・同じ中身は前の答え、中身が違えば断る
 if needs_event then
  h := md5((p - 'eventId')::text);
  select * into prior from ftm_stocktake.events e where e.event_id = ev;
  if prior.event_id is not null then
   if prior.body_hash = h and prior.store_id = store then return prior.result || jsonb_build_object('replay', true); end if;
   return jsonb_build_object('error', 'event_conflict');
  end if;
 end if;
 -- 数える月はサーバーが決める（srv）。セッションがあれば読むのはそのセッションの月（ym）。書くのは srv と同じ月のセッションだけ
 today := ftm_stocktake.hst_day(ftm_stocktake.clock());
 srv := ftm_stocktake.server_ym(store, today);
 ym := srv;
 if sess is not null then
  select * into s from ftm_stocktake.sessions z where z.session_id = sess;
  if s.session_id is not null and s.store_id <> store then return jsonb_build_object('error', 'bad_value'); end if;
  if s.session_id is not null then ym := s.ym; end if;
 end if;
 if p ? 'month' and p->>'month' is distinct from ym then return jsonb_build_object('error', 'wrong_month', 'month', ym); end if;
 x := jsonb_build_object('store', store, 'ym', ym, 'serverYm', srv, 'today', to_char(today, 'YYYY-MM-DD'), 'actor', a, 'session', sess,
  'lock', ftm_stocktake.lock_state(store, ym, today), 'cfg', to_jsonb(cfg));
 if op = 'catalog' then return ftm_stocktake.op_catalog(x); end if;
 if op = 'match' then return ftm_stocktake.op_match(x, p); end if;
 if op = 'open' then return ftm_stocktake.op_open(x, p); end if;
 if op = 'mapping' then res := ftm_stocktake.op_mapping(x, p);
 elsif op = 'locations' then res := ftm_stocktake.op_locations(x, p);
 else
  -- ここから先はセッションが要る
  if s.session_id is null then return jsonb_build_object('error', 'no_session'); end if;
  if op = 'status' then return ftm_stocktake.op_status(x, p); end if;
  if op = 'summary' then return ftm_stocktake.op_summary(x, p); end if;
  -- 確定したセッションはここで終わり（close も書かない＝session_finalized）。close は確定する前の中止だけ
  if s.state <> 'open' then return jsonb_build_object('error', 'session_' || s.state, 'sessionId', s.session_id); end if;
  if op = 'close' then res := ftm_stocktake.op_close(x, p);
  else
   if not (x->'lock'->>'open')::boolean then return jsonb_build_object('error', 'locked', 'month', ym, 'start', x->'lock'->>'start'); end if;
   if ftm_stocktake.finalized(store, ym) then return jsonb_build_object('error', 'finalized', 'month', ym); end if;
   -- 数える月が変わった（例：次の月の 25 日を過ぎた）セッションには書かない・確定しない。前の月の訂正は今の画面の「修正」
   if s.ym is distinct from srv then return jsonb_build_object('error', 'wrong_month', 'month', srv, 'sessionMonth', s.ym); end if;
   if op = 'layout' then res := ftm_stocktake.op_layout(x, p);
   else
    if p->>'catalogVersion' is distinct from ftm_stocktake.catalog_version(store, ym) then
     return jsonb_build_object('error', 'stale_catalog', 'catalogVersion', ftm_stocktake.catalog_version(store, ym));
    end if;
    if op = 'preview' then return ftm_stocktake.op_count(x, p, false); end if;
    if op = 'apply' then res := ftm_stocktake.op_count(x, p, true);
    elsif op = 'finalize' then res := ftm_stocktake.op_finalize(x, p); end if;
   end if;
  end if;
 end if;
 -- 断った答え（error）は記録しない（同じ ID で直して送れる）
 if res ? 'error' then return res; end if;
 insert into ftm_stocktake.events(event_id, op, store_id, ym, session_id, body_hash, actor, result) values (ev, op, store, ym, sess, h, a->>'emp', res);
 return res;
end $$;

-- 取り消し（手順から。FTM からは呼べない）：その操作で書いたセルを、今も FTM の書いたままのときだけ前の値に戻す。手で直したセルは戻さない。確定済みの月は触らない
create or replace function ftm_stocktake.undo_event(p_event text, p_by text) returns jsonb
language plpgsql volatile security invoker set search_path = ftm_stocktake, public, pg_temp as $$
#variable_conflict use_variable
declare l record; k text; v jsonb; done integer := 0; kept jsonb := '[]'::jsonb; t bigint; cur jsonb;
begin
 for l in select * from ftm_stocktake.log x where x.event_id = p_event and x.kind in ('apply', 'withdraw') order by x.id desc loop
  if ftm_stocktake.finalized(l.store_id, l.ym) then return jsonb_build_object('error', 'finalized'); end if;
  k := 'inv_count_' || l.store_id || '_' || l.ym;
  select a.value into v from public.app_state a where a.key = k for update;
  cur := v->l.cell;
  if coalesce(cur, 'null'::jsonb) = coalesce(l.after->'value', 'null'::jsonb) and (v->'_at'->>l.cell) = (l.after->>'at') then
   t := greatest(ftm_stocktake.ms(ftm_stocktake.clock()), (l.after->>'at')::bigint + 1);
   v := jsonb_set(v, array[l.cell], coalesce(l.before->'value', 'null'::jsonb), true);
   v := jsonb_set(v, array['_at', l.cell], to_jsonb(t), true);
   update public.app_state set value = v, updated_at = now() where key = k;
   -- 戻した値が前に FTM の書いた値なら FTM の値として持ち続ける（時刻は今）。手で入れた値・空なら FTM の値ではなくなる
   if exists (select 1 from ftm_stocktake.log y where y.store_id = l.store_id and y.ym = l.ym and y.cell = l.cell and y.id < l.id and y.kind in ('apply', 'withdraw')
      and coalesce(y.after->'value', 'null'::jsonb) = coalesce(l.before->'value', 'null'::jsonb) and (y.after->>'at') = (l.before->>'at')) then
    update ftm_stocktake.cells c set value = case when jsonb_typeof(l.before->'value') = 'number' then (l.before->>'value')::numeric end, at_ms = t,
     event_id = 'undo:' || p_event, applied_at = now(), by_emp = p_by where c.store_id = l.store_id and c.ym = l.ym and c.cell = l.cell;
   else
    delete from ftm_stocktake.cells c where c.store_id = l.store_id and c.ym = l.ym and c.cell = l.cell;
   end if;
   insert into ftm_stocktake.log(kind, store_id, ym, session_id, event_id, cell, before, after, by_emp, note)
    values ('undo', l.store_id, l.ym, l.session_id, p_event, l.cell, jsonb_build_object('value', cur), jsonb_build_object('value', coalesce(l.before->'value', 'null'::jsonb), 'at', t), p_by, 'undo');
   done := done + 1;
  else
   kept := kept || to_jsonb(l.cell);
  end if;
 end loop;
 return jsonb_build_object('undone', done, 'kept', kept);
end $$;

-- スイッチ（手順から）
create or replace function ftm_stocktake.set_enabled(p_on boolean, p_by text) returns jsonb
language sql volatile security invoker set search_path = ftm_stocktake, public, pg_temp as $$
 update ftm_stocktake.settings set enabled = p_on, updated_at = now(), updated_by = p_by where id = 1
 returning jsonb_build_object('enabled', enabled, 'finalize_on', finalize_on, 'stores', stores);
$$;
create or replace function ftm_stocktake.set_finalize(p_on boolean, p_by text) returns jsonb
language sql volatile security invoker set search_path = ftm_stocktake, public, pg_temp as $$
 update ftm_stocktake.settings set finalize_on = p_on, updated_at = now(), updated_by = p_by where id = 1
 returning jsonb_build_object('enabled', enabled, 'finalize_on', finalize_on, 'stores', stores);
$$;

do $$ declare f text; begin
 for f in select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where (n.nspname = 'ftm_stocktake') or (n.nspname = 'public' and p.proname in ('ftm_stocktake_key', 'ftm_stocktake_rpc')) loop
  execute 'revoke all on function ' || f || ' from public';
  if exists (select 1 from pg_roles where rolname = 'anon') then execute 'revoke all on function ' || f || ' from anon'; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then execute 'revoke all on function ' || f || ' from authenticated'; end if;
  execute 'grant execute on function ' || f || ' to service_role';
 end loop;
end $$;
