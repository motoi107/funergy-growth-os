# FTM → Funergy＋ の経費の受け取り：本番を始める前の確認（2026-12-09・Claude）

Moto さんの依頼（12/9 18:05 HST）：FTM 側の手順書（「Funergy＋担当の Claude へ」）に沿って、Funergy＋ 側の設定の確認と合成データの試験。
この確認をした時点（12/9 18:xx HST）では本番の受付は OFF で、本番に書いたものは無い（読むだけ）。そのあと 18:3x HST に Moto さんの答えで受付を ON にした（共通記録）。対象は通常レシート（会社カード）・本人の立替・ガソリン代。

- 確かめた main：`e2329652977462b1c082f31ffc2f9f93c83fee65`（#270〜#274 と記録の #276 のあと）。
- FTM のソースはこの環境から見られない（GitHub の一覧に無い）。送る側の確認は Codex（下の 5）。送る側と受ける側の両方で確かめることを、本番を始める条件にする。

## 1. 本番の今の値（12/9 18:xx HST・読むだけ）

| 項目 | 今の値 | main との照合 |
| --- | --- | --- |
| invoice-intake | v30・ACTIVE・Verify JWT OFF | `deploy/invoice-ftm-receipts-v1262/3_関数_invoice-intake_index.ts`（sha256 `07205da2…`）を 12/9 13:24 HST に入れ、読み戻して一致。main の同じファイルも同じ |
| ftm-expense | v2・ACTIVE・Verify JWT OFF | `deploy/ftm-reimburse-v1264/3_関数_ftm-expense_index.ts`（`fbc635c1…`）を 13:24 HST に入れて一致。main も同じ |
| SQL 段階 1〜3 | 入っている（`version_gap`・`refused`・`invoice_ftm_receipt_pin` を含む） | 12/9 13:2x HST に流した 3 つの migration の sha256 が main と同じ（`fb79a364…`・`23bf878d…`・`0a16bb2a…`）。流し直し・関数の入れ直しは要らない |
| `invoice_settings` の `ftm` | 鍵の SHA-256 なし・`enabled` false | 共通受付 OFF（config・status も 401） |
| `invoice_settings` の `ftm_reimburse` | `folder_id` なし・`enabled` false | 立替・ガソリン代の受付 OFF |
| 受け取ったもの | 通常レシート 0・立替 0・FTM Receipts フォルダ 0 | |
| 受け取れる店 | 7（有効で店のフォルダがある） | Funergy＋ に店・社員の絞り込みは無い（下の 6） |
| 費目 | 5（食材・備品・修繕・その他・ガソリン代。ガソリン代は立替だけ） | |
| ガソリン代の単価 | $0.76／マイル | |
| 立替・ガソリン代の承認ルール | 有効な版 2（11/20 から）：1 段・GM・CEO・経理マネージャー・事務Crew のどれか 1 人。申請した本人は承認できない（`self: gm`：GM 本人の申請だけは GM が承認できる。本人しか当てはまらなければ CEO）。見る人：AM（担当店）・経理マネージャー・経理リーダー・事務Crew | 12/8 と同じ。今その役の人：CEO 1・GM 1・事務Crew 1・経理マネージャー 0（名前はチャットで） |

## 2. 必要な設定の差分（`deploy/ftm-expense-setup/`）

2 つの行のほかの項目を残す（`value || …`）。登録と受付 ON は別の操作。値（鍵の SHA-256・フォルダ ID）はリポジトリに書かない：流す直前に declare の値だけ置き換える。

| 順 | ファイル | すること | 断るとき |
| --- | --- | --- | --- |
| 1 | `1_鍵の登録_受付OFF.sql` | `ftm.sha256` に本番用の SHA-256（`enabled` は変えない） | 64 文字の小文字 16 進でない・共通受付が ON |
| 2 | `2_立替フォルダの登録_受付OFF.sql` | `ftm_reimburse.folder_id` | ID の形が違う・置き換え忘れ・店のフォルダや取込が使うフォルダそのもの・立替の受付が ON |
| 3 | `3_共通受付ON_通常レシート.sql` | `ftm.enabled` true（通常レシートと config・status が始まる。立替はまだ） | 鍵が無い |
| 4 | `4_立替の受付ON.sql` | `ftm_reimburse.enabled` true | 共通受付が OFF・フォルダが無い |
| 確認 | `5_確認_読むだけ.sql` | 鍵があるか（値は出さない）・2 つの受付・フォルダ・受け取った数 | |
| 止める | `9_立替の受付OFF.sql`・`9_全部の受付OFF.sql` | `enabled` を false（鍵・フォルダ・受け取ったものは残す） | |

立替のフォルダ（Moto さんが作る `FTM Reimbursements`）の条件：

