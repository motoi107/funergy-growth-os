-- v1235（UI案105 ⑦・D4）：中間レビューの返信を保存したら、相手にアプリ内の知らせを作る。
-- Moto さん 11/27「D4 はい」（サーバーで作る）・11/28「７ これで進めて」。docs/UI105_JA.md の 12。
-- ・どこで：mr_replies に行が入ったとき（mr_post が入れる）。同じ処理（トランザクション）の中で app_state の notifications に足す。
--   返信が保存できたときだけ知らせができる。知らせを作れなくても返信は止めない（警告だけ）。
--   関数（mid-review）は変えない（デプロイする 1 ファイルには PIN の確かめが入っていて、このリポジトリには無いため。SQL だけで入る）。
-- ・だれに：管理側の返信（chef・am・gm・ceo）→ その月の入力担当（月の指定が無ければ店の基本の入力担当）。
--   入力担当の補足 → そのスレッド（同じ項目・同じ提出版）に返信した管理側の人。
--   実行完了 → 管理側が書いたら入力担当、入力担当が書いたらそのスレッドの管理側の返信者。
--   書いた本人には作らない（名前で除く）。本番の店だけ（デモの店は作らない）。
-- ・形：{ id:'mrr_<返信の id>_<相手の名前の md5 の頭 8 字>', type:'mr_reply', title:'<役割>が返信しました：<項目>'（AM・GM などは「AM が」）, text:'<店> ・ <年>年<月>月',
--   toUser:'<相手の名前>', page:'mid_review', by:'<書いた人>', mr:{ env, store_id, ym, target, reply_id, sub_no, kind, role }, at, readBy:[], ackBy:[] }。
--   本文は入れない。同じ id は足さない（送り直しでも 1 件）。新しい順に 500 件（アプリと secure-state の nt と同じ）。
-- ・見えるのは secure-state の nt（toUser がその人の名前のときだけ。同じ名前の人がいるときは出さない＝今までの決まり）。既読・確認の印も今までどおり。
-- 2 回流しても同じ。先に中間レビューの SQL（20261102090000 まで）が要る。

do $$ begin
  if to_regclass('public.mr_replies') is null or to_regprocedure('public.mr_inputs(jsonb,text)') is null or to_regprocedure('public.mr_emp_name(text)') is null then
    raise exception '先に 20261102090000（中間レビュー v1122）を流してください';
  end if;
  if to_regclass('public.app_state') is null then
    raise exception 'app_state がありません（このデータベースではありません）';
  end if;
end $$;

-- 項目の名前（アプリの mrTargetL と同じ言い方。重点・相談は番号や名前を出さない）
create or replace function public.mr_notify_label(p_target text) returns text
language sql immutable set search_path = public, pg_temp as $$
 select case
  when p_target = 'review' then '全体'
  when p_target ~ '^(prev|cur):' then (case when p_target ~ '^prev:' then '前月の' else '' end)
    || coalesce(jsonb_build_object('sales', '売上', 'guests', '客数', 'ppa', '客単価', 'repeat', 'リピート', 'labor', '人件費率', 'fc', '原価率') ->> split_part(p_target, ':', 2), split_part(p_target, ':', 2))
  when p_target ~ '^focus:' then '重点項目'
  when p_target ~ '^issue:' then '相談'
  else coalesce(p_target, '') end;
$$;

create or replace function public.mr_notify_reply() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.mr_reviews; st public.mr_stores; v_mgr text[] := array['chef', 'am', 'gm', 'ceo']; v_ids text[]; v_to text[]; v_items jsonb := '[]'::jsonb;
 v_role text; v_verb text; v_title text; v_text text; v_at text; v_list jsonb; v_have text[]; nm text; v_found boolean := false;
