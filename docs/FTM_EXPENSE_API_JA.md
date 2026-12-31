# FTM → Funergy＋：通常レシート・立替・ガソリン代の受け渡し（Codex への頼み）

UI案114（`docs/RECEIPT_FLOW_UI114_JA.md`）の Moto さんの答え（2026-12-08 10:39 HST）に合わせた、FTM と Funergy＋ のあいだの約束です。

- **通常レシート（段階 2・v1262）**：Funergy＋ 側は作った（`supabase/functions/ftm-expense/`・`deploy/invoice-ftm-receipts-v1262/`・試験 `tests/invoice-ftm-receipts.test.mjs`）。下の「通常レシート」はその実際の約束です。本番には 12/9 13:2x HST に入れ、18:3x HST に受付を ON にした（当時は「本番には未反映」と書いていた）。
- **立替・ガソリン代（段階 3・v1264）**：Funergy＋ 側は作った（同じ `ftm-expense` に操作を足した・`deploy/ftm-reimburse-v1264/`・試験 `tests/ftm-reimburse.test.mjs`）。下の「立替・ガソリン代」がその約束です。本番には 12/9 13:2x HST に入れ、18:3x HST に受付を ON にした。12/9〜12/10 の直し（原本の ID の先決め・断られた版の次の版・古い版）は本番未反映（`deploy/ftm-reimburse-v1264/手順.md`）。FTM のソースはこの環境から見られないので、**今の FTM の申請・承認・添付の保管と、承認する人が Funergy＋ の承認ルールの人と合うかを Codex に確かめてもらい、合わない所は Funergy＋ 側を直します。**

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
| `receipt_put` | `evidence_id`（FTM が作る・`^EV-[A-Za-z0-9_-]{4,60}$`・二度と使わない）・`emp_id`・`store_id`・`category_id`（`receipt` が true のもの）・`purpose`（任意・200 文字まで）・`amount_cents`（任意・整数のセント・0〜100000000）・`files`（**ちょうど 1 つ**：`{ name, mime, base64, sha256 }`） | 店の Drive の `FTM Receipts` フォルダ（店のフォルダの直下・無ければ作る）に `担当者_日付_店舗_内容.<拡張子>`（`amount_cents` があれば最後に金額・2026-12-26 から。`docs/RECEIPT_NAMES_JA.md`）で保存 → 次の取り込み（5 分以内）で invoice と同じに読む（食材／それ以外は費目で決まる・`amount_cents` と合計が違えば要確認）→ 反映で名前に合計を付ける → QuickBooks の台帳 | そのレシートの状態（`status` の 1 行） |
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

## 立替・ガソリン代（段階 3・v1264・作った形）

呼び方・鍵・本文の上限は通常レシートと同じ（同じ `ftm-expense`）。受付は通常レシートと別のスイッチ（`invoice_settings` の `ftm_reimburse` = `{ enabled, folder_id }`・OFF で入る）。

| 操作 | 送るもの | Funergy＋ がすること | 返すもの |
|---|---|---|---|
| `config` | `emp_id`（任意） | 読むだけ（通常レシートの答えに `expense` を足した） | `expense`：`enabled`（受付が ON でフォルダがあり、申請が使える）・`mileage_rate`（$／マイル）・`mileage_purposes`（`買い出し`・`ミーティング`・`銀行・郵便`・`店舗間移動`・`その他`）・`max_files` 5・`max_bytes` 10485760・`employee`（`emp_id` を送ったとき：`{ ok, kinds: ['gas','reimburse'] の出せるもの, stores: 出せる店 }`・在籍していなければ `{ ok:false }`） |
| `expense_approved` | 下の「本文」 | 申請者・店・承認した人・金額を **Funergy＋ の今の決まり**（出せる人・承認ルール・ガソリン代の単価）で確かめる。通らなければ**何も残さず**断る。通れば原本を Drive の Reimbursements に保存し、Funergy＋ の申請（今の表）に「承認済み＝経理の確認待ち」で入れる | その申請の状態（`status` の 1 行） |
| `expense_withdraw` | `request_id`・`version`（最後に受け取った版）・`reason`（400 文字まで） | 経理が確認する前だけ取り下げ | その申請の状態 |
| `status` | `request_ids[]`（100 まで）。`evidence_ids` と一緒でも別でもよい | 読むだけ | `{ expenses: [ … ] }`（`evidence_ids` も送れば `receipts` も） |

