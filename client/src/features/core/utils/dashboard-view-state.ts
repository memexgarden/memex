import { NATIVE_TABLET_MIN_WIDTH } from "@app/common/features/ui-environment/utils/viewport-size";
import type {
  BrowserDeviceInfo,
  BrowserOrientation,
  PointerInputType,
} from "@/features/ui-environment/types";

export type DashboardViewType = "mobilePhone" | "mobileTablet" | "desktop";
type DashboardLayoutMode = "phone" | "tablet" | "desktop";
export type DashboardOrientation = BrowserOrientation;

export interface DashboardViewState {
  layoutMode: DashboardLayoutMode;
  orientation: DashboardOrientation;
  viewType: DashboardViewType;
  isTouchDevice: boolean;
  supportsPrimaryHover: boolean;
  lastPointerType: PointerInputType;
  shouldUseHoverInteractions: boolean;
  isMobileAppWebView: boolean;
  isMobilePreview: boolean;
}

const TABLET_MIN_SHORT_EDGE = 768;
const TABLET_MAX_SHORT_EDGE = 1024;
const TABLET_MAX_VIEWPORT_WIDTH = 1024;

export function getDashboardViewState(params: {
  forceMobile: boolean;
  deviceInfo?: Pick<
    BrowserDeviceInfo,
    | "isTouchDevice"
    | "supportsPrimaryHover"
    | "lastPointerType"
    | "shouldUseHoverInteractions"
    | "isMobileAppWebView"
    | "isMobilePreview"
    | "presentation"
    | "nativeMobileDeviceType"
  >;
  viewportHeight: number;
  viewportWidth: number;
}): DashboardViewState {
  const orientation: DashboardOrientation =
    params.viewportWidth > params.viewportHeight ? "landscape" : "portrait";

  const shortestEdge = Math.min(params.viewportWidth, params.viewportHeight);
  const isNativeWebPresentation =
    params.deviceInfo?.isMobileAppWebView === true &&
    params.deviceInfo.presentation === "web";
  const isNativeTouchPresentation =
    params.deviceInfo?.isMobileAppWebView === true &&
    params.deviceInfo.presentation === "touch";

  // The app knows its device. The window only tells if a tablet shows the app
  // in a narrow split screen, or if a foldable phone is open.
  const hasRoomForTabletLayout =
    (params.deviceInfo?.nativeMobileDeviceType === "tablet"
      ? params.viewportWidth
      : shortestEdge) >= NATIVE_TABLET_MIN_WIDTH;

  const shouldUsePhoneLayout = isNativeTouchPresentation
    ? !hasRoomForTabletLayout
    : !isNativeWebPresentation &&
      shortestEdge < TABLET_MIN_SHORT_EDGE &&
      (params.deviceInfo == null ||
        params.forceMobile ||
        params.deviceInfo.isTouchDevice === true ||
        params.deviceInfo.isMobilePreview === true);

  if (shouldUsePhoneLayout) {
    return {
      layoutMode: "phone",
      orientation,
      viewType: "mobilePhone",
      isTouchDevice: params.deviceInfo?.isTouchDevice ?? false,
      supportsPrimaryHover: params.deviceInfo?.supportsPrimaryHover ?? true,
      lastPointerType: params.deviceInfo?.lastPointerType ?? null,
      shouldUseHoverInteractions:
        params.deviceInfo?.shouldUseHoverInteractions ?? true,
      isMobileAppWebView: params.deviceInfo?.isMobileAppWebView ?? false,
      isMobilePreview: params.deviceInfo?.isMobilePreview ?? false,
    };
  }

  const shouldUseTabletLayout =
    !isNativeWebPresentation &&
    (isNativeTouchPresentation ||
      params.forceMobile ||
      params.viewportWidth <= TABLET_MAX_VIEWPORT_WIDTH ||
      (params.deviceInfo?.isTouchDevice === true &&
        shortestEdge <= TABLET_MAX_SHORT_EDGE));

  const layoutMode: DashboardLayoutMode = shouldUseTabletLayout
    ? "tablet"
    : "desktop";

  return {
    orientation,
    layoutMode,
    viewType: shouldUseTabletLayout ? "mobileTablet" : "desktop",
    isTouchDevice: params.deviceInfo?.isTouchDevice ?? false,
    supportsPrimaryHover: params.deviceInfo?.supportsPrimaryHover ?? true,
    lastPointerType: params.deviceInfo?.lastPointerType ?? null,
    shouldUseHoverInteractions:
      params.deviceInfo?.shouldUseHoverInteractions ?? true,
    isMobileAppWebView: params.deviceInfo?.isMobileAppWebView ?? false,
    isMobilePreview: params.deviceInfo?.isMobilePreview ?? false,
  };
}
