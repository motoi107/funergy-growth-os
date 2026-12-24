-- v1278 の SQL（20270110090000_wr_approval_cleanup.sql）を前の版に戻す。申請・予算の記録は変えない。
-- 11/30 までの記録（wr_settled）を先に戻すこと（deploy/approval-cleanup-v1278/戻す_記録.sql）。残っているあいだは wr_settled の表は消さない（記録を失わないため）。
begin;
-- supabase/migrations/20261230090000_ftm_reimburse.sql
create or replace function public.wr_ftm_apply(p_c jsonb, p_files jsonb) returns uuid
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare a jsonb; f public.wr_ftm; r public.wr_requests; c public.invoice_expense_categories; pl jsonb; res jsonb; ap jsonb; i integer := 0;
 v_kind text := p_c->>'kind'; v_ftm jsonb; v_key text; n jsonb; v_reason constant text := 'FTM で承認済み・重複の候補は経理が確かめる';
begin
 perform set_config('wr.ftm_write', 'on', true);
 begin
  a := public.wr_actor(jsonb_build_object('emp_id', p_c->>'emp_id'));
 exception when others then
  if sqlerrm = 'forbidden' then raise exception 'employee_not_active'; end if;
  raise;
 end;
 -- 店は今の店（有効なもの）か、本部（'---'）を出せる人の本部だけ（Codex #274 P1：設定に無い店の食材が経理を通り、店の原価から漏れた）
 if p_c->>'store_id' = '---' then
  if not public.wr_exp_hq(a) then raise exception 'not_allowed'; end if;
 elsif not exists (select 1 from public.stores st where st.id = p_c->>'store_id' and coalesce(st.active, true)) then
  raise exception 'store_not_usable';
 end if;
 v_ftm := jsonb_build_object('request_id', p_c->>'request_id', 'version', (p_c->>'version')::int, 'approvals', p_c->'approvals');
 if v_kind = 'reimburse' then
  select * into c from public.invoice_expense_categories x where x.id = p_c->>'category_id';
  if c.id is null or not c.reimburse or not c.active then raise exception 'category_not_usable'; end if;
  v_ftm := v_ftm || jsonb_build_object('category_id', c.id, 'cat_kind', c.kind, 'category', c.name_ja);
  pl := jsonb_build_object('date', p_c->>'used_on', 'payer', a->>'name', 'payer_is_employee', true, 'vendor', p_c->>'vendor',
   'purpose', public.wr_ftm_purpose(c), 'purpose_memo', btrim(c.name_ja || case when coalesce(p_c->>'purpose', '') <> '' then '・' || (p_c->>'purpose') else '' end),
   'amount_cents', (p_c->>'amount_cents')::bigint, 'memo', p_c->>'memo',
   'receipt', jsonb_build_object('drive_file_id', p_files->0->>'drive_file_id',
     'drive_url', 'https://drive.google.com/file/d/' || (p_files->0->>'drive_file_id') || '/view',
     'files', (select coalesce(jsonb_agg(jsonb_build_object('drive_file_id', x->>'drive_file_id', 'name', x->>'name', 'mime', x->>'mime', 'sha256', x->>'sha256')), '[]'::jsonb)
       from jsonb_array_elements(coalesce(p_files, '[]'::jsonb)) x)));
  if coalesce(p_files->0->>'drive_file_id', '') = '' then raise exception 'bad_value'; end if;
 else
  pl := jsonb_build_object('date', p_c->>'used_on', 'purpose', p_c->>'mileage_purpose', 'origin', p_c->>'origin', 'destination', p_c->>'destination',
   'one_way_miles', (p_c->>'one_way_miles')::numeric, 'round_trip', (p_c->>'round_trip')::boolean, 'memo', p_c->>'memo');
  if jsonb_array_length(coalesce(p_files, '[]'::jsonb)) > 0 then
   pl := pl || jsonb_build_object('receipt', jsonb_build_object('drive_file_id', p_files->0->>'drive_file_id',
     'drive_url', 'https://drive.google.com/file/d/' || (p_files->0->>'drive_file_id') || '/view',
     'files', (select jsonb_agg(jsonb_build_object('drive_file_id', x->>'drive_file_id', 'name', x->>'name', 'mime', x->>'mime', 'sha256', x->>'sha256')) from jsonb_array_elements(p_files) x)));
  end if;
  -- the amount is Funergy＋'s (miles × the rate today); FTM's own figure must be the same
  n := public.wr_norm('mileage', pl);
  if p_c ? 'amount_cents' and (p_c->>'amount_cents')::bigint <> (n->>'amount_cents')::bigint then raise exception 'amount_differs'; end if;
 end if;
 pl := pl || jsonb_build_object('src', 'ftm', 'ftm', v_ftm);
 select * into f from public.wr_ftm x where x.ftm_id = p_c->>'request_id';
 v_key := 'ftm-' || md5((p_c->>'request_id') || ':' || (p_c->>'version'));
 if f.wr_id is null then
  begin
   res := public.wr_submit_exp(jsonb_build_object('emp_id', a->>'emp', 'name', a->>'name', 'kind', v_kind, 'store_id', p_c->>'store_id',
     'client_key', v_key || '-s', 'payload', pl, 'dup_reason', v_reason));
  exception when others then
   if sqlerrm = 'forbidden' then raise exception 'not_allowed'; end if;
   raise;
  end;
  select * into r from public.wr_requests x where x.id = (res->>'id')::uuid;
 else
  select * into r from public.wr_requests x where x.id = f.wr_id;
  begin
   res := public.wr_act(jsonb_build_object('emp_id', a->>'emp', 'name', a->>'name', 'id', r.id, 'action', 'resubmit', 'expect_rev', r.rev,
     'client_key', v_key || '-r', 'payload', pl, 'dup_reason', v_reason, 'note', 'FTM で直して承認（版 ' || (p_c->>'version') || '）'));
  exception when others then
   if sqlerrm in ('forbidden','conflict') then raise exception 'not_allowed'; end if;
   raise;
  end;
  select * into r from public.wr_requests x where x.id = f.wr_id;
 end if;
 if r.id is null or r.status <> 'pending' then raise exception 'not_allowed'; end if;
 for ap in select x from jsonb_array_elements(p_c->'approvals') x loop
  i := i + 1;
  select * into r from public.wr_requests x where x.id = r.id;
  if r.status <> 'pending' then raise exception 'approval_incomplete'; end if;   -- more approvers than the rule has stages
  begin
   res := public.wr_act(jsonb_build_object('emp_id', ap->>'emp_id', 'id', r.id, 'action', 'approve', 'expect_rev', r.rev,
     'client_key', v_key || '-a' || i, 'note', 'FTM で承認 ' || (ap->>'at')));
  exception when others then
   if sqlerrm in ('forbidden','conflict','not_found') then raise exception 'approver_not_allowed'; end if;
   raise;
  end;
 end loop;
 select * into r from public.wr_requests x where x.id = r.id;
 if r.status <> 'approved' then raise exception 'approval_incomplete'; end if;   -- the rule wants more stages than FTM sent
 perform set_config('wr.ftm_write', '', true);
 return r.id;
