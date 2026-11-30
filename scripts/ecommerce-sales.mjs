// EC モール（楽天・Amazon・Yahoo!ショッピング）の大型セール台帳と、窓の重なりを出す CLI
//
// 使い方:
//   pnpm sales-calendar                                    # 台帳の範囲と、成果ログの週・直近28日との重なり
//   pnpm sales-calendar -- --window=2026-11-23:2026-11-29  # 任意の窓（複数可）
//   pnpm sales-calendar -- --as-of=2026-11-30              # 「今日」（JST）を差し替える
//
// 台帳は data/ecommerce-sales.json（手で編集）。扱いは CLAUDE.md §5.0.2 ルール7:
// 大型セール＝管理画面の CVR・EPC・報酬・発生件数の正規化しない前週比は暫定 / 定例セール＝注記 / 範囲外＝確認できず
import {
  findSaleOverlaps,
  formatSaleOverlap,
  lastFullWeek,
  readSalesLedger,
  salesVerdict,
} from './lib/ecommerce-sales.ts';
import { toJstDate } from './lib/google-search-status.ts';

function addDays(date, delta) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

function parseArgs(argv) {
  const options = { windows: [], asOf: toJstDate(new Date().toISOString()) };
  for (const arg of argv) {
    if (arg.startsWith('--window=')) {
      const [start, end] = arg.slice('--window='.length).split(':');
      if (!start || !end) throw new Error(`--window は START:END で指定してください: ${arg}`);
      options.windows.push({ label: '指定', start, end });
    } else if (arg.startsWith('--as-of=')) options.asOf = arg.slice('--as-of='.length);
    else if (arg !== '--') throw new Error(`不明な引数: ${arg}`);
  }
  return options;
}

function printWindow(ledger, window) {
  const overlaps = findSaleOverlaps(ledger.sales, window);
  const verdict = salesVerdict(overlaps, window, { from: ledger.coveredFrom, through: ledger.coveredThrough });
  console.log(`- ${window.label}（${window.start}〜${window.end}）: ${verdict}`);
  for (const o of overlaps) console.log(`    ・${formatSaleOverlap(o)}`);
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const result = readSalesLedger();
  if (!result.available) {
    console.error(`❌ ${result.error}`);
    process.exitCode = 1;
    return;
  }
  const { ledger } = result;
  console.log(`台帳の範囲: ${ledger.coveredFrom}〜${ledger.coveredThrough}（${ledger.sales.length} 件）\n`);

  const windows =
    options.windows.length > 0
      ? options.windows
      : [
          { label: '成果ログの週', ...lastFullWeek(options.asOf) },
          { label: '直近28日', start: addDays(options.asOf, -28), end: addDays(options.asOf, -1) },
        ];
  for (const w of windows) printWindow(ledger, w);
  console.log(
    '\n扱い: 暫定＝管理画面の CVR・EPC・報酬・発生件数の正規化しない前週比を施策の効果・異常として読まない / ' +
      '注記＝読んでよいが理由にセール名と日付を書く / 確認できず・台帳未確認の日あり＝台帳を月曜の成果ログ記入で進める（CLAUDE.md §5.0.2 ルール7）',
  );
}

try {
  main();
} catch (error) {
  console.error(`❌ ${error.message}`);
  process.exitCode = 1;
}
