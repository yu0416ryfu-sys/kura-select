// 定期実行のダッシュボード（計画書 docs/IMPLEMENTATION_PLAN_ROUTINES_DASHBOARD_2026-12-21.md §6）
import { describe, it, expect } from "vitest";
import {
  parseSnapshot,
  selectTargetTasks,
  parseGitLog,
  parseGitStatus,
  parseTodoDue,
  filterSummaries,
  parsePreviousProposalRef,
  pickLatestSummaries,
  isTruncated,
  parseSummaryFileName,
  extractSummarySections,
  formatJst,
  escapeHtml,
  renderMarkdownSafe,
  buildRunGrid,
  collectAlerts,
  renderDashboardHtml,
  SELF_TASK_ID,
  type TaskRunsSnapshot,
  type SnapshotTask,
  type SnapshotRuns,
  type AlertInput,
  type GitInfo,
  type TodoDueInfo,
  type SummaryFile,
} from "../scripts/lib/routines-dashboard.ts";

const TODAY = "2026-12-21";
const NOW = "2026-12-21T03:00:00.000Z"; // JST 12:00
const FETCHED = "2026-12-21T02:50:00.000Z"; // JST 11:50

function snap(tasks: SnapshotTask[], runs: Record<string, SnapshotRuns>, extra: Partial<TaskRunsSnapshot> = {}): TaskRunsSnapshot {
  return { fetchedAt: FETCHED, limit: 20, tasks, runs, ...extra };
}
const okGit: GitInfo = { ok: true, ahead: [], dirtyCount: 0 };
const noTodo: TodoDueInfo = { ok: false, skipped: true, error: "--no-todo" };
function alertsFor(partial: Partial<AlertInput>) {
  return collectAlerts({ snapshot: snap([], {}), snapshotError: null, now: NOW, today: TODAY, git: okGit, todo: noTodo, ...partial });
}
const run = (status: string, started_at: string, extra: Record<string, string> = {}) => ({ session_id: "s", status, started_at, ...extra });
const task = (taskId: string, extra: Partial<SnapshotTask> = {}): SnapshotTask => ({ taskId, enabled: true, ...extra });

describe("parseSnapshot", () => {
  const valid = {
    fetchedAt: "2026-12-21T11:50:00+09:00",
    limit: 20,
    tasks: [{ taskId: "kura-a", enabled: true, title: "", nextRunAt: null, schedule: "毎日" }],
    runs: { "kura-a": { ok: true, runs: [run("succeeded", "2026-12-20T00:00:00Z")], totalRuns: 1 } },
  };
  it("正しい形を読む・空文字と null は undefined にそろえる", () => {
    const { snapshot, error } = parseSnapshot(valid);
    expect(error).toBeNull();
    expect(snapshot!.tasks[0].title).toBeUndefined();
    expect(snapshot!.tasks[0].nextRunAt).toBeUndefined();
    expect(snapshot!.tasks[0].schedule).toBe("毎日");
    expect(snapshot!.runs["kura-a"]).toMatchObject({ ok: true, totalRuns: 1 });
  });
  it.each([
    ["fetchedAt 欠け", { ...valid, fetchedAt: undefined }],
    ["limit が0", { ...valid, limit: 0 }],
    ["limit が文字列", { ...valid, limit: "20" }],
    ["tasks が配列でない", { ...valid, tasks: {} }],
    ["enabled が文字列", { ...valid, tasks: [{ taskId: "kura-a", enabled: "true" }] }],
    ["taskId が空文字", { ...valid, tasks: [{ taskId: "", enabled: true }] }],
  ])("%s → null と理由", (_, json) => {
    const { snapshot, error } = parseSnapshot(json);
    expect(snapshot).toBeNull();
    expect(error).toBeTruthy();
  });
  it("runs の値に ok が無い・totalRuns が負 → ok:false", () => {
    const { snapshot } = parseSnapshot({ ...valid, runs: { a: { runs: [] }, b: { ok: true, runs: [], totalRuns: -1 } } });
    expect(snapshot!.runs.a).toEqual({ ok: false, error: "形式が違う" });
    expect(snapshot!.runs.b.ok).toBe(false);
  });
});

