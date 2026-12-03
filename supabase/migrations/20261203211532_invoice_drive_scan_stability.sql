-- Compare one Drive listing page without taking row locks or rewriting unchanged files.
-- File discovery, recovery and conflicts still go through invoice_file_seen individually.
create or replace function public.invoice_scan_unchanged(p jsonb) returns jsonb
language sql stable security invoker set search_path = public, pg_temp as $$
  with store as (
    select store_id from public.invoice_stores
    where active and (upload_folder_id = p->>'folder_id' or root_folder_id = p->>'folder_id')
    order by (upload_folder_id is not distinct from p->>'folder_id') desc limit 1
  )
  select coalesce(jsonb_agg(x.ord - 1), '[]'::jsonb)
  from jsonb_array_elements(p->'files') with ordinality as x(item, ord)
  join public.invoice_files f on f.drive_file_id = x.item->>'drive_file_id'
  join store s on s.store_id = f.store_id
  where f.drive_state = 'ok'
    and f.current_name = x.item->>'name'
    and f.drive_md5 is not distinct from (x.item->>'md5')
    and f.drive_modified_at is not distinct from (x.item->>'modified_time')::timestamptz
    and (x.item->>'size' is null or f.size_bytes = (x.item->>'size')::bigint)
    and to_jsonb(f.parent_ids) = x.item->'parents'
$$;

revoke all on function public.invoice_scan_unchanged(jsonb) from public, anon, authenticated;
grant execute on function public.invoice_scan_unchanged(jsonb) to service_role;

create or replace function public.invoice_drive_status(p jsonb) returns jsonb
language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  f public.invoice_files;
  s text := p->>'drive_state';
begin
  if s is null or s not in ('ok','missing','trashed','permission_lost') then
    raise exception 'bad_state';
  end if;
  if p ? 'parents' and jsonb_typeof(p->'parents') not in ('null','array') then
    raise exception 'bad_parents';
  end if;
  select * into f from public.invoice_files where id=(p->>'file_id')::uuid for update;
  if f.id is null then raise exception 'not_found'; end if;
  update public.invoice_files set drive_state=s, drive_checked_at=now(),
    current_name=coalesce(p->>'name', current_name),
    parent_ids=case when jsonb_typeof(p->'parents')='array'
      then array(select jsonb_array_elements_text(p->'parents')) else parent_ids end,
    updated_at=now()
  where id=f.id;
  if s <> f.drive_state then perform public.invoice_event(null, f.id, 'worker', 'drive_'||s, '{}'); end if;
  return jsonb_build_object('ok', true, 'changed', s <> f.drive_state);
end $$;
notify pgrst, 'reload schema';
