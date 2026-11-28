/**
 * 楽天商品検索APIを使って商品データを取得し、記事のフロントマターを更新するスクリプト
 *
 * 必要な環境変数（.env に設定）:
 *   RAKUTEN_APPLICATION_ID  — 楽天 Web Service アプリID
 *   RAKUTEN_ACCESS_KEY      — 楽天 Web Service アクセスキー
 *   PUBLIC_RAKUTEN_AFFILIATE_ID — 楽天アフィリエイトID（アフィリエイトURL生成用）
 *
 * 使い方:
 *   node scripts/update-products.mjs
 *   node scripts/update-products.mjs --dry-run  # ファイルを書き換えず結果だけ表示
 *   node scripts/update-products.mjs --file=diaper*  # ワイルドカード指定
 *   node scripts/update-products.mjs --file=/^diaper-(newborn|tape)/  # 正規表現指定
 *
 * 更新対象フィールド: price / rating / reviewCount / rakutenUrl / imageUrl
 * バックアップ: 実行前に <ファイル名>.bak を自動作成
 */

import { readFileSync, writeFileSync, appendFileSync, readdirSync, existsSync, mkdirSync, renameSync } from 'fs';
import { resolve, join, basename, dirname } from 'path';
import { spawnSync } from 'child_process';
import { extractProductNames, buildSearchKeyword, updateProductInFrontmatter, extractProductSnapshot, extractProductSnapshotByRank, extractProductCapacity, extractProductRakutenUrl, extractCapacityTotal, normalizeCapacityTotal, calcPricePerUnit, getArticleTargetUnit, extractCapacityFromItemName, analyzeCapacityFromItemName, isMultiMeasureVariantItemName, isSalesQuantityVariantItemName, hasVariantPriceRange, RAKUTEN_PRICE_RANGE_ELEMENTS, pickSalePriceRange, mergeExistingMeasureWithSalesQuantity, isSameMeasureBaseWithExistingQuantity, isCutNotationOfSameCapacity, isSalesQuantityCapacity, hasMeasureCapacity, isLikelySalesQuantityCapacityMisread, removeProductFromFrontmatter, reorderProductsByPricePerUnit, syncPricePerUnitWithPolicy, limitProductsByRank, syncTitleProductCount, updateUpdatedAt, fixNameCapacityConflicts, extractAllProductsData, extractArticleTitle, extractArticleCategory, extractArticleType, isProductManagedArticle, isRankedArticle, buildArticleSearchKeyword } from './lib/frontmatter.ts';
import { PAIR_AS_ONE_USE_ARTICLES } from '../src/lib/capacity.ts';
import { applyAiCapacityToContent, buildProcessedAiCapacityFrozenProduct, buildCapacityReviewInputItem, computePendingFinalization, isSameRakutenItemUrl, parseJsonlPreservingRaw } from './lib/ai-capacity.ts';
import { markProviderOffersForReview } from './lib/yahoo-offers.ts';
import { parseRakutenItemUrl, toDirectItemUrl, toRakutenUrlKey, collectOtherProductUrlKeys, findDuplicateUrlProduct, findDuplicateUrlGroups, checkAiMatchReplaceDuplicate, selectNonDuplicateItem, buildItemCodeKeywords } from './lib/rakuten-url.ts';
import { stripCapacityForKeyword, buildProductMatchSearchKeywords, createCandidateSelector } from './lib/product-match-keywords.ts';
import { CATEGORY_SEARCH_RULES, getAdditionSearchRule, resolveArticleSearchRule, checkAdditionCandidateCategory, getAdditionCandidateDiagnostics, scoreAdditionCandidate, isAllowedCapacityUnit, getPriceFrozenVariantNameReason } from './lib/search-rules.ts';
import { isLikelySameProductName } from './lib/product-name-match.ts';
import { appendPriceHistorySnapshot, buildProductKey } from './lib/price-history.ts';
import { RAKUTEN_POINT_ELEMENTS, pickPointFields, buildObservation, diffAgainstState, buildRunSummary, readState, writeObservationRun, formatObservedAtJst } from './lib/price-observations.ts';
import { capacityInputPath, additionReportPaths } from './lib/report-paths.ts';

const DRY_RUN = process.argv.includes('--dry-run');
// 記事を書き換えない観測モード（価格とポイント倍率を --observe-out のディレクトリに書くだけ）
const OBSERVE_ONLY = process.argv.includes('--observe-only');
const OBSERVE_OUT = process.argv.find(a => a.startsWith('--observe-out='))?.split('=').slice(1).join('=') || null;
const VERBOSE = process.argv.includes('--verbose');
// 記事への genreId 書き込みは既定で有効（2026-09-09 の初回一括投入をもって既定を反転）。
// --no-write-genre-id で無効化できる。無効時も API からの取得（elements）と
// check-genre-fit の読み取りは動く。
const WRITE_GENRE_ID = !process.argv.includes('--no-write-genre-id');
const CHECK_REPLACEMENTS = process.argv.includes('--check-replacements');
const CHECK_ADDITIONS = process.argv.includes('--check-additions');
// Phase 0.6: 実出品名の書き出し（write-only。記事ファイルは一切触らない）
const DUMP_ITEM_NAMES = process.argv.find(a => a.startsWith('--dump-item-names='))?.split('=').slice(1).join('=') || null;
// --slug=foo は --file=foo-comparison.md の別名
const SLUG_FILTER = process.argv.find(a => a.startsWith('--slug='))?.split('=')[1] ?? null;
const FILE_FILTER = process.argv.find(a => a.startsWith('--file='))?.split('=')[1]
  ?? (SLUG_FILTER ? `${SLUG_FILTER}-comparison.md` : null);
const THRESHOLD = parseFloat(process.argv.find(a => a.startsWith('--threshold='))?.split('=')[1] ?? '2');
const TARGET_COUNT = parseInt(process.argv.find(a => a.startsWith('--target='))?.split('=')[1] ?? '15');
const CHECK_TARGET_COUNT = (() => {
  const raw = process.argv.find(a => a.startsWith('--check-target-count='))?.split('=')[1];
  if (raw == null) return null;
  if (!/^\d+$/.test(raw)) {
    console.error(`❌ --check-target-count の値が不正です: "${raw}"（0以上の整数を指定してください）`);
    process.exit(1);
  }
  return parseInt(raw, 10);
})();
const CONCURRENCY = parsePositiveIntArg('--concurrency=', 6, { min: 1, max: 8 });
const API_INTERVAL_MS = parsePositiveIntArg('--api-interval=', 1000, { min: 0, max: 10000 });
const CHECKPOINT_MODE = (() => {
  const raw = process.argv.find(a => a.startsWith('--checkpoint='))?.split('=')[1] ?? 'article';
  if (raw === 'article' || raw === 'product') return raw;
  console.error(`❌ --checkpoint の値が不正です: "${raw}"（article / product を指定してください）`);
  process.exit(1);
})();

