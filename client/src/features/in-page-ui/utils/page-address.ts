import { getContentIdForUrl } from "@app/common/features/core/utils/content/content-entity-utils";
import { normalizeUrl } from "@app/common/features/core/utils/url-utils/normalize";

const stripIgnoredHash = (url: string): string =>
  normalizeUrl(url).includes("#") ? url : (url.split("#")[0] ?? url);

/**
 * Identifies the open page for queued standby and lazy-surface actions.
 * Preserves fragments that `normalizeUrl` keeps (Gmail, Telegram), strips
 * ignored fragments (including on LinkedIn posts), and matches canonical
 * aliases such as X `/i/status/<id>` and `/<user>/status/<id>` via
 * `getContentIdForUrl`.
 */
export function getPageAddress(pageWindow: Window): string {
  return getContentIdForUrl(stripIgnoredHash(pageWindow.location.href));
}

export function isOpenPage(url: string): boolean {
  const current = window.location.href;
  return (
    normalizeUrl(url) === normalizeUrl(current) ||
    getContentIdForUrl(stripIgnoredHash(url)) ===
      getContentIdForUrl(stripIgnoredHash(current))
  );
}