- Funergy＋ の Invoice の Drive の接続（原本の名前を変えている Google アカウント）が中にフォルダとファイルを作れる。
- どの店のフォルダの中にも無い（Invoice の取込は店のフォルダの下を読む。中に置くと立替の原本を invoice として読んでしまう）。「Funergy Operations」の直下なら店のフォルダの外。
- 2 の SQL が断るのは店のフォルダ・取込のフォルダそのものだけ。入れ子と書く権限は Drive で人が確かめる（今は Funergy＋ から読む口が無い。下の 4 の 3 つ目）。
- 通常レシートの「FTM Receipts」は各店のフォルダ（`invoice_stores.root_folder_id`）の直下に、最初のレシートのときに Funergy＋ が作る（今は 0）。取込は同じ Drive の ID を覚えているので、二重に読まない。

## 3. 承認・経理の流れ

- 通常レシート：FTM → `ftm-expense`（`receipt_put`）→ 店の FTM Receipts に保存 → 5 分ごとの取込で invoice と同じに読む → 反映で名前 → QuickBooks の台帳（今の送る担当は ChatGPT の転送：12/5 12:20 HST から止まっている。下の 6）。
- 立替・ガソリン代：FTM で承認した版だけ（`expense_approved`）→ Funergy＋ が今の承認ルールで承認した人を確かめ直す → 「経理の確認待ち」→ 経理の確認（食材の立替はここで店の仕入に 1 回）→ 経理出力 → 支払。QuickBooks には行かない。精算のあとの QuickBooks と、今のワークセンターの入口は今回の対象外。
- FTM で承認する人は、今のルールの 4 つの役（GM・CEO・経理マネージャー・事務Crew）のどれか。今その役の人は 3 人（経理マネージャーは 0）。だれを割り当てるかは Moto さんが決める。FTM に結んだ社員（Codex の 12/9 の集計で 10 人）の中にその人がいるかは、FTM 側で確かめる。

## 4. 合成データの試験（main `e2329652`・PGlite・作り物の Drive・本物の `ftm-expense`）

新しく足した `tests/ftm-expense-acceptance.test.mjs`（手順書の確認項目を 1 つずつ）は、最初の確認で 6 成功・1 todo（下の NG）。直したあと（7 の 1・2）は 9 件（12 の小試験）すべて成功。今ある試験（同じ main）：
`invoice-ftm-receipts` 13・`invoice-ftm-transactions` 21・`ftm-reimburse` 16・`ftm-reimburse-app` 3・`ftm-reimburse-deploy` 3・`invoice-ftm-receipts-deploy` 2・`invoice-ftm-receipts-ui` 5、どれも失敗・スキップ 0。設定の SQL は `tests/ftm-expense-setup-sql.test.mjs` 2/2。

| 手順書の確認項目 | 結果 | どこで |
| --- | --- | --- |
| Bearer の鍵（無い・違う → 401）・共通受付 OFF で config・status も 401 | OK | acceptance 1・receipts「the key」 |
| Origin が付いた要求 → 403（正しい鍵でも・何も残さない） | OK | acceptance 1 |
| 通常レシートの再送で原本 1 つ（同時の 2 回・途中で止まった送り直しも） | OK | transactions 2・5c・receipts |
| 通常レシートの held（店のフォルダの外）→ 理由つき・送り直しても原本は増えない・戻せば続く | OK | transactions 5b |
| 立替：差戻し → 同じ申請 ID の版 2（同じ版の送り直しは `replay`） | OK | acceptance 2・ftm-reimburse |
| 版飛ばし → 409 `version_gap`（初めが 2・差戻しのあとの 3） | OK | acceptance 2 |
| 承認者が合わない → 409 `approver_not_allowed`（何も残さない） | OK | acceptance 3 |
| ガソリン代の往復（片道 1.05 → 2.1 マイル × 単価 → セント）・違う金額は `amount_differs` | OK | acceptance 4 |
| 取り下げ（確認の前だけ・あとは `closed`） | OK | acceptance 5 |
| 保存中のルール変更 → 答えは 409・照会は `refused`・`reason`・`retry:false` | OK | acceptance 6 |
| refused のあと同じ本文の手動の送り直し（Funergy＋ で直ったあと）→ 同じ原本で受け取る | OK | acceptance 6 |
| refused のあと FTM で直して承認し直した次の版 → 受け取る（API の約束「FTM で直すなら次の版で」） | 最初は **NG**（版 2 は `version_gap`）→ 直して OK（断られた版＋1 を受け取る・断られた版を直した本文は `version_conflict` のまま） | acceptance 7・8 |

期待する応答（合成データ。`FTM_EXAMPLES_OUT=<file>` で書き出せる）：

