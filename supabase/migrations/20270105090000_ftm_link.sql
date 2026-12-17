-- UI案118 FTM連携管理（v1270）。仕様：docs/FTM_LINK_UI118_JA.md の 7。FTM 側への頼み：docs/FTM_LINK_CODEX_SPEC_JA.md
--   ① 本人が FTM で登録を終える → ② Funergy＋ が見つける → ③ 従業員マスターに 1 件だけ登録 → ④ 社員 ID を FTM に返し、
--   FTM が「同じ ID を保存した」と答えたときだけ「連携完了」。
-- 受け渡しは Funergy＋ から 5 分ごとに 1 回聞く形（FTM から呼ばない）：POST <FTM>/api/plus/link/sync
--   鍵は新しく作らない。社員マスターの同期（ftm_private.push_employee_roles）と同じ Vault の ftm_master_sync_v1（FTM は FTM_MASTER_KEY_HASH で照合）。
--   送る：返す社員 ID（returns）。受け取る：FTM の名簿（accounts）・返した ID を保存したかの結果（results）・4 種の提出の一覧（requests）。
--   FTM がまだ対応していない（404 など）あいだは何も書かず「確認不能」（全員を未連携とは数えない・知らせない）。
-- 新しく作る社員は crew・在籍・招待の店だけ。等級・給与・管理権限・入社日は入れない（本人の入力からは決めない）。
--   名前だけでは結ばない。同じ名前の在籍・休職・退職の人がいれば「要確認」（GM・CEO が社員を選ぶか新規を確定）。
-- GM への知らせ：Funergy＋ の通知（app_state の notifications・宛先 gm）。本文は件数と店だけ（名前・金額・証憑・休暇の理由は入れない）。
--   同じ未解決は 1 回だけ。解消したら閉じ、また起きたら新しく。休職・退職の人、ふつうの承認待ちは知らせない。
-- 表・内部の関数はサーバーだけ。画面は public.ftm_link_* （メールで認証した CEO・GM・経理・事務Crew。解決と設定は CEO・GM）。

create schema if not exists ftm_link;
revoke all on schema ftm_link from public, anon, authenticated;
grant usage on schema ftm_link to service_role;

create table if not exists ftm_link.settings (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default true,                 -- 5 分ごとに FTM へ聞く
  auto_create boolean not null default true,             -- 新入社員を自動で従業員マスターに入れる（false なら要確認で止める）
  notify boolean not null default true,                  -- GM への知らせ
  invite_days integer not null default 7 check (invite_days between 1 and 60),
  url text not null default 'https://ftm-crew.m-kubota1984.chatgpt.site/api/plus/link/sync' check (url ~ '^https://[a-z0-9.-]+/[A-Za-z0-9/_.-]*$'),
  first_notice_at timestamptz,
  updated_at timestamptz not null default now(),
  updated_by text
);
insert into ftm_link.settings (singleton) values (true) on conflict (singleton) do nothing;

-- FTM の 1 アカウント（招待だけでまだ登録していない人は key が 'invite:<招待 ID>'）
create table if not exists ftm_link.accounts (
  ftm_user text primary key check (ftm_user ~ '^[A-Za-z0-9_:.-]{1,90}$'),
  invite_id text check (invite_id is null or invite_id ~ '^[A-Za-z0-9_:.-]{1,64}$'),
  state text not null check (state in ('invited', 'registered', 'returned', 'linked', 'review', 'unlinked', 'revoked', 'ignored')),
  name text check (name is null or char_length(name) <= 120),
  store text check (store is null or store ~ '^[A-Za-z0-9_-]{1,20}$'),
  inviter text check (inviter is null or char_length(inviter) <= 120),
  invite_emp text,
  invited_at timestamptz, invite_expires timestamptz, registered_at timestamptz, detected_at timestamptz,
  master_at timestamptz, returned_at timestamptz, linked_at timestamptz, unlinked_at timestamptz,
  emp_id text check (emp_id is null or emp_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  created_emp boolean not null default false,
  review text, error text,
  attempts integer not null default 0,
  next_try timestamptz,
  ftm_state text, ftm_emp text, last_seen timestamptz,
  updated_at timestamptz not null default now()
);
create unique index if not exists ftm_link_accounts_invite on ftm_link.accounts (invite_id) where invite_id is not null;
create index if not exists ftm_link_accounts_emp on ftm_link.accounts (emp_id);

-- 何をしたかの記録（いつ・だれ・何）。画面の「最終照合」と人ごとの段階の時刻はここと accounts から
create table if not exists ftm_link.log (
  id bigserial primary key,
  at timestamptz not null default now(),
  ftm_user text, emp_id text,
  what text not null,
  actor text,
  detail jsonb not null default '{}'::jsonb
);
create index if not exists ftm_link_log_user on ftm_link.log (ftm_user, at desc);

-- FTM へ送った要求（pg_net の番号）。答えは次の回に読む
create table if not exists ftm_link.http (
  id bigint primary key,
  sent_at timestamptz not null default now(),
  returns jsonb not null default '[]'::jsonb,
  state text not null default 'sent' check (state in ('sent', 'ok', 'failed')),
  status integer, error text, done_at timestamptz
);
create table if not exists ftm_link.runs (
  id bigserial primary key,
  at timestamptz not null default now(),
  ok boolean not null, complete boolean not null default false,
  accounts integer, requests integer, error text
);
create table if not exists ftm_link.reqs (
  ftm_id text primary key check (ftm_id ~ '^[A-Za-z0-9_:.-]{1,100}$'),
  kind text not null check (kind in ('reimburse', 'gas', 'receipt', 'leave')),
  ftm_user text, emp_id text, store text,
  submitted_at timestamptz, ftm_state text, updated_at timestamptz,
  evidence text[] not null default '{}', plus_ref text,
  last_seen timestamptz not null
);
create table if not exists ftm_link.alerts (
  key text primary key,
  kind text not null, store text, subject text,
  first_at timestamptz not null, notified_at timestamptz, resolved_at timestamptz,
  last_seen timestamptz not null
);

alter table ftm_link.settings enable row level security;
alter table ftm_link.accounts enable row level security;
alter table ftm_link.log enable row level security;
alter table ftm_link.http enable row level security;
alter table ftm_link.runs enable row level security;
alter table ftm_link.reqs enable row level security;
alter table ftm_link.alerts enable row level security;
revoke all on all tables in schema ftm_link from public, anon, authenticated;
grant select, insert, update, delete on all tables in schema ftm_link to service_role;
grant usage, select on all sequences in schema ftm_link to service_role;

create or replace function ftm_link.norm(t text) returns text
language sql immutable set search_path = pg_catalog, pg_temp
as $$ select nullif(lower(regexp_replace(btrim(coalesce(t, '')), '\s+', ' ', 'g')), '') $$;

create or replace function ftm_link.ts(v text) returns timestamptz
language plpgsql immutable set search_path = pg_catalog, pg_temp
as $$ begin
  if v is null or v = '' then return null; end if;
  if v !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:?\d{2})$' then raise exception 'ftm_link_bad_time' using errcode = '22023'; end if;
  return v::timestamptz;