function normalizeArticleFileName(value) {
  return basename(String(value ?? '').replace(/\\/g, '/')).trim();
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function globToRegExp(glob) {
  let source = '';
  for (const ch of glob) {
    if (ch === '*') source += '.*';
    else if (ch === '?') source += '.';
    else source += escapeRegExp(ch);
  }
  return new RegExp(`^${source}$`);
}

function parseSlashRegExp(value) {
  const match = String(value).match(/^\/(.+)\/([dgimsuvy]*)$/);
  if (!match) return null;
  return new RegExp(match[1], match[2]);
}

function matchesFileFilter(file, rawFilter = FILE_FILTER) {
  if (!rawFilter) return true;

  const filter = normalizeArticleFileName(rawFilter);
  const fileName = normalizeArticleFileName(file);
  const fileStem = fileName.replace(/\.md$/, '');
  const filterStem = filter.replace(/\.md$/, '');

  const slashRegex = parseSlashRegExp(rawFilter);
  if (slashRegex) return slashRegex.test(fileName) || slashRegex.test(fileStem);

  if (/[*?]/.test(filter)) {
    const re = globToRegExp(filter);
    return re.test(fileName) || re.test(fileStem);
  }

  return fileName === filter || fileStem === filterStem;
}

function parsePositiveIntArg(prefix, fallback, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = process.argv.find(a => a.startsWith(prefix))?.split('=')[1];
  const parsed = raw == null ? fallback : parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function formatLogValue(value, type = 'text') {
  if (value === null || value === undefined || value === '') return '-';
  if (type === 'price' && typeof value === 'number') return `¥${value.toLocaleString()}`;
  if (type === 'count' && typeof value === 'number') return `${value.toLocaleString()}件`;
  return `"${String(value)}"`;
}

function formatCapacityTotal(total) {
  if (!total) return '-';
  return `${total.total.toLocaleString()}${total.unit}`;
}

function pushChangeLine(lines, label, before, after, type = 'text') {
  const normalizedBefore = before ?? null;
  const normalizedAfter = after ?? null;
  if (normalizedBefore === normalizedAfter) return false;
  lines.push(`${label}: ${formatLogValue(before, type)} -> ${formatLogValue(after, type)}`);
  return true;
}

function buildAfterSnapshot(before, updates) {
  return {
    rank: before?.rank ?? 0,
    name: updates.newName ?? before?.name ?? '',
    price: updates.price !== null ? updates.price : before?.price ?? null,
    priceMax: updates.clearVariantPrice
      ? null
      : (updates.priceMax != null ? updates.priceMax : before?.priceMax ?? null),
    rating: updates.rating !== null ? updates.rating : before?.rating ?? null,
    reviewCount: updates.reviewCount !== null ? updates.reviewCount : before?.reviewCount ?? null,
    rakutenUrl: updates.affiliateUrl || (before?.rakutenUrl ?? null),
    imageUrl: updates.imageUrl || (before?.imageUrl ?? null),
    capacity: updates.newCapacity ?? before?.capacity ?? null,
    // 価格帯商品は単価を持たない（update 関数が pricePerUnit キーを削除する）
    pricePerUnit: updates.priceMax != null
      ? null
      : (updates.pricePerUnit != null ? updates.pricePerUnit : before?.pricePerUnit ?? null),
    genreId: updates.genreId || (before?.genreId ?? null),
  };
}

function isSameComparableCapacity(a, b) {
  const aTotal = normalizeCapacityTotal(extractCapacityTotal(a ?? ''));
  const bTotal = normalizeCapacityTotal(extractCapacityTotal(b ?? ''));
  return Boolean(
    aTotal &&
    bTotal &&
    aTotal.total === bTotal.total &&
    aTotal.unit.toLowerCase() === bTotal.unit.toLowerCase()
  );
}

function buildProductLogLines({ before, after, data, extractedCap, oldComparable, apiComparable, capacityNotes }) {
  const lines = [];
  lines.push(`capacity(API抽出): ${formatLogValue(extractedCap)} -> ${formatCapacityTotal(apiComparable)}`);
  pushChangeLine(lines, 'name', before?.name, after.name);
  pushChangeLine(lines, 'price', before?.price, after.price, 'price');
  pushChangeLine(lines, 'priceMax', before?.priceMax, after.priceMax, 'price');
  pushChangeLine(lines, 'rating', before?.rating, after.rating);
  pushChangeLine(lines, 'reviewCount', before?.reviewCount, after.reviewCount, 'count');
  pushChangeLine(lines, 'capacity', before?.capacity, after.capacity);
  pushChangeLine(lines, 'pricePerUnit', before?.pricePerUnit, after.pricePerUnit);
  pushChangeLine(lines, 'genreId', before?.genreId, after.genreId);
  if (VERBOSE) {
    lines.push(`楽天商品名: ${formatLogValue(data.name)}`);
    lines.push(`capacity(既存比較値): ${formatCapacityTotal(oldComparable)}`);
    lines.push(`capacity(API比較値): ${formatCapacityTotal(apiComparable)}`);
    lines.push(`rakutenUrl(既存): ${formatLogValue(before?.rakutenUrl)}`);
    lines.push(`rakutenUrl(API): ${formatLogValue(data.affiliateUrl)}`);
    lines.push(`imageUrl(既存): ${formatLogValue(before?.imageUrl)}`);
    lines.push(`imageUrl(API): ${formatLogValue(data.imageUrl)}`);
  } else {
    if ((before?.rakutenUrl ?? null) !== (after.rakutenUrl ?? null)) lines.push('rakutenUrl: 変更あり');
    if ((before?.imageUrl ?? null) !== (after.imageUrl ?? null)) lines.push('imageUrl: 変更あり');
  }
  capacityNotes.forEach(note => lines.push(note));
  return lines;
}

// ─── 環境変数を読み込み（.env またはプロセス環境変数） ─────────────────────────
function isSameNormalizedTotal(a, b) {
  return Boolean(
    a &&
    b &&
    a.total === b.total &&
    a.unit.toLowerCase() === b.unit.toLowerCase()
  );
}

function shouldReviewCapacity({ method, capacity, capacityAnalysis, oldComparable, proposedComparable, shouldFreezePriceCapacity }) {
  const reasons = [];

  if (shouldFreezePriceCapacity) reasons.push('multiple capacity variant or manual/API conflict');
  if (capacityAnalysis.confidence !== 'high') reasons.push(...capacityAnalysis.reasons);
  if (oldComparable && proposedComparable && !isSameNormalizedTotal(oldComparable, proposedComparable)) {
    reasons.push('existing capacity and API extracted capacity differ');
  }
  if (!capacityAnalysis.capacity && capacity) {
    reasons.push('API item name has no parseable capacity; keep existing capacity');
  }

  return {
    needsReview: reasons.length > 0,
    reasons: [...new Set(reasons)],
  };
}

function buildCapacityReviewItem({ file, category, method, currentSnapshot, data, capacityAnalysis, extractedCap, reviewReasons, action }) {
  return buildCapacityReviewInputItem({
    file,
    category,
    method,
    currentSnapshot,
    data,
    capacityAnalysis,
    extractedCap,
    reviewReasons,
    action,
  });
}

function formatCapacityReviewMarkdown(items, today) {
  const lines = [
    '# capacity review report',
    '',
    `Generated: ${today}`,
    `Items: ${items.length}`,
    '',
  ];

  for (const item of items) {
    lines.push(`## ${item.articleFile}`);
    lines.push('');
    lines.push(`### ${item.current.name || item.api.itemName || '(no name)'}`);
    lines.push(`- method: ${item.method}`);
    lines.push(`- current name: ${item.current.name || '-'}`);
    lines.push(`- current capacity: ${item.current.capacity ?? '-'}`);
    lines.push(`- current pricePerUnit: ${item.current.pricePerUnit ?? '-'}`);
    lines.push(`- API itemName: ${item.api.itemName || '-'}`);
    lines.push(`- API extracted capacity: ${item.ruleAnalysis.extractedCapacity ?? '-'}`);
    lines.push(`- confidence: ${item.ruleAnalysis.confidence}`);
    lines.push(`- action: ${item.action}`);
    lines.push(`- rakutenUrl: ${item.api.itemUrl || item.api.affiliateUrl || '-'}`);
    lines.push('- reasons:');
    for (const reason of item.ruleAnalysis.reasons) lines.push(`  - ${reason}`);
    lines.push('');
  }

  return lines.join('\n');
}

function writeCapacityReviewReports(items) {
  if (items.length === 0) return null;

  const today = new Intl.DateTimeFormat('sv', { timeZone: 'Asia/Tokyo' }).format(new Date());
  const reportsDir = resolve(process.cwd(), 'reports');
  if (!existsSync(reportsDir)) mkdirSync(reportsDir, { recursive: true });

  const mdPath = join(reportsDir, `capacity-review-${today}.md`);
  const jsonlPath = join(reportsDir, `ai-capacity-input-${today}.jsonl`);
  writeFileSync(mdPath, formatCapacityReviewMarkdown(items, today), 'utf-8');
  return { mdPath, jsonlPath };
}

function appendJsonlIfMissing(filePath, item) {
  ensureDir(dirname(filePath));
  const line = JSON.stringify(item);
  if (existsSync(filePath)) {
    const current = readFileSync(filePath, 'utf-8')
      .split(/\r?\n/)
      .filter(Boolean);
    if (current.includes(line)) return false;
  }
  appendFileSync(filePath, `${line}\n`, 'utf-8');
  return true;
}

function appendCapacityReviewItem(item) {
  // 読む側（RAG・商品名の集約・MCP）は直下の1本だけを読むので、そこにだけ追記する
  const jsonlPath = capacityInputPath(resolve(process.cwd(), 'reports'), todayJst());
  appendJsonlIfMissing(jsonlPath, item);
  return { jsonlPath };
}

function writeProductMatchReport(items) {
  if (items.length === 0) return null;
  const inputDir = resolve(process.cwd(), 'reports/toAI/kura-product-match-ai');
  ensureDir(inputDir);
  const jsonlPath = join(inputDir, `product-match-input-${todayJst()}.jsonl`);
  writeFileSync(jsonlPath, items.map(item => JSON.stringify(item)).join('\n') + '\n', 'utf-8');
  return jsonlPath;
}

function todayJst() {
  return new Intl.DateTimeFormat('sv', { timeZone: 'Asia/Tokyo' }).format(new Date());
}

function ensureDir(dir) {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
}

const DELETED_PRODUCT_HISTORY_PATH = resolve(process.cwd(), 'data/deleted-products-history.jsonl');
const RECENT_DELETED_DAYS = 7;

function parseDateAsUtc(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const parsed = new Date(`${date}T00:00:00.000Z`);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function isWithinRecentDays(date, today, days) {
  const target = parseDateAsUtc(date);
  const base = parseDateAsUtc(today);
  if (!target || !base) return false;
  const diffDays = (base.getTime() - target.getTime()) / 86400000;
  return diffDays >= 0 && diffDays <= days;
}

function readDeletedProductHistory() {
  if (!existsSync(DELETED_PRODUCT_HISTORY_PATH)) return [];
  return readFileSync(DELETED_PRODUCT_HISTORY_PATH, 'utf-8')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => {
      try { return JSON.parse(line); } catch { return null; }
    })
    .filter(Boolean);
}

function getRecentDeletedProductsForArticle(articleFile, today) {
  return readDeletedProductHistory()
    .filter(item => item.articleFile === articleFile)
    .filter(item => isWithinRecentDays(item.deletedAt, today, RECENT_DELETED_DAYS));
}

function findRecentDeletedProduct(directUrl, recentDeletedProducts) {
  if (!directUrl) return null;
  return recentDeletedProducts.find(item => item.directUrl === directUrl) ?? null;
}

function appendDeletedProductHistory(items) {
  if (items.length === 0) return null;
  ensureDir(dirname(DELETED_PRODUCT_HISTORY_PATH));
  appendFileSync(
    DELETED_PRODUCT_HISTORY_PATH,
    items.map(item => JSON.stringify(item)).join('\n') + '\n',
    'utf-8'
  );
  return DELETED_PRODUCT_HISTORY_PATH;
}

function saveArticleContent({ filePath, originalContent, content, backupRegistry, historyItems = [] }) {
  const today = todayJst();
  const contentToSave = updateUpdatedAt(content, today);
  if (DRY_RUN) {
    return { savedContent: contentToSave, saved: false, historyPath: null, today };
  }

  if (!backupRegistry?.has(filePath)) {
    writeFileSync(filePath + '.bak', originalContent, 'utf-8');
    backupRegistry?.add(filePath);
  }
  writeFileSync(filePath, contentToSave, 'utf-8');
  const historyPath = appendDeletedProductHistory(historyItems);
  return { savedContent: contentToSave, saved: true, historyPath, today };
}

function buildDeletedProductHistoryItems({ file, category, products, maxRank }) {
  const deletedAt = todayJst();
  return products.map(product => ({
    deletedAt,
    articleFile: `src/content/articles/${file}`,
    category,
    reason: 'rank-limit',
    maxRank,
    rank: product.rank ?? null,
    name: product.name ?? '',
    capacity: product.capacity ?? null,
    reviewCount: product.reviewCount ?? null,
    rakutenUrl: product.rakutenUrl ?? '',
    directUrl: toDirectItemUrl(product.rakutenUrl) ?? product.rakutenUrl ?? '',
    identityKey: normalizeProductIdentity(product.name ?? ''),
  }));
}

function normalizePathForCompare(path) {
  return resolve(path).toLowerCase();
}

function isSafeArticleFile(articleFile) {
  if (typeof articleFile !== 'string' || !articleFile) return false;
  const articlesDir = resolve(process.cwd(), 'src/content/articles');
  const target = resolve(process.cwd(), articleFile);
  return normalizePathForCompare(target).startsWith(normalizePathForCompare(articlesDir) + '\\')
    || normalizePathForCompare(target).startsWith(normalizePathForCompare(articlesDir) + '/');
}

function isSafeAiCapacityArticleFile(articleFile) {
  if (!isSafeArticleFile(articleFile)) return false;
  const normalized = String(articleFile).replace(/\\/g, '/');
  return /\.(md|mdx)$/.test(normalized) && !/\.bak$/i.test(normalized);
}

function getAiMatchCurrentName(match) {
  return match.currentName
    ?? match.current?.name
    ?? match.current?.productName
    ?? null;
}

function getProductByRank(products, rank) {
  if (rank === null || rank === undefined) return null;
  const normalizedRank = typeof rank === 'number' ? rank : Number(rank);
  if (!Number.isFinite(normalizedRank)) return null;
  return products.find(product => product.rank === normalizedRank) ?? null;
}

function buildAiMatchUpdates(match) {
  return {
    price: typeof match.newPrice === 'number' ? match.newPrice : null,
    rating: typeof match.newRating === 'number' ? match.newRating : null,
    reviewCount: typeof match.newReviewCount === 'number' ? match.newReviewCount : null,
    affiliateUrl: typeof match.selectedAffiliateUrl === 'string' ? match.selectedAffiliateUrl : null,
    imageUrl: typeof match.selectedImageUrl === 'string' ? match.selectedImageUrl : null,
    pricePerUnit: match.newPricePerUnit ?? null,
    newName: typeof match.newName === 'string' && match.newName ? match.newName : undefined,
    newCapacity: typeof match.newCapacity === 'string' && match.newCapacity ? match.newCapacity : undefined,
  };
}

function validateUrlLike(value) {
  if (typeof value !== 'string' || !value) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function applyAiMatchToContent(content, match) {
  if (match.action === 'review') {
    if (match.decision === 'delete') {
      const allProducts = extractAllProductsData(content);
      const rankProduct = getProductByRank(allProducts, match.rank);
      const currentName = getAiMatchCurrentName(match);
      if (!rankProduct || !currentName) {
        return { ok: false, message: 'review delete requires rank and current.name' };
      }
      if (rankProduct.name !== currentName) {
        return {
          ok: false,
          message: `rank/current.name mismatch: rank ${match.rank} is "${rankProduct.name}", JSONL current is "${currentName}"`,
        };
      }
      const duplicates = allProducts.filter(p => p.name === currentName);
      if (duplicates.length > 1) {
        return {
          ok: true, changed: false, review: true, deleted: false,
          deletedName: null, deletedProduct: null, content: null,
          message: `duplicate name "${currentName}": skipped deletion`,
        };
      }
      const nextContent = removeProductFromFrontmatter(content, currentName);
      if (nextContent === null) {
        return {
          ok: true, changed: false, review: true, deleted: false,
          deletedName: null, deletedProduct: null, content: null,
          message: `last product: cannot delete "${currentName}"`,
        };
      }
      return {
        ok: true, changed: true, review: true, deleted: true,
        deletedName: currentName, deletedProduct: rankProduct, content: nextContent,
        message: match.reason ?? '',
      };
    }
    return { ok: true, changed: false, review: true, deleted: false, message: match.reason ?? 'review' };
  }
  if (match.action !== 'replace') {
    return { ok: false, message: `unsupported action: ${match.action ?? '-'}` };
  }
  if (!validateUrlLike(match.selectedAffiliateUrl)) {
    return { ok: false, message: 'replace requires selectedAffiliateUrl' };
  }

  const replaceProducts = extractAllProductsData(content);
  const rankProduct = getProductByRank(replaceProducts, match.rank);
  const currentName = getAiMatchCurrentName(match);
  if (!rankProduct || !currentName) {
    return { ok: false, message: 'rank and current.name are required for replace' };
  }
  if (rankProduct.name !== currentName) {
    return {
      ok: false,
      message: `rank/current.name mismatch: rank ${match.rank} is "${rankProduct.name}", JSONL current is "${currentName}"`,
    };
  }
  // 差し替え先が同一記事内の他商品と同じ楽天商品なら書き込まず failed へ回す（rakutenUrl重複の防止）
  const duplicateMessage = checkAiMatchReplaceDuplicate(replaceProducts, rankProduct.rank, match.selectedAffiliateUrl);
  if (duplicateMessage) {
    return { ok: false, message: duplicateMessage };
  }

  const before = extractProductSnapshot(content, rankProduct.name);
  const updates = buildAiMatchUpdates(match);
  const nextContent = updateProductInFrontmatter(content, rankProduct.name, updates);
  const after = extractProductSnapshot(nextContent, updates.newName ?? rankProduct.name);
  const changed = nextContent !== content;
  return { ok: true, changed, before, after, review: false, message: match.reason ?? '', content: nextContent };
}

function writeAiMatchReviewReport(reviewItems) {
  if (reviewItems.length === 0) return null;
  const reviewDir = resolve(process.cwd(), 'reports/ai-matches/review');
  ensureDir(reviewDir);
  const path = join(reviewDir, `product-match-review-${todayJst()}.jsonl`);
  writeFileSync(path, reviewItems.map(item => JSON.stringify(item)).join('\n') + '\n', 'utf-8');
  return path;
}

function writeAiMatchFailedReport(failedItems) {
  if (failedItems.length === 0) return null;
  const failedDir = resolve(process.cwd(), 'reports/ai-matches/failed');
  ensureDir(failedDir);
  const path = join(failedDir, `product-match-failed-${todayJst()}.jsonl`);
  appendFileSync(path, failedItems.map(item => JSON.stringify(item)).join('\n') + '\n', 'utf-8');
  return path;
}

function moveAiMatchFile(filePath, status) {
  const targetDir = resolve(process.cwd(), `reports/ai-matches/${status}`);
  ensureDir(targetDir);
  let targetPath = join(targetDir, basename(filePath));
  if (existsSync(targetPath)) {
    const extIdx = basename(filePath).lastIndexOf('.');
    const base = extIdx >= 0 ? basename(filePath).slice(0, extIdx) : basename(filePath);
    const ext = extIdx >= 0 ? basename(filePath).slice(extIdx) : '';
    targetPath = join(targetDir, `${base}-${Date.now()}${ext}`);
  }
  renameSync(filePath, targetPath);
  return targetPath;
}

function applyPendingAiMatches({ backupRegistry = new Set() } = {}) {
  const pendingDir = resolve(process.cwd(), 'reports/ai-matches/pending');
  if (!existsSync(pendingDir)) return { processed: 0, failed: 0, reviews: 0, deletedArticles: new Set() };

  const pendingFiles = readdirSync(pendingDir)
    .filter(file => file.endsWith('.jsonl'))
    .map(file => join(pendingDir, file));
  if (pendingFiles.length === 0) return { processed: 0, failed: 0, reviews: 0, deletedArticles: new Set() };

  console.log(`\nAI match pending files: ${pendingFiles.length}`);
  const reviewItems = [];
  const deletedArticles = new Set();
  let processed = 0;
  let failed = 0;

  for (const pendingFile of pendingFiles) {
    console.log(`   apply: ${basename(pendingFile)}`);
    const parsedLines = parseJsonlPreservingRaw(readFileSync(pendingFile, 'utf-8'));
    const lineOutcomes = [];
    const failedItems = [];
    const byArticle = new Map();

    for (const line of parsedLines) {
      if (line.empty) {
        lineOutcomes.push({ outcome: 'noop', raw: line.raw });
        continue;
      }
      if (!line.ok) {
        failedItems.push({ sourceFile: basename(pendingFile), lineNo: line.lineNo, raw: line.raw, error: line.error });
        lineOutcomes.push({ outcome: 'failed', raw: line.raw });
        console.log(`      line ${line.lineNo}: JSON parse failed: ${line.error}`);
        continue;
      }
      const match = line.data;
      if (!match || typeof match !== 'object') {
        failedItems.push({ sourceFile: basename(pendingFile), lineNo: line.lineNo, raw: line.raw, error: 'line is not an object' });
        lineOutcomes.push({ outcome: 'failed', raw: line.raw });
        console.log(`      line ${line.lineNo}: line is not an object`);
        continue;
      }
      if (!isSafeArticleFile(match.articleFile)) {
        failedItems.push({ sourceFile: basename(pendingFile), lineNo: line.lineNo, raw: line.raw, error: 'invalid articleFile' });
        lineOutcomes.push({ outcome: 'failed', raw: line.raw });
        console.log(`      line ${line.lineNo}: invalid articleFile`);
        continue;
      }
      if (!matchesFileFilter(basename(match.articleFile))) {
        lineOutcomes.push({ outcome: 'pending', raw: line.raw });
        console.log(`      line ${line.lineNo}: skipped by --file`);
        continue;
      }
      const articlePath = resolve(process.cwd(), match.articleFile);
      if (!existsSync(articlePath)) {
        failedItems.push({ sourceFile: basename(pendingFile), lineNo: line.lineNo, raw: line.raw, articleFile: match.articleFile, error: 'article file not found' });
        lineOutcomes.push({ outcome: 'failed', raw: line.raw });
        console.log(`      line ${line.lineNo}: article file not found`);
        continue;
      }
      const items = byArticle.get(articlePath) ?? [];
      items.push({ lineNo: line.lineNo, match, raw: line.raw });
      byArticle.set(articlePath, items);
    }

    for (const [articlePath, items] of byArticle.entries()) {
      const originalContent = readFileSync(articlePath, 'utf-8');
      let content = originalContent;
      const pendingDeletedHistoryItems = [];

      // replace を先に、review delete は rank 降順に処理してrank詰め直しのずれを防ぐ
      const replaceItems = items.filter(i => i.match.action === 'replace');
      const reviewItems2 = items
        .filter(i => i.match.action === 'review')
        .sort((a, b) => (b.match.rank ?? 0) - (a.match.rank ?? 0));
      const otherItems = items.filter(i => i.match.action !== 'replace' && i.match.action !== 'review');
      const orderedItems = [...replaceItems, ...reviewItems2, ...otherItems];

      for (const item of orderedItems) {
        const result = applyAiMatchToContent(content, item.match);
        if (!result.ok) {
          failedItems.push({
            sourceFile: basename(pendingFile),
            lineNo: item.lineNo,
            raw: item.raw,
            articleFile: item.match.articleFile,
            error: result.message,
          });
          lineOutcomes.push({ outcome: 'failed', raw: item.raw });
          console.log(`      line ${item.lineNo}: ${result.message}`);
          continue;
        }
        if (result.review) {
          reviewItems.push({
            sourceFile: basename(pendingFile),
            articleFile: item.match.articleFile,
            rank: item.match.rank ?? null,
            currentName: getAiMatchCurrentName(item.match),
            reason: item.match.reason ?? null,
            decision: item.match.decision ?? 'manual',
            deleted: result.deleted ?? false,
          });
          if (result.deleted && result.content) {
            content = result.content;
            deletedArticles.add(basename(item.match.articleFile));
            const articleCategory = extractArticleCategory(content) ?? basename(articlePath).replace(/-comparison\.md$/, '');
            pendingDeletedHistoryItems.push({
              deletedAt: todayJst(),
              articleFile: item.match.articleFile,
              category: articleCategory,
              reason: 'ai-review',
              rank: result.deletedProduct.rank ?? null,
              name: result.deletedProduct.name ?? '',
              capacity: result.deletedProduct.capacity ?? null,
              reviewCount: result.deletedProduct.reviewCount ?? null,
              rakutenUrl: result.deletedProduct.rakutenUrl ?? '',
              directUrl: toDirectItemUrl(result.deletedProduct.rakutenUrl) ?? result.deletedProduct.rakutenUrl ?? '',
              identityKey: normalizeProductIdentity(result.deletedProduct.name ?? ''),
            });
            console.log(`      line ${item.lineNo}: review deleted "${result.deletedName}"`);
          } else {
            console.log(`      line ${item.lineNo}: review skipped (${result.message})`);
          }
          lineOutcomes.push({ outcome: 'processed', raw: item.raw });
          continue;
        }
        content = result.content;
        lineOutcomes.push({ outcome: 'processed', raw: item.raw });
        console.log(`      line ${item.lineNo}: replace ${result.changed ? 'applied' : 'no change'}`);
      }

      if (!DRY_RUN && content !== originalContent) {
        const saveResult = saveArticleContent({
          filePath: articlePath,
          originalContent,
          content,
          backupRegistry,
          historyItems: pendingDeletedHistoryItems,
        });
        content = saveResult.savedContent;
        console.log(`      saved: ${basename(articlePath)} (updatedAt: ${saveResult.today})`);
      } else if (DRY_RUN && content !== originalContent) {
        console.log(`      [dry-run] would save: ${basename(articlePath)}`);
        if (pendingDeletedHistoryItems.length > 0) {
          console.log(`      [dry-run] would record ${pendingDeletedHistoryItems.length} ai-review deletion(s) to history`);
        }
      }
    }

    const finalization = computePendingFinalization(lineOutcomes);
    if (!DRY_RUN) {
      const failedPath = writeAiMatchFailedReport(failedItems);
      if (failedPath) console.log(`      failed report: ${failedPath}`);
      if (finalization.hasPending) {
        writeFileSync(pendingFile, finalization.pendingText, 'utf-8');
        console.log(`      pending retained: ${basename(pendingFile)}`);
      } else {
        const status = failedItems.length > 0 ? 'failed' : 'processed';
        const movedTo = moveAiMatchFile(pendingFile, status);
        console.log(`      moved to ${status}: ${movedTo}`);
      }
    } else {
      console.log(`      [dry-run] would ${finalization.hasPending ? 'rewrite pending with skipped lines' : `move to ${failedItems.length > 0 ? 'failed' : 'processed'}`}`);
    }

    failed += failedItems.length;
    processed += lineOutcomes.filter(outcome => outcome.outcome === 'processed').length;
  }

  const reviewPath = DRY_RUN ? null : writeAiMatchReviewReport(reviewItems);
  if (reviewPath) console.log(`AI match review report: ${reviewPath}`);
  if (DRY_RUN && reviewItems.length > 0) console.log(`AI match review report: [dry-run] ${reviewItems.length} items`);
  return { processed, failed, reviews: reviewItems.length, deletedArticles };
}

function writeAiCapacityLineReport(status, items) {
  if (items.length === 0) return null;
  const dir = resolve(process.cwd(), `reports/ai-capacity/${status}`);
  ensureDir(dir);
  const path = join(dir, `capacity-${status}-${todayJst()}.jsonl`);
  appendFileSync(path, items.map(item => JSON.stringify(item)).join('\n') + '\n', 'utf-8');
  return path;
}

function moveAiCapacityFile(filePath, status) {
  const targetDir = resolve(process.cwd(), `reports/ai-capacity/${status}`);
  ensureDir(targetDir);
  let targetPath = join(targetDir, basename(filePath));
  if (existsSync(targetPath)) {
    const extIdx = basename(filePath).lastIndexOf('.');
    const base = extIdx >= 0 ? basename(filePath).slice(0, extIdx) : basename(filePath);
    const ext = extIdx >= 0 ? basename(filePath).slice(extIdx) : '';
    targetPath = join(targetDir, `${base}-${Date.now()}${ext}`);
  }
  renameSync(filePath, targetPath);
  return targetPath;
}

function isAiCapacityFrozen(frozenProducts, { file, rank, name, rakutenUrl }) {
  if (!Array.isArray(frozenProducts) || frozenProducts.length === 0) return false;
  const fileName = normalizeArticleFileName(file);
  const normalizedRank = typeof rank === 'number' ? rank : Number(rank);
  if (!Number.isFinite(normalizedRank)) return false;
  return frozenProducts.some(product => {
    if (normalizeArticleFileName(product.articleFile) !== fileName) return false;
    if (Number(product.rank) !== normalizedRank) return false;
    if (product.name !== name) return false;
    return isSameRakutenItemUrl(product.rakutenUrl, rakutenUrl);
  });
}

function getFrozenProductKey(product) {
  return [
    normalizeArticleFileName(product.articleFile),
    product.rank,
    product.name,
    product.rakutenUrl ?? '',
  ].join('\u0001');
}

function addFrozenProductOnce(products, seen, product) {
  const key = getFrozenProductKey(product);
  if (seen.has(key)) return;
  seen.add(key);
  products.push(product);
}

function loadProcessedAiCapacityFrozenProducts() {
  const processedDir = resolve(process.cwd(), 'reports/ai-capacity/processed');
  if (!existsSync(processedDir)) return [];

  const processedFiles = readdirSync(processedDir)
    .filter(file => file.endsWith('.jsonl'))
    .map(file => join(processedDir, file));
  if (processedFiles.length === 0) return [];

  const frozenProducts = [];
  const seen = new Set();
  const articleContentCache = new Map();

  for (const processedFile of processedFiles) {
    const parsedLines = parseJsonlPreservingRaw(readFileSync(processedFile, 'utf-8'));
    for (const line of parsedLines) {
      if (!line.ok || line.empty || !line.data || typeof line.data !== 'object') continue;
      const match = line.data;
      if (!['apply', 'keep', 'clear'].includes(match.decision)) continue;
      if (!isSafeAiCapacityArticleFile(match.articleFile)) continue;
      if (!matchesFileFilter(basename(match.articleFile))) continue;

      const articlePath = resolve(process.cwd(), match.articleFile);
      if (!existsSync(articlePath)) continue;
      let content = articleContentCache.get(articlePath);
      if (content == null) {
        content = readFileSync(articlePath, 'utf-8');
        articleContentCache.set(articlePath, content);
      }

      const rank = typeof match.rank === 'number' ? match.rank : Number(match.rank);
      if (!Number.isFinite(rank)) continue;
      const currentProduct = extractProductSnapshotByRank(content, rank);
      const frozenProduct = buildProcessedAiCapacityFrozenProduct(match, currentProduct);
      if (!frozenProduct) continue;

      addFrozenProductOnce(
        frozenProducts,
        seen,
        frozenProduct
      );
    }
  }

  return frozenProducts;
}

function applyPendingAiCapacity({ backupRegistry = new Set() } = {}) {
  const pendingDir = resolve(process.cwd(), 'reports/ai-capacity/pending');
  const frozenProducts = loadProcessedAiCapacityFrozenProducts();
  if (!existsSync(pendingDir)) return { processed: 0, failed: 0, reviews: 0, frozenProducts };

  const pendingFiles = readdirSync(pendingDir)
    .filter(file => file.endsWith('.jsonl'))
    .map(file => join(pendingDir, file));
  if (pendingFiles.length === 0) return { processed: 0, failed: 0, reviews: 0, frozenProducts };

  console.log(`\nAI capacity pending files: ${pendingFiles.length}`);
  const frozenProductKeys = new Set(frozenProducts.map(getFrozenProductKey));
  let processed = 0;
  let failed = 0;
  let reviews = 0;

  for (const pendingFile of pendingFiles) {
    console.log(`   apply: ${basename(pendingFile)}`);
    const parsedLines = parseJsonlPreservingRaw(readFileSync(pendingFile, 'utf-8'));
    const lineOutcomes = [];
    const processedItems = [];
    const reviewItems = [];
    const failedItems = [];
    const byArticle = new Map();

    for (const line of parsedLines) {
      if (line.empty) {
        lineOutcomes.push({ outcome: 'noop', raw: line.raw });
        continue;
      }
      if (!line.ok) {
        failedItems.push({ sourceFile: basename(pendingFile), lineNo: line.lineNo, raw: line.raw, error: line.error });
        lineOutcomes.push({ outcome: 'failed', raw: line.raw });
        console.log(`      line ${line.lineNo}: JSON parse failed: ${line.error}`);
        continue;
      }
      const match = line.data;
      if (!match || typeof match !== 'object') {
        failedItems.push({ sourceFile: basename(pendingFile), lineNo: line.lineNo, raw: line.raw, error: 'line is not an object' });
        lineOutcomes.push({ outcome: 'failed', raw: line.raw });
        console.log(`      line ${line.lineNo}: line is not an object`);
        continue;
      }
      if (!isSafeAiCapacityArticleFile(match.articleFile)) {
        failedItems.push({ sourceFile: basename(pendingFile), lineNo: line.lineNo, raw: line.raw, error: 'invalid articleFile' });
        lineOutcomes.push({ outcome: 'failed', raw: line.raw });
        console.log(`      line ${line.lineNo}: invalid articleFile`);
        continue;
      }
      if (!matchesFileFilter(basename(match.articleFile))) {
        lineOutcomes.push({ outcome: 'pending', raw: line.raw });
        console.log(`      line ${line.lineNo}: skipped by --file`);
        continue;
      }
      const articlePath = resolve(process.cwd(), match.articleFile);
      if (!existsSync(articlePath)) {
        failedItems.push({ sourceFile: basename(pendingFile), lineNo: line.lineNo, raw: line.raw, articleFile: match.articleFile, error: 'article file not found' });
        lineOutcomes.push({ outcome: 'failed', raw: line.raw });
        console.log(`      line ${line.lineNo}: article file not found`);
        continue;
      }
      const items = byArticle.get(articlePath) ?? [];
      items.push({ lineNo: line.lineNo, match, raw: line.raw });
      byArticle.set(articlePath, items);
    }

    for (const [articlePath, items] of byArticle.entries()) {
      const originalContent = readFileSync(articlePath, 'utf-8');
      let content = originalContent;
      const preferUnit = getArticleTargetUnit(basename(articlePath, '.md'));

      for (const item of items) {
        const result = applyAiCapacityToContent(content, item.match, preferUnit);
        const baseRecord = {
          sourceFile: basename(pendingFile),
          lineNo: item.lineNo,
          articleFile: item.match.articleFile,
          rank: item.match.rank ?? null,
          decision: item.match.decision ?? null,
          current: item.match.current ?? null,
          reason: result.message,
        };
        if (!result.ok || result.outcome === 'failed') {
          failedItems.push({ ...baseRecord, raw: item.raw, error: result.message });
          lineOutcomes.push({ outcome: 'failed', raw: item.raw });
          console.log(`      line ${item.lineNo}: failed (${result.message})`);
          continue;
        }
        if (result.outcome === 'review') {
          reviewItems.push(baseRecord);
          lineOutcomes.push({ outcome: 'review', raw: item.raw });
          console.log(`      line ${item.lineNo}: review (${result.message})`);
          continue;
        }

        content = result.content;
        processedItems.push({ ...baseRecord, changed: result.changed });
        lineOutcomes.push({ outcome: 'processed', raw: item.raw });
        if (result.frozenProduct) addFrozenProductOnce(frozenProducts, frozenProductKeys, result.frozenProduct);
        console.log(`      line ${item.lineNo}: ${result.decision} ${result.changed ? 'applied' : 'processed'}`);
      }

      if (!DRY_RUN && content !== originalContent) {
        const saveResult = saveArticleContent({
          filePath: articlePath,
          originalContent,
          content,
          backupRegistry,
        });
        content = saveResult.savedContent;
        console.log(`      saved: ${basename(articlePath)} (updatedAt: ${saveResult.today})`);
      } else if (DRY_RUN && content !== originalContent) {
        console.log(`      [dry-run] would save: ${basename(articlePath)}`);
      }
    }

    const finalization = computePendingFinalization(lineOutcomes);
    if (!DRY_RUN) {
      const processedPath = writeAiCapacityLineReport('processed', processedItems);
      const reviewPath = writeAiCapacityLineReport('review', reviewItems);
      const failedPath = writeAiCapacityLineReport('failed', failedItems);
      if (processedPath) console.log(`      processed report: ${processedPath}`);
      if (reviewPath) console.log(`      review report: ${reviewPath}`);
      if (failedPath) console.log(`      failed report: ${failedPath}`);
      if (finalization.hasPending) {
        writeFileSync(pendingFile, finalization.pendingText, 'utf-8');
        console.log(`      pending retained: ${basename(pendingFile)}`);
      } else {
        const movedTo = moveAiCapacityFile(pendingFile, 'processed');
        console.log(`      moved to processed: ${movedTo}`);
      }
    } else {
      console.log(`      [dry-run] would ${finalization.hasPending ? 'rewrite pending with skipped lines' : 'move to processed'}`);
      if (processedItems.length > 0) console.log(`      [dry-run] capacity processed report: ${processedItems.length} items`);
      if (reviewItems.length > 0) console.log(`      [dry-run] capacity review report: ${reviewItems.length} items`);
      if (failedItems.length > 0) console.log(`      [dry-run] capacity failed report: ${failedItems.length} items`);
    }

    processed += processedItems.length;
    failed += failedItems.length;
    reviews += reviewItems.length;
  }

  return { processed, failed, reviews, frozenProducts };
}

function loadEnv() {
  const envPath = resolve(process.cwd(), '.env');
  if (existsSync(envPath)) {
    // ローカル開発: .env ファイルからパース
    const env = {};
    for (const line of readFileSync(envPath, 'utf-8').split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx === -1) continue;
      env[trimmed.slice(0, eqIdx).trim()] = trimmed.slice(eqIdx + 1).trim();
    }
    return env;
  }
  // CI環境: process.env から読み込み
  console.log('ℹ .env ファイルが見つかりません。プロセス環境変数を使用します。');
  return process.env;
}

const env = loadEnv();
const APPLICATION_ID = env.RAKUTEN_APPLICATION_ID;
const ACCESS_KEY = env.RAKUTEN_ACCESS_KEY;
const AFFILIATE_ID = env.PUBLIC_RAKUTEN_AFFILIATE_ID;

if (!APPLICATION_ID) {
  console.error('❌ RAKUTEN_APPLICATION_ID が .env に設定されていません');
  process.exit(1);
}
if (!ACCESS_KEY) {
  console.error('❌ RAKUTEN_ACCESS_KEY が .env に設定されていません');
  process.exit(1);
}
if (!AFFILIATE_ID || AFFILIATE_ID === 'your_affiliate_id_here') {
  console.error('❌ PUBLIC_RAKUTEN_AFFILIATE_ID が .env に設定されていません');
  process.exit(1);
}

// ─── 楽天商品検索APIで商品データを取得 ───────────────────────────────────
// 2026-08-17 に旧版 20220601 が廃止されたため 20260401 へ移行（タグ→属性機能の切替に伴うもの）
// パラメータ・elements・formatVersion=2 のレスポンス構造は旧版と互換
const RAKUTEN_API_ENDPOINT = 'https://openapi.rakuten.co.jp/ichibams/api/IchibaItem/Search/20260401';
const CONSECUTIVE_ZERO_ABORT = 3; // 連続この件数以上の0件エラーで中断（API障害検知用）
let apiQueue = Promise.resolve();
let lastApiRequestAt = 0;

// ─── API 設定エラーの fail-fast 検知 ─────────────────────────────────────
// 呼び出し側は fetch 失敗・非 2xx をすべて null 化して「APIで確認できません」に
// 丸めるため、資格情報切れやエンドポイント廃止でも全115ファイルを空振りし続ける。
// 2026-08-17 の 20220601 廃止では約3,500リクエストを無駄に投げたので、
// 商品単位では回復しえないエラーが連続したら即座に理由を出して中断する。
const FATAL_API_ERROR_ABORT = 3; // 連続この件数で中断（単発のゆらぎでは止めない）

// 400 は「keyword is not valid」など商品固有の正当なエラーもあるため、
// 設定不備を示す既知のメッセージだけを致命的として扱う
const FATAL_API_BODY_PATTERNS = [
  'API Configuration not found',      // アプリとAPIの紐付けなし / エンドポイント廃止
  'specify valid applicationId',      // applicationId 不正
  'Invalid Access Key',               // accessKey 不正
  'must be present',                  // applicationId / accessKey の指定漏れ
  'REQUEST_CONTEXT_BODY_HTTP_REFERRER_MISSING', // Origin / Referer 未送信
  'Resource not found',               // エンドポイントのパス誤り / 廃止
];

let fatalApiErrorCount = 0;

function isFatalApiError(status, body) {
  if (status === 401 || status === 403 || status === 404) return true;
  if (status === 400) return FATAL_API_BODY_PATTERNS.some(p => body.includes(p));
  return false;
}

/**
 * 設定不備エラーが連続したら理由を添えて中断する。
 * API 呼び出し中（＝記事ファイル書き込み中でないタイミング）でのみ呼ばれる。
 */
function abortOnFatalApiError(status, body) {
  fatalApiErrorCount++;
  if (fatalApiErrorCount < FATAL_API_ERROR_ABORT) return;

  const oneLine = body.replace(/\s+/g, ' ').slice(0, 300);
  console.error('');
  console.error('═'.repeat(60));
  console.error(`❌ 楽天APIが設定エラーを返し続けています（連続${fatalApiErrorCount}件）。処理を中断します。`);
  console.error(`   HTTP ${status}: ${oneLine}`);
  console.error(`   endpoint: ${RAKUTEN_API_ENDPOINT}`);
  console.error('');
  console.error('   商品側の問題ではなく、次のいずれかです:');
  console.error('   1. エンドポイントの廃止 … https://rakuten-webservice.tumblr.com/ の告知を確認');
  console.error('   2. 資格情報の失効 … https://webservice.rakuten.co.jp/app/list でアプリID・accessKey を確認');
  console.error('   3. 許可Webサイト（Origin / Referer）の設定変更');
  console.error('');
  console.error('   記事ファイルは更新していません（.bak も含め変更なし）。');
  console.error('═'.repeat(60));
  process.exit(1);
}

async function rateLimitedFetch(url, options) {
  const run = apiQueue.then(async () => {
    const waitMs = Math.max(0, API_INTERVAL_MS - (Date.now() - lastApiRequestAt));
    if (waitMs > 0) await sleep(waitMs);
    lastApiRequestAt = Date.now();
    const res = await fetch(url, options);

    if (res.ok) {
      fatalApiErrorCount = 0; // 1件でも通れば設定は正常
    } else {
      // body は clone から読む（呼び出し側の res.json() を壊さないため）
      let body = '';
      try { body = await res.clone().text(); } catch { /* 読めなければ status だけで判定 */ }
      if (isFatalApiError(res.status, body)) abortOnFatalApiError(res.status, body);
    }

    return res;
  });
  apiQueue = run.catch(() => {});
  return run;
}

/**
 * shopCode でショップを絞り込んだ Search API 結果から itemCode が一致する商品を返す
 * 商品が見つからない（廃番・商品名変更で未ヒット）場合は null → キーワード検索へフォールバック
 */
async function fetchRakutenItem(shopCode, itemCode, productName) {
  const searchKeyword = buildSearchKeyword(productName);
  const params = new URLSearchParams({
    applicationId: APPLICATION_ID,
    affiliateId: AFFILIATE_ID,
    keyword: searchKeyword,
    shopCode,
    hits: '10',
    imageFlag: '1',
    sort: '-reviewCount',
    formatVersion: '2',
    elements: [
      'itemName', 'itemPrice', ...RAKUTEN_PRICE_RANGE_ELEMENTS, 'itemUrl', 'affiliateUrl',
      'mediumImageUrls', 'reviewCount', 'reviewAverage',
      'shopName', 'shopUrl', 'genreId',
      // ポイント倍率は観測モードのときだけ要求する（普段の同期の要求は変えない）
      ...(OBSERVE_ONLY ? RAKUTEN_POINT_ELEMENTS : []),
    ].join(','),
  });

  const url = `${RAKUTEN_API_ENDPOINT}?${params}`;
  const headers = {
    'accessKey': ACCESS_KEY,
    'Origin': 'https://yu0416ryfu-sys.github.io',
    'Referer': 'https://yu0416ryfu-sys.github.io/',
  };

  let res;
  try {
    res = await rateLimitedFetch(url, { headers });
  } catch {
    return null;
  }

  if (res.status === 429) {
    await sleep(5000);
    try {
      res = await rateLimitedFetch(url, { headers });
    } catch {
      return null;
    }
  }

  if (!res.ok) return null;

  let data;
  try { data = await res.json(); } catch { return null; }

  if (!data.Items || data.Items.length === 0) {
    return fetchRakutenItemFallback(shopCode, itemCode, productName);
  }

  // ふるさと納税除外（fetchRakutenSearch と同じ基準）
  const filtered = data.Items.filter(item => {
    if (/\/f\d{4,}-[a-z]/.test(item.shopUrl || '') || /\/f\d{4,}-[a-z]/.test(item.itemUrl || '')) return false;
    if (/ふるさと納税|ふるさと|寄付|寄附|返礼品/.test(item.itemName || '')) return false;
    if (/ふるさと納税|furusato/.test(item.shopName || '')) return false;
    return true;
  });

  // shopCode/itemCode で完全一致する商品を探す
  // itemUrl はアフィリエイトURL形式（pc= パラメータにURLエンコード）で返ることがあるため
  // decodeURIComponent してから比較する
  const matchesItem = (rawUrl) => {
    if (!rawUrl) return false;
    const decoded = decodeURIComponent(rawUrl);
    return decoded.includes(`/${shopCode}/${itemCode}/`) || decoded.endsWith(`/${shopCode}/${itemCode}`);
  };

  const target = filtered.find(item => matchesItem(item.itemUrl) || matchesItem(item.affiliateUrl));

  if (!target) {
    return fetchRakutenItemFallback(shopCode, itemCode, productName);
  }

  return {
    name: target.itemName,
    price: target.itemPrice ?? null,
    ...pickSalePriceRange(target),
    rating: target.reviewAverage ? Number(target.reviewAverage) : null,
    reviewCount: target.reviewCount ? Number(target.reviewCount) : null,
    itemUrl: target.itemUrl,
    imageUrl: target.mediumImageUrls?.[0] ?? null,
    affiliateUrl: target.affiliateUrl ?? null,
    genreId: target.genreId != null ? String(target.genreId) : null,
    ...(OBSERVE_ONLY ? { _point: pickPointFields(target) } : {}),
  };
}

/**
 * fetchRakutenItem が null を返した後のフォールバック検索。
 * いずれも Search API の keyword 検索で、採用は matchesItem() の URL 完全一致のみ。
 * （現行エンドポイントは itemCode パラメータを受け付けない＝400 itemCode is not valid）
 * 試行A: 容量除去キーワード × hits=30（shopCode 絞り）
 * 試行B: 固有語先頭2語 × hits=30（shopCode 絞り・関連度ソート）
 * 試行C: 固有語先頭2語 × hits=30（shopCode なし・全体検索）
 * 試行D: 商品管理番号（itemCode）そのものをキーワードに × hits=30（shopCode 絞り → 全体検索）
 *        記事 name が実出品名からドリフトしていて試行A〜Cが全て外れる場合の最終手段。
 */
async function fetchRakutenItemFallback(shopCode, itemCode, productName) {
  const strippedKeyword = stripCapacityForKeyword(productName).slice(0, 40);
  const brandKeyword = buildSearchKeyword(productName).split(/\s+/).filter(Boolean).slice(0, 2).join(' ');

  const strategies = [
    // 試行A: 容量除去キーワード × 上位30件（shopCode絞り）
    ...(strippedKeyword.length >= 2 ? [{ keyword: strippedKeyword, hits: 30, sort: '-reviewCount' }] : []),
    // 試行B: 固有語2語 × 上位30件（shopCode絞り・関連度ソート）
    ...(brandKeyword.length >= 2 && brandKeyword !== strippedKeyword
      ? [{ keyword: brandKeyword, hits: 30, sort: 'standard' }]
      : []),
    // 試行C: 固有語2語 × 上位30件（shopCode なし・全体検索）
    // ショップ内ランクに関係なく広く探す。matchesItem() で正確なURLを照合するため誤採用なし
    ...(brandKeyword.length >= 2
      ? [{ keyword: brandKeyword, hits: 30, sort: 'standard', noShopCode: true }]
      : []),
    // 試行D: 商品管理番号そのものをキーワードにする（商品名ドリフトに強い最終手段）
    // shopCode 絞り → 全体検索の順。候補が複数（枝番付き / JAN のみ）ある場合も同じ順で試す
    ...buildItemCodeKeywords(itemCode).flatMap((codeKeyword) => [
      { keyword: codeKeyword, hits: 30, sort: 'standard' },
      { keyword: codeKeyword, hits: 30, sort: 'standard', noShopCode: true },
    ]),
  ];

  const headers = {
    'accessKey': ACCESS_KEY,
    'Origin': 'https://yu0416ryfu-sys.github.io',
    'Referer': 'https://yu0416ryfu-sys.github.io/',
  };

  const matchesItem = (rawUrl) => {
    if (!rawUrl) return false;
    const decoded = decodeURIComponent(rawUrl);
    return decoded.includes(`/${shopCode}/${itemCode}/`) || decoded.endsWith(`/${shopCode}/${itemCode}`);
  };

  for (const { keyword, hits, sort, noShopCode = false } of strategies) {
    const paramObj = {
      applicationId: APPLICATION_ID,
      affiliateId: AFFILIATE_ID,
      ...(noShopCode ? {} : { shopCode }),
      hits: String(hits),
      imageFlag: '1',
      sort,
      formatVersion: '2',
      elements: [
        'itemName', 'itemPrice', ...RAKUTEN_PRICE_RANGE_ELEMENTS, 'itemUrl', 'affiliateUrl',
        'mediumImageUrls', 'reviewCount', 'reviewAverage',
        'shopName', 'shopUrl', 'genreId',
        // ポイント倍率は観測モードのときだけ要求する（普段の同期の要求は変えない）
        ...(OBSERVE_ONLY ? RAKUTEN_POINT_ELEMENTS : []),
      ].join(','),
    };
    if (keyword) paramObj.keyword = keyword;

    const url = `${RAKUTEN_API_ENDPOINT}?${new URLSearchParams(paramObj)}`;
    let res;
    try {
      res = await rateLimitedFetch(url, { headers });
    } catch {
      continue;
    }
    if (res.status === 429) {
      await sleep(5000);
      try { res = await rateLimitedFetch(url, { headers }); } catch { continue; }
    }
    if (!res.ok) continue;

    let data;
    try { data = await res.json(); } catch { continue; }
    if (!data.Items || data.Items.length === 0) continue;

    const filtered = data.Items.filter(item => {
      if (/\/f\d{4,}-[a-z]/.test(item.shopUrl || '') || /\/f\d{4,}-[a-z]/.test(item.itemUrl || '')) return false;
      if (/ふるさと納税|ふるさと|寄付|寄附|返礼品/.test(item.itemName || '')) return false;
      if (/ふるさと納税|furusato/.test(item.shopName || '')) return false;
      return true;
    });

    const target = filtered.find(item => matchesItem(item.itemUrl) || matchesItem(item.affiliateUrl));
    if (!target) continue;

    return {
      name: target.itemName,
      price: target.itemPrice ?? null,
      ...pickSalePriceRange(target),
      rating: target.reviewAverage ? Number(target.reviewAverage) : null,
      reviewCount: target.reviewCount ? Number(target.reviewCount) : null,
      itemUrl: target.itemUrl,
      imageUrl: target.mediumImageUrls?.[0] ?? null,
      affiliateUrl: target.affiliateUrl ?? null,
      genreId: target.genreId != null ? String(target.genreId) : null,
      ...(OBSERVE_ONLY ? { _point: pickPointFields(target) } : {}),
      _viafallback: true,
    };
  }

  return null;
}

/**
 * 商品名キーワードで検索して1件に確定する。
 * `excludeUrlKeys` に同一記事内の他商品の楽天商品キーを渡すと、
 * 同じ商品を2件登録してしまう重複ヒットを候補から除外する。
 */
async function fetchRakutenSearch(keyword, { excludeUrlKeys = new Set() } = {}) {
  const searchKeyword = buildSearchKeyword(keyword);

  const params = new URLSearchParams({
    applicationId: APPLICATION_ID,
    affiliateId: AFFILIATE_ID,
    keyword: searchKeyword,
    hits: '10',          // ふるさと納税・高額セット除外のため多めに取得
    imageFlag: '1',      // 画像付き商品のみ
    sort: '-reviewCount', // レビュー件数の多い順（人気順）
    formatVersion: '2',  // 改善版レスポンス形式
    elements: [
      'itemName', 'itemPrice', ...RAKUTEN_PRICE_RANGE_ELEMENTS, 'itemUrl', 'affiliateUrl',
      'mediumImageUrls', 'reviewCount', 'reviewAverage',
      'shopName', 'shopUrl', 'genreId',
    ].join(','),
  });

  const url = `${RAKUTEN_API_ENDPOINT}?${params}`;
  let res = await rateLimitedFetch(url, {
    headers: {
      'accessKey': ACCESS_KEY,
      'Origin': 'https://yu0416ryfu-sys.github.io',
      'Referer': 'https://yu0416ryfu-sys.github.io/',
    },
  });

  if (res.status === 429) {
    // レート制限: 5秒待ってリトライ
    await sleep(5000);
    const res2 = await rateLimitedFetch(url, {
      headers: {
        'accessKey': ACCESS_KEY,
        'Origin': 'https://yu0416ryfu-sys.github.io',
        'Referer': 'https://yu0416ryfu-sys.github.io/',
      },
    });
    if (!res2.ok) {
      const body = await res2.text();
      throw new Error(`APIリクエスト制限超過（リトライ後も失敗: ${res2.status}）`);
    }
    res = res2;
  }
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`API HTTP ${res.status}: ${body.slice(0, 200)}`);
  }

  const data = await res.json();

  if (!data.Items || data.Items.length === 0) {
    throw new Error('検索結果が0件です');
  }

  // ふるさと納税・異常価格の商品を除外
  const filtered = data.Items.filter(item => {
    const url = item.itemUrl || item.affiliateUrl || '';
    const name = (item.itemName || '').toLowerCase();
    const shopUrl = item.shopUrl || '';
    // ふるさと納税ショップURLパターン: f{数字}-{自治体名}
    if (/\/f\d{4,}-[a-z]/.test(shopUrl) || /\/f\d{4,}-[a-z]/.test(url)) return false;
    // 商品名やショップ名にふるさと納税関連ワード
    if (/ふるさと納税|ふるさと|寄付|寄附|返礼品/.test(item.itemName || '')) return false;
    if (/ふるさと納税|furusato/.test(item.shopName || '')) return false;
    return true;
  });

  if (filtered.length === 0) {
    throw new Error('通常商品が見つかりません（ふるさと納税のみ）');
  }

  // 同一記事内の他商品と同じ楽天商品を指す候補を除いた1件目を使用
  const selection = selectNonDuplicateItem(filtered, excludeUrlKeys);
  if (!selection.item) {
    // 「0件」を含む文言は検索0件エラー（商品自動削除の判定）と誤認されるため使わない
    throw new Error('検索結果がすべて同一記事内の既存商品と同一商品のため更新をスキップ（rakutenUrl重複の防止）');
  }
  const item = selection.item;

  // 画像URLを取得（128px角のサムネイル）
  const imageUrl = item.mediumImageUrls?.[0] ?? null;

  return {
    name: item.itemName,
    price: item.itemPrice ?? null,
    // 価格帯（選択式）判定に使う。販売期間中の選択肢の値が無いと帯を観測できず、既存の priceMax を残す
    ...pickSalePriceRange(item),
    rating: item.reviewAverage ? Number(item.reviewAverage) : null,
    reviewCount: item.reviewCount ? Number(item.reviewCount) : null,
    itemUrl: item.itemUrl,
    imageUrl,
    affiliateUrl: item.affiliateUrl ?? null,
    genreId: item.genreId != null ? String(item.genreId) : null,
  };
}

