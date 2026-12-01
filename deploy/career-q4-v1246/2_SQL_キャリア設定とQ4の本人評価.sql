-- v1246：キャリア設定（本部＝CEO・GM 専用）と、2026 Q4 Career Score の正式フロー（本人評価 → 担当管理者 → GM か CEO の 1 人が承認）。
-- 仕様：docs/CAREER_SETTINGS_Q4_V1246_JA.md。入れる順番：deploy/career-q4-v1246/手順.md（確かめ → この SQL → 関数 secure-state → 確かめ → アプリ 1246）。
-- 先に 20261214090000_csq4.sql（csq4_*）が要る。2 回流しても同じ（行・記録は消さない）。
--
-- A. 本人評価（Moto さん 12/1 の追補「本人が自己評価を提出 → 担当管理者（G3 以上）が評価を提出 → GM または CEO のどちらか 1 名が承認 → スコア確定」）
--   csq4_evals に本人の欄を足す（今の評価の行をそのまま使う＝評価を二重に作らない）：
--   ・self_entries：本人の項目ごとの点・コメント（管理者の entries とは別。管理者が直しても本人の原回答は残る）
--   ・self_state：none（まだ）・draft（本人入力中）・submitted（本人が提出）。self_ver は本人の保存の版（管理者の ver と別に数える）
--   ・return_to：差し戻しの先（manager＝管理者・self＝本人）
--   本人評価が要るのは正式な Career Score（G2〜G6・S Chef・S Office）だけ。G1（育成）と Prep（専用評価）は今までどおり（csq4_self_need）。
--   管理者の「GM・CEO に承認を依頼」（submit）と承認（confirm）は、本人評価が要る人では本人の提出のあとだけ（self_missing）。
--   すでに管理者の下書き・承認待ちがあって本人の提出が無い人は、その行のまま本人が入力を再開できる。本人が提出したとき承認待ちなら管理者に戻る（再提出）。
--   確定済み（published）の行は変えない（当時の版のまま）。
-- B. キャリア設定（だれが・いつからいつまで・どの評価表＝系統・等級・担当軸か。本部＝CEO・GM だけが関数 secure-state を通して書く）
--   ・career_settings：1 行＝1 つの期間（開始日〜終了日。終了日は含む・空は在任中）。消すときは status＝deleted（行は残す）。
--   ・career_settings_log：変えた人・時刻・前と後・理由（消さない）。
--   ・career_settings_migrated：今の記録（グレード履歴・2026 Q4 の評価表）から写した人の印（2 回目は写さない＝何度流しても同じ）。
--   ・同じ人の有効な期間が 1 日でも重なる保存は断る（overlap）。重なりの無い間は「未設定」（画面で出す）。
--   ・保存のあと、2026 Q4 の評価表（csq4_assign）をキャリア設定から合わせる（期間の最後の日に有効な設定・無ければ期間の中で最後に始まる設定）。
--     開いている評価（本人入力中〜承認待ち）があって評価表が違う人は変えない（busy・画面で知らせる）。確定済みの評価は変えない（当時の版のまま・再評価は今の手順）。

do $$
begin
  if to_regclass('public.csq4_evals') is null or to_regclass('public.csq4_assign') is null then
    raise exception 'STOP: public.csq4_evals / csq4_assign がありません（先に 20261214090000_csq4.sql を・何も変えていません）';
  end if;
  if to_regclass('public.career_settings') is not null and not exists (select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'career_settings' and column_name = 'starts' and data_type = 'date') then
    raise exception 'STOP: public.career_settings がありますが形が違います（何も変えていません）';
  end if;
end $$;

