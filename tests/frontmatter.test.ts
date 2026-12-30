import { describe, it, expect } from "vitest";
import {
  extractProductNames,
  buildSearchKeyword,
  updateProductInFrontmatter,
  extractProductSnapshot,
  extractProductSnapshotByRank,
  updateProductInFrontmatterByRank,
  extractProductCapacity,
  extractProductRakutenUrl,
  extractCapacityTotal,
  normalizeCapacityTotal,
  calcPricePerUnit,
  getArticleTargetUnit,
  extractCapacityFromItemName,
  analyzeCapacityFromItemName,
  isMultiMeasureVariantItemName,
  isSalesQuantityVariantItemName,
  hasVariantPriceRange,
  pickSalePriceRange,
  resolveReviewFields,
  RAKUTEN_PRICE_RANGE_ELEMENTS,
  mergeExistingMeasureWithSalesQuantity,
  isSameMeasureBaseWithExistingQuantity,
  isCutNotationOfSameCapacity,
  isSalesQuantityCapacity,
  hasMeasureCapacity,
  isLikelySalesQuantityCapacityMisread,
  removeCapacityFromProductName,
  removeProductFromFrontmatter,
  removeProductFromFrontmatterByRank,
  reorderProductsByPricePerUnit,
  syncPricePerUnitWithPolicy,
  limitProductsByRank,
  syncTitleProductCount,
  updateUpdatedAt,
  fixNameCapacityConflicts,
  replaceCapacityInProductName,
  extractArticleType,
  isProductManagedArticle,
  isRankedArticle,
  normalizeGenreId,
  extractAllProductsData,
} from "../scripts/lib/frontmatter";

// ─── テスト用フィクスチャ ─────────────────────────────────────────────────
const SAMPLE_FRONTMATTER = `---
title: "テスト記事"
description: "テスト用の説明"
category: test-category
publishedAt: 2026-04-01
products:
  - rank: 1
    name: "商品A 超特大 1200mL×2袋"
    brand: "ブランドA"
    price: 1980
    capacity: "1200mL×2袋"
    pricePerUnit: "約10円/回"
    rating: 4.5
    reviewCount: 500
    features:
      - "特徴1"
    pros:
      - "メリット1"
    cons:
      - "デメリット1"
    recommendedFor: "テスト対象者"
    rakutenUrl: "https://example.com/product-a"
    imageUrl: "https://example.com/image-a.jpg"
  - rank: 2
    name: "商品B レギュラー 500g"
    brand: "ブランドB"
    price: 980
    capacity: "500g"
    rating: 4.0
    reviewCount: 200
    features:
      - "特徴2"
    pros:
      - "メリット2"
    cons:
      - "デメリット2"
    recommendedFor: "テスト対象者B"
    rakutenUrl: "https://example.com/product-b"
    imageUrl: "https://example.com/image-b.jpg"
---

本文テキスト。
`;

// ─── extractProductNames ──────────────────────────────────────────────────
describe("extractProductNames", () => {
  it("フロントマターから商品名を全て抽出する", () => {
    const names = extractProductNames(SAMPLE_FRONTMATTER);
    expect(names).toEqual([
      "商品A 超特大 1200mL×2袋",
      "商品B レギュラー 500g",
    ]);
  });

  it("フロントマターがない場合は空配列を返す", () => {
    const names = extractProductNames("本文のみ。フロントマターなし。");
    expect(names).toEqual([]);
  });

  it("productsがない場合は空配列を返す", () => {
    const content = `---
title: "商品なし記事"
description: "説明"
---

本文。
`;
    expect(extractProductNames(content)).toEqual([]);
  });

  it("CRLF改行コードでも正しく動作する", () => {
    const crlf = SAMPLE_FRONTMATTER.replace(/\n/g, "\r\n");
    const names = extractProductNames(crlf);
    expect(names).toEqual([
      "商品A 超特大 1200mL×2袋",
      "商品B レギュラー 500g",
    ]);
  });
});

// ─── buildSearchKeyword ───────────────────────────────────────────────────
describe("buildSearchKeyword", () => {
  it("括弧内を除去する", () => {
    expect(buildSearchKeyword("アタック ZERO（ドラム式専用）")).toBe(
      "アタック ZERO"
    );
  });

  it("全角括弧も除去する", () => {
    expect(buildSearchKeyword("レノア 本格消臭（抗菌ビーズ入り）")).toBe(
      "レノア 本格消臭"
    );
  });

  it("販促用の隅付き括弧を除去する", () => {
    expect(buildSearchKeyword("【1点限り！令和お試し価格】ユニ・チャーム シルコット うるうる コットン")).toBe(
      "ユニ・チャーム シルコット うるうる コットン"
    );
  });

  it("容量・数量以降を除去する", () => {
    expect(buildSearchKeyword("ボールド 詰め替え 1500mL×3袋")).toBe(
      "ボールド 詰め替え"
    );
  });

  it("×N以降を除去する", () => {
    expect(buildSearchKeyword("スコッティ フラワーパック×12ロール")).toBe(
      "スコッティ フラワーパック"
    );
  });

  it("サイズ表現を除去する", () => {
    expect(buildSearchKeyword("レノア 本格消臭 柔軟剤 詰め替え 超特大")).toBe(
      "レノア 本格消臭 柔軟剤 詰め替え"
    );
  });

  it("菌XX%除去のマーケティング表現を除去する", () => {
    expect(buildSearchKeyword("おしりふき ふんわり 菌99.9除去 大容量")).toBe(
      "おしりふき ふんわり"
    );
  });

  it("単独の英字サイズトークンを除去する", () => {
    expect(buildSearchKeyword("おむつ テープ M")).toBe("おむつ テープ");
  });

  it("40文字を超える場合は切り詰める", () => {
    const longName = "あ".repeat(50);
    expect(buildSearchKeyword(longName).length).toBe(40);
  });

  it("3文字未満になる場合は元の名前の先頭30文字を使用", () => {
    // 全部除去されるケース: 括弧のみの名前
    const result = buildSearchKeyword("(テスト商品名)");
    expect(result).toBe("(テスト商品名)".slice(0, 30));
  });
});

// ─── updateProductInFrontmatter ───────────────────────────────────────────
describe("updateProductInFrontmatter", () => {
  it("指定商品の price を更新する", () => {
    const updated = updateProductInFrontmatter(SAMPLE_FRONTMATTER, "商品A 超特大 1200mL×2袋", {
      price: 2500,
      rating: null,
      reviewCount: null,
      affiliateUrl: null,
      imageUrl: null,
    });
    expect(updated).toContain("    price: 2500");
    // 商品Bは変更されない
    expect(updated).toContain("    price: 980");
  });

  it("指定商品の rating と reviewCount を更新する", () => {
    const updated = updateProductInFrontmatter(SAMPLE_FRONTMATTER, "商品B レギュラー 500g", {
      price: null,
      rating: 4.8,
      reviewCount: 1500,
      affiliateUrl: null,
      imageUrl: null,
    });
    expect(updated).toContain("    rating: 4.8");
    expect(updated).toContain("    reviewCount: 1500");
    // 商品Aは変更されない
    expect(updated).toContain("    rating: 4.5");
    expect(updated).toContain("    reviewCount: 500");
  });

  it("affiliateUrl と imageUrl を更新する", () => {
    const updated = updateProductInFrontmatter(SAMPLE_FRONTMATTER, "商品A 超特大 1200mL×2袋", {
      price: null,
      rating: null,
      reviewCount: null,
      affiliateUrl: "https://new-affiliate.example.com/a",
      imageUrl: "https://new-image.example.com/a.jpg",
    });
    expect(updated).toContain('    rakutenUrl: "https://new-affiliate.example.com/a"');
    expect(updated).toContain('    imageUrl: "https://new-image.example.com/a.jpg"');
  });

  it("存在しない商品名の場合はコンテンツをそのまま返す", () => {
    const updated = updateProductInFrontmatter(SAMPLE_FRONTMATTER, "存在しない商品", {
      price: 999,
      rating: null,
      reviewCount: null,
      affiliateUrl: null,
      imageUrl: null,
    });
    expect(updated).toBe(SAMPLE_FRONTMATTER);
  });

  it("フロントマターがない場合はコンテンツをそのまま返す", () => {
    const content = "本文のみ";
    const updated = updateProductInFrontmatter(content, "商品A", {
      price: 999,
      rating: null,
      reviewCount: null,
      affiliateUrl: null,
      imageUrl: null,
    });
    expect(updated).toBe(content);
  });

  it("本文部分は変更されない", () => {
    const updated = updateProductInFrontmatter(SAMPLE_FRONTMATTER, "商品A 超特大 1200mL×2袋", {
      price: 3000,
      rating: 4.9,
      reviewCount: 999,
      affiliateUrl: "https://new.example.com",
      imageUrl: "https://new-img.example.com/x.jpg",
    });
    expect(updated).toContain("\n本文テキスト。\n");
  });

  it("pricePerUnit フィールドが存在する場合は更新する", () => {
    const updated = updateProductInFrontmatter(SAMPLE_FRONTMATTER, "商品A 超特大 1200mL×2袋", {
      price: null,
      rating: null,
      reviewCount: null,
      affiliateUrl: null,
      imageUrl: null,
      pricePerUnit: "約1.2円/mL",
    });
    expect(updated).toContain('    pricePerUnit: "約1.2円/mL"');
    // 商品Bは変更されない
    expect(updated).not.toContain('    pricePerUnit: "約1.2円/mL"\n    rating: 4.0');
  });

  it("pricePerUnit が null の場合は既存値を保持する", () => {
    const updated = updateProductInFrontmatter(SAMPLE_FRONTMATTER, "商品A 超特大 1200mL×2袋", {
      price: 2500,
      rating: null,
      reviewCount: null,
      affiliateUrl: null,
      imageUrl: null,
      pricePerUnit: null,
    });
    expect(updated).toContain('    pricePerUnit: "約10円/回"');
  });
});

// ─── extractProductCapacity ───────────────────────────────────────────────
describe("extractProductSnapshot", () => {
  it("returns log fields for a product", () => {
    const content = `---
title: "Sample"
products:
  - name: "Alpha"
    price: 1200
    rating: 4.5
    reviewCount: 30
    rakutenUrl: "https://example.com/a"
    imageUrl: "https://example.com/a.jpg"
    capacity: "500mL"
    pricePerUnit: "2.4/mL"
---

body
`;

    expect(extractProductSnapshot(content, "Alpha")).toEqual({
      rank: 0,
      name: "Alpha",
      price: 1200,
      priceMax: null,
      rating: 4.5,
      reviewCount: 30,
      rakutenUrl: "https://example.com/a",
      imageUrl: "https://example.com/a.jpg",
      capacity: "500mL",
      pricePerUnit: "2.4/mL",
      genreId: null,
    });
  });

  it("returns null for a missing product", () => {
    expect(extractProductSnapshot(SAMPLE_FRONTMATTER, "Missing")).toBeNull();
  });
});

describe("extractProductSnapshotByRank / updateProductInFrontmatterByRank", () => {
  const duplicateNameContent = `---
title: "Sample"
products:
  - rank: 1
    name: "Same"
    price: 100
    capacity: "10mL"
    pricePerUnit: "約10円/mL"
    rakutenUrl: "https://item.rakuten.co.jp/shop/a/"
  - rank: 2
    name: "Same"
    price: 200
    capacity: "20mL"
    pricePerUnit: "約10円/mL"
    rakutenUrl: "https://item.rakuten.co.jp/shop/b/"
---
body
`;

  it("rank で商品 snapshot を取得する", () => {
    expect(extractProductSnapshotByRank(duplicateNameContent, 2)).toMatchObject({
      rank: 2,
      name: "Same",
      price: 200,
      capacity: "20mL",
      rakutenUrl: "https://item.rakuten.co.jp/shop/b/",
    });
  });

  it("rank と expected が一致する商品だけを更新する", () => {
    const result = updateProductInFrontmatterByRank(
      duplicateNameContent,
      2,
      {
        price: null,
        rating: null,
        reviewCount: null,
        affiliateUrl: null,
        imageUrl: null,
        newCapacity: "40mL",
        pricePerUnit: "約5円/mL",
      },
      {
        name: "Same",
        capacity: "20mL",
        price: 200,
        rakutenUrl: "https://item.rakuten.co.jp/shop/b/",
      }
    );

    expect(result.changed).toBe(true);
    expect(extractProductSnapshotByRank(result.content, 1)?.capacity).toBe("10mL");
    expect(extractProductSnapshotByRank(result.content, 2)?.capacity).toBe("40mL");
  });

  it("expected が一致しない場合は更新しない", () => {
    const result = updateProductInFrontmatterByRank(
      duplicateNameContent,
      2,
      {
        price: null,
        rating: null,
        reviewCount: null,
        affiliateUrl: null,
        imageUrl: null,
        newCapacity: "40mL",
      },
      { name: "Same", capacity: "999mL" }
    );

    expect(result.changed).toBe(false);
    expect(result.content).toBe(duplicateNameContent);
  });

  it("price が undefined でも price フィールドを消さない", () => {
    const result = updateProductInFrontmatterByRank(duplicateNameContent, 2, {
      newName: "Renamed",
    } as never);

    expect(result.changed).toBe(true);
    expect(result.content).toContain("price: 200");
    expect(extractProductSnapshotByRank(result.content, 2)?.name).toBe("Renamed");
  });
});

describe("extractProductCapacity", () => {
  it("商品名から capacity を取得する", () => {
    expect(extractProductCapacity(SAMPLE_FRONTMATTER, "商品A 超特大 1200mL×2袋")).toBe("1200mL×2袋");
  });

  it("2番目の商品の capacity を取得する", () => {
    expect(extractProductCapacity(SAMPLE_FRONTMATTER, "商品B レギュラー 500g")).toBe("500g");
  });

  it("存在しない商品名の場合は null を返す", () => {
    expect(extractProductCapacity(SAMPLE_FRONTMATTER, "存在しない商品")).toBeNull();
  });
});

// ─── extractProductRakutenUrl ─────────────────────────────────────────────
describe("extractProductRakutenUrl", () => {
  it("1番目の商品の rakutenUrl を取得する", () => {
    expect(extractProductRakutenUrl(SAMPLE_FRONTMATTER, "商品A 超特大 1200mL×2袋"))
      .toBe("https://example.com/product-a");
  });

  it("2番目の商品の rakutenUrl を取得する", () => {
    expect(extractProductRakutenUrl(SAMPLE_FRONTMATTER, "商品B レギュラー 500g"))
      .toBe("https://example.com/product-b");
  });

  it("存在しない商品名の場合は null を返す", () => {
    expect(extractProductRakutenUrl(SAMPLE_FRONTMATTER, "存在しない商品")).toBeNull();
  });

  it("rakutenUrl フィールドがない商品は null を返す", () => {
    const noUrl = SAMPLE_FRONTMATTER.replace(
      '    rakutenUrl: "https://example.com/product-a"\n',
      ''
    );
    expect(extractProductRakutenUrl(noUrl, "商品A 超特大 1200mL×2袋")).toBeNull();
  });
});