end $$;

create or replace function ftm_link.id_ok(v text, n integer default 64) returns boolean
language sql immutable set search_path = pg_catalog, pg_temp
as $$ select v is not null and char_length(v) between 1 and n and v ~ '^[A-Za-z0-9_:.-]+$' $$;

create or replace function ftm_link.emp_status(e public.employees) returns text
language sql stable set search_path = pg_catalog, pg_temp
as $$ select coalesce(nullif(e.data->>'status', ''), e.status) $$;

-- ③ 登録を終えた人に社員 ID を決める（招待の社員 ID → 前に結んだ社員 → 新入社員）。p：FTM の名簿の 1 人。
-- 答え：{ status:'id_issued', empId, created } ／ { status:'review', reason }
create or replace function ftm_link.issue(p_key text, p jsonb, p_force_new boolean default false, p_by text default null) returns jsonb
language plpgsql security invoker set search_path = pg_catalog, pg_temp
as $$
declare a ftm_link.accounts%rowtype; s ftm_link.settings%rowtype; nm text := btrim(coalesce(p->>'name', '')); st text := p->>'storeId';
  ie text := nullif(p->>'inviteEmpId', ''); emp text; created boolean := false; why text; est text; nact integer; nret integer; nid text; k integer := 0; t timestamptz := now(); n integer;
begin
  select * into s from ftm_link.settings where singleton;
  select * into a from ftm_link.accounts where ftm_user = p_key for update;
  if a.emp_id is not null and a.state in ('returned', 'linked') then
    return jsonb_build_object('status', 'id_issued', 'empId', a.emp_id, 'created', false);   -- 同じ人の 2 回目：同じ ID
  end if;
  if ie is not null then
    -- 招待に社員 ID（今いる社員・復職）：その人に結ぶ。在籍の状態・等級・給与・権限は変えない
    select ftm_link.emp_status(e) into est from public.employees e where e.id::text = ie;
    if not found then why := 'invite_emp_missing';
    elsif est = '退職' then why := 'invite_emp_resigned';
    elsif exists (select 1 from ftm_link.accounts x where x.emp_id = ie and x.ftm_user <> p_key and x.state in ('returned', 'linked')) then why := 'emp_linked_other';
    else emp := ie; end if;
  elsif nm = '' or st is null then why := 'missing_required';
  elsif not exists (select 1 from public.stores x where x.id = st) then why := 'unknown_store';
  else
    select count(*) filter (where ftm_link.emp_status(e) is distinct from '退職'), count(*) filter (where ftm_link.emp_status(e) = '退職')
      into nact, nret from public.employees e where ftm_link.norm(coalesce(e.data->>'name', e.name)) = ftm_link.norm(nm);
    if not p_force_new and nact > 0 then why := 'same_name_active';
    elsif not p_force_new and nret > 0 then why := 'same_name_resigned';
    elsif not p_force_new and not s.auto_create then why := 'auto_off';
    else
      loop
        nid := 'e' || ((floor(extract(epoch from clock_timestamp()) * 1000))::bigint + k)::text;
        exit when not exists (select 1 from public.employees e where e.id::text = nid);
        k := k + 1;
      end loop;
      insert into public.employees (id, name, role, perms, title, store, support, status, data)
        values (nid, nm, 'crew', 'crew', '', st, '[]'::jsonb, '在籍',
                jsonb_build_object('id', nid, 'name', nm, 'role', 'crew', 'store', st, 'support', '[]'::jsonb, 'emp', '', 'step', 1,
                                   'status', '在籍', 'perms', 'crew', 'title', '', 'isSL', false, 'email', '', 'via', 'ftm'));
      get diagnostics n = row_count;
      if n = 1 then emp := nid; created := true; else why := 'master_refused'; end if;
    end if;
  end if;
  update ftm_link.accounts set
    state = case when why is not null then 'review' else 'returned' end,
    review = why, error = null, detected_at = coalesce(detected_at, t),
    emp_id = coalesce(emp, emp_id), created_emp = created_emp or created,
    master_at = case when emp is not null then coalesce(master_at, t) else master_at end,
    returned_at = case when emp is not null then t else returned_at end,
    attempts = 0, next_try = null, updated_at = t
  where ftm_user = p_key;
  insert into ftm_link.log (ftm_user, emp_id, what, actor, detail)
    values (p_key, emp, case when why is not null then 'review' when created then 'master_created' else 'master_matched' end, coalesce(p_by, 'システム'),
            jsonb_build_object('reason', why, 'store', st));
  return case when why is not null then jsonb_build_object('status', 'review', 'reason', why)
              else jsonb_build_object('status', 'id_issued', 'empId', emp, 'created', created) end;
end $$;

-- FTM の答えを取り込む（名簿・結果・提出の一覧）。形が合わなければ何も書かずに止める（呼ぶ側が失敗として記録）
create or replace function ftm_link.apply_sync(p jsonb, p_returns jsonb default '[]'::jsonb) returns jsonb
language plpgsql security invoker set search_path = pg_catalog, pg_temp
as $$
declare it jsonb; fu text; key text; fs text; fe text; iv text; a ftm_link.accounts%rowtype; had boolean; t timestamptz := now(); snap timestamptz; comp boolean;
  na integer := 0; nq integer := 0; issued integer := 0; r jsonb;
