import type {
  ContentEntity,
  SelectorEntity,
} from "@app/common/features/page-interactions/types";
import { hasPdfGeometrySelector } from "@/features/annotations/utils/pdf-geometry-selectors";
import { isSelectorOnCurrentPage } from "./selector-context";

/** The selectors that the open viewer document can show, exact PDF regions first. */
export function getSelectorsForViewerDocument({
  contentEntities,
  currentContentEntityId,
  selectors,
}: {
  contentEntities: Record<string, ContentEntity>;
  currentContentEntityId: string | undefined;
  selectors: SelectorEntity[];
}): SelectorEntity[] {
  const currentPageSelectors = currentContentEntityId
    ? selectors.filter((selector) =>
        isSelectorOnCurrentPage({
          cache: contentEntities,
          currentContentEntityId,
          selector,
        }),
      )
    : selectors;
  return [...currentPageSelectors].sort(
    (a, b) =>
      Number(hasPdfGeometrySelector(b)) - Number(hasPdfGeometrySelector(a)),
  );
}

/**
 * Leaves out the highlights of another page. The open chat keeps those that it
 * refers to when the tab opens the next page.
 */
export function getSelectorsForOpenPage({
  contentEntities,
  currentContentEntityId,
  selectors,
}: {
  contentEntities: Record<string, ContentEntity>;
  currentContentEntityId: string | undefined;
  selectors: SelectorEntity[];
}): SelectorEntity[] {
  return selectors.filter(
    (selector) =>
      !contentEntities[selector.target_id] ||
      isSelectorOnCurrentPage({
        cache: contentEntities,
        currentContentEntityId,
        selector,
      }),
  );
}

export function getAutoRenderableSelectors(
  selectors: SelectorEntity[],
): SelectorEntity[] {
  return selectors.filter(
    (selector) => selector.selector_type !== "text_chunk",
  );
}