/**
 * 汎用ワード「日用品」で楽天APIが正常応答しているか確認するプローブ。
 * 1件以上ヒット → true（正常）、0件/エラー → false（障害の可能性）
 */
async function isApiHealthy() {
  try {
    const params = new URLSearchParams({
      applicationId: APPLICATION_ID,
      affiliateId: AFFILIATE_ID,
      keyword: '日用品',
      hits: '1',
      formatVersion: '2',
      elements: 'itemName',
    });
    const res = await rateLimitedFetch(`${RAKUTEN_API_ENDPOINT}?${params}`, {
      headers: {
        'accessKey': ACCESS_KEY,
        'Origin': 'https://yu0416ryfu-sys.github.io',
        'Referer': 'https://yu0416ryfu-sys.github.io/',
      },
    });
    if (!res.ok) return false;
    const data = await res.json();
    return Array.isArray(data.Items) && data.Items.length > 0;
  } catch {
    return false;
  }
}


// ─── 複数件取得（追加候補レポート用） ────────────────────────────────────────
/**
 * 検索キーワードで楽天APIを叩き、最大 hits 件（上限30）の商品リストを返す
 */
async function fetchRakutenSearchMany(keyword, hits = 30, page = 1) {
  const searchKeyword = buildSearchKeyword(keyword);
  const params = new URLSearchParams({
    applicationId: APPLICATION_ID,
    affiliateId: AFFILIATE_ID,
    keyword: searchKeyword,
    hits: String(Math.min(hits, 30)),
    page: String(page),
    imageFlag: '1',
    sort: '-reviewCount',
    formatVersion: '2',
    elements: [
      'itemName', 'itemPrice', ...RAKUTEN_PRICE_RANGE_ELEMENTS, 'itemUrl', 'affiliateUrl',
      'mediumImageUrls', 'reviewCount', 'reviewAverage',
      'shopName', 'shopUrl', 'genreId',
    ].join(','),
  });

  const url = `${RAKUTEN_API_ENDPOINT}?${params}`;
  const reqHeaders = {
    'accessKey': ACCESS_KEY,
    'Origin': 'https://yu0416ryfu-sys.github.io',
    'Referer': 'https://yu0416ryfu-sys.github.io/',
  };

  let res = await rateLimitedFetch(url, { headers: reqHeaders });
  if (res.status === 429) {
    await sleep(5000);
    res = await rateLimitedFetch(url, { headers: reqHeaders });
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`API HTTP ${res.status}: ${body.slice(0, 200)}`);
  }

  const data = await res.json();
  if (!data.Items || data.Items.length === 0) return [];

  return data.Items
    .filter(item => {
      const shopUrl = item.shopUrl || '';
      const itemUrl = item.itemUrl || '';
      if (/\/f\d{4,}-[a-z]/.test(shopUrl) || /\/f\d{4,}-[a-z]/.test(itemUrl)) return false;
      if (/ふるさと納税|ふるさと|寄付|寄附|返礼品/.test(item.itemName || '')) return false;
      if (/ふるさと納税|furusato/.test(item.shopName || '')) return false;
      return true;
    })
    .map(item => ({
      name: item.itemName,
      price: item.itemPrice ?? null,
      ...pickSalePriceRange(item),
      rating: item.reviewAverage ? Number(item.reviewAverage) : null,
      reviewCount: item.reviewCount ? Number(item.reviewCount) : null,
      itemUrl: item.itemUrl,
      affiliateUrl: item.affiliateUrl ?? null,
      imageUrl: item.mediumImageUrls?.[0] ?? null,
      genreId: item.genreId != null ? String(item.genreId) : null,
    }));
}

