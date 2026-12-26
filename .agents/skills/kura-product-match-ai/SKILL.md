---
name: kura-product-match-ai
description: KuraSelect の reports/toAI/kura-product-match-ai/product-match-input-*.jsonl をもとに、update-products が自動更新できなかった商品の楽天候補を照合し、reports/ai-matches/pending/ に置ける JSONL を生成するスキル。商品候補の同一性判定、比較記事向けの商品名整形、capacity / pricePerUnit の整合判断を行う。定期実行 kura-product-sync-daily から呼ばれたときは案を出すだけで適用しない。「照合の案を適用して」「照合の提案どおり進めて」と頼まれた場合は、その案を適用する手順に使う。
---

# kura-product-match-ai

KuraSelect の `pnpm update-products` が生成した商品照合候補レポートを読み、AI適用用 JSONL を作る。

## 定期実行モード（定期実行 kura-product-sync-daily から呼ばれたとき）

以下の節の判定方針・商品名・capacity・出力形式・必須ルールはそのまま使い、次だけを変える。

- 対象は今日の `product-match-input-<実行日>.jsonl` だけ
- 使うコマンドは下の「コマンド」のとおりに打つ（許可リストの形に合わせてある。無人の回なので、別の形にすると確認待ちで止まりうる）
- 最初に入力を `reports/auto/product-match/input-<実行日>.jsonl` に写す（元の入力は書き換えない）。再検索で見つけた候補は `add-<実行日>.json` に `[{"articleFile":"…","name":"<current.name>","candidates":[{…}]}]` の形で書き、コマンド②で写しの `candidates` に足す。候補のキーは入力と同じ（`itemName`・`itemUrl`・`directItemUrl`・`affiliateUrl`・`price`・`rating`・`reviewCount`・`imageUrl`）
- 出力は `reports/auto/product-match/match-<実行日>.jsonl`。`reports/ai-matches/` の下には何も書かない
- 検証（コマンド③）が通ったら、元の入力を `done/` へ移す（コマンド④）
- 再検索は `find-replacement.mjs` を1件ずつ順に回し、1商品3回まで。429 が出たら再検索をやめ、残りは理由に「再検索未実施」と書いて、下の4分類をそのまま当てる（様子見に入った行も、要約に「再検索未実施」と付ける）
- 元の出品が生きているかは、写しの `candidates` に同じショップコード＋商品コードがあるかで見る。無ければ、差し替え先を探す前に必ずコマンド⑤の `--same-shop` を1回回し、「元の出品: … → あり」と出るかで決める（店を指定しない再検索だけでは、残っている出品を取りこぼす。2026-12-26 の試しで22件中4件）。この1回も「1商品3回まで」に数える。見つからないことを「売り切れ」と断定しない
- `itemUrl`・`affiliateUrl` はアフィリエイト形式（`https://hb.afl.rakuten.co.jp/…`）で返る。ショップコードと商品コードは、`find-replacement.mjs` なら `direct` の行、写しの候補なら `directItemUrl` で見比べる。`add-<実行日>.json` の `directItemUrl` には `direct` の値を書く
- 再検索のキーワードに半角1文字の語（「S」「M」など）を入れない（API が 400 を返す）
- 商品ページ・ブラウザは開かない。ページを見ないと決められない点は「未確認」と書く
- 記事・`data/` を書き換えない。適用・コミット・push をしない。ユーザーに質問しない（決められないものは判断が必要なものに入れる）
- 出力の JSONL と `add-<実行日>.json` は Write ツールで書く。入力の写しは大きいので Write で書き直さない
- 出力の各行に `failureStreak`（連続回数）を足す。前日の `match-<前日>.jsonl` に同じ商品（`articleFile` と `current.name` が同じ。rank は並び替えで変わるので使わない）があれば、その値に1を足す。無ければ1
- 結果は下の4分類で、呼び出し元の要約に書く。判断が必要なものには、おすすめを1つ・差し替え先・単価順の位置・直しが要る本文の見出しを添える
- `declined.jsonl` にある商品（`articleFile` と `name` が同じ）は、出力の行を `review` / `manual`・理由「見送り済み」で書き（行を省くと検証が行数の不一致で落ちる）、要約では件数だけを書く。`current.rakutenUrl` がアフィリエイト URL でない商品は見送りの対象にせず、4分類を当てる