// ─── extractCapacityTotal ─────────────────────────────────────────────────
describe("extractCapacityTotal", () => {
  it("括弧内の総量（コンマ付き）を抽出する", () => {
    expect(extractCapacityTotal("60枚×48個（2,880枚）")).toEqual({ total: 2880, unit: "枚" });
  });

  it("複数の掛け算を含む括弧総量を抽出する", () => {
    expect(extractCapacityTotal("43枚×8個×4セット（1,376枚）")).toEqual({ total: 1376, unit: "枚" });
  });

  it("括弧内が数値でない場合は掛け算パターンにフォールバック", () => {
    expect(extractCapacityTotal("1200mL×2袋")).toEqual({ total: 2400, unit: "mL" });
  });

  it("アスタリスク区切りの掛け算を計算する", () => {
    expect(extractCapacityTotal("400mL*3袋")).toEqual({ total: 1200, unit: "mL" });
  });

  it("携帯用など説明文の括弧でも手前の数値を使う", () => {
    expect(extractCapacityTotal("30枚（携帯用）")).toEqual({ total: 30, unit: "枚" });
  });

  it("シンプルな単位のみの場合を解析する", () => {
    expect(extractCapacityTotal("500g")).toEqual({ total: 500, unit: "g" });
  });

  it("括弧総量が最優先される", () => {
    expect(extractCapacityTotal("70枚×3個（210枚）")).toEqual({ total: 210, unit: "枚" });
  });

  it("解析できない文字列は null を返す", () => {
    expect(extractCapacityTotal("詰め替え用")).toBeNull();
  });

  it("括弧内の内訳を乗数として誤認しない（先頭数値が総量）", () => {
    // "248枚（62枚×4個・...）" → 括弧は内訳注釈なので 248 がそのまま総量
    expect(extractCapacityTotal("248枚（62枚×4個・新生児サイズ・〜5000g）")).toEqual({ total: 248, unit: "枚" });
  });

  it("3因子の掛け算を計算する（箱・パック単位）", () => {
    expect(extractCapacityTotal("500枚×5箱×12パック")).toEqual({ total: 30000, unit: "枚" });
  });

  it("2因子の掛け算（非CAPACITY_UNITS単位あり）を計算する", () => {
    expect(extractCapacityTotal("500枚×60箱")).toEqual({ total: 30000, unit: "枚" });
  });

  it("括弧注釈付きは枚数のみ返す", () => {
    expect(extractCapacityTotal("500枚(250組)")).toEqual({ total: 500, unit: "枚" });
  });

  it("組×個 を 円/組 計算用に総組数で返す", () => {
    expect(extractCapacityTotal("200組×80個")).toEqual({ total: 16000, unit: "組" });
  });

  it("組×箱 を総組数で返す", () => {
    expect(extractCapacityTotal("150組×5箱")).toEqual({ total: 750, unit: "組" });
  });

  it("組の括弧総量付き（組が基底）は組数を返す", () => {
    expect(extractCapacityTotal("150組×5箱（750組）")).toEqual({ total: 750, unit: "組" });
  });

  it("単独の組単位を解析する", () => {
    expect(extractCapacityTotal("750組")).toEqual({ total: 750, unit: "組" });
  });

  it("枚（組）×箱 は組の注釈に惑わされず枚数を返す（回帰）", () => {
    expect(extractCapacityTotal("360枚（180組）×60箱")).toEqual({ total: 21600, unit: "枚" });
  });

  it("ロール単位付き掛け算の総量を計算する", () => {
    expect(extractCapacityTotal("40m×4ロール")).toEqual({ total: 160, unit: "m" });
  });

  it("ロール＋パック単位の3因子掛け算を計算する", () => {
    expect(extractCapacityTotal("50m×12ロール×6パック")).toEqual({ total: 3600, unit: "m" });
  });

  it("全角ｍを正規化して計算する", () => {
    expect(extractCapacityTotal("25ｍ×12ロール")).toEqual({ total: 300, unit: "m" });
  });

  it("包単位のシンプルな数量を計算する", () => {
    expect(extractCapacityTotal("82包")).toEqual({ total: 82, unit: "包" });
  });

  it("錠単位のシンプルな数量を計算する", () => {
    expect(extractCapacityTotal("56錠")).toEqual({ total: 56, unit: "錠" });
  });

  it("包単位の掛け算を計算する", () => {
    expect(extractCapacityTotal("30包×3セット")).toEqual({ total: 90, unit: "包" });
  });

  it("ロール単位のみの容量を解析する（PACK_UNITS基底単位）", () => {
    expect(extractCapacityTotal("48ロール")).toEqual({ total: 48, unit: "ロール" });
  });

  it("ロール×パック単位の掛け算を計算する（PACK_UNITS基底単位）", () => {
    expect(extractCapacityTotal("12ロール×4パック")).toEqual({ total: 48, unit: "ロール" });
  });

  it("箱単位のみの容量を解析する（PACK_UNITS基底単位）", () => {
    expect(extractCapacityTotal("6箱")).toEqual({ total: 6, unit: "箱" });
  });

  it("CAPACITY_UNITS基底単位のケースをPACK_UNITSより優先する（既存動作の回帰確認）", () => {
    expect(extractCapacityTotal("40m×4ロール")).toEqual({ total: 160, unit: "m" });
  });

  it("小数容量を解析する（5.26kg）", () => {
    expect(extractCapacityTotal("5.26kg")).toEqual({ total: 5.26, unit: "kg" });
  });

  it("1未満の小数容量を解析する（0.9L）", () => {
    expect(extractCapacityTotal("0.9L")).toEqual({ total: 0.9, unit: "L" });
  });

  it("小数基底量の掛け算を計算する（1.5L×2本）", () => {
    expect(extractCapacityTotal("1.5L×2本")).toEqual({ total: 3, unit: "L" });
  });
});

// ─── normalizeCapacityTotal ───────────────────────────────────────────────
describe("normalizeCapacityTotal", () => {
  it("kg と g を比較用に g へ正規化する", () => {
    expect(normalizeCapacityTotal(extractCapacityTotal("3kg"))).toEqual({ total: 3000, unit: "g" });
    expect(normalizeCapacityTotal(extractCapacityTotal("720g"))).toEqual({ total: 720, unit: "g" });
  });

  it("L と mL を比較用に mL へ正規化する", () => {
    expect(normalizeCapacityTotal(extractCapacityTotal("1L"))).toEqual({ total: 1000, unit: "mL" });
    expect(normalizeCapacityTotal(extractCapacityTotal("750mL"))).toEqual({ total: 750, unit: "mL" });
  });
});

// ─── updateProductInFrontmatter (newName / newCapacity) ──────────────────
describe("updateProductInFrontmatter (newName/newCapacity)", () => {
  it("newName で name フィールドを更新する", () => {
    const updated = updateProductInFrontmatter(SAMPLE_FRONTMATTER, "商品A 超特大 1200mL×2袋", {
      price: null,
      rating: null,
      reviewCount: null,
      affiliateUrl: null,
      imageUrl: null,
      newName: "商品A 新名称",
    });
    expect(updated).toContain('    name: "商品A 新名称"');
    expect(updated).not.toContain('    name: "商品A 超特大 1200mL×2袋"');
  });

  it("price/rating/reviewCount が undefined でもフィールドを消さない", () => {
    // .mjs から部分的な updates を渡した場合に price キーごと消え、
    // Astro の content schema 検証（price 必須）で build が落ちる事故の再発防止
    const updated = updateProductInFrontmatter(SAMPLE_FRONTMATTER, "商品A 超特大 1200mL×2袋", {
      newName: "商品A 新名称",
    } as never);
    expect(updated).toContain('    name: "商品A 新名称"');
    expect(updated).toContain("price: 1980");
    expect(updated).toContain("rating: 4.5");
    expect(updated).toContain("reviewCount: 500");
  });

  it("newCapacity で capacity フィールドを更新する", () => {
    const updated = updateProductInFrontmatter(SAMPLE_FRONTMATTER, "商品A 超特大 1200mL×2袋", {
      price: null,
      rating: null,
      reviewCount: null,
      affiliateUrl: null,
      imageUrl: null,
      newCapacity: "1200mL×3袋",
    });
    expect(updated).toContain('    capacity: "1200mL×3袋"');
    expect(updated).not.toContain('    capacity: "1200mL×2袋"');
  });
});