function buildProductMatchKeywords({ productName, articleTitle, category }) {
  return buildProductMatchSearchKeywords({
    productName,
    baseKeyword: buildSearchKeyword(String(productName ?? '').normalize('NFKC').trim()),
    articleKeyword: articleTitle ? buildArticleSearchKeyword(articleTitle) : '',
    categoryKeywords: CATEGORY_SEARCH_RULES[category]?.keywords ?? [],
  });
}

async function collectProductMatchCandidates(searchKeywords, maxCandidates = 10) {
  // 先頭キーワードが候補枠を独占すると後続の絞り込み語が検索されないため、
  // 枠の確保と（余った場合の）補充を selector に任せる
  const selector = createCandidateSelector(searchKeywords.length, maxCandidates);
  const seenUrls = new Set();

  for (const [keywordIndex, keyword] of searchKeywords.entries()) {
    if (selector.isFull()) break;

    let fetched = [];
    try {
      fetched = await fetchRakutenSearchMany(keyword, 10);
    } catch {
      continue;
    }

    for (const item of fetched) {
      const directItemUrl = toDirectItemUrl(item.itemUrl) ?? toDirectItemUrl(item.affiliateUrl) ?? item.itemUrl ?? null;
      const dedupeKey = directItemUrl ?? item.affiliateUrl ?? item.name;
      if (!dedupeKey || seenUrls.has(dedupeKey)) continue;
      seenUrls.add(dedupeKey);

      selector.offer({
        itemName: item.name ?? '',
        itemUrl: item.itemUrl ?? directItemUrl,
        directItemUrl,
        affiliateUrl: item.affiliateUrl ?? null,
        price: item.price ?? null,
        // 選択式（項目選択肢で価格が変わる）出品。AI 側で「採らない」判断ができるようにする
        isVariantPrice: hasVariantPriceRange(item.priceMin, item.priceMax),
        rating: item.rating ?? null,
        reviewCount: item.reviewCount ?? null,
        imageUrl: item.imageUrl ?? null,
        capacityExtracted: item.name ? extractCapacityFromItemName(item.name) : null,
        sourceKeyword: keyword,
      }, keywordIndex);
    }
  }

  return selector.finish();
}

function isPlaceholderProductUrl(url) {
  if (!url || typeof url !== 'string') return false;
  return url.includes('example.com') || url.includes('/placeholder/');
}

function getFailureStage(errorMessage, existingItemRef, existingUrl) {
  errorMessage = String(errorMessage ?? '');
  if (isPlaceholderProductUrl(existingUrl)) return 'placeholder-url';
  if (errorMessage.includes('keyword is not valid')) return 'search-keyword-invalid';
  if (errorMessage.includes('0件') || errorMessage.includes('通常商品が見つかりません')) return 'search-zero-result';
  if (errorMessage.includes('商品名が現在の商品と一致しません')) return 'item-name-mismatch';
  if (errorMessage.includes('APIで確認できません')) return 'item-get-failed';
  if (existingItemRef) return 'item-update-failed';
  return 'update-failed';
}

async function buildProductMatchReportItem({ file, category, articleTitle, content, productName, error, existingItemRef }) {
  const errorMessage = error instanceof Error ? error.message : String(error ?? '');
  const current = extractProductSnapshot(content, productName);
  const products = extractAllProductsData(content);
  const productBasic = products.find(product => product.name === productName);
  const existingUrl = current?.rakutenUrl ?? productBasic?.rakutenUrl ?? null;
  const searchKeywords = buildProductMatchKeywords({ productName, articleTitle, category });
  const candidates = await collectProductMatchCandidates(searchKeywords);

  return {
    articleFile: `src/content/articles/${file}`,
    rank: productBasic?.rank ?? null,
    category,
    current: {
      name: current?.name ?? productName,
      capacity: current?.capacity ?? null,
      price: current?.price ?? null,
      pricePerUnit: current?.pricePerUnit ?? null,
      rating: current?.rating ?? null,
      reviewCount: current?.reviewCount ?? null,
      rakutenUrl: existingUrl,
      imageUrl: current?.imageUrl ?? null,
    },
    failure: {
      stage: getFailureStage(errorMessage, existingItemRef, existingUrl),
      error: errorMessage,
      existingItemRef,
    },
    searchKeywords,
    candidates,
  };
}

function formatTermHits(label, hits) {
  return `${label}: ${hits.length > 0 ? hits.slice(0, 5).join(', ') : 'なし'}`;
}

function formatRequiredGroupHits(groups = []) {
  if (groups.length === 0) return '必須語: なし';
  return `必須語: ${groups.map(group => group.hits.length > 0 ? group.hits.slice(0, 2).join('|') : `未一致(${group.group.slice(0, 2).join('/')})`).join(' / ')}`;
}

