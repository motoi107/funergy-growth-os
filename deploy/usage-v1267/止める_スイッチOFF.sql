-- v1267 使われ方の記録を止める（すぐ）。「記録していた期間」を閉じる（止めたあとの区間は、あとから届いても受け取らない）。
-- 関数は次の送信から {off:true} を返し、アプリはためた区間を捨てて 6 時間送らない。
-- 記録済みの明細・集計は消さない（明細は夜中の集計が週ごとに消す）。全部消すときは 戻す.sql。
select usage_private.set_enabled(false);
select enabled, updated_at from usage_private.settings;
