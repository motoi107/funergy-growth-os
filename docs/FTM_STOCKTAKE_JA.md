# FTM の棚卸し連携（Funergy＋ 側・Totoya Kaimuki F04-K）

- 依頼：Moto さん 2026-12-19 12:08 HST の添付「Claudeへの依頼文 ｜ Funergy＋側の棚卸し連携」。Funergy＋ 側は Claude、FTM 側は Codex。
- 最初の段階は、読むだけの確認と検証環境での実装（PGlite・合成データ）。本番の棚卸しの数量・履歴・月締め・価格・対象店の設定は変えていない。試験のデータは本番に流していない。SQL・関数は本番に入れていない（入れる順は `deploy/ftm-stocktake-k/手順.md`。Moto さんの OK のあと）。
- 作ったもの：SQL `supabase/migrations/20270107090000_ftm_stocktake.sql`（スキーマ `ftm_stocktake`）・関数 `supabase/functions/ftm-stocktake/`（サーバー間だけ）・試験 `tests/ftm-stocktake*.mjs`・入れる一式 `deploy/ftm-stocktake-k/`。アプリ（index.html・sw.js）は変えていない。

## 0. 流れ

1. 責任者が FTM で、店の置き場（A・B・C・T・K など）の区分（冷凍／冷蔵／棚卸しの外）と、FTM の商品と Funergy＋ の品の紐づけ・換算を承認する（Funergy＋ に保存）。
2. スタッフが FTM で数える。FTM のサーバーが「実在庫」だけを Funergy＋ に送る。
3. Funergy＋ は確かめた行だけを、同じ棚卸しの月の下書き `inv_count_F04-K_<年月>` のセルに 1 回だけ書く。手で入れた値は上書きせず、競合として返す。
4. 月末は FTM だけで全品を数える。責任者が FTM で金額と前の月との差を見て「確定」→ Funergy＋ が今の画面の「確定」と同じ計算・同じ保存先で確定し、FTM に 1 回だけ完了を返す。
5. 正は Funergy＋（店・月・品目・業者・単位・単価・入力できる期間・確定・権限）。FTM は数を集めて送るだけ。

## 1. 今のコード（①〜⑤）と使い回したところ

| | 今のコード（`index.html`） | 連携（SQL `ftm_stocktake.*`） |
|---|---|---|
| ① 店と月 | 月：`invDefaultYm`（1〜24 日は前月・25 日から当月・`INV_START_DAY`）、`invYm`／`invOpenYm`、`invLockState`（25 日 0:00 まではロック。GM の前倒しは `inv_unlock` の `店\|年月`）、`invCanWrite`／`invWriteYm`。前倒しを書くのは関数 secure-state の `inv_unlock`（GM だけ・v1260）。店：Totoya 3 店は対象品の一覧を共有（`recipeOwnerKey` → `TOTOYA`・`TOTOYA_STORE_IDS`）。冷凍／冷蔵に分けて入れるのは F04-K だけ（`invHasSplit`・`INV_SPLIT_PARTS`） | `default_ym`・`lock_state`・`unlock_on`・`server_ym`（月と基準時刻はサーバーが決める）・`owner_key`・`split_on`。FTM の店 K ↔ F04-K |
| ② 品目・業者・単位・単価 | `getStoreIngredients`（`spl_store_ingredients_TOTOYA` の並び）、`getIngredients`（`CAT_MERGE`：6100／6200／6300 → 6000、14000 → 11000）、`catClass`・`storeLiquorLicense`・`storeCostClass`（酒の免許の無い店は酒を食材に）、`invBasePrice`（その月の手入力の単価 `inv_price_<店>_<年月>` → 店の単価 `storePrices` → マスター）、`invUnitValue`（単価 ÷ 内容量）、`_invNoPrice` | `items(店, 月)`：同じ順・同じ値。名前は今月の対象品のマスターから。品の名前・業者・単位・内容量が変わると `plus_changed` で保留 |
| ③ 期間・権限・確定済み | `invSnapForYm`（`spl_inv_hist_<店>_<年月>` と前の 1 行 `inv_hist_<店>` の `ym`／`date`）。画面の権限は画面ごと | `finalized`（同じ見方）。権限は申請と同じ `public.wr_actor`（GM・CEO が確かめた写しと今の社員の表）。毎回確かめる（§3） |
| ④ 下書きと端末の同期 | `inv_count_<店>_<年月>` ＝ `{<コード>, <コード>:f, <コード>:r, _at:{キー: ms}}`。`setInvCount`／`setInvSplit`、`getInvCounts`（内訳があれば合計・null は消した印）、`invSplitVal`、端末の合流 `mergeInvByKey`（キーごとに新しい `_at` が勝つ） | `write_cells`：対象のセルとその `_at` だけを書く（§7）。端末の合流でそのまま広がる |
| ⑤ 集計・確定・修正 | `invComputeTotals`（行・業者別・区分別・合計）、`saveInventory`（`spl_inv_hist_<店>_<年月>` に 1 件、`getFcMonthly` → `setFcMonthly` で `fc_monthly_<店>_<年月>` の期末と記録）、修正は画面の「修正」で入れ直して確定し直す | `totals`（同じ計算）・`op_finalize`（同じ形の 1 件・`via: 'FTM'`）。修正は今の画面だけ（FTM からは確定済みの月に書かない） |

