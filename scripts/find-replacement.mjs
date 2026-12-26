// 差し替え候補を探す CLI（読み取り専用）
// 使い方: node --experimental-strip-types scripts/find-replacement.mjs --slug=hand-cream --rank=1 --keyword="ニベア ハンドクリーム"
//   --allow-variant  価格帯（選択式）商品も候補に残す
//   --hits=30        取得件数
//   --same-shop      今の商品のショップの中だけを探す（元の出品が残っているかの確認用）
import { readFileSync, existsSync, readdirSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  extractAllProductsData, extractProductSnapshotByRank, extractArticleTitle,
  extractArticleCategory, extractCapacityFromItemName, calcPricePerUnit,
  getArticleTargetUnit, isMultiMeasureVariantItemName, isSalesQuantityVariantItemName,
  hasVariantPriceRange, RAKUTEN_PRICE_RANGE_ELEMENTS, pickSalePriceRange,
} from './lib/frontmatter.ts';
import { parseRakutenItemUrl, toDirectItemUrl, toRakutenUrlKey } from './lib/rakuten-url.ts';
import {
  resolveArticleSearchRule, checkAdditionCandidateCategory,
  isAllowedCapacityUnit, scoreAdditionCandidate,
} from './lib/search-rules.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const get = (p) => process.argv.find((a) => a.startsWith(p))?.split('=').slice(1).join('=') ?? null;
const slug = get('--slug=');
const rank = Number(get('--rank=') ?? '1');
const keyword = get('--keyword=');
const hits = get('--hits=') ?? '30';
const allowVariant = process.argv.includes('--allow-variant');
const sameShop = process.argv.includes('--same-shop');
if (!slug || !keyword) {
  console.error('--slug と --keyword は必須です');
  process.exit(1);
}

const env = { ...process.env };
for (const line of readFileSync(path.join(ROOT, '.env'), 'utf-8').split('\n')) {
  const t = line.trim();
  if (!t || t.startsWith('#')) continue;
  const i = t.indexOf('=');
  if (i > 0) env[t.slice(0, i).trim()] = t.slice(i + 1).trim();
}

const file = path.join(ROOT, 'src/content/articles', slug + '-comparison.md');
if (!existsSync(file)) {
  console.error('記事が見つかりません: ' + file);
  process.exit(1);
}
const content = readFileSync(file, 'utf-8');
const products = extractAllProductsData(content);
const current = extractProductSnapshotByRank(content, rank);
const category = extractArticleCategory(content) ?? slug;
const title = extractArticleTitle(content) ?? '';
const { baseKeyword, rule } = resolveArticleSearchRule({
  title, products: products.map((p) => ({ name: p.name })), file: path.basename(file), category,
});
const usedKeys = new Set(products.filter((p) => p.rank !== rank).map((p) => toRakutenUrlKey(p.rakutenUrl)).filter(Boolean));
const targetUnit = getArticleTargetUnit(slug + '-comparison');
const ownUrl = products.find((p) => p.rank === rank)?.rakutenUrl;
const own = parseRakutenItemUrl(ownUrl);
const ownKey = toRakutenUrlKey(ownUrl);
if (sameShop && !own) {
  console.error('--same-shop: rank' + rank + ' の rakutenUrl からショップを読み取れません');
  process.exit(1);
}

const params = new URLSearchParams({
  applicationId: env.RAKUTEN_APPLICATION_ID,
  affiliateId: env.PUBLIC_RAKUTEN_AFFILIATE_ID ?? '',
  keyword, hits, sort: '-reviewCount', imageFlag: '1', formatVersion: '2',
  elements: 'itemName,itemPrice,' + RAKUTEN_PRICE_RANGE_ELEMENTS.join(',') + ',itemUrl,affiliateUrl,mediumImageUrls,reviewCount,reviewAverage,shopName,shopUrl',
});
if (sameShop) {
  // 元の出品を取りこぼさないよう、レビュー順と画像ありの絞り込みを外して関連度順で探す
  params.set('shopCode', own.shopCode);
  params.set('sort', 'standard');
  params.delete('imageFlag');
}
const res = await fetch('https://openapi.rakuten.co.jp/ichibams/api/IchibaItem/Search/20260401?' + params, {
  headers: { accessKey: env.RAKUTEN_ACCESS_KEY, Origin: 'https://yu0416ryfu-sys.github.io', Referer: 'https://yu0416ryfu-sys.github.io/' },
});
if (!res.ok) {
  console.error('API ' + res.status + ' ' + (await res.text()).slice(0, 200));
  process.exit(1);
}
const data = await res.json();

