// EC モール（楽天・Amazon・Yahoo!ショッピング）の大型セール台帳と、測定窓との重なり
//
// 目的: モールの大型セールはサイトの施策と関係なく CVR・EPC・報酬・送客率を動かす。
// 週次分析と収益の診断で、窓にセールが重なっていたかを機械的に表示し、
// セールの効果を施策の効果や異常と取り違えないようにする（CLAUDE.md §5.0.2 ルール7）。
//
// 台帳 data/ecommerce-sales.json は手で編集する（公式の機械可読な告知が無いため）。
// 日付は JST・両端を含む。coveredFrom〜coveredThrough の外は「確認できず」として扱う。
//
// 計画書: docs/IMPLEMENTATION_PLAN_ECOMMERCE_SALES_CALENDAR_2026-11-30.md

import { existsSync, readFileSync } from "fs";
import { fileURLToPath } from "url";

export type Mall = "rakuten" | "amazon" | "yahoo";
export type SaleScale = "major" | "regular";
export type SalesVerdict =
  | "暫定"
  | "暫定（台帳未確認の日あり）"
  | "注記"
  | "注記（台帳未確認の日あり）"
  | "影響なし"
  | "確認できず";

export interface Sale {
  id: string;
  mall: Mall;
  name: string;
  scale: SaleScale;
  start: string;
  end: string;
  source: string;
  note?: string;
}

export interface SalesLedger {
  readme: string;
  coveredFrom: string;
  coveredThrough: string;
  sales: Sale[];
}

export interface SaleOverlap {
  id: string;
  mall: Mall;
  name: string;
  scale: SaleScale;
  start: string;
  end: string;
  overlapStart: string;
  overlapEnd: string;
  overlapDays: number;
}

/** google-search-status.ts の NamedWindow と同じ形。weekly-snapshot.ts で両方を import するので名前を分ける */
export interface SalesWindow {
  label: string;
  start: string;
  end: string;
}

const MALLS: readonly Mall[] = ["rakuten", "amazon", "yahoo"];
const SCALES: readonly SaleScale[] = ["major", "regular"];
const MALL_LABEL: Record<Mall, string> = { rakuten: "楽天", amazon: "Amazon", yahoo: "Yahoo!ショッピング" };
const SCALE_LABEL: Record<SaleScale, string> = { major: "大型", regular: "定例" };

const DEFAULT_LEDGER_PATH = fileURLToPath(new URL("../../data/ecommerce-sales.json", import.meta.url));

/** YYYY-MM-DD で、実在する日付か */
function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

// google-search-status.ts と同じ実装（あちらは export していない。共通化は範囲外）
function addDays(date: string, delta: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

function daysBetweenInclusive(start: string, end: string): number {
  return Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000) + 1;
}

/** 生の JSON を検証して返す。不正なら何が悪いかを書いた Error を投げる */
export function validateSalesLedger(raw: unknown): SalesLedger {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("台帳の最上位がオブジェクトではありません");
  }
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.sales)) throw new Error("sales が配列ではありません");
  for (const key of ["coveredFrom", "coveredThrough"] as const) {
    if (!isIsoDate(obj[key])) throw new Error(`${key} が YYYY-MM-DD ではありません: ${String(obj[key])}`);
  }
  const coveredFrom = obj.coveredFrom as string;
  const coveredThrough = obj.coveredThrough as string;
  if (coveredFrom > coveredThrough) {
    throw new Error(`coveredFrom（${coveredFrom}）が coveredThrough（${coveredThrough}）より後です`);
  }

  const seen = new Set<string>();
  const sales: Sale[] = obj.sales.map((item, index) => {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`sales[${index}] がオブジェクトではありません`);
    }
    const s = item as Record<string, unknown>;
    if (!isNonEmptyString(s.id)) throw new Error(`sales[${index}] の id が空か文字列ではありません`);
    const id = s.id;
    if (seen.has(id)) throw new Error(`id が重複しています: ${id}`);
    seen.add(id);
    if (!MALLS.includes(s.mall as Mall)) throw new Error(`${id}: mall が不正です: ${String(s.mall)}`);
    if (!SCALES.includes(s.scale as SaleScale)) throw new Error(`${id}: scale が不正です: ${String(s.scale)}`);
    if (!isNonEmptyString(s.name)) throw new Error(`${id}: name が空か文字列ではありません`);
    if (!isNonEmptyString(s.source)) throw new Error(`${id}: source が空か文字列ではありません`);
    if (!s.source.startsWith("https://")) throw new Error(`${id}: source が https:// で始まっていません: ${s.source}`);
    if (!isIsoDate(s.start)) throw new Error(`${id}: start が YYYY-MM-DD ではありません: ${String(s.start)}`);
    if (!isIsoDate(s.end)) throw new Error(`${id}: end が YYYY-MM-DD ではありません: ${String(s.end)}`);
    if (s.start > s.end) throw new Error(`${id}: start（${s.start}）が end（${s.end}）より後です`);
    if (s.note !== undefined && typeof s.note !== "string") throw new Error(`${id}: note が文字列ではありません`);
    const sale: Sale = {
      id,
      mall: s.mall as Mall,
      name: s.name,
      scale: s.scale as SaleScale,
      start: s.start,
      end: s.end,
      source: s.source,
    };
    if (s.note !== undefined) sale.note = s.note as string;
    return sale;
  });

  return {
    readme: typeof obj.readme === "string" ? obj.readme : "",
    coveredFrom,
    coveredThrough,
    sales,
  };
}