画面と同じ答えにするために写した細かい決まり：`Math.round`（floor＋0.5 以上で 1 上げ）、double を JSON にしたときの桁（`extra_float_digits = 1` で JS と同じ最短の書き方）、`perClass` の初めの形（food・liquor・beverage・supply を 0 で）、行の欄（名前が無ければ欄なし・`frz`／`rfg` は内訳のある品だけ・`manual: 1`・`noPrice: 1`）、`getFcMonthly` の「前の月の期末を期首に引き継ぐ」決まりと `beginAuto`、`setFcMonthly` が残す欄（beginInv・endInv・invMonth・beginAuto・sales・history・_at・_by）。

## 2. 照合（本番は読むだけ）

- 品の照らし合わせ：本番の対象品の一覧（`spl_store_ingredients_TOTOYA`）と添付の FTM の商品の一覧を、この SQL の照らし合わせ（`op_match`）で手元の PGlite に写して比べた。表記は NFKC・英字は小文字・前後の空白を除く・続く空白は 1 つ（規格・サイズ・数値は残す）。業者＋商品名が 1 つだけ同じものだけを自動の候補にする。業者違い・候補が 2 つ以上は候補だけ。
- 11 月の再現：本番の 11 月の下書きと確定（読むだけの写し）で次の 3 つを比べ、すべて一致した。
  - A：この SQL の集計（`totals`）＝本番の 11 月の確定（行・業者別・区分別・合計）。
  - B：11 月の数を FTM から送った形（棚卸し専用・A＝冷凍・B＝冷蔵）で入れる → 下書きのセル＝本番の下書き、FTM からの確定＝本番の 11 月の確定、期末＝同じ、期首は 10 月から。
  - C：画面の `saveInventory`（VM で本物の関数）＝本番の 11 月の確定。
- 数・品名・コードはチャットで Moto さんに報告した（このリポジトリは公開なので書かない）。写しは作業用のフォルダだけ（リポジトリに入れていない）。本番には何も書いていない。

## 3. つなぎ方と認証

- 呼ぶのは FTM のサーバーだけ：`POST https://<Supabase の URL>/functions/v1/ftm-stocktake`（関数の Verify JWT は OFF。認証は下の鍵）。
  - `Authorization: Bearer <FTM の連携の鍵>`：経費（ftm-expense）と同じ鍵。Funergy＋ は照合値（SHA-256）だけを `invoice_settings` の `ftm` に持つ。新しい鍵は作らない。鍵はブラウザ・社員に渡さない。
  - `Origin` が付いた要求（ブラウザ）は 403。GET は 405。本文は 400,000 文字まで。
  - 鍵を確かめる前には何も読まない。違えば 401。鍵が合っていても、棚卸しの窓口（`ftm_stocktake.settings.enabled`）と FTM の共通受付（`invoice_settings.ftm.enabled`）の両方が ON でなければ 503 `off`。
- 本文の共通の欄：`op`・`store`（`"F04-K"`）・`source`（`"ftm_stocktake"` だけ）・`actor.employeeId`（FTM が本人のログインと社員マスターの紐づけで確かめた Funergy＋ の社員 ID）。
- Funergy＋ は毎回、社員 ID から在籍・店・役目を確かめる（`wr_actor`）。
  - 数える（count）：その店のスタッフ・担当の AM・GM・CEO・経理。
  - 責任者（lead）：GM・CEO・経理・担当の AM・その店の G3 以上で GM・CEO が確かめた人。置き場・紐づけの承認、金額を見る、確定、セッションを閉じる。
  - 事務Crew・退職・休職・ほかの店の人は断る（403）。事務Crew は、アカウントの事務Crew と、今の従業員マスターで事務Crew の人（役割 `office_crew`・肩書き Office Crew／Office Staff＝`public.wr_exp_crew`）。店の所属を見る前に外す（従業員マスターの店が対象の店でも、アカウントや確かめが無くても断る）。GM・CEO・経理のアカウント（manager_auth）の人はアカウントの役割のまま。
  - 単価・金額は責任者にだけ返す（数える人の答えには入れない。`status` の操作の結果も同じ・§4）。
- 試しの送信は受け取らない：`test` が真・`env` が `"production"` 以外・`sessionId`／`eventId` が demo・test・sample で始まる → 400 `test_origin`。`dryRun` の欄があれば（true でも false でも）400 `bad_value`。書かずに見るのは `preview` だけ（印には頼らない）。
- `sessionId` は 8〜80 文字、`eventId` は 6〜100 文字（英数字と `_ . : -`）。書く操作（apply・mapping・locations・layout・finalize・close）は `eventId` が要る。
- 月は送らなくてよい。`month` を送って、サーバーの月と違えば 409 `wrong_month`（答えに正しい月）。
- 数える月はサーバーが決める。セッションの月がサーバーの月と違う（例：次の月の 25 日を過ぎた）とき、そのセッションには書かない・確定しない（`open`・`preview`・`apply`・`layout`・`finalize` は 409 `wrong_month`、答えに `month`＝今の月と `sessionMonth`）。読む（`status`・`summary`）と中止（`close`）はできる。前の月の訂正は今の画面の「修正」。

## 4. 操作と要求・答えの例（合成データ）

答えは JSON。`…` は省略。品・人・業者・数はすべて作り物。FTM の品目 ID（`9100xx`）と Funergy＋ のコード（`4000xx`）は、本物のコードと重ならない番号にした（試験も同じ）。

