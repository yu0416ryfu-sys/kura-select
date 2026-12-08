import { describe, it, expect } from "vitest";
import {
  extractCapacityFromItemName,
} from "../scripts/lib/frontmatter";
import { upsertYahooOfferInFrontmatter } from "../scripts/lib/yahoo-offers";
import {
  toComparableCapacity,
  isSameComparableCapacity,
  isSameSingleItemDimensions,
  evaluateYahooCandidate,
  extractUrlQuantityMultiplier,
  extractRakutenItemCode,
  extractYahooItemCode,
  hasStrongUrlIdentity,
  normalizeTokens,
  normalizeYahooMatchText,
  buildYahooSupplementalSearchQuery,
  resolveOfferTargetUrl,
  findExcludedListingTerms,
  findUnaccountedPackQuantities,
} from "../scripts/lib/yahoo-matching";

/**
 * 生存確認の対象 URL の解決。
 *
 * ⚠ このテストが守っているのは「アフィリエイト計測リンクを絶対に叩かない」こと。
 *   記事の Yahoo offer は実測で 110記事すべてが ValueCommerce の referral リンクで、
 *   これを GET すると架空クリックが計上され CVR/EPC が汚染される。
 *   戻り値に計測ホストが出ないことを全ケースで assert する。
 */
describe("resolveOfferTargetUrl（計測リンクを叩かないためのガード）", () => {
  const TRACKER_HOST = "ck.jp.ap.valuecommerce.com";
  // 実記事（src/content/articles/*.md）から採取した実物の形。
  const REAL_OFFER_URL =
    "https://ck.jp.ap.valuecommerce.com/servlet/referral?sid=3770852&pid=892615315" +
    "&vc_url=https%3A%2F%2Fstore.shopping.yahoo.co.jp%2Fsundrugec%2F4560461866660.html";

  it("VC referral リンクから転送先の Yahoo ストア URL を取り出す", () => {
    expect(resolveOfferTargetUrl(REAL_OFFER_URL)).toBe(
      "https://store.shopping.yahoo.co.jp/sundrugec/4560461866660.html"
    );
  });

  it("vc_url が無い VC リンクは null（元 URL にフォールバックしない）", () => {
    const url = `https://${TRACKER_HOST}/servlet/referral?sid=3770852&pid=892615315`;
    expect(resolveOfferTargetUrl(url)).toBeNull();
  });

  it("二重ラップの計測リンクは受け入れない", () => {
    const inner = encodeURIComponent(`https://${TRACKER_HOST}/servlet/referral?sid=1&pid=2`);
    expect(resolveOfferTargetUrl(`https://${TRACKER_HOST}/servlet/referral?vc_url=${inner}`)).toBeNull();
  });

  it("Yahoo ストアの直リンクはそのまま返す", () => {
    const url = "https://store.shopping.yahoo.co.jp/sundrugec/4560461866660.html";
    expect(resolveOfferTargetUrl(url)).toBe(url);
  });

  it("URL として壊れている値・空値は null", () => {
    expect(resolveOfferTargetUrl("not a url")).toBeNull();
    expect(resolveOfferTargetUrl("")).toBeNull();
    expect(resolveOfferTargetUrl(null)).toBeNull();
    expect(resolveOfferTargetUrl(undefined)).toBeNull();
  });

  it("転送先がクエリを持つ場合も二重デコードで壊さない", () => {
    const target = "https://store.shopping.yahoo.co.jp/shop/item.html?a=1%262&b=x";
    const url = `https://${TRACKER_HOST}/servlet/referral?vc_url=${encodeURIComponent(target)}`;
    expect(resolveOfferTargetUrl(url)).toBe(target);
  });

  it("どの入力でも戻り値に計測ホストが出ない", () => {
    const inputs = [
      REAL_OFFER_URL,
      `https://${TRACKER_HOST}/servlet/referral?sid=1`,
      `https://${TRACKER_HOST}/servlet/referral?vc_url=${encodeURIComponent(
        `https://${TRACKER_HOST}/servlet/referral?sid=1`
      )}`,
      "https://store.shopping.yahoo.co.jp/shop/item.html",
      "not a url",
      "",
    ];
    for (const input of inputs) {
      const resolved = resolveOfferTargetUrl(input);
      if (resolved !== null) expect(resolved).not.toContain("valuecommerce");
    }
  });
});

describe("Yahoo候補の容量照合", () => {
  describe("isSameComparableCapacity", () => {
    it("70枚×12個 と 70枚x10コパック は不一致", () => {
      const candidateCap = extractCapacityFromItemName("大王製紙 グーン やわらか素材のおしりふき 70枚x10コパック");
      expect(isSameComparableCapacity("70枚×12個", candidateCap)).toBe(false);
    });

    it("76枚×32個 と 1520枚（76枚×20個パック）は不一致", () => {
      const candidateCap = extractCapacityFromItemName("おしりふき 1520枚（76枚×20個パック）");
      expect(isSameComparableCapacity("76枚×32個", candidateCap)).toBe(false);
    });

    it("80枚×40個 と 【80枚×40個】おしりナップ は一致", () => {
      const candidateCap = extractCapacityFromItemName("【80枚×40個】おしりナップ やわらかタイプ");
      expect(isSameComparableCapacity("80枚×40個", candidateCap)).toBe(true);
    });

    it("容量抽出不可の候補（ウェットティッシュケース）は null になり不一致", () => {
      const candidateCap = extractCapacityFromItemName("フレッシュロック ウェットティッシュケース ホワイト");
      // 容量表記がない商品名から抽出した結果は null か、あっても総量が一致しない
      const result = isSameComparableCapacity("70枚×12個", candidateCap);
      expect(result).toBe(false);
    });

    it("capacity が null の場合は false", () => {
      expect(isSameComparableCapacity(null, "70枚×10個")).toBe(false);
      expect(isSameComparableCapacity("70枚×10個", null)).toBe(false);
    });
  });

  describe("toComparableCapacity", () => {
    it("70枚×12個 → 840枚", () => {
      const result = toComparableCapacity("70枚×12個");
      expect(result?.total).toBe(840);
      expect(result?.unit).toBe("枚");
    });

    it("76枚×32個 → 2432枚", () => {
      const result = toComparableCapacity("76枚×32個");
      expect(result?.total).toBe(2432);
      expect(result?.unit).toBe("枚");
    });

    it("空文字 → null", () => {
      expect(toComparableCapacity("")).toBeNull();
    });

    it("null → null", () => {
      expect(toComparableCapacity(null)).toBeNull();
    });
  });

  describe("Yahoo バスマット単品寸法照合", () => {
    const bathMatProduct = {
      name: "シンプルカラーバスマット",
      capacity: "40×60cm 1枚",
      brand: "タオルの森",
      rakutenUrl: "https://item.rakuten.co.jp/watagumo/10000376/",
    };
    const bathMatCandidate = {
      provider: "yahoo" as const,
      label: "Yahoo!" as const,
      name: "バスマット タオル地 シンプルカラー タオルマット 送料無料 速乾 40x60cm",
      price: 990,
      url: "https://store.shopping.yahoo.co.jp/taorunomori/10001288.html",
      imageUrl: null,
      available: true,
      sellerName: "タオルの森",
    };

    it("既知の商品種別接尾辞を分割する", () => {
      expect(normalizeTokens(bathMatProduct.name))
        .toEqual(["シンプルカラー", "バスマット"]);
    });

    it("対象 Yahoo 候補は寸法一致で ok: true、固有語一致で strictMatch: true", () => {
      const result = evaluateYahooCandidate(bathMatProduct, bathMatCandidate);
      expect(result.ok).toBe(true);
      expect(result.strictMatch).toBe(true);
    });

    it("縦横の順序差を許容する", () => {
      expect(isSameSingleItemDimensions("40×60cm 1枚", "バスマット 60x40cm"))
        .toBe(true);
    });

    it("寸法が異なる候補は拒否する", () => {
      expect(isSameSingleItemDimensions("40×60cm 1枚", "バスマット 45x65cm"))
        .toBe(false);
    });

    it("記事 capacity が複数寸法なら拒否する", () => {
      expect(isSameSingleItemDimensions(
        "40×60cm / 50×80cm",
        "バスマット 40x60cm"
      )).toBe(false);
    });

    it("Yahoo 候補が複数販売なら拒否する", () => {
      expect(isSameSingleItemDimensions(
        "40×60cm 1枚",
        "バスマット 40x60cm 2枚セット"
      )).toBe(false);
      expect(isSameSingleItemDimensions(
        "40×60cm 1枚",
        "バスマット 40x60cm 2個ご購入"
      )).toBe(false);
    });

    it("Yahoo URL が x2 販売なら寸法一致でも拒否する", () => {
      const result = evaluateYahooCandidate(bathMatProduct, {
        ...bathMatCandidate,
        url: "https://store.shopping.yahoo.co.jp/taorunomori/10001288x2.html",
      });
      expect(result.ok).toBe(false);
      expect(result.urlMultiplier).toBeUndefined();
    });
  });

  describe("extractCapacityFromItemName: 【N個】前置きタグの除去", () => {
    it("【12個】グーン...70枚×12P → 12個ではなく 70枚×12 を返す", () => {
      const cap = extractCapacityFromItemName(
        "【12個】グーン 肌にやさしいおしりふきつめかえ用 GOO.N 大王製紙 70枚×12P 送料無料"
      );
      const total = toComparableCapacity(cap);
      expect(total?.total).toBe(840);
      expect(total?.unit).toBe("枚");
    });

    it("【12個】除去後の結果は楽天 70枚×12個 と一致する", () => {
      const candidateCap = extractCapacityFromItemName(
        "【12個】グーン 肌にやさしいおしりふきつめかえ用 GOO.N 大王製紙 70枚×12P 送料無料"
      );
      expect(isSameComparableCapacity("70枚×12個", candidateCap)).toBe(true);
    });

    it("× を含む【80枚×40個】は除去しない", () => {
      const cap = extractCapacityFromItemName("【80枚×40個】おしりナップ やわらか厚手仕上げ");
      const total = toComparableCapacity(cap);
      expect(total?.total).toBe(3200);
      expect(total?.unit).toBe("枚");
    });

    it("【100枚】など容量単位は除去しない", () => {
      const cap = extractCapacityFromItemName("【100枚】おしりふき やわらかタイプ");
      const total = toComparableCapacity(cap);
      expect(total?.total).toBe(100);
      expect(total?.unit).toBe("枚");
    });

    it("【500mL】など計量単位は除去しない", () => {
      const cap = extractCapacityFromItemName("【500mL】ビオレ ボディウォッシュ");
      const total = toComparableCapacity(cap);
      expect(total?.total).toBe(500);
      expect(total?.unit).toBe("mL");
    });

    it("【2個】ビオレ 500mL → 乗数を折り込み 1000mL を返す", () => {
      const cap = extractCapacityFromItemName("【2個】ビオレ ボディウォッシュ 500mL");
      const total = toComparableCapacity(cap);
      expect(total?.total).toBe(1000);
      expect(total?.unit).toBe("mL");
    });

    it("【2個】ビオレ 500mL は楽天 500mL と一致しない", () => {
      const candidateCap = extractCapacityFromItemName("【2個】ビオレ ボディウォッシュ 500mL");
      expect(isSameComparableCapacity("500mL", candidateCap)).toBe(false);
    });
  });

  describe("upsertYahooOfferInFrontmatter: pending 差し替え", () => {
    const BASE_FM = `---
title: "テスト"
products:
  - name: "商品A"
    rank: 1
    capacity: "76枚×32個"
    offers:
      - provider: "yahoo"
        label: "Yahoo!"
        price: 3000
        url: "https://example.com/old"
        available: true
        matchStatus: "pending"
        updatedAt: "2026-01-01"
---
本文
`;

    const candidate = {
      provider: "yahoo" as const,
      label: "Yahoo!" as const,
      name: "商品A 76枚×32個",
      price: 2800,
      url: "https://example.com/new",
      imageUrl: null,
      available: true,
      sellerName: null,
    };

    it("capacityVerified: false のとき別URL候補は拒否する", () => {
      const result = upsertYahooOfferInFrontmatter(BASE_FM, "商品A", candidate, "2026-05-21", { capacityVerified: false });
      expect(result.changed).toBe(false);
      expect(result.reason).toContain("pending");
    });

    it("capacityVerified: true のとき別URL候補で pending を差し替える", () => {
      const result = upsertYahooOfferInFrontmatter(BASE_FM, "商品A", candidate, "2026-05-21", { capacityVerified: true });
      expect(result.changed).toBe(true);
      expect(result.content).toContain("https://example.com/new");
    });

    it("URL変更時に candidate.price が null なら price フィールドを省略する", () => {
      const nullPriceCandidate = { ...candidate, price: null };
      const result = upsertYahooOfferInFrontmatter(BASE_FM, "商品A", nullPriceCandidate, "2026-05-21", { capacityVerified: true });
      expect(result.changed).toBe(true);
      // 旧 offer の price: 3000 を引き継がない
      expect(result.content).not.toMatch(/price:\s*3000/);
      // null をそのまま書き込まない（スキーマ違反防止）
      expect(result.content).not.toContain("price: null");
    });

    it("capacityVerified: true, strictMatch: true, 同一URL のとき matched に昇格する", () => {
      const sameCandidate = { ...candidate, url: "https://example.com/old" };
      const result = upsertYahooOfferInFrontmatter(BASE_FM, "商品A", sameCandidate, "2026-05-22", {
        capacityVerified: true,
        strictMatch: true,
      });
      expect(result.changed).toBe(true);
      expect(result.content).toContain('matchStatus: "matched"');
    });

    it("capacityVerified: true でも strictMatch: false なら pending のまま", () => {
      const sameCandidate = { ...candidate, url: "https://example.com/old" };
      const result = upsertYahooOfferInFrontmatter(BASE_FM, "商品A", sameCandidate, "2026-05-22", {
        capacityVerified: true,
        strictMatch: false,
      });
      expect(result.changed).toBe(true);
      expect(result.content).toContain('matchStatus: "pending"');
    });

    it("strictMatch: true でも別URL のとき matched に昇格しない（pending のまま）", () => {
      const result = upsertYahooOfferInFrontmatter(BASE_FM, "商品A", candidate, "2026-05-22", {
        capacityVerified: true,
        strictMatch: true,
      });
      expect(result.changed).toBe(true);
      expect(result.content).toContain('matchStatus: "pending"');
      expect(result.content).toContain("https://example.com/new");
    });
  });

  describe("evaluateYahooCandidate", () => {
    const baseProduct = {
      name: "グーン 肌にやさしい おしりふき",
      capacity: "70枚×12個",
      brand: "グーン",
    };

    it("商品名トークン一致 + capacity一致 → ok: true", () => {
      const result = evaluateYahooCandidate(baseProduct, {
        provider: "yahoo",
        label: "Yahoo!",
        name: "【12個】グーン 肌にやさしいおしりふき 70枚×12P",
        price: 1800,
        url: "https://example.com/a",
        imageUrl: null,
        available: true,
        sellerName: null,
      });
      expect(result.ok).toBe(true);
    });

    it("brand フィールドが候補名に含まれない場合、strictMatch: false（ok は true のまま）", () => {
      // product.brand に製造メーカー名（大王製紙）を設定すると候補名に含まれず strictMatch: false になる
      const manufacturerBrand = { ...baseProduct, brand: "大王製紙" };
      const result = evaluateYahooCandidate(manufacturerBrand, {
        provider: "yahoo",
        label: "Yahoo!",
        name: "グーン 肌にやさしい おしりふき 70枚×12P",
        price: 1800,
        url: "https://example.com/b",
        imageUrl: null,
        available: true,
        sellerName: null,
      });
      expect(result.ok).toBe(true);          // isLikelySameProduct（先頭トークン"グーン"一致）は通る
      expect(result.strictMatch).toBe(false); // brand "大王製紙" が候補名にないため matched 昇格しない
    });

    it("brand フィールド未設定の場合、brand 照合はスキップして strictMatch を評価する", () => {
      const noBrand = { ...baseProduct, brand: null };
      const result = evaluateYahooCandidate(noBrand, {
        provider: "yahoo",
        label: "Yahoo!",
        name: "グーン 肌にやさしい おしりふき 70枚×12P",
        price: 1800,
        url: "https://example.com/c",
        imageUrl: null,
        available: true,
        sellerName: null,
      });
      expect(result.ok).toBe(true);
      // brand 未設定 → brandMatch は true 扱い。全トークン一致なら strictMatch: true
      expect(result.strictMatch).toBe(true);
    });

    it("送り仮名ゆれ: 商品名「詰め替え」と候補名「詰替」で strictMatch: true になる", () => {
      const result = evaluateYahooCandidate(
        { name: "ムーニー おしりふき やわらか素材 詰め替え", capacity: "76枚×32個", brand: "ムーニー" },
        {
          provider: "yahoo",
          label: "Yahoo!",
          name: "ムーニーおしりふきやわらか素材　詰替　76枚×8個入り×4パック　PP",
          price: 3731,
          url: "https://example.com/e",
          imageUrl: null,
          available: true,
          sellerName: null,
        }
      );
      expect(result.ok).toBe(true);
      expect(result.strictMatch).toBe(true);
    });

    it("括弧エイリアス: brand「王子ネピア（ネピア）」でも候補名に「ネピア」があれば strictMatch: true", () => {
      const result = evaluateYahooCandidate(
        { name: "ネピア 激吸収 キッチンタオル 100枚", capacity: "100枚", brand: "王子ネピア（ネピア）" },
        {
          provider: "yahoo",
          label: "Yahoo!",
          name: "ネピア 激吸収 キッチンタオル 100枚 送料無料",
          price: 3000,
          url: "https://example.com/nepia",
          imageUrl: null,
          available: true,
          sellerName: null,
        }
      );
      expect(result.ok).toBe(true);
      // "王子ネピア" は候補名にないが、括弧エイリアス "ネピア" で一致 → strictMatch: true
      expect(result.strictMatch).toBe(true);
    });

    it("括弧エイリアスが役に立たない場合（業務用（各社OEM））は strictMatch: false のまま", () => {
      const result = evaluateYahooCandidate(
        { name: "ペーパータオル エコタイプ 中判 200枚×30袋", capacity: "200枚×30袋（6000枚）", brand: "業務用（各社OEM）" },
        {
          provider: "yahoo",
          label: "Yahoo!",
          name: "ペーパータオル エコタイプ 中判 200枚入 × 30袋 ベクストミル 紙タオル 手拭き",
          price: 3970,
          url: "https://example.com/oem",
          imageUrl: null,
          available: true,
          sellerName: null,
        }
      );
      expect(result.ok).toBe(true);
      expect(result.strictMatch).toBe(false); // "業務用" も "各社oem" も候補名にない
    });

    it("送り仮名ゆれ: 一般語のひらがな除去では strictMatch を通さない", () => {
      const result = evaluateYahooCandidate(
        { name: "ムーニー おしりふき やわらか素材", capacity: "76枚×32個", brand: "ムーニー" },
        {
          provider: "yahoo",
          label: "Yahoo!",
          name: "ムーニーおしりふき素材　76枚×8個入り×4パック",
          price: 3731,
          url: "https://example.com/f",
          imageUrl: null,
          available: true,
          sellerName: null,
        }
      );
      expect(result.ok).toBe(true);
      expect(result.strictMatch).toBe(false);
    });

    it("サブトークン照合: brand「花王 ビオレ」/ candidate「花王ビオレ ボディソープ」で strictMatch: true", () => {
      // "花王 ビオレ"（スペースあり）は buildSearchKeyword で "花王 ビオレ" のまま保持されるため、
      // candidate "花王ビオレ"（スペースなし）に対して directBrandMatch が失敗する。
      // brandSubTokens ["花王", "ビオレ"] の両方が candidate に含まれるため subTokenBrandMatch で一致する。
      const result = evaluateYahooCandidate(
        { name: "ビオレ ボディソープ", capacity: "800mL", brand: "花王 ビオレ" },
        {
          provider: "yahoo",
          label: "Yahoo!",
          name: "花王ビオレ ボディソープ 800mL",
          price: 1200,
          url: "https://example.com/biore",
          imageUrl: null,
          available: true,
          sellerName: null,
        }
      );
      expect(result.ok).toBe(true);
      // "花王 ビオレ" のサブトークン ["花王", "ビオレ"] が両方 candidate 名に含まれる → strictMatch: true
      expect(result.strictMatch).toBe(true);
    });

    it("サブトークン照合: brand「大王製紙」（1トークン）/ candidate「グーン」は strictMatch: false のまま", () => {
      const result = evaluateYahooCandidate(
        { name: "グーン 肌にやさしい おしりふき", capacity: "70枚×12個", brand: "大王製紙" },
        {
          provider: "yahoo",
          label: "Yahoo!",
          name: "グーン 肌にやさしい おしりふき 70枚×12P",
          price: 1800,
          url: "https://example.com/goon",
          imageUrl: null,
          available: true,
          sellerName: null,
        }
      );
      expect(result.ok).toBe(true);
      // "大王製紙" はサブトークンが1つだけのため subTokenBrandMatch は不適用 → strictMatch: false
      expect(result.strictMatch).toBe(false);
    });

    it("括弧エイリアス: brand「株式会社P（S社）」/ candidate「S社 商品名」で strictMatch: true", () => {
      const result = evaluateYahooCandidate(
        { name: "S社 マルチクリーナー スプレー", capacity: "500mL", brand: "株式会社P（S社）" },
        {
          provider: "yahoo",
          label: "Yahoo!",
          name: "S社 マルチクリーナー スプレー 500mL",
          price: 800,
          url: "https://example.com/scorp",
          imageUrl: null,
          available: true,
          sellerName: null,
        }
      );
      expect(result.ok).toBe(true);
      // 括弧エイリアス "S社" が candidate に含まれる → strictMatch: true
      expect(result.strictMatch).toBe(true);
    });

    it("括弧エイリアス: 英字・数字 alias「A1」が縮小されずに照合できる", () => {
      const result = evaluateYahooCandidate(
        { name: "A1 プレミアムウォッシュ 500mL", capacity: "500mL", brand: "ブランド（A1）" },
        {
          provider: "yahoo",
          label: "Yahoo!",
          name: "A1 プレミアムウォッシュ 500mL",
          price: 1000,
          url: "https://example.com/a1",
          imageUrl: null,
          available: true,
          sellerName: null,
        }
      );
      expect(result.ok).toBe(true);
      // 括弧エイリアス "A1" が candidate に含まれる → strictMatch: true
      // normalizeBrandToken を通すと単一英字が除去されるが、括弧 alias は trim+toLowerCase のみなので "a1" が残る
      expect(result.strictMatch).toBe(true);
    });

    it("Step 3 固有語フォールバック: brand 不一致でも固有語（6文字以上・非汎用語）で strictMatch: true", () => {
      // brand "UNKNOWNBRAND" は候補名にない。
      // "スポットエイド"（8文字、GENERIC_PRODUCT_TOKENS 非該当）が候補に含まれる
      // → distinctiveProductTokenMatch = true → strictMatch: true
      const result = evaluateYahooCandidate(
        { name: "スポットエイド ニキビパッチ", capacity: "56枚", brand: "UNKNOWNBRAND" },
        {
          provider: "yahoo",
          label: "Yahoo!",
          name: "スポットエイド ニキビパッチ 56枚",
          price: 800,
          url: "https://example.com/spotaid",
          imageUrl: null,
          available: true,
          sellerName: null,
        }
      );
      expect(result.ok).toBe(true);
      expect(result.strictMatch).toBe(true);
      // distinctiveProductToken で解消されているため brandFailureReason は出ない
      expect(result.brandFailureReason).toBeUndefined();
    });

    it("Step 3 汎用語ガード: 肌にやさしい（GENERIC_PRODUCT_TOKENS）は固有語フォールバックに使わない", () => {
      // brand "大王製紙" は候補名にない。
      // "肌にやさしい"（6文字）は GENERIC_PRODUCT_TOKENS に含まれるため除外
      // → distinctiveProductTokenMatch = false → strictMatch: false のまま
      const result = evaluateYahooCandidate(
        { name: "グーン 肌にやさしい おしりふき", capacity: "70枚×12個", brand: "大王製紙" },
        {
          provider: "yahoo",
          label: "Yahoo!",
          name: "グーン 肌にやさしい おしりふき 70枚×12P",
          price: 1800,
          url: "https://example.com/goon3",
          imageUrl: null,
          available: true,
          sellerName: null,
        }
      );
      expect(result.ok).toBe(true);
      expect(result.strictMatch).toBe(false);
      // brand 失敗かつ distinctiveToken もなし → brandFailureReason が出る
      expect(result.brandFailureReason).toBeDefined();
    });

    it("Step 3 汎用語ガード: ペーパータオル（GENERIC_PRODUCT_TOKENS）は固有語フォールバックに使わない", () => {
      // brand "業務用（各社OEM）" は候補名にない。
      // "ペーパータオル"（7文字）は GENERIC_PRODUCT_TOKENS に含まれるため除外
      // → distinctiveProductTokenMatch = false → strictMatch: false のまま
      const result = evaluateYahooCandidate(
        {
          name: "ペーパータオル エコタイプ 中判 200枚×30袋",
          capacity: "200枚×30袋（6000枚）",
          brand: "業務用（各社OEM）",
        },
        {
          provider: "yahoo",
          label: "Yahoo!",
          name: "ペーパータオル エコタイプ 中判 200枚入 × 30袋 ベクストミル 紙タオル 手拭き",
          price: 3970,
          url: "https://example.com/oem2",
          imageUrl: null,
          available: true,
          sellerName: null,
        }
      );
      expect(result.ok).toBe(true);
      expect(result.strictMatch).toBe(false);
    });

    it("capacity 不一致 → ok: false", () => {
      const result = evaluateYahooCandidate(baseProduct, {
        provider: "yahoo",
        label: "Yahoo!",
        name: "グーン 肌にやさしい おしりふき 70枚×10個",
        price: 1500,
        url: "https://example.com/d",
        imageUrl: null,
        available: true,
        sellerName: null,
      });
      expect(result.ok).toBe(false);
      expect(result.reason).toContain("capacity不一致");
    });
  });

  describe("extractUrlQuantityMultiplier", () => {
    it("ValueCommerce vc_url の x6 サフィックスから 6 を返す", () => {
      const url =
        "https://ck.jp.ap.valuecommerce.com/servlet/referral?sid=xxx&pid=yyy&vc_url=" +
        encodeURIComponent("https://store.shopping.yahoo.co.jp/sundrugec/4902011743081x6.html");
      expect(extractUrlQuantityMultiplier(url)).toBe(6);
    });

    it("x サフィックスなし URL では 1 を返す", () => {
      const url =
        "https://ck.jp.ap.valuecommerce.com/servlet/referral?sid=xxx&pid=yyy&vc_url=" +
        encodeURIComponent("https://store.shopping.yahoo.co.jp/v-drug/4902011743081.html");
      expect(extractUrlQuantityMultiplier(url)).toBe(1);
    });

    it("ハイフン区切り（v-drug 系）でも誤検知しない", () => {
      const url =
        "https://ck.jp.ap.valuecommerce.com/servlet/referral?sid=xxx&pid=yyy&vc_url=" +
        encodeURIComponent("https://store.shopping.yahoo.co.jp/v-drug/0270030-4902011743081-1.html");
      expect(extractUrlQuantityMultiplier(url)).toBe(1);
    });

    it("x1 は倍率 1 として扱う（>= 2 のみ有効）", () => {
      const url = "https://store.shopping.yahoo.co.jp/store/4902011743081x1.html";
      expect(extractUrlQuantityMultiplier(url)).toBe(1);
    });
  });

  describe("URL 商品コード同一性", () => {
    const rakutenUrl =
      "https://hb.afl.rakuten.co.jp/hgc/example/?pc=" +
      encodeURIComponent("https://item.rakuten.co.jp/anzai-rice/nouka10/");
    const yahooUrl =
      "https://ck.jp.ap.valuecommerce.com/servlet/referral?sid=xxx&pid=yyy&vc_url=" +
      encodeURIComponent("https://store.shopping.yahoo.co.jp/manmayarice/nouka10.html");

    it("楽天と Yahoo の非数値商品コードを抽出できる", () => {
      expect(extractRakutenItemCode(rakutenUrl)).toBe("nouka10");
      expect(extractYahooItemCode(yahooUrl)).toBe("nouka10");
      expect(hasStrongUrlIdentity(rakutenUrl, yahooUrl)).toBe(true);
    });

    it("rank 2 実データ相当: 全トークン・capacity・商品コード一致なら brand 不一致でも strictMatch: true", () => {
      expect(normalizeTokens("国内産 農家直米 白米")).toEqual(["国内産", "農家直米", "白米"]);
      const result = evaluateYahooCandidate(
        {
          name: "国内産 農家直米 白米",
          capacity: "10kg",
          brand: "安齋商店",
          rakutenUrl,
        },
        {
          provider: "yahoo",
          label: "Yahoo!",
          name: "月間おすすめ! セール 米 10kg 送料無料 お米 白米 安い 令和7年産 訳あり ブレンド米『国内産令和7年農家直米白米10kg』",
          price: 5880,
          url: yahooUrl,
          imageUrl: null,
          available: true,
          sellerName: "まんま屋",
        }
      );
      expect(result.ok).toBe(true);
      expect(result.brandMatch).toBe(false);
      expect(result.urlIdentityMatch).toBe(true);
      expect(result.strictMatch).toBe(true);
    });

    it("商品コード一致でも capacity 不一致なら ok: false", () => {
      const result = evaluateYahooCandidate(
        { name: "国内産 農家直米 白米", capacity: "20kg", brand: "安齋商店", rakutenUrl },
        {
          provider: "yahoo",
          label: "Yahoo!",
          name: "国内産 農家直米 白米 10kg",
          price: 5880,
          url: yahooUrl,
          imageUrl: null,
          available: true,
          sellerName: "まんま屋",
        }
      );
      expect(result.ok).toBe(false);
      expect(result.reason).toContain("capacity不一致");
    });

    it("商品コード一致でも商品名トークン不一致なら ok: false", () => {
      const result = evaluateYahooCandidate(
        { name: "国内産 農家直米 白米", capacity: "10kg", brand: "安齋商店", rakutenUrl },
        {
          provider: "yahoo",
          label: "Yahoo!",
          name: "熊本県産 ヒノヒカリ 10kg",
          price: 5880,
          url: yahooUrl,
          imageUrl: null,
          available: true,
          sellerName: "まんま屋",
        }
      );
      expect(result.ok).toBe(false);
      expect(result.reason).toBe("商品名トークン不一致");
    });

    it("数字のみの商品コードは強い URL 証拠にしない", () => {
      const numericRakuten =
        "https://item.rakuten.co.jp/fuchigami/10000028/";
      const numericYahoo =
        "https://store.shopping.yahoo.co.jp/fuchigami/10000028.html";
      expect(hasStrongUrlIdentity(numericRakuten, numericYahoo)).toBe(false);
    });

    it("デコード不能 URL は例外を投げず false", () => {
      expect(hasStrongUrlIdentity(rakutenUrl, "https://example.com/?vc_url=%")).toBe(false);
    });

    it("商品コード不一致時は既存の brand 判定へフォールバックする", () => {
      const result = evaluateYahooCandidate(
        { name: "グーン おしりふき", capacity: "70枚", brand: "グーン", rakutenUrl },
        {
          provider: "yahoo",
          label: "Yahoo!",
          name: "グーン おしりふき 70枚",
          price: 500,
          url: "https://store.shopping.yahoo.co.jp/example/different-code.html",
          imageUrl: null,
          available: true,
          sellerName: "example",
        }
      );
      expect(result.ok).toBe(true);
      expect(result.urlIdentityMatch).toBe(false);
      expect(result.strictMatch).toBe(true);
    });
  });

  describe("Yahoo 補助検索・NFKC 正規化", () => {
    const bioreProduct = {
      name: "ビオレ泡4リットル ビオレu　泡ハンドソープ",
      capacity: "2L×2本",
      brand: "花王（ビオレu）",
      rakutenUrl: "https://item.rakuten.co.jp/monoworld/zakka-0029/",
    };
    const bioreYahooUrl =
      "https://store.shopping.yahoo.co.jp/garden-square/4901301243935-2.html";

    it("半角・全角差を NFKC で吸収する", () => {
      expect(normalizeYahooMatchText("ビオレｕ ２Ｌ")).toBe("ビオレu 2l");
    });

    it("商品名トークンから容量表現を含む複合トークンだけを除外する", () => {
      expect(normalizeTokens(bioreProduct.name)).toEqual(["ビオレu", "泡ハンドソープ"]);
      expect(normalizeTokens("A1 プレミアムウォッシュ")).toEqual(["a1", "プレミアムウォッシュ"]);
    });

    it("brand・商品名トークン・capacity から補助検索語を生成する", () => {
      expect(buildYahooSupplementalSearchQuery(bioreProduct))
        .toBe("花王 ビオレu 泡ハンドソープ 2L 2本");
    });

    it("rank 1 指定商品相当: NFKC と容量一致で ok: true", () => {
      const result = evaluateYahooCandidate(
        bioreProduct,
        {
          provider: "yahoo",
          label: "Yahoo!",
          name: "花王 ビオレｕ 薬用 泡ハンドソープ 2L ×2本 つめかえ用(2000ml通常の10.4回分)泡タイプ KAO 詰替",
          price: 2980,
          url: bioreYahooUrl,
          imageUrl: null,
          available: true,
          sellerName: "ガーデンスクエア",
        }
      );
      expect(result.ok).toBe(true);
      expect(result.strictMatch).toBe(true);
    });

    it("同シリーズでも 2L×3本は capacity 不一致で ok: false", () => {
      const result = evaluateYahooCandidate(
        bioreProduct,
        {
          provider: "yahoo",
          label: "Yahoo!",
          name: "花王 ビオレｕ 薬用 泡ハンドソープ 2L ×3本 つめかえ用",
          price: 3980,
          url: "https://store.shopping.yahoo.co.jp/garden-square/4901301243935-3.html",
          imageUrl: null,
          available: true,
          sellerName: "ガーデンスクエア",
        }
      );
      expect(result.ok).toBe(false);
      expect(result.reason).toContain("capacity不一致");
    });
  });

  describe("evaluateYahooCandidate — URL 倍率", () => {
    const baseUrl =
      "https://ck.jp.ap.valuecommerce.com/servlet/referral?sid=xxx&pid=yyy&vc_url=" +
      encodeURIComponent("https://store.shopping.yahoo.co.jp/sundrugec/4902011743081x6.html");

    it("楽天 14枚 / Yahoo名 14枚 / URL x6 → ok: false（84枚 vs 14枚）", () => {
      const result = evaluateYahooCandidate(
        { name: "グーン スーパーBIG パンツ", capacity: "14枚", brand: "大王製紙（グーン）" },
        {
          provider: "yahoo",
          label: "Yahoo!",
          name: "グーン スーパーBIG パンツ 14枚 スーパービッグ",
          price: 7681,
          url: baseUrl,
          imageUrl: null,
          available: true,
          sellerName: "sundrugec",
        }
      );
      expect(result.ok).toBe(false);
      expect(result.urlMultiplier).toBe(6);
    });

    it("楽天 14枚×6個 / Yahoo名 14枚 / URL x6 → ok: true（84枚 vs 84枚）", () => {
      const result = evaluateYahooCandidate(
        { name: "グーン スーパーBIG パンツ ケース販売", capacity: "14枚×6個", brand: "大王製紙（グーン）" },
        {
          provider: "yahoo",
          label: "Yahoo!",
          name: "グーン スーパーBIG パンツ 14枚",
          price: 7681,
          url: baseUrl,
          imageUrl: null,
          available: true,
          sellerName: "sundrugec",
        }
      );
      expect(result.ok).toBe(true);
    });

    it("URL x6 / Yahoo名に既に ×6 含む → 二重計算しない（84枚 vs 14枚 → ok: false）", () => {
      const result = evaluateYahooCandidate(
        { name: "グーン スーパーBIG パンツ", capacity: "14枚", brand: "大王製紙（グーン）" },
        {
          provider: "yahoo",
          label: "Yahoo!",
          name: "グーン スーパーBIG パンツ 14枚×6個",
          price: 7681,
          url: baseUrl,
          imageUrl: null,
          available: true,
          sellerName: "sundrugec",
        }
      );
      expect(result.ok).toBe(false);
    });

    it("URL x{N} なし → 既存動作を維持", () => {
      const singleUrl =
        "https://ck.jp.ap.valuecommerce.com/servlet/referral?sid=xxx&pid=yyy&vc_url=" +
        encodeURIComponent("https://store.shopping.yahoo.co.jp/v-drug/4902011743081.html");
      const result = evaluateYahooCandidate(
        { name: "グーン スーパーBIG パンツ", capacity: "14枚", brand: "大王製紙（グーン）" },
        {
          provider: "yahoo",
          label: "Yahoo!",
          name: "グーン スーパーBIG パンツ 14枚",
          price: 1254,
          url: singleUrl,
          imageUrl: null,
          available: true,
          sellerName: "v-drug",
        }
      );
      expect(result.ok).toBe(true);
      expect(result.urlMultiplier).toBe(1);
    });
  });
});

describe("出品形態ゲート（findExcludedListingTerms / evaluateYahooCandidate）", () => {
  const product = {
    name: "エリエール トイレットペーパー ダブル 25m",
    capacity: "25m",
    brand: "エリエール",
  };
  const candidate = (name: string) => ({
    provider: "yahoo" as const,
    label: "Yahoo!" as const,
    name,
    price: 1280,
    url: "https://store.shopping.yahoo.co.jp/shop/item.html",
    imageUrl: null,
    available: true,
    sellerName: null,
  });

  it("ふるさと納税・中古などを検出する", () => {
    expect(findExcludedListingTerms("【ふるさと納税】トイレットペーパー 48ロール")).toEqual([
      "ふるさと納税",
    ]);
    expect(findExcludedListingTerms("中古 ボールペン")).toEqual(["中古"]);
    expect(findExcludedListingTerms("2026年 福袋 詰め合わせ")).toEqual(["福袋"]);
  });

  // 2026-09-06: '訳あり' 等を入れたら rice の rank2（実データ）を落とした。
  // 売り文句として現れる語は除外リストに入れない、という設計判断の回帰テスト。
  it("売り文句として現れる語（訳あり・アウトレット）では落とさない", () => {
    expect(
      findExcludedListingTerms(
        "月間おすすめ! セール 米 10kg 送料無料 お米 白米 安い 令和7年産 訳あり ブレンド米"
      )
    ).toEqual([]);
    expect(findExcludedListingTerms("アウトレット価格 洗剤 詰め替え")).toEqual([]);
  });

  it("数量表記（ケース・まとめ買い・○個セット）は対象にしない（capacity 整合の担当）", () => {
    expect(findExcludedListingTerms("トイレットペーパー ケース販売 まとめ買い 12ロール×6")).toEqual(
      []
    );
  });

  it("通常の出品は空配列", () => {
    expect(findExcludedListingTerms("メリット コンディショナー つめかえ用 1800ml")).toEqual([]);
  });

  it("商品名が一致していてもふるさと納税なら採用しない（トークン照合より前に効く）", () => {
    const result = evaluateYahooCandidate(
      product,
      candidate("【ふるさと納税】エリエール トイレットペーパー ダブル 25m")
    );
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("出品形態が対象外");
    expect(result.reason).toContain("ふるさと納税");
  });

  it("通常の出品はゲートを素通りして従来どおり評価される", () => {
    const result = evaluateYahooCandidate(
      product,
      candidate("エリエール トイレットペーパー ダブル 25m 12ロール")
    );
    expect(result.reason).not.toContain("出品形態が対象外");
  });
});

/**
 * review / rejected の offer を自動で matched に戻さないことの回帰テスト。
 *
 * 実装は offers-frontmatter.ts の early return 順に依存している（review/rejected の判定が
 * forceReplaceMatched の分岐より前にある）。この順序が入れ替わると、人が review に落とした
 * offer が次回実行で静かに復活する。順序そのものをテストで固定する。
 */
describe("upsertYahooOfferInFrontmatter: matchStatus の状態遷移", () => {
  const fm = (matchStatus: string | null, url = "https://example.com/old") => `---
title: "テスト"
products:
  - name: "商品A"
    rank: 1
    capacity: "1000ml"
    offers:
      - provider: "yahoo"
        label: "Yahoo!"
        price: 3000
        url: "${url}"
        available: true
${matchStatus === null ? "" : `        matchStatus: "${matchStatus}"
`}        updatedAt: "2026-01-01"
---
本文
`;

  const candidate = (url: string) => ({
    provider: "yahoo" as const,
    label: "Yahoo!" as const,
    name: "商品A 1000ml",
    price: 2800,
    url,
    imageUrl: null,
    available: true,
    sellerName: null,
  });

  const SAME = "https://example.com/old";
  const OTHER = "https://example.com/new";
  const opts = { capacityVerified: true, strictMatch: true };

  it.each([
    ["review", SAME, false],
    ["review", OTHER, false],
    ["review", OTHER, true],
    ["rejected", SAME, false],
    ["rejected", OTHER, true],
  ])(
    "%s の offer は forceReplaceMatched=%s でも復活しない（url=%s）",
    (status, url, force) => {
      const result = upsertYahooOfferInFrontmatter(
        fm(status as string),
        "商品A",
        candidate(url as string),
        "2026-09-06",
        { ...opts, forceReplaceMatched: force as boolean }
      );
      expect(result.changed).toBe(false);
      expect(result.reason).toContain(status as string);
      // 元の matchStatus が保たれていること
      expect(result.content).toContain(`matchStatus: "${status}"`);
    }
  );

  it("matched + 同一URL は更新される", () => {
    const result = upsertYahooOfferInFrontmatter(fm("matched"), "商品A", candidate(SAME), "2026-09-06", opts);
    expect(result.changed).toBe(true);
  });

  it("matched + 別URL は forceReplaceMatched なしでは置換しない", () => {
    const result = upsertYahooOfferInFrontmatter(fm("matched"), "商品A", candidate(OTHER), "2026-09-06", opts);
    expect(result.changed).toBe(false);
    expect(result.reason).toContain("別URL");
  });

  it("matched + 別URL は forceReplaceMatched で置換する", () => {
    const result = upsertYahooOfferInFrontmatter(fm("matched"), "商品A", candidate(OTHER), "2026-09-06", {
      ...opts,
      forceReplaceMatched: true,
    });
    expect(result.changed).toBe(true);
    expect(result.content).toContain(OTHER);
  });

  it("matchStatus なし（legacy）+ 同一URL は更新される", () => {
    const result = upsertYahooOfferInFrontmatter(fm(null), "商品A", candidate(SAME), "2026-09-06", opts);
    expect(result.changed).toBe(true);
  });
});

describe("入数ゲート（容量に反映されていない入数）", () => {
  const candidate = (name: string, url = "https://example.com/item") => ({
    provider: "yahoo" as const,
    label: "Yahoo!",
    name,
    price: 1000,
    url,
    imageUrl: null,
    available: true,
    sellerName: null,
  });

  it("2026-12-08 の再現: 「1600g 2個 ×3個セット」は入数が曖昧なので 1600g と照合しない", () => {
    const result = evaluateYahooCandidate(
      { name: "ドでか無香空間 無香料 つめ替用 1600g", capacity: "1600g", brand: "小林製薬（無香空間）" },
      candidate("ドでか無香空間 無香料つめ替用1600g 2個  ×3個セット |  お得な2個パック")
    );
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("入数が曖昧");
  });

  it("容量と離れて書かれた入数（300ml ２本セット）は単品の容量と照合しない", () => {
    const result = evaluateYahooCandidate(
      { name: "フィス ホワイト マウスウォッシュ 300mL", capacity: "300mL", brand: null },
      candidate("フィス ホワイト 口臭清涼剤 ホワイトニング マウスウォッシュ300ml ２本セット 美白")
    );
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("入数×2考慮");
  });

  it("記事の容量がセットの総量なら、入数を掛けた容量で照合できる", () => {
    const result = evaluateYahooCandidate(
      { name: "シャボン玉石けん 洗たく槽クリーナー", capacity: "1000g", brand: null },
      candidate("シャボン玉石けん 洗たく槽クリーナー 500g 2個 洗濯槽クリーナー")
    );
    expect(result.ok).toBe(true);
  });

  it("入数1・購入条件（お一人様4個まで・3個ご購入毎に）は入数に数えない", () => {
    expect(findUnaccountedPackQuantities("無香空間 本体 315g 1個 玄関用", "315g")).toEqual([]);
    expect(
      findUnaccountedPackQuantities("ロイヤルカナン インドア 3.5kg ※お一人様4個まで", "3.5kg")
    ).toEqual([]);
    expect(
      findUnaccountedPackQuantities("消臭ミスト 20mL 3個ご購入毎に、クリーナー20mL×1", "20mL")
    ).toEqual([]);
  });

  it("容量・URL 倍率・内訳に入っている入数は反映済みとみなす", () => {
    // 容量の文字列に入っている
    expect(findUnaccountedPackQuantities("メリーズ 186枚×2個セット Mサイズ 372枚 62枚x6セット", "186枚×2個")).toEqual([]);
    // URL の数量倍率と同じ
    expect(findUnaccountedPackQuantities("ペットキレイ ニオイをとる砂 5L 【4個セット】", "5L", 4)).toEqual([]);
    // 内訳表記（672枚 = 56枚×12個・20本 = 4P×5・72個 = 24個入×3個）
    expect(findUnaccountedPackQuantities("おしりふき 672枚 1ケース（56枚×12個）", "672枚")).toEqual([]);
    expect(findUnaccountedPackQuantities("アルカリ乾電池 20本セット 単3 金パナ4P×5", "20本")).toEqual([]);
    expect(
      findUnaccountedPackQuantities("流せるトイレブラシ 1セット(付替ブラシ72個：24個入×3個)", "72個")
    ).toEqual([]);
    // 入数どうしが内訳（5箱×12パック＝60箱）
    expect(
      findUnaccountedPackQuantities("スコッティ 500枚(250組)5箱 ×12パック(60箱) まとめ買い", "500枚×60箱")
    ).toEqual([]);
  });

  it("寸法・型番・組数を入数と読まない", () => {
    expect(findUnaccountedPackQuantities("NEWクレラップ ミニ 15cm×50m プラ刃 1本", "50m")).toEqual([]);
    expect(findUnaccountedPackQuantities("スペアテープ 幅240mm×40周巻 （3巻）", "3巻")).toEqual([]);
    expect(findUnaccountedPackQuantities("ソニッケアー 3本組 HX9043/14 HX9043/91", "3本")).toEqual([]);
    expect(findUnaccountedPackQuantities("スコッティ 400枚 (200組) 5箱×12パック 60箱", "400枚×60箱")).toEqual([]);
  });
});
