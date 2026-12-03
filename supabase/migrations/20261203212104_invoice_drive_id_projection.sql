-- Project only Drive IDs before expanding rows so large invoice records do not spill to disk.
create or replace function public.invoice_app_drive_ids(p jsonb) returns jsonb
language sql stable security invoker set search_path = public, pg_temp as $$
 select coalesce(jsonb_agg(distinct id #>> '{}'), '[]'::jsonb)
 from public.app_state a
 cross join lateral jsonb_path_query(
   case when jsonb_typeof(a.value::jsonb)='array' then a.value::jsonb else '[]'::jsonb end,
   'strict $[*] ? (@.type() == "object" && exists (@."driveFileId"))."driveFileId"'
 ) as ids(id)
 where a.key in ('spl_invoices_' || (p->>'store_id'), 'invoices') and coalesce(id #>> '{}', '') <> '';
$$;