### `expense_approved` の本文

| 項目 | 立替（`kind: "reimburse"`） | ガソリン代（`kind: "gas"`） |
|---|---|---|
| `request_id` | FTM の申請 ID（`^[A-Za-z0-9_-]{4,64}$`・差戻し・再申請でも同じ） | 同じ |
| `version` | 1 から。経理の差戻しのあと FTM で直して上長がまた承認したら 1 つ上げる | 同じ |
| `emp_id` | 申請した本人の Funergy＋ の社員 ID | 同じ |
| `store_id` | Funergy＋ の今の店 ID（止めた店・無い店は 409 `store_not_usable`）。本部は `---`（本部を出せる人だけ） | 同じ |
| `used_on` | 利用日 `YYYY-MM-DD` | 同じ |
| `approvals` | 承認した人を順に `[{ emp_id, at }]`（`at` はタイムゾーンつきの時刻）。Funergy＋ の承認ルールの段の数だけ（12/8 の本番は 1 段：GM・CEO・経理マネージャー・事務Crew のだれか）。1 人なら `approver_emp_id`・`approved_at` でもよい | 同じ |
| `amount_cents` | 必須（1〜100000000） | 任意。送るなら Funergy＋ の計算（マイル × 単価）と同じであること |
| `category_id` | `config` の費目で `reimburse` が true のもの（食材 `food` は経理の確認で店の仕入に 1 回） | 使わない |
| `vendor` | 支払先（200 文字まで） | 使わない |
| `purpose` | 用途のメモ（任意・600 文字まで） | 使わない |
| `one_way_miles`・`round_trip`・`mileage_purpose`・`origin`・`destination` | 使わない | 片道マイル（数）・往復（真偽・任意）・`mileage_purposes` のどれか・出発・目的地（200 文字まで） |
| `memo` | 任意（600 文字まで） | 同じ |
| `files` | **1〜5 つ**：`{ name, mime, base64, sha256 }`（PDF・JPEG・PNG・合わせて 10 MB まで） | 0〜5 つ（任意） |

- 承認の時刻 `at` は秒までの同じ時刻なら書き方（`Z`・`+00:00`・ミリ秒）が違っても同じ。ほかの項目は前と同じ文字で送り直す（前後の空白の違いも別の本文になる）。
- 同じ `request_id`・同じ `version`・同じ本文（上の項目と原本の sha256・mime。ファイル名は含まない）なら同じ版：何度送っても Funergy＋ の申請 1 つ・Drive の原本は 1 回で、今の状態を返す（`replay: true`）。同じ版で本文が違えば 409 `version_conflict`。前に受け取った版より古い版は 409 `stale_version`。
- 版は **1 から 1 つずつ**：初めて送る申請 ID は `version: 1`。差戻しのあとは前に受け取った版＋1。保存中に断られた（`refused`）あとに FTM で直して承認し直したときは、断られた版＋1（断られた版を直した本文で送ると `version_conflict`・2026-12-09）。飛ばすと 409 `version_gap`、受け取った版以下で本文が違えば `stale_version`／`version_conflict`（12/9 の Codex のレビュー）。まだ受け取っていない申請でも、今の版（保存中か、保存中に断られた版）より古い版は 409 `stale_version`（古い画面からの送り直しで版が戻らないように・2026-12-10・#278 のルーティンのレビュー P2）。FTM は今の版を送り直す。
- 新しい版を受け取るのは**経理が差し戻したあとだけ**。経理の確認待ちのあいだは 409 `in_review`、確認済み・支払済みのあとは 409 `already_checked`、取り下げ・却下のあとは 409 `closed`。
- 原本：Drive の Reimbursements のフォルダ（`ftm_reimburse.folder_id`）の `<申請者>/<YYYY-MM>/` に `<申請者>_<利用日>_<店>_<金額>_<request_id>(_n).<拡張子>`（今の画面の立替と同じ並び＋ FTM の申請 ID）。`appProperties` に `ftm_request`・`ftm_version`・`ftm_sha256`・`qb: excluded`。取込（Invoice）はこのフォルダを読まず、QuickBooks の台帳にも入らない。新しい版の原本は、同じ写真でもその版の名前（金額・`_v<版>`）で足す（前の版の原本は消さない・同じ版の送り直しは同じ原本）。
- 送り直し・`retry: true`・`busy`・`saving` は通常レシートと同じ（**同じ本文で**少し待って送り直す。1 つの申請 ID は 1 度に 1 つだけ保存・10 分のリース）。

