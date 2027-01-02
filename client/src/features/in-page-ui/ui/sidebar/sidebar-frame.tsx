import { useEffect, type CSSProperties, type FC, type ReactNode } from "react";
import { useLogic } from "@/features/core/logic/use-logic";
import { cn } from "@/features/core/ui/coss/lib/utils";
import { useUICapabilities } from "@/features/core/live/ui/ui-capabilities";
import { MOBILE_BROWSER_ACTION_SIDEBAR_WIDTH_PX } from "@/features/mobile-browser/types";
import {
  mobileOverlayLayerVariants,
  resizeHandleVariants,
  sidebarContainerVariants,
} from "./sidebar-variants";
import { FloatingSidebarPositionLogic } from "./floating-sidebar-position-logic";
import { FloatingSidebarDrag } from "./lazy-floating-sidebar-drag";

export interface SidebarFrameProps {
  isSidebarOpen: boolean;
  isTagPickerSidebarOpen: boolean;
  shouldShowMobileActionBarRail: boolean;
  isObsidianHost: boolean;
  isDocumentFlowSidepanel: boolean;
  useMobileActionBarLayout: boolean;
  useMobileOverlaySidebarLayout: boolean;
  isResizing: boolean;
  width: number;
  minWidth: number;
  maxWidth?: number;
  zIndex?: number;
  canResizeFromKeyboard: boolean;
  onResizeKeyDown: (event: { key: string; preventDefault(): void }) => void;
  onResizeStart: () => void;
  /** Shows the sidebar as a movable panel over the page instead of docked to its edge. */
  isFloating: boolean;
  /** Whether the docked sidebar slides in and out. */
  canSlide: boolean;
  /** The sidebar is closed and still on its way out. */
  isLeaving: boolean;
  /** The sidebar comes with the page, so its first appearance does not slide. */
  isOpenFromStart: boolean;
  floatingHeader?: ReactNode;
  /** Shown in place of the current view while the floating panel's tag picker is open. */
  floatingTagPicker?: ReactNode;
  children: ReactNode;
}

/**
 * The sidebar's container: its place on the page, the resize handle and the
 * content column. Docked and floating share one element tree, so switching
 * between them keeps the Dashboard and its open chat mounted.
 */
