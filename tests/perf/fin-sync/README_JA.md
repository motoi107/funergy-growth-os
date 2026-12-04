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

## 流し方

```
FIN_LAB_SCHEMA=~/private/prod-schema.sql node setup-lab.mjs
node bench.mjs all before            # ①財務保存だけ ②同期だけ ③同時 ④同じ店を 2 台
FALLBACK=1 STRESS_SEC=90 node bench.mjs stress before   # ⑤′ 一覧が失敗したらアプリと同じく全部を取り直す
STRESS_SEC=90 node bench.mjs stress before   # ⑤混んだとき（1 コア）
node recovery.mjs                    # 切断・時間切れ・再送・古い版（40 の確かめ。失敗があれば終了コード 1）
node full.mjs before                 # 全部の取り込み（1 回の要求とページ分け）
node apply.mjs ../../../supabase/migrations/20261225090000_sync_save_cost.sql   # 入れる（戻す：db/sync-save-cost-rollback.sql）
node bench.mjs all after ; STRESS_SEC=90 node bench.mjs stress after ; node recovery.mjs
```
