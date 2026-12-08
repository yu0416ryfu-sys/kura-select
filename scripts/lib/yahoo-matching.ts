import {
  buildSearchKeyword,
  extractCapacityFromItemName,
  extractCapacityTotal,
  normalizeCapacityTotal,
} from "./frontmatter.ts";
import type { YahooOfferCandidate } from "./yahoo-shopping.ts";

export interface ProductForMatching {
  name: string;
  capacity: string | null;
  brand: string | null; // "" は parseProducts() 側で null に正規化済みの前提
  brandVariants?: string[];
  rakutenUrl?: string | null;
}

export interface EvaluateResult {
  ok: boolean;
  reason: string;
  candidateCapacity?: string | null;
  strictMatch?: boolean;
  urlMultiplier?: number;
  urlIdentityMatch?: boolean;
  brandMatch?: boolean;
  brandFailureReason?: string;
  suggestedBrandAliases?: string[];
}

/**
 * ValueCommerce 経由の Yahoo URL から販売数量倍率を抽出する。
 * 例: ...vc_url=https%3A%2F%2Fstore.shopping.yahoo.co.jp%2Fsundrugec%2F4902011743081x6.html → 6
 * 倍率なし・解析不能の場合は 1 を返す。
 */
export function extractUrlQuantityMultiplier(url: string): number {
  let targetUrl = url;
  const vcMatch = url.match(/vc_url=([^&]+)/);
  if (vcMatch) {
    try { targetUrl = decodeURIComponent(vcMatch[1]); } catch {}
  }
  // JAN コード系（8桁以上の数字）+ x{N} パターン
  const match = targetUrl.match(/\/\d{8,}x(\d+)\.html/);
  if (!match) return 1;
  const n = parseInt(match[1], 10);
  return Number.isFinite(n) && n >= 2 ? n : 1;
}

/** 計測リンクのホスト。ここへは生存確認のリクエストを絶対に投げない。 */
const AFFILIATE_TRACKER_HOSTS = new Set(["ck.jp.ap.valuecommerce.com"]);

/**
 * offer URL から「生存確認のために実際に叩いてよい URL」を取り出す。
 *
 * 記事の Yahoo offer は全件が ValueCommerce の referral リンクで、これを GET すると
 *   1. VC 側に架空クリックが計上され reports/affiliate-performance-log.md の CVR/EPC が汚れる
 *   2. ASP から不正クリック扱いされうる
 *   3. そもそも referral servlet は転送先が死んでいても 200/302 を返すので 404 を検出できない
 * の3つが起きる。したがって vc_url をデコードした転送先だけを返す。
 *
 * 戻り値 null = 生存確認の対象にできない。呼び出し側は必ず skip すること
 * （unwrapAffiliateUrl() と違い、パラメータが無いときに元 URL へフォールバックしない。
 *  フォールバックすると計測リンクをそのまま叩いてしまうため）。
 */
export function resolveOfferTargetUrl(offerUrl: string | null | undefined): string | null {
  if (!offerUrl) return null;

  let parsed: URL;
  try {
    parsed = new URL(offerUrl);
  } catch {
    return null;
  }

  if (!AFFILIATE_TRACKER_HOSTS.has(parsed.hostname)) return parsed.toString();

  // URLSearchParams.get() が既にデコード済みの値を返すので decodeURIComponent は呼ばない
  // （二重デコードすると転送先クエリ内の %26 などが壊れる）。
  const target = parsed.searchParams.get("vc_url");
  if (!target) return null;

  let inner: URL;
  try {
    inner = new URL(target);
  } catch {
    return null;
  }
  // 二重ラップの計測リンクを転送先として受け入れない
  if (AFFILIATE_TRACKER_HOSTS.has(inner.hostname)) return null;
  return inner.toString();
}

function unwrapAffiliateUrl(url: string, param: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.searchParams.get(param) ?? url;
  } catch {
    return null;
  }
}

