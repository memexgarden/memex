import type { Browser } from "@e2e-dev/web";

/**
 * Opens the web app as the native app does on a tablet or phone. The native
 * app gives each page a description of its device, and describes a tablet as
 * a desktop while a mouse is connected. A headless browser always has a mouse,
 * so `setMouse` says if one is connected. Call it before the first page opens.
 *
 * This checks what the web app does with that description. The script of the
 * native app that gives it has its own test, web-view-host-environment.test.ts.
 */
export async function openInApp(
  browser: Browser,
  deviceType: "phone" | "tablet",
) {
  await browser.addInitScript((device) => {
    const query = "(any-hover: hover)";
    const pointer = Object.assign(new EventTarget(), {
      matches: false,
      media: query,
    });
    const matchMedia = window.matchMedia.bind(window);
    const capabilities = {
      nativeShell: true,
      nativeBrowser: false,
      nativeOAuth: false,
      nativePurchases: false,
      nativeRestorePurchases: false,
      nativeShare: false,
    };
    Object.assign(window, {
      matchMedia: (media: string) =>
        media === query ? pointer : matchMedia(media),
      e2eSetMouse: (matches: boolean) => {
        pointer.matches = matches;
        pointer.dispatchEvent(new Event("change"));
      },
    });
    Object.defineProperty(window, "__memexHostEnvironment", {
      get: () =>
        device === "tablet" && pointer.matches
          ? { presentation: "web", deviceType: "desktop", capabilities }
          : { presentation: "touch", deviceType: device, capabilities },
    });
  }, deviceType);
  return {
    setMouse: async (connected: boolean) => {
      await browser.evaluate((matches) => {
        const setMouse = Reflect.get(window, "e2eSetMouse") as (
          value: boolean,
        ) => void;
        setMouse(matches);
        return null;
      }, connected);
    },
  };
}
