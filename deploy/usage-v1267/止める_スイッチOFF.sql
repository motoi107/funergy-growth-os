-- v1267 使われ方の記録を止める（すぐ）。関数は次の送信から {off:true} を返し、アプリはためた区間を捨てて 6 時間送らない。
-- 記録済みの明細・集計は消さない（明細は夜中の集計が週ごとに消す）。全部消すときは 戻す.sql。
update usage_private.settings set enabled = false, updated_at = now(), note = '止めた' where id = 1;
select enabled, updated_at from usage_private.settings;
