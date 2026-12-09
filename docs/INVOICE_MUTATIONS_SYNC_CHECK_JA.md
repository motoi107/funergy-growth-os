# Invoice の書き換え試験 29 件の修正・全件を CI で・FTM レシートの保存と同期の通し（2026-12-08）

- 依頼：Moto さん 2026-12-08 15:38 HST の添付「Claudeへの追加依頼｜Invoice・FTMレシートの保存・同期と、29件の回帰試験の修正」（① 試験が効かなくなった範囲 ② 保存・同期・集計・転送の実処理の不具合 ③ 同じ見落としの検知）。
- 作業：Claude（ブランチ `claude/invoice-mutations-repair`・PR #272）。本番には何も入れていない（運用スイッチ 2 つ・FTM の受付・鍵・実際の Drive の原本・QuickBooks への送信は今のまま。本番の要確認の書類や送信済みの証憑は使っていない）。

## 0. 出発点（依頼の時点・12/8 15:38 HST）と変わったこと

| | コミット | 状態 |
|---|---|---|
| main | `168f147`（#269 のマージ） | 作業中も変わっていない（16:5x HST に再確認） |
| PR #270（段階 1・v1261） | `625eec4` | open・未マージ。SQL と invoice-intake v28 は本番に入っている・スイッチ 2 つは OFF |
| PR #271（段階 2・v1262） | `e78e0d5` | open・未マージ・本番未反映。#270 の上 |
| この PR #272 | `66135a6`・`676e7d2`… | #271 の head の上。**#270 → #271 → #272 の順にマージ** |

- 前提からの変化：なし（main は進んでいない・#270／#271 の head も同じ）。
- #271 には Claude のルーティンのレビュー（`1f4d3bb`・`e78e0d5`、P1・P2 なし・P3 3 件）がある。P3-2（3 分より長い保存で 2 つ目の原本）と P3-3（覚えたフォルダが消された）は、この PR で保存・同期の不具合として直した（§3）。P3-1（受領レシートをまとめて反映できない）は画面のことで、この PR では直していない（§6）。
- 共通記録・作業記録は検索語（`invoice-mutations`・`#270`・`#271`・`FTM_EXPENSE_API_JA`・`external`・答え 5）で該当の区間を読んだ。答え 5（精算のあとの QuickBooks）は経理の答え待ちのまま（UI案114 §4a）。旧 external（ChatGPT の毎時の転送）は台帳の `qb_external_list` を読むだけ（v1094 の記録）＝この PR でも変えていない。

## 1. ① 試験が効かなくなっていた範囲

`tests/invoice-mutations.test.mjs` は守りを 1 つずつ外した写しで試験を流し、落ちることを確かめる。外す場所は文字列（目印）で指す。**29 件の目印が今のコードに無い（または 2 か所ある）まま**で、このファイルを全部流すと最初の確かめで止まるため、29 件はどれも実行されていなかった。CI は 2026-11-01（v1128・`6f2b5ab`）から紐づけの画面のケース（「紐づけ app」・別の 29 件）だけを流していて、全件（1 台で約 6 時間）は CI に無く、手で流されてもいなかった。

| 原因 | 件数 | 壊れた時期（main） |
|---|---|---|
| `index.html` の改行が CRLF → LF（`c3eeb3ab`・2026-10-29「Officeの担当・評価保存に版照合…」）。`\r\n` を含む目印が 0 件に | 21 | 2026-10-29 |
| 関数の書き換え：業者名の学習（v1089・#72）・ログインのまとめ取り（v1098 の KV_SKIP_PREFIX）・業者カード（v1121）・照合の権限と送信の止め（B-3・#216／#217）・予約を放す（#217） | 6 | 10/16〜11/24 |
| 同じ文が 2 か所になった：未転送の理由（#102 の qbn）・停止スイッチ（#113 の単価比較） | 2 | 10/29〜10/30 |

