// TODO §3 カレンダーの期日の行の振り分け（計画書 docs/IMPLEMENTATION_PLAN_AUTOMATION_STAGE1_READONLY_2026-12-20.md §6）
import { describe, it, expect } from "vitest";
import {
  extractCalendarSection,
  parseCalendarRows,
  resolveRowDate,
  classifyRow,
  rowKey,
  selectDue,
  findMissingJudgeSlugs,
  shouldNotify,
  type CalendarRow,
  type CalendarState,
  type DueSelection,
  type HoldLike,
} from "../scripts/lib/todo-calendar";

const EMPTY_STATE: CalendarState = { doneKeys: new Map(), seenKeys: new Set() };

/** カレンダーの表だけの小さな TODO を組み立てる */
function todo(rows: string[]): string {
  return [
    "# TODO",
    "",
    "## 3. カレンダー",
    "",
    "> 注記の引用",
    "",
    "| 日付 | やること | 備考 |",
    "|---|---|---|",
    ...rows,
    "",
    "## 4. 施策",
    "| 12-01 | 表の外の行 | x |",
  ].join("\n");
}

function row(dateCell: string, task: string, line = 1): CalendarRow {
  return { line, dateCell, task, note: "" };
}

const JUDGE_INSULATION = "`insulation-sheet-comparison` の2週判定（入れ替えスキル §2・「2週判定だけ」で回す）";
const REJUDGE_DRIP =
  "`drip-coffee` の7日の早期判定（12-12・暫定）と `instant-coffee` の7日の早期判定（12-17・暫定）を確定する（入れ替えスキル §2「暫定の取り直し」）";
const SEND_RECORD = "`drip-coffee-comparison` の送客の記録（入れ替えスキル §9・「送客の記録だけ」で回す）";
const SEND_AUDIT = "`kura-content-improve` §9-5 の送客点検（cotton-swab・全面改稿 デプロイ 11-25・`f2b5fd07`）";
const INDEX_RECHECK = "`kura-index-recover` の未登録の再確認（kitchen-bleach の +28日）";
const INDEX_RETAKE = "`kura-index-recover` の表示消失の取り直し（ih-single-pot）";

describe("extractCalendarSection", () => {
  it("1: 見出しから次の ## までだけを返す", () => {
    const sec = extractCalendarSection(todo(["| 12-21 | a | b |"]))!;
    expect(sec).toContain("| 12-21 | a | b |");
    expect(sec).not.toContain("## 4.");
    expect(sec).not.toContain("表の外の行");
  });

  it("2: 見出しが無い・空文字なら null", () => {
    expect(extractCalendarSection("# TODO\n\n## 4. 施策\n")).toBeNull();
    expect(extractCalendarSection("")).toBeNull();
  });
});

describe("parseCalendarRows", () => {
  it("3: データ行だけ・line は TODO 全体の1始まりの行番号", () => {
    const text = todo(["| 12-21 | a | b |", "| 12-22〜 | c | d |"]);
    const rows = parseCalendarRows(text);
    expect(rows).toHaveLength(2);
    const lines = text.split("\n");
    expect(lines[rows[0].line - 1]).toBe("| 12-21 | a | b |");
    expect(rows[1]).toMatchObject({ dateCell: "12-22〜", task: "c", note: "d" });
  });
});

