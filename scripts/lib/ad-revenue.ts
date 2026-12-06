// インプレッション広告（i-mobile）の枠別・日別実績を週で集計し、週次スナップショットの「広告」節を作る
//
// 計画書: docs/PLAN_IMPRESSION_ADS_2026-11-03_V3.md §5 #6
// - data/ad-revenue.json … 管理画面の広告スポットレポートを週1回、日別（date・spotId・impressions・revenue）で手で記入
// - data/ad-placements.json … 掲載台帳（記事 slug・掲載期間・slots[].spotId）
// API は使わない。読めなくてもスナップショット全体は止めない（節に理由を出す）。

import { existsSync, readFileSync } from "fs";
import { fileURLToPath } from "url";

export interface AdSlotRef {
  platform: string;
  spotId: string;
}

export interface AdPlacementRef {
  slug: string;
  start: string;
  end: string | null;
  slots: AdSlotRef[];
}

export interface AdRevenueRow {
  date: string;
  spotId: string;
  impressions: number;
  revenue: number;
}

export interface AdWindow {
  start: string;
  end: string;
}

export interface AdSlotSummary {
  slug: string;
  platform: string;
  spotId: string;
  impressions: number;
  revenue: number;
  /** 窓の中で掲載していた日数（記入が必要な日数） */
  activeDays: number;
  /** 掲載していたのに ad-revenue.json に行が無い日 */
  missingDates: string[];
}

export interface AdWeekSummary {
  label: string;
  window: AdWindow;
  slots: AdSlotSummary[];
  impressions: number;
  revenue: number;
}

const DEFAULT_PLACEMENTS_PATH = fileURLToPath(new URL("../../data/ad-placements.json", import.meta.url));
const DEFAULT_REVENUE_PATH = fileURLToPath(new URL("../../data/ad-revenue.json", import.meta.url));

