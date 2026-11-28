import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync, statSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import {
  pickPointFields,
  formatObservedAtJst,
  observationMonth,
  buildObservation,
  isDegradedRun,
  diffAgainstState,
  buildRunSummary,
  readState,
  writeObservationRun,
  type PriceObservation,
  type ObservationState,
} from "../scripts/lib/price-observations";

const AT1 = "2026-12-04T20:37+09:00";
const AT2 = "2026-12-05T08:37+09:00";

function obs(overrides: Partial<PriceObservation> = {}): PriceObservation {
  return {
    observedAt: AT1,
    productKey: "rk:shop/item1",
    itemCode: "shop/item1",
    articleIds: ["a-comparison"],
    status: "ok",
    price: 1000,
    priceMin: null,
    priceMax: null,
    pointRate: 1,
    pointRateStartTime: null,
    pointRateEndTime: null,
    viaFallback: false,
    ...overrides,
  };
}

function stateOf(records: PriceObservation[]): ObservationState {
  return diffAgainstState({ items: {} }, records, { partial: false }).nextState;
}

describe("pickPointFields", () => {
  it("正しい値はそのまま返す", () => {
    expect(pickPointFields({ pointRate: 2, pointRateStartTime: "2026-12-04 20:00", pointRateEndTime: "2026-12-11 01:59" }))
      .toEqual({ pointRate: 2, pointRateStartTime: "2026-12-04 20:00", pointRateEndTime: "2026-12-11 01:59" });
  });
  it.each([0, -1, 1.5, "2", Number.NaN, undefined, null])("pointRate=%s は null", (v) => {
    expect(pickPointFields({ pointRate: v }).pointRate).toBeNull();
  });
  it.each(["", undefined, null, 20261204])("時刻=%s は null", (v) => {
    const r = pickPointFields({ pointRate: 1, pointRateStartTime: v, pointRateEndTime: v });
    expect(r.pointRateStartTime).toBeNull();
    expect(r.pointRateEndTime).toBeNull();
  });
  it("オブジェクトでなければ全部 null", () => {
    expect(pickPointFields(null)).toEqual({ pointRate: null, pointRateStartTime: null, pointRateEndTime: null });
  });
});

describe("formatObservedAtJst / observationMonth", () => {
  it("JST の分までにする", () => {
    expect(formatObservedAtJst(new Date("2026-12-04T11:37:45Z"))).toBe("2026-12-04T20:37+09:00");
  });
  it("JST で日付と月が変わる", () => {
    expect(formatObservedAtJst(new Date("2026-11-30T23:37:00Z"))).toBe("2026-12-01T08:37+09:00");
  });
  it("月を取り出す", () => {
    expect(observationMonth("2026-12-04T20:37+09:00")).toBe("2026-12");
    expect(observationMonth("2026-12-01T08:37+09:00")).toBe("2026-12");
    expect(observationMonth(formatObservedAtJst(new Date("2026-11-30T14:00:00Z")))).toBe("2026-11");
  });
  it("形式が違えば例外", () => {
    expect(() => observationMonth("2026-12-04")).toThrow();
  });
});

describe("buildObservation", () => {
  const base = { observedAt: AT1, productKey: "rk:s/i", itemCode: "s/i", articleIds: ["b", "a", "b"] };
  const apiItem = {
    price: 980, priceMin: null, priceMax: null, viaFallback: false,
    point: { pointRate: 10, pointRateStartTime: "2026-12-04 20:00", pointRateEndTime: "2026-12-11 01:59" },
  };

  it("取得できなければ unavailable・値は null（0 ではない）", () => {
    const r = buildObservation({ ...base, apiItem: null, nameMatches: true });
    expect(r.status).toBe("unavailable");
    expect([r.price, r.priceMin, r.priceMax, r.pointRate, r.pointRateStartTime, r.pointRateEndTime]).toEqual([null, null, null, null, null, null]);
  });
  it("商品名が合わなければ name-mismatch・値は残す", () => {
    const r = buildObservation({ ...base, apiItem, nameMatches: false });
    expect(r.status).toBe("name-mismatch");
    expect(r.price).toBe(980);
  });
  it("正常なら ok・articleIds は昇順・重複なし", () => {
    const r = buildObservation({ ...base, apiItem, nameMatches: true });
    expect(r.status).toBe("ok");
    expect(r.pointRate).toBe(10);
    expect(r.articleIds).toEqual(["a", "b"]);
  });
  it("価格が0なら null", () => {
    expect(buildObservation({ ...base, apiItem: { ...apiItem, price: 0 }, nameMatches: true }).price).toBeNull();
  });
});

