// @vitest-environment happy-dom
import { Effect } from "effect";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  MOBILE_CONTENT_SCRIPT_ERROR_REPORT_MESSAGE_TYPE,
  MOBILE_SIDEBAR_CHUNKS_REQUEST_MESSAGE_TYPE,
} from "@/features/mobile-browser/ui/mobile-browser-messages";
import {
  ensureSidebarChunkRegistry,
  type SidebarChunkRegistryGlobal,
} from "./chunk-loader";
import { main } from "./core";

// The build makes these styles.
vi.mock("@/features/ui-theme/utils/shadow-root-styles", () => ({
  attachUiStylesToShadowRoot: () => {},
}));
// In the built script the registry loads this chunk through the app.
vi.mock("./drawer", () => ({
  bootPageHelperTools: () =>
    Effect.tryPromise(() =>
      (globalThis as SidebarChunkRegistryGlobal).__memexSidebarChunks!.import(
        "drawer",
      ),
    ),
}));

let messages: { type: string; requestId?: string; context?: string }[] = [];
const ofType = (type: string) =>
  messages.filter((message) => message.type === type);

async function startPageHelper() {
  const registry = ensureSidebarChunkRegistry();
  main();
  const request = await vi.waitFor(() => {
    const [sent] = ofType(MOBILE_SIDEBAR_CHUNKS_REQUEST_MESSAGE_TYPE);
    expect(sent, JSON.stringify(messages)).toBeDefined();
    return sent;
  });
  return { registry, requestId: request.requestId! };
}

beforeEach(() => {
  messages = [];
  // happy-dom has no animations, which the scroll areas read.
  Element.prototype.getAnimations = () => [];
  vi.stubGlobal("ReactNativeWebView", {
    postMessage: (message: string) => messages.push(JSON.parse(message)),
  });
});
afterEach(async () => {
  window.dispatchEvent(new Event("pagehide"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  vi.unstubAllGlobals();
});

it("reports no error when the user leaves the page while its tools load", async () => {
  await startPageHelper();

  window.dispatchEvent(new Event("pagehide"));
  await vi.waitFor(() =>
    expect(globalThis).not.toHaveProperty("__memexSidebarChunks"),
  );
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(ofType(MOBILE_CONTENT_SCRIPT_ERROR_REPORT_MESSAGE_TYPE)).toEqual([]);
});

it("reports page tools that do not load on the open page, once", async () => {
  const { registry, requestId } = await startPageHelper();

  registry.failRequest(requestId, "offline");

  await vi.waitFor(() =>
    expect(
      ofType(MOBILE_CONTENT_SCRIPT_ERROR_REPORT_MESSAGE_TYPE).map(
        ({ context }) => context,
      ),
    ).toEqual(["mobile-page-helper:page-tools-load"]),
  );
});

it.each([
  { app: "that supports it", supportsLibrarySearch: true, modes: 1 },
  { app: "from before the update", supportsLibrarySearch: undefined, modes: 0 },
])(
  "offers the library search modes in an app $app",
  async ({ supportsLibrarySearch, modes }) => {
    vi.stubGlobal("__memexSidebarRuntimeConfig", { supportsLibrarySearch });
    vi.stubGlobal("__memexHostEnvironment", {
      presentation: "touch",
      deviceType: "phone",
      capabilities: {
        nativeShell: true,
        nativeOAuth: true,
        nativePurchases: false,
        nativeRestorePurchases: false,
        nativeShare: false,
        nativeBrowser: true,
      },
    });
    await startPageHelper();

    const bars = await vi.waitFor(() => {
      const root = [...document.querySelectorAll("*")].find(
        (element) => element.shadowRoot,
      )?.shadowRoot;
      expect(root?.querySelector("[aria-label=Search]")).toBeTruthy();
      return root!;
    });
    expect(bars.querySelectorAll('[aria-label="Search mode"]')).toHaveLength(
      modes,
    );
  },
);