// ─── extractCapacityFromItemName ──────────────────────────────────────────
describe("extractCapacityFromItemName", () => {
  it("掛け算パターンを抽出する（箱単位も保持する）", () => {
    expect(extractCapacityFromItemName("スコッティ 200枚×5箱")).toBe("200枚×5箱");
  });

  // ─── 販促枠の除去 ───────────────────────────────────────────────────
  it("販促枠の日付を容量として拾わない", () => {
    // 「日」は液体蚊取り向けの単位。"5月15日限定" の "15日" を容量にしていた
    expect(
      extractCapacityFromItemName(
        "【5月15日限定最大100%ポイントバック】エコメイト 風呂釜クリーナー [3回分] ECOMATE"
      )
    ).toBe("3回");
  });

  it("先頭の「まとめ買い×N」枠は販売数量として本体の容量に掛ける", () => {
    // 枠の個数そのものを容量にはしない（"9個" ではなく "60g×9個"）
    expect(
      extractCapacityFromItemName(
        "【送料お得・まとめ買い×9個セット】あわだたない こどもハミガキ ぶどう香味 60g エスケー石鹸"
      )
    ).toBe("60g×9個");
    expect(
      extractCapacityFromItemName(
        "【送料込・まとめ買い×4個セット】パンパース さらさらケア テープ スーパ-ジャンボ Mサイズ 50枚"
      )
    ).toBe("50枚×4個");
  });

  it("「まとめ買い×N」が本体のチェーンに既にある場合は二重に掛けない", () => {
    expect(
      extractCapacityFromItemName(
        "【送料無料・まとめ買い×3】【オムツ特売】大王製紙 グーン スーパーBIG テープ 28枚入 サイズ：Bigサイズ ×3点セット ( 4902011745009 )"
      )
    ).toBe("28枚×3");
    expect(
      extractCapacityFromItemName(
        "【送料無料・まとめ買い×5】オカモト　水とりぞうさん 550ml×3個パック×5点セット　除湿剤タンス用"
      )
    ).toBe("550ml×3個×5");
  });

  it("販促枠に総量の乗算チェーンがある場合は残す", () => {
    // 枠を消すと本体の "36枚" しか残らず総量を取りこぼす
    expect(
      extractCapacityFromItemName(
        "【送料込・まとめ買い36枚 ×6個セット】P&G パンパース はじめての肌へのいちばん テープ 3S 36枚"
      )
    ).toBe("36枚×6個");
  });

  // ─── パターン1g: "N単位入 M袋/箱/個" ────────────────────────────────
  it("「入」を挟むスペース区切りの入数を乗算する", () => {
    expect(
      extractCapacityFromItemName(
        "ライフリー おしりふき Pro やわらか厚手 超大判 30枚入 12袋 大人用 介護用"
      )
    ).toBe("30枚×12袋");
  });

  it("「入り」＋袋セット表記を乗算する", () => {
    expect(
      extractCapacityFromItemName(
        "finish ビッグパック 大容量 150個入り 3袋セット フィニッシュ 食洗機用洗剤"
      )
    ).toBe("150個×3袋");
  });

  it("入数と箱数のあいだの括弧注釈を読み飛ばす", () => {
    expect(
      extractCapacityFromItemName(
        "ニッシン フィジオクリーン キラリ錠剤 30錠入(3g×30) 3箱 リニューアル品 義歯洗浄剤"
      )
    ).toBe("30錠×3箱");
  });

  it("括弧内の「N枚入*M袋セット」を乗算する", () => {
    expect(
      extractCapacityFromItemName(
        "ソフィ はだおもい オーガニックコットン 特に多い昼用 230 羽つき 15枚 生理用品(15枚入*3袋セット)"
      )
    ).toBe("15枚×3袋");
  });

  it("「入」が無い数量の並記は乗算しない（サイズ選択の誤認防止）", () => {
    // "80個 90個" はサイズ選択の並記であり 80×90 ではない
    expect(
      extractCapacityFromItemName(
        "ティッシュ ソフトパックティッシュ 大容量 80個 90個 nepia 200組 (400枚) 備蓄 防災"
      )
    ).toBe("（400枚）");
  });

  it("1錠あたりの重量を総量として拾わない", () => {
    // "2.8g×90錠×2個" の 2.8g は1錠あたりの重量。総量は 90錠×2個=180錠
    expect(
      extractCapacityFromItemName(
        "SANWA DENTAL スマイルクリーナータブレット 2.8g×90錠×2個セット 中性 入れ歯洗浄剤"
      )
    ).toBe("90錠×2個");
  });

  it("剤形単位でなければ先頭の実容量を保持する", () => {
    // "3.8L×3本" の 3.8L は実容量なので落としてはいけない
    expect(extractCapacityFromItemName("CHARMY Magica 無香料 3.8L×3本")).toBe("3.8L×3本");
  });

  it("先頭の集合単位が内訳と一致する場合は内訳を落とす", () => {
    // "60箱 (5箱×12パック)" は 60箱。60×5×12=3600箱 ではない
    expect(
      extractCapacityFromItemName(
        "ティッシュペーパー 60箱 (5箱×12パック) 150組 日本製 イットコティッシュ イトマン 業務用"
      )
    ).toBe("60箱");
  });

  it("掛け算パターンで後の単位も含める", () => {
    expect(extractCapacityFromItemName("ネピア 50mL×3本")).toBe("50mL×3本");
  });

  it("小数容量の掛け算を部分抽出せず保持する（3.8L×3本／3.が落ちないこと）", () => {
    expect(
      extractCapacityFromItemName(
        "ライオン CHARMY Magica プロフェッショナル 無香料 3.8L×3本"
      )
    ).toBe("3.8L×3本");
  });

  it("小数容量のシンプルパターンを部分抽出しない（3.8L）", () => {
    expect(extractCapacityFromItemName("緑の魔女 キッチン 3.8L")).toBe("3.8L");
  });

  it("楽天商品名のアスタリスク区切りを掛け算として抽出する", () => {
    expect(
      extractCapacityFromItemName("ミノン 全身シャンプー 泡タイプ 詰替え用(400ml*3袋セット)")
    ).toBe("400ml×3袋");
  });

  it("括弧内総量パターンを抽出する", () => {
    expect(extractCapacityFromItemName("ネピア ティシュー（2,880枚）")).toBe("（2,880枚）");
  });

  it("括弧内の総量と内訳から総枚数を抽出する", () => {
    const capacity = extractCapacityFromItemName(
      "TANOSEE ゴミ袋エコノミー 乳白半透明 45L 1セット（1000枚：100枚×10パック）"
    );
    expect(capacity).toBe("（1000枚）");
    expect(extractCapacityTotal(capacity ?? "")).toEqual({ total: 1000, unit: "枚" });
  });

  it("シンプルパターンを抽出する", () => {
    expect(extractCapacityFromItemName("ビオレ ボディウォッシュ 500mL")).toBe("500mL");
  });

  it("容量表記がない場合は null を返す", () => {
    expect(extractCapacityFromItemName("商品名のみ テキスト")).toBeNull();
  });

  it("スペース区切りのロール数を掛け算として認識する（× なし）", () => {
    expect(extractCapacityFromItemName("エリエール i:na 50m 72ロール ダブル")).toBe("50m×72ロール");
  });

  it("スペース区切りで始まり × チェーンが続く場合に全因子を保持する（Pattern 1c）", () => {
    expect(extractCapacityFromItemName("ハロー トイレットペーパー 50m 12ロール×6パック")).toBe("50m×12ロール×6パック");
  });

  it("× 区切りの場合はパターン1が優先され、ロール単位も保持する", () => {
    expect(extractCapacityFromItemName("エリエール 50m×72ロール ダブル")).toBe("50m×72ロール");
  });

  it("3因子の掛け算チェーンで箱・パック単位を保持する", () => {
    expect(extractCapacityFromItemName("スコッティ ティッシュ 500枚×5箱×12パック")).toBe("500枚×5箱×12パック");
  });

  it("× 区切りでロール単位を保持する", () => {
    expect(extractCapacityFromItemName("トイレットペーパー 40m×4ロール シングル")).toBe("40m×4ロール");
  });

  it("× 区切りでロール＋パックを両方保持する", () => {
    expect(extractCapacityFromItemName("50m×12ロール×6パック まとめ買い")).toBe("50m×12ロール×6パック");
  });

  it("3因子チェーン（ロール＋パック）を抽出する", () => {
    expect(extractCapacityFromItemName("100m×12ロール×4パック")).toBe("100m×12ロール×4パック");
  });

  it("全角ｍを半角mに正規化して抽出する", () => {
    expect(extractCapacityFromItemName("25ｍ×12ロール")).toBe("25m×12ロール");
  });

  it("包単位を抽出する", () => {
    expect(extractCapacityFromItemName("バスクリン 日本の名湯 82包 15種アソート 入浴剤")).toBe("82包");
  });

  it("錠単位を抽出する", () => {
    expect(extractCapacityFromItemName("バブ 厳選4種類の香りセレクトBOX 56錠")).toBe("56錠");
  });

  it("ケース単位を含む3因子チェーンを抽出する", () => {
    expect(extractCapacityFromItemName("エリエール 200枚×48個×2ケース まとめ買い")).toBe("200枚×48個×2ケース");
  });

  it("総数とその内訳が重複する表記を括弧へ畳み込む（× チェーン直書き）", () => {
    // "75m×48ロール×4ロール×12パック" は 48ロール=4ロール×12パックの重複表記。
    // そのままだと extractCapacityTotal が 75×48×4×12 と二重カウントする。
    const capacity = extractCapacityFromItemName(
      "日本製紙クレシア スコッティ フラワーパック 3倍長持ち ダブル 芯あり 75m×48ロール×4ロール×12パック 1"
    );
    expect(capacity).toBe("75m×48ロール（4ロール×12パック）");
    expect(extractCapacityTotal(capacity ?? "")).toEqual({ total: 3600, unit: "m" });
    expect(calcPricePerUnit(10010, capacity ?? "")).toBe("約2.8円/m");
  });

  it("括弧内『総数：内訳』の重複表記を畳み込む（Pattern 1d・コロン区切り）", () => {
    // "1セット（48ロール：4ロール×12パック）" は 48ロール=4ロール×12パックの重複表記。
    // 括弧内に PACK_UNIT が3つあり Pattern 1d を通るため、ここでも collapse が必要。
    const capacity = extractCapacityFromItemName(
      "日本製紙クレシア スコッティ フラワーパック 3倍長持ち ダブル 芯あり 75m 1セット（48ロール：4ロール×12パック）[21]"
    );
    expect(capacity).toBe("75m×48ロール（4ロール×12パック）");
    expect(extractCapacityTotal(capacity ?? "")).toEqual({ total: 3600, unit: "m" });
    expect(calcPricePerUnit(10010, capacity ?? "")).toBe("約2.8円/m");
  });

  it("スペース区切り＋× チェーンでロール×パックを抽出する（Pattern 1c）", () => {
    expect(extractCapacityFromItemName("スコッティ フラワーパック 100m 12ロール×4パック")).toBe("100m×12ロール×4パック");
  });

  it("スペース区切り＋× チェーン後の括弧内総量は無視する（Pattern 1c）", () => {
    expect(extractCapacityFromItemName("スコッティ フラワーパック 100m 12ロール×4パック(48ロール)")).toBe("100m×12ロール×4パック");
  });

  it("数量1のパック単位は Pattern 1d に委譲する（1パック はスキップ）", () => {
    expect(
      extractCapacityFromItemName(
        "大王製紙 エリエール i:na（イーナ）トイレットティシュー シングル 100m 1パック（12ロール）"
      )
    ).toBe("100m×12ロール");
  });

  it("括弧内に複数の PACK_UNITS がある場合に結合する（Pattern 1d）", () => {
    expect(
      extractCapacityFromItemName("50m ケース販売(12ロール×6パック入)")
    ).toBe("50m×12ロール×6パック");
  });

  it("括弧内の実数量内訳を外側の総量に掛けない（Pattern 1d 回帰）", () => {
    const capacity = extractCapacityFromItemName(
      "【まとめて格安200枚】ドリップバッグフィルター／1杯用 業務用バルク２００枚(５０枚束×４セット）"
    );

    expect(capacity).toBe("200枚");
    expect(extractCapacityTotal(capacity ?? "")).toEqual({ total: 200, unit: "枚" });
    expect(calcPricePerUnit(2530, capacity ?? "")).toBe("約13円/枚");
  });

  it("PACK×PACK チェーン後の合計括弧を乗算因子と誤認しない（Pattern 1d 修正）", () => {
    // "(48ロール)" は "12ロール×4パック" の合計（12×4=48）なので因子としてスキップ
    expect(
      extractCapacityFromItemName(
        "スコッティ トイレットペーパー 12ロール(シングル) 12ロール×4パック(48ロール) 100m"
      )
    ).toBe("100m×12ロール×4パック");
  });

  it("PACK×PACK と CAPACITY_UNIT が離れて出現するケースを結合する（Pattern 1e）", () => {
    // "12ロール×4パック" チェーンと "100m" が別位置 → 結合して "100m×12ロール×4パック"
    expect(
      extractCapacityFromItemName(
        "スコッティ フラワーパック 2倍長持ち 12ロール(シングル) 12ロール×4パック(48ロール) シングル 2倍巻き 倍 100m トイレ用品"
      )
    ).toBe("100m×12ロール×4パック");
  });

  it("PACK_UNIT 始まりのチェーンを正しい順序で抽出する（mulRe PACK_UNITS 拡張）", () => {
    expect(
      extractCapacityFromItemName("エリエール トイレットティシュー たっぷり長持ち ダブル（12ロール×6個セット）")
    ).toBe("12ロール×6個");
  });

  it("「のN個セット」表記を乗算として抽出する（Pattern 1f）", () => {
    expect(extractCapacityFromItemName("メリーズ エアスルー テープ Mサイズ 52枚の4個セット")).toBe("52枚×4個");
  });

  it("スペース区切りの「N個セット」を乗算として抽出する（Pattern 1f）", () => {
    expect(extractCapacityFromItemName("パンパース さらさらケア テープ 52枚 4個セット")).toBe("52枚×4個");
  });

  it("「のN個」（セットなし）を乗算として抽出する（Pattern 1f）", () => {
    expect(extractCapacityFromItemName("ビオレ ボディウォッシュ 400mLの3個")).toBe("400mL×3個");
  });

  it("「の1個セット」は乗算にしない（Pattern 1f: qty=1スキップ）", () => {
    expect(extractCapacityFromItemName("シャンプー 400mLの1個セット")).toBe("400mL");
  });

  it("ロール単位のみのタイトルからロール数を抽出する（Pattern 4）", () => {
    expect(extractCapacityFromItemName("エリエール トイレットペーパー 48ロール まとめ買い")).toBe("48ロール");
  });

  it("パック単位のみのタイトルからパック数を抽出する（Pattern 4）", () => {
    expect(extractCapacityFromItemName("洗剤 詰め替え 3パック お得セット")).toBe("3パック");
  });

  it("箱単位のみのタイトルから箱数を抽出する（Pattern 4）", () => {
    expect(extractCapacityFromItemName("スコッティ ティッシュ 5箱 まとめ買い")).toBe("5箱");
  });

  it("CAPACITY_UNITSが存在する場合はPattern 4より優先する（回帰確認）", () => {
    expect(extractCapacityFromItemName("シャンプー 500mL 3パック")).toBe("500mL×3パック");
  });

  it("キッチンタオルの『カット』を『枚』に揃えてロール品を円/枚で比較可能にする", () => {
    const capacity = extractCapacityFromItemName(
      "スコッティ ファイン 3倍巻き キッチンタオル 150カット 4ロール×4パック入り"
    );
    expect(capacity).toBe("150枚×4ロール×4パック");
    expect(extractCapacityTotal(capacity ?? "")).toEqual({ total: 2400, unit: "枚" });
  });

  it("キッチンペーパーの単純な『カット×ロール』を枚換算で抽出する", () => {
    expect(extractCapacityFromItemName("エリエール キッチンタオル 50カット×2ロール")).toBe("50枚×2ロール");
  });

  it("キッチンタオルの『N枚重ね』(ply) を容量と誤認しない（2枚重ねが2枚にならない）", () => {
    // 「2枚重ね」は ply（重ね数）であり容量ではない。修正前は "2枚" と誤抽出していた。
    // 入れ子括弧「4ロール（…100カット）×12パック」の総量復元は既知の制約（括弧＝総数と解釈する
    // 既存ロジックを壊さないため per-roll 解釈は行わない）。この形の商品は個別レビュー/除外で対応する。
    const capacity = extractCapacityFromItemName(
      "【数量限定】ネピア 激吸収 キッチンタオル 4ロール（2枚重ね 100カット）×12パック"
    );
    expect(capacity).toBe("100枚"); // ply の 2枚 誤認は解消。×4ロール×12パックは復元されない
  });

  it("ティッシュの組数注釈つき箱数を1つのcapacityとして抽出する", () => {
    const capacity = extractCapacityFromItemName(
      "エリエール ティシュー 200枚（100組）×12箱"
    );

    expect(capacity).toBe("200枚（100組）×12箱");
    expect(extractCapacityTotal(capacity ?? "")).toEqual({ total: 2400, unit: "枚" });
  });

  it("ラップの幅×長さ表記では長さと販売数量を抽出する", () => {
    const capacity = extractCapacityFromItemName(
      "NEWクレラップ レギュラー 30cm*50m(1コ入*3コセット)"
    );

    expect(capacity).toBe("50m×3個");
    expect(extractCapacityTotal(capacity ?? "")).toEqual({ total: 150, unit: "m" });
  });

  it("ラップ単品の幅×長さ表記では長さだけを抽出する", () => {
    const capacity = extractCapacityFromItemName("サランラップ ミニ 22cm×50m");

    expect(capacity).toBe("50m");
    expect(extractCapacityTotal(capacity ?? "")).toEqual({ total: 50, unit: "m" });
  });

  it("ニキビパッチの粒表記を枚数として抽出する", () => {
    const capacity = extractCapacityFromItemName(
      "【5個】 VT PRO CICA CLEAR SPOT PATCH 48粒 【正規品】"
    );

    expect(capacity).toBe("48枚×5個");
    expect(extractCapacityTotal(capacity ?? "")).toEqual({ total: 240, unit: "枚" });
  });

  it("ヘアキャッチャーのmmサイズを容量として抽出しない", () => {
    expect(
      extractCapacityFromItemName(
        "置くだけ 抗菌 ヘアキャッチャー 102mm 用 ユニットバス用"
      )
    ).toBeNull();
  });

  it("防カビくん煙剤は内容量gより販売個数を優先する", () => {
    const capacity = extractCapacityFromItemName(
      "ルックプラス おふろの防カビくん煙剤 フローラルの香り(4g×3個入*2セット)"
    );

    expect(capacity).toBe("3個×2セット");
    expect(extractCapacityTotal(capacity ?? "")).toEqual({ total: 6, unit: "個" });
  });

  it("型番のXを乗算記号として誤認しない（HX9043等）", () => {
    expect(
      extractCapacityFromItemName(
        "フィリップス ソニッケアー プレミアムクリーン 替えブラシ レギュラー 3本組 HX9043/67 HX9043/96 交換用 Philips Sonicare"
      )
    ).toBe("3本");
  });

  it("型番xパターン後の個数を正しく抽出する（回帰: 16本 LR6NJ/8SW x2個）", () => {
    expect(
      extractCapacityFromItemName(
        "単3型 16本 エボルタNEO パナソニック アルカリ乾電池 LR6NJ/8SW x2個 Panasonic EVOLTA NEO 単3 乾電池"
      )
    ).toBe("16本");
  });

  it("括弧内内訳つき総枚数から総量を抽出する（回帰: 132枚(66枚×2パック)）", () => {
    expect(
      extractCapacityFromItemName(
        "コストコ テープ Sサイズ パンパース オムツ (4~8kg) 132枚(66枚×2パック)"
      )
    ).toBe("132枚");
  });

  // ─── おむつの体重帯（2026-10-21）────────────────────────────────
  it("おむつの体重帯を容量として拾わない", () => {
    expect(
      extractCapacityFromItemName("ムーニー 低刺激であんしん M 6kg〜11kg 紙おむつ テープ(46枚入)")
    ).toBe("46枚");
    expect(
      extractCapacityFromItemName("パンパース さらさらケア テープ Mサイズ オムツ 6-11kg(62枚入)")
    ).toBe("62枚");
    expect(
      extractCapacityFromItemName("メリーズ パンツ ビッグ 12〜22kg 38枚×3袋")
    ).toBe("38枚×3袋");
    expect(
      extractCapacityFromItemName("パンパース テープ ビッグより大きいサイズ 15kg〜 26枚")
    ).toBe("26枚");
    expect(
      extractCapacityFromItemName("グーン テープ 新生児 5kgまで 72枚入")
    ).toBe("72枚");
  });

  it("おむつ以外の重量範囲は従来どおり（米の 18kg〜20kg）", () => {
    expect(extractCapacityFromItemName("秋田県産あきたこまち 18kg〜20kg")).toBe("18kg");
  });
});

describe("isMultiMeasureVariantItemName", () => {
  it("複数の重量バリエーションが並ぶ商品名を検知する", () => {
    expect(
      isMultiMeasureVariantItemName(
        "令和7年 佐渡産 コシヒカリ 朱鷺認証米 特別栽培米 2kg 5kg 10kg 15kg 20kg 25kg"
      )
    ).toBe(true);
  });

  it("単一容量の商品名は検知しない", () => {
    expect(isMultiMeasureVariantItemName("令和7年 佐渡産コシヒカリ 5kg")).toBe(false);
  });

  it("実容量と販売数量の掛け算は複数容量扱いにしない", () => {
    expect(isMultiMeasureVariantItemName("無洗米 コシヒカリ 5kg×2袋")).toBe(false);
    expect(isMultiMeasureVariantItemName("シャンプー 500mL×3本")).toBe(false);
  });

  it("総量と内訳が整合する表記は複数容量扱いにしない", () => {
    // 5g×150個 = 750g、750g×3袋 が内訳。商品自体は単一構成
    expect(
      isMultiMeasureVariantItemName(
        "finish ビッグパック 150個入り 3袋セット 食洗機用洗剤 5g×150個 750g×3袋"
      )
    ).toBe(false);
    expect(isMultiMeasureVariantItemName("無洗米 新潟県産コシヒカリ 10kg（5kg×2袋）")).toBe(false);
    expect(isMultiMeasureVariantItemName("十六爽健麦茶 ティーバッグ 192g（8g×24袋）")).toBe(false);
    expect(isMultiMeasureVariantItemName("ビオレ泡4リットル(2L×2本) つめかえ用 4000ml")).toBe(false);
  });

  it("内訳が整合していても容量選択型の商品名は検知する", () => {
    expect(
      isMultiMeasureVariantItemName("15本から選べるアロマスプレー 3本セット(30ml2本＋15ml1本)")
    ).toBe(true);
  });

  it("商数が商品名中の乗数と一致しない場合は検知する", () => {
    expect(isMultiMeasureVariantItemName("スリーフ 除菌スプレー 500ml＋1L")).toBe(true);
    expect(isMultiMeasureVariantItemName("秋田県産あきたこまち 18kg〜20kg")).toBe(true);
  });

  it("おむつの体重帯は複数容量扱いにしない", () => {
    for (const name of [
      "ムーニー 低刺激であんしん M 6kg〜11kg 紙おむつ テープ(46枚入)",
      "パンパース さらさらケア テープ Mサイズ オムツ 6-11kg(62枚入)",
      "メリーズ テープ 新生児 お誕生〜5000g 90枚",
      "グーン テープ 新生児 5kgまで 72枚入",
      "パンパース テープ ビッグより大きいサイズ 15kg〜 26枚",
    ]) {
      expect(isMultiMeasureVariantItemName(name), name).toBe(false);
      expect(isSalesQuantityVariantItemName(name), name).toBe(false);
    }
  });

  it("おむつでも容量の列挙は検知する", () => {
    // 体重帯を消したあとに残る容量どうしの判定は従来どおり
    expect(isMultiMeasureVariantItemName("ペット用おむつ 3kg 5kg 10kg")).toBe(true);
  });
});

