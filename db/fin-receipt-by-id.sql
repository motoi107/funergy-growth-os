-- 読むだけ。財務の保存の要求番号（request ID）ごとに、照会した時点でサーバーの記録（ledger）にあるかを確かめる。
-- （Codex の事前レビュー 12/3 の高 1・再レビュー 12/3 の中 3）
--
-- 使い方
--   1. 番号は端末にだけある。保存がタイムアウトした端末の Funergy＋ のタブで、db/fin-request-ids-from-device.js を
--      開発者ツールのコンソールに貼って番号を出してもらう（出るのは時刻・記録の種類・番号だけ。金額・入力の中身・店は出ない）。
--      番号は FUNERGY_FINANCIAL_SAVE.getState().requestId（いま確かめ待ちの保存）と、
--      IndexedDB の funergy_os_kv の kv の financial_save_recovery_v2/… の記録にある（localStorage ではない）。
--      端末がもう片づけた保存（同じ番号で確かめて済んだ・自動の保存を放した）は、記録が残っていないことがある。
--   2. 下の ids の行に番号を並べて流す。返すのは時刻・種類・店・状態だけ（金額・中身は返さない）。
--
-- 読み方
--   - 「反映済み（番号と ledger が一致）」：その番号が ledger にある（反映と ledger の行は同じ取引で書く。番号ごとに 1 行だけ）。
--   - 「照会時点で記録なし」：今は ledger に無い。ledger の行を消す関数・cron は本番に無い（12/3 に読むだけで確かめた）。
--     ただし、端末のアプリはあとで同じ番号を確かめて送り直すことがあるので、あとで入ることはある。
--     別の番号で同じ中身が入ったかも、この SQL ではわからない。
--   - 時刻・端末・大きさが合うだけの保存は、ここに番号が無いかぎり「未確認」。
--
-- 「照会時点で記録なし」だけを理由に再送しない。未確認を理由に送り直さない。
with ids(request_id) as (
  select unnest(array[
    '00000000-0000-0000-0000-000000000000'   -- ← ここに番号を並べる（カンマで区切る）
  ]::uuid[])
)
select i.request_id,
       case when l.request_id is null then '照会時点で記録なし' else '反映済み（番号と ledger が一致）' end as result,
       now() as checked_at,
       l.committed_at,
       l.acknowledgement ->> 'action'   as action,
       l.acknowledgement ->> 'store_id' as store_id,
       l.acknowledgement ->> 'status'   as status
  from ids i
  left join financial_web_private.ledger l on l.request_id = i.request_id
 order by l.committed_at nulls first, i.request_id;