function extractItemCode(
  url: string,
  affiliateParam: string,
  suffix: string | RegExp = ""
): string | null {
  const targetUrl = unwrapAffiliateUrl(url, affiliateParam);
  if (!targetUrl) return null;
  try {
    const pathname = new URL(targetUrl).pathname;
    const segments = pathname.split("/").filter(Boolean);
    if (segments.length < 2) return null;
    const itemCode = segments.at(-1)?.replace(suffix, "") ?? "";
    return itemCode || null;
  } catch {
    return null;
  }
}

export function extractRakutenItemCode(url: string | null | undefined): string | null {
  if (!url) return null;
  return extractItemCode(url, "pc");
}

export function extractYahooItemCode(url: string): string | null {
  return extractItemCode(url, "vc_url", /\.html$/i);
}

export function hasStrongUrlIdentity(
  rakutenUrl: string | null | undefined,
  yahooUrl: string
): boolean {
  const rakutenCode = extractRakutenItemCode(rakutenUrl)?.toLowerCase();
  const yahooCode = extractYahooItemCode(yahooUrl)?.toLowerCase();
  return Boolean(
    rakutenCode &&
      yahooCode &&
      !/^\d+$/.test(rakutenCode) &&
      rakutenCode === yahooCode
  );
}

export function normalizeYahooMatchText(value: string): string {
  return value.normalize("NFKC").toLowerCase();
}

function containsCapacityExpression(token: string): boolean {
  return /\d+(?:\.\d+)?\s*(?:ml|l|kg|g|枚|本|袋|個|入|パック|巻|ロール|リットル)/i
    .test(token);
}

// Values are normalized because they are compared with normalizeYahooMatchText() output.
const PRODUCT_TYPE_SUFFIXES = ["バスマット"] as const;

function expandYahooMatchTokens(tokens: string[]): string[] {
  return tokens.flatMap((token) => {
    const suffix = PRODUCT_TYPE_SUFFIXES.find(
      (candidate) =>
        token.endsWith(candidate) &&
        token.slice(0, -candidate.length).length >= 2
    );
    return suffix ? [token.slice(0, -suffix.length), suffix] : [token];
  });
}

export function normalizeTokens(value: string): string[] {
  const tokens = normalizeYahooMatchText(buildSearchKeyword(value))
    .split(/[\s　・、。／/｜|]+/)
    .filter((token) => token.length >= 2)
    .filter((token) => !/^[\d.,]+/.test(token))
    .filter((token) => !containsCapacityExpression(token));
  return expandYahooMatchTokens(tokens);
}

export function isLikelySameProduct(currentName: string, candidateName: string): boolean {
  const tokens = normalizeTokens(currentName);
  if (tokens.length === 0) return false;
  const normalizedCandidate = normalizeYahooMatchText(candidateName);
  // 最初のトークン（ブランド名相当）が候補に含まれない場合は別商品と判定
  if (!normalizedCandidate.includes(tokens[0])) return false;
  const matched = tokens.filter((token) => normalizedCandidate.includes(token)).length;
  return matched >= Math.min(2, tokens.length);
}

export function toComparableCapacity(capacity: string | null | undefined) {
  return normalizeCapacityTotal(extractCapacityTotal(capacity ?? ""));
}

export function isSameComparableCapacity(
  a: string | null | undefined,
  b: string | null | undefined
): boolean {
  const aTotal = toComparableCapacity(a);
  const bTotal = toComparableCapacity(b);
  return Boolean(
    aTotal &&
      bTotal &&
      aTotal.total === bTotal.total &&
      aTotal.unit.toLowerCase() === bTotal.unit.toLowerCase()
  );
}

interface DimensionsCm {
  shortSide: number;
  longSide: number;
}

