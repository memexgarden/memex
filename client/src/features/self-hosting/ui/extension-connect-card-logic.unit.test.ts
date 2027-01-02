// @vitest-environment happy-dom
import { Effect } from "effect";
import type { DetachedWindowAPI } from "happy-dom";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { MEMEX_RUNTIME_CONFIG_GLOBAL } from "@app/common/features/self-hosting/types";
import { EXTENSION_NO_RESPONSE } from "../types";
import { setupSelfHostedPairingContentBridge } from "../utils/extension/pairing-content-bridge";
import { installExtension } from "../utils/test-installed-extension";
import { ExtensionConnectCardLogic } from "./extension-connect-card-logic";

async function openCard({
  initialError = null as string | null,
  signOut = async () => {},
  renewExtensionLink = async () => {},
} = {}) {
  const events: string[] = [];
  const captureError = vi.fn();
  const logic = new ExtensionConnectCardLogic({
    auth: {
      refreshIdToken: async () => ({ accessToken: "token-1" }),
      renewExtensionLink,
      signOut,
    },
    extensionPairing: {
      createCode: () => Effect.succeed({ code: "c".repeat(43), expiresAt: 1 }),
    },
    bgModules: { errorHandling: { events: { emitDetached: captureError } } },
    globalLogic: {
      clearWebsiteAuthentication: () => void events.push("cleared"),
    },
    initialInputs: {
      initialError,
      onConnected: () => void events.push("connected"),
      onSignedOut: () => void events.push("signed out"),
    },
  } as never);
  await logic.initialize();
  return { logic, events, captureError };
}

beforeEach(() => {
  vi.stubGlobal(MEMEX_RUNTIME_CONFIG_GLOBAL, {
    publicOrigin: "https://team.example",
    extensionId: "b".repeat(32),
  });
});
afterEach(() => vi.unstubAllGlobals());

it("names the server and goes on after the connection", async () => {
  installExtension();
  const { logic, events, captureError } = await openCard();
  expect(logic.state.serverHost).toBe("team.example");
  await logic.connect();

  expect(logic.state.connectState).toBe("success");
  expect(events).toEqual(["connected"]);
  expect(captureError).not.toHaveBeenCalled();
});

it("stays after a denial, and the person can ask again", async () => {
  const extension = installExtension({ connect: { status: "denied" } });
  const { logic, events, captureError } = await openCard();
  await logic.connect();
  expect(logic.state).toMatchObject({ isDenied: true, connectError: null });
  expect(events).toEqual([]);
  expect(captureError).not.toHaveBeenCalled();

  extension.answerConnect({ status: "approved", instanceId: "i", nonce: "n" });
  await logic.connect();
  expect(logic.state.isDenied).toBe(false);
  expect(events).toEqual(["connected"]);
});

it("shows and reports a failure, and a retry clears it", async () => {
  const extension = installExtension({
    complete: { status: "error", message: "Code expired" },
  });
  const { logic, events, captureError } = await openCard({
    initialError: "The first try failed",
  });
  expect(logic.state.connectError).toBe("The first try failed");
  await logic.connect();
  expect(logic.state.connectError).toBe("Code expired");
  expect(captureError).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ error: new Error("Code expired") }),
  );
  expect(events).toEqual([]);

  extension.answerComplete({ status: "success" });
  await logic.connect();
  expect(logic.state.connectError).toBeNull();
  expect(events).toEqual(["connected"]);
});

it("returns control after a short probe when a retry gets no answer", async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const silent = new Promise<object>(() => {});
  const extension = installExtension({ probe: silent, connect: silent });
  const { logic, events, captureError } = await openCard({
    initialError: EXTENSION_NO_RESPONSE,
  });
  const retry = logic.connect();
  await vi.advanceTimersByTimeAsync(3_000);
  expect(logic.state.connectState).toBe("error");
  await retry;
  expect(extension.types()).toEqual(["MEMEX_EXTENSION_CONNECT_PROBE"]);
  expect(logic.state.connectError).toBe(EXTENSION_NO_RESPONSE);
  expect(captureError).toHaveBeenCalledOnce();
  expect(events).toEqual([]);
});

