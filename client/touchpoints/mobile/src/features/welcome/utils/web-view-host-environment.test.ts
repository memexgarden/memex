import { createContext, runInContext } from "node:vm";
import { expect, it } from "vitest";
import type { HostEnvironment } from "@app/common/features/ui-environment/utils/host-environment";
import { setupTestServices } from "../../core/tests/test-services";
import { NativeHostEnvironmentService } from "../services/native-host-environment-service";
import { getHostEnvironment } from "../ui/native-session-values";
import { buildInjectedJavaScriptBeforeContentLoaded } from "./web-view-injected-scripts";

interface Device {
  platform: "ios" | "android";
  screen: [width: number, height: number];
  window?: [width: number, height: number];
  isPad?: boolean;
}

/** Starts a page in the app on this device. The page reads its host live. */
function openPage(device: Device, { mouse = false } = {}) {
  const pointer = { mouse };
  const size = ([width, height]: [number, number]) => ({
    width,
    height,
    scale: 2,
    fontScale: 1,
  });
  const nativeHostEnvironment = new NativeHostEnvironmentService({
    platform: device.platform,
    isPad: device.isPad ?? false,
    isMacCatalyst: false,
    interfaceIdiom: undefined,
    nativeModule: undefined,
    dimensions: {
      get: (dimension) =>
        size(
          dimension === "screen"
            ? device.screen
            : (device.window ?? device.screen),
        ),
      addEventListener: () => ({ remove() {} }),
    },
    keyboard: {
      metrics: () => null,
      addListener: () => ({ remove() {} }),
    },
  });
  const page = createContext({
    matchMedia: (query: string) => ({
      get matches() {
        return query === "(any-hover: hover)" && pointer.mouse;
      },
    }),
  });
  runInContext(
    buildInjectedJavaScriptBeforeContentLoaded({
      preloadScript: "",
      hostEnvironment: getHostEnvironment({
        services: { ...setupTestServices(), nativeHostEnvironment },
      }),
    }),
    page,
  );
  return {
    pointer,
    host: () => page.__memexHostEnvironment as HostEnvironment,
  };
}

const phones: [string, Device][] = [
  ["small iPhone", { platform: "ios", screen: [375, 667] }],
  ["large iPhone", { platform: "ios", screen: [440, 956] }],
  ["Android phone", { platform: "android", screen: [412, 915] }],
  ["Android phone on its side", { platform: "android", screen: [915, 412] }],
  ["folded phone", { platform: "android", screen: [373, 841] }],
  [
    "Android tablet in a narrow split screen",
    { platform: "android", screen: [1280, 800], window: [420, 800] },
  ],
];

const tablets: [string, Device][] = [
  ["iPad mini", { platform: "ios", isPad: true, screen: [744, 1133] }],
  ["13-inch iPad", { platform: "ios", isPad: true, screen: [1032, 1376] }],
  ["small Android tablet", { platform: "android", screen: [600, 960] }],
  ["Android tablet on its side", { platform: "android", screen: [1280, 800] }],
  ["very large Android tablet", { platform: "android", screen: [1200, 1920] }],
  [
    "Android tablet in a wide split screen",
    { platform: "android", screen: [1280, 800], window: [640, 800] },
  ],
  ["unfolded phone", { platform: "android", screen: [673, 841] }],
];

it.each(phones)(
  "%s is used as a phone, with or without a mouse",
  (_name, device) => {
    const phone = { presentation: "touch", deviceType: "phone" };
    expect(openPage(device).host()).toMatchObject(phone);
    expect(openPage(device, { mouse: true }).host()).toMatchObject(phone);
  },
);

it.each(tablets)(
  "%s is a desktop only while a trackpad or mouse is connected",
  (_name, device) => {
    const tablet = { presentation: "touch", deviceType: "tablet" };
    const desktop = { presentation: "web", deviceType: "desktop" };
    const page = openPage(device);
    expect(page.host()).toMatchObject(tablet);
    page.pointer.mouse = true;
    expect(page.host()).toMatchObject(desktop);
    page.pointer.mouse = false;
    expect(page.host()).toMatchObject(tablet);
    expect(openPage(device, { mouse: true }).host()).toMatchObject(desktop);
  },
);