describe("isDegradedRun", () => {
  const many = (n: number, unavailable: number) =>
    Array.from({ length: n }, (_, i) => obs({ productKey: `rk:s/${i}`, status: i < unavailable ? "unavailable" : "ok" }));
  it("0件は false", () => expect(isDegradedRun([])).toBe(false));
  it("半分ちょうどは false", () => expect(isDegradedRun(many(10, 5))).toBe(false));
  it("半分を超えると true", () => expect(isDegradedRun(many(10, 6))).toBe(true));
});

describe("diffAgainstState", () => {
  it("初回は全件が変化", () => {
    const records = [obs(), obs({ productKey: "rk:shop/item2" })];
    const { changes, nextState } = diffAgainstState({ items: {} }, records, { partial: false });
    expect(changes).toHaveLength(2);
    expect(Object.keys(nextState.items)).toEqual(["rk:shop/item1", "rk:shop/item2"]);
  });

  it.each([
    ["価格", { price: 900 }],
    ["ポイント倍率", { pointRate: 5 }],
    ["状態", { status: "name-mismatch" as const }],
  ])("%sだけが変わると1行", (_label, override) => {
    const state = stateOf([obs()]);
    const { changes } = diffAgainstState(state, [obs({ observedAt: AT2, ...override })], { partial: false });
    expect(changes).toHaveLength(1);
  });

  it("7項目が同じで articleIds だけ違えば0行・state もそのまま", () => {
    const state = stateOf([obs()]);
    const { changes, nextState } = diffAgainstState(state, [obs({ observedAt: AT2, articleIds: ["x"], viaFallback: true })], { partial: false });
    expect(changes).toHaveLength(0);
    expect(nextState).toEqual(state);
  });

  it("partial: false で消えた商品は untracked が1行。次の回も観測しなければ0行", () => {
    const state = stateOf([obs(), obs({ productKey: "rk:shop/item2" })]);
    const first = diffAgainstState(state, [obs({ observedAt: AT2 })], { partial: false });
    expect(first.changes).toHaveLength(1);
    expect(first.changes[0]).toMatchObject({ productKey: "rk:shop/item2", status: "untracked", price: null, observedAt: AT2 });
    const second = diffAgainstState(first.nextState, [obs({ observedAt: "2026-12-05T20:37+09:00" })], { partial: false });
    expect(second.changes).toHaveLength(0);
  });

  it("partial: true で観測していない商品は0行・state はそのまま", () => {
    const state = stateOf([obs(), obs({ productKey: "rk:shop/item2" })]);
    const { changes, nextState } = diffAgainstState(state, [obs({ observedAt: AT2 })], { partial: true });
    expect(changes).toHaveLength(0);
    expect(nextState.items["rk:shop/item2"]).toEqual(state.items["rk:shop/item2"]);
  });

  it("degraded の回（10件中6件が unavailable）は unavailable への変化を入れない", () => {
    const keys = Array.from({ length: 10 }, (_, i) => `rk:s/${i}`);
    const state = stateOf(keys.map(k => obs({ productKey: k })));
    const records = keys.map((k, i) => i < 6
      ? obs({ productKey: k, observedAt: AT2, status: "unavailable", price: null, pointRate: null })
      : obs({ productKey: k, observedAt: AT2, price: i === 9 ? 700 : 1000 }));
    const { changes, nextState, degraded } = diffAgainstState(state, records, { partial: false });
    expect(degraded).toBe(true);
    expect(changes.map(c => c.productKey)).toEqual(["rk:s/9"]);
    expect(nextState.items["rk:s/0"]).toEqual(state.items["rk:s/0"]);
  });

  it("degraded でない回（10件中5件が unavailable）は unavailable への変化が5行", () => {
    const keys = Array.from({ length: 10 }, (_, i) => `rk:s/${i}`);
    const state = stateOf(keys.map(k => obs({ productKey: k })));
    const records = keys.map((k, i) => i < 5
      ? obs({ productKey: k, observedAt: AT2, status: "unavailable", price: null, pointRate: null })
      : obs({ productKey: k, observedAt: AT2 }));
    const { changes, degraded } = diffAgainstState(state, records, { partial: false });
    expect(degraded).toBe(false);
    expect(changes).toHaveLength(5);
    expect(changes.every(c => c.status === "unavailable")).toBe(true);
  });
});

