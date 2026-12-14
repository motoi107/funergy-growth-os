-- v1267（UI案116 の段階①・Moto さん 2026-12-13 07:36 HST「はい、実装進めてください」）：アプリの使われ方を、名前を残さずに記録する。
-- 仕様：docs/ACCESS_ANALYTICS_UI116_JA.md（GM の答え 12/12 23:44 HST）と docs/USAGE_RECORD_V1267_JA.md。
--
-- 残すもの：区分（staff＝G1〜G3・Prep／g4＝店長・料理長（G4）／mgr＝G5 以上・経理・事務・本部）・所属店舗・見ている店・画面と中のタブ・
--   始まりと終わりの時刻と終わり方・端末の種類・アプリの版・区間の乱数の ID・週の番号。
-- 残さないもの：名前・社員 ID・端末の印・入力した内容・URL・IP・ユーザーエージェント。店の共有ログイン（店の PIN）は関数が受け取らない。
-- 週の番号：社員 ID とその週だけの乱数（usage_private.salts）から作る。週の集計のあと（翌週の日曜が終わった月曜 3:07 HST）に、
--   その週の明細（usage_private.segs）と乱数を消す。明細は最長 8 日。集計（daily・weekly）に名前・番号は無く、13 か月で消す。
-- 集計には「使った人が 3 人未満の行」を残さない（会社全体の合計の行だけは残す）。店 × 区分の組は作らない（店長は 1 店に 1 人が多い）。
-- スイッチ usage_private.settings.enabled は false で入る（入れただけでは記録しない）。ON にするのは Moto さんの OK のあと（usage_private.set_enabled）。
-- 受け取るのは「記録していた期間」（usage_private.periods）の中の区間だけ。始める前・止めていたあいだの区間は、あとから届いても受け取らない（Codex #284 の P1）。
--   区間には、アプリが区間を開いた時に知っていた期間の番号（pd）が付く。その番号の期間の中の区間だけを受け取る（止めて、また始めたあとに
--   前の番号の区間が届いても受け取らない）。
-- 区間の時刻（s・e）は、アプリがサーバーの時計に直した時刻（ミリ秒）と、その不確かさ（u・ミリ秒）で届く（Codex #284 の 5 回目の P1）。
--   アプリは、サーバーとのやりとり（往復）でサーバーの時計（答えの now）を測り、往復にかかった時間の半分を不確かさにする（10 秒より長い往復は使わない）。
--   区間を作った時の端末の時計で直す（送った時の時計・届くまでの時間には関係しない）。端末の時計が飛んだら、測り直すまで数えない。
--   本当の時刻は「s − u 〜 e ＋ u」のどこか（s・e が同じだけずれる）。サーバーは届くまでの時間を足さない。
-- 記録していた期間の確かめは、不確かさの分も含めて期間の中にあるときだけ受け取る（止めていたあいだにかかりうる区間は受け取らない）。
-- 日曜 0 時（HST）をまたぐ区間は、受け取ったときに週ごとに分けて、それぞれの週の番号を付ける（同じ人を 2 人と数えない・Codex #284 の P1）。
-- 区間は最初に届いた時の扱いで決める（usage_private.seen に区間の ID を 3 日残す）。送り直しは何も足さない（Codex #284 の 3 回目の P1）。
-- 集計の「人数」は、その行（日・時間・画面・店・週）で「確かに使った時間」が min_secs 以上の人だけを数える。確かに使った時間＝区間を両端から
--   不確かさ（u）だけ縮めた時間（本当の時刻がどうずれていても、その行の中にある時間）。3 人未満の行を残さない決まりも、この人数で決める
--   （不確かさの中で隣の枠に入りうる人で 3 人にならない・Codex #284 の 5 回目の P1）。秒・閲覧・利用は全部を足す（縮めない）。
-- 週の「何日使ったか」（days）と「使わなかった人」（nonusers）は、その行と同じ人たち（その行の人数に数えた人）で数える（週の途中の異動・同 P2）。
-- 1 人の 1 週は 6,000 区間まで。同じ人の受け取りは 1 つずつ（ロック）にして、受け取った数で残りを減らす（同 P2）。
-- 前提：employees・manager_auth・stores と、申請の SQL の public.wr_grade(text,text)・public.wr_emp_out(public.employees)。2 回流しても同じ。

do $$
begin
 if to_regclass('public.employees') is null or to_regclass('public.manager_auth') is null or to_regclass('public.stores') is null
    or to_regprocedure('public.wr_grade(text,text)') is null or to_regprocedure('public.wr_emp_out(public.employees)') is null then
  raise exception 'STOP: employees・manager_auth・stores と申請の SQL（wr_grade・wr_emp_out）が要ります。何も変えていません。';
 end if;
end $$;

create schema if not exists usage_private;
revoke all on schema usage_private from public;
do $$ begin
 if exists (select 1 from pg_roles where rolname = 'anon') then execute 'revoke all on schema usage_private from anon'; end if;
 if exists (select 1 from pg_roles where rolname = 'authenticated') then execute 'revoke all on schema usage_private from authenticated'; end if;
end $$;
grant usage on schema usage_private to service_role;

-- スイッチ（1 行）。false＝記録しない（関数は {off:true} を返し、アプリは 6 時間送らない）
create table if not exists usage_private.settings (
 id smallint primary key default 1 check (id = 1),
 enabled boolean not null default false,
 updated_at timestamptz not null default now(),
 note text
);
insert into usage_private.settings(id) values (1) on conflict (id) do nothing;

-- 記録していた期間（スイッチを入れた時刻〜止めた時刻）。開いている期間は 1 つだけ。区間はこの中のものだけ受け取る
create table if not exists usage_private.periods (
 id bigserial primary key,
 started_at timestamptz not null,
 stopped_at timestamptz,
 check (stopped_at is null or stopped_at > started_at)
);
create unique index if not exists usage_periods_open on usage_private.periods ((true)) where stopped_at is null;

