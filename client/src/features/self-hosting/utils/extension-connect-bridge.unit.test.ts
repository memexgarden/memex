// @vitest-environment happy-dom
import { Effect } from "effect";
import type { DetachedWindowAPI } from "happy-dom";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { MEMEX_RUNTIME_CONFIG_GLOBAL } from "@app/common/features/self-hosting/types";
import { getClientPublicEndpoints } from "@/features/core/utils/api-url";
import { setupSelfHostedPairingContentBridge } from "./extension/pairing-content-bridge";
import {
  completeExtensionConnect,
  connectExtensionWithSession,
  getExtensionConnectTarget,
  probeInstalledExtension,
  requestExtensionConnect,
} from "./extension-connect-bridge";
import {
  INSTANCE_ID,
  NONCE,
  installExtension,
} from "./test-installed-extension";

const CODE = "c".repeat(43);
const NO_ANSWER =
  "The Memex extension did not respond. Open chrome://extensions in a new tab. Turn Memex off and back on, then refresh this page.";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const bridgeElements = () =>
  document.querySelectorAll('[id^="memex-extension-pairing-"]').length;

it("finds no extension in a browser without it, after a short wait", async () => {
  vi.useFakeTimers();
  const probe = Effect.runPromise(probeInstalledExtension());
  await vi.advanceTimersByTimeAsync(300);

  expect(await probe).toEqual({ installed: false, accountId: null });
  expect(bridgeElements()).toBe(0);
});

it("finds an extension whose content script listens only after the page asked", async () => {
  vi.useFakeTimers();
  const probe = Effect.runPromise(probeInstalledExtension());
  await vi.advanceTimersByTimeAsync(60);
  const extension = installExtension();
  await vi.advanceTimersByTimeAsync(50);

  expect(await probe).toEqual({ installed: true, accountId: null });
  expect(extension.types()).toEqual(["MEMEX_EXTENSION_CONNECT_PROBE"]);
  expect(bridgeElements()).toBe(0);
});

it.each(["account", null])(
  "tells the account of the extension on this server: %s",
  async (accountId) => {
    installExtension({
      probe: { status: "ok", isActiveOrigin: true, accountId },
    });

    expect(await Effect.runPromise(probeInstalledExtension())).toEqual({
      installed: true,
      accountId,
    });
    expect(bridgeElements()).toBe(0);
  },
);

it("waits longer for an extension whose background still starts", async () => {
  vi.useFakeTimers();
  const answer = Promise.withResolvers<object>();
  installExtension({ probe: answer.promise });
  const probe = Effect.runPromise(probeInstalledExtension());
  await vi.advanceTimersByTimeAsync(1_000);
  answer.resolve({ status: "ok", isActiveOrigin: true, accountId: "account" });

  expect(await probe).toEqual({ installed: true, accountId: "account" });
});

it("fails when an installed extension cannot answer the probe", async () => {
  installExtension({ probe: { status: "error", message: "No background" } });
  await expect(Effect.runPromise(probeInstalledExtension())).rejects.toThrow(
    "No background",
  );
});

it("gives the same recovery steps when the worker ignores the probe and retry", async () => {
  const { happyDOM } = window as typeof window & {
    happyDOM: DetachedWindowAPI;
  };
  happyDOM.setURL("https://team.example/auth");
  vi.stubGlobal("chrome", {
    runtime: {
      sendMessage: (_message: object, _options: object, answer: () => void) =>
        queueMicrotask(answer),
    },
  });
  onTestFinished(setupSelfHostedPairingContentBridge());

  await expect(Effect.runPromise(probeInstalledExtension())).rejects.toThrow(
    NO_ANSWER,
  );
  const { result, createCode } = connect();
  await expect(result).rejects.toThrow(NO_ANSWER);
  expect(createCode).not.toHaveBeenCalled();
});

it("gives the person minutes to answer the request", async () => {
  vi.useFakeTimers();
  const answer = Promise.withResolvers<object>();
  installExtension({ connect: answer.promise });
  const request = Effect.runPromise(requestExtensionConnect());
  await vi.advanceTimersByTimeAsync(4 * 60_000);
  answer.resolve({ status: "denied" });

  expect(await request).toEqual({ status: "denied" });
});

it("stops the wait for a request that nobody answers", async () => {
  vi.useFakeTimers();
  installExtension({ connect: new Promise<object>(() => {}) });
  const request = expect(connect().result).rejects.toThrow(NO_ANSWER);
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  await request;
  expect(bridgeElements()).toBe(0);
});

it("tells soon that no extension takes the request", async () => {
  vi.useFakeTimers();
  const request = Effect.runPromise(requestExtensionConnect());
  await vi.advanceTimersByTimeAsync(300);

  expect(await request).toEqual({ status: "error", message: NO_ANSWER });
});

it("refuses an answer that is not JSON", async () => {
  installExtension({ complete: "{" });
  await expect(
    Effect.runPromise(
      completeExtensionConnect({
        instanceId: INSTANCE_ID,
        nonce: NONCE,
        code: CODE,
      }),
    ),
  ).rejects.toThrow("The extension returned an invalid response");
});

