# 棚卸し連携の検証記録　2026-12-19 HST

Codex が独立レビューと FTM 側の隔離検証を実施。**要修正。本番移行の承認はしていない。** この PR の変更は記録のみ。対象ブランチの修正は Claude が担当する。

| 対象 | 確認したコミット |
| --- | --- |
| 参照した main | `9262196f1ce98b707975b53da60edc78626c8076` |
| [#293 の head](https://github.com/motoi107/funergy-growth-os/pull/293/commits/3671b028bda6fa3402fb87bb0f6e0da345d8de85) | `3671b028bda6fa3402fb87bb0f6e0da345d8de85` |
| FTM 検証開始時 | `abc64633363231deeefda115dca48002ca3c1fac` |
| FTM ローカルの `codex/stocktake-k-validation` | `4e34fa78d7974e2e921608a9ed52e9ea1a7668d2` |

## 判定と引き継ぎ

[PR #293 の指摘、優先度、再現条件と修正案](https://github.com/motoi107/funergy-growth-os/pull/293#issuecomment-7881183496)。下記の事象は #293 単体に対する追加検証で再現した。FTM の防止策だけでは受け口の保証にはならない。

| 優先度 | 受け口で確認した現象 | 修正後の合格条件 |
| --- | --- | --- |
| P1 | 区分変更で元の数値が残る | 旧欄のうち自分が記入したままの値だけを取り下げ、手入力は競合にする |
| P1 | 再 open で未計数の置き場を除外でき、確定済みでも構成を変更できる | 同じ構成の再要求だけを許容し、期間・確定状態を先に照合する |
| P1 | 確認額を省略して確定でき、紐付けも版なしで保存できる | 必須値の存在・型・一致をすべて確認する |
| P1 | 計数担当が status のイベント結果から金額を取得できる | 本人・権限・操作に応じて開示範囲を限定する |
| P1 | 同一品を異なる商品から区分別に送った場合や単位混在が通る | 商品全体で重複を調べ、各行の規格と単位を照合する |
| P2 | 事務Crew の社員表だけのケース、旧月への書込み、合計だけの手入力の消失 | 社員表でも除外、対象月の再検証、合計だけの既存値を保留する |
| P3 | ちょうど 6 時間の境界、確定後の close が仕様と異なる | 境界を仕様に合わせ、確定を終端とするか冪等な close を定義する |

§11 の責任者の範囲、金額を見られる役割、重複の保留、未設定単価の確認を支持する。現状の finalize はセッションを確定済みにし、続けて close を送ると session_finalized を返す。FTM は確定後の「閉じる」を画面操作とし、未確定の中止だけで close を送信する。

## 検証構成

FTM の認証済みリクエストから、従業員の紐付け、サーバーの POST、#293 の `supabase/functions/ftm-stocktake/handler.mjs`、`supabase/migrations/20270107090000_ftm_stocktake.sql` まで実行した。合成ユーザー、インメモリーの SQLite、`tests/ftm-stocktake-world.mjs` の PGlite、ローカル専用の HTTP リクエスト受け渡しを使用。実サービス・実データ・実鍵の使用なし。

- FTM の検証用画面を既存の発注練習画面から分離。通常の Worker では送信経路と画面の入口を無効にした。サーバーが経費連携と同じ設定欄を読み、ブラウザには認証情報を渡さない。
- 一致、複数、業者違いは候補を表示。紐付け、単位換算、置き場は責任者が承認する。発注専用を除外し、連携先だけの品も元単位で計数。追加待ちで未承認のまま開始できない。
- 実測だけを送信。版・イベントと送信内容を保存。プレビュー、入力途中、未計数、競合、再送待ちを完了に含めない。下書きに値が残り得るため最初の反映要求以降は中止後もその月の区分と紐付けを固定した。
- 責任者が金額・前月差・単価未設定を確認。確定前に表示時点の値と最新版を照合。再送があっても完了記録は一度だけ。

## 実行したコマンドと結果

Node 24.22.3、PGlite 0.3.14。すべて合成データ。FTM コードはローカルの検証ブランチに置き、公開リポジトリに複製していない。

| 作業場所 | コマンド | 結果 |
| --- | --- | --- |
| #293 の対象ファイル | `node --test --test-concurrency=1 tests/ftm-stocktake*.test.mjs` | 26/26 成功。saveInventory の既存比較 4 件を含む。index.html は同一 head から対象 39 関数・3 定義を抽出し VM で実行した |
| 独立検証場所 | `node notes/check.mjs` | 11 シナリオを実行し、上の指摘を再現。合格数には含めない。下に実行内容を記載 |
| FTM | `export PLUS_WORKTREE="$PWD/../../plus"` の後、`node --test --test-concurrency=1 scripts/test-stocktake-k.mjs` | 5/5 成功。内訳は次節 |
| FTM | `node node_modules/typescript/bin/tsc --noEmit --pretty false`、`node scripts/generate-review-schema.mjs --check`、`git diff --cached --check` | すべて終了値 0 |
| FTM | `node scripts/run-framework.mjs build` | 終了値 0。チャンク容量・ルート静的判定等の注意あり |
| FTM | `node scripts/stocktake-k-local.mjs --setup` | ブラウザで未設定から全品承認、順次入力、単価未設定の確認、日本語で確定まで実施 |
| FTM | `node scripts/stocktake-k-local.mjs --drop-response` | 日本語の計数で応答消失から再送、英語の責任者画面で確定。再読込後も確定済み。前月値のない条件では差額はダッシュ |

### FTM の通し試験

1. ログインと社員紐付け、権限、練習経路、認証情報の持込み、実接続の拒否。候補表示で自動登録されない。
2. 承認、実測限定、換算、0・0.3・未計数・小数 4 桁、発注専用の除外。冷凍 2 と冷蔵 0.5 は再送後も 2.5。通信断と 503、連打、確定の応答消失と再送、確定履歴 1 件、確定月の拒否。
3. 手修正を上書きせず競合。古い写しの再送、逆順到着、中止と設定変更の保護。
4. 古い設定版を拒否し再読込後に新しい操作で承認。手入力合計、プレビュー後の変更、同じイベント ID で内容が変わった要求を拒否。
5. 再送待ちのまま対象月が切り替わった場合の拒否。重複する商品、単位変更、追加待ちでの開始を防止。

## 残る検証

- 修正された #293 の最新コミットでの再レビュー、回帰試験。既存 CI 全体をこの検証では再実行していない。
- 実 PostgreSQL の複数接続、同時の原価保存、実端末・複数端末間の復帰、端末上のタブ終了後の再送。PGlite の通信は 1 接続。行ロックの有効性は未立証。
- 実運用の配線、実店舗の棚卸し画面との実地照合は未実施。本番の窓口・確定の有効化、FTM の公開・設定変更、鍵変更、店舗トーク・業者メールの送信なし。

<details>
<summary>追加の再現用スクリプト（合成データ専用）</summary>

`plus/` に対象 head の検証用コードと試験依存関係を置き、次を隣の `notes/check.mjs` として実行する。各シナリオは独立した PGlite を起動する。問題の再現を出力する観察用で、終了値 0 は不具合がないという意味を持たない。

```js
// Run from the review workspace against an unmodified PR #293 checkout.
import {world,STORE,PEOPLE} from '../plus/tests/ftm-stocktake-world.mjs';
const lead=PEOPLE[1][0],crew=PEOPLE[2][0],office=PEOPLE[5][0];
const item={code:97812345,name:'Fixture Alpha',vendor:'Fixture Vendor',unit:'u',cat:6000,price:1.25};
const draft='inv_count_'+STORE+'_2026-12',sessionId='sess-fixture-001',key='sku-a',cell=item.code+':f';
const closed='spl_inv_hist_'+STORE+'_2026-12';
const link={itemId:key,kind:'link',ftmUnit:item.unit,ftmName:item.name,ftmVendor:item.vendor,plusCode:item.code,factor:1,expectVersion:0};
const row=(locationId,stockQty,edit={})=>({sourceItemId:key,stockUnit:item.unit,name:item.name,vendor:item.vendor,countKind:'physical',locationId,stockQty,lineRevision:1,...edit});
for(const test of ['review','layout','move','attrs','source','old','approval','office','after','manual','time']){
 const w=await world({items:[item]});
 try{
 const post=(op,args={},actor=lead)=>w.ftm(actor,op,{eventId:w.eid(),...args});
 const count=async entries=>post('apply',{sessionId,catalogVersion:await w.cv(),entries},crew);
 const summary=()=>w.ok(lead,'summary',{sessionId});
 await w.ok(lead,'locations',{buckets:{A:'f',B:'r',C:'f'},expectVersion:0,eventId:w.eid()});
 await w.ok(lead,'mapping',{items:[link],eventId:w.eid()});
 await w.ok(crew,'open',{sessionId,layout:{[key]:['layout','attrs'].includes(test)?['A','B']:['A']}});
 const ev=w.eid();
 const finish=async(omit=false)=>{const s=await summary();const {grandCents,draftRevision,catalogVersion,noPrice}=s;return post('finalize',{sessionId,eventId:ev,catalogVersion,confirm:{...omit?{}:{grandCents},draftRevision,catalogVersion,noPriceAck:noPrice}})};
 const out=(...r)=>console.log(test,...r);
 if(test==='review'){
   await count([row('A',2)]);
   const r=await finish(true);const s=await w.ok(crew,'status',{sessionId,eventIds:[ev]});
   out('absent grandCents',r.status,r.body.finalized,'crew status includes grand',s.events?.[0]?.result?.grand!==undefined,'close',(await post('close',{sessionId})).body.error);
 }else if(test==='layout'){
   await count([row('A',2)]); const a=await summary();
   const o=await w.ftm(crew,'open',{sessionId,layout:{[key]:['A']}});out('ready before',a.ready,'reopen',o.status,'ready after',(await summary()).ready);
 }else if(test==='move'){
   await count([row('A',2)]);await w.ok(lead,'locations',{buckets:{A:'r'},expectVersion:1,eventId:w.eid()});await count([]);
   const s=await summary();out('bucket change qty,ready',s.lines[0]?.qty,s.ready);
 }else if(test==='attrs'){
   const x=await count([row('A',2),row('B',1,{stockUnit:'other'})]);out('other unit B',x.body.items?.[0]?.status,(await summary()).lines[0]?.qty);
 }else if(test==='source'){
   await w.ok(lead,'mapping',{items:[{...link,itemId:'sku-b'}],eventId:w.eid()});
   const x=await count([row('A',2),row('B',1,{sourceItemId:'sku-b'})]);out('two sources split',x.body.items?.map(i=>i.status),(await summary()).ready);
 }else if(test==='old'){
   await w.clock('2027-01-26T10:00:00-10:00');const x=await count([row('A',1)]);out('after change of period',x.status,x.body.month,x.body.written);
 }else if(test==='approval'){
   const {expectVersion,...noVersion}=link;
   const x=await post('mapping',{items:[{...noVersion,factor:2}]});out('missing version',x.status,x.body.items?.[0]?.status);
 }else if(test==='office'){
   const before=await w.ftm(office,'catalog');
   await w.q('delete from manager_auth where emp_id=$1',[office]);
   await w.q('update employees set store=$1 where id=$2',[STORE,office]);
   const x=await w.ftm(office,'catalog');out('account',before.status,'master only in store',x.status,x.body.permissions);
 }else if(test==='after'){
   await w.setKv(closed,[{ym:'2026-12'}]);const x=await w.ftm(crew,'open',{sessionId,layout:{}});out('reopen finalized month',x.status,x.body.session?.layout,'apply',(await count([row('A',2)])).status);
 }else if(test==='manual'){
   await w.setKv(draft,{[item.code]:8,_at:{[item.code]:Date.parse('2026-12-26T20:00Z')}});const x=await count([row('A',2)]);out('unsplit manual total',x.body.items[0].status,(await w.kv(draft))[item.code]);
 }else{
   const x=await count([row('A',2,{countedAt:'2026-12-26T14:00:00Z'})]);out('exactly -6h',x.body.lines[0].status);
 }
 }finally{await w.pg.close()}
}
```

</details>