| op | だれ | 書く | 中身 |
|---|---|---|---|
| `catalog` | count | ― | 今月の品目（並び・名前・業者・単位・区分・下書きの今の値・紐づけ済みか）、紐づけ、置き場の区分、今のセッション、ロック、確定済みか、`catalogVersion`・`draftRevision`。単価は lead だけ |
| `match` | count | ― | FTM の商品（300 まで）ごとに `exact`（1 つ）／`several`／`vendor_mismatch`／`none`／`mapped:<種類>` と候補 |
| `open` | count | ○ | その月のセッションを開く（同じ `sessionId` は同じ構成のときだけ今のセッションを返す・違えば 409 `layout_changed`） |
| `preview` | count | ― | apply と同じ判定を書かずに返す |
| `apply` | count | ○ | 実在庫を受け取り、書けるセルだけ下書きに書く。`resolve` は lead だけ |
| `status` | count | ― | セッション・品・セルの状態。`eventIds`（100 まで）を送ると、その操作が受け付けられたか（`eventId`・`op`・時刻）。結果は本人の操作で、今の権限で見られる欄だけ |
| `mapping` | lead | ○ | 紐づけ・換算・品目ごとの区分の承認（品目ごとに版） |
| `locations` | lead | ○ | 店の置き場の区分の承認（版） |
| `layout` | lead | ○ | 開いたセッションの構成（商品 → 置き場）を変える（版） |
| `summary` | lead | ― | 確定の前に見る金額・前の月との差・止めている理由 |
| `finalize` | lead | ○ | 確定（完了の返事は 1 回） |
| `close` | lead | ○ | 確定する前のセッションの中止（書いた数は下書きに残る）。確定したセッションには送らない（送っても 409 `session_finalized`・何も書かない） |

### open

```json
{"op":"open","store":"F04-K","source":"ftm_stocktake","actor":{"employeeId":"<社員ID>"},
 "sessionId":"sess-k-2026-12-a","layout":{"910001":["A","B"],"910003":["A"],"plus:400006":["K"]}}
```
```json
{"opened":true,"month":"2026-12","today":"2026-12-26","lock":{"open":true,"by":"date","start":"2026-12-25"},
 "session":{"sessionId":"sess-k-2026-12-a","asOf":"2026-12-26T20:00:00+00:00","state":"open","layout":{…}},
 "items":[{"code":400001,"name":"Herring Roe","vendor":"Sea Co","unit":"pack","cls":"food","order":1,"draft":{"f":null,"r":null,"total":null},"linked":false},…],
 "permissions":{"count":true,"lead":false,"prices":false,"finalize":false},"catalogVersion":"f345…","draftRevision":"334c…"}
```
- `layout`：FTM の商品（`plus:<コード>` は棚卸し専用で数える Funergy＋ の品）→ その品を数える置き場。置き場を数え終わっていない品を「完了」に見せないために使う。置き場は並べて重なりを除いて持つ（送る順は問わない）。
- 同じ `sessionId` の `open`：構成が同じ（構成を送らないときも）なら今のセッション（`opened: false`）。違えば 409 `layout_changed`（答えに今の `layout` と `layoutVersion`）＝構成は変わらない。変えるのは責任者の `layout`。
  確定済みの月・数える月が変わったセッション・入力できない期間は、構成を含めて何も変えずに断る（`finalized`・`wrong_month`・`locked`）。
- `asOf` はサーバーの時刻（FTM の時刻は使わない）。セッションより 6 時間以上前（ちょうど 6 時間前を含む）に数えた行は使わない（`before_session`）。

### layout（責任者）

```json
{"op":"layout",…,"sessionId":"sess-k-2026-12-a","eventId":"ev-k-000010","layout":{"910001":["A"]},"expectVersion":1}
→ {"eventId":"ev-k-000010","sessionId":"sess-k-2026-12-a","layout":{"910001":["A"]},"layoutVersion":2}
```
- 版（`expectVersion`＝今の `layoutVersion`）が違えば 409 `version_conflict`（答えに今の構成と版）。版が無い・数でなければ 400 `bad_value`。
- 数えていない置き場を外すと、その置き場の実測なしで確定できる（責任者の判断として `ftm_stocktake.log` に前後・だれ・いつ）。数えた置き場の実測は外しても計画に残る。

### locations・mapping（責任者）

```json
{"op":"locations",…,"eventId":"ev-k-000001","buckets":{"A":"f","B":"r","T":"none"},"expectVersion":0}
→ {"eventId":"ev-k-000001","version":1,"buckets":{"A":"f","B":"r","T":"none"},"catalogVersion":"9276…"}

{"op":"mapping",…,"eventId":"ev-k-000002","items":[{"itemId":"910001","kind":"link","plusCode":400001,
  "ftmVendor":"Sea Co","ftmName":"Herring Roe","ftmUnit":"pack","factor":1,"expectVersion":0}]}
→ {"eventId":"ev-k-000002","items":[{"itemId":"910001","status":"saved","version":1}],"catalogVersion":"ee9a…"}
```
- `kind`：`link`（Funergy＋ の品に結ぶ）・`order_only`（発注専用＝棚卸しに入れない）・`stocktake_add`（棚卸しへ追加＝Funergy＋ に品を作るまで保留）・`plus_direct`（棚卸し専用で Funergy＋ の品を直接・単位は Funergy＋ のまま・換算 1）。
- `factor`：FTM の 1 単位が Funergy＋ の何単位か（0 より大きい・小数 6 桁まで）。送ったときだけ承認し直す。品を変えると前の換算の承認は外れる。
- `buckets`：品目ごとの区分（`{"A":"f"}`・`{"*":"r"}`）。無ければ店の区分。
- 紐づけ・換算・区分は承認を別々に持つ（だれ・いつ）。版（`expectVersion`）が違えばその品は `version_conflict`（読み直してから新しい `eventId` で）。1 回に 100 品まで。

