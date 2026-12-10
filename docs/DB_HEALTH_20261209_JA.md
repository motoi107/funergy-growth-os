# Supabase が Unhealthy になる原因（2026-12-09・Claude が本番を読むだけで調べた）

Moto さんの依頼（12/9 13:01 HST）「Supabase がまた Unhealthy になることが多くなった。まずなぜ Unhealthy になるかの原因が知りたい」。
本番のデータ・設定・関数は変えていない（ログ・統計・ダッシュボードを読んだだけ）。

## 結論

データベースの箱（compute）が一番小さい **Nano（メモリ 0.5 GB まで・CPU 共有）** のままで、データ（1.1 GB）と仕事の量に対して
小さすぎる。メモリが尽きて Postgres が OS に止められて自動で再起動する、またはディスクの読み書きの枠（Disk IO Budget）を使い切って
固まる、を繰り返している。

- 有料プランの Nano は Micro と同じ料金で、Supabase の資料は Micro への変更を勧めている（止まる時間があるので自動では上がらない）。
  Nano で無理なく使える DB の大きさの目安は 500 MB。
- 12/9 のダッシュボードの帯：「Disk IO Budget を使い切りそう。使い切ると読み書きは基準の 5 MB/s に戻る」。
- 過去 1 週間の最大：CPU 95%・メモリ 95%（Infrastructure の画面）。

## 見えたこと（ログ）

- 正しく止まらずに再起動（`database system was not properly shut down; automatic recovery`）：12/3 00:39・12/4 14:46・12/5 12:25・
  12/7 04:58・12/7 20:20・12/9 12:10（HST）の 6 回。多くの回で直前にエラーの行が無く、30〜60 秒止まってから再起動 → メモリ不足で OS に止められたときの形（OOM）。
- 12/7 は 03:42 HST から固まり（`canceling statement due to statement timeout`・522）、04:58 HST に再起動するまで約 75 分つながらなかった。
- 12/9 は 12:10 HST の再起動のあと、12:47〜12:59 HST に文の時間切れ・接続の切断が続き、Realtime の WAL の読み取りが 13.5 秒、
  チェックポイントの書き込みが 123.7 秒（ディスクが遅い）。13:00 HST に止めて再起動（ログでは管理の操作による停止）。

### 最後の一押し（その直前に動いていたもの）

| 再起動 | 直前の要求 |
| --- | --- |
| 12/7 20:20 HST | Invoice の 5 分ごとの取り込みの `invoice_purchase_publish`（最初の 520） |
| 12/9 12:10 HST | 同じく `invoice_purchase_publish`（最初の 520。直前まで同じ回の取り込みの要求は 200） |
| 12/7 03:42 HST | iPhone から売上・予算の保存（`financial_web_commit`）が数秒おきに続いていた |
| ほか | Toast の取り込み・普通の画面の読み込み |

`invoice_purchase_publish` は 5 分ごとに 11 か月分の仕入れの集計を計算し直す（約 2 秒）。全体の時間の 1% ほどしか動いていないのに
6 回のうち 2 回がその最中なので、メモリを多く使う引き金になっている。ただし特定の 1 つが悪いのではなく、箱が小さいため重い処理が
重なると落ちる。

## DB を大きくしているもの

| もの | 大きさ | 増え方・中身 |
| --- | --- | --- |
| `financial_web_private.ledger`（財務の保存の記録） | 731 MB（DB の約 3 分の 2） | 保存のたびに要求・前・後を丸ごと残す（1 件 約 120 kB・1 日 約 17 MB） |
| `cron.job_run_details`（定期実行の記録） | 135 MB | 6/11 から消していない（約 18 万行・1 日 約 1,700 行） |
| `bot_events` | 27 MB | 業務 Bot の取り込みが `kind` と `data->>'state'` で探す（索引なし・毎回全部を読む） |

ほか：Realtime の対象に `app_state` が入っていて、その変更をすべて WAL から読み解いている。毎分の定期実行（`ops-bot-range-resume`）と
5 分ごとの 2 つ（Invoice の取り込み・FTM の役割の同期）。

## 直し方（案）

1. **compute を Nano → Micro（メモリ 1 GB・料金は今と同じ）か Small（2 GB・月 約 $15）に変える。** いちばん効く。変更のときに
   2 分ほど止まる（Supabase の資料）。Moto さんが決める。
2. 定期実行の記録を 7 日分だけ残す（ブランチ `claude/cron-history-retention` の `supabase/migrations/20261231090000_cron_history_retention.sql`）。本番は Moto さんの OK のあと。
3. Invoice の仕入れの集計を、変わった月だけ計算し直す。集計が読むもの（設定・名前・アプリの写し）が多いので、変わったことの見分け方を
   試験とあわせて作る（別の PR）。
4. 財務の保存の記録を差分だけにする／古いものを別に移す（設計が要る・Codex と相談）。
5. Realtime の対象から `app_state` を外す（前からの保留の案・`docs/FIN_SYNC_TIMEOUT_JA.md`）。

## 確かめ方（読むだけ）

- 再起動：postgres_logs の `not properly shut down` と `starting PostgreSQL`。
- 落ちる直前：edge_logs の最初の 520／521／522 の `request.path`。
- 大きさ：`pg_total_relation_size`。メモリ・CPU・ディスクの枠：ダッシュボードの Observability と Infrastructure。
