# FTM → Funergy＋：通常レシート・立替・ガソリン代の受け渡し（案・Codex への頼み）

UI案114（`docs/RECEIPT_FLOW_UI114_JA.md`）の Moto さんの答え（2026-12-08 10:39 HST）に合わせた、FTM と Funergy＋ のあいだの約束の案です。Funergy＋ 側は段階 2（通常レシート）・段階 3（立替・ガソリン代）で作ります。FTM のソースはこの環境から見られないので、**今の FTM の申請・承認・レシートの画面と添付の保管を Codex に確かめてもらい、合わない所を直してから決めます。**

## 答えから決まっていること

| # | 答え | この約束で |
|---|---|---|
| 2 | Drive に置くのは Funergy＋ | FTM は Drive と QuickBooks の鍵を持たない。原本のバイトを Funergy＋ に送り、Funergy＋ が店の Drive に保存して記録する |
| 3 | 立替・ガソリン代の申請と上長の承認は FTM だけ | 承認が済んだ版だけを FTM が送る。承認前・差戻し中・却下の添付は FTM の非公開の保管のまま（Funergy＋ に来ない） |
| 4 | 食材の立替は経理の確認で店の仕入を 1 回 | FTM は「食材」の印（費目）を送るだけ。仕入の記録は Funergy＋ の経理の確認で 1 回 |
| 6 | 受領・経理の確認は記録しない | 状態は「送信済み」まで |
| 7 | ChatGPT は Invoice だけ・レシートを追加で転送 | 通常レシートも Funergy＋ の同じ QuickBooks の台帳に積む（1 件 1 行・送る担当は台帳の担当） |

## 呼び方

- Funergy＋ の Edge Function `ftm-expense`（新しく作る）。**FTM のサーバーだけ**が呼ぶ（ブラウザから呼ばない）。
- `Authorization: Bearer <FTM_PLUS_EXPENSE_TOKEN>`。Funergy＋ の `FTM_EXPENSE_TOKEN` と同じ 32 バイト以上のランダムな値（検証と本番で別）。比べるのは長さを揃えた定数時間（ftm-benefits と同じ）。
- 本人：FTM が確かめた本人の Funergy＋ の社員 ID（`emp_id`）を送る。Funergy＋ は在籍・店舗の所属を自分のマスターで確かめる。
- 本文は JSON。原本は `files: [{ name, mime, base64, sha256 }]`（PDF・JPEG・PNG、1 つ 15 MB まで。HEIC は FTM で JPEG にしてから）。

## 操作

| 操作 | 送るもの（主なもの） | Funergy＋ がすること | 返すもの |
|---|---|---|---|
| `config` | `emp_id` | | 店舗（id・名前・使える）・費目（id・名前 日／英・種類 食材／備品／ガソリン／その他・立替できるか）・申請の種類 |
| `receipt_put`（通常レシート） | `evidence_id`（FTM が作る・`EV-` で始まる・二度と使わない）・`emp_id`・`store_id`・`category_id`・`purpose`・`amount`（任意）・`files` | 店の Drive の「Receipts」に保存 → 取り込み（明細ごとに食材／それ以外）→ 名前 → QuickBooks の台帳 | `{ evidence_id, state }` |
| `expense_approved`（立替・ガソリン代） | `request_id`（FTM の申請 ID）・`version`（再申請の回数）・`kind`（reimburse／gas）・`emp_id`・`store_id`・`approver_emp_id`・`approved_at`・`used_on`・`amount`・`category_id`・`purpose`・ガソリン代は距離など・`files` | 経理レビューに「確認待ち」で載せる（`wr_requests`）。証憑を Drive の「Reimbursements」に保存（QuickBooks の対象外の印） | `{ request_id, version, state }` |
| `expense_withdraw` | `request_id`・`version`・`reason` | 経理が確認する前だけ取り下げ（確認済み・支払済みは断る） | `{ state }` |
| `status` | `evidence_ids[]`・`request_ids[]`（100 まで） | 読むだけ | それぞれの状態（下） |

### 同じものを二度送ったとき

- `receipt_put`：同じ `evidence_id`・同じ中身（sha256）なら同じ答え。同じ `evidence_id` で中身が違えば `evidence_conflict`（新しい ID で送り直す）。
- `expense_approved`：同じ `request_id`・`version`・`approver_emp_id`・`approved_at`・金額・添付なら同じ答え。違えば `version_conflict`。前の版より古い `version` は `stale_version`。
- 通信が切れて答えが分からないときは、同じ本文で送り直す（二重にならない）。

### 状態（`status` の答え）

- レシート：`received`（受け取った）→ `reading` → `exception`（何が分からないか：`reasons`）／`posted`（反映）→ `qb_queued` → `qb_sent`（送信済み）／`qb_unknown`（結果不明）。受領・経理の確認は記録しない（答え 6）。
- 立替・ガソリン代：`accounting`（経理の確認待ち）→ `returned`（経理が差戻し：`note`）／`checked_unpaid`（確認済み・未払い）→ `paid`（支払済み・支払日）。`withdrawn`。差戻しのあと FTM で直して上長がまた承認したら、`version` を 1 つ上げて `expense_approved` を送る。

## Codex に確かめてほしいこと

1. FTM の今の画面：通常レシートの登録・立替／ガソリン代の申請・上長の承認・差戻し・却下・再申請（同じ申請 ID の版で追えるか）。
2. 添付の保管：どこに・いつまで・本人と上長だけが見られるか。承認のあとに FTM のサーバーが原本を取り出して送れるか。
3. 上長は誰か：FTM が Funergy＋ の社員・上長のマスターをどう同期しているか（`approval_rules` と合うか）。
4. 社員 ID の対応（FTM の本人 ↔ Funergy＋ の社員 ID）が全員そろっているか。
5. 上の操作・名前で FTM の側が作れるか（合わない所は案を直す）。

Funergy＋ の側の実装・試験（合成データ）は Claude が段階 2・3 で行い、試験の記録とこの文書を同じ PR で更新します。
