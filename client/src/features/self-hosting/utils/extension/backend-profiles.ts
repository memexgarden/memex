import { Cause, Effect } from "effect";
import type { MemexAuthSessionClient } from "@/features/auth/types";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import { hasConfiguredExternalOrigin } from "./configured-external-origins";
export {
  resolveConfiguredExternalOrigins,
  isConfiguredExternalOriginSync,
} from "./configured-external-origins";
import {
  MEMEX_COMPATIBILITY_STORAGE_KEY,
  type CompatibilityStore,
  type MemexBackendProfile,
  type MemexBackendProfileStore,
  type MemexStoredCompatibility,
} from "@/features/self-hosting/utils/profiles";
import {
  requestExtensionUpdateIfAvailable,
  showCompatibility,
} from "./compatibility-signal";
import { buildMemexWebRuntimeConfig } from "@app/common/features/self-hosting/utils/build-web-runtime-config";
import {
  MEMEX_RUNTIME_CONFIG_GLOBAL,
  type GlobalWithMemexWebRuntimeConfig,
} from "@app/common/features/self-hosting/types";
import { createServerUpdateRuntime } from "./server-update";
import type { ErrorHandlingServiceInterface } from "@/features/error-handling/services/types";
import type {
  AdminUpdateServiceInterface,
  BackendProfileHttpServiceInterface,
  ExtensionUpdateServiceInterface,
} from "../../services/types";
import type {
  MemexServerUpdateNoticeMessage,
  MemexServerUpdateNoticeResponse,
} from "./server-update-messages";
import type { MemexBackendProfileCommand } from "../backend-profile-command";
import type { BackendProfileWakeEvents } from "./backend-profile-wake-events";
import {
  ConnectRefusedError,
  type ExtensionConnectWindowServiceInterface,
} from "../extension-pairing-helpers";
import { SERVER_NOT_IN_LIST } from "../server-error";
import { readExtensionStorage } from "../extension-storage";
import { getDefaultOrigin } from "./backend-profile-config";
import {
  loadBackendProfileStore,
  readBackendProfileStore,
  saveBackendProfileStore,
  withBackendProfileStoreLock,
} from "./backend-profile-store";
import { checkProfileCompatibility } from "../profile-compatibility";
import type { BackendProfilesBackgroundLogic } from "../../logic/backend-profiles-background-logic";
import type { ExtensionPairingBackgroundLogic } from "../../logic/extension-pairing-background-logic";

/** Only the extension's own pages, never a content script in a web page. */
function isExtensionPageSender(sender: chrome.runtime.MessageSender): boolean {
  if (sender.id !== chrome.runtime.id || !sender.url) return false;
  try {
    return (
      new URL(sender.url).origin === new URL(chrome.runtime.getURL("/")).origin
    );
  } catch {
    return false;
  }
}

const isServerChange = ({ action }: MemexBackendProfileCommand) =>
  action === "switch" ||
  action === "remove" ||
  action === "approve-connect" ||
  action === "deny-connect";

/** Asks a new custom default server before it takes the lock. */
function persistDefaultServer(): Effect.Effect<
  MemexBackendProfileStore,
  unknown
> {
  return Effect.gen(function* () {
    const first = yield* readBackendProfileStore();
    if (first.isStored) return first.store;
    const defaultOrigin = getDefaultOrigin();
    return yield* withBackendProfileStoreLock(
      Effect.gen(function* () {
        const { store, isStored } = yield* readBackendProfileStore(
          first.store.profiles.find(
            (entry) => entry.discovery.publicOrigin === defaultOrigin,
          ),
        );
        if (!isStored) yield* saveBackendProfileStore(store);
        return store;
      }),
    );
  });
}

function applyProfileRuntime(profile: MemexBackendProfile): void {
  (globalThis as GlobalWithMemexWebRuntimeConfig)[MEMEX_RUNTIME_CONFIG_GLOBAL] =
    buildMemexWebRuntimeConfig(profile.discovery, profile.authStorageKey);
}

export function initializeExtensionBackendProfile(
  options: { persistDefault?: boolean } = {},
): Promise<MemexBackendProfile> {
  return runBoundaryEffect(
    Effect.gen(function* () {
      // Content scripts share the store with the worker but run on page origins.
      const store = yield* options.persistDefault
        ? persistDefaultServer()
        : loadBackendProfileStore();
      const active =
        store.profiles.find(
          (profile) => profile.id === store.activeProfileId,
        ) ?? store.profiles[0];
      if (!active) {
        return yield* Effect.fail(
          new Error("No Memex backend profile is configured"),
        );
      }
      applyProfileRuntime(active);
      return active;
    }),
  );
}