-- 週（日曜始まり・HST）だけの乱数。関数と夜中の集計だけが読む。週の集計のあと消す
create table if not exists usage_private.salts (
 week date primary key,
 salt text not null,
 made_at timestamptz not null default now()
);
-- 集計して明細を消した週（遅れて届いた区間は受け取らない）
create table if not exists usage_private.weeks_done (
 week date primary key,
 segs integer not null default 0,
 done_at timestamptz not null default now()
);

-- 届いた区間の ID（最初に届いた時だけ扱う・送り直しは何もしない）。区間の乱数の ID と届いた時刻だけ。3 日で消す
create table if not exists usage_private.seen (
 id text primary key check (id ~ '^[0-9a-f]{32}$'),
 at timestamptz not null default now()
);

-- 明細（区間）。名前・社員 ID・端末の印の列は無い
create table if not exists usage_private.segs (
 id text primary key check (id ~ '^[0-9a-f]{32}$'),
 week date not null,
 wk text not null check (wk ~ '^[0-9a-f]{32}$'),
 grp text not null check (grp in ('staff','g4','mgr')),
 home text not null default '',
 vs text not null default '',
 page text not null,
 tab text not null default '',
 s timestamptz not null,
 e timestamptz not null,
 how text not null,
 dv text not null,
 sh text not null,
 nv boolean not null,
 ns boolean not null,
 sp boolean not null default false,   -- 日曜 0 時で分けたあとの半分（前の週の区間の続き）
 av integer,
 u integer not null default 0 check (u between 0 and 20000),   -- 時刻の不確かさ（ミリ秒）。本当の時刻は s − u 〜 e ＋ u のどこか
 got timestamptz not null default now(),
 check (e > s and e - s <= interval '3 hours')
);
alter table usage_private.segs add column if not exists sp boolean not null default false;
alter table usage_private.segs add column if not exists u integer not null default 0 check (u between 0 and 20000);
create index if not exists usage_segs_wk_s on usage_private.segs (wk, s);
create index if not exists usage_segs_week on usage_private.segs (week);
create index if not exists usage_segs_s on usage_private.segs (s);

-- 日ごとの集計。'*'＝その列で分けていない・hr -1＝1 日・basis '-'＝店で分けていない（'vs'＝見ている店・'home'＝所属店舗）
create table if not exists usage_private.daily (
 day date not null,
 hr smallint not null default -1,
 basis text not null default '-',
 store text not null default '*',
 grp text not null default '*',
 page text not null default '*',
 tab text not null default '*',
 dv text not null default '*',
 sh text not null default '*',
 people integer not null,
 uses integer not null,
 secs integer not null,
 views integer not null,
 primary key (day, hr, basis, store, grp, page, tab, dv, sh),
 check (not (store <> '*' and grp <> '*'))
);
-- 週ごとの集計（その週の人数・何日使ったか・使わなかった人の数）。days[k]＝その週に k 日使った人の数（1〜7）
create table if not exists usage_private.weekly (
 week date not null,
 basis text not null default '-',
 store text not null default '*',
 grp text not null default '*',
 page text not null default '*',
 tab text not null default '*',
 dv text not null default '*',
 sh text not null default '*',
 people integer not null,
 uses integer not null,
 secs integer not null,
 views integer not null,
 days integer[],
 nonusers integer,
 primary key (week, basis, store, grp, page, tab, dv, sh),
 check (not (store <> '*' and grp <> '*'))
);

-- 念のため RLS も入れる（方針は作らない＝service_role（RLS を通らない）と持ち主だけが使える）
alter table usage_private.settings enable row level security;
alter table usage_private.salts enable row level security;
alter table usage_private.weeks_done enable row level security;
alter table usage_private.segs enable row level security;
alter table usage_private.daily enable row level security;
alter table usage_private.weekly enable row level security;
alter table usage_private.periods enable row level security;
alter table usage_private.seen enable row level security;
revoke all on all tables in schema usage_private from public;
do $$ begin
 if exists (select 1 from pg_roles where rolname = 'anon') then execute 'revoke all on all tables in schema usage_private from anon'; end if;
 if exists (select 1 from pg_roles where rolname = 'authenticated') then execute 'revoke all on all tables in schema usage_private from authenticated'; end if;
end $$;
-- 関数 usage-beat（service_role）が受け取るのに要るものだけ。集計・消去は夜中の cron（postgres）
grant select on usage_private.settings, usage_private.weeks_done, usage_private.periods to service_role;
grant select, insert on usage_private.salts to service_role;
grant select, insert on usage_private.segs to service_role;
grant select, insert on usage_private.seen to service_role;

-- ---------------------------------------------------------------- 決まり
-- 週の始まり（日曜・HST）
create or replace function usage_private.week_of(t timestamptz) returns date
language sql immutable set search_path = pg_catalog, pg_temp as $$
 select (t at time zone 'Pacific/Honolulu')::date - extract(dow from (t at time zone 'Pacific/Honolulu'))::int;
$$;

-- 区分（記録と「使わなかった人」の数で同じ決め方）
create or replace function usage_private.grp_of(p_title text, p_role text, p_mgr text) returns text
language plpgsql stable set search_path = public, pg_temp as $$
declare g integer := public.wr_grade(p_title, p_role);
begin
 if coalesce(p_mgr, '') in ('ceo','gm','office','office_crew') or coalesce(p_role, '') in ('ceo','gm','am','office','office_crew') then return 'mgr'; end if;
 if btrim(coalesce(p_title, '')) in ('Office Manager','Accountant','Accounting Leader','Office Crew Leader','Office Crew','Office Staff') then return 'mgr'; end if;
 if g >= 5 then return 'mgr'; end if;
 if g = 4 then return 'g4'; end if;
 return 'staff';
end $$;