function extractSingleItemDimensionsCm(
  value: string,
  options: { requireExplicitSingleItem: boolean }
): DimensionsCm | null {
  const normalized = normalizeYahooMatchText(value);
  const dimensions = [...normalized.matchAll(
    /(\d+(?:\.\d+)?)\s*[×x*＊]\s*(\d+(?:\.\d+)?)\s*cm/g
  )];
  if (dimensions.length !== 1) return null;
  if (options.requireExplicitSingleItem && !/\b1\s*枚(?!\d)/.test(normalized)) {
    return null;
  }
  if (
    !options.requireExplicitSingleItem &&
    /(?:[2-9]|\d{2,})\s*(?:枚|個|点|組|セット|パック)/.test(normalized)
  ) {
    return null;
  }

  const sides = [
    Number.parseFloat(dimensions[0][1]),
    Number.parseFloat(dimensions[0][2]),
  ].sort((a, b) => a - b);
  return { shortSide: sides[0], longSide: sides[1] };
}

export function isSameSingleItemDimensions(
  currentCapacity: string | null | undefined,
  candidateName: string
): boolean {
  if (!currentCapacity) return false;
  const current = extractSingleItemDimensionsCm(currentCapacity, {
    requireExplicitSingleItem: true,
  });
  const candidate = extractSingleItemDimensionsCm(candidateName, {
    requireExplicitSingleItem: false,
  });
  return Boolean(
    current &&
      candidate &&
      current.shortSide === candidate.shortSide &&
      current.longSide === candidate.longSide
  );
}

// ─── brand 照合ヘルパー ──────────────────────────────────────────────────────

/**
 * brand 値を buildSearchKeyword で正規化して小文字化する。
 * primary brand や brandVariants に使う。
 */
function normalizeBrandToken(value: string): string {
  return normalizeYahooMatchText(buildSearchKeyword(value));
}

function normalizeSupplementalCapacity(value: string | null): string {
  return value
    ? value.normalize("NFKC").replace(/[×xX*＊]/g, " ").replace(/\s+/g, " ").trim()
    : "";
}

export function buildYahooSupplementalSearchQuery(
  product: ProductForMatching
): string | null {
  const capacity = normalizeSupplementalCapacity(product.capacity);
  if (!capacity || capacity.length >= 40) return null;

  const brand = product.brand
    ? normalizeYahooMatchText(product.brand).replace(/\s*\(.+?\)/g, "").trim()
    : "";
  const prefixTokens = [...new Set([
    ...brand.split(/\s+/),
    ...normalizeTokens(product.name),
  ].filter(Boolean))];
  const maxPrefixLength = 40 - capacity.length - 1;
  while (prefixTokens.length > 0 && prefixTokens.join(" ").length > maxPrefixLength) {
    prefixTokens.pop();
  }

  const query = [...prefixTokens, capacity].filter(Boolean).join(" ");
  const primaryQuery = normalizeYahooMatchText(buildSearchKeyword(product.name));
  return query && normalizeYahooMatchText(query) !== primaryQuery ? query : null;
}

/**
 * brand 値をスペース・区切り文字で分割したサブトークン配列を返す。
 * 「花王 ビオレ」→ ["花王", "ビオレ"] のようなスペース表記ゆれの吸収に使う。
 * 2文字未満のトークンは除外する。
 */
function splitBrandSubTokens(value: string): string[] {
  return normalizeBrandToken(value)
    .split(/[\s　・_\-]+/)
    .filter((token) => token.length >= 2);
}

/**
 * 文字列からカタカナ連続語（2文字以上）を重複なく抽出する。
 * brand 照合失敗時のエイリアス提案に使う。
 */
function extractKatakanaRuns(value: string): string[] {
  return [...value.matchAll(/[ァ-ヴー]{2,}/g)]
    .map((m) => m[0])
    .filter((token, index, all) => all.indexOf(token) === index);
}

