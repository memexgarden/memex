import { SearchDragSelectionLogic } from "./search-drag-selection-logic";
import { isLoadMoreSentinelNearVisibleArea } from "./load-more-sentinel";
import type { getUnifiedSurfaceAndPromoFlags } from "./search-unified-surface-flags";
import type { SearchResultsCore } from "./search-results-core-types";
import { useLogic } from "@/features/core/logic/use-logic";
import { useEffect } from "react";

type UseSearchDragSelectionInputs = Pick<
  SearchResultsCore,
  | "logic"
  | "containerRef"
  | "selectionController"
  | "loadMoreSentinelRef"
  | "scrollContainerRef"
  | "isDragSelectionActive"
> &
  Pick<ReturnType<typeof getUnifiedSurfaceAndPromoFlags>, "isSurfaceActive">;
export const useSearchDragSelection = ({
  logic,
  containerRef,
  selectionController,
  loadMoreSentinelRef,
  scrollContainerRef,
  isDragSelectionActive,
  isSurfaceActive,
}: UseSearchDragSelectionInputs) => {
  const { logic: dragSelectionLogic } = useLogic({
    LogicClass: SearchDragSelectionLogic,
    deps: { searchLogic: logic, containerRef },
    inputs: { selectionController },
  });
  // Destructured so the compiler does not type `dragSelectionLogic` as a ref.
  const {
    setLassoElement: setDragSelectionLassoElement,
    handleMouseDown: handleDragSelectionMouseDown,
  } = dragSelectionLogic;
  const isNearLoadMoreThreshold = (): boolean =>
    isLoadMoreSentinelNearVisibleArea(
      loadMoreSentinelRef.current,
      scrollContainerRef.current,
    );
  const tryTriggerLoadMore = () => {
    logic.tryTriggerLoadMore(isNearLoadMoreThreshold());
  };
  // Effect: window mouse and key listeners, timers and animation frames that run the drag selection lasso while a drag is active.
  useEffect(() => {
    if (
      !isSurfaceActive ||
      !isDragSelectionActive ||
      !scrollContainerRef.current
    )
      return;
    return dragSelectionLogic.runActiveDrag(scrollContainerRef.current);
  }, [
    dragSelectionLogic,
    isDragSelectionActive,
    isSurfaceActive,
    scrollContainerRef,
  ]);
  // Effect: window listeners of a pending drag selection start, removed on unmount.
  useEffect(
    () => () => {
      dragSelectionLogic.clearPendingDragSelectionStart();
    },
    [dragSelectionLogic],
  );
  return {
    setDragSelectionLassoElement,
    handleDragSelectionMouseDown,
  };
};