### preview（依頼の例：イクラ）

```json
{"op":"preview",…,"sessionId":"sess-k-2026-12-a","catalogVersion":"ee9a…",
 "entries":[{"sourceItemId":"910003","locationId":"A","lineRevision":1,"countKind":"physical","stockQty":2,"stockUnit":"EA","vendor":"JFC","name":"Ikura"}]}
```
```json
{"dryRun":true,"wouldWrite":0,"written":0,
 "items":[{"itemId":"910003","code":400002,"kind":"link","status":"needs_check","counted":true,"reasons":["factor_unapproved"],"candidates":[400002]}],
 "entries":[{"itemId":"910003","locationId":"A","qty":2,"unit":"EA","status":"hold","reasons":["factor_unapproved","bucket_unset"],"plusQty":null}],…}
```
業者＋名前が 1 つだけ同じ品（合成の 400002）が候補になるが、換算と置き場の区分が承認されていないので保留・書く数 0。

### apply

```json
{"op":"apply",…,"sessionId":"sess-k-2026-12-a","eventId":"ev-k-000003","catalogVersion":"ee9a…",
 "entries":[{"sourceItemId":"910001","locationId":"A","lineRevision":1,"countKind":"physical","stockQty":2,"stockUnit":"pack","countedAt":"2026-12-26T19:40:00Z","vendor":"Sea Co","name":"Herring Roe"},
            {"sourceItemId":"910001","locationId":"B","lineRevision":1,"countKind":"physical","stockQty":0.5,"stockUnit":"pack","vendor":"Sea Co","name":"Herring Roe"}]}
```
```json
{"eventId":"ev-k-000003","written":2,"counts":{"applied":2},"draftRevision":"af83…",
 "cells":[{"cell":"400001:f","status":"applied","current":2,"proposed":2},{"cell":"400001:r","status":"applied","current":0.5,"proposed":0.5}],
 "items":[{"itemId":"910001","code":400001,"status":"applied","counted":true,"reasons":[]}],
 "lines":[{"itemId":"910001","locationId":"A","status":"new"},{"itemId":"910001","locationId":"B","status":"new"}],…}
```
- 1 行＝FTM の商品 × 置き場（1 回に 300 まで・同じ商品 × 置き場は 1 つ）。棚卸し専用は `sourceItemId` の代わりに `plusCode`。
- `lineRevision`：その行を変えるたびに上げる（1 以上）。古い版は `stale_line`、同じ版で中身が違えば `line_conflict`、同じなら `same_line`（どれも書かない）。
- 同じ `eventId`・同じ中身の送り直しは前の答え（`"replay": true`）。同じ `eventId` で中身が違えば 409 `event_conflict`。
- `resolve`（責任者だけ・100 まで・`cell` と `expect` は必須）：`[{"cell":"400001:f","expect":4}]`＝手で入れた値 4 と FTM の値が違うセルを、今も 4 のままなら FTM の値にする（見た値が古ければ何もしない）。
  - この計画から外れたセル（`orphan: true`・§6）で人が直した値の競合は、今も見た値のままなら外す（空にする）。
  - 分ける前の合計（`cell`＝コード・`unsplit: true`）は、今も見た値のままなら内訳への移行を確かめたことにする（この回に内訳を書くときだけ。書くと合計は消した印になり、前の合計は記録に残る＝取り消しで戻る）。
- 品・置き場ごとの数（`stockQty`）のほか、目標在庫・入数・発注数・固定発注数・メモ・金額などの欄は読まない。

### status

`{"op":"status",…,"sessionId":"sess-k-2026-12-a","eventIds":["ev-k-000003"]}` → セッションの状態・`layoutVersion`・品とセルの状態・`counts`・`events`。
- `events`：送った ID のうち、このセッションで受け付けた操作ごとに `{eventId, op, at, accepted: true}`。受け付けていない ID は入らない。
- 結果（`result`）は本人が送った操作で、今の権限で見られるものだけ：責任者＝その操作の答え全部（確定の金額も）、数える人＝自分の `apply` の数量の欄（`eventId`・`sessionId`・`store`・`month`・`written`・`counts`・`items`・`cells`・`lines`・`draftRevision`）。ほかの人の操作の結果・金額は返さない。責任者でなくなった人には、前の自分の確定の金額も返さない。
- 答えが届かなかったときは、同じ `eventId`・同じ中身で送り直すか、`status` で自分の操作が受け付けられたかを確かめる。

### summary・finalize（責任者）