describe("resolveRowDate", () => {
  const T = "2026-12-20";
  it("4: MM-DD〜", () => expect(resolveRowDate("12-22〜", T)).toEqual({ kind: "from", date: "2026-12-22" }));
  it("5: YYYY-MM-DD〜", () => expect(resolveRowDate("2027-01-17〜", T)).toEqual({ kind: "from", date: "2027-01-17" }));
  it("6: MM-DD", () => expect(resolveRowDate("12-21", T)).toEqual({ kind: "on", date: "2026-12-21" }));
  it("7: 年末に書かれた 01-05 は翌年", () => expect(resolveRowDate("01-05", T)).toEqual({ kind: "on", date: "2027-01-05" }));
  it("8: 年明けに残った 12-29 は前年", () =>
    expect(resolveRowDate("12-29", "2027-01-10")).toEqual({ kind: "on", date: "2026-12-29" }));
  it("9: 待ち・毎週・いつでも・✅", () => {
    expect(resolveRowDate("待ち: 12-08 の撤退判定で続けると決まったら", T).kind).toBe("wait");
    expect(resolveRowDate("毎週月（11-09〜2027-01-25）", T).kind).toBe("recurring");
    expect(resolveRowDate("いつでも（見直し 12-21）", T).kind).toBe("anytime");
    expect(resolveRowDate("✅ 12-08", T).kind).toBe("done");
  });
  it("10: 太字を外して読む", () => expect(resolveRowDate("**12-22〜**", T)).toEqual({ kind: "from", date: "2026-12-22" }));
  it("11: 存在しない日付・空文字・読めない語は unknown", () => {
    expect(resolveRowDate("02-30", T)).toEqual({ kind: "unknown", date: null });
    expect(resolveRowDate("", T)).toEqual({ kind: "unknown", date: null });
    expect(resolveRowDate("来週", T)).toEqual({ kind: "unknown", date: null });
  });
});

describe("classifyRow", () => {
  it("12: 2週判定の実文は judge", () => expect(classifyRow(JUDGE_INSULATION)).toBe("judge"));
  it("13: 暫定を確定する実文は rejudge", () => expect(classifyRow(REJUDGE_DRIP)).toBe("rejudge"));
  it("14: 送客の記録・送客点検・未登録の再確認・表示消失の取り直し", () => {
    expect(classifyRow(SEND_RECORD)).toBe("send-record");
    expect(classifyRow(SEND_AUDIT)).toBe("send-audit");
    expect(classifyRow(INDEX_RECHECK)).toBe("index-recheck");
    expect(classifyRow(INDEX_RETAKE)).toBe("index-recheck");
  });
  it("15: ユーザー判断の行は human", () =>
    expect(classifyRow("father-day-gift の noindex を解除するかの判断（**ユーザー判断**）")).toBe("human"));
  it("16: ユーザー確認は自動の型より先に当たる", () =>
    expect(classifyRow(`${SEND_RECORD}（ユーザー確認）`)).toBe("human"));
  it("17: 撤退判定は human", () =>
    expect(classifyRow("高単価ASP（ウォーターサーバー）の撤退判定: GSC で service 記事2本の主要クエリの順位")).toBe("human"));
  it("18: 決まった書き方でない判断の行は human", () =>
    expect(
      classifyRow("全面改訂 27 本を影響期間の外で取り直し、§9-1 順4 の閾値（クリック ≥ 2）と送客点検の閾値（クリック ≥ 10）を見直す"),
    ).toBe("human"));
  it("19: 入れ替えスキル §2 の無い取り直し・スキル名の前に無い送客点検は human", () => {
    expect(
      classifyRow(
        "`copy-paper`・`sheet-mask`・`baby-formula` の2週判定（11-16・暫定）と `lip-balm` の7日の早期判定（11-21・暫定）・`baby-bottle-sterilizer` の7日の早期判定（11-30・暫定）を確定する",
      ),
    ).toBe("human");
    expect(classifyRow("hand-soap の送客点検をするか決める")).toBe("human");
  });
  it("30: 入れ替えスキル §9 が足す早期判定の実文は judge", () =>
    expect(
      classifyRow(
        "`febreze-vs-resesh-comparison` の7日の早期判定（入れ替えスキル §2・「早期判定だけ」で回す。離陸しなければ公開日＋16日〜に2週判定）",
      ),
    ).toBe("judge"));
});

