import { expect, it } from "vitest";
import { getDashboardViewState } from "./dashboard-view-state";

type DeviceInfo = NonNullable<
  Parameters<typeof getDashboardViewState>[0]["deviceInfo"]
>;

const touch = {
  isTouchDevice: true,
  supportsPrimaryHover: false,
  lastPointerType: null,
  shouldUseHoverInteractions: false,
  isMobileAppWebView: true,
  isMobilePreview: false,
  presentation: "touch",
} as const;
const phone: DeviceInfo = { ...touch, nativeMobileDeviceType: "phone" };
const tablet: DeviceInfo = { ...touch, nativeMobileDeviceType: "tablet" };
const tabletWithTrackpad: DeviceInfo = {
  ...touch,
  isTouchDevice: false,
  supportsPrimaryHover: true,
  shouldUseHoverInteractions: true,
  presentation: "web",
  nativeMobileDeviceType: "desktop",
};
const touchBrowser: DeviceInfo = {
  ...touch,
  isMobileAppWebView: false,
  presentation: "web",
};

it.each([
  ["iPhone", phone, 402, 874, "phone"],
  ["iPhone on its side", phone, 874, 402, "phone"],
  ["phone that was unfolded", phone, 673, 841, "tablet"],
  ["iPad mini", tablet, 744, 1133, "tablet"],
  ["13-inch iPad on its side", tablet, 1376, 1032, "tablet"],
  ["small Android tablet", tablet, 600, 960, "tablet"],
  ["very large Android tablet", tablet, 1920, 1200, "tablet"],
  ["tablet with its keyboard open", tablet, 1133, 380, "tablet"],
  ["tablet in a narrow split screen", tablet, 420, 1133, "phone"],
  ["iPad mini with a trackpad", tabletWithTrackpad, 744, 1133, "desktop"],
  ["13-inch iPad with a trackpad", tabletWithTrackpad, 1376, 1032, "desktop"],
  ["phone browser", touchBrowser, 402, 874, "phone"],
  ["small tablet browser", touchBrowser, 744, 1133, "phone"],
  ["tablet browser", touchBrowser, 820, 1180, "tablet"],
] as const)(
  "%s gets its layout",
  (_name, deviceInfo, viewportWidth, viewportHeight, layoutMode) => {
    expect(
      getDashboardViewState({
        deviceInfo,
        forceMobile: false,
        viewportWidth,
        viewportHeight,
      }).layoutMode,
    ).toBe(layoutMode);
  },
);
