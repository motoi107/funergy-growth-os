# Invoice・レシートの 2 つの経路 段階 2（v1262）：FTM の通常レシート

- 依頼：Moto さん 2026-12-08 10:12 HST の添付。設計と決めること：`docs/RECEIPT_FLOW_UI114_JA.md`（UI案114）。段階 1：`docs/RECEIPT_FLOW_STAGE1_V1261_JA.md`。
- この段階で入れる答え：**2「Funergy+」**（Drive に置くのは Funergy＋）・**3「FTM」**（社員が入れるのは FTM）・**7「invoice だけ、レシートを追加で転送」**（通常レシートも QuickBooks の同じ台帳へ）。4〜6 は段階 3（立替・ガソリン代）で。5 は経理の答え待ち。
- Moto さんの「次進めてください」（12/8 12:10 HST）で作った。ブランチ `claude/receipt-flow-stage2`（段階 1 の `625eec4` の上）。アプリ 1262・SQL `20261229090000`・関数 invoice-intake と **新しい関数 ftm-expense**。**本番には入れていない**（Moto さんの OK 待ち・入れる順：`deploy/invoice-ftm-receipts-v1262/手順.md`）。FTM との約束：`docs/FTM_EXPENSE_API_JA.md`。

## 1. 流れ

1. 社員が FTM でレシートを登録（店・費目・用途・金額・写真か PDF 1 つ）。FTM が証憑 ID（`EV-…`）を付ける。
2. FTM のサーバーが ftm-expense に `receipt_put`（鍵は Bearer・Funergy＋ は鍵の SHA-256 だけを持つ・ブラウザからは呼べない）。
3. Funergy＋ が確かめる：在籍（従業員マスター・退職は断る）・店（Drive の店のフォルダがある）・費目（通常レシートに使えるもの。ガソリン代は使えない）・原本（PDF・JPEG・PNG・10 MB まで・中身の先頭のバイト・SHA-256 が合う）。
4. 店の Drive の `FTM Receipts`（店のフォルダの直下・無ければ作る）に `FTM_<ハワイの日付>_<証憑 ID>.<拡張子>` で保存（appProperties に証憑 ID と SHA-256）。`invoice_files` に source `ftm`・提出者＝社員の名前で記録。
5. 次の取り込み（5 分以内）で invoice と同じに読む。違いは：
   - 書類が receipt でも仕入（`posting_kind` purchase）。Drive に人が置いた receipt は今までどおり `receipt_route`（仕入にしない）。
   - 食材／それ以外は **社員が選んだ費目**で決まる（業者の設定より先・業者の「食材／それ以外」が未設定でも止めない）。明細ごとの品目の決まり（紐づけ）は今までどおり。
   - 請求番号が無くても止めない（`invoice_no_missing` を付けない・名前は内部番号 `INT-…`）。
   - **FTM で入れた金額とレシートの合計が違えば要確認**（`ftm_amount_differs`・名前の言葉は「申告額と違う」・許す差は合計の差と同じ設定）。直して合えば消える。合っていれば理由を書いて反映。
   - ほか（業者が分からない・日付・重複・合計が合わない など）は invoice と同じ。推測で埋めない。
6. 反映（自動は invoice と同じ条件・段階 1 の「分かれば完了」も receipt に効く）→ 名前を `日付_業者名_番号` に → 月のフォルダ（未照合）へ → QuickBooks の台帳（送る担当は今のまま）。
7. FTM は `status` で状態を見る（読み取り中・要確認と理由・重複・取消・失敗・反映済み・送信待ち・送信済み）。受領・経理の確認は記録しない（答え 6）。

## 2. 二重と途中の失敗