export const SidebarFrame: FC<SidebarFrameProps> = (props) => {
  const { logic: positionLogic, state: position } = useLogic({
    LogicClass: FloatingSidebarPositionLogic,
    deps: {},
  });
  const { keepInsideWindow, setHeaderElement, setPanelElement } = positionLogic;
  const { selfHosting } = useUICapabilities();
  const {
    isSidebarOpen,
    isObsidianHost,
    isDocumentFlowSidepanel,
    useMobileOverlaySidebarLayout,
    shouldShowMobileActionBarRail,
    isFloating,
    canSlide,
  } = props;
  const isInHostLayout = isObsidianHost || isDocumentFlowSidepanel;
  const isShown =
    isSidebarOpen ||
    isDocumentFlowSidepanel ||
    (!isObsidianHost &&
      useMobileOverlaySidebarLayout &&
      shouldShowMobileActionBarRail);
  const floatingTagPicker = isFloating ? props.floatingTagPicker : null;
  const isTagPickerShown =
    props.isTagPickerSidebarOpen || Boolean(floatingTagPicker);
  // A layer's `visible` and `pointer-events-auto` override the closed card's, so a closed floating card turns its layers off too.
  const isLayered = props.useMobileActionBarLayout || isFloating;
  const isContentLayerActive =
    !isTagPickerShown && (isSidebarOpen || props.isLeaving || !isFloating);
  // Effect: the window's size and the open panel's layout box keep the floating panel inside the window.
  useEffect(() => {
    if (!isFloating || !isSidebarOpen) {
      return;
    }
    keepInsideWindow();
    window.addEventListener("resize", keepInsideWindow);
    return () => window.removeEventListener("resize", keepInsideWindow);
  }, [isFloating, isSidebarOpen, keepInsideWindow]);
  return (
    <div
      ref={setPanelElement}
      data-sidebar-layout={
        isFloating
          ? "floating"
          : isDocumentFlowSidepanel
            ? "document-flow"
            : "overlay"
      }
      // A closed sidebar stays mounted outside the window, where the keyboard would still reach it.
      inert={!isSidebarOpen && !shouldShowMobileActionBarRail}
      // Reviewed: RX-12
      role={isFloating ? "dialog" : undefined}
      aria-modal={isFloating ? false : undefined}
      aria-label={isFloating ? "Memex" : undefined}
      data-mobile-action-rail-visible={
        shouldShowMobileActionBarRail ? "true" : "false"
      }
      className={
        isFloating
          ? cn(
              "fixed right-4 bottom-4 flex h-3/4 max-h-180 w-105 origin-bottom-right translate-x-(--floating-sidebar-x) translate-y-(--floating-sidebar-y) overflow-hidden rounded-2xl border bg-popover text-popover-foreground shadow-lg/5",
              !position.isDragging &&
                "motion-safe:transition motion-safe:duration-150 motion-safe:ease-out",
              isSidebarOpen
                ? "visible pointer-events-auto scale-100 opacity-100"
                : cn(
                    "pointer-events-none scale-95 opacity-0",
                    // Invisible at once, the panel would not fade out.
                    props.isLeaving ? "visible" : "invisible",
                  ),
              !props.isOpenFromStart &&
                "motion-safe:starting:scale-95 motion-safe:starting:opacity-0",
            )
          : cn(
              "flex flex-row items-start justify-end",
              isSidebarOpen || shouldShowMobileActionBarRail
                ? "pointer-events-auto"
                : "pointer-events-none",
              // Focus in the column while it slides in would scroll an `overflow-hidden` frame.
              isInHostLayout
                ? "relative overflow-hidden"
                : "fixed right-0 top-0 overflow-clip",
              !isShown && "opacity-0",
              // The frame hides only after the column has left it.
              !isShown &&
                canSlide &&
                "motion-safe:transition-opacity motion-safe:duration-0 motion-safe:delay-200",
            )
      }
      style={
        isFloating
          ? ({
              zIndex: props.zIndex ?? 1000,
              "--floating-sidebar-x": `${position.offsetX}px`,
              "--floating-sidebar-y": `${position.offsetY}px`,
            } as CSSProperties)
          : {
              right: isInHostLayout ? "auto" : 0,
              top: isInHostLayout ? "auto" : 0,
              bottom:
                useMobileOverlaySidebarLayout && !isInHostLayout
                  ? 0
                  : undefined,
              height: isInHostLayout ? "100%" : "100vh",
              width: isInHostLayout
                ? "100%"
                : useMobileOverlaySidebarLayout
                  ? isSidebarOpen || !shouldShowMobileActionBarRail
                    ? "100%"
                    : `${MOBILE_BROWSER_ACTION_SIDEBAR_WIDTH_PX}px`
                  : "auto",
              zIndex: isInHostLayout
                ? "auto"
                : // The corner button returns at 1001, below the sidebar that slides out.
                  (props.zIndex ?? (isShown ? 1000 : 1002)),
              gridColumn: isDocumentFlowSidepanel ? "2" : "auto",
              gridRow: isDocumentFlowSidepanel ? "1" : "auto",
              alignSelf: isDocumentFlowSidepanel ? "stretch" : "auto",
            }
      }
    >
      <div
        className={
          isFloating
            ? cn(
                "flex flex-row min-w-0 size-full",
                // A docked opening slides in from where the closed column is.
                !isSidebarOpen && !props.isLeaving && "translate-x-full",
              )
            : cn(
                sidebarContainerVariants({
                  isResizing: props.isResizing,
                  isMobile: useMobileOverlaySidebarLayout,
                }),
                !isDocumentFlowSidepanel &&
                  (isShown ? "translate-x-0" : "translate-x-full"),
                canSlide &&
                  "motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-out",
                canSlide &&
                  isShown &&
                  !props.isOpenFromStart &&
                  "motion-safe:starting:translate-x-full",
              )
        }
        style={
          isFloating
            ? undefined
            : {
                height: useMobileOverlaySidebarLayout
                  ? "100vh"
                  : isInHostLayout
                    ? "100%"
                    : "100vh",
                width:
                  isObsidianHost || useMobileOverlaySidebarLayout
                    ? "100%"
                    : `${props.width}px`,
              }
        }
      >
        {!props.useMobileActionBarLayout && !isObsidianHost && !isFloating && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize sidebar"
            tabIndex={props.canResizeFromKeyboard ? 0 : undefined}
            aria-valuemin={props.minWidth}
            aria-valuemax={props.maxWidth}
            aria-valuenow={props.width}
            onKeyDown={
              props.canResizeFromKeyboard ? props.onResizeKeyDown : undefined
            }
            onMouseDown={(e) => {
              e.preventDefault();
              props.onResizeStart();
            }}
            onTouchStart={(e) => {
              e.preventDefault();
              props.onResizeStart();
            }}
            className={cn(
              resizeHandleVariants({
                hasLeftBorder: isDocumentFlowSidepanel,
              }),
              undefined,
            )}
          />
        )}
        <div className={"flex-1 flex flex-col min-w-12 min-h-0"}>
          {isFloating ? (
            <div
              className="flex shrink-0 cursor-grab touch-none select-none items-center justify-between gap-2 border-b px-3 py-1.5 active:cursor-grabbing"
              ref={setHeaderElement}
              onPointerDown={positionLogic.handleHeaderPointerDown}
            >
              {props.floatingHeader}
            </div>
          ) : null}
          {isFloating ? (
            <FloatingSidebarDrag positionLogic={positionLogic} />
          ) : null}
          <selfHosting.ServerUpdateNotice className={"m-2 w-auto"} />
          {/* One element tree for every layout: switching between docked and floating must not remount the open view. */}
          <div
            className={
              isLayered
                ? "relative flex-1 min-h-0 w-full overflow-hidden"
                : "contents"
            }
          >
            <div
              // The chat composer forces itself visible, so a hidden layer also leaves the accessibility tree this way.
              inert={isLayered && !isContentLayerActive ? true : undefined}
              data-active={
                isLayered
                  ? isContentLayerActive
                    ? "true"
                    : "false"
                  : undefined
              }
              className={
                isLayered
                  ? mobileOverlayLayerVariants({
                      isActive: isContentLayerActive,
                    })
                  : "contents"
              }
            >
              {props.children}
            </div>
            {floatingTagPicker ? (
              <div
                className={mobileOverlayLayerVariants({
                  isActive: isSidebarOpen,
                })}
              >
                {floatingTagPicker}
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
};