describe("formatJst", () => {
  it("UTC → JST の MM-DD HH:mm", () => expect(formatJst("2026-12-20T23:10:18.041Z")).toBe("12-21 08:10"));
  it("読めない文字列", () => expect(formatJst("abc")).toBe("日時不明（abc）"));
});

describe("selectTargetTasks", () => {
  const now = "2026-12-21T00:00:00Z";
  it("enabled と14日以内に走った無効なタスクだけ", () => {
    const ids = selectTargetTasks([
      task("a"),
      task("b", { enabled: false, lastRunAt: "2026-12-08T00:00:00Z" }),
      task("c", { enabled: false, lastRunAt: "2026-12-06T00:00:00Z" }),
      task("d", { enabled: false }),
    ], now).map(t => t.taskId);
    expect(ids).toEqual(["a", "b"]);
  });
});

describe("parseGitLog / parseGitStatus", () => {
  it("2行 → 2件・件名のタブを欠かさない", () => {
    const r = parseGitLog("abc1234\t2026-12-21T10:00:00+09:00\t件名\tタブ入り\ndef5678\t2026-12-20T10:00:00+09:00\t別\n");
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.ahead).toHaveLength(2);
      expect(r.ahead[0].subject).toBe("件名\tタブ入り");
    }
  });
  it("空文字 → ahead: []", () => expect(parseGitLog("")).toEqual({ ok: true, ahead: [] }));
  it("タブ不足・日時が読めない → ok:false", () => {
    expect(parseGitLog("abc\t件名\n").ok).toBe(false);
    expect(parseGitLog("abc\tnot-a-date\t件名\n").ok).toBe(false);
  });
  it("status は空行を数えない", () => expect(parseGitStatus(" M a.md\n?? b\n\n")).toBe(2));
});

describe("parseTodoDue", () => {
  const row = (task: string) => ({ line: 1, dateCell: "**12-21**", task, note: "", key: "k", type: "human", date: TODAY });
  const out = {
    today: TODAY, notify: true, auto: [row("自動の行")], deferred: [], awaiting: [], humanNew: [],
    humanCarried: [row("人間の行".repeat(20))], unreadable: [], missingJudgeNew: [], missingJudgeCarried: ["foo-comparison"], holdsError: null,
  };
  it("件数と heads", () => {
    const r = parseTodoDue(JSON.stringify(out), 0);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.counts.humanCarried).toBe(1);
      expect(r.heads.auto[0]).toBe("12-21 自動の行");
      expect(r.heads.humanCarried[0].length).toBeLessThanOrEqual(6 + 40);
      expect(r.heads.missingJudgeCarried).toEqual(["foo-comparison"]);
    }
  });
  it("終了コード2・null → ok:false skipped:false", () => {
    expect(parseTodoDue("", 2)).toMatchObject({ ok: false, skipped: false });
    expect(parseTodoDue("", null)).toMatchObject({ ok: false, skipped: false });
  });
  it("JSON でない・humanCarried 欠け・holdsError が数値 → ok:false", () => {
    expect(parseTodoDue("xx", 0).ok).toBe(false);
    const r = parseTodoDue(JSON.stringify({ ...out, humanCarried: undefined }), 0);
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.error).toContain("humanCarried");
    expect(parseTodoDue(JSON.stringify({ ...out, holdsError: 1 }), 0).ok).toBe(false);
  });
});

describe("parseSummaryFileName", () => {
  it.each([
    ["kura-calendar-daily-2026-12-20-trial.md", { task: "kura-calendar-daily", date: "2026-12-20", variant: "trial" }],
    ["kura-product-sync-daily-2026-12-20.md", { task: "kura-product-sync-daily", variant: "normal" }],
    ["kura-product-sync-daily-2026-12-20-skipped.md", { task: "kura-product-sync-daily", variant: "skipped" }],
    ["kura-article-dashboard-monthly-2027-01-01.md", { task: "kura-article-dashboard-monthly", date: "2027-01-01" }],
  ])("%s", (name, expected) => expect(parseSummaryFileName(name)).toMatchObject(expected));
  it.each(["kura-monday-collect-2026-12-20.json", "calendar-done.json", "kura-x-2026-02-30.md"])("%s → null", name =>
    expect(parseSummaryFileName(name)).toBeNull());
});

