import { describe, it, expect } from "vitest";
import {
  buildAdSnapshot,
  formatAdLogCell,
  formatAdSection,
  summarizeAdWindow,
  type AdPlacementRef,
  type AdRevenueRow,
} from "../scripts/lib/ad-revenue.ts";
import { buildDigest } from "../scripts/lib/weekly-snapshot.ts";

const placements: AdPlacementRef[] = [
  {
    slug: "aaa-comparison",
    start: "2026-11-04",
    end: null,
    slots: [
      { platform: "sp", spotId: "1" },
      { platform: "pc", spotId: "2" },
    ],
  },
  { slug: "reviews/bbb-comparison", start: "2026-10-01", end: "2026-11-02", slots: [{ platform: "sp", spotId: "3" }] },
];

const rows: AdRevenueRow[] = [
  { date: "2026-11-04", spotId: "1", impressions: 5, revenue: 1 },
  { date: "2026-11-05", spotId: "1", impressions: 7, revenue: 0 },
  { date: "2026-11-04", spotId: "2", impressions: 2, revenue: 0 },
  { date: "2026-11-01", spotId: "3", impressions: 9, revenue: 0 },
  // 窓の外
  { date: "2026-11-09", spotId: "1", impressions: 100, revenue: 50 },
];

const week = { start: "2026-11-02", end: "2026-11-08" };

describe("summarizeAdWindow", () => {
  it("窓の中だけを枠別に足し、掲載していた日のうち行の無い日を未記入にする", () => {
    const s = summarizeAdWindow(placements, rows, week, "週");
    expect(s.slots.map((x) => [x.spotId, x.impressions, x.revenue, x.activeDays])).toEqual([
      ["1", 12, 1, 5],
      ["2", 2, 0, 5],
      ["3", 0, 0, 1],
    ]);
    expect(s.slots[0].missingDates).toEqual(["2026-11-06", "2026-11-07", "2026-11-08"]);
    expect(s.slots[2].missingDates).toEqual(["2026-11-02"]);
    expect(s.impressions).toBe(14);
    expect(s.revenue).toBe(1);
  });

  it("窓の中で掲載していない記事は出さない", () => {
    const s = summarizeAdWindow(placements, rows, { start: "2026-11-09", end: "2026-11-15" }, "週");
    expect(s.slots.map((x) => x.spotId)).toEqual(["1", "2"]);
  });
});

describe("formatAdLogCell / formatAdSection", () => {
  it("成果ログの列は合計・枠別・収益を1セルで出し、未記入があれば書き添える", () => {
    const s = summarizeAdWindow(placements, rows, week, "週");
    expect(formatAdLogCell(s)).toBe("表示 14（aaa sp 12・aaa pc 2・bbb sp 0）/ ¥1（未記入の日あり）");
  });

  it("読めなかったときは理由だけを出す", () => {
    const lines = formatAdSection({ available: false, error: "x がありません" });
    expect(lines.join("\n")).toContain("## 0-3. 広告");
    expect(lines.join("\n")).toContain("x がありません");
  });

  it("buildAdSnapshot は成果ログの週・その前の週・累計を返す", () => {
    const snap = buildAdSnapshot({ start: "2026-11-09", end: "2026-11-15" }, { available: true, placements, rows });
    if (!snap.available) throw new Error("unavailable");
    expect(snap.weeks.map((w) => w.label)).toEqual(["成果ログの週", "その前の週", "掲載開始からの累計"]);
    expect(snap.weeks[2].window).toEqual({ start: "2026-10-01", end: "2026-11-15" });
    expect(snap.lastRecordedDate).toBe("2026-11-09");
    expect(formatAdSection(snap).join("\n")).toContain("成果ログの「広告」列: `表示 100");
  });

  it("実データの台帳を読める（spotId はすべて台帳にある）", () => {
    const snap = buildAdSnapshot({ start: "2026-11-30", end: "2026-12-06" });
    expect(snap.available).toBe(true);
  });
});

describe("buildDigest の広告節", () => {
  const base = {
    generatedAt: "2026-12-07T00:00:00Z",
    confirmedDate: "2026-12-05",
    lagDays: 2,
    windows: {
      current: { start: "2026-11-29", end: "2026-12-05" },
      previous: { start: "2026-11-22", end: "2026-11-28" },
      month: { start: "2026-11-08", end: "2026-12-05" },
    },
    gsc: {
      siteTotals: {
        current: { clicks: 0, impressions: 0, ctr: 0, position: 0, days: 7, clicksPerDay: 0, impressionsPerDay: 0 },
        previous: { clicks: 0, impressions: 0, ctr: 0, position: 0, days: 7, clicksPerDay: 0, impressionsPerDay: 0 },
        month: { clicks: 0, impressions: 0, ctr: 0, position: 0, days: 28, clicksPerDay: 0, impressionsPerDay: 0 },
      },
      missingDates: [],
      pages: [],
      topQueries: [],
    },
    ga4: { available: false, error: "skipped" },
    bing: { available: false, error: "skipped" },
  };

  it("adRevenue が無い古いスナップショットでは節を出さない", () => {
    expect(buildDigest(base as never)).not.toContain("## 0-3. 広告");
  });

  it("adRevenue があれば節を出す", () => {
    const adRevenue = buildAdSnapshot(week, { available: true, placements, rows });
    expect(buildDigest({ ...base, adRevenue } as never)).toContain("## 0-3. 広告");
  });
});
