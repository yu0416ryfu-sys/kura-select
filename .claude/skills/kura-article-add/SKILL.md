---
name: kura-article-add
description: |
  KuraSelectの既存比較記事（{slug}-comparison.md）に商品エントリを追加・ランキングを拡張するスキル。
  既存記事へのランク追加・件数増加・楽天URLを渡して商品を追記したい場合に使う。
  新規記事をゼロから作る場合は kura-article-create を使う。
---

# KuraSelect 商品追加スキル

既存の `src/content/articles/{slug}-comparison.md` に商品エントリを追加する。

商品ページ・レビューの収集と事実の照合は `../kura-article-create/references/article-research.md`（共通手順）に従い、サブエージェントに任せる。本体は商品説明の執筆と判断だけを行う。

---

## 入力形式

ユーザーから以下を受け取る:
- **対象ファイル**: `src/content/articles/{slug}-comparison.md` のパス
- **追加商品URL**: ランク番号と `item.rakuten.co.jp` URLのペア（1件以上）
- または **追加候補レポート/JSONL**: `reports/toAI/kura-article-add/addition-urls-<日付>-<対象>.md`、`reports/toAI/kura-article-add/addition-candidates-<日付>-<対象>.md`（`<対象>` は記事名。全記事なら `all`）、またはそれを加工したJSONLの商品候補

---

## Step 0: 凍結・禁止の確認（最初に必ず行う）

商品の追加・削除・差し替え・順位設計の変更は CLAUDE.md §5.0.3 の**区分D＝凍結対象**。着手前に次を確認する。

1. `data/measurement-holds.json` の `holds[]`（`slug` / `slugs`）に対象記事があり `releaseDate > 今日` なら**編集しない**。解除日を添えてユーザーに確認する（対照群を含むコホート記事も同じ）。施策の中身はメモリ `project_measurement_holds` を見る
2. `prohibitions[]` の `scope: "products"` に対象記事がある（frosch-vs-yashinomi / joy-vs-cucute / mukokukan-vs-shoshuriki / kireikirei-vs-biore などブランド一騎打ちの vs 記事）なら**商品を追加しない**。`pnpm check-additions` が「商品不足」と出しても無視する
3. **順位が停滞している記事（GSC で 12〜20位帯）に商品是正を施策として打たない**（2026-08-27 ユーザー判断・案A）。laundry-bleach / sanitary-napkin / fabric-softener は正しい商品是正でも表示・クリックが減った。商品に触ってよいのは、未離陸記事（表示<30 かつクリック0）・リンク切れ差し替え（区分B）・誤表示の修正（区分C）
   - **停滞帯（12〜20位）以外の記事には、同じカテゴリの商品の追加を通常作業として行ってよい（件数表記を同期する）。** ただし流入を上げる施策としては打たず、読者向けの保守として行う（測定・凍結はしない）。根拠は商品追加の複数記事検証（6本・共通窓 10-31〜11-27）が判定不能で、合算シェア -2.5%・下がった2本・安全装置の作動0本＝明確な害が見えなかったこと（`docs/IMPLEMENTATION_PLAN_PRODUCT_ADDITION_TEST_2026-10-28.md` §6 の2行目・§18。2026-11-30 ユーザー判断で暫定値のまま採用）。コアアップデートと窓が重なった暫定値なので、影響期間の外で取り直して「失敗」に動いたらこの行を外す
4. 凍結していない記事への商品追加は、それ単独で主指標と成否基準を事前に決めない限り**新しい凍結を起こさず、台帳にも記帳しない**（2026-10-12 決定・CLAUDE.md §5.0.2 / §5.0.3 区分D）。区分C の是正など別の変更と同時に行ったときは、メモリ `project_measurement_holds` の「サイト横断の変更ログ」に起点日つきで注記するだけにする。商品を手動削除したら `data/deleted-products-history.jsonl` にも追記する

## Step 1: 既存ファイルの確認

