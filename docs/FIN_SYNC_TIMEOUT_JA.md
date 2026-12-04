# 財務の保存・同期のタイムアウト（2026-12-03）

依頼：Moto さん 12/3 16:36 HST。本番 funergy-os の財務の保存とアプリの同期が断続的にタイムアウトする。
原因を確かめ、根拠のある直しとテストを下書きの PR にする。最優先は財務の保存の漏れ・二重の反映・ほかの人の変更の上書きを防ぐこと。

- 範囲：財務の保存（`financial_web_commit`）と共有データの同期（`app_state`）。PR #258・invoice の取り込み worker v27 は範囲の外。
- 本番：読むだけ。データ・設定・関数は変えていない。実データの再送・QuickBooks への再送もしていない。
- 試験はすべて合成データ。この文書に実際の金額・名前・キーの中身は書かない。

## 1. わかったこと（根拠つき）

### 1-1. 同期の一覧（app_state_index）が毎回すべての行の md5 を計算している

- `app_state_index`（v1098）は呼ばれるたびに、全行（本番 958 行・文字にして約 28MB）の `md5(value::text)` を計算する。
- 1 回の同期で 3 回呼ばれる。アプリから 1 回と、secure-state の関数から 2 回。2 回目は offset 885 の続きのページで、返す行は 0 なのに、全行の md5 をもう一度計算する。
- 本番の pg_stat_statements（12/3 11:01 HST からの合計）：
  - anon：47 回・平均 1,385ms・最大 2,653ms
  - service_role：89 回・平均 924ms・最大 3,886ms
  - アプリの鍵（anon）は 3 秒で打ち切り（`statement_timeout=3s`）。
- 本番の edge logs（12/3 00:00〜16:00 HST）：
  - アプリからの一覧：88 回のうち 15 回が 5xx。p50 1.8 秒・p90 4.1 秒。
  - 関数からの一覧：149 回のうち 4 回が 5xx。

### 1-2. 一覧が失敗すると、アプリは全部を取り直す（失敗が負荷を増やす）

- 一覧が失敗したときのアプリ（`_kvPullRows`）の動き：
  1. key と updated_at だけの一覧に切り替える（`_kvIndexKeys`）。
  2. 印が無いので正確な比べ方ができない（`exact=false`）。
  3. app_state 全部（約 22MB）を 1 回の要求で取り直す。
- edge logs で続けて起きた例（Windows の端末）：
  - 14:15:13：一覧が 500（4.1 秒）
  - 14:15:17：key と updated_at だけの一覧
  - 14:15:19：全部の取り込みが 500（9.7 秒）
  - 14:16:06〜14:16:12：同じことの繰り返し
- 全部の取り込みは 16 時間で 39 回、そのうち 32 回が 5xx。p50 6.5 秒。
- 失敗すると「全部取った時刻」が記録されないので、次の同期でまた全部を取りに行く。
- 合成データでの再現（PostgreSQL を 1 コアに留めた状態。§3 の ⑤′）：
  - 直す前：50 回の同期のうち 42 回で一覧が 57014。その 42 回とも全部の取り込みへ切り替わった。
  - 同じ 90 秒の財務の保存：119 回のうち 11 回が 57014。

### 1-3. 財務の保存の約半分は「変わった項目」の計算（fp_parts）

- `fp_parts`（v1151）の作り：変わった日を記録するため、オブジェクトの項目ごとに `(o -> k)` と `(n -> k)` を引いている。
- daily_actuals の大きさ（本番）：352 日分・約 241KB、保存時は 38KB に圧縮。
- 圧縮されたまま渡るので、項目を引くたびに値の全体を解く。1 回の保存で 2 × 352 回になる。
- 合成データでの時間：
  - 1 回の財務の保存：平均 212ms。そのうち fp_parts が daily_actuals 1 回で約 100ms。
  - 時間切れを 80〜220ms に置くと、5 回とも fp_parts（変更の記録）の中で切れた（§3 の R1）。
- 本番では関数の中の文の時間を記録していない（`pg_stat_statements.track=top`・`track_functions=none`）。本番での fp_parts の時間そのものは測れていない。

### 1-4. ロック待ちではない

- 同じ店を 2 台で同時に保存したとき（④）：
  - 遅れた側は、先の保存が終わるまで（約 0.1 秒）待つ。
  - そのあと 40001（版が違う）で断られる。上書きはしない。