function addDays(date: string, delta: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

function datesIn(window: AdWindow): string[] {
  const out: string[] = [];
  for (let d = window.start; d <= window.end; d = addDays(d, 1)) out.push(d);
  return out;
}

/** その日に掲載していたか（start <= date かつ end が無いか date <= end） */
function isActiveOn(placement: AdPlacementRef, date: string): boolean {
  return placement.start <= date && (placement.end == null || date <= placement.end);
}

export function readAdLedgers(
  placementsPath: string = DEFAULT_PLACEMENTS_PATH,
  revenuePath: string = DEFAULT_REVENUE_PATH,
):
  | { available: true; placements: AdPlacementRef[]; rows: AdRevenueRow[] }
  | { available: false; error: string } {
  for (const p of [placementsPath, revenuePath]) {
    if (!existsSync(p)) return { available: false, error: `${p} がありません` };
  }
  try {
    const placements = (JSON.parse(readFileSync(placementsPath, "utf8")).placements ?? []) as AdPlacementRef[];
    const rows = (JSON.parse(readFileSync(revenuePath, "utf8")).rows ?? []) as AdRevenueRow[];
    return { available: true, placements, rows };
  } catch (error) {
    return { available: false, error: `JSON を解釈できません: ${(error as Error).message}` };
  }
}

/** 窓の中の枠別合計。窓の中で1日も掲載していない枠は出さない */
export function summarizeAdWindow(
  placements: AdPlacementRef[],
  rows: AdRevenueRow[],
  window: AdWindow,
  label: string,
): AdWeekSummary {
  const dates = datesIn(window);
  const slots: AdSlotSummary[] = [];
  for (const placement of placements) {
    const activeDates = dates.filter((d) => isActiveOn(placement, d));
    if (activeDates.length === 0) continue;
    for (const slot of placement.slots ?? []) {
      const own = rows.filter((r) => r.spotId === slot.spotId && r.date >= window.start && r.date <= window.end);
      const recorded = new Set(own.map((r) => r.date));
      slots.push({
        slug: placement.slug,
        platform: slot.platform,
        spotId: slot.spotId,
        impressions: own.reduce((s, r) => s + r.impressions, 0),
        revenue: own.reduce((s, r) => s + r.revenue, 0),
        activeDays: activeDates.length,
        missingDates: activeDates.filter((d) => !recorded.has(d)),
      });
    }
  }
  return {
    label,
    window,
    slots,
    impressions: slots.reduce((s, x) => s + x.impressions, 0),
    revenue: slots.reduce((s, x) => s + x.revenue, 0),
  };
}

/** 記事 slug の短い表示名（`-comparison` と `reviews/` を落とす） */
function shortSlug(slug: string): string {
  return slug.replace(/^reviews\//, "").replace(/-comparison$/, "");
}

/** 成果ログ（reports/affiliate-performance-log.md）の「広告」列にそのまま貼る文字列 */
export function formatAdLogCell(week: AdWeekSummary): string {
  if (week.slots.length === 0) return "";
  const missing = week.slots.some((s) => s.missingDates.length > 0);
  const parts = week.slots.map((s) => `${shortSlug(s.slug)} ${s.platform} ${s.impressions}`);
  return `表示 ${week.impressions}（${parts.join("・")}）/ ¥${week.revenue}${missing ? "（未記入の日あり）" : ""}`;
}

export function formatAdSection(
  input:
    | { available: true; weeks: AdWeekSummary[]; lastRecordedDate: string | null }
    | { available: false; error: string },
): string[] {
  const lines: string[] = [];
  lines.push("## 0-3. 広告（i-mobile・data/ad-revenue.json）");
  lines.push("");
  if (!input.available) {
    lines.push(`⚠️ 読めなかった: ${input.error}`);
    lines.push("");
    return lines;
  }
  lines.push(`- ad-revenue.json の最終記入日: ${input.lastRecordedDate ?? "なし"}`);
  lines.push("");
  for (const week of input.weeks) {
    lines.push(`### ${week.label}（${week.window.start}〜${week.window.end}）`);
    lines.push("");
    if (week.slots.length === 0) {
      lines.push("掲載中の枠なし");
      lines.push("");
      continue;
    }
    lines.push("| 記事 | 枠 | spotId | 表示回数 | 収益（円） | 未記入の日 |");
    lines.push("|---|---|---|---|---|---|");
    for (const s of week.slots) {
      const missing = s.missingDates.length === 0 ? "なし" : `${s.missingDates.length}日（${s.missingDates[0]}〜）`;
      lines.push(`| ${shortSlug(s.slug)} | ${s.platform} | ${s.spotId} | ${s.impressions} | ${s.revenue} | ${missing} |`);
    }
    lines.push(`| **合計** | | | **${week.impressions}** | **${week.revenue}** | |`);
    lines.push("");
  }
  const logWeek = input.weeks[0];
  if (logWeek && logWeek.slots.length > 0) {
    lines.push(`成果ログの「広告」列: \`${formatAdLogCell(logWeek)}\``);
    lines.push("");
  }
  lines.push(
    "> 未記入の日がある週は合計が小さく出る。月曜に管理画面の広告スポットレポート（枠ごとの日別）から記入してから読む。" +
      "判定（計画書 §4-4）には使わず、記録として読む。",
  );
  lines.push("");
  return lines;
}

/** スナップショット用: 成果ログの週・その前の週・掲載開始からの累計 */
export function buildAdSnapshot(
  affiliateWeek: AdWindow,
  ledgers: ReturnType<typeof readAdLedgers> = readAdLedgers(),
):
  | { available: true; weeks: AdWeekSummary[]; lastRecordedDate: string | null }
  | { available: false; error: string } {
  if (!ledgers.available) return ledgers;
  const { placements, rows } = ledgers;
  const prev = { start: addDays(affiliateWeek.start, -7), end: addDays(affiliateWeek.end, -7) };
  const weeks = [
    summarizeAdWindow(placements, rows, affiliateWeek, "成果ログの週"),
    summarizeAdWindow(placements, rows, prev, "その前の週"),
  ];
  const firstStart = placements.map((p) => p.start).sort()[0];
  if (firstStart && firstStart <= affiliateWeek.end) {
    weeks.push(summarizeAdWindow(placements, rows, { start: firstStart, end: affiliateWeek.end }, "掲載開始からの累計"));
  }
  const lastRecordedDate = rows.map((r) => r.date).sort().at(-1) ?? null;
  return { available: true, weeks, lastRecordedDate };
}
