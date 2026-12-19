# v1272：年間業績推移（PL）の社内管理用の表示名

依頼：Moto さん 2026-12-18 15:28 HST（セキュアページ › 年間業績推移（PL））。

- 営業利益 → **店舗利益**（営業利益率 → 店舗利益率）
- 純利益 → **経常利益**（純利益率 → 経常利益率）
- 全店合計・各店の表・カード・グラフ・凡例・詳しくの表示に。変えるのはこの PL 画面の表示名だけ。元の会計科目・取込の対応付け・計算・本部費の扱い・過去の予算と実績のデータは変えない。
- 追加の答え（Moto さん 12/18 18:11 HST・下の 3 への答え）：1「揃えてください」＝PL表の **最終利益 → 経常利益**（最終利益率 → 経常利益率）。2「はい、それで良いです」＝前から「営業利益」の名前で Net Income を出していた **本部予算の実績・実PL入力の Net Income の欄も経常利益**。

## 1. 変えたところ（アプリ 1272・`index.html` だけ・SQL と関数は変えない）

PL 画面（4 つの中のタブ）からしか呼ばれない関数の、**文字列の中だけ**を変えた（コメントは前の記録のまま）。JS のパーサー（acorn）で文字列の位置を取り、その中の「営業利益」「純利益」を置き換えた（49 の文字列）。

| 中のタブ | 関数 |
|---|---|
| 年間推移 | `renderPlaTrend`（確定累計のカード）・`plaChartHtml`（グラフの切り替えと凡例）・`plaMatrixHtml`（店 × 月の指標）・`plaDrillHtml`（詳しく）・`plaClosedHtml`（閉じた店） |
| PL表 | `renderSimplePL`・`renderPlProfit`・`plTilesHtml`・`plWaterfallHtml`・`plTrendTableHtml`・`renderPlTrend`・`openPlDetailModal`・`openPlActualModal`・`plClsDlgHtml` |
| 予算と目標 | `renderPlaBudgetTab`・`HQ_METRICS`・`renderHqUnified`・`renderHqCost`・`renderHqBudget`・`openHqPlanModal`・`hqpRecalc` |
| 取込と明細 | `plReadSheet`・`plBuildMonth`（取り込みの確かめの文）・`_plImportDiff`・`_plPreviewHtml` |

英語の画面も同じ組の文だけ変えた（24 か所）：Operating income → Store profit、Net income（純利益の対）→ Ordinary profit、Operating margin → Store profit margin。

12/18 18:11 の答えで足した変更（48 の文字列＋4 か所）：

- PL表（`renderSimplePL`・`renderPlProfit`・`renderPlProfitBoard`・`renderPlFlBoard`・`plTilesHtml`・`plWaterfallHtml`・`plTrendTableHtml`・`renderPlTrend`）と取り込みの文（`plReadSheet`・`plBuildMonth`・`_plImportDiff`・`_plPreviewHtml`）の **最終利益 → 経常利益**（最終利益率 → 経常利益率）。英語は Net income → Ordinary profit・Net margin → Ordinary profit margin（括弧の中の科目名 Net Income はそのまま）。
- 予算と目標 › 本部予算：「実績(確定PL) 店舗利益」のカード → **実績(確定PL) 経常利益**／統合の表の店舗利益のまとまりの実績の行 → **実績(PL)・経常利益**（本部予算・店舗予算の行は店舗利益のまま）／内訳の「実績」の層の利益の行 → **経常利益**（本部予算・店舗予算・差異の層は店舗利益のまま）。
- PL表 › 月次 › 実PL入力の欄 `netinc` → **経常利益（Net Income）**（`netop` の欄 Net Operating Income（本部費を引く前）はそのまま）。

変えていないもの：

- 指標のキー（`noi`・`ni`・`profit`・`netop`・`netinc`）・計算・合計の決まり・本部費の扱い・サーバーの表と関数・保存したデータ。
- PL ブックの行の見つけ方（英語の科目名 `Net Operating Income`・`Net Income`）。括弧の中の科目名（例：店舗利益（Net Operating Income））もそのまま。
- ほかの画面の名前：ダッシュボードの KPI（営業利益）・総合サマリーの店舗総合力・成長カルテの賞与（純利益 ＋ 本部費 ＋ 減価償却）・等級ガイド・必須 KPI の既定。