begin
  if jsonb_typeof(p) is distinct from 'object' or (p->>'v') is distinct from '1' or jsonb_typeof(p->'accounts') is distinct from 'array'
     or jsonb_array_length(p->'accounts') > 5000 or jsonb_typeof(p->'complete') is distinct from 'boolean'
     or (p ? 'requests' and jsonb_typeof(p->'requests') is distinct from 'array') or (p ? 'results' and jsonb_typeof(p->'results') is distinct from 'array')
     or jsonb_array_length(coalesce(p->'requests', '[]')) > 20000 or jsonb_array_length(coalesce(p->'results', '[]')) > 500 then
    raise exception 'ftm_link_bad_sync' using errcode = '22023';
  end if;
  snap := coalesce(ftm_link.ts(p->>'snapshotAt'), t); comp := (p->>'complete')::boolean;
  -- 形を先に全部確かめる（途中まで書かない）
  for it in select value from jsonb_array_elements(p->'accounts') loop
    if jsonb_typeof(it) is distinct from 'object' then raise exception 'ftm_link_bad_sync' using errcode = '22023'; end if;
    fu := nullif(it->>'ftmUserId', ''); iv := nullif(it->>'inviteId', ''); fs := it->>'state'; fe := nullif(it->>'empId', '');
    if (fu is null and iv is null) or (fu is not null and not ftm_link.id_ok(fu, 80)) or (iv is not null and not ftm_link.id_ok(iv, 64))
       or fs is null or fs not in ('invited', 'registered', 'linked', 'revoked', 'disabled') or (fs <> 'invited' and fu is null)
       or (fe is not null and fe !~ '^[A-Za-z0-9_-]{1,64}$') or (fs = 'linked' and fe is null)
       or (nullif(it->>'inviteEmpId', '') is not null and (it->>'inviteEmpId') !~ '^[A-Za-z0-9_-]{1,64}$')
       or (nullif(it->>'storeId', '') is not null and (it->>'storeId') !~ '^[A-Za-z0-9_-]{1,20}$')
       or char_length(coalesce(it->>'name', '')) > 120 or char_length(coalesce(it->>'inviterName', '')) > 120 then
      raise exception 'ftm_link_bad_sync' using errcode = '22023';
    end if;
    perform ftm_link.ts(it->>'invitedAt'), ftm_link.ts(it->>'expiresAt'), ftm_link.ts(it->>'registeredAt'), ftm_link.ts(it->>'linkedAt');
  end loop;
  for it in select value from jsonb_array_elements(coalesce(p->'requests', '[]')) loop
    if jsonb_typeof(it) is distinct from 'object' or not ftm_link.id_ok(it->>'ftmId', 100) or (it->>'kind') is null or (it->>'kind') not in ('reimburse', 'gas', 'receipt', 'leave')
       or it ? 'amount' or it ? 'amountCents' or it ? 'reason' or it ? 'note' or (it ? 'evidenceIds' and jsonb_typeof(it->'evidenceIds') is distinct from 'array') then
      raise exception 'ftm_link_bad_sync' using errcode = '22023';
    end if;
    perform ftm_link.ts(it->>'submittedAt'), ftm_link.ts(it->>'updatedAt');
  end loop;

  -- 返した ID を FTM が保存したか（同じ ID のときだけ連携完了）
  for it in select value from jsonb_array_elements(coalesce(p->'results', '[]')) loop
    fu := it->>'ftmUserId'; fe := nullif(it->>'empId', '');
    if not ftm_link.id_ok(fu, 80) or jsonb_typeof(it->'saved') is distinct from 'boolean' then raise exception 'ftm_link_bad_sync' using errcode = '22023'; end if;
    select * into a from ftm_link.accounts where ftm_user = fu for update;
    continue when not found or a.state <> 'returned';
    if (it->>'saved')::boolean and fe is not distinct from a.emp_id then
      update ftm_link.accounts set state = 'linked', linked_at = coalesce(ftm_link.ts(it->>'linkedAt'), t), error = null, next_try = null, ftm_emp = fe, unlinked_at = null, updated_at = t where ftm_user = fu;
      insert into ftm_link.log (ftm_user, emp_id, what, detail) values (fu, fe, 'linked', '{}'::jsonb);
    elsif (it->>'saved')::boolean then
      update ftm_link.accounts set state = 'review', review = 'link_mismatch', ftm_emp = fe, updated_at = t where ftm_user = fu;
      insert into ftm_link.log (ftm_user, emp_id, what, detail) values (fu, a.emp_id, 'review', jsonb_build_object('reason', 'link_mismatch'));
    else
      update ftm_link.accounts set error = left(coalesce(it->>'error', 'not_saved'), 120), updated_at = t where ftm_user = fu;
    end if;
  end loop;

  -- 名簿
  for it in select value from jsonb_array_elements(p->'accounts') loop
    na := na + 1;
    fu := nullif(it->>'ftmUserId', ''); iv := nullif(it->>'inviteId', ''); fs := it->>'state'; fe := nullif(it->>'empId', '');
    key := coalesce(fu, 'invite:' || iv);
    select * into a from ftm_link.accounts where ftm_user = key for update;
    had := found;
    if not had and fu is not null and iv is not null then
      -- 招待だけで覚えていた人が登録した：同じ行に付け替える
      update ftm_link.accounts set ftm_user = fu where ftm_user = 'invite:' || iv returning * into a;
      had := found;
    end if;
    if not had then
      insert into ftm_link.accounts (ftm_user, invite_id, state, name, store, inviter, invite_emp, invited_at, invite_expires, registered_at, detected_at, ftm_state, ftm_emp, last_seen, updated_at)
      values (key, iv, case fs when 'invited' then 'invited' when 'revoked' then 'revoked' when 'disabled' then 'revoked' else 'registered' end,
              nullif(btrim(coalesce(it->>'name', '')), ''), nullif(it->>'storeId', ''), nullif(btrim(coalesce(it->>'inviterName', '')), ''), nullif(it->>'inviteEmpId', ''),
              ftm_link.ts(it->>'invitedAt'), ftm_link.ts(it->>'expiresAt'), ftm_link.ts(it->>'registeredAt'), case when fs in ('registered', 'linked') then t end, fs, fe, snap, t)
      returning * into a;
      if fs = 'linked' then
        -- この仕組みの前から FTM で結ばれていた人：その社員がいて、ほかの FTM ユーザーに結ばれていなければ取り込む
        if exists (select 1 from public.employees e where e.id::text = fe) and not exists (select 1 from ftm_link.accounts x where x.emp_id = fe and x.ftm_user <> key and x.state in ('returned', 'linked')) then
          update ftm_link.accounts set state = 'linked', emp_id = fe, linked_at = coalesce(ftm_link.ts(it->>'linkedAt'), linked_at) where ftm_user = key;
          insert into ftm_link.log (ftm_user, emp_id, what, detail) values (key, fe, 'adopted', '{}'::jsonb);
        else
          update ftm_link.accounts set state = 'review', review = case when exists (select 1 from public.employees e where e.id::text = fe) then 'emp_linked_other' else 'ftm_emp_unknown' end where ftm_user = key;
          insert into ftm_link.log (ftm_user, emp_id, what, detail) values (key, fe, 'review', jsonb_build_object('reason', 'ftm_link_unknown'));
        end if;
        continue;
      end if;
      if fs = 'registered' then
        insert into ftm_link.log (ftm_user, what, detail) values (key, 'detected', jsonb_build_object('store', it->>'storeId'));
        r := ftm_link.issue(key, it); issued := issued + 1;
      end if;
      continue;
    end if;
    -- 前から知っている人
    update ftm_link.accounts set ftm_state = fs, ftm_emp = fe, last_seen = snap,
      invite_id = coalesce(iv, invite_id), name = coalesce(nullif(btrim(coalesce(it->>'name', '')), ''), name), store = coalesce(nullif(it->>'storeId', ''), store),
      inviter = coalesce(nullif(btrim(coalesce(it->>'inviterName', '')), ''), inviter), invite_emp = coalesce(nullif(it->>'inviteEmpId', ''), invite_emp),
      invited_at = coalesce(invited_at, ftm_link.ts(it->>'invitedAt')), invite_expires = coalesce(ftm_link.ts(it->>'expiresAt'), invite_expires),
      registered_at = coalesce(registered_at, ftm_link.ts(it->>'registeredAt')), updated_at = t
    where ftm_user = key returning * into a;
    if a.state in ('invited', 'revoked') and fs = 'registered' then
      update ftm_link.accounts set state = 'registered', detected_at = coalesce(detected_at, t) where ftm_user = key;
      insert into ftm_link.log (ftm_user, what, detail) values (key, 'detected', jsonb_build_object('store', a.store));
      r := ftm_link.issue(key, it); issued := issued + 1;
    elsif a.state = 'registered' and fs = 'registered' then
      r := ftm_link.issue(key, it); issued := issued + 1;   -- 前の回で ID を決められなかった（途中で止まった）
    elsif a.state = 'invited' and fs in ('revoked', 'disabled') then
      update ftm_link.accounts set state = 'revoked' where ftm_user = key;
    elsif a.state in ('returned', 'unlinked', 'review') and fs = 'linked' and fe is not distinct from a.emp_id then
      update ftm_link.accounts set state = 'linked', review = null, error = null, next_try = null, unlinked_at = null,
        linked_at = coalesce(ftm_link.ts(it->>'linkedAt'), t) where ftm_user = key;
      insert into ftm_link.log (ftm_user, emp_id, what, detail) values (key, fe, 'linked', '{}'::jsonb);
    elsif a.state in ('returned', 'linked') and fs = 'linked' and fe is distinct from a.emp_id then
      update ftm_link.accounts set state = 'review', review = 'link_mismatch' where ftm_user = key;
      insert into ftm_link.log (ftm_user, emp_id, what, detail) values (key, a.emp_id, 'review', jsonb_build_object('reason', 'link_mismatch'));
    elsif a.state = 'linked' and fs <> 'linked' then
      update ftm_link.accounts set state = 'unlinked', unlinked_at = t where ftm_user = key;
      insert into ftm_link.log (ftm_user, emp_id, what, detail) values (key, a.emp_id, 'unlinked', jsonb_build_object('ftm_state', fs));
    end if;
  end loop;
  if comp then
    -- 完全な名簿に無くなった人：結ばれていた人は「連携解除」、招待・登録だけの人は取消し
    for a in select * from ftm_link.accounts where (last_seen is null or last_seen < snap) and state in ('invited', 'registered', 'linked') for update loop
      update ftm_link.accounts set state = case when a.state = 'linked' then 'unlinked' else 'revoked' end,
        unlinked_at = case when a.state = 'linked' then t else unlinked_at end, ftm_state = 'missing', updated_at = t where ftm_user = a.ftm_user;
      if a.state = 'linked' then insert into ftm_link.log (ftm_user, emp_id, what, detail) values (a.ftm_user, a.emp_id, 'unlinked', '{"ftm_state":"missing"}'::jsonb); end if;
    end loop;
  end if;

  -- 4 種の提出の一覧（金額・理由は受け取らない）
  for it in select value from jsonb_array_elements(coalesce(p->'requests', '[]')) loop
    nq := nq + 1;
    insert into ftm_link.reqs as x (ftm_id, kind, ftm_user, emp_id, store, submitted_at, ftm_state, updated_at, evidence, plus_ref, last_seen)
    values (it->>'ftmId', it->>'kind', left(nullif(it->>'ftmUserId', ''), 90), left(nullif(it->>'empId', ''), 64), left(nullif(it->>'storeId', ''), 20),
            ftm_link.ts(it->>'submittedAt'), left(it->>'state', 40), ftm_link.ts(it->>'updatedAt'),
            coalesce((select array_agg(left(e, 100)) from jsonb_array_elements_text(coalesce(it->'evidenceIds', '[]'::jsonb)) e), '{}'),
            left(nullif(it->>'plusRef', ''), 100), snap)
    on conflict (ftm_id) do update set kind = excluded.kind, ftm_user = excluded.ftm_user, emp_id = excluded.emp_id, store = excluded.store,
      submitted_at = excluded.submitted_at, ftm_state = excluded.ftm_state, updated_at = excluded.updated_at, evidence = excluded.evidence,
      plus_ref = excluded.plus_ref, last_seen = excluded.last_seen;
  end loop;
  if comp and p ? 'requests' then delete from ftm_link.reqs where last_seen < snap; end if;
  insert into ftm_link.runs (at, ok, complete, accounts, requests) values (t, true, comp, na, case when p ? 'requests' then nq end);
  return jsonb_build_object('ok', true, 'accounts', na, 'requests', nq, 'issued', issued);