| 場面 | HTTP | 本文（抜粋） |
| --- | --- | --- |
| 鍵が無い・違う・共通受付 OFF | 401 | `{"error":"unauthorized"}` |
| Origin つき | 403 | `{"error":"origin"}` |
| 立替を受け取った | 200 | `{"state":"accounting","version":1,"amount_cents":4500,…}` |
| 差し戻された（status） | 200 | `{"expenses":[{"state":"returned","version":1,"note":"…",…}]}` |
| 版 2 を受け取った・送り直し | 200 | `{"state":"accounting","version":2,…}`・`{"replay":true,…}` |
| 版飛ばし | 409 | `{"error":"version_gap"}` |
| 承認者が合わない | 409 | `{"error":"approver_not_allowed"}` |
| ガソリン代の金額違い | 409 | `{"error":"amount_differs"}`（本番の単価 $0.76：往復 1.05 → 160 セント・片道 1.05 → 84 セント） |
| 取り下げ・そのあと | 200・409 | `{"state":"withdrawn",…}`・`{"error":"closed"}` |
| 保存中のルール変更 | 409・200 | `{"error":"category_not_usable"}`・status `{"state":"refused","reason":"category_not_usable","retry":false,"version":1}` |
| 通常レシートの held（status） | 200 | `{"state":"held","reasons":[{"code":"outside_store_folders","ja":"…","en":"…"}]}`（`retry` は無い：送り直さない） |

## 5. Codex 側（FTM）で対応すること

1. 送る側の通し試験を、最新の受信版（main `e2329652` の `ftm-expense`）に向けてやり直す（FTM の `48e5fb07` の通し試験は前の受信版まで）。上の表の答えと同じになること。
2. `held` は送り直さず、理由を出して status の照会を続ける。`refused`（`retry:false`）と 409 の決まりの断り（`category_not_usable` など）は自動で送り直さない。`saving`・`busy`・5xx（`retry:true`）だけ同じ本文で少し待って送り直す。
3. 承認：上長を選んで承認する仕組み（今は無い）を、Funergy＋ のルールの 4 つの役の人に合わせる。本人の承認は送らない（`approver_not_allowed`）。
4. 版：初めて送るのは版 1、差戻しのあとは前の版＋1。refused のあとに FTM で直したものは、受信側を直すまで（下の 7 の 2）送らない。
5. 複数費目の申請は分けて送る（1 つの申請＝1 つの費目）。WebP は送らない（PDF・JPEG・PNG）。ガソリン代の金額は 0.1 マイルに四捨五入した距離 × config の単価。
6. 最初に使う店・社員だけにフォームを出す（Funergy＋ には絞り込みが無い）。
7. FTM の検証環境で検証用の鍵、本番で本番用の鍵（本番に検証用を入れない）。

## 6. Moto さんが決めること

1. 立替・ガソリン代を FTM で承認する人（今のルールで承認できる役の人は 3 人。経理マネージャーはいない）。
2. 立替のフォルダ：`FTM Reimbursements` を「Funergy Operations」に作り、URL を Claude に（Funergy＋ の Drive の接続が書けること・店のフォルダの外）。
3. 最初に使う店と社員（通常レシートと立替・ガソリン代で別々に。FTM 側で絞る）。
4. 通常レシートを始める時期：QuickBooks への送る担当（ChatGPT の転送）が 12/5 から止まっているので、先にそれを直すか、Funergy＋ の Gmail の送信に切り替えるか。今のまま始めると、レシートは台帳で待つ。
5. 立替・ガソリン代を始める時期（通常レシートと別に）。その前に Funergy＋ 側で直すもの（下の 7）。

## 7. Funergy＋（Claude）が直したもの（2026-12-09・本番は Moto さんの OK のあと）

1. 立替の原本も「Drive の ID を先に決める」（通常レシートと同じ・`wr_ftm.pins`・`wr_ftm_pin`）。acceptance 9（答えが届かない・フォルダを動かした・リースが切れて重なった：どれも原本 1 つ）。
2. refused のあとの次の版を受け取る（`wr_ftm_refused`・`wr_ftm_begin`）。差戻しのあとの版が断られたときは照会に `refused_version`・`reason`・`retry:false`。acceptance 7・8。
3. （まだ・勧め）立替のフォルダを確かめる読むだけの操作。

## 8. 本番で確かめること（Moto さんの OK のあと）

- 1 → 5 の確認（鍵あり・受付 OFF）。3（または 4）のあと、承認された対象者が出した実際の経費だけで確かめる（試しの申請は送らない）。
- 通常レシート：FTM Receipts のフォルダができる・取込で読む・status が進む。立替：経理の確認待ちに入る・Reimbursements に原本・QuickBooks の台帳に入らない。
