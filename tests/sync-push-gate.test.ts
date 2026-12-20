// sync-push-gate の判定（計画書 docs/IMPLEMENTATION_PLAN_MONDAY_ROUTINE_AUTOMATION_2026-12-20.md §6）
import { describe, it, expect } from "vitest";
import {
  evaluateSyncPush,
  isSyncSubject,
  slugOfPath,
  bannedDayNotes,
  buildExcludeFilter,
  type ChangedFile,
  type GateInput,
} from "../scripts/lib/sync-push-gate";
import type { HoldsLookup } from "../scripts/lib/measurement-holds";

const TODAY = "2026-12-21";
const TODO = "# TODO\n\n| 状態 | 項目 |\n|---|---|\n| | 何かの作業 |\n";

function holds(frozen: string[] = [], available = true): HoldsLookup {
  return {
    frozenSlugs: new Set(frozen),
    releaseDateBySlug: new Map(),
    controlSlugs: new Set(),
    available,
  };
}

function article(opts: { title?: string; description?: string; price?: number; updatedAt?: string; body?: string } = {}): string {
  const title = opts.title ?? "洗剤おすすめ9選";
  const description = opts.description ?? "人気の洗剤9選を比較";
  const price = opts.price ?? 1000;
  const updatedAt = opts.updatedAt ?? "2026-12-20";
  const body = opts.body ?? "\n\n本文です。\n";
  return `---\ntitle: "${title}"\ndescription: "${description}"\nupdatedAt: "${updatedAt}"\nproducts:\n  - name: "商品A"\n    price: ${price}\n---${body}`;
}

const SYNC = { sha: "aaaaaaaa1111", subject: "商品データ更新 2026-12-21" };

function articleFile(path: string, before: string | null, after: string | null): ChangedFile {
  return { path, before, after, deletedLines: 0 };
}

function historyFile(path: string, deletedLines = 0, after: string | null = '{"a":1}\n{"a":2}\n'): ChangedFile {
  return { path, before: '{"a":1}\n', after, deletedLines };
}

function input(over: Partial<GateInput> = {}): GateInput {
  return {
    commits: [SYNC],
    files: [
      articleFile("src/content/articles/x-comparison.md", article(), article({ price: 900, updatedAt: "2026-12-21" })),
      historyFile("data/price-history/x-comparison.jsonl"),
    ],
    holds: holds(),
    todoText: TODO,
    today: TODAY,
    ...over,
  };
}

function codes(reasons: string[]): string[] {
  return [...new Set(reasons.map(r => r.slice(0, 2)))].sort();
}

