# アプリのレシート → QuickBooks（v1266・関数と SQL だけ・アプリは変えない）

- 依頼：Moto さん 2026-12-09。18:30 HST の答え 4「（アプリと FTM の）両方転送できるように・1 月 1 日以降は FTM に絞る」・5「今からできるように」、
  確かめの答え「アプリと FTM の両方」「Funergy＋ の Gmail から送る」「これから登録する分だけ」、20:54 HST「登録したらすぐ送る」。
- 入れる順：`deploy/invoice-app-receipt-qb-v1266/手順.md`。本番に入れるのは Moto さんの OK のあと。

## 0. Codex の再レビュー（2026-12-10T17:16Z・`9b2beecd`・要修正）への直し

| 指摘 | 直し |
|---|---|
| P1 送る原本がその店のレシートだと確かめていない | サーバーが確かめられる結び付けだけで送る（下の 1 の 3）。結び付けられないものは記録して送らない |
| P1 正しい画像への再提出が送られない・読む途中の再提出で古い画像が送られる | 台帳を「店・番号・Drive の原本」ごとに。古い原本の失敗は新しい原本に引き継がない。待ちに入れるときと送る直前に、アプリの今の記録がまだその原本かを確かめる（違えば外して送らない）。前の原本がもう送られていれば、新しい原本は送らずに人が確かめる |
| P2 先頭 3 件の一時障害で 4 件目が送られない | 原本ごとに「もう一度読む時刻」（5・10・20・40・以後 60 分）。待っているもののあいだも次のものは進む |
| P2 別の店で同じミリ秒の登録 | 店と番号で区別（同じ写真の二重送信は今までどおり中身と宛先で 1 回） |
| Claude の P3 | Drive が読めない（no access）も記録せず時間をおいてもう一度・大きさが分からないは `size_unknown`。毎回の探しは本番で 46 ms（下の 4） |

## 1. 流れ

1. 社員がアプリの「レシート管理」でレシートを登録（今までどおり）→ アプリが写真を Storage（invoices）に上げ（`<店の名前>/<年月>/inv_<時刻>.pdf`）、drive-sync で Drive に写し、
   その記録（`spl_invoices_<店>` の `imagePath`・`driveFileId`）を残す。
2. invoice-intake の取り込み（5 分ごと）が、アプリの記録から**スイッチを入れたあとに登録したレシート**を探す（自分の店の一覧にあるもの・番号 `inv<時刻>` の時刻で判定・
   2027-01-01 00:00 ハワイ時間より前まで）。消したもの・Drive に写真が無いもの・レシートでないもの（業者 Invoice）は対象外。古いものから 1 回に 3 件まで。
3. **送ってよい原本かを確かめる**（データベースが先・読むのはそのあと）：
   - アプリの今の記録がまだその原本（`driveFileId`・`imagePath`）で、消していない
   - 取り込みにある店で、写真のアップロード（Storage の記録 `storage.objects`）が**その店のフォルダ**（店の名前＝`invoice_stores.label`）にあり、スイッチの 1 日前より新しい
   - そのアップロードも Drive の原本も、ほかの記録（レシート・Invoice・立替・チェック。消したものも含む）が使っていない
   - そのあと worker が Drive の原本とアップロードの両方を読み、**中身（SHA-256）が同じ**ときだけ待ちに入れる
4. 原本は `invoice_files` に source `app`・intake_status `archived`（過去の原本と同じ扱い：AI で読まない・反映しない・名前を変えない・整理しない・仕入に数えない）。
5. 同じ回の送信の段で、Funergy＋ の Gmail から 1 通（件名に名前と 3 つの印・添付は原本 1 つ）。送る直前にもアプリの今の記録がまだその原本かを確かめる。
   送る前に Gmail の送信済みを調べ、もう送ってあれば送らない。結果不明・止まった・通知・台帳の画面は invoice と同じ。
6. **人が確かめる前に送る**（Moto さん「登録したらすぐ送る」）。経理レビュー・買い出しへの反映など、アプリの今までの流れは変えていない。

## 2. 送らないもの（原本ごとに記録）

| 理由 | いつ |
|---|---|
| `no_upload_record`・`other_store_upload`・`upload_before_window` | 写真のアップロードの記録が無い・ほかの店のフォルダ・スイッチより前のアップロード |
| `shared_original` | アップロードか Drive の原本を、ほかの記録も使っている |
| `original_mismatch` | Drive の原本とアップロードの中身が違う |
| `upload_missing` | アップロードの記録はあるが中身が読めない（消えた） |
| `drive_missing`・`drive_trashed` | Drive に無い・ゴミ箱 |
| `unsupported_type`・`too_large`・`size_unknown` | 写真・PDF 以外（JPEG・PNG・GIF・HEIC・HEIF・WebP・PDF だけ）・20 MB を超える・大きさが分からない |
| `same_content` | 同じ写真（中身）がもう台帳にある（2 回登録したなど）。同じレシートの前の原本が送る前に外れたときは、その行を取り戻して送る |
| `known_file` | その原本はもう取り込みにある（Drive の invoice のフォルダに置いたもの） |
| `store_unknown`・`duplicate_entry`・`not_receipt` | 取り込みに無い店（`OFFICE` など）・一覧に同じ番号が 2 つ・レシートでなくなった |
| `outside_window` | スイッチを入れる前・2027-01-01 以降に登録した（記録するときにもう一度確かめる） |
| `resubmitted_after_sent` | **前の写真がもう送られた（または送ったか分からない）レシートの、差し替えた写真**。自動で 2 回は送らず、経理が確かめる |