既存ファイルの確認は役割を分けて行う:

- 商品配列（rank・name・capacity等）: MCPが利用可能な場合は `mcp__kura-content__get_article_products` を使う（本文を読まずに商品配列のみ返す）
- 記事メタの取得は項目によって使い分ける:
  - title・updatedAt・商品件数: `mcp__kura-content__list_articles` で取得可（description は返らない）
  - description: 対象ファイルを Read して確認する

MCP不可の場合は対象ファイルを Read して両方を確認する。

以下を把握する:

| 確認項目 | 目的 |
|---------|------|
| `products[]` の現在の件数・最後の `rank` 番号 | 追加する rank の起点を決める |
| 既存商品の `features` / `pros` / `cons` / `recommendedFor` | 追加する商品の説明を既存商品と書き分ける（Step 5） |
| 本文の見出し・図解（`^#{2,3} ` と `<figure>` を grep）と、商品の種類・銘柄を挙げている箇所 | 追加する商品が本文の読み分け・図・場面別の説明と矛盾しないか確かめる（Step 6） |
| `title` の文字列 | 「N選」「おすすめN選」等の件数表記があれば更新対象 |
| `description` の文字列 | 件数に言及していれば更新対象 |
| `updatedAt` | 今日の日付に更新する |
| `CATEGORY_SEARCH_RULES` の存在確認 | `check-additions` 精度の保証 |

### CATEGORY_SEARCH_RULES 確認

記事の `category` slug が `scripts/update-products.mjs` の `CATEGORY_SEARCH_RULES` に存在するか確認する。

```bash
rg "'{category-slug}'" scripts/update-products.mjs
```

エントリが**存在しない**場合は、商品追加作業は続行しつつ、完了報告に以下の警告を含める:

```
⚠️ {category} のルールが CATEGORY_SEARCH_RULES に未定義です。
   このままでは pnpm check-additions の精度が低下し、カテゴリ外商品が候補に混入する可能性があります。
   kura-article-create または kura-check-additions-debug でルールを追加してください。
```

---

## RAG参照

商品情報の収集（Step 2）の前に以下を確認する。

**MCPが利用可能な場合**

match-decisions + 商品情報の同時取得:

```text
mcp__kura-content__get_product_context(articleFile, rank または name) を商品ごとに呼ぶ
```

rank が不明な場合は name で指定可。商品情報の収集・カテゴリ適合チェックは省略しない。

capacity-patterns の取得:

```text
mcp__kura-content__search_rag(query:"{対象カテゴリslug}", type:"product") で articleFile を確認
mcp__kura-content__search_rag(query:"{確認したarticleFile}", type:"capacity-pattern")
```

`search_rag` はJSONL全文の部分一致検索で、`type` はファイル絞り込みのみ。返却された行の `category` / `articleFile` を必ず確認し、無関係な行が混ざっていないかチェックする。

**MCPが利用不可の場合（フォールバック）**

MCPが利用できない旨をユーザーへ簡潔に報告してから、既存の rg コマンドを使用する。

フォールバック手順:

**`data/rag/match-decisions.jsonl` が存在する場合**
対象記事の過去照合判定を参照し、商品ごとの URL 変更履歴・照合の難易度傾向を把握する。
商品情報の収集・カテゴリ適合チェックは省略しない。

```bash
rg '"articleFile":"src/content/articles/{slug}-comparison.md"' data/rag/match-decisions.jsonl
```

存在しない場合はスキップする。

**`data/rag/capacity-patterns.jsonl` が存在する場合**
対象カテゴリの既存 capacity 表記パターンを確認し、Step 4 の正規化で一貫した形式を使う。
`capacity-patterns.jsonl` に `category` フィールドはないため、`products.jsonl` で `articleFile` を確認してから絞り込む。対象記事の `articleFile` を優先し、複数の `articleFile` がある場合は重複除去して複数確認する。