```json
{"op":"summary",…,"sessionId":"sess-k-2026-12-a"}
→ {"ready":false,"grand":60,"grandCents":6000,"perVendor":{"Sea Co":60},"perClass":{"food":60,"liquor":0,"beverage":0,"supply":0},
   "lines":[{"code":400001,"qty":2.5,"frz":2,"rfg":0.5,"unitVal":24,"amount":60,"prevQty":null,"prevAmount":null,"diffAmount":null,…}],
   "missing":[400002,…],"noPrice":[],"badCount":[],"classUnknown":[],"vendorVariants":[],"blocking":[],
   "draftRevision":"af83…","catalogVersion":"ee9a…","prevMonth":"2026-11","prevGrand":null,"finalizeOn":true}

{"op":"finalize",…,"sessionId":"sess-k-2026-12-a","eventId":"ev-k-000009","catalogVersion":"ee9a…",
 "confirm":{"grandCents":<summary の grandCents>,"draftRevision":"<summary の値>","catalogVersion":"<summary の値>","noPriceAck":[<summary の noPrice>]}}
→ {"finalized":true,"eventId":"ev-k-000009","month":"2026-12","grand":…,"grandCents":…,"endInv":…,"lines":…,"perVendor":{…},"perClass":{…}}
```
- 確定できるのは、全部の品に数があり（0 も数）、保留・競合・再送待ち・外す前の値・そろっていない置き場・セッションの構成にある置き場の未計数が無く、責任者が見た金額（セント）・下書きの版・品目表の版が今と同じで、単価未設定の品を確かめた（`noPriceAck` が `noPrice` と同じ）ときだけ。
  - 構成にある置き場の実測が欠けているあいだは、前からある下書きの数（今の画面で入れた・前のセッションの値）だけでは確定しない（`blocking` に `not_counted`）。外すのは責任者の `layout`。
- `confirm` は必須：`grandCents`（整数の数）・`draftRevision`・`catalogVersion`（文字）。無い・型が違えば 400 `bad_value`（何も書かない）。`noPriceAck` は送るなら配列（送らなければ空＝単価未設定の品があれば `no_price_unacknowledged`）。0 や違う金額は 409 `amount_changed`。
- 書くのは今の確定と同じ 2 つ：`spl_inv_hist_<店>_<年月>`（まだ確定していないときだけ・1 件）と `fc_monthly_<店>_<年月>`（期末と記録）。そのあとセッションは `finalized`。
- 完了の返事はこの答え 1 回。届かなければ同じ `eventId`・同じ中身で送り直す（同じ答え＋`replay`）か `status` で確かめる。別の `eventId` の 2 回目は `session_finalized`。
- 確定したセッションはここで終わり。FTM の画面を閉じるだけなら何も送らない（`close` を送っても 409 `session_finalized`・何も書かない）。

## 5. 断る答え

| HTTP | error | 意味 | FTM の動き |
|---|---|---|---|
| 400 | `bad_json`・`bad_value`・`unknown_op`・`bad_source` | 形が違う（型の違う値も。503 の送り直しにはしない） | 直して送る（同じ `eventId` で直してよい：断った答えは記録しない） |
| 400 | `bad_qty` | 負の数・数でない・小数 5 桁以上・8 桁以上 | 数を直す |
| 400 | `test_origin` | 試しの送信 | 本番の流れから送らない |
| 401 | `unauthorized` | 鍵が違う | 鍵を確かめる（何度も送らない） |
| 403 | `origin` | ブラウザから | サーバーから送る |
| 403 | `employee_unknown`・`employee_not_active`・`not_allowed`・`store_not_enabled` | 人・店・役目 | その人には操作を出さない |
| 405・413 | `method`・`too_large` | | 分けて送る |
| 409 | `no_session`・`session_open`・`session_closed`・`session_finalized` | セッション | 今のセッション（答えの `sessionId`）を使う |
| 409 | `finalized`・`locked`・`wrong_month` | 月（`wrong_month` はセッションの月 `sessionMonth` も） | 答えの月・開始日を出す。今の月のセッションを開く。確定済み・前の月は画面の「修正」（Funergy＋） |
| 409 | `stale_catalog`・`stale_draft` | 品目表・下書きが変わった | `catalog`／`summary` を読み直す |
| 409 | `event_conflict`・`version_conflict` | 同じ ID の別の中身・古い版（紐づけ・置き場・構成） | 読み直して新しい `eventId` |
| 409 | `layout_changed` | 開き直しの構成が今のセッションと違う | 答えの構成を使う（変えるなら責任者の `layout`） |
| 409 | `not_ready`・`not_all_counted`・`bad_count`・`class_unknown`・`vendor_variants`・`amount_changed`・`no_price_unacknowledged`・`finalize_off`・`legacy_fc` | 確定できない（答えに理由の一覧） | 理由を直して `summary` から |
| 409 | `draft_wrapped`・`draft_unreadable` | 下書きの行が読めない形 | 送らずに Funergy＋ に知らせる |
| 503 | `off` | 窓口が閉じている | 「連携停止中」と出す |
| 503 | `unavailable`（`retry: true`） | 一時的（何も書いていない） | 同じ `eventId`・同じ中身で送り直す |

## 6. 決まり

