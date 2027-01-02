import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import { ExtensionConnectWindowService } from "../services/extension-connect-window-service";
import { BackendProfilesStorage } from "../storage/backend-profiles-storage";
import { loadBackendProfileStore } from "../utils/extension/backend-profile-store";
import {
  HOSTED_ID,
  HOSTED_ORIGIN,
  TEAM_ID,
  TEAM_ORIGIN,
  createBackendProfileRuntime,
  disposeBackendProfileRuntime,
  endExtensionLocks,
} from "../utils/extension/test-backend-profile-runtime";
import {
  EXTENSION_ID,
  sessionTokens,
} from "../utils/extension/test-extension-browser";
import { ExtensionPairingBackgroundLogic } from "./extension-pairing-background-logic";

let runtime: ReturnType<typeof createBackendProfileRuntime>;

const pageSender = (origin: string) =>
  ({
    id: EXTENSION_ID,
    frameId: 0,
    tab: { id: 7 },
    url: `${origin}/auth`,
  }) as chrome.runtime.MessageSender;

beforeEach(() => {
  runtime = createBackendProfileRuntime();
});

afterEach(async () => {
  await endExtensionLocks();
  disposeBackendProfileRuntime();
});

describe("ExtensionPairingBackgroundLogic Rule W completion", () => {
  it("finishes saving the server when cleanup happens during session restore", async () => {
    runtime.addServer(TEAM_ORIGIN, TEAM_ID);
    const restoreStarted = Promise.withResolvers<void>();
    const restoreDone = Promise.withResolvers<void>();
    const onServerChanged = vi.fn();
    const storage = new BackendProfilesStorage({
      storage: chrome.storage.local,
      locks: navigator.locks,
    });
    const logic = new ExtensionPairingBackgroundLogic({
      storage: { backendProfiles: storage },
      services: {
        connectWindow: new ExtensionConnectWindowService({
          webExtAPIs: chrome,
        }),
        backendProfileHttp: {
          exchangePairingCode: () => Effect.succeed(sessionTokens("alice")),
        },
      },
      extensionId: EXTENSION_ID,
      promptUrl: runtime.browser.extensionPage.url,
      getPairingAuth: (profile) => ({
        restoreSession: async (tokens) => {
          restoreStarted.resolve();
          await restoreDone.promise;
          await chrome.storage.local.set({
            [profile.authStorageKey]: JSON.stringify({
              access_token: tokens.access_token,
              user: { id: "alice" },
            }),
          });
          return {} as never;
        },
      }),
      onServerChanged,
    });

    const requesting = runBoundaryEffect(
      logic.requestConnect(pageSender(TEAM_ORIGIN)),
    );
    await vi.waitFor(() => expect(logic.pendingRequests()).toHaveLength(1));
    await runBoundaryEffect(
      logic.approve(logic.pendingRequests()[0]!.requestId),
    );
    const approval = (await requesting) as {
      status: "approved";
      instanceId: string;
      nonce: string;
    };

    const completing = runBoundaryEffect(
      logic.complete(
        {
          type: "MEMEX_EXTENSION_PAIRING_READY",
          instanceId: approval.instanceId,
          nonce: approval.nonce,
          code: "c".repeat(40),
        },
        pageSender(TEAM_ORIGIN),
      ),
    );
    await restoreStarted.promise;
    await logic.cleanup();
    restoreDone.resolve();
    expect(await completing).toEqual({ status: "success" });

    expect(runtime.signedInAccount(TEAM_ORIGIN, TEAM_ID)).toBe("alice");
    expect(
      (await runBoundaryEffect(loadBackendProfileStore())).activeProfileId,
    ).toBe(TEAM_ID);
    expect(onServerChanged).toHaveBeenCalledOnce();
  });

  it("finishes switching to Memex Cloud when cleanup happens during session removal", async () => {
    runtime.addServer(TEAM_ORIGIN, TEAM_ID);
    runtime.addServer(HOSTED_ORIGIN, HOSTED_ID);
    runtime.startBackground();
    await runtime.connectServer(TEAM_ORIGIN, "team-user");
    await runtime.signInThroughLink(HOSTED_ORIGIN, HOSTED_ID, "old-cloud");

    const removeStarted = Promise.withResolvers<void>();
    const removeDone = Promise.withResolvers<void>();
    const originalRemove = chrome.storage.local.remove.bind(
      chrome.storage.local,
    );
    chrome.storage.local.remove = async (key: string) => {
      removeStarted.resolve();
      await removeDone.promise;
      await originalRemove(key);
    };
    const onServerChanged = vi.fn();
    const storage = new BackendProfilesStorage({
      storage: chrome.storage.local,
      locks: navigator.locks,
    });
    const logic = new ExtensionPairingBackgroundLogic({
      storage: { backendProfiles: storage },
      services: {
        connectWindow: new ExtensionConnectWindowService({
          webExtAPIs: chrome,
        }),
        backendProfileHttp: runtime.http,
      },
      extensionId: EXTENSION_ID,
      promptUrl: runtime.browser.extensionPage.url,
      getPairingAuth: () => ({ restoreSession: async () => ({}) as never }),
      onServerChanged,
    });

    const requesting = runBoundaryEffect(
      logic.requestConnect(pageSender(HOSTED_ORIGIN)),
    );
    await vi.waitFor(() => expect(logic.pendingRequests()).toHaveLength(1));
    const approving = runBoundaryEffect(
      logic.approve(logic.pendingRequests()[0]!.requestId),
    );
    await removeStarted.promise;
    await logic.cleanup();
    removeDone.resolve();
    await approving;
    expect(await requesting).toEqual({ status: "connected" });

    expect(runtime.signedInAccount(HOSTED_ORIGIN, HOSTED_ID)).toBeUndefined();
    expect(
      (await runBoundaryEffect(loadBackendProfileStore())).activeProfileId,
    ).toBe(HOSTED_ID);
    expect(onServerChanged).toHaveBeenCalledOnce();
  });
});
