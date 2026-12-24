-- 読むだけ。入れる前の数（この数は Moto さんへの報告と、3_ の expect に使う。リポジトリには書かない）
select '開いている申請' as what, r.kind || ' / ' || r.status || case when r.legacy then ' / 前から' else '' end || case when r.payload->>'src' = 'ftm' then ' / FTM' else '' end as k, count(*) as n
 from public.wr_requests r where r.status in ('pending','returned','approved','checked','apply_error','acct') group by 2
union all
select '11/30 まで：精算済みと記録する', r.kind || ' / ' || r.status, count(*) from public.wr_requests r
 where r.kind in ('mileage','reimburse') and r.status in ('approved','checked') and r.use_date <= date '2026-11-30' and (r.payload->>'src') is distinct from 'ftm'
  and not exists (select 1 from public.pe_alloc z join public.pe_exports x on x.period = z.period, jsonb_array_elements(x.lines) l where z.request_id = r.id and z.off_at is null and l->>'id' = r.id::text) group by 2
union all
select '11/30 まで：Payroll の出力に入っている（そのまま）', r.kind || ' / ' || r.status, count(*) from public.wr_requests r
 where r.kind in ('mileage','reimburse') and r.status in ('approved','checked') and r.use_date <= date '2026-11-30' and (r.payload->>'src') is distinct from 'ftm'
  and exists (select 1 from public.pe_alloc z join public.pe_exports x on x.period = z.period, jsonb_array_elements(x.lines) l where z.request_id = r.id and z.off_at is null and l->>'id' = r.id::text) group by 2
union all
select 'FTM で承認済み・経理の確認待ち', r.kind, count(*) from public.wr_requests r where r.payload->>'src' = 'ftm' and r.status = 'approved' group by 2
order by 1, 2;
