# Invoice・レシートの 2 つの経路 段階 1（v1261）：分かれば完了と要確認の名前

- 依頼：Moto さん 2026-12-08 10:12 HST の添付（Invoice・経費レシート → QuickBooks／立替・ガソリン代 → 経理レビュー・経理出力）。設計と決めること：`docs/RECEIPT_FLOW_UI114_JA.md`（UI案114）。
- この段階で入れる答え：**1「推奨で、ただ不明の場合は何が不明かわかるファイル名にしてください」**。2〜7（FTM のレシート・立替・ガソリン代）は段階 2・3。
- ブランチ `claude/receipt-flow-ui114`（main `168f147` の上）。アプリ 1261・SQL `20261228090000`・関数 invoice-intake。SQL と関数は 12/8 に本番に入れた（Moto さんの OK 12:10 HST・下の 3b）。2 つのスイッチは OFF のまま・アプリ 1261 は未公開（入れる順：`deploy/invoice-receipt-flow-v1261/手順.md`）。

## 1. 決まり

### 1-1 分かれば完了（`mode.complete_known`・設定 › 運用・GM と CEO）

「自動で反映する」（`mode.auto_post`）が ON のときに働きます。店舗・業者・日付・合計が分かる invoice は、人を待たずに反映します。

| 止めない（ON のとき） | 今までどおり止める（要確認） |
|---|---|
| 商品・単価の参考（今まで通り：新商品・単価の変化・対応の未確認など 16 種） | 合計が合わない（total_mismatch）・合計が無い |
| **業者が「確認」モード**（mode_review_vendor） | 明細の金額が読めない（line_amount_missing・前の版の line_value_missing） |
| **宛先の住所が登録と一致しない**（ship_to_unrecognized・店舗は原本を入れた店舗のフォルダ） | 業者がマスターに無い・食材／食材以外が未設定 |
| | 日付が無い・読めない・読みが合わない・納品日が読めない・締めた月 |
| | 重複・重複の疑い・同じ番号で中身が違う・アプリで登録済みの疑い・原本の差し替え |
| | 別の店舗の宛先・複数店舗・店舗を人が選んだ・**店舗のスイッチ（店舗の「自動」）** |
| | invoice 番号が無い・USD 以外・Statement・Credit memo・Packing list・レシート・種類が分からない・読めない・ページ不足 |

- 今の要確認のうち当てはまるものも、取り込みのたび（5 分ごと）に古い順に 10 件まで反映します（`invoice_auto_due`）。**人が直したもの（修正の記録があるもの）・人がページをまとめたものは対象外**（直した人が反映する）。
- 反映は今の自動の反映と同じ道（`invoice_post`・行為者 auto）。サーバーが条件をもう一度すべて確かめ、断ったものは要確認のまま。反映したら名前を変え（今の決まり）、QuickBooks の台帳に積む（送る担当は台帳の担当のまま）。
- 決まりの一覧は 2 か所で同じ：`invoice/rules.mjs` の `COMPLETE_KNOWN_REASONS` と SQL の `invoice_auto_codes(true)`（試験が見張る）。

### 1-2 要確認の名前（`mode.exc_name`・設定 › 運用・GM と CEO）

要確認の原本の Drive の名前を、何が分からないか・何を確かめるかが分かる名前にします。

```
要確認_<何が>_<日付>_<業者名>_<番号>.拡張子
例：要確認_合計不一致_2026-12-05_Marujuu-Produce_12345.pdf
    要確認_業者不明・日付不明_不明_Mystery-Foods-LLC_4001.pdf
```

