// 商品データ同期の自動 push の判定 CLI（sync:push-gate）
//
// 使い方:
//   pnpm sync:push-gate -- --prepare   # 凍結中・未追跡の記事を外す --file=/…/ の絞り込みを JSON で出す
//   pnpm sync:push-gate                # origin/main..HEAD が人間が見ずに push してよい同期か判定する
//
// どちらもネットワークに出ない（git fetch は定期実行のタスク C がする）。何も書き換えない。
// 判定は scripts/lib/sync-push-gate.ts の純関数（テストは tests/sync-push-gate.test.ts）。ここは読み込みと出力だけ。
// 終了コード: --prepare は 0＝成功／2＝台帳が読めない・git の失敗
//             判定は 0＝PASS／1＝BLOCK／2＝git の失敗など判定できない（呼び出し側は 2 も BLOCK として扱う）
// 計画書: docs/IMPLEMENTATION_PLAN_MONDAY_ROUTINE_AUTOMATION_2026-12-20.md §5-2
import { execFileSync } from 'child_process';
import { existsSync, readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { loadHolds, todayJst } from './lib/measurement-holds.ts';
import { buildExcludeFilter, evaluateSyncPush, slugOfPath } from './lib/sync-push-gate.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const HOLDS_PATH = path.join(ROOT, 'data/measurement-holds.json');
const TODO_PATH = path.join(ROOT, 'docs/TODO.md');

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
}

// 無いファイル（新規・削除）は null。それ以外の失敗は例外のまま上げる
function gitShowOrNull(rev, filePath) {
  try {
    return execFileSync('git', ['show', `${rev}:${filePath}`], {
      cwd: ROOT,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    const stderr = String(e?.stderr ?? '');
    if (/does not exist|exists on disk, but not in/.test(stderr)) return null;
    throw e;
  }
}

function lines(text) {
  return text.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
}

function prepare() {
  const today = todayJst();
  const holds = loadHolds(HOLDS_PATH, today);
  if (!holds.available) {
    console.error('凍結台帳（data/measurement-holds.json）を読めない');
    process.exit(2);
  }

  let untrackedSlugs;
  let frozenHistoryPaths;
  try {
    untrackedSlugs = lines(git(['ls-files', '--others', '--exclude-standard', 'src/content/articles']))
      .filter(p => p.endsWith('.md'))
      .map(p => slugOfPath(p))
      .filter(Boolean);
    frozenHistoryPaths = lines(git(['ls-files', 'data/price-history']))
      .filter(p => {
        const slug = slugOfPath(p);
        return slug !== null && holds.frozenSlugs.has(slug);
      });
  } catch (e) {
    console.error(`git の実行に失敗: ${e?.message ?? e}`);
    process.exit(2);
  }

  const frozenSlugs = [...holds.frozenSlugs].sort();
  untrackedSlugs = [...new Set(untrackedSlugs)].sort();
  const filter = buildExcludeFilter([...frozenSlugs, ...untrackedSlugs]);
  console.log(JSON.stringify({ filter, frozenSlugs, untrackedSlugs, frozenHistoryPaths }, null, 2));
}

function judge() {
  let commits;
  let files;
  try {
    const shas = lines(git(['rev-list', '--reverse', 'origin/main..HEAD']));
    commits = shas.map(sha => ({ sha, subject: git(['log', '-1', '--format=%s', sha]).trim() }));

    // --no-renames: 名前の変更を「削除＋新規」として出させ、G3・G6 で止める
    files = lines(git(['diff', '--numstat', '--no-renames', 'origin/main', 'HEAD'])).map(line => {
      const [, deleted, ...rest] = line.split('\t');
      const filePath = rest.join('\t');
      return {
        path: filePath,
        before: gitShowOrNull('origin/main', filePath),
        after: gitShowOrNull('HEAD', filePath),
        // バイナリは '-'。追記だけと言えないので削除ありとみなす
        deletedLines: deleted === '-' ? Number.POSITIVE_INFINITY : Number(deleted),
      };
    });
  } catch (e) {
    console.log('BLOCK');
    console.log(`判定できない（git の失敗）: ${e?.message ?? e}`);
    process.exit(2);
  }

  const today = todayJst();
  const holds = loadHolds(HOLDS_PATH, today);
  const todoText = existsSync(TODO_PATH) ? readFileSync(TODO_PATH, 'utf8') : '';
  const result = evaluateSyncPush({ commits, files, holds, todoText, today });

  console.log(result.ok ? 'PASS' : 'BLOCK');
  for (const reason of result.reasons) console.log(reason);
  process.exit(result.ok ? 0 : 1);
}

if (process.argv.includes('--prepare')) prepare();
else judge();