-- ---------------------------------------------------------------- A. 本人評価の欄
alter table public.csq4_evals add column if not exists self_entries jsonb not null default '{}'::jsonb;
alter table public.csq4_evals add column if not exists self_state text not null default 'none';
alter table public.csq4_evals add column if not exists self_ver integer not null default 0;
alter table public.csq4_evals add column if not exists self_result jsonb;
alter table public.csq4_evals add column if not exists self_saved_at timestamptz;
alter table public.csq4_evals add column if not exists self_submitted_at timestamptz;
alter table public.csq4_evals add column if not exists self_submitted_by_emp text;
alter table public.csq4_evals add column if not exists self_submitted_by_name text;
alter table public.csq4_evals add column if not exists return_to text;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'csq4_evals_self_state_chk') then
    alter table public.csq4_evals add constraint csq4_evals_self_state_chk check (self_state in ('none', 'draft', 'submitted'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'csq4_evals_self_entries_chk') then
    alter table public.csq4_evals add constraint csq4_evals_self_entries_chk check (jsonb_typeof(self_entries) = 'object' and (self_result is null or jsonb_typeof(self_result) = 'object'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'csq4_evals_return_to_chk') then
    alter table public.csq4_evals add constraint csq4_evals_return_to_chk check (return_to is null or return_to in ('manager', 'self'));
  end if;
end $$;

-- 本人評価が要る評価表か（正式な Career Score：G2〜G6・S Chef・S Office）
create or replace function public.csq4_self_need(p_system text, p_grade text)
returns boolean
language sql
immutable
security invoker
set search_path = public, pg_temp
as $$ select coalesce(p_system in ('S_CHEF', 'S_OFFICE') or (p_system = 'G' and p_grade ~ '^G[2-6]$'), false) $$;

-- 本人が評価を始める・再開する（関数 secure-state が本人か・評価表が本人評価の対象かを確かめてから渡す）。
-- 開いている評価があればその行（管理者の下書き・承認待ちも＝内容はそのまま）。確定済みがあれば published。ほかは新しい改訂を入力中で作る。
create or replace function public.csq4_self_start(p_emp text, p_name text, p_period text, p_assign_ver integer, p_result jsonb, p_by_emp text, p_by_name text)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  a public.csq4_assign%rowtype; op public.csq4_evals%rowtype; pv public.csq4_periods%rowtype;
  t timestamptz := now(); nr integer; nid bigint;
begin
  if p_emp is null or p_by_emp is distinct from p_emp then raise exception 'csq4_not_self' using errcode = '22023'; end if;
  if p_result is null or jsonb_typeof(p_result) <> 'object' then raise exception 'csq4_bad_result' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtext('funergy.csq4'));
  select * into pv from public.csq4_periods where period = p_period;
  if not found then raise exception 'csq4_bad_period' using errcode = '22023'; end if;
  select * into a from public.csq4_assign where emp_id = p_emp and period = p_period;
  if not found then return jsonb_build_object('ok', false, 'error', 'no_assign'); end if;
  if a.ver <> p_assign_ver then return jsonb_build_object('ok', false, 'conflict', true, 'error', 'assign_changed'); end if;
  if not public.csq4_self_need(a.system, a.grade) then return jsonb_build_object('ok', false, 'error', 'not_target'); end if;
  select * into op from public.csq4_evals where emp_id = p_emp and period = p_period and status in ('draft', 'submitted', 'returned');
  if found then
    return jsonb_build_object('ok', true, 'resumed', true, 'id', op.id, 'rev', op.rev, 'ver', op.ver, 'self_ver', op.self_ver, 'status', op.status, 'self_state', op.self_state);
  end if;
  select * into op from public.csq4_evals where emp_id = p_emp and period = p_period and status = 'published';
  if found then return jsonb_build_object('ok', false, 'error', 'published', 'id', op.id); end if;
  select coalesce(max(rev), 0) + 1 into nr from public.csq4_evals where emp_id = p_emp and period = p_period;
  insert into public.csq4_evals (emp_id, emp_name, period, system, grade, type, version, rev, status, entries, prep, result, self_state,
      created_at, created_by_emp, created_by_name, created_by_role, updated_at, updated_by_emp, updated_by_name, updated_by_role)
    values (p_emp, left(coalesce(p_name, ''), 120), p_period, a.system, a.grade, a.type, pv.version, nr, 'draft', '{}'::jsonb, null, p_result, 'draft',
      t, p_by_emp, p_by_name, 'self', t, p_by_emp, p_by_name, 'self')
    returning id into nid;
  insert into public.csq4_log (at, eval_id, emp_id, period, action, by_emp, by_name, by_role, detail)
    values (t, nid, p_emp, p_period, 'self_start', p_by_emp, p_by_name, 'self',
      jsonb_build_object('rev', nr, 'system', a.system, 'grade', a.grade, 'type', a.type, 'version', pv.version));
  return jsonb_build_object('ok', true, 'id', nid, 'rev', nr, 'ver', 1, 'self_ver', 0, 'status', 'draft', 'self_state', 'draft');
end $$;

-- 本人の下書きを保存する（本人の行・開いている評価・本人がまだ提出していないときだけ）。p_expect＝読んだときの self_ver
create or replace function public.csq4_self_save(p_id bigint, p_expect integer, p_entries jsonb, p_result jsonb, p_changes jsonb, p_by_emp text, p_by_name text)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare r public.csq4_evals%rowtype; t timestamptz := now();
begin
  if p_entries is null or jsonb_typeof(p_entries) <> 'object' or p_result is null or jsonb_typeof(p_result) <> 'object'
     or p_changes is null or jsonb_typeof(p_changes) <> 'object' then
    raise exception 'csq4_bad_value' using errcode = '22023';
  end if;
  select * into r from public.csq4_evals where id = p_id for update;
  if not found or r.emp_id is distinct from p_by_emp then return jsonb_build_object('ok', false, 'error', 'not_found'); end if;
  if r.self_ver <> p_expect then return jsonb_build_object('ok', false, 'conflict', true, 'self_ver', r.self_ver, 'self_state', r.self_state); end if;
  if r.status not in ('draft', 'submitted', 'returned') then return jsonb_build_object('ok', false, 'error', 'state', 'status', r.status); end if;
  if r.self_state = 'submitted' then return jsonb_build_object('ok', false, 'error', 'self_done'); end if;
  if not public.csq4_self_need(r.system, r.grade) then return jsonb_build_object('ok', false, 'error', 'not_target'); end if;
  update public.csq4_evals set self_entries = p_entries, self_result = p_result, self_state = 'draft', self_saved_at = t, self_ver = r.self_ver + 1
    where id = p_id;
  if p_changes <> '{}'::jsonb then
    insert into public.csq4_log (at, eval_id, emp_id, period, action, by_emp, by_name, by_role, detail)
      values (t, p_id, r.emp_id, r.period, 'self_save', p_by_emp, p_by_name, 'self', jsonb_build_object('rev', r.rev, 'items', p_changes));
  end if;
  return jsonb_build_object('ok', true, 'id', p_id, 'self_ver', r.self_ver + 1, 'at', t);
end $$;

-- 本人評価を提出する（p_ok＝関数が全項目そろっていると確かめた）。承認待ち（submitted）だった行は管理者に戻す（本人の提出のあとに管理者が確かめて再提出）
create or replace function public.csq4_self_submit(p_id bigint, p_expect integer, p_ok boolean, p_by_emp text, p_by_name text)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare r public.csq4_evals%rowtype; t timestamptz := now(); ns text;
begin
  perform pg_advisory_xact_lock(hashtext('funergy.csq4'));
  select * into r from public.csq4_evals where id = p_id for update;
  if not found or r.emp_id is distinct from p_by_emp then return jsonb_build_object('ok', false, 'error', 'not_found'); end if;
  if r.self_ver <> p_expect then return jsonb_build_object('ok', false, 'conflict', true, 'self_ver', r.self_ver, 'self_state', r.self_state); end if;
  if r.status not in ('draft', 'submitted', 'returned') then return jsonb_build_object('ok', false, 'error', 'state', 'status', r.status); end if;
  if r.self_state = 'submitted' then return jsonb_build_object('ok', false, 'error', 'self_done'); end if;
  if not public.csq4_self_need(r.system, r.grade) then return jsonb_build_object('ok', false, 'error', 'not_target'); end if;
  if p_ok is not true then return jsonb_build_object('ok', false, 'error', 'not_complete'); end if;
  ns := case when r.status = 'submitted' then 'draft' else r.status end;
  update public.csq4_evals set self_state = 'submitted', self_submitted_at = t, self_submitted_by_emp = p_by_emp, self_submitted_by_name = p_by_name,
      self_ver = r.self_ver + 1, status = ns, return_to = case when r.return_to = 'self' then null else r.return_to end,
      ver = r.ver + 1, updated_at = t
    where id = p_id;
  insert into public.csq4_log (at, eval_id, emp_id, period, action, by_emp, by_name, by_role, detail)
    values (t, p_id, r.emp_id, r.period, 'self_submit', p_by_emp, p_by_name, 'self',
      jsonb_build_object('rev', r.rev, 'from', r.status, 'to', ns, 'reopened', r.status = 'submitted'));
  return jsonb_build_object('ok', true, 'id', p_id, 'self_ver', r.self_ver + 1, 'ver', r.ver + 1, 'status', ns, 'at', t);
end $$;

-- 状態を進める（20261214090000 の csq4_eval_act を置き換え：本人評価の段を足す）。p_act：
--   share・cancel：今までどおり
--   submit（GM・CEO に承認を依頼：入力中・差戻し。本人評価が要る人は本人の提出のあと）
--   return（差戻し＝管理者へ：承認待ち。理由が要る）・return_self（差戻し＝本人へ：承認待ち。理由が要る。本人の回答は残し、本人が直して再提出）
--   confirm（承認してスコアを確定：承認待ち。本人評価が要る人は本人の提出のあと。同時に押しても確定は 1 回＝行の版と状態で止める）
create or replace function public.csq4_eval_act(p_id bigint, p_expect integer, p_act text, p_note text, p_shared jsonb, p_ok boolean,
  p_by_emp text, p_by_name text, p_by_role text)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare r public.csq4_evals%rowtype; old public.csq4_evals%rowtype; t timestamptz := now(); nt text := btrim(coalesce(p_note, ''));
begin
  if p_act is null or p_act not in ('share', 'submit', 'return', 'return_self', 'confirm', 'cancel') then raise exception 'csq4_bad_act' using errcode = '22023'; end if;
  if char_length(nt) > 1000 then raise exception 'csq4_bad_note' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtext('funergy.csq4'));
  select * into r from public.csq4_evals where id = p_id for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'not_found'); end if;
  if r.ver <> p_expect then return jsonb_build_object('ok', false, 'conflict', true, 'ver', r.ver, 'status', r.status); end if;
  if p_act = 'share' then
    if r.status not in ('draft', 'returned') then return jsonb_build_object('ok', false, 'error', 'state', 'status', r.status); end if;
    if p_shared is null or jsonb_typeof(p_shared) <> 'object' then raise exception 'csq4_bad_shared' using errcode = '22023'; end if;
    update public.csq4_evals set shared = p_shared, shared_at = t, shared_by_name = p_by_name, ver = r.ver + 1, updated_at = t,
        updated_by_emp = p_by_emp, updated_by_name = p_by_name, updated_by_role = p_by_role where id = p_id;
  elsif p_act = 'submit' then
    if r.status not in ('draft', 'returned') then return jsonb_build_object('ok', false, 'error', 'state', 'status', r.status); end if;
    if public.csq4_self_need(r.system, r.grade) and r.self_state <> 'submitted' then return jsonb_build_object('ok', false, 'error', 'self_missing'); end if;
    if p_ok is not true then return jsonb_build_object('ok', false, 'error', 'not_complete'); end if;
    if public.csq4_open_reqs(r.emp_id, r.period) > 0 then return jsonb_build_object('ok', false, 'error', 'open_requests'); end if;
    update public.csq4_evals set status = 'submitted', submitted_at = t, submitted_by_emp = p_by_emp, submitted_by_name = p_by_name, return_to = null, ver = r.ver + 1,
        updated_at = t, updated_by_emp = p_by_emp, updated_by_name = p_by_name, updated_by_role = p_by_role where id = p_id;
  elsif p_act in ('return', 'return_self') then
    if r.status <> 'submitted' then return jsonb_build_object('ok', false, 'error', 'state', 'status', r.status); end if;
    if nt = '' then raise exception 'csq4_bad_note' using errcode = '22023'; end if;
    if p_act = 'return_self' and not public.csq4_self_need(r.system, r.grade) then return jsonb_build_object('ok', false, 'error', 'not_target'); end if;
    update public.csq4_evals set status = 'returned', returned_at = t, returned_by_name = p_by_name, note = nt, ver = r.ver + 1,
        return_to = case when p_act = 'return_self' then 'self' else 'manager' end,
        self_state = case when p_act = 'return_self' then 'draft' else self_state end,
        self_ver = case when p_act = 'return_self' then self_ver + 1 else self_ver end,
        updated_at = t, updated_by_emp = p_by_emp, updated_by_name = p_by_name, updated_by_role = p_by_role where id = p_id;
  elsif p_act = 'confirm' then
    if r.status <> 'submitted' then return jsonb_build_object('ok', false, 'error', 'state', 'status', r.status); end if;
    if public.csq4_self_need(r.system, r.grade) and r.self_state <> 'submitted' then return jsonb_build_object('ok', false, 'error', 'self_missing'); end if;
    if p_ok is not true then return jsonb_build_object('ok', false, 'error', 'not_complete'); end if;
    if public.csq4_open_reqs(r.emp_id, r.period) > 0 then return jsonb_build_object('ok', false, 'error', 'open_requests'); end if;
    select * into old from public.csq4_evals where emp_id = r.emp_id and period = r.period and status = 'published' for update;
    if found then
      update public.csq4_evals set status = 'superseded', closed_at = t, closed_by_name = p_by_name, superseded_by = p_id where id = old.id;
    end if;
    if p_shared is null or jsonb_typeof(p_shared) <> 'object' then raise exception 'csq4_bad_shared' using errcode = '22023'; end if;
    update public.csq4_evals set status = 'published', confirmed_at = t, confirmed_by_emp = p_by_emp, confirmed_by_name = p_by_name,
        confirmed_by_role = p_by_role, shared = p_shared, shared_at = t, shared_by_name = p_by_name, return_to = null, ver = r.ver + 1, updated_at = t where id = p_id;
  else
    if r.status not in ('draft', 'submitted', 'returned') then return jsonb_build_object('ok', false, 'error', 'state', 'status', r.status); end if;
    if nt = '' then raise exception 'csq4_bad_note' using errcode = '22023'; end if;
    update public.csq4_evals set status = 'cancelled', closed_at = t, closed_by_name = p_by_name, note = nt, ver = r.ver + 1,
        updated_at = t, updated_by_emp = p_by_emp, updated_by_name = p_by_name, updated_by_role = p_by_role where id = p_id;
  end if;
  insert into public.csq4_log (at, eval_id, emp_id, period, action, by_emp, by_name, by_role, detail)
    values (t, p_id, r.emp_id, r.period, p_act, p_by_emp, p_by_name, p_by_role,
      jsonb_build_object('rev', r.rev, 'from', r.status, 'note', nt, 'self_state', r.self_state)
        || case when p_act = 'confirm' and old.id is not null then jsonb_build_object('superseded', old.id) else '{}'::jsonb end);
  return jsonb_build_object('ok', true, 'id', p_id, 'ver', r.ver + 1, 'at', t);
