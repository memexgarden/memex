import {
  createContextValue,
  ExtUIContext,
  useUIContext,
} from "@/features/core/live/ui/context-provider";
import type { BaseGlobalUILogicType } from "@/features/core/live/ui/types";
import { useLogic } from "@/features/core/logic/use-logic";
import { LazyHighlightingTooltipLogic } from "./lazy-highlighting-tooltip-logic";
import { loadHighlightingTooltip } from "./load-highlighting-tooltip";
import type { LazyHighlightingTooltipProps } from "./types";

/**
 * The highlighting tooltip of a page where nobody may ever select text. It
 * shows nothing and loads the tooltip at the first use.
 */
export function LazyHighlightingTooltip({
  renderMode,
  loadTooltip = loadHighlightingTooltip,
  portalRoot,
  isSidebarReady,
  onToolbarReady,
  onToolbarShown,
}: LazyHighlightingTooltipProps) {
  const {
    services,
    bgModules,
    globalLogic,
    events,
    shadowRoot,
    uiCapabilities,
  } = useUIContext<BaseGlobalUILogicType>();
  const { logic, state } = useLogic({
    LogicClass: LazyHighlightingTooltipLogic,
    deps: { bgModules, events, globalLogic },
    inputs: {
      loadTooltip,
      // A person opens a document in the reader to highlight it.
      needsTooltip: renderMode === "viewer-frame",
      portalRoot,
      onToolbarReady,
      releaseStandbyToolbar: onToolbarShown,
    },
  });
  const { Tooltip } = state;
  if (!Tooltip) return null;

  return (
    <ExtUIContext.Provider
      value={createContextValue({
        services,
        bgModules,
        globalLogic,
        events: logic.tooltipEvents,
        shadowRoot,
        uiCapabilities,
      })}
    >
      <Tooltip
        portalRoot={portalRoot}
        isSidebarReady={isSidebarReady}
        onToolbarReady={logic.handleLoadedToolbarReady}
        onToolbarShown={onToolbarShown}
      />
    </ExtUIContext.Provider>
  );
}