### 状態（`expenses[].state`）

| state | 意味 | ほかの項目 |
|---|---|---|
| `unknown` | その申請 ID は届いていない | |
| `saving` | 保存が済んでいない（`retry: true`）。同じ本文で送り直す | `version` |
| `refused` | 原本の保存のあいだに Funergy＋ の決まりが変わって断った（`retry: false`・送り直さない）。`reason` は下の失敗の答えの `error` と同じ（`category_not_usable` など）。Funergy＋ で直れば同じ本文で受け取る（保存した原本を使う）。FTM で直すなら次の版で（12/9 に決めた） | `version`・`reason` |
| `accounting` | 経理の確認待ち | `code`（Funergy＋ の申請番号）・`version`・`amount_cents`・`used_on`・`store_id`・`drive_file_ids`・`dup_wait`（同じ店・日・金額の申請があり、支払の前に経理が確かめる） |
| `returned` | 経理が差し戻した（FTM で直して上長がまた承認 → `version` を上げて送る） | `note`（理由）・`returned_at`。差戻しのあとに送った版が保存中に断られたときは `refused_version`・`reason`・`retry: false` も付く（FTM で直すなら `refused_version`＋1）。 |
| `checked_unpaid` | 確認済み・未払い（経理出力に載る） | `checked_at` |
| `paid` | 支払済み | `paid_at`・`pay_date` |
| `withdrawn` | 取り下げた | `note` |
| `rejected` | 経理などが却下した | `note` |

`saving_version` があるときは、その版の保存が途中（同じ本文で送り直す）。

### 失敗の答え（立替・ガソリン代）

| HTTP | `error` | FTM がすること |
|---|---|---|
| 400 | `bad_value`・`bad_file`・`sha_mismatch` | 送るものを直す |
| 404 | `not_found` | 取り下げ：その申請 ID は届いていない |
| 409 | `reimburse_off`・`reimburse_folder_not_ready` | 受付が OFF・Drive のフォルダが無い（`config` の `expense.enabled` が false のときは添付の無いガソリン代も受けない。人が直す。直れば同じ本文で） |
| 409 | `store_not_usable` | 今の店ではない（止めた店・無い店）。FTM の店の一覧を `config` に合わせる |
| 409 | `version_gap` | 版が 1 から 1 つずつでない |
| 409 | `approver_not_allowed`・`approval_incomplete` | 承認した人が Funergy＋ の承認ルールに合わない・段が足りない／多い（何も残っていない）。承認する人を Funergy＋ に合わせて承認し直す |
| 409 | `not_allowed`・`employee_not_active`・`category_not_usable`・`no_route`・`not_live`・`no_rate` | その人・店・費目では出せない・承認ルールが無い・申請が止まっている・単価が無い（人が確かめる） |
| 409 | `amount_differs` | ガソリン代の金額が Funergy＋ の計算と違う（`config` の単価で計算し直す） |
| 409 | `version_conflict`・`stale_version`・`in_review`・`already_checked`・`closed` | 上の版の決まり |
| 409 | `busy`（`retry: true`） | 同じ申請 ID の前の保存が途中（最大 10 分） |
| 503・500 | `drive_unavailable`・`unavailable`・`error`（`retry: true`） | 少し待って同じ本文で |