describe("evaluateSyncPush", () => {
  it("1: products と updatedAt だけの変化＋価格履歴の追記は ok", () => {
    const r = evaluateSyncPush(input());
    expect(r).toEqual({ ok: true, reasons: [] });
  });

  it("2: 同期コミット2件は ok", () => {
    const r = evaluateSyncPush(input({ commits: [SYNC, { sha: "bbbbbbbb", subject: "商品データ更新 2026-12-20" }] }));
    expect(r.ok).toBe(true);
  });

  it("3: 台帳のコミットが混ざると G1", () => {
    const r = evaluateSyncPush(input({ commits: [SYNC, { sha: "cccccccc", subject: "セール台帳を更新" }] }));
    expect(r.ok).toBe(false);
    expect(codes(r.reasons)).toEqual(["G1"]);
  });

  it("4: （AI 照合の適用）付きの件名は G1", () => {
    const r = evaluateSyncPush(input({ commits: [{ sha: "dddddddd", subject: "商品データ更新 2026-11-22（AI 照合の適用）" }] }));
    expect(codes(r.reasons)).toEqual(["G1"]);
  });

  it("5: コミット0件は G1", () => {
    const r = evaluateSyncPush(input({ commits: [] }));
    expect(codes(r.reasons)).toEqual(["G1"]);
  });

  it("6: 凍結台帳・content-dates の変更は G2", () => {
    const r = evaluateSyncPush(input({
      files: [
        { path: "data/measurement-holds.json", before: "[]", after: "[{}]", deletedLines: 1 },
        { path: "data/content-dates.json", before: "{}", after: '{"a":1}', deletedLines: 1 },
      ],
    }));
    expect(codes(r.reasons)).toEqual(["G2"]);
    expect(r.reasons).toHaveLength(2);
  });

  it("7: 本文が1文字変わると G3", () => {
    const r = evaluateSyncPush(input({
      files: [articleFile("src/content/articles/x-comparison.md", article(), article({ body: "\n\n本文でず。\n" }))],
    }));
    expect(codes(r.reasons)).toEqual(["G3"]);
  });

  it("8: title・description の「N選」の N だけの変化は ok", () => {
    const r = evaluateSyncPush(input({
      files: [articleFile(
        "src/content/articles/x-comparison.md",
        article(),
        article({ title: "洗剤おすすめ8選", description: "人気の洗剤8選を比較", price: 900 }),
      )],
    }));
    expect(r).toEqual({ ok: true, reasons: [] });
  });

  it("9: title の「選」以外の文字が変わると G3", () => {
    const r = evaluateSyncPush(input({
      files: [articleFile("src/content/articles/x-comparison.md", article(), article({ title: "洗剤のおすすめ8選" }))],
    }));
    expect(codes(r.reasons)).toEqual(["G3"]);
  });

  it("10: title に数字＋「選」が2か所あると G3", () => {
    const r = evaluateSyncPush(input({
      files: [articleFile(
        "src/content/articles/x-comparison.md",
        article({ title: "洗剤9選と柔軟剤3選" }),
        article({ title: "洗剤8選と柔軟剤3選" }),
      )],
    }));
    expect(codes(r.reasons)).toEqual(["G3"]);
  });

  it("11: 新規の記事は G3", () => {
    const r = evaluateSyncPush(input({ files: [articleFile("src/content/articles/new-comparison.md", null, article())] }));
    expect(codes(r.reasons)).toEqual(["G3"]);
  });

  it("12: YAML が壊れていると G3", () => {
    const broken = "---\ntitle: [壊れた\n---\n本文\n";
    const r = evaluateSyncPush(input({ files: [articleFile("src/content/articles/x-comparison.md", article(), broken)] }));
    expect(codes(r.reasons)).toEqual(["G3"]);
  });

  it("13: 凍結中の記事の .md は G4", () => {
    const r = evaluateSyncPush(input({ holds: holds(["x-comparison"]), files: [input().files[0]] }));
    expect(codes(r.reasons)).toEqual(["G4"]);
  });

  it("14: 凍結中の記事の価格履歴だけでも G4", () => {
    const r = evaluateSyncPush(input({
      holds: holds(["x-comparison"]),
      files: [historyFile("data/price-history/x-comparison.jsonl")],
    }));
    expect(codes(r.reasons)).toEqual(["G4"]);
  });

  it("15: reviews/ 配下の記事と価格履歴は ok", () => {
    const r = evaluateSyncPush(input({
      files: [
        articleFile("src/content/articles/reviews/y-review.md", article(), article({ price: 800 })),
        historyFile("data/price-history/reviews/y-review.jsonl"),
      ],
    }));
    expect(r).toEqual({ ok: true, reasons: [] });
  });

  it("16: 削除履歴の追記だけは ok", () => {
    const r = evaluateSyncPush(input({ files: [historyFile("data/deleted-products-history.jsonl")] }));
    expect(r).toEqual({ ok: true, reasons: [] });
  });

  it("17: 価格履歴・削除履歴の削除行が1行あると G6", () => {
    const r = evaluateSyncPush(input({
      files: [
        historyFile("data/price-history/x-comparison.jsonl", 1),
        historyFile("data/deleted-products-history.jsonl", 1),
      ],
    }));
    expect(codes(r.reasons)).toEqual(["G6"]);
    expect(r.reasons).toHaveLength(2);
  });

  it("18: 今日が禁止日なら G5", () => {
    const todo = `${TODO}| | デプロイ禁止日 12-21（理由） | 備考 |\n`;
    const r = evaluateSyncPush(input({ todoText: todo }));
    expect(codes(r.reasons)).toEqual(["G5"]);
  });

  it("21: 台帳が読めない・TODO が空なら G0", () => {
    expect(codes(evaluateSyncPush(input({ holds: holds([], false) })).reasons)).toEqual(["G0"]);
    expect(codes(evaluateSyncPush(input({ todoText: "" })).reasons)).toEqual(["G0"]);
  });

  it("22: 複数の条件に当たると理由が全部返る", () => {
    const r = evaluateSyncPush(input({
      commits: [{ sha: "eeeeeeee", subject: "記事を直す" }],
      holds: holds(["x-comparison"]),
      todoText: `${TODO}| | 禁止日 12-21 |\n`,
      files: [
        articleFile("src/content/articles/x-comparison.md", article(), article({ body: "\n\n別の本文\n" })),
        { path: "src/pages/index.astro", before: "a", after: "b", deletedLines: 1 },
        historyFile("data/price-history/z-comparison.jsonl", 2),
      ],
    }));
    expect(r.ok).toBe(false);
    expect(codes(r.reasons)).toEqual(["G1", "G2", "G3", "G4", "G5", "G6"]);
  });
});