console.log('記事: ' + slug + ' / category=' + category + ' / baseKeyword=' + baseKeyword + ' / targetUnit=' + (targetUnit ?? '-'));
console.log('現 rank' + rank + ': ' + (current?.name ?? '-') + ' | ' + current?.price + '円 | ' + current?.capacity);
console.log('候補 ' + (data.Items?.length ?? 0) + ' 件を評価' + (sameShop ? '（ショップ ' + own.shopCode + ' の中だけ）' : ''));

const itemKey = (item) => toRakutenUrlKey(item.itemUrl) ?? toRakutenUrlKey(item.affiliateUrl);
function printItem(item, capacity, unitOk) {
  const { priceMin, priceMax } = pickSalePriceRange(item);
  console.log('name      : ' + item.itemName);
  console.log('price     : ' + item.itemPrice + '（min ' + priceMin + ' / max ' + priceMax + '）');
  console.log('capacity  : ' + (capacity ?? '-') + ' / 単位許可: ' + (unitOk === null ? '判定不能' : unitOk));
  console.log('perUnit   : ' + (capacity && item.itemPrice ? calcPricePerUnit(item.itemPrice, capacity, targetUnit) : '-'));
  console.log('review    : ' + item.reviewCount + '件 / ' + item.reviewAverage);
  console.log('shop      : ' + item.shopName);
  console.log('direct    : ' + (toDirectItemUrl(item.itemUrl) ?? toDirectItemUrl(item.affiliateUrl) ?? '-'));
  console.log('itemUrl   : ' + item.itemUrl);
  console.log('affiliate : ' + item.affiliateUrl);
  console.log('image     : ' + (item.mediumImageUrls?.[0] ?? '-'));
  console.log('');
}

// 元の出品はカテゴリ判定などのふるいにかけず、先に有無を出す（ふるいで落ちると「無い」と読み違えるため）
const ownItem = ownKey ? (data.Items ?? []).find((item) => itemKey(item) === ownKey) : undefined;
console.log('元の出品: ' + (ownKey ?? '楽天の商品 URL ではない') + (ownKey ? (ownItem ? ' → あり' : ' → この検索では見つからない（売り切れとは限らない）') : '') + '\n');
if (ownItem) {
  const capacity = extractCapacityFromItemName(ownItem.itemName);
  console.log('--- 元の出品');
  printItem(ownItem, capacity, capacity ? isAllowedCapacityUnit(capacity, rule) : null);
}

let shown = 0;
for (const item of data.Items ?? []) {
  if (/ふるさと納税|寄付|寄附|返礼品/.test(item.itemName ?? '')) continue;
  if (item === ownItem) continue;
  const key = itemKey(item);
  if (key && usedKeys.has(key)) continue;
  const { priceMin, priceMax } = pickSalePriceRange(item);
  const variantRange = hasVariantPriceRange(priceMin, priceMax);
  const variantName = isMultiMeasureVariantItemName(item.itemName) || isSalesQuantityVariantItemName(item.itemName);
  if (!allowVariant && (variantRange || variantName)) continue;
  const candidate = { name: item.itemName, price: item.itemPrice, reviewCount: item.reviewCount, rating: item.reviewAverage ? Number(item.reviewAverage) : null };
  const cat = checkAdditionCandidateCategory(candidate, rule);
  const capacity = extractCapacityFromItemName(item.itemName);
  const unitOk = capacity ? isAllowedCapacityUnit(capacity, rule) : null;
  const scored = scoreAdditionCandidate(candidate, rule);
  const verdict = !cat.ok ? 'NG(' + cat.reason + ')' : scored.score < rule.minScore ? 'NG(score ' + scored.score + '<' + rule.minScore + ')' : 'OK';
  if (verdict !== 'OK') continue;
  shown++;
  console.log('--- 候補' + shown + ' [score ' + scored.score + '] ' + (variantRange ? '⚠価格帯 ' : '') + (variantName ? '⚠選択式 ' : ''));
  printItem(item, capacity, unitOk);
  if (shown >= 8) break;
}
if (shown === 0) console.log('（ルールを通る候補がありません。--allow-variant や別キーワードを試してください）');