- 財務の保存の `lock_timeout` は 2 秒。ロックを待って切れたなら 55P03 になるはずで、57014 にはならない。
- 本番の 57014 は、保存の中のいろいろな場所で起きていた（prepare の最初・finish の ledger・observe_write・commit）。
  → CPU が足りない（2 コアの Micro）ときに、たまたまその場所で時間切れになったと見ている。
- 混み具合（edge logs）：14:15〜14:20 の 5 分間に 716 の要求、DB の時間の合計 516 秒（2 コアで 600 秒分）。

### 1-5. 失敗した財務の保存（本番の記録で追った）

- 追い方：edge logs（要求の大きさ・時刻・端末の種類）、ledger（反映した記録）、receipt の時刻を突き合わせた。中身は見ていない。

| 時刻（HST） | 端末 | 大きさ | 切れた所 | 判定 |
|---|---|---|---|---|
| 13:42:44 | iPhone | 480,920 B | prepare の最初 | **未反映**（ledger 無し・receipt not-found）。同じ端末からの再送は無い。14:04:43 の F02 の保存は別の端末から 12:44 の版を基にしたもの。この保存の中身が入ったかは**判定不能** |
| 14:04:51 | Windows | 473,117 B | finish（ledger） | **反映済み 1 回**。14:05:13 に同じ大きさで再送 → 14:05:14 F04-A daily-actual.save |
| 14:16:46 | iPhone | 419,748 B | observe_write | **反映済み 1 回**。14:17:45 再送 → 14:17:47 F04-P daily-memo.save |
| 14:17:07 | iPhone（同じ） | 473,167 B | commit | **反映済み 1 回**。14:17:48 再送 → 14:17:50 F04-A daily-actual.save |
| 14:45:44 | iPhone | 499,872 B | （500・11.0 秒） | **未反映**（ledger 無し）。同じ端末からの再送は無い。同じ大きさの F04-K daily-actual.save が 14:53:09 に別の端末から反映。中身が同じかは**判定不能** |
| 14:53:29 | PC（Mac） | 439,631 B | （500・9.9 秒） | **未反映**（ledger 無し）。全店の daily-memo を続けて送った並び（自動の取り込みの形）の中。自動の保存は確かめて放す作り。中身は**判定不能** |

- 二重の反映：無し。反映済みの 3 つは、それぞれ ledger に 1 行だけ。
- 12/3 の 1 日（00:37〜17:17 HST）で見ると：
  - 財務の保存の失敗（500）は 19 件。
  - ledger の行は 74 行・番号 74 種類で、成功の答え（200）の 74 件と同じ数。失敗した要求が書かれた例は無い（57014 は取引ごと取り消される）。
  - 19 件のうち 10 件は、同じ端末から同じ大きさの再送が成功している（反映 1 回）。
  - 残りの 9 件は、同じ端末からの同じ大きさの成功が無い。内わけ：別の端末から同じ大きさが反映 3 件・中身の違う保存が続いた件・17:17 の最新の件。中身は**判定不能**。
- 「保存済み」の表示：
  - 答えを確かめるまで出さない。`committed()` が要求の番号・`status='committed'`・版を確かめてから。
  - 成功の知らせは、確かめたあとに出す（`effects`）。
  - 時間切れのときは「保存結果を確認できません。入力を残しています」。
  - コードと今の試験（`tests/financial-web-*.test.mjs` 86/86）で確かめた。実機では見ていない。

## 2. 直したこと（DB だけ・アプリと関数は変えない）

`supabase/migrations/20261225090000_sync_save_cost.sql`

### 2-1. 一覧の印を、書いたときに 1 回だけ作る

- 新しく置くもの：
  - 表 `app_state_private.digest`（key・at・h・n）
  - 見張り `app_state_digest`（AFTER INSERT/UPDATE/DELETE・行ごと）
- 一覧（`app_state_index`）はこの表から印を読む。今まで同じに保つもの：
  - 返す形と印（`md5(value::text)`・`octet_length(value::text)`）。端末に記録してある印もそのまま使える。
  - 権限・`security invoker`。