```bash
rg '"category":"{対象カテゴリslug}"' data/rag/products.jsonl
rg '"articleFile":"{確認したarticleFile}"' data/rag/capacity-patterns.jsonl
```

表示された行の `articleFile` を確認し、対象記事または同カテゴリの記事の capacity パターン確認に使う。

`data/rag/products.jsonl` または `data/rag/capacity-patterns.jsonl` が存在しない場合、または対象カテゴリの行が見つからない場合は、この手順をスキップして Step 2 へ進む。

---

## Step 2: 商品情報を集める（サブエージェント）

共通手順 §1〜§2 に従い、追加商品のページとレビューをサブエージェント（sonnet）に集めさせる（依頼文は同 §6 の収集の雛形）。**楽天を WebFetch で読まない**（文字化けで誤読する）。結果はスクラッチパッドの `research-<slug>.md` に置かせ、各商品について次を確定する:

| 取得項目 | フィールド |
|---------|-----------|
| 正式商品名（楽天ページ上の表記） | `name` |
| ブランド名 | `brand` |
| 容量・枚数・個数（セット構成含む） | `capacity` |
| 商品区分・成分・使用方法・使えない条件 | `features` / `cons` の根拠 |
| レビューの星1〜3と星5の傾向 | `pros` / `cons` / `recommendedFor` の根拠 |

> `name` と `capacity` はスクリプトで上書きされない。推測せず、収集ファイルの原文で確定すること。

---

## Step 3: カテゴリ適合チェック

追加候補が対象記事カテゴリの商品本体か確認する。

- 明らかにカテゴリ外の商品は追加しない
- 関連アクセサリ・収納用品・詰め替え容器・本体ではない周辺用品はカテゴリ外として扱う
- 近接カテゴリの商品（例: 洗顔料、ハンドソープ、シャンプー等）は、対象記事の主用途と違えばカテゴリ外として扱う
- 判断が微妙な場合、またはユーザーが明示した候補を除外する場合は、編集前にユーザーへ確認する

確認文の例:

```text
候補Xはボディソープ本体ではなく詰め替えボトルのため、カテゴリ外に見えます。追加しますか？除外しますか？
```

ユーザーが除外を選んだ商品は追加せず、残りの商品だけで `rank` を連番にする。

### check-additions 由来候補でカテゴリ外を検知した場合

入力元が `pnpm check-additions` の出力、`reports/toAI/kura-article-add/addition-urls-*.md`、`reports/toAI/kura-article-add/addition-candidates-*.md`、またはそれを加工したJSONLの場合、カテゴリ外商品は単に除外して終わらせない。

以下を控える:

- 対象記事ファイル
- 期待カテゴリ（記事frontmatterの `category`）
- カテゴリ外と判断した商品名
- URL
- カテゴリ外と判断した理由
- レポート上の診断行（確認できる場合）

そのうえで、記事への追加作業はカテゴリ適合商品のみに限定して進める。カテゴリ外候補が `check-additions` の候補生成精度に起因すると見える場合は、`kura-check-additions-debug` を使って `check-additions` の精度改善へ進む。

以下の場合は `kura-check-additions-debug` を使わず、通常のカテゴリ適合チェックとして扱う:

- ユーザーが手入力した楽天URL
- ユーザーが明示的に「この商品を追加」と指定したURL
- カテゴリ境界が曖昧で、記事側に入れるべきか判断が割れる商品
- 入力元が `check-additions` 由来か判断できない候補

### 価格帯の出品（選択式）は避ける

同じページで個数・容量・セット数を選べて、選択肢ごとに値段が違う出品は、比較表で価格が「最安〜最高」の幅になり、単価が出ない（`src/lib/price.ts` の `isVariantPricedProduct`）。

