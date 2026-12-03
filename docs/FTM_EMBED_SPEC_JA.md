# FTM を Funergy＋ の小窓で使う：FTM 側の仕様（Codex 向け）

作成：Claude（2026-12-02）。依頼：Moto さん 12/2 14:23 HST の添付「Funergy+ で FTM を以前のポップアップ型チャットとして使う」。
Moto さんの答え（12/2 14:3x HST）：

- 小窓の FTM へのログインは **Funergy＋ のログインで自動**
- FTM 側は **Claude が仕様書を書き、Codex が作る**（FTM のコードは Claude から見える GitHub に無い）
- 試験は **試験用の社員 2 人（一般スタッフ・本部）と試験用のルーム**（Moto さんが FTM で作る）

Funergy＋ 側（小窓・ブリッジ・サーバー）は Claude が作ります。この文書は FTM 側に要るものだけを書きます。

## 0. 今の FTM（2026-12-02 Claude 調べ・本番）

- `https://ftm-crew.m-kubota1984.chatgpt.site/` の応答に `X-Frame-Options` も CSP の `frame-ancestors` も無い。**どのサイトからでも iframe に入れられる**（クリックジャッキングの心配）。funergy-plus.com から iframe で開くと、ログインの画面が出ることを確かめた。
- `?from=funergy-plus` のときは上に「← Funergy＋に戻る」と Talk・Moment が出る。
- ログインは FTM のメールか電話番号＋FTM 用パスワード。セッションは HttpOnly の Cookie（`/api/startup` は Cookie が無いと 401）。localStorage は使っていない。
- 別のサイト（funergy-plus.com）の iframe の中では、iPhone の Safari と WKWebView は FTM の Cookie を送らない。Chrome でも SameSite=Lax なら送らない。そのため、**小窓の中では Cookie のログインに頼れない**。

## 1. 枠に入れてよい親（必須・最初に）

すべてのページに付けます。単体で開いたときの見た目は変わりません。

```
Content-Security-Policy: frame-ancestors 'self' https://funergy-plus.com
```

- これでほかのサイトからの埋め込みは止まります。
- **今回は Web 版だけ**（2026-12-02 Codex の事前レビューの指摘 1 を受けて決めた）。PC のブラウザ・iPhone の Safari・ホーム画面に追加した Web アプリ（どれも origin は `https://funergy-plus.com`）。
- インストール版（funergy-native：iOS は `capacitor://localhost`・Android は `https://localhost`）は入れない。いまは本番につながらないオフラインの開発版で、Funergy＋ もインストール版では小窓を使わず、`ftm-login` も Web の origin しか受けない。本番につなぐときに、正規のアプリからの本人の確かめ方と `frame-ancestors` を決めて、iPhone のアプリで Talk が開くところまで別に試す。

## 2. 小窓用の表示（embed）

入口：`/?from=funergy-plus&embed=1#talk`

embed の表示になるのは、次の 3 つがそろったときだけです。どれかが欠けたら、今の単体版の表示にします。

1. `window.top !== window`（枠の中）
2. `embed=1`
3. 親から、許した origin（§9）の正しい形のメッセージが届いた

embed の表示では次のようにします。

- 「← Funergy＋に戻る」は、親へ `close` を送るだけにする（ページを動かさない）。
- 上のナビは Talk・Moment・その他。単体版の機能をすべて使えるようにする（説明のリンクだけで終わらせない）。幅 320〜440px で崩れない詰めた形にする。
- `window.top.location` などで親のページを動かさない。外のリンクは新しいタブで開く。
- 単体版（枠の外・`embed` なし）の画面とナビは今のままにする。

## 3. 自動ログイン（Funergy＋ の本人 → FTM）

Cookie を使わず、**Funergy＋ のサーバーが確かめた本人**を、使い切りのコードで FTM に渡します。接続キーはブラウザに出しません。

```
iframe(FTM) ──ftm:ready──────────▶ 親(Funergy＋)
親 ──POST ftm-login {action:"embed"}（Funergy＋ の本人の印）──▶ Funergy＋ サーバー
Funergy＋ サーバー ──POST /api/plus/embed-code（Bearer 接続キー）──▶ FTM サーバー
FTM サーバー ──{code, expires}──▶ Funergy＋ サーバー ──▶ 親
親 ──ftm:code {code, nonce}──▶ iframe
iframe ──POST /api/plus/embed-session {code, nonce}（同じ origin）──▶ FTM サーバー
FTM サーバー ──{token, expires, account}──▶ iframe（メモリだけに持つ）
iframe ──FTM の API（Authorization: Bearer token）──▶ FTM サーバー
```