- Funergy＋ の中では、FTM の申請を直す・出し直す・取り下げる・承認する・承認待ちに戻すことはできない（FTM でする）。経理の確認・差戻し・支払・重複の確認・確認と支払の取り消しは Funergy＋ でする。経理が予定（事前経費）の内で結ぶことはできるが、予定を超えるもの（GM の承認待ちに戻る）は結べない。
- Drive に保存したあと、記録の前に決まりが変わって断られた（費目・店を止めた・承認ルールの変更・退職など）ときは、答えは 409 とその `error`、照会は `refused`（`retry: false`）。保存した原本は Reimbursements に残る（消さない・QuickBooks には行かない・同じ本文の送り直しはそれを使う）。

### 12/9 に決めたこと（#275 の「両側で決める」・Moto さん「任せます」）

- 保存中に決まりが変わったとき：409 の答えが正。照会も `refused`（上）で、`saving` のまま送り直させない。
- 複数の費目：1 つの申請は 1 つの費目。1 枚の領収書を費目ごとに分けるときは、FTM で申請を分ける（金額を分け、同じ写真を付けてよい）。Funergy＋ は分けない。
- 同じ写真の再承認：版ごとに原本を 1 つ（`_v<版>`・前の版も残す）。Drive の中の名前で版が分かる。
- 原本の保存期限：Funergy＋ は Drive の原本を消さない（ごみ箱にも入れない）。いつ消すかは会社の書類の保存の決まりで、人がする。
- 距離：Funergy＋ は距離（往復なら片道の 2 倍）を**小数 1 桁に四捨五入**してから単価を掛け、セントに四捨五入する（今の画面のガソリン代と同じ・片道 1.05 マイル → 1.1・$0.70 → 77 セント）。FTM も同じ丸めで金額を出す（違えば `amount_differs`）。
- 立替の原本の重複：通常レシートと同じく、原本ごとに Drive の ID を上げる前に決めて記録する（2026-12-09 に入れた）。止まった試し・リースが切れて重なった試し・人がフォルダを動かしたあとも、その 1 つを ID で見つける。
- 精算のあとの QuickBooks（答え 5）は経理の答え待ち。この約束には入っていない。
- **2026-12-09 の本番前の確認で分かって直したこと**：`refused` のあと「FTM で直すなら次の版で」を受信側が `version_gap` で断っていた → 断られた版の次の版を受け取るように直した（`tests/ftm-expense-acceptance.test.mjs` の 7・8）。詳しく：`docs/FTM_EXPENSE_SETUP_CHECK_JA.md`。
- **2026-12-10 の直し**：上の直しで、断られた版が続いたあとに古い版の同じ本文を送ると受け取られる道ができていた → 今の版より古い版は `stale_version`（試験 7b）。送る側の通常の動き（今の版を送り直す・次の版で直す）は変わらない。

## Codex に確かめてほしいこと

1. FTM の今の画面：通常レシートの登録・立替／ガソリン代の申請・上長の承認・差戻し・却下・再申請（同じ申請 ID の版で追えるか）。
2. 添付の保管：どこに・いつまで・本人と上長だけが見られるか。承認のあとに FTM のサーバーが原本を取り出して送れるか。
3. 上長は誰か：FTM が Funergy＋ の社員・上長のマスターをどう同期しているか（`approval_rules` と合うか）。**段階 3 は Funergy＋ が承認した人を自分の承認ルールで確かめる**（12/8 の本番の立替・ガソリン代は 1 段：GM・CEO・経理マネージャー・事務Crew。店長は入っていない）。FTM の上長がこれと違うなら `approver_not_allowed` になる。**決まり（Moto さん 12/9）：立替・ガソリン代は本部の上長が承認する＝FTM の承認する人を Funergy＋ の承認ルールの人に合わせる（承認ルールは変えない）。**
4. 社員 ID の対応（FTM の本人 ↔ Funergy＋ の社員 ID）が全員そろっているか。
5. 通常レシートの上の約束で FTM の側が作れるか（証憑 ID の作り方・送り直し・`status` を見に来る間隔・鍵の置き場所）。合わない所は知らせてもらい、Funergy＋ 側を直す。
6. 鍵：FTM のサーバーの秘密に置き、その SHA-256 だけを Moto さんに渡す（`deploy/invoice-ftm-receipts-v1262/手順.md` の 6）。