/**
 * strictMatch 失敗時にエイリアス候補を提案する。
 * frontmatter へ自動反映せず、レポート提案にのみ使う。
 *
 * 条件:
 * 1. candidateName に product.name の主要トークンが含まれる（allTokensMatch が呼び元で確認済み）
 * 2. product.name と candidateName の共通カタカナ連続語を候補にする
 * 3. 英字ブランド（THE, VT, P&G 等）が含まれる場合は英字接頭辞 + カタカナ連続語も追加する
 */
function suggestBrandAliases(product: ProductForMatching, candidateName: string): string[] {
  const productRuns = new Set(extractKatakanaRuns(product.name));
  const candidateRuns = extractKatakanaRuns(candidateName).filter((token) =>
    productRuns.has(token)
  );
  const prefixedRuns: string[] = [];
  if (product.brand && /\b[A-Za-z][A-Za-z&.]*\b/.test(product.brand)) {
    const prefix = candidateName.match(/\b[A-Za-z][A-Za-z&.]*\b/)?.[0];
    if (prefix) {
      for (const token of candidateRuns) {
        prefixedRuns.push(`${prefix}${token}`);
      }
    }
  }
  return [...new Set([...prefixedRuns, ...candidateRuns])];
}

// ─── Step 3: 固有語フォールバック ───────────────────────────────────────────

/**
 * 汎用商品語セット。hasDistinctiveProductToken の除外対象。
 * カテゴリ名・機能訴求語・製品タイプ・汎用成分語を含む。
 * 6文字未満のトークンは length チェックで自動除外されるが、可読性のために含める。
 * 追加ルール: Step 2 レポートで誤昇格リスクが確認された語のみ追加する。
 * ブランド名・シリーズ名として使われる語は単独で追加しない。
 */
const GENERIC_PRODUCT_TOKENS = new Set([
  // ─── カテゴリ名（6文字以上のみ実際に適用される）───
  "ペーパータオル",     // 7文字
  "キッチンタオル",     // 7文字
  "トイレットペーパー", // 9文字
  "ウェットティッシュ", // 9文字
  "おしりふき",         // 5文字（length < 6 で自動除外）
  "ボディソープ",       // 6文字
  "ボディーソープ",     // 7文字
  "シャンプー",         // 5文字（自動除外）
  "トリートメント",     // 7文字
  // ─── 機能訴求語 ───────────────────────────────────
  "肌にやさしい",       // 6文字
  "やわらか素材",       // 6文字
  "やわらかタイプ",     // 7文字
  // ─── 製品タイプ・販売形態 ────────────────────────
  "スポットパッチ",     // 7文字
  "詰め替え",           // 4文字（自動除外）
  "つめかえ",           // 4文字（自動除外）
  "まとめ買い",         // 5文字（自動除外）
  "大容量",             // 3文字（自動除外）
  "薬用",               // 2文字（自動除外）
  "セット",             // 3文字（自動除外）
  "パッチ",             // 3文字（自動除外）
  // ─── 成分・機能（汎用） ──────────────────────────
  "cica",               // 4文字（自動除外）
]);

/**
 * brand 照合に失敗した場合の最終フォールバック。
 * 商品名トークンのうち「6文字以上かつ汎用語でない固有語」が候補名に含まれるかを判定する。
 * allTokensMatch && !brandMatch のときのみ呼び出す。
 */
function hasDistinctiveProductToken(tokens: string[], normCandidate: string): boolean {
  return tokens.some((token) => {
    if (token.length < 6) return false;
    if (GENERIC_PRODUCT_TOKENS.has(token)) return false;
    return normCandidate.includes(token);
  });
}

/** 送り仮名ゆれの既知マッピング。直接 includes が失敗したトークンのフォールバック候補を返す */
const OKURIGANA_TOKEN_ALIASES: Readonly<Record<string, readonly string[]>> = {
  "詰め替え": ["詰替"],
  "つめかえ": ["詰替", "詰め替え"],
  "取り替え": ["取替"],
  "取替え":   ["取替"],
};

function getOkuriganaAliases(token: string): readonly string[] {
  return OKURIGANA_TOKEN_ALIASES[token] ?? [];
}