### 3-1. `POST /api/plus/embed-code`（サーバー間だけ）

- 認証：`Authorization: Bearer <FTM_PLUS 接続キー>`。今の `/api/plus/token`・`check`・`ready` と同じ鍵（本部設定 → 外部連携 → Funergy＋ 本人ログイン の SHA-256 で照合）です。
- 本文：`{ "employee": "<Funergy＋ の社員 ID>", "via": "pin" | "ftm" | "email", "nonce": "<43 文字>" }`
- FTM が確かめること：
  - 社員 ID が、FTM の従業員マスターで FTM のアカウントに紐付いていること
  - そのアカウントが有効で、在籍していて、止められていないこと
  - 「Funergy＋への招待」が有効なこと（今の本人ログインと同じ決まり）
  - 従業員マスターの同期が新しいこと（今の本人ログインと同じしきい値）
  - どれかが欠けたら 403 `unavailable_identity`
- 答え：`{ "code": "<43 文字>", "expires": <ms> }`
  - 有効期限は 60 秒、使い切り（1 回だけ）。`employee` と `nonce` に結び付ける。
- 回数の上限：同じ社員で 1 分に 10 回まで。
- 断るときは **403**。401 は使わない（今の FTM は、無い道にふつうのログインの 401 で答えるので、Funergy＋ は 401 を「FTM 側がまだ」と見なす）。

### 3-2. `POST /api/plus/embed-session`（枠の中の FTM から・同じ origin）

- 本文：`{ "code", "nonce" }`。コードを使い切り、`nonce` が違えば断る。
- 答え：`{ "token": "<不透明な文字列>", "expires": <ms・15 分まで>, "account": { "id", "name" } }`
- `token` の扱い：
  - そのアカウントの今の権限そのままで、FTM のすべての API に `Authorization: Bearer` で使える（Cookie の代わり）。
  - 管理の機能は、FTM でその権限を持つ本人にだけ使わせる。
  - 招待の取り消し・退職・アカウント停止・紐付けの付け替えをしたら、次の呼び出しから断る。

### 3-3. 持ち方と作り直し

- `token` は **メモリだけ**に置く（localStorage・sessionStorage・IndexedDB・Cookie に置かない）。
- 期限の 60 秒前に、親へ `need-code` を送って 3 を繰り返す。親が断ったら（Funergy＋ がログアウトしたなど）、画面を空にして「Funergy＋ でログインしてください」と出す。

## 4. ログアウト・人の切り替え（共用端末）

- 親から `logout` が来たら、`token`・書きかけ・読み込んだメッセージ・画像をメモリから消して、空の画面にする。親は続けて iframe も取り除く。
- 枠の中の保存場所（localStorage など）は、**同じ端末の Funergy＋ の利用者全員で共有になります**。そのため embed のときは、人ごとのもの（書きかけ・メッセージの控え・既読の控え・画像の控え）を保存しない。
  - 書きかけは小窓をたたんでも残す必要がある → メモリに置く。Funergy＋ はたたんでも iframe を消さないので、メモリで足ります。
- embed のときは Service Worker で人ごとの内容をキャッシュしない。

## 5. 見えているか・既読

- 親は、開く・たたむ・閉じる・タブを隠す・タブに戻るたびに `visibility {visible}` を送る（変わったときだけ。FTM の `ready`・`signed-in` のあとは必ず送り直す）。
- 親が `visible:true` を送るのは、小窓が出ていて、タブが前にあり、**会話が覆われていないとき**だけ。Funergy＋ の案内（つないでいます・つながりません・「この設定は FTM の画面で」など）が枠を覆っている、または Funergy＋ のほかの画面（確かめの小さい画面など）が会話の上に重なっているあいだは `visible:false`（2026-12-02 Codex の指摘 3。重なりは出ているあいだ 1 秒ごとに会話の真ん中で確かめる）。
- `visible:false` のあいだは、どのルームも既読にしない。会話を開いたままでもしない。
- `visible:true` に戻ったら、画面に出ている会話だけを既読にする。
- 送り直し・つなぎ直しで投稿が重ならないよう、今のメッセージ ID・送り手側の ID の決まりを embed でも使う。

## 6. 未読数・見出し

- 未読が変わるたびに、親へ `unread {total, rooms}` を送る（Funergy＋ のボタンの丸に使う）。
- 親へ送るのは数だけ。メッセージの中身・送った人・ルーム名は送らない。