end $$;

-- FTM に社員 ID を返す（送り直す）人：返したのに FTM の「保存した」がまだの人
create or replace function ftm_link.due_returns() returns jsonb
language sql stable security invoker set search_path = pg_catalog, pg_temp
as $$ select coalesce(jsonb_agg(jsonb_build_object('ftmUserId', x.ftm_user, 'inviteId', x.invite_id, 'empId', x.emp_id, 'created', x.created_emp) order by x.returned_at), '[]'::jsonb)
      from (select * from ftm_link.accounts where state = 'returned' and emp_id is not null and ftm_user !~ '^invite:' and (next_try is null or next_try <= now())
            order by returned_at nulls first limit 50) x $$;

-- 5 分ごと（と「今すぐ照合」）：前の要求の答えを読む → 次の要求を送る → GM への知らせ
create or replace function ftm_link.tick(p_force boolean default false) returns jsonb
language plpgsql security invoker set search_path = pg_catalog, pg_temp
as $$
declare s ftm_link.settings%rowtype; h ftm_link.http%rowtype; rsp record; res jsonb; body jsonb; ret jsonb; key text; rid bigint; sent boolean := false; read integer := 0; err text; nres jsonb;
begin
  perform pg_advisory_xact_lock(hashtext('ftm_link'));
  select * into s from ftm_link.settings where singleton;
  -- 1) 前の要求の答え
  for h in select * from ftm_link.http where state = 'sent' order by id loop
    select r.status_code, r.content, r.error_msg, r.timed_out into rsp from net._http_response r where r.id = h.id;
    if found then
      read := read + 1;
      if rsp.status_code = 200 then
        begin
          body := rsp.content::jsonb;
          res := ftm_link.apply_sync(body, h.returns);
          update ftm_link.http set state = 'ok', status = 200, done_at = now() where id = h.id;
        exception when others then
          err := left(sqlerrm, 120);
          update ftm_link.http set state = 'failed', status = 200, error = err, done_at = now() where id = h.id;
          insert into ftm_link.runs (ok, error) values (false, 'bad_answer: ' || err);
        end;
      else
        err := case when rsp.status_code in (404, 405) then 'ftm_not_ready' when rsp.status_code in (401, 403) then 'ftm_refused'
                    when rsp.status_code is null then left(coalesce(rsp.error_msg, 'no_answer'), 80) else 'http_' || rsp.status_code end;
        update ftm_link.http set state = 'failed', status = rsp.status_code, error = err, done_at = now() where id = h.id;
        insert into ftm_link.runs (ok, error) values (false, err);
      end if;
    elsif h.sent_at < now() - interval '10 minutes' then
      update ftm_link.http set state = 'failed', error = 'no_answer', done_at = now() where id = h.id;
      insert into ftm_link.runs (ok, error) values (false, 'no_answer');
    end if;
  end loop;
  delete from ftm_link.http where sent_at < now() - interval '3 days';
  delete from ftm_link.runs where at < now() - interval '30 days';
  -- 2) 次の要求
  if s.enabled and not exists (select 1 from ftm_link.http where state = 'sent')
     and (p_force or not exists (select 1 from ftm_link.http where sent_at > now() - interval '50 seconds')) then
    select decrypted_secret into key from vault.decrypted_secrets where name = 'ftm_master_sync_v1';
    if key is null then
      insert into ftm_link.runs (ok, error) values (false, 'no_key');
    else
      ret := ftm_link.due_returns();
      rid := net.http_post(url := s.url,
        headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || key),
        body := jsonb_build_object('v', 1, 'stamp', floor(extract(epoch from clock_timestamp()) * 1000)::bigint, 'returns', ret),
        timeout_milliseconds := 20000);
      insert into ftm_link.http (id, returns) values (rid, ret);
      update ftm_link.accounts set attempts = attempts + 1, next_try = now() + interval '4 minutes'
        where ftm_user in (select x->>'ftmUserId' from jsonb_array_elements(ret) x);
      sent := true;
    end if;
  end if;
  -- 3) GM への知らせ
  nres := ftm_link.notify();
  return jsonb_build_object('ok', true, 'read', read, 'sent', sent, 'notice', nres->'sent');