end $$;

-- 再評価（20261214090000 を置き換え：同じ評価表なら本人の提出済みの回答も写す＝当時の版の本人評価を残したまま管理者が直す）
create or replace function public.csq4_eval_reeval(p_emp text, p_name text, p_period text, p_pub_id bigint, p_assign_ver integer,
  p_copy boolean, p_reason text, p_result jsonb, p_by_emp text, p_by_name text, p_by_role text)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  a public.csq4_assign%rowtype; pub public.csq4_evals%rowtype; pv public.csq4_periods%rowtype;
  t timestamptz := now(); nr integer; nid bigint; cp boolean;
begin
  if p_reason is null or btrim(p_reason) = '' or char_length(p_reason) > 1000 then raise exception 'csq4_bad_reason' using errcode = '22023'; end if;
  if p_result is null or jsonb_typeof(p_result) <> 'object' then raise exception 'csq4_bad_result' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtext('funergy.csq4'));
  select * into pv from public.csq4_periods where period = p_period;
  if not found then raise exception 'csq4_bad_period' using errcode = '22023'; end if;
  if exists (select 1 from public.csq4_evals where emp_id = p_emp and period = p_period and status in ('draft', 'submitted', 'returned')) then
    return jsonb_build_object('ok', false, 'error', 'open');
  end if;
  select * into pub from public.csq4_evals where emp_id = p_emp and period = p_period and status = 'published';
  if not found or pub.id <> p_pub_id then return jsonb_build_object('ok', false, 'conflict', true, 'error', 'published_changed'); end if;
  select * into a from public.csq4_assign where emp_id = p_emp and period = p_period;
  if not found or a.ver <> p_assign_ver then return jsonb_build_object('ok', false, 'conflict', true, 'error', 'assign_changed'); end if;
  cp := a.system = pub.system;
  if cp is distinct from p_copy then return jsonb_build_object('ok', false, 'conflict', true, 'error', 'assign_changed'); end if;
  select coalesce(max(rev), 0) + 1 into nr from public.csq4_evals where emp_id = p_emp and period = p_period;
  insert into public.csq4_evals (emp_id, emp_name, period, system, grade, type, version, rev, status, entries, prep, feedback, result, prev_id, change_reason,
      self_entries, self_state, self_result, self_saved_at, self_submitted_at, self_submitted_by_emp, self_submitted_by_name,
      created_at, created_by_emp, created_by_name, created_by_role, updated_at, updated_by_emp, updated_by_name, updated_by_role)
    values (p_emp, left(coalesce(p_name, ''), 120), p_period, a.system, a.grade, a.type, pv.version, nr, 'draft',
      case when cp then pub.entries else '{}'::jsonb end,
      case when cp then pub.prep when a.system = 'PREP' then '{}'::jsonb else null end,
      case when cp then pub.feedback else '{}'::jsonb end,
      p_result, pub.id, btrim(p_reason),
      case when cp and pub.grade is not distinct from a.grade then pub.self_entries else '{}'::jsonb end,
      case when cp and pub.grade is not distinct from a.grade then pub.self_state else 'none' end,
      case when cp and pub.grade is not distinct from a.grade then pub.self_result else null end,
      case when cp and pub.grade is not distinct from a.grade then pub.self_saved_at else null end,
      case when cp and pub.grade is not distinct from a.grade then pub.self_submitted_at else null end,
      case when cp and pub.grade is not distinct from a.grade then pub.self_submitted_by_emp else null end,
      case when cp and pub.grade is not distinct from a.grade then pub.self_submitted_by_name else null end,
      t, p_by_emp, p_by_name, p_by_role, t, p_by_emp, p_by_name, p_by_role)
    returning id into nid;
  insert into public.csq4_log (at, eval_id, emp_id, period, action, by_emp, by_name, by_role, detail)
    values (t, nid, p_emp, p_period, 'reeval', p_by_emp, p_by_name, p_by_role,
      jsonb_build_object('rev', nr, 'prev_id', pub.id, 'prev_rev', pub.rev, 'copied', cp, 'reason', btrim(p_reason)));
  return jsonb_build_object('ok', true, 'id', nid, 'rev', nr, 'ver', 1, 'status', 'draft', 'copied', cp);