- 同じ商品に選択肢の無い出品（1種類だけの出品）があれば、そちらを選ぶ。別のショップでもよい
- 価格帯の出品は、同じ商品が選択式でしか売られていないときだけ使う。使うときは完了報告に「価格帯で単価が出ない」と書く
- 見分け方: 商品ページの選択肢で値段が変わるか。色やにおいを選ぶだけで値段が同じなら価格帯にはならないので、使ってよい
- 代わりの出品は `node --experimental-strip-types scripts/find-replacement.mjs --slug=<slug（-comparison を除く）> --rank=<順位> --keyword="<商品名>"` でも探せる（価格帯・選択式は既定で候補から外れる）

---

## Step 4: `name` フィールドの正規化

`update-products.mjs` は `name` をそのまま楽天API検索キーワードとして使う。以下のルールを厳守:

- **メーカー名プレフィックスを除く** → 「花王 マジックリン」→「マジックリン」
- **`&` と `・`（中点）を含めない**
- **容量除去後に英字1文字（L/M/S）が末尾に残らないようにする**
- 全角スペースや記号が含まれている場合は半角に正規化する

---

## Step 5: `products[]` に新エントリを追加

以下テンプレートで既存 `products[]` の末尾に追加する。

**フィールド制約**:

| フィールド | 制約 |
|-----------|------|
| `rank` | 既存の最後の rank + 1 から連番 |
| `price` | `0`（update-products で更新） |
| `pricePerUnit` | `"0円/単位"` — **単位はカテゴリに合わせる**（例: 個、枚、ml、g、回） |
| `rating` | `0`（update-products で更新） |
| `reviewCount` | `0`（update-products で更新） |
| `rakutenUrl` | 入力の `item.rakuten.co.jp` URL をそのまま使用 |
| `imageUrl` | `""` （update-products で更新） |
| `features` | 3件 |
| `pros` | 3件 |
| `cons` | 2件 |

**YAMLテンプレート**（インデントは既存エントリに合わせる）:

```yaml
  - rank: N
    name: ""
    brand: ""
    price: 0
    capacity: ""
    pricePerUnit: "0円/単位"
    rating: 0
    reviewCount: 0
    features:
      - ""
      - ""
      - ""
    pros:
      - ""
      - ""
      - ""
    cons:
      - ""
      - ""
    recommendedFor: ""
    rakutenUrl: "https://item.rakuten.co.jp/..."
    imageUrl: ""
```

### `features` / `pros` / `cons` 作成ルール

- 書く事実は収集ファイルにあるものだけにする。商品ページで確かめられない仕様は書かない
- **既存商品との違いが出るように書く。** Step 1 で読んだ既存商品の説明と並べ、どの商品にも当てはまる文（「毎日使いやすい」「コスパが良い」）や既存商品と同じ言い回しを使わない。「この商品を選ぶ理由」が `pros` と `recommendedFor` から読み取れるようにする
- `features` / `pros` / `cons` / `recommendedFor` には、価格・容量・個数・本数・枚数・単価・レビュー件数・ランキング順位など、更新で変わりうる具体的な数字を書かない
- 数値情報は `price` / `capacity` / `pricePerUnit` / `rating` / `reviewCount` の各フィールドに閉じ込める
- 「安い」「大容量」「高評価」など、数値更新で崩れやすい表現は避ける。使う場合は「比較的」「選びやすい」など断定しない表現にする
- `features` は商品ページで確認できる仕様・設計・素材・タイプなどの客観情報を書く
- `pros` は購入者にとっての使いやすさ・選びやすさ・向いている用途を書く
- `cons` は欠点を煽らず、合わない用途・注意点・好みが分かれる点として書く
- 各項目は重複させず、1行1観点にする
- 薬機法・景表法に触れやすい効果効能の断定、「最安」「No.1」など根拠が必要な断定は避ける
- **商品追記は frontmatter `products[]` のみ**。本文に手書きの価格表・単価行（`| … 円 |` / `円/mL` 等）や商品別の固定数値を足さない。比較・単価・ランキングは上部自動比較表に委ねる（`pnpm test` の `tests/article-body-lint.test.ts` がガード）

