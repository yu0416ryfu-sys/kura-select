// TODO §3 カレンダーの今日が期日の行を、自動で測れる型と人間の行に分けて出す CLI（todo:due）
//
// 使い方:
//   pnpm todo:due [-- --today=YYYY-MM-DD] [--limit=3] [--state=<パス>]   # 振り分けを JSON で標準出力に出す（読むだけ）
//   pnpm todo:due -- --mark=<key> --type=<型>                            # 案を出した行を状態ファイルに記録する
//   pnpm todo:due -- --mark-seen                                         # その時点の humanNew と missingJudgeNew を「載せた」に記録する
//
// 読むもの: docs/TODO.md・data/measurement-holds.json・状態ファイル（既定 reports/auto/calendar-done.json）
// 書くもの: --mark・--mark-seen のときの状態ファイルだけ（reports/ は gitignore 済み）
// 判定は scripts/lib/todo-calendar.ts の純関数（テストは tests/todo-calendar.test.ts）。ここは読み込みと出力だけ。
// 終了コード: 0＝成功／2＝docs/TODO.md が無い・カレンダーの見出しが無い・引数の形が違う
// 計画書: docs/IMPLEMENTATION_PLAN_AUTOMATION_STAGE1_READONLY_2026-12-20.md §5-2
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { toJstDate } from './lib/google-search-status.ts';
import {
  extractCalendarSection,
  isIsoDate,
  parseCalendarRows,
  selectDue,
  shouldNotify,
} from './lib/todo-calendar.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const TODO_PATH = path.join(ROOT, 'docs/TODO.md');
const HOLDS_PATH = path.join(ROOT, 'data/measurement-holds.json');
const DEFAULT_STATE_PATH = path.join(ROOT, 'reports/auto/calendar-done.json');
const ROW_TYPES = ['judge', 'rejudge', 'send-record', 'send-audit', 'index-recheck'];

function fail(message) {
  console.error(message);
  process.exit(2);
}

function parseArgs(argv) {
  const args = { today: null, limit: 3, state: DEFAULT_STATE_PATH, mark: null, type: null, markSeen: false };
  for (const a of argv) {
    if (a === '--') continue;
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(a);
    if (!m) fail(`引数を解釈できない: ${a}`);
    const [, name, value] = m;
    if (name === 'today') args.today = value ?? '';
    else if (name === 'limit') {
      const n = Number(value);
      if (!Number.isInteger(n) || n < 0) fail(`--limit は0以上の整数: ${value}`);
      args.limit = n;
    } else if (name === 'state') {
      if (!value) fail('--state にパスが無い');
      args.state = path.resolve(process.cwd(), value);
    } else if (name === 'mark') args.mark = value ?? '';
    else if (name === 'type') args.type = value ?? '';
    else if (name === 'mark-seen') args.markSeen = true;
    else fail(`知らない引数: --${name}`);
  }
  if (args.today !== null && !isIsoDate(args.today)) fail(`--today は YYYY-MM-DD: ${args.today}`);
  if (args.mark !== null) {
    if (!/^[0-9a-f]{12}$/.test(args.mark)) fail(`--mark は12桁の key: ${args.mark}`);
    if (!ROW_TYPES.includes(args.type)) fail(`--type は ${ROW_TYPES.join('・')} のどれか: ${args.type}`);
  }
  if (args.mark !== null && args.markSeen) fail('--mark と --mark-seen は同時に使えない');
  return args;
}

/** 状態ファイルを読む。無ければ空。keys・seen が無ければ空とみなす */
function loadState(statePath) {
  if (!existsSync(statePath)) return { keys: {}, seen: {} };
  let json;
  try {
    json = JSON.parse(readFileSync(statePath, 'utf8'));
  } catch (e) {
    fail(`状態ファイルを読めない（${statePath}）: ${e.message}`);
  }
  const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  return { ...obj(json), keys: obj(json?.keys), seen: obj(json?.seen) };
}

function saveState(statePath, state) {
  mkdirSync(path.dirname(statePath), { recursive: true });
  writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
}

/** 凍結台帳の holds を読む。読めなければ holds は空にして理由を返す（黙って「欠けなし」にしない） */
function loadHoldsLoose() {
  try {
    const json = JSON.parse(readFileSync(HOLDS_PATH, 'utf8'));
    const holds = Array.isArray(json) ? json : json?.holds;
    if (!Array.isArray(holds)) return { holds: [], holdsError: 'holds の配列が無い' };
    return { holds, holdsError: null };
  } catch (e) {
    return { holds: [], holdsError: `data/measurement-holds.json を読めない: ${e.message}` };
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const today = args.today ?? toJstDate(new Date().toISOString());
  const state = loadState(args.state);

  // --mark は TODO を読まずに記録だけする（既にあれば上書きしない）
  if (args.mark !== null) {
    if (!state.keys[args.mark]) state.keys[args.mark] = { doneAt: today, type: args.type };
    saveState(args.state, state);
    console.log(JSON.stringify({ marked: args.mark, entry: state.keys[args.mark] }));
    return;
  }

  if (!existsSync(TODO_PATH)) fail('docs/TODO.md が無い');
  const todoText = readFileSync(TODO_PATH, 'utf8');
  if (extractCalendarSection(todoText) === null) fail('docs/TODO.md に「## 3. カレンダー」の見出しが無い');

  const { holds, holdsError } = loadHoldsLoose();
  const calendarState = {
    doneKeys: new Map(Object.entries(state.keys).map(([k, v]) => [k, String(v?.doneAt ?? '')])),
    seenKeys: new Set(Object.keys(state.seen)),
  };
  const selection = selectDue(parseCalendarRows(todoText), today, calendarState, args.limit, holds);

  if (args.markSeen) {
    const added = [];
    for (const r of selection.humanNew) {
      if (!state.seen[r.key]) { state.seen[r.key] = today; added.push(r.key); }
    }
    for (const slug of selection.missingJudgeNew) {
      const key = `missing:${slug}`;
      if (!state.seen[key]) { state.seen[key] = today; added.push(key); }
    }
    saveState(args.state, state);
    console.log(JSON.stringify({ seenAdded: added }));
    return;
  }

  console.log(JSON.stringify({ today, notify: shouldNotify(selection), ...selection, holdsError }, null, 2));
}

main();