end $$;

-- ---------------------------------------------------------------- B. キャリア設定
create table if not exists public.career_settings (
  id bigserial primary key,
  emp_id text not null check (char_length(emp_id) between 1 and 64),
  emp_name text not null default '' check (char_length(emp_name) <= 120),
  starts date not null,
  ends date,
  system text not null check (system in ('G', 'S_CHEF', 'S_OFFICE', 'PREP')),
  grade text,
  axis text,
  note text not null default '' check (char_length(note) <= 500),
  status text not null default 'active' check (status in ('active', 'deleted')),
  src text not null default 'manual' check (src in ('manual', 'migrate')),
  needs_check boolean not null default false,
  check_note text not null default '' check (char_length(check_note) <= 500),
  ver integer not null default 1 check (ver >= 1),
  created_at timestamptz not null default now(), created_by_emp text, created_by_name text, created_by_role text,
  updated_at timestamptz not null default now(), updated_by_emp text, updated_by_name text, updated_by_role text,
  check (ends is null or ends >= starts),
  check (grade is null or (system = 'G' and grade ~ '^G[1-6]$') or (system in ('S_CHEF', 'S_OFFICE') and grade ~ '^S[1-6]$') or (system = 'PREP' and grade ~ '^P[1-6]$')),
  check (grade is not null or needs_check),
  check (axis is null or (system = 'G' and char_length(axis) between 1 and 40)),
  -- G の担当軸：2026 Q4 からの期間では要る（それより前の期間は前の制度＝無くてよい）。分からなければ本部の確認の印
  check (system <> 'G' or axis is not null or needs_check or (ends is not null and ends < date '2026-10-01'))
);
comment on table public.career_settings is 'v1246 キャリア設定：だれが・いつからいつまで（終了日は含む・空は在任中）・どの評価表（系統・等級・担当軸）か。書くのは関数 secure-state（CEO・GM）だけ';
create index if not exists career_settings_emp on public.career_settings (emp_id, starts) where status = 'active';