-- 画面の名前の一覧（v1267 の index.html の画面＋ナビの画面＋アクセス解析 access）。一覧に無い名前は 'other' にする（名前は残さない）
create or replace function usage_private.page_ok(p text) returns text
language sql immutable set search_path = pg_catalog, pg_temp as $$
 select case when p = any (array['acct_center','acct_export','acct_review','announce','approval','ar_settings','attendance','biz_guide','budget','career',
  'career_settings','cc_plan','chat','company_msg_edit','costsheet','crew_handbook','dailyops','dashboard','diag_center','discount','error_center','expense',
  'goals','growth_karte','growth_mgr','growthhub','hiring','hr','ing_transfer','ingredient_master','inventory','invoice','kpi_master','labor','lala',
  'leadership','lost_receipt','lunch_challenge','meeting','menu','mgmt_dash','mid_review','mileage','monthly','mypage','notifications','office_career',
  'office_export','office_mgr','ojt_admin','ojtmap','onboarding','purchase','purchase_detail','recipe','required','settings','shift_admin','shift_staff',
  'skill','staff_master','store_cmd','store_master','store_ops_settings','store_power','tasks','tip','tiprate','totoya_docs','vacation','vendor_master',
  'view_settings','access']::text[]) then p else 'other' end;
$$;
-- 中のタブまで分ける画面（予実・ワークセンター・経理センター・人材管理の人件費と採用）。一覧に無いタブは ''（画面だけ）
create or replace function usage_private.tab_ok(p text, t text) returns text
language sql immutable set search_path = pg_catalog, pg_temp as $$
 select case
  when p = 'budget' and t = any (array['daily','setup','quarter','annual','initiative','monthly','summary','minutes','meeting','purchase','analysis']) then t
  when p = 'tasks' and t = any (array['wr','approval','announce','error','chat','bot','today','mgmt','requests','tasks']) then t
  when p = 'acct_center' and t = any (array['dash','review','drive','tip','attend','reports','master']) then t
  when p = 'labor' and t = any (array['overview','attendance','detail','hours']) then t
  when p = 'hiring' and t = any (array['recruit','onboard','offboard','career']) then t
  else '' end;
$$;
-- 店（所属店舗・見ている店）。店の表にある店・OFFICE（見ている店は ALL も）。それ以外は ''
create or replace function usage_private.store_ok(p text, p_view boolean) returns text
language plpgsql stable set search_path = public, pg_temp as $$
declare v text := btrim(coalesce(p, ''));
begin
 if v = '' or length(v) > 30 then return ''; end if;
 if v = 'OFFICE' or (p_view and v = 'ALL') then return v; end if;
 if exists (select 1 from public.stores s where s.id::text = v) then return v; end if;
 return '';
end $$;

-- ---------------------------------------------------------------- 受け取る
-- at：受け取った時刻（public.usage_beat は now()。試験だけが別の時刻で呼ぶ）。答えの now（ミリ秒）にもする（アプリが時計を測る）
-- p：{emp_id, v, segs:[{id,p,t,vs,s,e,u,how,dv,sh,nv,ns,pd}]}（s・e はサーバーの時計に直したミリ秒・u は不確かさのミリ秒）。
--   社員 ID は週の番号を作るためだけに使い、どこにも書かない
create or replace function usage_private.beat_at(p jsonb, at timestamptz) returns jsonb
language plpgsql volatile set search_path = public, pg_temp as $$
declare
 v_emp text := nullif(p->>'emp_id', '');
 r_emp public.employees; v_mgr text; v_grp text; v_home text; v_av integer;
 x jsonb; v_s timestamptz; v_e timestamptz; v_ms double precision; v_me double precision; v_week date; v_salt text; v_wk text;
 v_bnd timestamptz; v_ps timestamptz; v_pe timestamptz; v_id text; v_nv boolean; v_ns boolean; v_sp boolean; v_new boolean; v_kept boolean;
 v_pid bigint; v_u integer; v_du interval;
 v_salts jsonb := '{}'::jsonb; v_cnt jsonb := '{}'::jsonb; n_ok integer := 0; n_drop integer := 0; n integer;
 v_now bigint := round(extract(epoch from at) * 1000);
