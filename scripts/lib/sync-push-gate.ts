// 商品データ同期の自動 push の判定（sync:push-gate）
//
// 責務:
//   ① origin/main より進んだコミットが「人間が見なくても push してよい商品データ同期」か判定する（G0〜G6）
//   ② 凍結中・未追跡の記事を update-products の対象から外す --file=/…/ の正規表現を作る
// 判定と文字列の組み立てだけを行い、git の操作・ファイルの読み込み・push はしない（CLI とタスクの責務）。
// 計画書: docs/IMPLEMENTATION_PLAN_MONDAY_ROUTINE_AUTOMATION_2026-12-20.md §5-1
// ⚠ Node ESM（--experimental-strip-types）で実行するため相対 import は拡張子 .ts を付ける。
import type { HoldsLookup } from './measurement-holds.ts';
import { parseFrontmatter } from './frontmatter.ts';

export interface ChangedFile {
  path: string;          // リポジトリ相対・区切りは '/'
  before: string | null; // origin/main の内容。新規ファイルは null
  after: string | null;  // HEAD の内容。削除は null
  deletedLines: number;  // git diff --numstat の削除行数
}

export interface GateInput {
  commits: Array<{ sha: string; subject: string }>; // origin/main..HEAD
  files: ChangedFile[];  // origin/main..HEAD の範囲全体で変わったファイル
  holds: HoldsLookup;    // loadHolds() の戻り値
  todoText: string;      // docs/TODO.md の全文
  today: string;         // JST の YYYY-MM-DD
}

export interface GateResult { ok: boolean; reasons: string[] }

export interface ArticleDiff {
  bodyChanged: boolean;
  changedTopLevelKeys: string[];
  titleCountOnly: boolean;
  descriptionCountOnly: boolean;
}

const ARTICLE_RE = /^src\/content\/articles\/(?:reviews\/)?[^/]+\.md$/;
const PRICE_HISTORY_RE = /^data\/price-history\/(?:reviews\/)?[^/]+\.jsonl$/;
const DELETED_HISTORY_PATH = 'data/deleted-products-history.jsonl';

// 値が変わってもよい最上位のキー（title・description は「N選」の N だけなら可）
const ALLOWED_KEYS = new Set(['products', 'updatedAt']);

export function isSyncSubject(subject: string): boolean {
  return /^商品データ更新 \d{4}-\d{2}-\d{2}$/.test(subject);
}

export function isAllowedSyncPath(path: string): boolean {
  return ARTICLE_RE.test(path) || PRICE_HISTORY_RE.test(path) || path === DELETED_HISTORY_PATH;
}

function isArticlePath(path: string): boolean {
  return ARTICLE_RE.test(path);
}

function isJsonlHistoryPath(path: string): boolean {
  return PRICE_HISTORY_RE.test(path) || path === DELETED_HISTORY_PATH;
}

/** 記事 .md・価格履歴 .jsonl の basename から拡張子を除く。それ以外は null */
export function slugOfPath(path: string): string | null {
  if (!ARTICLE_RE.test(path) && !PRICE_HISTORY_RE.test(path)) return null;
  const base = path.split('/').pop() ?? '';
  return base.replace(/\.(md|jsonl)$/, '');
}

/** 「N選」の N だけが違うか。数字＋選が両方に1か所だけあり、そこを除いて一致するときだけ true */
export function isCountOnlyChange(before: string, after: string): boolean {
  const re = /\d+選/g;
  const a = before.match(re) ?? [];
  const b = after.match(re) ?? [];
  if (a.length !== 1 || b.length !== 1) return false;
  return before.replace(re, '#選') === after.replace(re, '#選');
}

function stableJson(value: unknown): string {
  return JSON.stringify(value) ?? 'undefined';
}

/** frontmatter と本文の差を取る。どちらかの YAML を解析できなければ null */
export function diffArticle(before: string, after: string): ArticleDiff | null {
  const a = parseFrontmatter(before);
  const b = parseFrontmatter(after);
  if (!a || !b) return null;
  if (typeof a.data !== 'object' || typeof b.data !== 'object' || Array.isArray(a.data) || Array.isArray(b.data)) return null;

  const keys = new Set([...Object.keys(a.data), ...Object.keys(b.data)]);
  const changedTopLevelKeys = [...keys]
    .filter(key => stableJson(a.data[key]) !== stableJson(b.data[key]))
    .sort();

  const countOnly = (key: string): boolean => {
    const x = a.data[key];
    const y = b.data[key];
    // 片方だけにある・文字列でない → 件数だけの変更ではない
    if (typeof x !== 'string' || typeof y !== 'string') return false;
    return isCountOnlyChange(x, y);
  };

  return {
    bodyChanged: a.body !== b.body,
    changedTopLevelKeys,
    titleCountOnly: countOnly('title'),
    descriptionCountOnly: countOnly('description'),
  };
}