- 同じ証憑 ID・同じ中身（社員・店・費目・用途・金額・原本の SHA-256・種類）の送り直しは同じ答え（Drive に 1 つ・記録 1 つ）。中身が違えば `evidence_conflict`。
- 1 つの証憑 ID は 1 度に 1 つだけ保存する（10 分のリース・2026-12-08 の直しで 3 分から。Edge Function が動ける 400 秒より長いので、遅い保存に次の送信が重ならない）。同時の 2 つめは `busy`（`retry: true`）。記録の済んでいないレシートの状態は `saving`（`retry: true`・同じ本文で送り直す）。覚えた FTM Receipts フォルダが消された・動かされたときは、店のフォルダの直下に見つけるか作り直す。詳しく：`docs/INVOICE_MUTATIONS_SYNC_CHECK_JA.md`。
- Drive に保存したあと記録の前に止まったとき：次の送り直しが証憑 ID で Drive の原本を見つけて使う（二度アップロードしない）。同じ証憑 ID で中身の違う原本が Drive にあれば `drive_file_conflict`（人が見る）。
- Drive が答えないとき：`drive_unavailable`（503・`retry: true`）。リースを放して、送り直しがすぐ続けられる。
- 同じ原本（中身）が前に届いていれば、取り込みの今までの重複の決まりで `duplicate`。

## 2b. 12/9 の直し（Codex の再レビュー・コメント 2026-12-09T17:39Z・対象 `e78e0d59`）

| 指摘 | 直したこと |
|---|---|
| P1 利用停止の判定が従業員マスターと合わない（上の列の「退職」だけ） | `invoice_ftm_employee` は従業員マスターと同じ決まり（`emp_blocked_of`：`data` の状態を先に・退職・OS の利用停止）。その関数が無い DB では同じ式をその場で。設定の取得（`config`）と新しいレシート（`receipt_put`）の両方がこれを使う |
| P2 同じ店の最初の 2 枚を同時に送ると、店のフォルダが 2 つできて原本が 3 つ | `invoice_ftm_folder` は店の行をロックして、先に記録したフォルダを返す。ftm-expense はいつも返ったフォルダを使う（自分が作ったフォルダは空のまま残る・消さない） |
| 累積：#270 の 3 件 | #270 の直しを取り込み、この段階の同じ関数（FTM の原本も含めて）にも入れた |