- 段階 2 との関係（ケース名で照合）：#271 で目印を合わせた 8 件（C1・UI案114 の 1 件・auto-post・重複・仕入の台帳・段階2 の 1 件・段階3 の 2 件）と、足した 15 件（UI案114 2）は、この 29 件と**1 件も重ならない**（29 件は #271 より前から main で壊れていた）。402 成功は試験の件数（invoice の試験ファイル）で、書き換えのケースの数ではない（今は 424/424）。
- 直し方：改行によらず照合する（ファイルの改行に合わせる）・関数の中に絞る `within`・落ちるべき試験の名前 `expect`。長い 5 行の目印（事務Crew の照合）は関数の中の 1 行にした。
- 結果：29 件と、2 か所目の守りに足した 1 件（qbn の理由）は **30/30 が、意図した試験の assertion で落ちる**。下の表の「落ちた検証」は `expect` と一致した試験。どれも「写しで外す → 落ちる」、元に戻す＝写しを捨てる（リポジトリのファイルは流す前後で sha256 が同じことを確かめる）。

| # | ケース | 守る業務ルール | 今の担当 | 原因と直し | 書き換え | 落ちた検証（assertion・意図した試験） |
|---|---|---|---|---|---|---|
| 1 | a vendor name is taught when one known vendor is changed to another | 印字名を覚えるのは、業者の無い invoice に業者を選んだときだけ（業者を別の業者に変えたときは覚えない） | `handler.mjs` edit（1067 行） | 関数の書き換え（v1089・#72） | 適用（1 か所） | ✓ choosing the vendor for an unknown printed name teaches that name; changing one known vend…（invoice-intake.test.mjs） |
| 2 | 事務Crew: cannot reconcile | 事務Crew も経理と同じに照合できる（照合の権限） | `invoice-intake.sql` invoice_reconcile（861 行） | 関数の書き換え（B-3・#216/#217）。長い 5 行の目印を関数の中の 1 行に | 適用（1 か所） | ✓ 事務Crew does the invoice work like accounting; GM・CEO settings stay closed（invoice-intake.test.mjs） |
| 3 | purchases: the stop switch is ignored | 仕入れ集計の「止める」スイッチで集計を書かない | `invoice-intake.sql` invoice_purchase_publish（2342 行） | 同じ文が 2 か所（#113 単価比較）→ invoice_purchase_publish の中に絞る | 適用（1 か所） | ✓ publishing: rows for the app, a closed month kept as it was, the switch to stop, and no br…（invoice-purchase-summary.test.mjs） |
| 4 | app: the switch applies before October 2026 | 2026 年 10 月より前の月は今までの原価（集計の切り替えは 10 月から） | `index.html` ipsLink（45129 行） | 改行（c3eeb3ab） | 適用（1 か所） | ✓ one count per purchase: app invoices outside Drive still count; months before October 2026…（invoice-purchase-ui.test.mjs） |
| 5 | app: a month the list does not name is used (food cost) | 一覧（status）に無い月の集計は原価に使わない | `index.html` ipsLink（45131 行） | 改行（c3eeb3ab） | 適用（1 か所） | ✓ only months the list names are used; closed from either side; keys like __proto__ change n…（invoice-purchase-ui.test.mjs） |
| 6 | app: stores kept in an ordinary object | 店の表は __proto__ などの名前で壊れない（null プロトタイプ） | `index.html` _ipsClean（45105 行） | 改行（c3eeb3ab） | 適用（1 か所） | ✓ only months the list names are used; closed from either side; keys like __proto__ change n…（invoice-purchase-ui.test.mjs） |
| 7 | app: any reason code is counted | 理由は決まった言葉だけ数える（タイルの集計） | `index.html` ipsSum（45254 行） | 同じ文が 2 か所（#102 の qbn）→ タイルの方に絞る | 適用（1 か所） | ✓ only months the list names are used; closed from either side; keys like __proto__ change n…（invoice-purchase-ui.test.mjs） |
| 8 | app: the login pull takes the summaries | ログインのまとめ取りに仕入れ集計の行を入れない | `index.html` _kvFp（18372 行） | 関数の書き換え（v1098 の KV_SKIP_PREFIX） | 適用（1 か所） | ✓ the purchases chip uses one count per month for every store; English has no Japanese punct…（invoice-purchase-ui.test.mjs） |
| 9 | app: old lines are kept for a newer month version | 月の版が新しくなったら古い明細を捨てる | `index.html` ipsOpenDoc（45568 行） | 改行（c3eeb3ab） | 適用（1 か所） | ✓ held invoices the app entry counts are not "not in yet"; lines follow the month version; a…（invoice-purchase-ui.test.mjs） |
| 10 | app: lines are kept when the month is taken again | 月を取り直したら、その月の明細を捨てて読み直す | `index.html` _ipsPull（45075 行） | 改行（c3eeb3ab） | 適用（1 か所） | ✓ a summary changed from outside with the same version is put right on devices that took it …（invoice-purchase-ui.test.mjs） |
| 11 | app: closed months are taken again every session | 締めた月は読み直さない | `index.html` ipsEnsure（45098 行） | 改行（c3eeb3ab） | 適用（1 か所） | ✓ held invoices the app entry counts are not "not in yet"; lines follow the month version; a…（invoice-purchase-ui.test.mjs） |
| 12 | app: the cost card does not say which invoices | 原価のカードに、どの invoice の原価かを出す | `index.html` renderInvCogsCard（47806 行） | 改行（c3eeb3ab） | 適用（1 か所） | ✓ held invoices the app entry counts are not "not in yet"; lines follow the month version; a…（invoice-purchase-ui.test.mjs） |
| 13 | app: other stores are shown | 見られる店だけを出す | `index.html` ipsStoresFor（45305 行） | 改行（c3eeb3ab） | 適用（1 か所） | ✓ the 仕入れ tab: stores the person may see only, vendors, invoices, lines with tax shares, and…（invoice-purchase-ui.test.mjs） |
| 14 | 段階3 screen: choosing a page does not move the other | 同じページ番号を選んだら、もう一方のページを動かす | `index.html` invInSamePage（60427 行） | 改行（c3eeb3ab） | 適用（1 か所） | ✓ merge: a change of pages or files throws the preview away; a late answer for an older choi…（invoice-multi-file-ui.test.mjs） |
| 15 | 段階3 screen: a merged page is shown on its own | まとめたページはまとめ先の invoice で開く | `index.html` invInLoadSame（60372 行） | 改行（c3eeb3ab） | 適用（1 か所） | ✓ separate invoices change nothing; cancel goes back where it came from; a conflict reads th…（invoice-multi-file-ui.test.mjs） |
| 16 | 業者の統合 screen: the merged cards are shown | 統合したカードは業者マスターに出さない | `index.html` vmgCardHidden（69170 行） | 改行（c3eeb3ab） | 適用（1 か所） | ✓ the shared table decides the vendor: chains, a name of another case, a merge taken back, a…（invoice-vendor-merge-ui.test.mjs） |
| 17 | 業者の統合 screen: a card of the same name is not put away | 同じ名前のカードもしまう | `index.html` vmgCardHidden（69170 行） | 改行（c3eeb3ab） | 適用（1 か所） | ✓ the shared table decides the vendor: chains, a name of another case, a merge taken back, a…（invoice-vendor-merge-ui.test.mjs） |
| 18 | 業者の統合 screen: the kept card is overwritten | 残すカードの記入済みの欄は上書きしない | `index.html` vmgPlan（69484 行） | 改行（c3eeb3ab） | 適用（1 か所） | ✓ merge: the screen asks the intake first (nothing changes), then the intake merges and the …（invoice-vendor-merge-ui.test.mjs） |
| 19 | 業者の統合 screen: an earlier merge is taken back before a later one | あとの統合より先に前の統合を取り消さない | `index.html` vmgLater（69647 行） | 改行（c3eeb3ab） | 適用（1 か所） | ✓ the name to keep has no card: the card is renamed to it; taken back, the names, the card, …（invoice-vendor-merge-ui.test.mjs） |
| 20 | 業者の統合 screen: the card name stays when taken back | 取り消すとカードの名前が戻る | `index.html` vmgUndo（69693 行） | 改行（c3eeb3ab） | 適用（1 か所） | ✓ the name to keep has no card: the card is renamed to it; taken back, the names, the card, …（invoice-vendor-merge-ui.test.mjs） |
| 21 | 業者の統合 screen: the filled blanks stay when taken back | 取り消すと埋めた欄が空に戻る | `index.html` vmgUndo（69692 行） | 改行（c3eeb3ab） | 適用（1 か所） | ✓ the name to keep has no card: the card is renamed to it; taken back, the names, the card, …（invoice-vendor-merge-ui.test.mjs） |
| 22 | 業者の統合 screen: a new similar name is not asked about | 似た名前の新しい業者は「この業者？」と聞く | `index.html` vmgAskSimilar（69711 行） | 改行（c3eeb3ab） | 適用（1 か所） | ✓ 7A: a new name close to a vendor asks “this vendor?” before saving; choosing it remembers …（invoice-vendor-merge-ui.test.mjs） |
| 23 | 業者の統合 screen: the merge screen shows a name as markup | 統合の画面で名前を文字として出す（HTML にしない） | `index.html` vmgModalRender（69537 行） | 改行（c3eeb3ab） | 適用（1 か所） | ✓ names are shown as text, never as markup（invoice-vendor-merge-ui.test.mjs） |
| 24 | 新しい業者 screen: the vendor list is not read again | 登録のあと業者の一覧を読み直す | `index.html` ivdOpen（61022 行） | 改行（c3eeb3ab） | 適用（1 か所） | ✓ 新しい業者として登録: the kind is required; the intake and the app vendor master get it (11A); a car…（invoice-vendor-decide-ui.test.mjs） |
| 25 | 新しい業者 screen: the app does not record the name | 統合した印字名をアプリにも記録する | `index.html` ivdRecordMerge（61266 行） | 改行（c3eeb3ab）。試験が TypeError で落ちていた → 有無の assertion を足した | 適用（1 か所） | ✓ 今の業者に統合: the shared latest is read, the intake merges after its checks, the app records th…（invoice-vendor-decide-ui.test.mjs） |
| 26 | 新しい業者 screen: a second card of the same name | 同じ名前のカードを 2 つ作らない | `index.html` ivdMakeCard（61272 行） | 改行（c3eeb3ab） | 適用（1 か所） | ✓ 新しい業者として登録: the kind is required; the intake and the app vendor master get it (11A); a car…（invoice-vendor-decide-ui.test.mjs） |
| 27 | 新しい業者 screen: no card is made | 新しい業者のカードを業者マスターに作る | `index.html` ivdMakeCard（61281 行） | 関数の書き換え（v1121 vendorsWithDeleted）。試験が TypeError で落ちていた → 有無の assertion を足した | 適用（1 か所） | ✓ 新しい業者として登録: the kind is required; the intake and the app vendor master get it (11A); a car…（invoice-vendor-decide-ui.test.mjs） |
| 28 | 即時: a let-go row keeps the try counted | 予約を放した行は試した回数に数えない | `invoice-intake.sql` invoice_qb_release（3834 行） | 関数の書き換え（#217 で行が分かれた）→ invoice_qb_release の中に絞る | 適用（1 か所） | ✓ the ledger turned OFF while a send run is going: the reserved row is let go (not a try), n…（invoice-qb-gmail.test.mjs） |
| 29 | B-3: a send under way is not asked to stop when taken back | 照合を取り消したら、送っている途中・結果確認待ちの行にも止めの印 | `invoice-intake.sql` invoice_reconcile（892 行） | 関数の書き換え（v1210 P3・returning が変わった）→ invoice_reconcile の中に絞る | 適用（1 か所） | ✓ B-3 照合取消のときに送っている途中: まだ送っていなければ次の確かめで止まる（送らない・回数に数えない）・照合し直すと 1 回送られる（invoice-qb-reconcile.test.mjs） |
| 30 | app: any reason code is counted (not sent to QuickBooks) | QuickBooks 未転送（qbn）も決まった理由だけ数える | `index.html` ipsSum（45261 行） | 新しいケース（2 か所目の守り・試験を足した） | 適用（1 か所） | ✓ only months the list names are used; closed from either side; keys like __proto__ change n…（invoice-purchase-ui.test.mjs） |

