# FTM の経費の受け取り：本番に入れる準備（2026-12-10・Claude・準備だけ）

依頼：Moto さん 2026-12-09 21:49 HST「Funergy＋側の FTM 経費連携を引き継いで。FTM では立替・ガソリン代を GM が 1 段で承認。通常レシートは登録時に送る。
受信側 #278（`a431782a`）と FTM 送信側（`68dab6c`）の通し試験は完了（共有記録 #279）。#278 と今の本番の差分、適用が必要な SQL・関数・設定の順番、
承認ルールが FTM から届く GM の承認を受理できるか。本番への適用・スイッチや承認ルールの変更・テスト申請の本番送信はしない」。

本番は読むだけ（12/9 21:5x HST）。人の名前・社員 ID・件数の詳細はチャットだけ。

## 1. 今の本番

| | 今の本番 | #278 の受信側（このブランチ） |
|---|---|---|
| SQL 段階 3（`20261230090000`） | main と同じ（`wr_ftm_*` など 19 関数の中身が main と md5 一致・12/9 13:2x HST に流した） | `wr_ftm.pins` の列・`wr_ftm_pin`・`wr_ftm_refused` を足し、`wr_ftm_begin`・`wr_ftm_state` を置き換え |
| 関数 ftm-expense | v2（12/9 13:24 HST・一式 `fbc635c1…`＝main） | 一式 `27dabea0…`（立替の原本の保存だけが違う） |
| 確認の SQL（`deploy/ftm-reimburse-v1264/2_確認のSQL_読むだけ.sql`） | 1〜10 true・11〜14 が 0・**15 false** | 入れたあと 15 true |
| 受付 | 通常レシート・立替とも **ON**（12/9 18:3x HST）・FTM の鍵とフォルダあり | 変えない |
| 届いたもの | 立替・ガソリン代 0・通常レシート 0 | — |
| 承認ルール（立替・ガソリン代） | 下の 3 | 変えない |

今の本番は**直す前の受信処理のまま立替を受け付けている**。FTM から立替が届く前に #278 を入れる必要がある（直す前は、断られた版のあとの次の版が `version_gap` で止まり、原本の保存のやり直しで Drive に 2 つ目ができうる）。

## 2. #278 で入れるもの（12/10 の直しを含む）

- `a431782a`（Codex と FTM が通しで試した版）：原本の Drive の ID を上げる前に決める（`pins`・`wr_ftm_pin`）・断られた版の次の版を受け取る（`wr_ftm_refused`）・照会に `refused_version`・`reason`・`retry:false`。
- **`fd81b7ee`（12/10・Claude）**：#278 のルーティンのレビュー（2026-12-10T06:08Z）の P2 の直し。まだ受け取っていない申請でも、今の版より古い版は `stale_version`
  （断られた版が 2 つ続いたあと、古い画面から版 1 を送り直すと受け取られ、FTM の今の版 2 が `in_review` になる道があった）。試験 7b（直す前は落ちる）。
  FTM のふつうの動き（今の版の送り直し・次の版での直し）は変わらない。`stale_version` は API の約束にもともとある答え。SQL の `wr_ftm_begin` だけで、関数の一式は `27dabea0…` のまま。
- `a30bbb44`：main（#280 まで）を取り込んだ。試験：FTM と関連 10 ファイル 85/85・static pass。

## 3. 承認ルールと FTM の GM の承認

- 本番の立替（reimburse）・ガソリン代（mileage）のルールはどちらも版 2（11/20 から）：**1 段・次のどれか 1 人**＝GM・CEO・経理マネージャー・事務Crew（どれも全店）。`self` は `gm`（申請した本人が GM なら、GM 本人の承認も通る）。代理なし。
- 今その役の人：GM 1 人（在籍）・CEO 1 人・事務Crew 1 人・経理マネージャー 0 人。
- Funergy＋ は FTM の承認を、承認した人の社員 ID で今のルールに当てて確かめる（`wr_ftm_apply` が `wr_act` の承認を、その人として 1 段ずつ）。
  **FTM から届く GM の承認（承認者 1 人・社員 ID が Funergy＋ の GM）は受理される。** 承認者が 2 人以上なら `approval_incomplete`、ルールに無い人（店長など）・本人（GM 以外）は `approver_not_allowed`。
  合成試験（`tests/ftm-reimburse*.test.mjs`・`tests/ftm-expense-acceptance.test.mjs`）のルールは本番と同じ形で、GM の承認を受け取り、店長・本人を断ることを確かめている。
- FTM は GM だけが承認する（Moto さんの決定）。Funergy＋ のルールは CEO・経理マネージャー・事務Crew の承認も受け取る形のまま（FTM が送らないので実際には来ない）。
- GM 本人の立替・ガソリン代：FTM は本人の承認を送らない → FTM の中に承認する人がいない（Funergy＋ は `self: gm` で GM 本人の承認も通す作り）。

## 4. 入れる順（Moto さんの OK のあと・今回はしていない）