4分類の決め方（上から順に当てる）:

1. `failure.stage` が `item-get-failed`・`failureStreak` が1・元の出品が見つかった・`current.rakutenUrl` が `https://hb.afl.rakuten.co.jp/` で始まる → 対応不要（出力の行は `review` / `manual`。理由に「元の出品あり・差し替え不要」と書く）
2. `failure.stage` が `item-get-failed`・`failureStreak` が1・rank が1でない・`current.rakutenUrl` が上と同じ形で始まる → 様子見（出力の行は照合の判定のまま書く）
3. `replace` → 差し替え案
4. それ以外 → 人間の判断が必要

コマンド:

① 入力を写す

```bash
node -e "const fs=require('fs'),d=process.argv[1],p='reports/auto/product-match/';fs.mkdirSync(p,{recursive:true});fs.copyFileSync('reports/toAI/kura-product-match-ai/product-match-input-'+d+'.jsonl',p+'input-'+d+'.jsonl')" <実行日>
```

② 再検索の候補を足す（`add-<実行日>.json` を書いたときだけ・1回だけ）

```bash
node -e "const fs=require('fs'),d=process.argv[1],p='reports/auto/product-match/',f=p+'input-'+d+'.jsonl',L=fs.readFileSync(f,'utf8').split('\n').filter(Boolean).map(x=>JSON.parse(x));for(const a of JSON.parse(fs.readFileSync(p+'add-'+d+'.json','utf8'))){const x=L.find(x=>x.articleFile===a.articleFile&&x.current.name===a.name);if(!x)throw new Error('該当なし '+a.name);x.candidates.push(...a.candidates)}fs.writeFileSync(f,L.map(x=>JSON.stringify(x)).join('\n')+'\n')" <実行日>
```

③ 検証

```bash
node .claude/skills/kura-product-match-ai/scripts/validate-output.mjs reports/auto/product-match/input-<実行日>.jsonl reports/auto/product-match/match-<実行日>.jsonl
```

④ 元の入力を done/ へ移す

```bash
node -e "const fs=require('fs'),d=process.argv[1],q='reports/toAI/kura-product-match-ai/',n='product-match-input-'+d+'.jsonl';if(fs.existsSync(q+'done/'+n))throw new Error('done に同名あり');fs.renameSync(q+n,q+'done/'+n)" <実行日>
```

⑤ 再検索（1つ目は元の出品の確認で、キーワードはブランド名と種類だけの短い語にする。2つ目は差し替え先を探すとき）

```bash
node --experimental-strip-types scripts/find-replacement.mjs --slug=<slug> --rank=<N> --keyword="<短い商品名>" --hits=30 --allow-variant --same-shop
```

```bash
node --experimental-strip-types scripts/find-replacement.mjs --slug=<slug> --rank=<N> --keyword="<短い商品名>" --hits=30 --allow-variant
```

## 案を適用するとき（人間が承認した後・チャットで）

1. `git status --porcelain --untracked-files=no` が空で、`reports/ai-matches/pending/` が空であることを確かめる。空でなければ止まって伝える。`git log origin/main..HEAD` に定期実行のコミットが残っていれば、承認を取って先に push する（適用のコミットと同じ push に混ぜない）
2. 使うのは一番新しい日付の `reports/auto/product-match/match-*.jsonl` だけ。今日のものでなければ、古い案であることを伝えてから進める
3. 承認された行だけを取り出す。判断が必要だった商品は、承認された内容で `replace` か `review` / `delete` の行に書き直す。維持・見送り・対応不要の行は入れない。見送りと言われた商品は `declined.jsonl` に1行足す
4. 取り出した行と、写しの同じ商品の行を同じ順に並べた2つのファイルを作り、`validate-output.mjs` に通す。`rank/current.name mismatch` の行は、記事の今の rank に直してからもう一度通す
5. 凍結を確かめ直す（「着手前: 凍結の確認」の節）
6. 通ったファイルを `reports/ai-matches/pending/product-match-output-<実行日>.jsonl` に置き、対象の記事だけに絞って回す: `MSYS_NO_PATHCONV=1 pnpm update-products -- --file="/^(?:a-comparison|b-comparison)(?:[.]md)?$/"`。`failed 0` で、`pending/` が空になったことを確かめる（残っていると翌朝の自動同期が止まる）
7. 対象外の記事の価格履歴の追記を戻す。差し替えで合わなくなった商品説明・本文は、承認された範囲で直し、本文か FAQ を直したら `pnpm content:stamp`
8. `pnpm test` と `pnpm build`。コミットの件名は「商品の照合結果を適用（YYYY-MM-DD・差し替えN件）」。「商品データ更新 …」の件名は使わない。push は人間の承認を取り、その日のうちに行う（残すと翌朝の自動同期が止まる）
9. 適用の同期で `product-match-input-<今日>.jsonl` が新しくできていたら、件数と商品を伝え、`done/product-match-input-<今日>-apply.jsonl` に名前を変えて移す（失敗が続く商品は翌朝の回でまた照合される）