## 2. 「気づいた」の数え方を直して見つかったこと

前は子の試験が 0 以外で終われば「気づいた」と数えていた。依頼のとおり、**assertion の失敗だけ**を数えるようにした（目印なし・書き換えても同じ・構文や読み込みのエラー・TypeError・止まった Promise・時間切れは数えない。`tests/invoice-mutation-lib.mjs` が TAP の `code: ERR_ASSERTION` を見る）。

- **置き換えの記号**：前は `String.prototype.replace` で書き換えていたので、書き換え後の文の `$$` が `$` に、`$'` が「目印のあとの全部」になっていた。6 件が該当し、うち 5 件は**壊れた SQL で落ちていただけ**だった。文字どおりに置き換えると：
  - 新しい業者：権限の無い人の統合 → 試験が見ていなかった（中の関数でも断られるため）。**下見（preview）と「その名前はほかの業者のもの」も権限の無い人には 403** を確かめる試験を足した。
  - qb.since の壊れた値・仕入れの報告の SQL → SQL のエラーで試験が止まっていた → assertion に（止まること自体を失敗にする）。
  - 単価・転送の開始の 2 件は、そのまま意図した試験で落ちた。
- **`assert.fail` で包むのは、「止まらないこと」が仕様の所だけ**（壊れた設定の値でも転送の作業が止まらない・外から書かれた行で報告の SQL が止まらない・比べる SQL が残していない月でも答える・1 行の食い違いで呼び出し全体が失敗しない）。止まって断ることが仕様の所（権限・不正な値で `raise exception`）は包まず、断られたことを assertion で確かめる。
- **CI の 1 回目（全件・16 シャード）**：668 件のうち 657 件は assertion で気づき、**11 件は試験の側の TypeError・止まった Promise・SQL のエラー**、または**書き換え自体の構文エラー**（業者の統合の 2 件：`if` の閉じ忘れ）で落ちていただけ。試験を直し（読む前に有無を確かめる・2 回目の押下を待たずに数える・止まりを `assert.fail` に）、2 件の書き換えを「条件を false にする」形にした → 11/11 が assertion で気づく。

