// TODO §3 カレンダーの期日の行を、自動で測ってよい型と人間の行に分ける（純関数だけ。ファイル・git・MCP は扱わない）
// 計画書: docs/IMPLEMENTATION_PLAN_AUTOMATION_STAGE1_READONLY_2026-12-20.md §5-1
// CLI は scripts/todo-due.mjs、テストは tests/todo-calendar.test.ts
import { createHash } from 'node:crypto';

export type RowType = 'judge' | 'rejudge' | 'send-record' | 'send-audit' | 'index-recheck' | 'human';
export type DateKind = 'on' | 'from' | 'wait' | 'recurring' | 'anytime' | 'done' | 'unknown';

export interface CalendarRow { line: number; dateCell: string; task: string; note: string }
/** date は YYYY-MM-DD（on・from のときだけ） */
export interface RowDate { kind: DateKind; date: string | null }
export interface DueRow extends CalendarRow { key: string; type: RowType; date: string }
export interface AwaitingRow extends DueRow { doneAt: string }
/** doneKeys は key → doneAt */
export interface CalendarState { doneKeys: ReadonlyMap<string, string>; seenKeys: ReadonlySet<string> }
export interface DueSelection {
  /** 今日測る自動の行（limit 件まで） */
  auto: DueRow[];
  /** 期日だが limit を超えて明日以降に回した自動の行 */
  deferred: DueRow[];
  /** 案を出した（mark 済み）が、まだ TODO に残っている期日の行＝記入待ち */
  awaiting: AwaitingRow[];
  /** 期日の人間の行のうち、まだ一度も要約に載せていないもの */
  humanNew: DueRow[];
  /** 期日の人間の行のうち、前に要約に載せたもの */
  humanCarried: DueRow[];
  unreadable: CalendarRow[];
  /** 凍結中の新規記事なのに TODO §3 に判定の行が無い slug（まだ要約に載せていない） */
  missingJudgeNew: string[];
  /** 同じく、前に要約に載せたもの */
  missingJudgeCarried: string[];
}
export interface HoldLike { slug?: string; slugs?: string[]; targetType?: string; releaseDate?: string }

const CALENDAR_HEADING = /^## 3\. カレンダー\s*$/;
const DAY_MS = 24 * 3600 * 1000;
/** MM-DD の年を前後に倒す境目（日数） */
const YEAR_FLIP_DAYS = 183;

/** `## 3. カレンダー` から次の `## ` までを返す。見出しが無ければ null */
export function extractCalendarSection(todoText: string): string | null {
  const range = calendarRange(todoText);
  if (!range) return null;
  return range.lines.slice(range.start, range.end).join('\n');
}

/** 見出しの次の行から次の `## ` の手前までの行番号の範囲（0始まり） */
function calendarRange(todoText: string): { lines: string[]; start: number; end: number } | null {
  if (!todoText) return null;
  const lines = todoText.split(/\r?\n/);
  const head = lines.findIndex(l => CALENDAR_HEADING.test(l));
  if (head < 0) return null;
  let end = lines.length;
  for (let i = head + 1; i < lines.length; i++) {
    if (lines[i].startsWith('## ')) { end = i; break; }
  }
  return { lines, start: head + 1, end };
}

/** 表の行のセルを分ける（先頭と末尾の | を落とす）。セルの中の `\|` は区切りにしない */
function splitCells(line: string): string[] {
  const body = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return body.split(/(?<!\\)\|/).map(c => c.trim());
}

/** 表の行（`|` で始まり、区切り行と見出し行を除く）を返す。line は TODO 全体の1始まりの行番号 */
export function parseCalendarRows(todoText: string): CalendarRow[] {
  const range = calendarRange(todoText);
  if (!range) return [];
  const rows: CalendarRow[] = [];
  for (let i = range.start; i < range.end; i++) {
    const raw = range.lines[i];
    if (!raw.trimStart().startsWith('|')) continue;
    const cells = splitCells(raw);
    // 区切り行（|---|---|）
    if (cells.every(c => /^:?-{3,}:?$/.test(c))) continue;
    // 見出し行
    if (cells[0] === '日付' && cells[1] === 'やること') continue;
    rows.push({ line: i + 1, dateCell: cells[0] ?? '', task: cells[1] ?? '', note: cells[2] ?? '' });
  }
  return rows;
}