/**
 * Yahoo 候補として採用しない出品形態。
 *
 * 数量違い（ケース売り・○個セット・まとめ買い）は capacity 整合が既に弾いているので
 * ここには入れない。ここで弾くのは「同一商品として価格比較する対象にならない」出品。
 *
 * ⚠ 売り文句として現れる語は入れない。2026-09-06 に 'アウトレット' / '訳あり' / 'わけあり' を
 *   候補に挙げたところ、rice の rank2（実データ）の出品名
 *   「…お米 白米 安い 令和7年産 訳あり ブレンド米『国内産令和7年農家直米白米10kg』」に
 *   反応して、既に matched になっている正当な offer を落とした。
 *   出品形態を一意に示す語だけに限定する。
 */
export const YAHOO_EXCLUDED_LISTING_TERMS = [
  "ふるさと納税",
  "返礼品",
  "中古",
  "福袋",
  "レンタル",
] as const;

/** 候補名に採用不可の出品形態語が含まれるか。両辺とも同じ正規化を通して比較する。 */
export function findExcludedListingTerms(name: string): string[] {
  const text = normalizeYahooMatchText(name);
  return YAHOO_EXCLUDED_LISTING_TERMS.filter((term) =>
    text.includes(normalizeYahooMatchText(term))
  );
}

/**
 * 候補名にある「入数（パック数）」のうち、抽出した容量に反映されていないものを返す。
 *
 * extractCapacityFromItemName() は「1600g 2個」「52枚 【4個セット販売】」のように
 * 容量と入数が離れて書かれた出品名から入数を落とし、単品の容量だけを返す。
 * そのまま capacity 一致とすると、セット品を単品として照合してしまう
 * （2026-12-08: mukokukan rank1 が「1600g 2個 ×3個セット」¥5,577 に 1600g として matched）。
 *
 * 次のどれかに当たる入数は「反映済み」として返さない:
 *   - 抽出した容量の文字列に同じ入数がある（例: 容量「186枚×2個」と「2個セット」）
 *   - URL の数量倍率と同じ（例: 「【4個セット】」と URL の x4）
 *   - 出品名にある別の容量 M が M×N＝抽出容量 になる内訳表記（例: 「672枚 1ケース（56枚×12個）」）
 * 「お一人様4個まで」「3個ご購入毎に」のような購入条件と、入数1は数えない。
 */
// 「組」はティッシュの「400枚(200組)」のように容量の言い換えに使われるので入れない
const PACK_UNIT_SOURCE = "(?:個|袋|本|箱|パック|ケース|コ|缶)";
// 「×」「*」はそのまま、英字の x は型番（HX9043）を拾わないよう英字の直後では数えない
const TIMES_SOURCE = "(?:×|\\*|(?<![a-zA-Z])[xX])";
const PACK_QUANTITY_PATTERNS: readonly RegExp[] = [
  // 2個 / 4袋 / 60本入 / 3個セット / 2個パック
  new RegExp(`(?<![\\d.,])(\\d+)\\s*${PACK_UNIT_SOURCE}(?:入り?)?(?:セット|パック)?`, "g"),
  // 2セット
  /(?<![\d.,])(\d+)\s*セット/g,
  // ×3個 / x6セット / (1個×5) / ×15 — 直後が容量・寸法の単位なら入数ではない（22cm×50m・×40周巻）
  new RegExp(
    `${TIMES_SOURCE}\\s*(\\d+)(?![\\d.])(?=\\s*(?:${PACK_UNIT_SOURCE}|セット|入|[)）\\]】|｜/、,]|\\s|$))`,
    "g"
  ),
];
const PURCHASE_CONDITION_AFTER = /^\s*(?:まで|ご購入|購入|以上|毎|ごと)/;
const PURCHASE_CONDITION_BEFORE = /(?:お一人様|一人|おひとり様)\s*$/;
// 内訳の照合に使う「数＋単位」。x の直前（15gx4・62枚x6）でも単位として読む
const NAME_AMOUNT_PATTERN =
  /(\d+(?:\.\d+)?)\s*(kg|g|ml|l|m|枚|錠|ロール|包|回|個|本|袋|箱|パック|p)(?![a-wyz])/gi;