function getActiveBackendProfileEffect(): Effect.Effect<
  MemexBackendProfile,
  unknown
> {
  return Effect.gen(function* () {
    const store = yield* loadBackendProfileStore();
    const profile = store.profiles.find(
      (candidate) => candidate.id === store.activeProfileId,
    );
    return (
      profile ??
      (yield* Effect.fail(new Error("Active Memex backend profile is missing")))
    );
  });
}

export const getActiveBackendProfile = (): Promise<MemexBackendProfile> =>
  runBoundaryEffect(getActiveBackendProfileEffect());

function switchBackendProfile(profileId: string): Effect.Effect<void, unknown> {
  return withBackendProfileStoreLock(
    Effect.gen(function* () {
      const store = yield* loadBackendProfileStore();
      const now = Date.now();
      if (!store.profiles.some((profile) => profile.id === profileId)) {
        return yield* Effect.fail(new Error(SERVER_NOT_IN_LIST));
      }
      yield* saveBackendProfileStore({
        ...store,
        activeProfileId: profileId,
        profiles: store.profiles.map((profile) =>
          profile.id === profileId ? { ...profile, lastUsedAt: now } : profile,
        ),
      });
    }),
  );
}

export async function isConfiguredExternalOrigin(
  senderUrl: string | undefined,
): Promise<boolean> {
  if (!senderUrl) return false;
  let origin: string;
  try {
    origin = new URL(senderUrl).origin;
  } catch {
    return false;
  }
  await runBoundaryEffect(loadBackendProfileStore());
  return hasConfiguredExternalOrigin(origin);
}

export function applyActiveProfileCompatibility({
  compatibility,
  extensionUpdate,
}: {
  compatibility: MemexStoredCompatibility;
  extensionUpdate: ExtensionUpdateServiceInterface;
}): Effect.Effect<void, unknown> {
  return Effect.gen(function* () {
    const isExtensionTooOld = yield* withBackendProfileStoreLock(
      Effect.gen(function* () {
        const store = yield* loadBackendProfileStore();
        if (compatibility.profileId !== store.activeProfileId) return false;
        yield* showCompatibility({ compatibility, extensionUpdate });
        return (
          compatibility.blocked &&
          compatibility.componentToUpdate === "extension"
        );
      }),
    );
    // The browser asks its extension store, so this runs without the lock.
    if (isExtensionTooOld) {
      yield* requestExtensionUpdateIfAvailable(extensionUpdate);
    }
  });
}

/** Restarts every extension context, after the answer to the page is sent. */
export function reloadExtensionSoon(): void {
  setTimeout(() => chrome.runtime.reload(), 250);
}

