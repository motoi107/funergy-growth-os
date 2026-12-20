-- v1273 Head Chef Dashboard と Head Chef レビュー（Moto さん 12/19 19:15 HST の添付「Funergy＋ 実装依頼｜Head Chef Dashboard と
-- Head Chef 専用の中間レビュー」）。仕様：docs/HEAD_CHEF_V1273_JA.md。
-- ・人と役割は中間レビュー（mid-review）のものをそのまま使う（新しい権限の表は作らない）：
--   Head Chef ＝ mr_members の chef（GM・CEO が 担当・閲覧設定 で選んだ在籍の Head Chef／Corporate Chef。外れ方はサーバーが毎回確かめる）。
--   G4・S4 の全員ではない。店のタブレット（店舗ログイン）は PIN の印の確かめで断られる（関数 mid-review）。
-- ・見る：CEO・GM・AM・chef（全店）。巡回の記録・Head Chef レビューを書く・出す：chef（自分の分だけ。ほかの人は本文を書き換えられない）。
--   配点・換算・原価率の内訳の設定と Head Chef レビューの期限：GM・CEO。返信：AM・GM・CEO（中間レビューの管理側と同じ）。
--   補足：書いた Head Chef。実行完了：書いた Head Chef か AM・GM・CEO。確認完了：AM・GM・CEO。取り消し：GM・CEO。
-- ・数字（原価率など）は画面が今までの集計（foodCostOf・mdFcDayMap・KPI設定の目標）から作り、提出のときに提出版へ残す。
--   巡回の記録・判断・配点の決まりは、提出のときにこの SQL が提出版へ写す（あとで直しても提出版は変わらない）。
-- ・新しい表は service_role だけ（anon・authenticated は読めない・書けない）。関数も service_role だけ（関数 mid-review が呼ぶ）。
-- ・今までの表・関数・中間レビューの記録・前の月間行動計画（app_state の cc_plans など）は変えない。
-- 2 回流しても同じ。中間レビューの SQL（20261102090000 まで）が先に要る。戻すのは db/mr-head-chef-rollback.sql（記録があれば止まる）。

do $$ begin
  if to_regprocedure('public.mr_auth(uuid,text[],boolean)') is null or to_regprocedure('public.mr_inputs(jsonb,text)') is null
     or to_regprocedure('public.mr_member_role(public.mr_members)') is null or to_regprocedure('public.mr_today(text)') is null then
    raise exception '先に 20261102090000（中間レビュー v1122）を流してください';
  end if;
  if to_regclass('public.stores') is null then raise exception 'stores がありません（このデータベースではありません）'; end if;
end $$;

-- ---------------------------------------------------------------- 1) 表
-- 巡回の記録（Head Chef だけが書く）。消すときは印（deleted）だけ。次の確認（next_*）は「確認すること」になり、
-- あとの記録の follow で「改善済み」（閉じる）か「継続」（次の日）を書くまで、月をまたいで残る。
create table if not exists public.mr_hc_patrols(
  id uuid primary key default gen_random_uuid(),
  store_id text not null check (store_id ~ '^[A-Za-z0-9_-]{1,24}$'),
  day date not null,
  decision text not null check (decision in ('change','check','keep')),
  summary text not null check (length(summary) between 1 and 120),
  facts text not null default '' check (length(facts) <= 1000),
  done text not null default '' check (length(done) <= 1000),
  next_date date,
  next_what text not null default '' check (length(next_what) <= 400),
  next_how text not null default '' check (length(next_how) <= 400),
  follow jsonb not null default '[]' check (jsonb_typeof(follow) = 'array'),
  extra jsonb not null default '{}' check (jsonb_typeof(extra) = 'object'),
  author uuid not null,
  author_emp text,
  author_name text not null default '',
  client_id uuid unique,
  version integer not null default 1,
  deleted boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists mr_hc_patrols_store on public.mr_hc_patrols(store_id, day desc, created_at desc);

-- Head Chef レビュー（月 × 書いた Head Chef ごとに 1 行。本文は作業中のもの・提出版は別の表）
create table if not exists public.mr_hc_reviews(
  ym text not null check (ym ~ '^20[0-9]{2}-(0[1-9]|1[0-2])$'),
  author uuid not null,
  author_emp text,
  author_name text not null default '',
  status text not null default 'draft' check (status in ('draft','submitted','confirmed')),
  version integer not null default 0,
  body jsonb not null default '{}' check (jsonb_typeof(body) = 'object'),
  submitted_no integer not null default 0,
  confirmed_at timestamptz,
  confirmed_by text,
  confirmed_no integer,                          -- 確認完了にした提出版の番号（取り消しはこの版が画面と同じときだけ）
  state_ver integer not null default 0,          -- 提出・確認・取り消しのたびに進む（古い画面からの確認・取り消しを断る）
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by text not null default '',
  primary key (ym, author)
);
-- 前の下書き（この SQL の前の版）を入れた DB でも同じ形にする（2 回流しても同じ）
alter table public.mr_hc_reviews add column if not exists confirmed_no integer;
alter table public.mr_hc_reviews add column if not exists state_ver integer not null default 0;
update public.mr_hc_reviews set confirmed_no = submitted_no where status = 'confirmed' and confirmed_no is null;

-- 提出版（出したときの本文・数字・巡回の記録・判断・配点の決まり。あとで変わらない）
create table if not exists public.mr_hc_submissions(
  ym text not null,
  author uuid not null,
  no integer not null check (no >= 1),
  body jsonb not null,
  snapshot jsonb not null,
  at timestamptz not null default now(),
  by_name text not null default '',
  primary key (ym, author, no),
  foreign key (ym, author) references public.mr_hc_reviews(ym, author) on delete cascade
);

-- 項目ごとの返信（1 件ずつ・書き換えない・消さない）
create table if not exists public.mr_hc_replies(
  id uuid primary key default gen_random_uuid(),
  ym text not null,
  author uuid not null,
  sub_no integer not null check (sub_no >= 1),
  target text not null check (target ~ '^(review|company|score|consult|store:[A-Za-z0-9_-]{1,24})$'),
  kind text not null check (kind in ('reply','note','done')),
  text text not null check (length(text) between 1 and 1000),
  decision text check (decision is null or decision in ('as_proposed','modify','followup','escalate','consult','no_action')),
  due date,
  client_id uuid not null unique,
  by_user uuid not null,
  by_name text not null default '',
  by_role text not null,
  at timestamptz not null default now(),
  foreign key (ym, author) references public.mr_hc_reviews(ym, author) on delete cascade
);
create index if not exists mr_hc_replies_review on public.mr_hc_replies(ym, author);

-- 設定（score＝配点と換算・split＝原価率の食材／飲料の内訳の目標・dl:<月>＝Head Chef レビューの期限）。値が変わったときだけ版が進む
create table if not exists public.mr_hc_settings(
  key text primary key check (key in ('score','split') or key ~ '^dl:20[0-9]{2}-(0[1-9]|1[0-2])$'),
  value jsonb not null default '{}' check (jsonb_typeof(value) = 'object'),
  version integer not null default 0,
  updated_at timestamptz not null default now(),
  updated_by text not null default ''
);

create table if not exists public.mr_hc_events(
  id bigserial primary key,
  at timestamptz not null default now(),
  actor text not null,
  kind text not null,
  data jsonb not null default '{}'
);

do $$ declare t text; begin
 foreach t in array array['mr_hc_patrols','mr_hc_reviews','mr_hc_submissions','mr_hc_replies','mr_hc_settings','mr_hc_events'] loop
  execute format('alter table public.%I enable row level security', t);
  execute format('revoke all on public.%I from public, anon, authenticated', t);
  execute format('grant select, insert, update, delete on public.%I to service_role', t);
 end loop;
end $$;
revoke all on sequence public.mr_hc_events_id_seq from public, anon, authenticated;
grant usage, select on sequence public.mr_hc_events_id_seq to service_role;

-- ---------------------------------------------------------------- 2) 小さな確かめ
create or replace function public.mr_hc_ym_ok(v text) returns boolean
language sql immutable security invoker set search_path=public,pg_temp as $$
 select coalesce(v, '') ~ '^20[0-9]{2}-(0[1-9]|1[0-2])$';
