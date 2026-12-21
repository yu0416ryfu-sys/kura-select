// 定期実行の実行状況・要約・期日の行・未 push を1枚の HTML にまとめる CLI（routines:dashboard）
//
// 使い方:
//   pnpm routines:dashboard                    # 直近7日の格子・14日の要約で reports/auto/dashboard.html を作る
//   pnpm routines:dashboard -- --days=14       # 格子の日数（1〜31）
//   pnpm routines:dashboard -- --summary-days=30
//   pnpm routines:dashboard -- --no-todo       # todo:due を呼ばない
// 読むもの: reports/auto/task-runs.json（任意・スキル kura-routines-dashboard が書く）・reports/auto/*.md・git・pnpm todo:due の標準出力
// 書くもの: reports/auto/dashboard.html だけ（git fetch もしない・todo:due に --mark を付けない）
// 解釈はすべて scripts/lib/routines-dashboard.ts の純関数（テストは tests/routines-dashboard.test.ts）。ここは spawn・読み書き・引数だけ。
// 終了コード: 0＝書けた（要対応があっても0）／1＝書けない／2＝引数の形が違う
// 計画書: docs/IMPLEMENTATION_PLAN_ROUTINES_DASHBOARD_2026-12-21.md §5-2
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import { toJstDate } from './lib/google-search-status.ts';
import {
  buildRunGrid,
  collectAlerts,
  filterSummaries,
  formatJst,
  parseGitLog,
  parseGitStatus,
  parseSnapshot,
  parseTodoDue,
  pickLatestSummaries,
  renderDashboardHtml,
} from './lib/routines-dashboard.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const AUTO_DIR = path.join(ROOT, 'reports/auto');
const SNAPSHOT_PATH = path.join(AUTO_DIR, 'task-runs.json');
const OUT_PATH = path.join(AUTO_DIR, 'dashboard.html');

function fail(message) {
  console.error(message);
  process.exit(2);
}

function parseIntArg(name, value, min, max) {
  const n = Number(value);
  if (value === undefined || value === '' || !Number.isInteger(n) || n < min || n > max) fail(`--${name} は ${min}〜${max} の整数: ${value}`);
  return n;
}

function parseArgs(argv) {
  const args = { days: 7, summaryDays: 14, noTodo: false };
  for (const a of argv) {
    if (a === '--') continue;
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(a);
    if (!m) fail(`引数を解釈できない: ${a}`);
    const [, name, value] = m;
    if (name === 'days') args.days = parseIntArg(name, value, 1, 31);
    else if (name === 'summary-days') args.summaryDays = parseIntArg(name, value, 1, 90);
    else if (name === 'no-todo' && value === undefined) args.noTodo = true;
    else fail(`知らない引数: ${a}`);
  }
  return args;
}

function loadSnapshot() {
  if (!existsSync(SNAPSHOT_PATH)) return { snapshot: null, error: 'task-runs.json が無い' };
  try {
    return parseSnapshot(JSON.parse(readFileSync(SNAPSHOT_PATH, 'utf8')));
  } catch (e) {
    return { snapshot: null, error: `task-runs.json を読めない: ${e.message}` };
  }
}

function firstLine(text) {
  return String(text ?? '').split(/\r?\n/).find(l => l.trim() !== '')?.trim() || '理由不明';
}

function loadGit() {
  const log = spawnSync('git', ['log', 'origin/main..HEAD', '--format=%h%x09%cI%x09%s'], { cwd: ROOT, encoding: 'utf8' });
  const status = spawnSync('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: ROOT, encoding: 'utf8' });
  if (log.status !== 0) return { ok: false, error: firstLine(log.stderr ?? log.error?.message) };
  if (status.status !== 0) return { ok: false, error: firstLine(status.stderr ?? status.error?.message) };
  const parsed = parseGitLog(log.stdout);
  if (!parsed.ok) return parsed;
  return { ok: true, ahead: parsed.ahead, dirtyCount: parseGitStatus(status.stdout) };
}

function loadTodo(noTodo) {
  if (noTodo) return { ok: false, skipped: true, error: '--no-todo' };
  const r = spawnSync(process.execPath, ['--experimental-strip-types', 'scripts/todo-due.mjs'], { cwd: ROOT, encoding: 'utf8' });
  return parseTodoDue(r.stdout ?? '', r.status);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const now = new Date().toISOString();
  const today = toJstDate(now);

  const { snapshot, error: snapshotError } = loadSnapshot();

  const files = existsSync(AUTO_DIR) ? readdirSync(AUTO_DIR) : [];
  const summaryFiles = filterSummaries(files, today, args.summaryDays);
  const summaries = summaryFiles.map(file => ({ file, markdown: readFileSync(path.join(AUTO_DIR, file.fileName), 'utf8') }));
  const latest = pickLatestSummaries(summaries);

  const git = loadGit();
  const todo = loadTodo(args.noTodo);

  const alerts = collectAlerts({ snapshot, snapshotError, now, today, git, todo });
  const grid = buildRunGrid(snapshot, summaryFiles, today, args.days);
  const html = renderDashboardHtml({ generatedAt: now, today, snapshot, snapshotError, alerts, grid, latest, summaries, git, todo });

  try {
    mkdirSync(AUTO_DIR, { recursive: true });
    writeFileSync(OUT_PATH, html, 'utf8');
  } catch (e) {
    console.error(`dashboard.html を書けない: ${e.message}`);
    process.exit(1);
  }

  const n = level => alerts.filter(a => a.level === level).length;
  const fetched = snapshot ? `${formatJst(snapshot.fetchedAt)} 時点` : '未取得';
  console.log(`dashboard: reports/auto/dashboard.html（要対応 ${n('action')}・注意 ${n('warn')}・参考 ${n('info')}／実行状況 ${fetched}）`);
}

main();