describe("bannedDayNotes", () => {
  it("19: 同じ行の別のセルにある今日の MM-DD は禁止日にしない", () => {
    expect(bannedDayNotes("| | 禁止日 12-25 | 12-21 に確認 |\n", TODAY)).toEqual([]);
  });

  it("20: 先頭セルに ✅ がある行は禁止日にしない", () => {
    expect(bannedDayNotes("| ✅ | 禁止日 12-21 |\n", TODAY)).toEqual([]);
  });

  it("禁止日の区間の先頭80字を返す", () => {
    expect(bannedDayNotes("| | 禁止日 12-21・12-22 | x |\n", TODAY)).toEqual(["禁止日 12-21・12-22"]);
  });
});

describe("isSyncSubject", () => {
  it("23: 境界", () => {
    expect(isSyncSubject("商品データ更新 2026-12-21")).toBe(true);
    expect(isSyncSubject("商品データ更新 2026-12-1")).toBe(false);
    expect(isSyncSubject("商品データ更新 26-12-21")).toBe(false);
    expect(isSyncSubject(" 商品データ更新 2026-12-21")).toBe(false);
    expect(isSyncSubject("商品データ更新 2026-12-21 ")).toBe(false);
    expect(isSyncSubject("商品データ更新  2026-12-21")).toBe(false);
  });
});

describe("buildExcludeFilter", () => {
  // update-products の parseSlashRegExp() と同じく /…/ の中身を取り出す
  function toRegExp(filter: string): RegExp {
    const m = filter.match(/^\/(.+)\/([dgimsuvy]*)$/);
    if (!m) throw new Error(`not slash regexp: ${filter}`);
    return new RegExp(m[1], m[2]);
  }

  it("24: 外した slug は basename でも stem でも一致しない", () => {
    const filter = buildExcludeFilter(["b.c-comparison", "a-comparison"]);
    expect(filter).not.toBeNull();
    expect(filter!).toMatch(/^\/\^.*\/$/);
    const re = toRegExp(filter!);
    expect(re.test("a-comparison.md")).toBe(false);
    expect(re.test("a-comparison")).toBe(false);
    expect(re.test("b.c-comparison")).toBe(false);
    expect(re.test("b.c-comparison.md")).toBe(false);
    expect(re.test("bxc-comparison.md")).toBe(true);
    expect(re.test("d-comparison.md")).toBe(true);
  });

  it("出力にバックスラッシュを含めない（pnpm 経由で二重になるため）", () => {
    const filter = buildExcludeFilter(["b.c-comparison", "a-comparison"])!;
    expect(filter).not.toContain("\\");
    // バックスラッシュが二重になる経路を通っても同じ結果になる
    expect(filter.replace(/\\/g, "\\\\")).toBe(filter);
  });

  it("並びは辞書順にそろう", () => {
    expect(buildExcludeFilter(["b", "a"])).toBe(buildExcludeFilter(["a", "b"]));
  });

  it("25: 0本なら null", () => {
    expect(buildExcludeFilter([])).toBeNull();
  });
});

describe("slugOfPath", () => {
  it("26: 価格履歴の reviews/ と、対象外のパス", () => {
    expect(slugOfPath("data/price-history/reviews/x-review.jsonl")).toBe("x-review");
    expect(slugOfPath("src/content/articles/x-comparison.md")).toBe("x-comparison");
    expect(slugOfPath("scripts/a.mjs")).toBeNull();
  });
});
