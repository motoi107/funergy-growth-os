# FTM → Funergy＋：通常レシート・立替・ガソリン代の受け渡し（Codex への頼み）

UI案114（`docs/RECEIPT_FLOW_UI114_JA.md`）の Moto さんの答え（2026-12-08 10:39 HST）に合わせた、FTM と Funergy＋ のあいだの約束です。

- **通常レシート（段階 2・v1262）**：Funergy＋ 側は作った（`supabase/functions/ftm-expense/`・`deploy/invoice-ftm-receipts-v1262/`・試験 `tests/invoice-ftm-receipts.test.mjs`）。下の「通常レシート」はその実際の約束です。本番には未反映（Moto さんの OK 待ち）。
- **立替・ガソリン代（段階 3）**：まだ案です。FTM のソースはこの環境から見られないので、**今の FTM の申請・承認・レシートの画面と添付の保管を Codex に確かめてもらい、合わない所を直してから決めます。**

## 答えから決まっていること

| # | 答え | この約束で |
|---|---|---|
| 2 | Drive に置くのは Funergy＋ | FTM は Drive と QuickBooks の鍵を持たない。原本のバイトを Funergy＋ に送り、Funergy＋ が店の Drive に保存して記録する |
| 3 | 立替・ガソリン代の申請と上長の承認は FTM だけ | 承認が済んだ版だけを FTM が送る。承認前・差戻し中・却下の添付は FTM の非公開の保管のまま（Funergy＋ に来ない） |
| 4 | 食材の立替は経理の確認で店の仕入を 1 回 | FTM は「食材」の印（費目）を送るだけ。仕入の記録は Funergy＋ の経理の確認で 1 回 |
| 6 | 受領・経理の確認は記録しない | 状態は「送信済み」まで |
| 7 | ChatGPT は Invoice だけ・レシートを追加で転送 | 通常レシートも Funergy＋ の同じ QuickBooks の台帳に積む（反映して名前を変えたものだけ・送る担当は台帳の担当のまま） |

## 呼び方（通常レシート・作った形）

- Funergy＋ の Edge Function `ftm-expense`（`POST https://<project>.supabase.co/functions/v1/ftm-expense`・Verify JWT は OFF）。**FTM のサーバーだけ**が呼ぶ。`Origin` のある要求（ブラウザ）は 403。
- `Authorization: Bearer <鍵>`。鍵は FTM が作る 32〜512 文字のランダムな値（検証と本番で別）。Funergy＋ が持つのは **鍵の SHA-256（16 進 64 文字）だけ**（`invoice_settings` の `ftm` = `{ sha256, enabled }`）。比べるのは SHA-256 どうしを定数時間で。鍵そのものはチャットにもリポジトリにも書かない。`enabled` が false・鍵が違う・無いときは 401（ほかは何も読まない）。
- 本文は JSON（14.5 MB まで）。`{ "op": "<操作>", ... }`。
- 本人：FTM が確かめた本人の Funergy＋ の社員 ID（`emp_id`）を送る。Funergy＋ は従業員マスターで在籍を確かめる（従業員マスターと同じ決まりで止めた人は断る：退職・OS の利用停止。`data` の状態を先に見る。12/9 の Codex のレビュー）。

## 操作（通常レシート）

| 操作 | 送るもの | Funergy＋ がすること | 返すもの |
|---|---|---|---|
| `config` | `emp_id`（任意） | 読むだけ | `employee`（`emp_id` を送ったとき：`{ ok, name, store }`・マスターに無ければ `{ ok:false }`）・`stores`（`store_id`・`label`・`ready`＝Drive の店のフォルダがある）・`categories`（`id`・`name_ja`・`name_en`・`kind` food／supply／gas／other・`receipt`＝通常レシートに使える・`reimburse`＝立替に使える）・`receipt`（`max_bytes` 10485760・`mime`） |
| `receipt_put` | `evidence_id`（FTM が作る・`^EV-[A-Za-z0-9_-]{4,60}$`・二度と使わない）・`emp_id`・`store_id`・`category_id`（`receipt` が true のもの）・`purpose`（任意・200 文字まで）・`amount_cents`（任意・整数のセント・0〜100000000）・`files`（**ちょうど 1 つ**：`{ name, mime, base64, sha256 }`） | 店の Drive の `FTM Receipts` フォルダ（店のフォルダの直下・無ければ作る）に `FTM_<ハワイの日付>_<evidence_id>.<拡張子>` で保存 → 次の取り込み（5 分以内）で invoice と同じに読む（食材／それ以外は費目で決まる・`amount_cents` と合計が違えば要確認）→ 反映で名前を変える → QuickBooks の台帳 | そのレシートの状態（`status` の 1 行） |
| `status` | `evidence_ids[]`（100 まで・同じ形） | 読むだけ | `{ receipts: [ { evidence_id, state, reasons?, posted_at?, sent_at? } ] }` |

- 原本：PDF・JPEG・PNG（中身の先頭のバイトでも確かめる）・1 つ 10 MB まで・`sha256` は原本のバイトの SHA-256（16 進）。複数ページのレシートは 1 つの PDF にする。HEIC は FTM で JPEG にしてから。
- 同じ証憑 ID・同じ中身（`emp_id`・`store_id`・`category_id`・`purpose`・`amount_cents`・原本の sha256・mime。ファイル名は含まない）なら同じレシート：何度送っても Drive に 1 つ・記録 1 つで、今の状態を返す。中身が違えば 409 `evidence_conflict`（新しい ID で送り直す）。
- 通信が切れて答えが分からないとき・`retry: true` の答えのとき・`status` が `saving` のときは、**同じ本文で**少し待って送り直す（二重にならない）。送り直すまで、そのレシートは保存が済んでいない。
- 原本の Drive の ID は、上げる前に Drive に作らせて証憑と一緒に記録する（12/9 の Codex のレビュー）。あとの送信は、その ID で上げるかその ID の原本を使う：リースが切れた送信と次の送信が重なっても、だれかがフォルダを動かしても、原本は 1 つ（Drive は同じ ID の 2 つめを作らない）。
- 1 つの証憑 ID は 1 度に 1 つだけ保存する（10 分のリース。Edge Function が動ける時間（有料 400 秒・無料 150 秒）より長いので、遅い回線の保存に次の送信が重ならない）。その間の送信は `busy`。前の保存の関数が止まったときは、10 分たてば次の送信が続きから保存する（Drive に上がっていれば、その原本を使う）。