end $$;

-- 名簿を最後に取れた時刻（完全な名簿）。2 時間より古ければ「確認不能」
create or replace function ftm_link.roster_at() returns timestamptz
language sql stable security invoker set search_path = pg_catalog, pg_temp
as $$ select max(at) from ftm_link.runs where ok and complete $$;
create or replace function ftm_link.requests_at() returns timestamptz
language sql stable security invoker set search_path = pg_catalog, pg_temp
as $$ select max(at) from ftm_link.runs where ok and complete and requests is not null $$;

-- 1 人ずつの連携の状態（従業員マスターの全員と、マスターにいない FTM の人）。日時は ISO（画面がハワイ時間で出す）
create or replace function ftm_link.people() returns jsonb
language plpgsql stable security invoker set search_path = pg_catalog, pg_temp
as $$
declare ra timestamptz := ftm_link.roster_at(); fresh boolean; s ftm_link.settings%rowtype; out jsonb;
begin
  select * into s from ftm_link.settings where singleton;
  fresh := ra is not null and ra > now() - interval '2 hours';
  with emp as (
    select e.id::text id, coalesce(e.data->>'name', e.name) nm, coalesce(nullif(e.data->>'store', ''), e.store) st,
           coalesce(e.data->'support', e.support, '[]'::jsonb) sup, ftm_link.emp_status(e) est, e.created_at
    from public.employees e
    where not (e.id::text like 'tst\_%' or coalesce(e.data->>'isTest', '') = 'true')   -- 試しの行（画面も出さない）
  ), acc as (
    select distinct on (a.emp_id) a.* from ftm_link.accounts a where a.emp_id is not null and a.state not in ('revoked', 'ignored')
    order by a.emp_id, (a.state = 'linked') desc, a.updated_at desc
  ), rows as (
    select e.id emp_id, e.nm name, e.st store, e.sup support, e.est emp_status, a.ftm_user, a.review, a.error, a.invited_at, a.invite_expires,
           a.registered_at, a.detected_at, a.master_at, a.returned_at, a.linked_at, a.unlinked_at, a.inviter, a.attempts, a.last_seen, a.created_emp, e.created_at,
           case
             when a.state = 'linked' then 'linked'
             when a.state = 'review' then 'review'
             when a.state = 'returned' then 'link_wait'
             when a.state = 'registered' then 'undetected'
             when a.state = 'invited' then 'invited'
             when a.state = 'unlinked' then 'unlinked'
             when not fresh then 'unknown'
             else 'not_invited' end link
    from emp e left join acc a on a.emp_id = e.id
  )
  select jsonb_build_object(
    'rosterAt', ra, 'fresh', fresh, 'inviteDays', s.invite_days,
    'people', coalesce((select jsonb_agg(jsonb_build_object('empId', r.emp_id, 'key', r.ftm_user, 'name', r.name, 'store', r.store, 'support', r.support, 'empStatus', r.emp_status,
        'link', r.link, 'reason', r.review, 'error', r.error, 'inviter', r.inviter, 'invitedAt', r.invited_at, 'inviteExpires', r.invite_expires,
        'registeredAt', r.registered_at, 'detectedAt', r.detected_at, 'masterAt', r.master_at, 'returnedAt', r.returned_at, 'linkedAt', r.linked_at,
        'unlinkedAt', r.unlinked_at, 'attempts', r.attempts, 'lastSeen', r.last_seen, 'createdEmp', r.created_emp, 'createdAt', r.created_at,
        'overdue', (r.link = 'invited' and coalesce(r.invite_expires, r.invited_at + make_interval(days => s.invite_days)) < now())) order by r.store, r.name) from rows r), '[]'::jsonb),
    -- マスターの社員に結ばれていない FTM の人（招待中・登録済みで ID 待ち・要確認・取消し・対象外）
    'ftmOnly', coalesce((select jsonb_agg(jsonb_build_object('key', a.ftm_user, 'name', a.name, 'store', a.store, 'inviter', a.inviter, 'state', a.state,
        'reason', a.review, 'inviteEmp', a.invite_emp, 'invitedAt', a.invited_at, 'inviteExpires', a.invite_expires, 'registeredAt', a.registered_at,
        'detectedAt', a.detected_at, 'ftmEmp', a.ftm_emp, 'lastSeen', a.last_seen,
        'overdue', (a.state = 'invited' and coalesce(a.invite_expires, a.invited_at + make_interval(days => s.invite_days)) < now())) order by a.store, a.name)
      from ftm_link.accounts a where a.emp_id is null or not exists (select 1 from public.employees e where e.id::text = a.emp_id)), '[]'::jsonb)
  ) into out;
  return out;