function buildExcludedCandidatesSection(excludedCandidates) {
  if (excludedCandidates.length === 0) return '';

  let section = `\n#### 除外候補サンプル（ロジック見直し用）\n`;
  for (const item of excludedCandidates) {
    section += `- 理由: ${item.reason} / 検索: ${item.sourceKeyword}`;
    if (item.capacity) section += ` / 容量: ${item.capacity}`;
    if (item.score !== null) section += ` / スコア: ${item.score}`;
    section += `\n`;
    if (item.includeHits || item.excludeHits || item.requiredGroupHits) {
      section += `  - 判定: ${formatTermHits('カテゴリ語', item.includeHits ?? [])} / ${formatTermHits('除外語', item.excludeHits ?? [])} / ${formatRequiredGroupHits(item.requiredGroupHits ?? [])}\n`;
    }
    section += `  - URL: ${item.url}\n`;
    section += `  - 商品名: ${item.name}\n`;
  }
  return section;
}

function normalizeProductIdentity(name) {
  return String(name ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s　"'“”‘’`´【】\[\]（）()「」『』・･&＆/／\\|｜\-ー―＿_:：,，.。+＋]/g, '')
    .replace(/(送料無料|公式|正規品|楽天|ランキング|総合1位|期間限定|限定|訳あり|わけあり|大容量|詰め替え|詰替え|セット|まとめ買い|お徳用|お得用|セール|ポイント\d+倍|p\d+倍|off|円|税込|メール便|クーポン)/g, '')
    .replace(/\d+[,.]?\d*(ml|ｍｌ|g|ｇ|kg|ｋｇ|l|ｌ|個|本|袋|枚|包|錠|ロール|パック|セット)/g, '');
}

function extractProductWidthCm(name) {
  const match = String(name ?? '').normalize('NFKC').match(/(\d+(?:\.\d+)?)\s*cm/i);
  return match ? Number(match[1]) : null;
}

const PRODUCT_IDENTITY_STOP_TERMS = [
  'クレンジングオイル', 'クレンジングジェル', 'クレンジングバーム', 'クレンジングウォーター', 'クレンジングミルク', 'クレンジングクリーム',
  'クレンジング', 'メイク落とし', 'メーク落とし', '化粧落とし',
  'オイル', 'ジェル', 'バーム', 'ウォーター', 'ミルク', 'クリーム',
  'ボディソープ', 'ボディウォッシュ', 'シャンプー', 'コンディショナー', 'ハンドソープ',
  '洗剤', 'ティッシュ', 'トイレットペーパー', 'ロール',
];
const PRODUCT_IDENTITY_STOP_RE = new RegExp(
  PRODUCT_IDENTITY_STOP_TERMS
    .map(term => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|'),
  'g'
);

function productDistinctKey(key) {
  return key.replace(PRODUCT_IDENTITY_STOP_RE, '');
}

function productNameLooksSame(candidateKey, existingKey) {
  if (!candidateKey || !existingKey) return false;
  const candidateDistinctKey = productDistinctKey(candidateKey);
  const existingDistinctKey = productDistinctKey(existingKey);
  if (candidateDistinctKey.length < 4 || existingDistinctKey.length < 4) return false;
  if (candidateDistinctKey.includes(existingDistinctKey) || existingDistinctKey.includes(candidateDistinctKey)) return true;

  const grams = new Set();
  for (let i = 0; i <= existingDistinctKey.length - 4; i++) {
    grams.add(existingDistinctKey.slice(i, i + 4));
  }
  const hits = [...grams].filter(gram => candidateDistinctKey.includes(gram));
  const hitChars = hits.length * 4;
  return hits.length >= 2 && hitChars / existingDistinctKey.length >= 0.4;
}

function isSameProductDifferentUrl(candidateName, candidateCapacity, existingProducts) {
  const candidateKey = normalizeProductIdentity(candidateName);
  const candidateTotal = candidateCapacity ? extractCapacityTotal(candidateCapacity) : null;
  if (!candidateKey) return false;

  return existingProducts.some(product => {
    const existingKey = normalizeProductIdentity(product.name);
    if (!existingKey) return false;
    if (!productNameLooksSame(candidateKey, existingKey)) return false;

    const existingCapacity = product.capacity && product.capacity !== '-'
      ? product.capacity
      : extractCapacityFromItemName(product.name);
    const existingTotal = existingCapacity ? extractCapacityTotal(existingCapacity) : null;
    if (!candidateTotal || !existingTotal) return true;
    const candidateWidth = extractProductWidthCm(candidateName);
    const existingWidth = extractProductWidthCm(product.name);
    if (candidateWidth !== null && existingWidth !== null && candidateWidth !== existingWidth) return false;
    if (existingTotal.unit.toLowerCase() === candidateTotal.unit.toLowerCase() && existingTotal.total === candidateTotal.total) return true;

    return false;
  });
}

// ─── 商品追加候補レポート ─────────────────────────────────────────────────────
async function checkAdditions() {
  const articlesDir = resolve(process.cwd(), 'src/content/articles');
  const files = readdirSync(articlesDir)
    .filter(f => f.endsWith('.md'))
    .filter(f => matchesFileFilter(f));

  const today = new Intl.DateTimeFormat('sv', { timeZone: 'Asia/Tokyo' }).format(new Date());
  const filterNote = CHECK_TARGET_COUNT !== null ? `、現在${CHECK_TARGET_COUNT}商品以下のみ対象` : '';
  console.log(`📊 商品追加候補チェック（目標: ${TARGET_COUNT}商品/記事${filterNote}）\n`);

  const sections = [];
  const urlSections = [];
  const noCandidateSections = [];
  const errorSections = [];
  let reachedTarget = 0;
  let needsAdditions = 0;
  let skippedByFilter = 0;

  for (const file of files) {
    const filePath = join(articlesDir, file);
    const content = readFileSync(filePath, 'utf-8');

    if (!isProductManagedArticle(content)) {
      console.log(`⏭ ${file}: サービス記事（楽天API対象外・スキップ）`);
      continue;
    }

    if (extractArticleType(content) === 'review') {
      console.log(`⏭ ${file}: レビュー記事（スキップ）`);
      continue;
    }

    const products = extractAllProductsData(content);
    const title = extractArticleTitle(content);
    const category = extractArticleCategory(content) ?? file.replace(/-comparison\.md$/, '');
    const preferUnit = getArticleTargetUnit(basename(file, '.md'));

    if (products.length >= TARGET_COUNT) {
      reachedTarget++;
      console.log(`✅ ${file}: ${products.length}商品（スキップ）`);
      continue;
    }
    if (CHECK_TARGET_COUNT !== null && products.length > CHECK_TARGET_COUNT) {
      skippedByFilter++;
      console.log(`⏭ ${file}: ${products.length}商品（フィルタスキップ: ${CHECK_TARGET_COUNT}以下対象）`);
      continue;
    }

    needsAdditions++;
    const needed = TARGET_COUNT - products.length;
    const { baseKeyword, rule: searchRule } = resolveArticleSearchRule({ title, products, file, category });
    const articleFile = `src/content/articles/${file}`;
    const recentDeletedProducts = getRecentDeletedProductsForArticle(articleFile, today);
    console.log(`\n📄 ${file}: ${products.length}商品 → あと${needed}件必要（検索: "${searchRule.keywords.join('", "')}"）`);
    if (recentDeletedProducts.length > 0) {
      console.log(`   🧹 直近${RECENT_DELETED_DAYS}日以内の削除履歴: ${recentDeletedProducts.length}件`);
    }

    // 既存商品のURLセット（重複除外用）。shopCode/itemCode の大文字小文字ゆれを吸収するため
    // 正規化キーで比較する
    const existingUrlKeys = new Set(
      products.map(p => toRakutenUrlKey(p.rakutenUrl)).filter(Boolean)
    );

    const duplicateGroups = findDuplicateUrlGroups(products);
    for (const group of duplicateGroups) {
      const label = group.products.map(p => `rank ${p.rank}`).join(' / ');
      console.log(`   ⚠ 既存商品に rakutenUrl 重複: ${label}（${group.key}）`);
    }

    try {
      const candidates = [];
      const seenCandidateUrls = new Set();
      for (const keyword of searchRule.keywords) {
        let fetched = [];
        try {
          fetched = await fetchRakutenSearchMany(keyword, 30);
        } catch (e) {
          console.log(`   ⚠ 検索失敗: "${keyword}" - ${e.message}`);
          continue;
        }
        for (const item of fetched) {
          const urlKey = toRakutenUrlKey(item.itemUrl) ?? toRakutenUrlKey(item.affiliateUrl);
          const dedupeKey = urlKey ?? normalizeProductIdentity(item.name);
          if (!dedupeKey || seenCandidateUrls.has(dedupeKey)) continue;
          seenCandidateUrls.add(dedupeKey);
          candidates.push({ ...item, sourceKeyword: keyword });
        }
        await new Promise(r => setTimeout(r, 500));
      }

      if (candidates.length === 0) {
        throw new Error('全検索キーワードで候補を取得できませんでした');
      }

      const stats = {
        fetched: candidates.length,
        duplicate: 0,
        sameProduct: 0,
        noUrl: 0,
        noCapacity: 0,
        noCapacityUsed: 0,
        badCapacityUnit: 0,
        recentDeleted: 0,
        lowScore: 0,
        variantPrice: 0,
        variantName: 0,
      };

      // 既存商品・URL不明を除外し、容量不明は必要件数に足りない場合だけ補完候補にする
      const validCandidates = [];
      const noCapacityCandidates = [];
      const excludedCandidates = [];
      const recordExcluded = (reason, candidate, extra = {}) => {
        if (excludedCandidates.length >= 20) return;
        const directUrl = extra.directUrl ?? toDirectItemUrl(candidate.itemUrl) ?? toDirectItemUrl(candidate.affiliateUrl) ?? candidate.itemUrl ?? candidate.affiliateUrl ?? '（URL取得不可）';
        const diagnostics = getAdditionCandidateDiagnostics(candidate, searchRule);
        excludedCandidates.push({
          reason,
          name: candidate.name,
          url: directUrl,
          capacity: extra.capacity ?? null,
          score: extra.score ?? null,
          sourceKeyword: candidate.sourceKeyword ?? '-',
          includeHits: diagnostics.includeHits,
          excludeHits: diagnostics.excludeHits,
          requiredGroupHits: diagnostics.requiredGroupHits,
        });
      };

      for (const c of candidates) {
        const directUrl = toDirectItemUrl(c.itemUrl) ?? toDirectItemUrl(c.affiliateUrl);
        if (!directUrl) {
          stats.noUrl++;
          recordExcluded('URL取得不可', c);
          continue;
        }
        const candidateUrlKey = toRakutenUrlKey(c.itemUrl) ?? toRakutenUrlKey(c.affiliateUrl);
        if (candidateUrlKey && existingUrlKeys.has(candidateUrlKey)) {
          stats.duplicate++;
          recordExcluded('既存URL重複', c, { directUrl });
          continue;
        }
        // 選択式（項目選択肢で価格が変わる）出品は価格・容量を確定できないため候補に入れない
        if (hasVariantPriceRange(c.priceMin, c.priceMax)) {
          stats.variantPrice++;
          recordExcluded(`価格帯商品（${c.priceMin}〜${c.priceMax}円）`, c, { directUrl });
          continue;
        }
        // 価格帯が無くても、商品名が組数選択・複数容量に見える出品は update-products が price を更新しない。
        // 追加しても price が 0 のまま残るので候補に入れない
        const variantNameReason = getPriceFrozenVariantNameReason(c.name);
        if (variantNameReason) {
          stats.variantName++;
          recordExcluded(`価格を自動更新できない出品（${variantNameReason}）`, c, { directUrl });
          continue;
        }
        const recentDeleted = findRecentDeletedProduct(directUrl, recentDeletedProducts);
        if (recentDeleted) {
          stats.recentDeleted++;
          recordExcluded(`直近削除履歴（${recentDeleted.deletedAt}にrank上限で削除）`, c, { directUrl });
          continue;
        }

        const categoryCheck = checkAdditionCandidateCategory(c, searchRule);
        if (!categoryCheck.ok) {
          stats.lowScore++;
          recordExcluded(`カテゴリ外（${categoryCheck.reason}）`, c, { directUrl });
          continue;
        }
        const capacity = extractCapacityFromItemName(c.name);
        if (capacity && !isAllowedCapacityUnit(capacity, searchRule)) {
          stats.badCapacityUnit++;
          recordExcluded('比較対象外の容量単位', c, { directUrl, capacity });
          continue;
        }
        if (isSameProductDifferentUrl(c.name, capacity, products)) {
          stats.sameProduct++;
          recordExcluded('URL違い同一商品', c, { directUrl, capacity });
          continue;
        }

        const scored = scoreAdditionCandidate(c, searchRule);
        if (scored.score < searchRule.minScore) {
          stats.lowScore++;
          recordExcluded('スコア不足', c, { directUrl, capacity, score: scored.score });
          continue;
        }

        if (!capacity) {
          stats.noCapacity++;
          noCapacityCandidates.push({
            ...c,
            directUrl,
            capacity: null,
            pricePerUnit: null,
            score: scored.score,
            scoreReasons: [...scored.reasons, '容量抽出不可の補完候補'],
            usedAsNoCapacityFallback: true,
          });
          continue;
        }

        const pricePerUnit = c.price !== null ? calcPricePerUnit(c.price, capacity, preferUnit) : null;
        validCandidates.push({ ...c, directUrl, capacity, pricePerUnit, score: scored.score, scoreReasons: scored.reasons });
      }

      const sortCandidates = (a, b) =>
        b.score - a.score ||
        (b.reviewCount ?? 0) - (a.reviewCount ?? 0) ||
        (b.rating ?? 0) - (a.rating ?? 0);
      validCandidates.sort(sortCandidates);
      noCapacityCandidates.sort(sortCandidates);
      // 同じ商品を別店舗・別URLで重複提案しない（採用済み候補と同一判定されたものは飛ばす）
      // 商品名に同じ JAN があれば入数・セット数違いでも同一商品として扱う
      const janOf = name => String(name ?? '').normalize('NFKC').match(/(?<!\d)4[59]\d{11}(?!\d)/)?.[0] ?? null;
      const pickDistinct = (pool, limit, picked) => {
        const result = [];
        for (const c of pool) {
          if (result.length >= limit) break;
          const jan = janOf(c.name);
          const sameJan = jan && [...picked, ...result].some(p => janOf(p.name) === jan);
          if (sameJan || isSameProductDifferentUrl(c.name, c.capacity, [...picked, ...result])) {
            stats.sameProduct++;
            recordExcluded('URL違い同一商品（候補間）', c, { directUrl: c.directUrl, capacity: c.capacity });
            continue;
          }
          result.push(c);
        }
        return result;
      };
      const suggestions = pickDistinct(validCandidates, needed, []);
      if (suggestions.length < needed) {
        const fallbackSuggestions = pickDistinct(noCapacityCandidates, needed - suggestions.length, suggestions);
        stats.noCapacityUsed = fallbackSuggestions.length;
        suggestions.push(...fallbackSuggestions);
      }

      if (suggestions.length === 0) {
        console.log(`   ⚠ 有効な新規候補が見つかりませんでした（容量不明候補: ${stats.noCapacity}件）`);
        noCandidateSections.push(
          `## ${file}\n\n` +
          `現在: ${products.length}商品 / あと${needed}件必要\n\n` +
          `検索キーワード: ${searchRule.keywords.map(k => `\`${k}\``).join(' / ')}\n\n` +
          `- 取得候補: ${stats.fetched}件\n` +
          `- 既存URL重複で除外: ${stats.duplicate}件\n` +
          `- URL違い同一商品で除外: ${stats.sameProduct}件\n` +
          `- URL取得不可で除外: ${stats.noUrl}件\n` +
          `- 容量抽出不可候補: ${stats.noCapacity}件\n` +
          `- 容量抽出不可で補完採用: ${stats.noCapacityUsed}件\n` +
          `- 比較対象外の容量単位で除外: ${stats.badCapacityUnit}件\n` +
          `- 直近削除履歴で除外: ${stats.recentDeleted}件\n` +
          `- 価格帯商品（選択式）で除外: ${stats.variantPrice}件\n` +
          `- 価格を自動更新できない出品（組数選択・複数容量の商品名）で除外: ${stats.variantName}件\n` +
          `- スコア不足で除外: ${stats.lowScore}件\n` +
          `- 有効候補: ${validCandidates.length}件 / 容量抽出不可の補完候補: ${noCapacityCandidates.length}件\n` +
          buildExcludedCandidatesSection(excludedCandidates)
        );
        continue;
      }

      console.log(`   → ${suggestions.length}件の候補を取得（容量不明補完: ${stats.noCapacityUsed}件）`);

      let section = `## ${file}（現在: ${products.length}商品 → あと${needed}件必要）\n\n`;
      section += `検索キーワード: ${searchRule.keywords.map(k => `\`${k}\``).join(' / ')}\n\n`;
      section += `- 取得候補: ${stats.fetched}件\n`;
      section += `- 既存URL重複で除外: ${stats.duplicate}件\n`;
      section += `- URL違い同一商品で除外: ${stats.sameProduct}件\n`;
      section += `- URL取得不可で除外: ${stats.noUrl}件\n`;
      section += `- 容量抽出不可候補: ${stats.noCapacity}件\n`;
      section += `- 容量抽出不可で補完採用: ${stats.noCapacityUsed}件\n`;
      section += `- 比較対象外の容量単位で除外: ${stats.badCapacityUnit}件\n`;
      section += `- 直近削除履歴で除外: ${stats.recentDeleted}件\n`;
      section += `- 価格帯商品（選択式）で除外: ${stats.variantPrice}件\n`;
      section += `- 価格を自動更新できない出品（組数選択・複数容量の商品名）で除外: ${stats.variantName}件\n`;
      section += `- スコア不足で除外: ${stats.lowScore}件\n`;
      section += `- 有効候補: ${validCandidates.length}件 / 容量抽出不可の補完候補: ${noCapacityCandidates.length}件\n\n`;

      for (let i = 0; i < suggestions.length; i++) {
        const s = suggestions[i];
        section += `### 候補${i + 1}: ${s.name}\n`;
        section += `- URL: ${s.directUrl}\n`;
        section += `- 価格: ¥${s.price?.toLocaleString() ?? '不明'}\n`;
        section += `- 抽出容量: ${s.capacity}\n`;
        section += `- 推定単価: ${s.pricePerUnit ?? '-'}\n`;
        section += `- 評価: ${s.rating ?? '-'}（${(s.reviewCount ?? 0).toLocaleString()}件）\n`;
        section += `- スコア: ${s.score}（検索: ${s.sourceKeyword}${s.scoreReasons.length ? ` / ${s.scoreReasons.join(' / ')}` : ''}）\n`;
        if (s.usedAsNoCapacityFallback) section += `- 容量抽出不可の補完採用\n`;
        const diagnostics = getAdditionCandidateDiagnostics(s, searchRule);
        section += `- 判定: ${formatTermHits('カテゴリ語', diagnostics.includeHits)} / ${formatTermHits('除外語', diagnostics.excludeHits)} / ${formatRequiredGroupHits(diagnostics.requiredGroupHits)}\n`;
        section += `\n`;
      }
      section += buildExcludedCandidatesSection(excludedCandidates);
      sections.push(section);

      let urlSection = `## src/content/articles/${file}（現在: ${products.length}商品 → あと${needed}件必要）\n`;
      for (const s of suggestions) {
        urlSection += `- ${s.directUrl} — ${s.name}\n`;
      }
      urlSections.push(urlSection);
    } catch (e) {
      console.log(`❌ ${e.message}`);
      errorSections.push(
        `## ${file}\n\n` +
        `現在: ${products.length}商品 / あと${needed}件必要\n\n` +
        `検索キーワード: ${searchRule.keywords.map(k => `\`${k}\``).join(' / ')}\n\n` +
        `- エラー: ${e.message}\n`
      );
    }

    await new Promise(r => setTimeout(r, 2000));
  }

  // Markdown レポート出力
  const reportsDir = resolve(process.cwd(), 'reports/toAI/kura-article-add');
  if (!existsSync(reportsDir)) mkdirSync(reportsDir, { recursive: true });

  // 同じ日・同じ対象（--file=）で回し直したら上書きする。記事ごとの結果は別ファイルで残る
  const { candidatesPath: outPath, urlsPath: urlsOutPath } = additionReportPaths(reportsDir, today, FILE_FILTER);
  const summary = sections.length > 0
    ? `追加候補あり記事: ${sections.length} 件`
    : needsAdditions === 0
      ? skippedByFilter > 0
        ? `> フィルタ（現在${CHECK_TARGET_COUNT}商品以下）に一致する記事はありませんでした。`
        : '> すべての記事が目標商品数に達しています。'
      : '> 目標未達の記事はありますが、有効な追加候補は見つかりませんでした。';
  const header = [
    `# 商品追加候補レポート`,
    ``,
    `生成日: ${today}`,
    `目標商品数: ${TARGET_COUNT}商品/記事`,
    ...(CHECK_TARGET_COUNT !== null ? [`チェック対象: 現在${CHECK_TARGET_COUNT}商品以下`] : []),
    `対象記事: ${files.length}件`,
    `目標達成済み: ${reachedTarget}件`,
    ...(CHECK_TARGET_COUNT !== null ? [`フィルタスキップ: ${skippedByFilter}件`] : []),
    `目標未達: ${needsAdditions}件`,
    `追加候補あり: ${sections.length}件`,
    `候補なし: ${noCandidateSections.length}件`,
    `取得失敗: ${errorSections.length}件`,
    ``,
    summary,
    ``,
    `---`,
    ``,
  ].join('\n');

  const reportSections = [
    sections.length > 0 ? `# 追加候補あり\n\n${sections.join('\n---\n\n')}` : '',
    noCandidateSections.length > 0 ? `# 候補なし\n\n${noCandidateSections.join('\n---\n\n')}` : '',
    errorSections.length > 0 ? `# 取得失敗\n\n${errorSections.join('\n---\n\n')}` : '',
  ].filter(Boolean);

  writeFileSync(outPath, header + reportSections.join('\n\n---\n\n'), 'utf-8');
  const urlHeader = [
    `# 商品追加用URLリスト`,
    ``,
    `生成日: ${today}`,
    `目標商品数: ${TARGET_COUNT}商品/記事`,
    ...(CHECK_TARGET_COUNT !== null ? [`チェック対象: 現在${CHECK_TARGET_COUNT}商品以下`] : []),
    ``,
    urlSections.length === 0
      ? '> 追加候補URLはありません。'
      : `追加候補あり記事: ${urlSections.length} 件`,
    ``,
    `---`,
    ``,
  ].join('\n');
  writeFileSync(urlsOutPath, urlHeader + urlSections.join('\n\n'), 'utf-8');
  console.log(`\n✅ レポート出力: ${outPath}`);
  console.log(`✅ 商品追加用URLリスト出力: ${urlsOutPath}`);
  console.log(`   追加候補あり記事: ${sections.length} 件`);
  console.log(`   候補なし: ${noCandidateSections.length} 件 / 取得失敗: ${errorSections.length} 件`);
}