end $$;

-- supabase/migrations/20261230090000_ftm_reimburse.sql
create or replace function public.wr_ftm_withdraw(p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare f public.wr_ftm; r public.wr_requests; v_last integer; v_note text := btrim(coalesce(p->>'reason', '')); v_now timestamptz := now(); v_from text;
begin
 if coalesce(p->>'request_id', '') !~ '^[A-Za-z0-9_-]{4,64}$' or jsonb_typeof(p->'version') is distinct from 'number' or (p->>'version') !~ '^[0-9]{1,4}$'
    or v_note = '' or length(v_note) > 400 then raise exception 'bad_value'; end if;
 perform pg_advisory_xact_lock(hashtext('wr_ftm:' || (p->>'request_id')));
 select * into f from public.wr_ftm x where x.ftm_id = p->>'request_id' for update;
 if f.wr_id is null then raise exception 'not_found'; end if;
 select max(k::int) into v_last from jsonb_object_keys(f.taken) k;
 if (p->>'version')::int < v_last then raise exception 'stale_version'; end if;
 if (p->>'version')::int <> v_last then raise exception 'version_conflict'; end if;
 select * into r from public.wr_requests x where x.id = f.wr_id for update;
 if r.status = 'withdrawn' then return public.wr_ftm_state(f) || jsonb_build_object('replay', true); end if;
 if r.status in ('checked','paid') then raise exception 'already_checked'; end if;
 if r.status not in ('approved','returned') then raise exception 'closed'; end if;
 v_from := r.status;
 perform set_config('wr.ftm_write', 'on', true);
 update public.wr_requests set status = 'withdrawn', closed_by = r.requester_name, closed_at = v_now, close_reason = 'FTM で取り下げ：' || v_note,
  rev = r.rev + 1, updated_at = v_now where id = r.id returning * into r;
 insert into public.wr_events(request_id, at, action, from_status, to_status, version, rev, by_emp, by_name, by_role, note)
  values (r.id, v_now, 'withdraw', v_from, 'withdrawn', r.version, r.rev, r.requester_emp, r.requester_name, 'ftm', 'FTM で取り下げ：' || v_note);
 perform set_config('wr.ftm_write', '', true);
 return public.wr_ftm_state(f);
end $$;

-- supabase/migrations/20261209090000_approval_rules.sql
create or replace function public.wr_act(p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare v_id uuid; r public.wr_requests;
begin
 if coalesce(p->>'action', '') = 'approve' and public.ar_live() then
  if nullif(p->>'id', '') is not null then
   begin v_id := (p->>'id')::uuid; exception when others then v_id := null; end;
   select * into r from public.wr_requests x where x.id = v_id;
  elsif nullif(p->>'code', '') is not null then
   select * into r from public.wr_requests x where x.code = p->>'code';
  end if;
  if r.id is not null and r.route is not null
     and (r.status = 'pending' or exists (select 1 from public.wr_events e where e.client_key = p->>'client_key' and e.request_id = r.id)) then
   return public.ar_act_approve(p);
  end if;
 end if;
 return public.wr_act_v0(p);
end $$;

-- supabase/migrations/20261209090000_approval_rules.sql
create or replace function public.ar_bulk(p jsonb) returns jsonb
language plpgsql volatile security invoker set search_path = public, pg_temp as $$
declare a jsonb := public.wr_actor(p); v_id text := p->>'client_key'; b public.ar_bulk; it jsonb; r public.wr_requests; v_res jsonb := '[]'::jsonb;
 v_out text; v_why text; v_key text; res jsonb; v_seen text[] := '{}'::text[]; v_items jsonb := p->'items'; v_base jsonb; v_now timestamptz := now(); v_pre integer;
begin
 if (a->>'role') not in ('ceo','gm') then raise exception 'forbidden'; end if;
 if v_id is null or v_id !~ '^[A-Za-z0-9_-]{8,80}$' then raise exception 'bad_value'; end if;
 if jsonb_typeof(v_items) is distinct from 'array' or jsonb_array_length(v_items) < 1 or jsonb_array_length(v_items) > 200 then raise exception 'bad_value'; end if;
 for it in select x from jsonb_array_elements(v_items) x loop
  if jsonb_typeof(it) <> 'object' or jsonb_typeof(it->'rev') is distinct from 'number' or coalesce(it->>'id', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     or (it->>'id') = any(v_seen) then raise exception 'bad_value'; end if;
  v_seen := v_seen || (it->>'id');
 end loop;
 perform pg_advisory_xact_lock(hashtext('ar_bulk:' || v_id));
 select * into b from public.ar_bulk x where x.id = v_id;
 if b.id is not null then
  if b.by_emp is distinct from a->>'emp' or b.items is distinct from v_items then raise exception 'conflict'; end if;
  return jsonb_build_object('bulk_id', b.id, 'at', b.at, 'results', b.results, 'counts', public.ar_bulk_counts(b.results), 'replay', true);
 end if;
 v_base := p - 'items' - 'client_key' - 'note' - 'action' - 'id' - 'code' - 'expect_rev' - 'bulk_id';
 for it in select x from jsonb_array_elements(v_items) x loop
  v_out := null; v_why := null; res := null;
  select * into r from public.wr_requests x where x.id = (it->>'id')::uuid;
  if r.id is null or not public.wr_visible(a, r) then v_out := 'skip'; v_why := 'not_found'; r := null;
  elsif r.rev <> (it->>'rev')::int then v_out := 'skip'; v_why := 'stale';
  elsif r.status <> 'pending' then v_out := 'skip'; v_why := 'not_pending';
  elsif public.wr_is_mine(a, r) and not (public.ar_on(r) and public.ar_self_ok(r, r.route->>'self')) then v_out := 'skip'; v_why := 'own';
  elsif not public.ar_on(r) and public.wr_is_s2(r.kind) and r.step is distinct from 'gm' then v_out := 'skip'; v_why := 'not_your_stage';
  elsif not ('approve' = any(public.wr_actions(a, r))) then v_out := 'skip'; v_why := case when public.ar_on(r) then 'not_your_stage' else 'not_allowed' end;
  end if;
  if v_out is null then
   v_key := 'bk-' || substr(md5(v_id || ':' || (it->>'id')), 1, 28);
   v_pre := case when r.route is not null and public.ar_on(r) then coalesce((r.route->>'cur')::int, 0) end;
   begin
    res := public.wr_act(v_base || jsonb_build_object('id', it->>'id', 'action', 'approve', 'expect_rev', (it->>'rev')::int, 'client_key', v_key, 'bulk_id', v_id));
    update public.wr_events set bulk_id = v_id where client_key = v_key and bulk_id is null;
    v_out := case when res->>'status' = 'approved' then 'final' else 'next' end;
    -- 「全員」の段で、まだほかの枠が残っている（段は進んでいない）＝ stage
    if v_out = 'next' and v_pre is not null then
     select * into r from public.wr_requests x where x.id = (it->>'id')::uuid;
     if r.status = 'pending' and r.route is not null and coalesce((r.route->>'cur')::int, 0) = v_pre then v_out := 'stage'; end if;
    end if;
   exception when others then
    v_why := case when sqlerrm in ('conflict','forbidden','not_found','bad_value') then sqlerrm else 'error' end;
    v_out := case when v_why in ('conflict','forbidden','not_found') then 'skip' else 'failed' end;
    if v_why = 'conflict' then v_why := 'stale'; elsif v_why = 'forbidden' then v_why := 'not_allowed'; end if;
   end;
   select * into r from public.wr_requests x where x.id = (it->>'id')::uuid;
  end if;
  v_res := v_res || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('id', it->>'id', 'code', r.code, 'kind', r.kind, 'outcome', v_out, 'reason', v_why,
    'status', r.status, 'rev', r.rev, 'next', case when v_out in ('next','stage') then public.wr_next(r) end)));
 end loop;
 insert into public.ar_bulk(id, by_emp, by_name, by_role, at, items, results) values (v_id, a->>'emp', a->>'name', a->>'role', v_now, v_items, v_res);
 return jsonb_build_object('bulk_id', v_id, 'at', v_now, 'results', v_res, 'counts', public.ar_bulk_counts(v_res));
end $$;

-- supabase/migrations/20261209090000_approval_rules.sql
create or replace function public.wr_row(a jsonb, r public.wr_requests) returns jsonb
language sql stable security invoker set search_path = public, pg_temp as $$
 select public.wr_row_v0(a, r) || case when public.ar_on(r) then jsonb_build_object('route', public.ar_route_view(a, r)) else '{}'::jsonb end;
$$;

-- supabase/migrations/20261120090000_work_requests_stage2.sql
create or replace function public.wr_list(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path = public, pg_temp as $$
declare a jsonb := public.wr_actor(p); v_scope text := coalesce(p->>'scope', 'todo'); v_state text := coalesce(p->>'state', 'open');
 v_kind text := nullif(p->>'kind', ''); v_store text := nullif(p->>'store', ''); v_from date; v_to date; v_lim integer;
 v_rows jsonb; v_counts jsonb;
begin
 if v_scope not in ('todo','mine','team') or v_state not in ('open','closed','all') then raise exception 'bad_value'; end if;
 begin v_from := nullif(p->>'from', '')::date; v_to := nullif(p->>'to', '')::date; exception when others then raise exception 'bad_value'; end;
 v_lim := least(greatest(coalesce((p->>'limit')::int, 300), 1), 1000);
 select coalesce(jsonb_agg(public.wr_row(a, r) order by r.submitted_at desc, r.code desc), '[]'::jsonb) into v_rows from (
  select r.* from public.wr_requests r
   where public.wr_visible(a, r)
    and (v_kind is null or r.kind = v_kind) and (v_store is null or r.store_id = v_store)
    and (v_from is null or timezone('Pacific/Honolulu', r.submitted_at)::date >= v_from)
    and (v_to is null or timezone('Pacific/Honolulu', r.submitted_at)::date <= v_to)
    and case v_state when 'open' then r.status in ('pending','returned','approved','checked','apply_error','acct')
                     when 'closed' then r.status in ('paid','done','rejected','withdrawn','applied') else true end
    and case v_scope when 'mine' then public.wr_is_mine(a, r)
                     when 'todo' then cardinality(array(select x from unnest(public.wr_actions(a, r)) x where x in ('approve','check','pay','resubmit','dup_ok','apply_start','apply_done'))) > 0
                     else true end
   order by r.submitted_at desc, r.code desc limit v_lim) r;
 select jsonb_build_object(
   'todo', count(*) filter (where cardinality(array(select x from unnest(public.wr_actions(a, r)) x where x in ('approve','check','pay','resubmit','dup_ok','apply_start','apply_done'))) > 0),
   'returned', count(*) filter (where r.status = 'returned'),
   'waiting_pay', count(*) filter (where r.status in ('approved','checked') and r.kind in ('mileage','reimburse','expense_pre')),
   'acct2', count(*) filter (where r.status = 'acct'),
   'stuck7', count(*) filter (where r.status in ('pending','returned','approved','checked','apply_error','acct') and r.updated_at < now() - interval '7 days'),
   'mine_open', count(*) filter (where public.wr_is_mine(a, r)))
  into v_counts
  from public.wr_requests r where public.wr_visible(a, r) and r.status in ('pending','returned','approved','checked','apply_error','acct');
 return jsonb_build_object('rows', v_rows, 'counts', v_counts, 'me', a, 'live', public.wr_live(), 's2', public.wr_s2_live());
end $$;

-- deploy/ftm-benefits/work-center.sql
create or replace function public.wr_ftm_notices(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path=pg_catalog,pg_temp as $$
declare actor jsonb:=public.wr_actor(p); result jsonb;
begin
 if coalesce(actor->>'role','') not in ('gm','office') then return '{"rows":[],"todo":0}'::jsonb; end if;
 with allowed as materialized (
  select n.*,e.name as requester_name,
     n.state in ('pending','attention','sending') or (n.kind='receipt' and n.state='received'
       and n.changed_ms>=extract(epoch from now()-interval '24 hours')*1000) as active
  from ftm_benefits_private.inbox n left join public.employees e on e.id::text=n.employee
  where (actor->>'role'='gm' or n.kind='receipt') and n.state<>'forwarded'
   and not (n.kind in ('gas','reimburse') and n.state='sending'
        and exists (select 1 from public.wr_ftm f where f.ftm_id=n.ticket and f.wr_id is not null))
 ), page as (
   select * from allowed where case p->>'tab' when 'todo' then active when 'history' then not active when 'team' then true else false end
   order by active desc, changed_ms desc, ticket limit 500
 )
 select jsonb_build_object('todo',(select count(*) from allowed where state in ('pending','attention')),
   'rows',coalesce((select jsonb_agg(jsonb_build_object('code',left(ticket,8),'at',changed_ms,'kind',kind,
    'state',state,'requester_name',requester_name) order by active desc,changed_ms desc,ticket) from page),'[]'::jsonb)) into result;
 return result;
end $$;

-- supabase/migrations/20261218090000_payroll_expense.sql
create or replace function public.pe_in_scope(r public.wr_requests) returns boolean
language sql immutable security invoker set search_path = public, pg_temp as $$
 select r.kind in ('mileage', 'reimburse') and r.status in ('checked', 'paid') and r.amount_cents is not null;
$$;

-- supabase/migrations/20261213090000_wr_lost.sql
create or replace function public.wr_stage(p jsonb) returns jsonb
language sql stable security invoker set search_path = public, pg_temp as $$ select jsonb_build_object('stage', 9) $$;

drop function if exists public.wr_act_v1(jsonb), public.wr_budget_retry(jsonb), public.wr_budget_write(jsonb, uuid, text), public.wr_budget_commit(public.wr_requests),
 public.wr_bg_info(public.wr_requests), public.wr_bg_days(jsonb, jsonb, text), public.wr_bg_num(jsonb), public.wr_ftm_skip_check(uuid), public.wr_ftm_auto_open(public.wr_requests),
 public.wr_lane(jsonb, public.wr_requests);
do $$ begin
 if to_regclass('public.wr_settled') is not null then
  if exists (select 1 from public.wr_settled) then raise notice 'wr_settled に記録が残っているので表は残す（先に 戻す_記録.sql）';
  else drop table public.wr_settled; end if;
 end if;
end $$;
commit;