begin
 if new.kind is null or new.kind not in ('reply', 'note', 'done') or new.state is distinct from 'sent' then return new; end if;   -- 送った返信だけ（古い版の下書きは除く）
 begin
  select * into r from public.mr_reviews x where x.id = new.review_id;
  if r.id is null or r.env is distinct from 'live' then return new; end if;
  select * into st from public.mr_stores x where x.env = r.env and x.store_id = r.store_id;
  v_ids := public.mr_inputs(r.input_emps, r.input_emp);
  if coalesce(cardinality(v_ids), 0) = 0 then v_ids := public.mr_inputs(st.input_emps, st.input_emp); end if;
  if new.kind = 'reply' or (new.kind = 'done' and new.author_role = any(v_mgr)) then
   select coalesce(array_agg(distinct q.n), array[]::text[]) into v_to
     from (select public.mr_emp_name(e) n from unnest(coalesce(v_ids, array[]::text[])) e) q where coalesce(q.n, '') <> '';
  else
   select coalesce(array_agg(distinct x.author_name), array[]::text[]) into v_to from public.mr_replies x
    where x.review_id = new.review_id and x.id <> new.id and x.kind = 'reply' and x.target = new.target and x.sub_no = new.sub_no
      and x.author_role = any(v_mgr) and coalesce(x.author_name, '') <> '';
  end if;
  select coalesce(array_agg(q.t), array[]::text[]) into v_to from unnest(v_to) q(t) where q.t is distinct from new.author_name;
  if cardinality(v_to) = 0 then return new; end if;
  v_role := case new.author_role when 'ceo' then 'CEO' when 'gm' then 'GM' when 'am' then 'AM' when 'chef' then 'Chef' else '入力担当' end;
  v_verb := case new.kind when 'reply' then 'が返信しました' when 'note' then 'が補足しました' else 'が実行完了を書きました' end;
  v_title := left(v_role || case when v_role ~ '^[A-Za-z]' then ' ' else '' end || v_verb || '：' || public.mr_notify_label(new.target), 300);   -- 「AM が」「入力担当が」
  v_text := left(coalesce(nullif(st.name, ''), r.store_id) || ' ・ ' || split_part(r.ym, '-', 1) || '年' || ltrim(split_part(r.ym, '-', 2), '0') || '月', 2000);
  v_at := to_char(coalesce(new.created_at, now()) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  foreach nm in array v_to loop
   v_items := v_items || jsonb_build_object('id', 'mrr_' || new.id::text || '_' || left(md5(nm), 8), 'type', 'mr_reply', 'title', v_title, 'text', v_text,
     'toUser', left(nm, 120), 'page', 'mid_review', 'by', left(coalesce(new.author_name, ''), 120),
     'mr', jsonb_build_object('env', r.env, 'store_id', r.store_id, 'ym', r.ym, 'target', new.target, 'reply_id', new.id::text, 'sub_no', new.sub_no,
       'kind', new.kind, 'role', new.author_role),
     'at', v_at, 'readBy', '[]'::jsonb, 'ackBy', '[]'::jsonb);
  end loop;
  -- notifications の行をこの処理のあいだ押さえて足す（secure-state・アプリの書き込みは更新時刻が変わるので、読み直して重ね直す）
  select x.value, true into v_list, v_found from public.app_state x where x.key = 'notifications' for update;
  v_found := coalesce(v_found, false);
  if jsonb_typeof(v_list) = 'string' then v_list := (v_list #>> '{}')::jsonb; end if;   -- 前の版が JSON の文字で書いた行
  if v_list is null or jsonb_typeof(v_list) <> 'array' then v_list := '[]'::jsonb; end if;
  select coalesce(array_agg(e ->> 'id'), array[]::text[]) into v_have from jsonb_array_elements(v_list) e where jsonb_typeof(e) = 'object';
  select v_list || coalesce(jsonb_agg(i), '[]'::jsonb) into v_list from jsonb_array_elements(v_items) i where not ((i ->> 'id') = any(v_have));
  if jsonb_array_length(v_list) > 500 then
   select jsonb_agg(q.e order by q.o) into v_list from (select a.e, a.o from jsonb_array_elements(v_list) with ordinality a(e, o) order by a.o desc limit 500) q;
  end if;
  if v_found then
   update public.app_state set value = v_list, updated_at = greatest(clock_timestamp(), coalesce(updated_at, clock_timestamp()) + interval '1 millisecond')
    where key = 'notifications';
  else
   insert into public.app_state(key, value, updated_at) values ('notifications', v_list, clock_timestamp()) on conflict (key) do nothing;
  end if;
 exception when others then
  raise warning 'mr_notify_reply: %', sqlerrm;   -- 返信は止めない（知らせだけ作らない）
 end;
 return new;
end $$;

revoke all on function public.mr_notify_reply() from public;
revoke all on function public.mr_notify_label(text) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then execute 'revoke all on function public.mr_notify_reply() from anon; revoke all on function public.mr_notify_label(text) from anon'; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then execute 'revoke all on function public.mr_notify_reply() from authenticated; revoke all on function public.mr_notify_label(text) from authenticated'; end if;
end $$;

drop trigger if exists mr_replies_notify on public.mr_replies;
create trigger mr_replies_notify after insert on public.mr_replies for each row execute function public.mr_notify_reply();