/** ファイルを読んで検証する。失敗しても投げず { available: false, error } を返す */
export function readSalesLedger(
  filePath: string = DEFAULT_LEDGER_PATH,
): { available: true; ledger: SalesLedger } | { available: false; error: string } {
  if (!existsSync(filePath)) return { available: false, error: "data/ecommerce-sales.json がありません" };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(filePath, "utf8"));
  } catch (error) {
    return { available: false, error: `JSON を解釈できません: ${(error as Error).message}` };
  }
  try {
    return { available: true, ledger: validateSalesLedger(raw) };
  } catch (error) {
    return { available: false, error: (error as Error).message };
  }
}

function assertWindow(window: { start: string; end: string }): void {
  if (!isIsoDate(window.start) || !isIsoDate(window.end)) {
    throw new Error(`窓の日付が YYYY-MM-DD ではありません: ${window.start}:${window.end}`);
  }
  if (window.start > window.end) throw new Error(`窓の開始が終了より後です: ${window.start}:${window.end}`);
}

/** 窓（両端含む）に重なるセール。開始日の早い順。窓の start・end が YYYY-MM-DD でない、または start > end なら Error */
export function findSaleOverlaps(sales: Sale[], window: { start: string; end: string }): SaleOverlap[] {
  assertWindow(window);
  const result: SaleOverlap[] = [];
  for (const s of sales) {
    if (s.end < window.start || s.start > window.end) continue;
    const overlapStart = s.start > window.start ? s.start : window.start;
    const overlapEnd = s.end < window.end ? s.end : window.end;
    result.push({
      id: s.id,
      mall: s.mall,
      name: s.name,
      scale: s.scale,
      start: s.start,
      end: s.end,
      overlapStart,
      overlapEnd,
      overlapDays: daysBetweenInclusive(overlapStart, overlapEnd),
    });
  }
  return result.sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id));
}

/** §4-4 の表のとおりに扱いを返す */
export function salesVerdict(
  overlaps: SaleOverlap[],
  window: { start: string; end: string },
  covered: { from: string; through: string },
): SalesVerdict {
  const inside = covered.from <= window.start && window.end <= covered.through;
  if (overlaps.some((o) => o.scale === "major")) return inside ? "暫定" : "暫定（台帳未確認の日あり）";
  if (overlaps.length > 0) return inside ? "注記" : "注記（台帳未確認の日あり）";
  return inside ? "影響なし" : "確認できず";
}

/** 実行日（JST）の直前の月曜〜日曜。実行日が月曜なら前日までの7日 */
export function lastFullWeek(asOf: string): { start: string; end: string } {
  if (!isIsoDate(asOf)) throw new Error(`日付が YYYY-MM-DD ではありません: ${asOf}`);
  const dow = new Date(`${asOf}T00:00:00Z`).getUTCDay(); // 0=日 … 6=土
  // 直前の日曜まで戻る日数（実行日が日曜なら7日前の日曜）
  const back = dow === 0 ? 7 : dow;
  const end = addDays(asOf, -back);
  return { start: addDays(end, -6), end };
}

export function formatSaleOverlap(o: SaleOverlap): string {
  return `${o.name}（${MALL_LABEL[o.mall]}・${SCALE_LABEL[o.scale]}・${o.start}〜${o.end}）が ${o.overlapStart}〜${o.overlapEnd} の ${o.overlapDays} 日重なる`;
}

const SECTION_NOTE =
  "> 扱い（管理画面の CVR・EPC・報酬・発生件数を正規化せずに前週比で読むとき）: " +
  "**暫定**＝大型セールが重なる。施策の効果・異常として読まず、メモにセール名と日付を書く。傾向は大型セールの重ならない週だけで読む。" +
  "**注記**＝定例セールだけが重なる。読んでよいが理由にセール名と日付を書く。" +
  "**確認できず**・**台帳未確認の日あり**＝窓が台帳の範囲の外にはみ出している。そう書いて進め、台帳は月曜の成果ログ記入のときに進める。" +
  "GA4 の送客数・送客率と、同じ窓のサイト全体で正規化した比較は、大型セールでも注記にとどめる。" +
  "検索指標（GSC・Bing）は記録のみで扱いを変えない（CLAUDE.md §5.0.2 ルール7）。";

/** スナップショットの §0-2。available:false なら警告だけ */
export function formatSalesSection(
  input:
    | { available: true; ledger: SalesLedger; windows: SalesWindow[] }
    | { available: false; error: string; windows: SalesWindow[] },
): string[] {
  const lines: string[] = [];
  lines.push("## 0-2. EC モールの大型セール（data/ecommerce-sales.json）");
  lines.push("");
  if (!input.available) {
    lines.push(`⚠️ 台帳を読めなかった: ${input.error}。窓の扱いはすべて「確認できず」。`);
    lines.push("");
    lines.push(SECTION_NOTE);
    lines.push("");
    return lines;
  }
  const { ledger } = input;
  const covered = { from: ledger.coveredFrom, through: ledger.coveredThrough };
  lines.push(`- 台帳の範囲: ${ledger.coveredFrom}〜${ledger.coveredThrough}`);
  lines.push("");
  lines.push("| 窓 | 期間 | 扱い（管理画面の指標） | 重なったセール |");
  lines.push("|---|---|---|---|");
  for (const w of input.windows) {
    const overlaps = findSaleOverlaps(ledger.sales, w);
    lines.push(
      `| ${w.label} | ${w.start}〜${w.end} | ${salesVerdict(overlaps, w, covered)} | ${
        overlaps.length === 0 ? "なし" : overlaps.map(formatSaleOverlap).join("<br>")
      } |`,
    );
  }
  lines.push("");
  lines.push(SECTION_NOTE);
  lines.push("");
  return lines;
}