## 対象入力

主に以下のファイルを対象にする。

```text
reports/toAI/kura-product-match-ai/product-match-input-*.jsonl
```

ユーザーが入力 JSONL を指定していない場合は、`reports/toAI/kura-product-match-ai/` 直下の `product-match-input-*.jsonl` を対象にする。`done/` 配下は処理済みとして対象外。複数ある場合はファイル名の日付が古いものから順に処理する。

入力 JSONL は各行が独立した商品照合タスク。md 全文は読まない。必要最小限として、各行の `current` / `failure` / `searchKeywords` / `candidates` だけで判断する。

最初に入力件数を確認し、作業後の出力行数と必ず一致させる。

## 出力先

AI判定結果は以下に置く（定期実行モードでは置かない）。

```text
reports/ai-matches/pending/product-match-output-YYYY-MM-DD.jsonl
```

次回 `pnpm update-products` 実行時に自動適用される。

検証まで完了した入力 JSONL は以下へ移動する。

```text
reports/toAI/kura-product-match-ai/done/product-match-input-YYYY-MM-DD.jsonl
```

## RAG参照

MCPが利用可能な場合は以下を優先する。MCPが利用できない場合は、その旨をユーザーへ簡潔に報告してから下記フォールバックを使う。

**MCPを使う場合**

- 商品情報＋照合履歴: `mcp__kura-content__get_product_context(articleFile, rank)` を商品ごとに呼ぶ
- match-decisions 一括確認: `mcp__kura-content__search_rag(query:"{articleFile}", type:"match-decision")`
- category-rules 確認: `mcp__kura-content__search_rag(query:"{対象カテゴリslug}", type:"category-rule")`

※ `search_rag` は部分一致検索。返却された record の `category` / `articleFile` を確認し、無関係な行が混ざっていないかチェックすること。

**MCPが利用不可の場合（フォールバック）**

`data/rag/match-decisions.jsonl` が存在する場合、同一商品（同一 `articleFile` + `rank`、または `currentName` 近似）の過去判定を参照し、action / confidence の傾向を確認する。

`data/rag/category-rules.jsonl` が存在する場合、カテゴリの典型単位・頻出ブランドを参照し、除外語・容量単位の整合判断に使う。

RAGファイルが存在しない場合は従来フローで続行する。

## 判定方針

### 着手前: 凍結の確認

`data/measurement-holds.json` の `holds[]` に対象 `articleFile` の slug があり `releaseDate > 今日` の場合、リンク切れ差し替え（CLAUDE.md §5.0.3 区分B）は凍結中でも実施してよいが、**コホートの対照群（`arm: "control"`）は区分B も含めて触らない**ので `review` にして理由に解除日を書く。内容量・順位設計が変わる差し替え（区分D）は凍結中は `review` に倒す。`prohibitions[]` の `scope: "products"` がある記事（vs 記事）は差し替え先も同ブランドの同一商品に限る。

### manual / review に倒す前に再検索する（必須）

`item-get-failed` で candidates に同一商品が無いとき、**すぐ人間判断に回さない**。候補が出ないのは同一商品が無いからではなく、`update-products` が作った `searchKeywords` が悪いだけのことが多い（2026-09-05 に manual 扱いの6件中5件が再検索で解決した）。

```bash
node --experimental-strip-types scripts/find-replacement.mjs --slug=<slug> --rank=<N> --keyword="<数量・容量を落とした短い商品名>" --hits=30
```

再検索でも無いときに初めて `review` にする。本当に人間判断なのは ①内容量が変わって記事の主張が変わる ②`prohibitions` の `scope:"products"` がある記事 ③単価が跳ねて順位設計が崩れる、の3類型だけ。`review` にするときは記事の単価一覧と「単価順で何位になるか」を添える。