## 3. ② 保存・同期の通し（`tests/invoice-ftm-transactions.test.mjs`）

合成データ・本物の SQL（PGlite を**ディスクに置き、閉じて開き直す**＝再起動）・本物の ftm-expense と invoice-intake・偽の Drive／AI／Gmail。各工程の件数・金額・状態を期待値と照合する。「別のセッション」は新しい接続・新しい関数・別の経理の利用者で同じ証憑を開く。

| ケース | 確かめたこと（期待値と一致） |
|---|---|
| 1. 食材 $40＋備品 $10＝$50・complete_known OFF（業者は「確認」モード＝本番の今の設定） | 受付：Drive の `LaLa/FTM Receipts` に原本 1・記録 1・状態「読み取り中」。取込：書類 1（receipt・仕入・F06・$50）・明細 2（$40 I-RICE／$10 I-TOWEL）・要確認（業者の確認モード）・台帳 0・店の仕入は確認待ち C 1 件 $50・原価 0。経理が反映：名前 `2026-10-06_VendorA_INT-…`・`LaLa/2026/10/未照合` へ・台帳 1・メール 1（添付は保存した原本とバイト一致）・FTM の状態「送信済み」・店の仕入は確認済み A 1 件 $50（食材 $40・備品 $10）・**ほかの店 0**。**再起動**：DB を閉じて開き直し、別の経理の利用者で開く → 店 F06・$50・反映済み・申告額 $50・「送信済み」。取込を 2 回流しても数は同じ。同じ put の遅れた答えは「送信済み」（「受け取った」に戻らない） |
| 1b. 同じレシート・complete_known ON | 取込で自動の反映（業者の確認モードでも止めない）→ 台帳 1・メール 1・「送信済み」。自動で反映したものは**照合まで原価に入れない**（C 1 件 $50）→ 経理が照合 → A・食材 $40／備品 $10。照合してもメールは 1。品目が紐づいていない明細は費目（社員が選んだ食材）に入る（推測しない） |
| 2. 再送・中断 | 同じ ID・同じ中身の再送と、同時の 2 つ（2 つ目は待たずに `busy`）→ 原本 1・記録 1。Drive に保存した直後に DB の答えが無い → 状態は `saving`（retry）→ 再送が Drive の原本を見つけて記録（アップロードは 1 回）。遅い保存（保存中に再送）→ `busy`、終われば同じ答え・原本 1。関数が止まってリースが切れた → 次の送信が 1 回だけ上げる。取込 2 つを同時に・名前を変えたあとに何度読んでも：書類 1・明細 2・台帳 1・メール 1 ずつ。**転送の直後に答えが無い** → 台帳の行は「結果不明」・FTM は `qb_unknown`・自動では送り直さない → 経理の「確かめる」で Gmail の送信済みと照合 → 「送信済み」・メールは増えない。遅れた古い試行の記録 → 何も変わらず、記録した原本の ID を答える |
| 3. 差異と競合 | 申告額 $60・レシート $50 → 要確認 `ftm_amount_differs`（complete_known でも止める）・名前 `要確認_申告額と違う_2026-10-06_VendorA_不明.pdf`（レシートに番号が無い＝不明）・台帳 0・原価 0（C のまま）。同じ証憑 ID で中身が違う（原本・金額だけ）→ 409 `evidence_conflict`・記録（金額・ハッシュ・原本）と Drive の原本は変わらない。別の店（F01）のレシート → F01 の Drive（ToriTon）・F01 の仕入だけ（F06 は自分の分だけ） |
| 4. 前からの業務（台帳の担当は旧 external） | 業者の invoice を Drive に直接 → 反映・名前・旧 external の一覧に 1 件（前に送った行は「送信済み」のまま・一覧に出ない）。人が Drive に置いたレシート → `receipt_route`・仕入にしない・台帳 0。FTM のレシート → 旧 external の一覧にも載る（答え 7：レシートも追加で転送）・このシステムは送らない。ガソリン代の費目・立替（`expense_approved`）→ 断る・何も保存しない（段階 3）。答え 5 は未確定のまま |
| 5. 覚えた FTM Receipts フォルダを人が消した | 次のレシートで作り直して記録し直す（前は 503 が続いた） |
| 5b. 上げたあと記録の前に止まり、その間にフォルダが店のフォルダの外へ動かされた（#272 のレビュー P3-3） | 次の送信が、動かされたフォルダの中の原本も探して使う（2 つ目を上げない）。ゴミ箱の原本は使わない |