describe("isSalesQuantityVariantItemName", () => {
  it("同一単位の組数選択（60個,30個）を検知する", () => {
    expect(
      isSalesQuantityVariantItemName(
        "2倍巻き 100m シングル 森を守ろう！ トイレットペーパー (60個,30個) 個包装 業務用"
      )
    ).toBe(true);
  });
  it("中黒区切りのロール選択も検知する", () => {
    expect(isSalesQuantityVariantItemName("トイレットペーパー 100m 60ロール・30ロール")).toBe(true);
  });
  it("乗算チェーンは変種扱いにしない", () => {
    expect(isSalesQuantityVariantItemName("スコッティ 200枚×5箱")).toBe(false);
    expect(isSalesQuantityVariantItemName("無洗米 コシヒカリ 5kg×2袋")).toBe(false);
  });
  it("内訳表記（単発括弧）は変種扱いにしない", () => {
    expect(isSalesQuantityVariantItemName("ネピア 60枚（2,880枚）")).toBe(false);
  });
  it("異なる単位が1回ずつの並びは変種扱いにしない", () => {
    expect(isSalesQuantityVariantItemName("森を守ろう 12ロール×8パック 96個")).toBe(false);
  });
  it("空白区切りの組数選択（3個 6個 12個）を検知する", () => {
    expect(
      isSalesQuantityVariantItemName(
        "ノンアルコール 99%除菌 ウエットティッシュ 除菌シート80枚入 3個 6個 12個 厚手 大判 無香料 送料無料"
      )
    ).toBe(true);
  });
  it("空白区切りでも内訳（総量＋内訳）は変種扱いにしない", () => {
    expect(isSalesQuantityVariantItemName("メリーズ パンツ Lサイズ 162枚 54枚×3セット 紙おむつ")).toBe(false);
    expect(isSalesQuantityVariantItemName("パンパース テープ新生児 144枚 72枚×2袋")).toBe(false);
  });
});

describe("hasVariantPriceRange", () => {
  it("最小価格と最大価格が違えば価格帯商品と判定する", () => {
    expect(hasVariantPriceRange(1740, 4980)).toBe(true);
  });
  it("同額なら価格帯商品ではない", () => {
    expect(hasVariantPriceRange(2180, 2180)).toBe(false);
  });
  it("欠損値・0以下は判定しない", () => {
    expect(hasVariantPriceRange(null, 4980)).toBe(false);
    expect(hasVariantPriceRange(1740, undefined)).toBe(false);
    expect(hasVariantPriceRange(0, 4980)).toBe(false);
    expect(hasVariantPriceRange(Number.NaN, 4980)).toBe(false);
  });
});

describe("resolveReviewFields", () => {
  it("レビュー0件なら評価も 0 にする（null で古い評価を残さない）", () => {
    expect(resolveReviewFields(0, 0)).toEqual({ rating: 0, reviewCount: 0 });
    expect(resolveReviewFields(null, 0)).toEqual({ rating: 0, reviewCount: 0 });
    expect(resolveReviewFields("0.0", "0")).toEqual({ rating: 0, reviewCount: 0 });
  });

  it("レビューがあればそのまま数値で返す", () => {
    expect(resolveReviewFields(4.69, 16)).toEqual({ rating: 4.69, reviewCount: 16 });
    expect(resolveReviewFields("4.5", "100")).toEqual({ rating: 4.5, reviewCount: 100 });
  });

  it("取得できなかった値は null（既存値を残す）", () => {
    expect(resolveReviewFields(undefined, undefined)).toEqual({ rating: null, reviewCount: null });
    expect(resolveReviewFields("", "")).toEqual({ rating: null, reviewCount: null });
    expect(resolveReviewFields(4.5, null)).toEqual({ rating: 4.5, reviewCount: null });
    expect(resolveReviewFields(0, 5)).toEqual({ rating: null, reviewCount: 5 });
  });

  it("記事に残っていた前の評価を 0 で上書きする", () => {
    const content = `---
title: "review test"
products:
  - rank: 1
    name: "テスト商品"
    price: 100
    rating: 4.8
    reviewCount: 55
    rakutenUrl: "https://item.rakuten.co.jp/shop/item/"
---
本文
`;
    const updated = updateProductInFrontmatter(content, "テスト商品", {
      price: 100,
      ...resolveReviewFields(null, 0),
      affiliateUrl: null,
      imageUrl: null,
      pricePerUnit: null,
    } as never);
    expect(extractProductSnapshotByRank(updated, 1)).toMatchObject({ rating: 0, reviewCount: 0 });
  });
});

describe("pickSalePriceRange", () => {
  it("販売期間外の選択肢（Min1）を使わず、販売期間中の Min2/Max2 を返す（フルールの実例）", () => {
    const r = pickSalePriceRange({ itemPriceMin1: 1600, itemPriceMin2: 5980, itemPriceMax1: 6480, itemPriceMax2: 6480 } as never);
    expect(r).toEqual({ priceMin: 5980, priceMax: 6480 });
    expect(hasVariantPriceRange(r.priceMin, r.priceMax)).toBe(true);
  });
  it("販売中の選択肢が1点なら帯にならない", () => {
    const r = pickSalePriceRange({ itemPriceMin1: 1000, itemPriceMin2: 1980, itemPriceMax2: 1980 } as never);
    expect(r).toEqual({ priceMin: 1980, priceMax: 1980 });
    expect(hasVariantPriceRange(r.priceMin, r.priceMax)).toBe(false);
  });
  it("Min2/Max2 が無ければ Min1 に戻さず null", () => {
    expect(pickSalePriceRange({ itemPriceMin1: 1600, itemPriceMax1: 6480 } as never)).toEqual({ priceMin: null, priceMax: null });
  });
  it("片方だけ有効なら、もう片方は null", () => {
    expect(pickSalePriceRange({ itemPriceMin2: 5980 })).toEqual({ priceMin: 5980, priceMax: null });
  });
  it.each([0, -100, Number.NaN, Number.POSITIVE_INFINITY, "6480", null, undefined])("正の有限数でない値 %s は null", (v) => {
    expect(pickSalePriceRange({ itemPriceMin2: v, itemPriceMax2: v })).toEqual({ priceMin: null, priceMax: null });
  });
  it("item が null/undefined なら両方 null", () => {
    expect(pickSalePriceRange(null)).toEqual({ priceMin: null, priceMax: null });
    expect(pickSalePriceRange(undefined)).toEqual({ priceMin: null, priceMax: null });
  });
  it("API に要求する項目は Min2/Max2", () => {
    expect([...RAKUTEN_PRICE_RANGE_ELEMENTS]).toEqual(["itemPriceMin2", "itemPriceMax2"]);
  });
});

describe("syncPricePerUnitWithPolicy skipNames", () => {
  const md = [
    "---",
    "products:",
    "  - rank: 1",
    "    name: \"森を守ろう トイレットペーパー シングル\"",
    "    price: 3550",
    "    capacity: \"100m×60ロール\"",
    "    pricePerUnit: \"約0.59円/m\"",
    "---",
    "本文",
    "",
  ].join("\n");

  it("skipNames に含む商品は pricePerUnit を再計算しない", () => {
    const skip = new Set(["森を守ろう トイレットペーパー シングル"]);
    const result = syncPricePerUnitWithPolicy(md, undefined, skip);
    expect(result.changed).toBe(false);
  });

  it("skipNames を渡さなければ従来どおり同期する（後方互換）", () => {
    const result = syncPricePerUnitWithPolicy(md);
    expect(typeof result.changed).toBe("boolean");
  });

  it("skipProduct predicate は rank / URL 単位で除外する", () => {
    const twoProducts = [
      "---",
      "products:",
      "  - rank: 1",
      "    name: \"同名商品\"",
      "    price: 1000",
      "    capacity: \"100mL\"",
      "    pricePerUnit: \"古い\"",
      "    rakutenUrl: \"https://item.rakuten.co.jp/shop/a/\"",
      "  - rank: 2",
      "    name: \"同名商品\"",
      "    price: 2000",
      "    capacity: \"100mL\"",
      "    pricePerUnit: \"古い\"",
      "    rakutenUrl: \"https://item.rakuten.co.jp/shop/b/\"",
      "---",
      "本文",
    ].join("\n");

    const result = syncPricePerUnitWithPolicy(twoProducts, "mL", {
      skipProduct: product => product.rank === 1 && product.rakutenUrl === "https://item.rakuten.co.jp/shop/a/",
    });

    expect(result.changed).toBe(true);
    expect(extractProductSnapshotByRank(result.content, 1)?.pricePerUnit).toBe("古い");
    expect(extractProductSnapshotByRank(result.content, 2)?.pricePerUnit).toBe("約20円/mL");
  });

  it("capacity と pricePerUnit が \"-\" の商品を壊さない", () => {
    const clearContent = md
      .replace('capacity: "100m×60ロール"', 'capacity: "-"')
      .replace('pricePerUnit: "約0.59円/m"', 'pricePerUnit: "-"');
    const result = syncPricePerUnitWithPolicy(clearContent);
    expect(result.changed).toBe(false);
    expect(result.content).toContain('capacity: "-"');
    expect(result.content).toContain('pricePerUnit: "-"');
  });
});

describe("analyzeCapacityFromItemName garbage-bag cases", () => {
  it("45Lの袋サイズより括弧内の総枚数を優先する", () => {
    const result = analyzeCapacityFromItemName(
      "TANOSEE　ゴミ袋エコノミー　乳白半透明　45L　1セット（1000枚：100枚×10パック） 【送料無料】"
    );
    expect(result.capacity).toBe("（1000枚）");
    expect(result.normalizedTotal).toEqual({ total: 1000, unit: "枚" });
    expect(result.confidence).toBe("high");
  });

  it("総枚数と内訳枚数が同じ商品を複数capacity扱いにしない", () => {
    const result = analyzeCapacityFromItemName(
      "HEIKO PP食パン袋 半斤用 300枚 (100枚×3束) 生ごみ 袋"
    );
    expect(result.capacity).toBe("300枚");
    expect(result.normalizedTotal).toEqual({ total: 300, unit: "枚" });
    expect(result.confidence).toBe("high");
  });
});

describe("analyzeCapacityFromItemName capacity review cases", () => {
  it("ニキビパッチの粒表記を複数候補扱いにしない", () => {
    const result = analyzeCapacityFromItemName(
      "【ニキビパッチ】 VT PRO CICA CLEAR SPOT PATCH 48粒 【正規品】"
    );

    expect(result.capacity).toBe("48枚");
    expect(result.normalizedTotal).toEqual({ total: 48, unit: "枚" });
    expect(result.confidence).toBe("high");
  });

  it("防カビくん煙剤のg表記を複数候補扱いにしない", () => {
    const result = analyzeCapacityFromItemName(
      "ルックプラス おふろの防カビくん煙剤 フローラルの香り 4g×3個入"
    );

    expect(result.capacity).toBe("3個");
    expect(result.normalizedTotal).toEqual({ total: 3, unit: "個" });
    expect(result.confidence).toBe("high");
  });
});

describe("isLikelySalesQuantityCapacityMisread", () => {
  it("商品名に液量・重量があるのに販売数量だけを抽出した場合は誤読扱いにする", () => {
    expect(
      isLikelySalesQuantityCapacityMisread(
        "いち髪 なめらかスムースケア シャンプー 大容量 1個 680g 2個分",
        "1個"
      )
    ).toBe(true);
  });

  it("商品名も抽出結果も販売数量のみなら誤読扱いにしない", () => {
    expect(
      isLikelySalesQuantityCapacityMisread("除菌スプレー 3個セット まとめ買い", "3個")
    ).toBe(false);
  });
});

describe("mergeExistingMeasureWithSalesQuantity", () => {
  it("既存capacityに同じ販売数量が含まれる場合はそのまま返す", () => {
    expect(mergeExistingMeasureWithSalesQuantity("420ml×10個", "10個")).toBe("420ml×10個");
  });

  it("既存の実容量を維持してAPI販売数量だけ更新する", () => {
    expect(mergeExistingMeasureWithSalesQuantity("420ml×10個", "12個")).toBe("420ml×12個");
  });

  it("販売数量の単位が違う場合は合成しない", () => {
    expect(mergeExistingMeasureWithSalesQuantity("420ml×10個", "12本")).toBeNull();
  });

  it("既存capacityに実容量がない場合は合成しない", () => {
    expect(mergeExistingMeasureWithSalesQuantity("10個", "12個")).toBeNull();
  });
});

describe("capacity kind helpers", () => {
  it("既存capacityの単品容量だけがAPI抽出された場合を判定する", () => {
    expect(isSameMeasureBaseWithExistingQuantity("355mL×12本", "355ml")).toBe(true);
    expect(isSameMeasureBaseWithExistingQuantity("500mL×6本", "500mL")).toBe(true);
    expect(isSameMeasureBaseWithExistingQuantity("355mL×12本", "360ml")).toBe(false);
    expect(isSameMeasureBaseWithExistingQuantity("355mL", "355ml")).toBe(false);
  });

  it("既存capacityのカット表記が同じ総枚数の枚表記かを判定する", () => {
    expect(isCutNotationOfSameCapacity("150カット×4ロール×4パック（2400カット）", "150枚×4ロール×4パック")).toBe(true);
    // 総枚数が違えば表記ゆれではない
    expect(isCutNotationOfSameCapacity("150カット×4ロール×4パック（2400カット）", "150枚×4ロール×2パック")).toBe(false);
    // 既存が枚表記で解析できるなら対象外（通常の差分判定に任せる）
    expect(isCutNotationOfSameCapacity("150枚×4ロール×4パック", "150枚×4ロール×4パック")).toBe(false);
    expect(isCutNotationOfSameCapacity("12ロール", "12ロール")).toBe(false);
    expect(isCutNotationOfSameCapacity("-", "150枚")).toBe(false);
  });

  it("販売数量のみのcapacityを判定する", () => {
    expect(isSalesQuantityCapacity("10個")).toBe(true);
    expect(isSalesQuantityCapacity("12本")).toBe(true);
    expect(isSalesQuantityCapacity("420mL×10個")).toBe(false);
    expect(isSalesQuantityCapacity("420mL")).toBe(false);
  });

  it("実容量を含むcapacityを判定する", () => {
    expect(hasMeasureCapacity("420mL")).toBe(true);
    expect(hasMeasureCapacity("420mL×10個")).toBe(true);
    expect(hasMeasureCapacity("10個")).toBe(false);
    expect(hasMeasureCapacity("-")).toBe(false);
  });
});