- 数：実測（`countKind: "physical"`）だけ。0 は数、空欄と null は未計数、小数は 4 桁まで残す、負の数は断る。発注の行（`not_physical`）・発注数・目標・入数・発注専用の商品は在庫にしない。
- 換算：Funergy＋ の数＝FTM の数 × 承認した換算。換算か単位が変わったら保留（`factor_unapproved`・`factor_unit_changed`）。棚卸し専用（`plus_direct`）は Funergy＋ の単位のときだけ（違えば `unit_mismatch`・推し量らない）。
- 置き場：冷凍／冷蔵に分けて入れる F04-K は、品目ごとの承認 → 店の承認の順で区分を決める。決まらなければ保留（`bucket_unset`）。`none` は棚卸しの外。同じ区分の置き場は足す（冷凍 2＋冷蔵 0.5＝合計 2.5）。同じ置き場を数え直したら置き換え。
- 紐づけ：業者＋名前が 1 つだけ同じなら候補にするが、換算と区分の承認までは書かない。候補が 2 つ以上・業者違いは候補だけ（自動で結ばない）。品を作るのは今の画面だけ（FTM からは作らない）。Funergy＋ だけにある品は FTM の「棚卸し専用」で数える。
- 保留：候補が複数・同じ Funergy＋ の品に FTM の商品が 2 つ（`multi_source`。冷凍と冷蔵に分かれていても、棚卸し専用と紐づけでも、その品のセルはすべて）・廃番（対象品から外れた `plus_removed`）・規格の変更（`plus_changed`）・FTM の商品の名前や業者・単位の変更（`ftm_changed`）・換算の単位の違い（`factor_unit_changed`）・置き場がそろわない（`partial`）・分ける前の合計（`unsplit_total`）。保留になったら、このセッションが書いた値は下書きから外す（そろっていない値を完了に見せない）。
- 行ごとに確かめる：業者・名前・単位・換算の単位（棚卸し専用は Funergy＋ の単位）は、代表の 1 行だけでなく置き場ごとのすべての行で見る。1 行でも違えば品ごと保留（混ざった単位を足さない）。
- 計画から外れたセル（`orphan`）：置き場の区分・紐づけ先が変わった・発注専用や棚卸しの外にした品の、FTM が前に書いたセル。FTM の書いたまま（値も時刻も同じ）か古い写しで戻った値は外す（`withdraw`・二重に数えない）。人が直した値は競合（上書きしない・責任者の `resolve` で外せる）。ほかのセッション（中止したもの）が書いたセルも、今のセッションで同じ品を数えていれば同じ。FTM が外したあとに人が入れた値は人のもの（触らない）。外すまで確定しない。
- 分ける前の合計（冷凍／冷蔵に分ける店で、内訳が無く合計だけが手で入っている品）：FTM の内訳を書くと画面と同じく合計が消えるので、責任者が `resolve` で移行を確かめるまでその品のセルは書かない（合計は `conflict`・`unsplit: true`、内訳は `hold`・`unsplit_total`）。内訳が 1 つでもあれば合計は使われていない（画面と同じく消した印にする）。
- 品ごとの状態（`items[].status`）：`applied`（反映済み）・`same`（同値）・`not_counted`（未計数）・`needs_check`（要確認）・`conflict`（競合）・`resend_wait`（再送待ち）・`order_only`・`withdrawn`・`will_apply`（preview）。
- 確定の条件：§4。業者名の書き方の違い（`vendor_variants`）・区分の決まらない品（`class_unknown`）・前の 1 行の原価の記録を移していない店（`legacy_fc`）でも止める。

## 7. データの守り

- 1 回の操作は 1 つの取引（受け取りの記録・数量・下書き・記録が全部入るか、何も入らないか）。書く操作は店ごとに 1 つずつ（`pg_advisory_xact_lock`）。下書きの行・原価の行は押さえてから読む（`for update`）。
- 送り直し：同じ `eventId` と同じ中身は前の答え、中身が違えば断る。古い版の行・順番が逆に届いた古い行は使わない。
- 書くのは対象のセル（`<コード>:f`・`<コード>:r`、分けない店は `<コード>`）と、そのキーの `_at` だけ。`_at` は今の時刻か前の時刻＋1 ms の大きいほう（画面と同じ）。内訳を書くとき、分ける前の合計は消した印にする（画面の `setInvSplit` と同じ）。
- FTM が書いたセルの値と時刻を `ftm_stocktake.cells` に持つ。今の値が FTM の書いたままなら書き直してよい。古いタブ・ほかの端末の古い写し（古い時刻）が値を戻したら「再送待ち」→ 次の apply（空でもよい）で書き直す。人が新しい時刻で直した値は競合（上書きしない・前と新しい値を返す）。
- 計画から外れたセルも同じ見方で外す（`withdraw`）。外すまでは `status`・`summary` で `pending_withdraw`（確定しない）。次の apply（空でもよい）で外れる。
- 内訳を書いて分ける前の合計を消した印にしたときは、前の合計を `ftm_stocktake.log`（`withdraw`・`note: undivided total`）に残す。取り消し（`undo_event`）で合計も戻る。
- 前後の記録：セルごとに前の値・新しい値・だれ・いつ・どの操作（`ftm_stocktake.log`）。紐づけ・換算・区分は `mapping_log`。
- 取り消し：`ftm_stocktake.undo_event('<eventId>', '<名前>')`（手順の `6_取り消し.sql`・FTM からは呼べない）。その操作で書いたセルのうち、今も FTM の書いたままのものだけ前の値に戻す。人が直したセル・確定済みの月は戻さない。
- 確定済みの月・確定の記録は直接書き換えない（`spl_inv_hist` は空のときだけ書く）。

## 8. 試験（合成データ・本物の SQL と関数）

| コマンド | 結果 |
|---|---|
| `node --test --test-concurrency=1 tests/ftm-stocktake.test.mjs tests/ftm-stocktake-equal.test.mjs tests/ftm-stocktake-review.test.mjs tests/ftm-stocktake-deploy.test.mjs` | 44/44・skipped 0（CI） |
| #294 の合否判定 16 件（`PLUS_WORKTREE=<このブランチ> node --test --test-concurrency=1 <抜き出した試験>`・§13） | 16/16 |
| `node tests/ftm-stocktake-mutations.mjs`（わざと壊す） | 58/58 が試験の assertion で落ちる（前からの 33 ＋ 今回の 25） |