- 〈何が〉は大事な順（店舗 → 業者 → 日付・締め → 金額 → 番号 → 重複 → 書類の種類 → 読み取り）に 3 つまで（4 つ以上は「・他N」）。言葉の一覧は `invoice/naming.mjs` の `EXCEPTION_LABELS`（理由 35 種すべてに言葉がある・新しい理由には言葉が要る：試験が見張る）。分かれば完了で止めない理由と、参考の理由は名前に入れません。
- 〈日付〉〈業者名〉〈番号〉は分かっている値（業者名はマスターの名前、無ければ印字の名前・番号は印字のまま）。分からない所は「不明」。名前は 120 文字まで。
- 変わるとき：読んだすぐあと・人が直して理由が変わったとき（書類の版で追う・`exc:`＋版のハッシュ）。同じ名前のファイルが同じフォルダにあれば「_2」（上書きしない）。
- **反映したら**：今の名前（日付_業者名_番号）に変えてから、QuickBooks の台帳に入る。**要確認の名前のまま台帳に入ることはない**（「反映したら名前を変える」が OFF でも、要確認の名前の原本だけは今の名前に変える）。
- **元の名前に戻す**：取消・重複にしたもの、直して止める理由が無くなったもの（直した人の反映待ち）、スイッチを OFF にしたとき（`orig:`）。
- 置き場所は変えない。店舗のフォルダの外に動かされた原本は触らない（失敗として記録し、あとでやり直す・8 回まで）。

## 2. 作ったもの

| | 中身 |
|---|---|
| SQL `20261228090000_invoice_complete_known.sql` | 置き換え 3：`invoice_post`（自動の反映に分かれば完了）・`invoice_rename_waiting_all`／`invoice_rename_waiting`（要確認の名前の原本は、反映したら必ず今の名前を待つ）。足す 4：`invoice_auto_codes`・`invoice_auto_due`・`invoice_exc_name_waiting`・`invoice_exc_name_due`。どれもサービスの鍵だけ（ブラウザから呼べない）。表・データ・設定は変えない。戻す：`db/invoice-complete-known-rollback.sql` |
| 関数 invoice-intake | 読んだとき：分かれば完了の判定・反映しなければ要確認の名前。取り込みのたび：今の要確認の反映（10 件）→ 反映した原本の名前 → 要確認の名前・元の名前 → QuickBooks。名前の確かめとフォルダの確かめは今の名前を変える仕組みと同じ部品（`renamable`・`freeName`） |
| アプリ 1261 | 設定 › 運用 に 2 つのスイッチと説明・「自動反映の条件」の文が分かれば完了に合わせて変わる・分かれば完了を ON にする前の確かめ |

## 3. 本番（読むだけ・12/8）

- 関数の中身はリポジトリと同じ（`invoice_post` など 10 個：改行コードのほかは md5 一致）。invoice-intake は v27（12/3）。
- 店舗 7 店はすべて「自動」・業者 71 件の「自動」はすべて OFF・自動で反映するは ON・名前を変えるは ON。
- 要確認の書類 108（すべて 12 月）。**分かれば完了なら反映される 55**・残る 53。残る理由（書類の数）：合計が合わない 28・明細の金額が読めない 19・業者がマスターに無い 3・Packing list 3・複数の書類 2・同じ番号で中身が違う 2・種類が分からない 2・合計が無い 2・日付が読めない 1・ページ不足 1。
- 要確認の名前の原本 0（まだ無い）。

## 3b. 本番に入れた（12/8・Claude・Moto さんの OK 12:10 HST「はい、入れてください」）

| 順 | したこと | 確かめたこと |
|---|---|---|
| 前 | 読むだけ | 置き換える 3 つ（`invoice_post`・`invoice_rename_waiting(_all)`）は main の `db/invoice-intake.sql` と md5 一致（改行コードのほか）・足す 4 つは無い・invoice-intake は v27 |
| ① SQL | 12:13 HST・migration 履歴 `20261208221356 invoice_complete_known`（中身は `20261228090000_invoice_complete_known.sql`） | 7 つの関数の中身がリポジトリと md5 一致・anon／authenticated は呼べない・service_role は呼べる |
| ② 確認 | `2_確認のSQL_読むだけ.sql` | 1〜5 true・6〜7 false（OFF）・11〜12 は 0。8〜10 の数はチャットで報告 |
| ③ 関数 | 12:15 HST・Supabase の画面（Edge Functions › invoice-intake › Code）で `3_関数_invoice-intake_index.ts` に置き換えて Deploy → **v28** | 入れる前の v27 の中身は `deploy/invoice-qb-reconcile-v1210/3_関数_invoice-intake_index.ts` と sha256 一致（`0cd71abd…259a`）・読み戻して `efe2c63d…06fa` 一致・Verify JWT は OFF のまま |
| 後 | 12:20 HST の取り込み（v28） | 200・invoice_runs の intake は ok・数は前の回と同じ（スイッチ OFF なので反映・名前の変更は無し）・関数のログにエラー無し |