describe("removeCapacityFromProductName", () => {
  it("商品名に埋め込まれた掛け算容量を削除する", () => {
    expect(
      removeCapacityFromProductName(
        "いち髪 なめらかスムースケア シャンプー 詰め替え 660mL×2個",
        "660mL×2個（約6ヶ月分）"
      )
    ).toBe("いち髪 なめらかスムースケア シャンプー 詰め替え");
  });

  it("商品名に容量がない場合はそのまま返す", () => {
    expect(removeCapacityFromProductName("シャンプー 詰め替え", "660mL")).toBe("シャンプー 詰め替え");
  });
});

// ─── removeProductFromFrontmatter ─────────────────────────────────────────
const SINGLE_PRODUCT_FRONTMATTER = `---
title: "テスト記事"
description: "テスト"
category: test
publishedAt: 2026-01-01
products:
  - rank: 1
    name: "商品A 超特大 1200mL×2袋"
    brand: "ブランドA"
    price: 1980
    capacity: "1200mL×2袋"
    rating: 4.5
    reviewCount: 500
    features:
      - "特徴1"
    pros:
      - "メリット1"
    cons:
      - "デメリット1"
    recommendedFor: "テスト対象者"
    rakutenUrl: "https://example.com/product-a"
    imageUrl: "https://example.com/image-a.jpg"
---

本文テキスト。
`;

describe("removeProductFromFrontmatter", () => {
  it("2商品から1番目を削除すると残りが rank:1 になる", () => {
    const result = removeProductFromFrontmatter(SAMPLE_FRONTMATTER, "商品A 超特大 1200mL×2袋");
    expect(result).not.toBeNull();
    expect(result).toContain('  - rank: 1');
    expect(result).toContain('"商品B レギュラー 500g"');
    expect(result).not.toContain('"商品A 超特大 1200mL×2袋"');
    expect(result).not.toContain('  - rank: 2');
  });

  it("2商品から2番目を削除すると残りが rank:1 になる", () => {
    const result = removeProductFromFrontmatter(SAMPLE_FRONTMATTER, "商品B レギュラー 500g");
    expect(result).not.toBeNull();
    expect(result).toContain('  - rank: 1');
    expect(result).toContain('"商品A 超特大 1200mL×2袋"');
    expect(result).not.toContain('"商品B レギュラー 500g"');
    expect(result).not.toContain('  - rank: 2');
  });

  it("最後の1商品の場合は null を返す", () => {
    const result = removeProductFromFrontmatter(SINGLE_PRODUCT_FRONTMATTER, "商品A 超特大 1200mL×2袋");
    expect(result).toBeNull();
  });

  it("存在しない商品名の場合は null を返す", () => {
    const result = removeProductFromFrontmatter(SAMPLE_FRONTMATTER, "存在しない商品");
    expect(result).toBeNull();
  });

  it("3商品の中間 rank:2 を削除すると元 rank:3 が rank:2 に詰まる", () => {
    const three = `---
title: "テスト記事"
description: "テスト"
category: test
publishedAt: 2026-01-01
products:
  - rank: 1
    name: "商品A"
    price: 1000
    rakutenUrl: "https://example.com/a"
    imageUrl: "https://example.com/a.jpg"
  - rank: 2
    name: "商品B"
    price: 900
    rakutenUrl: "https://example.com/b"
    imageUrl: "https://example.com/b.jpg"
  - rank: 3
    name: "商品C"
    price: 800
    rakutenUrl: "https://example.com/c"
    imageUrl: "https://example.com/c.jpg"
---

本文テキスト。
`;
    const result = removeProductFromFrontmatter(three, "商品B");
    expect(result).not.toBeNull();
    expect(result).toContain('  - rank: 1');
    expect(result).toContain('"商品A"');
    expect(result).toContain('  - rank: 2');
    expect(result).toContain('"商品C"');
    expect(result).not.toContain('"商品B"');
    expect(result).not.toContain('  - rank: 3');
  });
});

describe("removeProductFromFrontmatterByRank", () => {
  // rakutenUrl 重複の浄化では同名の商品が2件並ぶため、rank でどちらを消すか決める必要がある
  const DUPLICATED = `---
title: "テスト記事"
description: "テスト"
category: test
publishedAt: 2026-01-01
products:
  - rank: 1
    name: "同名商品"
    price: 720
    reviewCount: 10
    rakutenUrl: "https://item.rakuten.co.jp/shop/dup/"
    imageUrl: "https://example.com/a.jpg"
  - rank: 2
    name: "同名商品"
    price: 970
    reviewCount: 0
    rakutenUrl: "https://item.rakuten.co.jp/shop/dup/"
    imageUrl: ""
  - rank: 3
    name: "別商品"
    price: 800
    reviewCount: 5
    rakutenUrl: "https://item.rakuten.co.jp/shop/other/"
    imageUrl: "https://example.com/c.jpg"
---

本文テキスト。
`;

  it("同名商品のうち rank 指定した方だけを削除し rank を詰める", () => {
    const result = removeProductFromFrontmatterByRank(DUPLICATED, 2);
    expect(result).not.toBeNull();
    expect(result).toContain("price: 720");
    expect(result).not.toContain("price: 970");
    expect(result).toContain('  - rank: 2');
    expect(result).not.toContain('  - rank: 3');
  });

  it("存在しない rank の場合は null を返す", () => {
    expect(removeProductFromFrontmatterByRank(DUPLICATED, 9)).toBeNull();
  });

  it("最後の1商品の場合は null を返す", () => {
    expect(removeProductFromFrontmatterByRank(SINGLE_PRODUCT_FRONTMATTER, 1)).toBeNull();
  });
});

// ─── reorderProductsByPricePerUnit ────────────────────────────────────────
const PPU_SAMPLE = `---
title: "テスト記事"
description: "テスト"
category: test
publishedAt: 2026-01-01
products:
  - rank: 1
    name: "商品A"
    price: 1000
    capacity: "100枚"
    pricePerUnit: "約10円/枚"
    rakutenUrl: "https://example.com/a"
    imageUrl: "https://example.com/a.jpg"
  - rank: 2
    name: "商品B"
    price: 500
    capacity: "100枚"
    pricePerUnit: "約5円/枚"
    rakutenUrl: "https://example.com/b"
    imageUrl: "https://example.com/b.jpg"
---

本文テキスト。
`;

const PPU_SORTED_SAMPLE = `---
title: "テスト記事"
description: "テスト"
category: test
publishedAt: 2026-01-01
products:
  - rank: 1
    name: "商品A"
    price: 500
    capacity: "100枚"
    pricePerUnit: "約5円/枚"
    rakutenUrl: "https://example.com/a"
    imageUrl: "https://example.com/a.jpg"
  - rank: 2
    name: "商品B"
    price: 1000
    capacity: "100枚"
    pricePerUnit: "約10円/枚"
    rakutenUrl: "https://example.com/b"
    imageUrl: "https://example.com/b.jpg"
---

本文テキスト。
`;

describe("reorderProductsByPricePerUnit", () => {
  it("安い順に並び替えて changed:true を返す", () => {
    const result = reorderProductsByPricePerUnit(PPU_SAMPLE);
    expect(result.changed).toBe(true);
    // 商品B（5円/枚）が rank:1、商品A（10円/枚）が rank:2 になる
    expect(result.content).toMatch(/- rank: 1[\s\S]*?name: "商品B"/);
    expect(result.content).toMatch(/- rank: 2[\s\S]*?name: "商品A"/);
    expect(result.log.length).toBeGreaterThan(0);
  });

  it("既に安い順の場合は changed:false を返す", () => {
    const result = reorderProductsByPricePerUnit(PPU_SORTED_SAMPLE);
    expect(result.changed).toBe(false);
    expect(result.log).toEqual([]);
  });

  it("pricePerUnit が1件以下の場合はスキップ", () => {
    const result = reorderProductsByPricePerUnit(SAMPLE_FRONTMATTER);
    expect(result.changed).toBe(false);
  });

  it("pricePerUnit が不明な商品は有効な商品より下に並び替える", () => {
    const unknownPpuSample = `---
title: "テスト記事"
description: "テスト"
category: test
publishedAt: 2026-01-01
products:
  - rank: 1
    name: "単価不明商品"
    price: 1000
    capacity: "-"
    pricePerUnit: "-"
    rakutenUrl: "https://example.com/a"
  - rank: 2
    name: "単価あり商品"
    price: 500
    capacity: "100mL"
    pricePerUnit: "約5円/mL"
    rakutenUrl: "https://example.com/b"
---`;
    const result = reorderProductsByPricePerUnit(unknownPpuSample);
    expect(result.changed).toBe(true);
    expect(result.content).toMatch(/- rank: 1[\s\S]*?name: "単価あり商品"/);
    expect(result.content).toMatch(/- rank: 2[\s\S]*?name: "単価不明商品"/);
  });

  describe("組と枚の並び替え（ティッシュ換算と手拭き用の1回分換算）", () => {
    const pairSample = `---
title: "テスト記事"
description: "テスト"
category: test
publishedAt: 2026-01-01
products:
  - rank: 1
    name: "1枚もの"
    price: 540
    capacity: "1000枚"
    pricePerUnit: "約0.54円/枚"
    rakutenUrl: "https://example.com/a"
  - rank: 2
    name: "2枚重ね"
    price: 880
    capacity: "1000組"
    pricePerUnit: "約0.88円/組"
    rakutenUrl: "https://example.com/b"
---`;

    it("既定では1組=2枚で換算する（0.88円/組 → 0.44円/枚 が先）", () => {
      const result = reorderProductsByPricePerUnit(pairSample);
      expect(result.changed).toBe(true);
      expect(result.content).toMatch(/- rank: 1[\s\S]*?name: "2枚重ね"/);
    });

    it("pairCountsAsOneUse では1組=1回分として枚と1:1で並べる", () => {
      const result = reorderProductsByPricePerUnit(pairSample, { pairCountsAsOneUse: true });
      expect(result.changed).toBe(false);
      expect(result.content).toMatch(/- rank: 1[\s\S]*?name: "1枚もの"/);
    });
  });

  it("単位が混在する場合は同一単位グループ内で並び替える", () => {
    const mixedSample = `---
title: "テスト記事"
description: "テスト"
category: test
publishedAt: 2026-01-01
products:
  - rank: 1
    name: "mL高い商品"
    price: 1000
    capacity: "100mL"
    pricePerUnit: "約10円/mL"
    reviewCount: 10
    rakutenUrl: "https://example.com/a"
  - rank: 2
    name: "枚の商品"
    price: 300
    capacity: "100枚"
    pricePerUnit: "約3円/枚"
    reviewCount: 100
    rakutenUrl: "https://example.com/b"
  - rank: 3
    name: "mL安い商品"
    price: 500
    capacity: "100mL"
    pricePerUnit: "約5円/mL"
    reviewCount: 20
    rakutenUrl: "https://example.com/c"
---`;
    const result = reorderProductsByPricePerUnit(mixedSample);
    expect(result.changed).toBe(true);
    expect(result.content).toMatch(/- rank: 1[\s\S]*?name: "mL安い商品"/);
    expect(result.content).toMatch(/- rank: 2[\s\S]*?name: "mL高い商品"/);
    expect(result.content).toMatch(/- rank: 3[\s\S]*?name: "枚の商品"/);
  });

  it("換算できる単位は同一グループとしてコスパ比較する", () => {
    const convertibleSample = `---
title: "テスト記事"
description: "テスト"
category: test
publishedAt: 2026-01-01
products:
  - rank: 1
    name: "1L商品"
    price: 1200
    capacity: "1L"
    pricePerUnit: "約1200円/L"
    rakutenUrl: "https://example.com/a"
  - rank: 2
    name: "mL商品"
    price: 1500
    capacity: "1000mL"
    pricePerUnit: "約1.5円/mL"
    rakutenUrl: "https://example.com/b"
---`;
    const result = reorderProductsByPricePerUnit(convertibleSample);
    expect(result.changed).toBe(false);
  });

  it("グループ内商品数が多いグループを上位にする", () => {
    const groupSizeSample = `---
title: "テスト記事"
description: "テスト"
category: test
publishedAt: 2026-01-01
products:
  - rank: 1
    name: "枚商品"
    price: 100
    pricePerUnit: "約1円/枚"
    rakutenUrl: "https://example.com/a"
  - rank: 2
    name: "mL商品1"
    price: 300
    pricePerUnit: "約3円/mL"
    rakutenUrl: "https://example.com/b"
  - rank: 3
    name: "mL商品2"
    price: 200
    pricePerUnit: "約2円/mL"
    rakutenUrl: "https://example.com/c"
---`;
    const result = reorderProductsByPricePerUnit(groupSizeSample);
    expect(result.changed).toBe(true);
    expect(result.content).toMatch(/- rank: 1[\s\S]*?name: "mL商品2"/);
    expect(result.content).toMatch(/- rank: 2[\s\S]*?name: "mL商品1"/);
    expect(result.content).toMatch(/- rank: 3[\s\S]*?name: "枚商品"/);
  });

  it("グループ数が同じ場合はレビュー数、レビューが比較できない場合は次順位で比較する", () => {
    const reviewSample = `---
title: "テスト記事"
description: "テスト"
category: test
publishedAt: 2026-01-01
products:
  - rank: 1
    name: "mL1位"
    price: 100
    pricePerUnit: "約1円/mL"
    reviewCount: 1000
    rakutenUrl: "https://example.com/c"
  - rank: 2
    name: "mL2位"
    price: 200
    pricePerUnit: "約2円/mL"
    reviewCount: 100
    rakutenUrl: "https://example.com/d"
  - rank: 3
    name: "枚1位"
    price: 100
    pricePerUnit: "約1円/枚"
    rakutenUrl: "https://example.com/a"
  - rank: 4
    name: "枚2位"
    price: 200
    pricePerUnit: "約2円/枚"
    reviewCount: 500
    rakutenUrl: "https://example.com/b"
---`;
    const result = reorderProductsByPricePerUnit(reviewSample);
    expect(result.changed).toBe(true);
    expect(result.content).toMatch(/- rank: 1[\s\S]*?name: "枚1位"/);
    expect(result.content).toMatch(/- rank: 2[\s\S]*?name: "枚2位"/);
  });

  it("レビュー数で比較できない場合はグループ内1位商品の価格が安い順にする", () => {
    const priceSample = `---
title: "テスト記事"
description: "テスト"
category: test
publishedAt: 2026-01-01
products:
  - rank: 1
    name: "高い枚商品"
    price: 1000
    pricePerUnit: "約1円/枚"
    rakutenUrl: "https://example.com/a"
  - rank: 2
    name: "安いmL商品"
    price: 500
    pricePerUnit: "約1円/mL"
    rakutenUrl: "https://example.com/b"
---`;
    const result = reorderProductsByPricePerUnit(priceSample);
    expect(result.changed).toBe(true);
    expect(result.content).toMatch(/- rank: 1[\s\S]*?name: "安いmL商品"/);
  });

  it("商品が1件の場合はスキップ", () => {
    const result = reorderProductsByPricePerUnit(SINGLE_PRODUCT_FRONTMATTER);
    expect(result.changed).toBe(false);
  });
});