create table if not exists public.career_settings_log (
  id bigserial primary key,
  at timestamptz not null default now(),
  setting_id bigint,
  emp_id text not null,
  action text not null check (action in ('add', 'edit', 'delete', 'migrate', 'check', 'q4_assign')),
  by_emp text, by_name text, by_role text,
  before jsonb,
  after jsonb,
  reason text not null default '' check (char_length(reason) <= 1000)
);
comment on table public.career_settings_log is 'v1246 キャリア設定の変更の記録（だれが・いつ・前と後・理由。消さない）';
create index if not exists career_settings_log_emp on public.career_settings_log (emp_id, id desc);

create table if not exists public.career_settings_migrated (
  emp_id text primary key,
  at timestamptz not null default now(),
  rows integer not null default 0,
  by_name text
);
comment on table public.career_settings_migrated is 'v1246 今の記録からキャリア設定に写した人（2 回目は写さない）';

do $$
declare t text;
begin
  foreach t in array array['career_settings', 'career_settings_log', 'career_settings_migrated'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated, service_role', t);
  end loop;
  foreach t in array array['career_settings_id_seq', 'career_settings_log_id_seq'] loop
    execute format('revoke all on sequence public.%I from public, anon, authenticated', t);
    execute format('grant usage, select on sequence public.%I to service_role', t);
  end loop;
end $$;
grant select, insert, update on table public.career_settings to service_role;
grant select, insert on table public.career_settings_log to service_role;
grant select, insert on table public.career_settings_migrated to service_role;

-- 1 行の形を確かめて行の値にする（関数 secure-state も同じ決まりで確かめてから渡す）
create or replace function public.career_settings_row_ok(p_system text, p_grade text, p_axis text, p_starts date, p_ends date, p_needs boolean)
returns boolean
language sql
immutable
security invoker
set search_path = public, pg_temp
as $$
  select p_system in ('G', 'S_CHEF', 'S_OFFICE', 'PREP') and p_starts is not null and (p_ends is null or p_ends >= p_starts)
    and (p_grade is null or (p_system = 'G' and p_grade ~ '^G[1-6]$') or (p_system in ('S_CHEF', 'S_OFFICE') and p_grade ~ '^S[1-6]$') or (p_system = 'PREP' and p_grade ~ '^P[1-6]$'))
    and (p_grade is not null or coalesce(p_needs, false))
    and (p_axis is null or (p_system = 'G' and char_length(p_axis) between 1 and 40))
    and (p_system <> 'G' or p_axis is not null or coalesce(p_needs, false) or (p_ends is not null and p_ends < date '2026-10-01'))
$$;

-- 2026 Q4 の評価表をキャリア設定から合わせる（p_emps の人）。答え：[{ emp, state: same|set|busy|none, ... }]
--   使う設定：期間の最後の日に有効な設定。無ければ期間と重なる設定のうち最後に始まるもの。等級か担当軸が分からない（確認待ち）設定は使わない（none）。
create or replace function public.career_settings_sync_q4(p_emps text[], p_period text, p_by_emp text, p_by_name text, p_by_role text)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  pv public.csq4_periods%rowtype; e text; s public.career_settings%rowtype; cur public.csq4_assign%rowtype; op public.csq4_evals%rowtype;
  t timestamptz := now(); lastd date; sy text; gr text; ty text; had boolean; nv integer; out jsonb := '[]'::jsonb;
begin
  select * into pv from public.csq4_periods where period = p_period;
  if not found then return jsonb_build_object('ok', false, 'error', 'no_period'); end if;
  lastd := pv.ends - 1;
  perform pg_advisory_xact_lock(hashtext('funergy.csq4'));
  foreach e in array coalesce(p_emps, array[]::text[]) loop
    select * into s from public.career_settings where emp_id = e and status = 'active' and starts <= lastd and (ends is null or ends >= lastd)
      order by starts desc, id desc limit 1;
    if not found then
      select * into s from public.career_settings where emp_id = e and status = 'active' and starts <= lastd and (ends is null or ends >= pv.starts)
        order by starts desc, id desc limit 1;
    end if;
    if not found then out := out || jsonb_build_object('emp', e, 'state', 'none'); continue; end if;
    if s.needs_check or (s.system <> 'PREP' and s.grade is null) or (s.system = 'G' and s.axis is null) then
      out := out || jsonb_build_object('emp', e, 'state', 'none', 'why', 'needs_check', 'setting', s.id); continue;
    end if;
    sy := s.system;
    gr := case when s.system = 'PREP' then null else s.grade end;
    ty := case when s.system = 'G' then s.axis else null end;
    select * into cur from public.csq4_assign where emp_id = e and period = p_period for update;
    had := found;
    if had and cur.system = sy and cur.grade is not distinct from gr and cur.type is not distinct from ty then
      out := out || jsonb_build_object('emp', e, 'state', 'same', 'ver', cur.ver, 'setting', s.id); continue;
    end if;
    select * into op from public.csq4_evals where emp_id = e and period = p_period and status in ('draft', 'submitted', 'returned');
    if found and (op.system is distinct from sy or op.grade is distinct from gr or op.type is distinct from ty) then
      out := out || jsonb_build_object('emp', e, 'state', 'busy', 'eval', op.id, 'eval_status', op.status, 'setting', s.id); continue;
    end if;
    if had then
      nv := cur.ver + 1;
      update public.csq4_assign set system = sy, grade = gr, type = ty, ver = nv, updated_at = t, by_emp = p_by_emp, by_name = p_by_name, by_role = p_by_role
        where emp_id = e and period = p_period;
    else
      nv := 1;
      insert into public.csq4_assign (emp_id, period, system, grade, type, ver, updated_at, by_emp, by_name, by_role)
        values (e, p_period, sy, gr, ty, 1, t, p_by_emp, p_by_name, p_by_role);
    end if;
    insert into public.csq4_log (at, eval_id, emp_id, period, action, by_emp, by_name, by_role, detail)
      values (t, null, e, p_period, 'assign', p_by_emp, p_by_name, p_by_role, jsonb_build_object('via', 'career_settings', 'setting', s.id,
        'before', case when had then jsonb_build_object('system', cur.system, 'grade', cur.grade, 'type', cur.type) else null end,
        'after', jsonb_build_object('system', sy, 'grade', gr, 'type', ty), 'ver', nv));
    insert into public.career_settings_log (at, setting_id, emp_id, action, by_emp, by_name, by_role, before, after, reason)
      values (t, s.id, e, 'q4_assign', p_by_emp, p_by_name, p_by_role,
        case when had then jsonb_build_object('system', cur.system, 'grade', cur.grade, 'type', cur.type) else null end,
        jsonb_build_object('period', p_period, 'system', sy, 'grade', gr, 'type', ty), '');
    out := out || jsonb_build_object('emp', e, 'state', 'set', 'ver', nv, 'setting', s.id);
  end loop;
  return jsonb_build_object('ok', true, 'rows', out);
end $$;

-- 保存する。p_items：[{ op: add|edit|delete|check, id, expect, emp, name, starts, ends, system, grade, axis, note }]（1〜50）。p_reason：理由（任意・記録に残す）。
-- edit・delete・check は読んだときの版（expect）と同じときだけ（1 つでも違えば何も変えずに conflict）。check は「確認した」の印（needs_check を外す）。
-- 書いたあと、同じ人の有効な期間が重なれば何も変えずに overlap（重なった人と行）。最後に 2026 Q4 の評価表を合わせる（sync）。
create or replace function public.career_settings_save(p_items jsonb, p_reason text, p_by_emp text, p_by_name text, p_by_role text)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  it jsonb; cur public.career_settings%rowtype; t timestamptz := now(); op text; nid bigint;
  emps text[] := array[]::text[]; bad bigint[] := array[]::bigint[]; ovl jsonb := '[]'::jsonb; done jsonb := '[]'::jsonb;
  rs text := btrim(coalesce(p_reason, '')); st date; en date; sy text; gr text; ax text; nb boolean; e text; sync jsonb := '{}'::jsonb; p text;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) < 1 or jsonb_array_length(p_items) > 50 then
    raise exception 'career_bad_items' using errcode = '22023';
  end if;
  if char_length(rs) > 1000 then raise exception 'career_bad_reason' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtext('funergy.career'));
  -- 版の確かめ（先に全部）
  for it in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(it) <> 'object' then raise exception 'career_bad_item' using errcode = '22023'; end if;
    op := it->>'op';
    if op is null or op not in ('add', 'edit', 'delete', 'check') then raise exception 'career_bad_op' using errcode = '22023'; end if;
    if op <> 'add' then
      if jsonb_typeof(it->'id') <> 'number' or jsonb_typeof(it->'expect') <> 'number' then raise exception 'career_bad_id' using errcode = '22023'; end if;
      select * into cur from public.career_settings where id = (it->>'id')::bigint for update;
      if not found or cur.status <> 'active' or cur.ver <> (it->>'expect')::integer then bad := bad || (it->>'id')::bigint; end if;
    end if;
  end loop;
  if array_length(bad, 1) is not null then return jsonb_build_object('ok', false, 'conflict', true, 'ids', to_jsonb(bad)); end if;
  begin
    for it in select value from jsonb_array_elements(p_items) loop
      op := it->>'op';
      if op in ('add', 'edit') then
        e := it->>'emp'; sy := it->>'system'; gr := nullif(it->>'grade', ''); ax := nullif(it->>'axis', '');
        st := (it->>'starts')::date; en := nullif(it->>'ends', '')::date; nb := false;
        if op = 'edit' then
          select * into cur from public.career_settings where id = (it->>'id')::bigint;
          e := cur.emp_id; nb := cur.needs_check and (gr is null or (sy = 'G' and ax is null and (en is null or en >= date '2026-10-01')));
        end if;
        if e is null or char_length(e) < 1 or char_length(e) > 64 then raise exception 'career_bad_emp' using errcode = '22023'; end if;
        if not public.career_settings_row_ok(sy, gr, ax, st, en, nb) then raise exception 'career_bad_row' using errcode = '22023'; end if;
        if op = 'add' then
          insert into public.career_settings (emp_id, emp_name, starts, ends, system, grade, axis, note, created_at, created_by_emp, created_by_name, created_by_role,
              updated_at, updated_by_emp, updated_by_name, updated_by_role)
            values (e, left(coalesce(it->>'name', ''), 120), st, en, sy, gr, ax, left(coalesce(it->>'note', ''), 500), t, p_by_emp, p_by_name, p_by_role, t, p_by_emp, p_by_name, p_by_role)
            returning id into nid;
          insert into public.career_settings_log (at, setting_id, emp_id, action, by_emp, by_name, by_role, before, after, reason)
            values (t, nid, e, 'add', p_by_emp, p_by_name, p_by_role, null,
              jsonb_build_object('starts', st, 'ends', en, 'system', sy, 'grade', gr, 'axis', ax), rs);
          done := done || jsonb_build_object('op', 'add', 'id', nid, 'emp', e, 'ver', 1);
        else
          update public.career_settings set starts = st, ends = en, system = sy, grade = gr, axis = ax, note = left(coalesce(it->>'note', cur.note), 500),
              needs_check = nb, ver = cur.ver + 1, updated_at = t, updated_by_emp = p_by_emp, updated_by_name = p_by_name, updated_by_role = p_by_role
            where id = cur.id;
          insert into public.career_settings_log (at, setting_id, emp_id, action, by_emp, by_name, by_role, before, after, reason)
            values (t, cur.id, e, 'edit', p_by_emp, p_by_name, p_by_role,
              jsonb_build_object('starts', cur.starts, 'ends', cur.ends, 'system', cur.system, 'grade', cur.grade, 'axis', cur.axis, 'needs_check', cur.needs_check),
              jsonb_build_object('starts', st, 'ends', en, 'system', sy, 'grade', gr, 'axis', ax, 'needs_check', nb), rs);
          done := done || jsonb_build_object('op', 'edit', 'id', cur.id, 'emp', e, 'ver', cur.ver + 1);
        end if;
      else
        select * into cur from public.career_settings where id = (it->>'id')::bigint;
        e := cur.emp_id;
        if op = 'delete' then
          update public.career_settings set status = 'deleted', ver = cur.ver + 1, updated_at = t, updated_by_emp = p_by_emp, updated_by_name = p_by_name, updated_by_role = p_by_role
            where id = cur.id;
        else
          if cur.grade is null or (cur.system = 'G' and cur.axis is null and (cur.ends is null or cur.ends >= date '2026-10-01')) then
            raise exception 'career_check_incomplete' using errcode = '22023';
          end if;
          update public.career_settings set needs_check = false, check_note = '', ver = cur.ver + 1, updated_at = t, updated_by_emp = p_by_emp, updated_by_name = p_by_name, updated_by_role = p_by_role
            where id = cur.id;
        end if;
        insert into public.career_settings_log (at, setting_id, emp_id, action, by_emp, by_name, by_role, before, after, reason)
          values (t, cur.id, e, op, p_by_emp, p_by_name, p_by_role,
            jsonb_build_object('starts', cur.starts, 'ends', cur.ends, 'system', cur.system, 'grade', cur.grade, 'axis', cur.axis, 'needs_check', cur.needs_check), null, rs);
        done := done || jsonb_build_object('op', op, 'id', cur.id, 'emp', e, 'ver', cur.ver + 1);
      end if;
      if not (e = any(emps)) then emps := emps || e; end if;
    end loop;
    -- 同じ人の有効な期間の重なり（1 日でも）
    select coalesce(jsonb_agg(jsonb_build_object('emp', x.emp_id, 'a', x.id, 'b', y.id)), '[]'::jsonb) into ovl
      from public.career_settings x join public.career_settings y on x.emp_id = y.emp_id and x.id < y.id
      where x.emp_id = any(emps) and x.status = 'active' and y.status = 'active'
        and x.starts <= coalesce(y.ends, date '9999-12-31') and y.starts <= coalesce(x.ends, date '9999-12-31');
    if jsonb_array_length(ovl) > 0 then raise exception 'career_overlap' using errcode = 'P0002'; end if;
  exception when sqlstate 'P0002' then
    return jsonb_build_object('ok', false, 'error', 'overlap', 'overlap', ovl);
  end;
  for p in select period from public.csq4_periods order by period loop
    sync := sync || jsonb_build_object(p, public.career_settings_sync_q4(emps, p, p_by_emp, p_by_name, p_by_role)->'rows');
  end loop;
  return jsonb_build_object('ok', true, 'rows', done, 'emps', to_jsonb(emps), 'sync', sync, 'at', t);