// ─── 入れ替え候補レポート ───────────────────────────────────────────────────
async function checkReplacements() {
  const articlesDir = resolve(process.cwd(), 'src/content/articles');
  const files = readdirSync(articlesDir)
    .filter(f => f.endsWith('.md'))
    .filter(f => matchesFileFilter(f));

  const today = new Intl.DateTimeFormat('sv', { timeZone: 'Asia/Tokyo' }).format(new Date());
  console.log(`📊 入れ替え候補チェック（閾値: ${THRESHOLD}倍以上）\n`);

  const sections = [];
  let variantPriceExcluded = 0;

  for (const file of files) {
    const filePath = join(articlesDir, file);
    const content = readFileSync(filePath, 'utf-8');

    if (!isProductManagedArticle(content)) {
      console.log(`⏭ ${file}: サービス記事（楽天API対象外・スキップ）`);
      continue;
    }

    if (extractArticleType(content) === 'review') {
      console.log(`⏭ ${file}: レビュー記事（スキップ）`);
      continue;
    }

    const products = extractAllProductsData(content);

    if (products.length === 0) continue;

    console.log(`\n📄 ${file} (${products.length}商品)`);

    const candidates = [];

    for (const product of products) {
      const shortName = product.name.slice(0, 40);
      process.stdout.write(`   [${shortName}...] `);
      try {
        const data = await fetchRakutenSearch(product.name);

        // 選択式（項目選択肢で価格が変わる）出品は価格・容量を確定できないため入れ替え先にしない
        if (hasVariantPriceRange(data.priceMin, data.priceMax)) {
          variantPriceExcluded++;
          console.log(`  価格帯商品のため候補から除外（${data.priceMin}〜${data.priceMax}円）`);
          await new Promise(r => setTimeout(r, 2000));
          continue;
        }

        const currentCount = product.reviewCount ?? 0;
        const candidateCount = data.reviewCount ?? 0;
        const ratio = currentCount > 0 ? candidateCount / currentCount : (candidateCount > 0 ? Infinity : 0);

        const isSameItem = (() => {
          const currentDirect = toDirectItemUrl(product.rakutenUrl);
          const candidateDirect = toDirectItemUrl(data.itemUrl);
          return currentDirect && candidateDirect && currentDirect === candidateDirect;
        })();

        if (!isSameItem && ratio >= THRESHOLD) {
          candidates.push({ current: product, candidate: data, ratio });
          console.log(`🔔 候補あり: ${candidateCount.toLocaleString()}件 (${ratio === Infinity ? '∞' : ratio.toFixed(1)}倍)`);
        } else {
          console.log(`  現在: ${currentCount.toLocaleString()}件 / 候補: ${candidateCount.toLocaleString()}件`);
        }
      } catch (e) {
        console.log(`❌ ${e.message}`);
      }
      await new Promise(r => setTimeout(r, 2000));
    }

    if (candidates.length > 0) {
      let section = `## ${file}\n`;
      for (const { current, candidate, ratio } of candidates) {
        const currentUrl = toDirectItemUrl(current.rakutenUrl) ?? current.rakutenUrl;
        const candidateUrl = toDirectItemUrl(candidate.itemUrl) ?? candidate.itemUrl ?? '（URL取得不可）';
        const ratioStr = ratio === Infinity ? '∞' : `${ratio.toFixed(1)}倍`;
        section += `\n### ランク${current.rank}: ${current.name}\n`;
        section += `- 現在のレビュー数: ${(current.reviewCount ?? 0).toLocaleString()}件\n`;
        section += `- 現行URL: ${currentUrl}\n`;
        section += `\n**候補商品:** ${candidate.name}\n`;
        section += `- 候補のレビュー数: ${(candidate.reviewCount ?? 0).toLocaleString()}件（${ratioStr}）\n`;
        section += `- 候補URL: ${candidateUrl}\n`;
      }
      sections.push(section);
    }
  }

  // Markdown レポート出力
  const reportsDir = resolve(process.cwd(), 'reports');
  if (!existsSync(reportsDir)) mkdirSync(reportsDir, { recursive: true });

  const outPath = join(reportsDir, `replacement-candidates-${today}.md`);
  const header = [
    `# 商品入れ替え候補レポート`,
    ``,
    `生成日: ${today}`,
    `閾値: 現在のレビュー数の ${THRESHOLD} 倍以上`,
    ``,
    sections.length === 0 ? '> 入れ替え候補はありませんでした。' : `候補あり記事: ${sections.length} 件`,
    `価格帯商品（選択式）で除外: ${variantPriceExcluded} 件`,
    ``,
    `---`,
    ``,
  ].join('\n');

  writeFileSync(outPath, header + sections.join('\n---\n\n'), 'utf-8');
  console.log(`\n✅ レポート出力: ${outPath}`);
  console.log(`   候補あり記事: ${sections.length} 件`);
  console.log(`   価格帯商品（選択式）で除外: ${variantPriceExcluded} 件`);
}

function createArticleResult(file) {
  return {
    file,
    logs: [],
    capacityReviewItems: [],
    productMatchItems: [],
    refillNeeded: false,
    stats: {
      success: 0,
      fail: 0,
      changed: 0,
      unchanged: 0,
      capacityChanged: 0,
      capacityMissing: 0,
      deleted: 0,
      failed: 0,
    },
  };
}

async function asyncPool(items, concurrency, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIndex < items.length) {
      const currentIndex = nextIndex++;
      results[currentIndex] = await worker(items[currentIndex], currentIndex);
    }
  });
  await Promise.all(workers);
  return results;
}

function formatProgressName(name) {
  return name.length > 45 ? `${name.slice(0, 45)}...` : name;
}

function createProgressLogger(totalFiles) {
  let completedFiles = 0;
  return {
    startArticle(file, index, productCount) {
      console.log(`📄 [${index + 1}/${totalFiles}] 開始 ${file} (${productCount}商品)`);
    },
    product(file, index, productIndex, productCount, name) {
      console.log(`   [${index + 1}/${totalFiles}] ${file} 商品 ${productIndex + 1}/${productCount}: ${formatProgressName(name)}`);
    },
    detail(file, index, line) {
      const prefix = `   [${index + 1}/${totalFiles}] ${file}`;
      for (const part of String(line).split(/\r?\n/)) {
        if (part === '') {
          console.log('');
        } else {
          console.log(`${prefix} ${part}`);
        }
      }
    },
    finishArticle(file, index, stats) {
      completedFiles += 1;
      console.log(`✅ [${index + 1}/${totalFiles}] 完了 ${file} (完了数 ${completedFiles}/${totalFiles}): ${stats}`);
    },
  };
}