// ─── limitProductsByRank / syncTitleProductCount ──────────────────────────
describe("limitProductsByRank", () => {
  it("rank上限を超える商品を削除し、残りのrankを振り直す", () => {
    const content = `---
title: "おすすめ12選"
products:
  - rank: 1
    name: "商品1"
    rakutenUrl: "https://example.com/1"
  - rank: 2
    name: "商品2"
    rakutenUrl: "https://example.com/2"
  - rank: 11
    name: "商品11"
    rakutenUrl: "https://example.com/11"
  - rank: 12
    name: "商品12"
    rakutenUrl: "https://example.com/12"
---
本文
`;

    const result = limitProductsByRank(content, 10);

    expect(result.changed).toBe(true);
    expect(result.removed).toBe(2);
    expect(result.removedProducts).toEqual([
      {
        rank: 11,
        name: "商品11",
        capacity: null,
        reviewCount: null,
        rakutenUrl: "https://example.com/11",
      },
      {
        rank: 12,
        name: "商品12",
        capacity: null,
        reviewCount: null,
        rakutenUrl: "https://example.com/12",
      },
    ]);
    expect(result.content).toContain('name: "商品1"');
    expect(result.content).toContain('name: "商品2"');
    expect(result.content).not.toContain('name: "商品11"');
    expect(result.content).not.toContain('name: "商品12"');
    expect(result.content).toMatch(/- rank: 1[\s\S]*?name: "商品1"/);
    expect(result.content).toMatch(/- rank: 2[\s\S]*?name: "商品2"/);
    expect(result.log[0]).toContain("rank 11位以下を2件削除");
  });

  it("上限内の商品だけなら変更しない", () => {
    const result = limitProductsByRank(SAMPLE_FRONTMATTER, 10);
    expect(result.changed).toBe(false);
    expect(result.removed).toBe(0);
    expect(result.content).toBe(SAMPLE_FRONTMATTER);
  });
});

describe("syncTitleProductCount", () => {
  it("titleのN選を実際の商品数に合わせる", () => {
    const content = `---
title: "歯磨き粉おすすめ4選"
products:
  - rank: 1
    name: "商品1"
  - rank: 2
    name: "商品2"
  - rank: 3
    name: "商品3"
---
本文
`;

    const result = syncTitleProductCount(content);

    expect(result.changed).toBe(true);
    expect(result.before).toBe("歯磨き粉おすすめ4選");
    expect(result.after).toBe("歯磨き粉おすすめ3選");
    expect(result.content).toContain('title: "歯磨き粉おすすめ3選"');
  });

  it("全角数字のN選も更新する", () => {
    const content = `---
title: "おすすめ８選"
products:
  - rank: 1
    name: "商品1"
  - rank: 2
    name: "商品2"
---
本文
`;

    const result = syncTitleProductCount(content);

    expect(result.changed).toBe(true);
    expect(result.after).toBe("おすすめ2選");
  });

  it("N選がないtitleは変更しない", () => {
    const result = syncTitleProductCount(SAMPLE_FRONTMATTER);
    expect(result.changed).toBe(false);
    expect(result.content).toBe(SAMPLE_FRONTMATTER);
  });

  it("descriptionのN選も実際の商品数に合わせる", () => {
    const content = `---
title: "歯磨き粉おすすめ4選"
description: "人気4選を徹底比較"
products:
  - rank: 1
    name: "商品1"
  - rank: 2
    name: "商品2"
  - rank: 3
    name: "商品3"
---
本文
`;
    const result = syncTitleProductCount(content);

    expect(result.changed).toBe(true);
    expect(result.after).toBe("歯磨き粉おすすめ3選");
    expect(result.descAfter).toBe("人気3選を徹底比較");
    expect(result.content).toContain('description: "人気3選を徹底比較"');
  });

  it("descriptionにN選がなければdescriptionは変更しない", () => {
    const content = `---
title: "歯磨き粉おすすめ4選"
description: "コスパで選ぶ歯磨き粉ガイド"
products:
  - rank: 1
    name: "商品1"
  - rank: 2
    name: "商品2"
---
本文
`;
    const result = syncTitleProductCount(content);

    expect(result.changed).toBe(true);
    expect(result.after).toBe("歯磨き粉おすすめ2選");
    expect(result.descBefore).toBe(result.descAfter);
    expect(result.content).toContain('description: "コスパで選ぶ歯磨き粉ガイド"');
  });

  it("descriptionのN商品・N製品も実際の商品数に合わせる", () => {
    const content = `---
title: "鍋おすすめ比較3選"
description: "人気4商品と話題の11製品を比較"
products:
  - rank: 1
    name: "商品1"
  - rank: 2
    name: "商品2"
  - rank: 3
    name: "商品3"
---
本文
`;
    const result = syncTitleProductCount(content);

    expect(result.changed).toBe(true);
    expect(result.descAfter).toBe("人気3商品と話題の3製品を比較");
  });

  it("1商品あたりのような単価表現は変更しない", () => {
    const content = `---
title: "洗剤の比較"
description: "1商品あたりの単価で比較"
products:
  - rank: 1
    name: "商品1"
  - rank: 2
    name: "商品2"
---
本文
`;
    const result = syncTitleProductCount(content);

    expect(result.changed).toBe(false);
    expect(result.content).toBe(content);
  });
});

// ─── updateUpdatedAt ──────────────────────────────────────────────────────
const UPDATED_AT_SAMPLE = `---
title: "テスト記事"
publishedAt: 2026-04-01
updatedAt: 2026-04-01
---
本文`;

describe("updateUpdatedAt", () => {
  it("既存の updatedAt を指定日付で置換する", () => {
    const result = updateUpdatedAt(UPDATED_AT_SAMPLE, "2026-05-06");
    expect(result).toContain('updatedAt: "2026-05-06"');
    expect(result).not.toContain("updatedAt: 2026-04-01");
  });

  it("引用符付きの既存 updatedAt も引用符付きで置換する", () => {
    const quoted = UPDATED_AT_SAMPLE.replace("updatedAt: 2026-04-01", 'updatedAt: "2026-04-01"');
    const result = updateUpdatedAt(quoted, "2026-05-06");
    expect(result).toContain('updatedAt: "2026-05-06"');
    expect(result).not.toContain('updatedAt: "2026-04-01"');
  });

  it("updatedAt がない場合は publishedAt の直後に挿入する", () => {
    const noUpdatedAt = UPDATED_AT_SAMPLE.replace("\nupdatedAt: 2026-04-01", "");
    const result = updateUpdatedAt(noUpdatedAt, "2026-05-06");
    expect(result).toContain('publishedAt: 2026-04-01\nupdatedAt: "2026-05-06"');
  });

  it("publishedAt も updatedAt もない場合でも updatedAt を追加する", () => {
    const minimal = `---\ntitle: "テスト"\n---\n本文`;
    const result = updateUpdatedAt(minimal, "2026-05-06");
    expect(result).toContain('updatedAt: "2026-05-06"');
  });

  it("本文部分は変更されない", () => {
    const result = updateUpdatedAt(UPDATED_AT_SAMPLE, "2026-05-06");
    expect(result).toContain("本文");
  });
});

// ─── calcPricePerUnit ─────────────────────────────────────────────────────
describe("calcPricePerUnit", () => {
  it("括弧付き容量から単価を計算する（小数1桁）", () => {
    expect(calcPricePerUnit(7480, "60枚×48個（2,880枚）")).toBe("約2.6円/枚");
  });

  it("小パック商品の単価を計算する", () => {
    expect(calcPricePerUnit(250, "30枚（携帯用）")).toBe("約8.3円/枚");
  });

  it("詰め替えパックの単価を計算する", () => {
    expect(calcPricePerUnit(1097, "70枚×3個（210枚）")).toBe("約5.2円/枚");
  });

  it("複数セットの単価を計算する", () => {
    expect(calcPricePerUnit(5269, "43枚×8個×4セット（1,376枚）")).toBe("約3.8円/枚");
  });

  it("1円未満の単価は小数2桁で表示する", () => {
    expect(calcPricePerUnit(217, "30枚×10個（300枚）")).toBe("約0.72円/枚");
  });

  it("10円以上の単価は整数で表示する", () => {
    expect(calcPricePerUnit(1500, "50枚")).toBe("約30円/枚");
  });

  it("組×個 のソフトパックを 円/組 で計算する", () => {
    expect(calcPricePerUnit(6480, "200組×80個")).toBe("約0.41円/組");
  });

  it("組×箱 を 円/組 で計算する", () => {
    expect(calcPricePerUnit(420, "150組×5箱（750組）")).toBe("約0.56円/組");
  });

  it("targetUnit=組 のとき枚表記の箱ティッシュを1組=2枚で組換算する", () => {
    // 400枚（200組）×60箱 → 24000枚 → 12000組、4999/12000≒0.42円/組
    expect(calcPricePerUnit(4999, "400枚（200組）×60箱", "組")).toBe("約0.42円/組");
  });

  it("targetUnit=組 でも枚/組データがない容量は元単位を保つ", () => {
    expect(calcPricePerUnit(1210, "3箱", "組")).toBe("約403円/箱");
  });

  it("小数容量から単価を計算する（5.26kg）", () => {
    expect(calcPricePerUnit(3425, "5.26kg")).toBe("約651円/kg");
  });

  it("小数基底量の掛け算容量から単価を計算する（1.5L×2本）", () => {
    expect(calcPricePerUnit(900, "1.5L×2本")).toBe("約300円/L");
  });

  it("解析できない容量は null を返す", () => {
    expect(calcPricePerUnit(1000, "詰め替え用")).toBeNull();
  });

  it("price 0 は単価を計算しない", () => {
    expect(calcPricePerUnit(0, "10枚")).toBeNull();
  });

  it("targetUnit=mL 指定で L→mL に変換する", () => {
    expect(calcPricePerUnit(900, "1.5L×2本", "mL")).toBe("約0.30円/mL");
  });

  it("targetUnit=g 指定で kg→g に変換する", () => {
    expect(calcPricePerUnit(3425, "5.26kg", "g")).toBe("約0.65円/g");
  });

  it("targetUnit 未指定では L のまま変換しない（対象外記事への影響なし）", () => {
    expect(calcPricePerUnit(900, "1.5L×2本")).toBe("約300円/L");
  });

  it("targetUnit 未指定では kg のまま変換しない（対象外記事への影響なし）", () => {
    expect(calcPricePerUnit(3425, "5.26kg")).toBe("約651円/kg");
  });

  it("targetUnit=mL で元が mL の場合は変化しない", () => {
    expect(calcPricePerUnit(500, "1260mL", "mL")).toBe("約0.40円/mL");
  });

  it("targetUnit=g で元が g の場合は変化しない", () => {
    expect(calcPricePerUnit(1000, "1100g", "g")).toBe("約0.91円/g");
  });
});

// ─── getArticleTargetUnit ─────────────────────────────────────────────────────

describe("getArticleTargetUnit", () => {
  it("登録済み slug は対応する targetUnit を返す", () => {
    expect(getArticleTargetUnit("fabric-softener-comparison")).toBe("mL");
    expect(getArticleTargetUnit("laundry-detergent-comparison")).toBe("g");
  });

  it("未登録 slug は undefined を返す", () => {
    expect(getArticleTargetUnit("toilet-paper-comparison")).toBeUndefined();
    expect(getArticleTargetUnit("")).toBeUndefined();
  });
});

// ─── fixNameCapacityConflicts ─────────────────────────────────────────────

const CONFLICT_SAMPLE = `---
title: "テスト記事"
description: "テスト"
category: test
publishedAt: 2026-01-01
products:
  - rank: 1
    name: "ビオレ 素肌つるるんクレンジングウォーター 300mL"
    brand: "花王"
    price: 6263
    capacity: "290mL"
    rating: 4.4
    reviewCount: 800
    features:
      - "特徴1"
    pros:
      - "メリット1"
    cons:
      - "デメリット1"
    recommendedFor: "ライトメイクの方"
    rakutenUrl: "https://example.com/biore"
    imageUrl: "https://example.com/biore.jpg"
---
本文。
`;

