import { readFileSync } from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import {
  findSaleOverlaps,
  formatSalesSection,
  lastFullWeek,
  readSalesLedger,
  salesVerdict,
  validateSalesLedger,
  type Sale,
  type SalesLedger,
} from "../scripts/lib/ecommerce-sales.ts";

const RAKUTEN_BF: Sale = {
  id: "rakuten-blackfriday-2026",
  mall: "rakuten",
  name: "楽天ブラックフライデー",
  scale: "major",
  start: "2026-11-19",
  end: "2026-11-25",
  source: "https://ecnomikata.com/ecnews/52158/",
  note: "11-19 20:00〜11-25 1:59",
};
const AMAZON_PRE: Sale = {
  id: "amazon-blackfriday-pre-2026",
  mall: "amazon",
  name: "Amazon ブラックフライデー 先行セール",
  scale: "major",
  start: "2026-11-27",
  end: "2026-11-29",
  source: "https://www.aboutamazon.jp/news/retail/amazon-black-friday-2026",
};
const MARATHON: Sale = {
  id: "rakuten-marathon-2026-11",
  mall: "rakuten",
  name: "楽天お買い物マラソン",
  scale: "regular",
  start: "2026-11-04",
  end: "2026-11-11",
  source: "https://www.phileweb.com/sp/news/hobby/202611/04/8676.html",
};

function ledger(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    readme: "テスト",
    coveredFrom: "2026-08-01",
    coveredThrough: "2026-11-30",
    sales: [RAKUTEN_BF, AMAZON_PRE, MARATHON],
    ...overrides,
  };
}

describe("validateSalesLedger", () => {
  it("正しい台帳を通す", () => {
    const result = validateSalesLedger(ledger());
    expect(result.coveredFrom).toBe("2026-08-01");
    expect(result.sales).toHaveLength(3);
    expect(result.sales[0].note).toBe("11-19 20:00〜11-25 1:59");
  });

  it("最上位がオブジェクトでない・sales が配列でないなら Error", () => {
    expect(() => validateSalesLedger([])).toThrow("最上位");
    expect(() => validateSalesLedger(null)).toThrow("最上位");
    expect(() => validateSalesLedger(ledger({ sales: {} }))).toThrow("sales");
  });

  it.each([
    ["日付の形式違い", { ...RAKUTEN_BF, start: "2026/11/19" }, "start"],
    ["存在しない日付", { ...RAKUTEN_BF, end: "2026-11-31" }, "end"],
    ["start > end", { ...RAKUTEN_BF, start: "2026-11-26" }, "start"],
    ["列挙外の mall", { ...RAKUTEN_BF, mall: "mercari" }, "mall"],
    ["列挙外の scale", { ...RAKUTEN_BF, scale: "huge" }, "scale"],
    ["空の name", { ...RAKUTEN_BF, name: "" }, "name"],
    ["https:// でない source", { ...RAKUTEN_BF, source: "http://example.com/" }, "source"],
    ["文字列でない note", { ...RAKUTEN_BF, note: 1 }, "note"],
  ])("%s は Error にし、メッセージに id と項目名が入る", (_label, sale, field) => {
    expect(() => validateSalesLedger(ledger({ sales: [sale] }))).toThrow(
      new RegExp(`rakuten-blackfriday-2026.*${field}`),
    );
  });

  it("id の重複・空の id は Error", () => {
    expect(() => validateSalesLedger(ledger({ sales: [RAKUTEN_BF, RAKUTEN_BF] }))).toThrow(
      "id が重複しています: rakuten-blackfriday-2026",
    );
    expect(() => validateSalesLedger(ledger({ sales: [{ ...RAKUTEN_BF, id: "" }] }))).toThrow("id");
  });

  it("coveredFrom > coveredThrough は Error", () => {
    expect(() => validateSalesLedger(ledger({ coveredFrom: "2026-12-01" }))).toThrow("coveredFrom");
  });

  it.each([[""], [null], [undefined]])("coveredFrom が %s なら Error", (value) => {
    expect(() => validateSalesLedger(ledger({ coveredFrom: value }))).toThrow("coveredFrom");
  });

  it("台帳の範囲の外にあるセールは不正にしない", () => {
    expect(() =>
      validateSalesLedger(ledger({ sales: [{ ...RAKUTEN_BF, start: "2026-07-25", end: "2026-08-03" }] })),
    ).not.toThrow();
  });
});

describe("findSaleOverlaps", () => {
  const sales = [MARATHON, AMAZON_PRE, RAKUTEN_BF];

  it("部分的な重なりの日数を両端を含めて数える", () => {
    const overlaps = findSaleOverlaps([RAKUTEN_BF], { start: "2026-11-23", end: "2026-11-29" });
    expect(overlaps).toHaveLength(1);
    expect(overlaps[0]).toMatchObject({ overlapStart: "2026-11-23", overlapEnd: "2026-11-25", overlapDays: 3 });
  });

  it("重ならないセールは返さず、端で1日だけ接するときは1日として返す", () => {
    expect(findSaleOverlaps([RAKUTEN_BF], { start: "2026-11-26", end: "2026-11-30" })).toEqual([]);
    const touch = findSaleOverlaps([RAKUTEN_BF], { start: "2026-11-25", end: "2026-11-30" });
    expect(touch).toHaveLength(1);
    expect(touch[0].overlapDays).toBe(1);
  });

  it("開始日の早い順に並ぶ", () => {
    const overlaps = findSaleOverlaps(sales, { start: "2026-11-01", end: "2026-11-30" });
    expect(overlaps.map((o) => o.id)).toEqual([MARATHON.id, RAKUTEN_BF.id, AMAZON_PRE.id]);
  });

  it("窓の日付が YYYY-MM-DD でない、または start > end なら Error", () => {
    expect(() => findSaleOverlaps(sales, { start: "2026-11-1", end: "2026-11-30" })).toThrow("YYYY-MM-DD");
    expect(() => findSaleOverlaps(sales, { start: "2026-11-30", end: "2026-11-01" })).toThrow("開始が終了より後");
  });
});

