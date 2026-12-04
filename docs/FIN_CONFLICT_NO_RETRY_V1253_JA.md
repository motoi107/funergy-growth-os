# 2026-12-04 ログインできない（全部の API が 504）の原因と直し（v1253）

依頼：Moto さん 12/4 11:28 HST「至急 ログインできません、原因特定して修正してください」。
本番 DB の関数の変更は、Moto さんの OK（12/4 11:4x HST）で Claude が入れた。本番のデータは書いていない。

## 1. 何が起きたか（本番のログ・読むだけで確認）

| 時刻（HST） | 起きたこと |
|---|---|
| 11:17 | Web の売上・予算の保存（`rpc/financial_web_commit`）が版の食い違い（`financial_guard_version_conflict`・SQLSTATE 40001）になる。postgres のログに同じエラーが 1 秒に 1 行のペースで出続ける |
| 11:17〜11:20 | PostgREST の接続 10 本が、この保存のやり直しで順にふさがる |
| 11:21〜11:41 | `/rest/v1/` への要求のほとんどが 504（11:21〜11:41 は 235 件中 169 件）。ログインに使う `dl_top_pin_info`・`employees`・`store_config`・`stores`・`app_settings`・`wr_whoami` も 504 |
| 11:41:03 | 直し（下の 2）を入れた（migration 履歴 `20261204214103 financial_web_conflict_no_retry`） |
| 11:41:04 | 版の食い違いのエラーの繰り返しが止まる（これが最後の 1 行） |
| 11:41〜11:45 | 283 件で 5xx は 0、中央値 122 ms。ログインの要求も 200（16 件） |

## 2. 原因

- 3 つの関数（`public.financial_web_commit`・`financial_web_private.prepare`・`financial_web_private.finish`）が、版の食い違い・書き込みの拒否・書いたあとの照合の失敗を SQLSTATE **40001** で返していた。
- PostgREST は 40001（serialization_failure）を「やり直せば通るかもしれない」と扱い、同じ取引を自動でやり直す。版の食い違いは何度やっても同じなので、1 回の保存が接続を 1 本ずっと使い続ける。
- アプリは 30 秒で待つのをやめ、受け取りを確かめて届いていなければ同じ保存を送り直す（v1107）。サーバー側のやり直しは止まらないので、送るたびに接続がもう 1 本ふさがる。10 本がうまると、ほかの要求（ログインを含む）は待ったまま 504 になる。
- この作りは v1101（10/21）からある。前に出なかったのは、食い違いが起きることが少なかったためと考えられる（未確認）。

## 3. 直したこと

- **DB（本番に入れた）**：3 つの関数の `errcode = '40001'` を `'PT409'` に置き換えた。ほかは今の定義のまま。PostgREST は PT409 をやり直さず、HTTP 409 で返す。取引は前と同じように取り消される（書かない・ledger も残さない）。
  - 置き換えたあと 3 つとも 40001 が 0 個・PT409 が 2・3・3 個。PT409 を 40001 に戻すと、12/3 の本番の md5（`db/sync-save-cost-check.sql` の 10 の値）と同じになる＝ほかの中身は変わっていない。
  - 動いていたやり直しも、次のやり直しで新しい定義を使って 409 になり、接続が空いた。止める SQL（`db/hotfix-20261204-stop-stuck-saves.sql`）は使っていない。
  - リポジトリ：`supabase/migrations/20261204214103_financial_web_conflict_no_retry.sql`（本番の履歴と同じ中身）・`db/hotfix-20261204-fin-conflict-no-retry.sql`（確かめの SELECT つき）・戻す `db/hotfix-20261204-fin-conflict-no-retry-rollback.sql`（戻すと元の問題も戻る）。
- **アプリ（v1253）**：`FunergyFinancialTransport.commit` が、`PT409` と `40001` のどちらの `financial_guard_version_conflict` も「ほかの画面で更新されています」（conflict）として扱う。v1251 は PT409 を conflict と見ないため、手で押した保存が食い違うと「保存結果を確認できません」になり、確かめと送り直しを間隔をあけて繰り返す（毎回すぐ 409 が返るので、接続はふさがない）。入力は残る。
- `db/sync-save-cost-check.sql` の 10（財務の保存の関数が本番と同じか）の md5 を、変更後の 3 つの値に直した。
- 試験の模擬 API（`tests/perf/mock-api.mjs`）は PT409 で答える。手元の実験（`tests/perf/fin-sync/recovery.mjs` R5）は 40001 と PT409 のどちらも「断った」とみなす。

## 4. 試験

- `node --test tests/financial-web-transport.test.mjs`：9/9。PT409 と 40001 の版の食い違いは conflict（要求は 1 回だけ）。PT409 でもほかの文（`financial_guard_write_refused`・`financial_guard_write_verification_failed`）と、ほかの番号の同じ文はエラー。この試験を main（v1251）の index.html で流すと 1 件失敗する。
- `node --test tests/financial-web-*.test.mjs`：88/88。
- `python3 scripts/check-static-release.py`：pass（1253）。
- 画面の通し（`tests/perf/fin-scenario.mjs --conflict`）は、端末のフォルダと模擬サーバーの準備が要るので流していない。

## 5. 前にもあった（ログで確認・影響は未確認）

`financial_guard_version_conflict` が 1 秒に 1 行のペースで続いた時間がほかに 2 回ある。

- 12/2 20:53〜21:00 HST（約 8 分）
- 12/3 21:xx〜12/4 00:xx HST（約 3.5 時間・ログは合計約 1 万行）。この間 `/rest/` の 5xx は 5 分ごとに 0〜42 件で、全部が止まるほどではなかった。

12/3 の記録の「9.9〜11 秒の 500」や DB の再起動との関係は確かめていない。

## 6. 残り（同じ形の危険・まだ直していない）

PostgREST から呼ばれうる場所で、ほかにも 40001 を使っているものがある。

- `native_atomic_private.observe_write()`（app_state ほか 12 の表の見張り）：守っているキー（`ocs_asg_*`・`ocs_ev_*` の 334 個・有効）に、印の無い書き込みが来ると 40001 `native_atomic_protocol_required`。やり直しても通らないので、起きれば今回と同じになる。過去 24 時間のログでは 0 件。Web は `ocs_asg_`・`ocs_ev_` を同期の対象（`OP_SYNC_PREFIX`）に入れているので、どの経路で書いているかを確かめる。
- `native_financial_commit`（40001 を 7 か所）・`native_atomic_private.web_metadata`（`web_cas_conflict`）：iPhone 版と `native_web_cas_*` の経路。`native_web_cas_*` は anon・authenticated から呼べる。Web のアプリは呼んでいない。
- `financial_web_private.enforce()`（app_state の見張り）の 40001：Web の保存の中だけで起きる。やり直すと prepare が版の食い違いを PT409 で返すので、止まらないやり直しにはならない。
- ほかの財務の 409（PT409 の `financial_guard_write_refused`・`financial_guard_write_verification_failed`）は、v1253 でも前と同じ「保存結果を確認できません」。
