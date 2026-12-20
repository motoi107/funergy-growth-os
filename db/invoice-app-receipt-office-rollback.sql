-- 戻す：OFFICE と店舗の指定なしのレシートを送る直し（20270106090000_invoice_app_receipt_office.sql）を外し、20261231110000 の
-- invoice_app_receipt_put と invoice_app_receipt_sent_notice に戻す。記録（invoice_app_receipts・invoice_files・QuickBooks の台帳）は残す。
-- 戻しても、台帳に積んだ分は今のままでは止まらない（Codex 2026-12-19 #292 P2）。そこで、前の決まりでは送らないもの（店舗の指定なし・
-- 店の名前と違うフォルダの写真＝OFFICE など）のうち、まだ送っていないものを止めて照合待ちにする。ほかの店の送信は止めない：
--  * 待っている・失敗してやり直し待ち（pending・error）：送らずに外し（cancelled 'held'）、そのレシートを照合待ち（held 'office_rollback'）に。
--    照合のあと「送っていない」なら台帳に戻して送る（invoice_app_receipt_reconcile 'not_sent'）・「手で送った」なら送らない。
--  * 送信中（sending）・結果不明（unknown）：止める合図（stop_requested_at）。まだ送っていなければ送らずに外れ（cancelled 'recon_cancelled'）、
--    もう送っていれば送信済みになる。結果不明は、送ったと分かるまで送り直さない（人が「送っていない」とすると外れる）。そのレシートは照合を
--    待つ印を付けて一覧に出す（reconcile 'stop'・Codex 2026-12-20 #292 P2）。決まったあと、送らずに外れたものは「送っていない」で台帳に戻して
--    送れる（invoice_app_receipt_reconcile 'not_sent'）。送ったもの・まだ分からないものは送り直さない。
--  * 送信済み（sent）：そのまま（もう届いている）。
-- 最後に、止めたもの・止める合図を付けたもの・ほかの照合待ちを一覧で出す（店・番号・Drive の写真・台帳の状態だけ。名前や金額は出さない）。
-- 戻したあと、OFFICE のレシートはまた止まり（other_store_upload・経理に 1 回知らせ）、店舗の指定なしのレシートはまた送らない。
-- 照合待ち（held）のレシートは、戻したあとも自動では送らない（照合の関数 invoice_app_receipt_reconcile は残す）。
-- どちらかの関数がこの 2 つの版のどちらでもなければ、何も変えずに止まる。2 回流しても同じ。
do $$ declare v text; w text; begin
 select md5(prosrc) into v from pg_proc where oid = to_regprocedure('public.invoice_app_receipt_put(jsonb)');
 select md5(prosrc) into w from pg_proc where oid = to_regprocedure('public.invoice_app_receipt_sent_notice(uuid)');
 if v is null or w is null or v not in ('9910e483035899cdf2be787e52cd63f4', 'e6a1297b543bd8fdd263736eba89ab3d') or w not in ('295e64d80c5c8e12e28a10cf3558f7ce', '2f16fe79104cbe97fbf90997b2eb3ec0') then
  raise exception 'invoice_app_receipt_put / invoice_app_receipt_sent_notice が想定と違う（%・%）。何も変えずに止めた', v, w;
 end if;
end $$;