### 状態（`state`）

| state | 意味 |
|---|---|
| `not_found` | その ID は届いていない |
| `saving` | 保存が済んでいない（前の送信が途中で止まった・まだ保存中）。`retry: true` 付き。**同じ本文で送り直す**（2026-12-08 まで `received` と答えていた：FTM が「済んだ」と取り違えると、そのレシートが Drive にあっても記録されないまま残る） |
| `reading` | 取り込みの待ち・読み取り中（読み取りの失敗は 6 回までやり直す） |
| `exception` | 要確認。`reasons`：`[{ code, ja, en }]`（例 `ftm_amount_differs` 申告額と合計が違う・`total_mismatch`・`vendor_unknown`） |
| `duplicate` | 同じ原本が前に届いている |
| `rejected` | 経理が取り消した |
| `failed` | 読めない・Drive の原本が無い（`reasons` に理由） |
| `held` | 止まっている。`reasons`：`outside_store_folders`（だれかが原本かフォルダを店のフォルダの外に動かした。Funergy＋ は店のフォルダの外の原本の名前を変えず・動かさず・QuickBooks に送らない。Funergy＋ で店のフォルダに戻すと続く）。FTM は送り直さない（12/9 の Codex のレビュー） |
| `posted` | 反映済み（QuickBooks の台帳はまだ） |
| `qb_queued` → `qb_sent` | 台帳に入った → 送信済み（`sent_at`）。`qb_unknown` 結果不明・`qb_failed` 失敗が続いた |

受領・経理の確認は記録しない（答え 6）。

### 失敗の答え

| HTTP | `error` | FTM がすること |
|---|---|---|
| 400 | `bad_json`・`bad_value`・`unknown_op`・`bad_file`・`sha_mismatch` | 送るものを直す |
| 401 | `unauthorized` | 鍵を確かめる（受け付けが OFF のときも 401） |
| 403 | `origin` | ブラウザから呼ばない |
| 409 | `evidence_conflict` | 新しい証憑 ID で送る |
| 409 | `busy`（`retry: true`） | 同じ ID の前の送信が保存中（最大 10 分）。少し待って同じ本文で |
| 409 | `store_not_ready`・`category_not_usable`・`employee_not_active`・`drive_file_conflict` | 人が確かめる（店の Drive・費目・在籍） |
| 413 | `too_large` | 10 MB 以下にする |
| 503 | `drive_unavailable`・`unavailable`（`retry: true`） | 少し待って同じ本文で |
| 500 | `error`（`retry: true`） | 少し待って同じ本文で。続くなら知らせる |

## 立替・ガソリン代（段階 3・案）

| 操作 | 送るもの（主なもの） | Funergy＋ がすること | 返すもの |
|---|---|---|---|
| `expense_approved` | `request_id`（FTM の申請 ID）・`version`（再申請の回数）・`kind`（reimburse／gas）・`emp_id`・`store_id`・`approver_emp_id`・`approved_at`・`used_on`・`amount_cents`・`category_id`（`reimburse` が true のもの）・`purpose`・ガソリン代は距離など・`files` | 経理レビューに「確認待ち」で載せる（`wr_requests`）。証憑を Drive の「Reimbursements」に保存（QuickBooks の対象外の印） | `{ request_id, version, state }` |
| `expense_withdraw` | `request_id`・`version`・`reason` | 経理が確認する前だけ取り下げ（確認済み・支払済みは断る） | `{ state }` |
| `status` | `request_ids[]` を足す | 読むだけ | それぞれの状態 |

- 同じ `request_id`・`version`・`approver_emp_id`・`approved_at`・金額・添付なら同じ答え。違えば `version_conflict`。前の版より古い `version` は `stale_version`。
- 状態：`accounting`（経理の確認待ち）→ `returned`（経理が差戻し：`note`）／`checked_unpaid`（確認済み・未払い）→ `paid`（支払済み・支払日）。`withdrawn`。差戻しのあと FTM で直して上長がまた承認したら、`version` を 1 つ上げて `expense_approved` を送る。

## Codex に確かめてほしいこと

1. FTM の今の画面：通常レシートの登録・立替／ガソリン代の申請・上長の承認・差戻し・却下・再申請（同じ申請 ID の版で追えるか）。
2. 添付の保管：どこに・いつまで・本人と上長だけが見られるか。承認のあとに FTM のサーバーが原本を取り出して送れるか。
3. 上長は誰か：FTM が Funergy＋ の社員・上長のマスターをどう同期しているか（`approval_rules` と合うか）。
4. 社員 ID の対応（FTM の本人 ↔ Funergy＋ の社員 ID）が全員そろっているか。
5. 通常レシートの上の約束で FTM の側が作れるか（証憑 ID の作り方・送り直し・`status` を見に来る間隔・鍵の置き場所）。合わない所は知らせてもらい、Funergy＋ 側を直す。
6. 鍵：FTM のサーバーの秘密に置き、その SHA-256 だけを Moto さんに渡す（`deploy/invoice-ftm-receipts-v1262/手順.md` の 6）。
