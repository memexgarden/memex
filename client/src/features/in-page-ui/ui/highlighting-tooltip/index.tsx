import { useLogicState } from "@app/common/features/core/logic/use-logic-state";
import type { SelectorEntity } from "@app/common/features/page-interactions/types";
import { DEFAULT_HIGHLIGHT_COLORS } from "@app/common/features/users/types";
import { useUIContext } from "@/features/core/live/ui/context-provider";
import type { BaseGlobalUILogicType } from "@/features/core/live/ui/types";
import { useLogic } from "@/features/core/logic/use-logic";
import {
  OverlayPortal,
  useOverlay,
} from "@/features/core/ui/components/overlay";
import {
  getHighlightTooltipSetting,
  toHighlightColorList,
} from "../../utils/highlight-tooltip-settings";
import { resolveCurrentContentEntity } from "./contracts";
import { lazyToolbarParts } from "./lazy-tooltip-parts";
import { HighlightingTooltipLogic } from "./logic";
import { SelectionPortal } from "./selection-portal";
import { SelectionToolbar } from "./selection-toolbar";
import type { SelectionToolbarKind } from "./selection-toolbar-types";
import { isPageWithoutToolbar } from "./tooltip-page-rules";

export interface Props {
  portalRoot?: HTMLElement;
  ownerDocument?: Document;
  ownerWindow?: Window;
  isSidebarReady?: boolean;
  /** The tooltip follows the page and its events from now on. */
  onToolbarReady?: () => void;
  /**
   * The toolbar is on the page. Returns the position of its button that has to
   * get the focus.
   */
  onToolbarShown?: () => number | null;
}

/**
 * The first place is right only when the toolbar is measured as it shows later.
 * It keeps the focus, which a hidden toolbar cannot get.
 */
const UNPLACED_STYLE = {
  position: "fixed",
  left: 0,
  top: 0,
  opacity: 0,
} as const;

export const HighlightingTooltip = (props: Props) => {
  const context = useUIContext<BaseGlobalUILogicType>();
  const { logic, state } = useLogic({
    LogicClass: HighlightingTooltipLogic,
    deps: {
      services: context.services,
      globalLogic: context.globalLogic,
      bgModules: context.bgModules,
      storage: context.storage,
    },
    inputs: {
      events: context.events,
      uiCapabilities: context.uiCapabilities,
      shadowRoot: context.shadowRoot,
      ownerDocument: props.ownerDocument,
      ownerWindow: props.ownerWindow,
      portalRoot: props.portalRoot,
      loadParts: lazyToolbarParts.load,
      isSidebarReady: props.isSidebarReady,
      onListening: props.onToolbarReady,
      onToolbarShown: props.onToolbarShown,
    },
  });
  const parts = state.areToolsLoaded
    ? lazyToolbarParts.getLoaded()?.selectionToolbarParts
    : undefined;

  const { settings } = useLogicState(context.globalLogic.plugins.settings);
  const globalState = useLogicState(context.globalLogic);
  const clickedEntity = state.clickedSelectorId
    ? globalState.contentEntities[state.clickedSelectorId]
    : undefined;
  const clickedSelector =
    clickedEntity?.type === "selector"
      ? (clickedEntity as SelectorEntity)
      : null;
  const currentPageUrl =
    resolveCurrentContentEntity(globalState)?.url ?? state.tooltipPageUrl;
  const highlightTooltipSetting = getHighlightTooltipSetting(settings);
  const isCurrentPageBlocked =
    highlightTooltipSetting?.config?.blocklist?.some((blocklistItem) =>
      currentPageUrl.includes(blocklistItem),
    ) ?? false;
  const shouldShowTooltip =
    state.isAutoHighlightActive !== true &&
    state.isOpen &&
    !isPageWithoutToolbar(globalState, settings) &&
    !isCurrentPageBlocked &&
    state.selectionRange != null &&
    !state.isDisabledForSession &&
    highlightTooltipSetting?.config?.enabled === true;
  const tooltipOverlay = useOverlay({
    isOpen: shouldShowTooltip,
    portalContainer: props.portalRoot,
    documentSurface: "injected",
    zIndex: 10000,
    closeOnClickOutside: false,
    closeOnFocusOut: false,
    disableOverlayRegistration: true,
    onSurfaceElementChange: logic.setTooltipContainerRef,
  });
  const { setPopupElement } = tooltipOverlay.logic;
  const { setMoreButtonRef, setColorButtonRef } = logic;

  const place = state.pdfTooltipStyles ?? state.tooltipFloatingStyles;
  const kind: SelectionToolbarKind = state.pendingPdfImageSelectionId
    ? "pdf-image"
    : clickedSelector?.selector_type === "drawing"
      ? "drawing"
      : state.clickedSelectorId
        ? "highlight"
        : "text";
  const highlightColors = settings?.highlightColors;
  const colors = toHighlightColorList(
    highlightColors?.config.colors ?? DEFAULT_HIGHLIGHT_COLORS,
  );
  const selectedColorId =
    state.pendingPdfImageSelectionColor ??
    (clickedSelector as { color?: number } | null)?.color ??
    highlightColors?.localConfig.defaultColor ??
    1;
  const selectedColor =
    colors.find(({ id }) => Number(id) === selectedColorId) ?? colors[0];

  return (
    <>
      {shouldShowTooltip && (
        <OverlayPortal overlay={tooltipOverlay} portal={SelectionPortal}>
          <SelectionToolbar
            ref={setPopupElement}
            style={{
              ...tooltipOverlay.themeStyle,
              ...(place.position ? place : UNPLACED_STYLE),
              zIndex: tooltipOverlay.zIndex,
            }}
            kind={kind}
            canDelete={
              state.clickedSelectorId != null && state.canDeleteClickedSelector
            }
            color={selectedColor?.value}
            isColorPickerOpen={state.isColorPickerOpen}
            waiting={
              parts
                ? state.waitingActions
                : [
                    ...state.waitingActions,
                    ...(state.isColorPickerOpen ? (["color"] as const) : []),
                    ...(state.isMoreMenuOpen ? (["more"] as const) : []),
                  ]
            }
            loadError={state.toolsError}
            onRetry={logic.retryLoad}
            onAction={logic.pressToolbarAction}
            onColor={logic.toggleColorPicker}
            onMore={logic.toggleMoreMenu}
            colorButtonRef={setColorButtonRef}
            moreButtonRef={setMoreButtonRef}
            Hint={state.areHintsShown ? parts?.ButtonHint : undefined}
            portalRoot={props.portalRoot}
            onPointerLeave={logic.handleToolbarLeft}
            onBlur={logic.handleToolbarLeft}
          >
            {parts && (
              <parts.Menus
                logic={logic}
                portalRoot={props.portalRoot}
                colors={colors}
                selectedColorId={selectedColorId}
              />
            )}
          </SelectionToolbar>
        </OverlayPortal>
      )}
      {parts && (
        <parts.UndoNotice logic={logic} portalRoot={props.portalRoot} />
      )}
    </>
  );
};