end $$;

-- 4 種の申請：FTM の一覧と Funergy＋ の記録を ID で合わせる（金額・証憑の中身・休暇の理由は出さない）
--   経理出力しただけでは支払済みにしない（paid は paid_at があるときだけ）。同じ証憑が立替とレシートの両方にあれば dup で知らせる
create or replace function ftm_link.requests() returns jsonb
language plpgsql stable security invoker set search_path = pg_catalog, pg_temp
as $$
declare qa timestamptz := ftm_link.requests_at(); fresh boolean; out jsonb;
begin
  fresh := qa is not null and qa > now() - interval '2 hours';
  with plus as (
    select 'wr:' || w.id::text pid, case w.kind when 'mileage' then 'gas' when 'reimburse' then 'reimburse' else 'leave' end kind,
           f.ftm_id, w.requester_emp emp_id, w.store_id store, w.submitted_at, w.updated_at, w.status,
           jsonb_build_object('approved', w.approved_at is not null, 'checked', w.checked_at is not null, 'paid', w.paid_at is not null,
                              'returned', w.status = 'rejected', 'withdrawn', w.status = 'withdrawn') steps,
           case when f.ftm_id is null then null else f.state end sys
    from public.wr_requests w left join public.wr_ftm f on f.wr_id = w.id
    where w.kind in ('mileage', 'reimburse', 'leave') and w.submitted_at > now() - interval '120 days'
    union all
    select 'rc:' || r.evidence_id, 'receipt', r.evidence_id, r.emp_id, r.store_id, r.created_at, r.updated_at, r.state,
           jsonb_build_object('drive', r.drive_id is not null, 'imported', r.file_id is not null, 'error', r.last_error is not null),
           r.state
    from public.invoice_ftm_receipts r where r.created_at > now() - interval '120 days'
    union all
    select 'bn:' || b.ticket, case when b.kind = 'gas' then 'gas' else 'leave' end, b.ticket, b.employee, null::text,
           to_timestamp(b.changed_ms / 1000.0), to_timestamp(b.changed_ms / 1000.0), b.state,
           jsonb_build_object('approved', b.state in ('approved', 'forwarded'), 'reflected', exists (select 1 from ftm_benefits_private.receipts x where x.request_id = b.ticket)),
           b.state
    from ftm_benefits_private.inbox b
    where not exists (select 1 from public.wr_ftm f where f.ftm_id = b.ticket)   -- 申請に回したガソリン代は申請の行だけ（同じものを 2 回出さない）
  ), joined as (
    select coalesce(p.kind, q.kind) kind, coalesce(p.ftm_id, q.ftm_id) ftm_id, p.pid, coalesce(p.emp_id, q.emp_id) emp_id, q.ftm_user,
           coalesce(p.store, q.store) store, coalesce(q.submitted_at, p.submitted_at) submitted_at, greatest(p.updated_at, q.updated_at) updated_at,
           p.status, p.steps, q.ftm_state, p.sys psys,
           coalesce(q.evidence, '{}'::text[]) || case when coalesce(p.kind, q.kind) = 'receipt' and coalesce(p.ftm_id, q.ftm_id) is not null
             then array[coalesce(p.ftm_id, q.ftm_id)] else '{}'::text[] end evidence,
           case
             when p.pid is null and q.ftm_id is not null then case when q.submitted_at < now() - interval '15 minutes' then 'missing' else 'sending' end
             when p.sys in ('error', 'held', 'refused', 'failed') then 'error'
             when q.ftm_id is not null then 'synced'
             when p.ftm_id is not null then 'received'
             else 'plus' end sys
    from plus p full join ftm_link.reqs q on q.ftm_id = p.ftm_id
  ), ev as (
    select e from (select unnest(evidence) e, kind from joined where kind in ('reimburse', 'receipt')) z group by e having count(distinct kind) > 1
  )
  select jsonb_build_object('requestsAt', qa, 'fresh', fresh,
    'items', coalesce((select jsonb_agg(jsonb_build_object('kind', j.kind, 'ftmId', j.ftm_id, 'plusId', j.pid, 'empId', j.emp_id, 'ftmUser', j.ftm_user, 'store', j.store,
        'submittedAt', j.submitted_at, 'updatedAt', j.updated_at, 'status', j.status, 'steps', j.steps, 'ftmState', j.ftm_state,
        'sys', case when j.sys in ('missing', 'sending') and not fresh then 'unknown' else j.sys end,
        'dup', exists (select 1 from ev where ev.e = any (coalesce(j.evidence, '{}'))))
      order by j.submitted_at desc nulls last) from joined j), '[]'::jsonb)) into out;
  return out;
end $$;