function connect() {
  const createCode = vi.fn(() => Effect.succeed({ code: CODE, expiresAt: 1 }));
  const refreshIdToken = vi.fn(async () => ({ accessToken: "token-1" }));
  const result = Effect.runPromise(
    connectExtensionWithSession({
      auth: { refreshIdToken },
      extensionPairing: { createCode },
      publicOrigin: "https://team.example",
      extensionId: "extension",
    } as never),
  );
  return { createCode, refreshIdToken, result };
}

it("gives the extension a code of the server for a fresh session", async () => {
  const extension = installExtension();
  const { createCode, result } = connect();

  expect(await result).toBe("connected");
  expect(createCode).toHaveBeenCalledExactlyOnceWith({
    publicOrigin: "https://team.example",
    extensionId: "extension",
    instanceId: INSTANCE_ID,
    nonce: NONCE,
    session: { accessToken: "token-1" },
  });
  expect(extension.received).toEqual([
    { type: "MEMEX_EXTENSION_CONNECT_REQUEST" },
    {
      type: "MEMEX_EXTENSION_PAIRING_READY",
      instanceId: INSTANCE_ID,
      nonce: NONCE,
      code: CODE,
    },
  ]);
});

it("creates no code when the person denies the request", async () => {
  installExtension({ connect: { status: "denied" } });
  const { createCode, refreshIdToken, result } = connect();

  expect(await result).toBe("denied");
  expect(refreshIdToken).not.toHaveBeenCalled();
  expect(createCode).not.toHaveBeenCalled();
});

it.each([
  { connect: { status: "error", message: "Not a Memex server" } },
  { complete: { status: "error", message: "Not a Memex server" } },
])("passes on the failure of the extension: %o", async (answers) => {
  installExtension(answers);
  await expect(connect().result).rejects.toThrow("Not a Memex server");
});

it("uses the settings of the server, or those of Memex Cloud's extension", () => {
  expect(getExtensionConnectTarget()).toEqual({
    publicOrigin: getClientPublicEndpoints().publicOrigin,
    extensionId: "jafcdndekgfbdajgmkiogbjackacckdp",
  });

  vi.stubGlobal(MEMEX_RUNTIME_CONFIG_GLOBAL, {
    instanceId: INSTANCE_ID,
    publicOrigin: "https://team.example",
    extensionId: "b".repeat(32),
  });
  expect(getExtensionConnectTarget()).toEqual({
    publicOrigin: "https://team.example",
    extensionId: "b".repeat(32),
  });
});

it("speaks the language of the extension's content script", async () => {
  const { happyDOM } = window as typeof window & {
    happyDOM: DetachedWindowAPI;
  };
  happyDOM.setURL("https://team.example/auth");
  const answers: Record<string, object> = {
    MEMEX_EXTENSION_CONNECT_PROBE: { status: "ok", isActiveOrigin: false },
    MEMEX_EXTENSION_CONNECT_REQUEST: {
      status: "approved",
      instanceId: INSTANCE_ID,
      nonce: NONCE,
    },
    MEMEX_EXTENSION_PAIRING_READY: { status: "success" },
  };
  const sendMessage = vi.fn(
    (
      message: { type: string },
      _options: object,
      answer: (response: object) => void,
    ) => queueMicrotask(() => answer(answers[message.type])),
  );
  vi.stubGlobal("chrome", { runtime: { sendMessage } });
  onTestFinished(setupSelfHostedPairingContentBridge());

  expect(await Effect.runPromise(probeInstalledExtension())).toEqual({
    installed: true,
    accountId: null,
  });
  expect(await connect().result).toBe("connected");
  expect(sendMessage).toHaveBeenLastCalledWith(
    {
      type: "MEMEX_EXTENSION_PAIRING_READY",
      instanceId: INSTANCE_ID,
      nonce: NONCE,
      code: CODE,
    },
    {},
    expect.any(Function),
  );
});

it("tells the page why the extension cannot answer", async () => {
  const { happyDOM } = window as typeof window & {
    happyDOM: DetachedWindowAPI;
  };
  happyDOM.setURL("https://team.example/auth");
  const runtime = {
    lastError: { message: "No background" },
    sendMessage: (_message: object, _options: object, answer: () => void) =>
      queueMicrotask(answer),
  };
  vi.stubGlobal("chrome", { runtime });
  onTestFinished(setupSelfHostedPairingContentBridge());

  await expect(Effect.runPromise(probeInstalledExtension())).rejects.toThrow(
    "No background",
  );

  runtime.sendMessage = () => {
    throw new Error("Extension context invalidated.");
  };
  await expect(Effect.runPromise(probeInstalledExtension())).rejects.toThrow(
    "Extension context invalidated.",
  );
});

it.each([
  JSON.stringify({ type: "RPC_REQUEST", moduleName: "auth" }),
  "null",
  "{",
])(
  "keeps a message that is not of a sign-in from the background: %s",
  (text) => {
    const { happyDOM } = window as typeof window & {
      happyDOM: DetachedWindowAPI;
    };
    happyDOM.setURL("https://other.example/login");
    const sendMessage = vi.fn();
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    onTestFinished(setupSelfHostedPairingContentBridge());

    const element = document.createElement("meta");
    element.id = `memex-extension-pairing-request-${crypto.randomUUID()}`;
    element.textContent = text;
    document.documentElement.append(element);
    window.dispatchEvent(new Event("memex-extension-pairing-request-v1"));

    expect(element.isConnected).toBe(false);
    expect(sendMessage).not.toHaveBeenCalled();
  },
);
