import { normalizeUrl } from "@app/common/features/core/utils/url-utils/normalize";

/**
 * Tells one page from the next as the page load of the content script does. It
 * keeps the query, which holds the video on YouTube, and drops the parts that a
 * page changes while somebody reads.
 */
export function getPageAddress(pageWindow: Window): string {
  return normalizeUrl(pageWindow.location.href);
}

export function isOpenPage(url: string): boolean {
  return normalizeUrl(url) === getPageAddress(window);
}