### 見つけて直したもの（どれも #271 の段階 2・本番未反映）

| | 何が起きたか（直す前の `e78e0d5`） | 直し |
|---|---|---|
| 状態 `received` | 記録の済んでいないレシート（保存の途中で止まった）を「受け取った」と答えていた。FTM が「済んだ」と取り違えて送り直さないと、Drive に原本があっても記録されないまま残る | `saving`＋`retry: true`（同じ本文で送り直す）。`docs/FTM_EXPENSE_API_JA.md` も |
| 3 分のリース（レビュー P3-2） | 3 分より長い保存（遅い回線・10 MB）の間に再送が来ると、2 つ目の原本を上げる。先の試行の原本は記録されず FTM Receipts に残る | リースを **10 分**（Edge Function が動ける 400 秒（有料）・150 秒（無料）より長い）。保存中の再送は `busy`。Drive の消去・ゴミ箱は使わない（今の決まり：アダプターに delete も trash も無い） |
| 覚えたフォルダ（P3-3） | 人がフォルダを消す・動かすと、上げるたびに 503（再送が続くだけ） | 覚えたフォルダを毎回確かめ（読むだけ）、無ければ店のフォルダの直下に見つけるか作り、記録を置き換える（`invoice_folders` は update。service_role に delete の権限は無い） |
| 遅れた古い答え | `done` が記録した原本を答えていなかった | 記録した原本の Drive ID を答える（試験で、別の原本を記録しないことを確かめる） |