-- 前の決まりでは送らないもので、まだ送っていないものを止める（ほかの店は止めない）。一覧のための一時の表（この接続の中だけ）
create temp table if not exists office_rollback_list(store_id text, entry_id text, drive_file_id text, outbox_state text, done text);
truncate office_rollback_list;
do $$ declare r record; v_label text; v_sname text; v_folder text; v_old boolean; o public.invoice_qb_outbox; begin
 perform pg_advisory_xact_lock(hashtext('invoice_app_receipt'));
 for r in select e.* from public.invoice_app_receipts e where e.state = 'queued' and e.outbox_id is not null loop
  -- 前の決まり（20261231110000）：店が空でなく、写真のフォルダが取り込みの label か店舗マスターの名前（アプリの決まりで変えたもの）
  select label into v_label from public.invoice_stores where store_id = r.store_id;
  v_sname := null; v_folder := null;
  if to_regclass('public.stores') is not null then
   execute 'select name from public.stores where id = $1' into v_sname using r.store_id;
   v_folder := coalesce(nullif(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(coalesce(v_sname, ''), '[/\\]', ' ', 'g'),
    '^\s+|\s+$', '', 'g'), '\s+', '_', 'g'), '[^A-Za-z0-9_-]', '', 'g'), '_+', '_', 'g'), ''), case when v_sname is not null then 'store' end);
  end if;
  v_old := r.store_id <> '' and (split_part(coalesce(r.image_path, ''), '/', 1) = v_label or split_part(coalesce(r.image_path, ''), '/', 1) = v_folder);
  if v_old then continue; end if;
  select * into o from public.invoice_qb_outbox where id = r.outbox_id for update;
  if o.state in ('pending', 'error') then
   update public.invoice_qb_outbox set state = 'cancelled', last_error = 'held', next_at = null, reserved_by = null, reserved_at = null, updated_at = now() where id = o.id;
   update public.invoice_app_receipts set state = 'held', why = 'office_rollback', next_at = null,
    reconcile = coalesce(reconcile, '[]'::jsonb) || jsonb_build_array(jsonb_build_object('decision', 'hold', 'by', 'rollback', 'at', now(), 'why_before', r.why,
     'outbox_id', o.id, 'outbox_state', o.state)),
    updated_at = now()
   where store_id = r.store_id and entry_id = r.entry_id and drive_file_id = r.drive_file_id;
   perform public.invoice_event(null, r.file_id, 'system', 'app_receipt_held', jsonb_build_object('store', r.store_id, 'entry', r.entry_id, 'why', 'office_rollback', 'outbox_state', o.state));
   insert into office_rollback_list values (r.store_id, r.entry_id, r.drive_file_id, o.state, '止めて照合待ちに（送っていない）');
  elsif o.state in ('sending', 'unknown') and not exists(select 1 from jsonb_array_elements(coalesce(r.reconcile, '[]'::jsonb)) x
     where x->>'decision' in ('stop', 'unknown') and x->>'outbox_id' = o.id::text) then
   -- (Codex 2026-12-20 #292 P2) asked to stop, and the receipt waits for a person on its row: once the ledger shows it stopped (cancelled),
   -- it can be found not sent and go; one that went, or is not known yet, is not sent again
   update public.invoice_qb_outbox set stop_requested_at = coalesce(stop_requested_at, now()), updated_at = now() where id = o.id;
   update public.invoice_app_receipts set reconcile = coalesce(reconcile, '[]'::jsonb) || jsonb_build_array(jsonb_build_object('decision', 'stop', 'by', 'rollback',
     'at', now(), 'why', r.why, 'why_before', r.why, 'outbox_id', o.id, 'outbox_state', o.state)), updated_at = now()
   where store_id = r.store_id and entry_id = r.entry_id and drive_file_id = r.drive_file_id;
   perform public.invoice_event(null, r.file_id, 'system', 'app_receipt_stop_requested', jsonb_build_object('store', r.store_id, 'entry', r.entry_id, 'why', 'office_rollback',
    'outbox_state', o.state));
   insert into office_rollback_list values (r.store_id, r.entry_id, r.drive_file_id, o.state, case when o.state = 'sending'
    then '送信中：止める合図（送っていなければ外れる・送っていれば送信済み）。決まってから照合'
    else '結果不明：止める合図（送ったと分かるまで送り直さない）。Invoice取込で Gmail の送信済みを調べてから照合' end);
  end if;
 end loop;
 -- ほかの照合待ちも一覧に出す（前に戻したときに止めたもの・入れたときに止めたもの・写真の置き場所が違うもの・送ったかを確かめるもの）。
 -- 戻したあとも自動では送らない
 insert into office_rollback_list select e.store_id, e.entry_id, e.drive_file_id, coalesce(o2.state, '—'),
   case when o2.state = 'sending' then '送信中：止める合図を付けた。決まってから照合'
    when o2.state = 'unknown' then '結果不明：送ったと分かるまで送り直さない。Gmail の送信済みを調べてから照合'
    when o2.state = 'sent' then '送った：経理も手で送っていたら二重（4_照合の結果_ひな形.sql で決める）'
    when o2.state = 'cancelled' and o2.last_error = 'recon_cancelled' and e.state = 'queued' then '止めた（送る前に外れた・送っていない）：経理と照合して 4_照合の結果_ひな形.sql で決める'
    else '照合待ち' || coalesce('（' || e.why || '）', '（送る待ちから外した）') || '：経理と照合して 4_照合の結果_ひな形.sql で決める' end
  from public.invoice_app_receipts e left join public.invoice_qb_outbox o2 on o2.id = e.outbox_id
  where (e.state = 'held' or (e.state = 'queued' and (select x->>'decision' from jsonb_array_elements(coalesce(e.reconcile, '[]'::jsonb)) with ordinality t(x, n)
     order by n desc limit 1) in ('stop', 'check', 'unknown')))
   and not exists(select 1 from office_rollback_list l where l.store_id = e.store_id and l.entry_id = e.entry_id and l.drive_file_id = e.drive_file_id);
end $$;


create or replace function public.invoice_app_receipt_put(p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare s jsonb := public.invoice_setting('app_receipt_qb'); q jsonb := public.invoice_setting('qb'); r public.invoice_app_receipts;
 f public.invoice_files; o public.invoice_qb_outbox; x jsonb; v_entry text := p->>'entry_id'; v_drive text := p->>'drive_file_id'; v_store text := p->>'store_id';
 v_path text := nullif(p->>'image_path', ''); v_sha text := nullif(p->>'sha256', ''); v_skip text := nullif(p->>'skip', ''); v_retry text := nullif(p->>'retry', '');
 v_reg timestamptz; v_why text; v_label text; v_sname text; v_sfolder text; v_obj_at timestamptz; v_found boolean := false; v_refs bigint; v_prev text;
 v_fix boolean := false; k text; v_note jsonb; v_row jsonb := jsonb_build_object('store_id', p->>'store_id', 'entry_id', p->>'entry_id', 'drive_file_id', p->>'drive_file_id');
 v_gen integer; v_replaces jsonb;
begin
 if coalesce(v_entry, '') !~ '^inv[0-9]{13}' or coalesce(v_drive, '') !~ '^[A-Za-z0-9_-]{10,200}$' or coalesce(v_store, '') = '' then raise exception 'bad_value'; end if;
 if v_skip is not null and v_skip not in ('drive_missing','drive_trashed','unsupported_type','too_large','size_unknown','upload_missing','original_mismatch') then raise exception 'bad_value'; end if;
 if v_retry is not null and v_retry not in ('drive_unavailable','drive_no_access','upload_unavailable','error') then raise exception 'bad_value'; end if;
 if v_sha is not null and v_sha !~ '^[0-9a-f]{64}$' then raise exception 'bad_value'; end if;
 if num_nonnulls(v_skip, v_retry, v_sha) > 1 then raise exception 'bad_value'; end if;
 perform pg_advisory_xact_lock(hashtext('invoice_app_receipt'));
 select * into r from public.invoice_app_receipts where store_id = v_store and entry_id = v_entry and drive_file_id = v_drive;
 if r.state is not null and r.state <> 'retry' then return jsonb_build_object('state', r.state, 'why', r.why, 'already', true, 'outbox_id', r.outbox_id); end if;
 if not coalesce((s->>'enabled')::boolean, false) or nullif(s->>'since', '') is null or not coalesce((q->>'enabled')::boolean, false)
    or coalesce(q->>'route', '') <> 'invoice-intake' or coalesce(q->>'to', '') = '' then
  return jsonb_build_object('state', 'waiting', 'why', 'off');
 end if;
 v_reg := to_timestamp(substring(v_entry from 4 for 13)::bigint / 1000.0);
 x := public.invoice_app_receipt_entry(v_store, v_entry);
 -- The receipt is gone, deleted or on another original now: nothing is recorded for this original (the new one comes next run).
 if x is null or coalesce(x->>'_deleted', '') in ('true', '1') or (not (x ? 'dup') and (x->>'driveFileId' is distinct from v_drive
    or coalesce(x->>'imagePath', '') is distinct from coalesce(v_path, ''))) then
  update public.invoice_app_receipts set state = 'superseded', why = 'entry_changed', next_at = null, updated_at = now()
  where store_id = v_store and entry_id = v_entry and drive_file_id = v_drive and state = 'retry';
  return jsonb_build_object('state', 'changed');
 end if;
 select label into v_label from public.invoice_stores where store_id = v_store;
 -- The store's folder as the app names it (uploadInvoiceImage: saniStore(the store's name in the store master public.stores)), besides
 -- the intake's label (Codex 2026-12-10T18:18Z P2: a name with a space is "Waikiki_Garlic_Shack" in Storage; a label cannot hold "_").
 if to_regclass('public.stores') is not null then
  select st.name into v_sname from public.stores st where st.id = v_store;
  v_sfolder := coalesce(nullif(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(coalesce(v_sname, ''), '[/\\]', ' ', 'g'),
   '^\s+|\s+$', '', 'g'), '\s+', '_', 'g'), '[^A-Za-z0-9_-]', '', 'g'), '_+', '_', 'g'), ''), case when v_sname is not null then 'store' end);
 end if;
 -- What a person sees about this receipt in a notice (the app's own record: names, amounts and times only).
 v_note := jsonb_build_object('store', v_store, 'store_label', coalesce(v_label, v_store), 'entry', v_entry, 'registered_at', v_reg,
  'vendor', left(x->>'vendor', 60), 'total', left(x->>'total', 20), 'emp', left(x->>'empName', 40), 'name', nullif(left(coalesce(p->>'name', ''), 120), ''));
 if v_path is not null then
  if to_regclass('storage.objects') is not null then
   select true, o2.created_at into v_found, v_obj_at from storage.objects o2 where o2.bucket_id = 'invoices' and o2.name = v_path;
  end if;
  select count(*) into v_refs from public.app_state a,
   lateral (select case when jsonb_typeof(a.value::jsonb) = 'object' and a.value::jsonb->>'__st' = '1' then a.value::jsonb->'v' else a.value::jsonb end v) j,
   lateral jsonb_array_elements(case when jsonb_typeof(j.v) = 'array' then j.v else '[]'::jsonb end) y
  where (a.key like 'spl\_invoices\_%' or a.key like 'spl\_reimbursements\_%' or a.key like 'spl\_checks\_%') and jsonb_typeof(y) = 'object'
   and (y->>'driveFileId' = v_drive or y->>'imagePath' = v_path);
 end if;
 -- What the database says, in this order: each one recorded for good (the original is never sent).
 v_why := case
  when v_reg < (s->>'since')::timestamptz or (nullif(s->>'until', '') is not null and v_reg >= (s->>'until')::timestamptz) then 'outside_window'
  when x ? 'dup' then 'duplicate_entry'
  when x->>'docType' is distinct from 'Receipt' then 'not_receipt'
  when not exists(select 1 from public.invoice_stores where store_id = v_store) then 'store_unknown'
  when v_path is null or not coalesce(v_found, false) then 'no_upload_record'
  when split_part(v_path, '/', 1) is distinct from v_label and split_part(v_path, '/', 1) is distinct from v_sfolder then 'other_store_upload'
  when v_obj_at < (s->>'since')::timestamptz - interval '1 day' then 'upload_before_window'
  when v_refs > 1 then 'shared_original'
  when exists(select 1 from public.invoice_files where drive_file_id = v_drive) then 'known_file'
 end;
 if v_why is null then
  -- An earlier original of the same receipt: being sent now → wait; sent (or maybe sent) → this one goes as a correction (Moto 2026-12-10).
  select string_agg(distinct ob.state, ',') into v_prev from public.invoice_app_receipts e join public.invoice_qb_outbox ob on ob.id = e.outbox_id
  where e.store_id = v_store and e.entry_id = v_entry and e.drive_file_id <> v_drive and e.state = 'queued' and ob.state in ('sent', 'unknown', 'sending');
  if v_prev like '%sending%' then return jsonb_build_object('state', 'wait', 'why', 'earlier_original_sending'); end if;
  v_fix := v_prev is not null;
 end if;
 -- An upload in a folder that is not this store's name: held, not recorded for good (looked at again every hour, so a store master or
 -- label put right lets it go; Codex 2026-12-10T18:18Z P2). A person is told once.
 if v_why = 'other_store_upload' then
  insert into public.invoice_app_receipts(store_id, entry_id, drive_file_id, image_path, registered_at, state, why, tries, next_at)
  values (v_store, v_entry, v_drive, v_path, v_reg, 'retry', v_why, 1, now() + interval '60 minutes')
  on conflict (store_id, entry_id, drive_file_id) do update set why = excluded.why, tries = invoice_app_receipts.tries + 1,
   next_at = now() + interval '60 minutes', image_path = excluded.image_path, updated_at = now()
  returning * into r;
  perform public.invoice_app_receipt_notice(jsonb_build_object('kind', 'app_receipt_not_sent', 'key', 'app_receipt_not_sent:' || v_store || ':' || v_entry || ':' || v_drive,
   'data', v_note || jsonb_build_object('why', v_why, 'held', true), 'row', v_row));
  return jsonb_build_object('state', 'retry', 'why', v_why, 'tries', r.tries, 'next_at', r.next_at);
 end if;
 v_why := coalesce(v_why, v_skip);
 if v_why is not null then
  insert into public.invoice_app_receipts(store_id, entry_id, drive_file_id, image_path, registered_at, state, why)
  values (v_store, v_entry, v_drive, v_path, v_reg, 'skipped', v_why)
  on conflict (store_id, entry_id, drive_file_id) do update set state = 'skipped', why = excluded.why, image_path = excluded.image_path, next_at = null, updated_at = now();
  perform public.invoice_event(null, null, 'worker', 'app_receipt_skipped', jsonb_build_object('entry', v_entry, 'store', v_store, 'why', v_why));
  -- A receipt that will not go by itself and that a person can do something about: told once (accounting sends it by hand if needed).
  if v_why not in ('outside_window', 'store_unknown', 'known_file', 'same_content', 'not_receipt') then
   perform public.invoice_app_receipt_notice(jsonb_build_object('kind', 'app_receipt_not_sent', 'key', 'app_receipt_not_sent:' || v_store || ':' || v_entry || ':' || v_drive,
    'data', v_note || jsonb_build_object('why', v_why), 'row', v_row));
  end if;
  return jsonb_build_object('state', 'skipped', 'why', v_why);
 end if;
 if v_retry is not null then
  insert into public.invoice_app_receipts(store_id, entry_id, drive_file_id, image_path, registered_at, state, why, tries, next_at)
  values (v_store, v_entry, v_drive, v_path, v_reg, 'retry', v_retry, 1, now() + interval '5 minutes')
  -- 10, 20, 40, then 60 minutes: the power is capped before it is taken (Codex 2026-12-10T18:18Z P2: 5 min × 2^35 is out of range)
  on conflict (store_id, entry_id, drive_file_id) do update set why = excluded.why, tries = invoice_app_receipts.tries + 1,
   next_at = now() + interval '1 minute' * least(60, 5 * power(2, least(invoice_app_receipts.tries, 4))), updated_at = now()
  returning * into r;
  -- Still not read after six tries (about two and a half hours): a person is told once.
  if r.tries = 6 then
   perform public.invoice_app_receipt_notice(jsonb_build_object('kind', 'app_receipt_not_sent', 'key', 'app_receipt_not_sent:' || v_store || ':' || v_entry || ':' || v_drive || ':late',
    'data', v_note || jsonb_build_object('why', v_retry, 'late', true), 'row', v_row));
  end if;
  return jsonb_build_object('state', 'retry', 'why', v_retry, 'tries', r.tries, 'next_at', r.next_at);
 end if;
 if v_sha is null then return jsonb_build_object('state', 'read'); end if;
 -- Queued: the receipt's earlier originals that never went are set aside (their failures stay theirs).
 update public.invoice_qb_outbox ob set state = 'cancelled', last_error = 'app_superseded', next_at = null, reserved_by = null, reserved_at = null, updated_at = now()
 from public.invoice_app_receipts e
 where e.outbox_id = ob.id and e.store_id = v_store and e.entry_id = v_entry and e.drive_file_id <> v_drive and ob.state in ('pending', 'error');
 update public.invoice_app_receipts e set state = 'superseded', why = 'new_original', next_at = null, updated_at = now()
 where e.store_id = v_store and e.entry_id = v_entry and e.drive_file_id <> v_drive
  and (e.state = 'retry' or (e.state = 'queued' and exists(select 1 from public.invoice_qb_outbox ob where ob.id = e.outbox_id and ob.state = 'cancelled')));
 k := 'qb-' || v_sha || '-' || md5(q->>'to');
 select * into o from public.invoice_qb_outbox where attempt_key = k for update;
 -- The same picture already queued for another receipt (or sent): recorded, not sent again. The same picture of THIS receipt that was set
 -- aside above (the picture sent again in place of itself) takes its own row back.
 if o.id is not null and not (o.state = 'cancelled' and o.last_error in ('app_superseded', 'app_entry_deleted')) then
  insert into public.invoice_app_receipts(store_id, entry_id, drive_file_id, image_path, registered_at, state, why)
  values (v_store, v_entry, v_drive, v_path, v_reg, 'skipped', 'same_content')
  on conflict (store_id, entry_id, drive_file_id) do update set state = 'skipped', why = 'same_content', next_at = null, updated_at = now();
  perform public.invoice_event(null, null, 'worker', 'app_receipt_skipped', jsonb_build_object('entry', v_entry, 'store', v_store, 'why', 'same_content'));
  return jsonb_build_object('state', 'skipped', 'why', 'same_content');
 end if;
 insert into public.invoice_files(drive_file_id, store_id, source, original_name, current_name, mime_type, size_bytes, drive_created_at,
  drive_modified_at, drive_md5, parent_ids, submitter, current_sha256, intake_status)
 values (v_drive, v_store, 'app', coalesce(nullif(p->>'name', ''), v_drive), case when v_fix then '訂正_' else '' end || coalesce(nullif(p->>'name', ''), v_drive), nullif(p->>'mime_type', ''),
  (nullif(p->>'size', ''))::bigint, (nullif(p->>'created_time', ''))::timestamptz, (nullif(p->>'modified_time', ''))::timestamptz, nullif(p->>'md5', ''),
  coalesce(array(select jsonb_array_elements_text(case when jsonb_typeof(p->'parents') = 'array' then p->'parents' else '[]'::jsonb end)), '{}'),
  nullif(left(coalesce(p->>'emp_name', ''), 80), ''), v_sha, 'archived')
 returning * into f;
 insert into public.invoice_file_versions(file_id, sha256, drive_md5, size_bytes) values (f.id, v_sha, f.drive_md5, f.size_bytes);
 if o.id is not null then
  update public.invoice_qb_outbox set state = 'pending', file_id = f.id, attempts = 0, reserved_by = null, reserved_at = null, last_error = null, next_at = null,
   updated_at = now() where id = o.id returning * into o;
 else
  insert into public.invoice_qb_outbox(file_id, sha256, to_address, route, attempt_key) values (f.id, v_sha, q->>'to', 'invoice-intake', k) returning * into o;
 end if;
 -- Codex 2026-12-18 P1: this picture's version, the receipt as the app keeps it now (the amount accounting is told for this picture) and
 -- the earlier pictures QuickBooks has or may have (the ones it replaces), all as they are now (under the lock).
 select coalesce(max(e.gen), 0) + 1 into v_gen from public.invoice_app_receipts e where e.store_id = v_store and e.entry_id = v_entry;
 select coalesce(jsonb_agg(jsonb_build_object('gen', e.gen, 'drive_file_id', e.drive_file_id, 'state', ob.state) order by e.gen), '[]'::jsonb) into v_replaces
 from public.invoice_app_receipts e join public.invoice_qb_outbox ob on ob.id = e.outbox_id
 where e.store_id = v_store and e.entry_id = v_entry and e.drive_file_id <> v_drive and e.state = 'queued' and ob.state in ('sent', 'unknown');
 insert into public.invoice_app_receipts(store_id, entry_id, drive_file_id, image_path, registered_at, state, why, file_id, outbox_id, gen, note, replaces)
 values (v_store, v_entry, v_drive, v_path, v_reg, 'queued', case when v_fix then 'correction' end, f.id, o.id, v_gen,
  jsonb_build_object('vendor', v_note->>'vendor', 'total', v_note->>'total', 'emp', v_note->>'emp'), v_replaces)
 on conflict (store_id, entry_id, drive_file_id) do update set state = 'queued', why = excluded.why, file_id = excluded.file_id, outbox_id = excluded.outbox_id,
  image_path = excluded.image_path, next_at = null, gen = excluded.gen, note = excluded.note, replaces = excluded.replaces, updated_at = now();
 perform public.invoice_event(null, f.id, 'worker', 'qb_queued', jsonb_build_object('to', q->>'to', 'app_receipt', v_entry, 'store', v_store, 'correction', v_fix));
 -- A correction: accounting is told once it has gone (invoice_app_receipt_on_sent, when its row becomes sent), not now (Codex 2026-12-10T23:23Z).
 return jsonb_build_object('state', 'queued', 'file_id', f.id, 'outbox_id', o.id);
