-- v1275 Head Chef Dashboard の「やること」（UI案119 の答え 4A・5A・7B。Moto さん 12/20 17:05 HST）。仕様：docs/HEAD_CHEF_V1275_JA.md。
-- ・やること 1 件＝店 × 何を（6 種）× いつ確かめる × 状態（まだ・やっている・できた・やめた）× 結果（よくなった・変わらない・任意のひとこと）。
-- ・書く：chef（Head Chef）だけ（足す・始めた・終わった・やめる・結果・やっているに戻す）。だれが書いたか・最後に変えた人を残す。
--   見る：CEO・GM・AM・chef（全店。巡回の記録と同じ mr_hc_data）。GM・CEO は見るだけ（答え 4 の補足「GM と CEO も何を入力するのか見えるように」）。
-- ・確かめる日の知らせは送らない（7B）。消さない（やめた は印だけ）。古い画面からの変更は版（version）で断る（conflict）。
-- ・mr_hc_data に actions と perms.action、mr_hc_stamp にやることの印（読んだあとに変わったら stale_data）、
--   mr_hc_review_submit で提出版に actions を写す（あとで変えても提出版は変わらない）。この 3 つは v1273 の本体に、その行を足しただけ。
-- ・新しい表と関数は service_role だけ（関数 mid-review が呼ぶ）。今までの表・記録は変えない。
-- 2 回流しても同じ。v1273（20270108090000）が先に要る。戻すのは db/mr-head-chef-actions-rollback.sql（やることが 1 件でもあれば止まる）。

do $$ begin
  if to_regprocedure('public.mr_hc_data(jsonb)') is null or to_regprocedure('public.mr_hc_review_submit(jsonb)') is null
     or to_regprocedure('public.mr_hc_store_ok(text)') is null or to_regprocedure('public.mr_hc_ver(jsonb)') is null then
    raise exception '先に 20270108090000（Head Chef v1273）を流してください';
  end if;
end $$;

-- ---------------------------------------------------------------- 1) 表
create table if not exists public.mr_hc_actions(
  id uuid primary key default gen_random_uuid(),
  store_id text not null check (store_id ~ '^[A-Za-z0-9_-]{1,24}$'),
  kind text not null check (kind in ('measure','recipe','vendor','prep','teach','other')),   -- 量を量る・レシピを直す・仕入れ先と値段・仕込みの量とロス・教える・その他
  note text not null default '' check (length(note) <= 120),                                  -- ひとこと（任意）
  day date not null,                                                                          -- 足した日（ハワイ）
  due date not null,                                                                          -- いつ確かめる
  status text not null check (status in ('todo','doing','done','dropped')),
  started_on date,
  done_on date,
  dropped_on date,
  result text check (result is null or result in ('better','same')),
  result_note text not null default '' check (length(result_note) <= 200),
  author uuid not null,
  author_emp text,
  author_name text not null default '',
  client_id uuid not null unique,                                                             -- 届いたか分からないときの押し直しで 2 件にしない
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by text not null default '',
  constraint mr_hc_actions_doing check (status not in ('doing','done') or started_on is not null),
  constraint mr_hc_actions_done check ((status = 'done') = (done_on is not null)),
  constraint mr_hc_actions_dropped check ((status = 'dropped') = (dropped_on is not null)),
  constraint mr_hc_actions_result check (result is null or status = 'done')
);
create index if not exists mr_hc_actions_store on public.mr_hc_actions(store_id, status, due);
alter table public.mr_hc_actions enable row level security;
revoke all on public.mr_hc_actions from public, anon, authenticated;
grant select, insert, update, delete on public.mr_hc_actions to service_role;

-- ---------------------------------------------------------------- 2) やることを書く（chef だけ）
create or replace function public.mr_hc_action_json(x public.mr_hc_actions) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select jsonb_build_object('id', x.id, 'store_id', x.store_id, 'kind', x.kind, 'note', x.note, 'day', x.day, 'due', x.due, 'status', x.status,
  'started_on', x.started_on, 'done_on', x.done_on, 'dropped_on', x.dropped_on, 'result', x.result, 'result_note', x.result_note,
  'author', x.author, 'author_name', x.author_name, 'version', x.version, 'created_at', x.created_at, 'updated_at', x.updated_at, 'updated_by', x.updated_by);
$$;