const COUNT_UNITS = new Set(["枚", "錠", "ロール", "包", "回", "個", "本", "袋", "箱", "パック", "p"]);

/** 内訳照合用に「数＋単位」を正規化する。数を数える単位は同じ "count" にまとめる */
function toBreakdownAmount(value: number, unit: string): { total: number; unit: string } | null {
  const lower = unit.toLowerCase();
  if (COUNT_UNITS.has(lower)) return { total: value, unit: "count" };
  return toComparableCapacity(`${value}${unit}`);
}

export function findUnaccountedPackQuantities(
  candidateName: string,
  candidateCapacity: string | null,
  urlMultiplier = 1
): number[] {
  if (!candidateCapacity) return [];
  const name = candidateName.normalize("NFKC");
  const capacityText = candidateCapacity.normalize("NFKC");
  const rawCapacityTotal = toComparableCapacity(capacityText);
  const capacityTotal = rawCapacityTotal
    ? toBreakdownAmount(rawCapacityTotal.total, rawCapacityTotal.unit)
    : null;

  const quantities = new Set<number>();
  for (const pattern of PACK_QUANTITY_PATTERNS) {
    for (const m of name.matchAll(pattern)) {
      const n = parseInt(m[1], 10);
      if (!Number.isFinite(n) || n < 2) continue;
      const start = m.index ?? 0;
      const end = start + m[0].length;
      if (PURCHASE_CONDITION_BEFORE.test(name.slice(Math.max(0, start - 8), start))) continue;
      if (PURCHASE_CONDITION_AFTER.test(name.slice(end))) continue;
      quantities.add(n);
    }
  }

  // 出品名にある「数＋単位」（内訳の候補）。「4P×5」「24個入×3個」のような数える単位も含める
  const nameMeasures = [...name.matchAll(NAME_AMOUNT_PATTERN)]
    .map((m) => toBreakdownAmount(parseFloat(m[1]), m[2]))
    .filter((v): v is NonNullable<typeof v> => Boolean(v));

  const unaccounted = [...quantities].filter((n) => {
    if (n === urlMultiplier) return false;
    const inCapacity =
      new RegExp(`${TIMES_SOURCE}\\s*${n}(?!\\d)`).test(capacityText) ||
      new RegExp(`(?<![\\d.])${n}\\s*(?:${PACK_UNIT_SOURCE}|セット)`).test(capacityText);
    if (inCapacity) return false;
    if (
      capacityTotal &&
      nameMeasures.some(
        (m) =>
          m.unit.toLowerCase() === capacityTotal.unit.toLowerCase() &&
          Math.abs(m.total * n - capacityTotal.total) < 1e-6
      )
    ) {
      return false;
    }
    return true;
  });

  // 入数どうしが内訳になっている（「5箱 ×12パック(60箱)」で容量が60箱）なら、積が容量側の入数と一致する
  if (unaccounted.length > 1) {
    const product = unaccounted.reduce((acc, n) => acc * n, 1);
    const capacityNumbers = (capacityText.match(/\d+/g) ?? []).map((v) => parseInt(v, 10));
    if (capacityNumbers.includes(product)) return [];
  }
  return unaccounted;
}

