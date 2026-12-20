# FTM 側への頼み（Codex 向け）：FTM連携管理（UI案118・Funergy＋ v1270）

依頼：Moto さん 12/16 12:55 HST の添付（新入社員の 4 段階の自動化・全従業員の連携状況・4 種の申請の状況）。
Funergy＋ 側は v1270（`supabase/migrations/20270105090000_ftm_link.sql`・画面「FTM連携管理」）。設計と理由は `docs/FTM_LINK_UI118_JA.md`。

## 0. 形の要点

- **呼ぶのは Funergy＋ だけ**（FTM から Funergy＋ は呼ばない）。Funergy＋ が 5 分ごと（と画面の「今すぐ照合」）に 1 回、FTM の新しい口へ POST する。
- **鍵は新しく作らない**：社員マスターの同期（`POST /api/work-master-sync`・Funergy＋ の Vault `ftm_master_sync_v1`・FTM の `FTM_MASTER_KEY_HASH`）と同じ Bearer。
  - 同じ社員マスターの話（Funergy＋ の社員 ID と FTM のアカウントの結びつき）なので同じ鍵にした（Moto さん 12/10「鍵はもっと簡単に」）。
  - FTM は同じ照合（Bearer の文字列の SHA-256・小文字 16 進）で、この口も受け付ける。鍵の取り替えは両方の口に効く。
- 送るもの・受け取るものに、金額・証憑の中身・休暇の理由・SSN などは入れない。
- まだ口が無いあいだ、Funergy＋ は 404 などを「FTM 側の準備待ち」と記録し、何も書かない。画面は「確認不能」（全員を未連携とは数えない・GM に知らせない）。口ができた次の回から自動で動く（Funergy＋ 側の切り替えは要らない）。

## 1. 口：`POST /api/plus/link/sync`

- URL：`https://ftm-crew.m-kubota1984.chatgpt.site/api/plus/link/sync`（Funergy＋ の `ftm_link.settings.url`。変えるなら知らせてください）
- ヘッダ：`Authorization: Bearer <社員マスターの同期と同じ鍵>`・`Content-Type: application/json`
- 答えは 20 秒以内（pg_net の時間切れ）。答えは Funergy＋ が次の回（数秒〜5 分後）に読む。

### 1-1. Funergy＋ → FTM（本文）

```json
{
  "v": 1,
  "stamp": 1765930000000,
  "returns": [
    { "ftmUserId": "u_…", "inviteId": "inv_…", "empId": "e1765930001234", "created": true }
  ]
}
```

- `returns`：Funergy＋ が社員 ID を決めた人（③ のあと）。FTM はこの `empId` を、その FTM ユーザーの紐付けとして保存する（④）。
  - 同じ人が何回も来る（FTM の「保存した」を Funergy＋ が読むまで・4 分ごとに送り直す）。同じ ID なら何回来ても同じ結果にする（冪等）。
  - `empId` は Funergy＋ の従業員マスターの ID。社員マスターの同期（5 分ごと）にも、在籍の人として同じ ID が出る（新しく作った人は次の同期から）。
  - ほかの FTM ユーザーがもう同じ `empId` に結ばれている、FTM のアカウントが止まっている、などで保存しないときは `results` で `saved:false` と理由を返す（下）。
- `created`：Funergy＋ が新しく作った社員なら true（今いる社員に結んだなら false）。表示用。

### 1-2. FTM → Funergy＋（答え・200）

```json
{
  "v": 1,
  "snapshotAt": "2026-12-16T14:05:00Z",
  "complete": true,
  "accounts": [
    { "ftmUserId": "u_…", "inviteId": "inv_…", "state": "registered",
      "storeId": "F01", "name": "…", "inviterName": "…", "inviteEmpId": null,
      "invitedAt": "…", "expiresAt": "…", "registeredAt": "…", "empId": null, "linkedAt": null }
  ],
  "results": [
    { "ftmUserId": "u_…", "empId": "e1765930001234", "saved": true, "linkedAt": "2026-12-16T14:05:01Z" }
  ],
  "requests": [
    { "ftmId": "…", "kind": "gas", "ftmUserId": "u_…", "empId": "e…", "storeId": "F01",
      "submittedAt": "…", "state": "submitted", "updatedAt": "…", "plusRef": null, "evidenceIds": [] }
  ]
}
```

- `v` は 1。`complete` は名簿が全部入っているか（true のときだけ、名簿に無い人を「連携解除・取消し」にする）。
- 日時は ISO 8601（タイムゾーン付き）。記録の無い日時は null（推測で埋めない）。
- ID の文字は英数字と `_ : . -`（FTM ユーザー ID は 80 文字まで・招待 ID は 64 文字まで・社員 ID は 64 文字まで・申請 ID は 100 文字まで）。
- 形が合わない答え（知らない `state`・`kind`、金額や理由の欄がある、など）は Funergy＋ が丸ごと捨てて失敗として記録する（途中まで書かない）。

#### accounts（名簿）：FTM の招待とアカウントの全部（退職・停止も含め、FTM が知っている人）