- 印が無い行や、印を作ったあとに updated_at が変わった行は、今までどおりその場で計算する。
- 印の表を読めるのは、app_state を読める行の分だけ（RLS：`exists (select 1 from public.app_state …)`）。
  - 秘密の行の印は、アプリの鍵には見えない。
  - アプリの鍵では書けない。見張りの関数は security definer・`search_path=''`。
- 入れるときは、見張りを足してから今ある行の印を作る（同じ取引）。そのあいだ（本番で 1〜2 秒の見込み）app_state への書き込みを待たせる。

### 2-2. fp_parts で、項目ごとに値全体を解かない

- `jsonb_each` を新旧それぞれ 1 回ずつ並べて比べる。
- 答えは v1151 と同じ：名前の並び・最大 51・null・`__st` の包み・配列・1MB を超えると null。
- 権限は v1151 と同じ。アプリの鍵では呼べない。

### 変えないもの

- 財務の保存：`financial_web_commit`・prepare・finish・enforce・版の照らし合わせ・監査の記録（ledger）・`lock_timeout`・`statement_timeout`。
- 「変わった」の合図と変更の記録（sync_signal・change_log）の書き方。
- RLS・Realtime・アプリ・secure-state。

時間切れの一律の延長、自動の再送の追加、競合の確かめや監査を止めることは、どれもしていない。

## 3. 前後の数字（合成データ・同じ機械・同じ台本）

- 入れ物：本番と同じ形の PostgreSQL 17.12（shared_buffers 224MB・max_connections 60・pglz・wal_level logical）。
- 関数：本番の 14 個の写し（コメントと空白を除いて本番と同じ md5）。
- 合成データ：958 行（本番と同じ大きさの分布）。
- 台本：`tests/perf/fin-sync/`。結果：`tests/perf/fin-sync/results/`。
- 「前」は戻す SQL を流した状態（本番と同じ定義）で、「後」と同じ台本で測った。

| 条件 | 指標 | 前 | 後 |
|---|---|---|---|
| ① 財務の保存だけ（3 台 × 8 回） | 保存 p50 / p90 / 最大 | 175 / 502 / 524 ms | 126 / 173 / 181 ms |
| | 失敗 | 0 | 0 |
| ② 同期だけ（4 台 × 6 回） | 同期 p50 / p90 | 2,274 / 2,476 ms | 105 / 156 ms |
| | 一覧（アプリ）p50 | 799 ms | 57 ms |
| | 一覧（関数）p50 | 756 ms | 23 ms |
| ③ ①と②を同時に | 保存 p50 / p90 | 1,179 / 1,320 ms | 202 / 264 ms |
| | 同期 p50 / p90 | 2,346 / 3,948 ms | 210 / 251 ms |
| ④ 同じ店を 2 台で同時に（10 回） | 結果 | 10 回とも 1 台が保存・1 台が 40001・ledger +1・中身は勝った保存のまま | 同じ |
| ⑤ 混んだとき 90 秒（DB 1 コア・保存 3 台・同期 6 台） | 保存 | 117 回中 **17 回 57014**・p50 1,436 ms | 405 回中 **0 回**・p50 144 ms |
| | 同期 | 54 回中 **54 回 57014** | 495 回中 **0 回**・p50 70 ms |
| ⑤′ ⑤ ＋ 一覧が失敗したらアプリと同じく全部を取り直す | 保存 | 119 回中 **11 回 57014** | 409 回中 **0 回** |
| | 同期 | 50 回中 **42 回失敗**（全部の取り込み 42 回） | 495 回中 **0 回**（全部の取り込み 0 回） |

- 1 回の財務の保存の内わけ（①・平均）：
  - 前：commit 212ms。そのうち app_state の更新（見張りを含む）63ms、fp_parts は daily_actuals 1 回で約 100ms。
  - 後：commit 111ms。fp_parts 1.5ms／回、印の見張り 2.6ms／行。
- 全部の取り込み（1 回の要求・約 26MB）は、この変更では速さが変わらない。
  - 何もしていないとき：346 → 315ms。
  - 同期が流れているあいだ：816 → 589ms。

### 切断・時間切れ・再送（`tests/perf/fin-sync/recovery.mjs`・前も後も 40 の確かめがすべて OK）

