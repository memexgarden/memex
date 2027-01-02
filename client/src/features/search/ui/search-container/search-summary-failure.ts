import type { SearchLogicState } from "./search-logic-types";

/** Gives each failed summary one scroll to its card. */
export function createSummaryScrollClaim() {
  let lastScrolledSummaryFailure = 0;
  return (count: number): boolean => {
    if (count <= lastScrolledSummaryFailure) return false;
    lastScrolledSummaryFailure = count;
    return true;
  };
}

/** The number of the failed summary that the card of the entity shows, or 0. */
export const getSummaryErrorCount = (
  state: Readonly<SearchLogicState>,
  entityId: string,
): number =>
  state.selectSummaryErrorEntityId === entityId &&
  state.selectSummaryError != null
    ? state.selectSummaryErrorCount
    : 0;
