import { expect, it, onTestFinished, vi } from "vitest";
import type { RegisteredModule } from "@/features/web-extension-rpc/types";
import { startWebExtensionRpcCallAttempt } from "@/features/web-extension-rpc/utils/web-extension-rpc-call-attempt";
import { installFakeChromeRuntime } from "@/features/web-extension-rpc/utils/test-fixtures/chrome-ports";
import { WebExtensionRpcTransport } from "@/features/web-extension-rpc/utils/transports/web-extension";
import { StandbyChannel } from "./standby-channel";

/** A background that the channel can call over the connections of Chrome. */
function setupChannel(
  options?: Parameters<typeof installFakeChromeRuntime>[0],
) {
  const { runtime } = installFakeChromeRuntime(options);
  const readPagePlan = vi.fn(async ({ url }: { url: string }) => `plan ${url}`);
  const background = new WebExtensionRpcTransport({});
  background.register("inPageStandby", {
    readPagePlan,
  } as unknown as RegisteredModule);
  onTestFinished(() => background.destroy());
  const channel = new StandbyChannel(runtime as never);
  const url = "http://example.com/";
  return {
    readPagePlan,
    readPlan: () =>
      channel.call(
        "inPageStandby",
        "readPagePlan",
        [{ url }],
        new AbortController().signal,
      ),
  };
}

it("reaches the background from a page without https", async () => {
  // Chrome leaves out `randomUUID` there.
  vi.stubGlobal("crypto", {});
  onTestFinished(() => void vi.unstubAllGlobals());
  const { readPlan } = setupChannel();
  expect(await readPlan()).toBe("plan http://example.com/");
});

it("asks again when the call did not reach the background", async () => {
  const { readPlan, readPagePlan } = setupChannel({
    onBeforeConnect: (attempt) => {
      if (attempt === 0) throw new Error("Could not establish connection.");
    },
  });
  expect(await readPlan()).toBe("plan http://example.com/");
  expect(readPagePlan).toHaveBeenCalledOnce();
});

it("does not ask again when the background answered with an error about a connection", async () => {
  const { readPlan, readPagePlan } = setupChannel();
  readPagePlan.mockRejectedValue(
    new Error("Could not establish connection to the database"),
  );
  await expect(readPlan()).rejects.toThrow("to the database");
  expect(readPagePlan).toHaveBeenCalledOnce();
});

it("gives the UI a call whose connection is older than the handover", async () => {
  const { runtime } = installFakeChromeRuntime();
  const channel = new StandbyChannel(runtime as never);
  const callUi = vi.fn();
  channel.serve({
    answers: {},
    uiCalls: { ui: { openSidebar: true } },
    callUi,
  });
  const ui = new WebExtensionRpcTransport({ runtimeEvents: channel.uiEvents });
  onTestFinished(() => ui.destroy());
  ui.register("ui", {
    openSidebar: async () => "opened",
  } as unknown as RegisteredModule);

  // The connection is there at once, and its message comes a moment later.
  const { promise } = startWebExtensionRpcCallAttempt({
    request: {
      type: "RPC_REQUEST",
      id: "call-1",
      moduleName: "ui",
      methodName: "openSidebar",
      args: ["notes"],
    },
    attempt: 0,
    tabId: undefined,
    signal: undefined,
    timeoutMs: 1_000,
    trace: () => {},
    onStreamEnd: () => {},
    onStreamError: () => {},
  });
  channel.release();
  expect(await promise).toBe("opened");
  expect(callUi).not.toHaveBeenCalled();
});