describe("rowKey", () => {
  it("20: 空白の数だけ違う行は同じ・1文字違う行は違う", () => {
    expect(rowKey({ dateCell: "12-22〜", task: "a  の 判定" })).toBe(rowKey({ dateCell: " 12-22〜", task: "a の判定" }));
    expect(rowKey({ dateCell: "12-22〜", task: "a の判定" })).not.toBe(rowKey({ dateCell: "12-22〜", task: "b の判定" }));
    expect(rowKey({ dateCell: "12-22〜", task: "a" })).toMatch(/^[0-9a-f]{12}$/);
  });
});

describe("selectDue", () => {
  const T = "2026-12-22";

  it("21: 自動の行4件・limit 3 は日付の古い順に3件と残り1件", () => {
    const rows = [
      row("12-22", SEND_AUDIT, 10),
      row("12-20", INDEX_RECHECK, 11),
      row("12-21〜", JUDGE_INSULATION, 12),
      row("12-20", SEND_RECORD, 13),
    ];
    const sel = selectDue(rows, T, EMPTY_STATE, 3, []);
    expect(sel.auto.map(r => r.line)).toEqual([11, 13, 12]);
    expect(sel.deferred.map(r => r.line)).toEqual([10]);
  });

  it("22: doneKeys にある行は awaiting に doneAt つきで入り auto に入らない", () => {
    const r = row("12-22〜", JUDGE_INSULATION, 5);
    const state: CalendarState = { doneKeys: new Map([[rowKey(r), "2026-12-22"]]), seenKeys: new Set() };
    const sel = selectDue([r], "2026-12-23", state, 3, []);
    expect(sel.auto).toEqual([]);
    expect(sel.awaiting).toHaveLength(1);
    expect(sel.awaiting[0]).toMatchObject({ doneAt: "2026-12-22", type: "judge", line: 5 });
  });

  it("23: doneKeys にある key の行が TODO から消えたらどこにも入らない", () => {
    const state: CalendarState = { doneKeys: new Map([["abcdefabcdef", "2026-12-22"]]), seenKeys: new Set() };
    const sel = selectDue([], T, state, 3, []);
    expect(sel.awaiting).toEqual([]);
    expect(sel.auto).toEqual([]);
  });

  it("24: 未来の行・待ち・済みの行はどこにも入らない", () => {
    const rows = [
      row("12-29", JUDGE_INSULATION),
      row("待ち: 何かが済んだら", SEND_AUDIT),
      row("✅ 12-08", SEND_RECORD),
      row("12-20", `✅ ${INDEX_RECHECK}`),
    ];
    const sel = selectDue(rows, T, EMPTY_STATE, 3, []);
    expect(Object.values(sel).every(v => v.length === 0)).toBe(true);
  });

  it("25: 期日の human の行は seenKeys に無ければ humanNew・あれば humanCarried", () => {
    const r = row("12-21", "Bing の単語クエリ10本の実画面の順位を測る");
    expect(selectDue([r], T, EMPTY_STATE, 3, []).humanNew).toHaveLength(1);
    const seen: CalendarState = { doneKeys: new Map(), seenKeys: new Set([rowKey(r)]) };
    const sel = selectDue([r], T, seen, 3, []);
    expect(sel.humanNew).toEqual([]);
    expect(sel.humanCarried).toHaveLength(1);
  });

  it("26: 日付欄を読めない行は unreadable", () => {
    const sel = selectDue([row("来週", "何か")], T, EMPTY_STATE, 3, []);
    expect(sel.unreadable).toHaveLength(1);
  });

  it("27: 空の TODO（holds も空）は8つとも空", () => {
    const sel = selectDue(parseCalendarRows(""), T, EMPTY_STATE, 3, []);
    expect(Object.keys(sel)).toHaveLength(8);
    expect(Object.values(sel).every(v => v.length === 0)).toBe(true);
  });

  it("29: 実際の書き方の行は 12-21 には出ず 12-22 に judge で出る", () => {
    const text = todo([
      "| 12-22〜 | `insulation-sheet-comparison` の2週判定（入れ替えスキル §2・「2週判定だけ」で回す） | 窓 12-06〜12-19。GSC 確定日が 12-19 に届いてから |",
    ]);
    const rows = parseCalendarRows(text);
    const before = selectDue(rows, "2026-12-21", EMPTY_STATE, 3, []);
    expect(before.auto).toEqual([]);
    const on = selectDue(rows, "2026-12-22", EMPTY_STATE, 3, []);
    expect(on.auto).toHaveLength(1);
    expect(on.auto[0].type).toBe("judge");
    expect(on.auto[0].date).toBe("2026-12-22");
  });
});