もう一度読む（`retry`・記録しても送れるようになる）：Drive が答えない・Drive が読めない（接続を直せば送られる）・Storage が答えない・途中のエラー。
5・10・20・40 分、以後 60 分ごと。待っているもののあいだも次のレシートは進む。

外す（`superseded`）：待ちに入れたが送る前に、そのレシートが別の写真になった・消された（台帳の行は `cancelled`・`app_superseded`／`app_entry_deleted`）。新しい写真はそのまま送られる。

## 3. 作ったもの

| | |
|---|---|
| SQL | `supabase/migrations/20261231110000_invoice_app_receipt_qb.sql`（`db/invoice-intake.sql` も同じ）：表 `invoice_app_receipts`（主キー＝店・番号・Drive の原本・公開の鍵で読めない）・設定 `app_receipt_qb`（`{enabled:false, since:null, until:2027-01-01T10:00Z}`）・関数 `invoice_app_receipt_entry`・`_due`・`_put`・`_set_aside`（service_role だけ）・`invoice_qb_send_context` の置き換え（アプリのレシートは archived で、アプリの今の記録がまだその原本のときだけ送る・QuickBooks の開始日では止めない。ほかは前のまま）。段階 2 が無い・送る前の確かめの中身が想定と違えば止まる（何も変えない）。戻す：`db/invoice-app-receipt-qb-rollback.sql` |
| 関数 invoice-intake | `appReceiptStep`（取り込みの回の QuickBooks の段の前）・Storage の読み取り（service role・アップロードと Drive の原本の照合だけ）・送る直前の外し（`APP_SET_ASIDE`）。入れる一式の 1 ファイル版は本番 v30 との差がこれだけ |
| 入れる一式 | `deploy/invoice-app-receipt-qb-v1266/`（SQL の写し・確認の SQL・1 ファイル版・ON／OFF の SQL・source.json・手順） |

## 4. 試験と本番で読んだこと

| 試験 | 結果 |
|---|---|
| `tests/invoice-app-receipt-qb.test.mjs`（本物の SQL を PGlite・本物の invoice-intake・偽の Drive・Storage・メール） | 16/16。Codex の 4 つの指摘の試験（原本の結び付け 6 通り・再提出 ①②・送る前の再提出と削除・送った後の差し替えと同じ写真・先頭 3 件の障害・同じミリ秒の 2 店）を含む。**直す前の `9b2beecd` では 16 のうち 12 が落ちる** |
| `tests/invoice-app-receipt-qb-deploy.test.mjs` | 2/2：一式の中身・1 ファイル版が今のソースの束・手順の順・確認の SQL は読むだけ・段階 2 が無い／確かめの中身が違うと止まって何も変えない・2 回流して同じ・ON は送る担当が Gmail でないと止まる・ON し直しても最初の時刻・戻す SQL で確かめが前の形 |
| 書き換え試験（`INVOICE_MUTATION_ONLY='^app receipts'`） | 25 ケース（新しい 14＋目印を直した 3）：結果は共有記録 |
| invoice の関連（移行・規則・取り込み） | 成功（関数の数 145・表の数 28） |

本番で読んだこと（12/10・読むだけ・数はチャットで報告）：今月のアプリのレシートは、写真の置き場所がすべてその店の名前（`label`）と合う。今月の Drive の原本のあるレシートは、取り込みに無い店の分のほかはデータベースの確かめをすべて通る（そのあとの照合は Drive と写真の中身）。
探す SQL（3 種類の一覧をすべて開く）は 46 ms。Storage の記録は service_role で読める。

本番の Drive・Gmail・QuickBooks・アプリの実機は未確認（本番に入れていない）。drive-sync の保存と invoice-intake の Drive の読み取りは同じ Google の接続（`drive_oauth`）を使う作り
（invoice-intake は環境変数が無いときそれを使う）。読めなければ `drive_no_access` でもう一度読む（入れた最初の回に確かめる）。

## 5. 決めてほしいこと（Moto さん）

1. 本番に入れてよいか（手順の 1〜4。4 で ON にした時刻から登録したレシートが対象）。
2. 送る相手（QuickBooks の受け取りのアドレス）は invoice と同じでよいか（今の作りは同じ）。
3. 送ったあとに写真を差し替えたレシート（`resubmitted_after_sent`）：今は自動で送らず経理が確かめる。訂正として送り直す決まりにするか。