## 7. 会話を直接開く

- 親から `open {room?, message?, ref?}` が来たら、枠の中でその会話へ進む。その人が見られない会話なら、Talk の一覧にする。
  - `room` と `message`：FTM の ID
  - `ref`：外の参照。例 `funergy-case:<申請 ID>`
- `ref` から会話を引けないときは一覧にする。Funergy＋ の申請と FTM のルームをどう結ぶかは未決（§12）。

## 8. 大きさの希望

- Moment の投稿・写真を大きく見る・長い一覧を見るときは、親へ `size {want:"expand"}` を送る。戻ったら `{want:"normal"}`。
- 親は、PC では小窓を大きくし、スマホでは画面の高さいっぱいにする。

## 9. メッセージの約束（両方）

- 形：`{ source:"ftm-embed", v:1, type:"...", ... }`
- 受け取る側は `event.origin` を決まった値と完全一致で確かめる。親から来た `event.source` が `window.parent` であることも確かめる。
  - FTM が受ける origin：`https://funergy-plus.com` だけ（今回は Web 版だけ・§1）
  - Funergy＋ が受ける origin：`https://ftm-crew.m-kubota1984.chatgpt.site`
- 送る側はいつも宛先の origin を書く（`'*'` は使わない）。

| 向き | type | 中身 |
|---|---|---|
| FTM → 親 | `ready` | `{need:"code"}` |
| FTM → 親 | `need-code` | `{}` |
| FTM → 親 | `signed-in` | `{}`（名前・ID は送らない） |
| FTM → 親 | `unread` | `{total, rooms}` |
| FTM → 親 | `close` | `{}` |
| FTM → 親 | `size` | `{want}` |
| FTM → 親 | `error` | `{kind}`（`unavailable_identity`・`expired`・`network`） |
| FTM → 親 | `open-top` | `{what:"notifications"}`（通知の設定など、FTM を単体で開く必要があるとき） |
| 親 → FTM | `code` | `{code, nonce}` |
| 親 → FTM | `open` | `{room?, message?, ref?}` |
| 親 → FTM | `visibility` | `{visible}` |
| 親 → FTM | `logout` | `{}` |

## 10. 端末の操作がいるもの

- **通知の許可**：枠の中では OS の通知の許可を求められない。embed のときは「通知の設定は FTM の画面で」と出し、押したら `open-top` を送る。Funergy＋ が FTM を単体で新しいタブに開き、終わったら元の画面に戻ってもらう。
- **写真の選択・カメラ**：`<input type=file>` は枠の中でも使える。Funergy＋ は iframe に `allow="clipboard-write; fullscreen"` を付ける。
- **写真の保存**：今の単体版と同じ操作でよい。iPhone は長押しで保存。

## 11. FTM 側の試験（必須）

- `frame-ancestors` が付いていて、ほかのサイトからは枠に入れられない。
- `embed-code` が次の場合に断る：鍵が違う・紐付いていない・退職・招待なし／取消し・同期が古い・使用済み・期限切れ・`nonce` 違い・回数の上限。
- `token` はそのアカウントの権限と同じ範囲だけ。期限切れ・取消し・`logout` のあとは断る。
- `visible:false` のあいだは既読にならない。
- embed のとき、localStorage・IndexedDB・Cache に人ごとのものが残らない。
- 単体版（PC・スマホ）の画面とナビが変わらない。

## 12. まだ決めていないこと

1. Funergy＋ の申請（案件）のチャットと FTM のルームの対応（`ref`）。今の FTM に、申請ごとのルームはあるか。
2. 未読の丸のために、小窓を開く前に裏で FTM を読み込むか。読み込むなら `visible:false` のまま。初めの画面の重さとの兼ね合い。
3. `embed-code` の `via:"pin"`（Funergy＋ の PIN のログイン）も認めてよいか。Moto さんの答えは「Funergy＋ のログインで自動」なので、認める前提で書いた。店舗の共用ログインは Funergy＋ 側で頼まない。

## 12b. 決まったこと（Moto さん 12/2 14:44 HST・UI案111）

- D1 はい：小窓は以前のチャットと同じ（右下 440×660・動かす・大きさ・たたむ・前面に固定・位置を覚える）。
- D2 A：「別ウィンドウ（いつも前面）」は無くす。
- D3「重くならないように」：小窓を開く前に FTM を裏で読み込まない。未読の丸は一度開いてから（たたんでも FTM は残るので、そのあとは数が出る）。
- D4 B：申請のチャットから開いても Talk の一覧（`ref` は使わない）。§12 の 1 は今は不要。
- D5 A：スマホは下から 58%。

