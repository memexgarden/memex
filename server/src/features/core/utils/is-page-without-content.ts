import type { PageEntity } from "@app/common/features/page-interactions/types";

/** Whether a stored page has only its metadata, because no copy of it could be obtained. */
export function isPageWithoutContent(page: object): boolean {
  const {
    html,
    html_ref: htmlRef,
    full_text: fullText,
    public_web_detection_evidence: evidence,
  } = page as Partial<PageEntity> & { html_ref?: unknown; full_text?: unknown };
  return (
    !html &&
    !htmlRef &&
    !fullText &&
    Array.isArray(evidence) &&
    evidence.some(({ type }) => type === "public-fetch-failed")
  );
}
