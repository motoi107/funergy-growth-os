-- v1265（2027 年の予算の提出をワークセンターへ）：入れたあとの確かめ。読むだけ。数は本番で見て、チャットだけで報告する（リポジトリに書かない）。
select '1 wr_s2_norm が新しい形' as check_name,
  case md5(p.prosrc) when '221aa9c389a4805a923e78b33caff2d6' then 'OK' when '0b5a2a1411476cba3f265772b6edff73' then 'まだ（前の形）' else 'STOP：想定と違う' end as result
from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'wr_s2_norm'
union all
select '2 wr_s3_import が新しい形',
  case md5(p.prosrc) when 'b5eea8eb788ee855d7ab892e538b43cc' then 'OK' when '474de0b3daf0011fd6f857d214ab1d3e' then 'まだ（前の形）' else 'STOP：想定と違う' end
from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'wr_s3_import'
union all
select '3 ブラウザの鍵で呼べない',
  case when exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in ('wr_s2_norm', 'wr_s3_import')
    and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))) then 'STOP' else 'OK' end
union all
select '4 前の承認に残っている 2027 年の予算（承認待ち・ワークセンターの印なし）',
  (select count(*)::text from public.wr_state_rows('approvals') w where jsonb_typeof(w.x) = 'object' and w.prio = 1
    and w.x->>'id' ~ '^ap[0-9]{6,20}_20[0-9]{4}$' and w.x->>'status' = 'pending' and coalesce(w.x->>'wrq', '') not in ('1', 'true'))
union all
select '5 ワークセンターの 2027 年の予算の申請（この番号の形）',
  (select count(*)::text from public.wr_requests q where q.kind = 'budget' and q.ap_id ~ '^ap[0-9]{6,20}_20[0-9]{4}$');
