import { useUIContext } from "@/features/core/live/ui/context-provider";
import type { BaseGlobalUILogicType } from "@/features/core/live/ui/types";
import {
  OverlayPortal,
  useOverlay,
} from "@/features/core/ui/components/overlay";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@/features/core/ui/coss/alert";
import { Button as ButtonComponent } from "@/features/core/ui/coss/button";
import { cn } from "@/features/core/ui/coss/lib/utils";
import { Undo2Icon } from "@/features/icons/ui";
import { useLogicState } from "@app/common/features/core/logic/use-logic-state";
import type { SidebarTriggerLocalConfig } from "@app/common/features/users/types";
import type { HighlightingTooltipLogic } from "./logic";
import { SelectionPortal } from "./selection-portal";

/** The notice after an undo, anchored in the ribbon corner until it deletes or is cancelled. */
export function UndoNotice({
  logic,
  portalRoot,
}: {
  logic: HighlightingTooltipLogic;
  portalRoot?: HTMLElement;
}) {
  const { globalLogic } = useUIContext<BaseGlobalUILogicType>();
  const { settings } = useLogicState(globalLogic.plugins.settings);
  const state = useLogicState(logic);
  const undoOverlay = useOverlay({
    isOpen: state.isUndoTooltipVisible,
    portalContainer: portalRoot,
    documentSurface: "injected",
    zIndex: 10001,
    closeOnClickOutside: false,
    closeOnFocusOut: false,
    disableOverlayRegistration: true,
  });
  const { setPopupElement, stopMouseDownPropagation } = undoOverlay.logic;
  const { undoCountdown, isAutoHighlightActive } = state;
  const pendingDeleteCount = state.pendingDeletes.length;
  if (!state.isUndoTooltipVisible) return null;

  const triggerSetting = settings?.inpageUi.find(
    ({ id }) => id === "sidebarTrigger",
  );
  const triggerPosition =
    (triggerSetting?.localConfig as SidebarTriggerLocalConfig | undefined)
      ?.position ?? "bottom";

  return (
    <OverlayPortal overlay={undoOverlay} portal={SelectionPortal}>
      <div
        role="presentation"
        className={cn(
          "pointer-events-auto fixed inset-x-2 ml-auto w-fit max-w-sm rounded-xl bg-popover shadow-lg/5",
          triggerPosition === "top"
            ? isAutoHighlightActive
              ? "top-14"
              : "top-2"
            : isAutoHighlightActive
              ? "bottom-14"
              : "bottom-2",
        )}
        ref={setPopupElement}
        style={{
          ...undoOverlay.themeStyle,
          zIndex: undoOverlay.zIndex,
        }}
        onMouseDown={stopMouseDownPropagation}
      >
        <Alert role="status">
          <Undo2Icon aria-hidden="true" />
          <AlertTitle>
            {`Undo ${pendingDeleteCount} highlight${pendingDeleteCount > 1 ? "s" : ""}`}
          </AlertTitle>
          <AlertDescription>
            <span className="tabular-nums">{`Deleting in ${undoCountdown}s`}</span>
          </AlertDescription>
          <AlertAction>
            <ButtonComponent
              size="xs"
              variant="outline"
              onClick={logic.cancelPendingDeletes}
            >
              {"Cancel"}
            </ButtonComponent>
            <ButtonComponent
              size="xs"
              variant="destructive-outline"
              onClick={logic.executeImmediateDelete}
            >
              {"Delete immediately"}
            </ButtonComponent>
          </AlertAction>
        </Alert>
      </div>
    </OverlayPortal>
  );
}
