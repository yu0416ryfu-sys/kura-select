/**
 * 楽天の価格・ポイント倍率の常時観測（update-products.mjs --observe-only）の記録まわり。
 *
 * 観測ディレクトリ（GitHub Actions ではデータ用ブランチ price-observations を checkout した場所）の中身:
 *   state.json                    前回の値（商品ごと）。変化があった回だけ書き換える
 *   runs/<YYYY-MM>.jsonl          各回の要約（変化が0件の回も必ず1行）
 *   observations/<YYYY-MM>.jsonl  前回から変わった商品だけの行
 *
 * ここでは API を叩かない・記事を読まない。
 * ⚠ Node ESM（--experimental-strip-types で実行）解決のため相対 import は拡張子 .ts を必須にする。
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { join } from 'path';

/** 観測モードで elements に足す項目 */
export const RAKUTEN_POINT_ELEMENTS = ['pointRate', 'pointRateStartTime', 'pointRateEndTime'] as const;

export type ObservationStatus = 'ok' | 'name-mismatch' | 'unavailable' | 'untracked';

export interface PriceObservation {
  /** 観測の開始時刻（JST・分まで）。1回の観測の全行で同じ */
  observedAt: string;
  /** src/lib/price-history.ts の buildProductKey と同じ（"rk:shop/item"） */
  productKey: string;
  /** "shop/item" */
  itemCode: string | null;
  /** その商品が載っている記事（昇順・重複なし） */
  articleIds: string[];
  status: ObservationStatus;
  price: number | null;
  priceMin: number | null;
  priceMax: number | null;
  pointRate: number | null;
  pointRateStartTime: string | null;
  pointRateEndTime: string | null;
  viaFallback: boolean;
}

export type PointFields = Pick<PriceObservation, 'pointRate' | 'pointRateStartTime' | 'pointRateEndTime'>;

export type StateEntry = Omit<PriceObservation, 'observedAt' | 'articleIds' | 'viaFallback'>;

/**
 * 前回の観測の値（商品ごと）。値が変わったときだけ書き換わるよう、観測の時刻は持たない
 * （いつ観測したかは runs/ の要約と untracked の行で分かる）
 */
export interface ObservationState {
  items: Record<string, StateEntry>;
}

export interface RunSummary {
  observedAt: string;
  /** --slug / --file で絞った回 */
  partial: boolean;
  /** 取得を試みた商品数（重複を除く） */
  products: number;
  ok: number;
  nameMismatch: number;
  unavailable: number;
  /** rakutenUrl から shopCode/itemCode を取れず飛ばした商品 */
  noUrl: number;
  /** 追記した行数 */
  changed: number;
  /** 取得の失敗が多すぎた回。unavailable への変化を記録していない */
  degraded: boolean;
}

/** 差分で比べる項目（articleIds と viaFallback は比べない） */
const COMPARED_FIELDS = [
  'status', 'price', 'priceMin', 'priceMax', 'pointRate', 'pointRateStartTime', 'pointRateEndTime',
] as const;

function toPositiveNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function toPointRate(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : null;
}

function toNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/** API の商品1件からポイント倍率の3項目を取り出す（数値でない・1未満・整数でない・空文字は null） */
export function pickPointFields(item: unknown): PointFields {
  const raw = item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
  return {
    pointRate: toPointRate(raw.pointRate),
    pointRateStartTime: toNonEmptyString(raw.pointRateStartTime),
    pointRateEndTime: toNonEmptyString(raw.pointRateEndTime),
  };
}

/** Date → "YYYY-MM-DDTHH:mm+09:00"（JST） */
export function formatObservedAtJst(date: Date): string {
  const jst = new Date(date.getTime() + 9 * 60 * 60 * 1000);
  return `${jst.toISOString().slice(0, 16)}+09:00`;
}

/** observedAt（"YYYY-MM-DDTHH:mm+09:00"）から JST の月 "YYYY-MM" を取り出す */
export function observationMonth(observedAt: string): string {
  const m = /^(\d{4}-\d{2})-\d{2}T\d{2}:\d{2}\+09:00$/.exec(observedAt);
  if (!m) throw new Error(`observedAt の形式が不正です: ${observedAt}`);
  return m[1];
}

export function buildObservation(input: {
  observedAt: string;
  productKey: string;
  itemCode: string | null;
  articleIds: string[];
  apiItem: null | {
    price: number | null;
    priceMin: number | null;
    priceMax: number | null;
    point: PointFields;
    viaFallback: boolean;
  };
  nameMatches: boolean;
}): PriceObservation {
  const base = {
    observedAt: input.observedAt,
    productKey: input.productKey,
    itemCode: input.itemCode,
    articleIds: [...new Set(input.articleIds)].sort(),
  };
  if (input.apiItem === null) {
    return {
      ...base,
      status: 'unavailable',
      price: null,
      priceMin: null,
      priceMax: null,
      pointRate: null,
      pointRateStartTime: null,
      pointRateEndTime: null,
      viaFallback: false,
    };
  }
  const { apiItem } = input;
  return {
    ...base,
    status: input.nameMatches ? 'ok' : 'name-mismatch',
    price: toPositiveNumber(apiItem.price),
    priceMin: toPositiveNumber(apiItem.priceMin),
    priceMax: toPositiveNumber(apiItem.priceMax),
    pointRate: toPointRate(apiItem.point?.pointRate),
    pointRateStartTime: toNonEmptyString(apiItem.point?.pointRateStartTime),
    pointRateEndTime: toNonEmptyString(apiItem.point?.pointRateEndTime),
    viaFallback: apiItem.viaFallback === true,
  };
}