-- p.op：add（client_id・store_id・kind・note・due・start＝now|later）／start・done・drop・reopen・result（id・expect_version、result は result・result_note）。
-- 状態は まだ → やっている → できた（まだ・やっている → やめた、できた → やっている に戻す）。できたものだけ結果。いつ確かめる は今日〜120 日。
-- 古い版からの変更は何も書かずに conflict、その状態でできない操作は bad_state。同じ client_id の足し直しは前の答え（existing）。
create or replace function public.mr_hc_action(p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path=public,pg_temp as $$
declare m public.mr_members := public.mr_auth(nullif(p->>'actor','')::uuid, array['chef'], false);
 v_op text := coalesce(p->>'op', ''); v_today date := public.mr_today('live'); v_name text := public.mr_actor_name(m);
 x public.mr_hc_actions; v_cid uuid; v_id uuid; v_due date; v_ver integer; v_note text; v_rn text;
begin
 if v_op = 'add' then
  begin v_cid := (p->>'client_id')::uuid; exception when others then raise exception 'bad_value'; end;
  if v_cid is null then raise exception 'bad_value'; end if;
  select * into x from public.mr_hc_actions where client_id = v_cid;
  if found then
   if x.author <> m.user_id then raise exception 'conflict'; end if;   -- ほかの人の id は使わない
   return public.mr_hc_action_json(x) || jsonb_build_object('existing', true);
  end if;
  if not public.mr_hc_store_ok(p->>'store_id') then raise exception 'bad_value'; end if;
  if coalesce(p->>'kind', '') not in ('measure','recipe','vendor','prep','teach','other') then raise exception 'bad_value'; end if;
  if coalesce(p->>'start', '') not in ('now','later') then raise exception 'bad_value'; end if;
  if jsonb_typeof(coalesce(p->'note', '""'::jsonb)) <> 'string' then raise exception 'bad_value'; end if;
  v_note := coalesce(p->>'note', ''); if length(v_note) > 120 then raise exception 'bad_value'; end if;
  if coalesce(p->>'due', '') !~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}$' then raise exception 'bad_value'; end if;
  begin v_due := (p->>'due')::date; exception when others then raise exception 'bad_value'; end;
  if v_due < v_today or v_due > v_today + 120 then raise exception 'bad_value'; end if;
  insert into public.mr_hc_actions(store_id, kind, note, day, due, status, started_on, author, author_emp, author_name, client_id, updated_by)
   values (p->>'store_id', p->>'kind', v_note, v_today, v_due, case when p->>'start' = 'now' then 'doing' else 'todo' end,
     case when p->>'start' = 'now' then v_today end, m.user_id, m.emp_id, v_name, v_cid, v_name)
   on conflict (client_id) do nothing returning * into x;
  if x.id is null then   -- 同じ client_id がいま入った（押し直しが重なった）
   select * into x from public.mr_hc_actions where client_id = v_cid;
   if x.author <> m.user_id then raise exception 'conflict'; end if;
   return public.mr_hc_action_json(x) || jsonb_build_object('existing', true);
  end if;
  perform public.mr_hc_event(m.user_id::text, 'action_add', jsonb_build_object('id', x.id, 'store_id', x.store_id, 'kind', x.kind, 'status', x.status, 'by', v_name));
  return public.mr_hc_action_json(x);
 end if;
 if v_op not in ('start','done','drop','reopen','result') then raise exception 'bad_value'; end if;
 begin v_id := (p->>'id')::uuid; exception when others then raise exception 'bad_value'; end;
 v_ver := public.mr_hc_ver(p->'expect_version');
 if v_id is null or v_ver is null then raise exception 'bad_value'; end if;
 select * into x from public.mr_hc_actions where id = v_id for update;
 if not found then raise exception 'not_found'; end if;
 if x.version <> v_ver then raise exception 'conflict'; end if;
 if v_op = 'start' then
  if x.status <> 'todo' then raise exception 'bad_state'; end if;
  update public.mr_hc_actions set status = 'doing', started_on = v_today where id = x.id;
 elsif v_op = 'done' then
  if x.status not in ('todo','doing') then raise exception 'bad_state'; end if;
  update public.mr_hc_actions set status = 'done', done_on = v_today, started_on = coalesce(started_on, v_today) where id = x.id;
 elsif v_op = 'drop' then
  if x.status not in ('todo','doing') then raise exception 'bad_state'; end if;
  update public.mr_hc_actions set status = 'dropped', dropped_on = v_today where id = x.id;
 elsif v_op = 'reopen' then
  if x.status <> 'done' then raise exception 'bad_state'; end if;
  update public.mr_hc_actions set status = 'doing', done_on = null, result = null, result_note = '' where id = x.id;
 else
  if x.status <> 'done' then raise exception 'bad_state'; end if;
  if coalesce(p->>'result', '') not in ('better','same') then raise exception 'bad_value'; end if;
  if jsonb_typeof(coalesce(p->'result_note', '""'::jsonb)) <> 'string' then raise exception 'bad_value'; end if;
  v_rn := coalesce(p->>'result_note', ''); if length(v_rn) > 200 then raise exception 'bad_value'; end if;
  if x.result is not distinct from p->>'result' and x.result_note = v_rn then return public.mr_hc_action_json(x) || jsonb_build_object('unchanged', true); end if;
  update public.mr_hc_actions set result = p->>'result', result_note = v_rn where id = x.id;
 end if;
 update public.mr_hc_actions set version = version + 1, updated_at = now(), updated_by = v_name where id = x.id returning * into x;
 perform public.mr_hc_event(m.user_id::text, 'action_' || v_op, jsonb_build_object('id', x.id, 'store_id', x.store_id, 'status', x.status, 'result', x.result, 'by', v_name));
 return public.mr_hc_action_json(x);
