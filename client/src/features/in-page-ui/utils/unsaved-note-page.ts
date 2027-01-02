import { getContentIdForUrl } from "@app/common/features/core/utils/content/content-entity-utils";
import { normalizeUrl } from "@app/common/features/core/utils/url-utils/normalize";
import type { SaveContentUnsavedReference } from "@app/common/features/page-interactions/handlers/types";

/** The local copy of a note that the server has not confirmed yet. */
export interface UnsavedNote {
  noteEntity: { user_id?: string | null };
  targetContentId: string;
  /** Copies of older versions can have none. */
  unsavedReferences: SaveContentUnsavedReference[] | null;
  /** The page of a note on a page that was saved before. */
  targetPage?: { url?: string; externalId?: string };
}

type PageAddress = { url?: unknown; external_id?: unknown };

/**
 * Whether the page with this address can have the note, with its Retry button.
 * A note without the address of its page can be on every page.
 */
export function canPageHaveUnsavedNote(
  { targetContentId, unsavedReferences, targetPage }: UnsavedNote,
  pageUrl: string,
): boolean {
  const reference = unsavedReferences?.find(
    ({ clientReferenceId, entity }) =>
      entity &&
      entity.type !== "selector" &&
      (clientReferenceId === targetContentId || entity.id === targetContentId),
  )?.entity as PageAddress | undefined;
  const target: PageAddress = {
    url: reference?.url ?? targetPage?.url,
    external_id: reference?.external_id ?? targetPage?.externalId,
  };
  if (!target.url && !target.external_id) return true;
  const pageContentId = getContentIdForUrl(pageUrl);
  const { url, external_id: contentId } = target;
  return (
    contentId === pageContentId ||
    (typeof url === "string" &&
      (normalizeUrl(url) === normalizeUrl(pageUrl) ||
        getContentIdForUrl(url) === pageContentId))
  );
}