直す前のコードにこの試験を当てると 8 件落ちる（上の直しのところ）。ほかの 11 件は前のコードでも通る＝通常の流れ・集計・転送・前からの業務に不具合は見つからなかった。

**遅れた古い応答で新しい状態が巻き戻る条件**：Funergy＋ の側の状態は毎回 DB から作るので巻き戻らない（遅れた put・done は「送信済み」など今の状態を答える）。FTM の側で、先に送った要求の答えが後から届いて画面を上書きする作りだと古い状態を出しうる → FTM は `status` の答えを新しい方で上書きすること（Codex に頼む・§6）。

### 気づいたこと（直していない・決めること）

- **同じ業者・同じ日・同じ合計のレシートは「重複の疑い」で要確認**になる（自動で反映しない）。同じ店で同じ買い物を 2 回したときは経理が「重複ではない」と決める（今の invoice と同じ決まり）。
- **品目が紐づいていない明細は、社員が選んだ費目で食材／それ以外**になる（$40＋$10 が食材 $40・備品 $10 に分かれるのは、その品目が紐づいているとき）。推測はしない。
- 業者マスターに無い店（スーパーなど）のレシートは「業者が分からない」で要確認（経理が業者を決める）。本番の業者 71 件の「自動」はすべて OFF なので、complete_known を ON にするまでは FTM のレシートもすべて経理の反映待ち。

