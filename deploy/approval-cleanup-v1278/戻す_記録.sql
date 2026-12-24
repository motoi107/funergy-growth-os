-- 3_ の記録を前の状態に戻す（そのあと人が変えたものは戻さない）
do $$
declare s record; r public.wr_requests;
begin
 perform set_config('role', 'service_role', true);
 for s in select * from public.wr_settled where batch = '2026-11-30' loop
  select * into r from public.wr_requests q where q.id = s.request_id for update;
  if r.status = 'paid' and r.paid_at is null and r.rev = (s.prev->>'rev')::int + 1 then
   update public.wr_requests set status = s.prev->>'status', paid_by = s.prev->>'paid_by', paid_emp = s.prev->>'paid_emp', pay_method = s.prev->>'pay_method', pay_date = (s.prev->>'pay_date')::date,
    rev = r.rev + 1, updated_at = now() where id = r.id;
   insert into public.wr_events(request_id, at, action, from_status, to_status, version, rev, by_name, by_role, note)
    values (r.id, now(), 'undo', 'paid', s.prev->>'status', r.version, r.rev + 1, 'まとめて記録の取り消し', 'system', '11/30 まで精算済みの記録を戻した');
   delete from public.wr_settled where request_id = r.id;
  end if;
 end loop;
end $$;