function isValidDate(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function fmt(y: number, m: number, d: number): string {
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** today が YYYY-MM-DD の実在する日付か */
export function isIsoDate(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return !!m && isValidDate(Number(m[1]), Number(m[2]), Number(m[3]));
}

/** 日付欄を解く。today は JST の YYYY-MM-DD */
export function resolveRowDate(dateCell: string, today: string): RowDate {
  const cell = (dateCell ?? '').replace(/\*\*/g, '').trim();
  if (!cell) return { kind: 'unknown', date: null };
  if (cell.startsWith('✅')) return { kind: 'done', date: null };
  if (cell.startsWith('待ち')) return { kind: 'wait', date: null };
  if (/^毎[週日月]/.test(cell)) return { kind: 'recurring', date: null };
  if (cell.startsWith('いつでも')) return { kind: 'anytime', date: null };

  const full = /^(\d{4})-(\d{2})-(\d{2})(〜)?/.exec(cell);
  if (full) {
    const [y, m, d] = [Number(full[1]), Number(full[2]), Number(full[3])];
    if (!isValidDate(y, m, d)) return { kind: 'unknown', date: null };
    return { kind: full[4] ? 'from' : 'on', date: fmt(y, m, d) };
  }

  const short = /^(\d{2})-(\d{2})(〜)?/.exec(cell);
  if (short) {
    const [m, d] = [Number(short[1]), Number(short[2])];
    const baseYear = Number(today.slice(0, 4));
    // 年に関係なく存在しない日付（02-30 など）は unknown。02-29 は閏年で組めるかを年を決めた後に見る
    if (!isValidDate(2024, m, d)) return { kind: 'unknown', date: null };
    let year = baseYear;
    // 差の日数は Date.UTC で測る（閏年でない年の 02-29 は 03-01 に繰り上がるが、年を倒す判断には足りる）
    const diff = Math.round((Date.UTC(year, m - 1, d) - Date.parse(`${today}T00:00:00Z`)) / DAY_MS);
    if (diff > YEAR_FLIP_DAYS) year -= 1;
    else if (diff < -YEAR_FLIP_DAYS) year += 1;
    if (!isValidDate(year, m, d)) return { kind: 'unknown', date: null };
    return { kind: short[3] ? 'from' : 'on', date: fmt(year, m, d) };
  }

  return { kind: 'unknown', date: null };
}

/** 型の決め方（上から順に当て、最初に当たったもの）。スキルが TODO に足す決まった書き方にだけ当てる */
const TYPE_RULES: ReadonlyArray<{ type: RowType; test: (t: string) => boolean }> = [
  { type: 'human', test: t => /ユーザー(判断|確認|作業)/.test(t) },
  { type: 'send-audit', test: t => t.includes('`kura-content-improve` §9-5 の送客点検') },
  { type: 'send-record', test: t => t.includes('「送客の記録だけ」') },
  {
    type: 'index-recheck',
    test: t => t.includes('`kura-index-recover` の未登録の再確認') || t.includes('`kura-index-recover` の表示消失の取り直し'),
  },
  {
    type: 'rejudge',
    test: t => t.includes('入れ替えスキル §2') && /2週判定|早期判定/.test(t) && /確定する|取り直し/.test(t),
  },
  { type: 'judge', test: t => t.includes('入れ替えスキル §2') && /2週判定|早期判定/.test(t) },
];

/** やること欄から型を決める。当たらなければ 'human' */
export function classifyRow(task: string): RowType {
  const t = task ?? '';
  for (const rule of TYPE_RULES) {
    if (rule.test(t)) return rule.type;
  }
  return 'human';
}

/** 日付欄とやること欄の空白をつぶして連結した文字列の sha1 の先頭12桁 */
export function rowKey(row: Pick<CalendarRow, 'dateCell' | 'task'>): string {
  const squash = (s: string) => (s ?? '').replace(/\s+/g, '');
  return createHash('sha1').update(`${squash(row.dateCell)}|${squash(row.task)}`, 'utf8').digest('hex').slice(0, 12);
}

function holdSlugs(hold: HoldLike): string[] {
  const list = [hold.slug, ...(Array.isArray(hold.slugs) ? hold.slugs : [])];
  return list.filter((s): s is string => typeof s === 'string' && s.trim() !== '').map(s => s.trim());
}

/**
 * 凍結台帳の有効な新規記事の行（targetType が "new-article" で releaseDate > today）のうち、TODO §3 に判定の行が無い slug を返す。
 * 判定の行＝kind が done でなく、やること欄に `<slug>` か `<slug から -comparison を除いたもの>`（バッククォートつき）を含み、「判定」を含む行。
 * slug と slugs の両方を見る。holds が空・slug が空文字の行は無視する
 */
export function findMissingJudgeSlugs(holds: HoldLike[], rows: CalendarRow[], today: string): string[] {
  if (!Array.isArray(holds) || holds.length === 0) return [];
  const judgeTasks = rows
    .filter(r => resolveRowDate(r.dateCell, today).kind !== 'done' && !r.task.trim().startsWith('✅'))
    .map(r => r.task)
    .filter(t => t.includes('判定'));
  const missing = new Set<string>();
  for (const hold of holds) {
    if (hold?.targetType !== 'new-article') continue;
    if (typeof hold.releaseDate !== 'string' || !(hold.releaseDate > today)) continue;
    for (const slug of holdSlugs(hold)) {
      const short = slug.replace(/-comparison$/, '');
      const found = judgeTasks.some(t => t.includes(`\`${slug}\``) || t.includes(`\`${short}\``));
      if (!found) missing.add(slug);
    }
  }
  return [...missing].sort();
}

/** 期日（on・from で date <= today）の行を8つに分ける */
export function selectDue(
  rows: CalendarRow[],
  today: string,
  state: CalendarState,
  limit: number,
  holds: HoldLike[],
): DueSelection {
  const sel: DueSelection = {
    auto: [], deferred: [], awaiting: [], humanNew: [], humanCarried: [], unreadable: [],
    missingJudgeNew: [], missingJudgeCarried: [],
  };
  const autoCandidates: DueRow[] = [];
  for (const row of rows) {
    // やること欄の先頭の ✅ も、日付欄の ✅ と同じく済みとみなす
    if (row.task.trim().startsWith('✅')) continue;
    const rd = resolveRowDate(row.dateCell, today);
    if (rd.kind === 'unknown') {
      sel.unreadable.push(row);
      continue;
    }
    if (rd.kind !== 'on' && rd.kind !== 'from') continue;
    if (rd.date === null || rd.date > today) continue;
    const type = classifyRow(row.task);
    const due: DueRow = { ...row, key: rowKey(row), type, date: rd.date };
    if (type === 'human') {
      (state.seenKeys.has(due.key) ? sel.humanCarried : sel.humanNew).push(due);
      continue;
    }
    const doneAt = state.doneKeys.get(due.key);
    if (doneAt !== undefined) {
      sel.awaiting.push({ ...due, doneAt });
      continue;
    }
    autoCandidates.push(due);
  }
  autoCandidates.sort((a, b) => (a.date === b.date ? a.line - b.line : a.date < b.date ? -1 : 1));
  const n = Math.max(0, Math.floor(limit));
  sel.auto = autoCandidates.slice(0, n);
  sel.deferred = autoCandidates.slice(n);

  for (const slug of findMissingJudgeSlugs(holds, rows, today)) {
    (state.seenKeys.has(`missing:${slug}`) ? sel.missingJudgeCarried : sel.missingJudgeNew).push(slug);
  }
  return sel;
}

/** 通知を出す日か: auto・humanNew・missingJudgeNew のどれかが1件以上 */
export function shouldNotify(selection: DueSelection): boolean {
  return selection.auto.length > 0 || selection.humanNew.length > 0 || selection.missingJudgeNew.length > 0;
}
