# アプリのレシート → QuickBooks（v1266・関数と SQL だけ・アプリは変えない）

- 依頼：Moto さん 2026-12-09。18:30 HST の答え 4「（アプリと FTM の）両方転送できるように・1 月 1 日以降は FTM に絞る」・5「今からできるように」、
  確かめの答え「アプリと FTM の両方」「Funergy＋ の Gmail から送る」「これから登録する分だけ」、20:54 HST「登録したらすぐ送る」。
- 入れる順：`deploy/invoice-app-receipt-qb-v1266/手順.md`。本番に入れるのは Moto さんの OK のあと。

## 1. 流れ

1. 社員がアプリの「レシート管理」でレシートを登録（今までどおり）→ アプリが写真を drive-sync で Drive に保存し、その記録（`spl_invoices_<店>` の `driveFileId`）を残す。
2. invoice-intake の取り込み（5 分ごと）が、アプリの記録から**スイッチを入れたあとに登録したレシート**を探す（記録の番号 `inv<時刻>` の時刻で判定・2027-01-01 00:00 ハワイ時間より前まで）。
   消したもの・Drive に写真が無いもの・レシートでないもの（業者 Invoice）は対象外。
3. Drive から原本を読み、SHA-256 を出して QuickBooks の台帳（`invoice_qb_outbox`）に入れる。原本は `invoice_files` に source `app`・intake_status `archived`
   （過去の原本と同じ扱い：AI で読まない・反映しない・名前を変えない・整理しない・仕入に数えない）。
4. 同じ回の送信の段で、Funergy＋ の Gmail から 1 通（件名に名前と 3 つの印・添付は原本 1 つ）。送る前に Gmail の送信済みを調べ、もう送ってあれば送らない。
   結果不明・止まった・通知・台帳の画面は invoice と同じ。
5. **人が確かめる前に送る**（Moto さん「登録したらすぐ送る」）。経理レビュー・買い出しへの反映など、アプリの今までの流れは変えていない。

## 2. 送らないもの（記録して、二度と見ない）

| 理由 | いつ |
|---|---|
| `drive_missing`・`drive_no_access`・`drive_trashed` | Drive に無い・読めない・ゴミ箱 |
| `unsupported_type`・`too_large` | 写真・PDF 以外（JPEG・PNG・GIF・HEIC・HEIF・WebP・PDF だけ）・20 MB を超える |
| `same_content` | 同じ写真（中身）がもう台帳にある（2 回登録したなど） |
| `known_file` | その原本はもう取り込みにある（Drive の invoice のフォルダに置いたもの） |
| `store_unknown` | 取り込みに無い店（`OFFICE` など） |
| `outside_window` | スイッチを入れる前・2027-01-01 以降に登録した（記録するときにもう一度確かめる） |

Drive が答えない（制限・サーバーのエラー）ときは記録せず、次の回にもう一度。1 回に 3 件まで（その回の送信の段で送るため。12/9 に送る回が CPU の上限で止まったので、少なくした）。

## 3. 作ったもの

| | |
|---|---|
| SQL | `supabase/migrations/20261231110000_invoice_app_receipt_qb.sql`（`db/invoice-intake.sql` も同じ）：表 `invoice_app_receipts`（公開の鍵で読めない）・設定 `app_receipt_qb`（`{enabled:false, since:null, until:2027-01-01T10:00Z}`）・関数 `invoice_app_receipt_due`・`invoice_app_receipt_put`（service_role だけ）・`invoice_qb_send_context` の置き換え（アプリのレシートは archived のときだけ送る・QuickBooks の開始日では止めない。ほかは前のまま）。段階 2 が無い・送る前の確かめの中身が想定と違えば止まる（何も変えない）。戻す：`db/invoice-app-receipt-qb-rollback.sql` |
| 関数 invoice-intake | `appReceiptStep`（取り込みの回の QuickBooks の段の前）・`APP_RECEIPT_TYPES`・`APP_RECEIPT_MAX_BYTES`。入れる一式の 1 ファイル版は本番 v30 との差がこの段だけ |
| 入れる一式 | `deploy/invoice-app-receipt-qb-v1266/`（SQL の写し・確認の SQL・1 ファイル版・ON／OFF の SQL・source.json・手順） |

## 4. 試験（合成データ）

| 試験 | 結果 |
|---|---|
| `tests/invoice-app-receipt-qb.test.mjs`（本物の SQL を PGlite・本物の invoice-intake・偽の Drive とメール） | 9/9：OFF（スイッチ・台帳・送る担当）では何もしない・登録したレシートを同じ回に 1 回だけ送る（読まない・反映しない・台帳の画面に出る）・期間（スイッチの前・1/1 以降・12/31 23:59:59 は送る）・消したもの／Drive に無いもの／Invoice は送らない・同じ写真は 1 回・2 つめの店と包んだ形も読む・1 回 3 件・Drive に無い／ゴミ箱／ほかの種類は記録して送らない・Drive が答えないときは次の回・送信済みにあれば送り直さない・送る前の確かめ（archived 以外は送らない・過去の原本は送らない）・ブラウザの鍵で呼べない |
| `tests/invoice-app-receipt-qb-deploy.test.mjs` | 2/2：一式の中身・1 ファイル版が今のソースの束・手順の順・確認の SQL は読むだけ・段階 2 が無い／確かめの中身が違うと止まって何も変えない・2 回流して同じ・ON は送る担当が Gmail でないと止まる・ON し直しても最初の時刻・戻す SQL で確かめが前の形 |
| 書き換え試験（`INVOICE_MUTATION_ONLY`） | 新しい 11 ケース＋目印を直した 1 ケース：12/12 で試験が気づく |
| invoice の試験（mutations 以外・33 ファイル＋ftm-reimburse） | すべて成功（移行の一覧・関数の数 143・表の数 28・目印を新しい migration に合わせた） |

本番の Drive・Gmail・QuickBooks・アプリの実機は未確認（本番に入れていない）。drive-sync の保存と invoice-intake の Drive の読み取りは同じ Google の接続（`drive_oauth`）を使う作り
（invoice-intake は環境変数が無いときそれを使う）。本番で読めなければ `drive_no_access` と記録される（入れた最初の回に確かめる）。

## 5. 決めてほしいこと（Moto さん）

1. 本番に入れてよいか（手順の 1〜4。4 で ON にした時刻から登録したレシートが対象）。
2. 送る相手（QuickBooks の受け取りのアドレス）は invoice と同じでよいか（今の作りは同じ）。
