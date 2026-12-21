// 定期実行のダッシュボード（routines:dashboard）の純関数。ファイル・プロセス・時計に触らない（現在時刻は引数で受ける）
// 計画書: docs/IMPLEMENTATION_PLAN_ROUTINES_DASHBOARD_2026-12-21.md §5-1
// CLI は scripts/routines-dashboard.mjs（spawn と読み書きだけ）。テストは tests/routines-dashboard.test.ts
import { isIsoDate } from './todo-calendar.ts';

export type RunStatus = 'running' | 'needs_input' | 'succeeded' | 'failed' | 'stopped' | 'not_connected';
export const RUN_STATUSES: readonly RunStatus[] = ['running', 'needs_input', 'succeeded', 'failed', 'stopped', 'not_connected'];
export const SELF_TASK_ID = 'kura-routines-dashboard-refresh'; // 自動更新の定期実行（§5-7）
export const NO_SUMMARY_TASKS: readonly string[] = [SELF_TASK_ID]; // 要約を書かないタスク

export interface TaskRunsSnapshot {
  fetchedAt: string; // ISO（タイムゾーンつき）
  limit: number; // list_task_runs に渡した limit（正の整数）
  tasks: SnapshotTask[]; // list_scheduled_tasks の kura- の行をすべて写したもの（無効なものも）
  runs: Record<string, SnapshotRuns>; // taskId → list_task_runs の結果（対象のタスクだけ）
}
export interface SnapshotTask {
  taskId: string; title?: string; description?: string; schedule?: string;
  cronExpression?: string; fireAt?: string; enabled: boolean;
  nextRunAt?: string; lastRunAt?: string; waiting?: string; notRead?: string; movedToCloud?: string;
}
export type SnapshotRuns =
  | { ok: true; runs: SnapshotRun[]; totalRuns?: number; skipped?: { due_at: string; reason: string }[] }
  | { ok: false; error: string };
export interface SnapshotRun {
  session_id: string; status: RunStatus | string; started_at: string;
  last_activity_at?: string; summary?: string; error?: string;
}

export type SummaryVariant = 'normal' | 'trial' | 'skipped'; // skipped は C の時間外の見送り
export interface SummaryFile { task: string; date: string; variant: SummaryVariant; fileName: string }
export interface SummarySections {
  title: string | null; // 最初の H1。無ければ null
  runTime: string | null; // 「実行時刻」を含む行の値。無ければ null
  human: { heading: string; body: string }[]; // 見出しに「人間がすること」を含む節
  proposals: { heading: string; body: string }[]; // 見出しに「提案」を含む節
}
export type AlertLevel = 'action' | 'warn' | 'info'; // 要対応・注意・参考
export interface Alert { level: AlertLevel; task: string | null; text: string }

export interface AheadCommit { hash: string; committedAt: string; subject: string }
export type GitInfo =
  | { ok: true; ahead: AheadCommit[]; dirtyCount: number }
  | { ok: false; error: string };
export interface TodoDueCounts {
  auto: number; deferred: number; awaiting: number; humanNew: number; humanCarried: number;
  unreadable: number; missingJudgeNew: number; missingJudgeCarried: number;
}
export const TODO_DUE_KEYS: readonly (keyof TodoDueCounts)[] = [
  'auto', 'deferred', 'awaiting', 'humanNew', 'humanCarried', 'unreadable', 'missingJudgeNew', 'missingJudgeCarried',
];
export type TodoDueInfo =
  | { ok: true; today: string; counts: TodoDueCounts; heads: Record<keyof TodoDueCounts, string[]>; holdsError: string | null }
  | { ok: false; skipped: boolean; error: string }; // skipped=true は --no-todo（要確認に出さない）

export type CellState = 'fetched' | 'partial' | 'out-of-range' | 'not-fetched';
export interface RunGridCell {
  date: string; // JST の YYYY-MM-DD
  state: CellState;
  runs: { status: string; startedAt: string; self: boolean }[]; // self=この取得そのものの回
  skipped: { dueAt: string; reason: string }[];
  skippedFetched: boolean; // false=7日より前で skipped を取得できない日
  summaries: SummaryFile[]; // その日の要約（無ければ空）
}
export interface RunGridRow { taskId: string; label: string; cells: RunGridCell[] }
export interface RunGrid { dates: string[]; rows: RunGridRow[] }

export interface AlertInput {
  snapshot: TaskRunsSnapshot | null; snapshotError: string | null;
  now: string; today: string; // now は ISO・today は JST の YYYY-MM-DD
  git: GitInfo; todo: TodoDueInfo;
}
export interface LatestSummary {
  task: string;
  file: SummaryFile; // そのタスクの最新の要約
  sections: SummarySections; // 出す節（参照先があればその節）
  referencedFile: string | null; // 「前回の提案が有効:」が指すファイル名。無ければ null
  referencedState: 'none' | 'loaded' | 'out-of-range'; // out-of-range=読み込み範囲に無い
}
export interface DashboardModel {
  generatedAt: string; today: string;
  snapshot: TaskRunsSnapshot | null; snapshotError: string | null;
  alerts: Alert[]; grid: RunGrid;
  latest: LatestSummary[]; // タスクごとの最新の要約（pickLatestSummaries の結果）
  summaries: { file: SummaryFile; markdown: string }[]; // 新しい順
  git: GitInfo; todo: TodoDueInfo;
}

// ---------------------------------------------------------------- 日付の小道具

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

function parseMs(iso: string | undefined): number | null {
  if (typeof iso !== 'string' || iso.trim() === '') return null;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
}

/** ISO → JST の YYYY-MM-DD。読めなければ null（google-search-status の toJstDate は投げるので使わない） */
function jstDateOrNull(iso: string | undefined): string | null {
  const ms = parseMs(iso);
  return ms === null ? null : new Date(ms + 9 * HOUR).toISOString().slice(0, 10);
}