- R1：時間切れを 5〜400ms の 12 通りに置き、そのあと同じ番号・同じ中身で 2 回送り直す。毎回、次の 3 つを確かめた。
  - 一部だけの保存が無い：2 つの行が両方とも前のまま、または両方とも後。
  - 後片付けが済んでいる：ledger は 0 か 1 行、permits・operations は 0 行。
  - receipt が行と合う。印の表が中身と合う。
  - 送り直しの結果：1 回目で反映し、2 回目は同じ答えを返して書かない（updated_at が変わらない）。
  - 切れた場所：前は 80〜220ms がすべて変更の記録（fp_parts）の中。後は 80ms から先はすべて保存できた。
- R2：保存したのに答えが届かない → receipt は committed（同じ版）→ それでも送り直す → 同じ答え・書かない・ledger 1 行。
- R3：保存の途中で接続を切る → 何も残らない・receipt は not-found → 送り直すと 1 回だけ反映。
- R4：同じ要求を同時に 2 回 → 反映は 1 回・ledger 1 行・どちらも同じ committed。
- R5：古い版を基にした保存（ほかの人が先に保存）→ 40001・上書きしない・ledger に残らない。

### 等しさの試験（`tests/sync-save-cost-sql.test.mjs`・PGlite・7/7）

- 一覧の答えが v1098 と同じ：anon・authenticated・service_role・postgres、接頭辞あり／なし、60 回の書き込み（挿入・中身だけ・updated_at だけ・削除・anon の upsert・キーの変更）のあと。
- 印が無い・見張りを止めて updated_at ごと変えた → その場で計算する。
  - 見張りを止めて updated_at を変えずに中身だけ変えた → 確かめの SQL の 3 が NG にし、作り直しの SQL で直る。
- anon が見られる印は app_state と同じ行だけ。anon と authenticated は書けない。fp_parts は anon から呼べない。
- fp_parts の答えが v1151 と同じ（見本 18・乱数の組 600）。変更の記録の parts も同じ。
- 戻す SQL を 2 回 → v1098・v1151 の本体に戻る・行は変わらない・入れ直せる。
- わざと壊した写しでは失敗する：
  - 見張りから UPDATE を外す
  - fp_parts を left join にする
  - 印の表の RLS を true にする

## 4. 入れ方・戻し方・確かめ（本番は Moto さんの OK のあと）

1. 入れる前の値を取る（読むだけ）：`db/sync-save-cost-effect.sql` と、下の edge logs の集計。
2. 空いている時間に `supabase/migrations/20261225090000_sync_save_cost.sql`。
   - 1〜2 秒、app_state への書き込みが待つ。
   - 財務の保存がこの間に 2 秒を超えて待つと 55P03 になる。アプリは答えを確かめて、同じ番号で送り直す（R1 と同じ流れ）。
3. `db/sync-save-cost-check.sql`（読むだけ）。1〜10 がすべて OK。
   - 10 は財務の保存の 4 つの関数が 12/3 と同じこと。
4. 戻すとき：`db/sync-save-cost-rollback.sql`（2 回流しても同じ）。
   - 行は変わらない。端末の印もそのまま使える（同じ md5）。
5. 確かめの 3 が NG のとき（見張りを止めて書いた場合だけ）：`db/app-state-digest-rebuild.sql`。

### 本番の前の値（12/3）

- pg_stat_statements（11:01 HST からの合計）：

| 種類 | 役割 | 回数 | 平均 | 最大 | 合計 |
|---|---|---|---|---|---|
| Realtime（変更の配信） | supabase_admin | 39,002 | 14.8ms | 12,791ms | 577s |
| app_state の読み込み（ほか） | anon | 1,278 | 124ms | 2,804ms | 159s |
| index（一覧） | service_role | 89 | 924ms | 3,886ms | 82s |
| index（一覧） | anon | 47 | 1,385ms | 2,653ms | 65s |
| app_state の書き込み | anon | 122 | 424ms | 2,704ms | 52s |
| financial_web_commit | anon | 40 | 1,029ms | 2,759ms | 41s |

- 失敗した文は pg_stat_statements に入らない。失敗の数は edge logs で見る。
- edge logs（12/3 00:00〜16:00 HST）：