## 4. ③ 同じ見落としの検知（CI）

- **数秒の確かめ（毎 PR）**：`tests/invoice-mutation-anchors.test.mjs`（全ケースの目印が今のコードに 1 か所・書き換えると変わる・使うファイルが写す一覧にある・試験が名前で読むファイルも・シャードに 1 回ずつ）と `tests/invoice-mutation-summary.test.mjs`（まとめの照合そのもの）。コードを変えて目印が無くなれば、その PR がすぐ落ちる。
- **全件（PR ごと・手動）**：`invoice-mutations` を 16 シャードで並べる（main への push では流さない＝同じものを PR で流している・#272 のレビュー P3-4。main にブランチの保護は無いので、外した古いジョブ名 `item-link-guards` を必須にしている設定も無い＝`protected: false` を確かめた）（各シャードで 3 つ同時）。1 台で約 6 時間分 → 約 10〜20 分。各シャードは使う試験を先に変えずに流し（写しの漏れはここで落ちる）、結果を JSON で残す。
- **まとめ**：`invoice-mutations-summary` が 16 の結果を集め、ケースの一覧と照合（予定・実行・assertion で検出）。シャードの欠け・フィルターでの実行・一覧に無い名前・2 つのシャードにある・結果が無い・assertion でない、のどれでも落ちる。
- 確かめ：写す一覧から 2 ファイル外す → 数秒の確かめが「not in FILES」で落ち、シャードの実行も先の確かめで落ちる。`INVOICE_MUTATION_ONLY` が 0 件 → 落ちる。まとめの 9 通りのずれ → どれも落ちる（試験）。CI の 1 回目は 11 件の「assertion でない」で実際に落ちた（§2）。

