import { isPdfLink } from "@app/common/features/core/utils/content/shared-link-url";
import type { ContentViewerPageInputs } from "./page-model";

export function compareViewerInputs({
  previous,
  next,
  ownerChanged,
}: {
  previous: ContentViewerPageInputs;
  next: ContentViewerPageInputs;
  ownerChanged: boolean;
}): {
  documentChanged: boolean;
  /** Without an entity, only the link can say that its page is a PDF. */
  pdfHintChanged: boolean;
  notesSourceChanged: boolean;
  /** Only the end of a load uses these values, apart from the PDF hint. */
  routeChanged: boolean;
} {
  const pdfHintChanged =
    next.contentId == null &&
    isPdfLink(previous.searchParams) !== isPdfLink(next.searchParams);
  return {
    pdfHintChanged,
    documentChanged:
      ownerChanged ||
      previous.contentId !== next.contentId ||
      previous.url !== next.url ||
      pdfHintChanged,
    notesSourceChanged:
      previous.viewerPublicToken !== next.viewerPublicToken ||
      previous.viewerPublicNoteId !== next.viewerPublicNoteId ||
      previous.viewerSharedResourceId !== next.viewerSharedResourceId,
    routeChanged:
      previous.searchParams !== next.searchParams ||
      previous.setSearchParams !== next.setSearchParams ||
      previous.onSavedContentEntityId !== next.onSavedContentEntityId,
  };
}
