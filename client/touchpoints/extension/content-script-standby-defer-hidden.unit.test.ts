// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryLoggerService } from "@app/common/features/core/services/memory-logger-service";
import { installFakeChromeRuntime } from "@/features/web-extension-rpc/utils/test-fixtures/chrome-ports";
import { startInPageStandby } from "./content-script-standby";

function setPageUrl(url: string) {
  (
    window as unknown as { happyDOM: { setURL(u: string): void } }
  ).happyDOM.setURL(url);
}

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => state,
  });
}

afterEach(() => {
  setVisibility("visible");
  vi.unstubAllGlobals();
  setPageUrl("https://example.com/");
});

describe("startInPageStandby defer-while-hidden & site-shell routing", () => {
  it("stays asleep with zero wake RPCs or UI loads while hidden on YouTube /watch, then loads site shell when visible", async () => {
    setPageUrl("https://www.youtube.com/watch?v=abc123");
    setVisibility("hidden");
    const { runtime } = installFakeChromeRuntime();
    const sendMessage = vi.fn(async () => ({
      plan: { kind: "signed-out" },
      page: null,
    }));
    vi.stubGlobal("chrome", {
      runtime: Object.assign(runtime, { id: "memex", sendMessage }),
    });

    const startUi = vi.fn(async () => {});
    const startSiteShell = vi.fn(async () => {});
    const onVisible = vi.fn();

    const stop = startInPageStandby({
      logger: new MemoryLoggerService(),
      startUi,
      startSiteShell,
      onVisible,
      importToolbar: vi.fn(async () => {
        throw new Error("should not load toolbar");
      }),
      loadSiteButtons: vi.fn(),
      onBlockedAddress: vi.fn(),
      onResumed: vi.fn(),
      onRemoved: vi.fn(),
    });

    try {
      expect(sendMessage).not.toHaveBeenCalled();
      expect(startUi).not.toHaveBeenCalled();
      expect(startSiteShell).not.toHaveBeenCalled();
      expect(onVisible).not.toHaveBeenCalled();

      setVisibility("visible");
      document.dispatchEvent(new Event("visibilitychange"));

      expect(onVisible).toHaveBeenCalledTimes(1);
      expect(startSiteShell).toHaveBeenCalledTimes(1);
      expect(startUi).not.toHaveBeenCalled();
      expect(sendMessage).not.toHaveBeenCalled();
    } finally {
      stop();
    }
  });

  it("stays asleep on YouTube homepage and loads site shell on SPA navigation to /watch", async () => {
    setPageUrl("https://www.youtube.com/");
    setVisibility("visible");
    const { runtime } = installFakeChromeRuntime();
    const sendMessage = vi.fn(async () => ({
      plan: { kind: "signed-out" },
      page: null,
    }));
    vi.stubGlobal("chrome", {
      runtime: Object.assign(runtime, { id: "memex", sendMessage }),
    });

    const startUi = vi.fn(async () => {});
    const startSiteShell = vi.fn(async () => {});

    const stop = startInPageStandby({
      logger: new MemoryLoggerService(),
      startUi,
      startSiteShell,
      importToolbar: vi.fn(async () => {
        throw new Error("should not load toolbar");
      }),
      loadSiteButtons: vi.fn(),
      onBlockedAddress: vi.fn(),
      onResumed: vi.fn(),
      onRemoved: vi.fn(),
    });

    try {
      expect(startSiteShell).not.toHaveBeenCalled();
      expect(startUi).not.toHaveBeenCalled();
      expect(sendMessage).toHaveBeenCalledTimes(1);

      setPageUrl("https://www.youtube.com/watch?v=xyz789");
      window.dispatchEvent(new PopStateEvent("popstate"));

      expect(startSiteShell).toHaveBeenCalledTimes(1);
      expect(startUi).not.toHaveBeenCalled();
    } finally {
      stop();
    }
  });
});
