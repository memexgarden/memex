import { PROTOCOL_PATTERN } from "@app/common/features/core/utils/url-utils/normalize";
import { getPageIdentity, isSameSiteUrl } from "./page-scope";
import {
  isOwnSiteExternalId,
  reject,
  requireObject,
  requireString,
} from "./scoped-module-sanitizers";
import type { ResolvedMobileSidebarPageScope } from "../../types";

/** The library item of the page's own site that the page asks about. */
export function readLibraryLookup(
  scope: ResolvedMobileSidebarPageScope,
  params: unknown,
): { externalId: string; normalizedUrl?: string } {
  const request = requireObject(params, "params");
  const externalId = requireString(request.externalId, "externalId");
  if (request.normalizedUrl == null) {
    if (!isOwnSiteExternalId(externalId, scope.pageUrl)) {
      reject("an item of another site");
    }
    return { externalId };
  }
  const normalizedUrl = requireString(request.normalizedUrl, "normalizedUrl");
  const url = PROTOCOL_PATTERN.test(normalizedUrl)
    ? normalizedUrl
    : `https://${normalizedUrl}`;
  if (!isSameSiteUrl(url, scope.pageUrl)) {
    reject("the URL is not of this site");
  }
  // The id is derived here, so the page cannot ask about others.
  const identity = getPageIdentity(url);
  if (!identity) {
    reject("this URL");
  }
  return { externalId: identity.externalId, normalizedUrl };
}
