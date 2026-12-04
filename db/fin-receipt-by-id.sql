-- 読むだけ。財務の保存の要求番号（request ID）ごとに、反映したかを確かめる（Codex の事前レビュー 12/3 の 1）。
--
-- 使い方
--   1. 番号は端末にだけある。保存がタイムアウトした端末で、次のどちらかから集める（その端末の持ち主に頼む・中身は送らない）。
--      - FUNERGY_FINANCIAL_SAVE.status().requestId（いま確かめ待ちの番号）
--      - localStorage の 'financial_save_recovery_v2/' で始まる記録の request.requestId（reason が pending_request のもの）
--   2. 下の ids の行に番号を並べて流す。返すのは時刻・種類・店・状態だけ（金額・中身は返さない）。
--
-- 読み方
--   - 「反映済み」：その番号が ledger にある（反映と ledger の行は同じ取引で書く。番号ごとに 1 行だけ）。
--   - 「この番号では反映していない」：ledger に無い。ledger の行を消す関数・cron は無い（12/3 に本番で確かめた）。
--     別の番号で同じ中身が入ったかは、この SQL ではわからない（未確認のまま）。
--   - 時刻・端末・大きさが合うだけの保存は、ここに番号が無いかぎり「未確認」。
--
-- 再送はしない。未確認を理由に送り直さない（端末のアプリは同じ番号で確かめてから送り直す。人の判断で送り直すときも、まず画面の「保存結果を確認」）。
with ids(request_id) as (
  select unnest(array[
    '00000000-0000-0000-0000-000000000000'   -- ← ここに番号を並べる（カンマで区切る）
  ]::uuid[])
)
select i.request_id,
       case when l.request_id is null then 'この番号では反映していない' else '反映済み（番号と ledger が一致）' end as result,
       l.committed_at,
       l.acknowledgement ->> 'action'   as action,
       l.acknowledgement ->> 'store_id' as store_id,
       l.acknowledgement ->> 'status'   as status
  from ids i
  left join financial_web_private.ledger l on l.request_id = i.request_id
 order by l.committed_at nulls first, i.request_id;