| 種類 | 回数 | 5xx | p50 | p90 |
|---|---|---|---|---|
| アプリの一覧 | 88 | 15 | 1.8s | 4.1s |
| 関数の一覧 | 149 | 4 | 1.0s | 5.0s |
| 財務の保存 | 83 | 17 | 2.6s | 12.1s |
| 全部の取り込み | 39 | 32 | 6.5s | 25.1s |
| app_state の書き込み | 223 | 60 | 2.5s | 17.1s |
| app_state の読み込み（ほか） | 3,234 | 49 | 0.3s | 1.8s |

### 入れたあとに Codex が流す集計（読むだけ・前と同じ時間帯の長さで比べる）

- `db/sync-save-cost-effect.sql`：入れて半日〜1 日たってから。
- edge logs（Supabase の logs の SQL・期間は 24 時間以内）：

```sql
select multiIf(log_attributes['request.path']='/rest/v1/rpc/app_state_index' and log_attributes['request.headers.user_agent'] like '%SupabaseEdgeRuntime%', 'index_edge',
               log_attributes['request.path']='/rest/v1/rpc/app_state_index', 'index_app',
               log_attributes['request.path']='/rest/v1/rpc/financial_web_commit', 'fin_commit',
               log_attributes['request.path']='/rest/v1/app_state' and log_attributes['request.method']='GET' and log_attributes['request.search'] like '%not.like.invoice_purchase_%' and log_attributes['request.search'] like '%value%', 'full_pull',
               log_attributes['request.path']='/rest/v1/app_state' and log_attributes['request.method']='POST', 'app_state_post',
               log_attributes['request.path']='/rest/v1/app_state', 'app_state_get', 'other') kind,
       count() n, countIf(toInt32OrZero(log_attributes['response.status_code']) >= 500) e5,
       round(quantile(0.5)(toFloat64OrZero(log_attributes['response.origin_time']))) p50,
       round(quantile(0.9)(toFloat64OrZero(log_attributes['response.origin_time']))) p90
  from logs
 where source = 'edge_logs' and log_attributes['request.method'] != 'OPTIONS'
   and log_attributes['request.path'] in ('/rest/v1/rpc/app_state_index', '/rest/v1/rpc/financial_web_commit', '/rest/v1/app_state')
 group by kind order by n desc
```

- 見込み：
  - 一覧（アプリ・関数）の p50 が 100ms 前後になり、5xx がほぼ無くなる。
  - 全部の取り込みは週に 1 回の分だけに減る。
  - 財務の保存の 5xx が減る。
  - 外れたら、確かめの SQL の結果と一緒に記録する。

## 5. 確かめていないこと

1. **本番での効き目**：入れていないので、まだ無い。§4 の集計で比べる。
2. **本番での fp_parts の時間**：関数の中の文の時間を本番は記録していない。合成データの値と本番の大きさからの見込みだけ。
3. **Realtime（WAL の配信）**：pg_stat_statements で最大（合計 577 秒・最大 12.8 秒）。
   - app_state が配信の対象（publication）にあるので、大きな行を書くたびに解いている。
   - アプリが購読しているのは notifications・lala_tasks・Tip の 3 つだけ。
   - 減らすにはアプリの変更が要る。今回は変えていない。
4. **全部の取り込みが本番で 3 秒を超える理由**：合成データでは DB の部分は 0.3〜0.8 秒。混み・Micro の CPU・PostgREST の待ちを分けて測れていない。
   - 今回の直しで「一覧の失敗 → 全部の取り込み」は無くなる見込み。
   - 残るもの：週に 1 回の全部の取り込みと、失敗すると次の同期でまたやり直す作り。
5. **500 まで 9.9〜11 秒かかった要求**：DB の 3 秒より長い。PostgREST の接続の空き待ちと見ているが、確かめていない。
6. **14:59 HST の書き込みの集まり**：1 台の iPhone から約 70 の要求がほぼ同時。spl_skill の分割の行 72・財務ではない。今回は触っていない。
7. **自動の保存の大きさ**：全店の daily-memo を続けて送る保存は、1 回ごとに daily_actuals 全体（0.4〜0.5MB）を送り、監査に約 0.9MB を残す。今回は変えていない。
8. **見張りを止めて app_state を書く場所**：このリポジトリの中には無い（試験だけ）。ほかの所（Codex 側・手作業の SQL）にあるかは確かめていない。
9. **端末での表示**：「保存済み」が答えのあとだけ出ることは、コードと試験で確かめた。実機では見ていない。