export function evaluateYahooCandidate(
  product: ProductForMatching,
  candidate: YahooOfferCandidate
): EvaluateResult {
  // 出品形態ゲート: ふるさと納税・中古など、同一商品として価格比較できない出品を最初に落とす。
  // 商品名トークンが完全一致しても採用しないので isLikelySameProduct より前に置く。
  const excludedTerms = findExcludedListingTerms(candidate.name);
  if (excludedTerms.length > 0) {
    return { ok: false, reason: `出品形態が対象外（${excludedTerms.join(", ")}）` };
  }

  // 基本チェック: isLikelySameProduct は変更しない（ok 判定に brand は使わない）
  if (!isLikelySameProduct(product.name, candidate.name)) {
    return { ok: false, reason: "商品名トークン不一致" };
  }

  const currentCapacity = product.capacity;
  const candidateCapacity = extractCapacityFromItemName(candidate.name);

  if (!currentCapacity) {
    return { ok: false, reason: "既存capacityなし" };
  }

  // URL 由来の数量倍率を取得し、capacity に反映する。
  // 寸法フォールバックは単品に限定し、URL が x2 以上なら許可しない。
  const urlMultiplier = extractUrlQuantityMultiplier(candidate.url);
  const dimensionMatch =
    urlMultiplier === 1 &&
    isSameSingleItemDimensions(currentCapacity, candidate.name);
  if (!candidateCapacity && !dimensionMatch) {
    return { ok: false, reason: "Yahoo候補からcapacity抽出不可", candidateCapacity: null };
  }

  let effectiveCandidateCapacity: string | null = candidateCapacity;
  if (candidateCapacity && urlMultiplier > 1) {
    const alreadyIncluded = new RegExp(
      `[×xX*＊]\\s*${urlMultiplier}(?:[^\\d]|$)`
    ).test(candidateCapacity);
    if (!alreadyIncluded) {
      const extracted = extractCapacityTotal(candidateCapacity);
      if (extracted) {
        effectiveCandidateCapacity = `${extracted.total * urlMultiplier}${extracted.unit}`;
      }
    }
  }
  // 入数ゲート: 容量に反映されていない入数が出品名にあれば、セット品として容量を掛け直す。
  // 入数が2種類以上（「2個 ×3個セット」）なら総量を決められないので採用しない。
  const unaccountedQuantities = findUnaccountedPackQuantities(
    candidate.name,
    candidateCapacity,
    urlMultiplier
  );
  if (unaccountedQuantities.length > 1) {
    return {
      ok: false,
      reason: `入数が曖昧（${unaccountedQuantities.map((n) => `×${n}`).join("・")}）`,
      candidateCapacity: effectiveCandidateCapacity,
      urlMultiplier,
    };
  }
  if (unaccountedQuantities.length === 1 && effectiveCandidateCapacity) {
    const packQuantity = unaccountedQuantities[0];
    const extracted = extractCapacityTotal(effectiveCandidateCapacity);
    if (!extracted) {
      return {
        ok: false,
        reason: `入数×${packQuantity}を容量に反映できない`,
        candidateCapacity: effectiveCandidateCapacity,
        urlMultiplier,
      };
    }
    const packCapacity = `${extracted.total * packQuantity}${extracted.unit}`;
    if (!isSameComparableCapacity(currentCapacity, packCapacity)) {
      return {
        ok: false,
        reason: `capacity不一致（入数×${packQuantity}考慮: ${packCapacity} vs ${currentCapacity}）`,
        candidateCapacity: packCapacity,
        urlMultiplier,
      };
    }
    effectiveCandidateCapacity = packCapacity;
  }
  if (
    !dimensionMatch &&
    !isSameComparableCapacity(currentCapacity, effectiveCandidateCapacity)
  ) {
    return {
      ok: false,
      reason: urlMultiplier > 1
        ? `capacity不一致（URL倍率×${urlMultiplier}考慮: ${effectiveCandidateCapacity} vs ${currentCapacity}）`
        : "capacity不一致",
      candidateCapacity: effectiveCandidateCapacity,
      urlMultiplier,
    };
  }

  // strictMatch: matched 昇格可否の判定（案A + 案B）
  // normCandidate は全文照合用のため buildSearchKeyword（40文字制限あり）を使わず
  // 候補名をそのまま小文字化する。後半にブランド名が出る商品名で切り捨てが起きるのを防ぐ。
  const tokens = normalizeTokens(product.name);
  const normCandidate = normalizeYahooMatchText(candidate.name);
  // 送り仮名ゆれ対応: 直接一致しない場合のみ既知 alias でフォールバック照合する
  const allTokensMatch = tokens.length > 0 && tokens.every((t) => {
    if (normCandidate.includes(t)) return true;
    return getOkuriganaAliases(t).some((alias) => normCandidate.includes(alias));
  });
  // 案A: brand フィールドがある場合は matched 昇格の追加条件として照合する
  // ok 判定には影響させない（品種・パッケージ違いをブロックするための追加ゲート）
  // "王子ネピア（ネピア）" のように括弧内にブランド略称がある場合、
  // buildSearchKeyword は括弧を除去するため "王子ネピア" のみになる。
  // Yahoo 候補名に略称 "ネピア" しか出ない場合でも一致できるよう、
  // 括弧内エイリアスも候補トークンとして追加する。
  // 括弧内エイリアスは人間が確認した照合語のため、buildSearchKeyword を通さず
  // trim + toLowerCase のみにして現行挙動を維持する。
  const primaryBrand = product.brand ? normalizeBrandToken(product.brand) : "";
  const brandAliases: string[] = product.brand
    ? [...product.brand.matchAll(/[（(]([^）)]+)[）)]/g)]
        .map((m) => normalizeYahooMatchText(m[1].trim()))
        .filter((a) => a.length >= 2 && a !== primaryBrand)
    : [];
  // Step 4: brandVariants（省略可能フィールド）も照合トークンに追加する
  const explicitBrandVariants = (product.brandVariants ?? [])
    .map((v) => normalizeBrandToken(v))
    .filter((v) => v.length >= 2);
  const brandTokens = primaryBrand
    ? [primaryBrand, ...brandAliases, ...explicitBrandVariants]
    : [...brandAliases, ...explicitBrandVariants];
  // Step 1: 案B サブトークン照合 — "花王 ビオレ" / "花王ビオレ" などスペース表記ゆれを吸収する
  // サブトークンが1つの場合は directBrandMatch と等価なので subTokenBrandMatch は適用しない。
  const brandSubTokens = product.brand ? splitBrandSubTokens(product.brand) : [];
  const directBrandMatch = brandTokens.some((t) => normCandidate.includes(t));
  const subTokenBrandMatch =
    brandSubTokens.length > 1 && brandSubTokens.every((t) => normCandidate.includes(t));
  const brandMatch = brandTokens.length === 0 || directBrandMatch || subTokenBrandMatch;
  // Step 3: brand 照合に失敗した場合、固有語フォールバックで strictMatch を補完する。
  // allTokensMatch が前提条件。brand が一致しなくても商品固有語が一致すれば matched 昇格を許可する。
  const distinctiveProductTokenMatch =
    !brandMatch && hasDistinctiveProductToken(tokens, normCandidate);
  const urlIdentityMatch = hasStrongUrlIdentity(product.rakutenUrl, candidate.url);
  const strictMatch =
    allTokensMatch && (brandMatch || distinctiveProductTokenMatch || urlIdentityMatch);

  // Step 2: strictMatch が brand 失敗かつ固有語フォールバックでも補完できない場合のみ報告する
  let brandFailureReason: string | undefined;
  let suggestedBrandAliases: string[] | undefined;
  if (allTokensMatch && !brandMatch && !distinctiveProductTokenMatch && !urlIdentityMatch) {
    brandFailureReason = "brand token not found in Yahoo candidate";
    suggestedBrandAliases = suggestBrandAliases(product, candidate.name);
  }

  return {
    ok: true,
    reason: "capacity一致",
    candidateCapacity,
    strictMatch,
    urlMultiplier,
    urlIdentityMatch,
    brandMatch,
    brandFailureReason,
    suggestedBrandAliases,
  };
}