-- 知らせの対象（未解決）を作り直し、新しいものだけ返す。名簿・一覧を取れていないあいだは対象を作らず、解消にもしない
create or replace function ftm_link.alerts_tick() returns jsonb
language plpgsql security invoker set search_path = pg_catalog, pg_temp
as $$
declare v_people jsonb := ftm_link.people(); v_reqs jsonb := ftm_link.requests(); t timestamptz := now(); cur jsonb := '[]'::jsonb; fresh boolean; qfresh boolean; news jsonb;
begin
  fresh := coalesce((v_people->>'fresh')::boolean, false); qfresh := coalesce((v_reqs->>'fresh')::boolean, false);
  if fresh then
    select coalesce(jsonb_agg(jsonb_build_object('key', x.k, 'kind', x.kind, 'store', x.store, 'subject', x.subj)), '[]') into cur from (
      select 'p:' || (p->>'empId') || ':' || (p->>'link') k, p->>'link' kind, p->>'store' store, p->>'empId' subj
      from jsonb_array_elements(v_people->'people') p
      where p->>'empStatus' = '在籍' and (
        (p->>'link' = 'not_invited' and (p->>'createdAt')::timestamptz < t - interval '3 days')
        or (p->>'link' = 'invited' and (p->>'overdue')::boolean)
        or (p->>'link' in ('undetected', 'link_wait') and coalesce((p->>'returnedAt')::timestamptz, (p->>'detectedAt')::timestamptz, (p->>'registeredAt')::timestamptz, t) < t - interval '30 minutes')
        or p->>'link' in ('unlinked', 'review'))
      union all
      select 'f:' || (a->>'key') || ':' || (a->>'state'), case when a->>'state' = 'review' then 'review' when a->>'state' = 'invited' then 'invited' else 'undetected' end, a->>'store', a->>'key'
      from jsonb_array_elements(v_people->'ftmOnly') a
      where a->>'state' = 'review' or (a->>'state' = 'invited' and (a->>'overdue')::boolean)
         or (a->>'state' = 'registered' and coalesce((a->>'detectedAt')::timestamptz, (a->>'registeredAt')::timestamptz, t) < t - interval '30 minutes')
    ) x;
  end if;
  if qfresh then
    select cur || coalesce(jsonb_agg(jsonb_build_object('key', 'q:' || (q->>'ftmId'), 'kind', 'req_missing', 'store', q->>'store', 'subject', q->>'ftmId')), '[]') into cur
    from jsonb_array_elements(v_reqs->'items') q where q->>'sys' = 'missing' and (q->>'submittedAt')::timestamptz < t - interval '30 minutes';
  end if;
  update ftm_link.alerts a set resolved_at = t
   where a.resolved_at is null and ((fresh and a.key not like 'q:%') or (qfresh and a.key like 'q:%'))
     and not exists (select 1 from jsonb_array_elements(cur) c where c->>'key' = a.key);
  insert into ftm_link.alerts as a (key, kind, store, subject, first_at, last_seen)
  select c->>'key', c->>'kind', c->>'store', c->>'subject', t, t from jsonb_array_elements(cur) c
  on conflict (key) do update set last_seen = t,
    first_at = case when a.resolved_at is not null then t else a.first_at end,
    notified_at = case when a.resolved_at is not null then null else a.notified_at end,
    resolved_at = null;
  select coalesce(jsonb_agg(jsonb_build_object('key', a.key, 'kind', a.kind, 'store', a.store)), '[]') into news
    from ftm_link.alerts a where a.resolved_at is null and a.notified_at is null;
  return jsonb_build_object('fresh', fresh, 'requestsFresh', qfresh, 'new', news, 'open', jsonb_array_length(cur));
end $$;