## 13. Funergy＋ 側（Claude・v1250・作った）

- **小窓**：以前のチャットの小窓と同じ動きにする。
  - PC：右下に 440×660、上の帯で動かす、右下で大きさを変える、たたむ（右下のボタンで戻る）、アプリの中で前面に固定、閉じる。
  - スマホ：下から 58% のシート、広げる、下へ引いてたたむ、キーボードに合わせる。
  - 中は FTM の iframe 1 つ。たたんでも消さないので、書きかけと選んだ会話が残る。Funergy＋ のログアウトで消す。
- **サーバー**：`ftm-login` に action `embed` を足す。
  - Funergy＋ の本人を確かめる（スタッフの印は署名・期限・FTM の印の確かめ、管理者はメールのログインと manager_auth）。
  - そのあと FTM の `/api/plus/embed-code` を呼び、コードだけを返す。
- **出さないとき**：店舗の共用ログイン・審査用デモ。

### 13-1. 小窓を使い始める旗と試し

- `ftm-connect/talk.json` が `{"version":1,"embed":true}` のときだけ、チャットは小窓。`false`（今）のあいだは v1249 のまま（PC は別の小さいウィンドウ、スマホは別タブ）。
- 試し：その端末で `https://funergy-plus.com/?ftm-embed=pilot` を開くと、その端末だけ小窓になる（`?ftm-embed=off` で戻す）。FTM 側の embed ができたら、Codex と Moto さんはこれで試す。
- FTM が 15 秒たっても `ready` を送らないときは「FTM の準備ができていません」と「FTM を開く」（別のタブ）を出す。
- 旗（`talk.json`）を確かめているあいだ（ログイン直後・遅い回線）に押されたら、何も開かずに待ち、結果が出てから一度だけ正しい画面を開く（`true`＝小窓、`false`＝今まで）。続けて押しても 1 回。待つのは最大 8 秒（それより遅いと今まで）。押してから時間がたってブラウザが新しい窓を止める場合は、勝手に開かず「FTMでトークを開く」を押す案内を出す（2026-12-02 Codex の指摘 2）。
- インストール版（Capacitor・`capacitor://localhost`・`https://localhost`）では、試しの印があっても小窓にしない（§1）。
- 全員に出す：`talk.json` を `{"version":1,"embed":true}` にする（PR #257）。戻すときは `false` に戻すだけ。
  - Service Worker は `/ftm-connect/` を通さず、アプリは `no-store` で読む。
  - すでに開いている小窓は、閉じて開き直すかログインし直すまでそのまま。
  - 出す前の確認と測った結果：`docs/FTM_EMBED_ROLLOUT_CHECK_JA.md`。
- v1251：小窓を開いたら、FTM の読み込みと同時にコードを頼んでおく（FTM の `ready` のあとに同じ nonce で 1 回だけ渡す。40 秒より古いものは使わない）。

### 13-2. サーバー（ftm-login の action `embed`）

- 本文：`{ action:"embed", pin_session:<いまの本人の印>, nonce:<43 文字> }`
- 本人の確かめ：work-requests の `whoami` に印を渡して、社員 ID を受け取る（secure-state・google-reviews と同じ）。店舗の共用ログイン・期限切れ・退職・書き換えた印は断られる。
- そのあと FTM の `/api/plus/embed-code` を呼ぶ。本文は `{employee, via:"pin"|"ftm", nonce}`。
- 返すのは `{code, expires}` だけ（60 秒まで）。社員 ID・名前は返さない。
- FTM が 404（まだ無い）なら 503 `not_ready`、断ったら 403 `unavailable_identity`。


## 14. 完了確認の範囲（2026-12-02・Codex の事前レビューを受けて）

- 依頼の完了確認 ①〜⑤ は **Web 版**で行う：PC は Chrome（と使っていれば Safari）、iPhone は Safari（ホーム画面に追加した Web アプリでも可）。どれも `https://funergy-plus.com/?ftm-embed=pilot` で小窓にしてから。
- インストール版（funergy-native の iOS・Android）は今回の完了確認に入れない（§1）。本番につなぐ段で別に決めて試す。
- 実機で見ること（模擬の FTM では確かめられないもの）：本物の FTM との送受信、利用者を切り替えたあとに前の人の会話・下書きが残らないこと、既読（開いて見ているあいだは付く・たたむ／タブを隠す／案内やほかの画面で会話が隠れているあいだに届いたものは未読のまま）。
