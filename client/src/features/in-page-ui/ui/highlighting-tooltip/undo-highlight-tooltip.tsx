import {
  OverlayPortal,
  useOverlay,
} from "@/features/core/ui/components/overlay";
import { Alert, AlertDescription } from "@/features/core/ui/coss/alert";
import { Button as ButtonComponent } from "@/features/core/ui/coss/button";
import { useLogicState } from "@app/common/features/core/logic/use-logic-state";
import type { HighlightingTooltipLogic } from "./logic";
import { SelectionPortal } from "./selection-portal";

/** The notice after an undo, which deletes the highlights when it runs out. */
export function UndoNotice({
  logic,
  portalRoot,
}: {
  logic: HighlightingTooltipLogic;
  portalRoot?: HTMLElement;
}) {
  const state = useLogicState(logic);
  const undoOverlay = useOverlay({
    isOpen: state.isUndoTooltipVisible,
    portalContainer: portalRoot,
    documentSurface: "injected",
    zIndex: 10001,
    closeOnClickOutside: false,
    closeOnFocusOut: false,
    disableOverlayRegistration: true,
    onSurfaceElementChange: logic.setUndoTooltipContainerRef,
  });
  const { setPopupElement, stopMouseDownPropagation } = undoOverlay.logic;
  const { undoCountdown } = state;
  const pendingDeleteCount = state.pendingDeletes.length;
  if (!state.isUndoTooltipVisible) return null;
  return (
    <OverlayPortal overlay={undoOverlay} portal={SelectionPortal}>
      <div
        role="presentation"
        className="pointer-events-auto w-max rounded-xl bg-card"
        ref={setPopupElement}
        style={{
          ...undoOverlay.themeStyle,
          ...state.undoTooltipFloatingStyles,
          zIndex: undoOverlay.zIndex,
        }}
        onMouseDown={stopMouseDownPropagation}
      >
        <Alert role="status">
          <AlertDescription>{`Undo ${pendingDeleteCount} highlight${pendingDeleteCount > 1 ? "s" : ""} (${undoCountdown}s)`}</AlertDescription>
          <ButtonComponent
            onClick={logic.executeImmediateDelete}
            variant="ghost"
          >
            {"Delete immediately"}
          </ButtonComponent>
        </Alert>
      </div>
    </OverlayPortal>
  );
}
