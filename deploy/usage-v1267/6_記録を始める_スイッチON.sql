-- v1267 使われ方の記録を始める（Moto さんの OK のあとだけ流す）。今の時刻から「記録していた期間」が始まる（それより前の区間は、あとから届いても受け取らない）。
-- アプリ 1267 は、ログインしたあと「始まっている」と答えを受け取ってから数える（OFF の答えを受け取っていた端末は、その時から 6 時間たってから・開き直すとすぐ）。
select usage_private.set_enabled(true);
select enabled, updated_at from usage_private.settings;