/** YYYY-MM-DD に日数を足す */
function addDays(date: string, delta: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10);
}

/** date が today を含めて days 日以内（today-days+1 〜 today）か */
function withinDays(date: string | null, today: string, days: number): boolean {
  return date !== null && date <= today && date >= addDays(today, -(days - 1));
}

/** ISO → `MM-DD HH:mm`（JST・+9時間の足し算。Intl に頼らない）。読めなければ「日時不明（…）」 */
export function formatJst(iso: string): string {
  const ms = parseMs(iso);
  if (ms === null) return `日時不明（${iso}）`;
  const s = new Date(ms + 9 * HOUR).toISOString(); // YYYY-MM-DDTHH:mm
  return `${s.slice(5, 10)} ${s.slice(11, 16)}`;
}

/** ISO → `YYYY-MM-DD HH:mm`（JST） */
function formatJstFull(iso: string): string {
  const ms = parseMs(iso);
  if (ms === null) return `日時不明（${iso}）`;
  const s = new Date(ms + 9 * HOUR).toISOString();
  return `${s.slice(0, 10)} ${s.slice(11, 16)}`;
}

// ---------------------------------------------------------------- 入力の解釈

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** 任意の文字列の項目。無い・空文字・null・文字列でないものは undefined にそろえる */
function optStr(v: unknown): string | undefined {
  return typeof v === 'string' && v !== '' ? v : undefined;
}

const TASK_OPTIONAL_KEYS = [
  'title', 'description', 'schedule', 'cronExpression', 'fireAt', 'nextRunAt', 'lastRunAt', 'waiting', 'notRead', 'movedToCloud',
] as const;

function parseRuns(value: unknown): SnapshotRuns {
  const bad: SnapshotRuns = { ok: false, error: '形式が違う' };
  if (!isPlainObject(value) || typeof value.ok !== 'boolean') return bad;
  if (value.ok === false) return { ok: false, error: typeof value.error === 'string' && value.error ? value.error : '理由不明' };
  if (!Array.isArray(value.runs)) return bad;
  const total = value.totalRuns;
  if (total !== undefined && total !== null && !(Number.isInteger(total) && (total as number) >= 0)) return bad;
  const runs: SnapshotRun[] = [];
  for (const r of value.runs) {
    if (!isPlainObject(r) || typeof r.status !== 'string' || typeof r.started_at !== 'string') return bad;
    const run: SnapshotRun = { session_id: typeof r.session_id === 'string' ? r.session_id : '', status: r.status, started_at: r.started_at };
    const la = optStr(r.last_activity_at); if (la !== undefined) run.last_activity_at = la;
    const sm = optStr(r.summary); if (sm !== undefined) run.summary = sm;
    const er = optStr(r.error); if (er !== undefined) run.error = er;
    runs.push(run);
  }
  const out: SnapshotRuns = { ok: true, runs };
  if (typeof total === 'number') out.totalRuns = total;
  if (Array.isArray(value.skipped)) {
    out.skipped = value.skipped
      .filter((s): s is Record<string, unknown> => isPlainObject(s) && typeof s.due_at === 'string')
      .map(s => ({ due_at: s.due_at as string, reason: typeof s.reason === 'string' ? s.reason : '' }));
  }
  return out;
}

/** task-runs.json を解釈する。必須の項目が欠けていれば snapshot は null と理由（推測で補わない） */
export function parseSnapshot(json: unknown): { snapshot: TaskRunsSnapshot | null; error: string | null } {
  const fail = (error: string) => ({ snapshot: null, error });
  if (!isPlainObject(json)) return fail('オブジェクトでない');
  if (typeof json.fetchedAt !== 'string' || parseMs(json.fetchedAt) === null) return fail('fetchedAt が日時として読めない');
  if (!Number.isInteger(json.limit) || (json.limit as number) <= 0) return fail('limit が正の整数でない');
  if (!Array.isArray(json.tasks)) return fail('tasks が配列でない');
  if (!isPlainObject(json.runs)) return fail('runs がオブジェクトでない');
  const tasks: SnapshotTask[] = [];
  for (const [i, t] of json.tasks.entries()) {
    if (!isPlainObject(t)) return fail(`tasks[${i}] がオブジェクトでない`);
    if (typeof t.taskId !== 'string' || t.taskId === '') return fail(`tasks[${i}] の taskId が無い`);
    if (typeof t.enabled !== 'boolean') return fail(`tasks[${i}]（${t.taskId}）の enabled が真偽値でない`);
    const task: SnapshotTask = { taskId: t.taskId, enabled: t.enabled };
    for (const k of TASK_OPTIONAL_KEYS) {
      const v = optStr(t[k]);
      if (v !== undefined) task[k] = v;
    }
    tasks.push(task);
  }
  const runs: Record<string, SnapshotRuns> = {};
  for (const [taskId, v] of Object.entries(json.runs)) runs[taskId] = parseRuns(v);
  return { snapshot: { fetchedAt: json.fetchedAt, limit: json.limit as number, tasks, runs }, error: null };
}

/** 実行履歴を取る対象: enabled、または lastRunAt が now から14日以内 */
export function selectTargetTasks(tasks: SnapshotTask[], now: string): SnapshotTask[] {
  const nowMs = parseMs(now);
  return tasks.filter(t => {
    if (t.enabled) return true;
    const last = parseMs(t.lastRunAt);
    return last !== null && nowMs !== null && nowMs - last <= 14 * DAY;
  });
}

/** `git log --format=%h%x09%cI%x09%s` の出力 */
export function parseGitLog(stdout: string): { ok: true; ahead: AheadCommit[] } | { ok: false; error: string } {
  const ahead: AheadCommit[] = [];
  const lines = stdout.split(/\r?\n/);
  for (const [i, line] of lines.entries()) {
    if (line.trim() === '') continue;
    const parts = line.split('\t');
    if (parts.length < 3 || parseMs(parts[1]) === null) return { ok: false, error: `${i + 1}行目を読めない` };
    ahead.push({ hash: parts[0], committedAt: parts[1], subject: parts.slice(2).join('\t') });
  }
  return { ok: true, ahead };
}

