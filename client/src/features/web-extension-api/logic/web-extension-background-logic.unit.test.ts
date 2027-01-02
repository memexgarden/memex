import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BackgroundModuleDeps } from "@/features/core/live/background-worker/common";
import {
  createRpcClient,
  createRpcServer,
} from "@/features/web-extension-rpc/utils/web-extension-rpc";
import { installFakeChromeRuntime } from "@/features/web-extension-rpc/utils/test-fixtures/chrome-ports";
import { WebExtensionRpcTransport } from "@/features/web-extension-rpc/utils/transports/web-extension";
import type { WebExtensionBackgroundRemoteInterface } from "./types";
import { WebExtensionBackgroundLogic } from "./web-extension-background-logic";

/** The background module behind the extension's RPC transport, called from tab 42. */
function setup() {
  installFakeChromeRuntime({ callingTabId: 42 });
  const openedUrls: string[] = [];
  const openedPopups: Array<{ url: string; width: number; height: number }> =
    [];
  const elementRequests: unknown[] = [];
  const logic = new WebExtensionBackgroundLogic({
    ...({} as BackgroundModuleDeps),
    navigationService: {
      getRuntimeUrl: (path) => `chrome-extension://memex/${path}`,
      openTab: async (url) => void openedUrls.push(url),
      openPopup: (url, options) =>
        Effect.sync(() => void openedPopups.push({ url, ...options })),
    },
    pageElementService: {
      notifyWhenCustomElementDefined: async (args) =>
        void elementRequests.push(args),
    },
  });
  const transport = new WebExtensionRpcTransport({});
  createRpcServer(transport, { webExtension: logic } as never);
  const client = createRpcClient<{
    webExtension: WebExtensionBackgroundRemoteInterface;
  }>(transport);
  return {
    webExtension: client.webExtension,
    openedUrls,
    openedPopups,
    elementRequests,
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("WebExtensionBackgroundLogic over RPC", () => {
  it("opens the permission prompt with its reason", async () => {
    const { webExtension, openedUrls, openedPopups } = setup();
    await webExtension.openPermissionPrompt({ reason: "video-transcription" });
    await webExtension.openTab({ url: "https://example.com" });
    expect(openedPopups).toEqual([
      {
        url: "chrome-extension://memex/prompt.html?mode=permissions&reason=video-transcription",
        width: 460,
        height: 560,
      },
    ]);
    expect(openedUrls).toEqual(["https://example.com"]);
  });

  it("tells the calling tab about a custom element", async () => {
    const { webExtension, elementRequests } = setup();
    await webExtension.notifyWhenCustomElementDefined({
      tagName: "shreddit-post",
      eventName: "ready",
    });
    expect(elementRequests).toEqual([
      { tabId: 42, tagName: "shreddit-post", eventName: "ready" },
    ]);
  });
});