async function processArticle(file, articlesDir, zeroState, progress, index, { backupRegistry = new Set(), aiCapacityFrozenProducts = [] } = {}) {
  const result = createArticleResult(file);
  const log = (line, { print = true } = {}) => {
    result.logs.push(line);
    if (print) progress?.detail(file, index, line);
  };
  const filePath = join(articlesDir, file);
  const content = readFileSync(filePath, 'utf-8');
  const productNames = extractProductNames(content);
  const articleCategory = extractArticleCategory(content) ?? file.replace(/-comparison\.md$/, '');
  const articleTitle = extractArticleTitle(content) ?? '';
  const preferUnit = getArticleTargetUnit(basename(file, '.md'));

  progress?.startArticle(file, index, productNames.length);
  log(`\n📄 ${file} (${productNames.length}商品)`, { print: false });

  if (!isProductManagedArticle(content)) {
    log('   → サービス記事（楽天API対象外）。スキップ');
    progress?.finishArticle(file, index, 'サービス記事');
    return result;
  }

  if (extractArticleType(content) === 'review') {
    log('   → レビュー記事。スキップ');
    progress?.finishArticle(file, index, 'レビュー記事');
    return result;
  }

  if (productNames.length === 0) {
    log('   → 商品なし。スキップ');
    progress?.finishArticle(file, index, '商品なし');
    return result;
  }

  let updatedContent = content;
  let lastSavedContent = content;
  let zeroSearchDeletedHistoryItems = [];
  const frozenProductNames = new Set();

  const saveArticleCheckpoint = (reason, historyItems = []) => {
    if (updatedContent === lastSavedContent && historyItems.length === 0) return;
    if (DRY_RUN) {
      if (updatedContent !== lastSavedContent) log(`   [dry-run] checkpoint(${reason}) would save`);
      if (historyItems.length > 0) log(`   [dry-run] checkpoint(${reason}) would record ${historyItems.length} deletion(s)`);
      return;
    }
    const saveResult = saveArticleContent({
      filePath,
      originalContent: content,
      content: updatedContent,
      backupRegistry,
      historyItems,
    });
    updatedContent = saveResult.savedContent;
    lastSavedContent = updatedContent;
    if (saveResult.historyPath) log(`   🧾 削除履歴を記録: ${saveResult.historyPath}`);
    log(`   💾 checkpoint(${reason}) 保存（updatedAt: ${saveResult.today}）`);
  };

  for (const [productIndex, name] of productNames.entries()) {
    progress?.product(file, index, productIndex, productNames.length, name);
    const shortName = name.slice(0, 45);
    let existingItemRef = null;
    try {
      // ── Step 1: Item/Get で直接取得を試みる ────────────────────────
      let data = null;
      let method = '[Search]';

      const existingUrl = extractProductRakutenUrl(updatedContent, name);
      const parsed = parseRakutenItemUrl(existingUrl);
      existingItemRef = parsed;

      // 同一記事内の他商品が使っている楽天商品（重複登録の防止用）
      const articleProducts = extractAllProductsData(updatedContent);
      const otherProductUrlKeys = collectOtherProductUrlKeys(articleProducts, { name });

      if (parsed) {
        const itemData = await fetchRakutenItem(parsed.shopCode, parsed.itemCode, name);
        if (itemData) {
          const viaFallback = itemData._viafallback === true;
          if (!isLikelySameProductName(name, itemData.name ?? '')) {
            throw new Error(`既存rakutenUrlの商品名が現在の商品と一致しません（API商品名: ${itemData.name ?? '-'}）。更新をスキップ`);
          }
          const { _viafallback: _, _point: __, ...cleanItemData } = itemData;
          data = cleanItemData;
          method = '[Item/Get]';
        } else {
          throw new Error(`既存rakutenUrlの商品をAPIで確認できません（${parsed.shopCode}/${parsed.itemCode}）。削除・置換をスキップ`);
        }
      }

      // ── Step 2: フォールバック（キーワード検索） ──────────────────
      if (!data) {
        data = await fetchRakutenSearch(name, { excludeUrlKeys: otherProductUrlKeys });
      }

      log(`   [${shortName}...] ${method}`);

      // ── 重複ガード: 取得結果が同一記事内の他商品と同じ楽天商品なら URL を書き換えない ──
      const fetchedUrlKey = toRakutenUrlKey(data.affiliateUrl) ?? toRakutenUrlKey(data.itemUrl);
      if (fetchedUrlKey && otherProductUrlKeys.has(fetchedUrlKey)) {
        const duplicated = findDuplicateUrlProduct(articleProducts, data.affiliateUrl ?? data.itemUrl, { name });
        const duplicatedLabel = duplicated ? `rank ${duplicated.rank}「${duplicated.name}」` : '既存商品';
        if (toRakutenUrlKey(existingUrl) === fetchedUrlKey) {
          // すでに記事内で同一URLが重複している状態（手作業追加などが原因）
          log(`   ⚠ rakutenUrl が ${duplicatedLabel} と重複しています。どちらかの商品を差し替えてください`);
        } else {
          throw new Error(`取得した商品が ${duplicatedLabel} と同一のため更新をスキップ（rakutenUrl重複の防止）`);
        }
      }

      const beforeSnapshot = extractProductSnapshot(updatedContent, name);
      const aiCapacityFrozen = isAiCapacityFrozen(aiCapacityFrozenProducts, {
        file,
        rank: beforeSnapshot?.rank ?? productIndex + 1,
        name: beforeSnapshot?.name ?? name,
        rakutenUrl: beforeSnapshot?.rakutenUrl ?? existingUrl,
      });
      const capacityNotes = [];
      const extractedCap = data.name ? extractCapacityFromItemName(data.name) : null;
      const capacityAnalysis = data.name ? analyzeCapacityFromItemName(data.name) : {
        capacity: null,
        total: null,
        normalizedTotal: null,
        confidence: 'low',
        reasons: ['API item name is empty'],
        shouldAutoUpdate: false,
      };
      const oldCapacityTotalForLog = extractCapacityTotal(extractProductCapacity(updatedContent, name) ?? '');
      const oldComparableForLog = normalizeCapacityTotal(oldCapacityTotalForLog);
      const apiTotal = extractedCap ? extractCapacityTotal(extractedCap) : null;
      const apiComparable = normalizeCapacityTotal(apiTotal);

      // ── Step 3: pricePerUnit 再計算・更新（既存ロジック） ─────────
      const capacity = extractProductCapacity(updatedContent, name);
      const embeddedProductCapacity = extractCapacityFromItemName(name);
      const isManualCapacityApiConflict = Boolean(
        method === '[Item/Get]' &&
        capacity &&
        embeddedProductCapacity &&
        extractedCap &&
        isSameComparableCapacity(capacity, embeddedProductCapacity) &&
        !isSameComparableCapacity(capacity, extractedCap)
      );
      // 価格帯商品（購入時の選択肢で価格が変わる）は itemPrice が最安バリアントを指す。
      // 商品名から変種を読み取れない出品もあるため、価格帯そのものでも凍結する。
      const isVariantPriceRange = hasVariantPriceRange(data.priceMin, data.priceMax);
      const shouldFreezePriceCapacity = Boolean(
        (data.name && isMultiMeasureVariantItemName(data.name)) ||
        (data.name && isSalesQuantityVariantItemName(data.name)) ||
        isVariantPriceRange ||
        isManualCapacityApiConflict
      );
      const hasKnownApiPrice = typeof data.price === 'number' && data.price > 0;
      const newPricePerUnit = (!shouldFreezePriceCapacity && capacity && hasKnownApiPrice)
        ? calcPricePerUnit(data.price, capacity, preferUnit)
        : null;

      const updates = {
        price: data.price,
        rating: data.rating,
        reviewCount: data.reviewCount,
        affiliateUrl: data.affiliateUrl,
        imageUrl: data.imageUrl,
        pricePerUnit: newPricePerUnit,
        // フラグ OFF の間は null＝更新しない（既存値も消さない）
        genreId: WRITE_GENRE_ID ? (data.genreId ?? null) : null,
      };

      // 価格帯を脱した商品の後始末。min/max を実際に観測できた経路でのみ priceMax を消す
      // （観測できない経路で消すと最安バリアント価格が書き戻り、是正が巻き戻る）
      const canObserveRange = data.priceMin != null && data.priceMax != null;
      if (canObserveRange && !isVariantPriceRange && beforeSnapshot?.priceMax != null) {
        updates.clearVariantPrice = true;
      }
      if (!canObserveRange && beforeSnapshot?.priceMax != null) {
        // 販売期間中の最安・最高（Min2/Max2）が欠けた。priceMax は据え置くが、price は itemPrice で更新されうる
        console.warn(`  ⚠ 価格帯の商品だが販売期間中の最安・最高を取得できず priceMax を据え置き: ${name}`);
      }

      // 機能3: 容量差異の自動修正
      // Item/Get は同一商品確定のため差異があれば即更新、Search は誤ヒット防止のため5%超のみ更新
      if (aiCapacityFrozen) {
        if (isVariantPriceRange) {
          // 価格帯の記録は AI capacity 確定より優先する（AI が確定させたのは capacity のみ）
          updates.price = data.priceMin;
          updates.priceMax = data.priceMax;
          updates.pricePerUnit = null;
          frozenProductNames.add(name);
          capacityNotes.push(`capacity判定: AI capacity確定済みだが価格帯商品（${data.priceMin}〜${data.priceMax}円）のため帯で記録し単価は非表示にする`);
        } else {
          updates.pricePerUnit = capacity && capacity !== '-' && hasKnownApiPrice
            ? calcPricePerUnit(data.price, capacity, preferUnit)
            : beforeSnapshot?.pricePerUnit ?? null;
          capacityNotes.push(`capacity判定: AI capacity確定済みのため同一実行の自動容量修正・review出力をスキップ`);
        }
      } else if (data.name) {
        if (shouldFreezePriceCapacity) {
          frozenProductNames.add(name);   // 後段 syncPricePerUnitWithPolicy で除外する
          if (isVariantPriceRange) {
            // 帯として記録する。price は最安構成、priceMax は上限。単価は出さない
            updates.price = data.priceMin;
            updates.priceMax = data.priceMax;
            updates.pricePerUnit = null;
            capacityNotes.push(
              `capacity判定: 価格帯商品（${data.priceMin}〜${data.priceMax}円）のため price/priceMax を帯で記録し、単価は非表示にする`
            );
          } else {
            // 商品名だけから変種を読んだケースは価格帯が不明なため従来どおり凍結する
            updates.price = null;         // 最安バリアント価格の流入を防ぎ既存 price を保持
            capacityNotes.push(
              `capacity判定: 組数選択/複数容量バリエーションのため要確認。price/capacity/pricePerUnitは自動更新しない`
            );
          }
        } else if (capacity && extractedCap) {
          const oldTotal = extractCapacityTotal(capacity);
          const newTotal = extractCapacityTotal(extractedCap);
          const oldComparable = normalizeCapacityTotal(oldTotal);
          const newComparable = normalizeCapacityTotal(newTotal);
          // 単位比較は大文字小文字を無視（"mL" と "ml" を同一視）
          // さらに同系単位（"kg" と "g", "L" と "mL"）も基準単位に揃えて比較する
          const mergedCapacity = method === '[Item/Get]'
            ? mergeExistingMeasureWithSalesQuantity(capacity, extractedCap)
            : null;
          if (mergedCapacity) {
            if (mergedCapacity !== capacity) {
              updates.newCapacity = mergedCapacity;
              updates.pricePerUnit = hasKnownApiPrice
                ? calcPricePerUnit(data.price, mergedCapacity, preferUnit)
                : newPricePerUnit;
              capacityNotes.push(`capacity判定: 既存の実容量を維持し、API販売数量だけ更新`);
            } else {
              capacityNotes.push(`capacity判定: API抽出の販売数量は既存 capacity に含まれるため維持`);
            }
          } else if (
            method === '[Item/Get]' &&
            isSameMeasureBaseWithExistingQuantity(capacity, extractedCap)
          ) {
            capacityNotes.push(`capacity判定: API抽出は既存 capacity の単品容量と一致するため維持`);
          } else if (
            method === '[Item/Get]' &&
            isSalesQuantityCapacity(capacity) &&
            isSalesQuantityCapacity(extractedCap) &&
            oldComparable &&
            newComparable &&
            oldComparable.unit.toLowerCase() === newComparable.unit.toLowerCase()
          ) {
            const diff = Math.abs(newComparable.total - oldComparable.total) / oldComparable.total;
            if (diff > 0) {
              updates.newCapacity = extractedCap;
              updates.pricePerUnit = hasKnownApiPrice
                ? calcPricePerUnit(data.price, extractedCap, preferUnit)
                : newPricePerUnit;
              capacityNotes.push(`capacity判定: 販売数量のみ同士のため API 値に更新`);
            }
          } else if (
            method === '[Item/Get]' &&
            hasMeasureCapacity(capacity) &&
            isSalesQuantityCapacity(extractedCap)
          ) {
            capacityNotes.push(`capacity判定: 既存 capacity に実容量があるため API販売数量のみでは更新しない`);
          } else if (method === '[Item/Get]' && isLikelySalesQuantityCapacityMisread(data.name, extractedCap)) {
            updates.newCapacity = '-';
            updates.pricePerUnit = '-';
            capacityNotes.push(`capacity判定: 販売数量の可能性があるため capacity を "-" に変更`);
          } else if (
            method === '[Item/Get]' &&
            oldComparable &&
            newComparable &&
            oldComparable.unit.toLowerCase() === newComparable.unit.toLowerCase()
          ) {
            const diff = Math.abs(newComparable.total - oldComparable.total) / oldComparable.total;
            const threshold = method === '[Item/Get]' ? 0 : 0.05;
            if (diff > threshold) {
              // 同一単位の表記ゆれ（ml→mL など）のみ既存表記に統一し、kg/g などの実単位は楽天表記を保持
              const normalizedCap = oldTotal && newTotal && oldTotal.unit.toLowerCase() === newTotal.unit.toLowerCase()
                ? extractedCap.replace(new RegExp(newTotal.unit, 'g'), oldTotal.unit)
                : extractedCap;
              updates.newCapacity = normalizedCap;
              updates.pricePerUnit = hasKnownApiPrice
                ? calcPricePerUnit(data.price, normalizedCap, preferUnit)
                : newPricePerUnit;
              capacityNotes.push(`capacity判定: 差異検出により capacity を更新`);
            }
          } else if (method === '[Item/Get]' && isCutNotationOfSameCapacity(capacity, extractedCap)) {
            // 既存の「カット」表記は解析できず円/カットのまま残るため、総枚数が一致するときだけ枚表記に揃える
            updates.newCapacity = extractedCap;
            updates.pricePerUnit = hasKnownApiPrice
              ? calcPricePerUnit(data.price, extractedCap, preferUnit)
              : newPricePerUnit;
            capacityNotes.push(`capacity判定: 既存のカット表記を同じ総枚数の枚表記に統一`);
          } else if (!capacity && !oldTotal && newTotal && method === '[Item/Get]') {
            // 既存 capacity が未認識単位等でパース不能な場合、Item/Get 確定商品なら API 値で置換
            updates.newCapacity = extractedCap;
            updates.pricePerUnit = hasKnownApiPrice
              ? calcPricePerUnit(data.price, extractedCap, preferUnit)
              : newPricePerUnit;
            capacityNotes.push(`capacity判定: 既存値を解析できないため API 抽出値に置換`);
          }
        } else if (!extractedCap && method === '[Item/Get]') {
          capacityNotes.push(`capacity判定: API商品名から容量取得不可のため既存 capacity を維持`);
        }
      }

      const proposedCapacity = updates.newCapacity ?? null;
      const proposedTotal = proposedCapacity ? extractCapacityTotal(proposedCapacity) : null;
      const proposedComparable = normalizeCapacityTotal(proposedTotal);
      const capacityReview = shouldReviewCapacity({
        method,
        capacity,
        capacityAnalysis,
        oldComparable: oldComparableForLog,
        proposedComparable: proposedComparable ?? apiComparable,
        shouldFreezePriceCapacity,
      });
      let capacityReviewAction = null;

      if (!aiCapacityFrozen && capacityReview.needsReview) {
        const hadProposedCapacityUpdate = updates.newCapacity != null;
        if (hadProposedCapacityUpdate) {
          delete updates.newCapacity;
        }

        const existingCapacityPricePerUnit = !shouldFreezePriceCapacity && capacity && hasKnownApiPrice
          ? calcPricePerUnit(data.price, capacity, preferUnit)
          : null;
        updates.pricePerUnit = existingCapacityPricePerUnit ?? beforeSnapshot?.pricePerUnit ?? null;

        capacityReviewAction = hadProposedCapacityUpdate
          ? 'blocked capacity auto-update; kept existing capacity'
          : 'kept existing capacity; review recommended';
        capacityNotes.push(`capacity safety: ${capacityReviewAction}`);
        capacityReview.reasons.forEach(reason => capacityNotes.push(`capacity review: ${reason}`));
      }

      const afterSnapshot = buildAfterSnapshot(beforeSnapshot, updates);

      if (!aiCapacityFrozen && capacityReview.needsReview) {
        const reviewItem = buildCapacityReviewItem({
          file,
          category: articleCategory,
          method,
          currentSnapshot: afterSnapshot,
          data,
          capacityAnalysis,
          extractedCap,
          reviewReasons: capacityReview.reasons,
          action: capacityReviewAction ?? 'kept existing capacity; review recommended',
        });
        result.capacityReviewItems.push(reviewItem);
        appendCapacityReviewItem(reviewItem);
      }

      const changed = [
        ['name', beforeSnapshot?.name, afterSnapshot.name],
        ['price', beforeSnapshot?.price, afterSnapshot.price],
        ['priceMax', beforeSnapshot?.priceMax, afterSnapshot.priceMax],
        ['rating', beforeSnapshot?.rating, afterSnapshot.rating],
        ['reviewCount', beforeSnapshot?.reviewCount, afterSnapshot.reviewCount],
        ['rakutenUrl', beforeSnapshot?.rakutenUrl, afterSnapshot.rakutenUrl],
        ['imageUrl', beforeSnapshot?.imageUrl, afterSnapshot.imageUrl],
        ['capacity', beforeSnapshot?.capacity, afterSnapshot.capacity],
        ['pricePerUnit', beforeSnapshot?.pricePerUnit, afterSnapshot.pricePerUnit],
        ['genreId', beforeSnapshot?.genreId, afterSnapshot.genreId],
      ].some(([, beforeValue, afterValue]) => (beforeValue ?? null) !== (afterValue ?? null));
      const capacityChanged = (beforeSnapshot?.capacity ?? null) !== (afterSnapshot.capacity ?? null);
      const capacityMissing = !extractedCap && method === '[Item/Get]';

      updatedContent = updateProductInFrontmatter(updatedContent, name, updates);

      // 商品差し替え条件: name/capacity/rakutenUrl の direct item URL が変わった場合はYahoo offerをreview化
      if (!DRY_RUN) {
        const nameActuallyChanged = Boolean(updates.newName) && (beforeSnapshot?.name ?? null) !== (afterSnapshot.name ?? null);
        const capacityActuallyChanged = Boolean(updates.newCapacity) && (beforeSnapshot?.capacity ?? null) !== (afterSnapshot.capacity ?? null);
        const beforeParsed = parseRakutenItemUrl(beforeSnapshot?.rakutenUrl ?? '');
        const afterParsed = parseRakutenItemUrl(afterSnapshot.rakutenUrl ?? '');
        const rakutenItemUrlChanged = Boolean(beforeParsed && afterParsed) &&
          (beforeParsed.shopCode !== afterParsed.shopCode || beforeParsed.itemCode !== afterParsed.itemCode);

        if (nameActuallyChanged || capacityActuallyChanged || rakutenItemUrlChanged) {
          const changeReasons = [];
          if (nameActuallyChanged) changeReasons.push(`商品名変更: "${beforeSnapshot?.name}" → "${afterSnapshot.name}"`);
          if (capacityActuallyChanged) changeReasons.push(`容量変更: "${beforeSnapshot?.capacity}" → "${afterSnapshot.capacity}"`);
          if (rakutenItemUrlChanged) changeReasons.push(`楽天商品URL変更`);
          // updateProductInFrontmatter で newName が適用済みのため新名称で検索する
          const reviewLookupName = updates.newName ?? name;
          const reviewResult = markProviderOffersForReview(
            updatedContent,
            reviewLookupName,
            'yahoo',
            `楽天基準商品の変更によりYahoo再確認が必要: ${changeReasons.join(', ')}`
          );
          if (reviewResult.changed) {
            updatedContent = reviewResult.content;
            log(`      Yahoo offer → review（${changeReasons.join(', ')}）`);
          }
        }
      }

      const logLines = buildProductLogLines({
        before: beforeSnapshot,
        after: afterSnapshot,
        data,
        extractedCap,
        oldComparable: oldComparableForLog,
        apiComparable,
        capacityNotes,
      });
      logLines.forEach(line => log(`      ${line}`));
      if (!changed) log('      変更なし');
      if (changed) {
        result.stats.changed++;
      } else {
        result.stats.unchanged++;
      }
      if (capacityChanged) {
        result.stats.capacityChanged++;
      }
      if (capacityMissing) {
        result.stats.capacityMissing++;
      }
      result.stats.success++;
      zeroState.count = 0; // 成功したらリセット
      if (CHECKPOINT_MODE === 'product') {
        saveArticleCheckpoint(`product ${productIndex + 1}`);
      }
    } catch (e) {
      const errorMessage = e instanceof Error ? e.message : String(e ?? '');
      let queuedProductMatch = false;
      try {
        const matchItem = await buildProductMatchReportItem({
          file,
          category: articleCategory,
          articleTitle,
          content: updatedContent,
          productName: name,
          error: e,
          existingItemRef,
        });
        result.productMatchItems.push(matchItem);
        queuedProductMatch = true;
        log(`      product match候補: ${matchItem.candidates.length}件（${matchItem.failure.stage}）`);
      } catch (reportError) {
        log(`      product match候補生成失敗: ${reportError.message}`);
      }

      // 機能2: 検索0件エラー時は商品ブロックを自動削除
      const isZeroResult = errorMessage.includes('0件') || errorMessage.includes('通常商品が見つかりません');
      if (isZeroResult && queuedProductMatch) {
        log(`❌ ${errorMessage} ⚠ AI商品照合候補に追加したため削除スキップ`);
      } else if (isZeroResult) {
        if (existingItemRef) {
          log(`❌ ${errorMessage} ⚠ 削除スキップ（既存 rakutenUrl あり: ${existingItemRef.shopCode}/${existingItemRef.itemCode}）`);
          result.stats.failed++;
          result.stats.fail++;
          await sleep(2000);
          continue;
        }

        zeroState.count++;

        // ② 連続N件で中断（API障害と判断）
        if (zeroState.count >= CONSECUTIVE_ZERO_ABORT) {
          throw new Error(`連続${zeroState.count}件の検索0件エラーが発生しました。API障害の可能性があるため処理を中断します。`);
        }

        // ① プローブクエリ：APIが正常かを確認してから削除判断
        log('   🔍 API疎通確認中...');
        const healthy = await isApiHealthy();
        if (!healthy) {
          throw new Error(`API障害を検知しました（プローブ失敗）。"${name.slice(0, 30)}" の削除をスキップして処理を中断します。`);
        }
        log('   🔍 API疎通確認 OK（正常）');

        // API正常 → 廃番と判断して削除
        const productBeforeDelete = extractAllProductsData(updatedContent).find(p => p.name === name);
        const removed = removeProductFromFrontmatter(updatedContent, name);
        if (removed === null) {
          log(`❌ ${errorMessage} ⚠ 削除スキップ（最後の1商品）`);
        } else if (!DRY_RUN) {
          updatedContent = removed;
          result.stats.deleted++;
          result.refillNeeded = true;
          if (productBeforeDelete) {
            zeroSearchDeletedHistoryItems.push({
              deletedAt: todayJst(),
              articleFile: `src/content/articles/${file}`,
              category: articleCategory,
              reason: 'zero-search',
              rank: productBeforeDelete.rank ?? null,
              name: productBeforeDelete.name ?? '',
              capacity: productBeforeDelete.capacity ?? null,
              reviewCount: productBeforeDelete.reviewCount ?? null,
              rakutenUrl: productBeforeDelete.rakutenUrl ?? '',
              directUrl: toDirectItemUrl(productBeforeDelete.rakutenUrl) ?? productBeforeDelete.rakutenUrl ?? '',
              identityKey: normalizeProductIdentity(productBeforeDelete.name ?? ''),
            });
          }
          log(`🗑 削除: "${name}"`);
        } else {
          result.stats.deleted++;
          result.refillNeeded = true;
          log(`🗑 [dry-run] 削除予定: "${name}"`);
        }
      } else {
        log(`❌ ${errorMessage}`);
      }
      result.stats.failed++;
      result.stats.fail++;
      if (CHECKPOINT_MODE === 'product' && (updatedContent !== lastSavedContent || zeroSearchDeletedHistoryItems.length > 0)) {
        saveArticleCheckpoint(`product ${productIndex + 1} error`, zeroSearchDeletedHistoryItems);
        zeroSearchDeletedHistoryItems = [];
      }
    }
  }

  // 機能0: pricePerUnit を price+capacity+単位ポリシーから同期（スキップ商品の単位ズレも補正）
  const ppuSyncResult = syncPricePerUnitWithPolicy(updatedContent, preferUnit, {
    skipNames: frozenProductNames,
    // priceMax を持つ商品（価格帯商品）は単価を持たないため恒久的にスキップする。
    // frozenProductNames はその実行で凍結した商品しか含まないので単独では不十分
    skipProduct: product => product.priceMax != null || isAiCapacityFrozen(aiCapacityFrozenProducts, {
      file,
      rank: product.rank,
      name: product.name,
      rakutenUrl: product.rakutenUrl,
    }),
  });
  if (ppuSyncResult.changed) {
    updatedContent = ppuSyncResult.content;
    ppuSyncResult.log.forEach(l => log(`   💱 ${l}`));
  }

  // 機能1: コスパ順並び替え（全商品処理後）
  // ranking: false のハブ記事はタイプ別の掲載順を保つため並び替えない
  if (!isRankedArticle(updatedContent)) {
    log('   ⏭ ranking:false のため並び替えをスキップ');
  } else {
    const reorderResult = reorderProductsByPricePerUnit(updatedContent, {
      pairCountsAsOneUse: PAIR_AS_ONE_USE_ARTICLES.has(basename(file, '.md')),
    });
    if (reorderResult.changed) {
      updatedContent = reorderResult.content;
      reorderResult.log.forEach(l => log(`   🔀 ${l}`));
    } else if (reorderResult.log.length > 0) {
      reorderResult.log.forEach(l => log(`   ⚠ ${l}`));
    }
  }

  // 機能5: 並び替え後、rank 11位以下の商品を削除
  let rankLimitDeletedHistoryItems = [];
  const limitResult = limitProductsByRank(updatedContent, 10);
  if (limitResult.changed) {
    updatedContent = limitResult.content;
    result.stats.deleted += limitResult.removed;
    rankLimitDeletedHistoryItems = buildDeletedProductHistoryItems({
      file,
      category: articleCategory,
      products: limitResult.removedProducts,
      maxRank: 10,
    });
    limitResult.log.forEach(l => log(`   🗑 ${DRY_RUN ? '[dry-run] ' : ''}${l}`));
  }

  // 機能6: title・description の「N選」「N商品」「N製品」を実際の商品数に同期
  const titleCountResult = syncTitleProductCount(updatedContent);
  if (titleCountResult.changed) {
    updatedContent = titleCountResult.content;
    if (titleCountResult.before !== titleCountResult.after) {
      log(`   📝 title商品数: "${titleCountResult.before}" -> "${titleCountResult.after}"`);
    }
    if (titleCountResult.descBefore !== titleCountResult.descAfter) {
      log(`   📝 description商品数: "${titleCountResult.descBefore}" -> "${titleCountResult.descAfter}"`);
    }
  }

  // 記事内に同一楽天商品を指す商品が残っていないか点検（手作業追加分の検知用。データは変更しない）
  for (const group of findDuplicateUrlGroups(extractAllProductsData(updatedContent))) {
    const label = group.products.map(p => `rank ${p.rank}「${p.name}」`).join(' / ');
    log(`   ⚠ rakutenUrl 重複: ${label}（${group.key}）`);
  }

  // 機能4: name に埋め込まれた容量と capacity フィールドの食い違いを修正
  const nameCapResult = fixNameCapacityConflicts(updatedContent);
  if (nameCapResult.changed) {
    updatedContent = nameCapResult.content;
    nameCapResult.log.forEach(l => log(`   🔧 ${l}`));
  }

  const finalHistoryItems = [...zeroSearchDeletedHistoryItems, ...rankLimitDeletedHistoryItems];
  if (!DRY_RUN && (updatedContent !== lastSavedContent || finalHistoryItems.length > 0)) {
    const saveResult = saveArticleContent({
      filePath,
      originalContent: content,
      content: updatedContent,
      backupRegistry,
      historyItems: finalHistoryItems,
    });
    updatedContent = saveResult.savedContent;
    lastSavedContent = updatedContent;
    if (saveResult.historyPath) {
      log(`   🧾 削除履歴を記録: ${saveResult.historyPath}`);
    }
    log(`   💾 更新完了（updatedAt: ${saveResult.today}、バックアップ: ${basename(filePath)}.bak）`);
  } else if (DRY_RUN && updatedContent !== content) {
    log(`   💾 [dry-run] 更新予定`);
  }
  log(`   📊 記事集計: 更新 ${result.stats.changed}件 / 変更なし ${result.stats.unchanged}件 / capacity修正 ${result.stats.capacityChanged}件 / capacity取得不可 ${result.stats.capacityMissing}件 / 削除 ${result.stats.deleted}件 / 失敗 ${result.stats.failed}件`);
  progress?.finishArticle(file, index, `更新 ${result.stats.changed} / 変更なし ${result.stats.unchanged} / 失敗 ${result.stats.failed}`);

  return result;
}

