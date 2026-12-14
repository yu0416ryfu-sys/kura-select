// 誤り報告リンク（計画書 IMPLEMENTATION_PLAN_ERROR_REPORT_LINK_2026-12-15.md §6）
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import {
  errorReportHref,
  parseReportHash,
  buildErrorReportPrefill,
  ERROR_REPORT_SUBJECT,
} from "../src/lib/error-report";

const ROOT = join(__dirname, "..");
const ARTICLES = join(ROOT, "src", "content", "articles");

// src/content/articles 以下の .md（.md.bak は除く）を記事 ID にする
function listArticleIds(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return listArticleIds(p);
    return e.name.endsWith(".md") ? [relative(ARTICLES, p).replace(/\\/g, "/").replace(/\.md$/, "")] : [];
  });
}

describe("誤り報告リンクの URL", () => {
  it("記事 ID をフラグメントで渡す", () => {
    expect(errorReportHref("toilet-paper-double-comparison")).toBe("/contact/#report=toilet-paper-double-comparison");
    expect(errorReportHref("reviews/shampoo-pantene-damage-care-review")).toBe(
      "/contact/#report=reviews/shampoo-pantene-damage-care-review"
    );
  });

  it("形の合わない ID は事前入力なしの /contact/ にする", () => {
    for (const bad of ["", "Toilet", "a b", "../x", "a/b/c", "a%2Fb"]) {
      expect(errorReportHref(bad)).toBe("/contact/");
    }
  });

  it("いまの全記事の ID でフラグメント付きになる", () => {
    const ids = listArticleIds(ARTICLES);
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) expect(errorReportHref(id)).toContain("#report=");
  });
});

describe("お問い合わせページでの読み取り", () => {
  it("リンクのフラグメントを読み戻せる（形式の往復）", () => {
    const id = "reviews/shampoo-pantene-damage-care-review";
    const hash = new URL(errorReportHref(id), "https://www.kura-select.com").hash;
    expect(parseReportHash(hash)).toBe(id);
  });

  it("対象外のハッシュは null", () => {
    for (const h of ["", "#", "#report=", "#foo=bar", "#report=../x", "#report=A"]) {
      expect(parseReportHash(h)).toBeNull();
      expect(buildErrorReportPrefill(h, "https://www.kura-select.com")).toBeNull();
    }
  });

  it("記事 URL と件名を組み立てる", () => {
    expect(buildErrorReportPrefill("#report=foo-comparison", "https://www.kura-select.com")).toMatchObject({
      pageUrl: "https://www.kura-select.com/articles/foo-comparison/",
      subject: ERROR_REPORT_SUBJECT,
    });
  });
});

describe("置き場所（ソースの目印）", () => {
  const layout = readFileSync(join(ROOT, "src", "layouts", "ArticleLayout.astro"), "utf-8");
  const contact = readFileSync(join(ROOT, "src", "pages", "contact.astro"), "utf-8");

  it("記事末（商品詳細の後・広告・免責事項の前）に1か所だけ", () => {
    const link = layout.indexOf("errorReportHref(article.id)");
    expect(link).toBeGreaterThan(layout.indexOf('id="product-details"'));
    // 「広告・免責事項」の語は記事ヘッダーのコメント（224 行）にもあるので、ボックス直前のコメントを目印にする
    expect(link).toBeLessThan(layout.indexOf("<!-- アフィリエイト表記 -->"));
    expect(layout.split("errorReportHref(").length - 1).toBe(1);
    expect(link).toBeGreaterThan(layout.indexOf("</header>")); // ① の PR 表記の位置に置かない
  });

  it("GA4 のイベント名を付け、スニペットに使わせない", () => {
    const i = layout.indexOf("errorReportHref(article.id)");
    const block = layout.slice(Math.max(0, i - 400), i + 300);
    expect(block).toContain('data-ga-event="click_error_report"');
    expect(block).toContain("<div data-nosnippet"); // data-nosnippet は div・span・section だけに効く
  });

  it("お問い合わせページが lib の関数で事前入力する", () => {
    expect(contact).toContain('from "../lib/error-report"');
    expect(contact).toContain("buildErrorReportPrefill(location.hash, location.origin)");
  });
});