describe("filterSummaries", () => {
  it("境界・並び・.json を落とす", () => {
    const r = filterSummaries([
      "kura-a-2026-12-08.md", "kura-a-2026-12-07.md", "kura-c-2026-12-20-trial.md",
      "kura-c-2026-12-20-skipped.md", "kura-c-2026-12-20.md", "kura-c-2026-12-20.json",
    ], TODAY, 14);
    expect(r.map(f => f.fileName)).toEqual([
      "kura-c-2026-12-20.md", "kura-c-2026-12-20-skipped.md", "kura-c-2026-12-20-trial.md", "kura-a-2026-12-08.md",
    ]);
  });
});

describe("parsePreviousProposalRef", () => {
  it.each([
    ["前回の提案が有効: kura-improve-propose-2026-12-20-trial.md", "kura-improve-propose-2026-12-20-trial.md"],
    ["\n前回の提案が有効：`reports/auto/kura-improve-propose-2026-12-19.md`（再掲）", "kura-improve-propose-2026-12-19.md"],
  ])("%s", (md, expected) => expect(parsePreviousProposalRef(md)).toBe(expected));
  it("1行目が別の文・ファイル名が無い → null", () => {
    expect(parsePreviousProposalRef("# 見出し\n前回の提案が有効: kura-a-2026-12-20.md")).toBeNull();
    expect(parsePreviousProposalRef("前回の提案が有効: なし")).toBeNull();
  });
});

describe("pickLatestSummaries", () => {
  const f = (name: string) => parseSummaryFileName(name)!;
  const body = "# E\n\n## 今日の記事改善の提案\n\n| # | 記事 |\n|---|---|\n| 1 | a |\n";
  it("参照の1行 → 指すファイルの提案を出す（loaded）", () => {
    const r = pickLatestSummaries([
      { file: f("kura-improve-propose-2026-12-21.md"), markdown: "前回の提案が有効: kura-improve-propose-2026-12-20-trial.md" },
      { file: f("kura-improve-propose-2026-12-20-trial.md"), markdown: body },
    ]);
    expect(r[0]).toMatchObject({ referencedState: "loaded", referencedFile: "kura-improve-propose-2026-12-20-trial.md" });
    expect(r[0].file.fileName).toBe("kura-improve-propose-2026-12-21.md");
    expect(r[0].sections.proposals).toHaveLength(1);
  });
  it("指すファイルが無い → out-of-range・参照でない → none", () => {
    const r = pickLatestSummaries([
      { file: f("kura-improve-propose-2026-12-21.md"), markdown: "前回の提案が有効: kura-improve-propose-2026-11-01.md" },
      { file: f("kura-weekly-health-2026-12-20.md"), markdown: body },
    ]);
    expect(r.find(x => x.task === "kura-improve-propose")!.referencedState).toBe("out-of-range");
    expect(r.find(x => x.task === "kura-weekly-health")!.referencedState).toBe("none");
  });
  it("C の同じ日に normal と skipped → normal・skipped だけ → skipped", () => {
    expect(pickLatestSummaries([
      { file: f("kura-product-sync-daily-2026-12-20-skipped.md"), markdown: "" },
      { file: f("kura-product-sync-daily-2026-12-20.md"), markdown: "" },
    ])[0].file.variant).toBe("normal");
    expect(pickLatestSummaries([
      { file: f("kura-product-sync-daily-2026-12-21-skipped.md"), markdown: "" },
    ])[0].file.variant).toBe("skipped");
  });
});

describe("isTruncated", () => {
  const runs = (n: number, totalRuns?: number) => ({ ok: true as const, runs: Array.from({ length: n }, () => run("succeeded", NOW)), totalRuns });
  it("totalRuns と limit", () => {
    expect(isTruncated(runs(3, 3), 3)).toBe(false);
    expect(isTruncated(runs(20, 25), 20)).toBe(true);
    expect(isTruncated(runs(20), 20)).toBe(true);
    expect(isTruncated(runs(19), 20)).toBe(false);
  });
});