describe("fixNameCapacityConflicts", () => {
  it("name の埋め込み容量が capacity と食い違う場合に capacity の値で置換する", () => {
    const result = fixNameCapacityConflicts(CONFLICT_SAMPLE);
    expect(result.changed).toBe(true);
    expect(result.content).toContain('"ビオレ 素肌つるるんクレンジングウォーター 290mL"');
    expect(result.content).not.toContain("300mL");
    expect(result.log).toHaveLength(1);
    expect(result.log[0]).toContain("rank 1");
    expect(result.log[0]).toContain("300mL");
    expect(result.log[0]).toContain("290mL");
  });

  it("name の埋め込み容量が capacity と完全一致する場合はスキップする", () => {
    const content = CONFLICT_SAMPLE.replace('capacity: "290mL"', 'capacity: "300mL"');
    const result = fixNameCapacityConflicts(content);
    expect(result.changed).toBe(false);
    expect(result.log).toHaveLength(0);
    expect(result.content).toBe(content);
  });

  it("name に埋め込まれた容量が × を含む複合表記の場合はスキップする", () => {
    const content = CONFLICT_SAMPLE
      .replace('"ビオレ 素肌つるるんクレンジングウォーター 300mL"', '"商品X 300mL×2個 詰め替えセット"');
    const result = fixNameCapacityConflicts(content);
    expect(result.changed).toBe(false);
    expect(result.content).toBe(content);
  });

  it("capacity 側が複合表記（×を含む）の場合は name へ注入しない", () => {
    const content = CONFLICT_SAMPLE
      .replace('"ビオレ 素肌つるるんクレンジングウォーター 300mL"', '"ノーマット 取替えボトル 60日用 無香料"')
      .replace('capacity: "290mL"', 'capacity: "60日用×2本（120日）"');
    const result = fixNameCapacityConflicts(content);
    expect(result.changed).toBe(false);
    expect(result.content).toBe(content);
  });

  it("ティッシュの組数注釈つき箱数をnameへ重複追加しない", () => {
    const content = CONFLICT_SAMPLE
      .replace(
        '"ビオレ 素肌つるるんクレンジングウォーター 300mL"',
        '"エリエール ティシュー 200枚（100組）×12箱"'
      )
      .replace('capacity: "290mL"', 'capacity: "200枚（100組）×12箱"');

    const result = fixNameCapacityConflicts(content);

    expect(result.changed).toBe(false);
    expect(result.content).toBe(content);
  });

  it("name の埋め込み容量と capacity の単位が異なる場合はスキップする", () => {
    const content = CONFLICT_SAMPLE.replace('capacity: "290mL"', 'capacity: "290g"');
    const result = fixNameCapacityConflicts(content);
    expect(result.changed).toBe(false);
  });

  it("name と capacity の total が同じ場合はスキップする", () => {
    const content = CONFLICT_SAMPLE
      .replace('"ビオレ 素肌つるるんクレンジングウォーター 300mL"', '"商品Y 500g 詰め替え"')
      .replace('capacity: "290mL"', 'capacity: "500g"');
    const result = fixNameCapacityConflicts(content);
    expect(result.changed).toBe(false);
  });

  it("複数商品のうち食い違いがある商品だけを修正し他は変更しない", () => {
    const multi = `---
title: "テスト記事"
description: "テスト"
category: test
publishedAt: 2026-01-01
products:
  - rank: 1
    name: "商品A 300mL ローション"
    brand: "ブランドA"
    price: 1200
    capacity: "290mL"
    rating: 4.0
    reviewCount: 100
    features:
      - "特徴1"
    pros:
      - "メリット1"
    cons:
      - "デメリット1"
    recommendedFor: "テスト"
    rakutenUrl: "https://example.com/a"
    imageUrl: "https://example.com/a.jpg"
  - rank: 2
    name: "商品B 500g クリーム"
    brand: "ブランドB"
    price: 800
    capacity: "500g"
    rating: 4.0
    reviewCount: 100
    features:
      - "特徴2"
    pros:
      - "メリット2"
    cons:
      - "デメリット2"
    recommendedFor: "テスト"
    rakutenUrl: "https://example.com/b"
    imageUrl: "https://example.com/b.jpg"
---
本文。
`;
    const result = fixNameCapacityConflicts(multi);
    expect(result.changed).toBe(true);
    expect(result.content).toContain('"商品A 290mL ローション"');
    expect(result.content).toContain('"商品B 500g クリーム"');
    expect(result.log).toHaveLength(1);
    expect(result.log[0]).toContain("rank 1");
  });

  it("name に容量表記が含まれない場合はスキップする", () => {
    const content = CONFLICT_SAMPLE
      .replace('"ビオレ 素肌つるるんクレンジングウォーター 300mL"', '"シャンプー ナチュラル ハーブの香り"');
    const result = fixNameCapacityConflicts(content);
    expect(result.changed).toBe(false);
    expect(result.content).toBe(content);
  });

  it("name に小数kg容量（例: 3.5kg）が含まれ capacity と同値の場合に蓄積置換しない", () => {
    // extractCapacityFromItemName("...3.5kg") は小数非対応で "5kg" を返すが、
    // "5kg" が "3.5kg" 内の小数末尾にある場合はスキップすべき（バグ再現防止）
    const content = CONFLICT_SAMPLE
      .replace('"ビオレ 素肌つるるんクレンジングウォーター 300mL"', '"ロイヤルカナン インドア 7+ 室内中高齢猫用 3.5kg"')
      .replace('capacity: "290mL"', 'capacity: "3.5kg"');
    const result = fixNameCapacityConflicts(content);
    expect(result.changed).toBe(false);
    expect(result.content).toBe(content);
    // 蓄積バグが起きた場合: name が "3.3.5kg" → "3.3.3.5kg" と悪化する
    expect(result.content).not.toContain("3.3.5kg");
  });

  // 2026-07-31 の送客導線点検で見つかった破損商品名の再発防止
  // fabric-softener: "…アロマフローラル 8.8.8.8.8.8.5L" / cat-food: "…カンガルー 2.2.2.7kg"
  it("小数容量の name に容量を再注入せず、繰り返し実行しても name が増殖しない", () => {
    // 破損の起点となった状態: name に "8.5L"、capacity は単位だけ揃った "5L"
    const content = CONFLICT_SAMPLE
      .replace('"ビオレ 素肌つるるんクレンジングウォーター 300mL"', '"メキシコダウニー アロマフローラル 8.5L"')
      .replace('capacity: "290mL"', 'capacity: "5L"');

    let current = content;
    for (let i = 0; i < 6; i++) {
      current = fixNameCapacityConflicts(current).content;
    }

    // capacity 側の値に一度そろえたあとは何度実行しても変化しない
    expect(current).toContain('"メキシコダウニー アロマフローラル 5L"');
    expect(current).not.toMatch(/\d(?:\.\d+){2,}/);
    expect(fixNameCapacityConflicts(current).changed).toBe(false);
  });

  it("capacity に小数容量が入っても name の小数末尾へ二重挿入しない", () => {
    // name "…5L" + capacity "8.5L" → "…8.5L"（正しい修正）で止まり、
    // その後 "8.8.5L" → "8.8.8.5L" と伸び続けないこと
    const content = CONFLICT_SAMPLE
      .replace('"ビオレ 素肌つるるんクレンジングウォーター 300mL"', '"メキシコダウニー アロマフローラル 5L"')
      .replace('capacity: "290mL"', 'capacity: "8.5L"');

    let current = content;
    for (let i = 0; i < 6; i++) {
      current = fixNameCapacityConflicts(current).content;
    }

    expect(current).toContain('"メキシコダウニー アロマフローラル 8.5L"');
    expect(current).not.toContain("8.8.5L");
    expect(fixNameCapacityConflicts(current).changed).toBe(false);
  });

  it("kg の小数容量でも繰り返し挿入しない（cat-food の破損再現）", () => {
    const content = CONFLICT_SAMPLE
      .replace('"ビオレ 素肌つるるんクレンジングウォーター 300mL"', '"キアオラ キャットフード カンガルー 7kg"')
      .replace('capacity: "290mL"', 'capacity: "2.7kg"');

    let current = content;
    for (let i = 0; i < 4; i++) {
      current = fixNameCapacityConflicts(current).content;
    }

    expect(current).toContain('"キアオラ キャットフード カンガルー 2.7kg"');
    expect(current).not.toContain("2.2.7kg");
    expect(current).not.toContain("2.2.2.7kg");
  });

  it("すでに破損している name（8.8.8.8.8.8.5L）をさらに悪化させない", () => {
    const content = CONFLICT_SAMPLE
      .replace('"ビオレ 素肌つるるんクレンジングウォーター 300mL"', '"メキシコダウニー アロマフローラル 8.8.8.8.8.8.5L"')
      .replace('capacity: "290mL"', 'capacity: "8.5L"');

    const result = fixNameCapacityConflicts(content);

    expect(result.changed).toBe(false);
    expect(result.content).toBe(content);
  });

  it("修正が発生する場合でも2回目の実行では変化しない（冪等）", () => {
    const first = fixNameCapacityConflicts(CONFLICT_SAMPLE);
    expect(first.changed).toBe(true);

    const second = fixNameCapacityConflicts(first.content);
    expect(second.changed).toBe(false);
    expect(second.content).toBe(first.content);
  });
});

describe("replaceCapacityInProductName", () => {
  it("数値の境界が揃っていれば容量を置換する", () => {
    expect(
      replaceCapacityInProductName("ビオレ クレンジングウォーター 300mL", "300mL", "290mL")
    ).toBe("ビオレ クレンジングウォーター 290mL");
  });

  it("小数の末尾に一致する容量トークンには注入しない", () => {
    // "8.5L" 内の "5L" を "8.5L" に置換すると "8.8.5L" になる（多重挿入の起点）
    expect(
      replaceCapacityInProductName("メキシコダウニー アロマフローラル 8.5L", "5L", "8.5L")
    ).toBeNull();
    expect(
      replaceCapacityInProductName("キアオラ キャットフード カンガルー 2.7kg", "7kg", "2.7kg")
    ).toBeNull();
  });

  it("数値の途中で切れる位置には注入しない", () => {
    // "120個" の後半 "20個" を置換すると "1" + "24個" = "124個" になってしまう
    expect(replaceCapacityInProductName("商品 120個入", "20個", "24個")).toBeNull();
  });

  it("置換結果は capacity と同値に解析できる（冪等性の担保）", () => {
    const replaced = replaceCapacityInProductName("商品A 300mL ローション", "300mL", "290mL");
    expect(replaced).toBe("商品A 290mL ローション");
    expect(extractCapacityFromItemName(replaced!)).toBe("290mL");
    // 2回目は embeddedCapacity === capacity となり置換対象にならない
    expect(replaceCapacityInProductName(replaced!, "290mL", "290mL")).toBeNull();
  });

  it("embeddedCapacity と capacity が同じ場合は null を返す", () => {
    expect(replaceCapacityInProductName("商品 300mL", "300mL", "300mL")).toBeNull();
  });

  it("name に容量トークンが存在しない場合は null を返す", () => {
    expect(replaceCapacityInProductName("商品 ラージサイズ", "300mL", "290mL")).toBeNull();
  });
});

describe("analyzeCapacityFromItemName", () => {
  it("treats a single measurable capacity as high confidence", () => {
    const result = analyzeCapacityFromItemName("Sample 500mL");
    expect(result.capacity).toBe("500mL");
    expect(result.confidence).toBe("high");
    expect(result.shouldAutoUpdate).toBe(true);
  });

  it("treats a multiplier capacity as high confidence", () => {
    const result = analyzeCapacityFromItemName("Sample 400mL*3");
    expect(result.capacity).toBe("400mL×3");
    expect(result.confidence).toBe("high");
    expect(result.shouldAutoUpdate).toBe(true);
  });

  it("treats a simple count unit as high confidence", () => {
    const result = analyzeCapacityFromItemName("Sample 30枚");
    expect(result.capacity).toBe("30枚");
    expect(result.confidence).toBe("high");
    expect(result.shouldAutoUpdate).toBe(true);
  });

  it("treats multiple measurable capacities as low confidence", () => {
    const result = analyzeCapacityFromItemName("Sample 500mL 250mL 選べる");
    expect(result.confidence).toBe("low");
    expect(result.shouldAutoUpdate).toBe(false);
  });

  it("treats item names without parseable capacity as low confidence", () => {
    const result = analyzeCapacityFromItemName("Sample 本体+詰替");
    expect(result.capacity).toBeNull();
    expect(result.confidence).toBe("low");
    expect(result.shouldAutoUpdate).toBe(false);
  });
});

// ─── updateProductInFrontmatter - Yahoo offer 保持 ────────────────────────
describe("updateProductInFrontmatter - Yahoo offer 保持", () => {
  const CONTENT_WITH_YAHOO = `---
title: "テスト記事"
description: "説明"
category: test-category
publishedAt: 2026-04-01
products:
  - rank: 1
    name: "商品A"
    brand: "ブランドA"
    price: 5000
    capacity: "100m×60ロール"
    pricePerUnit: "約0.83円/m"
    features:
      - "特徴1"
    pros:
      - "メリット1"
    cons:
      - "デメリット1"
    recommendedFor: "テスト対象者"
    rakutenUrl: "https://hb.afl.rakuten.co.jp/example/"
    imageUrl: "https://example.com/image.jpg"
    offers:
      - provider: "yahoo"
        label: "Yahoo!"
        price: 5100
        url: "https://store.shopping.yahoo.co.jp/example/item.html"
        available: true
        matchStatus: "matched"
        updatedAt: "2026-05-18"
---
本文
`;

  it("price 更新時に offers[] が保持される", () => {
    const updated = updateProductInFrontmatter(CONTENT_WITH_YAHOO, "商品A", {
      price: 4800,
      rating: null,
      reviewCount: null,
      affiliateUrl: null,
      imageUrl: null,
    });
    expect(updated).toContain('"yahoo"');
    expect(updated).toContain('"matched"');
    expect(updated).toContain("store.shopping.yahoo.co.jp");
  });

  it("imageUrl 更新時に offers[] が保持される", () => {
    const updated = updateProductInFrontmatter(CONTENT_WITH_YAHOO, "商品A", {
      price: null,
      rating: null,
      reviewCount: null,
      affiliateUrl: null,
      imageUrl: "https://example.com/new-image.jpg",
    });
    expect(updated).toContain('"yahoo"');
    expect(updated).toContain("store.shopping.yahoo.co.jp");
    expect(updated).toContain("new-image.jpg");
  });

  it("newCapacity 更新時に offers[] が保持される", () => {
    const updated = updateProductInFrontmatter(CONTENT_WITH_YAHOO, "商品A", {
      price: null,
      rating: null,
      reviewCount: null,
      affiliateUrl: null,
      imageUrl: null,
      newCapacity: "100m×48ロール",
    });
    expect(updated).toContain('"yahoo"');
    expect(updated).toContain('"matched"');
    expect(updated).toContain("100m×48ロール");
  });
});

// ─── extractArticleType ──────────────────────────────────────────────────────
describe("extractArticleType", () => {
  it("articleType: comparison の記事は 'comparison' を返す", () => {
    const content = `---
title: "比較記事"
publishedAt: 2026-04-01
articleType: comparison
---
`;
    expect(extractArticleType(content)).toBe("comparison");
  });

  it("articleType: review の記事は 'review' を返す", () => {
    const content = `---
title: "レビュー記事"
publishedAt: 2026-04-01
articleType: review
---
`;
    expect(extractArticleType(content)).toBe("review");
  });

  it("articleType が未指定の場合は 'comparison' を返す（後方互換）", () => {
    const content = `---
title: "旧フォーマット記事"
publishedAt: 2026-04-01
---
`;
    expect(extractArticleType(content)).toBe("comparison");
  });

  it("フロントマターがない場合は 'comparison' を返す", () => {
    expect(extractArticleType("本文のみ")).toBe("comparison");
  });

  it("未知の articleType 値は 'comparison' にフォールバックする", () => {
    const content = `---
title: "記事"
publishedAt: 2026-04-01
articleType: unknown-type
---
`;
    expect(extractArticleType(content)).toBe("comparison");
  });
});

// ─── isRankedArticle ─────────────────────────────────────────────────────────
describe("isRankedArticle", () => {
  const article = (ranking?: string) => `---
title: "記事"
articleType: comparison
${ranking ? `ranking: ${ranking}` : ""}
---
`;

  it("ranking 未指定は順位あり（後方互換）", () => {
    expect(isRankedArticle(article())).toBe(true);
  });

  it("ranking: false は順位なしのハブ記事", () => {
    expect(isRankedArticle(article("false"))).toBe(false);
  });

  it("ranking: true は順位あり", () => {
    expect(isRankedArticle(article("true"))).toBe(true);
  });
});

// ─── isProductManagedArticle ─────────────────────────────────────────────────
describe("isProductManagedArticle", () => {
  const article = (articleType?: string) => `---
title: "記事"
publishedAt: 2026-04-01
${articleType ? `articleType: ${articleType}` : ""}
---
`;

  it("articleType: comparison は楽天API更新の対象", () => {
    expect(isProductManagedArticle(article("comparison"))).toBe(true);
  });

  it("articleType: review は楽天API更新の対象（商品情報を持つため）", () => {
    expect(isProductManagedArticle(article("review"))).toBe(true);
  });

  it("articleType: service は対象外（products[] を持たない）", () => {
    expect(isProductManagedArticle(article("service"))).toBe(false);
  });

  it("articleType 未指定の既存記事は対象（後方互換）", () => {
    expect(isProductManagedArticle(article())).toBe(true);
  });

  it("クオート付きの articleType: \"service\" も対象外にする", () => {
    expect(isProductManagedArticle(article('"service"'))).toBe(false);
  });

  it("フロントマターがない場合は対象として扱う", () => {
    expect(isProductManagedArticle("本文のみ")).toBe(true);
  });
});


describe("syncPricePerUnitWithPolicy", () => {
  const article = (capacity: string, ppu: string) => `---
title: "t"
description: "d"
category: "tissue-paper"
articleType: "comparison"
products:
  - rank: 1
    name: "テスト商品"
    brand: "b"
    price: 6146
    capacity: "${capacity}"
    pricePerUnit: "${ppu}"
    features: []
    pros: []
    cons: []
    recommendedFor: "r"
    rakutenUrl: "https://item.rakuten.co.jp/x/y/"
---
本文`;

  it("preferUnit=組 で枚表記の単価を組へ補正する", () => {
    const result = syncPricePerUnitWithPolicy(article("360枚（180組）×60箱", "約0.28円/枚"), "組");
    expect(result.changed).toBe(true);
    expect(result.content).toContain('pricePerUnit: "約0.57円/組"');
  });

  it("既に正しい単価は変更しない", () => {
    const result = syncPricePerUnitWithPolicy(article("360枚（180組）×60箱", "約0.57円/組"), "組");
    expect(result.changed).toBe(false);
  });

  it("解析不能な容量は既存値を保持する", () => {
    const result = syncPricePerUnitWithPolicy(article("3箱", "要更新"), "組");
    expect(result.changed).toBe(true);
    expect(result.content).toContain('pricePerUnit: "約2049円/箱"');
  });
});