function emptySelection(over: Partial<DueSelection> = {}): DueSelection {
  return {
    auto: [], deferred: [], awaiting: [], humanNew: [], humanCarried: [], unreadable: [],
    missingJudgeNew: [], missingJudgeCarried: [], ...over,
  };
}

describe("shouldNotify", () => {
  it("28: auto か humanNew があれば true・humanCarried と awaiting だけ・全部空は false", () => {
    const due = { ...row("12-21", "x"), key: "k", type: "judge" as const, date: "2026-12-21" };
    expect(shouldNotify(emptySelection({ auto: [due] }))).toBe(true);
    expect(shouldNotify(emptySelection({ humanNew: [{ ...due, type: "human" }] }))).toBe(true);
    expect(
      shouldNotify(emptySelection({ humanCarried: [{ ...due, type: "human" }], awaiting: [{ ...due, doneAt: "2026-12-20" }] })),
    ).toBe(false);
    expect(shouldNotify(emptySelection())).toBe(false);
  });
});

describe("findMissingJudgeSlugs", () => {
  const T = "2026-12-20";
  const active = (slug: string, extra: Partial<HoldLike> = {}): HoldLike => ({
    slug, targetType: "new-article", releaseDate: "2026-12-30", ...extra,
  });

  it("31: 判定の行が無い・済みの行しか無い slug だけを返す", () => {
    const holds: HoldLike[] = [
      active("a-comparison"),
      active("b-comparison"),
      active("c-comparison"),
      active("d-comparison"),
      active("e-comparison", { releaseDate: "2026-12-20" }),
      active("f-comparison", { targetType: "title" }),
    ];
    const rows = [
      row("12-22〜", "`a-comparison` の2週判定（入れ替えスキル §2・「2週判定だけ」で回す）"),
      row("2027-01-17〜", "`c` の7日の早期判定（12-12・暫定）を確定する（入れ替えスキル §2「暫定の取り直し」）"),
      row("✅ 12-15", "`d-comparison` の7日の早期判定（入れ替えスキル §2・「早期判定だけ」で回す）"),
    ];
    expect(findMissingJudgeSlugs(holds, rows, T)).toEqual(["b-comparison", "d-comparison"]);
  });

  it("32: holds が空・slug が空文字の行は無視する", () => {
    expect(findMissingJudgeSlugs([], [], T)).toEqual([]);
    expect(findMissingJudgeSlugs([active("")], [], T)).toEqual([]);
  });
});

describe("selectDue と shouldNotify（判定の行の欠け）", () => {
  it("33: seenKeys に missing:<slug> が無ければ New で通知・あれば Carried で通知しない", () => {
    const holds: HoldLike[] = [{ slug: "b-comparison", targetType: "new-article", releaseDate: "2026-12-30" }];
    const first = selectDue([], "2026-12-21", EMPTY_STATE, 3, holds);
    expect(first.missingJudgeNew).toEqual(["b-comparison"]);
    expect(shouldNotify(first)).toBe(true);
    const seen: CalendarState = { doneKeys: new Map(), seenKeys: new Set(["missing:b-comparison"]) };
    const later = selectDue([], "2026-12-22", seen, 3, holds);
    expect(later.missingJudgeNew).toEqual([]);
    expect(later.missingJudgeCarried).toEqual(["b-comparison"]);
    expect(shouldNotify(later)).toBe(false);
  });
});