/** `git status --porcelain` の空でない行の数 */
export function parseGitStatus(stdout: string): number {
  return stdout.split(/\r?\n/).filter(l => l.trim() !== '').length;
}

/** `pnpm todo:due` の標準出力（JSON）と終了コード */
export function parseTodoDue(stdout: string, exitCode: number | null): TodoDueInfo {
  if (exitCode !== 0) return { ok: false, skipped: false, error: `終了コード ${exitCode}` };
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch {
    return { ok: false, skipped: false, error: 'JSON として読めない' };
  }
  if (!isPlainObject(json)) return { ok: false, skipped: false, error: 'JSON がオブジェクトでない' };
  const missing = TODO_DUE_KEYS.filter(k => !Array.isArray(json[k]));
  if (missing.length > 0) return { ok: false, skipped: false, error: `配列でない: ${missing.join('・')}` };
  const holdsError = json.holdsError ?? null;
  if (holdsError !== null && typeof holdsError !== 'string') return { ok: false, skipped: false, error: 'holdsError が文字列でない' };
  const counts = {} as TodoDueCounts;
  const heads = {} as Record<keyof TodoDueCounts, string[]>;
  for (const k of TODO_DUE_KEYS) {
    const arr = json[k] as unknown[];
    counts[k] = arr.length;
    heads[k] = arr.map(item => {
      if (typeof item === 'string') return item; // missingJudge は slug
      if (isPlainObject(item)) {
        const date = String(item.dateCell ?? '').replace(/\*\*/g, '').trim();
        const task = String(item.task ?? '').trim().slice(0, 40);
        return `${date} ${task}`.trim();
      }
      return String(item);
    });
  }
  return { ok: true, today: typeof json.today === 'string' ? json.today : '', counts, heads, holdsError };
}

// ---------------------------------------------------------------- 要約

const SUMMARY_NAME = /^(kura-[a-z0-9-]+?)-(\d{4}-\d{2}-\d{2})(-trial|-skipped)?\.md$/;

export function parseSummaryFileName(fileName: string): SummaryFile | null {
  const m = SUMMARY_NAME.exec(fileName);
  if (!m || !isIsoDate(m[2])) return null;
  const variant: SummaryVariant = m[3] === '-trial' ? 'trial' : m[3] === '-skipped' ? 'skipped' : 'normal';
  return { task: m[1], date: m[2], variant, fileName };
}

const VARIANT_ORDER: Record<SummaryVariant, number> = { normal: 0, skipped: 1, trial: 2 };

/** 今日を含めて days 日以内の要約を、日付の新しい順（同じ日は normal → skipped → trial）に */
export function filterSummaries(fileNames: string[], today: string, days: number): SummaryFile[] {
  return fileNames
    .map(parseSummaryFileName)
    .filter((f): f is SummaryFile => f !== null && withinDays(f.date, today, days))
    .sort((a, b) =>
      a.date !== b.date ? (a.date < b.date ? 1 : -1)
        : VARIANT_ORDER[a.variant] !== VARIANT_ORDER[b.variant] ? VARIANT_ORDER[a.variant] - VARIANT_ORDER[b.variant]
          : a.task.localeCompare(b.task));
}