// 2026-08-28 capacity review（reports/capacity-review-2026-08-28.md）で見つかった誤抽出パターン
describe("商品名ノイズの容量誤抽出（2026-08-28 review）", () => {
  it("全角ピリオドの小数を総量として読む", () => {
    expect(
      extractCapacityFromItemName("シナジートレーディング メキシコ ダウニーアロマフローラル2．8LBL")
    ).toBe("2.8L");
  });

  it("増量パック \"12＋4本\" を合算する", () => {
    expect(
      extractCapacityFromItemName("富士通 アルカリ乾電池 プレミアムS 単3形 12＋4本 LR6PS 12S＋4")
    ).toBe("16本");
  });

  it("メール便の同梱可能数を容量にしない", () => {
    expect(
      extractCapacityFromItemName("水だけでスッキリ！激落ちくん　5個まで1通のメール便可 メラミンスポンジ")
    ).toBeNull();
  });

  it("（メール便N点まで）を除いて本体容量を取る", () => {
    expect(
      extractCapacityFromItemName(
        "REACH リーチ／デンタルフロス 55ヤード(50.2m)×6個入り ワックス・ノンフレーバー（メール便3点まで）"
      )
    ).toBe("50.2m×6個");
  });

  it("「N本購入→もう1本プレゼント」を容量にしない", () => {
    expect(
      extractCapacityFromItemName("＼2本購入→もう1本プレゼント／ 歯磨き粉【薬用 しろえ 歯磨きジェル 50g】")
    ).toBe("50g");
  });

  it("おまけ・付属品の数量を容量にしない", () => {
    expect(
      extractCapacityFromItemName(
        "[TOKAIZ] 洗面台 排水口 ゴミ受け ヘアキャッチャー 排水口ネット100枚付き SUS304ステンレス"
      )
    ).toBeNull();
    expect(
      extractCapacityFromItemName(
        "ラロッシュポゼ BBクリーム UVイデアXL プロテクションBB 数量限定 ミニ洗顔ソープ2個 付き 日焼け止め"
      )
    ).toBeNull();
  });

  it("カミソリの \"N枚刃\" は販売数量ではない", () => {
    expect(
      extractCapacityFromItemName("ジレット マッハシンスリー ターボ 替刃 8コ入り （カミソリ 3枚刃 替え刃）")
    ).toBe("8個");
  });

  it("単位を末尾にまとめた列挙（\"1 5 10 枚\"）を選択式として扱う", () => {
    expect(
      isSalesQuantityVariantItemName("エアコン用フィルター ペタッとキャッチ SE315-1W 38 × 80cm 1 5 10 枚")
    ).toBe(true);
    // 総量＋内訳（列挙ではない）は変種扱いしない
    expect(isSalesQuantityVariantItemName("スコッティ ティッシュペーパー 200組 5箱 12パック")).toBe(false);
  });
});

// ─── 価格帯（選択式）商品の帯記録 ─────────────────────────────────────────
describe("priceMax（選択式出品の上限価格）", () => {
  const variantMd = [
    "---",
    "products:",
    "  - rank: 1",
    '    name: "商品A"',
    "    price: 1000",
    '    capacity: "100mL"',
    '    pricePerUnit: "約10円/mL"',
    '    rakutenUrl: "https://item.rakuten.co.jp/shop/a/"',
    "  - rank: 2",
    '    name: "商品B"',
    "    price: 2000",
    '    capacity: "100mL"',
    '    pricePerUnit: "約20円/mL"',
    '    rakutenUrl: "https://item.rakuten.co.jp/shop/b/"',
    "---",
    "本文",
  ].join("\n");

  const noUpdates = {
    price: null,
    rating: null,
    reviewCount: null,
    affiliateUrl: null,
    imageUrl: null,
  };

  it("updateProductInFrontmatter: priceMax を書き込み pricePerUnit を消す", () => {
    const result = updateProductInFrontmatter(variantMd, "商品A", {
      ...noUpdates,
      price: 1000,
      priceMax: 9800,
    });
    const snap = extractProductSnapshot(result, "商品A");
    expect(snap?.priceMax).toBe(9800);
    expect(snap?.pricePerUnit).toBeNull();
    // 他商品は触らない
    expect(extractProductSnapshot(result, "商品B")?.pricePerUnit).toBe("約20円/mL");
  });

  it("updateProductInFrontmatter: clearVariantPrice で priceMax が消える", () => {
    const withMax = updateProductInFrontmatter(variantMd, "商品A", { ...noUpdates, priceMax: 9800 });
    const cleared = updateProductInFrontmatter(withMax, "商品A", { ...noUpdates, clearVariantPrice: true });
    expect(cleared).not.toContain("priceMax");
    expect(extractProductSnapshot(cleared, "商品A")?.priceMax).toBeNull();
  });

  it("updateProductInFrontmatterByRank: 同じ分岐が効く", () => {
    const result = updateProductInFrontmatterByRank(variantMd, 1, {
      ...noUpdates,
      price: 1000,
      priceMax: 9800,
    });
    expect(result.changed).toBe(true);
    const snap = extractProductSnapshotByRank(result.content, 1);
    expect(snap?.priceMax).toBe(9800);
    expect(snap?.pricePerUnit).toBeNull();

    const cleared = updateProductInFrontmatterByRank(result.content, 1, {
      ...noUpdates,
      clearVariantPrice: true,
    });
    expect(extractProductSnapshotByRank(cleared.content, 1)?.priceMax).toBeNull();
  });

  it("extractProductSnapshot / ...ByRank が priceMax を返す（未設定は null）", () => {
    const withMax = updateProductInFrontmatter(variantMd, "商品A", { ...noUpdates, priceMax: 9800 });
    expect(extractProductSnapshot(withMax, "商品A")?.priceMax).toBe(9800);
    expect(extractProductSnapshotByRank(withMax, 1)?.priceMax).toBe(9800);
    expect(extractProductSnapshot(withMax, "商品B")?.priceMax).toBeNull();
    expect(extractProductSnapshotByRank(withMax, 2)?.priceMax).toBeNull();
  });

  it("syncPricePerUnitWithPolicy に渡る snapshot に priceMax が入っている", () => {
    const withMax = updateProductInFrontmatter(variantMd, "商品A", { ...noUpdates, priceMax: 9800 });
    const seen: (number | null)[] = [];
    syncPricePerUnitWithPolicy(withMax, "mL", {
      skipProduct: product => {
        seen.push(product.priceMax);
        return false;
      },
    });
    expect(seen).toEqual([9800, null]);
  });

  it("skipProduct: p => p.priceMax != null で単価が復活しない", () => {
    const withMax = updateProductInFrontmatter(variantMd, "商品A", { ...noUpdates, priceMax: 9800 });
    const result = syncPricePerUnitWithPolicy(withMax, "mL", {
      skipProduct: product => product.priceMax != null,
    });
    const content = result.changed ? result.content : withMax;
    expect(extractProductSnapshot(content, "商品A")?.pricePerUnit).toBeNull();
  });

  it("reorderProductsByPricePerUnit: pricePerUnit の無い商品は末尾に落ちる", () => {
    const withMax = updateProductInFrontmatter(variantMd, "商品A", { ...noUpdates, priceMax: 9800 });
    const result = reorderProductsByPricePerUnit(withMax);
    expect(result.changed).toBe(true);
    expect(extractProductSnapshotByRank(result.content, 1)?.name).toBe("商品B");
    expect(extractProductSnapshotByRank(result.content, 2)?.name).toBe("商品A");
  });
});

describe("genreId（楽天ジャンルID）", () => {
  const CONTENT = `---
title: テスト
products:
  - rank: 1
    name: 商品A
    brand: A社
    price: 1000
    capacity: 100枚
    rakutenUrl: https://example.com/a
    genreId: "216044"
  - rank: 2
    name: 商品B
    brand: B社
    price: 2000
    capacity: 200枚
    rakutenUrl: https://example.com/b
---

body
`;

  // F1
  it("updateProductInFrontmatter で genreId を書き込める", () => {
    const result = updateProductInFrontmatter(CONTENT, "商品B", {
      price: null, rating: null, reviewCount: null, affiliateUrl: null, imageUrl: null,
      genreId: "205838",
    });
    expect(extractProductSnapshot(result, "商品B")?.genreId).toBe("205838");
  });

  // F2
  it.each([[null], [undefined], [""]] as const)(
    "genreId が %p のとき既存値を消さない",
    (value) => {
      const result = updateProductInFrontmatter(CONTENT, "商品A", {
        price: null, rating: null, reviewCount: null, affiliateUrl: null, imageUrl: null,
        genreId: value as string | null | undefined,
      });
      expect(extractProductSnapshot(result, "商品A")?.genreId).toBe("216044");
    }
  );

  // F3
  it("updateProductInFrontmatterByRank でも genreId が書き込まれる", () => {
    const result = updateProductInFrontmatterByRank(CONTENT, 2, {
      price: null, rating: null, reviewCount: null, affiliateUrl: null, imageUrl: null,
      genreId: "205838",
    });
    expect(result.changed).toBe(true);
    expect(result.after?.genreId).toBe("205838");
  });

  // F4: applyProductUpdates 括り出しのリグレッション
  it("既存フィールドの挙動が括り出し前と同じ", () => {
    const result = updateProductInFrontmatterByRank(CONTENT, 1, {
      price: 1500, rating: 4.2, reviewCount: 12,
      affiliateUrl: "https://example.com/aff", imageUrl: "https://example.com/img.jpg",
      pricePerUnit: "15円/枚", newName: "商品A改", newCapacity: "120枚",
    });
    const after = extractProductSnapshotByRank(result.content, 1);
    expect(after).toMatchObject({
      price: 1500, rating: 4.2, reviewCount: 12,
      rakutenUrl: "https://example.com/aff", imageUrl: "https://example.com/img.jpg",
      pricePerUnit: "15円/枚", name: "商品A改", capacity: "120枚",
    });
  });

  it("priceMax を渡すと pricePerUnit が消え、clearVariantPrice で priceMax が消える", () => {
    const withMax = updateProductInFrontmatterByRank(CONTENT, 1, {
      price: null, rating: null, reviewCount: null, affiliateUrl: null, imageUrl: null,
      pricePerUnit: "10円/枚", priceMax: 3000,
    });
    expect(extractProductSnapshotByRank(withMax.content, 1)?.priceMax).toBe(3000);
    expect(extractProductSnapshotByRank(withMax.content, 1)?.pricePerUnit).toBeNull();

    const cleared = updateProductInFrontmatterByRank(withMax.content, 1, {
      price: null, rating: null, reviewCount: null, affiliateUrl: null, imageUrl: null,
      clearVariantPrice: true,
    });
    expect(extractProductSnapshotByRank(cleared.content, 1)?.priceMax).toBeNull();
  });

  // F5 / F6
  it("extractAllProductsData が genreId を返す（未設定は null）", () => {
    const data = extractAllProductsData(CONTENT);
    expect(data[0].genreId).toBe("216044");
    expect(data[1].genreId).toBeNull();
  });

  // F7
  it("extractProductSnapshot に genreId が載る", () => {
    expect(extractProductSnapshot(CONTENT, "商品A")?.genreId).toBe("216044");
  });

  // F8
  it("normalizeGenreId が文字列へ寄せる", () => {
    expect(normalizeGenreId("216044")).toBe("216044");
    expect(normalizeGenreId(216044)).toBe("216044");
    expect(normalizeGenreId(" 216044 ")).toBe("216044");
    expect(normalizeGenreId(" ")).toBeNull();
    expect(normalizeGenreId("")).toBeNull();
    expect(normalizeGenreId(null)).toBeNull();
    expect(normalizeGenreId(undefined)).toBeNull();
    expect(normalizeGenreId(Number.NaN)).toBeNull();
  });

  // F9: yaml が number としてパースするケースでも両者が一致する
  it("extractAllProductsData と extractProductSnapshot の genreId が一致する", () => {
    const numeric = CONTENT.replace('genreId: "216044"', "genreId: 216044");
    expect(extractAllProductsData(numeric)[0].genreId).toBe("216044");
    expect(extractProductSnapshot(numeric, "商品A")?.genreId).toBe("216044");
  });

  // F10
  it("syncPricePerUnitWithPolicy の snapshot に genreId が載る", () => {
    const seen: Array<string | null> = [];
    syncPricePerUnitWithPolicy(CONTENT, "枚", {
      skipProduct: (product) => {
        seen.push(product.genreId);
        return false;
      },
    });
    expect(seen).toEqual(["216044", null]);
  });
});

// docs/IMPLEMENTATION_PLAN_CAPACITY_PACK_CHAIN_2026-09-22.md §4
// 集合単位の個数（N箱 / Nパック）と 1集合あたりの内容量（M本入）が × で連結されずに
// 離れて出現する形を対にする。商品名は §2.1 で実測した実タイトルをそのまま使う。
describe("extractCapacityFromItemName: 集合単位のペアリング（§7-AA）", () => {
  it("配送条件の『（10箱）まで』を集合数に使わない", () => {
    // 修正前は "4本×10箱"（40本）を返していた。P-D とは独立した既存バグ
    expect(extractCapacityFromItemName(
      "歯間ブラシ4本入り【メール便可 2セット（10箱）まで】"
    )).toBe("4本");
  });

  it("【N箱セット】【1箱M本入り】を対にする", () => {
    expect(extractCapacityFromItemName(
      "【送料無料】【選べるサイズ】 ライオン 歯間ブラシ デントEX LION DENT.EX 【4箱セット】【1箱4本入り】超合金ワイヤー"
    )).toBe("4本×4箱");
  });

  it("M本入/N箱 のスラッシュ区切りを対にする", () => {
    expect(extractCapacityFromItemName(
      "歯間ブラシ ライオン DENT.EX 各サイズ4S〜LL 4本入/5箱 まとめ買い"
    )).toBe("4本×5箱");
  });

  it("Nパック(M本入/パック) の括弧形を対にする", () => {
    expect(extractCapacityFromItemName(
      "Ci PRO L字型歯間ブラシ 3パック(5本入/パック) LL(グリーン) / L(ライトグリーン) 日本製"
    )).toBe("5本×3パック");
  });

  it("N箱セットと M本入り が離れていても対にする（配送条件は拾わない）", () => {
    expect(extractCapacityFromItemName(
      "5箱セット ライオン DENT.EX 歯間ブラシ4本入り【L字型】【メール便可 2セット（10箱）まで】"
    )).toBe("4本×5箱");
  });

  it("集合数が無い『1箱M本入り』は従来どおり M本 のまま", () => {
    expect(extractCapacityFromItemName("DENT.EX 歯間ブラシ 1箱4本入り")).toBe("4本");
  });

  it("既に × で連結済みのチェーンは二重に掛けない", () => {
    expect(extractCapacityFromItemName("スコッティ 200枚×5箱")).toBe("200枚×5箱");
  });

  it("配送語の手前にある実容量は消さない", () => {
    // 配送条件除去 (c) が "3個まで" だけを落とし、"200枚入り" を残すこと
    expect(extractCapacityFromItemName("ネコポス対応 200枚入り 3個まで")).toBe("200枚");
  });

  // 8月コーパスで実測した P-D の実誤爆。G1 が効いていることを直接検証する。
  // G1 を qty×qty（"入" を跨げない形）で実装すると "100枚×2箱" になって落ちる。
  it("既に × で連結済みのチェーンがあれば集合数を再利用しない（G1）", () => {
    expect(extractCapacityFromItemName(
      "【全品1,000円OFFクーポン有り！8/25迄】【50枚入×2箱セット】大王製紙 エリエール サージカルマスク ふつうサイズ 100枚入 エリエールマスク"
    )).toBe("50枚×2箱");
  });

  // G2/G4 のテストではない。"お得" を含む枠が PROMO_BRACKET_RE で丸ごと落ち、
  // 集合数トークンがそもそも残らないことの回帰（ガードを全部外しても緑）。
  it("販促枠ごと消える『6箱～30箱セット』を集合数に使わない", () => {
    expect(extractCapacityFromItemName(
      "KAWANISHI 2025 調理用ビニール使いきり極薄手袋 100枚入 【1箱・お得な6箱～30箱セット】手荒れ対策におすすめ！"
    )).toBe("100枚");
  });
});
