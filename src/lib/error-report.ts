// 記事末の「誤りを報告する」導線（計画書 IMPLEMENTATION_PLAN_ERROR_REPORT_LINK_2026-12-15.md）。
// リンク先は /contact/#report=<記事ID>。フラグメントなのでサーバー・Formspree に送られず、
// お問い合わせページがこれを読んで関連ページURLと件名を事前入力する。DOM には触れない。
import { url } from "./site";

// 記事 ID の形（reviews/ 配下の1階層を含む）
const ARTICLE_ID_RE = /^[a-z0-9-]+(?:\/[a-z0-9-]+)?$/;
const HASH_PREFIX = "#report=";

export const ERROR_REPORT_SUBJECT = "記事内容の誤りの報告";
export const ERROR_REPORT_PLACEHOLDER =
  "どの商品・どの箇所が、どう違っていたかをお書きください（価格は日々変わるため、価格の違いはご連絡不要です）";

/** 記事末のリンク先。形の合わない ID（空文字を含む）は事前入力なしの /contact/ にする */
export function errorReportHref(articleId: string): string {
  if (!ARTICLE_ID_RE.test(articleId)) return url("/contact");
  return url(`/contact${HASH_PREFIX}${articleId}`);
}

/** location.hash から記事 ID を取り出す。該当しなければ null（空文字・別のハッシュ・不正な形） */
export function parseReportHash(hash: string): string | null {
  if (!hash.startsWith(HASH_PREFIX)) return null;
  const id = hash.slice(HASH_PREFIX.length);
  return ARTICLE_ID_RE.test(id) ? id : null;
}

/** 事前入力する値。対象外なら null */
export function buildErrorReportPrefill(
  hash: string,
  origin: string
): { pageUrl: string; subject: string; placeholder: string } | null {
  const id = parseReportHash(hash);
  if (id === null) return null;
  return {
    pageUrl: `${origin}${url(`/articles/${id}`)}`,
    subject: ERROR_REPORT_SUBJECT,
    placeholder: ERROR_REPORT_PLACEHOLDER,
  };
}