describe("extractSummarySections", () => {
  it("## と ### の節の範囲・提案・空・H1・実行時刻", () => {
    const md = [
      "# タイトル", "実行時刻: 2026-12-21 09:04 JST", "",
      "## 人間がすること", "- a", "### 小見出し", "- b", "## 次", "x",
      "### 人間がすること（D）", "- c", "### 別", "- d",
      "## 提案（書くだけ・実施していない）", "| a |", "|---|",
    ].join("\n");
    const s = extractSummarySections(md);
    expect(s.title).toBe("タイトル");
    expect(s.runTime).toBe("2026-12-21 09:04 JST");
    expect(s.human).toHaveLength(2);
    expect(s.human[0].body).toContain("- b");
    expect(s.human[0].body).not.toContain("x");
    expect(s.human[1].body).toBe("- c");
    expect(s.proposals[0].heading).toBe("提案（書くだけ・実施していない）");
  });
  it("該当節が無い → 空・H1 なし → null・全角コロン", () => {
    const s = extractSummarySections("本文だけ\n実行時刻：10:00");
    expect(s).toEqual({ title: null, runTime: "10:00", human: [], proposals: [] });
  });
});

describe("escapeHtml / renderMarkdownSafe", () => {
  it("危ない文字をエスケープ", () => {
    expect(escapeHtml(`<script>"&'`)).toBe("&lt;script&gt;&quot;&amp;&#39;");
    const html = renderMarkdownSafe("<script>alert(1)</script>\n<img src=x onerror=alert(1)>");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
  });
  it("表・箇条・太字・コード・見出し", () => {
    const html = renderMarkdownSafe("# 見出し\n\n| a | b |\n|---|---|\n| 1 | **2** |\n\n- x\n  - y\n1. z\n\n`code`");
    expect(html).toContain("<h3>見出し</h3>");
    expect(html).toContain("<table>");
    expect(html).toContain("<td><strong>2</strong></td>");
    expect(html).toMatch(/<ul><li>x<ul><li>y<\/li><\/ul><\/li><\/ul>/);
    expect(html).toContain("<ol><li>z");
    expect(html).toContain("<code>code</code>");
    expect(html).not.toMatch(/<h[12]/);
  });
  it("リンクは <a> にしない", () => {
    const html = renderMarkdownSafe("[a](javascript:alert(1))");
    expect(html).not.toContain("<a");
  });
});

describe("buildRunGrid", () => {
  const summaries: SummaryFile[] = [
    parseSummaryFileName("kura-c-2026-12-20.md")!,
    parseSummaryFileName("kura-c-2026-12-20-skipped.md")!,
  ];
  const cell = (grid: ReturnType<typeof buildRunGrid>, id: string, date: string) =>
    grid.rows.find(r => r.taskId === id)!.cells.find(c => c.date === date)!;

  it("同じ日の2回・UTC 15:00 以降は翌日・skipped・要約", () => {
    const s = snap([task("kura-c")], {
      "kura-c": {
        ok: true, totalRuns: 4,
        runs: [run("succeeded", "2026-12-20T01:44:36Z"), run("succeeded", "2026-12-20T01:41:48Z"), run("failed", "2026-12-18T15:30:00Z"), run("succeeded", "2026-12-15T00:00:00Z")],
        skipped: [{ due_at: "2026-12-17T00:00:00Z", reason: "not_recorded" }],
      },
    });
    const g = buildRunGrid(s, summaries, TODAY, 7);
    expect(g.dates).toEqual(["2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20", "2026-12-21"]);
    expect(cell(g, "kura-c", "2026-12-20").runs).toHaveLength(2);
    expect(cell(g, "kura-c", "2026-12-19").runs[0].status).toBe("failed");
    expect(cell(g, "kura-c", "2026-12-17").skipped).toHaveLength(1);
    expect(cell(g, "kura-c", "2026-12-20").summaries.map(f => f.variant)).toEqual(["normal", "skipped"]);
    expect(cell(g, "kura-c", "2026-12-16")).toMatchObject({ state: "fetched", runs: [] });
  });
  it("snapshot null → not-fetched で要約は結びつく", () => {
    const g = buildRunGrid(null, summaries, TODAY, 7);
    const c = cell(g, "kura-c", "2026-12-20");
    expect(c.state).toBe("not-fetched");
    expect(c.summaries).toHaveLength(2);
  });
  it("days 日より前の回は入らない", () => {
    const g = buildRunGrid(snap([task("kura-c")], { "kura-c": { ok: true, runs: [run("succeeded", "2026-12-01T00:00:00Z")], totalRuns: 1 } }), [], TODAY, 7);
    expect(g.rows[0].cells.every(c => c.runs.length === 0)).toBe(true);
  });
  it("切り捨てありなら最古の日より前は out-of-range・最古の日は partial", () => {
    const g = buildRunGrid(snap([task("kura-c")], { "kura-c": { ok: true, totalRuns: 10, runs: [run("succeeded", "2026-12-18T00:00:00Z"), run("succeeded", "2026-12-20T00:00:00Z")] } }), [], TODAY, 7);
    expect(cell(g, "kura-c", "2026-12-17").state).toBe("out-of-range");
    expect(cell(g, "kura-c", "2026-12-18").state).toBe("partial");
    expect(cell(g, "kura-c", "2026-12-19").state).toBe("fetched");
  });
  it("8日前は skippedFetched: false", () => {
    const g = buildRunGrid(null, [], TODAY, 8);
    expect(g.rows).toEqual([]);
    const g2 = buildRunGrid(snap([task("kura-c")], { "kura-c": { ok: true, runs: [] } }), [], TODAY, 8);
    expect(cell(g2, "kura-c", "2026-12-14").skippedFetched).toBe(false);
    expect(cell(g2, "kura-c", "2026-12-15").skippedFetched).toBe(true);
  });
  it("自動更新の running の回は self", () => {
    const g = buildRunGrid(snap([task(SELF_TASK_ID)], { [SELF_TASK_ID]: { ok: true, runs: [run("running", "2026-12-21T02:40:00Z")] } }), [], TODAY, 7);
    expect(cell(g, SELF_TASK_ID, TODAY).runs[0].self).toBe(true);
  });
  it("runs が ok:false → not-fetched", () => {
    const g = buildRunGrid(snap([task("kura-c")], { "kura-c": { ok: false, error: "x" } }), [], TODAY, 7);
    expect(g.rows[0].cells.every(c => c.state === "not-fetched")).toBe(true);
  });
});