- `ftm-stocktake.test.mjs`（19）：窓口・鍵・Origin・スイッチ・ログに鍵や名前を出さない／試しの送信・`dryRun`・preview は書かない／権限（ほかの店・退職・事務Crew・確かめていない G3・単価は責任者だけ）／依頼の例（イクラ）／受け入れ ①〜⑦⑨⑩／置き場がそろわない・規格や商品の変更／承認と版／セッションより前の行・先の時刻・形の悪い数／取り消し／ブラウザの鍵では表も関数も使えない／手入力と同じ値／確定の止め方。
- `ftm-stocktake-review.test.mjs`（18）：#293 の Codex のレビューの直しと同じ種類の問題（§13）。直す前のコード（`3671b02`）では 17 件が落ちる（残りの 1 件は確定のあとの close＝前から同じ）。
- `ftm-stocktake-equal.test.mjs`（4）：⑧ 同じ数を今の画面（本物の `setInvSplit`・`invComputeTotals`・`saveInventory` を VM で）と FTM で入れて、下書き・数量・品ごとの金額・業者別・区分別・合計・確定の 1 件・原価の行が同じ（原価の行の 3 通りの始まり方も）。
- 受け入れ ①〜⑩：① 実在庫 5（目標 12・24 入・発注 1 でなく 5）② 発注専用は数えない ③ 0・0.3・空欄の区別 ④ 冷凍 2＋冷蔵 0.5＝2.5・送り直しても 2.5 ⑤ 仕込品（g）⑥ ほかの店・期間外・確定済み・競合・重複の候補は止める ⑦ 単価未設定は知らせて 0 ドルにしない ⑧ 上の equal ⑨ FTM の発注の変更で在庫は変わらない ⑩ 答えの消失・同時の更新・2 回の確定・再開。
- 試験と照合で見つけて直したこと：何も書かない apply が空の下書きの行を作っていた → 書くときだけ作る。同じ数を打ち直した人の値が FTM のものとみなされない → 値と時刻が同じなら FTM のもの。
- 確定のとき、原価の行を押さえてから読むようにした（読んでから書くまでに画面の保存が入っても消さない）。PGlite は 1 接続なので、この押さえそのものは試験で確かめていない（§10）。

## 9. 本番の始め方・止め方・戻し方

`deploy/ftm-stocktake-k/手順.md`。要点：

1. SQL（窓口も確定も OFF で入る＝入れても何も動かない）→ 読むだけの確認 → 関数 `ftm-stocktake`（Verify JWT OFF）。
2. 窓口を開く（`4_窓口を開く.sql`）→ FTM が本番の店 K で、置き場・紐づけの承認と数を送る → Funergy＋ の棚卸しの画面で下書きを確かめる。
3. 確定を開く（`5_確定を開く.sql`）→ 責任者が FTM で月末の確定 → Funergy＋ の棚卸しの履歴・原価の画面で確かめる。
4. 止める：`9_止める.sql`（いつでも・何も消さない・FTM には 503 `off`）。1 回の反映を戻す：`6_取り消し.sql`。使う前なら `戻す_一度も使っていないときだけ.sql`（使ったあとは消さない）。

検証のあいだ、Funergy＋ は店のトーク・業者へのメールを送らない（この連携には送る道が無い）。FTM 側の送信も止めておく（Codex）。

## 10. まだ確かめていないこと

- 本物の FTM との往復（FTM の送る側はまだ無い）。本番の関数・SQL は入れていない。
- 実機（FTM の iPhone・PC）での数え方と、本番の棚卸しの画面での見え方（入れたあとの 2・3）。
- 本物の PostgreSQL の複数の接続での同時の操作（試験は PGlite の 1 接続。取引・店ごとの押さえ・行の押さえで守る作り）。とくに、確定と画面の原価の保存が同時のとき。
- 古い写しを持つ端末が下書きを書き戻したときの見え方（「再送待ち」として書き直す作り。確かめたのは合成データの試験だけ）。

## 11. Claude が決めたこと（違えば直す）

- 責任者（lead）＝GM・CEO・経理・担当の AM・その店の G3 以上で GM・CEO が確かめた人。事務Crew は数えない（アカウントでも従業員マスターだけでも。店の所属より先に外す）。
- 単価・金額は責任者にだけ返す。`status` の操作の結果も、本人の操作で今の権限で見られる欄だけ（数える人＝自分の apply の数量の欄。受け付けられたかは `eventId`・`op`・時刻でだれでも分かる）。
- 確定の記録の `by` は確定した人の名前（今の画面と同じ）。`via: "FTM"` を足す。
- 同じ Funergy＋ の品に FTM の商品が 2 つあれば保留（足さない）。
- セッションより 6 時間以上前（ちょうど 6 時間前を含む・`counted_at <= as_of − 6 時間`）に数えた行は使わない。先の時刻（10 分より先）は断る。
- 確定はセッションの終わり（`finalized`）。`close` は確定する前の中止だけ。確定のあと FTM の画面を閉じるだけなら送らない（送っても 409 `session_finalized`・何も書かない）。
- 開き直し（同じ `sessionId` の `open`）は同じ構成のときだけ前の答え。構成を変えるのは責任者の `layout`（版つき・記録）。構成にある置き場の未計数は確定を止める。
- 数える月が変わったセッション（次の月の 25 日を過ぎた・GM の前倒しを外した）には書かない・確定しない。読むと中止はできる。前の月の訂正は今の画面の「修正」（FTM からの特別な訂正の操作は作っていない）。
- 計画から外れた FTM の値は外す（ほかのセッションの値も、今のセッションで同じ品を数えていれば）。人の値は競合。分ける前の合計は責任者の確かめまで書かない。
- `dryRun` の欄は true でも false でも断る（書かないのは preview だけ）。
- 置き場の区分は店ごとに承認し、品目ごとに上書きできる。
- 1〜24 日は前月（確定済みなら、GM が当月を前倒ししたときだけ当月）。
- 業者名の書き方の違い・区分の決まらない品・前の 1 行の原価の記録を移していない店では確定しない。
- 何も書かない apply では下書きの行を作らない。