-- GM あての Funergy＋ の通知を 1 件足す（新しい対象をまとめて）。本文は件数と店だけ
create or replace function ftm_link.notify() returns jsonb
language plpgsql security invoker set search_path = pg_catalog, pg_temp
as $$
declare tick jsonb := ftm_link.alerts_tick(); s ftm_link.settings%rowtype; t timestamptz := now(); n integer; txt text; item jsonb; links integer; reqs integer;
begin
  select * into s from ftm_link.settings where singleton for update;
  n := jsonb_array_length(tick->'new');
  if not s.notify or n = 0 then return jsonb_build_object('sent', 0, 'open', tick->'open'); end if;
  select count(*) filter (where x->>'kind' <> 'req_missing'), count(*) filter (where x->>'kind' = 'req_missing') into links, reqs from jsonb_array_elements(tick->'new') x;
  select string_agg(coalesce(st.name, nullif(x.store, ''), '店なし') || ' ' || x.c, '・' order by x.c desc, x.store) into txt
    from (select coalesce(y->>'store', '') store, count(*) c from jsonb_array_elements(tick->'new') y group by 1) x left join public.stores st on st.id = x.store;
  item := jsonb_build_object('id', 'ftmlink:' || to_char(t at time zone 'UTC', 'YYYYMMDDHH24MISS') || ':' || n, 'type', 'ftm_link',
    'title', case when s.first_notice_at is null then 'FTM 連携：対応が要る人 ' || links || ' 人' || case when reqs > 0 then '・申請の未着 ' || reqs || ' 件' else '' end
                  else 'FTM 連携：新しく対応が要る ' || n || ' 件' end,
    'text', left(coalesce(txt, '') || '（押すと FTM連携管理が開きます）', 300),
    'toRoles', jsonb_build_array('gm'), 'page', 'hiring', 'ftmTab', 'alert', 'refId', 'ftm_link', 'by', 'システム',
    'at', to_char(t at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'readBy', '[]'::jsonb, 'ackBy', '[]'::jsonb);
  update public.app_state set value = (select coalesce(jsonb_agg(z.v order by z.ord), '[]'::jsonb) from (
      select item v, 0::bigint ord union all
      select e.v, e.o from jsonb_array_elements(case when jsonb_typeof(value) = 'array' then value else '[]'::jsonb end) with ordinality as e(v, o)) z where z.ord < 500),
    updated_at = t
   where key = 'notifications';
  if not found then insert into public.app_state (key, value, updated_at) values ('notifications', jsonb_build_array(item), t); end if;
  update ftm_link.alerts set notified_at = t where resolved_at is null and notified_at is null;
  update ftm_link.settings set first_notice_at = coalesce(first_notice_at, t) where singleton;
  insert into ftm_link.log (what, detail) values ('notice', jsonb_build_object('count', n, 'people', links, 'requests', reqs));
  return jsonb_build_object('sent', 1, 'count', n, 'open', tick->'open');
end $$;

-- ---------------------------------------------------------------- 画面から（メールで認証した人だけ）
-- だれか：manager_auth の行（メールのアカウント）と社員。止まった社員は断る
create or replace function ftm_link.actor() returns jsonb
language plpgsql stable security invoker set search_path = pg_catalog, pg_temp
as $$
declare r record;
begin
  select a.emp_id::text emp, a.role, coalesce(e.data->>'name', e.name) nm into r
    from public.manager_auth a join public.employees e on e.id::text = a.emp_id::text
   where a.user_id = auth.uid() and a.role in ('ceo', 'gm', 'office', 'office_crew') and not public.emp_blocked_of(e.status, e.data) limit 1;
  if not found then raise exception 'ftm_link_forbidden' using errcode = '42501'; end if;
  return jsonb_build_object('emp', r.emp, 'role', r.role, 'name', r.nm);
end $$;

create or replace function public.ftm_link_view() returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp
as $$
declare me jsonb := ftm_link.actor();
begin
  return jsonb_build_object('ok', true, 'v', 1, 'at', now(), 'role', me->>'role',
    'settings', (select jsonb_build_object('enabled', s.enabled, 'autoCreate', s.auto_create, 'inviteDays', s.invite_days, 'notify', s.notify, 'firstNotice', s.first_notice_at) from ftm_link.settings s),
    'lastRun', (select jsonb_build_object('at', r.at, 'ok', r.ok, 'error', r.error) from ftm_link.runs r order by r.id desc limit 1),
    'link', ftm_link.people(), 'requests', ftm_link.requests(),
    'alerts', coalesce((select jsonb_agg(jsonb_build_object('key', a.key, 'kind', a.kind, 'store', a.store, 'subject', a.subject, 'firstAt', a.first_at, 'notifiedAt', a.notified_at) order by a.first_at desc)
                        from ftm_link.alerts a where a.resolved_at is null), '[]'::jsonb),
    'notices', coalesce((select jsonb_agg(jsonb_build_object('at', l.at, 'detail', l.detail) order by l.at desc) from (select * from ftm_link.log where what = 'notice' order by at desc limit 10) l), '[]'::jsonb));
end $$;

-- 1 人の段階の記録（従業員の画面）
create or replace function public.ftm_link_history(p_emp text, p_key text default null) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp
as $$
declare me jsonb := ftm_link.actor();
begin
  return coalesce((select jsonb_agg(jsonb_build_object('at', l.at, 'what', l.what, 'by', l.actor, 'reason', l.detail->>'reason') order by l.at desc)
    from (select * from ftm_link.log where (p_emp is not null and emp_id = p_emp) or (p_key is not null and ftm_user = p_key) order by at desc limit 50) l), '[]'::jsonb);
end $$;

-- 今すぐ照合：要求を送る（答えは数秒後の 2 回目で読む）
create or replace function public.ftm_link_sync_now(p_read_only boolean default false) returns jsonb
language plpgsql security definer set search_path = pg_catalog, pg_temp
as $$
declare me jsonb := ftm_link.actor();
begin
  return ftm_link.tick(not p_read_only);
end $$;

-- 要確認を決める（CEO・GM）：link＝今いる社員に結ぶ／new＝新しく登録する（同じ名前の人がいても）／ignore＝対象外（社員ではない）／retry＝もう一度自動で決める
create or replace function public.ftm_link_resolve(p_key text, p_action text, p_emp text default null) returns jsonb
language plpgsql security definer set search_path = pg_catalog, pg_temp
as $$
declare me jsonb := ftm_link.actor(); a ftm_link.accounts%rowtype; est text; r jsonb; t timestamptz := now(); v_by text;
begin
  if me->>'role' not in ('ceo', 'gm') then raise exception 'ftm_link_forbidden' using errcode = '42501'; end if;
  v_by := coalesce(me->>'name', me->>'emp');
  perform pg_advisory_xact_lock(hashtext('ftm_link'));
  select * into a from ftm_link.accounts where ftm_user = p_key for update;
  if not found then raise exception 'ftm_link_not_found' using errcode = '22023'; end if;
  if p_key ~ '^invite:' and p_action <> 'ignore' then raise exception 'ftm_link_not_registered' using errcode = '22023'; end if;
  if p_action = 'link' then
    if a.state not in ('review', 'registered', 'unlinked') then raise exception 'ftm_link_state' using errcode = '22023'; end if;
    select ftm_link.emp_status(e) into est from public.employees e where e.id::text = p_emp;
    if not found or est = '退職' then raise exception 'ftm_link_bad_emp' using errcode = '22023'; end if;
    if exists (select 1 from ftm_link.accounts x where x.emp_id = p_emp and x.ftm_user <> p_key and x.state in ('returned', 'linked')) then raise exception 'ftm_link_emp_taken' using errcode = '22023'; end if;
    update ftm_link.accounts set state = 'returned', emp_id = p_emp, review = null, error = null, master_at = coalesce(master_at, t), returned_at = t,
      attempts = 0, next_try = null, updated_at = t where ftm_user = p_key;
    insert into ftm_link.log (ftm_user, emp_id, what, actor, detail) values (p_key, p_emp, 'resolved_link', v_by, '{}'::jsonb);
    r := jsonb_build_object('status', 'id_issued', 'empId', p_emp);
  elsif p_action in ('new', 'retry') then
    if a.state not in ('review', 'registered') then raise exception 'ftm_link_state' using errcode = '22023'; end if;
    if a.emp_id is not null then raise exception 'ftm_link_has_emp' using errcode = '22023'; end if;   -- 社員がもう決まっている：link で選ぶ
    update ftm_link.accounts set state = 'registered', review = null where ftm_user = p_key;
    r := ftm_link.issue(p_key, jsonb_build_object('name', a.name, 'storeId', a.store, 'inviteEmpId', case when p_action = 'retry' then a.invite_emp end), p_action = 'new', v_by);
  elsif p_action = 'ignore' then
    update ftm_link.accounts set state = 'ignored', updated_at = t where ftm_user = p_key;
    insert into ftm_link.log (ftm_user, emp_id, what, actor, detail) values (p_key, a.emp_id, 'ignored', v_by, '{}'::jsonb);
    r := jsonb_build_object('status', 'ignored');
  else raise exception 'ftm_link_bad_action' using errcode = '22023'; end if;
  return r;
end $$;

-- 設定（CEO・GM）：自動で登録・GM への知らせ・招待の期限の目安
create or replace function public.ftm_link_settings_save(p_auto_create boolean, p_notify boolean, p_invite_days integer) returns jsonb
language plpgsql security definer set search_path = pg_catalog, pg_temp
as $$
declare me jsonb := ftm_link.actor();
begin
  if me->>'role' not in ('ceo', 'gm') then raise exception 'ftm_link_forbidden' using errcode = '42501'; end if;
  if p_auto_create is null or p_notify is null or p_invite_days is null or p_invite_days not between 1 and 60 then raise exception 'ftm_link_bad_value' using errcode = '22023'; end if;
  update ftm_link.settings set auto_create = p_auto_create, notify = p_notify, invite_days = p_invite_days, updated_at = now(), updated_by = coalesce(me->>'name', me->>'emp') where singleton;
  insert into ftm_link.log (what, actor, detail) values ('settings', coalesce(me->>'name', me->>'emp'), jsonb_build_object('autoCreate', p_auto_create, 'notify', p_notify, 'inviteDays', p_invite_days));
  return jsonb_build_object('ok', true);
end $$;

revoke all on all functions in schema ftm_link from public, anon, authenticated;
grant execute on all functions in schema ftm_link to service_role;
revoke all on function public.ftm_link_view(), public.ftm_link_history(text, text), public.ftm_link_sync_now(boolean),
  public.ftm_link_resolve(text, text, text), public.ftm_link_settings_save(boolean, boolean, integer) from public, anon;
grant execute on function public.ftm_link_view(), public.ftm_link_history(text, text), public.ftm_link_sync_now(boolean),
  public.ftm_link_resolve(text, text, text), public.ftm_link_settings_save(boolean, boolean, integer) to authenticated, service_role;
