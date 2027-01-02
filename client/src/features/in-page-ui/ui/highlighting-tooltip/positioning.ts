import { Effect } from "effect";
import {
  positionSelectionOverlay,
  type SelectionAnchor,
} from "@/features/core/ui/components/overlay/selection-position";
import type { VirtualAnchor } from "@/features/core/ui/components/overlay";
import type {
  FloatingTooltipStyle,
  TooltipPlacementDirection,
} from "./floating-style-types";

export interface ComputedHighlightingTooltipPosition {
  style: FloatingTooltipStyle;
  placement: TooltipPlacementDirection;
}

type ReferenceRect = ReturnType<VirtualAnchor["getBoundingClientRect"]>;

const IOS_OPPOSITE_EDIT_MENU_MIN_MAJOR_VERSION = 26;

function getIosMajorVersion(ownerWindow: Window | undefined): number | null {
  if (!ownerWindow) {
    return null;
  }
  const userAgent = ownerWindow.navigator?.userAgent ?? "";
  const isIosDeviceUa = /iPhone|iPad|iPod/i.test(userAgent);
  const isIpadDesktopUa =
    ownerWindow.navigator?.platform === "MacIntel" &&
    (ownerWindow.navigator?.maxTouchPoints ?? 0) > 1;
  if (!isIosDeviceUa && !isIpadDesktopUa) {
    return null;
  }

  // iOS 26+ Safari can freeze the OS token while updating Version/<major>, and
  // iPad desktop UAs carry only Version/<major>. Raw WKWebViews omit Version/.
  const versionMatch = /\bVersion\/(\d+)(?:\.\d+)*/i.exec(userAgent);
  const osMatch = /(?:iPhone |CPU )OS (\d+)[_\d]*/i.exec(userAgent);
  const parsedVersion = versionMatch ? Number(versionMatch[1]) : null;
  const parsedOs = osMatch ? Number(osMatch[1]) : null;

  if (parsedVersion != null && parsedOs != null) {
    return Math.max(parsedVersion, parsedOs);
  }
  return parsedVersion ?? parsedOs;
}

function isIos26OrLaterTouchWindow(ownerWindow: Window | undefined): boolean {
  const majorVersion = getIosMajorVersion(ownerWindow);
  return (
    majorVersion != null &&
    majorVersion >= IOS_OPPOSITE_EDIT_MENU_MIN_MAJOR_VERSION
  );
}

export function getHighlightingTooltipPlacement(params: {
  isDrawingSelector: boolean;
  isImageSelector: boolean;
  isPendingPdfImageSelection: boolean;
  isTextSelection?: boolean;
  ownerWindow?: Window;
  selectionRect?: Pick<ReferenceRect, "top" | "bottom">;
}): "top" | "bottom" {
  // iOS 26+ places the native Copy / Look Up edit menu on whichever side of
  // the selection has more room inside the WebView (below in the upper half,
  // above in the lower half). Earlier iOS versions open it above by default.
  // Placing Memex's toolbar on the opposite side on iOS 26+ keeps taps clear.
  if (
    params.isTextSelection &&
    isIos26OrLaterTouchWindow(params.ownerWindow) &&
    params.selectionRect != null &&
    params.ownerWindow != null &&
    (params.selectionRect.top + params.selectionRect.bottom) / 2 <
      params.ownerWindow.innerHeight / 2
  ) {
    return "top";
  }
  return "bottom";
}

export function computeHighlightingTooltipStylesEffect(params: {
  reference: SelectionAnchor;
  floatingElement: HTMLElement;
  selectorType?: string;
  isPendingPdfImageSelection: boolean;
  ownerWindow: Window;
}): Effect.Effect<ComputedHighlightingTooltipPosition> {
  return Effect.gen(function* () {
    const placement = getHighlightingTooltipPlacement({
      isDrawingSelector: params.selectorType === "drawing",
      isImageSelector: params.selectorType === "image",
      isPendingPdfImageSelection: params.isPendingPdfImageSelection,
      isTextSelection:
        params.selectorType == null && !params.isPendingPdfImageSelection,
      ownerWindow: params.ownerWindow,
      selectionRect: params.reference.getBoundingClientRect(),
    });
    const result = yield* Effect.promise(() =>
      positionSelectionOverlay(
        params.reference,
        params.floatingElement,
        placement,
      ),
    );
    return {
      style: {
        position: result.strategy,
        // No transform: iOS adds one twice to the box that it reports for an icon button.
        left: result.x,
        top: result.y,
      },
      placement: result.placement.startsWith("top") ? "top" : "bottom",
    };
  });
}

export type PdfTooltipRectResolver = () => DOMRectInit | null;

export function createPdfTooltipSelectionRange(params: {
  rect: DOMRectInit;
  getLiveRect?: PdfTooltipRectResolver;
  contextElement?: Element | null;
}): Range {
  const getRect = () => {
    const liveRect = params.getLiveRect?.();
    return DOMRect.fromRect(liveRect ?? params.rect);
  };

  return {
    getBoundingClientRect: () => getRect(),
    getClientRects: () => [getRect()],
    collapsed: false,
    commonAncestorContainer: params.contextElement ?? undefined,
  } as unknown as Range;
}