it("keeps recovery instructions when Chrome invalidates the extension", async () => {
  const { happyDOM } = window as typeof window & {
    happyDOM: DetachedWindowAPI;
  };
  happyDOM.setURL("https://team.example/auth");
  type Answer = (response: object) => void;
  const sendMessage = vi.fn(
    (_message: object, _options: object, _answer: Answer): void => {
      throw new Error("Extension context invalidated.");
    },
  );
  const answerOnce = (response: object) =>
    sendMessage.mockImplementationOnce((_message, _options, answer) =>
      queueMicrotask(() => answer(response)),
    );
  vi.stubGlobal("chrome", { runtime: { sendMessage } });
  onTestFinished(setupSelfHostedPairingContentBridge());
  const { logic, events, captureError } = await openCard({
    initialError: EXTENSION_NO_RESPONSE,
  });
  await logic.connect();
  expect(logic.state.connectError).toBe(EXTENSION_NO_RESPONSE);
  expect(captureError).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      error: expect.objectContaining({
        cause: new Error("Extension context invalidated."),
      }),
    }),
  );
  expect(events).toEqual([]);

  answerOnce({ status: "ok", isActiveOrigin: false });
  answerOnce({ status: "connected" });
  await logic.connect();
  expect(events).toEqual(["connected"]);
  expect(logic.state.connectError).toBeNull();
});

it("finishes the connection of a closed card without a navigation", async () => {
  const answer = Promise.withResolvers<object>();
  const extension = installExtension({ connect: answer.promise });
  const { logic, events } = await openCard();
  const connecting = logic.connect();
  await vi.waitFor(() => expect(extension.received).toHaveLength(1));
  await logic.cleanup();
  answer.resolve({ status: "approved", instanceId: "i", nonce: "n" });
  await connecting;

  await vi.waitFor(() =>
    expect(extension.types()).toEqual([
      "MEMEX_EXTENSION_CONNECT_REQUEST",
      "MEMEX_EXTENSION_PAIRING_READY",
    ]),
  );
  expect(events).toEqual([]);
});

it.each([
  { publicOrigin: "https://memex.garden", steps: ["renew", "ask"] },
  { publicOrigin: "https://team.example", steps: ["ask"] },
])(
  "renews the sign-in link before it asks the extension only on Memex Cloud: $publicOrigin",
  async ({ publicOrigin, steps }) => {
    vi.stubGlobal(MEMEX_RUNTIME_CONFIG_GLOBAL, { publicOrigin });
    const extension = installExtension({ connect: { status: "connected" } });
    const order: string[] = [];
    const { logic, events } = await openCard({
      renewExtensionLink: async () => {
        expect(extension.types()).toEqual([]);
        order.push("renew");
      },
    });
    await logic.connect();
    if (extension.types().length) order.push("ask");

    expect(order).toEqual(steps);
    expect(events).toEqual(["connected"]);
  },
);

it("signs out for another account", async () => {
  const { logic, events } = await openCard();
  await logic.signOutForOtherAccount();
  expect(events).toEqual(["cleared", "signed out"]);
});

it("leaves the website alone when the card closes during the sign-out", async () => {
  const answer = Promise.withResolvers<void>();
  const { logic, events } = await openCard({ signOut: () => answer.promise });
  const signingOut = logic.signOutForOtherAccount();
  await logic.cleanup();
  answer.resolve();
  await signingOut;
  await new Promise((done) => setTimeout(done));

  expect(events).toEqual([]);
});

it("keeps the account when the sign-out fails", async () => {
  const { logic, events, captureError } = await openCard({
    signOut: async () => {
      throw new Error("offline");
    },
  });
  await logic.signOutForOtherAccount();
  expect(logic.state.signOutError).toBe("offline");
  expect(captureError).toHaveBeenCalledOnce();
  expect(events).toEqual([]);
});
