# FTM 案件連携（Funergy＋ 側）：完了報告で案件を閉じない版

UI案115（`docs/FTM_BOT_TASKS_UI115_JA.md` の 12）の「Funergy＋ と FTM をつなぐ」の Funergy＋ 側。
もとは FTM の `integrations/funergy-plus/support.sql`（写し：`integrations/ftm-plus/support.sql`・FTM `a1fd9727`・Codex 12/12）。
入れるもの：`supabase/migrations/20261212090000_ftm_support_bridge.sql`。入れる順：`deploy/ftm-support-bridge/手順.md`。

## 1. 本番の今（2026-12-12・読むだけ）

- `ftm_support_int` のスキーマ（送る SQL）は無い。案件連携・通知時計の予定（cron）も無い。
- Vault に `ftm_support_transport_v1`（名前だけ確認・中身は読んでいない）。
- `bot_cases` に `legacy_code`・`status_version`・`closed_at`・`due_date` がある。営業中の店は F01・F02・F04-A/K/P・F05・F06（FTM の店のルームの対応と合う）。
- 閉じ方の決まり（`closure_rules`）：勤怠の「直した」は確認待ち（Toast の読み直しで閉じる）、会計（Unpaid・決済取消）は本部確認待ち。

### 本番に入れた（2026-12-12 08:41 HST・Moto さんの OK）

- SQL：migration 履歴 `20261212184110 ftm_support_bridge`。6 関数の本体の md5 はこのリポジトリのファイルと一致。確認 1〜6 true（OFF・cron なし・表は空）。
- 鍵だけ 1 回：503「案件連携の開始待ちです。」＝鍵は合っている・FTM 側は止まっている。案件は送っていない。

## 2. もとの SQL から変えたこと

| | もとの SQL（FTM の写し） | この版 |
| --- | --- | --- |
| 完了報告を受けたとき | 案件をその場で `done`（Toast を確かめる前に閉じる） | LINE の「直した」と同じ決まりで進める：勤怠 → 確認待ち（`verify`）、Unpaid・Payment Void → 本部確認待ち（`hq_review`）。閉じない |
| FTM への返事（receipt） | 受けたその回に `done` | 結果が出るまで返さない（FTM は送信中のまま）。閉じたら `done`、本部の差戻し・新しい証拠で店に戻ったら `invalid`（もう一度報告できる） |
| 結果の読み替え | 分からない結果は `else 'done'` | 分かるものだけ。形の悪い報告は `invalid` を返し、その回のほかの処理は続ける |
| 試し | 最初に ON にした時刻より後の案件すべて | `set_trial_cases(案件ID[])` で選んだ案件だけ（最大 20・ON より前の案件も可）。`null` で解除 |

変えていないこと：送り先 URL・鍵（Vault の名前）・送る形（`{"events":[...]}`・最大 30）・返事の読み方（`accepted`・`reports`）・入れただけでは動かないこと・FTM に送る項目（案件の要約だけ。打刻・金額・LINE の ID は送らない）。
新しい結果の値（`received` など）は使わない（今の FTM は未定義の値を失敗として扱う）。

## 3. 完了報告の流れ（この版）

1. FTM で店舗担当が完了報告 → FTM が次の呼び出しの返事の `reports[]` に入れる。
2. Funergy＋ が受ける（同じ報告は二重に処理しない）。案件は確認待ち／本部確認待ちへ。報告の記録は `bot_events`（`ftm_completion_received`・`case_fixed`・`via: ftm`）。
3. 結果待ちの報告は `ftm_support_int.reports` に置く。FTM は返事が来るまで同じ報告を毎回出し直すが、Funergy＋ は読み飛ばす。
4. 毎回の `tick()` で結果を見る：閉じた → `done`／確認待ち・本部確認待ちのまま → 待つ／店に戻った（差戻し・新しい証拠・本部がもう一度依頼）→ `invalid`／案件が無い → `not_found`。
5. すでに閉じた案件への報告は `already_closed`。

## 4. 試験（合成データ・本番に触れない）

`node --test tests/ftm-support-bridge.test.mjs`：12/12。PGlite にリポジトリの Bot の SQL を入れ、pg_net と Vault を表で置き換え、FTM の返事を試験の中で作る。

- 止めたまま何もしない・ON のあとの新しい案件だけ・鍵は Vault から・受領で配達済み
- 勤怠の報告で閉じない（確認待ち）→ 出し直しで二重にならない → 読み直しで閉じて `done`
- Unpaid・Payment Void は本部確認待ち → 承認したものだけ `done`
- 本部の差戻し → `invalid` → もう一度の報告で本部確認待ちへ
- 新しい証拠で店に戻る → `invalid`／本部がもう一度依頼 → `invalid`
- 閉じた案件・形の悪い報告・送っていない案件の報告／403 のあとは送り直す／試しの案件だけ／外の役割から見えない
- もとの SQL は報告で閉じる（この版で変えた理由の確認）

直しを戻すと落ちることを確かめた：`else 'done'` に戻す（5 つ落ちる）・報告で閉じる（5）・`invalid` を返さない（3）・試しの指定を外す（1）・形の悪い報告で止める（1）。
既存の Bot の試験（`bot-closure`・`bot-report-routes`）33/33。`deploy/ftm-support-bridge/` の SQL も PGlite で流した（2 回流せる・確認が 6 つ true・鍵の確認の読み方・戻す）。

## 5. 気をつけること・まだのこと

- **結果待ちの報告の数**：FTM は 1 回の返事に未確認の報告を最大 40 件まで出す。結果待ちが 40 を超えると、新しい報告が届かなくなるおそれがある（FTM が古い順に出す場合）。試し（最大 20 案件）では起きない。広げる前に、FTM 側が「受付済み」（Codex の提案の `received`）を持つか、出す順を確かめる。
- 勤怠の読み直しで直っていない間は確認待ちのまま（今の LINE と同じ）。FTM の報告も送信中のまま。
- 確認待ち・本部確認待ち・完了になると、今の LINE の知らせ（本部確認の知らせなど）も出る（今の決まりのまま）。
- 鍵だけの確認は空の events を 1 回（`deploy/ftm-support-bridge/3_鍵だけ確かめる.sql`）。通知時計（`clock.sql`）は使わない。
- FTM 側（Codex）：`FTM_CASE_SYNC_ENABLED`、試しのルームと配信設定、役目ごとのタスク（UI案115 の 8）。