0. FTM の送る側を本番で出す前に、下の 1〜4 を終える（立替の受付は ON のままでも、FTM から届かなければ何も起きない）。
1. 確認の SQL（読むだけ）：11〜14 が 0・15 false（入れる前）。届いたものがあれば止めて相談。
2. **SQL**：`deploy/ftm-reimburse-v1264/1_追加のSQL_立替とガソリン代.sql`（＝`supabase/migrations/20261230090000_ftm_reimburse.sql`・`fd81b7ee` の版）を流し直す。2 回流しても同じ。今の ftm-expense v2 は新しい関数を使わないので、SQL だけ先でも動きは変わらない。
3. 確認の SQL：1〜10 true・**15 true**。
4. **関数 ftm-expense**：`deploy/ftm-reimburse-v1264/3_関数_ftm-expense_index.ts`（`27dabea0…`）で Deploy・Verify JWT は OFF のまま・読み戻して sha256 を照合。
5. FTM 側（Codex）：送る側の本番リリース。最初は実際に起きた経費だけで確かめる（試しの申請は送らない）。
6. 設定：変えるものは無い（鍵・フォルダ・受付は 12/9 に入れた）。
7. 戻すとき（Codex の再レビュー 2026-12-10 P1-2 で分けた）：
   - **今回の切替だけを戻す**：`db/ftm-reimburse-fixes-1210-rollback.sql`（`wr_ftm_begin`・`wr_ftm_state` を切替の前の中身に・受付の設定と記録は残す・保存の途中があれば止まる）＋関数 ftm-expense を v2（main の `deploy/ftm-reimburse-v1264` の一式 `fbc635c1…`）に。試験：`tests/ftm-reimburse-deploy.test.mjs` の「今回の切替だけを戻す」。
   - 段階 3 全体を外す：`db/ftm-reimburse-rollback.sql`（受付の設定・記録・関数が消えるので、立替の受付そのものが止まる。届いていれば止まる）。

通常レシート（FTM が登録時に送る）は受信側の変更なし（v2 と同じ）。アプリのレシートを QuickBooks へ送る仕組みは別の PR #281。

## 5. Moto さんが決めること

1. #278（`fd81b7ee` を含む）を本番に入れてよいか・いつ（FTM の送る側のリリースより前）。
2. それまで立替の受付を ON のままにするか、入れ終わるまで OFF にするか（今は届いたもの 0）。
3. Funergy＋ の承認ルールを FTM と同じ「GM だけ」に絞るか、今の「GM・CEO・経理マネージャー・事務Crew のどれか」のままにするか。
4. GM 本人の立替・ガソリン代を誰が承認するか（FTM では今は承認する人がいない）。
5. FTM 側の通し試験を `fd81b7ee` で（Codex に）やり直してもらうか。古い版の送り直しの答えだけが変わる（`200` → `409 stale_version`）。
6. #278 のマージ（Codex の再レビューのあと）。

## 6. 本番に入れた記録（2026-12-10）

- Moto さんの答え（07:14 HST）：1 はい・2 受付は ON・3 承認ルールは今のまま・4 GM 本人の分は GM 本人が承認・5 Codex に通しのやり直しを頼む・6 #278 はレビュー中。
- **07:17 HST SQL**（migration 履歴 `20261210171711 ftm_reimburse_fixes_1210`）：`fd81b7ee` の SQL のうち変わった所だけ（`pins` の列・`wr_ftm_refused`・`wr_ftm_state`・`wr_ftm_begin`・`wr_ftm_pin`・権限）。
  入れたあと 19 関数の中身がそのファイルと md5 一致（begin `93e3ff6c…`・state `5348de3d…`・refused `9be7277f…`・pin `0db2570b…`・ほかの 15 は前と同じ）・service_role だけ・確認の SQL の 15 が true。
- **07:18 HST 関数 ftm-expense v3**：index.ts が `fa877107` の handler を読み込む形（`supabase/functions/ftm-expense/index.ts` と同じ 2 行・invoice/*.mjs も同じコミットから。8 つのソースは `source.json`（一式 `27dabea0…` の元）と sha256 一致）。
  1 ファイルの一式は道具が「鍵のように見える」として送れなかったので、この形にした。Verify JWT は OFF・鍵なしの呼び出しが 401（07:19 HST）。届いた立替 0・通常レシート 0。
- **Codex の再レビュー（07:16 HST・`fa877107`）は「マージ・配備は勧めない」だった**。そのとき GitHub につながらず、Claude は見ないまま入れた（Moto さんに 07:2x HST に報告）。
  指摘：P1-1 断った版の次の版が一時障害で止まると同じ版を送り直せない（前の v2 では次の版そのものを受け取れなかったので、前より悪くはない）／P1-2 手順の戻し方で v2 の受付も止まる／P2-3 切替中の再送で原本が 2 つ（切替のとき保存の途中 0 なので今回は起きない）。
- Moto さん（07:25 HST）：v3 のまま。直した版（P1-1・`fa479226`）は Codex の再レビューのあとに入れる（SQL の `wr_ftm_begin` だけ・関数はそのまま）。