end $$;

-- 今の記録から写す（関数 secure-state が作った行。人ごとに 1 回だけ＝career_settings_migrated に印のある人は飛ばす）。
-- p_rows：[{ emp, name, starts, ends, system, grade, axis, needs_check, check_note }]
create or replace function public.career_settings_import(p_rows jsonb, p_by_emp text, p_by_name text, p_by_role text)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  it jsonb; t timestamptz := now(); nid bigint; e text; st date; en date; sy text; gr text; ax text; nb boolean;
  emps text[] := array[]::text[]; skip text[] := array[]::text[]; n integer := 0; ovl jsonb; per text; sync jsonb := '{}'::jsonb;
begin
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 5000 then raise exception 'career_bad_rows' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtext('funergy.career'));
  for it in select value from jsonb_array_elements(p_rows) loop
    e := it->>'emp';
    if e is null or char_length(e) < 1 or char_length(e) > 64 then raise exception 'career_bad_emp' using errcode = '22023'; end if;
    if e = any(skip) then continue; end if;
    if not (e = any(emps)) and exists (select 1 from public.career_settings_migrated where emp_id = e) then skip := skip || e; continue; end if;
    sy := it->>'system'; gr := nullif(it->>'grade', ''); ax := nullif(it->>'axis', '');
    st := (it->>'starts')::date; en := nullif(it->>'ends', '')::date; nb := coalesce((it->>'needs_check')::boolean, false);
    if not public.career_settings_row_ok(sy, gr, ax, st, en, nb) then raise exception 'career_bad_row' using errcode = '22023'; end if;
    insert into public.career_settings (emp_id, emp_name, starts, ends, system, grade, axis, src, needs_check, check_note, created_at, created_by_emp, created_by_name, created_by_role,
        updated_at, updated_by_emp, updated_by_name, updated_by_role)
      values (e, left(coalesce(it->>'name', ''), 120), st, en, sy, gr, ax, 'migrate', nb, left(coalesce(it->>'check_note', ''), 500), t, p_by_emp, p_by_name, p_by_role, t, p_by_emp, p_by_name, p_by_role)
      returning id into nid;
    insert into public.career_settings_log (at, setting_id, emp_id, action, by_emp, by_name, by_role, before, after, reason)
      values (t, nid, e, 'migrate', p_by_emp, p_by_name, p_by_role, null,
        jsonb_build_object('starts', st, 'ends', en, 'system', sy, 'grade', gr, 'axis', ax, 'needs_check', nb), coalesce(it->>'check_note', ''));
    n := n + 1;
    if not (e = any(emps)) then emps := emps || e; end if;
  end loop;
  -- 写した結果が重なれば（元の記録の誤り）、その人の写した行に確認の印（行は残す）
  for e in select distinct x.emp_id from public.career_settings x join public.career_settings y on x.emp_id = y.emp_id and x.id < y.id
      where x.emp_id = any(emps) and x.status = 'active' and y.status = 'active'
        and x.starts <= coalesce(y.ends, date '9999-12-31') and y.starts <= coalesce(x.ends, date '9999-12-31') loop
    update public.career_settings set needs_check = true, check_note = left(trim(check_note || ' 期間が重なっています（元の記録を確かめる）'), 500)
      where emp_id = e and status = 'active' and src = 'migrate';
  end loop;
  insert into public.career_settings_migrated (emp_id, at, rows, by_name)
    select x, t, (select count(*) from public.career_settings where emp_id = x and src = 'migrate'), p_by_name from unnest(emps) x
    on conflict (emp_id) do nothing;
  for per in select period from public.csq4_periods order by period loop
    sync := sync || jsonb_build_object(per, public.career_settings_sync_q4(emps, per, p_by_emp, p_by_name, p_by_role)->'rows');
  end loop;
  return jsonb_build_object('ok', true, 'added', n, 'emps', to_jsonb(emps), 'skipped', to_jsonb(skip), 'sync', sync, 'at', t);
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'csq4_self_need(text, text)', 'csq4_self_start(text, text, text, integer, jsonb, text, text)', 'csq4_self_save(bigint, integer, jsonb, jsonb, jsonb, text, text)',
    'csq4_self_submit(bigint, integer, boolean, text, text)',
    'csq4_eval_act(bigint, integer, text, text, jsonb, boolean, text, text, text)',
    'csq4_eval_reeval(text, text, text, bigint, integer, boolean, text, jsonb, text, text, text)',
    'career_settings_row_ok(text, text, text, date, date, boolean)', 'career_settings_sync_q4(text[], text, text, text, text)',
    'career_settings_save(jsonb, text, text, text, text)', 'career_settings_import(jsonb, text, text, text)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
