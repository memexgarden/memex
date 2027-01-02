import { useEffect } from "react";
import { MOBILE_SELECTION_TOOLBAR_MESSAGE_TYPE } from "@app/common/features/mobile-browser/types";
import { useLogicState } from "@app/common/features/core/logic/use-logic-state";
import type { SelectorEntity } from "@app/common/features/page-interactions/types";
import { DEFAULT_HIGHLIGHT_COLORS } from "@app/common/features/users/types";
import { useUIContext } from "@/features/core/live/ui/context-provider";
import type { BaseGlobalUILogicType } from "@/features/core/live/ui/types";
import { useLogic } from "@/features/core/logic/use-logic";
import { isNativePhoneApp } from "@/features/core/utils/device-info";
import {
  OverlayPortal,
  useOverlay,
} from "@/features/core/ui/components/overlay";
import {
  getHighlightTooltipSetting,
  toHighlightColorList,
} from "../../utils/highlight-tooltip-settings";
import { cn } from "@/features/core/ui/coss/lib/utils";
import { resolveCurrentContentEntity } from "./contracts";
import { lazyToolbarParts } from "./lazy-tooltip-parts";
import { HighlightingTooltipLogic } from "./logic";
import type { SidebarRuntimeRenderMode } from "../sidebar-runtime/types";
import { SelectionPortal } from "./selection-portal";
import { SelectionToolbar } from "./selection-toolbar";
import type { SelectionToolbarButton } from "./selection-toolbar-types";
import { resolveSelectionToolbarKind } from "./tooltip-closing-transition";
import { isPageWithoutToolbar } from "./tooltip-page-rules";

