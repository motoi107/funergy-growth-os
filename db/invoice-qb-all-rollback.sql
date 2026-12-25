-- 戻す（20270111090000 QuickBooks へ全件）: まずスイッチを OFF にすれば、前の決まり（反映したものだけ送る）に戻る。
--   update public.invoice_settings set value = value || '{"enabled": false}'::jsonb, updated_at = now() where key = 'qb_all';
-- 関数も戻すときはこのファイル。14 の関数を 20270106090000 までの中身に戻す（足した 13 の関数・表・列・スイッチの行は残る・使われない）。
-- もう送ったものは取り消せない。台帳で待っているもの（反映していない原本）は、前の決まりでは「not_posted」のエラーで止まる：先にこの 1 文で外す。
do $$ begin
 update public.invoice_settings set value = value || '{"enabled": false}'::jsonb, updated_at = now() where key = 'qb_all';
 update public.invoice_qb_outbox o set state = 'cancelled', last_error = 'qb_all_rollback', next_at = null, updated_at = now()
  from public.invoice_files f where f.id = o.file_id and f.source in ('drive','ftm') and f.intake_status <> 'posted' and o.state in ('pending','error') and o.route = 'invoice-intake';
end $$;

create or replace function public.invoice_qb_ready(p_file uuid) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare q jsonb := public.invoice_setting('qb'); f public.invoice_files; m record; v_doc uuid;
begin
 select * into f from public.invoice_files where id=p_file;
 if f.id is null or f.current_sha256 is null then return jsonb_build_object('why', 'not_found'); end if;
 if f.source not in ('drive','ftm') then return jsonb_build_object('why', 'not_new_intake'); end if;
 if coalesce(q->>'route','') not in ('invoice-intake','external') then return jsonb_build_object('why', 'route_not_assigned'); end if;
 if not coalesce(f.drive_created_at >= public.invoice_qb_since_at(), false) then return jsonb_build_object('why', 'before_since'); end if;
 -- Every document of the current content is settled and one is posted: possible duplicates, replaced originals and documents
 -- that could not be read are still waiting for a person (review), so they are never queued.
 select d0.id into v_doc from public.invoice_docs d0 where d0.file_id=f.id and d0.sha256=f.current_sha256 and d0.status='posted' order by d0.doc_index limit 1;
 if f.intake_status <> 'posted' or v_doc is null
    or exists(select 1 from public.invoice_docs d where d.file_id=f.id and d.sha256=f.current_sha256 and d.status='review') then
  return jsonb_build_object('why', 'not_ready');
 end if;
 if public.invoice_rename_waiting(f.id) then return jsonb_build_object('why', 'rename_waiting', 'doc_id', v_doc); end if;
 select * into m from public.invoice_qb_merges_of(array[f.id]) x where x.head_file=f.id;
 if m.head_file is not null then
  -- The old forwarder (route external) cannot send an invoice of several originals as one: it waits out of its ledger as before.
  if coalesce(q->>'route','') <> 'invoice-intake' then return jsonb_build_object('why', 'multi_file', 'doc_id', m.head_doc); end if;
  if m.why is not null then return jsonb_build_object('why', m.why, 'doc_id', m.head_doc); end if;
  return jsonb_build_object('sha256', m.composite, 'parts', m.parts, 'doc_id', m.head_doc);
 end if;
 -- The same content already went as a page of an invoice of several originals: never sent again alone.
 if exists(select 1 from public.invoice_qb_outbox o where o.parts is not null and o.state <> 'cancelled' and o.to_address=q->>'to'
           and o.parts @> jsonb_build_array(jsonb_build_object('sha256', f.current_sha256))) then
  return jsonb_build_object('why', 'part_already_sent', 'doc_id', v_doc);
 end if;
 return jsonb_build_object('sha256', f.current_sha256, 'doc_id', v_doc);
end $$;