end $$;

create or replace function public.invoice_app_receipt_sent_notice(p_outbox uuid) returns jsonb
language plpgsql stable security invoker set search_path=public,pg_temp as $$
declare r public.invoice_app_receipts; c jsonb; me jsonb; k jsonb; v_label text; v_earlier jsonb; v_newer int; d jsonb;
begin
 select * into r from public.invoice_app_receipts e where e.outbox_id = p_outbox and e.state = 'queued' order by e.updated_at desc limit 1;
 if r.store_id is null then return null; end if;
 c := public.invoice_app_receipt_chain(r.store_id, r.entry_id);
 select x into me from jsonb_array_elements(c->'versions') x where x->>'drive_file_id' = r.drive_file_id;
 if me is null or me->>'state' <> 'sent' then return null; end if;
 select coalesce(jsonb_agg(jsonb_build_object('name', x->>'name', 'gen', (x->>'gen')::int, 'total', x->>'total', 'state', x->>'state', 'sent_at', x->>'sent_at')
   order by (x->>'gen')::int desc), '[]'::jsonb) into v_earlier
 from jsonb_array_elements(c->'versions') x where (x->>'gen')::int < (me->>'gen')::int and x->>'state' in ('sent', 'unknown');
 select count(*) into v_newer from jsonb_array_elements(c->'versions') x where x->>'role' = 'next';
 select label into v_label from public.invoice_stores where store_id = r.store_id;
 d := jsonb_build_object('store', r.store_id, 'store_label', coalesce(v_label, r.store_id), 'entry', r.entry_id, 'registered_at', r.registered_at,
  'vendor', me->>'vendor', 'total', me->>'total', 'emp', me->>'emp', 'name', me->>'name', 'gen', (me->>'gen')::int, 'sent_at', me->>'sent_at');
 if me->>'role' = 'keep' then
  if not (me->>'correction')::boolean and jsonb_array_length(v_earlier) = 0 then return null; end if;
  d := d || jsonb_build_object('role', 'keep', 'previous', v_earlier, 'newer', v_newer);
 else
  select x into k from jsonb_array_elements(c->'versions') x where x->>'role' = 'keep';
  d := d || jsonb_build_object('role', 'old', 'previous', v_earlier, 'newer', v_newer,
   'keep', jsonb_build_object('name', k->>'name', 'gen', (k->>'gen')::int, 'total', k->>'total', 'sent_at', k->>'sent_at'));
 end if;
 return jsonb_build_object('kind', 'app_receipt_correction', 'key', 'app_receipt_correction:' || p_outbox, 'data', d,
  'outbox_id', p_outbox, 'row', jsonb_build_object('store_id', r.store_id, 'entry_id', r.entry_id, 'drive_file_id', r.drive_file_id));
end $$;

revoke all on function public.invoice_app_receipt_put(jsonb) from public, anon, authenticated;
revoke all on function public.invoice_app_receipt_sent_notice(uuid) from public, anon, authenticated;
grant execute on function public.invoice_app_receipt_put(jsonb) to service_role;
grant execute on function public.invoice_app_receipt_sent_notice(uuid) to service_role;

-- 止めたもの・止める合図を付けたもの・ほかの照合待ち（店・番号・Drive の写真・台帳の状態だけ）。照合は deploy/invoice-app-receipt-office/手順.md の「戻す」
select store_id as "店", entry_id as "番号", drive_file_id as "Drive の写真", outbox_state as "台帳", done as "したこと・すること" from office_rollback_list order by store_id, entry_id, drive_file_id;
