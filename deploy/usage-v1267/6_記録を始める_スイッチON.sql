-- v1267 使われ方の記録を始める（Moto さんの OK のあとだけ流す）。アプリ 1267 の端末から、次の 5 分の送信で記録が届き始める。
-- （OFF のあいだに {off:true} を受け取った端末は、その時から 6 時間たってから送り始める）
update usage_private.settings set enabled = true, updated_at = now(), note = '記録を始めた' where id = 1;
select enabled, updated_at from usage_private.settings;
