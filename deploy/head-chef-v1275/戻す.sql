-- v1275 やること：取り消し（20270109090000_mr_head_chef_actions.sql で足したものだけ）。
-- ・やること（mr_hc_actions）が 1 件でもあるときは、何も消さずに止まります（消す前に Moto さんに確認する）。
-- ・mr_hc_stamp・mr_hc_data・mr_hc_review_submit を v1273（20270108090000）の本体に戻し、mr_hc_action・mr_hc_action_json・mr_hc_actions を消します。
-- ・巡回の記録・Head Chef レビュー・提出版・返信・設定には触れません（提出版に写した actions はそのまま残る。v1273 の画面は読まないだけ）。
-- ・アプリを前の版に戻すだけなら、この SQL は要りません（前の版のアプリは actions を読まないだけ）。
-- ・v1273 も消す（db/mr-head-chef-rollback.sql）ときは、先にこの SQL を流してください。
-- 確かめと戻すを 1 つのブロックにしているので、どの実行方法でも「止まったのに消えた」にはなりません。2 回流しても同じ。
do $rb$ begin
 if to_regclass('public.mr_hc_actions') is not null then   -- 表があるときだけ中を読む（無い表を同じ式で読むと止まる）
  if exists (select 1 from public.mr_hc_actions) then raise exception 'やることがあるので止めました（mr_hc_actions）。消す前に Moto さんに確認してください。'; end if;
 end if;
 if to_regprocedure('public.mr_hc_data(jsonb)') is null then raise exception 'v1273（mr_hc_data）がありません。このデータベースではありません'; end if;

 -- v1273 の本体に戻す（create or replace なので権限はそのまま：service_role だけ）
create or replace function public.mr_hc_stamp() returns text
language sql stable security invoker set search_path=public,pg_temp as $$
 select md5(coalesce((select string_agg(z.id::text || ':' || z.version::text, ',' order by z.id) from public.mr_hc_patrols z), '')
  || '|' || coalesce((select string_agg(s.key || ':' || s.version::text, ',' order by s.key) from public.mr_hc_settings s where s.key in ('score','split')), ''));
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

 drop function if exists public.mr_hc_action(jsonb);
 if to_regclass('public.mr_hc_actions') is not null then drop function if exists public.mr_hc_action_json(public.mr_hc_actions); end if;
 drop table if exists public.mr_hc_actions;
end $rb$;
