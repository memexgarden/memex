import type { SelectorEntity } from "@app/common/features/page-interactions/types";
import { DEFAULT_HIGHLIGHT_COLORS } from "@app/common/features/users/types";
import { toHighlightColorList } from "../../utils/highlight-tooltip-settings";
import type {
  ClosingTooltipSnapshot,
  HighlightingTooltipLogicState,
} from "./floating-style-types";
import type { SelectionToolbarKind } from "./selection-toolbar-types";
import type { HighlightingTooltipCore } from "./tooltip-core";

export const TOOLTIP_CLOSING_DURATION_MS = 120;
const STANDBY_TOOLBAR_HOST_ID = "memex-in-page-standby-toolbar-host";

function isStandbyToolbarVisible(ownerDocument: Document): boolean {
  const host = ownerDocument.getElementById(STANDBY_TOOLBAR_HOST_ID);
  return host !== null && host.style.visibility === "visible";
}

export function resolveSelectionToolbarKind(params: {
  pendingPdfImageSelectionId: string | null;
  clickedSelectorId: string | null;
  clickedSelectorType?: SelectorEntity["selector_type"];
}): SelectionToolbarKind {
  if (params.pendingPdfImageSelectionId) {
    return "pdf-image";
  }
  if (params.clickedSelectorType === "drawing") {
    return "drawing";
  }
  return params.clickedSelectorId ? "highlight" : "text";
}

/**
 * Keeps the toolbar's last placed geometry briefly on close so the directional
 * exit motion can finish while `isOpen` becomes `false` immediately. Also flags
 * handover from an already-visible standby toolbar so the enter motion does not
 * replay.
 */
export function createTooltipClosingTransition(
  ctx: Pick<
    HighlightingTooltipCore,
    "deps" | "getState" | "getSignal" | "getOwnerDocument"
  > & {
    setState: (updates: Partial<HighlightingTooltipLogicState>) => void;
  },
) {
  let closingTimer: ReturnType<typeof setTimeout> | null = null;

  const clearTimer = (): void => {
    if (closingTimer != null) {
      clearTimeout(closingTimer);
      closingTimer = null;
    }
  };

  const snapshotClosing = (
    prev: HighlightingTooltipLogicState,
  ): ClosingTooltipSnapshot | null => {
    const style = prev.pdfTooltipStyles ?? prev.tooltipFloatingStyles;
    if (!style.position) {
      return null;
    }
    const clickedEntity = prev.clickedSelectorId
      ? ctx.deps.globalLogic.state.contentEntities[prev.clickedSelectorId]
      : undefined;
    const clickedSelector =
      clickedEntity?.type === "selector"
        ? (clickedEntity as SelectorEntity)
        : undefined;
    const highlightColors =
      ctx.deps.globalLogic.plugins.settings.state.settings?.highlightColors;
    const colors = toHighlightColorList(
      highlightColors?.config.colors ?? DEFAULT_HIGHLIGHT_COLORS,
    );
    const selectedColorId =
      prev.pendingPdfImageSelectionColor ??
      (clickedSelector as { color?: number } | undefined)?.color ??
      highlightColors?.localConfig.defaultColor ??
      1;
    const selectedColor =
      colors.find(({ id }) => Number(id) === selectedColorId) ?? colors[0];
    return {
      style,
      placement: prev.tooltipPlacement,
      kind: resolveSelectionToolbarKind({
        pendingPdfImageSelectionId: prev.pendingPdfImageSelectionId,
        clickedSelectorId: prev.clickedSelectorId,
        clickedSelectorType: clickedSelector?.selector_type,
      }),
      canDelete:
        prev.clickedSelectorId != null && prev.canDeleteClickedSelector,
      color: selectedColor?.value,
      loadError: prev.toolsError,
    };
  };

  const applyUpdates = (
    prev: HighlightingTooltipLogicState,
    updates: Partial<HighlightingTooltipLogicState>,
  ): Partial<HighlightingTooltipLogicState> => {
    if (updates.isOpen === undefined || updates.isOpen === prev.isOpen) {
      if (
        prev.isOpen &&
        !prev.skipToolbarEnterAnimation &&
        Boolean(
          prev.pdfTooltipStyles?.position ??
          prev.tooltipFloatingStyles.position,
        ) &&
        updates.tooltipPlacement != null &&
        updates.tooltipPlacement !== prev.tooltipPlacement
      ) {
        return { ...updates, skipToolbarEnterAnimation: true };
      }
      return updates;
    }
    clearTimer();
    if (updates.isOpen) {
      return {
        ...updates,
        closingTooltip: null,
        skipToolbarEnterAnimation: isStandbyToolbarVisible(
          ctx.getOwnerDocument(),
        ),
      };
    }
    const snapshot = ctx.getSignal().aborted ? null : snapshotClosing(prev);
    if (snapshot) {
      closingTimer = setTimeout(() => {
        closingTimer = null;
        if (
          !ctx.getSignal().aborted &&
          ctx.getState().closingTooltip === snapshot
        ) {
          ctx.setState({ closingTooltip: null });
        }
      }, TOOLTIP_CLOSING_DURATION_MS);
    }
    return {
      ...updates,
      closingTooltip: snapshot,
      skipToolbarEnterAnimation: false,
    };
  };

  const stop = (): void => {
    clearTimer();
    if (
      ctx.getState().closingTooltip !== null ||
      ctx.getState().skipToolbarEnterAnimation
    ) {
      ctx.setState({
        closingTooltip: null,
        skipToolbarEnterAnimation: false,
      });
    }
  };

  const markEnterFinished = (): void => {
    const state = ctx.getState();
    if (state.isOpen && !state.skipToolbarEnterAnimation) {
      ctx.setState({ skipToolbarEnterAnimation: true });
    }
  };

  return { applyUpdates, markEnterFinished, stop };
}