export interface Props {
  renderMode?: SidebarRuntimeRenderMode;
  portalRoot?: HTMLElement;
  ownerDocument?: Document;
  ownerWindow?: Window;
  isSidebarReady?: boolean;
  /** The tooltip follows the page and its events from now on. */
  onToolbarReady?: () => void;
  /**
   * Releases the standby toolbar after placement or cancellation. Returns the
   * position of the button that had keyboard focus.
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

const EMPTY_WAITING: readonly SelectionToolbarButton[] = [];
const noop = () => {};

export const HighlightingTooltip = (props: Props) => {
  const context = useUIContext<BaseGlobalUILogicType>();
  const globalState = useLogicState(context.globalLogic);
  // The page helper also runs in desktop WebViews with a native edit menu.
  const toolbarMode =
    props.renderMode === "mobile-browser" &&
    !isNativePhoneApp(globalState.deviceInfo)
      ? undefined
      : props.renderMode;
  const mobileToolbar = toolbarMode === "mobile-browser";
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
      renderMode: toolbarMode,
      onListening: props.onToolbarReady,
      onToolbarShown: props.onToolbarShown,
    },
  });
  const parts = state.areToolsLoaded
    ? lazyToolbarParts.getLoaded()?.selectionToolbarParts
    : undefined;

  const { settings } = useLogicState(context.globalLogic.plugins.settings);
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
  const toolbarEnabled =
    state.isAutoHighlightActive !== true &&
    !isPageWithoutToolbar(globalState, settings) &&
    !isCurrentPageBlocked &&
    !state.isDisabledForSession &&
    highlightTooltipSetting?.config?.enabled === true;
  const shouldShowTooltip =
    toolbarEnabled && state.isOpen && state.selectionRange != null;
  // A native edit menu floats above the whole WebView, including its bottom sheets.
  const suppressSystemMenu =
    toolbarEnabled &&
    (!state.systemTooltipEnabled ||
      state.isMoreMenuOpen ||
      state.isColorPickerOpen);
  // Effect: hand the native edit menu back when the page toolbar is unavailable.
  useEffect(() => {
    if (!mobileToolbar || !suppressSystemMenu) return;
    const setToolbar = (enabled: boolean) => {
      window.dispatchEvent(
        new CustomEvent(MOBILE_SELECTION_TOOLBAR_MESSAGE_TYPE, {
          detail: enabled,
        }),
      );
    };
    setToolbar(true);
    return () => setToolbar(false);
  }, [mobileToolbar, suppressSystemMenu]);
  const closing = !shouldShowTooltip ? state.closingTooltip : null;
  const isOverlayOpen = shouldShowTooltip || closing != null;
  const tooltipOverlay = useOverlay({
    isOpen: isOverlayOpen,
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
  const isPlaced = Boolean(place.position);
  const kind = resolveSelectionToolbarKind({
    pendingPdfImageSelectionId: state.pendingPdfImageSelectionId,
    clickedSelectorId: state.clickedSelectorId,
    clickedSelectorType: clickedSelector?.selector_type,
  });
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
      {isOverlayOpen && (
        <OverlayPortal overlay={tooltipOverlay} portal={SelectionPortal}>
          <div
            ref={shouldShowTooltip ? setPopupElement : undefined}
            aria-hidden={closing != null || undefined}
            className={cn(
              "pointer-events-none max-w-full",
              // On a PDF nothing moves the toolbar back in, so a long error wraps.
              state.pdfTooltipStyles ? "w-fit" : "w-max",
            )}
            style={{
              ...tooltipOverlay.themeStyle,
              ...(closing ? closing.style : isPlaced ? place : UNPLACED_STYLE),
              zIndex: tooltipOverlay.zIndex,
            }}
          >
            {closing ? (
              <SelectionToolbar
                kind={closing.kind}
                canDelete={closing.canDelete}
                color={closing.color}
                isColorPickerOpen={false}
                waiting={EMPTY_WAITING}
                loadError={closing.loadError}
                onRetry={noop}
                onAction={noop}
                onCopySelection={
                  props.renderMode === "mobile-browser" ? noop : undefined
                }
                onColor={noop}
                onMore={noop}
                colorButtonRef={null}
                moreButtonRef={null}
                placement={closing.placement}
                motionState="closing"
              />
            ) : (
              <SelectionToolbar
                kind={kind}
                canDelete={
                  state.clickedSelectorId != null &&
                  state.canDeleteClickedSelector
                }
                color={selectedColor?.value}
                isColorPickerOpen={state.isColorPickerOpen}
                waiting={
                  parts
                    ? state.waitingActions
                    : [
                        ...state.waitingActions,
                        ...(state.isColorPickerOpen
                          ? (["color"] as const)
                          : []),
                        ...(state.isMoreMenuOpen ? (["more"] as const) : []),
                      ]
                }
                loadError={state.toolsError}
                onRetry={logic.retryLoad}
                onAction={logic.pressToolbarAction}
                copying={state.copySelectionState === "running"}
                onCopySelection={
                  props.renderMode === "mobile-browser"
                    ? logic.copySelection
                    : undefined
                }
                onColor={logic.toggleColorPicker}
                onMore={logic.toggleMoreMenu}
                colorButtonRef={setColorButtonRef}
                moreButtonRef={setMoreButtonRef}
                Hint={state.areHintsShown ? parts?.ButtonHint : undefined}
                portalRoot={props.portalRoot}
                placement={state.tooltipPlacement}
                motionState={isPlaced ? "open" : undefined}
                skipEnterAnimation={state.skipToolbarEnterAnimation}
                onAnimationEnd={(event) => {
                  if (event.target === event.currentTarget) {
                    logic.handleToolbarEnterFinished();
                  }
                }}
                onPointerLeave={logic.handleToolbarLeft}
                onBlur={logic.handleToolbarLeft}
              >
                {parts && (
                  <parts.Menus
                    mobile={mobileToolbar}
                    logic={logic}
                    portalRoot={props.portalRoot}
                    colors={colors}
                    selectedColorId={selectedColorId}
                  />
                )}
              </SelectionToolbar>
            )}
          </div>
        </OverlayPortal>
      )}
      {parts && (
        <parts.UndoNotice logic={logic} portalRoot={props.portalRoot} />
      )}
    </>
  );
};
