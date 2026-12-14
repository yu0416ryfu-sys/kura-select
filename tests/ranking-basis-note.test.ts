import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// 比較表の下の「順位の決め方」注記（計画書 IMPLEMENTATION_PLAN_RANKING_BASIS_NOTE_2026-12-15.md §6）
// 全記事の並びが単価順かを確かめるデータのテストは置かない（手で商品を足した直後に赤になるため。計画書 §6）
const ROOT = join(__dirname, "..");
const NOTE = "楽天市場の価格で計算した単位あたり価格の安い順";
const table = readFileSync(join(ROOT, "src", "components", "product", "ComparisonTable.astro"), "utf8");
const about = readFileSync(join(ROOT, "src", "pages", "about.astro"), "utf8");

describe("順位の決め方の注記とリンク先", () => {
  it("比較表の注記に順位の決め方と about へのリンクがある", () => {
    expect(table).toContain(NOTE);
    expect(table).toContain('href={url("/about#ranking-policy")}');
  });

  it("Yahoo の文は記事ごとの価格の有無で出し分ける", () => {
    expect(table).toContain("comparesYahooPrice");
    expect(table).toMatch(/provider === "yahoo"/);
  });

  it("旧文（宣伝文）の書き残しが無い", () => {
    expect(table).not.toContain("手動更新の比較サイトより");
  });

  it("about にアンカーと同じ基準の文があり、報酬で順位を変えない旨を残す", () => {
    expect(about).toContain('id="ranking-policy"');
    expect(about).toContain(NOTE);
    expect(about).toContain("アフィリエイト報酬の有無が掲載順位や評価に影響することはありません");
  });
});