// ─── メイン処理 ────────────────────────────────────────────────────────────
async function main() {
  const backupRegistry = new Set();
  const aiMatchResult = applyPendingAiMatches({ backupRegistry });
  if (aiMatchResult.processed || aiMatchResult.failed || aiMatchResult.reviews) {
    console.log(`AI match summary: processed ${aiMatchResult.processed}, failed ${aiMatchResult.failed}, review ${aiMatchResult.reviews}`);
  }
  const aiCapacityResult = applyPendingAiCapacity({ backupRegistry });
  if (aiCapacityResult.processed || aiCapacityResult.failed || aiCapacityResult.reviews) {
    console.log(`AI capacity summary: processed ${aiCapacityResult.processed}, failed ${aiCapacityResult.failed}, review ${aiCapacityResult.reviews}`);
  }

  const articlesDir = resolve(process.cwd(), 'src/content/articles');
  const files = readdirSync(articlesDir)
    .filter(f => f.endsWith('.md'))
    .filter(f => matchesFileFilter(f));

  console.log(`📂 対象ファイル: ${files.length}件`);
  console.log(`⚙ 並列数: ${CONCURRENCY} / API間隔: ${API_INTERVAL_MS}ms\n`);
  if (DRY_RUN) console.log('⚠ --dry-run モード: ファイルは書き換えません\n');

  const zeroState = { count: 0 };
  const progress = createProgressLogger(files.length);
  const articleResults = await asyncPool(files, CONCURRENCY, (file, index) => processArticle(file, articlesDir, zeroState, progress, index, {
    backupRegistry,
    aiCapacityFrozenProducts: aiCapacityResult.frozenProducts,
  }));

  const totals = articleResults.reduce((acc, result) => {
    acc.success += result.stats.success;
    acc.fail += result.stats.fail;
    acc.changed += result.stats.changed;
    acc.unchanged += result.stats.unchanged;
    acc.capacityChanged += result.stats.capacityChanged;
    acc.capacityMissing += result.stats.capacityMissing;
    acc.deleted += result.stats.deleted;
    acc.capacityReviewItems.push(...result.capacityReviewItems);
    acc.productMatchItems.push(...result.productMatchItems);
    return acc;
  }, {
    success: 0,
    fail: 0,
    changed: 0,
    unchanged: 0,
    capacityChanged: 0,
    capacityMissing: 0,
    deleted: 0,
    capacityReviewItems: [],
    productMatchItems: [],
  });

  console.log('\n' + '═'.repeat(60));
  console.log(`✅ 成功: ${totals.success}件  ❌ 失敗: ${totals.fail}件`);
  console.log(`📊 変更あり: ${totals.changed}件 / 変更なし: ${totals.unchanged}件 / capacity修正: ${totals.capacityChanged}件 / capacity取得不可: ${totals.capacityMissing}件 / 削除: ${totals.deleted}件`);
  const capacityReport = writeCapacityReviewReports(totals.capacityReviewItems);
  if (capacityReport) {
    console.log(`capacity review report: ${capacityReport.mdPath}`);
    console.log(`AI capacity input: ${capacityReport.jsonlPath}`);
  }
  const productMatchReport = writeProductMatchReport(totals.productMatchItems);
  if (productMatchReport) {
    console.log(`product match input: ${productMatchReport}`);
    console.log(`product match items: ${totals.productMatchItems.length}`);
  }
  if (!DRY_RUN && totals.success > 0) {
    console.log('各ファイルの .bak でいつでも元に戻せます。');
  }

  // 価格履歴（data/price-history/）を追記する。
  // 記事ファイルには一切触れない副産物なので、失敗しても本体は止めない。
  if (!DRY_RUN) {
    try {
      const capturedAt = new Intl.DateTimeFormat('sv', { timeZone: 'Asia/Tokyo' }).format(new Date());
      const history = appendPriceHistorySnapshot({ root: process.cwd(), capturedAt });
      console.log(`価格履歴: ${history.newRows}行を追記（記事 ${history.articles}本 / capturedAt ${capturedAt}）`);
    } catch (e) {
      console.warn(`価格履歴の追記に失敗（本体は続行）: ${e.message}`);
    }
  }

  // 補充が必要な記事に check-additions を自動実行
  const deletedArticlesForRefill = aiMatchResult.deletedArticles ?? new Set();
  for (const result of articleResults) {
    if (result.refillNeeded) deletedArticlesForRefill.add(result.file);
  }

  if (deletedArticlesForRefill.size > 0) {
    console.log(`\ncheck-additions 自動実行（補充対象: ${deletedArticlesForRefill.size}件）`);
    for (const articleFile of deletedArticlesForRefill) {
      if (!DRY_RUN) {
        const spawnResult = spawnSync(
          process.execPath,
          [
            'scripts/update-products.mjs',
            '--check-additions',
            `--file=${articleFile}`,
            '--target=11',
          ],
          { stdio: 'inherit', cwd: process.cwd() }
        );
        if (spawnResult.status !== 0) {
          console.log(`   check-additions 失敗: ${articleFile}`);
        }
      } else {
        console.log(`   [dry-run] would run check-additions --file=${articleFile} --target=11`);
      }
    }
  }
}

/**
 * Phase 0.6: 実出品名の欠損補完（§4.2 手順2）
 *
 * 対象記事の products[] を楽天 Item/Get で引き直し、実出品名だけを JSONL に書き出す。
 * **記事ファイルは読むだけで一切書き換えない**（.bak も作らない）。
 * 出力は collect-item-names の --merge= にそのまま渡せる形にしてある。
 *
 * 使い方:
 *   node --experimental-strip-types scripts/update-products.mjs \
 *     --slug=laundry-gel-ball --dump-item-names=reports/item-names/dump-laundry-gel-ball.jsonl
 */
async function dumpItemNames() {
  if (!FILE_FILTER) {
    console.error('❌ --dump-item-names は --slug= または --file= と併用してください（全記事の一括実行はしません）');
    process.exit(1);
  }

  const articlesDir = resolve(process.cwd(), 'src/content/articles');
  const files = readdirSync(articlesDir)
    .filter(f => f.endsWith('.md'))
    .filter(f => matchesFileFilter(f));

  if (files.length === 0) {
    console.error(`❌ 対象ファイルがありません（--slug=${SLUG_FILTER ?? '-'} / --file=${FILE_FILTER}）`);
    process.exit(1);
  }

  const outPath = resolve(process.cwd(), DUMP_ITEM_NAMES);
  mkdirSync(dirname(outPath), { recursive: true });
  const today = new Date().toISOString().slice(0, 10);

  console.log(`📂 対象ファイル: ${files.length}件（実出品名の書き出しのみ。記事は変更しません）`);

  const lines = [];
  let fetched = 0;
  let missing = 0;
  let mismatched = 0;

  for (const file of files) {
    const content = readFileSync(join(articlesDir, file), 'utf-8');
    const articleFile = `src/content/articles/${file}`;
    const category = extractArticleCategory(content);
    const products = extractAllProductsData(content);
    console.log(`\n📄 ${file}（${products.length}件）`);

    for (const product of products) {
      const parsed = parseRakutenItemUrl(product.rakutenUrl);
      if (!parsed) {
        missing++;
        console.log(`   ✗ rank ${product.rank}「${product.name.slice(0, 40)}」rakutenUrl から shopCode/itemCode を取得できません`);
        continue;
      }

      let itemData = null;
      try {
        itemData = await fetchRakutenItem(parsed.shopCode, parsed.itemCode, product.name);
      } catch (err) {
        console.log(`   ✗ rank ${product.rank}「${product.name.slice(0, 40)}」API エラー: ${err.message}`);
      }
      if (API_INTERVAL_MS > 0) await sleep(API_INTERVAL_MS);

      if (!itemData || !itemData.name) {
        missing++;
        console.log(`   ✗ rank ${product.rank}「${product.name.slice(0, 40)}」実出品名を取得できません（${parsed.shopCode}/${parsed.itemCode}）`);
        continue;
      }

      // フォールバック検索経由は別商品の可能性があるため method で区別できるようにする（§4.2）
      const method = itemData._viafallback === true ? '[Item/Get:fallback]' : '[Item/Get]';
      const nameMatch = isLikelySameProductName(product.name, itemData.name);
      if (!nameMatch) mismatched++;

      lines.push(JSON.stringify({
        articleFile,
        rank: product.rank,
        category,
        method,
        nameMatch,
        current: { name: product.name, rakutenUrl: product.rakutenUrl },
        api: { itemName: itemData.name, itemUrl: itemData.itemUrl ?? null },
        dumpedAt: today,
      }));
      fetched++;
      console.log(`   ${nameMatch ? '✓' : '⚠'} rank ${product.rank} ${method} ${itemData.name.slice(0, 60)}`);
    }
  }

  writeFileSync(outPath, lines.length ? lines.join('\n') + '\n' : '', 'utf-8');
  console.log(`\n📊 取得 ${fetched}件 / 取得不可 ${missing}件 / 商品名不一致 ${mismatched}件（混入の疑い）`);
  console.log(`💾 出力: ${DUMP_ITEM_NAMES}`);
}

/**
 * --observe-only: 記事の楽天商品の価格とポイント倍率を観測し、--observe-out のディレクトリに書く。
 * **記事ファイル・.bak・reports/・data/price-history/ には一切書かない**（main() の前処理も呼ばない）。
 * 書くのは最後に1回だけ（途中で止まった回は何も残らない）。形式は scripts/lib/price-observations.ts。
 *
 * 使い方:
 *   pnpm price-observe -- --observe-out=<ディレクトリ> [--slug=cotton-swab]
 */
async function observePrices() {
  if (!OBSERVE_OUT) {
    console.error('❌ --observe-only には --observe-out=<ディレクトリ> が必要です（何も書いていません）');
    process.exit(1);
  }
  const outDir = resolve(process.cwd(), OBSERVE_OUT);
  const observedAt = formatObservedAtJst(new Date());
  const partial = FILE_FILTER != null;

  const articlesDir = resolve(process.cwd(), 'src/content/articles');
  const files = readdirSync(articlesDir)
    .filter(f => f.endsWith('.md'))
    .filter(f => matchesFileFilter(f));
  if (files.length === 0) {
    console.error(`❌ 対象ファイルがありません（--slug=${SLUG_FILTER ?? '-'} / --file=${FILE_FILTER ?? '-'}）。何も書いていません`);
    process.exit(1);
  }

  // 同じ楽天商品が複数の記事に載っていても、取得は1回にまとめる
  const targets = new Map();
  let noUrl = 0;
  for (const file of files) {
    const content = readFileSync(join(articlesDir, file), 'utf-8');
    if (!isProductManagedArticle(content)) continue;
    if (extractArticleType(content) === 'review') continue;
    const articleId = file.replace(/\.md$/, '');
    for (const product of extractAllProductsData(content)) {
      const parsed = parseRakutenItemUrl(product.rakutenUrl);
      if (!parsed) { noUrl++; continue; }
      const productKey = buildProductKey(product.rakutenUrl, product.name);
      const existing = targets.get(productKey);
      if (existing) existing.articleIds.push(articleId);
      else targets.set(productKey, { parsed, name: product.name, articleIds: [articleId] });
    }
  }

  console.log(`🔭 観測 ${observedAt}: 記事 ${files.length}本 / 商品 ${targets.size}件（記事は変更しません）`);

  const records = [];
  let index = 0;
  for (const [productKey, target] of targets) {
    index++;
    let itemData = null;
    try {
      itemData = await fetchRakutenItem(target.parsed.shopCode, target.parsed.itemCode, target.name);
    } catch {
      itemData = null;
    }
    records.push(buildObservation({
      observedAt,
      productKey,
      itemCode: `${target.parsed.shopCode}/${target.parsed.itemCode}`,
      articleIds: target.articleIds,
      apiItem: itemData ? {
        price: itemData.price ?? null,
        priceMin: itemData.priceMin ?? null,
        priceMax: itemData.priceMax ?? null,
        point: itemData._point ?? pickPointFields(null),
        viaFallback: itemData._viafallback === true,
      } : null,
      nameMatches: itemData ? isLikelySameProductName(target.name, itemData.name ?? '') : true,
    }));
    if (index % 100 === 0) console.log(`   … ${index}/${targets.size}`);
  }

  const state = readState(outDir);
  const { changes, nextState, degraded } = diffAgainstState(state, records, { partial });
  const summary = buildRunSummary(observedAt, records, changes, { noUrl, partial, degraded });
  const result = writeObservationRun(outDir, { summary, changes, nextState });

  console.log(`📊 ${JSON.stringify(summary)}`);
  console.log(result.written ? `💾 出力: ${outDir}（変化 ${result.changed}行）` : `⚠ 同じ observedAt の回が既にあるため書きませんでした`);
  if (degraded) {
    console.error(`❌ 取得の失敗が半分を超えました（unavailable ${summary.unavailable}/${summary.products}）。unavailable への変化は記録していません`);
    process.exitCode = 1;
  }
}

(OBSERVE_ONLY ? observePrices() : DUMP_ITEM_NAMES ? dumpItemNames() : CHECK_REPLACEMENTS ? checkReplacements() : CHECK_ADDITIONS ? checkAdditions() : main()).catch(err => {
  console.error('予期しないエラー:', err);
  process.exit(1);
});