/** push 前チェック mod の banDayNotes と同じ読み方で、今日の禁止日の区間を返す */
export function bannedDayNotes(todoText: string, today: string): string[] {
  const mmdd = today.slice(5);
  const notes: string[] = [];
  for (const line of todoText.split('\n')) {
    const at = line.indexOf('禁止日');
    if (at < 0 || (line.split('|')[1] ?? '').includes('✅')) continue;

    const segment = (line.slice(at).split('|')[0] ?? '').trim();
    const dates: string[] = segment.match(/\b\d{2}-\d{2}\b/g) ?? [];
    if (dates.includes(mmdd)) notes.push(segment.slice(0, 80));
  }
  return notes;
}

// 英数字・_・- 以外の1文字を文字クラス [x] で囲んで、バックスラッシュを使わずにエスケープする。
// pnpm のスクリプト経由（Windows）で引数を渡すとバックスラッシュが二重になり、\.md が効かなくなるため（2026-12-20 の受入確認で判明）。
// 文字クラスの中でも意味を持つ ] \ ^ を含む slug は想定しないので例外にする。
function escapeRegExpNoBackslash(value: string): string {
  if (/[\]\\^]/.test(value)) throw new Error(`slug に使えない文字がある: ${value}`);
  return value.replace(/[^A-Za-z0-9_-]/g, ch => `[${ch}]`);
}

/** 凍結中 ∪ 未追跡の slug を外す --file=/…/ の文字列。0本なら null。出力にバックスラッシュを含めない */
export function buildExcludeFilter(excludedSlugs: Iterable<string>): string | null {
  const slugs = [...new Set([...excludedSlugs].filter(Boolean))].sort();
  if (slugs.length === 0) return null;
  return `/^(?!(?:${slugs.map(escapeRegExpNoBackslash).join('|')})(?:[.]md)?$)/`;
}

export function evaluateSyncPush(input: GateInput): GateResult {
  const reasons: string[] = [];
  const { commits, files, holds, todoText, today } = input;

  // G0: 台帳と TODO が読めること
  if (!holds.available) reasons.push('G0: 凍結台帳を読めない（凍結を判定できない）');
  if (!todoText || todoText.trim() === '') reasons.push('G0: docs/TODO.md を読めない（禁止日を判定できない）');

  // G1: コミットが1件以上・全件が同期の件名
  if (commits.length === 0) {
    reasons.push('G1: origin/main より進んだコミットが無い');
  } else {
    for (const c of commits) {
      if (!isSyncSubject(c.subject)) reasons.push(`G1: 同期以外のコミット ${c.sha.slice(0, 8)}「${c.subject}」`);
    }
  }

  for (const f of files) {
    // G2: 許可された範囲のファイルだけ
    if (!isAllowedSyncPath(f.path)) {
      reasons.push(`G2: 同期の範囲外のファイル ${f.path}`);
      continue;
    }

    // G4: 凍結中の記事・その価格履歴が入っていない
    const slug = slugOfPath(f.path);
    if (slug && holds.frozenSlugs.has(slug)) reasons.push(`G4: 凍結中の記事のファイル ${f.path}`);

    // G3: 記事は products・updatedAt と件数だけの title/description の変更に限る
    if (isArticlePath(f.path)) {
      if (f.before === null) { reasons.push(`G3: 新規の記事 ${f.path}`); continue; }
      if (f.after === null) { reasons.push(`G3: 記事の削除 ${f.path}`); continue; }
      const diff = diffArticle(f.before, f.after);
      if (!diff) { reasons.push(`G3: frontmatter を解析できない ${f.path}`); continue; }
      if (diff.bodyChanged) reasons.push(`G3: 本文の変更 ${f.path}`);
      for (const key of diff.changedTopLevelKeys) {
        if (ALLOWED_KEYS.has(key)) continue;
        if (key === 'title' && diff.titleCountOnly) continue;
        if (key === 'description' && diff.descriptionCountOnly) continue;
        reasons.push(`G3: 許可されないキーの変更 ${key}（${f.path}）`);
      }
    }

    // G6: 履歴は追記だけ
    if (isJsonlHistoryPath(f.path)) {
      if (f.after === null) reasons.push(`G6: 履歴ファイルの削除 ${f.path}`);
      else if (f.deletedLines !== 0) reasons.push(`G6: 履歴の行の削除 ${f.deletedLines} 行（${f.path}）`);
    }
  }

  // G5: 今日が禁止日でない
  for (const note of bannedDayNotes(todoText ?? '', today)) {
    reasons.push(`G5: 今日はデプロイ禁止日の可能性（TODO: ${note}）`);
  }

  return { ok: reasons.length === 0, reasons };
}
