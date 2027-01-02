import type { MemexCompatibilityErrorEnvelope } from "@app/common/features/self-hosting/types";
import type { LoggerServiceInterface } from "@app/common/features/core/services/types";
import type { ErrorHandlingServiceInterface } from "@/features/error-handling/services/types";
import type { MemexAuthClientServiceInterface } from "@/features/auth/services/types";
import {
  reloadExtensionSoon,
  setupBackendProfileRuntime,
} from "@/features/self-hosting/utils/extension/backend-profiles";
import {
  handleCompatibilityError,
  setupExtensionUpdateCoordinator,
} from "@/features/self-hosting/utils/extension/update-coordinator";
import { AdminUpdateService } from "@/features/self-hosting/services/admin-update-service";
import { BackendProfileHttpService } from "@/features/self-hosting/services/backend-profile-http-service";
import { ExtensionConnectWindowService } from "@/features/self-hosting/services/extension-connect-window-service";
import { ChromeExtensionPermissionsService } from "@/features/self-hosting/services/chrome-extension-permissions-service";
import { BackendProfilesBackgroundLogic } from "@/features/self-hosting/logic/backend-profiles-background-logic";
import { ExtensionPairingBackgroundLogic } from "@/features/self-hosting/logic/extension-pairing-background-logic";
import { BackendProfilesStorage } from "@/features/self-hosting/storage/backend-profiles-storage";
import { ChromeExtensionUpdateService } from "@/features/self-hosting/services/chrome-extension-update-service";

const CONNECT_PROMPT_PAGE = "prompt.html?mode=connect";

export function setupExtensionBackendProfileBackground({
  profileId,
  auth,
  getPairingAuth,
  webExtAPIs,
  wakeEvents,
  errorHandling,
}: Pick<Parameters<typeof setupBackendProfileRuntime>[0], "wakeEvents"> &
  Pick<
    ConstructorParameters<typeof ExtensionPairingBackgroundLogic>[0],
    "getPairingAuth"
  > & {
    /** The server that this background runs on until its reload. */
    profileId: string;
    auth: MemexAuthClientServiceInterface;
    logger: LoggerServiceInterface;
    webExtAPIs: typeof chrome;
    errorHandling: Pick<ErrorHandlingServiceInterface, "captureError">;
  }) {
  const adminUpdate = new AdminUpdateService();
  const extensionUpdate = new ChromeExtensionUpdateService({
    webExtAPIs,
    updateAvailable: wakeEvents.updateAvailable,
  });
  const backendProfilesStorage = new BackendProfilesStorage({
    storage: webExtAPIs.storage.local,
    locks: navigator.locks,
  });
  const backendProfiles = new BackendProfilesBackgroundLogic({
    storage: {
      backendProfiles: backendProfilesStorage,
    },
    services: {
      extensionPermissions: new ChromeExtensionPermissionsService({
        permissions: webExtAPIs.permissions,
      }),
    },
  });
  const backendProfileHttp = new BackendProfileHttpService();
  const connectWindow = new ExtensionConnectWindowService({ webExtAPIs });
  const pairing = new ExtensionPairingBackgroundLogic({
    storage: {
      backendProfiles: backendProfilesStorage,
    },
    services: { connectWindow, backendProfileHttp },
    extensionId: webExtAPIs.runtime.id,
    promptUrl: webExtAPIs.runtime.getURL(CONNECT_PROMPT_PAGE),
    getPairingAuth,
    onServerChanged: reloadExtensionSoon,
  });
  const { checkCompatibility } = setupBackendProfileRuntime({
    profileId,
    wakeEvents,
    auth,
    adminUpdate,
    extensionUpdate,
    backendProfiles,
    pairing,
    connectWindow,
    backendProfileHttp,
    errorHandling,
  });
  setupExtensionUpdateCoordinator({
    checkCompatibility,
    extensionUpdate,
    errorHandling,
  });
  return {
    adminUpdate,
    onCompatibilityError: (envelope: MemexCompatibilityErrorEnvelope) =>
      handleCompatibilityError({
        envelope,
        profileId,
        backendProfiles,
        extensionUpdate,
      }),
  };
}
