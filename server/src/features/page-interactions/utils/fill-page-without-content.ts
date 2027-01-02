import { withForcedRetryProcessing } from "../../core/utils/with-forced-retry-processing";
import { isPageWithoutContent } from "../../core/utils/is-page-without-content";
import type { SaveContentInputInternal } from "../logic/types";
import type { SavedPage } from "./find-reusable-saved-page";
import { getPreferredNumber } from "./get-preferred-number";
import { getPreferredString } from "./get-preferred-string";
import type { PageEntity } from "./save-content-entity-shared";

/**
 * Puts a new copy of a page into the item that was saved without its content.
 * The item stays the personal copy of the user: the ID of a shared page would
 * make a second item without the notes and tags of the first.
 */
export function fillPageWithoutContent(
  payload: SaveContentInputInternal,
  storedPage: SavedPage | null,
): SaveContentInputInternal {
  const { data } = payload;
  if (
    !storedPage ||
    !isPageWithoutContent(storedPage) ||
    (data.type !== "web" && data.type !== "substack") ||
    !data.html
  ) {
    return payload;
  }
  const page = data as Partial<PageEntity>;
  const { public_web_detection_evidence: failedFetch = [] } =
    storedPage as PageEntity;
  // The item is already processed, but without its content.
  return withForcedRetryProcessing({
    ...payload,
    fillsPageWithoutContent: true,
    data: {
      ...page,
      id: storedPage.id,
      type: "web",
      title: getPreferredString(page.title, storedPage.title),
      description: getPreferredString(page.description, storedPage.description),
      image_url: getPreferredString(page.image_url, storedPage.image_url),
      favicon_url: getPreferredString(page.favicon_url, storedPage.favicon_url),
      published_at: getPreferredNumber(
        page.published_at,
        storedPage.published_at,
      ),
      public_web_scope: "user-scoped-web",
      // The failed fetch is the reason for the personal copy.
      public_web_detection_evidence: [
        ...(page.public_web_detection_evidence ?? []),
        ...failedFetch,
      ],
    } satisfies Partial<PageEntity>,
  });
}
