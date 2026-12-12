-- 鍵だけを確かめる（Moto さんの OK のあと・1 回だけ）。
-- FTM の /api/support/bridge に空の events を 1 回送る。案件は送らない。返事は連携の表（requests）に入れないので、
-- ftm_support_int.tick() が返事を処理することもない。鍵は Vault から実行時に読み、画面にも記録にも出さない。
-- 使わない：integrations/ftm-plus/clock.sql（毎分の通知時計を登録し、FTM の定期通知などが実際に動き出す）。

-- (A) 送る。出てきた request_id を控える。
select net.http_post(
  url:='https://ftm-crew.m-kubota1984.chatgpt.site/api/support/bridge',
  headers:=jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||
    (select decrypted_secret from vault.decrypted_secrets where name='ftm_support_transport_v1')),
  body:='{"events":[]}'::jsonb,
  timeout_milliseconds:=25000) as request_id;

-- (B) 数秒後に読む（:id を (A) の値に）。本文はエラー文だけを出す（200 のときの報告の中身は出さない）。
-- select r.status_code,
--   case when r.content ~ '^\s*\{' then (r.content::jsonb)->>'error' end as error,
--   case when r.content ~ '^\s*\{' and jsonb_typeof(r.content::jsonb->'reports')='array' then jsonb_array_length(r.content::jsonb->'reports') end as reports,
--   r.timed_out, r.error_msg
-- from net._http_response r where r.id = :id;

-- 読み方（Codex 12/12 の FTM の仕様）
--   503 で error が「案件連携の開始待ちです。」 → 鍵は合っている。FTM 側の案件連携は止まっている（今の想定）。
--   503 でほかの文           → FTM の DB などの一時的な問題。鍵の判定はできない。時間をおいて 1 回だけやり直す。
--   403                      → 鍵の不一致のほか、FTM の照合値の未設定・形式不正などでも出る。鍵は変えずに Codex に FTM_BOT_BRIDGE_HASH を確かめてもらう。
--   200                      → FTM 側の案件連携がすでに ON。報告の中身は読まない。Moto さんと Codex に知らせる。