**役割の目安**:

- `features`: 客観的な商品特徴、タイプや使用感の方向性、仕様・設計上の違い
- `pros`: 日常シーンでの便利さ、選びやすいユーザー像、他候補と比べた実用面の良さ
- `cons`: 好みが分かれる点、向かない使い方、購入前に確認したい点

### `rakutenUrl` 重複チェック（必須）

追加する `rakutenUrl` が既存 `products[]` と同一商品を指していないか、追記前に必ず確認する。

比較は URL 文字列そのままではなく `item.rakuten.co.jp/{shopCode}/{itemCode}` 部分で行う。既存商品は
アフィリエイトURL（`hb.afl.rakuten.co.jp/...?pc=...`）、追加候補は直リンクURLで表記が異なるため、
文字列一致では重複を見逃す。

```bash
rg -o 'item\.rakuten\.co\.jp(%2F|/)[^/&"%]+(%2F|/)[^/&"%]+' src/content/articles/{slug}-comparison.md
```

同一 `shopCode`/`itemCode` の商品がすでにある場合はその候補を追加しない（同じ商品ページへ2枠を割く形になり、
比較表と送客導線が壊れる）。除外した候補はユーザーへ報告する。

---

## Step 6: 本文との整合を確かめる

追加する商品が、本文の読み分けの節・図解・場面別の説明（「〇タイプに分けられる」「〇〇と〇〇の2系統」など）と矛盾しないか、Step 1 で見た箇所と突き合わせる。

- 矛盾や説明の抜けがあっても、**このスキルでは本文を書き換えない**（本文の変更は `kura-content-improve` の範囲）。箇所と内容を完了報告に書き、直すかをユーザーに聞く
- ユーザーが直すと決めたら、本文の変更と同じコミットで `pnpm content:stamp` を実行する

## Step 7: `title` / `description` / `updatedAt` の更新

- **title**: 「○選」「おすすめ○選」など件数表記があれば新しい件数に更新（最大60文字）
- **description**: 件数に言及していれば更新（最大160文字）
- **updatedAt**: 今日の日付（`YYYY-MM-DD` 形式）に更新

## Step 8: 事実の照合

共通手順 §4 に従い、**説明を書いていない別のサブエージェント**（sonnet 以上）に、追加した商品のエントリ（`name` / `capacity` / `features` / `pros` / `cons` / `recommendedFor`）を収集ファイルと照らして確かめさせる。指摘を本体が直す。

---

## Step 9: 完了後の案内

`pnpm update-products` / `pnpm test` / `pnpm build` を実行する場合は、出力の確認をサブエージェント（haiku か sonnet）に任せ、要点だけ報告させてよい。どの担当にも共通手順 §1（本番を開かない／アフィリエイトリンクを踏まない／楽天を WebFetch で読まない）を伝える。

作業完了後、事実照合で直した点と Step 6 の整合の結果を添えて、ユーザーに以下をそのまま伝える:

```
追加完了。次の手順:
1. pnpm update-products  （price / rating / rakutenUrl / imageUrl を楽天APIで更新）
2. grep -r "item.rakuten.co.jp" src/content/articles/{slug}-comparison.md
   → 残っている場合は name を修正して再実行
3. pnpm build  （Zodスキーマ検証 + OGP生成）
   本文・title（件数以外）・description・faqs も変えたら pnpm content:stamp を実行し、data/content-dates.json を同じコミットに入れる
   （商品の追加と件数表記の変更だけなら台帳は動かない。pnpm test が落ちたら実行する）
4. git add / commit / push
```

カテゴリ外候補を除外した場合は、完了報告に以下も含める:

- 追加しなかった商品
- 除外理由
- `check-additions` 由来なら、精度改善へ進んだかどうか
- `kura-check-additions-debug` を使った場合は、その原因分類・修正内容・再生成後の候補状態