候補は生成時点のスナップショットにすぎず、在庫連動の強いショップでは入れた直後に再び出品終了になることがある。これを異常と決めつけない。

### 同一性の判定

`current` 商品と `candidates` の中から、同一または実質的に同じ商品を選ぶ。

**判定の最初のステップ: candidates に既存 URL が含まれるか確認する**

`current.rakutenUrl` のショップコード＋商品コード部分と、各 candidate の `directItemUrl` を照合する。一致するものがあれば failure stage によらず高確信で `replace` にできる。

- `failure.stage` が `item-name-mismatch` の場合: 商品は楽天に存在し名前が変わっただけなので、candidates に**必ず**同一 URL の商品が含まれる。見つからない場合は実装バグの疑いがあるため `review` にしてユーザーへ報告する。
- `failure.stage` が `item-get-failed` の場合: 検索経由で同一 URL が candidates に含まれることがある。含まれない場合のみブランド・種別・容量で照合する。

候補が弱い場合は、すぐ `review` にせず、`current.name` から検索用キーワードを段階的に作る。数量・容量つきの商品名は楽天検索で外れやすいため、以下の順に短くする。

1. 元の商品名から数量・容量を除く
   - 例: `ジップロック ストックバッグ L 大容量 32枚入×3箱` → `ジップロック ストックバッグ L 大容量`
   - 例: `ジップロック フリーザーバッグ M 90枚入` → `ジップロック フリーザーバッグ M`
2. それでも候補が弱い場合は、サイズ・容量訴求語も除く
   - 例: `ジップロック ストックバッグ L 大容量` → `ジップロック ストックバッグ`
   - 例: `ジップロック フリーザーバッグ M` → `ジップロック フリーザーバッグ`
3. `searchKeywords` に上記の短縮語がない、または候補がカテゴリ一般語だけで同一ブランド候補がない場合は、候補レポートの再生成を検討する。`scripts/update-products.mjs` 側の `buildProductMatchSearchKeywords` が数量除去・サイズ除去の検索語を出す前提で、再生成後の `candidates` から選ぶ。

AI判定結果に使えるURLは、最終的に JSONL の `candidates` に存在する候補だけ。検索語を推測しても、候補にない URL を作らない。

**記事内の他商品と同じ楽天商品を選ばない。** 入力 JSONL には同じ記事の他商品の URL が入っていないので、`replace` を書く前に対象記事の frontmatter `products[]` を読み、選んだ candidate の `directItemUrl`（ショップコード＋商品コード）が**自分以外の rank の `rakutenUrl`** と一致しないか確認する。一致したら、その candidate は使わず次点を探す。次点が無ければ `review`（重複先の既存商品と同じ商品なら `decision: "delete"`、判断が要るなら `manual`）にする。「取扱ショップのみ変更」の replace は、変更先のショップが記事内の別 rank で既に使われていないかを特に確認する。適用時も `update-products` が重複を検知して failed に回すが、AI 側で出さないのが前提（2026-09-05 baby-wipes・2026-10-01 bath-mat はこの確認漏れで同一 URL が2件になった）。

優先する一致条件:

- ブランド一致
- 商品種別一致
- サイズ一致。ただしサイズを外した検索で見つかった同一シリーズは、商品名・容量からサイズを再確認する
- 用途一致
- 容量または総枚数が current と近い
- affiliateUrl / itemUrl / imageUrl が有効

採用してよい例:

- `32枚×3箱` と `96枚`
- `30枚×3個` と `90枚`
- 同一シリーズの容量違いで、記事の比較意図と矛盾しないもの

採用しない例:

- サイズ違い
- 用途違い
- シリーズ違い
- 素材違い
- 別カテゴリ商品
- ふるさと納税
- 訳あり詰め合わせ
- ショップ独自セットで中身が不明
- current の特徴文と矛盾する商品
- 確信できない候補

**全候補がカテゴリ外になる場合**

candidates が全て対象商品と無関係なカテゴリで埋まっている場合（例: ハンドソープ検索でソープディスペンサー機器のみ、歯間ブラシ検索で歯磨き粉のみ）、`searchKeywords` の生成元である `current.category` フィールドが誤っている可能性がある。`candidates[*].sourceKeyword` と `current.category` を確認し、商品ジャンルと一致しているかを見る。