$$;
-- 文字（v が無い・null は req のときだけだめ。長すぎる・空白だけ（req）・文字以外はだめ）
create or replace function public.mr_hc_str(v jsonb, n integer, req boolean) returns boolean
language sql immutable security invoker set search_path=public,pg_temp as $$
 select case when v is null or jsonb_typeof(v) = 'null' then not req
   when jsonb_typeof(v) <> 'string' then false
   else length(v #>> '{}') <= n and (not req or (v #>> '{}') ~ '[^[:space:]　]') end;
$$;
create or replace function public.mr_hc_num(v jsonb, lo numeric, hi numeric) returns boolean
language sql immutable security invoker set search_path=public,pg_temp as $$
 select v is null or jsonb_typeof(v) = 'null' or (jsonb_typeof(v) = 'number' and (v #>> '{}')::numeric between lo and hi);
$$;
create or replace function public.mr_hc_store_ok(p_sid text) returns boolean
language sql stable security invoker set search_path=public,pg_temp as $$
 select coalesce(p_sid, '') ~ '^[A-Za-z0-9_-]{1,24}$' and exists(select 1 from public.stores s where s.id::text = p_sid and coalesce(s.active, true));
$$;
create or replace function public.mr_hc_ver(v jsonb) returns integer
language sql immutable security invoker set search_path=public,pg_temp as $$
 select case when jsonb_typeof(v) = 'number' and (v #>> '{}') ~ '^[0-9]{1,9}$' then (v #>> '{}')::integer end;
$$;
create or replace function public.mr_hc_event(p_actor text, p_kind text, p_data jsonb) returns void
language sql volatile security invoker set search_path=public,pg_temp as $$
 insert into public.mr_hc_events(actor, kind, data) values (coalesce(p_actor, ''), p_kind, coalesce(p_data, '{}'));
$$;

-- 巡回の記録の「あとから見られるように残す項目」（任意・たたんである）。形だけここで確かめる（細かい形・長さは関数 mid-review の normHcPatrol）。
--   recipe＝レシピ・計測量 / quality＝品質基準 / process＝工程の独り立ち / purchase＝仕入れ交渉の根拠 / loss＝ロスで見つけたこと /
--   proposal＝店長の提案（価格・レシピ・品質）の確認 / notes＝メモ
create or replace function public.mr_hc_extra_ok(x jsonb) returns boolean
language plpgsql immutable security invoker set search_path=public,pg_temp as $$
declare k text; v jsonb; e jsonb; f record;
begin
 if x is null or jsonb_typeof(x) = 'null' then return true; end if;
 if jsonb_typeof(x) <> 'object' or length(x::text) > 30000 then return false; end if;
 for k, v in select * from jsonb_each(x) loop
  if k = 'notes' then
   if not public.mr_hc_str(v, 1000, false) then return false; end if;
   continue;
  end if;
  if k not in ('recipe','quality','process','purchase','loss','proposal') then return false; end if;
  if jsonb_typeof(v) <> 'array' or jsonb_array_length(v) > 20 then return false; end if;
  for e in select * from jsonb_array_elements(v) loop
   if jsonb_typeof(e) <> 'object' then return false; end if;
   for f in select * from jsonb_each(e) loop
    if jsonb_typeof(f.value) = 'string' then if length(f.value #>> '{}') > 300 then return false; end if;
    elsif jsonb_typeof(f.value) = 'number' then if abs((f.value #>> '{}')::numeric) > 1e9 then return false; end if;
    elsif jsonb_typeof(f.value) not in ('boolean','null') then return false;
    end if;
   end loop;
  end loop;
 end loop;
 return true;
end $$;

-- その確認すること（巡回の記録 p_item）が、ほかの記録（p_except を除く）の「改善済み」で閉じているか
create or replace function public.mr_hc_closed(p_item uuid, p_except uuid) returns boolean
language sql stable security invoker set search_path=public,pg_temp as $$
 select exists(select 1 from public.mr_hc_patrols z, jsonb_array_elements(z.follow) e
  where not z.deleted and z.id is distinct from p_except and e->>'of' = p_item::text and e->>'state' = 'improved');
$$;

create or replace function public.mr_hc_patrol_json(x public.mr_hc_patrols) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select jsonb_build_object('id', x.id, 'store_id', x.store_id, 'day', x.day, 'decision', x.decision, 'summary', x.summary,
  'facts', x.facts, 'done', x.done, 'next_date', x.next_date, 'next_what', x.next_what, 'next_how', x.next_how,
  'follow', x.follow, 'extra', x.extra, 'author', x.author, 'author_name', x.author_name, 'version', x.version,
  'created_at', x.created_at, 'updated_at', x.updated_at);
$$;

-- ---------------------------------------------------------------- 3) 巡回の記録
create or replace function public.mr_hc_patrol_save(p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path=public,pg_temp as $$
declare m public.mr_members := public.mr_auth(nullif(p->>'actor','')::uuid, array['chef'], false);
 v_sid text := p->>'store_id'; v_dec text := p->>'decision'; v_day date; v_next date; v_today date := public.mr_today('live');
 v_id uuid; v_cid uuid; x public.mr_hc_patrols; y public.mr_hc_patrols; f jsonb; e jsonb; v_of uuid; v_seen uuid[] := '{}';
 v_fnext date; v_created timestamptz; v_follow jsonb := '[]'; v_name text := public.mr_actor_name(m); i integer; v_had boolean; v_kid date;
begin
 if v_dec is null or v_dec not in ('change','check','keep') then raise exception 'bad_value'; end if;
 if not public.mr_hc_store_ok(v_sid) then raise exception 'bad_value'; end if;
 if not public.mr_date_ok(p->>'day') then raise exception 'bad_value'; end if;
 v_day := (p->>'day')::date;
 if v_day > v_today or v_day < v_today - 400 then raise exception 'bad_value'; end if;
 if not public.mr_hc_str(p->'summary', 120, true) or not public.mr_hc_str(p->'facts', 1000, false) or not public.mr_hc_str(p->'done', 1000, false)
    or not public.mr_hc_str(p->'next_what', 400, false) or not public.mr_hc_str(p->'next_how', 400, false) then raise exception 'bad_value'; end if;
 if coalesce(p->>'next_date', '') = '' then v_next := null;
 elsif public.mr_date_ok(p->>'next_date') then v_next := (p->>'next_date')::date;
 else raise exception 'bad_value'; end if;
 if v_next is not null and (v_next < v_day or v_next > v_day + 400) then raise exception 'bad_value'; end if;
 -- 変える・確認する：次の確認（日・何を・どの基準で）が要る。続ける：日を入れたら「何を」が要る
 if v_dec in ('change','check') and (v_next is null or not public.mr_hc_str(p->'next_what', 400, true) or not public.mr_hc_str(p->'next_how', 400, true)) then raise exception 'bad_value'; end if;
 if v_dec = 'keep' and v_next is not null and not public.mr_hc_str(p->'next_what', 400, true) then raise exception 'bad_value'; end if;
 if not public.mr_hc_extra_ok(p->'extra') then raise exception 'bad_value'; end if;
 -- 工程の独り立ち（育成）：認定日は巡回の日まで（巡回の日は証拠を残した日。先の日の認定は書けない）・400 日より前は書けない。
 -- 育成の KPI は認定日の月に数える（巡回の日の月ではない・Codex 2026-12-20 #295 の 4）
 if exists(select 1 from jsonb_array_elements(case when jsonb_typeof(p->'extra'->'process') = 'array' then p->'extra'->'process' else '[]'::jsonb end) pr
   where coalesce(pr->>'day', '') <> ''
     and case when public.mr_date_ok(pr->>'day') then (pr->>'day')::date > v_day or (pr->>'day')::date < v_day - 400 else true end) then
  raise exception 'bad_value';
 end if;
 f := coalesce(p->'follow', '[]'::jsonb);
 if jsonb_typeof(f) <> 'array' or jsonb_array_length(f) > 10 then raise exception 'bad_value'; end if;

 -- 直す：その記録を書いた人・読んだ版のときだけ（店は変えない）／新しく：client_id（二度押し・送り直しは 1 件）
 if coalesce(p->>'id', '') <> '' then
  begin v_id := (p->>'id')::uuid; exception when others then raise exception 'bad_value'; end;
  select * into x from public.mr_hc_patrols z where z.id = v_id for update;
  if x.id is null or x.deleted then raise exception 'not_found'; end if;
  if x.author <> m.user_id then raise exception 'forbidden'; end if;
  if public.mr_hc_ver(p->'expect_version') is null then raise exception 'bad_value'; end if;
  if x.version <> public.mr_hc_ver(p->'expect_version') then raise exception 'conflict'; end if;
  if x.store_id <> v_sid then raise exception 'bad_value'; end if;
  -- あとの記録がこの「確認すること」の結果を書いているあいだは、次の確認の日を消さない・その記録より後の日にしない
  -- （消すと確認することの一覧から消え、あとの記録も直せなくなる）
  select min(z.day) into v_kid from public.mr_hc_patrols z, jsonb_array_elements(z.follow) fe where not z.deleted and z.id <> x.id and fe->>'of' = x.id::text;
  if v_kid is not null and (v_next is null or v_day > v_kid) then raise exception 'referenced'; end if;
  v_created := x.created_at;
 else
  begin v_cid := (p->>'client_id')::uuid; exception when others then raise exception 'bad_value'; end;
  if v_cid is null then raise exception 'bad_value'; end if;
  select * into y from public.mr_hc_patrols z where z.client_id = v_cid;
  if y.id is not null then return public.mr_hc_patrol_json(y) || jsonb_build_object('existing', true); end if;
  v_created := clock_timestamp();
 end if;

 -- 前の「確認すること」への結果（同じ店・前の記録・まだ閉じていないもの）
 for i in 0 .. jsonb_array_length(f) - 1 loop
  e := f->i;
  if jsonb_typeof(e) <> 'object' then raise exception 'bad_value'; end if;
  begin v_of := (e->>'of')::uuid; exception when others then raise exception 'bad_value'; end;
  if v_of is null or v_of = any(v_seen) or v_of is not distinct from x.id then raise exception 'bad_value'; end if;
  v_seen := v_seen || v_of;
  if coalesce(e->>'state', '') not in ('improved','continue') or not public.mr_hc_str(e->'result', 400, true) then raise exception 'bad_value'; end if;
  v_fnext := null;
  if e->>'state' = 'continue' then
   if not public.mr_date_ok(e->>'next_date') then raise exception 'bad_value'; end if;
   v_fnext := (e->>'next_date')::date;
   if v_fnext < v_day or v_fnext > v_day + 400 then raise exception 'bad_value'; end if;
  elsif coalesce(e->>'next_date', '') <> '' then raise exception 'bad_value';
  end if;
  select * into y from public.mr_hc_patrols z where z.id = v_of;
  if y.id is null or y.deleted or y.store_id <> v_sid or y.created_at >= v_created or y.day > v_day then raise exception 'bad_value'; end if;
  -- 新しくつなぐ確認すること：次の確認の日があり、まだ閉じていないものだけ。直す記録がもう書いていた結果（同じ of）は、
  -- そのあとにほかの記録が閉じていても書き直せる（要約だけの訂正が止まらない）
  v_had := x.id is not null and exists(select 1 from jsonb_array_elements(x.follow) o where o->>'of' = v_of::text);
  if not v_had then
   if y.next_date is null then raise exception 'bad_value'; end if;
   if public.mr_hc_closed(v_of, x.id) then raise exception 'closed'; end if;
  end if;
  v_follow := v_follow || jsonb_build_array(jsonb_build_object('of', v_of, 'state', e->>'state', 'result', e->>'result',
   'next_date', case when v_fnext is null then '' else to_char(v_fnext, 'YYYY-MM-DD') end));
 end loop;

 if x.id is null then
  insert into public.mr_hc_patrols(store_id, day, decision, summary, facts, done, next_date, next_what, next_how, follow, extra,
    author, author_emp, author_name, client_id, created_at, updated_at)
  values (v_sid, v_day, v_dec, p->>'summary', coalesce(p->>'facts', ''), coalesce(p->>'done', ''), v_next,
    case when v_next is null then '' else coalesce(p->>'next_what', '') end, case when v_next is null then '' else coalesce(p->>'next_how', '') end,
    v_follow, coalesce(nullif(p->'extra', 'null'::jsonb), '{}'::jsonb), m.user_id, m.emp_id, v_name, v_cid, v_created, now())
  on conflict (client_id) do nothing
  returning * into x;
  if x.id is null then   -- 同じ client_id がちょうど先に入った
   select * into y from public.mr_hc_patrols z where z.client_id = v_cid;
   return public.mr_hc_patrol_json(y) || jsonb_build_object('existing', true);
  end if;
  perform public.mr_hc_event(m.user_id::text, 'patrol_new', jsonb_build_object('id', x.id, 'store_id', v_sid, 'by', v_name));
 else
  update public.mr_hc_patrols set day = v_day, decision = v_dec, summary = p->>'summary', facts = coalesce(p->>'facts', ''), done = coalesce(p->>'done', ''),
    next_date = v_next, next_what = case when v_next is null then '' else coalesce(p->>'next_what', '') end,
    next_how = case when v_next is null then '' else coalesce(p->>'next_how', '') end, follow = v_follow,
    extra = coalesce(nullif(p->'extra', 'null'::jsonb), '{}'::jsonb), version = version + 1, updated_at = now()
   where id = x.id returning * into x;
  perform public.mr_hc_event(m.user_id::text, 'patrol_edit', jsonb_build_object('id', x.id, 'store_id', v_sid, 'version', x.version, 'by', v_name));
 end if;
 return public.mr_hc_patrol_json(x);
end $$;

create or replace function public.mr_hc_patrol_delete(p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path=public,pg_temp as $$
declare m public.mr_members := public.mr_auth(nullif(p->>'actor','')::uuid, array['chef'], false); v_id uuid; x public.mr_hc_patrols;
begin
 begin v_id := (p->>'id')::uuid; exception when others then raise exception 'bad_value'; end;
 select * into x from public.mr_hc_patrols z where z.id = v_id for update;
 if x.id is null or x.deleted then raise exception 'not_found'; end if;
 if x.author <> m.user_id then raise exception 'forbidden'; end if;
 if public.mr_hc_ver(p->'expect_version') is null or x.version <> public.mr_hc_ver(p->'expect_version') then raise exception 'conflict'; end if;
 -- あとの記録がこの「確認すること」の結果を書いていれば消さない（つながりが切れるため）
 if exists(select 1 from public.mr_hc_patrols z, jsonb_array_elements(z.follow) e where not z.deleted and z.id <> x.id and e->>'of' = x.id::text) then
  raise exception 'referenced';
 end if;
 update public.mr_hc_patrols set deleted = true, version = version + 1, updated_at = now() where id = x.id;
 perform public.mr_hc_event(m.user_id::text, 'patrol_delete', jsonb_build_object('id', x.id, 'store_id', x.store_id, 'by', public.mr_actor_name(m)));
 return jsonb_build_object('id', x.id, 'deleted', true);
end $$;

-- ---------------------------------------------------------------- 4) 設定（配点・換算／内訳の目標）
-- 配点と換算（GM・CEO）。items の各項目：alloc（0〜100 の整数）・rule（type と、満点・0 点の値。値が null の換算は「未設定」）
create or replace function public.mr_hc_score_ok(v jsonb) returns boolean
language plpgsql immutable security invoker set search_path=public,pg_temp as $$
declare k text; it jsonb; r jsonb; f text;
begin
 if jsonb_typeof(v) <> 'object' then return false; end if;
 for f in select jsonb_object_keys(v) loop
  if f not in ('items','confirmed','note','confirmed_by','confirmed_at') then return false; end if;
 end loop;
 if not public.mr_hc_str(v->'note', 400, false) then return false; end if;
 if v ? 'confirmed' and jsonb_typeof(v->'confirmed') <> 'boolean' then return false; end if;
 if jsonb_typeof(coalesce(v->'items', '{}'::jsonb)) <> 'object' then return false; end if;
 for k, it in select * from jsonb_each(coalesce(v->'items', '{}'::jsonb)) loop
  if k not in ('cost','purchase','recipe','loss','quality','dev','review') or jsonb_typeof(it) <> 'object' then return false; end if;
  for f in select jsonb_object_keys(it) loop if f not in ('alloc','rule') then return false; end if; end loop;
  if jsonb_typeof(it->'alloc') <> 'number' or (it->>'alloc') !~ '^[0-9]{1,3}$' or (it->>'alloc')::int > 100 then return false; end if;
  r := coalesce(it->'rule', '{}'::jsonb);
  if jsonb_typeof(r) <> 'object' then return false; end if;
  for f in select jsonb_object_keys(r) loop if f not in ('type','full','zero') then return false; end if; end loop;
  if coalesce(r->>'type', '') not in ('diff','amount','ratio','count','none') then return false; end if;
  -- 項目ごとに使える換算だけ（元の数の形と合わない換算は点にできない：画面と関数 mid-review の HC_RULES と同じ）
  if not ((k = 'cost' and r->>'type' in ('diff','none')) or (k = 'purchase' and r->>'type' in ('amount','none'))
       or (k in ('recipe','quality') and r->>'type' in ('ratio','none')) or (k = 'loss' and r->>'type' = 'none')
       or (k in ('dev','review') and r->>'type' in ('count','none'))) then return false; end if;
  if not public.mr_hc_num(r->'full', -1e7, 1e7) or not public.mr_hc_num(r->'zero', -1e7, 1e7) then return false; end if;
 end loop;
 return true;
end $$;
-- 原価率の内訳（任意）。{ stores: { <店>: { food, bev } } }（どちらも総売上に対する %）
create or replace function public.mr_hc_split_ok(v jsonb) returns boolean
language plpgsql immutable security invoker set search_path=public,pg_temp as $$
declare k text; it jsonb; f text;
begin
 if jsonb_typeof(v) <> 'object' then return false; end if;
 for f in select jsonb_object_keys(v) loop if f <> 'stores' then return false; end if; end loop;
 if jsonb_typeof(coalesce(v->'stores', '{}'::jsonb)) <> 'object' then return false; end if;
 if (select count(*) from jsonb_object_keys(coalesce(v->'stores', '{}'::jsonb))) > 40 then return false; end if;
 for k, it in select * from jsonb_each(coalesce(v->'stores', '{}'::jsonb)) loop
  if k !~ '^[A-Za-z0-9_-]{1,24}$' or jsonb_typeof(it) <> 'object' then return false; end if;
  for f in select jsonb_object_keys(it) loop if f not in ('food','bev') then return false; end if; end loop;
  if not public.mr_hc_num(it->'food', 0, 100) or not public.mr_hc_num(it->'bev', 0, 100) then return false; end if;
 end loop;
 return true;
end $$;

create or replace function public.mr_hc_setting_json(p_key text) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select coalesce((select jsonb_build_object('value', s.value, 'version', s.version, 'updated_at', s.updated_at, 'updated_by', s.updated_by)
  from public.mr_hc_settings s where s.key = p_key), jsonb_build_object('value', '{}'::jsonb, 'version', 0));
$$;

create or replace function public.mr_hc_settings_save(p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path=public,pg_temp as $$
declare m public.mr_members := public.mr_auth(nullif(p->>'actor','')::uuid, array['gm','ceo'], false);
 v_key text := p->>'key'; v jsonb := p->'value'; x public.mr_hc_settings; v_name text := public.mr_actor_name(m); v_old jsonb;
begin
 if v_key is null or v_key not in ('score','split') then raise exception 'bad_key'; end if;
 if jsonb_typeof(v) <> 'object' or length(v::text) > 20000 then raise exception 'bad_value'; end if;
 if public.mr_hc_ver(p->'expect_version') is null then raise exception 'bad_value'; end if;
 if v_key = 'score' then
  v := v - 'confirmed_by' - 'confirmed_at';   -- だれが・いつは画面からは受けない（下で入れる）
  if not public.mr_hc_score_ok(v) then raise exception 'bad_value'; end if;
 elsif not public.mr_hc_split_ok(v) then raise exception 'bad_value';
 end if;
 insert into public.mr_hc_settings(key) values (v_key) on conflict (key) do nothing;
 select * into x from public.mr_hc_settings s where s.key = v_key for update;
 if x.version <> public.mr_hc_ver(p->'expect_version') then raise exception 'conflict'; end if;
 if v_key = 'score' then
  v_old := x.value - 'confirmed_by' - 'confirmed_at';
  if coalesce((v->>'confirmed')::boolean, false) then
   -- 決まりが前と同じで、前も確定なら、だれが・いつはそのまま。変えて確定したら今の人・時刻
   if coalesce((v_old->>'confirmed')::boolean, false) and v_old = v then v := x.value;
   else v := v || jsonb_build_object('confirmed_by', v_name, 'confirmed_at', now()); end if;
  end if;
 end if;
 if x.value = v then return jsonb_build_object('key', v_key, 'value', x.value, 'version', x.version, 'unchanged', true); end if;
 update public.mr_hc_settings set value = v, version = version + 1, updated_at = now(), updated_by = v_name where key = v_key returning * into x;
 perform public.mr_hc_event(m.user_id::text, 'settings', jsonb_build_object('key', v_key, 'version', x.version, 'by', v_name));
 return jsonb_build_object('key', v_key, 'value', x.value, 'version', x.version);
end $$;

-- ---------------------------------------------------------------- 5) 画面のデータ（Head Chef Dashboard）
-- 巡回の記録（消した印を含む）と配点・内訳の設定の、いまの印。画面は読んだときの印を提出に付け、違えば提出しない（stale_data）
create or replace function public.mr_hc_stamp() returns text
language sql stable security invoker set search_path=public,pg_temp as $$
 select md5(coalesce((select string_agg(z.id::text || ':' || z.version::text, ',' order by z.id) from public.mr_hc_patrols z), '')
  || '|' || coalesce((select string_agg(s.key || ':' || s.version::text, ',' order by s.key) from public.mr_hc_settings s where s.key in ('score','split')), ''));
$$;

-- 画面の数字・件数・点は、この 1 つの集合から作る（Codex 2026-12-20 #295 の 1・6）。p.ym＝対象月（無ければ今月）。集合：
--   ・新しい順に 2,000 件（一覧・履歴のため）
--   ・その月の記録すべて（提出のときに SQL が提出版へ写す records と同じ）と、その月の末日（今月は今日）までの店ごとのいちばん新しい記録（latest と同じ）・
--     今日までの店ごとのいちばん新しい記録（記録する画面の「前回」）
--   ・その月の末日の時点でまだ閉じていなかった「確認すること」と、いままだ閉じていないもの、その続きの記録すべて
--   ・認定日がその月の「工程の独り立ち」を書いた記録（育成は認定日の月に数える。巡回の日の月ではない）
-- 閉じた日（いちばん早い「改善済み」の日）は shut_on で渡す（続きの記録が集合に無くても、その月の末日に閉じていたかが分かる）。
-- 閉じたかどうかは 1 回だけまとめて数える（記録ごとに全部を見直さない＝2,000 件の確認することでも速い）。
-- stamp は巡回の記録・配点の設定の印にこの月をつけたもの。提出はこの月の集合を読んだ画面からだけ（違う月・古い集合は stale_data）。
create or replace function public.mr_hc_data(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare m public.mr_members := public.mr_auth(nullif(p->>'actor','')::uuid, array['ceo','gm','am','chef'], false);
 v_today date := public.mr_today('live'); v_ym text; v_from date; v_end date; v_more boolean; v_pat jsonb;
begin
 v_ym := coalesce(nullif(p->>'ym', ''), to_char(v_today, 'YYYY-MM'));
 if not public.mr_hc_ym_ok(v_ym) then raise exception 'bad_value'; end if;
 v_from := to_date(v_ym || '-01', 'YYYY-MM-DD');
 v_end := least((v_from + interval '1 month - 1 day')::date, v_today);
 with live as (select * from public.mr_hc_patrols z where not z.deleted),
 shut as (select e->>'of' as item, min(z.day) as on_day from live z, jsonb_array_elements(z.follow) e where e->>'state' = 'improved' group by 1),
 items as (select y.id from live y left join shut s on s.item = y.id::text
           where y.next_date is not null and (s.item is null or (y.day <= v_end and s.on_day > v_end))),
 pick as (
  (select y.id from live y order by y.day desc, y.created_at desc limit 2000)
  union select y.id from live y where y.day >= v_from and y.day < (v_from + interval '1 month')::date
  union (select distinct on (y.store_id) y.id from live y where y.day <= v_end order by y.store_id, y.day desc, y.created_at desc)
  union (select distinct on (y.store_id) y.id from live y order by y.store_id, y.day desc, y.created_at desc)   -- 記録する画面の「前回」（今日まで）
  union select i.id from items i
  union select z.id from live z, jsonb_array_elements(z.follow) e, items i where e->>'of' = i.id::text
  union select y.id from live y, jsonb_array_elements(case when jsonb_typeof(y.extra->'process') = 'array' then y.extra->'process' else '[]'::jsonb end) pr
         where left(coalesce(pr->>'day', ''), 7) = v_ym)
 select coalesce(jsonb_agg(public.mr_hc_patrol_json(z) || jsonb_build_object('mine', z.author = m.user_id, 'shut_on', s.on_day) order by z.day desc, z.created_at desc), '[]'::jsonb)
   into v_pat
   from live z join pick k on k.id = z.id left join shut s on s.item = z.id::text;
 select count(*) > 2000 into v_more from public.mr_hc_patrols y where not y.deleted;
 return jsonb_build_object(
  'me', jsonb_build_object('role', m.role, 'name', public.mr_actor_name(m), 'emp_id', m.emp_id, 'user', m.user_id),
  'perms', jsonb_build_object('patrol', m.role = 'chef', 'review', m.role = 'chef', 'settings', m.role in ('gm','ceo'),
    'reply', m.role in ('am','gm','ceo'), 'view', true),
  'today', v_today,
  'ym', v_ym,
  'stores', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name) order by s.id), '[]'::jsonb)
             from public.stores s where coalesce(s.active, true) and s.id::text ~ '^[A-Za-z0-9_-]{1,24}$'),
  'patrols', v_pat,
  'more', v_more,
  'stamp', md5(public.mr_hc_stamp() || '|' || v_ym),
  'chefs', (select coalesce(jsonb_agg(jsonb_build_object('user', y.user_id, 'name', public.mr_actor_name(y)) order by y.user_id), '[]'::jsonb)
            from public.mr_members y where y.enabled and public.mr_member_role(y) = 'chef'),
  'settings', jsonb_build_object('score', public.mr_hc_setting_json('score'), 'split', public.mr_hc_setting_json('split')));
end $$;

-- ---------------------------------------------------------------- 6) Head Chef レビュー
-- 本文（作業中のもの）。summary＝全体の所見（必須）・consult＝相談の有無（必須）・consult_text＝相談（相談ありのとき必須）・
-- stores＝店ごとの補足（任意）・next＝来月に向けて（任意）
create or replace function public.mr_hc_body_ok(b jsonb) returns boolean
language plpgsql immutable security invoker set search_path=public,pg_temp as $$
declare f text; k text; it jsonb;
begin
 if jsonb_typeof(b) <> 'object' or length(b::text) > 40000 then return false; end if;
 for f in select jsonb_object_keys(b) loop if f not in ('v','summary','consult','consult_text','stores','next') then return false; end if; end loop;
 if coalesce(b->>'v', '1') <> '1' then return false; end if;
 if not public.mr_hc_str(b->'summary', 1000, false) or not public.mr_hc_str(b->'consult_text', 1000, false) or not public.mr_hc_str(b->'next', 1000, false) then return false; end if;
 if coalesce(b->>'consult', '') not in ('','yes','none') then return false; end if;
 if jsonb_typeof(coalesce(b->'stores', '{}'::jsonb)) <> 'object' or (select count(*) from jsonb_object_keys(coalesce(b->'stores', '{}'::jsonb))) > 40 then return false; end if;
 for k, it in select * from jsonb_each(coalesce(b->'stores', '{}'::jsonb)) loop
  if k !~ '^[A-Za-z0-9_-]{1,24}$' or jsonb_typeof(it) <> 'object' then return false; end if;
  for f in select jsonb_object_keys(it) loop if f <> 'note' then return false; end if; end loop;
  if not public.mr_hc_str(it->'note', 600, false) then return false; end if;
 end loop;
 return true;
end $$;
-- 提出に足りないもの（関数 mid-review の hcMissing と画面が同じ決まり）。印：summary・consult・consult:text
create or replace function public.mr_hc_missing(b jsonb) returns text[]
language sql immutable security invoker set search_path=public,pg_temp as $$
 select array_remove(array[
  case when not public.mr_hc_str(b->'summary', 1000, true) then 'summary' end,
  case when coalesce(b->>'consult', '') not in ('yes','none') then 'consult' end,
  case when b->>'consult' = 'yes' and not public.mr_hc_str(b->'consult_text', 1000, true) then 'consult:text' end], null);
$$;
-- 提出版の数字（画面が作る）。形と大きさだけ（数字そのものはアプリの集計）
create or replace function public.mr_hc_snap_ok(s jsonb, p_ym text) returns boolean
language sql immutable security invoker set search_path=public,pg_temp as $$
 select jsonb_typeof(s) = 'object' and length(s::text) <= 60000 and s->>'v' = '1' and s->>'ym' = p_ym
  and jsonb_typeof(s->'company') = 'object' and jsonb_typeof(s->'stores') = 'array' and jsonb_array_length(s->'stores') <= 40
  and jsonb_typeof(s->'score') = 'object' and jsonb_typeof(s->'period') = 'object' and coalesce(s->>'mode', '') in ('flash','final')
  -- 総合点は数（計算できない値は画面で「未集計」にする。null・文字のまま提出版にしない）
  and jsonb_typeof(s->'score'->'total') = 'number' and jsonb_typeof(s->'score'->'max') = 'number'
  and not exists(select 1 from jsonb_array_elements(case when jsonb_typeof(s->'score'->'rows') = 'array' then s->'score'->'rows' else '[]'::jsonb end) x
                 where coalesce(jsonb_typeof(x->'pts'), 'null') not in ('number','null'));
$$;

-- 期限：GM・CEO が Head Chef レビューに決めた期限。無ければ、同じ月の店舗別レビュー（中間レビュー）の期限（いちばん多い日）
create or replace function public.mr_hc_deadlines(p_ym text) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 with own as (select s.value v, s.version from public.mr_hc_settings s where s.key = 'dl:' || p_ym),
 st as (select mode() within group (order by nullif(r.deadlines->>'submit', '')) as sub,
               mode() within group (order by nullif(r.deadlines->>'reply', '')) as rep
        from public.mr_reviews r where r.env = 'live' and r.ym = p_ym)
 select case when exists(select 1 from own where coalesce(own.v->>'submit', '') <> '' or coalesce(own.v->>'reply', '') <> '')
   then (select jsonb_build_object('submit', coalesce(own.v->>'submit', ''), 'reply', coalesce(own.v->>'reply', ''), 'from', 'hc', 'version', own.version) from own)
   else jsonb_build_object('submit', coalesce((select sub from st), ''), 'reply', coalesce((select rep from st), ''),
     'from', case when coalesce((select sub from st), '') <> '' or coalesce((select rep from st), '') <> '' then 'store' else '' end,
     'version', coalesce((select version from own), 0)) end;
$$;

create or replace function public.mr_hc_review_info(r public.mr_hc_reviews) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare d jsonb := public.mr_hc_deadlines(r.ym); v_today date := public.mr_today('live'); v_last jsonb; v_replied boolean;
begin
 select s.body into v_last from public.mr_hc_submissions s where s.ym = r.ym and s.author = r.author order by s.no desc limit 1;
 select exists(select 1 from public.mr_hc_replies x where x.ym = r.ym and x.author = r.author and x.sub_no = r.submitted_no and x.kind = 'reply') into v_replied;
 return jsonb_build_object('ym', r.ym, 'author', r.author, 'author_name', r.author_name, 'status', r.status, 'version', r.version,
  'submitted_no', r.submitted_no, 'confirmed_at', r.confirmed_at, 'confirmed_by', r.confirmed_by, 'updated_at', r.updated_at, 'updated_by', r.updated_by,
  'confirmed_no', r.confirmed_no, 'state_ver', r.state_ver,
  'edited', r.submitted_no > 0 and v_last is distinct from r.body,
  'deadlines', d,
  'overdue', jsonb_build_object(
    'submit', coalesce(d->>'submit', '') <> '' and r.submitted_no = 0 and (d->>'submit')::date < v_today,
    'reply', coalesce(d->>'reply', '') <> '' and r.submitted_no > 0 and r.status <> 'confirmed' and not v_replied and (d->>'reply')::date < v_today));
end $$;

-- 行を作る（無ければ）・押さえる
create or replace function public.mr_hc_review_row(p_ym text, m public.mr_members) returns public.mr_hc_reviews
language plpgsql volatile security invoker set search_path=public,pg_temp as $$
declare r public.mr_hc_reviews;
begin
 insert into public.mr_hc_reviews(ym, author, author_emp, author_name, updated_by) values (p_ym, m.user_id, m.emp_id, public.mr_actor_name(m), '')
  on conflict (ym, author) do nothing;
 select * into r from public.mr_hc_reviews x where x.ym = p_ym and x.author = m.user_id for update;
 return r;
end $$;

create or replace function public.mr_hc_review_list(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare m public.mr_members := public.mr_auth(nullif(p->>'actor','')::uuid, array['ceo','gm','am','chef'], true); v_ym text := p->>'ym';
begin
 if not public.mr_hc_ym_ok(v_ym) then raise exception 'bad_value'; end if;
 return jsonb_build_object('ym', v_ym, 'today', public.mr_today('live'), 'role', m.role, 'me', m.user_id, 'deadlines', public.mr_hc_deadlines(v_ym),
  'perms', jsonb_build_object('deadline', m.role in ('gm','ceo'), 'write', m.role = 'chef'),
  'reviews', (select coalesce(jsonb_agg(q.j order by q.n), '[]'::jsonb) from (
     select public.mr_hc_review_info(r) j, r.author_name n from public.mr_hc_reviews r where r.ym = v_ym
     union all
     select jsonb_build_object('ym', v_ym, 'author', y.user_id, 'author_name', public.mr_actor_name(y), 'status', 'none', 'version', 0, 'submitted_no', 0,
       'deadlines', public.mr_hc_deadlines(v_ym), 'overdue', jsonb_build_object('submit', coalesce(public.mr_hc_deadlines(v_ym)->>'submit', '') <> ''
         and (public.mr_hc_deadlines(v_ym)->>'submit')::date < public.mr_today('live'), 'reply', false)), public.mr_actor_name(y)
      from public.mr_members y where y.enabled and public.mr_member_role(y) = 'chef'
       and not exists(select 1 from public.mr_hc_reviews r where r.ym = v_ym and r.author = y.user_id)) q));
end $$;

create or replace function public.mr_hc_review_get(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare m public.mr_members := public.mr_auth(nullif(p->>'actor','')::uuid, array['ceo','gm','am','chef'], true);
 v_ym text := p->>'ym'; v_author uuid; r public.mr_hc_reviews; y public.mr_members; v_mine boolean; v_body jsonb; v_info jsonb;
begin
 if not public.mr_hc_ym_ok(v_ym) then raise exception 'bad_value'; end if;
 if coalesce(p->>'author', '') = '' then
  if m.role <> 'chef' then raise exception 'bad_value'; end if;
  v_author := m.user_id;
 else
  begin v_author := (p->>'author')::uuid; exception when others then raise exception 'bad_value'; end;
 end if;
 select * into r from public.mr_hc_reviews x where x.ym = v_ym and x.author = v_author;
 v_mine := v_author = m.user_id and m.role = 'chef';
 if r.author is null then
  -- まだ何も書いていない：今の Head Chef だけ（書く本人か、見る人）
  select * into y from public.mr_members z where z.user_id = v_author and z.enabled;
  if y.user_id is null or public.mr_member_role(y) is distinct from 'chef' then raise exception 'not_found'; end if;
  return jsonb_build_object('review', jsonb_build_object('ym', v_ym, 'author', v_author, 'author_name', public.mr_actor_name(y), 'status', 'none',
     'version', 0, 'submitted_no', 0, 'confirmed_no', null, 'state_ver', 0, 'deadlines', public.mr_hc_deadlines(v_ym), 'edited', false,
     'overdue', jsonb_build_object('submit', coalesce(public.mr_hc_deadlines(v_ym)->>'submit', '') <> '' and (public.mr_hc_deadlines(v_ym)->>'submit')::date < public.mr_today('live'), 'reply', false)),
    'body', case when v_mine then '{}'::jsonb end, 'submissions', '[]'::jsonb, 'replies', '[]'::jsonb, 'today', public.mr_today('live'),
    'perms', jsonb_build_object('edit', v_mine, 'submit', v_mine, 'reply', false, 'note', false, 'done', false, 'confirm', false, 'unconfirm', false,
      'deadline', m.role in ('gm','ceo')));
 end if;
 v_info := public.mr_hc_review_info(r);
 -- 書く本人には作業中の本文、ほかの人には最新の提出版の本文（まだ出していなければ無し）
 if v_mine then v_body := r.body;
 else select s.body into v_body from public.mr_hc_submissions s where s.ym = r.ym and s.author = r.author order by s.no desc limit 1; end if;
 return jsonb_build_object('review', v_info, 'body', v_body, 'today', public.mr_today('live'),
  'submissions', (select coalesce(jsonb_agg(jsonb_build_object('no', s.no, 'at', s.at, 'by', s.by_name, 'body', s.body, 'snapshot', s.snapshot) order by s.no desc), '[]'::jsonb)
     from public.mr_hc_submissions s where s.ym = r.ym and s.author = r.author),
  'replies', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'sub_no', x.sub_no, 'target', x.target, 'kind', x.kind, 'text', x.text, 'decision', x.decision,
       'due', x.due, 'by', x.by_name, 'role', x.by_role, 'at', x.at, 'client_id', x.client_id) order by x.at, x.id), '[]'::jsonb)
     from public.mr_hc_replies x where x.ym = r.ym and x.author = r.author),
  'perms', jsonb_build_object('edit', v_mine and r.status <> 'confirmed', 'submit', v_mine and r.status <> 'confirmed',
    'reply', m.role in ('am','gm','ceo') and r.submitted_no > 0, 'note', v_mine and r.submitted_no > 0,
    'done', (v_mine or m.role in ('am','gm','ceo')) and r.submitted_no > 0,
    'confirm', m.role in ('am','gm','ceo') and r.status = 'submitted', 'unconfirm', m.role in ('gm','ceo') and r.status = 'confirmed',
    'deadline', m.role in ('gm','ceo')));
end $$;

create or replace function public.mr_hc_review_save(p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path=public,pg_temp as $$
declare m public.mr_members := public.mr_auth(nullif(p->>'actor','')::uuid, array['chef'], true); v_ym text := p->>'ym'; r public.mr_hc_reviews; b jsonb := p->'body';
begin
 if not public.mr_hc_ym_ok(v_ym) then raise exception 'bad_value'; end if;
 if public.mr_hc_ver(p->'expect_version') is null then raise exception 'bad_value'; end if;
 if not public.mr_hc_body_ok(b) then raise exception 'bad_value'; end if;
 r := public.mr_hc_review_row(v_ym, m);
 if r.status = 'confirmed' then raise exception 'locked'; end if;
 if r.version <> public.mr_hc_ver(p->'expect_version') then raise exception 'conflict'; end if;
 if r.body = b then return jsonb_build_object('version', r.version, 'status', r.status, 'unchanged', true); end if;
 update public.mr_hc_reviews set body = b, version = version + 1, updated_at = now(), updated_by = public.mr_actor_name(m), author_name = public.mr_actor_name(m)
  where ym = r.ym and author = r.author returning * into r;
 return jsonb_build_object('version', r.version, 'status', r.status);
end $$;

create or replace function public.mr_hc_review_submit(p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path=public,pg_temp as $$
declare m public.mr_members := public.mr_auth(nullif(p->>'actor','')::uuid, array['chef'], true); v_ym text := p->>'ym'; r public.mr_hc_reviews;
 s jsonb := p->'snapshot'; v_miss text[]; v_last public.mr_hc_submissions; v_end date; v_name text := public.mr_actor_name(m);
begin
 if not public.mr_hc_ym_ok(v_ym) then raise exception 'bad_value'; end if;
 if public.mr_hc_ver(p->'expect_version') is null then raise exception 'bad_value'; end if;
 if not public.mr_hc_snap_ok(s, v_ym) then raise exception 'bad_value'; end if;
 if coalesce(p->>'stamp', '') !~ '^[0-9a-f]{32}$' then raise exception 'bad_value'; end if;
 r := public.mr_hc_review_row(v_ym, m);
 if r.status = 'confirmed' then raise exception 'locked'; end if;
 if r.version <> public.mr_hc_ver(p->'expect_version') then raise exception 'conflict'; end if;
 -- 画面が数字を作ったときの巡回の記録・設定と、いまのものが同じときだけ（古い集計と新しい記録を 1 つの版に混ぜない）。
 -- 印には月がつく：この月の集合（mr_hc_data の ym）を読んだ画面からだけ出せる（ほかの月の集合で数えた件数・点を混ぜない）
 if md5(public.mr_hc_stamp() || '|' || v_ym) <> p->>'stamp' then raise exception 'stale_data'; end if;
 v_miss := public.mr_hc_missing(r.body);
 if cardinality(v_miss) > 0 then raise exception 'incomplete %', array_to_string(v_miss, ','); end if;
 v_end := (to_date(v_ym || '-01', 'YYYY-MM-DD') + interval '1 month - 1 day')::date;
 -- 巡回の記録・各店の判断（その月の末日まで）・配点の決まりは、ここで提出版に写す（あとで直しても提出版は変わらない）
 -- certs＝その月に認定日がある「工程の独り立ち」（人・工程・認定日がそろった行だけ。巡回の日の月ではなく認定日の月）
 s := s - 'records' - 'latest' - 'rule' - 'server_at' - 'certs'
   || jsonb_build_object(
     'certs', (select coalesce(jsonb_agg(jsonb_build_object('rec', z.id, 'store_id', z.store_id, 'person', pr->>'person', 'process', pr->>'process', 'day', pr->>'day', 'by', z.author_name)
                 order by pr->>'day', z.store_id, z.created_at), '[]'::jsonb)
               from public.mr_hc_patrols z, jsonb_array_elements(case when jsonb_typeof(z.extra->'process') = 'array' then z.extra->'process' else '[]'::jsonb end) pr
               where not z.deleted and left(coalesce(pr->>'day', ''), 7) = v_ym
                 and coalesce(pr->>'person', '') ~ '[^[:space:]　]' and coalesce(pr->>'process', '') ~ '[^[:space:]　]'),
     'records', (select coalesce(jsonb_agg(public.mr_hc_patrol_json(z) order by z.store_id, z.day, z.created_at), '[]'::jsonb)
                 from public.mr_hc_patrols z where not z.deleted and to_char(z.day, 'YYYY-MM') = v_ym),
     'latest', (select coalesce(jsonb_object_agg(q.store_id, q.j), '{}'::jsonb) from (
                 select distinct on (z.store_id) z.store_id, jsonb_build_object('id', z.id, 'day', z.day, 'decision', z.decision, 'summary', z.summary,
                   'next_date', z.next_date, 'next_what', z.next_what, 'next_how', z.next_how, 'by', z.author_name) j
                 from public.mr_hc_patrols z where not z.deleted and z.day <= v_end order by z.store_id, z.day desc, z.created_at desc) q),
     'rule', public.mr_hc_setting_json('score'),
     'server_at', now());
 select * into v_last from public.mr_hc_submissions x where x.ym = r.ym and x.author = r.author order by x.no desc limit 1;
 if v_last.no is not null and v_last.body = r.body and (v_last.snapshot - 'at' - 'server_at') = (s - 'at' - 'server_at') then raise exception 'unchanged'; end if;
 insert into public.mr_hc_submissions(ym, author, no, body, snapshot, by_name) values (r.ym, r.author, r.submitted_no + 1, r.body, s, v_name);
 update public.mr_hc_reviews set submitted_no = submitted_no + 1, status = 'submitted', confirmed_no = null, state_ver = state_ver + 1,
  updated_at = now(), updated_by = v_name
  where ym = r.ym and author = r.author returning * into r;
 perform public.mr_hc_event(m.user_id::text, 'submit', jsonb_build_object('ym', r.ym, 'no', r.submitted_no, 'by', v_name));
 return jsonb_build_object('submitted_no', r.submitted_no, 'status', r.status, 'version', r.version, 'state_ver', r.state_ver);
end $$;

create or replace function public.mr_hc_post(p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path=public,pg_temp as $$
declare m public.mr_members := public.mr_auth(nullif(p->>'actor','')::uuid, array['ceo','gm','am','chef'], true);
 v_ym text := p->>'ym'; v_author uuid; r public.mr_hc_reviews; v_kind text := p->>'kind'; v_target text := p->>'target'; v_cid uuid; v_no integer;
 x public.mr_hc_replies; v_mine boolean; v_due date;
begin
 if not public.mr_hc_ym_ok(v_ym) then raise exception 'bad_value'; end if;
 begin v_author := (p->>'author')::uuid; v_cid := (p->>'client_id')::uuid; exception when others then raise exception 'bad_value'; end;
 if v_author is null or v_cid is null then raise exception 'bad_value'; end if;
 if v_kind is null or v_kind not in ('reply','note','done') then raise exception 'bad_value'; end if;
 if v_target is null or v_target !~ '^(review|company|score|consult|store:[A-Za-z0-9_-]{1,24})$' then raise exception 'bad_value'; end if;
 if not public.mr_hc_str(p->'text', 1000, true) then raise exception 'bad_value'; end if;
 select * into x from public.mr_hc_replies y where y.client_id = v_cid;
 if x.id is not null then
  return jsonb_build_object('id', x.id, 'sub_no', x.sub_no, 'target', x.target, 'kind', x.kind, 'text', x.text, 'decision', x.decision, 'due', x.due,
   'by', x.by_name, 'role', x.by_role, 'at', x.at, 'client_id', x.client_id, 'existing', true);
 end if;
 select * into r from public.mr_hc_reviews y where y.ym = v_ym and y.author = v_author for update;
 if r.author is null then raise exception 'not_found'; end if;
 if r.submitted_no < 1 then raise exception 'not_submitted'; end if;
 v_mine := v_author = m.user_id and m.role = 'chef';
 -- 返信は管理側（AM・GM・CEO）・補足は書いた Head Chef・実行完了はどちらも
 if v_kind = 'reply' and m.role not in ('am','gm','ceo') then raise exception 'forbidden'; end if;
 if v_kind = 'note' and not v_mine then raise exception 'forbidden'; end if;
 if v_kind = 'done' and not (v_mine or m.role in ('am','gm','ceo')) then raise exception 'forbidden'; end if;
 -- 画面に出していた提出版（必ず送る）。あとから新しい版が出ていても、読んだ版につく
 v_no := public.mr_hc_ver(p->'sub_no');
 if v_no is null or v_no < 1 or v_no > r.submitted_no then raise exception 'bad_value'; end if;
 if v_kind <> 'reply' and (coalesce(p->>'decision', '') <> '' or coalesce(p->>'due', '') <> '') then raise exception 'bad_value'; end if;
 if coalesce(p->>'decision', '') <> '' and p->>'decision' not in ('as_proposed','modify','followup','escalate','consult','no_action') then raise exception 'bad_value'; end if;
 if coalesce(p->>'due', '') <> '' then
  if not public.mr_date_ok(p->>'due') then raise exception 'bad_value'; end if;
  v_due := (p->>'due')::date;
 end if;
 insert into public.mr_hc_replies(ym, author, sub_no, target, kind, text, decision, due, client_id, by_user, by_name, by_role)
 values (r.ym, r.author, v_no, v_target, v_kind, p->>'text', nullif(p->>'decision', ''), v_due, v_cid, m.user_id, public.mr_actor_name(m), m.role)
 on conflict (client_id) do nothing returning * into x;
 if x.id is null then select * into x from public.mr_hc_replies y where y.client_id = v_cid; end if;
 return jsonb_build_object('id', x.id, 'sub_no', x.sub_no, 'target', x.target, 'kind', x.kind, 'text', x.text, 'decision', x.decision, 'due', x.due,
  'by', x.by_name, 'role', x.by_role, 'at', x.at, 'client_id', x.client_id);
end $$;

create or replace function public.mr_hc_confirm(p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path=public,pg_temp as $$
declare m public.mr_members := public.mr_auth(nullif(p->>'actor','')::uuid, array['am','gm','ceo'], true); v_author uuid; r public.mr_hc_reviews; v_name text := public.mr_actor_name(m);
 v_no integer := public.mr_hc_ver(p->'expect_no'); v_st integer := public.mr_hc_ver(p->'expect_state');
begin
 if not public.mr_hc_ym_ok(p->>'ym') then raise exception 'bad_value'; end if;
 begin v_author := (p->>'author')::uuid; exception when others then raise exception 'bad_value'; end;
 -- 画面に出していた版（expect_no）と、画面を読んだときの状態（expect_state）を必ず送る
 if v_no is null or v_st is null then raise exception 'bad_value'; end if;
 select * into r from public.mr_hc_reviews y where y.ym = p->>'ym' and y.author = v_author for update;
 if r.author is null then raise exception 'not_found'; end if;
 if r.submitted_no < 1 then raise exception 'not_submitted'; end if;
 -- 同じ版がもう確認完了（二度押し・送り直し）：そのまま
 if r.status = 'confirmed' and r.confirmed_no = v_no then
  return jsonb_build_object('status', r.status, 'confirmed_at', r.confirmed_at, 'confirmed_by', r.confirmed_by, 'confirmed_no', r.confirmed_no, 'state_ver', r.state_ver, 'unchanged', true);
 end if;
 -- 確認できるのは最新の提出版を出しているときだけ
 if v_no <> r.submitted_no then raise exception 'new_version'; end if;
 -- 画面を読んだあとに、ほかの人が確認・取り消し・出し直しをした
 if r.state_ver <> v_st then raise exception 'stale'; end if;
 update public.mr_hc_reviews set status = 'confirmed', confirmed_at = now(), confirmed_by = v_name, confirmed_no = r.submitted_no, state_ver = state_ver + 1,
  updated_at = now(), updated_by = v_name
  where ym = r.ym and author = r.author returning * into r;
 perform public.mr_hc_event(m.user_id::text, 'confirm', jsonb_build_object('ym', r.ym, 'author', r.author, 'no', r.submitted_no, 'by', v_name));
 return jsonb_build_object('status', r.status, 'confirmed_at', r.confirmed_at, 'confirmed_by', r.confirmed_by, 'confirmed_no', r.confirmed_no, 'state_ver', r.state_ver);
end $$;

create or replace function public.mr_hc_unconfirm(p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path=public,pg_temp as $$
declare m public.mr_members := public.mr_auth(nullif(p->>'actor','')::uuid, array['gm','ceo'], true); v_author uuid; r public.mr_hc_reviews; v_name text := public.mr_actor_name(m);
 v_no integer := public.mr_hc_ver(p->'expect_no'); v_st integer := public.mr_hc_ver(p->'expect_state');
begin
 if not public.mr_hc_ym_ok(p->>'ym') then raise exception 'bad_value'; end if;
 begin v_author := (p->>'author')::uuid; exception when others then raise exception 'bad_value'; end;
 if v_no is null or v_st is null then raise exception 'bad_value'; end if;
 select * into r from public.mr_hc_reviews y where y.ym = p->>'ym' and y.author = v_author for update;
 if r.author is null then raise exception 'not_found'; end if;
 if r.status <> 'confirmed' then raise exception 'not_confirmed'; end if;
 -- 取り消すのは、画面に出していた「確認完了の版」と状態がいまと同じときだけ（古い画面から、あとで確認した別の版を取り消さない）
 if r.confirmed_no is distinct from v_no or r.state_ver <> v_st then raise exception 'stale'; end if;
 update public.mr_hc_reviews set status = 'submitted', confirmed_at = null, confirmed_by = null, confirmed_no = null, state_ver = state_ver + 1,
  updated_at = now(), updated_by = v_name
  where ym = r.ym and author = r.author returning * into r;
 perform public.mr_hc_event(m.user_id::text, 'unconfirm', jsonb_build_object('ym', r.ym, 'author', r.author, 'no', v_no, 'by', v_name));
 return jsonb_build_object('status', r.status, 'state_ver', r.state_ver);
end $$;

-- Head Chef レビューの期限（GM・CEO。月ごとに 1 つ・全員の Head Chef レビューに効く）。空にすると店舗別レビューの期限に戻る
create or replace function public.mr_hc_deadline_save(p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path=public,pg_temp as $$
declare m public.mr_members := public.mr_auth(nullif(p->>'actor','')::uuid, array['gm','ceo'], true); v_ym text := p->>'ym'; d jsonb := p->'deadlines';
 x public.mr_hc_settings; v jsonb; v_name text := public.mr_actor_name(m);
begin
 if not public.mr_hc_ym_ok(v_ym) or jsonb_typeof(d) <> 'object' then raise exception 'bad_value'; end if;
 if not public.mr_date_or_empty(d->'submit') or not public.mr_date_or_empty(d->'reply') then raise exception 'bad_value'; end if;
 if coalesce(d->>'submit', '') <> '' and coalesce(d->>'reply', '') <> '' and (d->>'reply')::date < (d->>'submit')::date then raise exception 'bad_value'; end if;
 if public.mr_hc_ver(p->'expect_version') is null then raise exception 'bad_value'; end if;
 v := jsonb_build_object('submit', coalesce(d->>'submit', ''), 'reply', coalesce(d->>'reply', ''));
 insert into public.mr_hc_settings(key) values ('dl:' || v_ym) on conflict (key) do nothing;
 select * into x from public.mr_hc_settings s where s.key = 'dl:' || v_ym for update;
 if x.version <> public.mr_hc_ver(p->'expect_version') then raise exception 'conflict'; end if;
 if x.value <> v then
  update public.mr_hc_settings set value = v, version = version + 1, updated_at = now(), updated_by = v_name where key = x.key returning * into x;
  perform public.mr_hc_event(m.user_id::text, 'deadline', jsonb_build_object('ym', v_ym, 'value', v, 'by', v_name));
 end if;
 return public.mr_hc_deadlines(v_ym);
end $$;

-- ---------------------------------------------------------------- 7) 権限（service_role だけ。関数 mid-review が呼ぶ）
do $grant$ declare f text; begin
 foreach f in array array['mr_hc_ym_ok(text)','mr_hc_str(jsonb,integer,boolean)','mr_hc_num(jsonb,numeric,numeric)','mr_hc_store_ok(text)','mr_hc_ver(jsonb)',
  'mr_hc_event(text,text,jsonb)','mr_hc_extra_ok(jsonb)','mr_hc_closed(uuid,uuid)','mr_hc_patrol_json(public.mr_hc_patrols)','mr_hc_patrol_save(jsonb)',
  'mr_hc_patrol_delete(jsonb)','mr_hc_score_ok(jsonb)','mr_hc_split_ok(jsonb)','mr_hc_setting_json(text)','mr_hc_settings_save(jsonb)','mr_hc_stamp()','mr_hc_data(jsonb)',
  'mr_hc_body_ok(jsonb)','mr_hc_missing(jsonb)','mr_hc_snap_ok(jsonb,text)','mr_hc_deadlines(text)','mr_hc_review_info(public.mr_hc_reviews)',
  'mr_hc_review_row(text,public.mr_members)','mr_hc_review_list(jsonb)','mr_hc_review_get(jsonb)','mr_hc_review_save(jsonb)','mr_hc_review_submit(jsonb)',
  'mr_hc_post(jsonb)','mr_hc_confirm(jsonb)','mr_hc_unconfirm(jsonb)','mr_hc_deadline_save(jsonb)'] loop
  execute format('revoke all on function public.%s from public, anon, authenticated', f);
  execute format('grant execute on function public.%s to service_role', f);
 end loop;
end $grant$;
