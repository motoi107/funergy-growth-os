# FTM本人確認でFunergy＋へログイン

本部から招待された社員がFTMで自分の氏名を確認すると、Funergy＋が従業員マスターと照合して本人の業務画面を開きます。FTMアカウントとマスターの社員IDを1対1で結びます。管理者セキュア機能は従来のSupabase Authによる本人と manager_auth の照合を使います。FTMで確認したGM・CEO・経理は、その人の既存のメール認証画面に進みます。

## 同じブラウザーのタブで完結する流れ

1. Funergy＋のログイン画面、またはFTMに表示されたFunergy＋の招待から、正規の https://funergy-plus.com/ftm-connect/ を開きます。サーバーが5分間の取引、本人のタブ用のランダムな受取証、PKCEの検証値を作ります。
2. 「FTMを開く」で同じタブを移動し、本人のFTMアカウントで表示名と連携先を見て承認します。ブラウザー側でFTMにログインしていない場合は、ここでFTMにログインします。
3. https://funergy-plus.com/ftm-connect/ に戻り、受取証、state、90秒以内の認可コードを検証します。コードをURLのフラグメントからすぐに消します。別のタブにコピーしたURLだけでは入れません。
4. Funergy＋の認証サーバーがFTMと通信し、期限・招待・アカウント・社員IDを確認します。業務画面が実際の名簿から自分を取得し、既存の finishStaffLogin() に接続します。スタッフの署名済みログインの印は3分以内、FTMと関連づけたセッションは最大8時間です。画面を開いている間はサーバーで再確認します。個人情報のAPIはリクエストごとに関連づけを確かめます。

## リリース前の接続

- FTMとFunergy＋で運用中の従業員マスター同期を確認します。FTMで本人に対応するマスター社員を選び、本部からテスト担当者1人を指定して招待します。期限切れの同期や招待解除時には新規ログインも継続利用も拒否します。
- 業務側のDBに supabase/migrations/20261224090000_ftm_personal_login.sql を適用します。既存の public.dl_emp と public.dl_pk_is_mgr が必要です。取引用の表はサービス側に限定し、anon・authenticated から独自RPCを呼べない状態を実環境でも再確認します。
- 非公開のデプロイ元に supabase/functions/ftm-login を取り込みます。index.ts の runtimeDeps(env, signMark, verifyMark) に、device-login と下流の認証で実際に使用している署名処理・検証処理を渡します。署名で emp_id, name, iat, exp, via:'ftm', jti を全て保ち、verifyMark(token) で署名と有効期限を検証した上で同じ値を復元します。毎回署名し、発行記録を保存してから端末に返します。公開用の実装は signMark と verifyMark が null のため 503 になります。署名の秘密鍵をリポジトリやクライアントへ入れません。
- 各保護APIで、既存の署名・有効期限・本人・操作範囲の検証を通した直後、データを返す・書き込む前に await assertFtmStaffMark(rawMark, verifiedClaims, runtimeDeps) を呼びます。verifiedClaims はサーバーの信頼済み検証結果です。FTM署名の利用記録の欠落も拒否します。給与・本部・管理者には既存の認証を継続します。FTM経由の社員が通常名簿の範囲を超えて利用できる経路、旧anon経路、オフラインに保存した情報からの権限昇格を含めて監査します。保護処理の統合前は FTM_PROTECTED_ROUTES_READY を有効にしません。
- 32バイトの乱数を小文字の16進64文字として秘密管理に保管します。Funergy＋のEdge secretsに FTM_PLUS_CLIENT_SECRET として登録し、同じ値のSHA-256ダイジェストをFTM本部設定の連携欄に登録します。以前の勤怠・従業員同期に使っている鍵と分けます。
- 本番の静的ファイルとEdgeを別々に配布できます。ftm-connect/status.json は enabled:false で配布します。JWTの付いていない未ログイン開始とOPTIONSを受け付けるため、ftm-login のみ Verify JWT をオフにします。認可コード・PKCE・受取証を関数で検証します。Supabaseのほかの関数の設定には影響しません。
- プライベート環境で正規の署名・検証と保護経路の結合試験が済んだら FTM_PROTECTED_ROUTES_READY=1 を登録し、管理された非公開プロセスから認証ヘッダー Authorization: Bearer <FTM_PLUS_CLIENT_SECRET> を添えて https://ftm-crew.m-kubota1984.chatgpt.site/api/plus/ready に空のJSONオブジェクトをPOSTします。受信側の起動前や閲覧者のブラウザーからこの通知を送りません。
- 招待済みのパイロット社員が https://funergy-plus.com/ftm-connect/#pilot で初回の往復を確認します。招待のない別社員、期限切れ、別タブのコールバック、停止・退職、招待の取消し、マスターの付け替え、ログアウト、役職者の追加認証も試します。パイロット入口でも通常と同じ招待・認証・署名・API検証が必要です。合格後に status.json を {"version":1,"enabled":true} として通常の入口を公開します。停止時はFTM側で連携を解除し、Funergy＋の表示と関数も停止します。
- SWの GET 処理は /ftm-connect/ 以下を直接ネットワークへ渡します。ステータス、返却画面、履歴、認証データをSWキャッシュに入れません。Callbackページは個人情報や識別子をログ／アナリティクスに送信しません。

検証は node --test tests/ftm-personal-login.test.mjs を使用します。PostgreSQLの権限・単回消費・取消しについては既存の tests/runtime に依存を入れたうえで node --test tests/ftm-personal-login-db.test.mjs を実行します。署名と本番接続の確認には非公開のデプロイ元が必要です。