const HEADING = /^(#{1,4})\s+(.*?)\s*#*\s*$/;

/** 見出しで区切って「人間がすること」「提案」の節を抜き出す。該当節が無ければ空（本文全体を提案とみなさない） */
export function extractSummarySections(markdown: string): SummarySections {
  const lines = markdown.split(/\r?\n/);
  const headings: { index: number; level: number; text: string }[] = [];
  let inFence = false;
  for (const [i, line] of lines.entries()) {
    if (/^\s*```/.test(line)) { inFence = !inFence; continue; }
    if (inFence) continue;
    const m = HEADING.exec(line);
    if (m) headings.push({ index: i, level: m[1].length, text: m[2] });
  }
  const title = headings.find(h => h.level === 1)?.text ?? null;
  let runTime: string | null = null;
  for (const line of lines) {
    if (line.includes('実行時刻')) {
      const m = /[:：](.*)$/.exec(line);
      runTime = m ? m[1].trim() : null;
      break;
    }
  }
  const human: SummarySections['human'] = [];
  const proposals: SummarySections['proposals'] = [];
  for (const [hi, h] of headings.entries()) {
    const isHuman = h.text.includes('人間がすること');
    const isProposal = h.text.includes('提案');
    if (!isHuman && !isProposal) continue;
    const next = headings.slice(hi + 1).find(n => n.level <= h.level);
    const body = lines.slice(h.index + 1, next ? next.index : lines.length).join('\n').trim();
    const sec = { heading: h.text, body };
    if (isHuman) human.push(sec);
    if (isProposal) proposals.push(sec);
  }
  return { title, runTime, human, proposals };
}

const REF_FILE = /kura-[a-z0-9-]+-\d{4}-\d{2}-\d{2}(?:-trial)?\.md/;

/** 空行を除いた1行目が「前回の提案が有効」で始まるとき、指しているファイル名を返す */
export function parsePreviousProposalRef(markdown: string): string | null {
  const first = markdown.split(/\r?\n/).find(l => l.trim() !== '');
  if (!first || !first.trim().startsWith('前回の提案が有効')) return null;
  const colon = first.search(/[:：]/);
  if (colon < 0) return null;
  const m = REF_FILE.exec(first.slice(colon + 1));
  return m ? m[0] : null;
}

/** タスクごとの最新の要約（skipped は最新にしない。skipped だけなら skipped）と出す節 */
export function pickLatestSummaries(summaries: { file: SummaryFile; markdown: string }[]): LatestSummary[] {
  const sorted = [...summaries].sort((a, b) =>
    a.file.date !== b.file.date ? (a.file.date < b.file.date ? 1 : -1) : VARIANT_ORDER[a.file.variant] - VARIANT_ORDER[b.file.variant]);
  const byName = new Map(summaries.map(s => [s.file.fileName, s]));
  const tasks = [...new Set(sorted.map(s => s.file.task))].sort();
  const out: LatestSummary[] = [];
  for (const task of tasks) {
    const mine = sorted.filter(s => s.file.task === task);
    const latest = mine.find(s => s.file.variant !== 'skipped') ?? mine[0];
    const ref = parsePreviousProposalRef(latest.markdown);
    let sections = extractSummarySections(latest.markdown);
    let referencedState: LatestSummary['referencedState'] = 'none';
    if (ref !== null) {
      const target = byName.get(ref);
      if (target) {
        sections = extractSummarySections(target.markdown);
        referencedState = 'loaded';
      } else {
        referencedState = 'out-of-range';
      }
    }
    out.push({ task, file: latest.file, sections, referencedFile: ref, referencedState });
  }
  return out;
}

// ---------------------------------------------------------------- 実行状況

/** 切り捨てあり: totalRuns が数値なら totalRuns > runs.length、無ければ runs.length >= limit（推定） */
export function isTruncated(runs: Extract<SnapshotRuns, { ok: true }>, limit: number): boolean {
  return typeof runs.totalRuns === 'number' ? runs.totalRuns > runs.runs.length : runs.runs.length >= limit;
}

function oldestRunDate(runs: SnapshotRun[]): string | null {
  let oldest: string | null = null;
  for (const r of runs) {
    const d = jstDateOrNull(r.started_at);
    if (d !== null && (oldest === null || d < oldest)) oldest = d;
  }
  return oldest;
}

/** 自動更新の回で、この取得そのもの（running かつ fetchedAt の前30分以内に開始）か */
function isSelfRun(taskId: string, run: SnapshotRun, fetchedAt: string): boolean {
  if (taskId !== SELF_TASK_ID || run.status !== 'running') return false;
  const s = parseMs(run.started_at);
  const f = parseMs(fetchedAt);
  return s !== null && f !== null && s <= f && f - s <= 30 * 60 * 1000;
}

function taskLabel(t: SnapshotTask | undefined, taskId: string): string {
  return t?.title ?? taskId;
}

/** 行＝タスク、列＝JST の日付（古い→新しい）。取得していない升目を「実行なし」にしない */
export function buildRunGrid(snapshot: TaskRunsSnapshot | null, summaries: SummaryFile[], today: string, days: number): RunGrid {
  const dates: string[] = [];
  for (let i = days - 1; i >= 0; i--) dates.push(addDays(today, -i));
  const taskIds = new Set<string>();
  for (const t of snapshot?.tasks ?? []) taskIds.add(t.taskId);
  for (const id of Object.keys(snapshot?.runs ?? {})) taskIds.add(id);
  for (const s of summaries) taskIds.add(s.task);
  const rows: RunGridRow[] = [];
  for (const taskId of [...taskIds].sort()) {
    const task = snapshot?.tasks.find(t => t.taskId === taskId);
    const runs = snapshot?.runs[taskId];
    const fetched = snapshot !== null && runs !== undefined && runs.ok;
    let oldest: string | null = null;
    let truncated = false;
    if (fetched && runs.ok) {
      truncated = isTruncated(runs, snapshot.limit);
      oldest = oldestRunDate(runs.runs);
    }
    const cells: RunGridCell[] = dates.map(date => {
      let state: CellState = 'not-fetched';
      if (fetched) {
        if (truncated && oldest !== null && date < oldest) state = 'out-of-range';
        else if (truncated && oldest !== null && date === oldest) state = 'partial';
        else state = 'fetched';
      }
      const cell: RunGridCell = {
        date, state, runs: [], skipped: [], skippedFetched: withinDays(date, today, 7),
        summaries: summaries.filter(s => s.task === taskId && s.date === date),
      };
      if (fetched && runs.ok && state !== 'out-of-range') {
        for (const r of runs.runs) {
          if (jstDateOrNull(r.started_at) !== date) continue;
          cell.runs.push({ status: r.status, startedAt: r.started_at, self: isSelfRun(taskId, r, snapshot.fetchedAt) });
        }
        cell.runs.sort((a, b) => (a.startedAt < b.startedAt ? -1 : 1));
        for (const s of runs.skipped ?? []) {
          if (jstDateOrNull(s.due_at) === date) cell.skipped.push({ dueAt: s.due_at, reason: s.reason });
        }
      }
      return cell;
    });
    rows.push({ taskId, label: taskLabel(task, taskId), cells });
  }
  return { dates, rows };
}

const RETRY_WAITING = /retry of a failed run\.?\s*$/i;

/** 要確認の一覧（§5-1 の表）。並びは action → warn → info、同じ区分の中はタスク名順 */
export function collectAlerts(input: AlertInput): Alert[] {
  const { snapshot, snapshotError, now, today, git, todo } = input;
  const alerts: Alert[] = [];
  const add = (level: AlertLevel, task: string | null, text: string) => alerts.push({ level, task, text });
  const nowMs = parseMs(now);
  const in7 = (iso: string) => withinDays(jstDateOrNull(iso), today, 7);

  if (snapshot === null) {
    add('warn', null, `実行状況は未取得（${snapshotError ?? '理由不明'}）。スキル kura-routines-dashboard で取り直す`);
  } else {
    const fetchedMs = parseMs(snapshot.fetchedAt);
    if (nowMs !== null && fetchedMs !== null && nowMs - fetchedMs > 24 * HOUR) {
      add('warn', null, `実行状況は ${formatJstFull(snapshot.fetchedAt)} 時点（24時間より前）`);
    }
    const targets = new Set(selectTargetTasks(snapshot.tasks, snapshot.fetchedAt).map(t => t.taskId));
    const taskById = new Map(snapshot.tasks.map(t => [t.taskId, t]));

    for (const t of snapshot.tasks) {
      const id = t.taskId;
      if (t.enabled && t.waiting) {
        const w = t.waiting;
        if (w === 'last run failed; will be retried automatically' || RETRY_WAITING.test(w)) {
          add('action', id, `${id} は前回失敗し、再試行待ち（${w}）`);
        } else if (w.includes('not_available') && !w.includes('run_due')) {
          // SSH・WSL のタスクで、今は起動できないことを言うだけ。出さない
        } else {
          add('warn', id, `${id}: ${w}`);
        }
      }
      if (t.movedToCloud) add('warn', id, `${id}: ${t.movedToCloud}（この PC の写しとクラウドで二重に走っていないか）`);
      if (t.notRead) add('warn', id, `${id} の定義を読めない（${t.notRead}）`);
      if (t.enabled && !t.waiting && t.nextRunAt) {
        const next = parseMs(t.nextRunAt);
        if (next !== null && fetchedMs !== null && fetchedMs - next >= 15 * 60 * 1000) {
          add('warn', id, `${id} が予定の ${formatJst(t.nextRunAt)} を過ぎても走っていない`);
        }
      }
      if (targets.has(id) && snapshot.runs[id] === undefined) {
        add('warn', id, `${id} の実行履歴を取得していない（取り直す）`);
      }
    }

    for (const [id, r] of Object.entries(snapshot.runs)) {
      if (!r.ok) { add('warn', id, `${id} の実行履歴は未取得（${r.error}）`); continue; }
      const sortedRuns = [...r.runs].sort((a, b) => (a.started_at < b.started_at ? 1 : -1)); // 新しい順
      for (const run of sortedRuns) {
        const self = isSelfRun(id, run, snapshot.fetchedAt);
        if (!RUN_STATUSES.includes(run.status as RunStatus)) {
          add('warn', id, `${id} の状態「${run.status}」を解釈できない（開始 ${formatJst(run.started_at)}）`);
        }
        if (in7(run.started_at)) {
          if (run.status === 'failed') add('action', id, `${id} が失敗（開始 ${formatJst(run.started_at)}${run.error ? `・${run.error}` : ''}）`);
          if (run.status === 'needs_input') add('action', id, `${id} がユーザー待ち（開始 ${formatJst(run.started_at)}）`);
          if (run.status === 'stopped') add('warn', id, `${id} が途中で止まった（開始 ${formatJst(run.started_at)}）`);
          if (run.status === 'not_connected') add('warn', id, `${id} が接続待ち（開始 ${formatJst(run.started_at)}）`);
        }
        if (run.status === 'running' && !self) {
          const last = parseMs(run.last_activity_at) ?? parseMs(run.started_at);
          if (last !== null && nowMs !== null && nowMs - last > 2 * HOUR) {
            add('warn', id, `${id} が動いたまま止まっている可能性（開始 ${formatJst(run.started_at)}）`);
          }
        }
      }
      for (let i = 0; i + 1 < sortedRuns.length; i++) {
        if (sortedRuns[i].status === 'needs_input' && sortedRuns[i + 1].status === 'needs_input') {
          add('action', id, `${id} は停止条件に当たる（2回続けて needs_input）。止めるか決める`);
          break;
        }
      }
      for (const s of r.skipped ?? []) {
        if (in7(s.due_at)) add('warn', id, `${id} が ${formatJst(s.due_at)} に走らなかった（${s.reason}）`);
      }
      if (targets.has(id) && isTruncated(r, snapshot.limit)) {
        const oldest = oldestRunDate(r.runs);
        if (oldest !== null && withinDays(oldest, today, 7)) {
          add('warn', id, `${id} は直近7日の一部（${oldest.slice(5)} より前）を取得していない`);
        }
      }
      const t = taskById.get(id);
      const lastRunMs = parseMs(t?.lastRunAt);
      if (t?.lastRunAt && lastRunMs !== null) {
        const newest = sortedRuns.length > 0 ? parseMs(sortedRuns[0].started_at) : null;
        if (sortedRuns.length === 0 || (newest !== null && lastRunMs - newest >= 60 * 1000)) {
          const level: AlertLevel = withinDays(jstDateOrNull(t.lastRunAt), today, 7) ? 'warn' : 'info';
          add(level, id, `${id} の前回の実行（${formatJst(t.lastRunAt)}）が実行履歴に無い`);
        }
      }
      if (!NO_SUMMARY_TASKS.includes(id)) {
        const perDay = new Map<string, number>();
        for (const run of r.runs) {
          if (isSelfRun(id, run, snapshot.fetchedAt)) continue;
          const d = jstDateOrNull(run.started_at);
          if (d !== null) perDay.set(d, (perDay.get(d) ?? 0) + 1);
        }
        for (const [d, n] of [...perDay].sort()) {
          if (n >= 2) add('info', id, `${id} は ${d.slice(5)} に ${n} 回走った。要約は後の回が上書きしている可能性`);
        }
      }
    }
  }

  if (git.ok) {
    if (git.ahead.length > 0) {
      const oldest = Math.min(...git.ahead.map(c => parseMs(c.committedAt) ?? Infinity));
      const level: AlertLevel = nowMs !== null && Number.isFinite(oldest) && nowMs - oldest > 24 * HOUR ? 'warn' : 'info';
      add(level, null, `未 push ${git.ahead.length} 件（${git.ahead.map(c => c.subject).join('／')}）`);
    }
    if (git.dirtyCount > 0) add('info', null, `作業ツリーに変更 ${git.dirtyCount} 件（C の実行中か人間の作業）`);
  } else {
    add('warn', null, `git は未取得（${git.error}）`);
  }

  if (todo.ok) {
    const c = todo.counts;
    if (c.humanNew + c.humanCarried > 0) add('info', null, `人間の行 残り ${c.humanNew + c.humanCarried}（うち今日はじめて ${c.humanNew}）`);
    if (c.awaiting > 0) add('info', null, `記入待ち ${c.awaiting}（D の案のファイル）`);
    const missing = c.missingJudgeNew + c.missingJudgeCarried;
    if (missing > 0) {
      const slugs = [...todo.heads.missingJudgeNew, ...todo.heads.missingJudgeCarried].join('・');
      add('warn', null, `凍結中の新規記事で TODO に判定の行が無い ${missing} 本（${slugs}）`);
    }
    if (todo.holdsError !== null) add('warn', null, `凍結台帳を読めない（${todo.holdsError}）`);
  } else if (!todo.skipped) {
    add('warn', null, `期日の行は未取得（${todo.error}）`);
  }

  const order: Record<AlertLevel, number> = { action: 0, warn: 1, info: 2 };
  return alerts
    .map((a, i) => ({ a, i }))
    .sort((x, y) =>
      order[x.a.level] - order[y.a.level]
      || (x.a.task ?? '').localeCompare(y.a.task ?? '')
      || x.i - y.i)
    .map(x => x.a);
}

// ---------------------------------------------------------------- HTML

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** エスケープ済みの1行に太字・コードを戻す */
function inline(escaped: string): string {
  const parts = escaped.split(/(`[^`]+`)/);
  return parts
    .map(p => (p.startsWith('`') && p.endsWith('`') && p.length > 1
      ? `<code>${p.slice(1, -1)}</code>`
      : p.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')))
    .join('');
}

function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  return s.split('|').map(c => c.trim());
}

/** 全体を escapeHtml したうえで、見出し・箇条・表・太字・コード・段落だけを戻す。リンクは文字のまま */
export function renderMarkdownSafe(markdown: string): string {
  const lines = escapeHtml(markdown).split(/\r?\n/);
  const out: string[] = [];
  let para: string[] = [];
  const flushPara = () => {
    if (para.length > 0) out.push(`<p>${para.map(inline).join('<br>')}</p>`);
    para = [];
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === '') { flushPara(); i++; continue; }
    if (/^\s*```/.test(line)) {
      flushPara();
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++]);
      i++;
      out.push(`<pre><code>${body.join('\n')}</code></pre>`);
      continue;
    }
    const h = /^(#{1,4})\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) {
      flushPara();
      const level = h[1].length + 2; // # → h3 … #### → h6
      out.push(`<h${level}>${inline(h[2])}</h${level}>`);
      i++;
      continue;
    }
    if (line.trim().startsWith('|') && i + 1 < lines.length && /^\s*\|\s*:?-{3,}/.test(lines[i + 1])) {
      flushPara();
      const head = splitRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) rows.push(splitRow(lines[i++]));
      out.push(
        `<div class="table-wrap"><table><thead><tr>${head.map(c => `<th>${inline(c)}</th>`).join('')}</tr></thead>`
        + `<tbody>${rows.map(r => `<tr>${r.map(c => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`,
      );
      continue;
    }
    if (/^\s*(?:[-*]|\d+\.)\s+/.test(line)) {
      flushPara();
      const items: { depth: number; ordered: boolean; text: string }[] = [];
      while (i < lines.length) {
        const m = /^(\s*)([-*]|\d+\.)\s+(.*)$/.exec(lines[i]);
        if (!m) break;
        items.push({ depth: Math.floor(m[1].length / 2), ordered: /\d/.test(m[2]), text: m[3] });
        i++;
      }
      out.push(renderList(items));
      continue;
    }
    para.push(line);
    i++;
  }
  flushPara();
  return out.join('\n');
}

function renderList(items: { depth: number; ordered: boolean; text: string }[]): string {
  // 字下げ2つ以上で1段。段が深くなったら入れ子の ul/ol を開き、浅くなったら閉じる
  const html: string[] = [];
  const stack: string[] = [];
  for (const it of items) {
    const depth = Math.min(it.depth, stack.length); // 一度に2段以上は深くしない
    const tag = it.ordered ? 'ol' : 'ul';
    while (stack.length > depth + 1) html.push(`</li></${stack.pop()}>`);
    if (stack.length === depth + 1 && stack[stack.length - 1] !== tag) {
      // 同じ段で箇条の種類が変わったら、別の一覧にする
      html.push(`</li></${stack.pop()}>`);
      stack.push(tag);
      html.push(`<${tag}>`);
    } else if (stack.length === depth + 1) {
      html.push('</li>');
    } else {
      stack.push(tag);
      html.push(`<${tag}>`);
    }
    html.push(`<li>${inline(it.text)}`);
  }
  while (stack.length > 0) html.push(`</li></${stack.pop()}>`);
  return html.join('');
}

const STATUS_ICON: Record<string, string> = {
  succeeded: '✅', failed: '❌', needs_input: '⏸', running: '▶', stopped: '■', not_connected: '■',
};
const LEVEL_LABEL: Record<AlertLevel, string> = { action: '要対応', warn: '注意', info: '参考' };
const VARIANT_LABEL: Record<SummaryVariant, string> = { normal: '', trial: '試し', skipped: '見送り' };

function summaryLink(f: SummaryFile): string {
  const tag = VARIANT_LABEL[f.variant] ? `（${VARIANT_LABEL[f.variant]}）` : '';
  return `<a href="./${encodeURIComponent(f.fileName)}">要約${escapeHtml(tag)}</a>`;
}

function renderCell(taskId: string, cell: RunGridCell): string {
  const parts: string[] = [];
  if (cell.state === 'out-of-range') parts.push('<span class="muted">範囲外（未取得）</span>');
  else if (cell.state === 'not-fetched') parts.push('<span class="muted">未取得</span>');
  else {
    for (const r of cell.runs) {
      const icon = STATUS_ICON[r.status] ?? '？';
      const self = r.self ? '（この回）' : '';
      parts.push(`<span title="${escapeHtml(r.status)}">${icon} ${escapeHtml(formatJst(r.startedAt).slice(6))}${self}</span>`);
    }
    for (const s of cell.skipped) parts.push(`<span title="${escapeHtml(s.reason)}">⤼ ${escapeHtml(formatJst(s.dueAt).slice(6))}</span>`);
    if (cell.runs.length === 0 && cell.skipped.length === 0) parts.push('<span class="muted">実行なし</span>');
    if (cell.state === 'partial') parts.push('<span class="note">この日の古い回は未取得の可能性</span>');
    if (!cell.skippedFetched) parts.push('<span class="note">skipped は未取得</span>');
    if (cell.runs.length > 0 && cell.summaries.length === 0 && !NO_SUMMARY_TASKS.includes(taskId)) parts.push('<span class="muted">要約なし</span>');
  }
  for (const s of cell.summaries) parts.push(summaryLink(s));
  return parts.join('<br>');
}

function runsText(r: SnapshotRuns | undefined, targeted: boolean): string {
  if (r === undefined) return targeted ? '実行履歴を取得していない' : '実行履歴は取得していない（取得の対象外）';
  if (!r.ok) return `未取得（${r.error}）`;
  if (r.runs.length === 0) return '実行なし';
  const latest = [...r.runs].sort((a, b) => (a.started_at < b.started_at ? 1 : -1))[0];
  return `${STATUS_ICON[latest.status] ?? '？'} ${latest.status}（${formatJst(latest.started_at)}）`;
}

const STYLE = `
:root { color-scheme: light dark; --bg:#fff; --fg:#1f2328; --muted:#6e7781; --line:#d0d7de; --card:#f6f8fa; --action:#cf222e; --warn:#9a6700; --info:#0969da; }
@media (prefers-color-scheme: dark) { :root { --bg:#0d1117; --fg:#e6edf3; --muted:#8d96a0; --line:#30363d; --card:#161b22; --action:#ff7b72; --warn:#d29922; --info:#58a6ff; } }
body { background:var(--bg); color:var(--fg); font-family:"Hiragino Sans","Noto Sans JP",system-ui,sans-serif; margin:0 auto; padding:16px 20px 48px; max-width:1280px; line-height:1.6; font-size:14px; }
h1 { font-size:20px; margin:0 0 4px; } h2 { font-size:17px; border-bottom:1px solid var(--line); padding-bottom:4px; margin-top:32px; }
h3,h4,h5,h6 { font-size:14px; margin:12px 0 4px; }
.meta { color:var(--muted); font-size:13px; }
.muted { color:var(--muted); } .note { color:var(--warn); font-size:12px; }
table { border-collapse:collapse; font-size:13px; } th,td { border:1px solid var(--line); padding:4px 8px; vertical-align:top; text-align:left; }
th { background:var(--card); white-space:nowrap; } td code, th code { white-space:nowrap; } .table-wrap { overflow-x:auto; margin:8px 0; }
.alerts li { margin:2px 0; } .lv { display:inline-block; min-width:3.5em; font-weight:bold; }
.lv-action { color:var(--action); } .lv-warn { color:var(--warn); } .lv-info { color:var(--info); }
details { border:1px solid var(--line); border-radius:6px; padding:6px 10px; margin:6px 0; background:var(--card); }
summary { cursor:pointer; font-weight:bold; } code { background:var(--card); padding:0 3px; border-radius:3px; }
pre { background:var(--card); padding:8px; overflow-x:auto; }
.task { margin:12px 0 20px; } .grid td { min-width:90px; white-space:nowrap; }
`;

/** §4-2 の7節を1つの HTML にする。JS なし・外部読み込みなし */
export function renderDashboardHtml(model: DashboardModel): string {
  const { snapshot } = model;
  const h: string[] = [];
  const counts = { action: 0, warn: 0, info: 0 };
  for (const a of model.alerts) counts[a.level]++;
  const summaryDates = model.summaries.map(s => s.file.date);
  const range = summaryDates.length > 0 ? `${summaryDates[summaryDates.length - 1]} 〜 ${summaryDates[0]}（${model.summaries.length} ファイル）` : '要約なし';

  // 1. 見出し
  h.push('<h1>定期実行のダッシュボード</h1>');
  h.push(`<p class="meta">生成 ${escapeHtml(formatJstFull(model.generatedAt))} JST／実行状況 ${
    snapshot ? `${escapeHtml(formatJstFull(snapshot.fetchedAt))} JST 時点` : `未取得（${escapeHtml(model.snapshotError ?? '理由不明')}）`
  }／要約 ${escapeHtml(range)}</p>`);

  // 2. 要確認
  h.push(`<h2>要確認（要対応 ${counts.action}・注意 ${counts.warn}・参考 ${counts.info}）</h2>`);
  if (model.alerts.length === 0) h.push('<p>なし</p>');
  else {
    h.push('<ul class="alerts">');
    for (const a of model.alerts) h.push(`<li><span class="lv lv-${a.level}">${LEVEL_LABEL[a.level]}</span> ${escapeHtml(a.text)}</li>`);
    h.push('</ul>');
  }

  // 3. 定期実行の一覧
  h.push('<h2>定期実行の一覧</h2>');
  if (!snapshot) h.push(`<p class="muted">実行状況は未取得（${escapeHtml(model.snapshotError ?? '理由不明')}）。スキル kura-routines-dashboard で取り直す</p>`);
  else {
    const targets = new Set(selectTargetTasks(snapshot.tasks, snapshot.fetchedAt).map(t => t.taskId));
    const latestByTask = new Map(model.latest.map(l => [l.task, l]));
    const tasks = [...snapshot.tasks].sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.taskId.localeCompare(b.taskId));
    h.push('<div class="table-wrap"><table><thead><tr><th>タスク</th><th>タイトル</th><th>予定</th><th>有効</th><th>次回</th><th>前回</th><th>前回の状態</th><th>前回の要約</th></tr></thead><tbody>');
    for (const t of tasks) {
      const l = latestByTask.get(t.taskId);
      h.push(`<tr><td><code>${escapeHtml(t.taskId)}</code></td><td>${escapeHtml(t.title ?? t.taskId)}</td><td>${escapeHtml(t.schedule ?? '—')}</td>`
        + `<td>${t.enabled ? '有効' : '<span class="muted">無効</span>'}</td><td>${t.nextRunAt ? escapeHtml(formatJst(t.nextRunAt)) : '—'}</td>`
        + `<td>${t.lastRunAt ? escapeHtml(formatJst(t.lastRunAt)) : '—'}</td><td>${escapeHtml(runsText(snapshot.runs[t.taskId], targets.has(t.taskId)))}</td>`
        + `<td>${l ? `${escapeHtml(l.file.date)} ${summaryLink(l.file)}` : (NO_SUMMARY_TASKS.includes(t.taskId) ? '<span class="muted">書かない</span>' : '—')}</td></tr>`);
    }
    h.push('</tbody></table></div>');
  }

  // 4. 直近の格子
  h.push(`<h2>直近${model.grid.dates.length}日の格子</h2>`);
  h.push('<p class="meta">✅ succeeded／❌ failed／⏸ needs_input／▶ running／■ stopped・not_connected／⤼ skipped（時刻は JST）</p>');
  h.push(`<div class="table-wrap"><table class="grid"><thead><tr><th>タスク</th>${model.grid.dates.map(d => `<th>${escapeHtml(d.slice(5))}</th>`).join('')}</tr></thead><tbody>`);
  for (const row of model.grid.rows) {
    h.push(`<tr><th><code>${escapeHtml(row.taskId)}</code></th>${row.cells.map(c => `<td>${renderCell(row.taskId, c)}</td>`).join('')}</tr>`);
  }
  h.push('</tbody></table></div>');

  // 5. 人間がすること・提案
  h.push('<h2>人間がすること・提案</h2>');
  if (model.latest.length === 0) h.push('<p class="muted">読み込み範囲に要約が無い</p>');
  for (const l of model.latest) {
    h.push(`<div class="task"><h3>${escapeHtml(l.task)} <span class="meta">${escapeHtml(l.file.date)} ${summaryLink(l.file)}</span></h3>`);
    if (l.referencedState === 'loaded' && l.referencedFile) h.push(`<p class="meta">前回の提案が有効: 本体は ${escapeHtml(l.referencedFile)} の節を出す</p>`);
    if (l.referencedState === 'out-of-range' && l.referencedFile) h.push(`<p class="note">提案の本体は ${escapeHtml(l.referencedFile)}（読み込み範囲の外）</p>`);
    if (l.sections.runTime) h.push(`<p class="meta">実行時刻: ${escapeHtml(l.sections.runTime)}</p>`);
    // 見出しに両方を含む節は human と proposals の両方に入るので、1回だけ出す
    const secs = [...l.sections.human, ...l.sections.proposals.filter(p => !l.sections.human.some(x => x.heading === p.heading && x.body === p.body))];
    if (secs.length === 0) h.push('<p class="muted">「人間がすること」「提案」の節は無い（本文は下の「要約の本文」）</p>');
    for (const s of secs) h.push(`<h4>${escapeHtml(s.heading)}</h4>\n${renderMarkdownSafe(s.body)}`);
    h.push('</div>');
  }

  // 6. 期日の行
  h.push('<h2>期日の行（pnpm todo:due）</h2>');
  if (!model.todo.ok) h.push(`<p class="muted">未取得（${escapeHtml(model.todo.error)}）</p>`);
  else {
    const todo = model.todo;
    h.push(`<p class="meta">today ${escapeHtml(todo.today)}${todo.holdsError ? `／凍結台帳を読めない: ${escapeHtml(todo.holdsError)}` : ''}</p>`);
    h.push('<div class="table-wrap"><table><thead><tr><th>一覧</th><th>件数</th><th>行の先頭</th></tr></thead><tbody>');
    for (const k of TODO_DUE_KEYS) {
      const heads = todo.heads[k];
      h.push(`<tr><td>${k}</td><td>${todo.counts[k]}</td><td>${heads.length > 0 ? heads.map(escapeHtml).join('<br>') : '<span class="muted">—</span>'}</td></tr>`);
    }
    h.push('</tbody></table></div>');
  }

  // git（要確認と同じ値の明細）
  h.push('<h2>git</h2>');
  if (!model.git.ok) h.push(`<p class="muted">未取得（${escapeHtml(model.git.error)}）</p>`);
  else {
    h.push(`<p>未 push ${model.git.ahead.length} 件（手元の origin/main との差・fetch はしていない）／作業ツリーの変更 ${model.git.dirtyCount} 件</p>`);
    if (model.git.ahead.length > 0) {
      h.push(`<ul>${model.git.ahead.map(c => `<li><code>${escapeHtml(c.hash)}</code> ${escapeHtml(formatJst(c.committedAt))} ${escapeHtml(c.subject)}</li>`).join('')}</ul>`);
    }
  }

  // 7. 要約の本文
  h.push('<h2>要約の本文</h2>');
  if (model.summaries.length === 0) h.push('<p class="muted">要約なし</p>');
  for (const s of model.summaries) {
    const tag = VARIANT_LABEL[s.file.variant] ? `（${VARIANT_LABEL[s.file.variant]}）` : '';
    h.push(`<details><summary>${escapeHtml(s.file.date)} ${escapeHtml(s.file.task)}${escapeHtml(tag)}</summary>\n<p>${summaryLink(s.file)}</p>\n${renderMarkdownSafe(s.markdown)}</details>`);
  }

  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>定期実行のダッシュボード ${escapeHtml(model.today)}</title>
<style>${STYLE}</style>
</head>
<body>
${h.join('\n')}
</body>
</html>
`;
}