describe("collectAlerts", () => {
  const has = (alerts: ReturnType<typeof collectAlerts>, level: string, text: string) =>
    alerts.some(a => a.level === level && a.text.includes(text));
  const one = (id: string, runs: ReturnType<typeof run>[], t: Partial<SnapshotTask> = {}, extra: Record<string, unknown> = {}) =>
    alertsFor({ snapshot: snap([task(id, t)], { [id]: { ok: true, runs, totalRuns: runs.length, ...extra } }) });

  it("何も無ければ空", () => expect(alertsFor({})).toEqual([]));
  it("snapshot null → warn", () => expect(has(alertsFor({ snapshot: null, snapshotError: "無い" }), "warn", "実行状況は未取得（無い）")).toBe(true));
  it("fetchedAt が24時間超 → warn", () =>
    expect(has(alertsFor({ snapshot: snap([], {}, { fetchedAt: "2026-12-20T01:00:00Z" }) }), "warn", "時点")).toBe(true));
  it("failed → action・needs_input → action・2連続 → 停止条件", () => {
    expect(has(one("kura-a", [run("failed", "2026-12-20T00:00:00Z", { error: "boom" })]), "action", "失敗")).toBe(true);
    const a = one("kura-a", [run("needs_input", "2026-12-20T00:00:00Z"), run("needs_input", "2026-12-19T00:00:00Z"), run("succeeded", "2026-12-18T00:00:00Z")]);
    expect(has(a, "action", "ユーザー待ち")).toBe(true);
    expect(has(a, "action", "停止条件")).toBe(true);
    const b = one("kura-a", [run("needs_input", "2026-12-20T00:00:00Z"), run("succeeded", "2026-12-19T00:00:00Z"), run("needs_input", "2026-12-18T00:00:00Z")]);
    expect(has(b, "action", "停止条件")).toBe(false);
  });
  it("stopped・not_connected → warn", () => {
    expect(has(one("kura-a", [run("stopped", "2026-12-20T00:00:00Z")]), "warn", "途中で止まった")).toBe(true);
    expect(has(one("kura-a", [run("not_connected", "2026-12-20T00:00:00Z")]), "warn", "接続待ち")).toBe(true);
  });
  it("running で2時間超 → warn・self は出さない", () => {
    expect(has(one("kura-a", [run("running", "2026-12-20T20:00:00Z", { last_activity_at: "2026-12-20T23:00:00Z" })]), "warn", "止まっている可能性")).toBe(true);
    const self = alertsFor({
      now: "2026-12-21T06:00:00Z",
      snapshot: snap([task(SELF_TASK_ID)], { [SELF_TASK_ID]: { ok: true, runs: [run("running", "2026-12-21T02:40:00Z")], totalRuns: 1 } }),
    });
    expect(has(self, "warn", "止まっている可能性")).toBe(false);
  });
  it("skipped（7日以内）→ warn", () =>
    expect(has(one("kura-a", [], {}, { skipped: [{ due_at: "2026-12-20T00:00:00Z", reason: "not_recorded" }] }), "warn", "走らなかった（not_recorded）")).toBe(true));
  it("ok:false → warn・対象なのに runs 無し → warn", () => {
    expect(has(alertsFor({ snapshot: snap([task("kura-a")], { "kura-a": { ok: false, error: "x" } }) }), "warn", "未取得（x）")).toBe(true);
    expect(has(alertsFor({ snapshot: snap([task("kura-a")], {}) }), "warn", "取得していない（取り直す）")).toBe(true);
    expect(alertsFor({ snapshot: snap([task("kura-a", { enabled: false })], {}) })).toEqual([]);
  });
  it("直近7日の一部が範囲外 → warn", () => {
    const a = one("kura-a", [run("succeeded", "2026-12-18T00:00:00Z")], {}, { totalRuns: 25 });
    expect(has(a, "warn", "12-18 より前")).toBe(true);
  });
  it("再試行待ちの waiting 2種 → action・ほかの waiting → warn・not_available だけ → 出さない", () => {
    expect(has(one("kura-a", [], { waiting: "last run failed; will be retried automatically" }), "action", "再試行待ち")).toBe(true);
    expect(has(one("kura-a", [], { waiting: "computer was asleep; retry of a failed run" }), "action", "再試行待ち")).toBe(true);
    expect(has(one("kura-a", [], { waiting: "computer was asleep" }), "warn", "computer was asleep")).toBe(true);
    expect(one("kura-a", [], { waiting: "not_available" })).toEqual([]);
    expect(has(one("kura-a", [], { waiting: "not_available, run_due" }), "warn", "run_due")).toBe(true);
  });
  it("movedToCloud・notRead → warn", () => {
    expect(has(one("kura-a", [], { movedToCloud: "moved" }), "warn", "二重")).toBe(true);
    expect(has(one("kura-a", [], { notRead: "broken" }), "warn", "定義を読めない")).toBe(true);
  });
  it("lastRunAt が最新の回より新しい → 7日以内 warn・8日前 info・runs [] も同じ", () => {
    expect(has(one("kura-a", [run("succeeded", "2026-12-19T00:00:00Z")], { lastRunAt: "2026-12-20T00:00:00Z" }), "warn", "実行履歴に無い")).toBe(true);
    expect(has(one("kura-a", [], { lastRunAt: "2026-12-13T00:00:00Z" }), "info", "実行履歴に無い")).toBe(true);
    expect(has(one("kura-a", [], { lastRunAt: "2026-12-20T00:00:00Z" }), "warn", "実行履歴に無い")).toBe(true);
    expect(one("kura-a", [run("succeeded", "2026-12-20T00:00:00.000Z")], { lastRunAt: "2026-12-20T00:00:00.500Z" })).toEqual([]);
  });
  it("nextRunAt が15分以上過去 → warn", () => {
    expect(has(one("kura-a", [], { nextRunAt: "2026-12-21T02:30:00Z" }), "warn", "過ぎても走っていない")).toBe(true);
    expect(one("kura-a", [], { nextRunAt: "2026-12-21T02:40:00Z" })).toEqual([]);
  });
  it("未知の status → warn", () => expect(has(one("kura-a", [run("weird", "2026-12-20T00:00:00Z")]), "warn", "解釈できない")).toBe(true));
  it("同じ日の2回 → info・自動更新は出さない", () => {
    const two = [run("succeeded", "2026-12-20T01:44:36Z"), run("succeeded", "2026-12-20T01:41:48Z")];
    expect(has(one("kura-a", two), "info", "上書き")).toBe(true);
    expect(has(one(SELF_TASK_ID, two), "info", "上書き")).toBe(false);
  });
  it("git: 未 push の最古が24時間超 → warn・以内 → info・未取得 → warn で未 push を出さない", () => {
    const c = (committedAt: string) => ({ hash: "a", committedAt, subject: "件名" });
    expect(has(alertsFor({ git: { ok: true, ahead: [c("2026-12-19T00:00:00Z")], dirtyCount: 0 } }), "warn", "未 push 1 件")).toBe(true);
    expect(has(alertsFor({ git: { ok: true, ahead: [c("2026-12-21T00:00:00Z")], dirtyCount: 2 } }), "info", "未 push 1 件")).toBe(true);
    expect(has(alertsFor({ git: { ok: true, ahead: [], dirtyCount: 2 } }), "info", "作業ツリーに変更 2 件")).toBe(true);
    const ng = alertsFor({ git: { ok: false, error: "no git" } });
    expect(has(ng, "warn", "git は未取得（no git）")).toBe(true);
    expect(ng.some(a => a.text.includes("未 push"))).toBe(false);
  });
  it("todo:due", () => {
    const counts = { auto: 0, deferred: 0, awaiting: 1, humanNew: 0, humanCarried: 2, unreadable: 0, missingJudgeNew: 0, missingJudgeCarried: 1 };
    const heads = { auto: [], deferred: [], awaiting: [], humanNew: [], humanCarried: [], unreadable: [], missingJudgeNew: [], missingJudgeCarried: ["foo"] };
    const a = alertsFor({ todo: { ok: true, today: TODAY, counts, heads, holdsError: "壊れた" } });
    expect(has(a, "info", "人間の行 残り 2（うち今日はじめて 0）")).toBe(true);
    expect(has(a, "info", "記入待ち 1")).toBe(true);
    expect(has(a, "warn", "判定の行が無い 1 本（foo）")).toBe(true);
    expect(has(a, "warn", "凍結台帳を読めない（壊れた）")).toBe(true);
    expect(has(alertsFor({ todo: { ok: false, skipped: false, error: "終了コード 2" } }), "warn", "期日の行は未取得")).toBe(true);
    expect(alertsFor({ todo: noTodo })).toEqual([]);
  });
  it("並び順は action → warn → info", () => {
    const a = alertsFor({
      git: { ok: true, ahead: [], dirtyCount: 1 },
      snapshot: snap([task("kura-b"), task("kura-a")], {
        "kura-b": { ok: true, totalRuns: 1, runs: [run("failed", "2026-12-20T00:00:00Z")] },
        "kura-a": { ok: true, totalRuns: 1, runs: [run("stopped", "2026-12-20T00:00:00Z")] },
      }),
    });
    expect(a.map(x => x.level)).toEqual(["action", "warn", "info"]);
  });
});