export function setupBackendProfileRuntime(params: {
  /** The server that this worker runs on until its reload. */
  profileId: string;
  wakeEvents: BackendProfileWakeEvents;
  auth: Pick<MemexAuthSessionClient, "getSession">;
  adminUpdate: AdminUpdateServiceInterface;
  backendProfiles: BackendProfilesBackgroundLogic;
  pairing: ExtensionPairingBackgroundLogic;
  connectWindow: Pick<ExtensionConnectWindowServiceInterface, "openTab">;
  backendProfileHttp: Pick<
    BackendProfileHttpServiceInterface,
    "getCompatibility"
  >;
  extensionUpdate: ExtensionUpdateServiceInterface;
  errorHandling: Pick<ErrorHandlingServiceInterface, "captureError">;
}) {
  const {
    wakeEvents,
    auth,
    adminUpdate,
    backendProfiles,
    pairing,
    connectWindow,
    backendProfileHttp,
    extensionUpdate,
  } = params;
  const checkCompatibility = (profileId?: string) =>
    checkProfileCompatibility({
      backendProfileHttp,
      backendProfiles,
      profileId,
    });
  const serverUpdate = createServerUpdateRuntime({
    profileId: params.profileId,
    auth,
    adminUpdate,
    getActiveProfile: getActiveBackendProfileEffect,
    openTab: (url) => connectWindow.openTab(url),
  });
  const reportConnectError = (error: unknown) =>
    params.errorHandling.captureError(error, {
      context: "self-hosting:connect-server",
      errorClass: "yellow",
    });
  void runBoundaryEffect(pairing.forgetLostRequests()).catch(
    reportConnectError,
  );
  // Some mobile browsers have no windows, or no events for them.
  chrome.windows?.onRemoved?.addListener((windowId) => {
    void runBoundaryEffect(pairing.closePrompt(windowId)).catch(
      reportConnectError,
    );
  });

  wakeEvents.updateNotice.handle((message, sender, sendResponse) => {
    const notice = message as MemexServerUpdateNoticeMessage;
    const answer = Effect.gen(function* () {
      if (sender.id !== chrome.runtime.id) {
        return yield* Effect.fail(
          new Error("Server update notices come from Memex only"),
        );
      }
      if (notice.action === "open-settings") {
        yield* serverUpdate.openAdminPage();
        return { ok: true } satisfies MemexServerUpdateNoticeResponse;
      }
      const status = yield* serverUpdate.status();
      return {
        ok: true,
        required: status.required,
        isAdmin: status.isAdmin,
        signedIn: status.signedIn,
      } satisfies MemexServerUpdateNoticeResponse;
    });
    void runBoundaryEffect(answer)
      .then((result) => sendResponse(result))
      .catch((error: unknown) =>
        sendResponse({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        } satisfies MemexServerUpdateNoticeResponse),
      );
  });

  const answerCommand = (
    command: MemexBackendProfileCommand,
    sender: chrome.runtime.MessageSender,
  ): Effect.Effect<Record<string, unknown>, unknown> =>
    Effect.gen(function* () {
      if (!isExtensionPageSender(sender)) {
        return yield* Effect.fail(
          new Error(
            "Only pages from this extension can change server settings",
          ),
        );
      }
      if (
        command.action === "list" ||
        command.action === "connect-prompt-state"
      ) {
        const servers = {
          store: yield* loadBackendProfileStore(),
          compatibility:
            (yield* readExtensionStorage<CompatibilityStore>(
              MEMEX_COMPATIBILITY_STORAGE_KEY,
            )) ?? {},
        };
        return command.action === "list"
          ? servers
          : { ...servers, pendingRequests: pairing.pendingRequests() };
      }
      if (command.action === "approve-connect") {
        yield* pairing.approve(command.requestId);
        return { approved: true };
      }
      if (command.action === "deny-connect") {
        yield* pairing.deny(command.requestId);
        return { denied: true };
      }
      if (command.action === "switch") {
        yield* switchBackendProfile(command.profileId);
        reloadExtensionSoon();
        return { reloadRequired: true };
      }
      if (command.action === "remove") {
        yield* backendProfiles.removeServer(command.profileId);
        reloadExtensionSoon();
        return { reloadRequired: true };
      }
      const compatibility = yield* checkCompatibility(command.profileId);
      yield* applyActiveProfileCompatibility({
        compatibility,
        extensionUpdate,
      });
      return { compatibility };
    });

  wakeEvents.command.handle((message, sender, sendResponse) => {
    const command = message as MemexBackendProfileCommand;
    const answer = answerCommand(command, sender).pipe(
      Effect.tapCause((cause) =>
        Effect.sync(() => {
          if (!isServerChange(command)) return;
          // The page can be closed, so the report must not depend on it.
          params.errorHandling.captureError(Cause.squash(cause), {
            context: "self-hosting:change-servers",
            errorClass: "yellow",
          });
        }),
      ),
    );
    void runBoundaryEffect(answer)
      .then((result) => sendResponse({ ok: true, ...result }))
      .catch((error: unknown) =>
        sendResponse({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
  });

  const answerPage = (
    held: Pick<BackendProfileWakeEvents["pairing"], "handle">,
    answer: (
      message: unknown,
      sender: chrome.runtime.MessageSender,
    ) => Effect.Effect<object, unknown>,
  ) =>
    held.handle((message, sender, sendResponse) => {
      void runBoundaryEffect(answer(message, sender))
        .then((response) => sendResponse(response))
        .catch((error: unknown) => {
          // Every website can send these, so a refusal is not a fault of Memex.
          if (!(error instanceof ConnectRefusedError))
            reportConnectError(error);
          sendResponse({
            status: "error",
            message: error instanceof Error ? error.message : String(error),
          });
        });
    });
  answerPage(wakeEvents.connectProbe, (_message, sender) =>
    pairing.probe(sender),
  );
  answerPage(wakeEvents.connectRequest, (_message, sender) =>
    pairing.requestConnect(sender),
  );
  answerPage(wakeEvents.pairing, (message, sender) =>
    pairing.complete(message, sender),
  );
  return { checkCompatibility };
}