この場合は `review` にしたうえで、`reason` に「searchKeywords カテゴリズレの疑い: `current.category = "xxx"` が商品内容と不一致」と記載する。作業後にユーザーへ報告する。

確信できない場合は無理に選ばず `review` にする。

同じ `articleFile` + `rank` + `current.name` が複数行に出る場合は注意する。先の行で `replace` すると、後続の同一 rank は dry-run 時に `rank/current.name mismatch` になることがある。重複が見つかったら、原則として最も確信できる1行だけ `replace` にし、残りは `review` にする。

## 商品名ルール

`newName` は楽天の商品名をそのまま使わず、比較記事向けに短く整える。

- 60文字以内
- ブランド + 商品種別 + サイズ + 容量がわかる名前
- 送料無料、最安、ランキング、ショップ名、広告文、記号過多は除く
- 読者が比較表で理解しやすい名前にする

例:

```text
ジップロック ストックバッグ L 32枚×3箱
ジップロック フリーザーバッグ M 90枚
```

## capacity ルール

`newCapacity` は比較単位がわかる短い表記にする。

例:

```text
32枚×3箱（96枚）
90枚
60枚×3箱（180枚）
```

`newPricePerUnit` は `newPrice` と `newCapacity` から明確に計算できる場合のみ出す。

枚数商品の形式:

```text
約12.3円/枚
```

計算できない、容量解釈に不安がある、または単位が不明な場合は `null` にする。

## 出力形式

説明文、Markdown、コードブロックは禁止。JSONL のみ返す。

入力1行につき出力1行。入力行数と出力行数を一致させる。

Windows PowerShell で日本語入り JSONL を生成する場合は文字化けに注意する。`@' ... '@ | node` のようにパイプで JavaScript を渡すと、環境によって `newName` / `reason` の日本語が `????` になることがある。生成後に UTF-8 と JSON parse を必ず確認し、`?` 連続が混ざっていないことを見る。必要なら事前に以下を設定してから生成する。

```powershell
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
```

### replace の形式

```json
{"articleFile":"src/content/articles/storage-bag-comparison.md","rank":1,"current":{"name":"ジップロック ストックバッグ L 大容量 32枚入×3箱"},"action":"replace","selectedItemUrl":"https://item.rakuten.co.jp/...","selectedAffiliateUrl":"https://hb.afl.rakuten.co.jp/...","selectedImageUrl":"https://thumbnail.image.rakuten.co.jp/...","newName":"ジップロック ストックバッグ L 32枚×3箱","newCapacity":"32枚×3箱（96枚）","newPrice":1234,"newPricePerUnit":"約12.9円/枚","newRating":4.5,"newReviewCount":100,"confidence":"high","reason":"ブランド・商品種別・サイズ・総枚数が一致"}
```

### review の形式（人間確認のみ）

候補が弱く人間に確認させたい場合。`decision` は `manual` または省略。

ただし、入力の `current.rakutenUrl` が楽天アフィリエイトURL（`https://hb.afl.rakuten.co.jp/...`）ではない場合、`review/manual` で残してはいけない。同一商品の `affiliateUrl` を candidates から取得できるなら `replace`、取得できないなら `review/delete` にする。

```json
{"articleFile":"src/content/articles/storage-bag-comparison.md","rank":1,"current":{"name":"ジップロック ストックバッグ L 大容量 32枚入×3箱"},"action":"review","decision":"manual","selectedItemUrl":null,"selectedAffiliateUrl":null,"selectedImageUrl":null,"newName":null,"newCapacity":null,"newPrice":null,"newPricePerUnit":null,"newRating":null,"newReviewCount":null,"confidence":"low","reason":"候補がサイズ違いまたは商品種別違いのため確定不可"}
```

### review の形式（削除対象）

既存URLの商品が取得不能で同一商品候補も見つからない場合、または現在の `rakutenUrl` がアフィリエイトURLではなく同一商品の `affiliateUrl` を candidates から取得できない場合。`decision: "delete"` を明示する。

```json
{"articleFile":"src/content/articles/storage-bag-comparison.md","rank":1,"current":{"name":"ジップロック ストックバッグ L 大容量 32枚入×3箱"},"action":"review","decision":"delete","selectedItemUrl":null,"selectedAffiliateUrl":null,"selectedImageUrl":null,"newName":null,"newCapacity":null,"newPrice":null,"newPricePerUnit":null,"newRating":null,"newReviewCount":null,"confidence":"low","reason":"既存URLの商品が取得不能で、同一商品候補も見つからないため削除対象"}
```