describe("renderDashboardHtml", () => {
  const base = {
    generatedAt: NOW, today: TODAY, alerts: [], latest: [], git: okGit, todo: noTodo,
    summaries: [{ file: parseSummaryFileName("kura-a-2026-12-21.md")!, markdown: "# A\n<script>x</script>\n[l](http://evil.example)" }],
  };
  it("7節がそろい・外部読み込みもスクリプトも無い", () => {
    const s = snap([task("kura-a")], { "kura-a": { ok: true, runs: [], totalRuns: 0 } });
    const html = renderDashboardHtml({ ...base, snapshot: s, snapshotError: null, grid: buildRunGrid(s, [], TODAY, 7) });
    for (const h of ["<h1>定期実行のダッシュボード", "<h2>要確認", "<h2>定期実行の一覧", "<h2>直近7日の格子", "<h2>人間がすること・提案", "<h2>期日の行", "<h2>要約の本文"]) {
      expect(html).toContain(h);
    }
    expect(html).not.toContain("<script");
    expect(html).not.toContain("src=");
    expect(html).not.toContain('href="http');
  });
  it("snapshot null → 未取得の文", () => {
    const html = renderDashboardHtml({ ...base, snapshot: null, snapshotError: "task-runs.json が無い", grid: buildRunGrid(null, [], TODAY, 7) });
    expect(html).toContain("未取得（task-runs.json が無い）");
  });
});