## 2. 確かめたこと（合成データの試験と、本物のブラウザの前後の比べ）

- `tests/pl-labels-v1272.test.mjs`（CI に足した）：PL 画面の関数の文字列とコメントの外に旧名称が無い・新しい名前がカード・凡例・指標・詳しく・閉じた店・予算の指標にある・キーと取り込みの見つけ方は同じ・ほかの画面の名前はそのまま・版はアプリと SW で同じ。
- `tests/pl-trend-ui76-v1188.test.mjs` の名前の確かめを新しい名前に。関係する試験 10 ファイル 185/185・CI の PL の段 9 ファイル 126/126・static pass／1272。
- 12/18 18:11 の答えのあと（同じやり方でやり直した）：日本語は利益の名前（営業利益・純利益・最終利益・店舗利益・経常利益）を 1 つの印にそろえて比べると 256 のうち 245 が 1271 と文字も HTML も同じ。残りの 11 は予算と目標 › 統合の表で、店舗利益のまとまりの実績の行の名前に「・経常利益」が足されただけ（それも戻すと 256 すべて同じ）。数 31,149 が同じ・営業利益・純利益・最終利益が出る表示 0・pageerror 0。英語は 256 すべてで数が同じ・変わった行は新しい名前の行だけ・Operating income／Net income／Net margin が残る表示 0。`tests/pl-labels-v1272.test.mjs` 6/6・`pl-trend-ui76-v1188` の名前を直した。
- 本物のブラウザ（Chromium・模擬サーバー `SS_REAL=1`・`PL_DB=1`・最初の変更のとき）：12/16 に本番へ入れたのと同じ 2026 年の計画と PL（8 店 × 1〜11 月・88 店月・確定の印 88）を手元から入れ、**同じデータ・同じサーバーのまま**アプリだけを 1271（main）と 1272 に入れ替えて、256 の表示（`tests/e2e-v1272/pl-labels-capture.mjs` の一覧）の文字と HTML を書き出して比べた（`pl-labels-compare.mjs`）。金額の入ったファイルはリポジトリに入れていない。
  - 日本語：1272 の新しい名前を前の名前に戻すと、**256 の表示すべてが 1271 と文字も HTML も 1 文字も同じ**（金額・率・pt・並び・色が同じ）。抜き出した数 31,149 も前後で同じ。1272 で旧名称が出る表示 0（1271 では 169）。店舗利益が出る表示 169・経常利益 96・店舗利益率 28。pageerror 0。
  - 英語：256 の表示すべてで数が前後同じ（31,149）。変わった行はすべて新しい名前の行だけ。Operating income／Operating margin／NI が残る表示 0。
- 本番（funergy-plus.com）の画面では、マージのあと CEO か GM が開いて確かめる（このチャットからは CEO・GM の画面にログインしない）。

## 3. 気づいたこと（12/18 18:11 に答え：1・2 とも経常利益にそろえた → 1 の追加の変更）

1. **PL表のタブは、同じ Net Income を「最終利益」と出している**（概要・推移・採算・店舗比較の「最終利益率」・取り込みの文）。依頼の対応表に無いので変えていない。年間推移の「経常利益」と同じ数なので、そろえるなら 最終利益 → 経常利益（最終利益率 → 経常利益率）。
2. 前から「営業利益」の名前で Net Income（本部費の後）を出していた所は、そのまま「店舗利益」になった（中身は前と同じ）：
   - 予算と目標 › 本部予算の「実績(確定PL) 店舗利益」と実績の層（v1020 から Net Income）。本部目標・店舗予算の側は本部費の前。画面の注意書き（「本部予算の店舗利益は本部費の前の計画、実績の層は経常利益（本部費の後）」）もそのまま新しい名前で出る。
   - PL表 › 月次 › 実PL入力の箱の欄「店舗利益（Net Income）」。
   新しい名前の決まり（店舗利益＝本部費の前・経常利益＝Net Income）に合わせるなら、この 2 つは「経常利益」にするのが合う。変えるのは表示だけ（計算と保存は同じ）。