create or replace function public.invoice_qb_candidates(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare q jsonb := public.invoice_setting('qb');
begin
 return (select coalesce(jsonb_agg(jsonb_build_object('file_id', c.id)), '[]') from (
  select f.id from public.invoice_files f
  left join public.invoice_qb_merges() m on m.head_file=f.id
  cross join lateral (select 'qb-' || coalesce(m.composite, f.current_sha256) || '-' || md5(q->>'to') k) kk
  -- Moto 2026-10-12: an original goes to QuickBooks once it is posted (「この内容で反映」 or automatically) and renamed.
  where f.source in ('drive','ftm') and f.current_sha256 is not null and f.intake_status='posted'
   and f.drive_created_at >= (select public.invoice_qb_since_at())
   and exists(select 1 from public.invoice_docs d0 where d0.file_id=f.id and d0.sha256=f.current_sha256 and d0.status='posted')
   -- Possible duplicates, replaced originals and documents that could not be read wait for a person (review): never forwarded before.
   and not exists(select 1 from public.invoice_docs d where d.file_id=f.id and d.sha256=f.current_sha256 and d.status='review')
   and f.id not in (select w.file_id from public.invoice_rename_waiting_all() w)
   -- An invoice of several originals (merged_into) goes as one PDF when this system sends and nothing of it is sent or under way.
   and (m.head_file is null or (coalesce(q->>'route','') = 'invoice-intake' and m.why is null))
   and not exists(select 1 from public.invoice_qb_outbox o where o.parts is not null and o.state <> 'cancelled' and o.to_address=q->>'to'
                  and m.head_file is null and o.parts @> jsonb_build_array(jsonb_build_object('sha256', f.current_sha256)))
   -- Any row of the same key (also one taken back before it was sent) keeps it out, unless invoice_qb_enqueue brings that row back.
   and not exists(select 1 from public.invoice_qb_outbox o where o.attempt_key=kk.k
     and not (o.state='cancelled' and ((o.last_error='multi_file' and o.parts is null and m.head_file is null)
       or (o.last_error='recon_cancelled' and exists(select 1 from public.invoice_docs dr where dr.id=coalesce(m.head_doc,
            (select d1.id from public.invoice_docs d1 where d1.file_id=f.id and d1.sha256=f.current_sha256 and d1.status='posted' order by d1.doc_index limit 1))
          and dr.recon_status='reconciled')))))
  order by f.ingested_at limit coalesce((p->>'limit')::int, 20)) c);
end $$;

create or replace function public.invoice_qb_enqueue(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare q jsonb := public.invoice_setting('qb'); r jsonb; o public.invoice_qb_outbox; v_file uuid := (p->>'file_id')::uuid; k text;
begin
 -- Same readiness as invoice_qb_candidates (invoice_qb_ready: intake_status 'posted' with nothing in review, invoice_rename_waiting,
 -- the start, the route; merged_into: an invoice of several originals goes as one PDF, or waits as multi_file on the old route),
 -- checked again at the moment of queuing.
 r := public.invoice_qb_ready(v_file);
 if r->>'why' = 'not_found' then raise exception 'not_found'; end if;
 if r ? 'why' then return jsonb_build_object('queued', false, 'why', r->>'why'); end if;
 k := 'qb-' || (r->>'sha256') || '-' || md5(q->>'to');
 select * into o from public.invoice_qb_outbox where attempt_key=k for update;
 if o.id is not null then
  -- A row taken back before it was sent comes back by itself only when what took it back is over: the invoice it waited for as
  -- several originals is one original again (unmerged), or its reconciliation that was taken back is given again.
  if o.state = 'cancelled' and ((o.last_error = 'multi_file' and o.parts is null and r->'parts' is null)
       or (o.last_error = 'recon_cancelled' and exists(select 1 from public.invoice_docs d where d.id=(r->>'doc_id')::uuid and d.recon_status='reconciled'))) then
   update public.invoice_qb_outbox set state='pending', file_id=v_file, route=q->>'route', attempts=least(attempts, 4), reserved_by=null, reserved_at=null,
    next_at=null, last_error=null, stop_requested_at=null, updated_at=now() where id=o.id;
   perform public.invoice_event(null, v_file, 'worker', 'qb_resumed', jsonb_build_object('to', q->>'to', 'why', o.last_error));
   return jsonb_build_object('queued', true, 'id', o.id, 'resumed', true);
  end if;
  return jsonb_build_object('queued', false, 'why', 'already');
 end if;
 insert into public.invoice_qb_outbox(file_id, sha256, to_address, route, attempt_key, parts)
 values(v_file, r->>'sha256', q->>'to', q->>'route', k, r->'parts')
 on conflict do nothing returning * into o;
 if o.id is null then return jsonb_build_object('queued', false, 'why', 'already'); end if;
 perform public.invoice_event(null, v_file, 'worker', 'qb_queued', jsonb_build_object('to', q->>'to', 'pages', jsonb_array_length(coalesce(r->'parts', '[]'::jsonb))));
 return jsonb_build_object('queued', true, 'id', o.id);
end $$;

create or replace function public.invoice_qb_send_context(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare o public.invoice_qb_outbox; f public.invoice_files; q jsonb := public.invoice_setting('qb'); g public.invoice_gmail_auth; v_why text; m record;
 ar record; v_now jsonb; v_app text;
begin
 select * into o from public.invoice_qb_outbox where id=(p->>'id')::uuid;
 if o.id is null or o.state <> 'sending' or o.reserved_by is distinct from p->>'owner' then return jsonb_build_object('ok', false, 'why', 'not_reserved'); end if;
 select * into f from public.invoice_files where id=o.file_id;
 select * into g from public.invoice_gmail_auth where id=1;
 -- always assigned (a record read in the CASE below must be), with nulls when this is not an invoice of several originals
 select * into m from public.invoice_qb_merges_of(array[o.file_id]) x where o.parts is not null and x.head_file=o.file_id;
 -- アプリのレシート（20261231110000）: sent only while the receipt, as the app keeps it now, is still on this original (Codex 2026-12-10T17:16Z P1)
 if f.source = 'app' then
  select * into ar from public.invoice_app_receipts r where r.file_id = f.id;
  if ar.store_id is not null then v_now := public.invoice_app_receipt_entry(ar.store_id, ar.entry_id); end if;
  v_app := case when ar.store_id is null or v_now is null or coalesce(v_now->>'_deleted', '') in ('true', '1') then 'app_entry_deleted'
   when v_now ? 'dup' or v_now->>'driveFileId' is distinct from f.drive_file_id then 'app_superseded' end;
 end if;
 v_why := case
  when o.stop_requested_at is not null then 'recon_cancelled'
  when not coalesce((q->>'enabled')::boolean, false) then 'qb_off'
  when coalesce(q->>'route', '') <> 'invoice-intake' then 'route_changed'
  when o.to_address is distinct from q->>'to' then 'to_changed'
  when f.source <> 'app' and not coalesce(f.drive_created_at >= public.invoice_qb_since_at(), false) then 'before_since'
  -- アプリのレシート（20261231110000・Moto 2026-12-09「登録したらすぐ送る」）は読まず・反映せずに送る（archived）。ほかは反映したものだけ
  when f.intake_status <> case when f.source = 'app' then 'archived' else 'posted' end then 'not_posted'
  when v_app is not null then v_app
  when o.parts is null and f.current_sha256 is distinct from o.sha256 then 'content_changed'
  when o.parts is not null and m.head_file is null then 'merge_changed'
  when o.parts is not null and m.why = 'part_changed' then 'content_changed'
  when o.parts is not null and m.composite is distinct from o.sha256 then 'merge_changed'
  when public.invoice_rename_waiting(f.id) then 'rename_waiting'
  when o.parts is not null and m.why is not null then m.why
  when g.id is null or g.status is distinct from 'ok' or g.refresh_token is null then 'gmail_not_ok'
  when g.account is null or lower(g.account) <> lower(coalesce(q->>'from','')) then 'sender_mismatch'
 end;
 if v_why is not null then return jsonb_build_object('ok', false, 'why', v_why); end if;
 return jsonb_build_object('ok', true, 'to', o.to_address, 'from', g.account, 'attempt_key', o.attempt_key, 'sha256', o.sha256,
  'reserved_at', o.reserved_at, 'file', jsonb_build_object('id', f.id, 'drive_file_id', f.drive_file_id, 'current_name', f.current_name, 'mime_type', f.mime_type,
   'size', (select v.size_bytes from public.invoice_file_versions v where v.file_id=f.id and v.sha256=o.sha256 limit 1)),
  -- the pages, in the order they are joined into one PDF (each one's content is checked against its sha256 before joining)
  'parts', (select jsonb_agg(jsonb_build_object('file_id', pf.id, 'drive_file_id', pf.drive_file_id, 'current_name', pf.current_name, 'mime_type', pf.mime_type,
     'sha256', e->>'sha256', 'part_no', (e->>'part_no')::int) order by (e->>'part_no')::int, pf.id)
   from jsonb_array_elements(o.parts) e join public.invoice_files pf on pf.id=(e->>'file_id')::uuid));
end $$;

create or replace function public.invoice_qb_content_changed(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare o public.invoice_qb_outbox; f public.invoice_files;
begin
 select * into o from public.invoice_qb_outbox where id=(p->>'id')::uuid for update;
 if o.id is null or o.state <> 'sending' or o.reserved_by is distinct from p->>'owner' then return jsonb_build_object('ok', false); end if;
 if p->>'why' in ('merge_changed', 'part_already_sent') then
  update public.invoice_qb_outbox set state='cancelled', last_error=p->>'why', next_at=null, updated_at=now() where id=o.id;
  perform public.invoice_event(null, o.file_id, 'worker', 'qb_' || (p->>'why'), jsonb_build_object('outbox_id', o.id));
  return jsonb_build_object('ok', true);
 end if;
 update public.invoice_qb_outbox set state='cancelled', last_error='content_changed', next_at=null, updated_at=now() where id=o.id;
 update public.invoice_files set drive_checked_at=null where id=o.file_id returning * into f;
 update public.invoice_files set drive_checked_at=null
 where o.parts is not null and id in (select (e->>'file_id')::uuid from jsonb_array_elements(o.parts) e);
 perform public.invoice_event(null, o.file_id, 'worker', 'qb_content_changed', jsonb_build_object('outbox_id', o.id));
 perform public.invoice_qb_alert_put(jsonb_build_object('kind', 'content_changed', 'key', 'content_changed:' || o.id,
  'data', jsonb_build_object('name', f.current_name, 'store', f.store_id, 'store_label', (select s.label from public.invoice_stores s where s.store_id=f.store_id), 'outbox_id', o.id, 'drive_file_id', f.drive_file_id)));
 return jsonb_build_object('ok', true);
end $$;

create or replace function public.invoice_qb_has_due(p jsonb) returns boolean
language sql stable security invoker set search_path=public,pg_temp as $$
 select coalesce(public.invoice_setting('qb')->>'route', '') = 'invoice-intake'
  and exists(select 1 from public.invoice_gmail_auth where id=1 and status='ok' and refresh_token is not null)
  and exists(select 1 from public.invoice_qb_outbox where route='invoice-intake' and state in ('pending','error') and (next_at is null or next_at<=now()) and attempts < 5);
$$;

create or replace function public.invoice_qb_reserve(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare o public.invoice_qb_outbox;
begin
 update public.invoice_qb_outbox set state='sending', attempts=attempts+1, reserved_by=p->>'owner', reserved_at=now(), updated_at=now()
 where id=(select id from public.invoice_qb_outbox where state in ('pending','error') and (next_at is null or next_at<=now())
            and attempts < 5 and route='invoice-intake' order by created_at limit 1 for update skip locked)
 returning * into o;
 return case when o.id is null then null else to_jsonb(o) end;
end $$;

create or replace function public.invoice_qb_status(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid;
begin
 if coalesce(p->>'monitor', '') <> 'true' then perform public.invoice_require(actor, array['ceo','gm','office','office_crew']); end if;
 return jsonb_build_object(
  'counts', (select coalesce(jsonb_object_agg(r, s), '{}') from (select route r, jsonb_object_agg(state, n) s from (
     select route, state, count(*) n from public.invoice_qb_outbox where state <> 'cancelled' or last_error = 'content_changed' group by route, state) a group by route) b),
  'stopped', (select count(*) from public.invoice_qb_outbox where route='invoice-intake' and state='error' and attempts >= 5),
  'waiting_30', (select count(*) from public.invoice_qb_outbox where route='invoice-intake' and state in ('pending','error') and attempts < 5 and created_at < now() - interval '30 minutes'),
  'external_waiting', (select count(*) from public.invoice_qb_outbox where route='external' and state in ('pending','error','sending') and attempts < 5),
  'oldest_waiting', (select min(created_at) from public.invoice_qb_outbox where route='invoice-intake' and state in ('pending','error','sending') and attempts < 5),
  'rows', (select coalesce(jsonb_agg(to_jsonb(x) order by x.updated_at desc), '[]') from (
     select o.id, o.route, o.state, o.attempts, o.next_at, o.last_error, o.message_id, o.created_at, o.reserved_at, o.sent_at, o.updated_at, o.result,
      f.store_id, f.current_name, f.drive_file_id, f.renamed_at, (select max(d.posted_at) from public.invoice_docs d where d.file_id=f.id and d.status='posted') posted_at
     from public.invoice_qb_outbox o join public.invoice_files f on f.id=o.file_id
     where o.state <> 'cancelled' or o.last_error = 'content_changed'
     order by o.updated_at desc limit least(coalesce((p->>'limit')::int, 40), 100)) x),
  -- What needs a person (unknown, or this system's row that used its five tries), oldest first, apart from the recent rows: an old
  -- one is never pushed out of sight by newer sends.
  'open_total', (select count(*) from public.invoice_qb_outbox where state='unknown' or (route='invoice-intake' and state='error' and attempts >= 5)),
  'open', (select coalesce(jsonb_agg(to_jsonb(x) order by x.updated_at), '[]') from (
     select o.id, o.route, o.state, o.attempts, o.next_at, o.last_error, o.message_id, o.created_at, o.reserved_at, o.sent_at, o.updated_at, o.result,
      f.store_id, f.current_name, f.drive_file_id, f.renamed_at, (select max(d.posted_at) from public.invoice_docs d where d.file_id=f.id and d.status='posted') posted_at
     from public.invoice_qb_outbox o join public.invoice_files f on f.id=o.file_id
     where o.state='unknown' or (o.route='invoice-intake' and o.state='error' and o.attempts >= 5)
     order by o.updated_at limit 100) x),
  'notices_failed', (select count(*) from public.invoice_qb_alerts where created_at > now() - interval '7 days' and (email_state='failed' or line_state='failed')),
  'gmail', public.invoice_gmail_public('{}'::jsonb),
  'qb', public.invoice_setting('qb'),
  'notify', public.invoice_setting('qb_notify'));
end $$;

create or replace function public.invoice_qb_doc_states(p jsonb) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid; q jsonb := public.invoice_setting('qb'); res jsonb := '{}'::jsonb; v_id text;
 d public.invoice_docs; h public.invoice_docs; o public.invoice_qb_outbox; m record; shas text[]; v_last text; v_cid uuid; rd jsonb;
begin
 perform public.invoice_require(actor, array['ceo','gm','office','office_crew']);
 if jsonb_typeof(p->'doc_ids') is distinct from 'array' or jsonb_array_length(p->'doc_ids') > 200 then raise exception 'bad_value'; end if;
 for v_id in select distinct x from jsonb_array_elements_text(p->'doc_ids') x where x ~ '^[0-9a-fA-F-]{36}$' loop
  select * into d from public.invoice_docs where id=v_id::uuid;
  if d.id is null then continue; end if;
  select * into h from public.invoice_docs where id=coalesce(d.merged_into, d.id);
  shas := array(select x.sha256 from public.invoice_docs x where x.id=h.id or x.merged_into=h.id);
  m := null;
  select * into m from public.invoice_qb_merges_of(array[h.file_id]) x where x.head_doc=h.id;
  o := null;
  select * into o from public.invoice_qb_outbox ob where ob.to_address=q->>'to' and ob.state<>'cancelled'
   and ob.sha256 = coalesce(m.composite, h.sha256) order by ob.created_at desc limit 1;
  -- an invoice of several originals every page of which is in QuickBooks already (by hand, or in an earlier send)
  if o.id is null and array_length(shas, 1) > 1 and not exists(select 1 from unnest(shas) z
       where not exists(select 1 from public.invoice_qb_outbox ob where ob.state='sent' and ob.to_address=q->>'to' and ob.sha256=z)
        and not exists(select 1 from public.invoice_qb_outbox ob where ob.parts is not null and ob.state='sent' and ob.to_address=q->>'to'
         and ob.parts @> jsonb_build_array(jsonb_build_object('sha256', z)))) then
   select * into o from public.invoice_qb_outbox ob where ob.state='sent' and ob.to_address=q->>'to'
    and ob.id in (select x.id from public.invoice_qb_outbox x where x.sha256 = any(shas)
     union select x.id from unnest(shas) z join public.invoice_qb_outbox x on x.parts @> jsonb_build_array(jsonb_build_object('sha256', z)) where x.parts is not null)
   order by ob.sent_at desc nulls last limit 1;
  end if;
  if o.id is null then
   select ob.id, ob.last_error into v_cid, v_last from public.invoice_qb_outbox ob where ob.to_address=q->>'to' and ob.sha256 = coalesce(m.composite, h.sha256)
    and ob.state='cancelled' order by ob.updated_at desc limit 1;
   rd := public.invoice_qb_ready(h.file_id);
   -- can_retry: 「もう一度送る」 would wait it again now (the same rule as invoice_qb_retry; the screen shows the button only then)
   res := res || jsonb_build_object(d.id::text, jsonb_build_object('state', 'not_sent', 'why', coalesce(v_last, rd->>'why'),
     'cancelled', v_last is not null, 'cancelled_id', v_cid, 'pages', coalesce(array_length(shas, 1), 1),
     'can_retry', coalesce(v_last in ('content_changed','merge_changed','recon_cancelled') and not (rd ? 'why')
       and (v_last <> 'recon_cancelled' or h.recon_status = 'reconciled'), false)));
  else
   res := res || jsonb_build_object(d.id::text, jsonb_build_object('id', o.id,
     'state', case o.state when 'pending' then 'queued' when 'sending' then 'sending' when 'sent' then 'sent' when 'error' then 'failed' else o.state end,
     'manual', o.route = 'manual', 'combined', o.parts is not null, 'attempts', o.attempts, 'stopped', o.state = 'error' and o.attempts >= 5,
     'last_error', o.last_error, 'sent_at', o.sent_at, 'next_at', o.next_at, 'pages', coalesce(array_length(shas, 1), 1),
     'route', o.route, 'can_retry', o.state = 'error' and o.route = 'invoice-intake', 'stop_requested', o.stop_requested_at is not null));
  end if;
 end loop;
 return jsonb_build_object('enabled', coalesce((q->>'enabled')::boolean, false), 'route', q->>'route', 'states', res);
end $$;

create or replace function public.invoice_qb_result(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare o public.invoice_qb_outbox; s text := p->>'state';
begin
 if s not in ('sent','error','unknown','pending') then raise exception 'bad_state'; end if;
 select * into o from public.invoice_qb_outbox where id=(p->>'id')::uuid for update;
 if o.id is null then raise exception 'not_found'; end if;
 -- A person (accounting, 事務Crew, GM, CEO) may only settle an unknown result after checking the sender's records.
 if nullif(p->>'actor','') is not null and p->>'actor' <> 'external' then
  perform public.invoice_require((p->>'actor')::uuid, array['ceo','gm','office','office_crew']);
  if o.state <> 'unknown' or s not in ('sent','pending') then raise exception 'invalid_state'; end if;
 end if;
 -- The external sender may only report on its own rows, and only after reserving them.
 if p->>'actor' = 'external' and (o.route <> 'external' or o.state not in ('sending','unknown') or s = 'pending') then raise exception 'invalid_state'; end if;
 if s='pending' then
  -- Only a person who checked the sender's records may re-queue an unknown send.
  if o.state<>'unknown' then raise exception 'invalid_state'; end if;
  perform public.invoice_require(nullif(p->>'actor','')::uuid, array['ceo','gm','office','office_crew']);
 end if;
 if o.state='sent' then return jsonb_build_object('ok', true, 'state', 'sent'); end if;
 if o.stop_requested_at is not null and s in ('error','pending') then
  update public.invoice_qb_outbox set state='cancelled', last_error='recon_cancelled', next_at=null, reserved_by=null, reserved_at=null,
   result=coalesce(p->'result', result),
   -- stopped before sending (send_context said recon_cancelled): not a try
   attempts=case when s='pending' then least(attempts, 4) when p->>'error' = 'recon_cancelled' then greatest(attempts-1, 0) else attempts end,
   updated_at=now()
  where id=o.id;
  perform public.invoice_event(null, o.file_id, coalesce(p->>'actor','worker'), 'qb_cancelled',
   jsonb_build_object('why', 'recon_cancelled', 'outbox_id', o.id, 'state', s, 'error', left(p->>'error',300)));
  return jsonb_build_object('ok', true, 'state', 'cancelled', 'why', 'recon_cancelled');
 end if;
 update public.invoice_qb_outbox set state=s, sent_at=case when s='sent' then now() else sent_at end,
  message_id=coalesce(p->>'message_id', message_id), result=coalesce(p->'result', result), last_error=left(p->>'error',300),
  next_at=case when s='error' then now() + make_interval(mins => least(720, 15 * power(2, least(attempts,5))::int)) end,
  -- a person who checked the sent mail and sends again gives one more try (no more): a row that had used its five would wait forever
  attempts=case when s='pending' then least(attempts, 4) else attempts end, updated_at=now()
 where id=o.id;
 perform public.invoice_event(null, o.file_id, coalesce(p->>'actor','worker'), 'qb_'||s, jsonb_build_object('message_id', p->>'message_id', 'error', left(p->>'error',300)));
 return jsonb_build_object('ok', true, 'state', s);
end $$;

create or replace function public.invoice_qb_alert_scan(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare rs timestamptz; v_n int := 0; r record; v_day text := to_char(now() at time zone 'Pacific/Honolulu', 'YYYY-MM-DD');
 w30 int; unk int; stp int; ext int;
begin
 begin rs := nullif(public.invoice_setting('qb')->>'route_since', '')::timestamptz; exception when others then rs := null; end;
 if rs is null then return jsonb_build_object('made', 0); end if;
 perform pg_advisory_xact_lock(hashtext('invoice_qb_alert_scan'));
 for r in select o.id, o.sent_at, o.created_at, o.reserved_at, o.message_id, f.current_name, f.store_id, f.renamed_at,
   (select max(d.posted_at) from public.invoice_docs d where d.file_id=f.id and d.status='posted') posted_at
  from public.invoice_qb_outbox o join public.invoice_files f on f.id=o.file_id
  where o.route='invoice-intake' and o.state='sent' and o.sent_at >= rs and o.result->>'via' = 'gmail' order by o.sent_at limit 1 loop
  if public.invoice_qb_alert_put(jsonb_build_object('kind', 'first_sent', 'key', 'first_sent:' || rs::text, 'data', jsonb_build_object('name', r.current_name, 'store', r.store_id, 'store_label', (select s.label from public.invoice_stores s where s.store_id=r.store_id),
     'posted_at', r.posted_at, 'renamed_at', r.renamed_at, 'queued_at', r.created_at, 'started_at', r.reserved_at, 'sent_at', r.sent_at, 'message_id', r.message_id))) then v_n := v_n + 1; end if;
 end loop;
 -- Each kind leaves out what was already told before taking 20, so the next scan goes on to what is not told yet.
 -- unknown: once per unknown (the try, and how many times a person sent it again: a resend can end unknown at the same try).
 for r in select o.id, o.route, o.attempts, o.last_error, o.updated_at, f.current_name, f.store_id, k.key from public.invoice_qb_outbox o join public.invoice_files f on f.id=o.file_id
  cross join lateral (select 'unknown:' || o.id || ':' || o.attempts || ':'
     || (select count(*) from public.invoice_events e where e.file_id = o.file_id and e.kind = 'qb_pending') as key) k
  where o.state='unknown' and o.updated_at >= rs and not exists(select 1 from public.invoice_qb_alerts a where a.key = k.key) order by o.updated_at limit 20 loop
  if public.invoice_qb_alert_put(jsonb_build_object('kind', 'unknown', 'key', r.key, 'data', jsonb_build_object('name', r.current_name,
     'store', r.store_id, 'store_label', (select s.label from public.invoice_stores s where s.store_id=r.store_id), 'outbox_id', r.id, 'route', r.route, 'error', r.last_error, 'at', r.updated_at))) then v_n := v_n + 1; end if;
 end loop;
 for r in select o.id, o.route, o.attempts, o.last_error, o.updated_at, f.current_name, f.store_id from public.invoice_qb_outbox o join public.invoice_files f on f.id=o.file_id
  where o.state='error' and o.attempts >= 5 and o.updated_at >= rs and not exists(select 1 from public.invoice_qb_alerts a where a.key = 'error_final:' || o.id)
  order by o.updated_at limit 20 loop
  if public.invoice_qb_alert_put(jsonb_build_object('kind', 'error_final', 'key', 'error_final:' || r.id, 'data', jsonb_build_object('name', r.current_name,
     'store', r.store_id, 'store_label', (select s.label from public.invoice_stores s where s.store_id=r.store_id), 'outbox_id', r.id, 'route', r.route, 'error', r.last_error, 'attempts', r.attempts, 'at', r.updated_at))) then v_n := v_n + 1; end if;
 end loop;
 for r in select f.id, f.current_name, f.store_id, f.intake_status, f.last_error, f.updated_at from public.invoice_files f
  where ((f.intake_status = 'error' and f.attempts >= 3) or f.intake_status = 'unsupported') and f.updated_at >= rs
   and not exists(select 1 from public.invoice_qb_alerts a where a.key = 'intake_error:' || f.id || ':' || f.intake_status) order by f.updated_at limit 20 loop
  if public.invoice_qb_alert_put(jsonb_build_object('kind', 'intake_error', 'key', 'intake_error:' || r.id || ':' || r.intake_status, 'data', jsonb_build_object('name', r.current_name,
     'store', r.store_id, 'store_label', (select s.label from public.invoice_stores s where s.store_id=r.store_id), 'status', r.intake_status, 'error', left(r.last_error, 120), 'at', r.updated_at))) then v_n := v_n + 1; end if;
 end loop;
 for r in select f.id, f.current_name, f.store_id, f.rename_error, f.updated_at from public.invoice_files f
  where f.rename_state = 'error' and f.rename_attempts >= 3 and f.updated_at >= rs
   and not exists(select 1 from public.invoice_qb_alerts a where a.key = 'rename_error:' || f.id) order by f.updated_at limit 20 loop
  if public.invoice_qb_alert_put(jsonb_build_object('kind', 'rename_error', 'key', 'rename_error:' || r.id, 'data', jsonb_build_object('name', r.current_name,
     'store', r.store_id, 'store_label', (select s.label from public.invoice_stores s where s.store_id=r.store_id), 'error', left(r.rename_error, 120), 'at', r.updated_at))) then v_n := v_n + 1; end if;
 end loop;
 select count(*) into w30 from public.invoice_qb_outbox where route='invoice-intake' and state in ('pending','error') and attempts < 5 and created_at < now() - interval '30 minutes' and created_at >= rs;
 select count(*) into unk from public.invoice_qb_outbox where state='unknown' and updated_at < now() - interval '12 hours' and updated_at >= rs;
 select count(*) into stp from public.invoice_qb_outbox where state='error' and attempts >= 5 and updated_at < now() - interval '12 hours' and updated_at >= rs;
 select count(*) into ext from public.invoice_qb_outbox where route='external' and state in ('pending','error','sending') and attempts < 5 and created_at < now() - interval '3 hours';
 if w30 + unk + stp + ext > 0 then
  if public.invoice_qb_alert_put(jsonb_build_object('kind', 'backlog', 'key', 'backlog:' || v_day, 'data', jsonb_build_object('waiting', w30, 'unknown', unk, 'stopped', stp,
     'external', ext, 'oldest', (select min(created_at) from public.invoice_qb_outbox where route='invoice-intake' and state in ('pending','error') and attempts < 5),
     'gmail', (select status from public.invoice_gmail_auth where id=1)))) then v_n := v_n + 1; end if;
 end if;
 return jsonb_build_object('made', v_n);
end $$;

create or replace function public.invoice_settings_save(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare actor uuid := nullif(p->>'actor','')::uuid; k text := p->>'key'; v jsonb := p->'value'; cur jsonb;
 g_status text; g_token text; g_account text; g_scopes text[]; g_check jsonb;
begin
 perform public.invoice_require(actor, array['ceo','gm']);
 if k not in ('mode','rules','qb','qb_external','qb_notify') then raise exception 'bad_key'; end if;
 if jsonb_typeof(v) is distinct from 'object' then raise exception 'bad_value'; end if;
 if k = 'qb_external' and (select count(*) from jsonb_object_keys(v) x where x <> 'enabled') > 0 then raise exception 'field_not_editable'; end if;
 -- Where the notices go (UI案56 decision 1): three switches and nothing else.
 if k = 'qb_notify' and ((select count(*) from jsonb_object_keys(v) x where x not in ('app','email','line')) > 0
    or exists(select 1 from jsonb_each(v) e where jsonb_typeof(e.value) <> 'boolean')) then raise exception 'bad_value'; end if;
 cur := public.invoice_setting(k);
 if k='rules' then
  if (v ? 'price_jump_pct') and not ((v->>'price_jump_pct')::numeric between 1 and 100) then raise exception 'bad_value'; end if;
  if (v ? 'total_tolerance_cents') and not ((v->>'total_tolerance_cents')::int between 0 and 100) then raise exception 'bad_value'; end if;
  if (v ? 'closed_through') and v->>'closed_through' is not null and (v->>'closed_through') !~ '^\d{4}-\d{2}$' then raise exception 'bad_value'; end if;
 end if;
 if k='qb' and (v ? 'route') and v->>'route' is not null and v->>'route' not in ('invoice-intake','external') then raise exception 'bad_value'; end if;
 if k='qb' and (v ? 'to') then raise exception 'field_not_editable'; end if;
 -- The sender (set once by SQL) and the moment this system took over are never set from a screen.
 if k='qb' and ((v ? 'from') or (v ? 'route_since')) then raise exception 'field_not_editable'; end if;
 -- This system sends only from the Gmail of qb.from, connected with both scopes (sending, and reading the sent mail), checked
 -- (確かめる) after connecting, and, when an original had been sent before, found again in the sent mail by the same search.
 if k='qb' and v->>'route' = 'invoice-intake' and coalesce(cur->>'route','') <> 'invoice-intake' then
  select status, refresh_token, account, scopes, check_result into g_status, g_token, g_account, g_scopes, g_check from public.invoice_gmail_auth where id=1;
  if g_status is distinct from 'ok' or g_token is null or nullif(cur->>'from','') is null or lower(coalesce(g_account,'')) <> lower(cur->>'from')
     or not coalesce(g_scopes @> array['https://www.googleapis.com/auth/gmail.send','https://www.googleapis.com/auth/gmail.readonly'], false)
     or coalesce(g_check->>'ok', '') <> 'true'
     or (coalesce(g_check->'history_probe'->>'tried', '') = 'true' and coalesce(g_check->'history_probe'->>'found', '') <> 'true') then
   raise exception 'gmail_not_ready';
  end if;
  v := v || jsonb_build_object('route_since', now());
 end if;
 -- qb.since: a Hawaii date, or the moment (with its offset) the forwarding switched to this ledger (Moto 2026-10-12).
 if k='qb' and (v ? 'since') then
  if not (jsonb_typeof(v->'since')='string' and ((v->>'since') ~ '^\d{4}-\d{2}-\d{2}$'
     or (v->>'since') ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$')) then raise exception 'bad_value'; end if;
  begin perform (v->>'since')::timestamptz; exception when others then raise exception 'bad_value'; end;
 end if;
 -- Renaming after posting (Moto 2026-10-12). rename_since is set here each time renaming is turned on (from off), so
 -- originals posted before, or while it was off, keep their names; nobody sets it by hand.
 if k='mode' and (v ? 'rename_since') then raise exception 'field_not_editable'; end if;
 if k='mode' and (v ? 'rename') and jsonb_typeof(v->'rename') <> 'boolean' then raise exception 'bad_value'; end if;
 if k='mode' and v->>'rename' = 'true' and coalesce(cur->>'rename', 'false') <> 'true' then v := v || jsonb_build_object('rename_since', now()); end if;
 insert into public.invoice_settings(key, value, updated_by) values(k, cur || v, actor::text)
 on conflict(key) do update set value=excluded.value, updated_at=now(), updated_by=excluded.updated_by;
 -- Keys (qb_external) are never written to the history or returned to a screen.
 perform public.invoice_event(null, null, actor::text, 'settings_'||k, jsonb_build_object('old', cur - 'key', 'new', (cur || v) - 'key'));
 return public.invoice_setting(k) - 'key';
end $$;

create or replace function public.invoice_worker_context(p jsonb) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select jsonb_build_object(
  'settings', jsonb_build_object('mode', public.invoice_setting('mode'), 'rules', public.invoice_setting('rules'), 'qb', public.invoice_setting('qb')),
  'stores', (select coalesce(jsonb_agg(to_jsonb(s) order by s.store_id), '[]') from public.invoice_stores s where s.active),
  'all_stores', (select coalesce(jsonb_agg(to_jsonb(s) order by s.store_id), '[]') from public.invoice_stores s),
  'vendors', (select coalesce(jsonb_agg(to_jsonb(v)), '[]') from public.invoice_vendor_rules v),
  -- the links in use (a link taken back is kept as a record only, 2026-10-18)
  'maps', (select coalesce(jsonb_agg(to_jsonb(m)), '[]') from public.invoice_item_maps m where m.retired_at is null));
$$;

-- 価格変動アラートの行：書く形に戻す（次に単価の比較を作るときに行ができる）
create or replace function public.invoice_price_compare_publish(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare v_j jsonb; v_a jsonb; v_h text; v_old text; v_now timestamptz := now();
begin
 perform pg_advisory_xact_lock(hashtext('invoice_price_compare_publish'));
 -- Stopped with the purchase summary (db/invoice-purchase-stop.sql): the app is told so and shows nothing from it.
 if coalesce((public.invoice_setting('purchase')->>'off')::boolean, false) then
  v_j := jsonb_build_object('v', 1, 'off', true); v_a := v_j;
 else
  v_j := public.invoice_price_compare_data();
  v_a := jsonb_build_object('v', 1, 'stats', v_j->'stats', 'groups', coalesce((select jsonb_agg(g - 'obs' order by g->>'d' desc, g->>'k')
    from jsonb_array_elements(v_j->'groups') g
    where g->>'st' in ('up','down','check_jump') and (g->>'d')::date >= (v_now at time zone 'Pacific/Honolulu')::date - 30), '[]'::jsonb));
 end if;
 v_h := md5(v_j::text);
 select a.value->>'hash' into v_old from public.app_state a where a.key='invoice_purchase_prices';
 if v_old is not distinct from v_h and not coalesce((p->>'force')::boolean, false)
    and exists(select 1 from public.app_state a where a.key='invoice_purchase_prices_alerts') then
  return jsonb_build_object('ok', true, 'changed', false);
 end if;
 insert into public.app_state(key, value, updated_at) values('invoice_purchase_prices', v_j || jsonb_build_object('hash', v_h, 'generated_at', v_now), v_now)
 on conflict(key) do update set value=excluded.value, updated_at=excluded.updated_at;
 insert into public.app_state(key, value, updated_at) values('invoice_purchase_prices_alerts', v_a || jsonb_build_object('hash', v_h, 'generated_at', v_now), v_now)
 on conflict(key) do update set value=excluded.value, updated_at=excluded.updated_at;
 return jsonb_build_object('ok', true, 'changed', true);
end $$;