- まだ：アプリ 1261（PR #270 のマージ）・スイッチ（要確認の名前 → 分かれば完了・ON にするのは Moto さんか GM）。
- 戻す：`deploy/invoice-receipt-flow-v1261/手順.md` の「戻す」（関数は v1210 の一式に・SQL は `db/invoice-complete-known-rollback.sql`）。

## 4. 試験（合成データ）

| 試験 | 結果 |
|---|---|
| `node --test tests/invoice-intake.test.mjs`（新しく「UI案114 1」6 段：スイッチは OFF のまま → 要確認の名前・QuickBooks に入らない → 分かれば完了で今の要確認を反映・今の名前・送信・直したものは待つ・宛先の不一致でも反映 → 合計が合わない・締めた月は止めて名前に理由・「名前を変える」OFF でも反映したら今の名前になってから送る → 業者・日付が不明 → 取消で元の名前・戻すと要確認の名前・OFF で元の名前 → 名前の変更の失敗とやり直し・OFF ならサーバーが断る） | 108/108 |
| `tests/invoice-complete-known.test.mjs`（2 つの一覧が JS と SQL で同じ・理由ごとの言葉・名前の書式・画面のスイッチ（日本語・英語・GM と経理）） | 6/6 |
| `tests/invoice-complete-known-deploy.test.mjs`（入れる一式・確認の SQL・B-3 が無ければ止まる・戻す SQL で前と同じ関数・要確認の名前が残っていれば戻さない） | 2/2 |
| `tests/invoice-migrations.test.mjs`（migration を順に流すと `db/invoice-intake.sql` と同じ・2 回流しても同じ） | 6/6 |
| invoice の試験 27 ファイルと `purchase-price-ui`・`inventory-month-v1260`（28 ファイル） | 398 成功・失敗 0。main で落ちていた 3 つ（`invoice-item-link`・`invoice-vendor-register`・`invoice-vendor-merge` の「確認の SQL」：12/3 の migration 2 つで並びが変わっていた）も直した |
| 壊した写し（`tests/invoice-mutations.test.mjs` の `INVOICE_MUTATION_ONLY='UI案114\|^rename:\|auto-post allowed'`） | 26/26 で試験が気づく（足した 9＝止める理由・直したもの・要確認の名前のまま台帳へ・元の名前に戻さない・止める理由の無い原本に名前・名前の失敗をすぐやり直す・今の要確認を反映しない など／前からの rename 16・auto-post 1） |
| `python3 scripts/check-static-release.py` | pass／1261 |

- 本番の画面・本物の Drive・本物の QuickBooks の受け取りは確かめていない（関数と SQL は入れたがスイッチは OFF・アプリ 1261 は未公開）。
- `tests/invoice-mutations.test.mjs` の壊した写しのうち 29 件は main でもアンカー（直す前の文）が見つからない（`index.html` の改行コードなど・この変更の前から）。

## 5. 次

1. Codex のレビュー（この PR の最新の head）→ Moto さんがマージ。
2. 済（12/8）：SQL → 確認 → 関数 v28（3b）。次：アプリ 1261（マージ）→ スイッチ（要確認の名前 → 分かれば完了）→ 本番の画面・Drive の名前・台帳で確かめる。
3. 段階 2：FTM の通常レシート（Funergy＋ の口・Drive に保存・明細ごとに食材／それ以外・台帳）。段階 3：立替・ガソリン代（FTM で承認した版だけ・経理レビュー・経理出力）。5（精算のあとの QuickBooks）は経理の答え待ち。
