# v1242：KPI設定を会議タブの正にする・Google の口コミをほかの KPI と同じ形に

依頼：Moto さん 11/30（KPI設定を会議タブの「達成状況カード」「KPIの推移」の正に。Google の口コミもほかの KPI と同じ形で、別のカードは出さない）。
答え（11/30）：Google の実績は「月の平均★」（その月に投稿された口コミの平均）。Business Profile の自動があればそれ、無ければ KPI設定の手入力（gAvg）。Places の「見る」は KPI設定に残すが、実績には使わない（Google の決まりで Places の結果は残せない・place ID だけ）。

## 1. 原因

- 会議の店舗カード（`_meetStoreCard`）がタイルから Google をわざと外し（`it.key!=='google'`）、下に Places／Business Profile の別のカード（`_meetGoogleCard`）を描いていた。
- そのため、KPI設定で Google を「使う」にしても、カードではほかの KPI と違う形で出て、年間の表（KPIの推移）の行と見え方がずれていた。
- 年間の表の Google の行は前から KPI設定の「使う」で出し分けていた（v1184）。実績は Business Profile か手入力の月の平均だけ（Places は残せない）。

## 2. 直したところ（アプリだけ・SQL・関数なし）

- `index.html` の `_meetStoreCard`：タイルは売上以外のすべての ON の KPI（Google も）。
- `index.html` の `renderMeetingReview`：`_meetGoogleCard` を呼ばない（関数は残した・どこからも呼ばない）。
- APP_VERSION・SW_BUILD 1242。
- 会議タブを開いても Places・Business Profile の取り込みは呼ばない（読むのは保存済みの月の平均だけ）。Places の「見る」は KPI設定 › Google の口コミのまま。

## 3. 照合（KPI設定 → 会議タブ）

| KPI設定のキー | 名前 | 単位 | 会議のキー | 向き |
|---|---|---|---|---|
| sales | 売上 | $ | sales | 高いほど良い |
| guests | 客数 | 人 | guests | 高いほど良い |
| ppa | 客単価 | $ | ppa | 高いほど良い |
| repeatRate | リピート率 | % | repeat | 高いほど良い |
| foodCost | 原価率 | % | fc | 低いほど良い |
| laborPct | 人件費率 | % | labor | 低いほど良い |
| laborHours | 1営業日あたりの総労働時間 | h/営業日 | hours | 低いほど良い（計画以内が達成） |
| drinkRate | ドリンク比率 | % | drink | 高いほど良い |
| misoUpgradeRate | アップグレード率 | % | miso | 高いほど良い |
| ikuraShowerRate | いくらシャワー率 | % | ikura | 高いほど良い |
| reviewScore | Googleレビュー | ★ | google | 高いほど良い |

- カード（タイル）と年間の表の行は、どちらも `k2On(店, 月, キー)` が ON のものだけ。売上は見出しの数字（タイルにはしない・前から）。
- OFF にしても保存した目標・実績は消さない。ON に戻すと前の値がまた出る。
- 目標が無いときは判定を出さない。実績の無い月は「—」（0 や未達にしない）。過去の月はその月の値だけ。

## 4. 試験（合成データ）

- 新しい `tests/kpi-meeting-google-v1242.test.mjs` 6/6：カードのタイル・別のカードを描かない・ON／OFF・店 A は ON で店 B は OFF・OFF → ON で前の値・過去の月はその月の値・取れなかった月を 0 にしない・向き。CI に足した。
- 直した前の試験：`kpi-settings-v1153`（15/15）・`three-fixes-v1184`（18/18）＝別のカードを描かないことを確かめる形に。
- 全体（重い 2 つ以外・2 並列）：3,884 件のうち 32 件が落ちる＝前からのファイルだけ（bot-database・cooking-sake・cs-card-icons・cs-grade-view・cs-strengths・meeting-budget・meeting-sales など）。
- 関連：kpi-* 7 ファイル・meet-kpi-noseed・google-reviews-app・mid-review-ui は通る。meeting-budget（14）・meeting-sales（4）は main と同じ前からの失敗。static release pass/1242。

## 5. 限界

- Business Profile がつながっていない店で、手入力の月の平均も無い月は「—」。
- 実機（iPhone）・本番のデータでは見ていない。