| CI | コミット | ケース | 予定 | 実行 | assertion で検出 | 結果 |
|---|---|---|---|---|---|---|
| 1 回目 | `66135a6` | 668 | 668 | 668 | 657 | 失敗（11 件は crash のみ → §2 で直した）・[run](https://github.com/motoi107/funergy-growth-os/actions/runs/48213807616) |
| 2 回目 | `7748865` | 668 | 668 | 668 | **668** | 16 シャードとまとめは成功（最長 13.0 分）。この run 全体は **cancelled**（Static release が次の push `c325e42` で取り消された）・[run](https://github.com/motoi107/funergy-growth-os/actions/runs/48216897155) |
| 3 回目 | `c325e42`（記録だけを足した） | 668 | 668 | 668 | **668** | **すべて成功**（Static release 136 ステップ・16 シャード・まとめ）・[run](https://github.com/motoi107/funergy-growth-os/actions/runs/48219279951) |
| 一時のブランチ（写す一覧から `db/invoice-purchase-report.sql` を外した） | `906bb3d` | 668 | 668 | 0 | 0 | 失敗（狙いどおり）：数秒の確かめが「not in FILES」、16 シャードすべてが変えない試験の確かめで、まとめが「668 件に結果が無い」で落ちた・[run](https://github.com/motoi107/funergy-growth-os/actions/runs/48216916322) |

## 4b. 12/9 の直し（Codex の再レビュー・2026-12-09T17:39Z・対象 `41efb895`）

| 指摘 | 直したこと |
|---|---|
| 上げたあと・記録の前に止まり、フォルダが店の外に動かされ、同じ証憑 A を送り直すと、受付・反映は済むが名前・整理ができず、FTM には `posted`・台帳 0 | 店のフォルダの外の原本はそのまま触らない（決まりは同じ）。FTM の状態は `held`（理由 `outside_store_folders`）。Funergy＋ で店のフォルダに戻すと、次の取り込みで名前・整理・台帳・送信まで進む |
| A の送り直しの前に B が新しいフォルダを決めると、A の原本が見つからず 2 つめを上げる。リースが切れた送信と次の送信が重なっても 2 つ | 原本の Drive の ID を上げる前に Drive に作らせ（`generateIds`）、証憑に記録する（`invoice_ftm_receipt_pin`・列 `drive_id`／`drive_folder_id`）。あとの送信はその ID の原本を使うか、その ID で上げる（Drive は同じ ID の 2 つめを断る）。記録（`invoice_ftm_receipt_done`）もその ID の原本だけ |
| CI の集計：同じ場合に「気づいた」と「気づかない」の 2 つの結果があると、先の結果だけで通った | 結果が 2 つ以上の場合・どの組にも無い場合の結果はエラー（`scripts/invoice-mutation-summary.mjs`・試験 3 通り） |
| 累積：#270 の 3 件・#271 の 2 件 | 取り込んで、この段階の同じ関数・フォルダの関数（覚えたフォルダが動かされたときだけ置き換える・同時の初回は記録のある方）にも |

- 試験（合成データ）：`invoice-ftm-transactions` の 5b を Codex の筋書き（A → 動かす → B → A → 取り込み → `held`・台帳 0 → 戻す → 送信まで）に・5c（リースが切れた送信と次の送信が同時でも原本 1 つ）・`invoice-adapters` の Drive の ID の試験・`invoice-mutation-summary` の 3 通り。どれも直す前のコードで落ちる。
- 本物の Drive の `generateIds` と、その ID での上げ方（共有ドライブを含む）はこの環境では確かめていない（模擬の Drive だけ）。
- 12/9 13:xx HST：CI の壊した写しで「動かしたフォルダの原本を探さない」が気づかれなかった（ID を先に決めたので、前の「フォルダの中を appProperties で探す」道は使われない）。本番に FTM のレシートは 0 件（12/9 の読むだけの確かめ）なので、その道を外し、壊した写しは「ID の原本を先に見る」を外す形に（5b は「上げる要求を送らない」も確かめる）。

## 5. 本番で確かめていないこと

- 本番の Drive・FTM・Gmail・QuickBooks を通した送信（この PR は合成データと偽の Drive／Gmail だけ）。FTM の側（Codex）の実装はまだ。
- ChatGPT の毎時の転送が、台帳に載った FTM のレシートを実際に送るか（Funergy＋ の台帳の一覧に載ることまで）。
- 本番の業者・品目の紐づけで、レシートの明細がどれだけ食材／備品に分かれるか（紐づかない明細は費目で決まる）。
- 遅い回線で 10 MB の原本を上げたときの実際の時間（10 分のリースで足りるか）・Edge Function の CPU 2 秒の上限。
- 写す一覧の漏れで CI が落ちることは、一時のブランチ `claude/tmp-mutation-ci-demo`（`906bb3d`・マージしない）を CI で流して確かめた（§4 の表）。**このブランチはこのセッションから消せなかった**（git の push での削除も API も中継で断られた）→ Moto さんか Codex が消す。フィルターのずれ（`INVOICE_MUTATION_ONLY` が 0 件・シャードの欠け・名前のずれ）は CI と同じコマンドで手元と試験で確かめた。

## 6. 次の担当と決めること

- **Codex**：#270・#271・#272 のレビュー（最新の head）。FTM 側：`status` が `saving`（`retry: true`）なら同じ本文で送り直す・`busy` は最大 10 分待つ・遅れて届いた古い答えで画面の状態を巻き戻さない（`docs/FTM_EXPENSE_API_JA.md`）。
- **Moto さん**：#270 → #271 → #272 の順にマージ（#271 と #272 の SQL・ftm-expense は本番未反映＝入れるときは `deploy/invoice-ftm-receipts-v1262/手順.md`、Moto さんの OK のあと）。
- 決めること：#271 のレビュー P3-1（確かめることの無い FTM のレシートを、要確認の一覧でまとめて反映できるようにするか。今は 1 件ずつ）・同じ日・同じ合計のレシートを重複の疑いにする決まりのままでよいか・紐づかない明細を費目で分けるままでよいか。答え 5 は経理の答え待ち。
- 書き換え試験を足すとき：`tests/invoice-mutation-cases.mjs` に `[名前, 試験, [[ファイル, 目印, 書き換え, { within }]], { expect }]`。数秒の確かめが目印・写す一覧・シャードを見る。全件は PR ごとに CI の 16 シャードで流れる。