end $$;

-- ---------------------------------------------------------------- 3) v1273 の 3 つに、やることの行を足す（ほかは v1273 のまま）
create or replace function public.mr_hc_stamp() returns text
language sql stable security invoker set search_path=public,pg_temp as $$
 select md5(coalesce((select string_agg(z.id::text || ':' || z.version::text, ',' order by z.id) from public.mr_hc_patrols z), '')
  || '|' || coalesce((select string_agg(s.key || ':' || s.version::text, ',' order by s.key) from public.mr_hc_settings s where s.key in ('score','split')), '')
  -- v1275：やること（提出版に写すので、読んだあとに変わっていたら出させない＝stale_data）
  || '|' || coalesce((select string_agg(a.id::text || ':' || a.version::text, ',' order by a.id) from public.mr_hc_actions a), ''));
$$;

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
    'reply', m.role in ('am','gm','ceo'), 'view', true, 'action', m.role = 'chef'),
  'today', v_today,
  'ym', v_ym,
  'stores', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name) order by s.id), '[]'::jsonb)
             from public.stores s where coalesce(s.active, true) and s.id::text ~ '^[A-Za-z0-9_-]{1,24}$'),
  'patrols', v_pat,
  -- v1275：やること（今のもの。まだ・やっている・200 日以内にできた・31 日以内にやめた）。見るのは CEO・GM・AM・chef の全店（巡回の記録と同じ）
  'actions', (select coalesce(jsonb_agg(public.mr_hc_action_json(a) order by a.store_id, a.day desc, a.created_at desc), '[]'::jsonb)
              from public.mr_hc_actions a
              where a.status in ('todo','doing') or (a.status = 'done' and a.done_on >= v_today - 200) or (a.status = 'dropped' and a.dropped_on >= v_today - 31)),
  'more', v_more,
  'stamp', md5(public.mr_hc_stamp() || '|' || v_ym),
  'chefs', (select coalesce(jsonb_agg(jsonb_build_object('user', y.user_id, 'name', public.mr_actor_name(y)) order by y.user_id), '[]'::jsonb)
            from public.mr_members y where y.enabled and public.mr_member_role(y) = 'chef'),
  'settings', jsonb_build_object('score', public.mr_hc_setting_json('score'), 'split', public.mr_hc_setting_json('split')));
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
 s := s - 'records' - 'latest' - 'rule' - 'server_at' - 'certs' - 'actions'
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
     -- v1275：やること（いま開いているもの・その月に足した／できた／やめたもの）。あとで変えても提出版は変わらない
     'actions', (select coalesce(jsonb_agg(public.mr_hc_action_json(a) order by a.store_id, a.day, a.created_at), '[]'::jsonb)
                 from public.mr_hc_actions a
                 where a.status in ('todo','doing') or to_char(a.day, 'YYYY-MM') = v_ym
                    or to_char(a.done_on, 'YYYY-MM') = v_ym or to_char(a.dropped_on, 'YYYY-MM') = v_ym),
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

-- ---------------------------------------------------------------- 4) 権限（service_role だけ）
do $$ declare f text; begin
 foreach f in array array['mr_hc_action_json(public.mr_hc_actions)','mr_hc_action(jsonb)','mr_hc_stamp()','mr_hc_data(jsonb)','mr_hc_review_submit(jsonb)'] loop
  execute format('revoke all on function public.%s from public, anon, authenticated', f);
  execute format('grant execute on function public.%s to service_role', f);
 end loop;
end $$;