| 欄 | 中身 |
|---|---|
| `ftmUserId` | FTM のユーザー ID。招待だけでまだ登録していない人は null（そのときは `inviteId` が必要） |
| `inviteId` | 招待の ID（招待から登録した人は必ず） |
| `state` | `invited`（招待だけ）・`registered`（**初回登録を終えた**。紐付けはまだ）・`linked`（社員 ID を保存済み）・`revoked`（招待の取消し・期限切れ）・`disabled`（FTM で止めた） |
| `storeId` | 招待の店（Funergy＋ の店 ID。例 `F01`） |
| `name` | 本人が登録した名前（表示と「同じ名前の人がいるか」の確かめだけに使う。名前だけでは結ばない） |
| `inviterName` | 招待した人の名前 |
| `inviteEmpId` | 招待に社員 ID を付けたとき（今いる社員・復職者を招待した）。Funergy＋ はその社員に結ぶ（新しく作らない） |
| `invitedAt`・`expiresAt`・`registeredAt` | 招待・期限・初回登録を終えた時刻 |
| `empId`・`linkedAt` | 保存している紐付け（`state: linked` のとき必ず） |

- **起点は「本人の初回登録を終えた」だけ**（招待だけ・登録の途中・プロフィールの更新では `registered` にしない）。
- 招待だけの人が登録したら、同じ `inviteId` で `ftmUserId` を付けて返す（Funergy＋ は同じ人として付け替える）。

#### results（④ の答え）

- `returns` で受け取った人ごとに 1 つ。`saved: true` は「この `empId` を保存した」。保存した `empId` を必ず返す（Funergy＋ は**同じ ID のときだけ**連携完了にする）。
- 保存しなかったら `saved: false` と `error`（短い英数字のコード。例 `emp_taken`・`account_disabled`・`busy`）。一時的な失敗なら Funergy＋ は 4 分後に送り直す。
- `results` を返さなくても、`accounts` に `state: linked` と同じ `empId` があれば連携完了になる。

#### requests（4 種の提出の一覧）：直近 120 日

| 欄 | 中身 |
|---|---|
| `ftmId` | FTM の申請 ID。Funergy＋ に送る経費・ガソリン代・休暇・レシートと**同じ ID**（ガソリン代・経費は ftm-expense の `request_id`、休暇・ガソリン代の受付は ftm-benefits の `ticket`、レシートは `evidence_id`） |
| `kind` | `reimburse`（経費・立替）・`gas`（ガソリン代）・`receipt`（レシート）・`leave`（休暇） |
| `ftmUserId`・`empId`・`storeId` | 提出した人と店（未連携の人でも出す。Funergy＋ は「申請者要確認」として追う） |
| `submittedAt`・`updatedAt` | 提出・最後に変わった時刻 |
| `state` | FTM の状態（短い英字。例 `submitted`・`approved`・`returned`・`withdrawn`） |
| `plusRef` | Funergy＋ から受け取った番号があれば（任意） |
| `evidenceIds` | 添付した証憑の ID の一覧（同じ領収書を立替とレシートに二重に出していないかの確かめ） |

- **入れないもの**：金額・証憑の中身や URL・休暇の理由・メモ。`amount`・`amountCents`・`reason`・`note` の欄があると答えごと捨てる。
- Funergy＋ は `ftmId` で自分の記録と合わせ、FTM にあって 15 分たっても Funergy＋ に無いものを「FTMで提出済み・＋未着」とする（30 分で GM に知らせる）。

## 2. FTM 側でしてほしいこと

1. 上の口（同じ鍵で認証・同じ ID は冪等）。
2. 初回登録の完了の記録（時刻）と招待の情報（店・招待した人・期限・社員 ID を付けた招待）。
3. `returns` の `empId` を紐付けとして保存し、`results` で返す。社員マスターの同期で届く在籍の社員と同じ ID であることを確かめる（同期より先に `returns` が届いたら `saved:false, error:"emp_unknown"` でよい・次の回に送り直す）。
4. 4 種の提出の一覧（金額・理由なし）。
5. （任意）同じ口で `complete:false` のページ分け（名簿が大きいとき）。いまは全部で 1 回の想定（200 人前後）。

## 3. 試験（FTM 側・合成データ）

- 初回登録 → `registered` → Funergy＋ の `returns` → 保存 → `results.saved:true` と `accounts.state:linked` が同じ ID。
- 同じ `returns` が 3 回来ても 1 回の保存。別の FTM ユーザーに結ばれた `empId` は `saved:false`。
- 招待だけの人（`ftmUserId` なし）→ 登録で同じ `inviteId` に `ftmUserId`。
- 鍵の違い・無い鍵は 401／403（中身を返さない）。
- `requests` に金額・理由が入らない。

## 4. Funergy＋ 側の試験（済み・合成データ）

- `tests/ftm-link-ui118.test.mjs`（PGlite・FTM は偽物）：15 件（404 のあいだは何も書かない・新入社員の 4 段階・保存の失敗と送り直し・別の ID・同じ名前は要確認・招待の社員 ID・自動登録 OFF と店なしとマスターの拒否・招待から登録への付け替え・前からの紐付けの取り込みと解除・形の合わない答え・申請の照合と二重・GM への知らせ・権限・今すぐ照合・応答なしと鍵なし）。
