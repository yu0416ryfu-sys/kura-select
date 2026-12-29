import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { getArticleDateLabel } from "../src/lib/article";

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), "../src");

type ArticleData = Parameters<typeof getArticleDateLabel>[0];

// 名前の判定に使う項目だけを持つ記事データを組み立てる。
function data(fields: { updatedAt?: Date; products?: unknown[] }): ArticleData {
  return fields as unknown as ArticleData;
}

describe("getArticleDateLabel", () => {
  const updatedAt = new Date("2026-12-29");
  const products = [{ name: "テスト商品" }];

  it("updatedAt と商品があれば「価格などの更新」", () => {
    expect(getArticleDateLabel(data({ updatedAt, products }))).toBe("価格などの更新");
  });

  it("updatedAt があり商品が無ければ「更新」", () => {
    expect(getArticleDateLabel(data({ updatedAt }))).toBe("更新");
    expect(getArticleDateLabel(data({ updatedAt, products: [] }))).toBe("更新");
  });

  it("updatedAt が無ければ、商品の有無によらず「公開」", () => {
    expect(getArticleDateLabel(data({}))).toBe("公開");
    expect(getArticleDateLabel(data({ products }))).toBe("公開");
  });
});

describe("日付の名前の直書き", () => {
  const files = ["layouts", "pages"].flatMap((dir) =>
    readdirSync(join(SRC_DIR, dir), { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".astro"))
      .map((file) => join(dir, file)),
  );

  it("検査対象の .astro が見つかる", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it.each(files)("%s に「更新」の直書きが残っていない", (file) => {
    const source = readFileSync(join(SRC_DIR, file), "utf8");
    for (const old of [")} 更新", "更新日: {", "更新日: ${"]) {
      expect(source).not.toContain(old);
    }
  });
});