describe("salesVerdict", () => {
  const covered = { from: "2026-08-01", through: "2026-11-30" };
  const inside = { start: "2026-11-01", end: "2026-11-30" };
  const outside = { start: "2026-11-01", end: "2026-12-06" };
  const major = findSaleOverlaps([RAKUTEN_BF], inside);
  const regular = findSaleOverlaps([MARATHON], inside);

  it("major が1件以上・収まる → 暫定", () => {
    expect(salesVerdict(major, inside, covered)).toBe("暫定");
  });
  it("major が1件以上・はみ出す → 暫定（台帳未確認の日あり）", () => {
    expect(salesVerdict(major, outside, covered)).toBe("暫定（台帳未確認の日あり）");
  });
  it("regular だけ・収まる → 注記", () => {
    expect(salesVerdict(regular, inside, covered)).toBe("注記");
  });
  it("regular だけ・はみ出す → 注記（台帳未確認の日あり）", () => {
    expect(salesVerdict(regular, outside, covered)).toBe("注記（台帳未確認の日あり）");
  });
  it("なし・収まる → 影響なし", () => {
    expect(salesVerdict([], inside, covered)).toBe("影響なし");
  });
  it("なし・はみ出す → 確認できず（範囲の前にはみ出すときも）", () => {
    expect(salesVerdict([], outside, covered)).toBe("確認できず");
    expect(salesVerdict([], { start: "2026-07-27", end: "2026-08-02" }, covered)).toBe("確認できず");
  });
});

describe("lastFullWeek", () => {
  it.each([
    ["2026-11-30", "2026-11-23", "2026-11-29"], // 月曜
    ["2026-11-29", "2026-11-16", "2026-11-22"], // 日曜
    ["2026-12-02", "2026-11-23", "2026-11-29"], // 水曜
    ["2027-01-04", "2026-12-28", "2027-01-03"], // 年をまたぐ月曜
  ])("%s → %s〜%s", (asOf, start, end) => {
    expect(lastFullWeek(asOf)).toEqual({ start, end });
  });
});

describe("formatSalesSection", () => {
  const valid: SalesLedger = validateSalesLedger(ledger());

  it("窓ごとの扱いと重なりの行を出す", () => {
    const lines = formatSalesSection({
      available: true,
      ledger: valid,
      windows: [
        { label: "成果ログの週", start: "2026-11-23", end: "2026-11-29" },
        { label: "前週窓", start: "2026-08-10", end: "2026-08-16" },
        { label: "直近28日窓", start: "2026-11-05", end: "2026-12-02" },
      ],
    });
    const text = lines.join("\n");
    expect(text).toContain("## 0-2. EC モールの大型セール");
    expect(text).toContain("- 台帳の範囲: 2026-08-01〜2026-11-30");
    expect(text).toContain(
      "| 成果ログの週 | 2026-11-23〜2026-11-29 | 暫定 | 楽天ブラックフライデー（楽天・大型・2026-11-19〜2026-11-25）が 2026-11-23〜2026-11-25 の 3 日重なる<br>",
    );
    expect(text).toContain("| 前週窓 | 2026-08-10〜2026-08-16 | 影響なし | なし |");
    expect(text).toContain("| 直近28日窓 | 2026-11-05〜2026-12-02 | 暫定（台帳未確認の日あり） |");
    expect(text).toContain("ルール7");
  });

  it("available:false なら警告の行を出し、表を出さない", () => {
    const lines = formatSalesSection({
      available: false,
      error: "data/ecommerce-sales.json がありません",
      windows: [{ label: "成果ログの週", start: "2026-11-23", end: "2026-11-29" }],
    });
    const text = lines.join("\n");
    expect(text).toContain("⚠️ 台帳を読めなかった: data/ecommerce-sales.json がありません");
    expect(text).not.toContain("| 窓 |");
  });
});

describe("readSalesLedger", () => {
  it("ファイルが無ければ投げずに available:false を返す", () => {
    expect(readSalesLedger(path.resolve("tests/fixtures/__no_such_ledger__.json"))).toEqual({
      available: false,
      error: "data/ecommerce-sales.json がありません",
    });
  });

  it("JSON として読めなければ投げずに available:false を返す", () => {
    const result = readSalesLedger(path.resolve("README.md"));
    expect(result.available).toBe(false);
    if (!result.available) expect(result.error).toMatch(/^JSON を解釈できません: /);
  });
});

describe("実データ data/ecommerce-sales.json", () => {
  it("validateSalesLedger が投げない", () => {
    const raw = JSON.parse(readFileSync(path.resolve("data/ecommerce-sales.json"), "utf8"));
    expect(() => validateSalesLedger(raw)).not.toThrow();
  });

  it("既定のパスで読める", () => {
    expect(readSalesLedger().available).toBe(true);
  });
});