`decision: "delete"` の場合の制約:

- `selectedItemUrl` / `selectedAffiliateUrl` / `selectedImageUrl` は必ず `null`
- `rank` と `current.name` は必須（削除対象の特定に使用）
- `update-products` 実行時に記事 MD から自動削除される

## 必須ルール

- `candidates` にない URL を作らない
- 既存候補がカテゴリ一般語だけで同一ブランド候補を含まない場合は、短縮検索語で候補を取り直す前提にする。取り直せない場合は `review`
- `selectedAffiliateUrl` は candidates の `affiliateUrl` を使う
- `selectedItemUrl` は candidates の `itemUrl` を使う
- `selectedImageUrl` は candidates の `imageUrl` を使う
- `articleFile`、`rank`、`current.name` は入力から引き継ぐ
- `replace` 適用時は `rank + current.name` の二重照合が行われるため、`current.name` を省略しない
- 適用は `products[]` と件数表記だけを変えるので、台帳 `data/content-dates.json`（sitemap の lastmod）は動かない。本文・FAQ も手で直したときだけ `pnpm content:stamp` を実行し、台帳を同じコミットに入れる
- 同一 `articleFile` + `rank` が入力内に重複する場合は、後続行が mismatch にならないよう片方を `review` にする
- `action` は `replace` または `review` のみ
- `review` の `decision` は `manual` / `delete` のみ（省略時は `manual` 扱い）
- `decision: "delete"` は既存URLの商品が完全に取得不能かつ同一商品候補がない場合のみ使う
- 入力の `current.rakutenUrl` が `https://hb.afl.rakuten.co.jp/...` ではない場合は、直接URLを残さない。出力は同一商品の `affiliateUrl` を使った `replace`、または `review/delete` のどちらかにする
- `confidence` は `high` / `medium` / `low`
- `replace` は確信がある場合のみ
- 判断根拠は `reason` に短く書く

## 出力後チェック

出力後は最低限以下を確認する。

- 入力行数と出力行数が一致する
- 全行が JSON として parse できる
- `action` が `replace` / `review` のみ
- `replace` 件数と `review` 件数（`manual` / `delete` 内訳）を把握する
- `newName` / `newCapacity` / `newPricePerUnit` / `reason` に `????` などの文字化けがない
- `selectedItemUrl` / `selectedAffiliateUrl` / `selectedImageUrl` は選択した candidate 由来
- 入力の `current.rakutenUrl` がアフィリエイトURLではない行が `review/manual` になっていない
- `replace` 行は、現在の記事 frontmatter にある同じ `rank` の `name` と `current.name` が一致する
- `replace` 行の `selectedItemUrl` / `selectedAffiliateUrl` / `selectedImageUrl` は、同じ入力行の `candidates` に存在する
- `replace` 行の `selectedItemUrl` が、同じ記事の自分以外の rank の `rakutenUrl` と同じ楽天商品になっていない

例:

```bash
node .agents/skills/kura-product-match-ai/scripts/validate-output.mjs reports/toAI/kura-product-match-ai/product-match-input-YYYY-MM-DD.jsonl reports/ai-matches/pending/product-match-output-YYYY-MM-DD.jsonl
```

## 適用確認

出力 JSONL を `reports/ai-matches/pending/` に置いた後は、上記のローカル検証を必須とする。検証が通ったら、入力 JSONL を `reports/toAI/kura-product-match-ai/done/` に移動する。`pnpm update-products:dry` は AI match 適用後に全記事の楽天 API dry-run まで進み、通常の作業ではタイムアウトしやすいため必須にしない。

ユーザーが明示的に希望した場合、またはローカル検証だけでは不安が残る場合のみ dry-run を実行する。

```bash
pnpm update-products:dry
```

dry-run を実行した場合は、AI match 部分で以下を確認する。全記事の楽天 API dry-run の完走は求めない。

- `AI match summary` が `failed 0` になっている
- `rank/current.name mismatch` が出ていない
- `would move to processed` が出ている
- `review skipped` は想定内だが、`replace applied` の対象記事が意図と合っている

問題なければ本実行する。

```bash
pnpm update-products
```
