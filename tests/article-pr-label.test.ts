import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import path from "path";

// 全記事の冒頭 PR 表記（計画書 IMPLEMENTATION_PLAN_ARTICLE_TOP_PR_LABEL_2026-12-15.md §6）
// レイアウトの描画は Vitest で測れないので、外すと気づけない目印だけをソースで検査する
const layout = readFileSync(path.join(__dirname, "..", "src", "layouts", "ArticleLayout.astro"), "utf-8");
const LABEL = "この記事はアフィリエイト広告を利用しています。";

describe("記事冒頭の PR 表記", () => {
  it("文言がレイアウトにある", () => {
    expect(layout).toContain(LABEL);
  });

  it("条件で囲まない（service 限定などに戻さない）", () => {
    // 記事ヘッダーの開始から文言までの区間に条件描画（&&）や三項演算子が無いこと
    const start = layout.indexOf('<header class="mb-8">');
    const i = layout.indexOf(LABEL);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(i).toBeGreaterThan(start);
    const between = layout.slice(start, i);
    expect(between).not.toMatch(/&&/);
    expect(between).not.toMatch(/\?\s*\(/);
  });

  it("H1 より前（記事ヘッダーの先頭側）にある", () => {
    expect(layout.indexOf(LABEL)).toBeLessThan(layout.indexOf("<h1"));
  });

  it("広告ポリシーへ url() 経由でリンクし、スニペットに使わせない", () => {
    const i = layout.indexOf(LABEL);
    const block = layout.slice(Math.max(0, i - 600), i + 400);
    expect(block).toContain('href={url("/disclaimer")}');
    expect(block).toContain("data-nosnippet");
  });

  it("記事下部の広告・免責事項ボックスを残す（CLAUDE.md §11）", () => {
    expect(layout).toContain("広告・免責事項");
  });
});