begin
 -- スイッチが OFF か、開いている期間が無い（表を直に書き換えたときなど）なら受け取らない
 select pr.id into v_pid from usage_private.periods pr where pr.stopped_at is null;
 if not coalesce((select st.enabled from usage_private.settings st where st.id = 1), false) or v_pid is null then return jsonb_build_object('off', true, 'now', v_now); end if;
 if v_emp is null or length(v_emp) > 64 then raise exception 'forbidden'; end if;
 select * into r_emp from public.employees y where y.id::text = v_emp;
 if not found or public.wr_emp_out(r_emp) then raise exception 'forbidden'; end if;
 if jsonb_typeof(p->'segs') is distinct from 'array' or jsonb_array_length(p->'segs') > 200 then raise exception 'bad_value'; end if;
 -- 区間の時刻は、アプリがサーバーの時計に直して送る（区間を作った時の端末の時計で直す）。サーバーは届くまでの時間を足さない（Codex #284 の 5 回目の P1）
 -- 夜中の集計（明細と乱数を消す）と重ならない
 perform pg_advisory_xact_lock_shared(hashtext('usage_private'));
 -- 同じ人の受け取りは 1 つずつ（同時に送っても 1 週 6,000 区間をこえない）。鍵は社員 ID のハッシュ（どこにも残らない）
 perform pg_advisory_xact_lock(hashtext('usage_private:emp'), hashtext(v_emp));
 select a.role into v_mgr from public.manager_auth a where a.emp_id::text = v_emp and a.role in ('ceo','gm','office','office_crew')
  order by case a.role when 'gm' then 1 when 'ceo' then 2 when 'office' then 3 else 4 end limit 1;
 v_grp := usage_private.grp_of(r_emp.title, r_emp.role, v_mgr);
 v_home := usage_private.store_ok(r_emp.store, false);
 v_av := case when coalesce(p->>'v', '') ~ '^[0-9]{1,6}$' then (p->>'v')::integer end;
 for x in select value from jsonb_array_elements(p->'segs') loop
  if jsonb_typeof(x) is distinct from 'object' or coalesce(x->>'id', '') !~ '^[0-9a-f]{32}$' or coalesce(x->>'p', '') !~ '^[a-z][a-z0-9_]{0,39}$'
     or jsonb_typeof(x->'s') is distinct from 'number' or jsonb_typeof(x->'e') is distinct from 'number' then n_drop := n_drop + 1; continue; end if;
  -- 最初に届いた時だけ扱う。同じ ID の送り直しは、受け取った・捨てたにかかわらず何もしない（数えない）
  insert into usage_private.seen(id, at) values (x->>'id', at) on conflict (id) do nothing;
  get diagnostics n = row_count;
  continue when n = 0;
  v_ms := (x->>'s')::double precision; v_me := (x->>'e')::double precision;
  if not (v_ms between 1.5e12 and 5e12 and v_me between 1.5e12 and 5e12) then n_drop := n_drop + 1; continue; end if;
  -- 時刻の不確かさ（ミリ秒・0〜20 秒）。無い・数でない区間（サーバーの時計に直していない）は受け取らない
  if jsonb_typeof(x->'u') is distinct from 'number' or coalesce(x->>'u', '') !~ '^[0-9]{1,5}$' or (x->>'u')::integer > 20000 then n_drop := n_drop + 1; continue; end if;
  v_u := (x->>'u')::integer; v_du := v_u * interval '1 millisecond';
  v_s := to_timestamp(v_ms / 1000.0);
  v_e := to_timestamp(v_me / 1000.0);
  -- 時刻の範囲：終わり＞始まり・3 時間まで・36 時間前から・受け取った時刻の 1 分先まで（不確かさの分）
  if not (v_e > v_s and v_e - v_s <= interval '3 hours' and v_s >= at - interval '36 hours' and v_e <= at + interval '1 minute') then n_drop := n_drop + 1; continue; end if;
  -- 区間に付いた期間の番号の、その期間の中の区間だけ。不確かさの分も含めて中にあるときだけ（番号の無い・知らない番号・始める前・止めたあと・
  -- 期間をまたぐ・止めていたあいだにかかりうる区間は受け取らない）
  if coalesce(x->>'pd', '') !~ '^[1-9][0-9]{0,15}$' or jsonb_typeof(x->'pd') is distinct from 'number'
     or not exists (select 1 from usage_private.periods pr where pr.id = (x->>'pd')::bigint and pr.started_at <= v_s - v_du and (pr.stopped_at is null or v_e + v_du <= pr.stopped_at)) then
   n_drop := n_drop + 1; continue;
  end if;
  -- 日曜 0 時（HST）をまたぐ区間は 2 つに分ける。あとの半分は決まった ID（送り直しても 1 つ）・閲覧と利用の始まりの印は付けない
  v_bnd := ((usage_private.week_of(v_s) + 7)::timestamp at time zone 'Pacific/Honolulu');
  v_new := false; v_kept := false;
  for i in 1..2 loop
   if i = 1 then
    v_ps := v_s; v_pe := least(v_e, v_bnd); v_id := x->>'id'; v_nv := (x->'nv') = 'true'::jsonb; v_ns := (x->'ns') = 'true'::jsonb; v_sp := false;
   else
    exit when v_e <= v_bnd;
    v_ps := v_bnd; v_pe := v_e; v_id := md5((x->>'id') || ':w2'); v_nv := false; v_ns := false; v_sp := true;
   end if;
   v_week := usage_private.week_of(v_ps);
   continue when exists (select 1 from usage_private.weeks_done d where d.week = v_week);
   v_salt := v_salts->>(v_week::text);
   if v_salt is null then
    insert into usage_private.salts(week, salt) values (v_week, replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')) on conflict (week) do nothing;
    select sl.salt into v_salt from usage_private.salts sl where sl.week = v_week;
    v_salts := v_salts || jsonb_build_object(v_week::text, v_salt);
   end if;
   v_wk := left(encode(sha256(convert_to(v_salt || ':' || v_emp, 'UTF8')), 'hex'), 32);
   -- 1 人の 1 週に 6,000 区間まで（ふだんは 1 日に数十）。今ある数を数え、受け取るたびに足す。6,000 に届いたら受け取らない
   if not (v_cnt ? v_wk) then
    select count(*) into n from usage_private.segs g where g.wk = v_wk;
    v_cnt := v_cnt || jsonb_build_object(v_wk, n);
   end if;
   continue when (v_cnt->>v_wk)::integer >= 6000;
   insert into usage_private.segs(id, week, wk, grp, home, vs, page, tab, s, e, how, dv, sh, nv, ns, sp, av, u)
   values (v_id, v_week, v_wk, v_grp, v_home, usage_private.store_ok(x->>'vs', true),
    usage_private.page_ok(x->>'p'), usage_private.tab_ok(usage_private.page_ok(x->>'p'), coalesce(x->>'t', '')),
    v_ps, v_pe,
    case when i = 1 and v_e > v_bnd then 'cont' when x->>'how' in ('nav','hidden','idle','sleep','logout','switch','other','cont') then x->>'how' else 'other' end,
    case when x->>'dv' in ('pc','iphone','ipad','android','tablet') then x->>'dv' else 'other' end,
    case when x->>'sh' in ('web','pwa','app') then x->>'sh' else 'web' end,
    v_nv, v_ns, v_sp, v_av, v_u)
   on conflict (id) do nothing;
   get diagnostics n = row_count;
   v_kept := true;
   if n = 1 then v_new := true; v_cnt := jsonb_set(v_cnt, array[v_wk], to_jsonb((v_cnt->>v_wk)::integer + 1)); end if;
  end loop;
  -- 同じ区間をもう一度送ったときは数えない（受け取った扱い）。どの半分も受け取れなければ捨てた数に
  if v_new then n_ok := n_ok + 1; elsif not v_kept then n_drop := n_drop + 1; end if;
 end loop;
 return jsonb_build_object('saved', n_ok, 'dropped', n_drop, 'pid', v_pid, 'now', v_now);
end $$;

create or replace function public.usage_beat(p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
begin return usage_private.beat_at(p, now()); end $$;

-- スイッチを見るだけ（関数が本人の確かめの前に呼ぶ。OFF のあいだ work-requests を呼ばない）
create or replace function public.usage_on() returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare v_pid bigint; v_now bigint := round(extract(epoch from clock_timestamp()) * 1000);
begin
 select pr.id into v_pid from usage_private.periods pr where pr.stopped_at is null;
 -- 記録している（スイッチ ON で開いている期間がある）なら、その期間の番号も返す（アプリが区間に付ける）。
 -- now＝DB の今の時刻（ミリ秒）。関数 usage-beat はアプリの問い合わせ（区間なし）の答えに付ける（アプリがサーバーの時計を測る）
 if coalesce((select s.enabled from usage_private.settings s where s.id = 1), false) and v_pid is not null then return jsonb_build_object('on', true, 'pid', v_pid, 'now', v_now); end if;
 return jsonb_build_object('on', false, 'now', v_now);
end $$;

-- スイッチを入れる・止める（SQL Editor・cron と同じ持ち主だけ。関数 usage-beat からは呼べない）。入れた・止めた時刻を期間に残す。
-- 2 回入れても期間は 1 つ（開いた期間があればそのまま）。止めると開いた期間を閉じる
create or replace function usage_private.set_enabled(p_on boolean, p_at timestamptz default null) returns jsonb
language plpgsql volatile set search_path = usage_private, public, pg_temp as $$
declare v_at timestamptz := coalesce(p_at, now());
begin
 perform pg_advisory_xact_lock(hashtext('usage_private'));   -- 受け取りの途中と重ならない
 perform 1 from usage_private.settings s where s.id = 1 for update;
 if p_on then
  if not exists (select 1 from usage_private.periods pr where pr.stopped_at is null) then
   insert into usage_private.periods(started_at) values (v_at);
  end if;
  update usage_private.settings set enabled = true, updated_at = now(), note = '記録を始めた' where id = 1;
 else
  update usage_private.periods set stopped_at = greatest(v_at, started_at + interval '1 millisecond') where stopped_at is null;
  update usage_private.settings set enabled = false, updated_at = now(), note = '止めた' where id = 1;
 end if;
 return (select jsonb_build_object('enabled', p_on, 'since', max(pr.started_at), 'pid', max(pr.id)) from usage_private.periods pr where pr.stopped_at is null);
end $$;

-- ---------------------------------------------------------------- 集計
-- d_from〜d_to（HST の日）の事実の行：時間（同じ人のほかの端末とあとから重なった部分は除く・1 時間のマスに分ける）・閲覧・利用の始まり。
-- secs＝時間（区間の時刻のまま）。cs＝確かに使った時間（区間を両端から不確かさ u だけ縮めた時間。本当の時刻がどうずれていても、そのマスの中にある時間）。
-- 人数は cs で数える（Codex #284 の 5 回目の P1）。秒は secs を足す
drop function if exists usage_private.facts(date, date);   -- 返す列が変わった（cs を足した）
create function usage_private.facts(d_from date, d_to date)
returns table(wk text, day date, hr smallint, vs text, home text, grp text, page text, tab text, dv text, sh text, secs double precision, views integer, uses integer, cs double precision)
language sql stable set search_path = usage_private, public, pg_temp as $$
 with b as (
  select (d_from::timestamp at time zone 'Pacific/Honolulu') t0, ((d_to + 1)::timestamp at time zone 'Pacific/Honolulu') t1
 ), g as (
  select x.*, x.u * interval '1 millisecond' du from usage_private.segs x, b where x.s < b.t1 + interval '3 hours' and x.e > b.t0 - interval '3 hours'
 ), ov as (
  -- あとから始まった区間（同じ週の番号＝同じ人・ほかの端末）のうち重なるもの（同じ人どうしだけを比べる＝人ごとの区間の数の 2 乗まで）
  select g.id, range_agg(tstzrange(o.s, o.e)) r
  from g join g o on o.wk = g.wk and o.id <> g.id and (o.s > g.s or (o.s = g.s and o.id > g.id)) and o.s < g.e and o.e > g.s
  group by g.id
 ), cv as (
  -- 確かに使った時間の重なり：縮めた区間どうしで同じように（あとから始まった区間の縮めた部分を、前の区間の縮めた部分から除く）
  select g.id, range_agg(tstzrange(o.s + o.du, o.e - o.du)) r
  from g join g o on o.wk = g.wk and o.id <> g.id and (o.s > g.s or (o.s = g.s and o.id > g.id))
   and o.e - o.du > o.s + o.du and g.e - g.du > g.s + g.du and o.s + o.du < g.e - g.du and o.e - o.du > g.s + g.du
  group by g.id
 ), eff as (
  -- 重なる部分を前の区間から除く（k＝'e'：区間の時刻のまま／'c'：縮めた区間＝確かに使った時間）
  select g.*, 'e'::text k, tstzmultirange(tstzrange(g.s, g.e)) - coalesce(ov.r, '{}'::tstzmultirange) r
  from g left join ov on ov.id = g.id
  union all
  select g.*, 'c'::text k, tstzmultirange(tstzrange(g.s + g.du, g.e - g.du)) - coalesce(cv.r, '{}'::tstzmultirange) r
  from g left join cv on cv.id = g.id where g.e - g.du > g.s + g.du
 ), pc as (
  select eff.*, pz piece from eff, unnest(eff.r) pz
 ), hrs as (
  select pc.*, greatest(lower(pc.piece), h, b.t0) a, least(upper(pc.piece), h + interval '1 hour', b.t1) z
  from pc, b, generate_series(date_trunc('hour', lower(pc.piece), 'Pacific/Honolulu'), upper(pc.piece), interval '1 hour') h
 ), ss as (
  -- 利用の始まり：同じ人（その週）の前の区間の終わりから 30 分以上あいた・ログインし直した（ns）。
  -- その週の最初の区間は、アプリが「始まり」（ns）と言ったときだけ（日曜 0 時で分けた続き・前の週から 30 分以内の続きは数えない）
  select x.*, max(x.e) over (partition by x.wk order by x.s, x.id rows between unbounded preceding and 1 preceding) pe
  from usage_private.segs x where x.wk in (select distinct g.wk from g)
 )
 select h.wk, (h.a at time zone 'Pacific/Honolulu')::date, extract(hour from h.a at time zone 'Pacific/Honolulu')::smallint,
  h.vs, h.home, h.grp, h.page, h.tab, h.dv, h.sh,
  case when h.k = 'e' then extract(epoch from (h.z - h.a))::double precision else 0 end, 0, 0,
  case when h.k = 'c' then extract(epoch from (h.z - h.a))::double precision else 0 end
 from hrs h where h.z > h.a
 union all
 select g.wk, (g.s at time zone 'Pacific/Honolulu')::date, extract(hour from g.s at time zone 'Pacific/Honolulu')::smallint,
  g.vs, g.home, g.grp, g.page, g.tab, g.dv, g.sh, 0, 1, 0, 0
 from g, b where g.nv and g.s >= b.t0 and g.s < b.t1
 union all
 select x.wk, (x.s at time zone 'Pacific/Honolulu')::date, extract(hour from x.s at time zone 'Pacific/Honolulu')::smallint,
  x.vs, x.home, x.grp, x.page, x.tab, x.dv, x.sh, 0, 0, 1, 0
 from ss x, b where ((x.pe is null and x.ns) or x.s > x.pe + interval '30 minutes' or (x.ns and x.s >= x.pe)) and x.s >= b.t0 and x.s < b.t1;
$$;

-- 日ごとの集計を作り直す（d_from〜d_to）。3 人未満の行は残さない（その日の会社全体の合計だけは残す）。店 × 区分は作らない
-- 人数に数える長さ（秒）：その行（日・時間・画面・店・週）で「確かに使った時間」（cs）がこの秒以上の人だけを「使った人」に数える。
-- 時刻の不確かさは cs が受け持つ（不確かさの中で隣の枠に入りうる時間は cs に入らない）。この秒は「何秒から利用者と呼ぶか」の決まり（Moto さんが決める・仕様の 5h）
create or replace function usage_private.min_secs() returns integer language sql immutable parallel safe as $$ select 60 $$;

-- 日ごとの集計。1 人ずつその行の秒を足してから（内側）、行ごとに人数（確かに使った時間が min_secs 以上の人）・秒・閲覧・利用をまとめる（外側）。
-- 3 人未満の行は残さない（その日の会社全体の合計だけ残す）。店 × 区分の行は作らない
create or replace function usage_private.roll_days(d_from date, d_to date) returns integer
language plpgsql volatile set search_path = usage_private, public, pg_temp as $$
declare n integer := 0; m integer; v_min integer := usage_private.min_secs();
begin
 drop table if exists pg_temp.usage_df;
 create temp table usage_df on commit drop as select * from usage_private.facts(d_from, d_to);
 delete from usage_private.daily where day between d_from and d_to;
 insert into usage_private.daily(day, hr, basis, store, grp, page, tab, dv, sh, people, uses, secs, views)
 select p.day, coalesce(p.hr, -1), '-', '*', coalesce(p.grp, '*'), coalesce(p.page, '*'), coalesce(p.tab, '*'), coalesce(p.dv, '*'), coalesce(p.sh, '*'),
  count(*) filter (where p.cs >= v_min), sum(p.uses), round(sum(p.secs)), sum(p.views)
 from (
  select f.day, f.hr, f.grp, f.page, f.tab, f.dv, f.sh, f.wk, grouping(f.hr, f.grp, f.page, f.tab, f.dv, f.sh) g,
   sum(f.secs) secs, sum(f.cs) cs, sum(f.uses) uses, sum(f.views) views
  from pg_temp.usage_df f
  where f.day between d_from and d_to
  group by grouping sets (
   (f.day, f.wk), (f.day, f.dv, f.wk), (f.day, f.sh, f.wk), (f.day, f.dv, f.sh, f.wk),
   (f.day, f.hr, f.wk), (f.day, f.hr, f.dv, f.wk),
   (f.day, f.grp, f.wk), (f.day, f.grp, f.dv, f.wk),
   (f.day, f.page, f.tab, f.wk), (f.day, f.page, f.tab, f.dv, f.wk),
   (f.day, f.hr, f.grp, f.wk), (f.day, f.hr, f.grp, f.dv, f.wk),
   (f.day, f.hr, f.page, f.tab, f.wk), (f.day, f.hr, f.page, f.tab, f.dv, f.wk),
   (f.day, f.grp, f.page, f.tab, f.wk), (f.day, f.grp, f.page, f.tab, f.dv, f.wk))
 ) p
 group by p.day, p.g, p.hr, p.grp, p.page, p.tab, p.dv, p.sh
 having count(*) filter (where p.cs >= v_min) >= 3 or p.g = 63;
 get diagnostics n = row_count;
 insert into usage_private.daily(day, hr, basis, store, grp, page, tab, dv, sh, people, uses, secs, views)
 select p.day, coalesce(p.hr, -1), p.basis, p.store, '*', coalesce(p.page, '*'), coalesce(p.tab, '*'), coalesce(p.dv, '*'), '*',
  count(*) filter (where p.cs >= v_min), sum(p.uses), round(sum(p.secs)), sum(p.views)
 from (
  select f.day, f.hr, q.basis, q.store, f.page, f.tab, f.dv, f.wk, grouping(f.hr, f.page, f.tab, f.dv) g,
   sum(f.secs) secs, sum(f.cs) cs, sum(f.uses) uses, sum(f.views) views
  from pg_temp.usage_df f
  cross join lateral (values ('vs', f.vs), ('home', f.home)) q(basis, store)
  where q.store <> '' and f.day between d_from and d_to
  group by grouping sets (
   (f.day, q.basis, q.store, f.wk), (f.day, q.basis, q.store, f.dv, f.wk),
   (f.day, f.hr, q.basis, q.store, f.wk), (f.day, f.hr, q.basis, q.store, f.dv, f.wk),
   (f.day, q.basis, q.store, f.page, f.tab, f.wk), (f.day, q.basis, q.store, f.page, f.tab, f.dv, f.wk))
 ) p
 group by p.day, p.g, p.hr, p.basis, p.store, p.page, p.tab, p.dv
 having count(*) filter (where p.cs >= v_min) >= 3;
 get diagnostics m = row_count;
 drop table if exists pg_temp.usage_df;
 return n + m;
end $$;

-- 在籍の人の数（区分ごと・所属店舗ごと）。「使わなかった人」の数のため
create or replace function usage_private.roster() returns table(grp text, home text, n integer)
language sql stable set search_path = usage_private, public, pg_temp as $$
 select usage_private.grp_of(e.title, e.role, (select a.role from public.manager_auth a where a.emp_id::text = e.id::text and a.role in ('ceo','gm','office','office_crew')
   order by case a.role when 'gm' then 1 when 'ceo' then 2 when 'office' then 3 else 4 end limit 1)),
  usage_private.store_ok(e.store, false), count(*)::integer
 from public.employees e where not public.wr_emp_out(e)
 group by 1, 2;
$$;

-- 週ごとの集計（w＝日曜）。人数はその週を通して同じ人を 1 人（その行で確かに使った時間が min_secs 以上の人）。3 人未満の行は残さない（会社全体の合計だけは残す）
create or replace function usage_private.roll_week(w date) returns integer
language plpgsql volatile set search_path = usage_private, public, pg_temp as $$
declare n integer := 0; m integer; v_min integer := usage_private.min_secs();
begin
 delete from usage_private.weekly where week = w;
 drop table if exists pg_temp.usage_wf;
 create temp table usage_wf on commit drop as select * from usage_private.facts(w, w + 6) f where f.day between w and w + 6;
 -- 何日使ったか（days）の元：行の範囲（会社全体 all・区分 grp・所属店舗 home）ごとに、その範囲で使った人（確かに使った時間が min_secs 以上）と、
 -- その範囲で使った日数（その範囲で確かに使った時間が min_secs 以上の日・少なくとも 1）。行の人数と同じ人たち（週の途中の異動でも合う・Codex #284 の 5 回目の P2）
 drop table if exists pg_temp.usage_wp;
 create temp table usage_wp on commit drop as
  select z.sk, z.sv, z.wk, greatest(count(*) filter (where z.cs >= v_min), 1)::integer nd
  from (select q.sk, q.sv, f.wk, f.day, sum(f.cs) cs
        from pg_temp.usage_wf f cross join lateral (values ('all', '*'), ('grp', f.grp), ('home', f.home)) q(sk, sv)
        where q.sv <> ''
        group by q.sk, q.sv, f.wk, f.day) z
  group by z.sk, z.sv, z.wk
  having sum(z.cs) >= v_min;
 insert into usage_private.weekly(week, basis, store, grp, page, tab, dv, sh, people, uses, secs, views)
 select w, '-', '*', coalesce(p.grp, '*'), coalesce(p.page, '*'), coalesce(p.tab, '*'), coalesce(p.dv, '*'), coalesce(p.sh, '*'),
  count(*) filter (where p.cs >= v_min), sum(p.uses), round(sum(p.secs)), sum(p.views)
 from (
  select f.grp, f.page, f.tab, f.dv, f.sh, f.wk, grouping(f.grp, f.page, f.tab, f.dv, f.sh) g, sum(f.secs) secs, sum(f.cs) cs, sum(f.uses) uses, sum(f.views) views
  from pg_temp.usage_wf f
  group by grouping sets ((f.wk), (f.dv, f.wk), (f.sh, f.wk), (f.dv, f.sh, f.wk), (f.grp, f.wk), (f.grp, f.dv, f.wk), (f.page, f.tab, f.wk), (f.page, f.tab, f.dv, f.wk),
   (f.grp, f.page, f.tab, f.wk), (f.grp, f.page, f.tab, f.dv, f.wk))
 ) p
 group by p.g, p.grp, p.page, p.tab, p.dv, p.sh
 having count(*) filter (where p.cs >= v_min) >= 3 or p.g = 31;
 get diagnostics n = row_count;
 insert into usage_private.weekly(week, basis, store, grp, page, tab, dv, sh, people, uses, secs, views)
 select w, p.basis, p.store, '*', coalesce(p.page, '*'), coalesce(p.tab, '*'), coalesce(p.dv, '*'), '*',
  count(*) filter (where p.cs >= v_min), sum(p.uses), round(sum(p.secs)), sum(p.views)
 from (
  select q.basis, q.store, f.page, f.tab, f.dv, f.wk, grouping(f.page, f.tab, f.dv) g, sum(f.secs) secs, sum(f.cs) cs, sum(f.uses) uses, sum(f.views) views
  from pg_temp.usage_wf f cross join lateral (values ('vs', f.vs), ('home', f.home)) q(basis, store)
  where q.store <> ''
  group by grouping sets ((q.basis, q.store, f.wk), (q.basis, q.store, f.dv, f.wk), (q.basis, q.store, f.page, f.tab, f.wk), (q.basis, q.store, f.page, f.tab, f.dv, f.wk))
 ) p
 group by p.g, p.basis, p.store, p.page, p.tab, p.dv
 having count(*) filter (where p.cs >= v_min) >= 3;
 get diagnostics m = row_count;
 -- 何日使ったかの分布（days[k]＝k 日使った人の数）と、使わなかった人の数（在籍の人 − 使った人）。会社全体・区分ごと・所属店舗ごと（残した行だけ）。
 -- どれもその行の範囲で数えた人たち（days の合計＝行の人数）
 update usage_private.weekly k set
  days = (select array_agg((select count(*)::integer from pg_temp.usage_wp p where p.sk = 'all' and p.nd = i) order by i) from generate_series(1, 7) i),
  nonusers = greatest(coalesce((select sum(r.n) from usage_private.roster() r), 0)::integer - (select count(*)::integer from pg_temp.usage_wp p where p.sk = 'all'), 0)
 where k.week = w and k.basis = '-' and k.store = '*' and k.grp = '*' and k.page = '*' and k.tab = '*' and k.dv = '*' and k.sh = '*';
 update usage_private.weekly k set
  days = (select array_agg((select count(*)::integer from pg_temp.usage_wp p where p.sk = 'grp' and p.sv = k.grp and p.nd = i) order by i) from generate_series(1, 7) i),
  nonusers = greatest(coalesce((select sum(r.n) from usage_private.roster() r where r.grp = k.grp), 0)::integer
   - (select count(*)::integer from pg_temp.usage_wp p where p.sk = 'grp' and p.sv = k.grp), 0)
 where k.week = w and k.basis = '-' and k.store = '*' and k.grp <> '*' and k.page = '*' and k.tab = '*' and k.dv = '*' and k.sh = '*';
 update usage_private.weekly k set
  days = (select array_agg((select count(*)::integer from pg_temp.usage_wp p where p.sk = 'home' and p.sv = k.store and p.nd = i) order by i) from generate_series(1, 7) i),
  nonusers = greatest(coalesce((select sum(r.n) from usage_private.roster() r where r.home = k.store), 0)::integer
   - (select count(*)::integer from pg_temp.usage_wp p where p.sk = 'home' and p.sv = k.store), 0)
 where k.week = w and k.basis = 'home' and k.store <> '*' and k.grp = '*' and k.page = '*' and k.tab = '*' and k.dv = '*' and k.sh = '*';
 drop table if exists pg_temp.usage_wf;
 drop table if exists pg_temp.usage_wp;
 return n + m;
end $$;

-- 夜中（cron・毎日 3:07 HST）：明細のある日（昨日まで）の日ごとの集計を作り直す → 翌週の日曜まで終わった週を集計して明細と乱数を消す → 13 か月より古い集計を消す。
-- today は試験だけが渡す（ふだんは HST の今日）
create or replace function usage_private.nightly(p_today date default null) returns jsonb
language plpgsql volatile set search_path = usage_private, public, pg_temp as $$
declare
 today date := coalesce(p_today, (now() at time zone 'Pacific/Honolulu')::date);
 d0 date; w date; n_days integer := 0; n_weeks integer := 0; n integer;
begin
 perform pg_advisory_xact_lock(hashtext('usage_private'));
 select min((s at time zone 'Pacific/Honolulu')::date) into d0 from usage_private.segs;
 if d0 is not null and d0 <= today - 1 then n_days := usage_private.roll_days(d0, today - 1); end if;
 for w in select distinct g.week from usage_private.segs g where g.week + 7 <= today - 1 order by 1 loop
  perform usage_private.roll_week(w);
  delete from usage_private.segs g where g.week = w;
  get diagnostics n = row_count;
  delete from usage_private.salts s where s.week = w;
  insert into usage_private.weeks_done(week, segs) values (w, n) on conflict (week) do update set segs = usage_private.weeks_done.segs + excluded.segs, done_at = now();
  n_weeks := n_weeks + 1;
 end loop;
 -- 終わった週の乱数（区間が 1 つも無かった週も）と、集計した週に遅れて残った明細
 delete from usage_private.salts s where s.week + 7 <= today - 1;
 delete from usage_private.segs g where exists (select 1 from usage_private.weeks_done d where d.week = g.week);
 delete from usage_private.daily where day < (today - interval '13 months')::date;
 delete from usage_private.weekly where week < (today - interval '13 months')::date;
 delete from usage_private.weeks_done where week < today - 400;
 delete from usage_private.periods where stopped_at < now() - interval '400 days';
 delete from usage_private.seen where at < now() - interval '3 days';   -- 送り直しが届きうるのは 36 時間まで
 return jsonb_build_object('days', n_days, 'weeks', n_weeks);
end $$;

-- だれが呼べるか：受け取るのは関数 usage-beat（service_role）だけ。集計・消去は cron（postgres）だけ
revoke all on function usage_private.min_secs(), usage_private.week_of(timestamptz), usage_private.grp_of(text, text, text), usage_private.page_ok(text), usage_private.tab_ok(text, text),
 usage_private.store_ok(text, boolean), usage_private.beat_at(jsonb, timestamptz), usage_private.facts(date, date), usage_private.roll_days(date, date),
 usage_private.roster(), usage_private.roll_week(date), usage_private.nightly(date), usage_private.set_enabled(boolean, timestamptz), public.usage_beat(jsonb), public.usage_on() from public;
do $$ begin
 if exists (select 1 from pg_roles where rolname = 'anon') then
  execute 'revoke all on function public.usage_beat(jsonb), public.usage_on() from anon';
  execute 'revoke all on all functions in schema usage_private from anon';
 end if;
 if exists (select 1 from pg_roles where rolname = 'authenticated') then
  execute 'revoke all on function public.usage_beat(jsonb), public.usage_on() from authenticated';
  execute 'revoke all on all functions in schema usage_private from authenticated';
 end if;
end $$;
grant execute on function public.usage_beat(jsonb), public.usage_on(), usage_private.beat_at(jsonb, timestamptz), usage_private.week_of(timestamptz),
 usage_private.grp_of(text, text, text), usage_private.page_ok(text), usage_private.tab_ok(text, text), usage_private.store_ok(text, boolean) to service_role;