## 12. FTM 側（Codex）へのお願い

- 送るのはサーバーから（鍵は経費と同じ・ブラウザに渡さない）。`actor.employeeId` は本人のログインと社員マスターの紐づけで確かめた Funergy＋ の社員 ID。
- 本番の流れとテストの画面を分ける（テストからは送らない・`env`／`test` を付けない）。
- 行ごとに `lineRevision` を上げる。`eventId` は操作ごとに 1 つ（送り直しは同じ ID・同じ中身）。
- 答えの `items[].status` と `cells[].status` を、数える画面に「反映済み・同値・未計数・要確認・競合・再送待ち」として出す。preview の答えを完了として出さない。
- 置き場と紐づけ・換算・区分の承認の画面（責任者だけ）。発注専用・棚卸しへ追加の選び方。Funergy＋ だけの品は「棚卸し専用」に出す。
- 月末の確定は `summary` の金額・前の月との差・単価未設定の品を見せてから。`confirm` に見た値をそのまま入れる（`grandCents`・`draftRevision`・`catalogVersion` は必須）。完了の返事は 1 回（届かなければ同じ `eventId`）。確定のあとは `close` を送らない。
- 開き直しは同じ構成で。構成を変えるときは責任者の `layout`（`layoutVersion`）。409 `layout_changed`・`wrong_month`（`sessionMonth`）は答えの構成・月を出す。
- `status` は自分の操作が受け付けられたか（`eventId`・`op`）を見るのに使う。数える人には金額は返らない。
- 検証のあいだ、店のトークと業者へのメールの送信は止める。

## 13. #293 の Codex のレビュー（2026-12-19）への直し

対象：[7881183496](https://github.com/motoi107/funergy-growth-os/pull/293#issuecomment-7881183496)・[7881524833](https://github.com/motoi107/funergy-growth-os/pull/293#issuecomment-7881524833)・#294 の検証記録（`docs/FTM_STOCKTAKE_CODEX_REVIEW_JA.md`・合否判定 16 件）。レビューした head は `3671b02`（Codex）。直したのは Claude。

| 指摘 | 直し（SQL `20270107090000`・関数 `ftm-stocktake`） | 試験 |
|---|---|---|
| P1-1 区分を変えると前のセルが残り二重計上 | `plan` が計画から外れた FTM のセル（このセッション・同じ品を数えるほかのセッション）を見る：書いたまま・古い写しは外す（`orphan`→`withdraw`）、人の値は競合。外すまで確定しない | 受け入れ 3・review 1〜5（紐づけ先・発注専用・棚卸しの外・人の値・中止したセッション・古い写し） |
| P1-2 再 open で未計数の置き場が消える・確定済みでも構成を変える | 同じ `sessionId` は同じ構成だけ（違えば `layout_changed`）。確定・月・期間を先に確かめる。構成は責任者の `layout`（版）。構成の未計数は確定を止める | 受け入れ 4・5・review 6・7 |
| P1-3 確認額なしで確定・版なしで紐づけ／置き場を上書き | `confirm` の金額（整数）・版（文字）は必須（`IS DISTINCT FROM` と型）。`expectVersion` は必須の整数（紐づけ・置き場・構成）。ほかの `jsonb_typeof(...) <> ...` も見直した。同じ種類として、型を確かめてから長さ・数への変換をする（型の違う値は 400 `bad_value`。送り直しの 503 にしない。前は `status` の `eventIds` の形を見ていなかった） | 受け入れ 6・7・8・review 8・9・10 |
| P1-4 数える人の status に金額 | `status` の `events` は受け付けたかだけ。結果は本人の操作・今の権限の欄だけ | 受け入れ 9・review 11 |
| P1-5 区分をまたぐ同じ品・単位の混在 | `multi_source` を品（コード）ごとに。業者・名前・単位・換算の単位を行ごとに | 受け入れ 10・11・review 12・13 |
| P2 事務Crew（従業員マスターだけ） | `actor` が店の所属より先に `wr_exp_crew` で外す | 受け入れ 12・review 14 |
| P2 月の切り替え | セッションの月とサーバーの月が違えば書かない（`wrong_month`・`sessionMonth`） | 受け入れ 13・review 15 |
| P2 分ける前の合計（手入力）が消える | 責任者の `resolve`（合計の値・数で。文字の "8" は別の値）まで内訳を書かない。消すときは記録（取り消しで戻る） | 受け入れ 14・review 16 |
| P3 ちょうど 6 時間前・確定後の close | 境界を含める（§11）。確定は終わり・close は中止だけ（§11） | 受け入れ 15・16・review 17・18 |

- 合否判定 16 件：直す前 3/16 → 直したあと 16/16。前からの試験は 26/26 のまま（新しい試験 18 件を足して 44/44）。わざと壊す試験は 33 → 58 ケース（§8）。
- FTM 側の再試行（Codex の 8 系統）が使う `status` の `eventId`・`op` は残した。確定のあと FTM が `close` を送らないことと合う。
- まだ確かめていないこと（§10）：本物の PostgreSQL の複数の接続（PGlite は 1 接続）・本物の FTM との往復・実機。