- 3 分のリースが切れたときの原本の重複・フォルダが店の外に移ったときの扱いは #272 で直す（同じ処理を #272 が変えているため）。
- 試験（合成データ）：`tests/invoice-ftm-receipts.test.mjs` に「Codex 2026-12-09 (#271)」2 段（`data` の退職・OS の利用停止は列が在籍でも止める・戻せば送れる・`emp_blocked_of` がある DB と無い DB で同じ／同じ店の最初の 2 枚を同時に・1 枚は記録を 2 回目で → 原本 2 つ・同じフォルダ）。直す前のコードでは 2 段とも落ちる。

## 3. 作ったもの

| | |
|---|---|
| SQL | `supabase/migrations/20261229090000_invoice_ftm_receipts.sql`（`db/invoice-intake.sql` も同じ）：表 `invoice_expense_categories`（費目 5 つ：「食材」「備品・消耗品」「修繕・メンテナンス」「ガソリン代」（立替だけ・通常レシートには使えない）「その他」）・`invoice_ftm_receipts`（公開の鍵では読めない）・`invoice_settings` の `ftm`（`{sha256: null, enabled: false}`）・関数 9 つ（service_role だけ）・原本の種類 `ftm`・置き場 `ftm_receipts`・`drive` と同じに `ftm` も扱うよう関数 10 個を置き換え（名前・台帳・要確認の名前・反映・一覧・月の仕入）。段階 1 の SQL が無ければ止まる。戻す：`db/invoice-ftm-receipts-rollback.sql`（FTM のレシートが 1 件でもあれば止まる） |
| 関数 ftm-expense（新しい） | `supabase/functions/ftm-expense/`：`config`・`receipt_put`・`status`。Drive は invoice-intake と同じ接続（`invoice/drive.mjs` に `upload`・`findByAppProperty` を足した） |
| 関数 invoice-intake | FTM の原本は `invoice_ftm_meta`（費目・金額）を読んで判定に渡す（修正・まとめるときも）。1 件の画面に `ftm`（だれ・費目・用途・金額・証憑 ID） |
| 判定 | `invoice/rules.mjs`：上の 5。`invoice/naming.mjs`：「申告額と違う」 |
| アプリ 1262 | 経理レビューの一覧と 1 件の画面に FTM の印・「FTM から：だれ · 費目 · 用途 · 入れた金額 · 証憑 ID」・提出者の（FTM）・`ftm_amount_differs` の言葉・確かめる欄（金額）・ヒント（日／英） |
| 入れる一式 | `deploy/invoice-ftm-receipts-v1262/`（SQL・確認の SQL・関数 2 つの 1 ファイル版・source.json・手順.md） |

## 4. 試験（合成データ・12/8）

| 試験 | 結果 |
|---|---|
| `tests/invoice-ftm-receipts.test.mjs`（本物の SQL を PGlite・本物の ftm-expense と invoice-intake・偽の Drive／AI／Gmail） | 10/10：鍵（入れる前・違う鍵・無い・Origin・OFF にして戻す）・送る前に断るもの（形・SHA-256・店・ガソリン代の費目・退職）・備品のレシート（FTM Receipts に 1 回・送り直しは同じ答え・中身が違えば conflict・読んで反映・名前・未照合へ・QuickBooks に 1 回・食材以外）・食材のレシートで申告額と違う（要確認・`要確認_申告額と違う_…`・理由を書いて反映 → 名前 → 送信済み）・修正しても FTM の情報が残る・人が Drive に置いた receipt は今までどおり・Drive／記録が答えない（同じ送り直しで 1 回だけ保存）・同時の 2 つ（1 つは busy）・status は 100 まで |
| `tests/invoice-ftm-receipts-ui.test.mjs`（index.html の Invoice の部分を VM で） | 3/3（FTM の印は FTM の原本だけ・FTM の行はエスケープ・日英・入れていないものは出さない・理由の言葉） |
| `tests/invoice-ftm-receipts-deploy.test.mjs` | 2/2（一式の中身・2 つの 1 ファイル版が今のソースの束・手順の順・確認の SQL は読むだけで鍵を出さない・段階 1 が無ければ止まって何も変えない・2 回流して同じ・戻す SQL で関数が元の中身と権限に戻る・FTM のレシートがあれば止まる） |
| invoice の試験 30 ファイル（mutations のほか） | 402 成功・失敗 0（新しい migration に合わせて 9 ファイルを直した） |
| `tests/invoice-mutations.test.mjs` の段階 2 の 15 通り（守りを 1 つずつ外す） | 15/15 で試験が気づく（鍵の OFF は試験を足してから）。この PR でコードの言葉が変わった前からの 8 通り（C1・UI案114 の 1 つ・auto-post・重複・仕入・段階2・段階3 の 2 つ）は目印を合わせて 8/8 気づく |
| `python3 scripts/check-static-release.py` | pass／1262 |

本番の画面・Drive・FTM・QuickBooks は未確認（本番に入れていない）。

## 5. 決めてほしいこと（Moto さん）

1. **本番に入れてよいか**（`deploy/invoice-ftm-receipts-v1262/手順.md` の 1〜5。入れても鍵を入れるまでは何も受け付けない）。
2. **アプリの「レシート管理」（クレジットカードのレシート → Drive の Credit Card Receipts）をどうするか**：FTM に移すなら、同じレシートを両方に入れない案内か、アプリの入口を閉じるか（画面の変更なので UI 案から）。今はそのまま。
3. **費目の一覧**：今は 5 つ（「食材」「備品・消耗品」「修繕・メンテナンス」「その他」と、立替だけの「ガソリン代」）。増やす・名前を変えるときは、設定の画面を作る（UI 案から）か、言ってもらえれば SQL で。

## 6. 次

- Codex：FTM 側（`docs/FTM_EXPENSE_API_JA.md` の「Codex に確かめてほしいこと」・証憑 ID・送り直し・status・鍵の置き場所）。PR #270（段階 1）と この PR のレビュー（最新の head）。
- Moto さん：#270 → この PR の順にマージ。上の 1〜3。
- Claude：段階 3（立替・ガソリン代：FTM で承認した版だけ・経理レビュー・確認済み・未払い・経理出力・QuickBooks の対象外・食材の立替は経理の確認で店の仕入を 1 回）。5 は経理の答え待ち。