/**
 * 取得の失敗が多すぎた回か。unavailable が records の半分を超えたら true（records が0件なら false）。
 * 429 の連発や API の一時障害の回を、出品終了と取り違えないために使う
 */
export function isDegradedRun(records: readonly PriceObservation[]): boolean {
  if (records.length === 0) return false;
  const unavailable = records.filter(r => r.status === 'unavailable').length;
  return unavailable * 2 > records.length;
}

function toStateEntry(record: PriceObservation): StateEntry {
  const { observedAt: _o, articleIds: _a, viaFallback: _v, ...entry } = record;
  return entry;
}

function isSameValues(a: StateEntry, b: StateEntry): boolean {
  return COMPARED_FIELDS.every(field => a[field] === b[field]);
}

/**
 * 前回との差分を取る。partial のときは、今回観測していない商品を untracked にしない。
 * isDegradedRun(records) が true の回は、unavailable への変化を changes にも nextState にも入れない
 */
export function diffAgainstState(
  state: ObservationState,
  records: readonly PriceObservation[],
  options: { partial: boolean }
): { changes: PriceObservation[]; nextState: ObservationState; degraded: boolean } {
  const degraded = isDegradedRun(records);
  const items: Record<string, StateEntry> = { ...state.items };
  const changes: PriceObservation[] = [];
  const observed = new Set<string>();

  for (const record of records) {
    observed.add(record.productKey);
    const prev = state.items[record.productKey];
    const next = toStateEntry(record);
    if (prev && isSameValues(prev, next)) continue;
    // 失敗の多い回は、取れなかった商品の前回の値を残す
    if (degraded && record.status === 'unavailable') continue;
    changes.push(record);
    items[record.productKey] = next;
  }

  if (!options.partial && records.length > 0) {
    const observedAt = records[0].observedAt;
    for (const [productKey, prev] of Object.entries(state.items)) {
      if (observed.has(productKey) || prev.status === 'untracked') continue;
      const untracked: PriceObservation = {
        observedAt,
        productKey,
        itemCode: prev.itemCode,
        articleIds: [],
        status: 'untracked',
        price: null,
        priceMin: null,
        priceMax: null,
        pointRate: null,
        pointRateStartTime: null,
        pointRateEndTime: null,
        viaFallback: false,
      };
      changes.push(untracked);
      items[productKey] = toStateEntry(untracked);
    }
  }

  return { changes, nextState: { items }, degraded };
}

export function buildRunSummary(
  observedAt: string,
  records: readonly PriceObservation[],
  changes: readonly PriceObservation[],
  extra: { noUrl: number; partial: boolean; degraded: boolean }
): RunSummary {
  const count = (status: ObservationStatus) => records.filter(r => r.status === status).length;
  return {
    observedAt,
    partial: extra.partial,
    products: records.length,
    ok: count('ok'),
    nameMismatch: count('name-mismatch'),
    unavailable: count('unavailable'),
    noUrl: extra.noUrl,
    changed: changes.length,
    degraded: extra.degraded,
  };
}

function statePath(dir: string): string {
  return join(dir, 'state.json');
}

/** <dir>/state.json を読む。無ければ空の状態（items: {}）を返す。壊れていれば例外 */
export function readState(dir: string): ObservationState {
  const path = statePath(dir);
  if (!existsSync(path)) return { items: {} };
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  if (!parsed || typeof parsed !== 'object' || typeof (parsed as ObservationState).items !== 'object'
    || (parsed as ObservationState).items === null) {
    throw new Error(`state.json の形式が不正です: ${path}`);
  }
  return parsed as ObservationState;
}

function readJsonlLines(path: string): string[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split(/\r?\n/).filter(Boolean);
}

/**
 * 1回分を書く。<dir>/runs/<YYYY-MM>.jsonl に要約を1行、<dir>/observations/<YYYY-MM>.jsonl に変化の行を追記する。
 * 変化が1件以上あるときだけ、<dir>/state.json を一時ファイル経由で置き換える。
 * runs に同じ observedAt が既にあれば何も書かない
 */
export function writeObservationRun(
  dir: string,
  run: { summary: RunSummary; changes: readonly PriceObservation[]; nextState: ObservationState }
): { written: boolean; changed: number } {
  const month = observationMonth(run.summary.observedAt);
  const runsDir = join(dir, 'runs');
  const obsDir = join(dir, 'observations');
  const runsPath = join(runsDir, `${month}.jsonl`);

  const alreadyWritten = readJsonlLines(runsPath).some(line => {
    try { return (JSON.parse(line) as RunSummary).observedAt === run.summary.observedAt; } catch { return false; }
  });
  if (alreadyWritten) return { written: false, changed: 0 };

  mkdirSync(runsDir, { recursive: true });
  if (run.changes.length > 0) {
    mkdirSync(obsDir, { recursive: true });
    appendFileSync(
      join(obsDir, `${month}.jsonl`),
      run.changes.map(c => JSON.stringify(c)).join('\n') + '\n',
      'utf8'
    );
    // キーを並べ替えて書く（git の差分を変わった商品の行だけにする）
    const sortedItems: Record<string, StateEntry> = {};
    for (const key of Object.keys(run.nextState.items).sort()) sortedItems[key] = run.nextState.items[key];
    const tmp = `${statePath(dir)}.tmp`;
    writeFileSync(tmp, '{"items":{\n' + Object.entries(sortedItems)
      .map(([key, entry]) => `${JSON.stringify(key)}:${JSON.stringify(entry)}`)
      .join(',\n') + '\n}}\n', 'utf8');
    renameSync(tmp, statePath(dir));
  }
  appendFileSync(runsPath, JSON.stringify(run.summary) + '\n', 'utf8');
  return { written: true, changed: run.changes.length };
}
