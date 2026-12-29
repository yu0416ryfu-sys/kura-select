import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// 運営者情報の数字と更新頻度が、手書きのまま古くならないようにする
// （計画書 IMPLEMENTATION_PLAN_OPERATOR_INFO_FACTS_2026-12-29.md §5-7）
const about = readFileSync(join(__dirname, "..", "src", "pages", "about.astro"), "utf8");

describe("運営者情報（about）", () => {
  it("記事数・カテゴリ数を手書きしていない", () => {
    expect(about).not.toMatch(/\d+本・\d+カテゴリ/);
  });

  it("ビルド時に数えた本数を2か所で使う", () => {
    expect(about.split("{articleCount}本・{categoryCount}カテゴリ").length - 1).toBe(2);
  });

  it("更新頻度に古い「毎週月曜」が残っていない", () => {
    expect(about).not.toContain("毎週月曜");
  });
});
