# 財務の保存・同期の実験（2026-12-03）

本番と同じ形の PostgreSQL（17・shared_buffers 224MB・max_connections 60・pglz・wal_level logical）に、
本番の関数・見張り・RLS の写しを入れ、合成データ（`gen-data.mjs`：958 行・本番と同じ大きさの分布・固定の種）で測る。
本番の行・名前・金額は使わない。結果と読み方は `docs/FIN_SYNC_TIMEOUT_JA.md`。

## 入れ物

- `embedded-postgres@17.12.0-beta.19` と `pg`（このフォルダの外で `npm i`）。root では動かないので専用のユーザーで `initdb` と `pg_ctl`。
- 設定：`shared_buffers=224MB`・`max_connections=60`・`default_toast_compression=pglz`・`wal_level=logical`・
  `shared_preload_libraries=pg_stat_statements`・`pg_stat_statements.track=all`・`track_functions=all`・ポート 55432。
- 本番は 2 コアの Micro。混んだとき（⑤）は PostgreSQL を 1 コアに留める（`taskset -p -c 0 <PostgreSQL の全プロセス>`）。

## 本番の写し（公開しない）

`setup-lab.mjs` は `FIN_LAB_SCHEMA` のファイル（自分の端末に置く）を読む。中身は本番から読むだけの SQL で取る：

- `pg_get_functiondef`：`public.app_state_index`・`ss_guard_key`・`ss_secret_key`・`fp_actor`・`fp_via`・`fp_sec_cat`・`fp_parts`・`fp_note`・`fp_sig_kv`・
  `public.financial_web_commit`・`financial_web_receipt`・`financial_web_private.*`・`native_atomic_private.observe_write` ほか
- `pg_policies`（`public.app_state`）・`pg_get_triggerdef`（`public.app_state` の見張り）・`financial_web_private` の表と索引・`protected_keys` の行（キーの名前だけ）
- 写しが本番と同じかは、コメントと空白を除いた md5 で確かめる（`db/sync-save-cost-check.sql` の 10 と同じ式）。2026-12-03 は 14 個すべて一致。

## 試験用の DB だけで動く（Codex の事前レビュー 12/3 の 4）

- `lab-guard.mjs`：どの台本も最初に読む。次の 2 つが合わなければ、つなぐ前・消す前に止まる。
  - つなぐ先がこの機械（127.0.0.1・localhost・::1）。
  - DB に印の表 `fin_lab.marker` があり、その値が印のファイル（`~/.fin-lab-token`・`FIN_LAB_TOKEN_FILE` で変えられる・リポジトリの外）と同じ。
- `setup-lab.mjs`：印のファイルを作り（無ければ）、新しい DB に印を入れる。同じ名前の DB がすでにあるときは、印が合うときだけ消して作り直す。`postgres`・`template0/1` は断る。
- 行を消す `gen-data.mjs`（`seedLab`）と SQL を流す `apply.mjs`・`lockprobe.mjs` は、印を確かめてから動く。
- `node guard-check.mjs`：印の無い DB・違う印・印のファイルが無い・この機械の外・印の違う DB の作り直し・`postgres` で止まり、行が残ることを確かめる（`results/guard-check.json`・10/10）。
  - 確かめに使う DB は実行ごとに新しい名前（`labguard_<乱数>`）。同じ名前があれば何もせず止まる。消すのは自分が作った DB だけで、ほかの DB が残ることも確かめる（Codex の再レビュー 12/3 の高 2）。
- 統計（Codex の再レビュー 12/3 の高 2）：`bench.mjs` は pg_stat_statements・pg_stat_user_functions を消さない。試験の DB の分だけ、場面の前後の差で数える（関数の統計は各つなぎが送るまで最大 10 秒かかるので、場面のあと 11 秒待つ）。同じ PostgreSQL のほかの DB の統計は触らない。

## 同期の数え方（Codex の事前レビュー 12/3 の 2）

`bench.mjs` の 1 回の同期は、アプリ（`index.html` の `_kvPullRows`・v1251）と同じ順にした。

1. secure-state の取り込みを先に始めて並べて流す（関数の一覧：空のページまで＝今は 2 回・service_role。本番の service_role は自分の時間切れを持たず、authenticator の 8 秒で動く＝12/3 に `pg_roles` で確かめた）。
2. アプリの一覧（`rpc/app_state_index`・1000 行ずつ）。
3. 一覧が失敗したら key・updated_at だけの一覧（`supaFetchAll`）→ 正確に比べられない。
4. secure-state を待つ。
5. 正確に比べられる → 変わった行だけ（ここでは daily_actuals の 9 行・`_kvFetchKeys`）。
   比べられない・その取り込みが失敗 → app_state 全部をもう一度（`supaFetchAll`・key 順・1000 行ずつ・JSON は DB で作る）。

結果は別々に数える（`results/*.json` の `sync`）：

| 名前 | 意味 |
|---|---|
| `index_fail` | 一覧失敗（アプリの一覧） |
| `fallback_full` | 代替取得（全部の取り込み）の回数・成功・失敗 |
| `final_fail` | 最終的な同期失敗（取り込む行が無い） |
| `secure_fail` | secure-state の失敗（アプリは取れた行を取り込み、別に知らせる） |
| `ms_done` | 行を取れた同期の時間（全部の取り込みを含む） |

secure-state が一覧のあとに値を取る分（対象のキーだけ）は入れていない（前後で変わらない）。

## 結果を公開する前に

`node mask-results.mjs <リポジトリ> results/*.json`：文の写し（pg_stat_statements の `q`）は、同じ文がリポジトリ（`supabase/migrations`・`db`・この台本）にあるときだけ残す。ほか（本番から写した非公開の関数の中の文）は「(非公開の関数の中の文)」にする。

## 流し方

```
FIN_LAB_SCHEMA=~/private/prod-schema.sql node setup-lab.mjs
node guard-check.mjs                 # 試験用の DB だけで動くこと（10 の確かめ）
R=../../..
node apply.mjs $R/db/sync-save-cost-rollback.sql $R/db/sync-save-cost-cleanup.sql   # 「前」＝本番と同じ定義（印の表・見張りも無い）
node bench.mjs all before > results/all-before.json      # ①財務保存だけ ②同期だけ ③同時 ④同じ店を 2 台
STRESS_SEC=90 node bench.mjs stress before > results/stress-before.json   # ⑤混んだとき（PostgreSQL を 1 コアに留める）
node recovery.mjs before ; node full.mjs before
node lockprobe.mjs $R/supabase/migrations/20261225090000_sync_save_cost.sql "first apply"   # 入れているあいだにほかの人ができること
node apply.mjs $R/supabase/migrations/20261225090000_sync_save_cost.sql
node bench.mjs all after > results/all-after.json ; STRESS_SEC=90 node bench.mjs stress after > results/stress-after.json
node recovery.mjs after ; node full.mjs after
node lockprobe.mjs $R/supabase/migrations/20261225090000_sync_save_cost.sql "re-apply" ; node lockprobe.mjs $R/db/sync-save-cost-rollback.sql rollback
node mask-results.mjs $R results/*.json
```

1 コアに留める：`for p in $(pgrep -u <PostgreSQL のユーザー>); do taskset -p -c 0 $p; done`（終わったら `-c 0,1`）。