describe("buildRunSummary", () => {
  it("件数が records と changes に一致する", () => {
    const records = [obs(), obs({ productKey: "rk:s/2", status: "unavailable" }), obs({ productKey: "rk:s/3", status: "name-mismatch" })];
    const s = buildRunSummary(AT1, records, [records[0]], { noUrl: 2, partial: true, degraded: false });
    expect(s).toEqual({ observedAt: AT1, partial: true, products: 3, ok: 1, nameMismatch: 1, unavailable: 1, noUrl: 2, changed: 1, degraded: false });
  });
});

describe("readState / writeObservationRun", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "price-obs-")); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  function runOnce(state: ObservationState, records: PriceObservation[], observedAt: string) {
    const { changes, nextState, degraded } = diffAgainstState(state, records, { partial: false });
    const summary = buildRunSummary(observedAt, records, changes, { noUrl: 0, partial: false, degraded });
    return writeObservationRun(dir, { summary, changes, nextState });
  }

  it("state.json が無ければ空の状態", () => {
    expect(readState(dir)).toEqual({ items: {} });
  });

  it("書いた後に runs・observations・state.json がそろう", () => {
    const records = [obs(), obs({ productKey: "rk:shop/item2" })];
    const result = runOnce(readState(dir), records, AT1);
    expect(result).toEqual({ written: true, changed: 2 });
    expect(readFileSync(join(dir, "runs/2026-12.jsonl"), "utf8").trim().split("\n")).toHaveLength(1);
    expect(readFileSync(join(dir, "observations/2026-12.jsonl"), "utf8").trim().split("\n")).toHaveLength(2);
    expect(readState(dir)).toEqual(stateOf(records));
  });

  it("変化が0件の回は runs に1行足し、state.json は変えない", () => {
    runOnce(readState(dir), [obs()], AT1);
    const before = readFileSync(join(dir, "state.json"), "utf8");
    const mtime = statSync(join(dir, "state.json")).mtimeMs;
    const result = runOnce(readState(dir), [obs({ observedAt: AT2 })], AT2);
    expect(result).toEqual({ written: true, changed: 0 });
    expect(readFileSync(join(dir, "runs/2026-12.jsonl"), "utf8").trim().split("\n")).toHaveLength(2);
    expect(readFileSync(join(dir, "state.json"), "utf8")).toBe(before);
    expect(statSync(join(dir, "state.json")).mtimeMs).toBe(mtime);
  });

  it("同じ observedAt で2回呼ぶと2回目は何も書かない", () => {
    runOnce(readState(dir), [obs()], AT1);
    const runs = readFileSync(join(dir, "runs/2026-12.jsonl"), "utf8");
    const result = runOnce({ items: {} }, [obs()], AT1);
    expect(result).toEqual({ written: false, changed: 0 });
    expect(readFileSync(join(dir, "runs/2026-12.jsonl"), "utf8")).toBe(runs);
    expect(readFileSync(join(dir, "observations/2026-12.jsonl"), "utf8").trim().split("\n")).toHaveLength(1);
  });

  it("state.json が壊れていれば例外（空として扱わない）", () => {
    writeFileSync(join(dir, "state.json"), "{壊れた", "utf8");
    expect(() => readState(dir)).toThrow();
    writeFileSync(join(dir, "state.json"), "[]", "utf8");
    expect(() => readState(dir)).toThrow();
  });

  it("一時ファイルが残らない", () => {
    runOnce(readState(dir), [obs()], AT1);
    expect(existsSync(join(dir, "state.json.tmp"))).toBe(false);
  });
});
